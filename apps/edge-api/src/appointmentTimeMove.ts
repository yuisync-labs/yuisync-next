type Scope = { tenantId: string; moduleId: string }
type Fields = Record<string, unknown>
const fields = new Set(['expected_move_version','scheduled_at','responsible_staff_key','responsible_staff_name','source'])
const active = new Set(['available','scheduled','confirmed','in_progress','blocked'])
const shortText = (v: unknown) => typeof v === 'string' && !!v.trim() && v.length <= 160
const instant = (v: unknown) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(v) && Number.isFinite(Date.parse(v)) && new Date(v).toISOString()===v
type Current = { scheduled_at_ms:number; responsible_staff_key:string|null; responsible_staff_name:string|null; version:number; status:string }

// A drag never recalculates a price or changes a reservation. A legacy reservation
// that doesn't match its service must be reviewed by the existing commercial command,
// not silently accepted as part of a scheduling command.
const stalePackage = `(
 (a.subscription_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM client_subscriptions cs
    WHERE cs.tenant_id=a.tenant_id AND cs.module_id=a.module_id AND cs.id=a.subscription_id
      AND cs.client_id=a.client_id AND (cs.pet_id IS NULL OR cs.pet_id=a.pet_id)))
 OR (a.billing_intent_subscription_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM client_subscriptions cs
    WHERE cs.tenant_id=a.tenant_id AND cs.module_id=a.module_id AND cs.id=a.billing_intent_subscription_id
      AND cs.client_id=a.client_id AND (cs.pet_id IS NULL OR cs.pet_id=a.pet_id)))
 OR (a.subscription_benefit_status='reserved' AND a.subscription_id IS NOT NULL AND EXISTS (
   SELECT 1 FROM json_each(a.subscription_benefits_json) b
   WHERE json_extract(b.value,'$.kind')='service' AND COALESCE(json_extract(b.value,'$.status'),'reserved')='reserved'
     AND NOT EXISTS (SELECT 1 FROM appointment_services s
       WHERE s.tenant_id=a.tenant_id AND s.module_id=a.module_id AND s.appointment_id=a.id
         AND s.service_code=COALESCE(NULLIF(json_extract(b.value,'$.service_code'),''),NULLIF(json_extract(b.value,'$.key'),''),json_extract(b.value,'$.benefit_key')))))
 OR EXISTS (SELECT 1 FROM subscription_benefit_allocations x
   WHERE x.tenant_id=a.tenant_id AND x.module_id=a.module_id AND x.appointment_id=a.id AND x.state IN ('reserved','consumed')
    AND (x.state='consumed' OR NOT EXISTS(SELECT 1 FROM client_subscriptions cs WHERE cs.tenant_id=x.tenant_id
      AND cs.module_id=x.module_id AND cs.id=x.subscription_id AND cs.client_id=a.client_id AND (cs.pet_id IS NULL OR cs.pet_id=a.pet_id))
      OR (x.benefit_kind='service' AND NOT EXISTS (SELECT 1 FROM appointment_services s
       WHERE s.tenant_id=x.tenant_id AND s.module_id=x.module_id AND s.appointment_id=x.appointment_id
        AND s.position=x.appointment_service_position AND s.service_code=x.service_code))))
)`
// Mapped transport capacity applies also to a native booking with no explicit vehicle reservation.
// Verified reservations additionally retain the DB's TRANSPORT_REPREPARATION_REQUIRED trigger.
const fullTransport = `EXISTS (SELECT 1 FROM appointment_transport t
 JOIN transport_option_resources m ON m.tenant_id=t.tenant_id AND m.module_id=t.module_id AND m.option_id=t.option_id
 JOIN transport_resources r ON r.tenant_id=m.tenant_id AND r.module_id=m.module_id AND r.id=m.resource_id
 WHERE t.tenant_id=a.tenant_id AND t.module_id=a.module_id AND t.appointment_id=a.id AND t.status<>'cancelled'
 AND (r.status<>'active' OR (SELECT COUNT(*) FROM (
   SELECT v.appointment_id, v.starts_at_ms, v.ends_at_ms
   FROM appointment_transport_reservations v JOIN appointments other
    ON other.tenant_id=v.tenant_id AND other.module_id=v.module_id AND other.id=v.appointment_id
   WHERE v.tenant_id=r.tenant_id AND v.module_id=r.module_id AND v.resource_id=r.id
    AND v.appointment_id<>a.id AND other.status IN ('scheduled','confirmed','in_progress','blocked','completed')
    AND v.starts_at_ms<?4+a.duration_min*60000 AND v.ends_at_ms>?4
   UNION
   SELECT other.id, other.scheduled_at_ms, other.scheduled_at_ms+other.duration_min*60000
   FROM appointments other INDEXED BY appointments_scope_schedule_idx
   JOIN appointment_transport y ON y.tenant_id=other.tenant_id AND y.module_id=other.module_id AND y.appointment_id=other.id
   JOIN transport_option_resources z ON z.tenant_id=y.tenant_id AND z.module_id=y.module_id AND z.option_id=y.option_id
   WHERE other.tenant_id=r.tenant_id AND other.module_id=r.module_id AND z.resource_id=r.id AND other.id<>a.id
    AND other.status IN ('scheduled','confirmed','in_progress','blocked','completed') AND y.status<>'cancelled'
    AND other.scheduled_at_ms>=?4-86400000 AND other.scheduled_at_ms<?4+a.duration_min*60000
    AND other.scheduled_at_ms+other.duration_min*60000>?4
 ))>=r.capacity))`

