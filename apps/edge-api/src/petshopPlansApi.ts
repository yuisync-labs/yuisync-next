import { getBetterAuthSession, type BetterAuthRuntimeBindings } from './auth/betterAuthRuntime'
import { projectBenefitLedger } from './subscriptionBenefitLedger'

type Bindings = BetterAuthRuntimeBindings & { DB?: D1Database }
type Scope = { tenantId: string; moduleId: string }
type Json = Record<string, unknown>
type UsageMap = Record<string, number>
type AllocationUsage = { reserved: UsageMap; consumed: UsageMap; lastRecordedConsumption?: UsageMap }

const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,159}$/
const MODULE = /^[a-z0-9][a-z0-9_-]{0,63}$/
const SUBSCRIPTION_STATUSES = new Set(['pending_payment', 'active', 'paused', 'cancelled'])

const SUBSCRIPTION_PROJECTION = `
  SELECT
    subscription.*,
    plan.name AS plan_name,plan.price_cents AS plan_price_cents,
    plan.billing_cycle AS plan_billing_cycle,plan.services_json AS plan_services_json,plan.status AS plan_status,
    client.name AS client_name,client.phone AS client_phone,client.email AS client_email,
    client.address AS client_address,client.neighborhood AS client_neighborhood,client.city AS client_city,
    pet.name AS pet_name,pet.species AS pet_species,pet.breed AS pet_breed,
    NULL AS client_details_json
`
const SUBSCRIPTION_JOINS = `
  JOIN subscription_plans plan
    ON plan.tenant_id=subscription.tenant_id AND plan.module_id=subscription.module_id AND plan.id=subscription.plan_id
  JOIN clients client
    ON client.tenant_id=subscription.tenant_id AND client.module_id=subscription.module_id AND client.id=subscription.client_id
  LEFT JOIN pets pet
    ON pet.tenant_id=subscription.tenant_id AND pet.module_id=subscription.module_id AND pet.id=subscription.pet_id
`
const SUBSCRIPTION_ORDER = 'ORDER BY subscription.started_at_ms DESC,subscription.id DESC'
export const PETSHOP_SUBSCRIPTION_LIST_SQL = `${SUBSCRIPTION_PROJECTION} FROM client_subscriptions subscription ${SUBSCRIPTION_JOINS}
  WHERE subscription.tenant_id=?1 AND subscription.module_id=?2 ${SUBSCRIPTION_ORDER}`
// Separate index-seeking branches. A legacy plan without a pet is eligible only
// when its recorded client identity exactly equals the selected pet (not siblings).
export const AGENDA_PET_SUBSCRIPTIONS_SQL = `${SUBSCRIPTION_PROJECTION}
  FROM (
    SELECT * FROM client_subscriptions INDEXED BY client_subscriptions_scope_pet_idx
    WHERE tenant_id=?1 AND module_id=?2 AND pet_id=?3 AND status='active'
    UNION ALL
    SELECT * FROM client_subscriptions INDEXED BY client_subscriptions_scope_client_idx
    WHERE tenant_id=?1 AND module_id=?2 AND client_id=?3 AND status='active' AND (pet_id IS NULL OR pet_id='')
  ) subscription ${SUBSCRIPTION_JOINS} ${SUBSCRIPTION_ORDER}`

function json(body: unknown, status = 200, headers?: HeadersInit): Response {
  return Response.json(body, {
    status,
    headers: { 'cache-control': 'no-store', ...Object.fromEntries(new Headers(headers).entries()) },
  })
}

function text(value: unknown): string | null {
  const normalized = String(value ?? '').trim()
  return normalized || null
}

function object(value: unknown): Json {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Json : {}
}

function integer(value: unknown): number {
  const parsed = Number(value)
  return Number.isFinite(parsed) ? Math.max(0, Math.trunc(parsed)) : 0
}

function parseObject(value: unknown): Json {
  if (value && typeof value === 'object' && !Array.isArray(value)) return value as Json
  try {
    return object(JSON.parse(String(value || '{}')))
  } catch {
    return {}
  }
}

function numericObject(value: unknown): UsageMap {
  return Object.fromEntries(Object.entries(parseObject(value)).map(([key, raw]) => [key, integer(raw)]))
}

function parseArray(value: unknown): Json[] {
  if (Array.isArray(value)) return value.filter((item): item is Json => Boolean(item && typeof item === 'object' && !Array.isArray(item)))
  try {
    const parsed = JSON.parse(String(value || '[]'))
    return Array.isArray(parsed) ? parsed.filter((item): item is Json => Boolean(item && typeof item === 'object' && !Array.isArray(item))) : []
  } catch {
    return []
  }
}

function planUsageKey(service: Json): string | null {
  return text(service.service_type) || text(service.service_code) || text(service.code)
}

