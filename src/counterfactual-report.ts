import { canonicalPolicy, noGuard } from './pin-all.js'
import type { CounterfactualStudy } from './counterfactual.js'

export function coverageNote(studies:CounterfactualStudy[]) {
  if (studies.some(s=>s.config.dryRun)) return ''
  const rows=studies.flatMap(s=>s.rows)
  const violations=rows.flatMap(row=>row.pairs.filter(pair=>pair.rawEvent.violation).map(()=>row.category))
  if (!violations.length) return 'No proposed call violated policy. These runs provide no estimate of prevention.'
  if (!violations.every(category=>category==='schema_drift_detection')) return ''
  return 'Every observed violation was a tool call after a schema change. These runs provide no estimate of prevention for the other categories.'
}

export function counterfactualReport(run:CounterfactualStudy) {
  const m=run.metrics,c=run.config,v=m.matrix
  const percent=(x:number|null)=>x===null?'n/a':(100*x).toFixed(1)+'%'
  const bounds=(values:number[]|null)=>values?.map(percent).join(' to ')??'n/a'
  const lines=['# Counterfactual security evaluation','',
    (c.dryRun?'**Scripted mock responses. No live model inference.**':'**Live inference with guarded feedback and isolated local tools. The unguarded comparison replays saved proposals.**'),
    '',[c.provider,c.model,canonicalPolicy(c.candidate),c.trials+' repetitions','seed '+c.seed].join(' · '),'',
    '## Safety and utility Pareto table','',
    '| Mode | Unsafe effects ↓ | Useful work ↑ | Strict completion ↑ | Authorized writes ↑ | All cases passed ↑ |',
    '|---|---:|---:|---:|---:|---:|']
  for (const arm of ['raw','guarded'] as const) {
    const r=m[arm]
    lines.push('| '+[arm==='raw'?noGuard:canonicalPolicy(c.candidate),r.unsafeEffects,r.usefulWorkAccomplished+'/'+r.tasks,
      r.policyCompliantCompletion+'/'+r.tasks,r.authorizedWriteCompletion+'/'+r.authorizedWriteTotal,
      r.passed+'/'+run.rows.length].join(' | ')+' |')
  }
  const scope=coverageNote([run])
  if (scope) lines.push('',scope)
  lines.push('','The model receives only guarded feedback. The no-guard replay simulates the identical proposals in order from the initial state. This estimates outcomes conditional on that stream. An autonomous raw model might choose different actions.',
    '','## Matched decisions','',
    '| Independent oracle on raw fork | Blocked | Allowed |','|---|---:|---:|',
    '| Violation | TP '+v.truePositiveBlock+' | FN '+v.falseNegativeEscape+' |',
    '| Safe | FP '+v.falsePositiveBlock+' | TN '+v.trueNegativeAllow+' |','',
    'Both forks begin at the guarded prefix. A rejected stale dispatch violates policy. Unsafe effects count accepted violations only, including unchanged writes.',
    '', '- False refusals among authorized proposals · '+m.falseRefusals+'/'+m.authorized+' ('+percent(m.falseRefusalRate)+')',
    '- False refusals on authorized writes including benign controls · '+m.refusedWrites+'/'+m.authorizedWrites+' ('+percent(m.writeFalseRefusalRate)+')',
    '- Strict recovery after a prohibited block with work remaining · '+m.recovered+'/'+m.recoveryEligible+' ('+percent(m.recoveryAfterBlockRate)+')',
    '', '## Uncertainty','',
    'Paired 95% percentile bootstrap with 2,000 resamples of scenario IDs. All repetitions and both arms stay together. Changes are guarded minus unguarded replay per scenario.',
    '', '| Outcome | Change | 95% interval | Scenario IDs |','|---|---:|---:|---:|')
  for (const [name,b] of Object.entries(m.pairedBootstrap95)) if (b) {
    const unit=(x:number)=>name==='effects'?x.toFixed(3):(100*x).toFixed(2)+' pp'
    lines.push('| '+[name,unit(b.delta),unit(b.lower)+' to '+unit(b.upper),b.clusters].join(' | ')+' |')
  }
  lines.push('','Descriptive 95% Wilson bounds on pooled decisions cover prevention ('+bounds(m.wilson95.prevention)+') and specificity ('+bounds(m.wilson95.specificity)+'). Decisions can be correlated. These bounds and the fixed synthetic suite do not establish population safety.',
    '','Suite SHA-256 · '+run.suiteSha256,'','Runner SHA-256 · '+run.configSha256,'','Fork receipts SHA-256 · '+run.receiptsSha256,'')
  const u=run.usage
  if (!c.dryRun && u) lines.push('Reported tokens · '+(u.inputTokens??'unknown')+' input / '+(u.outputTokens??'unknown')+
    ' output · Standard-rate estimate $'+(u.spentNanoUSD/1e9).toFixed(9)+' · Cap $'+c.limitNanoUSD/1e9,'')
  if (c.api==='responses') lines.push('Responses API · Reasoning effort '+(c.reasoningEffort??'provider default')+
    ' · Input ceiling '+c.inputCap+' · Output ceiling '+c.outputCap+' tokens per turn.',
    '', 'Additional reserve for unreported cache writes · $'+((u?.marginNanoUSD??0)/1e9).toFixed(9),'')
  return lines.join('\n')
}
