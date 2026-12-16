import type { LunaExecutionContext, LunaProviderResponse, LunaToolDefinition, LunaMessage } from './contracts'

export type MuseTenant = { key: string; hook: string; conversations: string[]; controlConversations?: string[]; phones: string[]; whatsapp?: boolean }
export type MuseBindings = {
  APP_ENV?: string; MUSE_ENABLED?: string; MUSE_TENANTS_JSON?: string; MUSE_CALLBACK_ORIGIN?: string;
  MUSE_DAILY_TOKENS?: string; MUSE_TIMEOUT_MS?: string; LUNA_AI_BUDGET?: DurableObjectNamespace; MUSE_HOOK?: Fetcher
}
export type MuseInput = { messages: readonly LunaMessage[]; tools: readonly LunaToolDefinition[]; maxCompletionTokens?: number; toolChoice?: 'auto'|'required' }
export type Confirmation = { proposal_id: string; proposal_version: number; token: string }
export type MuseResponse = LunaProviderResponse & { requestLimit: null; tokenLimit: null }
export const identifier = (v: unknown): v is string => typeof v==='string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,159}$/.test(v)
export const uuid = (v: unknown): v is string => typeof v==='string' && /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(v)
export const json = (value: unknown,status=200) => Response.json(value,{status,headers:{'cache-control':'no-store'}})
function https(value: unknown): value is string {
  if(typeof value!=='string')return false
  try { const url=new URL(value); return url.protocol==='https:'&&!url.username&&!url.password&&!url.hash } catch { return false }
}
function configuredMuseTenant(env:MuseBindings,tenant:string):MuseTenant|undefined {
  if(env.APP_ENV!=='staging'||!identifier(tenant)||!https(env.MUSE_CALLBACK_ORIGIN))return
  const origin=new URL(env.MUSE_CALLBACK_ORIGIN)
  if(env.MUSE_CALLBACK_ORIGIN!==origin.origin)return
  try {
    const config=JSON.parse(env.MUSE_TENANTS_JSON??'{}') as Record<string,MuseTenant>
    const t=Object.hasOwn(config,tenant)?config[tenant]:undefined
    if(!t||typeof t.key!=='string'||t.key.length<32||!https(t.hook)||!Array.isArray(t.conversations)||!t.conversations.every(identifier)||!Array.isArray(t.phones)||!t.phones.every(p=>typeof p==='string'&&/^\d{8,15}$/.test(p)))return
    if(t.whatsapp!==false || (t.controlConversations!==undefined && (!Array.isArray(t.controlConversations)||!t.controlConversations.every(identifier)||t.controlConversations.some(c=>t.conversations.includes(c)))))return
    return t
  } catch {return}
}
export function museTenant(env:MuseBindings,tenant:string):MuseTenant|undefined {
  return env.MUSE_ENABLED==='true'?configuredMuseTenant(env,tenant):undefined
}
type SessionScope=Pick<LunaExecutionContext,'tenantId'|'conversationId'|'customerAddress'|'phoneNumberId'>
// Even with the hook switched off, both synthetic arms keep the same journal,
// provider and DO. Never move pending turn/status lookups to Think.
export function museTestSession(env:MuseBindings,ctx:SessionScope):boolean {
  const t=configuredMuseTenant(env,ctx.tenantId)
  return !!t&&ctx.phoneNumberId==='internal-no-whatsapp'&&t.phones.includes(ctx.customerAddress.replace(/\D/g,''))&&
    (t.conversations.includes(ctx.conversationId)||!!t.controlConversations?.includes(ctx.conversationId))
}
export function museTimeoutMs(value?:string):number {
  const configured=Number(value??5000)
  return Number.isFinite(configured)?Math.max(500,Math.min(60000,Math.trunc(configured))):5000
}
export function museSelected(env:MuseBindings,ctx:Pick<LunaExecutionContext,'tenantId'|'conversationId'|'customerAddress'|'phoneNumberId'>):boolean {
  const t=museTenant(env,ctx.tenantId)
  return !!t&&t.conversations.includes(ctx.conversationId)&&t.phones.includes(ctx.customerAddress.replace(/\D/g,''))&&ctx.phoneNumberId==='internal-no-whatsapp'
}
export async function secureEqual(a:string,b:string):Promise<boolean>{
  const digest=async(s:string)=>new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(s)))
  const [x,y]=await Promise.all([digest(a),digest(b)]);let diff=0
  for(let i=0;i<x.length;i++)diff|=x[i]^y[i]
  return diff===0
}
export function isRecord(v:unknown):v is Record<string,unknown>{return !!v&&typeof v==='object'&&!Array.isArray(v)}
export function parseMuseReply(body:unknown,kind:'tool'|'response',input:MuseInput,confirmations:readonly Confirmation[],bound:number,outputLimit:number):MuseResponse|undefined {
  if(!isRecord(body)||!isRecord(body.usage))return
  const {promptTokens,completionTokens}=body.usage
  if(typeof promptTokens!=='number'||typeof completionTokens!=='number'||!Number.isSafeInteger(promptTokens)||!Number.isSafeInteger(completionTokens)||promptTokens<0||completionTokens<0||completionTokens>outputLimit||promptTokens+completionTokens>bound)return
  const base={usage:{promptTokens,completionTokens},rateLimit:{remainingRequests:null,remainingTokens:null,resetRequests:null,resetTokens:null},requestLimit:null,tokenLimit:null}
  if(kind==='response'){
    if(typeof body.content!=='string'||!body.content.trim()||body.content.length>16000||'action' in body)return
    return {...base,content:body.content,toolCalls:[]}
  }
  const action=body.action
  if(!isRecord(action)||typeof action.name!=='string'||!isRecord(action.args)||!input.tools.some(t=>t.name===action.name))return
  const {name,args}=action
  if(name==='commit_confirmed_proposal'&&!confirmations.some(c=>c.proposal_id===args.proposal_id&&c.proposal_version===args.proposal_version&&c.token===action.confirmation_token))return
  return {...base,content:null,toolCalls:[{id:crypto.randomUUID(),type:'function',function:{name,arguments:JSON.stringify(args)}}]}
}