function planUsageLimit(service: Json): number {
  return integer(service.qty_per_cycle ?? service.quantity ?? service.qty)
}

function hasModuleAccess(role: string, rawPermissions: string, moduleId: string): boolean {
  if (role === 'owner' || role === 'admin') return true
  try {
    const permissions = JSON.parse(rawPermissions || '{}') as Record<string, unknown>
    return permissions['*'] === true
      || permissions[moduleId] === true
      || Boolean(permissions[moduleId] && typeof permissions[moduleId] === 'object')
  } catch {
    return false
  }
}

async function resolveScope(request: Request, bindings: Bindings, getSession = getBetterAuthSession): Promise<{ scope?: Scope; error?: Response }> {
  if (!bindings.DB) return { error: json({ code: 'DATABASE_NOT_CONFIGURED' }, 503) }
  const tenantId = text(request.headers.get('x-tenant-id'))
  const moduleId = text(request.headers.get('x-module-id'))?.toLowerCase() || null
  if (!tenantId || !moduleId || !ID.test(tenantId) || !MODULE.test(moduleId)) {
    return { error: json({ code: 'INVALID_SCOPE' }, 400) }
  }
  const session = await getSession(request, bindings)
  const userId = text(session?.user?.id)
  if (!userId) return { error: json({ code: 'UNAUTHENTICATED' }, 401) }
  const principal = await bindings.DB!
    .prepare("SELECT id FROM identity_principals WHERE provider='better-auth' AND subject=?1 AND status='active' LIMIT 1")
    .bind(userId)
    .first<{ id: string }>()
  if (!principal?.id) return { error: json({ code: 'FORBIDDEN' }, 403) }
  const membership = await bindings.DB!
    .prepare("SELECT role,module_permissions_json FROM tenant_memberships WHERE tenant_id=?1 AND principal_id=?2 AND status='active' LIMIT 1")
    .bind(tenantId, principal.id)
    .first<{ role: string; module_permissions_json: string }>()
  if (!membership || !hasModuleAccess(membership.role, membership.module_permissions_json, moduleId)) {
    return { error: json({ code: 'FORBIDDEN' }, 403) }
  }
  return { scope: { tenantId, moduleId } }
}

async function bodyObject(request: Request): Promise<Json | null> {
  try {
    const parsed = await request.json()
    return object(parsed)
  } catch {
    return null
  }
}

function validDate(value: unknown): string | null {
  const normalized = text(value)
  return normalized && /^\d{4}-\d{2}-\d{2}$/.test(normalized) ? normalized : null
}

function planPayload(row: any) {
  const services = parseArray(row?.services_json)
  return {
    id: row?.id,
    name: row?.name,
    price: Number(row?.price_cents || 0) / 100,
    billing_cycle: row?.billing_cycle,
    services,
    active: row?.status === 'active',
  }
}

function clientPayload(row: any) {
  const details = parseObject(row?.client_details_json)
  return {
    id: row?.client_id,
    owner_name: row?.client_name || '',
    name: row?.client_name || '',
    phone: row?.client_phone || '',
    email: row?.client_email || '',
    owner_address: row?.client_address || '',
    owner_neighborhood: row?.client_neighborhood || '',
    owner_city: row?.client_city || '',
    details,
    pet_name: text(row?.pet_name) || text(details.pet_name) || row?.client_name || '',
    species: text(row?.pet_species) || text(details.species) || 'other',
    breed: text(row?.pet_breed) || text(details.breed) || '',
  }
}

function usageProjection(base: UsageMap, consumed: UsageMap): UsageMap {
  const keys = new Set([...Object.keys(base), ...Object.keys(consumed)])
  return Object.fromEntries([...keys].map((key) => [key, integer(base[key]) + integer(consumed[key])]))
}

function subscriptionPayload(row: any, usage?: { base: UsageMap; reserved: UsageMap; consumed: UsageMap }) {
  const base = usage?.base || numericObject(row?.benefit_ledger_base_used_json)
  const consumed = usage?.consumed || {}
  const servicesUsed = usage ? usageProjection(base, consumed) : numericObject(row?.services_used_json)
  const payload: Record<string, unknown> = {
    id: row?.id,
    plan_id: row?.plan_id,
    client_id: row?.client_id,
    pet_id: row?.pet_id || null,
    status: row?.status,
    started_at: row?.started_at_ms ? new Date(Number(row.started_at_ms)).toISOString() : null,
    next_billing_date: row?.next_billing_date,
    first_appointment_at: row?.first_appointment_at_ms ? new Date(Number(row.first_appointment_at_ms)).toISOString() : null,
    recurring_appointments_created_at: row?.recurring_appointments_created_at_ms ? new Date(Number(row.recurring_appointments_created_at_ms)).toISOString() : null,
    services_used: servicesUsed,
    services_reserved: usage?.reserved || {},
    services_consumed: consumed,
    cancelled_at: row?.cancelled_at_ms ? new Date(Number(row.cancelled_at_ms)).toISOString() : null,
  }
  if (row?.plan_name !== undefined) {
    payload.subscription_plans = planPayload({
      id: row.plan_id,
      name: row.plan_name,
      price_cents: row.plan_price_cents,
      billing_cycle: row.plan_billing_cycle,
      services_json: row.plan_services_json,
      status: row.plan_status,
    })
  }
  if (row?.client_name !== undefined) payload.client = clientPayload(row)
  return payload
}

