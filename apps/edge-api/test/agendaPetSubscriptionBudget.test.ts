import {env} from 'cloudflare:workers'
import {expect,it} from 'vitest'
import {AGENDA_PET_SUBSCRIPTIONS_SQL,PETSHOP_SUBSCRIPTION_LIST_SQL} from '../src/petshopPlansApi'

it('uses the two pet/legacy index seeks, isolated from siblings and tenants; unrelated purchases do not increase reads',async()=>{
  const db=(env as EdgeEnv & {DB:D1Database}).DB
  async function seed(t:string) {
    await db.prepare("insert into tenants(id,slug,name,status,created_at_ms,updated_at_ms) values (?1,?1,?1,'active',1,1)").bind(t).run()
    for (const id of ['owner','pet']) await db.prepare("insert into clients(tenant_id,module_id,id,name,status,created_at_ms,updated_at_ms) values (?1,'petshop',?2,?2,'active',1,1)").bind(t,id).run()
    for (const id of ['pet','sibling']) await db.prepare("insert into pets(tenant_id,module_id,id,client_id,name,species,status,created_at_ms,updated_at_ms) values (?1,'petshop',?2,'owner',?2,'dog','active',1,1)").bind(t,id).run()
    await db.prepare("insert into subscription_plans(tenant_id,module_id,id,name,created_at_ms,updated_at_ms) values(?1,'petshop','plan','Plano',1,1)").bind(t).run()
  }
  const insert=(t:string,id:string,client:string,pet:string|null,status='active')=>db.prepare("insert into client_subscriptions(tenant_id,module_id,id,plan_id,client_id,pet_id,status,started_at_ms,created_at_ms,updated_at_ms) values(?1,'petshop',?2,'plan',?3,?4,?5,1,1,1)").bind(t,id,client,pet,status)
  const t='a-'+crypto.randomUUID(),other='b-'+crypto.randomUUID()
  await seed(t);await seed(other)
  await db.batch([insert(t,'active','owner','pet'),insert(t,'legacy','pet',null),insert(t,'other-pet','owner','sibling'),insert(t,'expired','owner','pet','expired'),insert(t,'owner-only','owner',null),insert(t,'sibling-wins','pet','sibling'),insert(other,'foreign','owner','pet')])
  const lookup=()=>db.prepare(AGENDA_PET_SUBSCRIPTIONS_SQL).bind(t,'petshop','pet').all<{id:string}>()
  const before=await lookup()
  await db.batch(Array.from({length:60},(_,i)=>insert(t,'unrelated'+i,'owner','sibling')))
  const after=await lookup()
  expect(after.results.map(row=>row.id).sort()).toEqual(['active','legacy'])
  expect(after.meta.rows_read).toBe(before.meta.rows_read)
  const all=await db.prepare(PETSHOP_SUBSCRIPTION_LIST_SQL).bind(t,'petshop').all()
  expect(all.results.length).toBe(66);expect(all.meta.rows_read).toBeGreaterThan(5*after.meta.rows_read)
  const plan=await db.prepare('EXPLAIN QUERY PLAN '+AGENDA_PET_SUBSCRIPTIONS_SQL).bind(t,'petshop','pet').all<{detail:string}>()
  const details=plan.results.map(p=>p.detail).join(' ')
  expect(details).toMatch(/scope_pet_idx.*pet_id=\? AND status=\?/)
  expect(details).toMatch(/scope_client_idx.*client_id=\? AND status=\?/)
})
