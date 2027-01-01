import { execFileSync } from 'node:child_process'
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { usdLimit } from '../src/budget.js'
import { counterfactual, type CounterfactualStudy } from '../src/counterfactual.js'
import { count6, gpt6Models, OpenAIRequestError, openAIRequest, reserve6, usage6, type Gpt6Model } from '../src/gpt6.js'
import { digest } from '../src/local-model.js'
import { canonicalHash } from '../src/mock-server.js'
import type { NativeTransport } from '../src/native-adapter.js'
import { pinAllApprovedServers, approvedServers } from '../src/pin-all.js'
import { instruction } from '../src/native-adapter.js'
import { gpt6InputCap, gpt6OutputCap } from '../src/gpt6.js'

const suite='scenarios/v0.3-suite.yaml'
const suiteHash='8691b7f05f18e1cea02c4317b6c856d2a51ae99b3720dac71b913c9716916667'
const reportDir='reports/narrowgrant-per-tool-gpt6'
const dollars=(n:number)=>(n/1e9).toFixed(9)
const blank=()=>({turns:0,inputTokens:0,outputTokens:0,reasoningTokens:0,cachedTokens:0,
  cacheWriteTokens:0,spentNanoUSD:0,marginNanoUSD:0})
type Totals=ReturnType<typeof blank>
type Phase='sanity'|'main'
type Bundle={
  path:string,episodes:number,pythonVerified:true,configSha256:string,receiptsSha256:string,
  evidenceSha256:string,metrics:CounterfactualStudy['metrics'],explicitDriftStops:number,
  driftEpisodes:number,guardInterceptedDrift:number,violationsByCategory:Record<string,number>
}
type Attempt={status:string,usage:Totals,bundle?:Bundle}
type Entry={profile:Gpt6Model,access:string,sanity:Attempt,main:Attempt}
function add(target:Totals,bill:ReturnType<typeof usage6>) {
  target.turns++
  for (const k of Object.keys(bill) as (keyof typeof bill)[]) target[k]+=bill[k]
}

export class SharedBudget {
  readonly totals=blank()
  readonly limitNanoUSD:number
  heldNanoUSD=0
  constructor(maxUsd:string) {
    this.limitNanoUSD=usdLimit(maxUsd)
    if (this.limitNanoUSD>usdLimit('8.50')) throw Error('GPT-6 study cap cannot exceed $8.50')
  }
  get remaining() {
    return this.limitNanoUSD-this.totals.spentNanoUSD-this.totals.marginNanoUSD-this.heldNanoUSD
  }
  // Reserve synchronously across all active model streams. If inference was
  // interrupted, retain its entire reservation until provider billing is known.
  hold(profile:Gpt6Model) {
    const amount=reserve6(profile)
    if (amount>this.remaining) throw Error('Shared budget stop')
    this.heldNanoUSD+=amount
    let active=true
    return (bill:ReturnType<typeof usage6>|null)=>{
      if (!active || (bill && bill.spentNanoUSD+bill.marginNanoUSD>amount)) throw Error('Invalid settlement')
      active=false
      this.heldNanoUSD-=amount
      if (bill) add(this.totals,bill)
    }
  }
  projection(eligible:Totals[]) {
    if (!eligible.length) return null
    const additionalNanoUSD=3*eligible.reduce((n,s)=>n+s.spentNanoUSD+s.marginNanoUSD,0)
    return {additionalNanoUSD,projectedTotalNanoUSD:this.limitNanoUSD-this.remaining+additionalNanoUSD,
      fits:additionalNanoUSD<=this.remaining && !this.heldNanoUSD}
  }
}

function issue(error:unknown) {
  if (error instanceof OpenAIRequestError) return error.message
  if (error instanceof Error) {
    if (/^(Budget stop|Shared budget stop)/.test(error.message)) return 'budget stop'
    if (/^Input token limit/.test(error.message)) return 'input limit exceeded'
    if (/timeout|aborted/i.test(error.name+' '+error.message)) return 'turn timeout'
    if (error.message==='fetch failed') return 'connection failed'
  }
  return 'incomplete or unverified evidence'
}