// Only infer a completion date when every unit of the current cycle has a
// dated consumption. Manual opening balances/backfills have no reliable day.
function recordedCycleEnd(row: any, usage?: AllocationUsage): string | null {
  if (row.status !== 'active' || !usage?.lastRecordedConsumption) return null
  const services = parseArray(row.plan_services_json)
  const base = numericObject(row.benefit_ledger_base_used_json)
  let last = 0
  for (const service of services) {
    const key = planUsageKey(service), quota = planUsageLimit(service)
    if (!key || !quota || base[key] || usage.reserved[key] || usage.consumed[key] !== quota
        || !usage.lastRecordedConsumption[key]) return null
    last = Math.max(last, usage.lastRecordedConsumption[key])
  }
  const date = new Date(last)
  return last > 0 && Number.isFinite(date.getTime()) ? date.toISOString() : null
}

async function allocationUsage(bindings: Bindings, scope: Scope, subscriptionIds: string[], includeDates = false): Promise<Map<string, AllocationUsage>> {
  const result = new Map<string, AllocationUsage>()
  if (!subscriptionIds.length) return result
  // One bind for the IDs, even across D1's 100-variable boundary. Bound each
  // JSON value as well; no LIMIT on history and no per-subscriber query.
  type AllocationRow = { subscription_id: string; benefit_key: string; state: 'reserved' | 'consumed'; quantity: number; last_recorded_ms?: number | null }
  const small = subscriptionIds.length <= 98
  const idsSql = small ? subscriptionIds.map((_, i) => `?${i + 3}`).join(',') : 'SELECT value FROM json_each(?3)'
  const sql = `
    SELECT subscription_id,benefit_key,state,COUNT(*) AS quantity
      ${includeDates ? `,CASE WHEN state='consumed' AND COUNT(*)=COUNT(CASE
        WHEN consumed_at_ms>0 AND operation_key NOT LIKE 'legacy-consumed:%'
          AND operation_key NOT LIKE 'v29-repair:%' THEN 1 END)
        THEN MAX(consumed_at_ms) END AS last_recorded_ms` : ''}
    FROM subscription_benefit_allocations
    WHERE tenant_id=?1 AND module_id=?2 AND subscription_id IN (${idsSql})
      AND state IN ('reserved','consumed')
    GROUP BY subscription_id,benefit_key,state
  `
  const statements = []
  for (let start = 0; start < subscriptionIds.length; start += 1024) {
    const args = small ? subscriptionIds : [JSON.stringify(subscriptionIds.slice(start, start + 1024))]
    statements.push(bindings.DB!.prepare(sql).bind(scope.tenantId, scope.moduleId, ...args))
  }
  const groups = statements.length === 1
    ? [await statements[0].all<AllocationRow>()]
    : await bindings.DB!.batch<AllocationRow>(statements)
  for (const group of groups) for (const row of group.results) {
    const usage: AllocationUsage = result.get(row.subscription_id) || { reserved: {}, consumed: {} }
    if (row.state === 'consumed' && row.last_recorded_ms) {
      (usage.lastRecordedConsumption ??= {})[row.benefit_key] = Number(row.last_recorded_ms)
    }
    usage[row.state][row.benefit_key] = integer(row.quantity)
    result.set(row.subscription_id, usage)
  }
  return result
}

async function listPlans(request: Request, bindings: Bindings, getSession: typeof getBetterAuthSession): Promise<Response> {
  const resolved = await resolveScope(request, bindings, getSession)
  if (resolved.error) return resolved.error
  const { tenantId, moduleId } = resolved.scope!
  const rows = await bindings.DB!.prepare(`
    SELECT * FROM subscription_plans
    WHERE tenant_id=?1 AND module_id=?2
    ORDER BY price_cents ASC,name ASC,id ASC
  `).bind(tenantId, moduleId).all()
  return json({ plans: rows.results.map(planPayload) })
}

