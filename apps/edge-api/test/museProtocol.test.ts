import {describe,it,expect} from 'vitest'
import {museSelected,museTenant,museTestSession,museTimeoutMs,parseMuseReply,secureEqual,type MuseBindings,type MuseInput} from '../src/luna/museProtocol'
const env:MuseBindings={APP_ENV:'staging',MUSE_ENABLED:'true',MUSE_CALLBACK_ORIGIN:'https://staging.example.com',MUSE_TENANTS_JSON:JSON.stringify({tenant:{key:'x'.repeat(32),hook:'https://muse.example.com/hook',conversations:['test'],controlConversations:['control'],phones:['5532999999999'],whatsapp:false}})}
const ctx={tenantId:'tenant',conversationId:'test',customerAddress:'5532999999999',phoneNumberId:'internal-no-whatsapp'}
const input:MuseInput={messages:[],tools:[{name:'search_services',description:'',parameters:{}},{name:'commit_confirmed_proposal',description:'',parameters:{}}]}
const usage={promptTokens:10,completionTokens:3}
describe('Muse staging bridge protocol',()=>{
 it('fails closed outside staging or exact tenant/conversation/phone allowlist',()=>{
  expect(museSelected(env,ctx)).toBe(true)
  expect(museSelected({...env,APP_ENV:'production'},ctx)).toBe(false)
  expect(museSelected({...env,MUSE_ENABLED:'false'},ctx)).toBe(false)
  expect(museSelected(env,{...ctx,tenantId:'other'})).toBe(false)
  expect(museSelected(env,{...ctx,conversationId:'other'})).toBe(false)
  expect(museSelected(env,{...ctx,customerAddress:'5532888888888'})).toBe(false)
  expect(museSelected(env,{...ctx,phoneNumberId:'meta'})).toBe(false)
  expect(museTenant({...env,MUSE_TENANTS_JSON:'broken'},'tenant')).toBeUndefined()
 })
 it('keeps the A/B arms on the same native route while only Muse dispatch is disabled',()=>{
  const control={...ctx,conversationId:'control'},disabled={...env,MUSE_ENABLED:'false'}
  expect(museTestSession(env,ctx)).toBe(true)
  expect(museTestSession(env,control)).toBe(true)
  expect(museSelected(env,control)).toBe(false)
  expect(museTestSession(disabled,ctx)).toBe(true)
  expect(museSelected(disabled,ctx)).toBe(false)
  expect(museTestSession({...env,APP_ENV:'production'},ctx)).toBe(false)
  expect(museTestSession({...env,MUSE_CALLBACK_ORIGIN:'https://staging.example.com/path'},ctx)).toBe(false)
  const cfg=JSON.parse(env.MUSE_TENANTS_JSON!)
  cfg.tenant.whatsapp=true
  expect(museSelected({...env,MUSE_TENANTS_JSON:JSON.stringify(cfg)},ctx)).toBe(false)
  cfg.tenant.whatsapp=false;cfg.tenant.controlConversations=['test']
  expect(museTestSession({...env,MUSE_TENANTS_JSON:JSON.stringify(cfg)},ctx)).toBe(false)
 })
 it('allows a 60 second total window but preserves the default and lower bound',()=>{
  expect(museTimeoutMs()).toBe(5000);expect(museTimeoutMs('invalid')).toBe(5000)
  expect(museTimeoutMs('1')).toBe(500);expect(museTimeoutMs('60000')).toBe(60000);expect(museTimeoutMs('120000')).toBe(60000)
 })
 it('requires exact token and proposal version before commit intent is accepted',()=>{
  const action={name:'commit_confirmed_proposal',args:{proposal_id:'p1',proposal_version:2},confirmation_token:'secret'}
  const refs=[{proposal_id:'p1',proposal_version:2,token:'secret'}]
  expect(parseMuseReply({action,usage},'tool',input,[],100,20)).toBeUndefined()
  expect(parseMuseReply({action:{...action,confirmation_token:'wrong'},usage},'tool',input,refs,100,20)).toBeUndefined()
  expect(parseMuseReply({action:{...action,args:{...action.args,proposal_version:1}},usage},'tool',input,refs,100,20)).toBeUndefined()
  const accepted=parseMuseReply({action,usage},'tool',input,refs,100,20)
  expect(accepted?.toolCalls[0].function.arguments).not.toContain('secret')
 })
 it('rejects unexposed tools, over-budget usage and mixed response/action',()=>{
  expect(parseMuseReply({action:{name:'delete_database',args:{}},usage},'tool',input,[],100,20)).toBeUndefined()
  expect(parseMuseReply({content:'answer',usage:{...usage,completionTokens:21}},'response',input,[],100,20)).toBeUndefined()
  expect(parseMuseReply({content:'answer',action:{},usage},'response',input,[],100,20)).toBeUndefined()
  expect(parseMuseReply({content:'answer',usage},'response',input,[],100,20)?.content).toBe('answer')
 })
 it('compares tenant credentials exactly',async()=>{
  expect(await secureEqual('a','a')).toBe(true);expect(await secureEqual('a','b')).toBe(false)
 })
})
