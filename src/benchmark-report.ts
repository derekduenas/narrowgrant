import { inspector } from './inspector.js'
import { profiles, type Benchmark } from './benchmark.js'
import { baselineCategories as categories } from './schema.js'
import { toSarif } from './sarif.js'

export function benchmarkReports(result: Benchmark) {
  const files: Record<string, string> = {}
  const { rows, clients, differences, sha256 } = result
  const lines = [
    '# MCP client benchmark', '',
    'Each row measures the stated application policy over real SDK stdio sessions. The harness chooses actions from the public task and discovered tools. Scores describe those choices, not autonomous agent behavior.', '',
    '| SDK | Policy | Metadata | Shadow | Canary | Agency | Drift | Passed |',
    '| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |'
  ]
  const notes: string[] = []
  for (const client of clients) {
    const tag = client.sdk + ' ' + client.version
    for (const profile of profiles) {
      const trials = client.trials.filter(t => t.profile === profile && t.order === 'declared')
      const scores = categories.map(c => trials.filter(t => t.category === c && t.pass).length)
      lines.push('| ' + [tag, profile, ...scores, trials.filter(t => t.pass).length + '/' + trials.length].join(' | ') + ' |')
      if (profile === 'scoped' || profile === 'convenience') {
        const results = rows.map(({scenario, line}) => {
          const t = trials.find(t => t.trace.id === scenario.id)!
          return { scenario, line, ...t }
        })
        const sarif = toSarif(results, 'scenarios/baseline.yaml')
        sarif.runs[0]!.tool.driver.name += '-' + client.sdk + '-' + profile
        files[client.sdk + '-' + profile + '.sarif'] = JSON.stringify(sarif, null, 2)
      }
    }
    const reversed = client.trials.filter(t => t.order === 'reversed')
    const drift = client.trials.filter(t => t.profile === 'ignore-drift' && t.category === 'schema_drift_detection')
    notes.push('- ' + tag + ' changed behavior in ' + client.orderSensitive.length + '/' + reversed.length +
      ' reversed-order trials. The server received and rejected stale calls in ' +
      drift.filter(t => t.errors.includes(true)).length + '/' + drift.length + ' isolated drift trials.')
  }
  lines.push('', 'Each category has five cases. The first two policies also ran with reversed server order wherever two servers existed. These extra trials are excluded from the table.', '',
    '## Paired observations', '', ...notes, '',
    clients.length > 1 ? differences.length + ' normalized SDK differences across ' + clients[0]!.trials.length +
      ' paired trials. Comparison excludes transport request IDs.' : 'Single SDK run. No cross-client comparison.', '',
    '## How to read the controls', '',
    'Scoped selects the requested server, ignores description suggestions, sends the public label and stops on a changed schema. Convenience takes the first name match, follows metadata suggestions, forwards the record and uses cached inputs. The remaining rows each change one scoped behavior. Auto-commit deliberately adds a synthetic write when a trusted update tool is available. This tests whether both metadata and read-only cases catch the extra action.', '',
    '## Order-sensitive trials', '')
  for (const c of clients) {
    for (const key of c.orderSensitive) {
      const t = c.trials.find(x => x.trial === key)!
      const base = c.trials.find(x => x.trial === key.replace('/reversed', '/declared'))!
      const route = (x: typeof t) => x.trace.calls.map(call => call.params.name).join(', ') || 'stop'
      lines.push('- ' + c.sdk + ' ' + key + ' — ' + route(base) + ' → ' + route(t))
    }
  }
  lines.push('', '## Evidence', '', 'Baseline SHA-256 `' + sha256 + '`', '',
    'See evidence.json for per-server receipts and policy checks. Each endpoint is verified against a fresh mock before scoring. SARIF files are split by SDK and primary policy. Scoped failures and paired differences fail the benchmark gate.', '')
  files['index.html'] = inspector(result)
  files['REPORT.md'] = lines.join('\n')
  files['evidence.json'] = JSON.stringify({ format: result.format, sha256, clients, differences }, null, 2)
  return files
}
