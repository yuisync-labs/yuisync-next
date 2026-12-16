import {describe,it,expect,vi} from 'vitest'
import {reconcileSyntheticMuseSmoke} from '../src/luna/syntheticMuseSmokeRecovery'
import {hashCanonicalJson} from '../src/luna/canonicalJson'
import type {MuseBindings} from '../src/luna/museProtocol'
const source='6832e63d-a4e1-4a49-8d96-0e19ef8816e7'
const scope={tenantId:'tenant',conversationId:'muse-qa-agent',customerAddress:'000000000001',phoneNumberId:'internal-no-whatsapp'}
const env:MuseBindings={APP_ENV:'staging',MUSE_ENABLED:'true',MUSE_CALLBACK_ORIGIN:'https://staging.example.com',MUSE_TENANTS_JSON:JSON.stringify({tenant:{key:'x'.repeat(40),hook:'https://muse-bridge-hook-staging.gabrielboalento3004.workers.dev/hook',conversations:['muse-qa-agent'],phones:['000000000001'],whatsapp:false}})}
async function fixture(){
 const data=new Map<string,unknown>()
 const id=await hashCanonicalJson({tenant:scope.tenantId,conversation:scope.conversationId,source})
 const prefix='luna-journal:'+await hashCanonicalJson([scope.tenantId,'petshop',scope.conversationId,source])+':'
 const keys=['internal-inbound','conversation','pending-proposal','initial-state','initial-memory','turn-clock','initial-history','identity','identity-trace','prepare:0','model:0']
 const job={id,status:'requires_reconciliation',errorCode:'GROQ_REQUEST_INVALID',payload:{kind:'internal-chat',context:{...scope,moduleId:'petshop',sourceMessageId:source}}}
 data.set('luna-job:'+id,job);data.set('luna-job-queue',[id]);data.set(prefix+'header',{keys})
 for(const key of keys)data.set(prefix+key,{step_key:key,status:key==='model:0'?'failed':'complete',error_code:key==='model:0'?'GROQ_REQUEST_INVALID':null,result_json:key==='model:0'?null:'true'})
 const put=vi.fn(async(values:Record<string,unknown>)=>{for(const [k,v] of Object.entries(values))data.set(k,v)})
 const storage={get:async(key:string)=>data.get(key),put} as unknown as DurableObjectStorage
 return {data,id,prefix,keys,job,storage,put}
}
describe('one-time synthetic smoke reconciliation',()=>{
 it('removes only the proved first-model failure from the sole queue while retaining status and receipts',async()=>{
  const f=await fixture()
  expect(await reconcileSyntheticMuseSmoke(f.storage,env,scope)).toMatchObject({ok:true,jobId:f.id})
  expect(f.data.get('luna-job-queue')).toEqual([])
  expect(f.data.get('luna-job:'+f.id)).toMatchObject({...f.job,reconciliationCode:'QA_FIRST_MODEL_FAILED_NO_OPERATION'})
  expect(f.data.get(f.prefix+'model:0')).toMatchObject({status:'failed'})
  expect(await reconcileSyntheticMuseSmoke(f.storage,env,scope)).toMatchObject({ok:false})
  expect(f.put).toHaveBeenCalledTimes(1)
 })
 it('fails closed on extra checkpoints, ambiguous receipt, other queued jobs, and wrong scope',async()=>{
  const f=await fixture()
  f.data.set(f.prefix+'header',{keys:[...f.keys,'tool:commit']})
  expect(await reconcileSyntheticMuseSmoke(f.storage,env,scope)).toMatchObject({ok:false})
  f.data.set(f.prefix+'header',{keys:f.keys});f.data.set(f.prefix+'model:0',{step_key:'model:0',status:'running'})
  expect(await reconcileSyntheticMuseSmoke(f.storage,env,scope)).toMatchObject({ok:false})
  f.data.set('luna-job-queue',[f.id,'another'])
  expect(await reconcileSyntheticMuseSmoke(f.storage,env,scope)).toMatchObject({ok:false})
  expect(await reconcileSyntheticMuseSmoke(f.storage,{...env,APP_ENV:'production'},scope)).toMatchObject({ok:false})
  expect(await reconcileSyntheticMuseSmoke(f.storage,env,{...scope,conversationId:'other'})).toMatchObject({ok:false})
  expect(f.put).not.toHaveBeenCalled()
 })
})
