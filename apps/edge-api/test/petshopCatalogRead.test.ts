import { env } from 'cloudflare:workers'
import { expect, it } from 'vitest'
import { hash } from 'bcryptjs'
import { handleBetterAuthRequest } from '../src/auth/betterAuthRuntime'
import worker from '../src/index'
import { createExecutionContext } from 'cloudflare:test'
import type { EdgeAppEnvironment } from '../src/types'

it('Dashboard stock and service-candidate routes enforce scope and paginate without losing later legacy services', async () => {
  const base = env as EdgeAppEnvironment['Bindings']
  const auth = base.AUTH_DB!, db = base.DB!
  const id = crypto.randomUUID(), email = id + '@test.invalid'
  const password = 'Fixture-only-pass1!', t = Date.now(), iso = new Date(t).toISOString()
  const shop = 'agenda-' + id, uid = 'user-' + id, principal = 'principal-' + id
  const bindings = { ...base, APP_ENV: 'staging', EDGE_BETTER_AUTH_ENABLED: 'true', BETTER_AUTH_SECRET: 'local-agenda-only-secret-not-a-production-key' } as EdgeAppEnvironment['Bindings']
  await auth.batch([
    auth.prepare('INSERT INTO user(id,name,email,emailVerified,image,createdAt,updatedAt) VALUES(?1,?1,?2,1,NULL,?3,?3)').bind(uid,email,iso),
    auth.prepare("INSERT INTO account(id,userId,accountId,providerId,password,createdAt,updatedAt) VALUES(?1,?2,?2,'credential',?3,?4,?4)").bind('acct-'+id,uid,await hash(password,4),iso),
  ])
  await db.batch([
    db.prepare("INSERT INTO tenants(id,slug,name,status,created_at_ms,updated_at_ms) VALUES(?1,?1,'Local QA','active',?2,?2)").bind(shop,t),
    db.prepare("INSERT INTO identity_principals(id,provider,subject,display_name,email,status,created_at_ms,updated_at_ms) VALUES(?1,'better-auth',?2,'Local QA',?3,'active',?4,?4)").bind(principal,uid,email,t),
    db.prepare("INSERT INTO tenant_memberships(tenant_id,principal_id,status,created_at_ms,updated_at_ms,role,module_permissions_json) VALUES(?1,?2,'active',?3,?3,'owner','{}')").bind(shop,principal,t),
  ])

  try {
    const add = async (sku: string, name: string, category: string, metadata = '{}', status = 'active') =>
      db.prepare(`INSERT INTO catalog_products(tenant_id,module_id,id,name,category,description,price_cents,status,bot_metadata_json,created_at_ms,updated_at_ms)
        VALUES(?1,'petshop',?2,?3,?4,'',0,?5,?6,?7,?7)`).bind(shop,sku,name,category,status,metadata,t).run()
    // One full page of non-services, then ties on name to test (name,id) cursor.
    await db.prepare(`WITH RECURSIVE n(x) AS (VALUES(1) UNION ALL SELECT x+1 FROM n WHERE x<500)
      INSERT INTO catalog_products(tenant_id,module_id,id,name,category,created_at_ms,updated_at_ms)
      SELECT ?1,'petshop',printf('a%04d',x),'A','Ração',?2,?2 FROM n`).bind(shop,t).run()
    await add('zz0','A','serviço','{"duration_min":80,"min_weight_kg":5}'); await add('zz1','B Hidratação','vazio')
    await add('zz2','C','vazio','{"product_type":"servico"}'); await add('zz3','B Hidratação','vazio','{}','inactive')
    await add('zz4','Banho a seco','serviço')
    for(const [sku, val, minimum] of [['zz0',1250,1250],['zz1',750,1000],['zz2',3000,2500]] as const)
      await db.prepare(`INSERT INTO inventory_balances(tenant_id,module_id,product_id,on_hand_milliunits,reorder_milliunits,updated_at_ms)
        VALUES(?1,'petshop',?2,?3,?4,?5)`).bind(shop,sku,val,minimum,t).run()
    const signIn = await handleBetterAuthRequest(new Request('https://edge.test/api/auth/sign-in/email', {
      method: 'POST', headers: {'content-type':'application/json',origin:'https://edge.test'}, body: JSON.stringify({email,password}),
    }), bindings)
    expect(signIn?.status).toBe(200)
    const cookie = signIn!.headers.get('set-cookie')!.split(';')[0]
    const path = '/api/app/petshop/catalog/'
    const get = (sub: string, tenant = shop, token = cookie) => worker.fetch(new Request('https://edge.test'+path+sub,{
      headers: {cookie:token,'x-tenant-id':tenant,'x-module-id':'petshop'}
    }), bindings as EdgeEnv, createExecutionContext())
    type Result = { products: Array<{ id:string; name:string; category?:string; stock_quantity?:number; min_stock?:number; bot_metadata?:unknown }>; nextCursor:{name:string;id:string}|null }
    const one = async (sub:string) => { const r=await get(sub); expect(r.status).toBe(200);expect(r.headers.get('cache-control')).toContain('no-store');return r.json<Result>() }
    const tail = (cursor:{name:string;id:string}) => '?'+new URLSearchParams({afterName:cursor.name,afterId:cursor.id})
    const first = await one('service-products')
    expect(first.products).toEqual([]); expect(first.nextCursor).toEqual({name:'A',id:'a0500'})
    const end=await one('service-products'+tail(first.nextCursor!))
    expect(end.nextCursor).toBe(null); expect(end.products.map(p=>p.id)).toEqual(['zz0','zz1','zz2'])
    expect(end.products[0].bot_metadata).toEqual({duration_min:80,min_weight_kg:5})
    expect(end.products[0]).not.toHaveProperty('stock_quantity')
    const stock1=await one('critical-stock'); const stock2=await one('critical-stock'+tail(stock1.nextCursor!))
    const actual=[...stock1.products,...stock2.products]
    const ref=await db.prepare(`SELECT id,name,category,stock_quantity,min_stock FROM compat_products WHERE tenant_id=?1 AND module_id='petshop'
      AND active=1 AND stock_quantity<=min_stock ORDER BY name,id`).bind(shop).all()
    expect(actual).toEqual(ref.results)
    expect(actual.find(x=>x.id==='zz0')?.stock_quantity).toBe(1.25)
    expect(actual.find(x=>x.id==='a0001')?.min_stock).toBe(0)
    expect((await get('critical-stock','other-'+id)).status).toBe(403)
    expect((await get('service-products',shop,'')).status).toBe(401)
    expect((await get('service-products?afterId=bad')).status).toBe(400)
  } finally {
    await auth.batch([
      auth.prepare('DELETE FROM session WHERE userId=?1').bind(uid), auth.prepare('DELETE FROM account WHERE userId=?1').bind(uid), auth.prepare('DELETE FROM user WHERE id=?1').bind(uid),
    ])
    await db.batch([
      db.prepare('DELETE FROM inventory_balances WHERE tenant_id=?1').bind(shop),db.prepare('DELETE FROM catalog_products WHERE tenant_id=?1').bind(shop),
      db.prepare('DELETE FROM tenant_memberships WHERE tenant_id=?1').bind(shop), db.prepare('DELETE FROM identity_principals WHERE id=?1').bind(principal), db.prepare('DELETE FROM tenants WHERE id=?1').bind(shop),
    ])
  }
})
