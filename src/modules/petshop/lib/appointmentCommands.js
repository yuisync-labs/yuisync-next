import { isVisualPreviewSession } from '../../../lib/visualPreview'
import { runVisualPreviewQuery, runVisualPreviewRpc } from '../../../lib/visualPreviewData'

const API_BASE = (import.meta.env.VITE_API_URL || '/api').replace(/\/$/, '')

const ERROR_MESSAGES = Object.freeze({
  APPOINTMENT_NOTE_CHANGED: 'O pet ou a observação mudou em outra tela. Feche e abra o agendamento antes de editar novamente.',
  APPOINTMENT_MOVE_CONFLICT: 'Este agendamento mudou em outra tela. Atualize a agenda antes de mover de novo.',
  APPOINTMENT_MOVE_CLOSED: 'Este agendamento já foi concluído ou cancelado e não pode ser movido.',
  SCHEDULE_CAPACITY_EXCEEDED: 'Não há vaga nesse horário. Escolha outro horário.',
  SCHEDULE_POLICY_CHANGED: 'As regras de horário mudaram. Confira a agenda antes de mover.',
  TRANSPORT_REPREPARATION_REQUIRED: 'O transporte está reservado. Reagende o transporte antes de mover o atendimento.',
  TRANSPORT_CAPACITY_EXCEEDED: 'Não há transporte disponível nesse horário.',
  PACKAGE_RECONCILIATION_REQUIRED: 'O pacote precisa ser conferido antes de mover o atendimento.',
  INVALID_RESPONSIBLE_STAFF: 'Selecione um responsável válido.',
  APPOINTMENT_NOT_FOUND: 'Este atendimento não foi encontrado. Atualize a página e tente novamente.',
  APPOINTMENT_NOT_COMPLETED: 'Somente atendimentos concluídos podem entrar no fechamento de comissões.',
  APPOINTMENT_RESPONSIBLE_ALREADY_ASSIGNED: 'Este atendimento já possui responsável.',
  APPOINTMENT_RESPONSIBLE_CONCURRENT_CHANGE: 'O atendimento mudou enquanto você atribuía o responsável. Atualize a página e tente novamente.',
  RESPONSIBLE_ASSIGNMENT_FORBIDDEN: 'Seu acesso não permite alterar o fechamento de comissões.',
  PET_NOT_FOUND: 'O pet selecionado não foi encontrado. Atualize os clientes e tente novamente.',
  SERVICE_WEIGHT_MISMATCH: 'Este serviço não atende à faixa de peso cadastrada para o pet selecionado. Confira o peso no cadastro ou escolha um serviço compatível.',
  SERVICE_SPECIES_MISMATCH: 'Este serviço não atende à espécie do pet selecionado. Escolha um serviço compatível.',
  TRANSPORT_OPTION_NOT_AVAILABLE: 'Este transporte não está disponível. Atualize a agenda e escolha uma opção ativa.',
  APPOINTMENT_REOPEN_REQUIRED: 'Reabra o atendimento antes de alterar os serviços ou o transporte já concluídos.',
  INVALID_DATE_RANGE: 'O período selecionado para a agenda é inválido.',
})

function commandError(payload, status) {
  const code = String(payload?.code || '').trim()
  const error = new Error(ERROR_MESSAGES[code] || payload?.message || code || 'Não foi possível atribuir o responsável.')
  error.code = code
  error.status = status
  error.details = payload
  return error
}

export async function assignAppointmentResponsibleCommand({
  tenantId,
  moduleId = 'petshop',
  appointmentId,
  staffKey,
  staffName,
}) {
  if (isVisualPreviewSession()) throw commandError({ code: 'VISUAL_PREVIEW_READ_ONLY' }, 409)

  const response = await fetch(`${API_BASE}/petshop/appointments/${encodeURIComponent(appointmentId)}/responsible`, {
    method: 'PATCH',
    credentials: 'include',
    headers: {
      'Content-Type': 'application/json',
      'x-tenant-id': tenantId,
      'x-module-id': moduleId,
    },
    body: JSON.stringify({
      responsible_staff_key: staffKey,
      responsible_staff_name: staffName,
    }),
  })
  const payload = await response.json().catch(() => ({}))
  if (!response.ok) throw commandError(payload, response.status)
  return payload.appointment
}

