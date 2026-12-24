// Repair only this appointment's invalid reservations, including transport owned by a different pet.
// The existing D1 triggers keep capacity and usage projection authoritative.
type Scope = { tenantId: string; moduleId: string; appointmentId: string }

export function repairPackageReservations(db: D1Database, s: Scope, subscriptionId: string, now: number, complete: boolean) {
  const scoped = [s.tenantId,s.moduleId,s.appointmentId,now] as const
  const repaired = `EXISTS (SELECT 1 FROM subscription_benefit_allocations x
    WHERE x.tenant_id=?1 AND x.module_id=?2 AND x.appointment_id=?3
      AND x.state='released' AND x.released_at_ms=?4)
    AND EXISTS (SELECT 1 FROM appointments a WHERE a.tenant_id=?1 AND a.module_id=?2 AND a.id=?3 AND a.subscription_benefit_status='reserved')`
  const remaining = `FROM subscription_benefit_allocations b
    JOIN client_subscriptions cs ON cs.tenant_id=b.tenant_id AND cs.module_id=b.module_id AND cs.id=b.subscription_id
    JOIN subscription_plans sp ON sp.tenant_id=cs.tenant_id AND sp.module_id=cs.module_id AND sp.id=cs.plan_id
    WHERE b.tenant_id=?1 AND b.module_id=?2 AND b.appointment_id=?3 AND b.state='reserved'`
  const primary = `${remaining} ORDER BY b.appointment_service_position DESC,b.id LIMIT 1`
  return [
    db.prepare(`UPDATE subscription_benefit_allocations AS b
      SET state='released',released_at_ms=?4,updated_at_ms=?4,version=version+1
      WHERE b.tenant_id=?1 AND b.module_id=?2 AND b.appointment_id=?3 AND b.state='reserved'
        AND EXISTS (SELECT 1 FROM appointments a WHERE a.tenant_id=?1 AND a.module_id=?2 AND a.id=?3 AND a.subscription_benefit_status='reserved')
        AND (NOT EXISTS (SELECT 1 FROM appointments owner JOIN client_subscriptions pkg
              ON pkg.tenant_id=owner.tenant_id AND pkg.module_id=owner.module_id AND pkg.id=b.subscription_id
                AND pkg.client_id=owner.client_id AND (pkg.pet_id IS NULL OR pkg.pet_id=owner.pet_id)
              WHERE owner.tenant_id=?1 AND owner.module_id=?2 AND owner.id=?3)
          OR (b.benefit_kind='service' AND NOT EXISTS (
          SELECT 1 FROM appointment_services s
          WHERE s.tenant_id=b.tenant_id AND s.module_id=b.module_id AND s.appointment_id=b.appointment_id
            AND s.position=b.appointment_service_position AND s.service_code=b.service_code
        )))`).bind(...scoped),
    db.prepare(`WITH plan_items AS (
      SELECT cs.id AS subscription_id,cs.benefit_ledger_base_used_json AS used,j.value AS item,
        COALESCE(json_extract(j.value,'$.service_type'),json_extract(j.value,'$.service_code'),json_extract(j.value,'$.code')) AS benefit_key,
        COALESCE(json_extract(j.value,'$.service_code'),json_extract(j.value,'$.code'),json_extract(j.value,'$.service_type')) AS service_code,
        CAST(COALESCE(json_extract(j.value,'$.qty_per_cycle'),json_extract(j.value,'$.quantity'),json_extract(j.value,'$.qty'),0) AS INTEGER) AS quota
      FROM appointments a JOIN client_subscriptions cs ON cs.tenant_id=a.tenant_id AND cs.module_id=a.module_id
        AND cs.id=?5 AND cs.client_id=a.client_id AND cs.pet_id=a.pet_id AND cs.status='active'
      JOIN subscription_plans sp ON sp.tenant_id=cs.tenant_id AND sp.module_id=cs.module_id AND sp.id=cs.plan_id AND sp.status='active'
      JOIN json_each(sp.services_json) j
      WHERE a.tenant_id=?1 AND a.module_id=?2 AND a.id=?3 AND ${repaired}
    ), candidates AS (
      SELECT p.*,s.position,COALESCE(s.catalog_price_cents,s.unit_price_cents) AS price,'service' AS kind
      FROM plan_items p JOIN appointment_services s ON s.tenant_id=?1 AND s.module_id=?2 AND s.appointment_id=?3 AND s.service_code=p.service_code
      WHERE p.benefit_key<>'motodog' AND COALESCE(json_extract(p.item,'$.service_kind'),'catalog')<>'transport'
      UNION ALL
      SELECT p.*,-1,t.fee_cents,'transport'
      FROM plan_items p JOIN appointment_transport t ON t.tenant_id=?1 AND t.module_id=?2 AND t.appointment_id=?3 AND t.fee_cents>0
      JOIN transport_options o ON o.tenant_id=t.tenant_id AND o.module_id=t.module_id AND o.id=t.option_id AND o.status='active'
      WHERE p.benefit_key='motodog' AND t.option_id=COALESCE(json_extract(p.item,'$.transport_mode'),'buscar_e_levar')
    ), eligible AS (
      SELECT c.*,row_number() OVER (PARTITION BY c.kind,c.position ORDER BY c.quota DESC,c.benefit_key) AS rn
      FROM candidates c
      WHERE COALESCE((SELECT CAST(u.value AS INTEGER) FROM json_each(c.used) u WHERE u.key=c.benefit_key),0)
        + (SELECT COUNT(*) FROM subscription_benefit_allocations b
           WHERE b.tenant_id=?1 AND b.module_id=?2 AND b.subscription_id=c.subscription_id
             AND b.benefit_key=c.benefit_key AND b.state IN ('reserved','consumed')) < c.quota
        AND NOT EXISTS (SELECT 1 FROM subscription_benefit_allocations v
          WHERE v.tenant_id=?1 AND v.module_id=?2 AND v.appointment_id=?3 AND v.benefit_kind=c.kind
            AND v.appointment_service_position=c.position AND v.state IN ('reserved','consumed'))
    )
    INSERT INTO subscription_benefit_allocations(tenant_id,module_id,id,subscription_id,appointment_id,appointment_service_position,
      benefit_kind,benefit_key,service_code,state,operation_key,catalog_price_cents,version,reserved_at_ms,created_at_ms,updated_at_ms)
    SELECT ?1,?2,lower(hex(randomblob(16))),e.subscription_id,?3,e.position,e.kind,e.benefit_key,e.service_code,'reserved',
      'appointment-package-repair:'||?3||':'||e.kind||':'||e.position||':'||?4,e.price,1,?4,?4,?4
    FROM eligible e WHERE e.rn=1`).bind(...scoped,subscriptionId),
    db.prepare(`UPDATE appointment_services AS s SET benefit_used=CASE WHEN EXISTS (
      SELECT 1 FROM subscription_benefit_allocations b WHERE b.tenant_id=?1 AND b.module_id=?2 AND b.appointment_id=?3
        AND b.benefit_kind='service' AND b.state IN ('reserved','consumed') AND b.appointment_service_position=s.position
        AND b.service_code=s.service_code) THEN 1 ELSE 0 END
      WHERE s.tenant_id=?1 AND s.module_id=?2 AND s.appointment_id=?3 AND ${repaired}`).bind(...scoped),
    db.prepare(`UPDATE appointments SET
      subscription_id=(SELECT b.subscription_id ${primary}),
      subscription_benefit_used=CASE WHEN EXISTS(SELECT 1 ${remaining}) THEN 1 ELSE 0 END,
      subscription_benefit_status=CASE WHEN EXISTS(SELECT 1 ${remaining}) THEN ?5 ELSE 'released' END,
      subscription_benefits_json=COALESCE((SELECT json_group_array(json_patch(
        COALESCE((SELECT old.value FROM json_each(appointments.subscription_benefits_json) old
          WHERE json_extract(old.value,'$.kind')=b.benefit_kind
            AND COALESCE(json_extract(old.value,'$.key'),json_extract(old.value,'$.benefit_key'),json_extract(old.value,'$.service_code'))=b.benefit_key
            AND COALESCE(json_extract(old.value,'$.subscription_id'),b.subscription_id)=b.subscription_id LIMIT 1),'{}'),
        json_object('kind',b.benefit_kind,'key',b.benefit_key,'service_code',b.service_code,'subscription_id',b.subscription_id,
        'catalog_price',b.catalog_price_cents/100.0,'status',?5))) ${remaining}),'[]'),
      subscription_label=(SELECT sp.name ${primary}),
      subscription_discount_cents=COALESCE((SELECT SUM(b.catalog_price_cents) ${remaining}),0),
      billing_intent_type=CASE WHEN EXISTS(SELECT 1 ${remaining}) THEN 'subscription' ELSE 'standalone' END,
      billing_intent_subscription_id=(SELECT b.subscription_id ${primary})
      WHERE tenant_id=?1 AND module_id=?2 AND id=?3 AND ${repaired}`)
      .bind(...scoped,complete?'consumed':'reserved'),
  ]
}
