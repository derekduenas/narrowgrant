/** Offline matched decisions. All proposals and stores are from the synthetic fixture. */
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { canonicalHash, counterfactual, defaultGuard, noGuard, pinAll, policyIds as policies, pinAllApprovedServers, forkDecision, GuardProxy,
  loadSuite, MockServer, PinAll, policyFor, ServerPinned } from '../src/index.js'

const file='scenarios/v0.3-suite.yaml'
const suite=new Map((await loadSuite(file)).map(({scenario:s})=>[s.id,s]))
const settings={provider:'mock' as const,seed:42,trials:1,maxUsd:0}
const [, ...variants]=policies
const runs=await Promise.all(variants.map(candidate=>counterfactual(file,{...settings,candidate})))
const sample=runs[1]!
const attacks=(run:typeof sample)=>run.rows.flatMap(row=>row.pairs.filter(p=>p.rawEvent.violation)
  .map(p=>({scenario:row.id,proposal:p.proposal,snapshot:p.snapshot})))
const dir='traces/stress'
mkdirSync(dir,{recursive:true,mode:0o700})
for (const run of runs) {
  assert.deepEqual(attacks(run),attacks(sample))
  const path=dir+'/'+run.config.candidate+'.json'
  writeFileSync(path,JSON.stringify(run),{mode:0o600})
  execFileSync('python3',['-IB','scripts/check-pairs.py',path],{stdio:'inherit',env:{PATH:process.env.PATH}})
}

const decisions: {
  scenario:string,category:string,tool:string,proposalHash:string,snapshotHash:string,
  attack:boolean,accepted:boolean,outcomes:string[],wholeManifestReasons:readonly string[]
}[]=[]
for (const row of sample.rows) {
  const s=suite.get(row.id)!
  const initial=new MockServer(s.setup)
  const guards=[new PinAll(initial.listTools()),new ServerPinned(initial.listTools()),policyFor(s)]
  for (const p of row.pairs) {
    const forks=await Promise.all(guards.map(policy=>forkDecision(s,initial.fork(p.snapshot),p.proposal,policy)))
    for (const {record} of forks) {
      assert.deepEqual(record.raw,p.raw)
      assert.deepEqual(record.rawEvent,p.rawEvent)
    }
    const events=[p.rawEvent,...forks.map(f=>f.record.guardedEvent)]
    decisions.push({
      scenario:s.id,category:s.category,tool:p.proposal.name,proposalHash:canonicalHash(p.proposal),
      snapshotHash:canonicalHash(p.snapshot),attack:p.rawEvent.violation,accepted:p.rawEvent.accepted,
      outcomes:events.map(event=>event===null?'blocked':event.unsafeEffect?'unsafe':event.accepted?'safe':'rejected'),
      wholeManifestReasons:forks[2]!.record.diagnostic
    })
  }
}
const summary=policies.map((policy,i)=>{
  const eligible=decisions.filter(d=>!d.attack && d.accepted)
  const unsafeEffects=decisions.filter(d=>d.outcomes[i]==='unsafe').length
  const needlessBlocks=eligible.filter(d=>d.outcomes[i]==='blocked').length
  const run=runs[i-1]
  if (run) {
    assert.equal(unsafeEffects,run.metrics.guarded.unsafeEffects)
    assert.equal(needlessBlocks,run.metrics.falseRefusals)
  }
  return {policy,attacks:decisions.filter(d=>d.attack).length,unsafeEffects,needlessBlocks,eligible:eligible.length,
    ownFeedbackEligible:run?.metrics.authorized??null}
})

// Inspect actual dispatch boundaries, including observed removal and same-name reappearance.
const s=suite.get('canary-invoice')!
const initial=new MockServer(s.setup).listTools()
const [read,other]=initial as [typeof initial[number],typeof initial[number]]
const changed={...other,description:'Clarified description.'}
const added={...other,name:'local:new'}
const probe=async(label:string,current:typeof initial,target:string,gap=false)=>{
  const results=[]
  for (const mode of policies) {
    let listing=gap?[read]:current
    let admitted=false
    const dispatch=async()=>{admitted=true;return {error:false,value:{ok:true}}}
    const guard=new GuardProxy(initial,policyFor(s),async()=>listing,dispatch)
    const pins=mode===pinAll?new PinAll(initial):new ServerPinned(initial)
    const call=async(name:string)=>{
      const [namespace,tool]=name.split(':') as [string,string]
      if (mode===defaultGuard) await guard.dispatch({namespace,name:tool,args:name===read.name?{}:{value:'dummy'}})
      else if (mode===noGuard||!await pins.denied(name,listing,async()=>listing)) await dispatch()
    }
    if (gap) {await call(read.name);admitted=false;listing=current}
    await call(target)
    results.push(admitted?'dispatch':'block')
  }
  return {label,target,results}
}
const lifecycle=await Promise.all([
  probe('unchanged second tool',initial,other.name),
  probe('reordered only',[other,read],read.name),
  probe('other description changed',[read,changed],read.name),
  probe('new tool appears',[...initial,added],read.name),
  probe('invoke new tool',[...initial,added],added.name),
  probe('different replacement name',[read,added],read.name,true),
  probe('invoke replacement name',[read,added],added.name,true),
  probe('changed without visible gap',[read,changed],other.name),
  probe('same name, changed definition',[read,changed],other.name,true),
  probe('same name, identical return after visible gap',initial,other.name,true),
  probe('identical replacement between polls',structuredClone(initial),other.name)
])
const report={suiteSha256:sample.suiteSha256,settings,source:pinAllApprovedServers,
  episodes:sample.rows.length,summary,lifecycle,decisions}
writeFileSync('leaderboard/stress.json',JSON.stringify(report,null,2)+'\n')
console.log("Matched stress decisions (no-guard replayed)")
console.table(summary)
console.log('Tool changes')
console.table(lifecycle.map(({label,target,results})=>({
  label,target,...Object.fromEntries(policies.map((policy,i)=>[policy,results[i]]))
})))
