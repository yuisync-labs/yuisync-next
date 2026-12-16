import {describe,it,expect,vi,afterEach} from 'vitest'
import {MuseStepBroker,withMuse} from '../src/luna/museBridge'
import type {MuseBindings,MuseInput} from '../src/luna/museProtocol'
import type {LunaExecutionContext} from '../src/luna/contracts'
const ctx:LunaExecutionContext={tenantId:'tenant',moduleId:'petshop',conversationId:'test',customerAddress:'5532999999999',phoneNumberId:'internal-no-whatsapp',sourceMessageId:'m1',traceId:'trace',executionMode:'staging'}
const env:MuseBindings={APP_ENV:'staging',MUSE_ENABLED:'true',MUSE_TIMEOUT_MS:'500',MUSE_CALLBACK_ORIGIN:'https://staging.example.com',MUSE_TENANTS_JSON:JSON.stringify({tenant:{key:'x'.repeat(32),hook:'https://muse.example.com/hook',conversations:['test'],phones:['5532999999999']}}),LUNA_AI_BUDGET:{idFromName:()=>({}),get:()=>({fetch:async()=>new Response('{}')})} as unknown as DurableObjectNamespace}
const input:MuseInput={messages:[{role:'user',content:'Oi'}],tools:[]}
const usage={promptTokens:10,completionTokens:3}
afterEach(()=>vi.unstubAllGlobals())
describe('Muse asynchronous broker',()=>{
 it('accepts one callback and rejects cross-conversation and replay',async()=>{
  const broker=new MuseStepBroker()
  vi.stubGlobal('fetch',vi.fn(async(_url:string,init:RequestInit)=>{
   const packet=JSON.parse(String(init.body))
   const body={tenantId:packet.tenantId,conversationId:packet.conversationId,stepId:packet.stepId,content:'Olá',usage}
   expect((await broker.receive({...body,conversationId:'other'},'response')).status).toBe(410)
   expect((await broker.receive(body,'response')).status).toBe(202)
   expect((await broker.receive(body,'response')).status).toBe(410)
   return new Response(null,{status:202})
  }))
  expect((await broker.step(env,ctx,input,[],Date.now()+1000)).content).toBe('Olá')
 })
 it('falls back once to Luna and preserves subsequent requests in same turn',async()=>{
  vi.stubGlobal('fetch',vi.fn(async()=>new Response(null,{status:202})))
  const broker=new MuseStepBroker()
  const complete=vi.fn(async()=>({content:'fallback',toolCalls:[],usage,rateLimit:{remainingRequests:null,remainingTokens:null,resetRequests:null,resetTokens:null},requestLimit:null}))
  const provider=withMuse({model:'luna',complete},env,{} as D1Database,ctx,broker)
  expect((await provider.complete(input)).content).toBe('fallback')
  await provider.complete(input)
  expect(complete).toHaveBeenCalledTimes(2)
  expect(fetch).toHaveBeenCalledTimes(1)
 })
 it('does not dispatch after budget refusal',async()=>{
  const denied={...env,LUNA_AI_BUDGET:{idFromName:()=>({}),get:()=>({fetch:async()=>new Response('{}',{status:429})})} as unknown as DurableObjectNamespace}
  const hook=vi.fn();vi.stubGlobal('fetch',hook)
  await expect(new MuseStepBroker().step(denied,ctx,input,[],Date.now()+1000)).rejects.toThrow('MUSE_BUDGET_UNAVAILABLE')
  expect(hook).not.toHaveBeenCalled()
 })
})
