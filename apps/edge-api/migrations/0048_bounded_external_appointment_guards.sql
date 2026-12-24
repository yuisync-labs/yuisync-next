-- Max appointment duration is 1,440 minutes (schema CHECK, migration 0009).
-- A booking starting more than a day before the candidate cannot overlap.
-- Preserve the exact half-open test and capacity protection; limit the indexed
-- owner lookup in both external-write triggers to the possible time window.
DROP TRIGGER appointment_schedule_external_insert_guard;
DROP TRIGGER appointment_schedule_external_update_guard;

-- Other native writers cannot bypass a reservation created by a guarded command.
CREATE TRIGGER appointment_schedule_external_insert_guard BEFORE INSERT ON appointments
WHEN NEW.status IN ('scheduled','confirmed','in_progress','blocked') AND NOT EXISTS(
 SELECT 1 FROM appointment_schedule_guards WHERE tenant_id=NEW.tenant_id AND module_id=NEW.module_id AND appointment_id=NEW.id)
BEGIN
 SELECT CASE WHEN EXISTS(SELECT 1 FROM appointment_schedule_guards g JOIN appointments owner
  ON owner.tenant_id=g.tenant_id AND owner.module_id=g.module_id AND owner.id=g.appointment_id
  WHERE owner.tenant_id=NEW.tenant_id AND owner.module_id=NEW.module_id AND owner.status IN ('scheduled','confirmed','in_progress','blocked')
   AND owner.scheduled_at_ms>=NEW.scheduled_at_ms-86400000
   AND owner.scheduled_at_ms<NEW.scheduled_at_ms+NEW.duration_min*60000 AND owner.scheduled_at_ms+owner.duration_min*60000>NEW.scheduled_at_ms
   AND (SELECT COUNT(*) FROM appointments a WHERE a.tenant_id=NEW.tenant_id AND a.module_id=NEW.module_id AND a.status IN ('scheduled','confirmed','in_progress','blocked')
    AND a.scheduled_at_ms>=NEW.scheduled_at_ms-86400000 AND a.scheduled_at_ms<NEW.scheduled_at_ms+NEW.duration_min*60000 AND a.scheduled_at_ms+a.duration_min*60000>NEW.scheduled_at_ms)>=g.capacity
 ) THEN RAISE(ABORT,'SCHEDULE_CAPACITY_EXCEEDED') END;
END;

CREATE TRIGGER appointment_schedule_external_update_guard BEFORE UPDATE OF scheduled_at_ms,duration_min,status ON appointments
WHEN NEW.status IN ('scheduled','confirmed','in_progress','blocked') AND NOT EXISTS(
 SELECT 1 FROM appointment_schedule_guards WHERE tenant_id=NEW.tenant_id AND module_id=NEW.module_id AND appointment_id=NEW.id)
BEGIN
 SELECT CASE WHEN EXISTS(SELECT 1 FROM appointment_schedule_guards g JOIN appointments owner
  ON owner.tenant_id=g.tenant_id AND owner.module_id=g.module_id AND owner.id=g.appointment_id
  WHERE owner.tenant_id=NEW.tenant_id AND owner.module_id=NEW.module_id AND owner.id<>NEW.id AND owner.status IN ('scheduled','confirmed','in_progress','blocked')
   AND owner.scheduled_at_ms>=NEW.scheduled_at_ms-86400000
   AND owner.scheduled_at_ms<NEW.scheduled_at_ms+NEW.duration_min*60000 AND owner.scheduled_at_ms+owner.duration_min*60000>NEW.scheduled_at_ms
   AND (SELECT COUNT(*) FROM appointments a WHERE a.tenant_id=NEW.tenant_id AND a.module_id=NEW.module_id AND a.id<>NEW.id AND a.status IN ('scheduled','confirmed','in_progress','blocked')
    AND a.scheduled_at_ms>=NEW.scheduled_at_ms-86400000 AND a.scheduled_at_ms<NEW.scheduled_at_ms+NEW.duration_min*60000 AND a.scheduled_at_ms+a.duration_min*60000>NEW.scheduled_at_ms)>=g.capacity
 ) THEN RAISE(ABORT,'SCHEDULE_CAPACITY_EXCEEDED') END;
END;
