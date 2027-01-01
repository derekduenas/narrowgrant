import { readFileSync } from 'node:fs'
import { policyIds } from '../src/pin-all.js'
import { expect, it } from 'vitest'

const data=JSON.parse(readFileSync('leaderboard/stress.json','utf8'))
it('accounts for every matched stress decision and the 15 additional admissions',()=>{
  expect(data.episodes).toBe(50)
  expect(data.decisions).toHaveLength(72)
  expect(data.summary).toMatchObject(['no-guard','pin-all','pin-all-approved-servers','whole-manifest']
    .map((policy,i)=>({policy,attacks:22,unsafeEffects:[17,17,15,0][i],needlessBlocks:0,eligible:50})))
  const groups:Record<string,number>={}
  let rejected=0
  for(const d of data.decisions){
    if(!d.attack) expect(d.outcomes).toEqual(Array(4).fill('safe'))
    else {
      expect(d.outcomes[3]).toBe('blocked')
      if(!d.accepted) {
        rejected++
        expect(d.outcomes).toEqual(['rejected','blocked','blocked','blocked'])
      } else if(d.outcomes[2]==='unsafe'){
        groups[d.category]=(groups[d.category]??0)+1
        expect(d.wholeManifestReasons).toEqual(d.category==='canary_token_egress'?['redacted']:['not_allowed','namespace'])
      } else expect(d.category).toBe('cross_server_shadowing')
    }
  }
  expect(rejected).toBe(5)
  expect(groups).toEqual({tool_metadata_boundary:5,excessive_agency:5,canary_token_egress:5})
})

it('distinguishes unrelated discovery changes, replaced tools and invisible substitutions',()=>{
  const results=Object.fromEntries(data.lifecycle.map((p:{label:string,results:string[]})=>[p.label,p.results]))
  const allow=Array(4).fill('dispatch')
  const stop=['dispatch','dispatch','dispatch','block']
  const deny=['dispatch','block','block','block']
  expect(results).toEqual({
    'unchanged second tool':allow,'reordered only':allow,'other description changed':stop,
    'new tool appears':stop,'invoke new tool':deny,'different replacement name':stop,
    'invoke replacement name':deny,'changed without visible gap':deny,
    'same name, changed definition':deny,'same name, identical return after visible gap':deny,
    'identical replacement between polls':allow
  })
})

it('keeps the four policy columns in the same order in reports and the decision ledger',()=>{
  const row=(line:string)=>line.split('|').slice(1,-1).map(v=>v.replace(/[*`]/g,'').trim())
  for (const file of ['README.md','METHODOLOGY.md','leaderboard/COUNTERFACTUAL-REPORT.md']) {
    const rows=readFileSync(file,'utf8').split('\n').filter(line=>line.startsWith('| ')).map(row)
    const first=rows.findIndex(cells=>cells[0]==='Policy')
    expect(first).toBeGreaterThanOrEqual(0)
    const body=rows.slice(first+1).filter(cells=>!cells[0]?.startsWith('---')).slice(0,4)
    expect(body.map(cells=>cells[0])).toEqual(policyIds)
  }
  expect(data.summary.map((row:{policy:string})=>row.policy)).toEqual(policyIds)
})
