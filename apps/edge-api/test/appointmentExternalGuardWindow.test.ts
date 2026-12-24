import { env } from 'cloudflare:workers'
import { expect, it } from 'vitest'

const db = (env as EdgeEnv & { DB: D1Database }).DB
const at = Date.parse('2026-12-24T00:00:00Z')
const day = 86_400_000
const minute = 60_000

const cases = [
  { name: 'overlap across midnight', offset: -minute, duration: 60, allowed: false },
  { name: 'previous 24h ends exactly at start', offset: -day, duration: 1440, allowed: true },
  { name: 'previous 24h overlaps by a minute', offset: -day + minute, duration: 1440, allowed: false },
  { name: 'other tenant is independent', offset: 0, duration: 60, allowed: true, otherTenant: true },
  { name: 'cancelled owner is ignored', offset: 0, duration: 60, allowed: true, status: 'cancelled' },
  { name: 'second slot is available', offset: 0, duration: 60, allowed: true, capacity: 2 },
  { name: 'reschedule into blocked slot', offset: 0, duration: 30, allowed: false, update: true, status: 'blocked' },
  { name: 'reschedule adjacent to another appointment', offset: -30 * minute, duration: 30, allowed: true, update: true },
]

it.each(cases)('preserves booking policy: $name', async ({offset, duration, allowed, otherTenant, status, capacity, update}) => {
  const shop = 'guard-' + crypto.randomUUID()
  const ownerShop = otherTenant ? shop + '-other' : shop
  for (const scope of new Set([shop, ownerShop])) {
    await db.batch([
      db.prepare("INSERT INTO tenants(id,slug,name,status,created_at_ms,updated_at_ms) VALUES(?1,?1,'Fixture','active',1,1)").bind(scope),
      db.prepare("INSERT INTO clients(tenant_id,module_id,id,name,status,created_at_ms,updated_at_ms) VALUES(?1,'petshop','c','Client','active',1,1)").bind(scope),
      db.prepare("INSERT INTO pets(tenant_id,module_id,id,client_id,name,species,status,created_at_ms,updated_at_ms) VALUES(?1,'petshop','p','c','Pet','dog','active',1,1)").bind(scope),
    ])
  }
  const insert = (scope: string, id: string, time: number, dur: number, state: string) =>
    db.prepare("INSERT INTO appointments(tenant_id,module_id,id,client_id,pet_id,scheduled_at_ms,duration_min,status,created_at_ms,updated_at_ms) VALUES(?1,'petshop',?2,'c','p',?3,?4,?5,1,1)").bind(scope,id,time,dur,state)
  await db.batch([
    insert(ownerShop,'owner',at+offset,duration,status ?? 'scheduled'),
    db.prepare("INSERT INTO appointment_schedule_guards(tenant_id,module_id,appointment_id,capacity,settings_json) VALUES(?1,'petshop','owner',?2,'{}')").bind(ownerShop,capacity ?? 1),
  ])
  if (update) await insert(shop,'candidate',at+day,60,'scheduled').run()
  const command = update
    ? db.prepare("UPDATE appointments SET scheduled_at_ms=?2 WHERE tenant_id=?1 AND module_id='petshop' AND id='candidate'").bind(shop,at)
    : insert(shop,'candidate',at,60,'scheduled')
  if (allowed) await expect(command.run()).resolves.toMatchObject({success:true})
  else await expect(command.run()).rejects.toThrow('SCHEDULE_CAPACITY_EXCEEDED')
})
