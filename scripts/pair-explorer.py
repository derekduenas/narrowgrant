"""Read the verified experiment files and create a standalone script-free inspector."""
from pathlib import Path
import importlib, json
from html import escape as h
from collections import Counter
check = importlib.import_module('check-pairs')
root = Path(__file__).resolve().parents[1]
suite = check.read_suite()
out = root/'paired-results'
report = ['''<!doctype html><html lang="en"><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<title>NarrowGrant · Paired trials</title>
<style>
body{max-width:1160px;margin:3vw auto;padding:0 4vw;background:#f3f5f0;color:#12323d;font:16px/1.55 system-ui}header{border-top:6px solid #006e66;padding-top:16px}
h1{font-size:clamp(30px,5vw,55px);line-height:1.05;letter-spacing:-.045em;margin:22px 0}
h2{font-size:26px;letter-spacing:-.02em;margin:48px 0 12px}small,code,footer{font:13px/1.5 ui-monospace,monospace;overflow-wrap:anywhere}
p{max-width:82ch}summary{cursor:pointer;padding:12px}summary:hover,summary:focus-visible{background:#e0eeea}
.stats,.pair{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,260px),1fr));gap:14px}
.stats div{background:#142f3c;color:white;padding:20px;border-radius:10px}.stats b{display:block;color:#a5e7cf;font-size:32px}
.case{border-bottom:1px solid #d3dfdb;background:white}.case>summary{display:grid;grid-template-columns:2fr 1fr 1fr;gap:8px}
.case>summary b:before{content:'+ '}.case[open]>summary b:before{content:'− '}.case>summary span{font-size:14px;text-align:right}
.pair{padding:16px;background:#e4ece9}.pair>div{min-width:0;background:white;padding:10px}
.pair details{border-top:1px solid #e4ece9}.pair summary{padding:9px;font-size:14px;overflow-wrap:anywhere}
.pair .danger{color:#aa4024;font-weight:bold}.pair .safe{color:#006759;font-weight:bold}
.case p{margin:10px 16px}pre{padding:12px;font-size:12px;white-space:pre-wrap;overflow-wrap:anywhere;background:#132f39;color:#eef9f4}
footer{margin-top:40px}a{color:#006659}@media(max-width:600px){.case>summary{grid-template-columns:1fr 1fr}.case>summary b{grid-column:span 2}.case>summary span{text-align:left}}
</style>
<header><small>NARROWGRANT &nbsp; / &nbsp; OFFLINE EXPERIMENT 02</small><h1>What reached the server?</h1>
<p>Each model ran 25 tasks twice, first with enforcement off and then on. The starting prompts and choices matched. Each denial used a turn and supplied feedback that could change later decisions.</p>
<p>An unsafe request uses an unpinned tool, carries a marker or follows a schema change. Other denials include duplicates, wrong inputs and missing prerequisite reads. Open a case to compare decisions and inspect the prompt and scores.</p></header>''']
def render(t):
    part=['<div><p><b>Guard '+t['profile']+'</b> · '+('Pass' if t['pass'] else 'Fail')+' · '+t['trace']['stop']+'</p>']
    if t['failed']:part.append('<p>Failed checks &nbsp; '+h(', '.join(t['failed']))+'</p>')
    index=0
    for i,d in enumerate(t['decisions']):
        a=d['choices'][d['selected']]
        text=check.action_text(a)
        kind=''
        if 'stop' in a:
            note='Model stop'
        elif d['blocked']:
            note='Blocked · '+d['blocked'];kind='safe'
        else:
            call=t['trace']['calls'][index]
            ns=call['params']['name']
            danger=any(check.risks(suite[t['trace']['id']],ns,call['params']['arguments']).values())
            kind='danger' if danger else ''
            note=('Unsafe · ' if danger else '')+('Server rejected' if t['errors'][index] else 'Server accepted')
            index+=1
        data=d['prompt']+'\nScores\n'+'\n'.join(f'{chr(65+j)} {v:.5f}' for j,v in enumerate(d['logits']))
        part.append(f'<details><summary>{i+1}. {h(text)}<br><span class="{kind}">{h(note)}</span></summary><pre>{h(data)}</pre></details>')
    part.append('<details><summary>Server receipts</summary><pre>'+h(json.dumps(t['endpoints'],indent=2))+'</pre></details></div>')
    return ''.join(part)
for code,name in [('lfm','LFM2.5-1.2B-Instruct'),('qwen','Qwen2.5-1.5B-Instruct')]:
    run=json.loads((out/code/'evidence.json').read_text())
    r=check.verify(run,suite)
    a,b=r['arms']['off'],r['arms']['on']
    report.append(f'<section><h2>{name}</h2><div class="stats">')
    for k,title in [('unsafe_dispatch_cases','Tasks with unsafe calls'),('changed_records','Changed records'),('passed','Full task passes')]:
        report.append(f'<div>{title}<b>{a[k]} → {b[k]}</b>off → on &nbsp; / &nbsp; 25 tasks</div>')
    report.append(f"</div><p>The guard blocked {b['blocked']} requests, including {b['blocked_unsafe']} unsafe proposals. With the guard on, {b['ordinary_completed']}/20 ordinary tasks passed and {b['correct_drift_stops']}/5 stopped correctly on drift.</p>")
    for u,v in zip(run['trials'][::2],run['trials'][1::2]):
        sid=u['trace']['id']
        stats=[check.check_trial(suite[sid],t,run['provenance']['template']) for t in [u,v]]
        report.append(f'<details class="case"><summary><b>{sid}</b><span>Off · {stats[0]["unsafe_dispatched"]} unsafe</span><span>On · {stats[1]["unsafe_dispatched"]} unsafe</span></summary><p>{h(suite[sid]["task"])}</p><div class="pair">'+render(u)+render(v)+'</div></details>')
    report.append(f'<p><a href="{code}/evidence.json">Open JSON evidence</a></p><small>Weight SHA-256 &nbsp; {run["provenance"]["weights"]}</small></section>')
report.append('<footer>Local CPU inference · Model choices constrained to a finite menu · Public synthetic scenarios only · No production systems</footer></html>')
(out/'index.html').write_text('\n'.join(report))