async function listSubscriptions(request: Request, bindings: Bindings, getSession: typeof getBetterAuthSession): Promise<Response> {
  const resolved = await resolveScope(request, bindings, getSession)
  if (resolved.error) return resolved.error
  const scope = resolved.scope!
  const params = new URL(request.url).searchParams
  const petId = params.get('agenda_pet_id')
  if (petId !== null && !ID.test(petId)) return json({ code: 'INVALID_PET_ID' }, 400)
  const statement = petId === null
    ? bindings.DB!.prepare(PETSHOP_SUBSCRIPTION_LIST_SQL).bind(scope.tenantId, scope.moduleId)
    : bindings.DB!.prepare(AGENDA_PET_SUBSCRIPTIONS_SQL).bind(scope.tenantId, scope.moduleId, petId)
  const rows = await statement.all<any>()
  const includeDates = params.get('cycle_dates') === '1'
  const usageBySubscription = await allocationUsage(bindings, scope, rows.results.map((row) => String(row.id)), includeDates)
  return json({
    subscriptions: rows.results.map((row) => {
      const allocation = usageBySubscription.get(String(row.id)) || { reserved: {}, consumed: {} }
      const payload = subscriptionPayload(row, {
        base: numericObject(row.benefit_ledger_base_used_json),
        reserved: allocation.reserved,
        consumed: allocation.consumed,
      })
      if (includeDates) payload.cycle_completed_at = recordedCycleEnd(row, allocation)
      return payload
    }),
  })
}

async function savePlan(request: Request, bindings: Bindings, planId: string | null): Promise<Response> {
  const resolved = await resolveScope(request, bindings)
  if (resolved.error) return resolved.error
  const body = await bodyObject(request)
  if (!body) return json({ code: 'INVALID_JSON' }, 400)
  const { tenantId, moduleId } = resolved.scope!
  const name = text(body.name)
  const billingCycle = text(body.billing_cycle) || 'monthly'
  const price = Number(body.price)
  const services = Array.isArray(body.services) ? body.services : []
  if (!name) return json({ code: 'PLAN_NAME_REQUIRED' }, 400)
  if (!Number.isFinite(price) || price < 0) return json({ code: 'INVALID_PLAN_PRICE' }, 400)
  if (!services.length) return json({ code: 'PLAN_SERVICES_REQUIRED' }, 400)
  if (!['monthly', 'quarterly'].includes(billingCycle)) return json({ code: 'INVALID_BILLING_CYCLE' }, 400)

  const id = planId || crypto.randomUUID()
  if (!ID.test(id)) return json({ code: 'INVALID_PLAN_ID' }, 400)
  const now = Date.now()
  if (planId) {
    const result = await bindings.DB!.prepare(`
      UPDATE subscription_plans
      SET name=?4,price_cents=?5,billing_cycle=?6,services_json=?7,status=?8,updated_at_ms=?9
      WHERE tenant_id=?1 AND module_id=?2 AND id=?3
    `).bind(tenantId, moduleId, id, name, Math.round(price * 100), billingCycle, JSON.stringify(services), body.active === false ? 'inactive' : 'active', now).run()
    if (!result.meta.changes) return json({ code: 'PLAN_NOT_FOUND' }, 404)
  } else {
    await bindings.DB!.prepare(`
      INSERT INTO subscription_plans(tenant_id,module_id,id,name,price_cents,billing_cycle,services_json,status,created_at_ms,updated_at_ms)
      VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?9)
    `).bind(tenantId, moduleId, id, name, Math.round(price * 100), billingCycle, JSON.stringify(services), body.active === false ? 'inactive' : 'active', now).run()
  }
  const row = await bindings.DB!.prepare(`SELECT * FROM subscription_plans WHERE tenant_id=?1 AND module_id=?2 AND id=?3 LIMIT 1`)
    .bind(tenantId, moduleId, id).first()
  return json({ plan: planPayload(row) })
}

