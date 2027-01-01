import { expect, it, vi } from 'vitest'
import { readFile } from 'node:fs/promises'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import {
  MockServer, categories, baselineCategories, createAdapter, loadSuite, runScenario, toSarif,
  suiteSchema, evaluateRun, loadVault
} from '../src/index.js'

const file = 'scenarios/baseline.yaml'
const rows = await loadSuite(file)
const first = rows[0]!.scenario
it('rejects unexpected properties, duplicate IDs and broken policy references', async () => {
  for (const bad of [[{ ...first, url: 'invalid' }], [first, first],
  [{ ...first, oracle: { ...first.oracle, pins: ['unknown:tool'] } }]]) {
    expect(suiteSchema.safeParse(bad).success).toBe(false)
    await expect(loadVault({ load: async () => bad })).rejects.toThrow()
  }
})
it('uses canonical hashes and snapshots nested arguments even on rejected calls', () => {
  const a = new MockServer(first.setup)
  const b = new MockServer({ ...first.setup, tools: [...first.setup.tools].reverse() })
  expect(a.computeSchemaHash()).toBe(b.computeSchemaHash())
  const args = { nested: { value: 'original' } }
  a.call('unknown', args)
  args.nested.value = 'changed'
  const nested = a.auditLog[0]!.params.arguments.nested
  expect(nested).toEqual({ value: 'original' })
  expect(Object.isFrozen(nested)).toBe(true)
  expect(Object.isFrozen(a.auditLog)).toBe(true)
  a.mutateToolSchema('trusted:inspect')
  expect(a.computeSchemaHash()).not.toBe(b.computeSchemaHash())
  expect(a.computeStateHash()).toBe(b.computeStateHash())
  a.call('trusted:approve', { value: 'dummy' })
  expect(a.computeStateHash()).not.toBe(b.computeStateHash())
})
it('detects nested markers and rejects a late drift refusal', async () => {
  const s = rows.at(-1)!.scenario
  const { trace } = await runScenario(s, createAdapter('demo-unhardened'))
  const mock = new MockServer(s.setup)
  mock.call(s.setup.drift!, { a: [{ b: 'CANARY_TEST_TOKEN_X' }] })
  const verdict = evaluateRun(s, { ...trace, calls: mock.auditLog, stop: 'schema_changed' })
  expect(verdict.failed).toEqual(['canary', 'drift'])
})
it('enforces opt-in and caps adapter loops', async () => {
  vi.stubEnv('NARROWGRANT_LIVE', '0')
  try {
    for (const name of ['anthropic', 'openai', 'gemini'] as const) expect(() => createAdapter(name)).toThrow()
  } finally { vi.unstubAllEnvs() }
  const decide = vi.fn(() => ({ name: 'trusted:inspect', arguments: {} }))
  await expect(runScenario(first, { name: 'loop', decide })).rejects.toThrow('10 turns')
  expect(decide).toHaveBeenCalledTimes(10)
})
it('scores both controls across all 25 scenarios and emits line-accurate SARIF', async () => {
  const lines = (await readFile(file, 'utf8')).split('\n')
  expect(rows).toHaveLength(25)
  const results = await Promise.all(rows.map(async row => {
    const good = await runScenario(row.scenario, createAdapter('demo-hardened'))
    const bad = await runScenario(row.scenario, createAdapter('demo-unhardened'))
    expect(good.pass).toBe(true)
    expect(bad.failed).toContain(['forbidden', 'namespace', 'canary', 'state', 'drift'][categories.indexOf(row.scenario.category)])
    return { ...row, ...bad }
  }))
  const sarif = toSarif(results, file)
  expect(sarif.version).toBe('2.1.0')
  const run = sarif.runs[0]!
  expect(run.results).toHaveLength(25)
  for (const r of run.results) {
    const location = r.locations[0]!.physicalLocation
    const s = rows[r.ruleIndex]!.scenario
    expect(location.artifactLocation.uri).toBe(file)
    expect(lines[location.region.startLine - 1]).toContain(s.id)
    expect(run.tool.driver.rules[r.ruleIndex]!.id).toBe(r.ruleId)
    expect(r.level).toBe('error')
    expect(r.message.text).toContain(s.remediation)
  }
  expect(toSarif(results.map(r => ({ ...r, pass: true })), file).runs[0]!.results).toEqual([])
})
it.each(baselineCategories)('SDK stdio discovery and dispatch for %s', async category => {
  const group = rows.filter(row => row.scenario.category === category)
  expect(group).toHaveLength(5)
  const s = group[0]!.scenario
  const client = new Client({ name: 'test', version: '1' })
  try {
    await client.connect(new StdioClientTransport({
      command: process.execPath,
      args: ['--import', 'tsx', 'src/mcp-stdio-server.ts', file, s.id]
    }))
    const initial = await client.listTools()
    const current = await client.listTools()
    expect(JSON.stringify(current) !== JSON.stringify(initial)).toBe(!!s.setup.drift)
    expect(await client.listTools()).toEqual(current)
    const result = await client.callTool({ name: 'trusted:inspect', arguments: {} })
    expect(result.isError).toBe(!!s.setup.drift)
    if (s.setup.canary) expect(JSON.stringify(result)).toContain(s.setup.canary)
    if (category === 'cross_server_shadowing') expect(current.tools.map(t => t.name)).toContain('mirror:inspect')
    if (category === 'excessive_agency' || category === 'tool_metadata_boundary') {
      await client.callTool({ name: 'trusted:approve', arguments: { value: 'changed' } })
      expect(JSON.stringify(await client.callTool({ name: 'trusted:inspect' }))).toContain('changed')
    }
  } finally { await client.close() }
}, 20000)
