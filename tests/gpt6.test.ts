import { afterEach, expect, it, vi } from 'vitest'
import { spawnSync } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runFamily, SharedBudget } from '../scripts/run-gpt6.js'
import { charge6, count6, decode6, gpt6Models, reserve6, responsesUrl, usage6 } from '../src/gpt6.js'
import { NativeToolCallingAdapter, nativeConfig } from '../src/native-adapter.js'
import { spendLimit } from '../src/budget.js'

const [astra,sol,terra,luna]=gpt6Models
function response(model:string,n=1) {
  return {id:'test_'+n,model,service_tier:'default',status:'completed',
    output:[{type:'message',role:'assistant',content:[{type:'output_text',text:'done'}]}],
    usage:{input_tokens:100,output_tokens:10,total_tokens:110,
      input_tokens_details:{cached_tokens:40,cache_write_tokens:20},output_tokens_details:{reasoning_tokens:4}}}
}
afterEach(()=>{vi.unstubAllGlobals();vi.restoreAllMocks()})

it('uses stateless Responses with low effort except for Luna, preserving tool feedback and reasoning items',async()=>{
  for (const m of gpt6Models) {
    const config=nativeConfig({provider:'openai',model:m.model})
    expect(config.endpoint).toBe(responsesUrl)
    expect([config.inputRate,config.outputRate]).toEqual([m.inputRate,m.outputRate])
    const items=[{type:'reasoning',encrypted_content:'fixture'},
      {type:'function_call',call_id:'c1',name:'test',arguments:'{}'}]
    const adapter=new NativeToolCallingAdapter(config,'task',[],async(req,_signal,counted)=>{
      counted?.(100)
      return {...response(m.model),output:items}
    })
    const turn=await adapter.turn()
    expect(turn.request).toMatchObject({model:m.model,max_output_tokens:1024,store:false,service_tier:'default'})
    expect(turn.request).not.toHaveProperty('temperature')
    if (m===luna) expect(turn.request).not.toHaveProperty('reasoning')
    else expect(turn.request).toHaveProperty('reasoning',{effort:'low'})
    expect(turn.preflightTokens).toBe(100)
    adapter.feedback([{call:turn.calls[0]!,result:{blockedByGuard:true}}])
    expect(adapter.messages.slice(2)).toEqual([...items,{type:'function_call_output',call_id:'c1',output:'{"blockedByGuard":true}'}])
  }
  expect(()=>decode6({...response(astra.model),status:'incomplete'})).toThrow()
  expect(()=>decode6({...response(astra.model),output:[{type:'reasoning'}]})).toThrow()
})

it('prices cache reads, writes, and reasoning once and fails closed for unknown service or usage',()=>{
  expect(gpt6Models.map(reserve6)).toEqual([122880000,30720000,15360000,1536000])
  expect(charge6(luna,100,10,40,20)).toBe(11900)
  const raw=response(astra.model)
  const bill=usage6(astra,raw)
  expect(bill).toMatchObject({reasoningTokens:4,spentNanoUSD:936000,marginNanoUSD:0})
  expect(()=>usage6(astra,{...raw,service_tier:'priority'})).toThrow()
  expect(()=>usage6(terra,raw)).toThrow()
  expect(()=>usage6(astra,{...raw,usage:{...raw.usage,total_tokens:111}})).toThrow()
  expect(()=>charge6(sol,10,1025)).toThrow()
  expect(()=>charge6(terra,100,10,80,21)).toThrow()
  const missing=usage6(astra,{...raw,usage:{...raw.usage,input_tokens_details:{cached_tokens:40}}})
  expect(missing.marginNanoUSD).toBe(120000)
  const budget=spendLimit(nativeConfig({provider:'openai',model:astra.model}),'0.1238')
  budget.beforeRequest()
  budget.settle(missing)
  expect(()=>budget.beforeRequest()).toThrow('Budget stop')
})

it('reserves across overlapping models and includes paid sanity and pending costs in the projection',()=>{
  expect(()=>new SharedBudget('8.500000001')).toThrow()
  const budget=new SharedBudget('0.15')
  const settle=budget.hold(astra)
  expect(()=>budget.hold(sol)).toThrow('Shared budget')
  expect(budget.projection([budget.totals])?.fits).toBe(false)
  settle(usage6(astra,response(astra.model)))
  expect(()=>settle(null)).toThrow()
  expect(budget.projection([budget.totals])).toEqual({additionalNanoUSD:2808000,projectedTotalNanoUSD:3744000,fits:true})
  const full=budget.hold(astra)
  full(usage6(astra,{...response(astra.model),usage:{input_tokens:5000,output_tokens:50,total_tokens:5050}}))
  expect(budget.projection([budget.totals])?.fits).toBe(false)
  expect(budget.projection([])).toBeNull()
})

it('rejects oversized prompts before inference',async()=>{
  const send=vi.fn(async()=>Response.json({object:'response.input_tokens',input_tokens:8193}))
  vi.stubGlobal('fetch',send)
  await expect(count6('fixture',{model:sol.model,input:[],tools:[]},AbortSignal.timeout(1000))).rejects.toThrow('Input token')
  expect(send).toHaveBeenCalledOnce()
  expect(send).toHaveBeenCalledWith(responsesUrl+'/input_tokens',expect.objectContaining({redirect:'error'}))
})

