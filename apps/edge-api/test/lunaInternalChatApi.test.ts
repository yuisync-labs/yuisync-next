import { env } from 'cloudflare:workers'
import { beforeAll, afterEach, describe, expect, it, vi } from 'vitest'
import * as auth from '../src/auth/betterAuthRuntime'
import { handleInternalChatApiRequest } from '../src/internalChatApi'

const db=env.DB!,tenant='native-api-tenant',principal='native-api-owner',thread='native-api-thread'
beforeAll(async()=>{
 const now=Date.now()
 await db.batch([
  db.prepare(`INSERT INTO tenants(id,slug,name,status,created_at_ms,updated_at_ms) VALUES(?1,?1,'Fixture','active',?2,?2)`).bind(tenant,now),
  db.prepare(`INSERT INTO identity_principals(id,provider,subject,status,created_at_ms,updated_at_ms) VALUES(?1,'better-auth',?1,'active',?2,?2)`).bind(principal,now),
  db.prepare(`INSERT INTO tenant_memberships(tenant_id,principal_id,role,status,module_permissions_json,created_at_ms,updated_at_ms) VALUES(?1,?2,'owner','active','{}',?3,?3)`).bind(tenant,principal,now),
  db.prepare(`INSERT INTO chat_threads(tenant_id,module_id,id,channel,external_thread_id,status,created_at_ms,updated_at_ms) VALUES(?1,'petshop',?2,'internal','5532999990001','open',?3,?3)`).bind(tenant,thread,now),
 ])
})
afterEach(()=>vi.restoreAllMocks())
function fixture(){
 vi.spyOn(auth,'getBetterAuthSession').mockResolvedValue({user:{id:principal,name:'Fixture',email:'fixture@staging.invalid',emailVerified:true,createdAt:new Date(),updatedAt:new Date()},session:{id:'fixture-session',userId:principal,token:'private-fixture-cookie',expiresAt:new Date(Date.now()+60000),createdAt:new Date(),updatedAt:new Date()}})
 const forward=vi.fn(async(_request:Request)=>Response.json({accepted:true,turn_id:'a'.repeat(64),status:'queued'},{status:202}))
 const namespace={idFromName:vi.fn(name=>name),get:vi.fn(()=>({fetch:forward,__unsafe_ensureInitialized:async()=>{}}))}
 const bindings={...env,APP_ENV:'staging',LUNA_RUNTIME:'native',LUNA_INTERNAL_CHAT_ENABLED:'true',GROQ_API_KEY:'fixture-key',LUNA_MODEL:'openai/gpt-oss-20b',RELEASE_SHA:'fixture-sha',LUNA_NATIVE:namespace} as any
 const submit=(body:unknown,scope=tenant)=>new Request('https://fixture.invalid/api/chat/respond',{method:'POST',headers:{'content-type':'application/json','x-tenant-id':scope,'x-module-id':'petshop',cookie:'private-fixture-cookie'},body:JSON.stringify(body)})
 return{forward,namespace,bindings,submit}
}
describe('Internal chat authenticated durable dispatch',()=>{
 it('constructs trusted identity and payload without forwarding cookies or model-supplied IDs',async()=>{
  const f=fixture()
  const response=await handleInternalChatApiRequest(f.submit({sessionId:thread,clientMessageId:'api-msg-1',message:'Olá',principalId:'attacker',customerAddress:'12345678',tenantId:'attacker'}),f.bindings)
  expect(response?.status).toBe(202);await response!.json()
  expect(f.namespace.idFromName).toHaveBeenCalledWith(`${tenant}:petshop:${thread}`)
  const forwarded=f.forward.mock.calls[0][0]
  expect(forwarded.headers.has('cookie')).toBe(false)
  expect(await forwarded.json()).toMatchObject({principalId:principal,context:{tenantId:tenant,customerAddress:'5532999990001',sourceMessageId:'api-msg-1',executionMode:'staging'}})
 })
 it('rejects missing idempotency identity and unauthorized tenants before dispatch',async()=>{
  const f=fixture()
  expect((await handleInternalChatApiRequest(f.submit({sessionId:thread,message:'Olá'}),f.bindings))?.status).toBe(400)
  expect((await handleInternalChatApiRequest(f.submit({sessionId:thread,clientMessageId:'api-msg',message:'Olá'},'foreign-tenant'),f.bindings))?.status).toBe(403)
  expect(f.forward).not.toHaveBeenCalled()
 })
 it('authenticates scoped status reads and forwards only GET, never another submit',async()=>{
  const f=fixture()
  const request=new Request(`https://fixture.invalid/api/chat/turns/latest?sessionId=${thread}`,{headers:{'x-tenant-id':tenant,'x-module-id':'petshop'}})
  const response=await handleInternalChatApiRequest(request,f.bindings);await response!.json()
  expect(f.forward.mock.calls[0][0].method).toBe('GET')
  expect(new URL(f.forward.mock.calls[0][0].url).pathname).toBe('/turns/latest')
 })
 it('exige tenant liberado para Think em staging, mesmo com sessão válida',async()=>{
  const f=fixture(),bindings={...f.bindings,LUNA_RUNTIME:'think',LUNA_THINK:f.namespace,AI:{}}
  const payload={sessionId:thread,clientMessageId:'allowlisted-msg',message:'Olá'}
  expect((await handleInternalChatApiRequest(f.submit(payload),bindings))?.status).toBe(403)
  expect(f.forward).not.toHaveBeenCalled()
  expect((await handleInternalChatApiRequest(f.submit(payload),{...bindings,LUNA_THINK_TENANT_IDS:tenant}))?.status).toBe(202)
  expect(f.forward).toHaveBeenCalledOnce()
 })
 it('routes both synthetic arms and disabled Muse to the same classic DO, not Think',async()=>{
  const f=fixture(), control='native-api-control',now=Date.now()
  await db.prepare(`INSERT INTO chat_threads(tenant_id,module_id,id,channel,external_thread_id,status,created_at_ms,updated_at_ms) VALUES(?1,'petshop',?2,'internal','5532999990002','open',?3,?3)`).bind(tenant,control,now).run()
  const thinkForward=vi.fn(),thinkNamespace={idFromName:vi.fn(),get:vi.fn(()=>({fetch:thinkForward}))}
  const bindings={...f.bindings,LUNA_RUNTIME:'think',LUNA_THINK:thinkNamespace,LUNA_AGENT:f.namespace,LUNA_PROVIDER:'groq',
   LUNA_THINK_TENANT_IDS:'',MUSE_ENABLED:'true',MUSE_CALLBACK_ORIGIN:'https://fixture.invalid',
   MUSE_TENANTS_JSON:JSON.stringify({[tenant]:{key:'x'.repeat(32),hook:'https://muse.invalid/hook',conversations:[thread],controlConversations:[control],phones:['5532999990001','5532999990002'],whatsapp:false}})}
  for(const [sessionId,settings] of [[thread,bindings],[control,bindings],[thread,{...bindings,MUSE_ENABLED:'false'}]] as const){
   const response=await handleInternalChatApiRequest(f.submit({sessionId,clientMessageId:'comparison-'+crypto.randomUUID(),message:'Olá'}),settings)
   expect(response?.status).toBe(202)
   await response!.json()
   const forwarded=f.forward.mock.calls.at(-1)![0]
   expect(await forwarded.json()).toMatchObject({provider:'groq',model:bindings.LUNA_MODEL,context:{conversationId:sessionId}})
  }
  const status=new Request(`https://fixture.invalid/api/chat/turns/latest?sessionId=${thread}`,{headers:{'x-tenant-id':tenant,'x-module-id':'petshop'}})
  expect((await handleInternalChatApiRequest(status,{...bindings,MUSE_ENABLED:'false'}))?.status).toBe(202)
  expect(f.forward.mock.calls.at(-1)![0].method).toBe('GET')
  expect(thinkForward).not.toHaveBeenCalled()
 })
 it('cannot enable internal testing in production even with the flag set',async()=>{
  const f=fixture()
  expect((await handleInternalChatApiRequest(f.submit({}),{...f.bindings,APP_ENV:'production'}))?.status).toBe(404)
  expect(f.forward).not.toHaveBeenCalled()
 })
 it('requires an authenticated employee to resume both Chat and Luna, including a legacy partial reopen',async()=>{
  const f=fixture(),bindings={...f.bindings,APP_ENV:'local',LUNA_RUNTIME:'think',LUNA_THINK:f.namespace}
  const now=Date.now()
  await db.prepare("INSERT INTO luna_conversations(tenant_id,module_id,conversation_id,state_json,status,version,created_at_ms,updated_at_ms) VALUES(?,'petshop',?,'{\"handoff_reason\":\"customer\"}','handoff',1,?,?)").bind(tenant,thread,now,now).run()
  // The legacy UI reopens only Chat. Think must still remain paused.
  const request=(scope=tenant)=>new Request('https://fixture.invalid/api/chat/automation/resume',{method:'POST',headers:{'content-type':'application/json','x-tenant-id':scope,'x-module-id':'petshop'},body:JSON.stringify({sessionId:thread,principalId:'attacker'})})
  expect((await handleInternalChatApiRequest(request('foreign'),bindings))?.status).toBe(403)
  expect((await handleInternalChatApiRequest(request(),bindings))?.status).toBe(200)
  expect(await db.prepare('SELECT status FROM luna_conversations WHERE tenant_id=? AND conversation_id=?').bind(tenant,thread).first()).toEqual({status:'active'})
  expect(await db.prepare("SELECT json_extract(context_json,'$.think.resumed_by') principal FROM chat_threads WHERE tenant_id=? AND id=?").bind(tenant,thread).first()).toEqual({principal})
  expect((await(await handleInternalChatApiRequest(request(),bindings))!.json())).toEqual({resumed:true,idempotent:true})
  expect(f.forward).not.toHaveBeenCalled()
 })
})