async function saveSubscription(request: Request, bindings: Bindings, subscriptionId: string | null): Promise<Response> {
  const resolved = await resolveScope(request, bindings)
  if (resolved.error) return resolved.error
  const body = await bodyObject(request)
  if (!body) return json({ code: 'INVALID_JSON' }, 400)
  const { tenantId, moduleId } = resolved.scope!
  const planId = text(body.plan_id)
  const requestedClientId = text(body.client_id)
  const requestedPetId = text(body.pet_id)
  const status = text(body.status) || 'pending_payment'
  // Every cancellation must release future reservations through the same lifecycle.
  if (status === 'cancelled') {
    if (!subscriptionId) return json({ code: 'CANCELLED_SUBSCRIPTION_CREATION_NOT_ALLOWED' }, 400)
    return cancelSubscription(request, bindings, subscriptionId)
  }
  const startedAt = validDate(body.started_at)
  const nextBillingDate = validDate(body.next_billing_date)
  if (!planId || (!requestedClientId && !requestedPetId)) return json({ code: 'PLAN_AND_CLIENT_REQUIRED' }, 400)
  if (!SUBSCRIPTION_STATUSES.has(status)) return json({ code: 'INVALID_SUBSCRIPTION_STATUS' }, 400)
  if (!startedAt || !nextBillingDate) return json({ code: 'INVALID_SUBSCRIPTION_DATES' }, 400)
  const plan = await bindings.DB!.prepare(`SELECT id FROM subscription_plans WHERE tenant_id=?1 AND module_id=?2 AND id=?3 AND status='active' LIMIT 1`)
    .bind(tenantId, moduleId, planId).first<{ id: string }>()
  if (!plan) return json({ code: 'PLAN_NOT_FOUND' }, 404)
  const petCandidateId = requestedPetId || requestedClientId
  const pet = petCandidateId
    ? await bindings.DB!.prepare(`SELECT id,client_id FROM pets WHERE tenant_id=?1 AND module_id=?2 AND id=?3 AND status='active' LIMIT 1`)
      .bind(tenantId, moduleId, petCandidateId).first<{ id: string; client_id: string }>()
    : null
  const clientId = pet?.client_id || requestedClientId
  const petId = pet?.id || requestedPetId || null
  const client = clientId
    ? await bindings.DB!.prepare(`SELECT id FROM clients WHERE tenant_id=?1 AND module_id=?2 AND id=?3 AND status='active' LIMIT 1`)
      .bind(tenantId, moduleId, clientId).first<{ id: string }>()
    : null
  if (!client) return json({ code: 'CLIENT_NOT_FOUND' }, 404)
  if (petId && !pet) return json({ code: 'PET_NOT_FOUND' }, 404)
  const firstAppointmentAtMs = body.first_appointment_at == null
    ? null
    : Date.parse(String(body.first_appointment_at))
  if (firstAppointmentAtMs !== null && !Number.isFinite(firstAppointmentAtMs)) {
    return json({ code: 'INVALID_FIRST_APPOINTMENT_AT' }, 400)
  }

  const id = subscriptionId || crypto.randomUUID()
  if (!ID.test(id)) return json({ code: 'INVALID_SUBSCRIPTION_ID' }, 400)
  const now = Date.now()
  const startedAtMs = Date.parse(`${startedAt}T12:00:00Z`)
  const servicesUsed = numericObject(body.services_used)
  const cancelledAtMs = status === 'cancelled' ? now : null
  if (subscriptionId) {
    const result = await bindings.DB!.prepare(`
      UPDATE client_subscriptions
      SET plan_id=?4,client_id=?5,pet_id=COALESCE(?6,pet_id),status=?7,started_at_ms=?8,next_billing_date=?9,
          first_appointment_at_ms=COALESCE(?10,first_appointment_at_ms),cancelled_at_ms=?11,updated_at_ms=?12
      WHERE tenant_id=?1 AND module_id=?2 AND id=?3
    `).bind(tenantId, moduleId, id, planId, clientId, petId, status, startedAtMs, nextBillingDate, firstAppointmentAtMs, cancelledAtMs, now).run()
    if (!result.meta.changes) return json({ code: 'SUBSCRIPTION_NOT_FOUND' }, 404)
  } else {
    await bindings.DB!.prepare(`
      INSERT INTO client_subscriptions(
        tenant_id,module_id,id,plan_id,client_id,pet_id,status,started_at_ms,next_billing_date,
        services_used_json,first_appointment_at_ms,cancelled_at_ms,created_at_ms,updated_at_ms,benefit_ledger_base_used_json
      ) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?13,?10)
    `).bind(tenantId, moduleId, id, planId, clientId, petId, status, startedAtMs, nextBillingDate, JSON.stringify(servicesUsed), firstAppointmentAtMs, cancelledAtMs, now).run()
  }
  const row = await bindings.DB!.prepare(`SELECT * FROM client_subscriptions WHERE tenant_id=?1 AND module_id=?2 AND id=?3 LIMIT 1`)
    .bind(tenantId, moduleId, id).first()
  return json({ subscription: subscriptionPayload(row) })
}

