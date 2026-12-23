// Inline at the write, so a reassignment between resolver and transaction cannot
// grant another pet's credit. NULL pet bindings are the existing tutor-wide legacy scope.
export function eligibleSubscriptionIdSql(tenant: string, module: string, appointment: string, subscription: string) {
  return `(SELECT cs.id FROM appointments a
    JOIN client_subscriptions cs ON cs.tenant_id=a.tenant_id AND cs.module_id=a.module_id
      AND cs.id=${subscription} AND cs.client_id=a.client_id AND (cs.pet_id IS NULL OR cs.pet_id=a.pet_id)
    WHERE a.tenant_id=${tenant} AND a.module_id=${module} AND a.id=${appointment} AND cs.status='active')`
}

// Historical payments are immutable. For an unpaid appointment, inconsistent
// links need staff review; do not convert a sibling's benefit into cash or credit.
export const inconsistentAppointmentPackageScope = `(
  (appointments.subscription_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM client_subscriptions cs WHERE cs.tenant_id=appointments.tenant_id
      AND cs.module_id=appointments.module_id AND cs.id=appointments.subscription_id
      AND cs.client_id=appointments.client_id AND (cs.pet_id IS NULL OR cs.pet_id=appointments.pet_id)))
  OR EXISTS (SELECT 1 FROM subscription_benefit_allocations b
    WHERE b.tenant_id=appointments.tenant_id AND b.module_id=appointments.module_id
      AND b.appointment_id=appointments.id AND b.state IN ('reserved','consumed')
      AND NOT EXISTS (SELECT 1 FROM client_subscriptions cs WHERE cs.tenant_id=b.tenant_id
        AND cs.module_id=b.module_id AND cs.id=b.subscription_id
        AND cs.client_id=appointments.client_id AND (cs.pet_id IS NULL OR cs.pet_id=appointments.pet_id))))`

export async function validateRequestedPackageScope(
  db: D1Database, scope: {tenantId: string; moduleId: string}, clientId: string, petId: string,
  raw: {subscription_id?: unknown; billing_intent_subscription_id?: unknown; billing_intent?: {allocations?: {subscription_id?: unknown}[]}},
) {
  const allocations = Array.isArray(raw.billing_intent?.allocations) ? raw.billing_intent.allocations : []
  const ids = [...new Set([raw.subscription_id, raw.billing_intent_subscription_id, ...allocations.map(x=>x?.subscription_id)]
    .filter((id): id is string => typeof id === 'string' && !!id.trim()).map(id=>id.trim()))]
  if (!ids.length) return
  const count = await db.prepare(`SELECT COUNT(*) AS n FROM client_subscriptions cs
    WHERE cs.tenant_id=?1 AND cs.module_id=?2 AND cs.client_id=?3
      AND (cs.pet_id IS NULL OR cs.pet_id=?4) AND cs.id IN (SELECT value FROM json_each(?5))`)
    .bind(scope.tenantId,scope.moduleId,clientId,petId,JSON.stringify(ids)).first<number>('n')
  if (count !== ids.length) throw new Error('PACKAGE_PET_MISMATCH')
}
