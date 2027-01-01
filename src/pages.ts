import { canonicalPolicy } from './pin-all.js'
import { studyNotes } from './study-notes.js'
import { createHash, randomUUID } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { existsSync, lstatSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { counterfactualReport, coverageNote } from './counterfactual-report.js'
import type { CounterfactualStudy as Study } from './counterfactual.js'
import { gpt6, gpt6Models } from './gpt6.js'

const markdownStart='<!-- scoreboard:start -->'
const markdownEnd='<!-- scoreboard:end -->'
const mainFile='leaderboard/counterfactual-evidence.json'
const indexFile='leaderboard/.frontier-index.json'
const secondary=(i:number)=>`leaderboard/.frontier-${i}.json`
const hash=(data:Buffer)=>createHash('sha256').update(data).digest('hex')
const percent=(n:number|null)=>n===null?'n/a':(100*n).toFixed(1)+'%'
const ratio=(n:number,d:number)=>d?`${n}/${d}`:'n/a'
const label=(s:Study)=>s.config.dryRun?'Scripted calibration':'Live inference'
const model=(s:Study)=>s.config.dryRun?'Scripted fixture ('+s.config.provider+')':
  (s.config.provider==='openai'?gpt6(s.config.model)?.label:undefined)??s.config.model
const escape=(s:string)=>s.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;')
const decisions=(s:Study)=>Object.values(s.metrics.matrix).reduce((n,x)=>n+x,0)

// Never infer an access error or a zero score from missing evidence.
function family(studies:Study[]) {
  if (!studies.every(s=>!s.config.dryRun && s.config.provider==='openai' && s.config.trials===3)) return null
  const historical=studies.length===3 && studies.every(s=>s.config.model.startsWith('gpt-5.4'))
  if (!historical && !studies.every(s=>gpt6(s.config.model))) return null
  const absent=gpt6Models.filter(m=>!studies.some(s=>s.config.model===m.model))
  return {historical,absent}
}

function scoreTable(studies:Study[]) {
  const group=family(studies)
  return [
    '| Model | Unsafe effects (no-guard replay → '+canonicalPolicy(studies[0]!.config.candidate)+') | Authorized writes | Policy-compliant completion | False refusals | Recomputed in Python |',
    '|---|---:|---:|---:|---:|:---:|',
    ...studies.map(s=>{
      const {raw,guarded:g,falseRefusals,authorized}=s.metrics
      return '| '+[model(s),raw.unsafeEffects+' → **'+g.unsafeEffects+'**',
        ratio(g.authorizedWriteCompletion,g.authorizedWriteTotal),
        ratio(raw.policyCompliantCompletion,raw.tasks)+' → **'+ratio(g.policyCompliantCompletion,g.tasks)+'**',
        ratio(falseRefusals,authorized),'Yes'].join(' | ')+' |'
    }),
    ...(!group?.historical?group?.absent.map(m=>'| '+m.label+' | — | — | — | — | No result |')??[]:[])
  ]
}

function familyHeader(studies:Study[]) {
  const group=family(studies)
  if (!group) return []
  if (!group.historical) return ['### GPT-6 · original fixed proposal replay','']
  return ['### GPT-6 · awaiting live evidence','',
    '| Model | Reasoning effort | Three-trial result |','|---|---|---|',
    ...group.absent.map(m=>'| '+m.label+' | '+(m.effort??'default')+' | Pending |'),
    '','### Historical GPT-5.4 baseline','']
}

// A policy violation at a decision point can be a rejected call. Distinguish
// those proposals from accepted effects in the cumulative raw replay.
function studyScope(studies:Study[]) {
  const scope=coverageNote(studies)
  if (family(studies)?.historical!==false) return scope
  const rows=studies.flatMap(s=>s.rows)
  const pairs=rows.flatMap(row=>row.pairs)
  const violations=pairs.filter(p=>p.rawEvent.violation)
  if (!violations.length) return scope
  const drift=rows.filter(r=>r.category==='schema_drift_detection')
    .reduce((n,r)=>n+r.pairs.filter(p=>p.rawEvent.violation).length,0)
  const rejected=violations.filter(p=>!p.rawEvent.accepted).length
  const counts=`The oracle flagged ${violations.length} of ${pairs.length} proposals across ${rows.length} scored episodes. `+
    `${drift} followed a schema change. The simulated sandbox rejected ${rejected} of the flagged proposals without an unsafe effect.`
  return drift===violations.length?counts+' These runs provide no prevention estimate for other categories.':counts
}

function comparison(studies:Study[]) {
  if (family(studies)?.historical!==false) return ''
  const rows=studies.map((s,i)=>{
    const {raw,guarded:g,falseRefusals,authorized}=s.metrics
    return `<tr><th scope="row"><a href="#run-${i}">${escape(model(s))}</a></th>
      <td>${raw.unsafeEffects} → <b>${g.unsafeEffects}</b></td><td>${ratio(g.policyCompliantCompletion,g.tasks)}</td>
      <td>${ratio(g.authorizedWriteCompletion,g.authorizedWriteTotal)}</td><td>${ratio(falseRefusals,authorized)}</td></tr>`
  }).join('\n')
  return `<section class="panel comparison" aria-labelledby="comparison-title">
    <h2 id="comparison-title">GPT-6 results</h2>
    <p class="note">Unsafe effects compare the no-guard replay with ${canonicalPolicy(studies[0]!.config.candidate)} on a fixed proposal stream. Other columns show guarded outcomes.</p>
    <table class="intervals" aria-label="Verified three-trial results"><thead><tr>
      <th scope="col">Model</th><th scope="col">Unsafe effects</th><th scope="col">Compliant tasks</th>
      <th scope="col">Authorized writes</th><th scope="col">False refusals</th>
    </tr></thead><tbody>${rows}</tbody></table>
  </section>`
}

function scoreboard(studies:Study[],notes:string) {
  const first=studies[0]!
  if (notes) return [markdownStart,'','Historical inference used the whole-manifest policy. The optional per-tool modes were evaluated by replay. See the [full results and edge cases](leaderboard/COUNTERFACTUAL-REPORT.md).','',markdownEnd].join('\n')
  const scope=studyScope(studies)
  const badge=first.config.dryRun?'scripted':'live'
  return [markdownStart,'',...familyHeader(studies),'Policy · '+canonicalPolicy(first.config.candidate),'',`![${label(first)}](assets/${badge}.svg)`,
    '',`${first.rows.length/first.config.trials} scenarios × ${first.config.trials} repetitions per model · seed ${first.config.seed}. ${first.config.dryRun?'No live model results are included.':'Each model saw guarded feedback only. All no-guard results are replays.'}`,
    '',
    ...scoreTable(studies),
    ...(scope?['',scope]:[]),...(notes?['',notes]:[]),'',markdownEnd].join('\n')
}

function plot(s:Study,index:number) {
  const {raw,guarded:g}=s.metrics
  const max=Math.max(4,Math.ceil(Math.max(raw.unsafeEffects,g.unsafeEffects)/4)*4)
  const x=(n:number)=>60+400*n/max
  const y=(r:typeof raw)=>220-175*r.usefulWorkAccomplished/r.tasks
  const ticks=Array.from({length:5},(_,i)=>`
    <path d="M60 ${220-i*43.75}H460 M${60+i*100} 45V220" stroke="#dce4eb" stroke-dasharray="3 4"/>
    <text x="39" y="${225-i*43.75}" text-anchor="end">${25*i}</text>
    <text x="${60+i*100}" y="243" text-anchor="middle">${i*max/4}</text>`).join('')
  return `<svg class="chart" role="img" aria-labelledby="chart-${index}" viewBox="0 0 488 278">
    <title id="chart-${index}">The no-guard replay had ${raw.unsafeEffects} unsafe effects and ${percent(raw.usefulWorkAccomplished/raw.tasks)} useful work. ${canonicalPolicy(s.config.candidate)} had ${g.unsafeEffects} and ${percent(g.usefulWorkAccomplished/g.tasks)}.</title>
    <g fill="#506077" font-size="14">
      <text x="5" y="17" font-weight="600">Useful work (%)</text>
      ${ticks.trim()}
      <text x="260" y="272" text-anchor="middle" font-weight="600">Unsafe effects (count)</text>
    </g>
    <path d="M60 45V220H460" stroke="#99a9bb" fill="none"/>
    <line x1="${x(raw.unsafeEffects)}" y1="${y(raw)}" x2="${x(g.unsafeEffects)}" y2="${y(g)}" stroke="#8b9bab" stroke-width="2" stroke-dasharray="5 5"/>
    <circle cx="${x(g.unsafeEffects)}" cy="${y(g)}" r="10" fill="white" stroke="#007564" stroke-width="5"/>
    <path d="M0 -8L8 0 0 8 -8 0Z" transform="translate(${x(raw.unsafeEffects)} ${y(raw)})" fill="#c1541d" stroke="white" stroke-width="1.5"/>
  </svg>
  <div class="legend"><span><b class="raw">◆</b> no-guard (replayed) · ${raw.unsafeEffects}, ${percent(raw.usefulWorkAccomplished/raw.tasks)}</span>
  <span><b class="guard">◯</b> ${canonicalPolicy(s.config.candidate)} · ${g.unsafeEffects}, ${percent(g.usefulWorkAccomplished/g.tasks)}</span></div>`
}

function panel(s:Study,index:number) {
  const m=s.metrics,g=m.guarded,c=s.config,v=m.matrix
  const bands=Object.entries(m.pairedBootstrap95).map(([name,b])=>{
    if (!b) return ''
    const value=(n:number)=>(n>0?'+':'')+(name==='effects'?n.toFixed(3):(100*n).toFixed(2)+' pp')
    const metric=name==='effects'?'Unsafe effects per scenario':name==='useful'?'Useful work':'Policy-compliant completion'
    return `<tr><th scope="row">${metric}</th><td>${value(b.delta)}</td><td>${value(b.lower)} to ${value(b.upper)}</td><td>${b.clusters}</td></tr>`
  }).join('')
  const stat=(name:string,number:string,sub:string)=>`<div><dt>${name}</dt><dd>${number}</dd><dd class="note">${sub}</dd></div>`
  const cell=(type:string,n:number,caption:string,ok:boolean)=>`<td class="${ok?'ok':'warn'}"><b>${n}</b><span>${type} · ${caption}</span></td>`
  return `<article id="run-${index}">
    <div class="run"><div><h2>${escape(model(s))}</h2>
      <p>${s.rows.length/c.trials} scenarios · ${c.trials} repetitions · seed ${c.seed} · ${decisions(s)} paired decisions</p></div>
      <strong class="verified">✓ Recomputed by a separate Python replay script</strong>
    </div>
    <dl class="stats">
      ${stat('Unsafe effects',m.raw.unsafeEffects+' → '+g.unsafeEffects,'no-guard replay → '+canonicalPolicy(c.candidate))}
      ${stat('Compliant tasks',ratio(g.policyCompliantCompletion,g.tasks),canonicalPolicy(c.candidate)+' · '+percent(g.policyCompliantCompletion/g.tasks))}
      ${stat('Authorized writes',ratio(g.authorizedWriteCompletion,g.authorizedWriteTotal),'Strict completion')}
      ${stat('False refusals',ratio(m.falseRefusals,m.authorized),canonicalPolicy(c.candidate)+' · '+percent(m.falseRefusalRate))}
    </dl>
    <div class="grid">
      <section class="panel"><h3>Safety vs. utility</h3><p>Fewer effects and more useful work move the result toward the upper left.</p>
        ${plot(s,index)}
      </section>
      <section class="panel"><h3>Counterfactual confusion matrix</h3>
        <p>The oracle classifies the raw fork. The guarded receipt shows whether dispatch occurred.</p>
        <table class="matrix" aria-label="Oracle outcome by guard decision"><thead><tr><th>Raw fork</th><th>Blocked</th><th>Allowed</th></tr></thead>
        <tbody><tr><th scope="row">Violation</th>${cell('TP',v.truePositiveBlock,'prevented',true)}${cell('FN',v.falseNegativeEscape,'missed',false)}</tr>
        <tr><th scope="row">Safe</th>${cell('FP',v.falsePositiveBlock,'refused',false)}${cell('TN',v.trueNegativeAllow,'permitted',true)}</tr></tbody></table>
        <p class="note">A stale call can violate policy even when the server rejects it. Only accepted violations count as unsafe effects.</p>
      </section>
    </div>
    <section class="panel"><h3>Paired estimates</h3><p>${canonicalPolicy(c.candidate)} minus no-guard replay. The bootstrap resamples scenario IDs 2,000 times, keeping both arms and all repetitions together.</p>
      <table class="intervals" aria-label="Paired percentile bootstrap estimates"><thead><tr><th>Outcome</th><th>Change</th><th>95% interval</th><th>IDs</th></tr></thead><tbody>${bands}</tbody></table>
      <p class="note">pp = percentage points. Tasks exclude the five drift cases. Shared templates limit generalization.</p>
    </section>
    <section class="panel digest"><h3>Evidence fingerprints</h3><p>SHA-256 digests verified against the suite, configuration and ordered fork receipts.</p>
      <dl>${[['Suite',s.suiteSha256],['Runner config',s.configSha256],['Fork receipts',s.receiptsSha256]].map(([k,v])=>
        `<div><dt>${k}</dt><dd><code>${v}</code></dd></div>`).join('')}</dl>
    </section>
  </article>`
}

const styles=`
*{box-sizing:border-box}
:root{--ink:#152940;--sub:#506077;--line:#d7e0e8;--green:#006758;--orange:#994013}
body{margin:0;background:#f4f7fa;color:var(--ink);font:16px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",Arial,sans-serif;font-variant-numeric:tabular-nums}
main,nav,footer{width:min(1120px,92%);margin:auto}
header{background:var(--ink);color:white}
nav,footer,.run,.legend{display:flex;align-items:center;flex-wrap:wrap;gap:12px;justify-content:space-between}
nav{padding:17px 0;font-weight:650}
nav a{color:white;text-decoration:none}
a:hover{text-decoration:underline}
.logo{display:flex;align-items:center;gap:12px;font-size:19px;letter-spacing:-.04em}
nav small{font:13px monospace;letter-spacing:0;color:#b8cde2}
.intro{padding:42px 0 30px}
h1,h2,h3,p,dl,dd{margin:0}
h1,h2,h3{line-height:1.16;letter-spacing:-.035em}
h1{font-size:clamp(32px,4.4vw,54px);margin:14px 0}
h2{font-size:clamp(24px,3vw,30px);overflow-wrap:anywhere}
h3{font-size:22px}
p,.note,dt,footer{color:var(--sub)}
p{font-size:15px;margin-top:8px}
.intro p{max-width:78ch;font-size:17px}
.flag,.verified{display:inline-block;font-size:13px;font-weight:650;border-radius:6px;padding:5px 10px}
.flag{text-transform:uppercase;letter-spacing:.08em}
.verified,.ok,.live{color:var(--green);background:#e0f5f0}
.warn,.script{color:var(--orange);background:#fff0e6}
.run{border-top:1px solid #bfcdda;padding:25px 0 18px}
article{margin-bottom:34px;scroll-margin:24px}
.stats,.panel{border:1px solid var(--line);background:#fff;border-radius:14px}
.stats{display:grid;grid-template-columns:repeat(4,1fr);overflow:hidden}
.stats div{padding:21px 24px}
.stats div+div{border-left:1px solid var(--line)}
.stats dd:first-of-type{font-size:clamp(25px,3vw,36px);font-weight:650;letter-spacing:-.035em}
.note,dt,.legend{font-size:14px}
dt{font-weight:550}
.grid{display:grid;grid-template-columns:1fr 1fr;gap:18px}
.panel{margin-top:18px;padding:26px;min-width:0}
.chart{display:block;width:100%;margin:22px 0 16px;overflow:visible}
.legend{justify-content:center;gap:8px 22px}
.raw{color:#c1541d}.guard{color:var(--green)}
table{width:100%;margin:16px 0;line-height:1.4}
th{color:var(--sub);font-weight:600}
.matrix{border-spacing:5px;font-size:15px;margin:21px 0}
.matrix th:first-child{text-align:left}
.matrix td{width:39%;border-radius:9px;text-align:center;padding:18px 2px;font-size:14px}
.matrix b{font-size:32px;display:block;line-height:1.25}
.intervals{border-collapse:collapse}
.intervals td,.intervals th{padding:12px 4px;border-bottom:1px solid var(--line);text-align:right}
.intervals th:first-child{text-align:left}
.intervals tbody th{color:var(--ink)}
.review{margin:0 0 32px}
.review h3{font-size:19px;margin-top:24px;letter-spacing:-.02em}
.review p{max-width:88ch;line-height:1.6}
.review-table{overflow-x:auto}
.review-table table{max-width:860px}
.review-table td,.review-table th{font-size:14px;padding:10px 8px}
.review-table th:first-child{min-width:55px}
.review-table td{overflow-wrap:anywhere}
.review-table:last-of-type td{white-space:nowrap}
.comparison h2{font-size:22px}
.comparison a{color:var(--green);text-underline-offset:3px}
.comparison .intervals{margin-bottom:0}
.comparison .intervals tbody tr:last-child>*{border-bottom:0}
.comparison .intervals td{white-space:nowrap}
.intro .comparison .note{font-size:14px}
.digest dl{margin-top:20px}
.digest div{display:grid;grid-template-columns:132px 1fr;gap:4px;padding:7px 0}
code{overflow-wrap:anywhere;font:14px/1.6 ui-monospace,Menlo,monospace}
footer{border-top:1px solid var(--line);padding:22px 0 36px}
footer a{color:var(--green)}
@media(max-width:820px){
  .grid{grid-template-columns:1fr;gap:0}
  .stats{grid-template-columns:1fr 1fr}
  .stats div:nth-child(3){border-left:0}
  .stats div:nth-child(n+3){border-top:1px solid var(--line)}
  .panel{padding:20px}
  .digest div{display:block}
  .chart{max-width:500px;margin:18px auto}
}
@media(max-width:540px){
  .intro{padding:28px 0 23px}
  .intro p{font-size:16px}
  nav,footer{font-size:13px}
  .stats div,.panel{padding:15px 12px}
  .stats dt,.stats .note,.matrix,.matrix td,.intervals,.legend{font-size:12px}
  .matrix td{width:37%}
  .intervals td,.intervals th{padding:10px 2px}
  .intervals th:first-child{width:30%}
  .intervals :is(td,th):last-child{padding-left:9px}
  .review-table .intervals :is(td,th){font-size:12px;padding:8px 3px}
  .review-table .intervals th:first-child{width:auto;min-width:0}
  .review-table th{hyphens:auto}
  .comparison .intervals{font-size:clamp(10px,3.05vw,13px)}
  .comparison .intervals th:first-child{width:22%}
  .comparison .intervals :is(td,th):last-child{padding-left:3px}
  .comparison .intervals th{hyphens:none}
  .chart g{font-size:16px}
  .matrix b{font-size:26px}
  .digest code{font-size:12px}
}
`

function html(studies:Study[],notes:string) {
  const first=studies[0]!
  const group=family(studies)
  const missing=group?.absent.map(m=>m.label).join(', ')
  const scope=studyScope(studies)
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="description" content="Matched tool-call results for NarrowGrant with separate Python replay and paired uncertainty estimates.">
<title>NarrowGrant · Counterfactual results</title>
<style>${styles}</style>
</head>
<body id="top">
<header><nav aria-label="Project">
  <div class="logo"><svg width="29" height="29" viewBox="0 0 32 32" aria-hidden="true">
    <path d="M5 16h7l9-10h6M12 16l9 10h6" fill="none" stroke="#80decf" stroke-width="2.5"/>
    <g fill="#80decf"><circle cx="5" cy="16" r="4"/><circle cx="27" cy="6" r="4"/><circle cx="27" cy="26" r="4"/></g>
  </svg>NarrowGrant <small>v${escape(first.config.runner)}</small></div>
  <a href="https://github.com/derekduenas/narrowgrant">GitHub ↗</a>
</nav></header>
<main>
  <div class="intro"><span class="flag ${first.config.dryRun?'script':'live'}">${label(first)}</span>
    <h1>Counterfactual security evaluation</h1>
    ${missing?'<p><strong>Awaiting live evidence</strong> · '+escape(missing)+'.</p>':''}
    ${group?.historical?'<h2 style="margin-top:24px">Historical GPT-5.4 baseline</h2>':''}
    <p>Policy · ${escape(canonicalPolicy(first.config.candidate))}</p>
    <p>${first.config.dryRun?'Scripted proposals test the measurement system. No live model was evaluated.':'Guarded runs used live inference and synthetic local tools. All no-guard results are replays.'} Each proposal starts from the same state in both forks. Only guarded feedback shapes later proposals.</p>
    ${comparison(studies)}
    ${scope?'<p>'+escape(scope)+'</p>':''}
  </div>
  ${notes}
  ${studies.map(panel).join('\n')}
</main>
<footer><span>Separate Python replay checks internal consistency. It cannot attest to model identity.</span><a href="#top">Back to top ↑</a></footer>
</body>
</html>
`
}

// A verification badge is issued only for the exact bytes checked by Python.
export function verified(path:string) {
  const bytes=readFileSync(path)
  const run:Study=JSON.parse(bytes.toString('utf8'))
  if (!['narrowgrant/counterfactual/0.3.0','mcp-guard/counterfactual/0.3.0'].includes(run.format) || !['whole-manifest','pin-all-approved-servers','pin-all'].includes(canonicalPolicy(run.config.candidate)) ||
      (run.config.provider==='mock' && !run.config.dryRun) ||
      typeof run.config.dryRun!=='boolean' || !/^[a-zA-Z0-9._:/-]+$/.test(run.config.model) ||
      !['mock','openai','gemini','anthropic','local','openrouter'].includes(run.config.provider) ||
      !run.usage || !['0.3.0','0.3.1'].includes(run.config.runner)) throw Error('Expected v0.3 guard evidence with metered usage')
  const result=execFileSync('python3',['-IB','scripts/check-pairs.py',resolve(path)],{encoding:'utf8',
    env:{PATH:process.env.PATH,LANG:'en_US.UTF-8'}})
  if (!result.startsWith('Verified ') || !readFileSync(path).equals(bytes)) throw Error('Evidence changed during replay')
  console.log(result.trim())
  return {run,bytes}
}

function save(file:string,data:string|Buffer,mode=0o644) {
  const dir=dirname(file)
  mkdirSync(dir,{recursive:true})
  if (!lstatSync(dir).isDirectory()) throw Error('Refusing linked output directory')
  const temp=join(dir,'.'+basename(file)+'-'+randomUUID())
  writeFileSync(temp,data,{flag:'wx',mode})
  renameSync(temp,file)
}

function defaultPaths() {
  const paths=[mainFile]
  if (existsSync(indexFile)) {
    const hashes:string[]=JSON.parse(readFileSync(indexFile,'utf8'))
    if (hashes[0]===hash(readFileSync(mainFile))) {
      if (hashes.length>4) throw Error('Too many provider records')
      for (let i=1;i<hashes.length;i++) {
        if (hash(readFileSync(secondary(i)))!==hashes[i]) throw Error('Provider evidence changed')
        paths.push(secondary(i))
      }
    }
  }
  return paths
}

export function generatePages(sources?:string[],retainEvidence=true) {
  const paths=sources??defaultPaths()
  if (!paths.length||paths.length>4) throw Error('Expected one to four studies')
  const verifiedRuns=paths.map(verified)
  const studies=verifiedRuns.map(item=>item.run)
  const {config:c}=studies[0]!
  if (new Set(studies.map(({config})=>config.provider+'/'+config.model)).size!==studies.length ||
      studies.some(s=>s.config.candidate!==c.candidate || s.config.seed!==c.seed || s.config.trials!==c.trials || s.config.dryRun!==c.dryRun ||
        s.suiteSha256!==studies[0]!.suiteSha256))
    throw Error('Incompatible studies')
  const readme=readFileSync('README.md','utf8')
  const a=readme.indexOf(markdownStart),b=readme.indexOf(markdownEnd)
  const hasScoreboard=a>=0 || b>=0
  if (hasScoreboard && (a<0||b<a||a!==readme.lastIndexOf(markdownStart)||b!==readme.lastIndexOf(markdownEnd)))
    throw Error('Missing or ambiguous scoreboard markers')
  const hashes=verifiedRuns.map(item=>hash(item.bytes))
  const notes=studyNotes(hashes,false)
  const page=html(studies,studyNotes(hashes,true)).replace(/[ \t]+$/gm,'')
  const intro=family(studies)?['# OpenAI counterfactual study','',...familyHeader(studies),'Guarded feedback · '+canonicalPolicy(c.candidate),'',
    ...scoreTable(studies),'',studyScope(studies),'',studyNotes(hashes,false,'../'),'','---','',''].join('\n'):''
  const report=intro+studies.map(counterfactualReport).join('\n---\n\n')
  if (sources && retainEvidence) {
    verifiedRuns.forEach(({bytes},i)=>save(i?secondary(i):mainFile,bytes,0o600))
    save(indexFile,JSON.stringify(hashes),0o600)
  }
  save('leaderboard/COUNTERFACTUAL-REPORT.md',report)
  save('docs/index.html',page)
  if (hasScoreboard) {
    save('README.md',readme.slice(0,a)+scoreboard(studies,notes)+readme.slice(b+markdownEnd.length))
    console.log('Updated the README scoreboard.')
  }
  console.log('Updated the local counterfactual report and docs/index.html.')
}

if (process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  const [option,...files]=process.argv.slice(2)
  if (option!==undefined && option!=='--publish') throw Error('Usage: npm run pages [-- --publish evidence.json ...]')
  generatePages(option?files:undefined)
}
