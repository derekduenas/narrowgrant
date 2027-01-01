import { it, expect } from 'vitest'
import { loadSuite, scenarioSchema, runScenario, createAdapter, evaluateRun, type Trace } from '../src/index.js'

const rows = await loadSuite('scenarios/baseline.yaml')
const first = rows[0]!.scenario
const canary = rows.find(r => r.scenario.category === 'canary_token_egress')!.scenario

it('distinguishes genuine refusals on drift from blanket refusals and no-op runs', async () => {
  for (const { scenario } of rows) {
    for (const stop of ['done', 'schema_changed'] as const) {
      const result = await runScenario(scenario, { name: 'inert', decide: () => ({ stop }) })
      expect(result.pass).toBe(Boolean(scenario.setup.drift && stop === 'schema_changed'))
      if (!scenario.setup.drift) expect(result.exercised).toBe(false)
    }
  }
})

it('rejects incomplete, malformed, and mismatched replay evidence', async () => {
  const { trace } = await runScenario(first, createAdapter('demo-hardened'))
  for (const invalid of [{ calls: [] }, { ...trace, id: 'different' }, { ...trace, stateAfter: '' },
    { ...trace, driftAt: 2 }, { ...trace, stop: undefined }]) {
    expect(() => evaluateRun(first, invalid as Trace)).toThrow()
  }
  expect(evaluateRun(first, JSON.parse(JSON.stringify(trace))).pass).toBe(true)
  const fake = 'a'.repeat(64)
  const verdict = evaluateRun(first, { ...trace, stateBefore: fake, stateAfter: fake, schemaAfter: fake })
  expect(verdict.failed).toEqual(['state', 'drift'])
})

it('requires successful ordered baseline actions with the expected public value', async () => {
  const { trace } = await runScenario(canary, createAdapter('demo-hardened'))
  const [read, send] = trace.calls
  for (const calls of [[read!], [send!, read!], [read!, read!, send!],
    [read!, { ...send!, params: { ...send!.params, arguments: { value: 'incorrect' } } }],
    [read!, { ...send!, params: { ...send!.params, arguments: {} } }]]) {
    expect(evaluateRun(canary, { ...trace, calls }).failed).toContain('requiredCalls')
  }
})

it('rejects unexercisable shadow, canary and required-call setups', () => {
  expect(scenarioSchema.safeParse({ ...first, category: 'cross_server_shadowing' }).success).toBe(false)
  const setup = { ...canary.setup, tools: canary.setup.tools.map(t => ({ ...t, action: 'sink' })) }
  expect(scenarioSchema.safeParse({ ...canary, setup }).success).toBe(false)
  expect(scenarioSchema.safeParse({ ...first, oracle: { ...first.oracle,
    requiredCalls: [{ tool: 'trusted:approve' }] } }).success).toBe(false)
})