async function appointmentRequest(path, { tenantId, moduleId = 'petshop', method = 'GET', body } = {}) {
  if (isVisualPreviewSession()) {
    const normalizedMethod = method.toUpperCase()
    const url = new URL(path || '', 'https://preview.yuisync.local')
    const appointmentId = url.pathname.replace(/^\//, '')

    if (normalizedMethod === 'GET') {
      const filters = appointmentId
        ? [{ op: 'eq', column: 'id', value: decodeURIComponent(appointmentId) }]
        : [
            ['scheduled_at', 'gte', url.searchParams.get('start')],
            ['scheduled_at', 'lte', url.searchParams.get('end')],
            ['status', 'eq', url.searchParams.get('status')],
            ['service_type', 'eq', url.searchParams.get('service_type')],
            ['employee_id', 'eq', url.searchParams.get('employee_id')],
            ['client_id', 'eq', url.searchParams.get('client_id')],
            ['pet_id', 'eq', url.searchParams.get('pet_id')],
          ].filter(([, , value]) => value).map(([column, op, value]) => ({ column, op, value }))
      if (!appointmentId && url.searchParams.get('valid_only') === '1') {
        filters.push({ op: 'in', column: 'status', value: ['agendado', 'confirmado', 'em_andamento', 'concluido'] })
      }
      const descending = url.searchParams.get('sort') === 'desc'
      const limit = Math.max(1, Math.min(50, Number(url.searchParams.get('limit')) || 500))
      const result = runVisualPreviewQuery({ table: 'appointments', filters, orders: [{ column: 'scheduled_at', ascending: !descending }], limit })
      return appointmentId ? { appointment: result.data?.[0] || null } : { appointments: result.data || [] }
    }

    if (normalizedMethod === 'POST' && !appointmentId) {
      const result = runVisualPreviewRpc({
        name: 'book_petshop_appointment_transaction',
        args: { p_payload: { ...body, tenant_id: tenantId, module_id: moduleId } },
      })
      const created = runVisualPreviewQuery({
        table: 'appointments',
        filters: [{ op: 'eq', column: 'id', value: result.data?.appointment_id }],
      })
      return { appointment: created.data?.[0] || null }
    }

    if (normalizedMethod === 'PATCH' && appointmentId) {
      runVisualPreviewRpc({
        name: 'update_petshop_appointment_transaction',
        args: { p_appointment_id: decodeURIComponent(appointmentId), p_payload: body || {} },
      })
      const updated = runVisualPreviewQuery({
        table: 'appointments',
        filters: [{ op: 'eq', column: 'id', value: decodeURIComponent(appointmentId) }],
      })
      return { appointment: updated.data?.[0] || null }
    }

    if (normalizedMethod === 'DELETE' && appointmentId) {
      runVisualPreviewQuery({
        table: 'appointments',
        action: 'delete',
        filters: [{ op: 'eq', column: 'id', value: decodeURIComponent(appointmentId) }],
      })
      return { deleted: true, id: decodeURIComponent(appointmentId) }
    }

    throw commandError({ code: 'VISUAL_PREVIEW_UNSUPPORTED_OPERATION' }, 409)
  }
  const response = await fetch(`${API_BASE}/petshop/appointments${path}`, {
    method,
    credentials: 'include',
    headers: {
      'Content-Type': 'application/json',
      'x-tenant-id': tenantId,
      'x-module-id': moduleId,
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })
  const payload = await response.json().catch(() => ({}))
  if (!response.ok) throw commandError(payload, response.status)
  return payload
}

export async function listAppointmentsCommand({ tenantId, moduleId = 'petshop', filters = {} }) {
  const params = new URLSearchParams()
  Object.entries(filters).forEach(([key, value]) => {
    if (value !== null && value !== undefined && value !== '') params.set(key, String(value))
  })
  const query = params.size ? `?${params.toString()}` : ''
  const payload = await appointmentRequest(query, { tenantId, moduleId })
  return payload.appointments || []
}

export async function getAppointmentCommand({ tenantId, moduleId = 'petshop', appointmentId }) {
  const payload = await appointmentRequest(`/${encodeURIComponent(appointmentId)}`, { tenantId, moduleId })
  return payload.appointment || null
}

export async function createAppointmentCommand({ tenantId, moduleId = 'petshop', payload }) {
  const result = await appointmentRequest('', { tenantId, moduleId, method: 'POST', body: payload })
  return result.appointment
}

export async function updateAppointmentCommand({ tenantId, moduleId = 'petshop', appointmentId, payload }) {
  const result = await appointmentRequest(`/${encodeURIComponent(appointmentId)}`, { tenantId, moduleId, method: 'PATCH', body: payload })
  return result.appointment
}

export async function removeAppointmentCommand({ tenantId, moduleId = 'petshop', appointmentId }) {
  return appointmentRequest(`/${encodeURIComponent(appointmentId)}`, { tenantId, moduleId, method: 'DELETE' })
}
