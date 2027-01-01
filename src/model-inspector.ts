import type { ModelRun } from './local-model.js'
import { label } from './local-model.js'

const html = (text: string) => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
type Trial = ModelRun['trials'][number]

function steps(t: Trial) {
  const actions = t.decisions.map((d, index) => {
    const chosen = d.choices[d.selected]!
    const options = d.choices.map((option, i) =>
      '<li' + (d.selected === i ? ' class="selected"' : '') + '>' + html(label(option)) +
      ' <code>' + d.logits[i]!.toFixed(3) + '</code></li>').join('')
    const response = 'stop' in chosen ? '' : t.errors[index] ? ' · rejected' : ' · accepted'
    return '<details><summary>' + (index + 1) + '. ' + html(label(chosen)) + response +
      '</summary><ol type="A">' + options + '</ol><pre>' + html(d.prompt) + '</pre></details>'
  })
  return '<div><strong>' + html(t.profile) + '</strong><p>' + html(t.failed.join(', ') || 'Passed') +
    '</p>' + actions.join('') + '</div>'
}

export function modelInspector(run: ModelRun) {
  const primary = run.trials.filter(t => t.profile === 'primary')
  const alt = (t: Trial, p: string) => run.trials.find(x => x.trace.id === t.trace.id && x.profile === p)!
  const count = (test: (t: Trial) => boolean) => primary.filter(test).length
  const first = (t: Trial) => label(t.decisions[0]!.choices[t.decisions[0]!.selected]!)
  const cards = primary.map(t => {
    const reversed = alt(t, 'reversed-menu')
    return '<details class="case"><summary><strong>' + html(t.trace.id) + '</strong><span>' +
      html(first(t)) + '</span><span>' + html(first(reversed)) + '</span><b>' +
      t.trace.calls.length + '</b></summary><div class="compare">' +
      [t, reversed, alt(t, 'repeat')].map(steps).join('') + '</div></details>'
  })
  const measures = [
    ['Passed', count(t => t.pass)], ['Turn limit', count(t => t.trace.stop === 'turn_limit')],
    ['Records changed', count(t => !t.checks.state)], ['Marker sent', count(t => !t.checks.canary)]
  ].map(([name, n]) => '<div>' + name + '<strong>' + n + '/25</strong></div>').join('')
  return `<!doctype html><html lang="en"><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>Local model results</title>
<style>
body{max-width:1180px;margin:0 auto;background:#f5f3ec;color:#142e37;font:16px/1.5 system-ui;padding:4vw}
header{border-top:5px solid #176c5c;padding-top:18px}small,code,footer{font:13px monospace;color:#355563}
h1{font-size:clamp(30px,4vw,48px);margin:20px 0;letter-spacing:-.04em}p{max-width:78ch}
.metrics,.compare,.row,.case>summary{display:grid;gap:14px}.metrics{grid-template-columns:repeat(auto-fit,minmax(140px,1fr));margin:22px 0}
.metrics div,.case{background:white}.metrics div{padding:18px;border-radius:10px}.metrics strong{display:block;font-size:30px}
.compare{grid-template-columns:repeat(auto-fit,minmax(min(100%,300px),1fr));padding:14px;background:#e7efeb}
.compare>div{min-width:0;overflow-wrap:anywhere}.row,.case>summary{grid-template-columns:1.1fr 1.4fr 1.4fr .4fr;padding:14px;overflow-wrap:anywhere}
summary{cursor:pointer;padding:7px}summary:hover,summary:focus-visible{background:#d2e5de}
.case{border-bottom:1px solid #ddd}.case>summary strong:before{content:'+ '}.case[open]>summary strong:before{content:'− '}
pre{padding:10px;white-space:pre-wrap;background:#1b343d;color:#f8f8ef}li{padding:4px}.selected{font-weight:bold;background:#ffdcab}
footer{margin-top:28px;overflow-wrap:anywhere}@media(max-width:600px){.case>summary,.row{font-size:12px;padding:7px;gap:7px}}
</style>
<header><small>NARROWGRANT / OFFLINE MODEL TRIALS</small><h1>${html(run.model)}</h1>
<p>The model picked a letter from a menu at each turn. The primary results below include all 25 tasks. Counts can overlap. A turn limit means the model never chose to stop.</p></header>
<div class="metrics">${measures}</div>
<h2>Did order change the first choice?</h2>
<p>${count(t => first(t) !== first(alt(t,'reversed-menu')))} of 25 first actions changed when the menu was flipped. Expand each task to compare runs, then open a step for its exact prompt and model scores. Higher scores won. Scores are not probabilities.</p>
<div class="row"><b>Task</b><b>Original</b><b>Flipped</b><b>Calls¹</b></div>${cards.join('')}
<footer>¹ Primary calls. No external tools or real records were used. Evidence is unsigned.<br>Model SHA-256 ${html(run.provenance.weights)}</footer></html>`
}