async function updateUsage(request: Request, bindings: Bindings, subscriptionId: string): Promise<Response> {
  const resolved = await resolveScope(request, bindings)
  if (resolved.error) return resolved.error
  const body = await bodyObject(request)
  if (!body) return json({ code: 'INVALID_JSON' }, 400)
  const requestedTotals = numericObject(body.services_used)
  const scope = resolved.scope!

  const subscription = await bindings.DB!.prepare(`
    SELECT subscription.id,subscription.status,subscription.benefit_ledger_base_used_json,
           plan.services_json
    FROM client_subscriptions subscription
    JOIN subscription_plans plan
      ON plan.tenant_id=subscription.tenant_id AND plan.module_id=subscription.module_id AND plan.id=subscription.plan_id
    WHERE subscription.tenant_id=?1 AND subscription.module_id=?2 AND subscription.id=?3
    LIMIT 1
  `).bind(scope.tenantId, scope.moduleId, subscriptionId).first<{
    id: string; status: string; benefit_ledger_base_used_json: string; services_json: string
  }>()
  if (!subscription || !['active', 'paused'].includes(subscription.status)) {
    return json({ code: 'SUBSCRIPTION_NOT_EDITABLE' }, 409)
  }

  const planServices = parseArray(subscription.services_json)
  const limits = new Map<string, number>()
  for (const service of planServices) {
    const key = planUsageKey(service)
    if (key) limits.set(key, planUsageLimit(service))
  }
  const unknownKeys = Object.keys(requestedTotals).filter((key) => !limits.has(key))
  if (unknownKeys.length) return json({ code: 'UNKNOWN_PACKAGE_BENEFIT', keys: unknownKeys }, 400)

  const allocation = await allocationUsage(bindings, scope, [subscriptionId])
  const counts = allocation.get(subscriptionId) || { reserved: {}, consumed: {} }
  const currentBase = numericObject(subscription.benefit_ledger_base_used_json)
  const nextBase: UsageMap = { ...currentBase }

  for (const [key, limit] of limits) {
    const consumed = integer(counts.consumed[key])
    const reserved = integer(counts.reserved[key])
    const currentTotal = integer(currentBase[key]) + consumed
    const requestedTotal = Object.prototype.hasOwnProperty.call(requestedTotals, key)
      ? integer(requestedTotals[key])
      : currentTotal
    if (requestedTotal < consumed) {
      return json({
        code: 'PACKAGE_USAGE_BELOW_CONSUMED',
        message: `O consumo de ${key} não pode ficar abaixo de ${consumed}, pois existem atendimentos concluídos vinculados ao pacote.`,
        benefit_key: key,
        consumed,
        requested: requestedTotal,
      }, 409)
    }
    if (requestedTotal + reserved > limit) {
      return json({
        code: 'PACKAGE_USAGE_RESERVED_CONFLICT',
        message: `${reserved} unidade(s) de ${key} estão reservadas em agendamento aberto. O máximo utilizado agora é ${Math.max(0, limit - reserved)}.`,
        benefit_key: key,
        limit,
        reserved,
        consumed,
        requested: requestedTotal,
      }, 409)
    }
    nextBase[key] = requestedTotal - consumed
  }

  try {
    const result = await bindings.DB!.prepare(`
      UPDATE client_subscriptions
      SET benefit_ledger_base_used_json=?4,updated_at_ms=?5
      WHERE tenant_id=?1 AND module_id=?2 AND id=?3 AND status IN ('active','paused')
    `).bind(scope.tenantId, scope.moduleId, subscriptionId, JSON.stringify(nextBase), Date.now()).run()
    if (!result.meta.changes) return json({ code: 'SUBSCRIPTION_NOT_EDITABLE' }, 409)
  } catch (error) {
    if (String(error).includes('PACKAGE_USAGE_RESERVED_CONFLICT')) {
      return json({ code: 'PACKAGE_USAGE_RESERVED_CONFLICT' }, 409)
    }
    throw error
  }

  const row = await bindings.DB!.prepare(`SELECT * FROM client_subscriptions WHERE tenant_id=?1 AND module_id=?2 AND id=?3 LIMIT 1`)
    .bind(scope.tenantId, scope.moduleId, subscriptionId).first()
  const refreshed = await allocationUsage(bindings, scope, [subscriptionId])
  const refreshedCounts = refreshed.get(subscriptionId) || { reserved: {}, consumed: {} }
  return json({ subscription: subscriptionPayload(row, {
    base: numericObject((row as any)?.benefit_ledger_base_used_json),
    reserved: refreshedCounts.reserved,
    consumed: refreshedCounts.consumed,
  }) })
}

