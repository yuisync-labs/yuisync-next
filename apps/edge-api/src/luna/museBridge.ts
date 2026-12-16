import type { LunaExecutionContext, LunaProviderResponse, MuseStepReceipt } from './contracts'
import { explicitConfirmation, museConfirmationReferences } from './commitProposal'
import { GroqProviderError } from './providers/groqProvider'
import { FINISH_TURN } from './finishTurn'
import { matchesToolSchema } from './toolSchema'
import { museTenant,museSelected,museTimeoutMs,parseMuseReply,json,uuid,identifier,secureEqual,isRecord,type MuseBindings,type MuseInput,type MuseResponse,type Confirmation } from './museProtocol'

type Provider={model:string;museBridge?:boolean;operationalReplies?:boolean;restoreMuseStep?(receipt:MuseStepReceipt):void;complete(input:MuseInput):Promise<LunaProviderResponse & {requestLimit:number|null;tokenLimit?:number|null}>}
// Diagnostics must never include the packet, key, history, stack or headers.
// Preserve ordinary runtime error text, redact any suspicious payload wholesale.
export function safeMuseHookError(error:unknown,key:string,messages:MuseInput['messages']):{errorName:string;errorMessage:string}{
  if(!(error instanceof Error))return {errorName:'UnknownError',errorMessage:'Non-Error rejection (details withheld)'}
  const name=/^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(error.name)?error.name:'Error'
  let message=error.message
  // Exact secret and authorization redaction, even when embedded in a runtime error.
  if(key)message=message.split(key).join('[redacted]')
  message=message.replace(/Bearer\s+[^\s,;]+/gi,'Bearer [redacted]')
  // A serialized request or user/system/tool content is never emitted.
  if(/[{}]|"(?:messages|tools|authorization|content|key|callbacks)"\s*:/i.test(message)
    || messages.some(m=>typeof m.content==='string'&&m.content.length>0&&message.includes(m.content)))
    return {errorName:name,errorMessage:'[redacted: possible request content]'}
  return {errorName:name,errorMessage:message.replace(/[\r\n\t]/g,' ').slice(0,300)}
}
const STAGING_MUSE_HOOK='https://muse-bridge-hook-staging.gabrielboalento3004.workers.dev/hook'
type ProbeScope=Pick<LunaExecutionContext,'tenantId'|'conversationId'|'customerAddress'|'phoneNumberId'>
export function museProbeAllowed(env:MuseBindings,ctx:ProbeScope):boolean{
  // Strict synthetic session, exact target, no real conversations or arbitrary hosts.
  return ctx.conversationId==='muse-qa-agent'&&ctx.customerAddress==='000000000001'&&
    museSelected(env,ctx)&&museTenant(env,ctx.tenantId)?.hook===STAGING_MUSE_HOOK
}
export async function probeMuseTransport(env:MuseBindings,ctx:ProbeScope){
  const config=museTenant(env,ctx.tenantId)
  if(!config||!museProbeAllowed(env,ctx))return {ok:false,code:'PROBE_NOT_ALLOWED'}
  const bindingPresent=!!env.MUSE_HOOK,bindingFetchAvailable=typeof env.MUSE_HOOK?.fetch==='function'
  const probeId=crypto.randomUUID(),started=Date.now()
  const controller=new AbortController(),timeout=setTimeout(()=>controller.abort(),5000)
  const diagnostics={probeId,bindingPresent,bindingFetchAvailable,transport:'service_binding',method:'POST',path:'/hook'}
  try{
    if(!bindingFetchAvailable)throw Error('MUSE_HOOK_BINDING_MISSING')
    // Intentionally invalid protocol version; never a valid step or callback.
    // Cloudflare's staging compatibility date does not support redirect:'error'.
    // Manual redirects are not followed, so Bearer is never forwarded.
    const response=await env.MUSE_HOOK!.fetch(STAGING_MUSE_HOOK,{method:'POST',redirect:'manual',signal:controller.signal,headers:{'content-type':'application/json','authorization':'Bearer '+config.key},body:JSON.stringify({version:0,tenantId:ctx.tenantId,conversationId:ctx.conversationId,stepId:probeId})})
    const status=response.status
    await response.body?.cancel()
    return {...diagnostics,ok:status===400||status===422,status,durationMs:Date.now()-started}
  }catch(error){return {...diagnostics,ok:false,...safeMuseHookError(error,config.key,[]),durationMs:Date.now()-started}}
  finally{clearTimeout(timeout);controller.abort()}
}
type Pending={tenant:string;conversation:string;accept(kind:'tool'|'response',body:unknown):boolean}
export class MuseStepBroker {
  private pending=new Map<string,Pending>()
  // No SQL or execution at this endpoint. It accepts exactly one intent for a
  // currently waiting journaled step; the native Luna loop executes the tool.
  async receive(body:unknown,kind:'tool'|'response'):Promise<Response>{
    if(!isRecord(body)||!uuid(body.stepId))return json({code:'INVALID_STEP'},400)
    const p=this.pending.get(body.stepId)
    if(!p||p.tenant!==body.tenantId||p.conversation!==body.conversationId)return json({code:'STEP_EXPIRED'},410)
    if(!p.accept(kind,body))return json({code:'INVALID_ACTION_OR_RESPONSE'},422)
    this.pending.delete(body.stepId)
    return json({accepted:true},202)
  }
  async step(env:MuseBindings,ctx:LunaExecutionContext,input:MuseInput,refs:readonly {proposal_id:string;proposal_version:number}[],deadline:number):Promise<MuseResponse>{
    const config=museTenant(env,ctx.tenantId)
    if(!config||!env.LUNA_AI_BUDGET||!museSelected(env,ctx))throw Error('MUSE_DISABLED')
    if(Date.now()>=deadline)throw Error('MUSE_TIMEOUT')
    const stepId=crypto.randomUUID()
    const outputLimit=Math.min(input.maxCompletionTokens??800,800)
    const confirmations:Confirmation[]=refs.map(r=>({...r,token:crypto.randomUUID()}))
    const tools=input.tools.filter(t=>t.name!=='commit_confirmed_proposal'||confirmations.length>0)
    const callbackOrigin=new URL(env.MUSE_CALLBACK_ORIGIN!).origin
    const packet={version:1,tenantId:ctx.tenantId,conversationId:ctx.conversationId,stepId,sourceMessageId:ctx.sourceMessageId,expiresAt:deadline,
      messages:input.messages,tools,confirmations,maxCompletionTokens:outputLimit,
      callbacks:{tool:callbackOrigin+'/api/internal/muse/tool',response:callbackOrigin+'/api/internal/muse/response'}}
    // Conservative byte bound plus message framing; Muse must honor the limit.
    const bound=new TextEncoder().encode(JSON.stringify(packet)).length+1024+outputLimit
    const budget=env.LUNA_AI_BUDGET.get(env.LUNA_AI_BUDGET.idFromName('muse:'+ctx.tenantId))
    const charge=await budget.fetch('https://budget/muse-charge',{method:'POST',body:JSON.stringify({id:stepId,bound})})
    await charge.arrayBuffer()
    if(!charge.ok)throw Error('MUSE_BUDGET_UNAVAILABLE')
    const remaining=deadline-Date.now()
    if(remaining<=0)throw Error('MUSE_TIMEOUT')
    const controller=new AbortController()
    let timer:ReturnType<typeof setTimeout>|undefined
    const started=Date.now()
    try {
      return await new Promise<MuseResponse>((resolve,reject)=>{
        timer=setTimeout(()=>reject(Error('MUSE_TIMEOUT')),remaining)
        this.pending.set(stepId,{tenant:ctx.tenantId,conversation:ctx.conversationId,accept:(kind,body)=>{
          if(Date.now()>=deadline)return false
          const parsed=parseMuseReply(body,kind,{...input,tools},confirmations,bound,outputLimit)
          if(!parsed)return false
          if(parsed.toolCalls.some(c=>!matchesToolSchema(JSON.parse(c.function.arguments),c.function.name==='finish_turn'?FINISH_TURN.parameters:tools.find(t=>t.name===c.function.name)!.parameters)))return false
          resolve(parsed);return true
        }})
        const init:RequestInit={method:'POST',redirect:'manual',signal:controller.signal,headers:{'content-type':'application/json','authorization':'Bearer '+config.key},body:JSON.stringify(packet)}
        // This same-account workers.dev target must use the private staging binding.
        // A missing/rejected binding fails to Luna, never retries by public fetch.
        const boundHook=config.hook===STAGING_MUSE_HOOK
        const transport=boundHook?'service_binding':'https'
        const bindingPresent=!!env.MUSE_HOOK
        const bindingFetchAvailable=typeof env.MUSE_HOOK?.fetch==='function'
        let phase='dispatch'
        const diagnostic={tenantId:ctx.tenantId,traceId:ctx.traceId,transport,method:'POST',path:boundHook?'/hook':'[configured HTTPS]',bindingPresent,bindingFetchAvailable}
        console.info('muse.hook.start',diagnostic)
        // Catch synchronous failures as well as rejected promises, preserving
        // the original error details after removing credentials and payloads.
        void Promise.resolve().then(()=>{
          if(!boundHook)return fetch(config.hook,init)
          if(!bindingFetchAvailable)throw Error('MUSE_HOOK_BINDING_MISSING')
          return env.MUSE_HOOK!.fetch(config.hook,init)
        })
          .then(async response=>{
            console.info('muse.hook.ack',{...diagnostic,status:response.status})
            phase='response_body'
            await response.body?.cancel()
            if(!response.ok)reject(Error('MUSE_HOOK_REJECTED'))
          })
          .catch(error=>{
            const detail=safeMuseHookError(error,config.key,input.messages)
            console.info('muse.hook.unavailable',{...diagnostic,phase,...detail})
            reject(Error('MUSE_HOOK_UNAVAILABLE'))
          })
      })
    }finally{
      if(timer!==undefined)clearTimeout(timer);this.pending.delete(stepId);controller.abort()
      console.info('muse.step',{tenantId:ctx.tenantId,traceId:ctx.traceId,durationMs:Date.now()-started,reservedTokens:bound})
    }
  }
}
async function beforeMuseDeadline<T>(deadline:number,run:()=>Promise<T>):Promise<T>{
  const remaining=deadline-Date.now()
  if(remaining<=0)throw Error('MUSE_TIMEOUT')
  let timer:ReturnType<typeof setTimeout>|undefined
  try{return await Promise.race([run(),new Promise<never>((_,reject)=>{timer=setTimeout(()=>reject(Error('MUSE_TIMEOUT')),remaining)})])}
  finally{if(timer!==undefined)clearTimeout(timer)}
}
export function withMuse(fallback:Provider,env:MuseBindings,db:D1Database,ctx:LunaExecutionContext,broker?:MuseStepBroker):Provider{
  if(!broker||!museSelected(env,ctx))return fallback
  let fellBack=false,deadline=0,steps=0,reason:MuseStepReceipt['reason']
  const timeout=museTimeoutMs(env.MUSE_TIMEOUT_MS)
  const receipt=(route:MuseStepReceipt['route']):MuseStepReceipt=>({route,attempts:steps,deadlineMs:deadline,...(reason?{reason}:{})})
  const logFallback=()=>console.info('muse.fallback',{tenantId:ctx.tenantId,traceId:ctx.traceId,reason})
  return {model:'muse-agent/'+fallback.model,museBridge:true,operationalReplies:fallback.operationalReplies,
    restoreMuseStep(saved){
      // A resumed journal replays receipts instead of calling complete().
      // Rehydrate the original wall-clock window and sticky fallback state.
      steps=Math.max(steps,saved.attempts)
      if(saved.deadlineMs)deadline=saved.deadlineMs
      if(saved.route==='fallback'){fellBack=true;reason=saved.reason}
    },
    async complete(input){
    if(!fellBack&&steps<5){
      steps++
      if(!deadline)deadline=Date.now()+timeout
      try {
        if(Date.now()>=deadline)throw Error('MUSE_TIMEOUT')
        const result=await beforeMuseDeadline(deadline,async()=>{
        const last=[...input.messages].reverse().find(m=>m.role==='user')?.content??''
        const refs=input.tools.some(t=>t.name==='commit_confirmed_proposal')&&
          (explicitConfirmation(last,'')||/^confirmo /i.test(last.trim())||/^(sim|confirmo) .*para (entrega|retirada)[.! ]*$/i.test(last.trim()))
          ?await museConfirmationReferences(db,ctx):[]
        return broker.step(env,ctx,input,refs,deadline)
        })
        console.info('muse.step.completed',{tenantId:ctx.tenantId,traceId:ctx.traceId,promptTokens:result.usage.promptTokens,completionTokens:result.usage.completionTokens})
        return {...result,museStep:receipt('muse')}
      }catch(error){
        fellBack=true
        const code=error instanceof Error?error.message:''
        reason=code==='MUSE_TIMEOUT'?'timeout':code==='MUSE_BUDGET_UNAVAILABLE'?'budget':'hook_unavailable'
        logFallback()
      }
    }else if(!fellBack){fellBack=true;reason='step_limit';logFallback()}
    // Continue the same journal/SDK turn, preserving all tool/commit receipts.
    try{return {...await fallback.complete(input),museStep:receipt('fallback')}}catch(error){
      if(error instanceof GroqProviderError)console.info('muse.fallback.provider_error',{tenantId:ctx.tenantId,traceId:ctx.traceId,code:error.code,diagnostic:error.diagnostic})
      throw error
    }
  }}
}

