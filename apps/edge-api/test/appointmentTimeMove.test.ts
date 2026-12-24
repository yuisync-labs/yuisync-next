import { env } from 'cloudflare:workers'
import { createExecutionContext,waitOnExecutionContext } from 'cloudflare:test'
import { expect,it } from 'vitest'
import { hash } from 'bcryptjs'
import worker from '../src/index'
import type { EdgeAppEnvironment } from '../src/types'
import { handleBetterAuthRequest } from '../src/auth/betterAuthRuntime'

type B=EdgeAppEnvironment['Bindings']
type Meta={rows_read:number;rows_written:number}
type Entry={sql:string;rows_read:number;rows_written:number}
// Replaces first() with equivalent all()+first-row to observe SQLite's metadata,
// which D1 first() doesn't expose. No SQL is added to the measured operation.
function countDb(db:D1Database,log:Entry[]){
 const orig=new WeakMap<object,D1PreparedStatement>(),sqls=new WeakMap<object,string>()
 const add=(sql:string,r:{meta:Meta})=>log.push({sql,rows_read:r.meta.rows_read,rows_written:r.meta.rows_written})
 const wrap=(s:D1PreparedStatement,sql:string):D1PreparedStatement=>{
   const p=new Proxy(s,{get(t,k){
    if(k==='bind')return (...args:unknown[])=>wrap(t.bind(...args),sql)
    if(k==='first')return async(col?:string)=>{const r=await t.all<Record<string,unknown>>();add(sql,r);return col?r.results[0]?.[col]??null:r.results[0]??null}
    if(k==='all'||k==='run')return async()=>{const r=await t[k]();add(sql,r);return r}
    const fn=Reflect.get(t,k,t);return typeof fn==='function'?fn.bind(t):fn
   }})
   orig.set(p,s);sqls.set(p,sql);return p
 }
 return new Proxy(db,{get(t,k){
   if(k==='prepare')return(sql:string)=>wrap(t.prepare(sql),sql)
   if(k==='batch')return async(statements:D1PreparedStatement[])=>{const results=await t.batch(statements.map(s=>orig.get(s)||s));results.forEach((r,i)=>add(sqls.get(statements[i])||'',r));return results}
   const fn=Reflect.get(t,k,t);return typeof fn==='function'?fn.bind(t):fn
 }})
}
const stats=(log:Entry[])=>({statements:log.length,writeStatements:log.filter(x=>/^\s*(INSERT|UPDATE|DELETE)\b/i.test(x.sql)).length,rows_read:log.reduce((n,x)=>n+x.rows_read,0),rows_written:log.reduce((n,x)=>n+x.rows_written,0)})
it('native drag: real authorized HTTP PATCH, CAS, rollback, reservations, transport, capacity and D1 statement budget',async()=>{
 const e=env as B, db=e.DB!,auth=e.AUTH_DB!,shop='time-move',uid='staff',principal='principal',email='time@test.invalid',pass='Fixture-only-pass1!',now=Date.now(),iso=new Date(now).toISOString()
 const bindings={...e,APP_ENV:'staging',EDGE_BETTER_AUTH_ENABLED:'true',BETTER_AUTH_SECRET:'local-time-only-secret-not-a-production-key'} as B
 const baseTime=Date.parse('2026-12-23T12:00:00.000Z'),hour=(n:number)=>new Date(baseTime+n*3600000).toISOString()
 const q=(sql:string,...args:unknown[])=>db.prepare(sql).bind(...args)
 await auth.batch([auth.prepare('INSERT INTO user(id,name,email,emailVerified,image,createdAt,updatedAt) VALUES(?1,?1,?2,1,NULL,?3,?3)').bind(uid,email,iso),auth.prepare("INSERT INTO account(id,userId,accountId,providerId,password,createdAt,updatedAt) VALUES('u',?1,?1,'credential',?2,?3,?3)").bind(uid,await hash(pass,4),iso)])
 const signin=await handleBetterAuthRequest(new Request('https://edge.test/api/auth/sign-in/email',{method:'POST',headers:{'content-type':'application/json',origin:'https://edge.test'},body:JSON.stringify({email,password:pass})}),bindings)
 expect(signin?.status).toBe(200)
 const cookie=signin!.headers.get('set-cookie')!.split(';')[0],log:Entry[]=[]
 const send=async(id:string,body:Record<string,unknown>,tenant=shop,c=cookie)=>{
  const ctx=createExecutionContext()
  const res=await worker.fetch(new Request('https://edge.test/api/petshop/appointments/'+id,{method:'PATCH',headers:{cookie:c,'content-type':'application/json','x-tenant-id':tenant,'x-module-id':'petshop',origin:'https://edge.test'},body:JSON.stringify(body)}),{...bindings,DB:countDb(db,log)},ctx)
  await waitOnExecutionContext(ctx)
  return {status:res.status,data:await res.json<{code?:string;appointment?:Record<string,unknown>}>()}
 }
 await db.batch([
  q("INSERT INTO tenants(id,slug,name,status,created_at_ms,updated_at_ms) VALUES(?1,?1,'QA','active',?2,?2)",shop,now),
  q("INSERT INTO identity_principals(id,provider,subject,display_name,status,created_at_ms,updated_at_ms) VALUES(?1,'better-auth',?2,'QA','active',?3,?3)",principal,uid,now),
  q("INSERT INTO tenant_memberships(tenant_id,principal_id,status,role,module_permissions_json,created_at_ms,updated_at_ms) VALUES(?1,?2,'active','staff',?3,?4,?4)",shop,principal,JSON.stringify({petshop:{role:'funcionario_pet'}}),now),
  q("INSERT INTO clients(tenant_id,module_id,id,name,status,created_at_ms,updated_at_ms) VALUES(?1,'petshop','c','Tutor','active',?2,?2)",shop,now),
  q("INSERT INTO pets(tenant_id,module_id,id,client_id,name,species,status,weight_kg,created_at_ms,updated_at_ms) VALUES(?1,'petshop','p','c','Pet','dog','active',8,?2,?2)",shop,now),
  q("INSERT INTO services(tenant_id,module_id,id,code,name,group_type,default_price_cents,created_at_ms,updated_at_ms) VALUES(?1,'petshop','bath','bath','Banho','banho_tosa',9500,?2,?2)",shop,now),
  q("INSERT INTO subscription_plans(tenant_id,module_id,id,name,services_json,created_at_ms,updated_at_ms) VALUES(?1,'petshop','plan','QA',?2,?3,?3)",shop,JSON.stringify([{service_code:'bath',qty_per_cycle:4}]),now),
  q("INSERT INTO client_subscriptions(tenant_id,module_id,id,plan_id,client_id,pet_id,status,started_at_ms,created_at_ms,updated_at_ms) VALUES(?1,'petshop','sub','plan','c','p','active',?2,?2,?2)",shop,now),
  q("INSERT INTO module_settings_extensions(tenant_id,module_id,data_json,updated_at_ms) VALUES(?1,'petshop','{}',?2)",shop,now),
  q("INSERT INTO transport_options(tenant_id,module_id,id,label,fee_cents,pickup_required,dropoff_required) VALUES(?1,'petshop','van','Van',2000,1,1)",shop),
 ])
 const add=async(id:string,h:number,pack=false)=>{
  await db.batch([
   q("INSERT INTO appointments(tenant_id,module_id,id,client_id,pet_id,scheduled_at_ms,duration_min,service_group,status,source,subtotal_cents,notes,created_at_ms,updated_at_ms) VALUES(?1,'petshop',?2,'c','p',?3,60,'banho_tosa','scheduled','manual',5500,'cliente pediu banho',?4,?4)",shop,id,Date.parse(hour(h)),now),
   q("INSERT INTO appointment_services(tenant_id,module_id,appointment_id,position,service_id,service_code,service_name,service_group,unit_price_cents,duration_min,benefit_used,catalog_price_cents,commission_basis_points,min_weight_grams) VALUES(?1,'petshop',?2,0,'bath','bath','Banho','banho_tosa',5500,60,?3,5500,702,123)",shop,id,pack?1:0),
  ])
  if(pack)await db.batch([
   q("UPDATE appointments SET subscription_id='sub',billing_intent_type='subscription',billing_intent_subscription_id='sub',subscription_benefit_status='reserved',subscription_benefits_json=?3 WHERE tenant_id=?1 AND id=?2",shop,id,JSON.stringify([{kind:'service',service_code:'bath',status:'reserved'}])),
   q("INSERT INTO subscription_benefit_allocations(tenant_id,module_id,id,subscription_id,appointment_id,appointment_service_position,benefit_kind,benefit_key,service_code,state,operation_key,catalog_price_cents,created_at_ms,updated_at_ms) VALUES(?1,'petshop',?2,'sub',?2,0,'service','bath','bath','reserved',?2,5500,?3,?3)",shop,id,now),
  ])
 }
 const state=async(id:string)=>q("SELECT * FROM appointments WHERE tenant_id=? AND module_id='petshop' AND id=?",shop,id).first<Record<string,unknown>>()
 const details=async(id:string)=>Promise.all(['appointment_services','subscription_benefit_allocations','appointment_transport'].map(async table=>(await q('SELECT * FROM '+table+' WHERE tenant_id=? AND appointment_id=? ORDER BY 1',shop,id).all()).results))
 const target=(n:number,v:number,extra={})=>({scheduled_at:hour(n),source:'manual',expected_move_version:v,...extra})
 await add('legacy',-96);await add('fresh',-92);await add('pack',3,true);await add('future',171,true);await add('blocker',11)
 const future=await state('future'),futureDetails=await details('future'),usage=(await q("SELECT services_used_json FROM client_subscriptions WHERE tenant_id=? AND id='sub'",shop).first())
 // Compare equivalent valid pure moves on the same database and fixture cardinality.
 // The old endpoint receives the previous build's payload without its new precondition.
 log.length=0
 expect(await send('legacy',{scheduled_at:hour(-94),source:'manual'})).toMatchObject({status:200})
 const legacy=stats(log);log.length=0
 const commercial=await details('fresh')
 expect(await send('fresh',target(-90,1))).toMatchObject({status:200,data:{appointment:{version:2,scheduled_at:hour(-90),price:55}}})
 const optimized=stats(log)
 expect(optimized.statements).toBeLessThan(legacy.statements);expect(optimized.rows_written).toBeLessThan(legacy.rows_written)
 expect(await details('fresh')).toEqual(commercial)
 // 320 older active rows in the same tenant; insert them before any reservation.
 // This models how an unbounded trigger ages; it is not a tenant traffic sample.
 await q(`WITH RECURSIVE old(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM old WHERE n<320)
   INSERT INTO appointments(tenant_id,module_id,id,client_id,pet_id,scheduled_at_ms,duration_min,service_group,status,source,subtotal_cents,created_at_ms,updated_at_ms)
   SELECT ?1,'petshop','old-'||n,'c','p',?2-n*86400000,60,'banho_tosa','scheduled','manual',5500,?2,?2 FROM old`,shop,baseTime-100*86400000).run()
 log.length=0
 expect(await send('legacy',{scheduled_at:hour(-91),source:'manual'})).toMatchObject({status:200})
 const historyLegacy=stats(log);log.length=0
 expect(await send('fresh',target(-89,2))).toMatchObject({status:200,data:{appointment:{version:3}}})
 const historyOptimized=stats(log)
 expect(historyOptimized.statements).toBeLessThan(historyLegacy.statements);expect(historyOptimized.rows_written).toBeLessThan(historyLegacy.rows_written)
 console.log('TIME_MOVE_LOCAL_DB',JSON.stringify({legacy,optimized,historyLegacy,historyOptimized}))
 const reserved=await details('pack'),pred=await state('pack')
 const staff={responsible_staff_key:'operadora-2',responsible_staff_name:'Operadora 2'}
 expect(await send('pack',target(4,1,staff))).toMatchObject({status:200,data:{appointment:{version:2,scheduled_at:hour(4),...staff}}})
 const aft=await state('pack');expect(aft).toEqual({...pred,scheduled_at_ms:Date.parse(hour(4)),...staff,version:2,updated_at_ms:aft!.updated_at_ms})
 expect(await details('pack')).toEqual(reserved)
 expect(await send('pack',target(4,1,staff))).toMatchObject({status:200,data:{appointment:{version:2}}})
 expect(await state('pack')).toEqual(aft)
 expect(await send('pack',target(5,1,staff))).toMatchObject({status:409,data:{code:'APPOINTMENT_MOVE_CONFLICT'}})
 for(const bad of [{price:0},{duration_min:30},{status:'concluido'},{billing_intent:'standalone'},{transport_mode:'cliente_leva'},{expected_notes:'old'},{scheduled_at:'bad'},{expected_move_version:0},{responsible_staff_key:'x'}]){
  expect(await send('pack',target(4,2,bad))).toMatchObject({status:400})
 }
 expect(await send('pack',target(6,2),'other')).toMatchObject({status:403})
 expect(await send('pack',target(6,2),shop,'')).toMatchObject({status:401})
 expect(await send('missing',target(6,2))).toMatchObject({status:404})
 expect(await state('pack')).toEqual(aft)
 const race=await Promise.all([send('pack',target(6,2)),send('pack',target(7,2))])
 expect(race.map(r=>r.status).sort()).toEqual([200,409]);expect((await state('pack'))!.version).toBe(3)
 // Changes to staff alone and deliberate unassignment use the same guarded move.
 const w=await state('pack')
 expect(await send('pack',{expected_move_version:3,scheduled_at:new Date(Number(w!.scheduled_at_ms)).toISOString(),responsible_staff_key:null,responsible_staff_name:null})).toMatchObject({status:200,data:{appointment:{version:4,responsible_staff_key:null}}})
 const guard="INSERT INTO appointment_schedule_guards(tenant_id,module_id,appointment_id,capacity,settings_json) VALUES(?1,'petshop',?2,1,'{}')"
 await q(guard,shop,'blocker').run()
 const beforeOverlap=await state('pack')
 expect(await send('pack',{...target(11,4),scheduled_at:new Date(Date.parse(hour(11))-60000).toISOString()})).toMatchObject({status:409,data:{code:'SCHEDULE_CAPACITY_EXCEEDED'}})
 expect(await state('pack')).toEqual(beforeOverlap)
 expect(await send('pack',target(12,4))).toMatchObject({status:200,data:{appointment:{version:5}}}) // touching boundary is OK
 await q(guard,shop,'pack').run()
 await q("UPDATE module_settings_extensions SET data_json='{\"changed\":true}' WHERE tenant_id=?",shop).run()
 expect(await send('pack',target(15,5))).toMatchObject({status:409,data:{code:'SCHEDULE_POLICY_CHANGED'}})
 await q("UPDATE module_settings_extensions SET data_json='{}' WHERE tenant_id=?",shop).run()
 await q("DELETE FROM appointment_schedule_guards WHERE tenant_id=? AND appointment_id='pack'",shop).run()
 await q("UPDATE appointments SET subscription_benefits_json=? WHERE tenant_id=? AND id='pack'",JSON.stringify([{kind:'service',status:'reserved',service_code:'stale'}]),shop).run()
 expect(await send('pack',target(15,5))).toMatchObject({status:409,data:{code:'PACKAGE_RECONCILIATION_REQUIRED'}})
 expect(await details('pack')).toEqual(reserved)
 await q("UPDATE appointments SET status='completed',subscription_benefits_json='[]' WHERE tenant_id=? AND id='pack'",shop).run()
 expect(await send('pack',target(15,5))).toMatchObject({status:409,data:{code:'APPOINTMENT_MOVE_CLOSED'}})
 expect(await state('future')).toEqual(future);expect(await details('future')).toEqual(futureDetails)
 expect(await q("SELECT services_used_json FROM client_subscriptions WHERE tenant_id=? AND id='sub'",shop).first()).toEqual(usage)
 await add('van1',18);await add('van2',20)
 await db.batch([q("INSERT INTO transport_resources VALUES(?1,'petshop','res',1,'active')",shop),
  q("INSERT INTO transport_option_resources VALUES(?1,'petshop','van','res')",shop),
  ...['van1','van2'].map(id=>q("INSERT INTO appointment_transport(tenant_id,module_id,appointment_id,option_id,fee_cents,pickup_address,dropoff_address,updated_at_ms) VALUES(?1,'petshop',?2,'van',2000,'a','a',?3)",shop,id,now))])
 const ride=await details('van1')
 expect(await send('van1',target(20,1))).toMatchObject({status:409,data:{code:'TRANSPORT_CAPACITY_EXCEEDED'}})
 expect(await send('van1',target(21,1))).toMatchObject({status:200,data:{appointment:{version:2,transport_mode:'van'}}})
 expect(await details('van1')).toEqual(ride)
 await db.batch([
  q("INSERT INTO tenant_module_settings(tenant_id,module_id,store_city,created_at_ms,updated_at_ms) VALUES(?1,'petshop','QA',?2,?2)",shop,now),
  q("INSERT INTO transport_availability_windows VALUES(?1,'petshop','win','res',?2,?3,1)",shop,Date.parse(hour(21)),Date.parse(hour(22))),
  q("INSERT INTO appointment_transport_reservations VALUES(?1,'petshop','van1','res','win',1,?2,?3,?4)",shop,Date.parse(hour(21)),Date.parse(hour(22)),JSON.stringify({capacity:1,fee_cents:2000,pickup_required:1,dropoff_required:1,pet_id:'p',weight_grams:8000,outside_city:0,max_weight_grams:null,store_city:'QA',address:'a'})),
 ])
 const vehicleReservation=await q("SELECT * FROM appointment_transport_reservations WHERE tenant_id=? AND appointment_id='van1'",shop).first()
 expect(await send('van1',target(24,2))).toMatchObject({status:409,data:{code:'TRANSPORT_REPREPARATION_REQUIRED'}})
 expect(await q("SELECT * FROM appointment_transport_reservations WHERE tenant_id=? AND appointment_id='van1'",shop).first()).toEqual(vehicleReservation)
 // With one of two guarded seats occupied, two different appointments moving
 // concurrently to that slot cannot both commit.
 await add('last-slot-owner',30);await add('race-a',33);await add('race-b',35)
 await q("INSERT INTO appointment_schedule_guards(tenant_id,module_id,appointment_id,capacity,settings_json) VALUES(?1,'petshop','last-slot-owner',2,'{}')",shop).run()
 const two=await Promise.all([send('race-a',target(30,1)),send('race-b',target(30,1))])
 expect(two.map(r=>r.status).sort()).toEqual([200,409])
 expect(two.find(r=>r.status===409)?.data.code).toBe('SCHEDULE_CAPACITY_EXCEEDED')
 // A historical link without any ledger still cannot silently reschedule against a sibling.
 await add('bad-link',38)
 await db.batch([
  q("INSERT INTO pets(tenant_id,module_id,id,client_id,name,species,status,created_at_ms,updated_at_ms) VALUES(?1,'petshop','sibling','c','Outro','dog','active',?2,?2)",shop,now),
  q("UPDATE appointments SET pet_id='sibling', billing_intent_subscription_id='sub' WHERE tenant_id=? AND id='bad-link'",shop),
 ])
 expect(await send('bad-link',target(41,1))).toMatchObject({status:409,data:{code:'PACKAGE_RECONCILIATION_REQUIRED'}})
 const original=await state('fresh'),originalDetails=await details('fresh')
 await db.prepare("CREATE TRIGGER qa_move_interruption BEFORE UPDATE OF scheduled_at_ms ON appointments WHEN OLD.id='fresh' BEGIN SELECT RAISE(ABORT,'QA forced failure');END").run()
 try {
  expect((await send('fresh',target(40,3))).status).toBe(500)
  expect(await state('fresh')).toEqual(original)
  expect(await details('fresh')).toEqual(originalDetails)
 } finally {await db.prepare('DROP TRIGGER qa_move_interruption').run()}
 expect(await send('fresh',target(40,3))).toMatchObject({status:200,data:{appointment:{version:4}}})
},60000)