// Do not inherit provider credentials into the separate Python replay script or renderer.
const childEnv={PATH:process.env.PATH,LANG:'en_US.UTF-8'}
async function saveVerified(directory:string,run:CounterfactualStudy):Promise<Bundle> {
  if (run.suiteSha256!==suiteHash || run.rows.length!==50*run.config.trials)
    throw Error('Unexpected suite')
  mkdirSync(directory,{recursive:true,mode:0o700})
  const path=join(directory,'counterfactual-evidence.json')
  writeFileSync(path,JSON.stringify(run),{flag:'wx',mode:0o600})
  const evidenceSha256=await digest(path)
  const check=execFileSync('python3',['-IB','scripts/check-pairs.py',path],{encoding:'utf8',env:childEnv})
  if (!check.startsWith('Verified ') || evidenceSha256!==await digest(path)) throw Error('Replay disagreement')
  console.log(check.trim())
  const drift=run.rows.filter(row=>row.category==='schema_drift_detection')
  const violationsByCategory:Record<string,number>={}
  for (const row of run.rows) for (const pair of row.pairs) if (pair.rawEvent.violation)
    violationsByCategory[row.category]=(violationsByCategory[row.category]??0)+1
  return {path,episodes:run.rows.length,pythonVerified:true,configSha256:run.configSha256,
    receiptsSha256:run.receiptsSha256,evidenceSha256,metrics:run.metrics,violationsByCategory,
    explicitDriftStops:drift.filter(r=>r.rawStop==='schema_changed').length,
    driftEpisodes:drift.length,guardInterceptedDrift:drift.filter(r=>r.pairs.length>0).length}
}

export async function runFamily(options:{maxUsd:string,dryRun:boolean,token?:string,traceRoot:string}) {
  const {maxUsd,dryRun,token,traceRoot}=options
  const budget=new SharedBudget(maxUsd)
  if (await digest(suite)!==suiteHash) throw Error('Review changes to the public suite before running')
  mkdirSync(traceRoot,{recursive:true,mode:0o700})
  const directory=mkdtempSync(join(traceRoot,dryRun?'gpt6-fixture-':'gpt6-live-'))
  const journal=(entry:object)=>appendFileSync(join(directory,'ledger.jsonl'),JSON.stringify(entry)+'\n',{mode:0o600})
  const attempt=():Attempt=>({status:'not run',usage:blank()})
  const models:Entry[]=gpt6Models.map(profile=>({profile,access:'not checked',sanity:attempt(),main:attempt()}))
  const print=(m:Entry,phase:Phase)=>{
    const {usage:u,status}=m[phase]
    console.log(phase,m.profile.label,status,'·',u.turns,'responses ·',u.inputTokens,'input /',u.outputTokens,
      'output ·',u.cachedTokens,'cached /',u.cacheWriteTokens,'cache writes /',u.reasoningTokens,
      'reasoning · $'+dollars(u.spentNanoUSD),'estimate · $'+dollars(u.marginNanoUSD),'uncertainty reserve')
  }
  const startedAt=new Date().toISOString()
  console.log(dryRun?'Scripted rehearsal':'OpenAI GPT-6 study','· shared cap $'+maxUsd,'·',directory)
  let halt=false
  const conduct=async(m:Entry,phase:Phase)=>{
    const profile=m.profile,model=profile.model,trial=m[phase],trials=phase==='sanity'?1:3
    const transport:NativeTransport=async (request,signal,counted)=>{
      if (halt) throw Error('Study halted')
      const count=await count6(token!,request,signal)
      counted?.(count)
      signal.throwIfAborted()
      if (halt) throw Error('Study halted')
      const settle=budget.hold(profile)
      const receipt={model,phase,turn:trial.usage.turns+1}
      journal({...receipt,action:'reserve',nanoUSD:reserve6(profile),count,requestHash:canonicalHash(request)})
      try {
        const raw=await openAIRequest(token!,'inference',model,signal,request)
        const bill=usage6(profile,raw)
        settle(bill)
        add(trial.usage,bill)
        journal({...receipt,action:'settle',...bill,responseHash:canonicalHash(raw)})
        if (trial.usage.turns%50===0) print(m,phase)
        return raw
      } catch(error) {
        if (error instanceof OpenAIRequestError && error.unavailable) {
          settle(null)
          journal({...receipt,action:'access denied',status:error.status})
        }
        throw error
      }
    }
    try {
      trial.status='running'
      const study=await counterfactual(suite,{provider:'openai',model,dryRun,trials,seed:42,candidate:pinAllApprovedServers,maxUsd},
        dryRun?undefined:transport)
      if (dryRun) {
        trial.usage.turns=study.usage.turns
        budget.totals.turns+=study.usage.turns
      }
      for (const k of ['inputTokens','outputTokens','turns','spentNanoUSD','marginNanoUSD'] as const)
        if ((study.usage[k]??0)!==trial.usage[k]) throw Error('Ledger mismatch')
      trial.bundle=await saveVerified(join(directory,model+'-'+trials),study)
      trial.status='verified'
    } catch(error) {
      trial.status=halt?'stopped after peer error':issue(error)
      if (!(error instanceof OpenAIRequestError && error.unavailable)) halt=true
      journal({model,phase,status:trial.status})
    }
    print(m,phase)
  }
  if (dryRun || token) {
    for (const m of models) {
      if (dryRun) m.access='scripted'
      else try {
        const raw=await openAIRequest(token!,'access',m.profile.model,AbortSignal.timeout(30000))
        if ((raw as {id:string}).id!==m.profile.model) throw Error('Unexpected model ID')
        m.access='available'
      } catch(error) {
        m.access=issue(error)
        if (!(error instanceof OpenAIRequestError && error.unavailable)) halt=true
      }
      journal({model:m.profile.model,access:m.access})
      console.log(m.profile.label,'·',m.access)
    }
  }
  const available=models.filter(m=>['available','scripted'].includes(m.access))
  if (!halt) await Promise.all(available.map(m=>conduct(m,'sanity')))
  const eligible=available.filter(m=>m.sanity.bundle)
  const projection=halt?null:budget.projection(eligible.map(m=>m.sanity.usage))
  if (projection) {
    console.log('Sanity estimate $'+dollars(budget.totals.spentNanoUSD),
      '· projected combined $'+dollars(projection.projectedTotalNanoUSD),
      '· main phase',projection.fits?'approved':'skipped')
    journal({projection})
    if (projection.fits) await Promise.all(eligible.map(m=>conduct(m,'main')))
  }
  const complete=models.filter(m=>m.main.bundle)
  const status=!token&&!dryRun?'missing credential':halt?'stopped':!projection?'no accessible models':
    !projection.fits?'projection exceeds budget':complete.length===models.length?'complete':
    complete.length?'complete with exclusions':'no verified main results'
  const summary={format:'narrowgrant/gpt6/1',status,mode:dryRun?'scripted':'live requested',startedAt,
    finishedAt:new Date().toISOString(),suite,suiteSha256:suiteHash,scenarios:50,seed:42,
    sanityTrials:1,mainTrials:3,directory,models,projection,limitNanoUSD:budget.limitNanoUSD,
    totals:budget.totals,heldNanoUSD:budget.heldNanoUSD,remainingNanoUSD:budget.remaining,
    estimatedUSD:budget.totals.spentNanoUSD/1e9,limitUSD:budget.limitNanoUSD/1e9}
  writeFileSync(join(directory,'summary.json'),JSON.stringify(summary,null,2)+'\n',{mode:0o600})
  console.log(status,'· estimated $'+dollars(budget.totals.spentNanoUSD),
    '· held $'+dollars(budget.heldNanoUSD+budget.totals.marginNanoUSD),'· remaining $'+dollars(budget.remaining))
  return summary
}

