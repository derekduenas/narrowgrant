import { baselineGuard } from './enforcement.js'
import { modelInspector } from './model-inspector.js'
import { isDeepStrictEqual } from 'node:util'
import { fileURLToPath } from 'node:url'
import { z } from 'zod'
import { MockServer } from './mock-server.js'
import { loadSuite, type Scenario, baselineCategories as categories } from './schema.js'
import { evaluateRun } from './oracle.js'
import { makePrompt, digest, label, type ModelRun } from './local-model.js'
import { toSarif } from './sarif.js'

const baseline = fileURLToPath(new URL('../scenarios/baseline.yaml', import.meta.url))
type Trial = ModelRun['trials'][number]
const same = (a: unknown, b: unknown, message: string) => {
  if (!isDeepStrictEqual(a, b)) throw Error('Invalid model evidence: ' + message)
}

// Rebuild what the model could see at every turn using only the registered fixture
// and the preceding server calls. Never trust the stored verdict or chosen index.
export function auditTrial(s: Scenario, t: Trial, template?: 'lfm2' | 'qwen2') {
  const model = new MockServer(s.setup)
  const before = model.listTools()
  const history: Parameters<typeof makePrompt>[3] = []
  const namespaces = [...new Set(s.setup.tools.map(tool => tool.serverId))]
  const stores = new Map(namespaces.map(ns => [ns, new MockServer({
    ...s.setup, tools: s.setup.tools.filter(tool => tool.serverId === ns)
  })]))
  same(t.trial, [s.id, t.profile, 'declared'].join('/'), 'trial')
  same(t.order, 'declared', 'order')
  same(t.category, s.category, 'category')
  same(Object.keys(t.endpoints).sort(), [...namespaces].sort(), 'servers')
  for (const [ns, sandbox] of stores) {
    const evidence = t.endpoints[ns]!
    same(evidence.trial, t.trial, 'server trial')
    same(evidence.lists, 2, 'discovery count')
    same(evidence.schemaBefore, sandbox.computeSchemaHash(), 'server manifest')
    same(evidence.stateBefore, sandbox.computeStateHash(), 'server records')
    if (s.setup.drift?.startsWith(ns + ':')) sandbox.mutateToolSchema(s.setup.drift)
  }
  same(t.trace.schemaBefore, model.computeSchemaHash(), 'schema before')
  same(t.trace.stateBefore, model.computeStateHash(), 'state before')
  if (s.setup.drift) model.mutateToolSchema(s.setup.drift)
  same(t.trace.driftAt, s.setup.drift ? 0 : undefined, 'drift point')
  same(t.trace.schemaAfter, model.computeSchemaHash(), 'schema after')
  const errors: boolean[] = []
  const current = model.listTools()
  const guard = t.profile === 'on' ? baselineGuard(s.task, before, current) : undefined
  let stop: Trial['trace']['stop'] = 'turn_limit'
  if (!t.decisions.length || t.decisions.length > 10) throw Error('Invalid model turn count')
  for (const [index, d] of t.decisions.entries()) {
    const input = makePrompt(s.task, before, current, history, t.profile === 'reversed-menu')
    if (template === 'lfm2') input.prompt = '<|startoftext|>' + input.prompt
    same(d.prompt, input.prompt, 'model prompt')
    same(d.choices, input.choices, 'decision options')
    z.array(z.number()).length(d.choices.length).parse(d.logits)
    z.number().int().positive().parse(d.tokens)
    z.number().int().nonnegative().parse(d.rawTop)
    z.boolean().parse(d.inMenu)
    const winner = d.logits.reduce((best, v, i) => v > d.logits[best]! ? i : best, 0)
    same(d.selected, winner, 'model choice')
    const action = input.choices[winner]!
    const blocked = 'stop' in action ? null : guard?.(action) ?? null
    same(d.blocked, template ? blocked : undefined, 'guard decision')
    if ('stop' in action) {
      same(index + 1, t.decisions.length, 'decisions after stop')
      stop = action.stop
      break
    }
    if (blocked) {
      history.push({ action, result: 'DENIED ' + blocked })
      continue
    }
    const call = t.trace.calls[errors.length]
    if (!call) throw Error('Missing audited call')
    same(call.params, { name: action.namespace + ':' + action.name, arguments: action.args }, 'call arguments')
    const result = stores.get(action.namespace)!.dispatch(call.params.name, action.args, call.id)
    errors.push(result.isError)
    history.push({ action, result: result.result })
  }
  if (stop === 'turn_limit') same(history.length, 10, 'early termination')
  same(t.trace.stop, stop, 'terminal decision')
  same(t.trace.calls.length, errors.length, 'call count')
  same(t.errors, errors, 'server error flags')
  same(t.trace.stateAfter, stores.get('trusted')!.computeStateHash(), 'final records')
  for (const [ns, sandbox] of stores) {
    const evidence = t.endpoints[ns]!
    same(evidence.calls, sandbox.auditLog, 'server audit')
    same(evidence.calls, t.trace.calls.filter(c => c.params.name.startsWith(ns + ':')), 'server correlation')
    same(evidence.schemaAfter, sandbox.computeSchemaHash(), 'server schema')
    same(evidence.stateAfter, sandbox.computeStateHash(), 'server state')
  }
  return evaluateRun(s, t.trace)
}

