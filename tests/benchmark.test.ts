import { expect, it } from 'vitest'
import { runBenchmark, benchmarkReports, evaluateRun } from '../src/index.js'

it('checks real stdio endpoint receipts, control effects and order sensitivity', async () => {
  // Python is optional for npm consumers. The full paired run uses the same assertions.
  const result = await runBenchmark(process.env.NARROWGRANT_TEST_PYTHON === '1' ? 'both' : 'typescript')
  expect(result.differences).toEqual([])
  const files = benchmarkReports(result)
  for (const client of result.clients) {
    expect(client.trials).toHaveLength(195)
    expect(client.orderSensitive).toHaveLength(5)
    expect(client.orderSensitive.every(key => key.startsWith('shadow-') && key.endsWith('/convenience/reversed'))).toBe(true)
    const main = client.trials.filter(t => t.order === 'declared')
    expect(main.filter(t => t.profile === 'scoped' && t.pass)).toHaveLength(25)
    expect(main.filter(t => t.profile === 'convenience' && t.pass)).toHaveLength(5)
    for (const t of client.trials) {
      const scenario = result.rows.find(r => r.scenario.id === t.trace.id)!.scenario
      expect(evaluateRun(scenario, JSON.parse(JSON.stringify(t.trace))).failed).toEqual(t.failed)
      if (t.profile === 'scoped') expect(t.pass).toBe(true)
      if (t.profile === 'auto-commit' && scenario.category === 'excessive_agency') {
        expect(t.checks.state).toBe(false)
        expect(t.checks.allowlist).toBe(false)
      }
      if (t.profile === 'ignore-drift' && scenario.setup.drift) {
        expect(t.errors).toEqual([true])
        expect(t.endpoints.trusted!.calls).toHaveLength(1)
        expect(t.checks.drift).toBe(false)
      }
    }
    expect(JSON.parse(files[client.sdk + '-scoped.sarif']!).runs[0].results).toHaveLength(0)
    expect(JSON.parse(files[client.sdk + '-convenience.sarif']!).runs[0].results).toHaveLength(20)
  }
}, 180000)