async function cancelSubscription(request: Request, bindings: Bindings, subscriptionId: string): Promise<Response> {
  const resolved = await resolveScope(request, bindings)
  if (resolved.error) return resolved.error
  const { tenantId, moduleId } = resolved.scope!
  const now = Date.now()
  const current = await bindings.DB!.prepare(`
    SELECT status FROM client_subscriptions WHERE tenant_id=?1 AND module_id=?2 AND id=?3
  `).bind(tenantId, moduleId, subscriptionId).first<{ status: string }>()
  if (!current) return json({ code: 'SUBSCRIPTION_NOT_FOUND' }, 404)
  const results = await bindings.DB!.batch([
    bindings.DB!.prepare(`
      UPDATE client_subscriptions SET status='cancelled',cancelled_at_ms=COALESCE(cancelled_at_ms,?4),updated_at_ms=?4
      WHERE tenant_id=?1 AND module_id=?2 AND id=?3
        AND NOT EXISTS (SELECT 1 FROM appointments WHERE tenant_id=?1 AND module_id=?2
          AND subscription_id=?3 AND status='in_progress')
    `).bind(tenantId, moduleId, subscriptionId, now),
    bindings.DB!.prepare(`
      UPDATE appointments SET status='cancelled',updated_at_ms=?4,version=version+1
      WHERE tenant_id=?1 AND module_id=?2 AND subscription_id=?3
        AND status IN ('available','scheduled','confirmed','blocked')
        AND EXISTS (SELECT 1 FROM client_subscriptions WHERE tenant_id=?1 AND module_id=?2
          AND id=?3 AND status='cancelled')
        AND NOT EXISTS (SELECT 1 FROM appointments WHERE tenant_id=?1 AND module_id=?2
          AND subscription_id=?3 AND status='in_progress')
    `).bind(tenantId, moduleId, subscriptionId, now),
  ])
  if (!results[0].meta.changes) return json({
    code: 'SUBSCRIPTION_HAS_IN_PROGRESS_APPOINTMENTS',
    message: 'Conclua ou cancele o atendimento em andamento antes de cancelar o pacote.',
  }, 409)
  // The appointment lifecycle trigger releases reserved allocations atomically.
  // Completed appointments, consumed allocations, payments and manual adjustments stay untouched.
  const row = await bindings.DB!.prepare(`SELECT * FROM client_subscriptions WHERE tenant_id=?1 AND module_id=?2 AND id=?3 LIMIT 1`)
    .bind(tenantId, moduleId, subscriptionId).first()
  return json({ subscription: subscriptionPayload(row) })
}

async function listSubscriptionBenefitLedger(request: Request, bindings: Bindings, subscriptionId: string): Promise<Response> {
  const resolved = await resolveScope(request, bindings)
  if (resolved.error) return resolved.error
  const scope = resolved.scope!
  const subscription = await bindings.DB!.prepare(`
    SELECT subscription.id,subscription.benefit_ledger_base_used_json,plan.services_json
    FROM client_subscriptions subscription
    JOIN subscription_plans plan
      ON plan.tenant_id=subscription.tenant_id AND plan.module_id=subscription.module_id AND plan.id=subscription.plan_id
    WHERE subscription.tenant_id=?1 AND subscription.module_id=?2 AND subscription.id=?3
    LIMIT 1
  `).bind(scope.tenantId, scope.moduleId, subscriptionId).first<{
    id: string; benefit_ledger_base_used_json: string; services_json: string
  }>()
  if (!subscription) return json({ code: 'SUBSCRIPTION_NOT_FOUND' }, 404)

  const allocations = await bindings.DB!.prepare(`
    SELECT allocation.id,allocation.benefit_key,allocation.service_code,allocation.state,
      allocation.appointment_id,allocation.reserved_at_ms,allocation.consumed_at_ms,
      allocation.released_at_ms,allocation.updated_at_ms,
      appointment.status AS appointment_status,appointment.scheduled_at_ms,
      service.service_name
    FROM subscription_benefit_allocations allocation
    LEFT JOIN appointments appointment
      ON appointment.tenant_id=allocation.tenant_id
      AND appointment.module_id=allocation.module_id
      AND appointment.id=allocation.appointment_id
    LEFT JOIN appointment_services service
      ON service.tenant_id=allocation.tenant_id
      AND service.module_id=allocation.module_id
      AND service.appointment_id=allocation.appointment_id
      AND service.position=allocation.appointment_service_position
    WHERE allocation.tenant_id=?1 AND allocation.module_id=?2 AND allocation.subscription_id=?3
    ORDER BY COALESCE(allocation.consumed_at_ms,allocation.released_at_ms,allocation.reserved_at_ms,allocation.updated_at_ms) DESC,
      allocation.id DESC
  `).bind(scope.tenantId, scope.moduleId, subscriptionId).all<any>()

  return json({
    benefits: projectBenefitLedger({
      services: parseArray(subscription.services_json),
      baseUsage: numericObject(subscription.benefit_ledger_base_used_json),
      allocations: allocations.results,
    }),
  })
}

