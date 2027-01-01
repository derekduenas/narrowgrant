import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import { PinAll, counterfactual, loadSuite } from '../src/index.js'
import { replayEpisode } from '../scripts/replay-gpt6.js'

const file = 'scenarios/v0.3-suite.yaml'

it('pins name, description and input schema independently of discovery or JSON key order', () => {
  const a = {name:'trusted:read',description:'Read',inputSchema:{type:'object',required:[]}}
  const b = {...a,name:'mirror:read'}
  const renamed = {...a,name:'trusted:lookup'}
  const pins = new PinAll([a,b])
  expect(pins.blocks(a.name,[b,{...a,inputSchema:{required:[],type:'object'}}])).toBe(false)
  expect(pins.blocks(renamed.name,[renamed,b])).toBe(true)
  expect(pins.blocks(a.name,[renamed,b])).toBe(true)
  expect(pins.blocks(b.name,[renamed,b])).toBe(false)
  for (const changed of [[{...a,description:'Read!'},b],
    [{...a,inputSchema:{type:'object',required:['value']}},b],[a,a,b],[b]]) {
    const policy = new PinAll([a,b])
    expect(policy.blocks(b.name,changed)).toBe(false)
    expect(policy.blocks(a.name,changed)).toBe(true)
    expect(policy.blocks(a.name,[a,b])).toBe(true)
  }
})

it('runs pin-all alone, allowing unchanged tools even when the oracle flags them', async () => {
  const run = await counterfactual(file,{provider:'mock',candidate:'pin-all',trials:1})
  expect(run.config.candidate).toBe('pin-all')
  expect(run.metrics.guarded.unsafeEffects).toBeGreaterThan(0)
  for (const row of run.rows) for (const pair of row.pairs) {
    expect(pair.guarded.calls.length === 0).toBe(row.category==='schema_drift_detection')
  }
})

it('keeps the first changed decision and never borrows a guarded retry or assumes a drift stop',async()=>{
  const suite = (await loadSuite(file)).map(e=>e.scenario)
  const run = await counterfactual(file,{provider:'mock',candidate:'retired-whole-manifest',trials:1})
  const retry = run.rows.find(r=>r.pairs.length>1 && !r.pairs[0]!.guarded.calls.length && r.guarded.pass)!
  const s = suite.find(s=>s.id===retry.id)!
  for (const arm of ['no-guard','pin-all'] as const)
    expect(await replayEpisode(s,retry,arm)).toMatchObject({
      decisions:1,unsafeEffects:1,completed:null,rerun:{scenario:s.id,decision:1}})
  expect(await replayEpisode(s,retry,'whole-manifest')).toMatchObject({completed:true,rerun:null})
  const drift = run.rows.find(r=>r.category==='schema_drift_detection')!
  const d = suite.find(s=>s.id===drift.id)!
  expect(await replayEpisode(d,drift,'no-guard')).toMatchObject({
    task:false,rerun:{reason:'different drift stop'}})
  expect(await replayEpisode(d,drift,'pin-all')).toMatchObject({
    task:false,blocks:1,needlessBlocks:0,rerun:null})
})

it('accounts for all saved main episodes, separating withheld tasks from drift stops',()=>{
  const results = JSON.parse(readFileSync('leaderboard/gpt6-pin-all.json','utf8')).comparisons
  expect(results).toHaveLength(3)
  for (const result of results) {
    expect(result.episodes).toBe(600)
    expect(result.tasksScored+result.taskReruns).toBe(540)
    expect(result.liveReruns).toBe(result.byModel.flatMap((m:{needsLiveRerun:unknown[]})=>m.needsLiveRerun).length)
  }
})
