import type { LunaExecutionContext } from './contracts'
import { hashCanonicalJson } from './canonicalJson'
import type { DurableTurnJob } from './durableTurnQueue'
import { museProbeAllowed } from './museBridge'
import type { MuseBindings } from './museProtocol'

type Scope=Pick<LunaExecutionContext,'tenantId'|'conversationId'|'customerAddress'|'phoneNumberId'>
type Storage=Pick<DurableObjectStorage,'get'|'put'>
type Receipt={step_key:string;status:string;result_json:string|null;error_code:string|null}
const SOURCE='6832e63d-a4e1-4a49-8d96-0e19ef8816e7'
const SAFE_KEYS=new Set(['internal-inbound','conversation','pending-proposal','initial-state','initial-memory','turn-clock','initial-history','identity','identity-trace','prepare:0','model:0'])

// One-time staging recovery of the known failed synthetic smoke. Called under
// the conversation serial executor. Never replay or delete the failed receipt.
export async function reconcileSyntheticMuseSmoke(storage:Storage,env:MuseBindings,scope:Scope){
  const refused=(reason:string)=>({ok:false,code:'SMOKE_RECONCILIATION_REFUSED',reason})
  if(!museProbeAllowed(env,scope))return refused('scope')
  const id=await hashCanonicalJson({tenant:scope.tenantId,conversation:scope.conversationId,source:SOURCE})
  const job=await storage.get<DurableTurnJob>('luna-job:'+id)
  const queue=await storage.get<string[]>('luna-job-queue')
  if(!job||job.status!=='requires_reconciliation'||job.errorCode!=='GROQ_REQUEST_INVALID'||job.result!==undefined||!queue||queue.length!==1||queue[0]!==id)return refused('job-or-queue')
  const payload=job.payload as {kind?:string;context?:LunaExecutionContext}
  const ctx=payload?.context
  if(payload?.kind!=='internal-chat'||!ctx||ctx.tenantId!==scope.tenantId||ctx.moduleId!=='petshop'||ctx.conversationId!==scope.conversationId||ctx.customerAddress!==scope.customerAddress||ctx.phoneNumberId!==scope.phoneNumberId||ctx.sourceMessageId!==SOURCE)return refused('payload-scope')
  const prefix='luna-journal:'+await hashCanonicalJson([ctx.tenantId,ctx.moduleId,ctx.conversationId,SOURCE])+':'
  const header=await storage.get<{keys:string[]}>(prefix+'header')
  if(!header||!Array.isArray(header.keys)||header.keys.length!==SAFE_KEYS.size||new Set(header.keys).size!==SAFE_KEYS.size||header.keys.some(k=>!SAFE_KEYS.has(k)))return refused('unexpected-checkpoint-keys')
  for(const key of header.keys){
    const row=await storage.get<Receipt>(prefix+key)
    if(!row||row.step_key!==key)return refused('missing-checkpoint')
    if(key==='model:0'){
      if(row.status!=='failed'||row.error_code!=='GROQ_REQUEST_INVALID'||row.result_json!==null)return refused('model-not-proved-failed')
    }else if(row.status!=='complete'||row.result_json===null||row.error_code!==null)return refused('pre-model-checkpoint-not-complete')
  }
  // Retain the exact failure, source and all journal receipts for audit.
  // Only remove the sole proved-no-business-effect job from the active queue.
  await storage.put({['luna-job:'+id]:{...job,reconciledAtMs:Date.now(),reconciliationCode:'QA_FIRST_MODEL_FAILED_NO_OPERATION'},'luna-job-queue':[]})
  return {ok:true,code:'QA_FIRST_MODEL_FAILED_NO_OPERATION',jobId:id}
}
