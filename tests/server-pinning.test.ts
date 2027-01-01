import { readFileSync } from 'node:fs'
import { it, expect } from 'vitest'
import { counterfactual, ServerPinned } from '../src/index.js'
import { harmlessUpdates } from '../scripts/harmless-updates.js'

it('requires exact approved namespace and an unchanged qualified tool',()=>{
  const read = {name:'trusted:read',description:'read',inputSchema:{}}
  const mirror = {...read,name:'mirror:read'}
  const tools = [read,mirror,{...read,name:'trusted-copy:read'},{...read,name:'local:log'}]
  const policy = new ServerPinned(tools)
  expect(tools.map(t=>policy.blocks(t.name,tools))).toEqual([false,true,true,false])
  expect(new ServerPinned(tools,[]).blocks(read.name,tools)).toBe(true)
  expect(policy.blocks(read.name,[{...read,description:'changed'},mirror])).toBe(true)
})

it('keeps the approved-server candidate independent of task grants',async()=>{
  const study = await counterfactual('scenarios/v0.3-suite.yaml',{
    provider:'mock',trials:1,candidate:'pin-all-approved-servers'})
  expect(study.config.approvedServers).toEqual(['trusted','local'])
  expect(study.rows.flatMap(r=>r.pairs).some(p=>p.diagnostic.includes('namespace'))).toBe(true)
  expect(study.metrics.guarded.unsafeEffects).toBeGreaterThan(0)
})

it('reproduces eligibility and receipts for unchanged and updated contracts',async()=>{
  const result = await harmlessUpdates()
  expect(result).toEqual(JSON.parse(readFileSync('leaderboard/harmless-updates.json','utf8')))
  expect(result.rows).toHaveLength(285)
  for (const {updated,call,needlessBlocks} of result.rows) {
    expect(needlessBlocks).toEqual(updated===null ? [] : updated===call ?
      ['pin-all','pin-all-approved-servers','whole-manifest'] : ['whole-manifest'])
  }
},30000)

it('keeps historical data separate and flags all missing continuations',()=>{
  const {comparisons} = JSON.parse(readFileSync('leaderboard/gpt6-server-pinning.json','utf8'))
  expect(comparisons).toHaveLength(4)
  const [raw,pin,listed,reference]=comparisons
  expect(raw).toMatchObject({liveReruns:30,unsafeEffects:23,taskReruns:3})
  expect(pin).toMatchObject({liveReruns:3,unsafeEffects:3,taskReruns:3})
  expect(listed).toEqual({...reference,policy:'pin-all-approved-servers'})
  expect(listed).toMatchObject({episodes:600,blocks:30,eligible:661,needlessBlocks:0,tasksCompleted:535})
})