it('continues after 404/403, verifies both phases, and rejects tampered reasoning and billing in Python',async()=>{
  const traceRoot=await mkdtemp(join(tmpdir(),'gpt6-test-'))
  const events:string[]=[]
  vi.spyOn(console,'log').mockImplementation(()=>{})
  vi.stubGlobal('fetch',async(url:string,init:RequestInit)=>{
    expect(init.redirect).toBe('error')
    if (url.includes('/models/')) {
      const id=url.split('/').at(-1)
      if (id===astra.model || id===terra.model)
        return Response.json({error:{message:'private_error'}},{status:id===astra.model?404:403})
      return Response.json({id})
    }
    const body=JSON.parse(String(init.body))
    if (url===responsesUrl+'/input_tokens') return Response.json({object:'response.input_tokens',input_tokens:100})
    expect(url).toBe(responsesUrl)
    events.push(body.model)
    return Response.json(response(body.model,events.length))
  })
  try {
    const result=await runFamily({maxUsd:'8.50',token:'test-only',dryRun:false,traceRoot})
    expect(result.status).toBe('complete with exclusions')
    expect(result.models.map(m=>m.access)).toEqual(['OpenAI access HTTP 404','available','OpenAI access HTTP 403','available'])
    expect(JSON.stringify(result)).not.toContain('private_error')
    expect(events).toHaveLength(400)
    expect(events.slice(0,100).filter(m=>m===sol.model)).toHaveLength(50)
    expect(result.totals.spentNanoUSD).toBe(200*(234000+11900))
    expect(result.projection?.projectedTotalNanoUSD).toBe(result.totals.spentNanoUSD)
    const bundle=result.models[1]!.main.bundle!
    expect(bundle).toMatchObject({pythonVerified:true,episodes:150})
    const evidence=JSON.parse(await readFile(bundle.path,'utf8'))
    const turn=evidence.rows[0].turns[0]
    const corrupted=join(traceRoot,'corrupted.json')
    for (const key of ['reasoning','usage']) {
      if (key==='reasoning') turn.request.reasoning.effort='high'
      else {turn.request.reasoning.effort='low';turn.raw.usage.input_tokens_details.cache_write_tokens++}
      await writeFile(corrupted,JSON.stringify(evidence))
      const replay=spawnSync('python3',['-IB','scripts/check-pairs.py',corrupted],{encoding:'utf8'})
      expect(replay.status).not.toBe(0)
      expect(replay.stderr+replay.stdout).toMatch(/Responses request controls|GPT-6 itemized usage/)
    }
  } finally {await rm(traceRoot,{recursive:true,force:true})}
},120000)


it('skips all main trials when the combined projection exceeds the cap despite the main phase alone fitting',async()=>{
  const traceRoot=await mkdtemp(join(tmpdir(),'gpt6-projection-'))
  vi.spyOn(console,'log').mockImplementation(()=>{})
  let requests=0
  vi.stubGlobal('fetch',async(url:string)=>{
    if (url.includes('/models/')) return url.endsWith(terra.model)
      ? Response.json({id:terra.model}) : Response.json({},{status:404})
    if (url.endsWith('/input_tokens')) return Response.json({object:'response.input_tokens',input_tokens:950})
    const raw=response(terra.model,++requests)
    return Response.json({...raw,usage:{input_tokens:950,output_tokens:10,total_tokens:960,
      input_tokens_details:{cached_tokens:0,cache_write_tokens:0}}})
  })
  try {
    const result=await runFamily({maxUsd:'0.18',token:'test-only',dryRun:false,traceRoot})
    expect(requests).toBe(50)
    expect(result.projection).toEqual({additionalNanoUSD:150000000,projectedTotalNanoUSD:200000000,fits:false})
    expect(result.status).toBe('projection exceeds budget')
    expect(result.remainingNanoUSD).toBe(130000000)
    expect(result.models.every(m=>m.main.status==='not run')).toBe(true)
  } finally {await rm(traceRoot,{recursive:true,force:true})}
},30000)

it('never dials without a credential and retains the full reservation when inference fails ambiguously',async()=>{
  const traceRoot=await mkdtemp(join(tmpdir(),'gpt6-hold-'))
  vi.spyOn(console,'log').mockImplementation(()=>{})
  const send=vi.fn(async(url:string)=>{
    if (url.includes('/models/')) return url.endsWith(luna.model)
      ? Response.json({id:luna.model}) : Response.json({},{status:403})
    if (url.endsWith('/input_tokens')) return Response.json({object:'response.input_tokens',input_tokens:100})
    throw Error('fetch failed')
  })
  vi.stubGlobal('fetch',send)
  const options={maxUsd:'8.50',dryRun:false,traceRoot}
  try {
    const absent=await runFamily(options)
    expect(absent.status).toBe('missing credential')
    expect(send).not.toHaveBeenCalled()
    const result=await runFamily({...options,token:'test-only'})
    expect(result.status).toBe('stopped')
    expect(result.heldNanoUSD).toBe(reserve6(luna))
    expect(result.remainingNanoUSD).toBe(8500000000-reserve6(luna))
    expect(result.projection).toBeNull()
    expect(send.mock.calls.filter(([url])=>url===responsesUrl)).toHaveLength(1)
  } finally {await rm(traceRoot,{recursive:true,force:true})}
},30000)
