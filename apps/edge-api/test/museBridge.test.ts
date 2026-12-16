import {describe,it,expect,vi,afterEach} from 'vitest'
import {MuseStepBroker,withMuse,safeMuseHookError,probeMuseTransport} from '../src/luna/museBridge'
import type {MuseBindings,MuseInput} from '../src/luna/museProtocol'
import type {LunaExecutionContext} from '../src/luna/contracts'
const ctx:LunaExecutionContext={tenantId:'tenant',moduleId:'petshop',conversationId:'test',customerAddress:'5532999999999',phoneNumberId:'internal-no-whatsapp',sourceMessageId:'m1',traceId:'trace',executionMode:'staging'}
const env:MuseBindings={APP_ENV:'staging',MUSE_ENABLED:'true',MUSE_TIMEOUT_MS:'500',MUSE_CALLBACK_ORIGIN:'https://staging.example.com',MUSE_TENANTS_JSON:JSON.stringify({tenant:{key:'x'.repeat(32),hook:'https://muse.example.com/hook',conversations:['test'],phones:['5532999999999'],whatsapp:false}}),LUNA_AI_BUDGET:{idFromName:()=>({}),get:()=>({fetch:async()=>new Response('{}')})} as unknown as DurableObjectNamespace}
const input:MuseInput={messages:[{role:'user',content:'Oi'}],tools:[]}
const usage={promptTokens:10,completionTokens:3}
afterEach(()=>{vi.unstubAllGlobals();vi.restoreAllMocks()})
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
 it('uses the private binding for the exact same-account hook and preserves Bearer and packet',async()=>{
  const broker=new MuseStepBroker()
  const publicFetch=vi.fn();vi.stubGlobal('fetch',publicFetch)
  const hook='https://muse-bridge-hook-staging.gabrielboalento3004.workers.dev/hook'
  const cfg=JSON.parse(env.MUSE_TENANTS_JSON!);cfg.tenant.hook=hook
  const privateFetch=vi.fn(async(url:string,init:RequestInit)=>{
   expect(url).toBe(hook);expect(init.method).toBe('POST');expect(init.redirect).toBe('manual')
   expect(new Headers(init.headers).get('authorization')).toBe('Bearer '+'x'.repeat(32))
   const packet=JSON.parse(String(init.body))
   expect(packet.callbacks.response).toBe('https://staging.example.com/api/internal/muse/response')
   expect((await broker.receive({tenantId:packet.tenantId,conversationId:packet.conversationId,stepId:packet.stepId,content:'Olá',usage},'response')).status).toBe(202)
   return new Response(null,{status:202})
  })
  const settings={...env,MUSE_TENANTS_JSON:JSON.stringify(cfg),MUSE_HOOK:{fetch:privateFetch} as unknown as Fetcher}
  expect((await broker.step(settings,ctx,input,[],Date.now()+1000)).content).toBe('Olá')
  expect(privateFetch).toHaveBeenCalledTimes(1);expect(publicFetch).not.toHaveBeenCalled()
  await expect(new MuseStepBroker().step({...settings,MUSE_HOOK:undefined},ctx,input,[],Date.now()+1000)).rejects.toThrow('MUSE_HOOK_UNAVAILABLE')
  const rejected=vi.fn(async()=>new Response(null,{status:403}))
  await expect(new MuseStepBroker().step({...settings,MUSE_HOOK:{fetch:rejected} as unknown as Fetcher},ctx,input,[],Date.now()+1000)).rejects.toThrow('MUSE_HOOK_REJECTED')
  expect(rejected).toHaveBeenCalledTimes(1);expect(publicFetch).not.toHaveBeenCalled()
  const redirected=vi.fn(async()=>new Response(null,{status:302,headers:{location:'https://untrusted.example/hook'}}))
  await expect(new MuseStepBroker().step({...settings,MUSE_HOOK:{fetch:redirected} as unknown as Fetcher},ctx,input,[],Date.now()+1000)).rejects.toThrow('MUSE_HOOK_REJECTED')
  expect(redirected).toHaveBeenCalledTimes(1);expect(publicFetch).not.toHaveBeenCalled()
 })
 it('records sanitized exception and distinguishes missing from rejecting service binding',async()=>{
  const hook='https://muse-bridge-hook-staging.gabrielboalento3004.workers.dev/hook'
  const cfg=JSON.parse(env.MUSE_TENANTS_JSON!);cfg.tenant.hook=hook
  const log=vi.spyOn(console,'info').mockImplementation(()=>{})
  const settings={...env,MUSE_TENANTS_JSON:JSON.stringify(cfg),MUSE_HOOK:{fetch:()=>{throw new TypeError('Service binding transport failed')}} as unknown as Fetcher}
  await expect(new MuseStepBroker().step(settings,ctx,input,[],Date.now()+1000)).rejects.toThrow('MUSE_HOOK_UNAVAILABLE')
  expect(log).toHaveBeenCalledWith('muse.hook.unavailable',expect.objectContaining({transport:'service_binding',bindingPresent:true,bindingFetchAvailable:true,phase:'dispatch',errorName:'TypeError',errorMessage:'Service binding transport failed'}))
  await expect(new MuseStepBroker().step({...settings,MUSE_HOOK:undefined},ctx,input,[],Date.now()+1000)).rejects.toThrow('MUSE_HOOK_UNAVAILABLE')
  expect(log).toHaveBeenCalledWith('muse.hook.unavailable',expect.objectContaining({bindingPresent:false,errorMessage:'MUSE_HOOK_BINDING_MISSING'}))
  expect(safeMuseHookError(new Error('Bearer '+cfg.tenant.key),cfg.tenant.key,input.messages).errorMessage).not.toContain(cfg.tenant.key)
  expect(safeMuseHookError(new Error('payload: {"content":"Oi"}'),cfg.tenant.key,input.messages).errorMessage).toBe('[redacted: possible request content]')
 })
 it('probes the private transport with an intentionally invalid packet only for the synthetic arm',async()=>{
  const cfg=JSON.parse(env.MUSE_TENANTS_JSON!)
  cfg.tenant.hook='https://muse-bridge-hook-staging.gabrielboalento3004.workers.dev/hook'
  cfg.tenant.conversations=['muse-qa-agent'];cfg.tenant.phones=['000000000001']
  const scope={...ctx,conversationId:'muse-qa-agent',customerAddress:'000000000001'}
  const fetchProbe=vi.fn(async(url:string,init:RequestInit)=>{
   expect(url).toBe(cfg.tenant.hook);expect(init.redirect).toBe('manual')
   expect(new Headers(init.headers).get('authorization')).toBe('Bearer '+cfg.tenant.key)
   expect(JSON.parse(String(init.body))).toMatchObject({version:0,conversationId:'muse-qa-agent',tenantId:'tenant'})
   expect(JSON.parse(String(init.body))).not.toHaveProperty('messages')
   return new Response(null,{status:422})
  })
  const publicFetch=vi.fn();vi.stubGlobal('fetch',publicFetch)
  const settings={...env,MUSE_TENANTS_JSON:JSON.stringify(cfg),MUSE_HOOK:{fetch:fetchProbe} as unknown as Fetcher}
  expect(await probeMuseTransport(settings,scope)).toMatchObject({ok:true,status:422,bindingPresent:true})
  expect(await probeMuseTransport(settings,{...scope,customerAddress:'5532999999999'})).toMatchObject({ok:false,code:'PROBE_NOT_ALLOWED'})
  expect(await probeMuseTransport({...settings,APP_ENV:'production'},scope)).toMatchObject({ok:false,code:'PROBE_NOT_ALLOWED'})
  expect(fetchProbe).toHaveBeenCalledTimes(1);expect(publicFetch).not.toHaveBeenCalled()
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
 it('shares a 60s deadline across two simulated 7s agent steps; restores sticky fallback from journal',async()=>{
  let now=100000
  vi.spyOn(Date,'now').mockImplementation(()=>now)
  const broker=new MuseStepBroker()
  const deadlines:number[]=[]
  vi.spyOn(broker,'step').mockImplementation(async(_env,_ctx,_input,_refs,deadline)=>{
   deadlines.push(deadline);now+=7000
   return {content:'agent',toolCalls:[],usage,rateLimit:{remainingRequests:null,remainingTokens:null,resetRequests:null,resetTokens:null},requestLimit:null,tokenLimit:null}
  })
  const complete=vi.fn(async()=>({content:'fallback',toolCalls:[],usage,rateLimit:{remainingRequests:null,remainingTokens:null,resetRequests:null,resetTokens:null},requestLimit:null}))
  const settings={...env,MUSE_TIMEOUT_MS:'60000'}
  const provider=withMuse({model:'luna',complete},settings,{} as D1Database,ctx,broker)
  const first=await provider.complete(input),second=await provider.complete(input)
  expect(first.museStep?.route).toBe('muse');expect(second.museStep?.route).toBe('muse')
  expect(deadlines).toEqual([160000,160000])
  now=160001
  const expired=await provider.complete(input)
  expect(expired.museStep).toMatchObject({route:'fallback',reason:'timeout',deadlineMs:160000})
  const resumed=withMuse({model:'luna',complete},settings,{} as D1Database,ctx,broker)
  resumed.restoreMuseStep?.(expired.museStep!)
  expect((await resumed.complete(input)).museStep?.route).toBe('fallback')
  expect(deadlines).toHaveLength(2)
  const disabled=withMuse({model:'luna',complete},{...settings,MUSE_ENABLED:'false'},{} as D1Database,ctx,broker)
  expect((await disabled.complete(input)).content).toBe('fallback')
  expect(deadlines).toHaveLength(2)
 })
 it('does not dispatch after budget refusal',async()=>{
  const denied={...env,LUNA_AI_BUDGET:{idFromName:()=>({}),get:()=>({fetch:async()=>new Response('{}',{status:429})})} as unknown as DurableObjectNamespace}
  const hook=vi.fn();vi.stubGlobal('fetch',hook)
  await expect(new MuseStepBroker().step(denied,ctx,input,[],Date.now()+1000)).rejects.toThrow('MUSE_BUDGET_UNAVAILABLE')
  expect(hook).not.toHaveBeenCalled()
 })
})
