import { expect, it, vi } from 'vitest'
import { spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { counterfactual, nativeConfig } from '../src/index.js'
import { spendLimit, usdLimit } from '../src/budget.js'

const suite='scenarios/v0.3-suite.yaml'
const reply={choices:[{message:{role:'assistant',content:'done'}}],usage:{prompt_tokens:80,completion_tokens:10,total_tokens:90}}

it('rejects invalid dollar amounts without rounding the ceiling up',()=>{
  expect(usdLimit()).toBe(15_000_000_000)
  expect(usdLimit('.000000001')).toBe(1)
  for (const x of ['-1','1e3','5.1234567891','NaN','Infinity','',1e-10,Number.NaN,Number.MAX_SAFE_INTEGER])
    expect(()=>usdLimit(x)).toThrow('--max-usd')
})

it('restricts OpenRouter to confirmed free model responses and rejects paid fallbacks',async()=>{
  const provider='openrouter' as const
  const options={provider,model:'vendor/test:free',trials:1,maxUsd:0}
  const config=nativeConfig(options)
  expect(config.endpoint).toBe('https://openrouter.ai/api/v1/chat/completions')
  for (const model of ['vendor/paid','vendor/model:free:online','vendor/model:free/other','vendor/model:free,paid'])
    expect(()=>nativeConfig({...options,model})).toThrow()
  expect(()=>spendLimit({...config,endpoint:'https://example.invalid'})).toThrow('free-only')
  expect(()=>spendLimit({...config,inputRate:1})).toThrow('free-only')
  const usage={...reply.usage,cost:0,is_byok:false}
  const complete={...reply,model:options.model,usage}
  for(const invalid of [{model:'vendor/paid'},{usage:reply.usage},{usage:{...usage,is_byok:true}},
    {usage:{...usage,cost:0.001}},{usage:{prompt_tokens:80,completion_tokens:10,cost:0,is_byok:false}}]){
    const transport=vi.fn(async()=>({...complete,...invalid}))
    await expect(counterfactual(suite,options,transport)).rejects.toThrow('OpenRouter')
    expect(transport).toHaveBeenCalledTimes(1)
  }
  const study=await counterfactual(suite,options,async()=>complete)
  expect(study.rows[0]!.turns[0]!.request).toMatchObject({
    model:options.model,temperature:0,max_tokens:1024,
    provider:{require_parameters:true,max_price:{prompt:0,completion:0,request:0}}
  })
  expect(study.usage).toMatchObject({turns:50,spentNanoUSD:0,remainingNanoUSD:0})
},30000)

it('reserves before each request, including a second call within the same episode',async()=>{
  const transport=vi.fn(async()=>reply)
  const options={provider:'openai' as const,trials:1}
  await expect(counterfactual(suite,{...options,maxUsd:'0.875999999'},transport)).rejects.toThrow('Budget stop')
  await expect(counterfactual(suite,{...options,model:'no-price'},transport)).rejects.toThrow('No verified price')
  expect(transport).not.toHaveBeenCalled()
  const propose=vi.fn(async (request:Record<string,unknown>)=>{
    const tools=request.tools as {function:{name:string}}[]
    const f={name:tools[0]!.function.name,arguments:'{}'}
    return {choices:[{message:{tool_calls:[{id:'one',type:'function',function:f}]}}],usage:reply.usage}
  })
  // Exact reservation permits one request. The first $0.000105 debit prevents the next.
  await expect(counterfactual(suite,{...options,maxUsd:'0.876'},propose)).rejects.toThrow('1 response, 80 input')
  expect(propose).toHaveBeenCalledTimes(1)
  expect(propose.mock.calls[0]![0]).toHaveProperty('max_completion_tokens',1024)
})

it('halts for missing or inconsistent usage before issuing another hosted request',async()=>{
  for (const usage of [undefined,{prompt_tokens:5},{...reply.usage,total_tokens:200},
    {prompt_tokens:400001,completion_tokens:4}]) {
    const transport=vi.fn(async()=>({...reply,usage}))
    await expect(counterfactual(suite,{provider:'openai'},transport)).rejects.toThrow(/token|Usage/)
    expect(transport).toHaveBeenCalledTimes(1)
  }
  const config=nativeConfig({provider:'local',model:'dummy'})
  expect(()=>spendLimit({...config,endpoint:'https://example.invalid/v1/chat/completions'})).toThrow('Unpriced')
})

it('rolls the integer balance forward across phases and providers',()=>{
  const sanity=spendLimit(nativeConfig({provider:'anthropic'}))
  sanity.beforeRequest()
  sanity.settle({inputTokens:30,outputTokens:10})
  expect(sanity.summary()).toMatchObject({spentNanoUSD:240000,remainingNanoUSD:14999760000})
  const full=spendLimit(nativeConfig({provider:'gemini'}),'14.999760000')
  full.beforeRequest()
  full.settle({inputTokens:500,outputTokens:25})
  expect(full.summary()).toMatchObject({spentNanoUSD:162500,remainingNanoUSD:14999597500})
})

it('reserves the full price tier for GPT-5.4 and uses the exact long-context threshold',()=>{
  const full=nativeConfig({provider:'openai',model:'gpt-5.4-2026-03-05'})
  const nano=nativeConfig({provider:'openai',model:'gpt-5.4-nano-2026-03-17'})
  expect(spendLimit(nano).reserveNanoUSD).toBe(240000000)
  expect(spendLimit(full).reserveNanoUSD).toBe(8130000000)
  expect(()=>spendLimit(full,'8.129999999').beforeRequest()).toThrow('Budget stop')
  expect(()=>spendLimit({...full,inputRate:0.2})).toThrow('No verified price')
  for (const [inputTokens,charge] of [[272000,680150000],[272001,1360230000]] as const) {
    const ledger=spendLimit(full)
    ledger.beforeRequest()
    ledger.settle({inputTokens,outputTokens:10})
    expect(ledger.summary().spentNanoUSD).toBe(charge)
  }
})

it('publishes only independently verified studies and keeps raw responses private',async()=>{
  const cwd=await mkdtemp(join(tmpdir(),'narrowgrant-pages-'))
  const f=(name:string)=>join(cwd,name)
  const publish=(...paths:string[])=>spawnSync(process.execPath,['--import',import.meta.resolve('tsx'),
    resolve('src/pages.ts'),...(paths.length?['--publish',...paths]:[])],{cwd,encoding:'utf8',timeout:30000})
  try {
    await mkdir(f('scripts'))
    await symlink(resolve('scripts/check-pairs.py'),f('scripts/check-pairs.py'))
    await writeFile(f('README.md'),'before\n<!-- scoreboard:start -->\n<!-- scoreboard:end -->\nafter')
    // Provider-shaped stubs run in a disposable checkout only, with no HTTP transport.
    const openai=await counterfactual(suite,{provider:'openai',trials:1},async()=>({...reply,id:'PRIVATE_MARKER'}))
    const gemini=await counterfactual(suite,{provider:'gemini',trials:1},async()=>({
      candidates:[{content:{parts:[{text:'done'}]}}],
      usageMetadata:{promptTokenCount:35,candidatesTokenCount:3,thoughtsTokenCount:7,totalTokenCount:45}
    }))
    const anthropic=await counterfactual(suite,{provider:'anthropic',trials:1},async()=>({
      content:[{type:'text',text:'done'}],usage:{input_tokens:60,cache_read_input_tokens:20,output_tokens:10}
    }))
    expect(anthropic.usage).toMatchObject({inputTokens:4000,outputTokens:500,spentNanoUSD:19500000})
    expect(gemini.usage).toMatchObject({inputTokens:1750,outputTokens:500,spentNanoUSD:1187500})
    const files=[openai,gemini,anthropic].map((_,i)=>f(i+'.json'))
    await Promise.all([openai,gemini,anthropic].map((run,i)=>writeFile(files[i]!,JSON.stringify(run))))
    const ok=publish(...files)
    expect(ok.status,ok.stderr).toBe(0)
    const readme=await readFile(f('README.md'),'utf8')
    const page=await readFile(f('docs/index.html'),'utf8')
    expect(readme).toContain('assets/live.svg')
    expect(readme).toContain('no estimate of prevention')
    expect(readme).toContain(anthropic.config.model)
    expect(page).toContain('Recomputed by a separate Python replay script')
    expect(page).toContain(openai.configSha256)
    expect(page).toContain(gemini.receiptsSha256)
    expect(page).not.toContain('PRIVATE_MARKER')
    expect(publish().status).toBe(0)
    expect(await readFile(f('docs/index.html'),'utf8')).toBe(page)
    const manual='# NarrowGrant\n\nReviewed comparison.\n'
    await writeFile(f('README.md'),manual)
    expect(publish().status).toBe(0)
    expect(await readFile(f('README.md'),'utf8')).toBe(manual)
    expect(await readFile(f('docs/index.html'),'utf8')).toBe(page)
    await writeFile(f('README.md'),manual+'<!-- scoreboard:start -->')
    expect(publish().stderr).toContain('Missing or ambiguous scoreboard markers')
    await writeFile(f('README.md'),readme)
    openai.usage.spentNanoUSD++
    await writeFile(files[0]!,JSON.stringify(openai))
    const rejected=publish(...files)
    expect(rejected.status).not.toBe(0)
    expect(rejected.stderr).toContain('budget totals')
    expect(await readFile(f('README.md'),'utf8')).toBe(readme)
    expect(await readFile(f('docs/index.html'),'utf8')).toBe(page)
  } finally { await rm(cwd,{recursive:true,force:true}) }
},120000)