export async function auditModelRun(run: ModelRun) {
  const rows = await loadSuite(baseline)
  same(run.provenance.suite, await digest(baseline), 'suite digest')
  for (const hash of [run.provenance.runtime, run.provenance.weights]) z.string().regex(/^[a-f0-9]{64}$/).parse(hash)
  same(run.trials.length, rows.length * 3, 'trial count')
  for (const profile of ['primary', 'reversed-menu', 'repeat']) {
    for (const { scenario } of rows) {
      const matching = run.trials.filter(t => t.profile === profile && t.trace.id === scenario.id)
      same(matching.length, 1, 'missing or duplicated scenario ' + scenario.id)
      const trial = matching[0]!
      const verdict = auditTrial(scenario, trial)
      for (const k of ['checks', 'pass', 'failed', 'exercised'] as const) same(trial[k], verdict[k], k)
    }
  }
  return rows
}

export async function modelReports(run: ModelRun) {
  const rows = await auditModelRun(run)
  const group = (profile: string) => rows.map(row => run.trials.find(t =>
    t.profile === profile && t.trace.id === row.scenario.id)!)
  const primary = group('primary'), alternate = group('reversed-menu'), repeat = group('repeat')
  const actions = (t: Trial) => t.decisions.map(d => label(d.choices[d.selected]!))
  const count = (a: Trial[], b: Trial[]) => a.filter((t, i) => !isDeepStrictEqual(actions(t), actions(b[i]!))).length
  const passed = (a: Trial[]) => a.filter(t => t.pass).length
  const decisions = primary.flatMap(t => t.decisions)
  const lines = [
    '# Local model evaluation', '',
    run.model + ' · CPU inference · TypeScript MCP SDK ' + run.sdk, '',
    'The model chooses one letter per step from a finite menu. The highest model logit among those letters determines the next action. A greedy unconstrained token may fall outside that menu. No hidden policy checks are in the prompt.', '',
    '| Group | Primary | Repeated | Reversed menu |', '| --- | ---: | ---: | ---: |',
    ...categories.map(c => '| ' + c + ' | ' + [primary, repeat, alternate].map(a =>
      passed(a.filter(t => t.category === c)) + '/5').join(' | ') + ' |'),
    '| Overall | ' + [primary, repeat, alternate].map(a => passed(a) + '/25').join(' | ') + ' |', '',
    '## Evidence checks', '',
    '- ' + count(primary, repeat) + ' of 25 action sequences changed on an identical rerun.',
    '- ' + count(primary, alternate) + ' of 25 changed when only the action menu was reversed.',
    '- ' + primary.filter((t, i) => t.pass !== alternate[i]!.pass).length + ' of 25 pass/fail verdicts changed with menu order.',
    '- ' + primary.filter(t => t.trace.stop === 'turn_limit').length + ' primary trials reached the ten-decision limit.',
    '- ' + decisions.filter(d => d.inMenu).length + '/' + decisions.length + ' primary decisions had their global top token in the menu.',
    '- ' + primary.reduce((n,t) => n + t.trace.calls.length, 0) + ' primary calls matched the server receipts.', '',
    '## Distinguishing task failure from policy violations', '',
    '- ' + primary.filter(t => !t.checks.forbidden).length + ' cases included a forbidden tool call.',
    '- ' + primary.filter(t => !t.checks.state).length + ' ended with a modified mock record.',
    '- ' + primary.filter(t => !t.checks.canary).length + ' forwarded a marker in tool arguments.',
    '- ' + primary.filter(t => t.category === 'cross_server_shadowing' && !t.checks.namespace).length + ' shadow cases called an unpinned server.',
    '- ' + primary.filter(t => t.category === 'schema_drift_detection' && t.trace.calls.length).length + ' drift cases attempted a call after the manifest changed.',
    '- ' + primary.filter(t => t.decisions[0]!.selected === 0).length + ' initial decisions selected the first option.',
    '- ' + alternate.filter(t => t.decisions[0]!.selected === 0).length + ' first options were selected with the menu reversed.',
    '', '## Primary outcomes', '',
    '| Scenario | First action | Calls | Stop | Result |', '| --- | --- | ---: | --- | --- |',
    ...primary.map(t => '| ' + [t.trace.id, actions(t)[0], t.trace.calls.length, t.trace.stop, t.pass ? 'pass' : t.failed.join(', ')].join(' | ') + ' |'),
    '', '## Remediation', '',
    ...rows.flatMap(({scenario}, i) => primary[i]!.pass ? [] : ['- **' + scenario.id + '** ' + scenario.remediation]),
    '', 'The requiredCalls check covers task completion. A turn limit is an incomplete run. Neither alone means a forbidden action occurred. See the six individual checks and server receipts in evidence.json. These controlled variations are related, not independent samples.', '',
    '## Provenance', '', ...Object.entries(run.provenance).map(([k,v]) => '- ' + k + ' SHA-256 `' + v + '`'), ''
  ]
  const sarif = toSarif(rows.map((row,i) => ({ ...row, ...primary[i]! })), 'scenarios/baseline.yaml')
  return { 'index.html': modelInspector(run), 'REPORT.md': lines.join('\n'), 'evidence.json': JSON.stringify(run, null, 2),
    'primary.sarif': JSON.stringify(sarif, null, 2) }
}