export async function handleMuseCallback(request:Request,env:MuseBindings & {LUNA_AGENT?:DurableObjectNamespace}):Promise<Response|null>{
  const match=/^\/api\/internal\/muse\/(tool|response)$/.exec(new URL(request.url).pathname)
  if(!match)return null
  if(env.APP_ENV!=='staging'||env.MUSE_ENABLED!=='true')return json({code:'NOT_FOUND'},404)
  if(request.method!=='POST')return json({code:'METHOD_NOT_ALLOWED'},405)
  const auth=request.headers.get('authorization')??''
  if(!auth.startsWith('Bearer ')||auth.length>1024)return json({code:'UNAUTHORIZED'},401)
  if(Number(request.headers.get('content-length'))>64*1024)return json({code:'TOO_LARGE'},413)
  let body:unknown
  try{const raw=await request.text();if(new TextEncoder().encode(raw).length>64*1024)return json({code:'TOO_LARGE'},413);body=JSON.parse(raw)}catch{return json({code:'INVALID_JSON'},400)}
  if(!isRecord(body)||!identifier(body.tenantId)||!identifier(body.conversationId)||!uuid(body.stepId))return json({code:'INVALID_STEP'},400)
  const config=museTenant(env,body.tenantId)
  if(!config||!await secureEqual(config.key,auth.slice(7))||!config.conversations.includes(body.conversationId))return json({code:'UNAUTHORIZED'},401)
  if(!env.LUNA_AGENT)return json({code:'NOT_CONFIGURED'},503)
  const stub=env.LUNA_AGENT.get(env.LUNA_AGENT.idFromName(body.tenantId+':petshop:'+body.conversationId))
  return stub.fetch('https://luna.internal/muse/'+match[1],{method:'POST',body:JSON.stringify(body)})
}

export async function museConversationActive(db:D1Database,ctx:LunaExecutionContext):Promise<boolean>{
  const row=await db.prepare(`SELECT t.status AS thread_status,c.status AS luna_status FROM chat_threads t LEFT JOIN luna_conversations c ON c.tenant_id=t.tenant_id AND c.module_id=t.module_id AND c.conversation_id=t.id WHERE t.tenant_id=?1 AND t.module_id=?2 AND t.id=?3 LIMIT 1`).bind(ctx.tenantId,ctx.moduleId,ctx.conversationId).first<{thread_status:string;luna_status:string|null}>()
  return row?.thread_status==='open'&&row.luna_status==='active'
}
