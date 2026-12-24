import { env } from 'cloudflare:workers'
import { hash } from 'bcryptjs'
import { describe, expect, it } from 'vitest'

import { getBetterAuthSession, handleBetterAuthRequest } from '../src/auth/betterAuthRuntime'
import { handleCompatApiRequest } from '../src/compatApi'
import { handlePetshopAppointmentsApiRequest } from '../src/petshopAppointmentsApi'
import { handlePetshopServicesApiRequest } from '../src/petshopServicesApi'
import { resolveBillingCatalog } from '../src/appointmentBillingCatalog'

const AUTH_SECRET = 'appointment-command-test-secret-123456789012345678901'

function bindings() {
  return {
    ...(env as EdgeEnv),
    APP_ENV: 'staging',
    EDGE_BETTER_AUTH_ENABLED: 'true',
    BETTER_AUTH_SECRET: AUTH_SECRET,
    AUTH_DB: (env as EdgeEnv & { AUTH_DB: D1Database }).AUTH_DB,
    DB: (env as EdgeEnv & { DB: D1Database }).DB,
  }
}

async function signIn(email: string, password: string): Promise<string> {
  const response = await handleBetterAuthRequest(new Request('https://edge.test/api/auth/sign-in/email', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      origin: 'https://edge.test',
    },
    body: JSON.stringify({ email, password, rememberMe: false }),
  }), bindings())

  expect(response).not.toBeNull()
  expect(response?.status).toBe(200)
  const cookie = response?.headers.get('set-cookie')?.split(';')[0] || ''
  expect(cookie).toContain('better-auth')
  return cookie
}

async function book(
  cookie: string,
  tenantId: string,
  payload: Record<string, unknown>,
): Promise<Response> {
  const response = await handleCompatApiRequest(new Request('https://edge.test/api/compat/rpc', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      cookie,
      'x-tenant-id': tenantId,
      'x-module-id': 'petshop',
    },
    body: JSON.stringify({
      name: 'book_petshop_appointment_transaction',
      args: { p_payload: payload },
    }),
  }), bindings())
  expect(response).not.toBeNull()
  return response as Response
}

