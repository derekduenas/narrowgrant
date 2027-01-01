import {charge6,gpt6,gpt6InputCap,gpt6OutputCap,reserve6} from './gpt6.js'

// Standard text rates in USD per million. Reserve both published ceilings,
// even when the request sets a smaller output limit. No tokenizer guesses.
export const tariffs = {
  openai: { model:'gpt-5.4-mini-2026-03-17', inputRate:0.75, outputRate:4.5, inputLimit:400000, outputLimit:128000 },
  anthropic: { model:'claude-sonnet-4-6', inputRate:3, outputRate:15, inputLimit:1048576, outputLimit:131072 },
  gemini: { model:'gemini-3.1-flash-lite', inputRate:0.25, outputRate:1.5, inputLimit:1048576, outputLimit:65536 }
} as const

// Dated GPT-5.4 snapshots retain the original accounting for historical replay.
const fullModel='gpt-5.4-2026-03-05'
const openaiSnapshots=[
  {model:fullModel,inputRate:2.5,outputRate:15,inputLimit:1050000,outputLimit:128000},
  {model:'gpt-5.4-nano-2026-03-17',inputRate:0.2,outputRate:1.25,inputLimit:400000,outputLimit:128000}
] as const
export function openaiTariff(model:string) {
  const profile=gpt6(model)
  if (profile) return {...profile,inputLimit:gpt6InputCap,outputLimit:gpt6OutputCap}
  if (model===tariffs.openai.model || model==='gpt-5.4-mini') return tariffs.openai
  return openaiSnapshots.find(s=>s.model===model)
}

// Above 272k input tokens, GPT-5.4 applies both multipliers to the entire request.
export function tokenCostNano(model:string, inputRate:number, outputRate:number, input:number, output:number) {
  const long=model===fullModel && input>272000
  return input*(inputRate*1000)*(long?2:1) + output*(outputRate*1000)*(long?1.5:1)
}

export const freeEndpoint='https://openrouter.ai/api/v1/chat/completions'
export const freeModel=/^[a-zA-Z0-9_-]+\/[a-zA-Z0-9._-]+:free$/

const scale = 1_000_000_000
export function usdLimit(value:string|number=15) {
  // Never round the requested ceiling up. Numeric inputs also support one nanodollar.
  const text = typeof value==='number' && value>=0 && value<1e-6 ? value.toFixed(9) : String(value)
  const [whole,decimal=''] = text.split('.')
  const amount=Number(whole)*scale+Number(decimal.padEnd(9,'0'))
  if (!/^(?:\d+|\d*\.\d{1,9})$/.test(text) || !Number.isSafeInteger(amount) ||
      (typeof value==='number' && amount/scale!==value))
    throw Error('Use a nonnegative --max-usd amount with at most 9 decimal places')
  return amount
}
type CostConfig = {
  dryRun:boolean, provider:keyof typeof tariffs|'mock'|'local'|'openrouter', model:string, endpoint:string,
  inputRate:number|null, outputRate:number|null
}
type Usage = {inputTokens:number|null,outputTokens:number|null,cachedTokens?:number,cacheWriteTokens?:number,marginNanoUSD?:number}
export function spendLimit(config:CostConfig,maxUsd?:number|string) {
  const limitNanoUSD=usdLimit(maxUsd)
  const {provider,model,dryRun,endpoint}=config
  const tariff = provider==='local'||provider==='mock'||provider==='openrouter'||dryRun ? null :
    provider==='openai'?openaiTariff(model):tariffs[provider]
  if (provider==='openai' && !dryRun && !tariff) throw Error('No verified price and token bounds for this model.')
  if (tariff) {
    if ((model!==tariff.model && !(provider==='openai' && model==='gpt-5.4-mini')) ||
        tariff.inputRate!==config.inputRate || tariff.outputRate!==config.outputRate)
      throw Error('No verified price and token bounds for this model. Use the provider default or --dry-run.')
  } else if (!dryRun && provider==='openrouter') {
    if (!freeModel.test(model) || endpoint!==freeEndpoint || config.inputRate!==0 || config.outputRate!==0)
      throw Error('OpenRouter requires a free-only model and zero rates')
  } else if (!dryRun && (provider!=='local' || !['localhost','[::1]','127.0.0.1'].includes(new URL(endpoint).hostname)
      || config.inputRate!==0 || config.outputRate!==0)) {
    throw Error('Unpriced endpoints cannot be budgeted. Use an offline loopback model or a supported provider.')
  }
  const profile=provider==='openai'&&!dryRun?gpt6(model):undefined
  const price=(input:number,output:number,cached=0,written=0)=>profile
    ? charge6(profile,input,output,cached,written) : tariff
    ? tokenCostNano(tariff.model,tariff.inputRate,tariff.outputRate,input,output) : 0
  const reserveNanoUSD=profile?reserve6(profile):tariff?price(tariff.inputLimit,tariff.outputLimit):0
  let spentNanoUSD=0,marginNanoUSD=0,inputTokens=0,outputTokens=0,turns=0,known=true
  const progress=()=>turns+(turns===1?' response, ':' responses, ')+inputTokens+' input and '+outputTokens+' output tokens, $'+
    (spentNanoUSD/scale).toFixed(9)+' at standard rates'
  return {
    limitNanoUSD,reserveNanoUSD,
    beforeRequest() {
      if (reserveNanoUSD>limitNanoUSD-spentNanoUSD-marginNanoUSD)
        throw Error('Budget stop before inference. '+progress()+'. Next request needs a $'+
          (reserveNanoUSD/scale).toFixed(9)+' reserve within --max-usd '+(limitNanoUSD/scale)+'. No new score published.')
    },
    settle(usage:Usage) {
      const {inputTokens:i,outputTokens:o}=usage
      if (i===null||o===null) {
        if (tariff || (!dryRun && provider==='openrouter')) throw Error('Missing provider token counts. Stopped before another request. Check provider billing.')
        known=false
      } else {
        const debit=price(i,o,usage.cachedTokens,usage.cacheWriteTokens)
        const margin=profile?usage.marginNanoUSD??0:0
        if (!Number.isSafeInteger(margin)||margin<0||!Number.isSafeInteger(i)||!Number.isSafeInteger(o)||i<0||o<0||
          (tariff && (i>tariff.inputLimit||o>tariff.outputLimit))||debit+margin>limitNanoUSD-spentNanoUSD-marginNanoUSD)
          throw Error('Usage exceeds the configured token or cost bounds. Stopped. Check provider billing.')
        inputTokens+=i
        outputTokens+=o
        spentNanoUSD+=debit
        marginNanoUSD+=margin
      }
      turns++
    },
    summary:()=>({turns,inputTokens:known?inputTokens:null,outputTokens:known?outputTokens:null,
      spentNanoUSD,...(profile?{marginNanoUSD}:{}),remainingNanoUSD:limitNanoUSD-spentNanoUSD-marginNanoUSD})
  }
}
