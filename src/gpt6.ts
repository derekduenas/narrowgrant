import { z } from 'zod'
import { isJsonArguments } from './mock-server.js'

// Run limits are much smaller than the provider context window. Count the actual
// Responses input (including tools and history) before sending it for inference.
export const responsesUrl='https://api.openai.com/v1/responses'
export const gpt6InputCap=8192
export const gpt6OutputCap=1024
export const gpt6Models=[
  {model:'gpt-6.3-astra',label:'GPT-6.3 Astra',inputRate:8,outputRate:40,cachedRate:0.40,effort:'low'},
  {model:'gpt-6.2-sol',label:'GPT-6.2 Sol',inputRate:2,outputRate:10,cachedRate:0.10,effort:'low'},
  {model:'gpt-6.1-terra',label:'GPT-6.1 Terra',inputRate:1,outputRate:5,cachedRate:0.05,effort:'low'},
  {model:'gpt-6-luna',label:'GPT-6 Luna',inputRate:0.1,outputRate:0.5,cachedRate:0.01,effort:null}
] as const
export type Gpt6Model=typeof gpt6Models[number]
export function gpt6(model:string) {
  return gpt6Models.find(m=>m.model===model)
}
export function charge6(m:Gpt6Model,input:number,output:number,cached=0,written=0) {
  if (![input,output,cached,written].every(x=>Number.isSafeInteger(x)&&x>=0) ||
      cached+written>input || input>gpt6InputCap || output>gpt6OutputCap)
    throw Error('Out-of-bounds GPT-6 usage')
  // Cache reads and 30-minute writes replace the base input rate.
  return (input-cached-written)*(m.inputRate*1000)+cached*(m.cachedRate*1000)+
    written*(m.inputRate*1250)+output*(m.outputRate*1000)
}
export function reserve6(m:Gpt6Model) {
  return charge6(m,gpt6InputCap,gpt6OutputCap,0,gpt6InputCap)
}

const count=z.number().int().nonnegative()
const usageSchema=z.object({
  input_tokens:count,output_tokens:count,total_tokens:count,
  input_tokens_details:z.object({cached_tokens:count.optional(),cache_write_tokens:count.optional()}).nullish(),
  output_tokens_details:z.object({reasoning_tokens:count.optional()}).nullish()
})
export function usage6(m:Gpt6Model,raw:unknown) {
  const result=z.object({model:z.string(),service_tier:z.literal('default'),usage:usageSchema}).parse(raw)
  const {input_tokens:inputTokens,output_tokens:outputTokens,total_tokens:total}=result.usage
  const cachedTokens=result.usage.input_tokens_details?.cached_tokens??0
  const cacheWriteTokens=result.usage.input_tokens_details?.cache_write_tokens??0
  // Missing cache-write detail is not proof of zero writes. Hold the possible
  // surcharge separately so the reported token counts remain provider counts.
  const unpricedWrites=result.usage.input_tokens_details?.cache_write_tokens===undefined
    ? inputTokens-cachedTokens : 0
  const reasoningTokens=result.usage.output_tokens_details?.reasoning_tokens??0
  if (result.model!==m.model || total!==inputTokens+outputTokens || reasoningTokens>outputTokens)
    throw Error('Inconsistent GPT-6 response model or usage')
  const spentNanoUSD=charge6(m,inputTokens,outputTokens,cachedTokens,cacheWriteTokens)
  const marginNanoUSD=unpricedWrites*(m.inputRate*250)
  return {inputTokens,outputTokens,cachedTokens,cacheWriteTokens,reasoningTokens,spentNanoUSD,marginNanoUSD}
}

const item=z.object({type:z.string()}).passthrough()
const identifier=z.string().min(1)
const call=z.object({call_id:identifier,name:identifier,arguments:z.string()})
export function decode6(raw:unknown) {
  const {output}=z.object({status:z.literal('completed'),output:z.array(item).min(1)}).parse(raw)
  const calls=[],parts:string[]=[]
  for (const entry of output) {
    if (entry.type==='reasoning') continue
    if (entry.type==='function_call') {
      const c=call.parse(entry)
      const args:unknown=JSON.parse(c.arguments)
      if (!isJsonArguments(args)) throw Error('Invalid Responses function arguments')
      calls.push({id:c.call_id,alias:c.name,args})
    } else if (entry.type==='message') {
      const message=z.object({role:z.literal('assistant'),
        content:z.array(z.object({type:z.literal('output_text'),text:z.string()}))}).parse(entry)
      parts.push(...message.content.map(p=>p.text))
    } else throw Error('Unexpected Responses output item')
  }
  if (!calls.length&&!parts.length) throw Error('Missing terminal message')
  return {calls,output,stop:parts.join('').trim()==='schema_changed'?'schema_changed' as const:'done' as const}
}

export class OpenAIRequestError extends Error {
  constructor(readonly stage:'access'|'count'|'inference',readonly status:number,readonly code?:string) {
    super('OpenAI '+stage+' HTTP '+status+(code?' ('+code+')':''))
  }
  get unavailable() {return [401,403,404].includes(this.status)||this.code==='model_not_found'}
}
export async function openAIRequest(token:string,stage:OpenAIRequestError['stage'],model:string,
    signal:AbortSignal,body?:Record<string,unknown>) {
  if (!gpt6(model)||!token) throw Error('Expected a supported GPT-6 model and OpenAI credential')
  const url=stage==='access'?'https://api.openai.com/v1/models/'+model:
    stage==='count'?responsesUrl+'/input_tokens':responsesUrl
  const response=await fetch(url,{method:stage==='access'?'GET':'POST',signal,redirect:'error',
    headers:{'content-type':'application/json',authorization:'Bearer '+token},
    ...(body?{body:JSON.stringify(body)}:{})})
  if (!response.ok) {
    const code=(await response.json().catch(()=>null))?.error?.code
    throw new OpenAIRequestError(stage,response.status,
      typeof code==='string' && /^[a-z_]{1,64}$/.test(code)?code:undefined)
  }
  return response.json() as Promise<unknown>
}
export async function count6(token:string,request:Record<string,unknown>,signal:AbortSignal){
  const {model,input,tools}=request
  if (typeof model!=='string') throw Error('Missing model')
  const raw=await openAIRequest(token,'count',model,signal,{model,input,tools})
  const {input_tokens}=z.object({object:z.literal('response.input_tokens'),input_tokens:count.positive()}).parse(raw)
  if (input_tokens>gpt6InputCap) throw Error('Input token limit exceeded before inference')
  return input_tokens
}