describe('appointment command policy in workerd', () => {
  it('replays the same operation, rejects key reuse and allows identical bookings with a new key', async () => {
    const authDb = (env as EdgeEnv & { AUTH_DB: D1Database }).AUTH_DB
    const db = (env as EdgeEnv & { DB: D1Database }).DB
    const suffix = crypto.randomUUID()
    const tenantId = `tenant-appointment-${suffix}`
    const userId = `appointment-user-${suffix}`
    const principalId = `appointment-principal-${suffix}`
    const clientId = `appointment-client-${suffix}`
    const petId = `appointment-pet-${suffix}`
    const serviceId = `appointment-service-${suffix}`
    const serviceCode = `bath-small-${suffix}`
    const email = `appointment-${suffix}@test.invalid`
    const password = 'ValidPassword123!'
    const passwordHash = await hash(password, 12)
    const now = Date.now()
    const nowIso = new Date(now).toISOString()

    await authDb.batch([
      authDb.prepare('INSERT INTO user(id,name,email,emailVerified,image,createdAt,updatedAt) VALUES(?1,?2,?3,1,NULL,?4,?4)')
        .bind(userId, 'Appointment Command Test', email, nowIso),
      authDb.prepare('INSERT INTO account(id,userId,accountId,providerId,password,createdAt,updatedAt) VALUES(?1,?2,?3,?4,?5,?6,?6)')
        .bind(`credential:${userId}`, userId, userId, 'credential', passwordHash, nowIso),
    ])

    await db.batch([
      db.prepare("INSERT INTO tenants(id,slug,name,status,created_at_ms,updated_at_ms) VALUES(?1,?2,'Appointment Tenant','active',?3,?3)")
        .bind(tenantId, `appointment-${suffix}`, now),
      db.prepare("INSERT INTO identity_principals(id,provider,subject,display_name,email,status,created_at_ms,updated_at_ms) VALUES(?1,'better-auth',?2,'Appointment Command Test',?3,'active',?4,?4)")
        .bind(principalId, userId, email, now),
      db.prepare("INSERT INTO tenant_memberships(tenant_id,principal_id,status,created_at_ms,updated_at_ms,role,module_permissions_json) VALUES(?1,?2,'active',?3,?3,'staff',?4)")
        .bind(tenantId, principalId, now, JSON.stringify({ petshop: { role: 'funcionario_pet' } })),
      db.prepare("INSERT INTO clients(tenant_id,module_id,id,name,status,created_at_ms,updated_at_ms) VALUES(?1,'petshop',?2,'Tutor Teste','active',?3,?3)")
        .bind(tenantId, clientId, now),
      db.prepare("INSERT INTO pets(tenant_id,module_id,id,client_id,name,species,weight_kg,status,created_at_ms,updated_at_ms) VALUES(?1,'petshop',?2,?3,'Mel','dog',8,'active',?4,?4)")
        .bind(tenantId, petId, clientId, now),
      db.prepare(`INSERT INTO services(
        tenant_id,module_id,id,code,name,group_type,default_price_cents,default_duration_min,
        commission_type,commission_basis_points,sort_order,status,created_at_ms,updated_at_ms,
        min_weight_kg,max_weight_kg,species_target
      ) VALUES(?1,'petshop',?2,?3,'Banho pequeno','banho_tosa',5500,60,'percentage',750,1,'active',?4,?4,0,10,'dog')`)
        .bind(tenantId, serviceId, serviceCode, now),
    ])

    try {
      const cookie = await signIn(email, password)
      const idempotencyKey = `booking-${suffix}`
      const basePayload = {
        tenant_id: tenantId,
        module_id: 'petshop',
        client_id: clientId,
        pet_id: petId,
        service_type: serviceCode,
        services: [{ code: serviceCode }],
        service_group: 'banho_tosa',
        scheduled_at: '2026-10-15T13:00:00.000Z',
        duration_min: 60,
        price: 55,
        status: 'agendado',
        source: 'manual',
        transport_mode: 'cliente_leva',
        responsible_staff_key: 'esteticista-1',
        responsible_staff_name: 'Esteticista 1',
        idempotency_key: idempotencyKey,
      }

      const first = await book(cookie, tenantId, basePayload)
      const firstBody = await first.json<{ data: { appointment_id: string; idempotent: boolean } }>()
      expect(first.status).toBe(200)
      expect(firstBody.data.idempotent).toBe(false)
      expect(firstBody.data.appointment_id).toBeTruthy()

      // A valid cookie may not bypass an explicitly rejected incoming session.
      // A successful retry must return the canonical appointment without rebooking.
      const nativeMutation = (method: 'POST' | 'PATCH', value: Record<string, unknown>, id?: string) =>
        new Request('https://edge.test/api/petshop/appointments' + (id ? '/' + id : ''), {
          method, headers: { 'content-type': 'application/json', cookie, 'x-tenant-id': tenantId, 'x-module-id': 'petshop' },
          body: JSON.stringify(value),
        })
      expect((await handlePetshopAppointmentsApiRequest(nativeMutation('POST', basePayload), bindings(), async () => null))?.status).toBe(401)
      expect((await handlePetshopAppointmentsApiRequest(nativeMutation('PATCH', { notes: 'must not persist' }, firstBody.data.appointment_id), bindings(), async () => null))?.status).toBe(401)
      const replayRequest = nativeMutation('POST', basePayload)
      const sessionPromise = getBetterAuthSession(replayRequest, bindings())
      let scopeQueries = 0
      const replayNative = await handlePetshopAppointmentsApiRequest(replayRequest, bindings(), () => {
        scopeQueries += 1
        return sessionPromise
      })
      expect(replayNative?.status).toBe(200)
      expect(scopeQueries).toBe(2) // mutation + authorized canonical readback
      await expect(replayNative?.json()).resolves.toMatchObject({ appointment: {
        id: firstBody.data.appointment_id, pet_id: petId, price: 55, notes: null,
      } })

      const nativeRead = await handlePetshopAppointmentsApiRequest(new Request(
        'https://edge.test/api/petshop/appointments?start=2026-10-15T00%3A00%3A00-03%3A00&end=2026-10-15T23%3A59%3A59-03%3A00',
        {
          headers: {
            cookie,
            'x-tenant-id': tenantId,
            'x-module-id': 'petshop',
          },
        },
      ), bindings())
      expect(nativeRead?.status).toBe(200)
      await expect(nativeRead?.json()).resolves.toEqual({
        appointments: [expect.objectContaining({
          id: firstBody.data.appointment_id,
          client_id: clientId,
          pet_id: petId,
          scheduled_at: '2026-10-15T13:00:00.000Z',
          service_type: serviceCode,
          status: 'agendado',
          responsible_staff_key: 'esteticista-1',
          responsible_staff_name: 'Esteticista 1',
          subscription_benefits: [],
          pets: expect.objectContaining({
            id: petId,
            client_id: clientId,
            owner_name: 'Tutor Teste',
            pet_name: 'Mel',
          }),
        })],
      })


      // Native PATCH and real workerd/D1: prevent any service snapshot rewrite
      // from passing unnoticed, even if replacement rows look identical.
      const id = firstBody.data.appointment_id
      const notePatch = async (body: Record<string, unknown>, tenant = tenantId) => handlePetshopAppointmentsApiRequest(new Request(
        `https://edge.test/api/petshop/appointments/${id}`, {
          method: 'PATCH', headers: { 'content-type': 'application/json', cookie, 'x-tenant-id': tenant, 'x-module-id': 'petshop' },
          body: JSON.stringify(body),
        }), bindings())
      const dbForNote = bindings().DB
      const beforeNote = await dbForNote.prepare('SELECT notes,version,subtotal_cents,status FROM appointments WHERE tenant_id=? AND id=?').bind(tenantId,id).first<{notes:string|null,version:number,subtotal_cents:number,status:string}>()
      const edit = {notes: 'Notas atualizadas', expected_pet_id: petId, expected_notes: beforeNote!.notes || '', source:'manual'}
      await dbForNote.prepare("CREATE TRIGGER note_test_no_delete BEFORE DELETE ON appointment_services BEGIN SELECT RAISE(ABORT, 'unexpected deletion'); END").run()
      await dbForNote.prepare("CREATE TRIGGER note_test_no_item_update BEFORE UPDATE ON appointment_services BEGIN SELECT RAISE(ABORT, 'unexpected snapshot'); END").run()
      try {
        expect((await notePatch(edit,'other-' + tenantId))?.status).toBe(403)
        expect((await notePatch({...edit, expected_pet_id: 'different'}))?.status).toBe(409)
        expect((await notePatch({...edit, price:0}))?.status).toBe(400)
        const success = await notePatch(edit)
        expect(success?.status).toBe(200)
        await expect(success?.json()).resolves.toMatchObject({appointment:{id,notes:edit.notes,price:55,status:'agendado'}})
        expect((await notePatch({...edit,notes:'Tentativa desatualizada'}))?.status).toBe(409)
        expect((await notePatch(edit))?.status).toBe(200)
        const afterNote = await dbForNote.prepare('SELECT notes,version,subtotal_cents,status FROM appointments WHERE tenant_id=? AND id=?').bind(tenantId,id).first()
        expect(afterNote).toEqual({...beforeNote,version:beforeNote!.version+1,notes:edit.notes})
      } finally {
        await dbForNote.prepare('DROP TRIGGER note_test_no_delete').run()
        await dbForNote.prepare('DROP TRIGGER note_test_no_item_update').run()
      }

      const appointmentTime = '2026-10-15T13:00:00.000Z'
      const filters: { params: Record<string, string>; includesAppointment: boolean }[] = [
        { params: {}, includesAppointment: true },
        { params: { start: appointmentTime }, includesAppointment: true },
        { params: { end: appointmentTime }, includesAppointment: true },
        { params: { start: '2026-10-15T13:00:00.001Z' }, includesAppointment: false },
        { params: { end: '2026-10-15T12:59:59.999Z' }, includesAppointment: false },
      ]
      for (const { params, includesAppointment } of filters) {
        const url = new URL('https://edge.test/api/petshop/appointments')
        for (const [name, value] of Object.entries(params)) url.searchParams.set(name, value)
        const response = await handlePetshopAppointmentsApiRequest(new Request(url, {
          headers: { cookie, 'x-tenant-id': tenantId, 'x-module-id': 'petshop' },
        }), bindings())
        expect(response?.status).toBe(200)
        await expect(response?.json()).resolves.toEqual({
          appointments: includesAppointment ? [expect.objectContaining({ id: firstBody.data.appointment_id })] : [],
        })
      }

      // Same scoped projection/filters on a direct detail read as on the collection.
      const resource = 'https://edge.test/api/petshop/appointments/' + encodeURIComponent(firstBody.data.appointment_id)
      const detailRead = (params: Record<string, string>, tenant = tenantId) =>
        handlePetshopAppointmentsApiRequest(new Request(resource + '?' + new URLSearchParams(params), {
          headers: { cookie, 'x-tenant-id': tenant, 'x-module-id': 'petshop' },
        }), bindings())
      const matches = { start: appointmentTime, end: appointmentTime, pet_id: petId, client_id: clientId,
        employee_id: 'esteticista-1', service_type: serviceCode, status: 'agendado' }
      const matching = await detailRead(matches)
      expect(matching?.status).toBe(200)
      await expect(matching?.json()).resolves.toMatchObject({ appointment: {
        id: firstBody.data.appointment_id, pet_id: petId, client_id: clientId, service_type: serviceCode,
        pets: { pet_name: 'Mel' },
      } })
      for (const mismatch of [{ status: 'cancelled' }, { employee_id: 'missing-employee' },
        { client_id: 'missing-client' }, { pet_id: 'missing-pet' }, { service_type: 'missing-service' },
        { start: '2026-10-15T13:00:00.001Z' }, { end: '2026-10-15T12:59:59.999Z' }]) {
        expect((await detailRead({ ...matches, ...mismatch } as Record<string, string>))?.status).toBe(404)
      }
      expect((await detailRead({}, 'other-' + tenantId))?.status).toBe(403)

      const replay = await book(cookie, tenantId, basePayload)
      const replayBody = await replay.json<{ data: { appointment_id: string; idempotent: boolean } }>()
      expect(replay.status).toBe(200)
      expect(replayBody.data.idempotent).toBe(true)
      expect(replayBody.data.appointment_id).toBe(firstBody.data.appointment_id)

      const reusedKey = await book(cookie, tenantId, {
        ...basePayload,
        scheduled_at: '2026-10-15T14:00:00.000Z',
      })
      expect(reusedKey.status).toBe(409)
      await expect(reusedKey.json()).resolves.toEqual(expect.objectContaining({ code: 'IDEMPOTENCY_KEY_REUSED' }))

      const updatedScheduledAt = '2026-10-15T15:30:00.000Z'
      const update = await handlePetshopAppointmentsApiRequest(new Request(
        `https://edge.test/api/petshop/appointments/${encodeURIComponent(firstBody.data.appointment_id)}`,
        {
          method: 'PATCH',
          headers: {
            'content-type': 'application/json',
            cookie,
            'x-tenant-id': tenantId,
            'x-module-id': 'petshop',
          },
          body: JSON.stringify({
            ...basePayload,
            scheduled_at: updatedScheduledAt,
            notes: 'Horario alterado pelo cliente',
            responsible_staff_key: 'esteticista-2',
            responsible_staff_name: 'Esteticista 2',
          }),
        },
      ), bindings())
      expect(update?.status).toBe(200)
      await expect(update?.json()).resolves.toEqual({
        appointment: expect.objectContaining({
          id: firstBody.data.appointment_id,
          scheduled_at: updatedScheduledAt,
          notes: 'Horario alterado pelo cliente',
          responsible_staff_key: 'esteticista-2',
          responsible_staff_name: 'Esteticista 2',
        }),
      })

      const machineUpdate = await handleCompatApiRequest(new Request('https://edge.test/api/compat/query', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          cookie,
          'x-tenant-id': tenantId,
          'x-module-id': 'petshop',
        },
        body: JSON.stringify({
          table: 'appointments',
          action: 'update',
          payload: { grooming_machine_no: 7 },
          filters: [{ op: 'eq', column: 'id', value: firstBody.data.appointment_id }],
          mode: 'single',
        }),
      }), bindings())
      expect(machineUpdate?.status).toBe(200)
      await expect(machineUpdate?.json()).resolves.toEqual({
        data: expect.objectContaining({
          id: firstBody.data.appointment_id,
          scheduled_at: '2026-10-15 15:30:00',
          grooming_machine_no: 7,
        }),
        count: null,
      })

      const second = await handlePetshopAppointmentsApiRequest(new Request('https://edge.test/api/petshop/appointments', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          cookie,
          'x-tenant-id': tenantId,
          'x-module-id': 'petshop',
        },
        body: JSON.stringify({
          ...basePayload,
          client_id: petId,
          pet_id: petId,
          idempotency_key: `booking-second-${suffix}`,
          scheduled_at: '2026-10-16T13:00:00.000Z',
        }),
      }), bindings())
      const secondBody = await second?.json<{ appointment: { id: string; client_id: string; pet_id: string } }>()
      expect(second?.status).toBe(200)
      expect(secondBody?.appointment.id).not.toBe(firstBody.data.appointment_id)
      expect(secondBody?.appointment).toEqual(expect.objectContaining({ client_id: clientId, pet_id: petId }))

      const queryLatest = async (id: string, scope = tenantId) => {
        const target = new URL('https://edge.test/api/petshop/appointments')
        for (const [key, value] of Object.entries({ pet_id: id, valid_only: '1', sort: 'desc', limit: '1' })) {
          target.searchParams.set(key, value)
        }
        return handlePetshopAppointmentsApiRequest(new Request(target, {
          headers: { cookie, 'x-tenant-id': scope, 'x-module-id': 'petshop' },
        }), bindings())
      }

      // A later appointment of another pet of the same tutor must not shift this pet's suggestion.
      const otherPetId = `other-pet-${suffix}`
      const otherAppointmentId = `other-visit-${suffix}`
      await db.batch([
        db.prepare("INSERT INTO pets(tenant_id,module_id,id,client_id,name,species,weight_kg,status,created_at_ms,updated_at_ms) VALUES(?1,'petshop',?2,?3,'Outro pet','dog',8,'active',?4,?4)")
          .bind(tenantId, otherPetId, clientId, now),
        db.prepare("INSERT INTO appointments(tenant_id,module_id,id,client_id,pet_id,scheduled_at_ms,duration_min,service_group,status,source,created_at_ms,updated_at_ms) VALUES(?1,'petshop',?2,?3,?4,?5,50,'banho_tosa','scheduled','manual',?6,?6)")
          .bind(tenantId, otherAppointmentId, clientId, otherPetId, Date.parse('2026-10-23T13:00:00.000Z'), now),
      ])
      // A later cancelled visit cannot shift the 7-day suggestion.
      await db.prepare("UPDATE appointments SET status='cancelled' WHERE tenant_id=?1 AND module_id='petshop' AND id=?2")
        .bind(tenantId, secondBody!.appointment.id).run()
      try {
        const latest = await queryLatest(petId)
        expect(latest?.status).toBe(200)
        await expect(latest?.json()).resolves.toEqual({
          appointments: [expect.objectContaining({ id: firstBody.data.appointment_id, pet_id: petId })],
        })
        const missing = await queryLatest('another-pet')
        await expect(missing?.json()).resolves.toEqual({ appointments: [] })
        expect((await queryLatest('invalid pet id'))?.status).toBe(400)
        expect((await queryLatest(petId, 'unauthorized-tenant'))?.status).toBe(403)
      } finally {
        await db.prepare("UPDATE appointments SET status='scheduled' WHERE tenant_id=?1 AND module_id='petshop' AND id=?2")
          .bind(tenantId, secondBody!.appointment.id).run()
      }

      const newest = await queryLatest(petId)
      await expect(newest?.json()).resolves.toEqual({
        appointments: [expect.objectContaining({ id: secondBody!.appointment.id, pet_id: petId })],
      })

      const otherPetLatest = await queryLatest(otherPetId)
      await expect(otherPetLatest?.json()).resolves.toEqual({
        appointments: [expect.objectContaining({ id: otherAppointmentId, pet_id: otherPetId })],
      })
      // Exercise the native PATCH and persisted readback, not just modal state.
      const reassign = (body: Record<string, unknown>) => handlePetshopAppointmentsApiRequest(new Request(
        `https://edge.test/api/petshop/appointments/${firstBody.data.appointment_id}`, {
          method: 'PATCH', headers: { 'content-type': 'application/json', cookie, 'x-tenant-id': tenantId, 'x-module-id': 'petshop' },
          body: JSON.stringify(body),
        }), bindings())
      const samePet = await reassign({ pet_id: petId })
      expect(await samePet!.json()).toMatchObject({ appointment: { pet_id: petId, notes: 'Horario alterado pelo cliente' } })
      const differentPet = await reassign({ pet_id: otherPetId })
      expect(await differentPet!.json()).toMatchObject({ appointment: { pet_id: otherPetId, notes: null } })
      const returned = await reassign({ pet_id: petId, notes: 'Somente da nova seleção' })
      expect(await returned!.json()).toMatchObject({ appointment: { pet_id: petId, notes: 'Somente da nova seleção' } })
      await db.batch([
        db.prepare("DELETE FROM appointments WHERE tenant_id=?1 AND module_id='petshop' AND id=?2").bind(tenantId, otherAppointmentId),
        db.prepare("DELETE FROM pets WHERE tenant_id=?1 AND module_id='petshop' AND id=?2").bind(tenantId, otherPetId),
      ])

      const appointments = await db.prepare("SELECT id,operation_key,operation_fingerprint,scheduled_at_ms,grooming_machine_no FROM appointments WHERE tenant_id=?1 AND module_id='petshop' ORDER BY id")
        .bind(tenantId).all<{ id:string; operation_key:string; operation_fingerprint:string; scheduled_at_ms:number; grooming_machine_no:number|null }>()
      expect(appointments.results).toHaveLength(2)
      expect(new Set(appointments.results.map((row) => row.operation_key)).size).toBe(2)
      expect(appointments.results.every((row) => row.operation_fingerprint?.length === 64)).toBe(true)
      expect(appointments.results).toContainEqual(expect.objectContaining({
        id: firstBody.data.appointment_id,
        scheduled_at_ms: Date.parse(updatedScheduledAt),
        grooming_machine_no: 7,
      }))

      const snapshots = await db.prepare(`SELECT catalog_price_cents,commission_basis_points,min_weight_kg,max_weight_kg,species_target
        FROM appointment_services WHERE tenant_id=?1 AND module_id='petshop' ORDER BY appointment_id,position`)
        .bind(tenantId).all<{
          catalog_price_cents:number
          commission_basis_points:number
          min_weight_kg:number
          max_weight_kg:number
          species_target:string
        }>()
      expect(snapshots.results).toHaveLength(2)
      for (const snapshot of snapshots.results) {
        expect(snapshot).toEqual(expect.objectContaining({
          catalog_price_cents: 5500,
          commission_basis_points: 750,
          min_weight_kg: 0,
          max_weight_kg: 10,
          species_target: 'dog',
        }))
      }

      const registry = await db.prepare("SELECT status FROM appointment_command_registry WHERE tenant_id=?1 AND module_id='petshop'")
        .bind(tenantId).all<{ status:string }>()
      expect(registry.results).toHaveLength(2)
      expect(registry.results.every((row) => row.status === 'completed')).toBe(true)

      // Trocar o banho em uma reserva existente preserva o original na recusa.
      for (const [variant, minimum, expectedStatus] of [['medium', 10.1, 409], ['alternative', 0, 200]] as const) {
        const code = `${variant}-${suffix}`
        await db.prepare(`INSERT INTO services(tenant_id,module_id,id,code,name,group_type,default_price_cents,default_duration_min,
          commission_type,commission_basis_points,status,created_at_ms,updated_at_ms,min_weight_grams,max_weight_grams,species_target)
          VALUES(?1,'petshop',?2,?3,'Outro banho','banho_tosa',6000,60,'percentage',500,'active',?4,?4,?5,22100,'dog')`)
          .bind(tenantId, code, code, now, Math.round(minimum * 1000)).run()
        const changed = await handlePetshopAppointmentsApiRequest(new Request(
          `https://edge.test/api/petshop/appointments/${firstBody.data.appointment_id}`, {
            method: 'PATCH', headers: { 'content-type': 'application/json', cookie, 'x-tenant-id': tenantId, 'x-module-id': 'petshop' },
            body: JSON.stringify({ ...basePayload, price: 60, scheduled_at: updatedScheduledAt, service_type: code, services: [{ code }], responsible_staff_key: 'esteticista-2', responsible_staff_name: 'Esteticista 2' }),
          }), bindings())
        expect(changed?.status).toBe(expectedStatus)
        if (expectedStatus === 409) expect(await changed!.json()).toMatchObject({ code: 'SERVICE_WEIGHT_MISMATCH' })
        const stored = await db.prepare("SELECT service_code,unit_price_cents FROM appointment_services WHERE tenant_id=?1 AND module_id='petshop' AND appointment_id=?2")
          .bind(tenantId, firstBody.data.appointment_id).first()
        expect(stored).toMatchObject(expectedStatus === 409 ? { service_code: serviceCode, unit_price_cents: 5500 } : { service_code: code, unit_price_cents: 6000 })
      }
      await db.prepare("INSERT INTO transport_options(tenant_id,module_id,id,label,fee_cents,pickup_required,dropoff_required,status) VALUES(?1,'petshop','somente_buscar','Somente buscar',1500,1,0,'active')").bind(tenantId).run()
      const patch = (body: Record<string, unknown>) => handlePetshopAppointmentsApiRequest(new Request(`https://edge.test/api/petshop/appointments/${firstBody.data.appointment_id}`, {
        method: 'PATCH', headers: { 'content-type': 'application/json', cookie, 'x-tenant-id': tenantId, 'x-module-id': 'petshop' }, body: JSON.stringify(body),
      }), bindings())
      const transport = await patch({ transport_mode: 'somente_buscar', transport_address: 'Rua do pet, 10', transport_neighborhood: 'Centro', transport_city: 'Muriaé', transport_reference: 'Praça' })
      expect(transport?.status).toBe(200)
      expect(await transport!.json()).toMatchObject({ appointment: { transport_mode: 'somente_buscar', transport_address: 'Rua do pet, 10', transport_neighborhood: 'Centro', transport_city: 'Muriaé', transport_reference: 'Praça' } })
      const unchanged = await patch({ notes: 'Manter motodog' })
      expect(await unchanged!.json()).toMatchObject({ appointment: { transport_mode: 'somente_buscar', transport_address: 'Rua do pet, 10' } })
      const invalid = await patch({ transport_mode: 'unknown-mode', notes: 'Não salvar' })
      expect(invalid?.status).toBe(409)
      expect(await invalid!.json()).toMatchObject({ code: 'TRANSPORT_OPTION_NOT_AVAILABLE' })
      const amount = await db.prepare("SELECT subtotal_cents,transport_fee_cents,notes FROM appointments WHERE tenant_id=?1 AND module_id='petshop' AND id=?2").bind(tenantId, firstBody.data.appointment_id).first()
      expect(amount).toMatchObject({ subtotal_cents: 6000, transport_fee_cents: 1500, notes: 'Manter motodog' })
      expect((await patch({ transport_mode: 'cliente_leva' }))?.status).toBe(200)

      const rpc = (name: string, args: unknown) => handleCompatApiRequest(new Request('https://edge.test/api/compat/rpc', {
        method: 'POST', headers: { 'content-type': 'application/json', cookie, 'x-tenant-id': tenantId, 'x-module-id': 'petshop' }, body: JSON.stringify({ name, args }),
      }), bindings())
      const appointmentIds = [firstBody.data.appointment_id, secondBody!.appointment.id]
      for (const id of appointmentIds) {
        await db.prepare("UPDATE appointments SET status='completed' WHERE tenant_id=?1 AND module_id='petshop' AND id=?2").bind(tenantId, id).run()
        const payload = { tenant_id: tenantId, module_id: 'petshop', appointment_id: id, payment_method: 'pix', transport_fee: 0 }
        const firstCheckout = await rpc('checkout_petshop_appointment_transaction', { p_payload: payload })
        expect(firstCheckout?.status).toBe(200)
        const sale = await firstCheckout!.json<{ data: { sale_id: string } }>()
        expect(sale.data.sale_id).toBeTruthy()
        const replayCheckout = await rpc('checkout_petshop_appointment_transaction', { p_payload: payload })
        expect(await replayCheckout!.json()).toMatchObject({ data: { sale_id: sale.data.sale_id, idempotent: true } })
      }
      const listedSales = await handleCompatApiRequest(new Request('https://edge.test/api/compat/query', {
        method: 'POST', headers: { 'content-type': 'application/json', cookie, 'x-tenant-id': tenantId, 'x-module-id': 'petshop' },
        body: JSON.stringify({ table: 'sales', action: 'select', limit: null, range: null, filters: [{ op: 'in', column: 'appointment_id', value: appointmentIds }] }),
      }), bindings())
      const sold = await listedSales!.json<{ data: { appointment_id: string }[] }>()
      expect(sold.data.map(row => row.appointment_id).sort()).toEqual(appointmentIds.sort())
      expect((await db.prepare("SELECT COUNT(*) n FROM payments WHERE tenant_id=?1 AND module_id='petshop'").bind(tenantId).first<{ n: number }>())?.n).toBe(2)
      await db.prepare('UPDATE tenant_memberships SET module_permissions_json=?2 WHERE tenant_id=?1').bind(tenantId, JSON.stringify({ petshop: { role: 'admin_pet' } })).run()
      const request = (path: string, method: string, body: unknown) => handlePetshopServicesApiRequest(new Request(`https://edge.test/api/petshop/services${path}`, {
        method, headers: { 'content-type': 'application/json', 'x-tenant-id': tenantId, 'x-module-id': 'petshop', cookie }, body: JSON.stringify(body),
      }), bindings())
      const created = await request('', 'POST', { code: `rules-${suffix}`, name: 'Banho', min_weight_kg: 0, max_weight_kg: 10.099 })
      expect(created?.status).toBe(201)
      const { service } = await created!.json<{ service: { id: string; min_weight_grams: number; max_weight_grams: number } }>()
      expect(service).toMatchObject({ min_weight_grams: 0, max_weight_grams: 10099 })
      const catalog = (weightGrams: number) => resolveBillingCatalog({ db, tenantId, moduleId: 'petshop', species: 'dog', weightGrams, payload: { services: [{ code: `rules-${suffix}` }] } })
      expect((await catalog(12000)).code).toBe('SERVICE_WEIGHT_MISMATCH')
      const updated = await request(`/${service.id}`, 'PATCH', { max_weight_kg: 22.1 })
      expect(updated?.status).toBe(200)
      expect(await updated!.json()).toMatchObject({ service: { max_weight_kg: 22.1, max_weight_grams: 22100 } })
      expect((await catalog(12000)).items).toHaveLength(1)
      const rules = await request(`/${service.id}/rules`, 'PATCH', { commission_rate: 5, min_weight_kg: 10.1, max_weight_kg: 22.1, species_target: 'dog' })
      expect(rules?.status).toBe(200)
      expect(await rules!.json()).toMatchObject({ service: { min_weight_grams: 10100, max_weight_grams: 22100 } })
      expect((await catalog(7000)).code).toBe('SERVICE_WEIGHT_MISMATCH')
      expect((await catalog(10100)).items).toHaveLength(1)
      const cleared = await request(`/${service.id}/rules`, 'PATCH', { commission_rate: 5, min_weight_kg: null, max_weight_kg: null, species_target: null })
      expect(cleared?.status).toBe(200)
      expect(await cleared!.json()).toMatchObject({ service: { min_weight_grams: null, max_weight_grams: null } })
      expect((await catalog(7000)).items).toHaveLength(1)

      // Each decision still evaluates the active principal, membership, exact tenant
      // and module on this request: no authorization survives a revocation.
      const probe = (tenant: string, moduleId = 'petshop') =>
        handleCompatApiRequest(new Request('https://edge.test/api/compat/query', {
          method: 'POST', headers: { cookie, 'content-type':'application/json', 'x-tenant-id':tenant, 'x-module-id':moduleId },
          body: JSON.stringify({ table:'appointments', action:'select', limit:1 }),
        }),bindings())
      expect((await probe('other-'+tenantId))?.status).toBe(403)
      expect((await probe(tenantId,'anothermodule'))?.status).toBe(403)
      await db.prepare("UPDATE tenant_memberships SET status='inactive' WHERE tenant_id=? AND principal_id=?").bind(tenantId,principalId).run()
      expect((await probe(tenantId))?.status).toBe(403)
      await db.prepare("UPDATE tenant_memberships SET status='active' WHERE tenant_id=? AND principal_id=?").bind(tenantId,principalId).run()
      await db.prepare("UPDATE identity_principals SET status='inactive' WHERE id=?").bind(principalId).run()
      expect((await probe(tenantId))?.status).toBe(403)
      await db.prepare("UPDATE identity_principals SET status='active' WHERE id=?").bind(principalId).run()
      expect((await probe(tenantId))?.status).toBe(200)

      // A failed final registry write must leave a recoverable reservation and
      // no half-published commercial metadata. Two concurrent valid replays may
      // repair the same deterministic appointment, never a second appointment.
      const partial = { ...basePayload, id:'partial-'+suffix, idempotency_key:'partial-'+suffix, scheduled_at:'2026-11-03T17:00:00Z' }
      await db.prepare("CREATE TRIGGER fixture_deny_registry_final BEFORE UPDATE OF status ON appointment_command_registry WHEN NEW.status='completed' BEGIN SELECT RAISE(ABORT,'fixture: cannot finish'); END").run()
      try {
        const failed = await book(cookie,tenantId,partial)
        expect(failed.status).toBe(500)
        expect(await failed.json()).toMatchObject({code:'APPOINTMENT_SNAPSHOT_FAILED'})
        expect(await db.prepare('SELECT status FROM appointment_command_registry WHERE tenant_id=? AND appointment_id=?').bind(tenantId,partial.id).first()).toEqual({status:'reserved'})
        expect(await db.prepare('SELECT operation_key FROM appointments WHERE tenant_id=? AND id=?').bind(tenantId,partial.id).first()).toEqual({operation_key:null})
      } finally {
        await db.prepare('DROP TRIGGER fixture_deny_registry_final').run()
      }
      const replays = await Promise.all([book(cookie,tenantId,partial),book(cookie,tenantId,partial)])
      expect(replays.map(response=>response.status)).toEqual([200,200])
      for(const response of replays) expect(await response.json()).toMatchObject({data:{appointment_id:partial.id}})
      expect(await db.prepare('SELECT count(*) AS n FROM appointments WHERE tenant_id=? AND id=?').bind(tenantId,partial.id).first()).toEqual({n:1})
      expect(await db.prepare('SELECT count(*) AS n FROM appointment_services WHERE tenant_id=? AND appointment_id=?').bind(tenantId,partial.id).first()).toEqual({n:1})
      expect(await db.prepare('SELECT status FROM appointment_command_registry WHERE tenant_id=? AND appointment_id=?').bind(tenantId,partial.id).first()).toEqual({status:'completed'})
      expect((await book(cookie,tenantId,{...partial,scheduled_at:'2026-11-04T17:00:00Z'})).status).toBe(409)
    } finally {
      await db.prepare("DELETE FROM payments WHERE tenant_id=?1 AND module_id='petshop'").bind(tenantId).run()
      await db.prepare("DELETE FROM sale_items WHERE tenant_id=?1 AND module_id='petshop'").bind(tenantId).run()
      await db.prepare("DELETE FROM sales WHERE tenant_id=?1 AND module_id='petshop'").bind(tenantId).run()
      await db.prepare("DELETE FROM appointment_services WHERE tenant_id=?1 AND module_id='petshop'").bind(tenantId).run()
      await db.prepare("DELETE FROM appointment_transport WHERE tenant_id=?1 AND module_id='petshop'").bind(tenantId).run()
      await db.prepare("DELETE FROM appointments WHERE tenant_id=?1 AND module_id='petshop'").bind(tenantId).run()
      await db.prepare("DELETE FROM transport_options WHERE tenant_id=?1 AND module_id='petshop'").bind(tenantId).run()
      await db.prepare("DELETE FROM appointment_command_registry WHERE tenant_id=?1 AND module_id='petshop'").bind(tenantId).run()
      await db.prepare("DELETE FROM services WHERE tenant_id=?1 AND module_id='petshop'").bind(tenantId).run()
      await db.prepare("DELETE FROM pets WHERE tenant_id=?1 AND module_id='petshop'").bind(tenantId).run()
      await db.prepare("DELETE FROM clients WHERE tenant_id=?1 AND module_id='petshop'").bind(tenantId).run()
      await db.prepare('DELETE FROM tenant_memberships WHERE tenant_id=?1').bind(tenantId).run()
      await db.prepare('DELETE FROM identity_principals WHERE id=?1').bind(principalId).run()
      await db.prepare('DELETE FROM tenants WHERE id=?1').bind(tenantId).run()
      await authDb.prepare('DELETE FROM session WHERE userId=?1').bind(userId).run()
      await authDb.prepare('DELETE FROM account WHERE userId=?1').bind(userId).run()
      await authDb.prepare('DELETE FROM user WHERE id=?1').bind(userId).run()
    }
  })
})
