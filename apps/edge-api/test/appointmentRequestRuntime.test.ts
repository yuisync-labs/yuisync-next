import { env } from 'cloudflare:workers'
import { hash } from 'bcryptjs'
import { expect,it } from 'vitest'
import { handleBetterAuthRequest, getBetterAuthSession, withAppointmentRequestRuntime } from '../src/auth/betterAuthRuntime'
import { handleCompatApiRequest } from '../src/compatApiRuntime.js'
import type { EdgeAppEnvironment } from '../src/types'

it('reuses only setup for identical internal credentials, not identity or access decisions',async()=>{
 const base=env as EdgeAppEnvironment['Bindings'], auth=base.AUTH_DB!, db=base.DB!
 let schemaChecks=0
 const instrumented=new Proxy(auth,{get(target,key){
   if(key==='prepare')return(sql:string)=>{
     if(/from\s+"sqlite_master"/i.test(sql))schemaChecks++
     return target.prepare(sql)
   }
   const value=Reflect.get(target,key,target)
   return typeof value==='function'?value.bind(target):value
 }})
 const bindings={...base,APP_ENV:'staging',EDGE_BETTER_AUTH_ENABLED:'true',BETTER_AUTH_SECRET:'fixture-only-appointment-request-runtime-not-for-prod',AUTH_DB:instrumented}
 const fixture=async()=>{
   const id=crypto.randomUUID(),email=id+'@test.invalid',pass='Fixture-only-123!',now=Date.now(),iso=new Date(now).toISOString()
   await auth.batch([
     auth.prepare('INSERT INTO user(id,name,email,emailVerified,image,createdAt,updatedAt) VALUES(?1,?1,?2,1,NULL,?3,?3)').bind(id,email,iso),
     auth.prepare("INSERT INTO account(id,userId,accountId,providerId,password,createdAt,updatedAt) VALUES(?1,?2,?2,'credential',?3,?4,?4)").bind('account-'+id,id,await hash(pass,4),iso),
   ])
   await db.batch([
     db.prepare("INSERT INTO tenants(id,slug,name,status,created_at_ms,updated_at_ms) VALUES(?1,?1,'QA','active',?2,?2)").bind(id,now),
     db.prepare("INSERT INTO identity_principals(id,provider,subject,display_name,status,created_at_ms,updated_at_ms) VALUES(?1,'better-auth',?1,'QA','active',?2,?2)").bind(id,now),
     db.prepare("INSERT INTO tenant_memberships(tenant_id,principal_id,status,role,module_permissions_json,created_at_ms,updated_at_ms) VALUES(?1,?1,'active','owner','{}',?2,?2)").bind(id,now),
   ])
   const response=await handleBetterAuthRequest(new Request('https://edge.test/api/auth/sign-in/email',{method:'POST',headers:{'content-type':'application/json',origin:'https://edge.test'},body:JSON.stringify({email,password:pass})}),bindings)
   expect(response?.status).toBe(200)
   return {id,cookie:response!.headers.get('set-cookie')!.split(';')[0]}
 }
 const a=await fixture(),b=await fixture()
 const hdr=(u:typeof a,tenant=u.id)=>({'content-type':'application/json',cookie:u.cookie,'x-tenant-id':tenant,'x-module-id':'petshop'})
 const parent=(u:typeof a)=>new Request('https://edge.test/api/petshop/appointments',{method:'POST',headers:hdr(u)})
 const child=(headers:HeadersInit)=>new Request('https://edge.test/api/compat/query',{method:'POST',headers,body:JSON.stringify({table:'appointments',action:'select',limit:1})})
 const ctxA=withAppointmentRequestRuntime(parent(a),bindings),ctxB=withAppointmentRequestRuntime(parent(b),bindings)
 expect(ctxA).not.toBe(ctxB); expect(ctxA).not.toBe(bindings)
 expect(withAppointmentRequestRuntime(new Request('https://edge.test/api/petshop/services',{headers:hdr(a)}),bindings)).toBe(bindings)
 schemaChecks=0
 const both=await Promise.all([getBetterAuthSession(parent(a),ctxA), getBetterAuthSession(parent(b),ctxB)])
 expect(both.map(s=>s?.user.id)).toEqual([a.id,b.id])
 expect(schemaChecks).toBe(2)
 expect((await handleCompatApiRequest(child(hdr(a)),ctxA))?.status).toBe(200)
 expect((await getBetterAuthSession(child(hdr(a)),ctxA))?.user.id).toBe(a.id)
 expect(schemaChecks).toBe(2)
 const foreignCredentials=await getBetterAuthSession(child(hdr(b)),ctxA)
 expect(foreignCredentials?.user.id).toBe(b.id);expect(schemaChecks).toBe(3)
 expect(await getBetterAuthSession(child({...hdr(a),cookie:'better-auth.session_token=invalid'}),ctxA)).toBeNull()
 expect((await handleCompatApiRequest(child(hdr(a,b.id)),ctxA))?.status).toBe(403)
 const before=schemaChecks
 await getBetterAuthSession(new Request('https://other.test/api/compat/query',{headers:hdr(a)}),ctxA)
 expect(schemaChecks).toBeGreaterThan(before)
 const changedHeader=schemaChecks
 await getBetterAuthSession(child({...hdr(a),'x-diagnostic':'different'}),ctxA)
 expect(schemaChecks).toBeGreaterThan(changedHeader)
 // Revocation within a request: even with the same valid cookie, commercial
 // handlers must not keep reading after revocation of access or the session.
 await db.prepare("UPDATE tenant_memberships SET status='inactive' WHERE tenant_id=? AND principal_id=?").bind(a.id,a.id).run()
 expect((await handleCompatApiRequest(child(hdr(a)),ctxA))?.status).toBe(403)
 await db.prepare("UPDATE tenant_memberships SET status='active' WHERE tenant_id=? AND principal_id=?").bind(a.id,a.id).run()
 expect((await handleCompatApiRequest(child(hdr(a)),ctxA))?.status).toBe(200)
 await auth.prepare('DELETE FROM session WHERE userId=?').bind(a.id).run()
 expect(await getBetterAuthSession(child(hdr(a)),ctxA)).toBeNull()
 expect((await handleCompatApiRequest(child(hdr(a)),ctxA))?.status).toBe(401)
 await auth.prepare('UPDATE session SET expiresAt=? WHERE userId=?').bind('2000-01-01T00:00:00.000Z',b.id).run()
 expect(await getBetterAuthSession(child(hdr(b)),ctxB)).toBeNull()
})