export async function moveAppointmentTime(db:D1Database,scope:Scope,id:string,payload:Fields):Promise<void>{
 const expected=payload.expected_move_version,hasStaff='responsible_staff_key' in payload
 if(scope.moduleId!=='petshop'||!id||Object.keys(payload).some(k=>!fields.has(k))||
   !Number.isSafeInteger(expected)||Number(expected)<1||Number(expected)>=Number.MAX_SAFE_INTEGER||!instant(payload.scheduled_at)||
   (payload.source!==undefined&&payload.source!=='manual')||hasStaff!==('responsible_staff_name' in payload)||
   (hasStaff&&!(payload.responsible_staff_key===null&&payload.responsible_staff_name===null)&&
    !(shortText(payload.responsible_staff_key)&&shortText(payload.responsible_staff_name))))throw new Error('INVALID_MOVE_EDIT')
 const time=Date.parse(payload.scheduled_at as string),key=hasStaff&&payload.responsible_staff_key?String(payload.responsible_staff_key).trim():null,
   name=hasStaff&&payload.responsible_staff_name?String(payload.responsible_staff_name).trim():null
 // Only changed values are written; on replay no UPDATE row or trigger is touched.
 // Version, lifecycle, package consistency & destination capacity all participate
 // in the same statement. Schedule/transport triggers still see scheduled_at_ms.
 const result=await db.prepare(`UPDATE appointments AS a SET scheduled_at_ms=?4,
   responsible_staff_key=CASE WHEN ?5 THEN ?6 ELSE responsible_staff_key END,
   responsible_staff_name=CASE WHEN ?5 THEN ?7 ELSE responsible_staff_name END,
   version=version+1,updated_at_ms=?9
   WHERE a.tenant_id=?1 AND a.module_id=?2 AND a.id=?3 AND a.version=?8 AND a.status IN ('available','scheduled','confirmed','in_progress','blocked')
   AND (a.scheduled_at_ms<>?4 OR (?5 AND (a.responsible_staff_key IS NOT ?6 OR a.responsible_staff_name IS NOT ?7)))
   AND NOT COALESCE(${stalePackage},0) AND (a.scheduled_at_ms=?4 OR NOT ${fullTransport})`).bind(
   scope.tenantId,scope.moduleId,id,time,hasStaff?1:0,key,name,expected,Date.now()).run()
 if(result.meta.changes===1)return
 const row=await db.prepare(`SELECT a.scheduled_at_ms,a.responsible_staff_key,a.responsible_staff_name,a.version,a.status,
   COALESCE(${stalePackage},0) AS package_mismatch, CASE WHEN a.scheduled_at_ms<>?4 THEN ${fullTransport} ELSE 0 END AS transport_full
   FROM appointments a WHERE a.tenant_id=?1 AND a.module_id=?2 AND a.id=?3`).bind(scope.tenantId,scope.moduleId,id,time)
   .first<Current & {package_mismatch:number;transport_full:number}>()
 if(!row)throw new Error('APPOINTMENT_NOT_FOUND')
 if(!active.has(row.status))throw new Error('APPOINTMENT_MOVE_CLOSED')
 if(row.package_mismatch)throw new Error('PACKAGE_RECONCILIATION_REQUIRED')
 if(row.scheduled_at_ms===time&&(!hasStaff||(row.responsible_staff_key===key&&row.responsible_staff_name===name))
   && (row.version===expected||row.version===Number(expected)+1))return
 if(row.version!==expected)throw new Error('APPOINTMENT_MOVE_CONFLICT')
 if(row.transport_full)throw new Error('TRANSPORT_CAPACITY_EXCEEDED')
 throw new Error('APPOINTMENT_MOVE_CONFLICT')
}

export function appointmentMoveError(error:unknown):Response|null {
 const msg=error instanceof Error?error.message:''
 const statuses:Record<string,number>={INVALID_MOVE_EDIT:400,APPOINTMENT_NOT_FOUND:404,APPOINTMENT_MOVE_CONFLICT:409,
  APPOINTMENT_MOVE_CLOSED:409,PACKAGE_RECONCILIATION_REQUIRED:409,SCHEDULE_CAPACITY_EXCEEDED:409,
  SCHEDULE_POLICY_CHANGED:409,TRANSPORT_CAPACITY_EXCEEDED:409,TRANSPORT_REPREPARATION_REQUIRED:409}
 const code=Object.keys(statuses).find(c=>msg===c||msg.match(new RegExp('(?:^|: )'+c+'(?:$|: )')))
 return code?Response.json({code},{status:statuses[code],headers:{'cache-control':'no-store'}}):null
}