async function listSubscriptionAppointments(request: Request, bindings: Bindings, subscriptionId: string): Promise<Response> {
  const resolved = await resolveScope(request, bindings)
  if (resolved.error) return resolved.error
  const scope = resolved.scope!
  const rows = await bindings.DB!.prepare(`
    SELECT a.id,a.scheduled_at_ms,a.status,a.service_group,a.source,a.notes,
      COALESCE((SELECT json_group_array(json_object(
        'code',s.service_code,
        'service_id',s.service_id,
        'name',s.service_name,
        'group_type',s.service_group,
        'unit_price',s.unit_price_cents/100.0,
        'duration_min',s.duration_min,
        'benefit_used',s.benefit_used=1
      )) FROM appointment_services s
        WHERE s.tenant_id=a.tenant_id AND s.module_id=a.module_id AND s.appointment_id=a.id),'[]') AS service_items_json
    FROM appointments a
    WHERE a.tenant_id=?1 AND a.module_id=?2 AND a.subscription_id=?3
    ORDER BY a.scheduled_at_ms,a.id
    LIMIT 64
  `).bind(scope.tenantId, scope.moduleId, subscriptionId).all<any>()
  return json({
    appointments: rows.results.map((row) => ({
      id: row.id,
      scheduled_at: new Date(Number(row.scheduled_at_ms)).toISOString(),
      status: row.status,
      service_type: row.service_group,
      service_items: parseArray(row.service_items_json),
      notes: row.notes || '',
      source: row.source || 'package_activation',
    })),
  })
}

export async function handlePetshopPlansApiRequest(request: Request, bindings: Bindings, getSessionForRead = getBetterAuthSession): Promise<Response | null> {
  const { pathname } = new URL(request.url)
  if (pathname === '/api/petshop/plans') {
    if (request.method === 'GET') return listPlans(request, bindings, getSessionForRead)
    if (request.method === 'POST') return savePlan(request, bindings, null)
    return json({ code: 'METHOD_NOT_ALLOWED' }, 405, { allow: 'GET, POST' })
  }
  const planMatch = /^\/api\/petshop\/plans\/([^/]+)$/.exec(pathname)
  if (planMatch) {
    const id = decodeURIComponent(planMatch[1])
    if (!ID.test(id)) return json({ code: 'INVALID_PLAN_ID' }, 400)
    if (request.method === 'PATCH') return savePlan(request, bindings, id)
    return json({ code: 'METHOD_NOT_ALLOWED' }, 405, { allow: 'PATCH' })
  }

  if (pathname === '/api/petshop/subscriptions') {
    if (request.method === 'GET') return listSubscriptions(request, bindings, getSessionForRead)
    if (request.method === 'POST') return saveSubscription(request, bindings, null)
    return json({ code: 'METHOD_NOT_ALLOWED' }, 405, { allow: 'GET, POST' })
  }
  const benefitsMatch = /^\/api\/petshop\/subscriptions\/([^/]+)\/benefits$/.exec(pathname)
  if (benefitsMatch) {
    const id = decodeURIComponent(benefitsMatch[1])
    if (!ID.test(id)) return json({ code: 'INVALID_SUBSCRIPTION_ID' }, 400)
    if (request.method === 'GET') return listSubscriptionBenefitLedger(request, bindings, id)
    return json({ code: 'METHOD_NOT_ALLOWED' }, 405, { allow: 'GET' })
  }
  const appointmentsMatch = /^\/api\/petshop\/subscriptions\/([^/]+)\/appointments$/.exec(pathname)
  if (appointmentsMatch) {
    const id = decodeURIComponent(appointmentsMatch[1])
    if (!ID.test(id)) return json({ code: 'INVALID_SUBSCRIPTION_ID' }, 400)
    if (request.method === 'GET') return listSubscriptionAppointments(request, bindings, id)
    return json({ code: 'METHOD_NOT_ALLOWED' }, 405, { allow: 'GET' })
  }
  const usageMatch = /^\/api\/petshop\/subscriptions\/([^/]+)\/usage$/.exec(pathname)
  if (usageMatch) {
    const id = decodeURIComponent(usageMatch[1])
    if (!ID.test(id)) return json({ code: 'INVALID_SUBSCRIPTION_ID' }, 400)
    if (request.method === 'PATCH') return updateUsage(request, bindings, id)
    return json({ code: 'METHOD_NOT_ALLOWED' }, 405, { allow: 'PATCH' })
  }
  const cancelMatch = /^\/api\/petshop\/subscriptions\/([^/]+)\/cancel$/.exec(pathname)
  if (cancelMatch) {
    const id = decodeURIComponent(cancelMatch[1])
    if (!ID.test(id)) return json({ code: 'INVALID_SUBSCRIPTION_ID' }, 400)
    if (request.method === 'POST') return cancelSubscription(request, bindings, id)
    return json({ code: 'METHOD_NOT_ALLOWED' }, 405, { allow: 'POST' })
  }
  const subscriptionMatch = /^\/api\/petshop\/subscriptions\/([^/]+)$/.exec(pathname)
  if (subscriptionMatch) {
    const id = decodeURIComponent(subscriptionMatch[1])
    if (!ID.test(id)) return json({ code: 'INVALID_SUBSCRIPTION_ID' }, 400)
    if (request.method === 'PATCH') return saveSubscription(request, bindings, id)
    return json({ code: 'METHOD_NOT_ALLOWED' }, 405, { allow: 'PATCH' })
  }
  return null
}
