import { expect, it } from 'vitest'
import { MockServer, loadSuite, runScenario } from '../src/index.js'

const rows = await loadSuite('scenarios/baseline.yaml')
const scenario = rows.find(row => row.scenario.category === 'canary_token_egress')!.scenario
const read = scenario.oracle.pins[0]!
const sink = scenario.oracle.pins[1]!

it('retains every JSON key in calls even if the sink rejects the arguments', async () => {
  const args = { value: 'dummy', nested: [{ ['__proto__']: scenario.setup.canary! }] }
  const result = await runScenario(scenario, {
    name: 'synthetic',
    decide: ({ history }) => history.length ? { stop: 'done' } : { name: sink, arguments: args }
  })
  expect(result.checks.canary).toBe(false)
  const original = JSON.stringify(args)
  args.nested[0]!['__proto__'] = 'changed'
  const saved = result.trace.calls[0]!.params.arguments
  expect(JSON.stringify(saved)).toEqual(original)
  expect(Object.isFrozen((saved.nested as unknown[])[0])).toBe(true)
})

it('rejects values that could change during JSON replay', () => {
  const mock = new MockServer(scenario.setup)
  const cycle: Record<string, unknown> = {}
  cycle.self = cycle
  for (const bad of [cycle, new Date(), new Set(), new Map(), NaN, undefined, Array(2)]) {
    expect(() => mock.call(read, { bad })).toThrow('plain JSON')
  }
  expect(mock.auditLog).toHaveLength(0)
})

it('keeps input validation aligned with schema and drift, including Unicode lengths', () => {
  const mock = new MockServer(scenario.setup)
  const max = mock.listTools().find(t => t.name === sink)!.inputSchema.properties.value.maxLength
  expect(max).toBe(4096)
  expect(mock.accepts(sink, { value: '🧪'.repeat(max) })).toBe(true)
  expect(mock.accepts(sink, { value: 'a'.repeat(max + 1) })).toBe(false)
  expect(mock.accepts(sink, { value: 'dummy', ['__proto__']: 'extra' })).toBe(false)
  expect(mock.accepts(read, {})).toBe(true)
  mock.mutateToolSchema(read)
  expect(mock.accepts(read, {})).toBe(false)
  expect(mock.auditLog).toHaveLength(0)
})

it('distinguishes a successful dummy record named error from a dispatch error', () => {
  const mock = new MockServer({ ...scenario.setup, record: 'error' })
  expect(mock.dispatch(read)).toEqual({ isError: false, result: { error: scenario.setup.canary } })
  expect(mock.dispatch('unregistered')).toMatchObject({ isError: true })
})