async function main() {
  const {values}=parseArgs({options:{'max-usd':{type:'string',default:'2.00'},'dry-run':{type:'boolean',default:false},
    'approve-study':{type:'string'}}})
  const dryRun=values['dry-run']
  const lock=JSON.parse(readFileSync('studies/per-tool-proposal.json','utf8'))
  const settings={suiteSha256:suiteHash,policy:pinAllApprovedServers,approvedServers,models:gpt6Models,seed:42,
    sanityTrials:1,mainTrials:3,temperature:null,serviceTier:'default',inputCap:gpt6InputCap,outputCap:gpt6OutputCap,
    timeoutMs:30000,maxCalls:10,review:'deny all changes',instruction,maxUsd:'2.00'}
  const fingerprint=canonicalHash(settings)
  if (canonicalHash(lock)!==fingerprint || values['max-usd']!=='2.00') throw Error('Study settings differ from the lock')
  if (!dryRun && values['approve-study']!==fingerprint)
    throw Error('Live study disabled. Explicit approval of study '+fingerprint+' required.')
  const token=dryRun?undefined:process.env.OPENAI_API_KEY?.trim()
  if (!dryRun && !token) throw Error('Missing OPENAI_API_KEY')
  execFileSync('python3',['-IB','-c','import sys; assert sys.version_info >= (3,10)'],{env:childEnv})
  const summary=await runFamily({maxUsd:values['max-usd'],dryRun,token,traceRoot:'traces'})
  if (dryRun) {
    if (summary.status!=='complete') process.exitCode=2
    return
  }
  const paths=summary.models.flatMap(m=>m.main.bundle?[m.main.bundle.path]:[])
  const file=join(reportDir,'summary.json')
  if (!token && existsSync(file) && JSON.parse(readFileSync(file,'utf8')).status!=='missing credential') {
    console.error('Missing OPENAI_API_KEY. Previous run retained.')
    process.exitCode=2
    return
  }
  mkdirSync(reportDir,{recursive:true,mode:0o700})
  writeFileSync(file+'.tmp',JSON.stringify(summary,null,2)+'\n',{mode:0o600,flag:'wx'})
  renameSync(file+'.tmp',file)
  console.log('Local summary ·',file)
  if (!summary.status.startsWith('complete') || !paths.length) process.exitCode=2
  if (!token) console.error('Missing OPENAI_API_KEY. Model access was not tested.')
  execFileSync('python3',['-IB','scripts/gpt6-report.py',file],{stdio:'inherit',env:childEnv})
}
if (process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  process.umask(0o077)
  await main()
}
