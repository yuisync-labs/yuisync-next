import { useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import {
  AlertTriangle,
  Bike,
  CheckCircle,
  Download,
  Eye,
  Percent,
  Pencil,
  Printer,
  Save,
  RefreshCw,
  RotateCcw,
  Truck,
  Users,
  Wallet,
  X,
} from 'lucide-react'
import { usePetshopAdvanced } from '../hooks/usePetshopOperations'
import { fmtCurrency } from '../../../lib/supabase'
import { openReceiptPreview } from '../../../lib/receiptPrint'
import { useAuthCtx } from '../../../context/AuthContext'
import { useModuleCtx } from '../../../context/ModuleContext'
import { Card, MetricCard } from '../../../components/ui'
import {
  normalizeOperationalStaff,
  PETSHOP_COMMISSION_RESET_TEMPLATE_KEY,
} from '../../../../shared/petshopOperations'
import {
  appointmentCommissionLines,
  appointmentHasCommissionServices,
  buildCommissionQueues,
  buildCommissionRows,
  commissionBaseSourceLabel,
  commissionHistoryLabel,
  hydrateLegacyCommissionAppointments,
} from '../lib/teamCommissionSummary'
import {
  assignAppointmentDeliveryStaff,
  assignSaleDeliveryStaff,
  deliveryStaffFromSettings,
  loadDeliveryTeamSnapshot,
} from '../lib/deliveryOperations'
import { persistPetshopTeamSettings } from '../lib/teamSettingsOperations'
import { enrichPackageCommissionAppointments } from '../lib/packageCommissionOperations'
import {
  petshopDateLabel,
  petshopDateTimeLabel,
  petshopMonthRange,
} from '../lib/petshopDateTime'

const TABS = [
  { id: 'fechamento', label: 'Comissoes', icon: Wallet },
  { id: 'esteticistas', label: 'Esteticistas', icon: Users },
  { id: 'motoboy', label: 'Motoboy', icon: Bike },
]

const emptyRange = () => petshopMonthRange()
const dateLabel = petshopDateLabel
const dateTimeLabel = petshopDateTimeLabel
const escapeHtml = (value = '') => String(value ?? '')
  .replace(/&/g, '&amp;')
  .replace(/</g, '&lt;')
  .replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;')
  .replace(/'/g, '&#039;')

// Keep only the last period of each report, in this mounted page. Switching
// tabs reuses an in-flight/result promise; a new scope or explicit refresh never
// adopts the previous result, even if the old request finishes last.
function useTabReport(enabled, key, fetchReport, failureText) {
  const last = useRef(null)
  const fetchRef = useRef(fetchReport)
  useEffect(() => { fetchRef.current = fetchReport }, [fetchReport])
  const [result, setResult] = useState(null)
  useEffect(() => {
    if (!enabled) return
    let current = true
    if (last.current?.key !== key) {
      const run = fetchRef.current
      last.current = { key, promise: Promise.resolve().then(run) }
    }
    last.current.promise.then(
      (data) => { if (current) setResult({ key, data }) },
      (err) => { if (current) setResult({ key, error: err?.message || failureText }) },
    )
    return () => { current = false }
  }, [enabled, key, failureText])
  return result?.key === key ? result : { loading: enabled }
}

function CommissionHistoryModal({ row, items, range, onClose }) {
  const { storeSettings } = useAuthCtx()
  const responsibleName = row?.collaborator_name || row?.staff_key || 'Responsavel'
  const lineRows = items.flatMap((appointment) => appointmentCommissionLines(appointment).map((line, index) => ({
    id: `${appointment.id}:${index}`,
    appointment,
    line,
  })))
  const revenue = lineRows.reduce((sum, item) => sum + Number(item.line.revenue || 0), 0)
  const commission = lineRows.reduce((sum, item) => sum + Number(item.line.commission || 0), 0)

  function printHistory() {
    const rows = lineRows.map(({ appointment, line }) => `<tr>
      <td>${escapeHtml(dateLabel(appointment.scheduled_at))}</td>
      <td>${escapeHtml(line.appointment_source || appointment.source || 'atendimento')}</td>
      <td>${escapeHtml(line.responsible_staff_name || responsibleName)}</td>
      <td>${escapeHtml(appointment.client?.owner_name || '-')}</td>
      <td>${escapeHtml(appointment.client?.pet_name || '-')}</td>
      <td>${escapeHtml(line.label)}</td>
      <td class="money">${escapeHtml(fmtCurrency(line.revenue))}<br/><small>${escapeHtml(commissionBaseSourceLabel(line.base_source))}</small></td>
      <td>${escapeHtml(line.commission_rule_label)}</td>
      <td class="money">${escapeHtml(fmtCurrency(line.commission))}</td>
    </tr>`).join('')
    const bodyHtml = `
      <div class="receipt-meta">Responsavel: ${escapeHtml(responsibleName)} · Periodo: ${escapeHtml(dateLabel(range.startDate))} a ${escapeHtml(dateLabel(range.endDate))}</div>
      <div class="receipt-table-wrap"><table class="receipt-table"><thead><tr><th>Data</th><th>Origem</th><th>Responsável</th><th>Tutor</th><th>Pet</th><th>Serviço</th><th class="money">Base</th><th>Regra</th><th class="money">Comissão</th></tr></thead>
      <tbody>${rows || '<tr><td colspan="9">Nenhum atendimento no periodo.</td></tr>'}</tbody>
      <tfoot><tr><td colspan="6"><strong>Totais</strong></td><td class="money"><strong>${escapeHtml(fmtCurrency(revenue))}</strong></td><td></td><td class="money"><strong>${escapeHtml(fmtCurrency(commission))}</strong></td></tr></tfoot></table></div>
    `
    openReceiptPreview({ storeSettings, title: `CONFERENCIA - ${responsibleName}`, bodyHtml, initialFormat: 'a4' })
  }


  return createPortal(
    <div className="modal-overlay theme-petshop-modal" onClick={(event) => event.target === event.currentTarget && onClose()}>
      <div className="modal-box max-w-5xl">
        <div className="modal-header">
          <div>
            <h2 className="font-display text-xl font-bold text-text">Historico de {responsibleName}</h2>
            <p className="mt-1 text-sm text-muted">{dateLabel(range.startDate)} a {dateLabel(range.endDate)} · {lineRows.length} servico(s)</p>
          </div>
          <button type="button" aria-label="Fechar historico" onClick={onClose} className="text-muted hover:text-text"><X size={18}/></button>
        </div>
        <div className="modal-body space-y-4">
          <div className="overflow-x-auto rounded-xl border border-[var(--border)]">
            <table className="tbl min-w-[1320px]">
              <thead><tr><th>Data</th><th>Origem</th><th>Responsável</th><th>Tutor</th><th>Pet</th><th>Serviço</th><th>Base</th><th>Regra registrada</th><th>Comissão</th></tr></thead>
              <tbody>
                {lineRows.map(({ id, appointment, line }) => (
                  <tr key={id}>
                    <td>{dateLabel(appointment.scheduled_at)}</td>
                    <td>{line.appointment_source || appointment.source || 'atendimento'}</td>
                    <td>{line.responsible_staff_name || responsibleName}</td>
                    <td>{appointment.client?.owner_name || '-'}</td>
                    <td className="font-semibold text-text">{appointment.client?.pet_name || '-'}</td>
                    <td>{line.label}</td>
                    <td><p>{fmtCurrency(line.revenue)}</p><p className="mt-1 text-[10px] text-muted">{commissionBaseSourceLabel(line.base_source)}</p></td>
                    <td>{line.commission_rule_label}</td>
                    <td className="font-semibold text-emerald-400">{fmtCurrency(line.commission)}</td>
                  </tr>
                ))}
                {!lineRows.length && <tr><td colSpan={9} className="py-10 text-center text-muted">Nenhum servico comissionavel no periodo.</td></tr>}
              </tbody>
              <tfoot><tr><td colSpan={6} className="font-bold text-text">Total conferido</td><td className="font-bold">{fmtCurrency(revenue)}</td><td></td><td className="font-bold text-emerald-400">{fmtCurrency(commission)}</td></tr></tfoot>
            </table>
          </div>
          <div className="flex justify-end gap-3">
            <button type="button" onClick={onClose} className="btn btn-secondary">Fechar</button>
            <button type="button" onClick={printHistory} className="btn btn-primary"><Printer size={15}/> Imprimir historico</button>
          </div>
        </div>
      </div>
    </div>,
    document.body,
  )
}

export default function EquipePage() {
  const {
    loadTeamSnapshot,
    loadPetshopServices,
    assignPendingServiceResponsible,
  } = usePetshopAdvanced()
  const auth = useAuthCtx()
  const { activeModuleId } = useModuleCtx()
  const { storeSettings, activeTenantId } = auth

  const [activeTab, setActiveTab] = useState('fechamento')
  const [historyRow, setHistoryRow] = useState(null)
  const [draftRange, setRange] = useState(emptyRange)
  const [range, setAppliedRange] = useState(draftRange)
  const [revision, setRevision] = useState({ commission: 0, delivery: 0 })
  const [actionError, setError] = useState('')
  const isDelivery = activeTab === 'motoboy'
  const scope = [activeTenantId, activeModuleId || 'petshop', range.startDate, range.endDate]
  const commission = useTabReport(!isDelivery, JSON.stringify([...scope, revision.commission]), async () => {
    const [snapshot, catalog] = await Promise.all([loadTeamSnapshot(range), loadPetshopServices()])
    const pending = snapshot.pendingServices || []
    const history = snapshot.serviceHistory || []
    // The native all-clients list caps at 500 without a cursor or hasMore.
    // The two arrays form a disjoint partition of the raw list. Exactly 500 is
    // ambiguous: do not label a possibly partial report as the amount payable.
    if (pending.length + history.length >= 500) {
      throw new Error('A consulta atingiu o limite de 500 atendimentos. Não é possível confirmar o total; selecione um período menor e recalcule.')
    }
    const appointments = await enrichPackageCommissionAppointments({
      appointments: [...pending, ...history],
      moduleId: activeModuleId || 'petshop', tenantId: activeTenantId,
      settings: storeSettings, catalogServices: catalog || [],
    })
    return { pending: appointments.slice(0, pending.length), history: appointments.slice(pending.length), catalog }
  }, 'Nao foi possivel carregar as comissoes.')
  const deliveries = useTabReport(isDelivery, JSON.stringify([...scope, revision.delivery]), () =>
    loadDeliveryTeamSnapshot({
      moduleId: activeModuleId || 'petshop', tenantId: activeTenantId,
      startDate: range.startDate, endDate: range.endDate, settings: storeSettings,
    }), 'Nao foi possivel carregar as entregas.')
  const { pending: pendingServices = [], history: serviceHistory = [], catalog: services = [] } = commission.data || {}
  const deliveryRows = deliveries.data || []
  const report = isDelivery ? deliveries : commission
  const loading = Boolean(report.loading)
  const error = actionError || report.error
  const [assigningServiceId, setAssigningServiceId] = useState('')
  const [assigningDeliveryId, setAssigningDeliveryId] = useState('')
  const [editingStaffKey, setEditingStaffKey] = useState('')
  const [editingStaffName, setEditingStaffName] = useState('')
  const [savingStaffKey, setSavingStaffKey] = useState('')
  const [resettingCommissions, setResettingCommissions] = useState(false)

  const configuredStaff = useMemo(
    () => normalizeOperationalStaff(storeSettings?.petshop_operational_staff),
    [storeSettings?.petshop_operational_staff],
  )
  const configuredDeliveryStaff = useMemo(
    () => deliveryStaffFromSettings(storeSettings),
    [storeSettings],
  )
  const configuredStaffByKey = useMemo(
    () => new Map(configuredStaff.map((person) => [person.key, person])),
    [configuredStaff],
  )
  const assignableStaff = useMemo(
    () => configuredStaff.filter((person) => person.active !== false),
    [configuredStaff],
  )
  const assignableDeliveryStaff = useMemo(
    () => configuredDeliveryStaff.filter((person) => person.active !== false),
    [configuredDeliveryStaff],
  )
  const commissionResetAt = storeSettings?.message_templates?.[PETSHOP_COMMISSION_RESET_TEMPLATE_KEY] || null
  const hydratedServiceHistory = useMemo(
    () => hydrateLegacyCommissionAppointments(serviceHistory, services),
    [serviceHistory, services],
  )
  const hydratedPendingServices = useMemo(
    () => hydrateLegacyCommissionAppointments(pendingServices, services),
    [pendingServices, services],
  )
  const afterCommissionReset = (appointment) => {
    if (!commissionResetAt) return true
    const resetTime = new Date(commissionResetAt).getTime()
    const appointmentTime = new Date(appointment?.scheduled_at || 0).getTime()
    return !Number.isFinite(resetTime) || appointmentTime > resetTime
  }
  const commissionServiceHistory = useMemo(
    () => hydratedServiceHistory.filter(afterCommissionReset),
    [hydratedServiceHistory, commissionResetAt],
  )
  const commissionCandidates = useMemo(() => {
    const byId = new Map()
    ;[...hydratedPendingServices, ...hydratedServiceHistory]
      .filter(afterCommissionReset)
      .filter(appointmentHasCommissionServices)
      .forEach((appointment) => byId.set(appointment.id, appointment))
    return [...byId.values()]
  }, [hydratedPendingServices, hydratedServiceHistory, commissionResetAt])
  const commissionQueues = useMemo(
    () => buildCommissionQueues(commissionCandidates),
    [commissionCandidates],
  )
  const commissionPendingServices = commissionQueues.pendingResponsible
  const commissionRulePendingServices = commissionQueues.pendingRuleSnapshot
  const commissionReadyHistory = commissionQueues.ready
  const displayRows = useMemo(
    () => buildCommissionRows(commissionReadyHistory, configuredStaff),
    [configuredStaff, commissionReadyHistory],
  )

  function reload(nextRange = draftRange, kind = isDelivery ? 'delivery' : 'commission') {
    setError('')
    setHistoryRow(null)
    setAppliedRange(nextRange)
    setRevision((prev) => ({ ...prev, [kind]: prev[kind] + 1 }))
  }

  async function assignPendingResponsible(appointment, staffKey) {
    if (!appointment?.id || !staffKey || appointment.responsible_staff_key) return
    const person = configuredStaffByKey.get(staffKey)
    if (!person) return
    setAssigningServiceId(appointment.id)
    setError('')
    try {
      await assignPendingServiceResponsible(appointment.id, {
        key: person.key,
        name: person.name,
        service_items: appointment.service_items,
      })
      setRevision((prev) => ({ ...prev, commission: prev.commission + 1 }))
    } catch (err) {
      setError(err.message)
    } finally {
      setAssigningServiceId('')
    }
  }

  async function assignDelivery(row, staffKey) {
    const person = configuredDeliveryStaff.find((item) => item.key === staffKey)
    if (!row || !person) return
    setAssigningDeliveryId(row.id)
    setError('')
    try {
      if (row.record_type === 'appointment') {
        await assignAppointmentDeliveryStaff({
          moduleId: activeModuleId || 'petshop',
          tenantId: activeTenantId,
          appointmentId: row.appointment_id,
          staff: person,
        })
      } else {
        await assignSaleDeliveryStaff({
          moduleId: activeModuleId || 'petshop',
          tenantId: activeTenantId,
          saleId: row.sale_id,
          staff: person,
          deliveryValue: row.delivery_value,
        })
      }
      setRevision((prev) => ({ ...prev, delivery: prev.delivery + 1 }))
    } catch (err) {
      setError(err.message)
    } finally {
      setAssigningDeliveryId('')
    }
  }


  const selectedHistoryItems = useMemo(() => historyRow?.staff_key
    ? commissionReadyHistory.filter((item) => (
      item.responsible_staff_key === historyRow.staff_key
      && appointmentHasCommissionServices(item)
    ))
    : [], [historyRow, commissionReadyHistory])

  const totals = useMemo(() => displayRows.reduce((acc, row) => ({
    serviceCount: acc.serviceCount + Number(row.service_count || 0),
    packageCount: acc.packageCount + Number(row.package_count || 0),
    packageRevenue: acc.packageRevenue + Number(row.package_revenue || 0),
    serviceRevenue: acc.serviceRevenue + Number(row.service_revenue || 0),
    commission: acc.commission + Number(row.total_commission || 0),
  }), { serviceCount: 0, packageCount: 0, packageRevenue: 0, serviceRevenue: 0, commission: 0 }), [displayRows])
  const initialLoading = !commission.data

  const deliverySummary = useMemo(() => {
    const map = new Map(configuredDeliveryStaff.map((person) => [person.key, {
      staff_key: person.key,
      staff_name: person.name,
      active: person.active !== false,
      count: 0,
      total: 0,
    }]))
    deliveryRows.forEach((row) => {
      const key = row.staff_key || 'sem-responsavel'
      if (!map.has(key)) {
        map.set(key, {
          staff_key: key,
          staff_name: row.staff_name || 'Sem motoboy',
          active: true,
          count: 0,
          total: 0,
        })
      }
      const item = map.get(key)
      item.count += 1
      item.total += Number(row.delivery_value || 0)
    })
    return [...map.values()]
  }, [configuredDeliveryStaff, deliveryRows])

  function resetRangeToMonth() {
    const next = emptyRange()
    setRange(next)
    void reload(next)
  }

  async function saveStaffChanges(person, patch) {
    if (!person?.key) return
    const moduleId = activeModuleId || 'petshop'
    const nextStaff = normalizeOperationalStaff(configuredStaff.map((item) => (
      item.key === person.key ? { ...item, ...patch } : item
    )))
    const previousSettings = storeSettings
    const optimisticTemplates = {
      ...(storeSettings?.message_templates || {}),
      __petshop_operational_staff: nextStaff,
    }
    setSavingStaffKey(person.key)
    setError('')
    auth.updateStoreSettings?.({
      petshop_operational_staff: nextStaff,
      message_templates: optimisticTemplates,
    })
    try {
      const saved = await persistPetshopTeamSettings({
        moduleId,
        tenantId: activeTenantId,
        currentSettings: { ...storeSettings, message_templates: optimisticTemplates },
        staff: nextStaff,
      })
      auth.updateStoreSettings?.(saved)
      setEditingStaffKey('')
      setEditingStaffName('')
      await auth.refreshSettings(moduleId)
    } catch (err) {
      auth.updateStoreSettings?.(previousSettings)
      setError(err.message || 'Nao foi possivel salvar a esteticista.')
    } finally {
      setSavingStaffKey('')
    }
  }

  async function saveStaffName(person) {
    const name = editingStaffName.trim()
    if (name) await saveStaffChanges(person, { name })
  }

  async function resetCommissionCycle() {
    if (!window.confirm('Zerar o fechamento atual? Os agendamentos nao serao apagados; eles apenas ficarao fora do proximo ciclo de comissoes.')) return
    const moduleId = activeModuleId || 'petshop'
    const resetAt = new Date().toISOString()
    const previousSettings = storeSettings
    const optimisticTemplates = {
      ...(storeSettings?.message_templates || {}),
      [PETSHOP_COMMISSION_RESET_TEMPLATE_KEY]: resetAt,
    }
    setResettingCommissions(true)
    setError('')
    setHistoryRow(null)
    auth.updateStoreSettings?.({ message_templates: optimisticTemplates })
    try {
      const saved = await persistPetshopTeamSettings({
        moduleId,
        tenantId: activeTenantId,
        currentSettings: { ...storeSettings, message_templates: optimisticTemplates },
        staff: configuredStaff,
        templatePatch: { [PETSHOP_COMMISSION_RESET_TEMPLATE_KEY]: resetAt },
      })
      auth.updateStoreSettings?.(saved)
      await auth.refreshSettings(moduleId)
    } catch (err) {
      auth.updateStoreSettings?.(previousSettings)
      setError(err.message || 'Nao foi possivel zerar o fechamento de comissoes.')
    } finally {
      setResettingCommissions(false)
    }
  }

  function renderEditableStaffName(person, compact = false) {
    if (editingStaffKey === person.key) {
      return (
        <div className="flex items-center gap-2 flex-wrap">
          <input
            className={`inp ${compact ? 'min-w-[150px] py-1 text-sm' : 'min-w-[190px]'}`}
            value={editingStaffName}
            autoFocus
            onChange={(event) => setEditingStaffName(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') void saveStaffName(person)
              if (event.key === 'Escape') setEditingStaffKey('')
            }}
          />
          <button type="button" className="btn btn-primary btn-sm" disabled={savingStaffKey === person.key} onClick={() => void saveStaffName(person)}>
            <Save size={13}/> {savingStaffKey === person.key ? 'Salvando...' : 'Salvar'}
          </button>
          <button type="button" className="btn btn-secondary btn-sm" onClick={() => setEditingStaffKey('')}>Cancelar</button>
        </div>
      )
    }
    return (
      <div className="flex items-center gap-2">
        <span className={compact ? 'font-semibold text-text' : 'font-display text-lg font-bold text-text'}>{person.name}</span>
        <button
          type="button"
          title="Editar nome da esteticista"
          aria-label={`Editar nome de ${person.name}`}
          className="rounded-lg p-1.5 text-muted hover:text-emerald-400 hover:bg-emerald-500/10"
          onClick={() => { setEditingStaffKey(person.key); setEditingStaffName(person.name) }}
        >
          <Pencil size={13}/>
        </button>
      </div>
    )
  }

  function printCommissionSummary() {
    const bodyRows = displayRows.map((row) => `<tr>
      <td>${escapeHtml(row.collaborator_name)}</td>
      <td>${row.bath_count}</td>
      <td>${row.machine_grooming_count}</td>
      <td>${row.scissor_grooming_count}</td>
      <td>${row.package_count}</td>
      <td>${row.other_service_count}</td>
      <td class="money">${escapeHtml(fmtCurrency(row.service_revenue))}</td>
      <td class="money">${escapeHtml(fmtCurrency(row.total_commission))}</td>
    </tr>`).join('')
    const bodyHtml = `
      <div class="receipt-meta">Periodo: ${escapeHtml(dateLabel(range.startDate))} a ${escapeHtml(dateLabel(range.endDate))}</div>
      <div class="receipt-table-wrap"><table class="receipt-table"><thead><tr><th>Esteticista</th><th>Banhos</th><th>Tosa maquina/total</th><th>Tosa tesoura</th><th>Pacote</th><th>Outros</th><th>Receita</th><th>Total a pagar</th></tr></thead>
      <tbody>${bodyRows || '<tr><td colspan="8">Sem producao no periodo.</td></tr>'}</tbody>
      <tfoot><tr><td colspan="6"><strong>Totais do periodo</strong></td><td class="money"><strong>${escapeHtml(fmtCurrency(totals.serviceRevenue))}</strong></td><td class="money"><strong>${escapeHtml(fmtCurrency(totals.commission))}</strong></td></tr></tfoot></table></div>
    `
    openReceiptPreview({ storeSettings, title: 'RESUMO GERAL DE COMISSOES', bodyHtml, initialFormat: 'a4' })
  }

  function printDeliverySummary() {
    const total = deliveryRows.reduce((sum, row) => sum + Number(row.delivery_value || 0), 0)
    const bodyRows = deliveryRows.map((row) => `<tr>
      <td>${escapeHtml(dateLabel(row.occurred_at))}</td>
      <td>${escapeHtml(row.staff_name || 'Sem motoboy')}</td>
      <td>${escapeHtml(row.client_name)}</td>
      <td>${escapeHtml(row.pet_name || '-')}</td>
      <td>${escapeHtml(row.source_label)}</td>
      <td class="money">${escapeHtml(fmtCurrency(row.delivery_value))}</td>
    </tr>`).join('')
    const bodyHtml = `
      <div class="receipt-meta">Periodo: ${escapeHtml(dateLabel(range.startDate))} a ${escapeHtml(dateLabel(range.endDate))}</div>
      <div class="receipt-table-wrap"><table class="receipt-table"><thead><tr><th>Data</th><th>Motoboy</th><th>Cliente</th><th>Pet</th><th>Origem</th><th>Valor integral</th></tr></thead>
      <tbody>${bodyRows || '<tr><td colspan="6">Sem entregas concluidas no periodo.</td></tr>'}</tbody>
      <tfoot><tr><td colspan="5"><strong>Total das entregas</strong></td><td class="money"><strong>${escapeHtml(fmtCurrency(total))}</strong></td></tr></tfoot></table></div>
    `
    openReceiptPreview({ storeSettings, title: 'RESUMO DE ENTREGAS E MOTODOG', bodyHtml, initialFormat: 'a4' })
  }

  function exportCsv() {
    const lines = [
      ['Esteticista', 'Banhos', 'Tosa maquina/total', 'Tosa tesoura', 'Pacote', 'Outros', 'Receita', 'Comissao'].join(','),
      ...displayRows.map((row) => [
        `"${String(row.collaborator_name || '').replace(/"/g, '""')}"`,
        row.bath_count,
        row.machine_grooming_count,
        row.scissor_grooming_count,
        row.package_count,
        row.other_service_count,
        Number(row.service_revenue || 0).toFixed(2),
        Number(row.total_commission || 0).toFixed(2),
      ].join(',')),
    ]
    const blob = new Blob([lines.join('\n')], { type: 'text/csv;charset=utf-8;' })
    const url = URL.createObjectURL(blob)
    const anchor = document.createElement('a')
    anchor.href = url
    anchor.download = `comissoes-${range.startDate}-${range.endDate}.csv`
    anchor.click()
    URL.revokeObjectURL(url)
  }

  return (
    <div className="page animate-fade-up space-y-6" aria-busy={loading}>
      <div className="flex items-center justify-between flex-wrap gap-4">
        <div>
          <h1 className="page-title flex items-center gap-2">
            <Percent size={22} className="text-emerald-400" />
            Equipe & Comissoes
          </h1>
          <p className="page-sub">Estetica e entregas operacionais sem criar usuarios ou logins.</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <button onClick={() => reload()} className="btn btn-secondary">
            <RefreshCw size={15} className={loading ? 'animate-spin' : ''} /> Atualizar
          </button>
          {activeTab === 'fechamento' && <button disabled={!report.data} onClick={exportCsv} className="btn btn-secondary"><Download size={15}/> Exportar CSV</button>}
          {activeTab === 'fechamento' && <button disabled={!report.data} onClick={printCommissionSummary} className="btn btn-primary"><Printer size={15}/> Imprimir resumo geral</button>}
          {activeTab === 'motoboy' && <button disabled={!report.data} onClick={printDeliverySummary} className="btn btn-primary"><Printer size={15}/> Imprimir total</button>}
        </div>
      </div>

      <div className="flex flex-wrap gap-2 bg-card border border-[var(--border)] rounded-xl p-1 w-fit max-w-full">
        {TABS.map((tab) => {
          const Icon = tab.icon
          const active = activeTab === tab.id
          return (
            <button
              key={tab.id}
              onClick={() => { setError(''); setActiveTab(tab.id) }}
              className={`px-3 py-2 rounded-lg text-xs font-bold flex items-center gap-2 transition-colors ${
                active ? 'bg-emerald-500 text-gray-950' : 'text-muted hover:text-text hover:bg-white/5'
              }`}
            >
              <Icon size={14} /> {tab.label}
            </button>
          )
        })}
      </div>

      {error && <p className="text-sm rounded-xl px-4 py-3 bg-red-500/10 text-red-400 border border-red-500/20">{error}</p>}

      {(activeTab === 'fechamento' || activeTab === 'motoboy') && (
        <div className="flex items-end gap-3 flex-wrap">
          <div><label htmlFor="commission-start" className="inp-label">Inicio</label><input id="commission-start" className="inp" type="date" value={draftRange.startDate} onChange={(event) => setRange((prev) => ({ ...prev, startDate: event.target.value }))}/></div>
          <div><label htmlFor="commission-end" className="inp-label">Fim</label><input id="commission-end" className="inp" type="date" value={draftRange.endDate} onChange={(event) => setRange((prev) => ({ ...prev, endDate: event.target.value }))}/></div>
          <button onClick={() => reload()} className="btn btn-primary"><RefreshCw size={15}/> Recalcular</button>
          <button onClick={resetRangeToMonth} className="btn btn-secondary">Periodo do mes</button>
          {activeTab === 'fechamento' && (
            <button onClick={() => void resetCommissionCycle()} disabled={resettingCommissions} className="btn btn-secondary">
              <RotateCcw size={15} className={resettingCommissions ? 'animate-spin' : ''}/> {resettingCommissions ? 'Zerando...' : 'Zerar fechamento'}
            </button>
          )}
        </div>
      )}

      {activeTab === 'fechamento' && !commission.error && (
        <div className="space-y-5">
          {commissionResetAt && (
            <p className="text-xs text-muted">Ultimo fechamento zerado em {dateTimeLabel(commissionResetAt)}. Agendamentos anteriores continuam preservados no historico operacional.</p>
          )}
          <div className="rounded-2xl border border-emerald-500/25 bg-emerald-500/8 px-5 py-4">
            <div className="flex items-start gap-3">
              <CheckCircle size={18} className="mt-0.5 text-emerald-400" />
              <div>
                <p className="font-semibold text-text">Somente servicos de estetica entram na comissao</p>
                <p className="mt-1 text-sm text-muted">Somente a regra gravada no atendimento entra no fechamento. Alterações atuais do catálogo não reescrevem o histórico; itens sem snapshot ficam separados para revisão. Em pacotes, a origem da base também fica visível quando precisa ser reconstruída pelo plano atual.</p>
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-4">
            <MetricCard label="Servicos concluidos" value={initialLoading ? '—' : totals.serviceCount}/>
            <MetricCard label="Pacotes executados" value={initialLoading ? '—' : totals.packageCount} description={initialLoading ? 'Carregando dados...' : `${fmtCurrency(totals.packageRevenue)} em servicos`} tone="warning"/>
            <MetricCard label="Receita estetica" value={initialLoading ? '—' : fmtCurrency(totals.serviceRevenue)} tone="success"/>
            <MetricCard label="Total a pagar" value={initialLoading ? '—' : fmtCurrency(totals.commission)} tone="warning"/>
          </div>

          {commissionPendingServices.length > 0 && (
            <div className="rounded-2xl border border-amber-500/30 bg-amber-500/10 p-5">
              <div className="flex items-start gap-3">
                <AlertTriangle size={18} className="text-amber-400 mt-0.5" />
                <div><p className="font-semibold text-text">Servicos esteticos concluidos sem responsavel</p><p className="text-sm text-muted mt-1">Escolha a esteticista para incluir estes atendimentos no fechamento.</p></div>
              </div>
              <div className="mt-4 grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3">
                {commissionPendingServices.slice(0, 12).map((appt) => {
                  const commissionValue = appointmentCommissionLines(appt).reduce((sum, line) => sum + Number(line.revenue || 0), 0)
                  return (
                    <div key={appt.id} className="rounded-xl border border-[var(--border)] bg-card px-4 py-3 text-sm">
                      <p className="font-semibold text-text">{appt.client?.pet_name || appt.client?.owner_name || 'Pet'} - {commissionHistoryLabel(appt)}</p>
                      <p className="text-xs text-muted mt-1">{dateLabel(appt.scheduled_at)} • base {fmtCurrency(commissionValue)}</p>
                      <select
                        className="inp mt-3 text-xs"
                        defaultValue=""
                        disabled={assigningServiceId === appt.id || assignableStaff.length === 0}
                        onChange={(event) => event.target.value && void assignPendingResponsible(appt, event.target.value)}
                      >
                        <option value="">{assigningServiceId === appt.id ? 'Salvando...' : 'Selecionar responsavel'}</option>
                        {assignableStaff.map((person) => <option key={person.key} value={person.key}>{person.name}</option>)}
                      </select>
                    </div>
                  )
                })}
              </div>
            </div>
          )}

          {commissionRulePendingServices.length > 0 && (
            <Card tone="warning" className="p-5">
              <div className="flex items-start gap-3">
                <AlertTriangle size={18} className="mt-0.5 text-amber-400"/>
                <div>
                  <p className="font-semibold text-text">Itens com regra histórica ausente</p>
                  <p className="mt-1 text-sm text-muted">Eles não entram no total a pagar. O YuiSync não aplica a configuração atual retroativamente quando o atendimento não possui snapshot de comissão.</p>
                </div>
              </div>
              <div className="mt-4 grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
                {commissionRulePendingServices.slice(0, 12).map((appointment) => {
                  const unresolvedLines = appointmentCommissionLines(appointment).filter((line) => line.rule_snapshot_missing)
                  return unresolvedLines.map((line, index) => (
                    <Card key={`${appointment.id}:${index}`} tone="subtle" className="p-4 text-sm">
                      <p className="font-semibold text-text">{appointment.client?.pet_name || appointment.client?.owner_name || 'Pet'} · {line.label}</p>
                      <p className="mt-1 text-xs text-muted">Responsável: {line.responsible_staff_name || line.responsible_staff_key || '-'}</p>
                      <p className="mt-1 text-xs text-muted">Data: {dateLabel(appointment.scheduled_at)} · Origem: {line.appointment_source || appointment.source || 'atendimento'}</p>
                      <p className="mt-1 text-xs text-muted">Base: {fmtCurrency(line.revenue)} · {commissionBaseSourceLabel(line.base_source)}</p>
                      <p className="mt-2 text-xs font-semibold text-amber-300">Regra histórica não registrada · comissão não calculada</p>
                    </Card>
                  ))
                })}
              </div>
            </Card>
          )}

          <div className="tbl-wrapper overflow-x-auto">
            <table className="tbl min-w-[1130px]">
              <thead><tr><th>Esteticista</th><th>Banhos</th><th>Tosa maquina/total</th><th>Tosa tesoura</th><th>Pacote</th><th>Outros</th><th>Receita</th><th>Total</th><th className="sticky right-0 z-10 bg-card">Conferencia</th></tr></thead>
              <tbody>
                {initialLoading && <tr><td colSpan={9} className="text-center text-muted py-10">Carregando fechamento...</td></tr>}
                {!initialLoading && displayRows.map((row) => (
                  <tr key={row.staff_key}>
                    <td>{renderEditableStaffName(configuredStaffByKey.get(row.staff_key) || { key: row.staff_key, name: row.collaborator_name, active: true }, true)}</td>
                    <td>{row.bath_count}</td>
                    <td>{row.machine_grooming_count}</td>
                    <td>{row.scissor_grooming_count}</td>
                    <td className="font-bold text-amber-400">{row.package_count}</td>
                    <td>{row.other_service_count}</td>
                    <td>{fmtCurrency(row.service_revenue)}</td>
                    <td className="text-emerald-400 font-bold">{fmtCurrency(row.total_commission)}</td>
                    <td className="sticky right-0 z-[1] !bg-card"><button type="button" title="Visualizar e imprimir historico" aria-label="Visualizar e imprimir historico" onClick={() => setHistoryRow(row)} className="btn btn-secondary btn-sm"><Eye size={13}/> Conferir</button></td>
                  </tr>
                ))}
                {!displayRows.length && !loading && <tr><td colSpan={9} className="text-center text-muted py-10">Sem producao concluida no periodo.</td></tr>}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {historyRow && commission.data && <CommissionHistoryModal row={historyRow} items={selectedHistoryItems} range={range} onClose={() => setHistoryRow(null)}/>}

      {activeTab === 'esteticistas' && (
        <div className="space-y-4">
          <div className="rounded-2xl border border-[var(--border)] bg-card px-5 py-4">
            <p className="font-semibold text-text">Mesmas profissionais da Agenda</p>
            <p className="mt-1 text-sm text-muted">Edite os nomes e marque quem esta ativo. A agenda mostra uma coluna por esteticista ativa; o historico de comissoes e preservado.</p>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
            {configuredStaff.map((person) => {
              const row = displayRows.find((item) => item.staff_key === person.key)
              return (
                <div key={person.key} className="rounded-2xl border border-[var(--border)] bg-card p-5">
                  <div className="flex items-start justify-between gap-3">
                    <div>{renderEditableStaffName(person)}<p className="mt-1 text-xs text-muted">{commission.data ? (row?.service_count || 0) : '—'} servico(s) no periodo</p></div>
                    <span className={`badge ${person.active === false ? 'badge-gray' : 'badge-green'}`}>{person.active === false ? 'Inativa' : 'Ativa'}</span>
                  </div>
                  <label className="mt-4 flex cursor-pointer items-center gap-2 text-sm text-text">
                    <input type="checkbox" className="h-4 w-4 accent-emerald-500"
                      checked={person.active !== false} disabled={Boolean(savingStaffKey)}
                      aria-label={`Ativar ${person.name} na agenda`}
                      onChange={(event) => void saveStaffChanges(person, { active: event.target.checked })}/>
                    Ativa na agenda
                    {savingStaffKey === person.key && <span className="text-xs text-muted">Salvando...</span>}
                  </label>
                  <div className="mt-5 grid grid-cols-4 gap-2 text-center">
                    <div className="rounded-xl border border-[var(--border2)] p-3"><p className="text-[10px] text-muted uppercase">Banhos</p><p className="font-bold text-emerald-400">{commission.data ? (row?.bath_count || 0) : '—'}</p></div>
                    <div className="rounded-xl border border-[var(--border2)] p-3"><p className="text-[10px] text-muted uppercase">Tosas</p><p className="font-bold text-blue-400">{commission.data ? (row?.grooming_count || 0) : '—'}</p></div>
                    <div className="rounded-xl border border-[var(--border2)] p-3"><p className="text-[10px] text-muted uppercase">Pacotes</p><p className="font-bold text-amber-400">{commission.data ? (row?.package_count || 0) : '—'}</p></div>
                    <div className="rounded-xl border border-[var(--border2)] p-3"><p className="text-[10px] text-muted uppercase">Outros</p><p className="font-bold text-text">{commission.data ? (row?.other_service_count || 0) : '—'}</p></div>
                  </div>
                </div>
              )
            })}
          </div>
        </div>
      )}

      {isDelivery && deliveries.loading && <p role="status">Carregando entregas...</p>}
      {isDelivery && deliveries.data && (
        <div className="space-y-5">
          <div className="rounded-2xl border border-sky-500/25 bg-sky-500/8 px-5 py-4">
            <div className="flex items-start gap-3">
              <Truck size={18} className="mt-0.5 text-sky-400"/>
              <div><p className="font-semibold text-text">Entregas concluidas por agendamento e venda</p><p className="mt-1 text-sm text-muted">O valor exibido e integral: taxa do MotoDog no agendamento ou taxa de entrega da venda. Motoboys sao configurados manualmente, sem acesso ao sistema.</p></div>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-4">
            {deliverySummary.map((item) => (
              <div key={item.staff_key} className="rounded-2xl border border-[var(--border)] bg-card p-5">
                <p className="font-display text-lg font-bold text-text">{item.staff_name}</p>
                <p className="mt-2 text-sm text-muted">{item.count} entrega(s)</p>
                <p className="mt-3 text-2xl font-black text-sky-400">{fmtCurrency(item.total)}</p>
              </div>
            ))}
          </div>

          <div className="tbl-wrapper overflow-x-auto">
            <table className="tbl min-w-[930px]">
              <thead><tr><th>Data</th><th>Motoboy</th><th>Cliente</th><th>Pet</th><th>Origem</th><th>Valor integral</th></tr></thead>
              <tbody>
                {deliveryRows.map((row) => (
                  <tr key={row.id}>
                    <td>{dateLabel(row.occurred_at)}</td>
                    <td>
                      {row.staff_key ? <span className="font-semibold text-text">{row.staff_name || row.staff_key}</span> : (
                        <select
                          className="inp min-w-[170px] text-xs"
                          defaultValue=""
                          disabled={assigningDeliveryId === row.id || assignableDeliveryStaff.length === 0}
                          onChange={(event) => event.target.value && void assignDelivery(row, event.target.value)}
                        >
                          <option value="">{assigningDeliveryId === row.id ? 'Salvando...' : 'Selecionar motoboy'}</option>
                          {assignableDeliveryStaff.map((person) => <option key={person.key} value={person.key}>{person.name}</option>)}
                        </select>
                      )}
                    </td>
                    <td className="font-semibold text-text">{row.client_name}</td>
                    <td>{row.pet_name || '-'}</td>
                    <td>{row.source_label}</td>
                    <td className="font-bold text-sky-400">{fmtCurrency(row.delivery_value)}</td>
                  </tr>
                ))}
                {!deliveryRows.length && !loading && <tr><td colSpan={6} className="text-center text-muted py-10">Sem entregas concluidas no periodo.</td></tr>}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  )
}
