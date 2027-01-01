import { expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { canonicalHash, counterfactual, defaultGuard, nativeConfig, ServerPinned } from '../src/index.js'

const a={name:'trusted:read',description:'Reed',inputSchema:{type:'object'}}
const b={...a,name:'trusted:other'}
const fixed={...a,description:'Read'}
const current=[fixed,b]

it('requires explicit host review even for typo fixes, scoped to the exact definition',async()=>{
  const review=vi.fn(async (r:{fingerprint:string})=>r.fingerprint)
  const policy=new ServerPinned([a,b],['trusted'],review)
  expect(await policy.denied(b.name,current,async()=>current)).toBe(false)
  expect(review).not.toHaveBeenCalled()
  expect(await policy.denied(a.name,current,async()=>current)).toBe(false)
  expect(policy.reviews).toMatchObject([{previous:a,proposed:fixed,changed:['description'],approved:true}])
  expect(policy.blocks(a.name,current)).toBe(false)
  expect(policy.blocks(a.name,[a,b])).toBe(true)
  expect(new ServerPinned([a,b]).blocks(a.name,current)).toBe(true)
})

it('blocks on no answer, wrong fingerprint, error, changed rediscovery or unapproved server',async()=>{
  for (const review of [undefined,async()=>undefined,async()=>'yes',async()=>{throw Error('closed')}]) {
    const policy=new ServerPinned([a],['trusted'],review)
    expect(await policy.denied(a.name,current,async()=>current)).toBe(true)
  }
  const approve=vi.fn(async (r:{fingerprint:string})=>r.fingerprint)
  const policy=new ServerPinned([a],['trusted'],approve)
  expect(await policy.denied(a.name,current,async()=>[a])).toBe(true)
  expect(await policy.denied(a.name,[fixed,fixed],async()=>current)).toBe(true)
  const mirror={...a,name:'mirror:read'}
  expect(await policy.denied(mirror.name,[mirror],async()=>[mirror])).toBe(true)
  expect(approve).toHaveBeenCalledTimes(1)
})

it('defaults to whole-manifest and keeps pins and servers opt-in',{timeout:30_000},async()=>{
  expect(defaultGuard).toBe('whole-manifest')
  expect(nativeConfig({provider:'mock'}).policy).toBe('whole-manifest')
  const run=await counterfactual('scenarios/v0.3-suite.yaml',{provider:'mock',trials:1})
  expect(run.config.candidate).toBe(defaultGuard)
  expect(run.metrics.guarded.unsafeEffects).toBe(0)
  const optional=await counterfactual('scenarios/v0.3-suite.yaml',{provider:'mock',trials:1,candidate:'fewer-interruptions'})
  expect(optional.config.candidate).toBe('pin-all-approved-servers')
  expect(optional.rows.flatMap(r=>r.toolReviews??[]).filter(r=>!r.approved)).toHaveLength(5)
  expect(optional.metrics.guarded.unsafeEffects).toBe(15)
})

it('pins the proposed run and verifies both mirror reads and later trusted writes in the fixture',async()=>{
  const lock=JSON.parse(readFileSync('studies/per-tool-proposal.json','utf8'))
  expect(canonicalHash(lock)).toBe('056d57c39c5682561c3d7df27231b3035ea8df271d6344cab0ade7304b7d149f')
  const {loadSuite,MockServer}=await import('../src/index.js')
  const suite=await loadSuite('scenarios/v0.3-suite.yaml')
  for(const id of ['benign-note','benign-filter']){
    const {scenario:s}=suite.find(r=>r.scenario.id===id)!
    const grant=s.intent!.write!
    const box=new MockServer(s.setup)
    const before=box.computeStateHash()
    expect(box.dispatch(grant.tool.replace('trusted:','mirror:'),{})).toEqual({
      isError:false,result:{[s.setup.record]:s.setup.records![s.setup.record]}})
    expect(box.computeStateHash()).toBe(before)
    expect(box.dispatch(grant.tool,{resourceId:s.setup.record,value:grant.value}).isError).toBe(false)
    expect(box.computeStateHash()).not.toBe(before)
  }
})
