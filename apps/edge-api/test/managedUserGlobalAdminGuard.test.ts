import { env } from 'cloudflare:workers'
import { createExecutionContext, waitOnExecutionContext } from 'cloudflare:test'
import { hash } from 'bcryptjs'
import { describe, expect, it } from 'vitest'
import worker from '../src/index'
import { getBetterAuthSession } from '../src/auth/betterAuthRuntime'

// Real Worker dispatch, real synthetic BetterAuth session and two disposable D1 databases.
// No external traffic and no production credentials.
const CASES = ['staff','manager','admin','owner','platform'] as const
for (const type of CASES) describe(`platform administration guard (${type})`, () => {
 it('only a platform administrator may create another platform administrator', async () => {
  const DB = (env as EdgeEnv & {DB:D1Database}).DB
  const AUTH_DB = (env as EdgeEnv & {AUTH_DB:D1Database}).AUTH_DB
  const tag = crypto.randomUUID(), actor = 'actor-'+tag, uid='uid-'+tag, tenant='tenant-'+tag, email='actor-'+tag+'@test.invalid', target='target-'+tag+'@test.invalid', ownTarget='own-'+tag+'@test.invalid', otherTarget='other-'+tag+'@test.invalid', otherTenant='other-tenant-'+tag, password='FixtureOnlyPass123!', now=Date.now(), iso=new Date(now).toISOString()
  const bindings = {...env, DB, AUTH_DB, APP_ENV:'test', EDGE_BETTER_AUTH_ENABLED:'true', BETTER_AUTH_SECRET:'fixture-only-auth-secret-no-production-key'} as EdgeEnv
  await AUTH_DB.batch([
   AUTH_DB.prepare('INSERT INTO user(id,name,email,emailVerified,image,createdAt,updatedAt) VALUES(?1,?1,?2,1,NULL,?3,?3)').bind(uid,email,iso),
   AUTH_DB.prepare("INSERT INTO account(id,userId,accountId,providerId,password,createdAt,updatedAt) VALUES(?1,?2,?2,'credential',?3,?4,?4)").bind('acct-'+uid,uid,await hash(password,4),iso),
  ])
  await DB.batch([
   DB.prepare("INSERT INTO tenants(id,slug,name,status,created_at_ms,updated_at_ms) VALUES(?1,?1,'Fictitious QA Tenant','active',?2,?2)").bind(tenant,now),
   DB.prepare("INSERT INTO tenants(id,slug,name,status,created_at_ms,updated_at_ms) VALUES(?1,?1,'Other Fictitious QA Tenant','active',?2,?2)").bind(otherTenant,now),
   DB.prepare("INSERT INTO identity_principals(id,provider,subject,display_name,email,status,created_at_ms,updated_at_ms) VALUES(?1,'better-auth',?2,'Fictitious QA Actor',?3,'active',?4,?4)").bind(actor,uid,email,now),
   type==='platform'?DB.prepare("INSERT INTO platform_administrators(principal_id,status,created_at_ms,updated_at_ms) VALUES(?1,'active',?2,?2)").bind(actor,now):DB.prepare("INSERT INTO tenant_memberships(tenant_id,principal_id,status,created_at_ms,updated_at_ms,role,module_permissions_json) VALUES(?1,?2,'active',?3,?3,?4,?5)").bind(tenant,actor,now,type,JSON.stringify({petshop:{role:type==='staff'?'funcionario_pet':'admin_pet'}})),
  ])
  const fetch=async(path:string,method:string,body:unknown,cookie='')=>{const ctx=createExecutionContext();const r=await worker.fetch(new Request('https://edge.test'+path,{method,headers:{'content-type':'application/json',origin:'https://edge.test',...(cookie?{cookie}:{})},body:JSON.stringify(body)}),bindings,ctx);await waitOnExecutionContext(ctx);return r}
  try {
   const login=await fetch('/api/auth/sign-in/email','POST',{email,password,rememberMe:false});expect(login.status).toBe(200);const cookie=login.headers.get('set-cookie')!.split(';')[0];expect(cookie).toContain('better-auth');
   const session=await getBetterAuthSession(new Request('https://edge.test/api/app/bootstrap',{headers:{cookie}}),bindings);expect(session?.user?.id).toBe(uid)
   const result=await fetch('/api/admin/users','POST',{full_name:'Local QA Only',email:target,password:'FixtureTargetPass123!',role:'admin',scopeModuleId:'system',permissions:{},tenantIds:[],activeTenantId:null},cookie)
   const identity=await DB.prepare('SELECT id FROM identity_principals WHERE email=?1').bind(target).first<{id:string}>();const privileged=identity?await DB.prepare('SELECT principal_id FROM platform_administrators WHERE principal_id=?1').bind(identity.id).first():null;
   console.log('LOCAL_GUARD_RESULT',type,result.status,!!privileged)
   if(type==='platform'){expect(result.status).toBe(201);expect(privileged).not.toBeNull()}
   else {expect(result.status).toBe(403);expect(identity).toBeNull();expect(await AUTH_DB.prepare('SELECT id FROM user WHERE email=?1').bind(target).first()).toBeNull();expect(privileged).toBeNull()}
   const createEmployee=async(tenantId:string,targetEmail:string)=>fetch('/api/admin/users','POST',{full_name:'Local QA Employee',email:targetEmail,password:'FixtureTargetPass123!',role:'employee',staff_type:'motodog',permissions:{petshop:'funcionario_pet'},scopeModuleId:'petshop',tenantIds:[tenantId],activeTenantId:tenantId},cookie)
   const own=await createEmployee(tenant,ownTarget),other=await createEmployee(otherTenant,otherTarget)
   console.log('LOCAL_TENANT_SCOPE_RESULT',type,own.status,other.status)
   expect(own.status).toBe(type==='staff'?403:201)
   expect(other.status).toBe(type==='platform'?201:403)
   if(type==='staff')expect(await AUTH_DB.prepare('SELECT id FROM user WHERE email=?1').bind(ownTarget).first()).toBeNull()
   if(type!=='platform')expect(await AUTH_DB.prepare('SELECT id FROM user WHERE email=?1').bind(otherTarget).first()).toBeNull()

  } finally {
   // Workerd's per-test fixture isolation applies; still explicitly remove generated records.
   for(const targetEmail of [target,ownTarget,otherTarget]){const targetId=await DB.prepare('SELECT id,subject FROM identity_principals WHERE email=?1').bind(targetEmail).first<{id:string,subject:string}>();
   if(targetId){await DB.batch([DB.prepare('DELETE FROM admin_audit_events WHERE actor_principal_id=?1 OR target_principal_id=?2').bind(actor,targetId.id),DB.prepare('DELETE FROM profiles WHERE id=?1').bind(targetId.id),DB.prepare('DELETE FROM tenant_memberships WHERE principal_id=?1').bind(targetId.id),DB.prepare('DELETE FROM platform_administrators WHERE principal_id=?1').bind(targetId.id),DB.prepare('DELETE FROM managed_user_profiles WHERE principal_id=?1').bind(targetId.id),DB.prepare('DELETE FROM identity_principals WHERE id=?1').bind(targetId.id)]);await AUTH_DB.batch([AUTH_DB.prepare('DELETE FROM session WHERE userId=?1').bind(targetId.subject),AUTH_DB.prepare('DELETE FROM account WHERE userId=?1').bind(targetId.subject),AUTH_DB.prepare('DELETE FROM user WHERE id=?1').bind(targetId.subject)])}}
   await AUTH_DB.batch([AUTH_DB.prepare('DELETE FROM session WHERE userId=?1').bind(uid),AUTH_DB.prepare('DELETE FROM account WHERE userId=?1').bind(uid),AUTH_DB.prepare('DELETE FROM user WHERE id=?1').bind(uid)])
   await DB.batch([DB.prepare('DELETE FROM tenant_memberships WHERE principal_id=?1').bind(actor),DB.prepare('DELETE FROM platform_administrators WHERE principal_id=?1').bind(actor),DB.prepare('DELETE FROM identity_principals WHERE id=?1').bind(actor),DB.prepare('DELETE FROM tenants WHERE id IN (?1,?2)').bind(tenant,otherTenant)])
  }
 })
})
