import { env } from 'cloudflare:workers'
import { createExecutionContext, waitOnExecutionContext } from 'cloudflare:test'
import { expect, it } from 'vitest'
import { hash } from 'bcryptjs'
import { handleBetterAuthRequest } from '../src/auth/betterAuthRuntime'
import worker from '../src/index'
import type { EdgeAppEnvironment } from '../src/types'

it('resolves the authenticated agenda reader once per HTTP request and never shares access across requests', async () => {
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
    const signIn = await handleBetterAuthRequest(new Request('https://edge.test/api/auth/sign-in/email', { method:'POST', headers:{'content-type':'application/json',origin:'https://edge.test'},body:JSON.stringify({email,password}) }), bindings)
    expect(signIn?.status).toBe(200)
    const cookie = signIn!.headers.get('set-cookie')!.split(';')[0]
    let reads = 0
    const instrumented = new Proxy(auth, { get(target,key) {
      if (key === 'prepare') return (sql: string) => {
        if (/\bfrom\s+["`\[]?session\b/i.test(sql)) reads++
        return target.prepare(sql)
      }
      const value = Reflect.get(target,key,target)
      return typeof value === 'function' && key !== 'constructor' ? value.bind(target) : value
    } })
    const api = async (tenant: string, c = cookie) => {
      const ctx = createExecutionContext()
      const response = await worker.fetch(new Request('https://edge.test/api/petshop/appointments?start=2026-12-22T00:00:00-03:00&end=2026-12-22T23:59:59-03:00', {
        headers: { cookie:c,'x-tenant-id':tenant,'x-module-id':'petshop' },
      }), {...bindings, AUTH_DB: instrumented}, ctx)
      await waitOnExecutionContext(ctx)
      return response
    }
    const first = await api(shop)
    expect(first.status).toBe(200)
    expect(await first.json()).toEqual({appointments:[]})
    expect(reads).toBe(1)
    const second = await api(shop)
    expect(second.status).toBe(200)
    expect(reads).toBe(2)
    expect((await api('other-'+id)).status).toBe(403)
    expect((await api(shop,'')).status).toBe(401)
    await auth.prepare('DELETE FROM session WHERE userId=?1').bind(uid).run()
    expect((await api(shop)).status).toBe(401)
  } finally {
    await auth.batch([
      auth.prepare('DELETE FROM session WHERE userId=?1').bind(uid), auth.prepare('DELETE FROM account WHERE userId=?1').bind(uid), auth.prepare('DELETE FROM user WHERE id=?1').bind(uid),
    ])
    await db.batch([
      db.prepare('DELETE FROM tenant_memberships WHERE tenant_id=?1').bind(shop), db.prepare('DELETE FROM identity_principals WHERE id=?1').bind(principal), db.prepare('DELETE FROM tenants WHERE id=?1').bind(shop),
    ])
  }
})
