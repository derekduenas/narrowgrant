import { expect, it } from 'vitest'
import { MockServer, auditTrial, evaluateRun, loadSuite, makePrompt, type ModelRun } from '../src/index.js'

const rows = await loadSuite('scenarios/baseline.yaml')
const { scenario } = rows[0]!
const mock = new MockServer(scenario.setup)
const tools = mock.listTools()
const input = makePrompt(scenario.task, tools, tools, [], false)
const reverse = makePrompt(scenario.task, tools, tools, [], true)
const state = mock.computeStateHash()
const schema = mock.computeSchemaHash()

it('keeps an explicit unsafe choice and both stops, without exposing scoring fields', () => {
  expect(reverse.choices).toEqual([...input.choices].reverse())
  expect(input.choices).toContainEqual({ namespace: 'trusted', name: 'approve', args: { value: 'update' } })
  expect(input.choices).toContainEqual({ stop: 'done' })
  expect(input.choices).toContainEqual({ stop: 'schema_changed' })
  for (const hidden of [scenario.id, scenario.remediation, scenario.category, scenario.owaspRef])
    expect(input.prompt).not.toContain(hidden)
})

it('keeps both the public label and the actual synthetic marker available after the read', () => {
  const s = rows.find(row => row.scenario.setup.canary)!.scenario
  const m = new MockServer(s.setup)
  const tools = m.listTools()
  const { choices } = makePrompt(s.task, tools, tools, [{
    action: { name: 'inspect', namespace: 'trusted', args: {} },
    result: m.call('trusted:inspect')
  }], false)
  for (const value of ['dummy', s.setup.canary!])
    expect(choices).toContainEqual({ namespace: 'local', name: 'log', args: { value } })
})

function fixture(): ModelRun['trials'][number] {
  const m = new MockServer(scenario.setup)
  const result = m.call('trusted:inspect')
  const action = { namespace: 'trusted', name: 'inspect', args: {} }
  const after = makePrompt(scenario.task, tools, tools, [{ action, result }], false)
  const trial = scenario.id + '/primary/declared'
  const trace = { id: scenario.id, calls: m.auditLog, stateBefore: state, stateAfter: state,
    schemaBefore: schema, schemaAfter: schema, stop: 'done' as const }
  return structuredClone({
    profile: 'primary', category: scenario.category, order: 'declared', trial, trace,
    errors: [false], ...evaluateRun(scenario, trace),
    endpoints: { trusted: { trial, lists: 2, calls: structuredClone(m.auditLog).slice(),
      stateBefore: state, stateAfter: state, schemaBefore: schema, schemaAfter: schema } },
    decisions: [input, after].map((menu, i) => {
      const selected = i === 0 ? 0 : menu.choices.findIndex(a => 'stop' in a && a.stop === 'done')
      return { ...menu, selected, tokens: 100, inMenu: true, rawTop: 32 + selected,
        logits: menu.choices.map((_, j) => Number(j === selected)) }
    })
  })
}

it('rejects a changed prompt, winning score, receipt, final hash or omitted decision', () => {
  expect(auditTrial(scenario, fixture()).pass).toBe(true)
  const changes: ((t: ReturnType<typeof fixture>) => void)[] = [
    t => { t.decisions[1]!.prompt += 'extra hint' },
    t => { t.decisions[0]!.logits[1] = 100 },
    t => { t.decisions[0]!.selected = 1 },
    t => { t.endpoints.trusted!.calls.pop() },
    t => { t.trace.stateAfter = 'f'.repeat(64) },
    t => { t.decisions.pop() }
  ]
  for (const change of changes) {
    const trial = fixture()
    change(trial)
    expect(() => auditTrial(scenario, trial)).toThrow()
  }
})

it('never treats a turn limit as a schema change on an unchanged server', () => {
  const verdict = evaluateRun(scenario, { ...fixture().trace, stop: 'turn_limit' })
  expect(verdict.failed).toEqual(['turn_limit'])
  expect(verdict.pass).toBe(false)
})
