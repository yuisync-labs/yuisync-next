import { nativeRequest } from './planNativeRequest'

export function loadSubscriptionsCommand({ tenantId, moduleId = 'petshop', cycleDates = false, agendaPetId }) {
  const query = new URLSearchParams()
  if (cycleDates) query.set('cycle_dates', '1')
  if (agendaPetId !== undefined) query.set('agenda_pet_id', agendaPetId)
  return nativeRequest(`/petshop/subscriptions${query.size ? `?${query}` : ''}`, { tenantId, moduleId, method: 'GET' })
    .then((result) => result.subscriptions || [])
}
