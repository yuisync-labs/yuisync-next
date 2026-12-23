import { env } from 'cloudflare:workers'
import { expect, it } from 'vitest'
import { petshopDailySales } from '../src/petshopDailySales'
import type { getBetterAuthSession } from '../src/auth/betterAuthRuntime'

const DB = (env as EdgeEnv & { DB: D1Database }).DB
const day = '2026-12-23'
const start = Date.parse(day + 'T00:00:00-03:00')
const tenant = 'daily-stats', other = 'daily-foreign'
const dateMs = 86400000
const session: typeof getBetterAuthSession = async () => ({
  user: { id: 'summary-staff', name: 'Staff', email: 'staff@example.test', emailVerified: true, createdAt: new Date(), updatedAt: new Date() },
  session: { id: 'session', userId: 'summary-staff', token: 'test', expiresAt: new Date(), createdAt: new Date(), updatedAt: new Date() },
})
const req = (t = tenant, mod = 'petshop', date = day) => new Request('https://edge.test/api/petshop/sales/daily-summary?' + new URLSearchParams({ date, offset: '-03:00' }), { headers: { 'x-tenant-id': t, 'x-module-id': mod } })

it('aggregates every completed sale of the selected local day exactly once, even with many items and more than 200 sales; denies cross-tenant and unauthenticated reads', async () => {
  const insertSale = (id: string, cents: number, at: number, source = 'pos', status = 'completed', t = tenant, mod = 'petshop') =>
    DB.prepare('INSERT INTO sales(tenant_id,module_id,id,operation_key,source,fulfillment_type,subtotal_cents,total_cents,status,created_at_ms,updated_at_ms) VALUES(?1,?2,?3,?3,?4,\'counter\',?5,?5,?6,?7,?7)')
      .bind(t,mod,id,source,cents,status,at)
  const item = (id: string, pos: number, product: string, upsell: number) =>
    DB.prepare("INSERT INTO sale_items(tenant_id,module_id,sale_id,position,item_type,product_id,item_name,quantity_milliunits,unit_price_cents,subtotal_cents,upsell) VALUES(?1,'petshop',?2,?3,'product',?4,?4,2000,100,200,?5)")
      .bind(tenant,id,pos,product,upsell)

  await DB.batch([
    ...[tenant,other].map(t => DB.prepare("INSERT INTO tenants(id,slug,name,status,created_at_ms,updated_at_ms) VALUES(?1,?1,?1,'active',0,0)").bind(t)),
    DB.prepare("INSERT INTO identity_principals(id,provider,subject,status,created_at_ms,updated_at_ms) VALUES('test-p','better-auth','summary-staff','active',0,0)"),
    DB.prepare("INSERT INTO tenant_memberships(tenant_id,principal_id,role,status,module_permissions_json,created_at_ms,updated_at_ms) VALUES(?1,'test-p','member','active',?2,0,0)").bind(tenant,'{"petshop":{"role":"funcionario_pet"}}'),
    ...[['groom','TOSA especial'],['vet','Veterinária']].map(([id,category]) => DB.prepare("INSERT INTO catalog_products(tenant_id,module_id,id,name,category,created_at_ms,updated_at_ms) VALUES(?1,'petshop',?2,?2,?3,0,0)").bind(tenant,id,category)),
    insertSale('mixed',10001,start), item('mixed',0,'vet',1), item('mixed',1,'groom',1),
    insertSale('whatsapp',550,start + dateMs-1,'whatsapp'),item('whatsapp',0,'groom',0),
    insertSale('vet-only',299,start,'manual'), item('vet-only',0,'vet',1),
    insertSale('outside-left',999,start-1), insertSale('outside-right',999,start+dateMs),
    insertSale('pending',9900,start,'manual','pending'), insertSale('refunded',9900,start,'manual','refunded'),
    insertSale('mixed',9999,start,'manual','completed',other),
    insertSale('mixed',9999,start,'manual','completed',tenant,'other'),
    DB.prepare(`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<205)
      INSERT INTO sales(tenant_id,module_id,id,operation_key,source,fulfillment_type,subtotal_cents,total_cents,status,created_at_ms,updated_at_ms)
      SELECT ?1,'petshop','s'||i,'op'||i,'pos','counter',3,3,'completed',?2,?2 FROM n`).bind(tenant,start),
  ])
  const response = await petshopDailySales(req(), { DB }, session)
  expect(response.status).toBe(200)
  expect(await response.json()).toEqual({ data: { revenue: 114.65, count: 208, upsells: 3, salesMix: [
    { label:'Banho/Tosa',amount:100.01 }, { label:'POS',amount:6.15 }, { label:'WhatsApp',amount:5.5 }, { label:'Veterinaria',amount:2.99 },
  ] } })
  const fail = async (r: Request, auth = session) => (await petshopDailySales(r, { DB }, auth)).status
  expect(await fail(req(other))).toBe(403)
  expect(await fail(req(tenant,'other'))).toBe(400)
  expect(await fail(req('',''))).toBe(400)
  expect(await fail(req(),async () => null)).toBe(401)
  expect(await fail(req(tenant,'petshop','2026-02-30'))).toBe(400)
  const empty = await petshopDailySales(req(tenant,'petshop','2026-11-01'), { DB }, session)
  expect(await empty.json()).toEqual({ data: { revenue:0,count:0,upsells:0,salesMix:[] } })
})
