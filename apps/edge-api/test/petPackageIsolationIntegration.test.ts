import { env } from 'cloudflare:workers'
import { createExecutionContext, waitOnExecutionContext } from 'cloudflare:test'
import { hash } from 'bcryptjs'
import { expect, it } from 'vitest'
import worker from '../src/index'
import type { EdgeAppEnvironment } from '../src/types'

type Body = Record<string, any>
async function fixture() {
  const base = env as EdgeAppEnvironment['Bindings'], db=base.DB!, auth=base.AUTH_DB!
  const bindings={...base,APP_ENV:'staging',EDGE_BETTER_AUTH_ENABLED:'true',BETTER_AUTH_SECRET:'fixture-test-secret-not-a-production-key-2026'} as EdgeAppEnvironment['Bindings']
  const suffix=crypto.randomUUID(), shop='shop-'+suffix, user='user-'+suffix, principal='principal-'+suffix
  const email=suffix+'@example.invalid',password='Only-local-fixture-12!',now=Date.now(),iso=new Date(now).toISOString()
  await auth.batch([
    auth.prepare("INSERT INTO user(id,name,email,emailVerified,createdAt,updatedAt) VALUES(?1,'Teste',?2,1,?3,?3)").bind(user,email,iso),
    auth.prepare("INSERT INTO account(id,userId,accountId,providerId,password,createdAt,updatedAt) VALUES(?1,?2,?2,'credential',?3,?4,?4)").bind('acct-'+suffix,user,await hash(password,4),iso),
  ])
  await db.batch([
    db.prepare("INSERT INTO tenants(id,slug,name,status,created_at_ms,updated_at_ms) VALUES(?1,?1,'Teste','active',1,1)").bind(shop),
    db.prepare("INSERT INTO identity_principals(id,provider,subject,display_name,email,status,created_at_ms,updated_at_ms) VALUES(?1,'better-auth',?2,'Fulano',?3,'active',1,1)").bind(principal,user,email),
    db.prepare("INSERT INTO tenant_memberships(tenant_id,principal_id,status,created_at_ms,updated_at_ms,role,module_permissions_json) VALUES(?1,?2,'active',1,1,'owner','{}')").bind(shop,principal),
    db.prepare("INSERT INTO clients(tenant_id,module_id,id,name,status,created_at_ms,updated_at_ms) VALUES(?1,'petshop','tutor','Teste','active',1,1)").bind(shop),
    ...['a','b'].map(p=>db.prepare("INSERT INTO pets(tenant_id,module_id,id,client_id,name,species,weight_kg,status,created_at_ms,updated_at_ms) VALUES(?1,'petshop',?2,'tutor',?2,'dog',8,'active',1,1)").bind(shop,p)),
    db.prepare("INSERT INTO services(tenant_id,module_id,id,code,name,group_type,default_price_cents,default_duration_min,status,created_at_ms,updated_at_ms) VALUES(?1,'petshop','s','bath','Banho','banho_tosa',5500,50,'active',1,1)").bind(shop),
    db.prepare("INSERT INTO subscription_plans(tenant_id,module_id,id,name,price_cents,billing_cycle,services_json,status,created_at_ms,updated_at_ms) VALUES(?1,'petshop','plan','Banhos',20000,'monthly',?2,'active',1,1)").bind(shop,JSON.stringify([{service_type:'bath',qty_per_cycle:8}])),
  ])
  const newSub=(id:string,pet:string|null,started:number)=>db.prepare("INSERT INTO client_subscriptions(tenant_id,module_id,id,plan_id,client_id,pet_id,status,started_at_ms,next_billing_date,services_used_json,created_at_ms,updated_at_ms) VALUES(?1,'petshop',?2,'plan','tutor',?3,'active',?4,'2027-02-01','{}',?4,?4)").bind(shop,id,pet,started).run()
  await newSub('only-a','a',2)
  let cookie=''
  async function req(method:string,path:string,body:Body,tenant=shop,database=db) {
    const ctx=createExecutionContext()
    const res=await worker.fetch(new Request('https://edge.test'+path,{method,headers:{'content-type':'application/json',origin:'https://edge.test',cookie,'x-tenant-id':tenant,'x-module-id':'petshop'},body:JSON.stringify(body)}),{...bindings,DB:database},ctx)
    await waitOnExecutionContext(ctx)
    return res
  }
  const login=await req('POST','/api/auth/sign-in/email',{email,password})
  expect(login.status).toBe(200);cookie=login.headers.get('set-cookie')!.split(';')[0]
  const rpc=(name:string,args:Body,tenant=shop)=>req('POST','/api/compat/rpc',{name,args},tenant)
  const path='/api/petshop/appointments'
  let next=0
  const payload=(pet:string)=>({client_id:'tutor',pet_id:pet,service_type:'bath',services:[{code:'bath'}],service_group:'banho_tosa',scheduled_at:new Date(Date.UTC(2027,0,3,12)+next++*86400000).toISOString(),duration_min:50,price:55,status:'agendado',source:'manual',transport_mode:'cliente_leva',idempotency_key:crypto.randomUUID()})
  const native=async(pet:string)=>{const res=await req('POST',path,payload(pet));const b=await res.json<Body>();expect(res.status,JSON.stringify(b)).toBe(200);return String(b.appointment.id)}
  const complete=(id:string)=>req('PATCH',path+'/'+id,{status:'concluido',source:'manual'})
  const read=(id:string)=>db.prepare("SELECT pet_id,subscription_id,subscription_benefit_status,subscription_discount_cents,subtotal_cents FROM appointments WHERE tenant_id=?1 AND module_id='petshop' AND id=?2").bind(shop,id).first()
  const usages=async(id:string)=>JSON.parse((await db.prepare("SELECT services_used_json FROM client_subscriptions WHERE tenant_id=?1 AND module_id='petshop' AND id=?2").bind(shop,id).first<{services_used_json:string}>())!.services_used_json)
  const count=async(id:string,state:string)=>db.prepare("SELECT count(*) AS n FROM subscription_benefit_allocations WHERE tenant_id=?1 AND module_id='petshop' AND appointment_id=?2 AND state=?3").bind(shop,id,state).first<number>('n')
  const pay=(id:string)=>rpc('checkout_petshop_appointment_transaction',{p_payload:{appointment_id:id,payment_method:'pix',transport_fee:0,transport_catalog_fee:0}})
  return {db,shop,path,req,native,payload,complete,rpc,read,usages,count,pay,newSub}
}
it('native Agenda keeps individual A and standalone B separate; payment/replay and tenant scope hit the real entrypoint', async()=>{
  const f=await fixture(),a=await f.native('a'),b=await f.native('b')
  expect((await f.complete(a)).status).toBe(200)
  expect(await f.read(a)).toMatchObject({pet_id:'a',subscription_id:'only-a',subscription_benefit_status:'consumed',subscription_discount_cents:5500})
  expect((await f.complete(a)).status).toBe(200)
  expect(await f.count(a,'consumed')).toBe(1)
  expect((await f.complete(b)).status).toBe(200)
  expect(await f.read(b)).toMatchObject({pet_id:'b',subscription_id:null,subscription_discount_cents:0,subtotal_cents:5500})
  expect(await f.count(b,'consumed')).toBe(0)
  expect(await f.usages('only-a')).toEqual({bath:1})
  const p=await f.pay(b),paid=await p.json<Body>();expect(p.status,JSON.stringify(paid)).toBe(200);expect(paid.data.total).toBe(55)
  const r=await f.pay(b);expect(await r.json()).toMatchObject({data:{sale_id:paid.data.sale_id,total:55,idempotent:true}})
  expect((await f.pay(a)).status).toBe(409)
  const unauthorized=await f.rpc('reconcile_petshop_completed_appointment_package',{p_appointment_id:a},'other-tenant')
  expect(unauthorized.status).toBe(403)
})
it('automatic and explicit reservations respect pet, reject wrong ID, permit legacy NULL and preserve other reservations', async()=>{
  const f=await fixture()
  const explicit=(sub:string)=>({type:'subscription',allocations:[{service_code:'bath',subscription_id:sub}]})
  const wrong={...f.payload('b'),billing_intent:explicit('only-a')}
  const bad=await f.rpc('book_petshop_appointment_transaction',{p_payload:wrong})
  expect(bad.status).toBe(409);expect(await bad.json()).toMatchObject({code:'PACKAGE_PET_MISMATCH'})
  const badNative=await f.req('POST',f.path,{...wrong,idempotency_key:crypto.randomUUID()})
  expect(badNative.status).toBe(409)
  async function reserve(pet:string, intent:Body) {
    const res=await f.rpc('book_petshop_appointment_transaction',{p_payload:{...f.payload(pet),billing_intent:intent}})
    const b=await res.json<Body>();expect(res.status,JSON.stringify(b)).toBe(201);return String(b.data.appointment_id)
  }
  const future=await reserve('a',explicit('only-a'))
  const noPackage=await reserve('b',{type:'auto'})
  expect(await f.count(future,'reserved')).toBe(1);expect(await f.count(noPackage,'reserved')).toBe(0)
  const b=await f.native('b');await f.newSub('only-b','b',1)
  expect((await f.complete(b)).status).toBe(200)
  expect(await f.read(b)).toMatchObject({pet_id:'b',subscription_id:'only-b',subscription_discount_cents:5500})
  await f.db.prepare("UPDATE client_subscriptions SET status='cancelled' WHERE tenant_id=? AND id='only-b'").bind(f.shop).run()
  await f.newSub('legacy',null,1)
  const shared=await reserve('b',explicit('legacy'))
  expect(await f.count(shared,'reserved')).toBe(1)
  expect((await f.complete(shared)).status).toBe(200)
  expect(await f.read(shared)).toMatchObject({pet_id:'b',subscription_id:'legacy',subscription_discount_cents:5500})
  expect(await f.count(future,'reserved')).toBe(1)
  expect(await f.usages('only-a')).toEqual({})
})
it('fails closed for a persisted inconsistent reserved link without charging, and does not transfer existing balances',async()=>{
  const f=await fixture(),b=await f.native('b')
  await f.newSub('own-b','b',1) // Do not transfer a corrupted explicit link to a second eligible contract.
  await f.db.prepare("UPDATE appointments SET subscription_id='only-a',billing_intent_type='subscription',subscription_benefit_status='reserved' WHERE tenant_id=? AND id=?").bind(f.shop,b).run()
  const r=await f.complete(b);expect(r.status).toBe(409)
  expect(await r.json()).toMatchObject({cause_code:'PACKAGE_SCOPE_REVIEW_REQUIRED'})
  const p=await f.pay(b);expect(p.status).toBe(409);expect(await p.json()).toMatchObject({code:'PACKAGE_SCOPE_REVIEW_REQUIRED'})
  expect(await f.count(b,'consumed')).toBe(0);expect(await f.usages('only-a')).toEqual({})
  expect(await f.db.prepare("SELECT COUNT(*) AS n FROM sales WHERE tenant_id=? AND appointment_id=?").bind(f.shop,b).first('n')).toBe(0)
  expect(await f.usages('own-b')).toEqual({})

  // A corrupt secondary reservation is unsafe even when no primary ID is persisted.
  const orphan=await f.native('b')
  await f.db.prepare(`INSERT INTO subscription_benefit_allocations(tenant_id,module_id,id,subscription_id,appointment_id,appointment_service_position,benefit_kind,benefit_key,service_code,state,operation_key,catalog_price_cents,reserved_at_ms,created_at_ms,updated_at_ms)
    VALUES(?1,'petshop','orphan','only-a',?2,0,'service','bath','bath','reserved','orphan',5500,1,1,1)`).bind(f.shop,orphan).run()
  expect((await f.complete(orphan)).status).toBe(409)
  expect((await f.pay(orphan)).status).toBe(409)
  expect(await f.count(orphan,'reserved')).toBe(1);expect(await f.count(orphan,'consumed')).toBe(0)
  expect(await f.usages('only-a')).toEqual({});expect(await f.usages('own-b')).toEqual({})
})
it('an in-flight reassignment invalidates the whole D1 decision; a stale response cannot mark service or waive payment',async()=>{
  const f=await fixture(),a=await f.native('a')
  // Inject a second authorized transaction on the local fixture between the
  // user's initial read and consumption batch, before forwarding every original statement unchanged.
  let armed=false,switched=false
  const racing=new Proxy(f.db,{get(target,key){
    if(key==='prepare')return (sql:string)=>{if(sql.includes('UPDATE client_subscriptions AS cs'))armed=true;return target.prepare(sql)}
    if(key==='batch')return async (stmts:D1PreparedStatement[])=>{
      if(armed&&!switched){switched=true;await target.prepare("UPDATE client_subscriptions SET pet_id='b' WHERE tenant_id=? AND id='only-a'").bind(f.shop).run()}
      return target.batch(stmts)
    }
    const value=Reflect.get(target,key,target);return typeof value==='function'?value.bind(target):value
  }})
  const response=await f.req('PATCH',f.path+'/'+a,{status:'concluido',source:'manual'},f.shop,racing)
  expect(switched).toBe(true);expect(response.status).toBe(409)
  expect(await response.json()).toMatchObject({cause_code:'PACKAGE_RECONCILIATION_CONFLICT'})
  expect(await f.read(a)).toMatchObject({subscription_id:null,subscription_discount_cents:0})
  expect(await f.count(a,'consumed')).toBe(0);expect(await f.usages('only-a')).toEqual({})
  const after=await f.complete(a);expect(after.status).toBe(200)
  expect(await (await f.pay(a)).json()).toMatchObject({data:{total:55}})
})
it('changing the pet on an explicit billing reservation cannot retain the old service/motodog credits',async()=>{
  const f=await fixture(), body=f.payload('a')
  await f.db.prepare("UPDATE subscription_plans SET services_json=? WHERE tenant_id=? AND id='plan'").bind(JSON.stringify([{service_type:'bath',qty_per_cycle:8},{service_type:'motodog',service_kind:'transport',transport_mode:'buscar_e_levar',qty_per_cycle:4}]),f.shop).run()
  const reservation=await f.rpc('book_petshop_appointment_transaction',{p_payload:{...body,billing_intent:{type:'subscription',allocations:[{service_code:'bath',subscription_id:'only-a'}]}}})
  expect(reservation.status).toBe(201);const id=(await reservation.json<Body>()).data.appointment_id
  await f.db.prepare(`INSERT INTO subscription_benefit_allocations(tenant_id,module_id,id,subscription_id,appointment_id,appointment_service_position,benefit_kind,benefit_key,service_code,state,operation_key,catalog_price_cents,reserved_at_ms,created_at_ms,updated_at_ms)
   VALUES(?1,'petshop','transport','only-a',?2,-1,'transport','motodog','motodog','reserved','transport',2000,1,1,1)`).bind(f.shop,id).run()
  expect(await f.count(id,'reserved')).toBe(2)
  const edit=await f.req('PATCH',f.path+'/'+id,{pet_id:'b',client_id:'tutor',source:'manual'})
  const edited=await edit.json<Body>();expect(edit.status,JSON.stringify(edited)).toBe(200)
  expect(await f.read(id)).toMatchObject({pet_id:'b',subscription_id:null,subscription_discount_cents:0})
  expect(await f.count(id,'reserved')).toBe(0);expect(await f.count(id,'released')).toBe(2)
  expect((await f.complete(id)).status).toBe(200);expect(await f.count(id,'consumed')).toBe(0)
  expect(await (await f.pay(id)).json()).toMatchObject({data:{total:55}})
})
