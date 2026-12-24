import { env } from 'cloudflare:workers'
import { expect, it } from 'vitest'
import { hash } from 'bcryptjs'
import { handleBetterAuthRequest } from '../src/auth/betterAuthRuntime'
import { handlePetshopPlansApiRequest } from '../src/petshopPlansApi'

it('derives cycle end only from dated, complete, non-backfilled ledger entries on the plans listing', async () => {
  const db = (env as EdgeEnv & { DB: D1Database }).DB
  const tenant = 'dates-' + crypto.randomUUID()
  const user = 'user-' + tenant
  const email = user + '@test.invalid'
  const password = 'ValidPassword123!'
  const iso = new Date().toISOString()
  const authDb = (env as EdgeEnv & { AUTH_DB: D1Database }).AUTH_DB
  const runtime = { ...env as EdgeEnv, DB: db, AUTH_DB: authDb, APP_ENV: 'staging', EDGE_BETTER_AUTH_ENABLED: 'true', BETTER_AUTH_SECRET: 'cycle-dates-integration-secret-for-local-tests-1234' }
  await authDb.batch([
    authDb.prepare('INSERT INTO user(id,name,email,emailVerified,image,createdAt,updatedAt) VALUES(?1,?1,?2,1,NULL,?3,?3)').bind(user,email,iso),
    authDb.prepare("INSERT INTO account(id,userId,accountId,providerId,password,createdAt,updatedAt) VALUES(?1,?1,?1,'credential',?2,?3,?3)").bind(user,await hash(password,12),iso),
  ])
  const login = await handleBetterAuthRequest(new Request('https://edge.test/api/auth/sign-in/email', {
    method: 'POST', headers: { 'content-type': 'application/json', origin: 'https://edge.test' },
    body: JSON.stringify({ email, password, rememberMe: false }),
  }), runtime)
  expect(login?.status).toBe(200)
  const cookie = (login?.headers.get('set-cookie') || '').split(';')[0]
  const latest = Date.parse('2026-12-18T02:11:00Z')
  await db.batch([
    db.prepare("INSERT INTO tenants(id,slug,name,status,created_at_ms,updated_at_ms) VALUES(?1,?1,'Loja','active',1,1)").bind(tenant),
    db.prepare("INSERT INTO identity_principals(id,provider,subject,display_name,status,created_at_ms,updated_at_ms) VALUES(?1,'better-auth',?2,'Teste','active',1,1)").bind(tenant,user),
    db.prepare("INSERT INTO tenant_memberships(tenant_id,principal_id,status,created_at_ms,updated_at_ms,role,module_permissions_json) VALUES(?1,?1,'active',1,1,'owner','{}')").bind(tenant),
    db.prepare("INSERT INTO clients(tenant_id,module_id,id,name,status,created_at_ms,updated_at_ms) VALUES(?1,'petshop','c','Cliente','active',1,1)").bind(tenant),
    db.prepare("INSERT INTO pets(tenant_id,module_id,id,client_id,name,species,status,created_at_ms,updated_at_ms) VALUES(?1,'petshop','pet','c','Pet','dog','active',1,1)").bind(tenant),
    db.prepare(`INSERT INTO subscription_plans(tenant_id,module_id,id,name,price_cents,billing_cycle,services_json,status,created_at_ms,updated_at_ms)
      VALUES(?1,'petshop','p','Plano',100,'monthly','[{"service_type":"banho","qty_per_cycle":2}]','active',1,1)`).bind(tenant),
    db.prepare("INSERT INTO client_subscriptions(tenant_id,module_id,id,plan_id,client_id,status,started_at_ms,next_billing_date,created_at_ms,updated_at_ms) VALUES(?1,'petshop','s','p','c','active',1,'2026-12-29',1,1)").bind(tenant),
    db.prepare("INSERT INTO appointments(tenant_id,module_id,id,client_id,pet_id,scheduled_at_ms,duration_min,service_group,status,source,created_at_ms,updated_at_ms) VALUES(?1,'petshop','a','c','pet',1,45,'banho_tosa','scheduled','manual',1,1)").bind(tenant),
    ...['consumed', 'reserved'].map((state, idx) => db.prepare(`INSERT INTO subscription_benefit_allocations(
      tenant_id,module_id,id,subscription_id,appointment_id,appointment_service_position,benefit_key,state,operation_key,consumed_at_ms,created_at_ms,updated_at_ms)
      VALUES(?1,'petshop',?2,'s','a',?3,'banho',?4,?2,?5,1,1)`).bind(tenant, 'op' + idx, idx, state, idx ? null : latest - 86400000)),
  ])
  async function read(path = '?cycle_dates=1') {
    const r = await handlePetshopPlansApiRequest(new Request('https://edge.test/api/petshop/subscriptions' + path, {
      headers: { cookie, 'x-tenant-id': tenant, 'x-module-id': 'petshop' },
    }), runtime)
    expect(r?.status).toBe(200)
    return (await r!.json<{ subscriptions: Record<string, unknown>[] }>()).subscriptions[0]
  }
  expect(await read('')).not.toHaveProperty('cycle_completed_at')
  expect((await read()).cycle_completed_at).toBeNull() // 1 consumed + 1 reserved is not closed
  await db.prepare("UPDATE subscription_benefit_allocations SET state='consumed',consumed_at_ms=?2 WHERE tenant_id=?1 AND id='op1'").bind(tenant, latest).run()
  expect((await read()).cycle_completed_at).toBe(new Date(latest).toISOString())
  await db.prepare("UPDATE subscription_benefit_allocations SET operation_key='v29-repair:a:1' WHERE tenant_id=?1 AND id='op1'").bind(tenant).run()
  expect((await read()).cycle_completed_at).toBeNull()
  await db.prepare("UPDATE subscription_benefit_allocations SET state='released' WHERE tenant_id=?1 AND id='op1'").bind(tenant).run()
  await db.prepare(`UPDATE client_subscriptions SET benefit_ledger_base_used_json='{"banho":1}' WHERE tenant_id=?1 AND id='s'`).bind(tenant).run()
  expect((await read()).cycle_completed_at).toBeNull() // manual unit's date is unknown
  // At 99 subscriptions the previous aggregation bound 101 SQL variables.
  // Include an actual allocation either side of the chunk boundary, retain
  // inactive history, and use the real local D1/authenticated handler.
  async function seedRange(start: number, end: number) {
    await db.prepare(`WITH RECURSIVE ids(i) AS (SELECT ?2 UNION ALL SELECT i+1 FROM ids WHERE i<?3)
      INSERT INTO client_subscriptions(tenant_id,module_id,id,plan_id,client_id,status,started_at_ms,created_at_ms,updated_at_ms)
      SELECT ?1,'petshop',printf('cycle-%04d',i),'p','c',CASE WHEN i%2=0 THEN 'expired' ELSE 'active' END,i,i,i FROM ids`).bind(tenant,start,end).run()
  }
  async function readAll() {
    const response = await handlePetshopPlansApiRequest(new Request('https://edge.test/api/petshop/subscriptions?cycle_dates=1', {
      headers: {cookie,'x-tenant-id': tenant,'x-module-id':'petshop'},
    }),runtime)
    expect(response?.status).toBe(200)
    return (await response!.json<{subscriptions: {id:string;status:string;services_reserved:Record<string,number>;services_consumed:Record<string,number>}[]}>()).subscriptions
  }
  await seedRange(1,97)
  expect(await readAll()).toHaveLength(98)
  await seedRange(98,98)
  expect(await readAll()).toHaveLength(99)
  await seedRange(99,1025)
  await db.batch(['cycle-1025','cycle-0001'].map((id,i)=>db.prepare(`INSERT INTO subscription_benefit_allocations(
    tenant_id,module_id,id,subscription_id,appointment_id,appointment_service_position,benefit_key,state,operation_key,created_at_ms,updated_at_ms)
    VALUES(?1,'petshop',?2,?2,'a',?3,'banho','reserved',?2,1,1)`).bind(tenant,id,i+10)))
  const all=await readAll()
  expect(new Set(all.map(s=>s.id)).size).toBe(1026)
  for(const id of ['cycle-0001','cycle-1025']) expect(all.find(s=>s.id===id)?.services_reserved).toEqual({banho:1})
  expect(all.find(s=>s.id==='cycle-0002')?.status).toBe('expired')
  expect(all.find(s=>s.id==='s')?.services_consumed).toEqual({banho:1})

})
