import { env } from 'cloudflare:workers'
import { createExecutionContext, waitOnExecutionContext } from 'cloudflare:test'
import { expect, it } from 'vitest'
import { hash } from 'bcryptjs'
import { handleBetterAuthRequest } from '../src/auth/betterAuthRuntime'
import worker from '../src/index'
import type { EdgeAppEnvironment } from '../src/types'

it('resolves agenda and catalog authentication once per read request without sharing sessions, membership or origin decisions', async () => {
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
    let reads = 0, schemaReads = 0
    const instrumented = new Proxy(auth, { get(target,key) {
      if (key === 'prepare') return (sql: string) => {
        if (/\bfrom\s+["`\[]?session\b/i.test(sql)) reads++
        if (/from\s+["'`]?sqlite_master\b/i.test(sql)) schemaReads++
        return target.prepare(sql)
      }
      const value = Reflect.get(target,key,target)
      return typeof value === 'function' && key !== 'constructor' ? value.bind(target) : value
    } })
    const agendaPath = '/api/petshop/appointments?start=2026-12-22T00:00:00-03:00&end=2026-12-22T23:59:59-03:00'
    const api = async (tenant: string, c = cookie, path = agendaPath, dbOverride = db) => {
      const ctx = createExecutionContext()
      const response = await worker.fetch(new Request('https://edge.test' + path, {
        headers: { cookie:c,'x-tenant-id':tenant,'x-module-id':'petshop' },
      }), {...bindings, DB: dbOverride, AUTH_DB: instrumented}, ctx)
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
    const paths = ['/api/petshop/services','/api/petshop/plans','/api/petshop/subscriptions']
    const before = {reads,schemaReads}
    const accepted = await Promise.all(paths.map(path => api(shop, cookie, path)))
    expect(accepted.map(x => x.status)).toEqual([200,200,200])
    // No global cache: each concurrent request still verifies the live schema and its own session.
    expect(reads - before.reads).toBe(3)
    expect(schemaReads - before.schemaReads).toBe(3)
    const mixed = await Promise.all([
      api(shop, cookie, paths[0]), api('other-'+id, cookie, paths[0]), api(shop, '', paths[0]),
    ])
    expect(mixed.map(x => x.status)).toEqual([200,403,401])
    const absentDB = await api(shop, cookie, paths[0], null as unknown as D1Database)
    expect(absentDB.status).toBe(503)
    for (const [origin,status] of [['https://edge.test',204],['https://unrelated.invalid',403]] as const) {
      const response = await handleBetterAuthRequest(new Request('https://edge.test/api/auth/get-session', {method:'OPTIONS',headers:{origin}}),bindings)
      expect(response?.status).toBe(status)
    }
    await db.prepare("UPDATE tenant_memberships SET status='inactive' WHERE tenant_id=?1 AND principal_id=?2").bind(shop,principal).run()
    expect((await api(shop,cookie,paths[1])).status).toBe(403)
    await db.prepare("UPDATE tenant_memberships SET status='active' WHERE tenant_id=?1 AND principal_id=?2").bind(shop,principal).run()
    expect((await api(shop,cookie,paths[1])).status).toBe(200)
    await auth.prepare('UPDATE session SET expiresAt=?1 WHERE userId=?2').bind('2000-01-01T00:00:00.000Z',uid).run()
    expect((await api(shop,cookie,paths[2])).status).toBe(401)
    const fresh = await handleBetterAuthRequest(new Request('https://edge.test/api/auth/sign-in/email', {method:'POST',headers:{'content-type':'application/json',origin:'https://edge.test'},body:JSON.stringify({email,password})}),bindings)
    expect(fresh?.status).toBe(200)
    const freshCookie = fresh!.headers.get('set-cookie')!.split(';')[0]
    expect((await api(shop,freshCookie,paths[2])).status).toBe(200)
    await auth.prepare('DELETE FROM session WHERE userId=?1').bind(uid).run()
    expect((await api(shop,freshCookie,paths[0])).status).toBe(401)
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
