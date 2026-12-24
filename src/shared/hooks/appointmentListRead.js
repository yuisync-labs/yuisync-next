// Mirrors the operational endpoint (staff may be any of its three references;
// service filter matches any booked service, not merely the first one).
const aliases = {
  agendado:'scheduled', confirmado:'confirmed', em_andamento:'in_progress',
  concluido:'completed', cancelado:'cancelled', bloqueado:'blocked', disponivel:'available',
}
function matches(row, filter) {
  if (!filter) return true
  const when = Date.parse(row.scheduled_at)
  if ((filter.start || filter.end) && !Number.isFinite(when)) return false
  if ((filter.start && when < Date.parse(filter.start)) || (filter.end && when > Date.parse(filter.end))) return false
  if (filter.status && (aliases[row.status] || row.status) !== (aliases[filter.status] || filter.status)) return false
  if (filter.employee_id && ![row.employee_id, row.groomer_id, row.responsible_staff_key].includes(filter.employee_id)) return false
  return !filter.service_type || (row.service_items || []).some(item => item.code === filter.service_type)
}

export function olderThan(left, right) {
  return Date.parse(left?.updated_at) < Date.parse(right?.updated_at)
}

export function applyListChange(rows, change, filters) {
  const appointment = change.appointment
  const id = String(appointment?.id ?? change.id)
  const index = rows.findIndex(row => String(row.id) === id)
  if (appointment && index >= 0 && olderThan(appointment, rows[index])) return rows
  if (change.type === 'remove' || !matches(appointment, filters)) {
    return index < 0 ? rows : rows.filter(row => String(row.id) !== id)
  }
  const next = rows.slice()
  if (index < 0) next.push(appointment)
  else next[index] = appointment
  // Same tie-break as SQL. The operational list is capped at 500 rows.
  next.sort((a, b) => Date.parse(a.scheduled_at) - Date.parse(b.scheduled_at) || (String(a.id) < String(b.id) ? -1 : String(a.id) > String(b.id) ? 1 : 0))
  return next.length > 500 ? next.slice(0, 500) : next
}
