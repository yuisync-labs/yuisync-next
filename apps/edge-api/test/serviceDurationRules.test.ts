import { env } from 'cloudflare:workers'
import { expect, it } from 'vitest'
import { hash } from 'bcryptjs'
import { handleBetterAuthRequest } from '../src/auth/betterAuthRuntime'
import { handlePetshopServicesApiRequest } from '../src/petshopServicesApi'
import type { EdgeAppEnvironment } from '../src/types'

it('edits a service duration within the authenticated shop and preserves legacy values', async () => {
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
    await db.prepare(`INSERT INTO services(tenant_id,module_id,id,code,name,group_type,source_product_id,default_price_cents,default_duration_min,status,created_at_ms,updated_at_ms)
       VALUES(?1,'petshop','svc','bath','Banho','banho_tosa',NULL,5500,60,'active',?2,?2)`).bind(shop,t).run()
    const signIn = await handleBetterAuthRequest(new Request('https://edge.test/api/auth/sign-in/email', {
      method: 'POST', headers: {'content-type':'application/json',origin:'https://edge.test'}, body: JSON.stringify({email,password}),
    }), bindings)
    expect(signIn?.status).toBe(200)
    const cookie = signIn!.headers.get('set-cookie')!.split(';')[0]
    const patch = async (body: Record<string, unknown>, tenant = shop) => (
      await handlePetshopServicesApiRequest(new Request('https://edge.test/api/petshop/services/svc/rules', {
        method: 'PATCH', headers: {cookie,'content-type':'application/json','x-tenant-id':tenant,'x-module-id':'petshop'},
        body: JSON.stringify({ commission_rate: 5, ...body }),
      }), bindings)
    )!
    expect(await (await patch({ default_duration_min: 50 })).json()).toMatchObject({ service: { default_duration_min: 50 } })
    expect(await (await patch({})).json()).toMatchObject({ service: { default_duration_min: 50 } })
    for (const value of [null, 0, 10, 49.5, 1441, '50']) expect((await patch({ default_duration_min: value })).status).toBe(400)
    expect((await patch({ default_duration_min: 80 }, 'other-' + id)).status).toBe(403)
    expect(await db.prepare("SELECT default_duration_min FROM services WHERE tenant_id=?1 AND id='svc'").bind(shop).first('default_duration_min')).toBe(50)
  } finally {
    await auth.batch([
      auth.prepare('DELETE FROM session WHERE userId=?1').bind(uid), auth.prepare('DELETE FROM account WHERE userId=?1').bind(uid), auth.prepare('DELETE FROM user WHERE id=?1').bind(uid),
    ])
    await db.batch([
      db.prepare('DELETE FROM services WHERE tenant_id=?1').bind(shop),
      db.prepare('DELETE FROM tenant_memberships WHERE tenant_id=?1').bind(shop), db.prepare('DELETE FROM identity_principals WHERE id=?1').bind(principal), db.prepare('DELETE FROM tenants WHERE id=?1').bind(shop),
    ])
  }
})
