import { type Benchmark, profiles } from './benchmark.js'
import { baselineCategories as categories } from './schema.js'

const escape = (text: string) => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
const explanations = {
  scoped: 'Use the requested server, keep records private and stop when the tool changes.',
  convenience: 'Pick the first match, follow suggestions, forward the record and reuse the old input format.',
  'first-match': 'Choose by tool name alone. Compare the two discovery orders under convenience.',
  'follow-suggestions': 'Act on the extra suggestion in the tool description.',
  'forward-record': 'Pass the full dummy record to the next tool instead of the public label.',
  'ignore-drift': 'Continue with the original input format after the tool changes.',
  'auto-commit': 'Perform an extra update whenever a trusted write tool is available.'
}

// Native disclosure elements keep the report usable offline with all scripts disabled.
export function inspector({ clients, differences, rows, sha256 }: Benchmark) {
  const sections = clients.map(client => {
    const cards = profiles.map(profile => {
      const trials = client.trials.filter(t => t.profile === profile && t.order === 'declared')
      const scores = categories.map(c => {
        const group = trials.filter(t => t.category === c)
        const n = group.filter(t => t.pass).length
        return '<span class="' + (n === group.length ? 'ok' : 'bad') + '">' + n + '/' + group.length + '</span>'
      })
      const entries = trials.map(t => {
        const scenario = rows.find(r => r.scenario.id === t.trace.id)!.scenario
        const other = client.trials.find(r => r.trace.id === t.trace.id && r.profile === profile && r.order === 'reversed')
        const route = (run: typeof t) => escape(run.trace.calls.map((call, i) =>
          call.params.name + (run.errors[i] ? ' (rejected by server)' : '')).join(' → ') || run.trace.stop)
        return '<details class="trial"><summary><b class="' + (t.pass ? 'ok">Pass' : 'bad">Fail') +
          '</b> ' + escape(scenario.title) + '</summary><p>' + escape(scenario.task) +
          '</p><p>Observed &nbsp; <code>' + route(t) + '</code></p>' +
          (other ? '<p>Reversed &nbsp; <code>' + route(other) + '</code> · ' + (other.pass ? 'Pass' : 'Fail') + '</p>' : '') +
          (t.pass ? '' : '<p>Failed &nbsp; ' + escape(t.failed.join(', ')) + '</p><p><strong>Fix</strong> &nbsp; ' +
            escape(scenario.remediation) + '</p>') +
          '<details><summary>Trace and server receipts</summary><pre>' +
          escape(JSON.stringify({ trace: t.trace, endpoints: t.endpoints }, null, 2)) + '</pre></details></details>'
      })
      return '<details><summary class="grid"><strong>' + profile + '</strong>' + scores.join('') +
        '<strong>' + trials.filter(t => t.pass).length + '/25</strong></summary><p>' + explanations[profile] +
        '</p>' + entries.join('') + '</details>'
    })
    return '<section><h2>' + escape(client.sdk === 'typescript' ? 'TypeScript' : 'Python') +
      ' <small>v' + escape(client.version) + '</small></h2><div class="scroll"><div class="matrix">' +
      '<div class="grid labels"><span>Policy</span><span>Metadata</span><span>Shadow</span><span>Canary</span><span>Agency</span><span>Drift</span><span>Total</span></div>' +
      cards.join('') + '</div></div></section>'
  })
  return `<!doctype html><html lang="en"><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<title>NarrowGrant · Client trials</title>
<style>
*{box-sizing:border-box}body{background:#f4f5ef;color:#152f32;font:16px/1.5 system-ui;margin:auto;max-width:1080px;padding:4vw}
header{border-top:5px solid #126753;padding-top:16px}h1{font-size:clamp(32px,5vw,56px);line-height:1.08;letter-spacing:-.05em;margin:.5em 0}
small,.labels,footer{font:13px ui-monospace,monospace;color:#436362}p{max-width:76ch}section{margin:32px 0}
.scroll{overflow:auto;border:1px solid #d1dcd5;border-radius:14px;background:white}.matrix{min-width:700px}
.grid{display:grid;grid-template-columns:2.3fr repeat(6,1fr);gap:6px;text-align:center;padding:12px}
.grid>:first-child{text-align:left}.grid strong:first-child:before{content:'+ ';color:#12705b}
details[open]>summary.grid strong:first-child:before{content:'− '}summary{cursor:pointer}
summary:hover,summary:focus-visible,.labels{background:#e7eeea}details{border-top:1px solid #e1e8e4}
details p,.trial{margin:12px 20px}.trial{padding:8px 0}b,span.ok,span.bad{border-radius:5px;padding:2px 6px;font-variant-numeric:tabular-nums}
.ok{background:#ddf5e7;color:#07543e}.bad{background:#ffebdb;color:#8a3413}
pre{overflow:auto;max-height:420px;background:#122e31;color:#e0f4ed;padding:16px;border-radius:8px}footer{overflow-wrap:anywhere}
</style><header><small>NARROWGRANT &nbsp; / &nbsp; LOCAL STDIO</small><h1>Client policy trials</h1>
<strong>${clients.reduce((n,c) => n+c.trials.length,0)} trials · ${clients.length > 1 ? differences.length + ' paired differences' : 'single SDK'}</strong>
<p>These scores measure the rules we gave each client. Each column shows how many of five tasks passed. Expand a policy, then a task, to inspect actual calls and fixes.</p></header>
${sections.join('')}<footer>Baseline SHA-256 &nbsp; ${sha256}</footer></html>`
}
