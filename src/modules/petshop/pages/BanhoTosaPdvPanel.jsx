import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  Calendar,
  RefreshCw,
  Scissors,
  Wallet,
} from 'lucide-react'

import { useAuthCtx } from '../../../context/AuthContext'
import { useModuleCtx } from '../../../context/ModuleContext'
import { fmtCurrency, supabase } from '../../../lib/supabase'
import { listAppointmentsCommand } from '../lib/appointmentCommands'
import { normalizeTransportOptions } from './agendaOperationalCore'
import {
  APPOINTMENT_CHECKOUT_EVENT,
  appointmentCheckoutTotals,
  clearQueuedAppointmentCheckout,
  readQueuedAppointmentCheckout,
} from './appointmentCheckoutFlow'
import { isGroomingAppointment } from '../lib/appointmentPackageUi'
import AppointmentFinanceCard, { mapAppointment } from './AppointmentFinanceCard'
import { LOCAL_CHECKOUT_SPLIT_INVALID } from './appointmentPaymentRecovery'

// Shared by the full Orders view and the scoped Agenda payment card. Keep the
// compatibility surface in this existing PDV boundary; never load the full day for one card.
export async function readAppointmentSales({ tenantId, moduleId, ids }) {
  if (!tenantId) throw new Error('Selecione uma empresa antes de conferir o pagamento.')
  if (!ids.length) return []
  const query = supabase.from('sales')
    .select('id,appointment_id,total_price,subtotal,discount,payment_method,status,created_at')
    .eq('tenant_id', tenantId).eq('module_id', moduleId).eq('status', 'concluido')
  const scoped = ids.length === 1 ? query.eq('appointment_id', ids[0]) : query.in('appointment_id', ids)
  const response = await scoped.limit(ids.length)
  if (response.error) throw response.error
  return response.data || []
}

export async function reconcileCheckoutAppointment(appointment, { requireConfirmed = false } = {}) {
  const result = await supabase.rpc('reconcile_petshop_completed_appointment_package', { p_appointment_id: appointment.id })
  if (result.error) {
    if (String(result.error.message || '').includes('reconcile_petshop_completed_appointment_package')) {
      throw new Error('Aplique a migration 20260729172000_petshop_checkout_package_reconciliation.sql antes de usar o fechamento.')
    }
    throw result.error
  }
  if (requireConfirmed && (result.data?.appointment_id !== appointment.id
    || result.data?.appointment?.id !== appointment.id || result.data?.appointment?.status !== 'completed')) {
    throw new Error('Não foi possível confirmar a conclusão e os valores deste atendimento. Nenhuma cobrança foi iniciada.')
  }
  return { ...appointment, ...result.data?.appointment, client: appointment.client }
}

export async function submitAppointmentPayment({ tenantId, moduleId, appointmentId, paymentMethod, splitEnabled, splits, totals, notes }) {
  const paymentSplits = splitEnabled
    ? splits.filter(item => Number(item.amount) > 0)
      .map((item, index) => ({ method: item.method, amount: Number(item.amount), position: index + 1 }))
    : []
  if (splitEnabled && (!paymentSplits.length || paymentSplits.some(item => !Number.isFinite(item.amount))
    || paymentSplits.reduce((sum, item) => sum + Math.round(item.amount * 100), 0) !== Math.round(totals.total * 100))) {
    const error = new Error('Os pagamentos divididos precisam fechar exatamente o valor do atendimento.')
    error.code = LOCAL_CHECKOUT_SPLIT_INVALID
    throw error
  }
  const response = await supabase.rpc('checkout_petshop_appointment_transaction', {
    p_payload: { tenant_id: tenantId, module_id: moduleId, appointment_id: appointmentId,
      payment_method: paymentMethod, payment_splits: paymentSplits, transport_fee: totals.transport,
      transport_catalog_fee: totals.catalogTransport, notes },
  })
  if (response.error) throw response.error
  if (!response.data?.sale_id) throw new Error('O servidor não confirmou o pagamento. Confira o atendimento antes de tentar novamente.')
  return response.data
}

function localDate() {
  const now = new Date()
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`
}

function dateBounds(value) {
  return {
    start: new Date(`${value}T00:00:00`).toISOString(),
    end: new Date(`${value}T23:59:59.999`).toISOString(),
  }
}

export default function BanhoTosaPdvPanel({ setPage }) {
  const { activeTenantId, storeSettings } = useAuthCtx()
  const { activeModuleId } = useModuleCtx()
  const moduleId = activeModuleId || 'petshop'
  const initialCheckoutTarget = useMemo(() => readQueuedAppointmentCheckout(), [])
  const [date, setDate] = useState(initialCheckoutTarget?.date || localDate())
  const [focusedId, setFocusedId] = useState(initialCheckoutTarget?.appointment_id || null)
  const [appointments, setAppointments] = useState([])
  const [sales, setSales] = useState([])
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState('')
  const [activeId, setActiveId] = useState(null)
  const [paymentMethod, setPaymentMethod] = useState('dinheiro')
  const [splitEnabled, setSplitEnabled] = useState(false)
  const [splits, setSplits] = useState([
    { method: 'dinheiro', amount: '' },
    { method: 'pix', amount: '' },
  ])
  const [checkoutError, setCheckoutError] = useState('')
  const [checkingOut, setCheckingOut] = useState(false)
  const loadSequence = useRef(0)
  const checkoutInFlight = useRef(false)
  const viewKey = `${activeTenantId}:${moduleId}:${date}`
  const currentView = useRef(viewKey)
  currentView.current = viewKey
  const transportOptions = useMemo(() => normalizeTransportOptions(storeSettings), [storeSettings])
  const syncQueuedCheckout = useCallback(() => {
    const target = readQueuedAppointmentCheckout()
    if (!target?.appointment_id) return
    if (target.date) setDate(target.date)
    setFocusedId(String(target.appointment_id))
  }, [])

  useEffect(() => {
    syncQueuedCheckout()
    window.addEventListener(APPOINTMENT_CHECKOUT_EVENT, syncQueuedCheckout)
    window.addEventListener('focus', syncQueuedCheckout)
    return () => {
      window.removeEventListener(APPOINTMENT_CHECKOUT_EVENT, syncQueuedCheckout)
      window.removeEventListener('focus', syncQueuedCheckout)
    }
  }, [syncQueuedCheckout])

  const reload = useCallback(async () => {
    if (!activeTenantId || currentView.current !== viewKey) return
    const sequence = ++loadSequence.current
    setLoading(true)
    setLoadError('')
    try {
      const { start, end } = dateBounds(date)
      const rows = await listAppointmentsCommand({
        tenantId: activeTenantId,
        moduleId,
        filters: { start, end, status: 'concluido' },
      })
      let appointmentRows = rows
        .map(mapAppointment)
        .filter(isGroomingAppointment)
      const ids = appointmentRows.map((appointment) => appointment.id)
      let saleRows = []
      if (ids.length) {
        saleRows = await readAppointmentSales({ tenantId: activeTenantId, moduleId, ids })
      }

      const soldAppointmentIds = new Set(saleRows.map((sale) => String(sale.appointment_id)))
      appointmentRows = await Promise.all(appointmentRows.map(async (appointment) => {
        if (soldAppointmentIds.has(String(appointment.id))) return appointment
        return reconcileCheckoutAppointment(appointment)
      }))

      if (sequence !== loadSequence.current) return
      setAppointments(appointmentRows)
      setSales(saleRows)
    } catch (error) {
      if (sequence !== loadSequence.current) return
      const message = String(error?.message || '')
      setLoadError(message.includes('appointment_id')
        ? 'Aplique a migration 20260729093000_petshop_appointment_pdv_checkout.sql antes de usar o fechamento.'
        : message || 'Nao foi possivel carregar os atendimentos concluidos.')
    } finally {
      if (sequence === loadSequence.current) setLoading(false)
    }
  }, [activeTenantId, date, moduleId, viewKey])

  useEffect(() => { void reload(); return () => { loadSequence.current += 1 } }, [reload])

  const salesByAppointment = useMemo(
    () => new Map(sales.map((sale) => [String(sale.appointment_id), sale])),
    [sales],
  )

  const totalsFor = useCallback(
    (appointment) => appointmentCheckoutTotals(appointment, transportOptions),
    [transportOptions],
  )

  const openCheckout = useCallback((appointment, totals) => {
    setActiveId(appointment.id)
    setPaymentMethod('dinheiro')
    setSplitEnabled(false)
    setCheckoutError('')
    setSplits([
      { method: 'dinheiro', amount: totals.total ? totals.total.toFixed(2) : '' },
      { method: 'pix', amount: '' },
    ])
  }, [])

  function updateSplit(index, key, value) {
    setSplits((current) => current.map((item, itemIndex) => itemIndex === index ? { ...item, [key]: value } : item))
  }

  async function checkout(appointment, totals) {
    if (checkoutInFlight.current) return
    checkoutInFlight.current = true
    setCheckingOut(true)
    setCheckoutError('')
    try {
      await submitAppointmentPayment({
        tenantId: activeTenantId, moduleId, appointmentId: appointment.id, paymentMethod,
        splitEnabled, splits, totals, notes: 'Fechamento confirmado em Ordens / Banho & Tosa',
      })

      setActiveId(null)
      setFocusedId(null)
      clearQueuedAppointmentCheckout()
      await reload()
    } catch (error) {
      setCheckoutError(error?.message || 'Nao foi possivel lancar o atendimento no caixa.')
    } finally {
      checkoutInFlight.current = false
      setCheckingOut(false)
    }
  }

  const financialState = useMemo(() => appointments.map((appointment) => ({
    appointment,
    sale: salesByAppointment.get(String(appointment.id)) || null,
    totals: totalsFor(appointment),
  })), [appointments, salesByAppointment, totalsFor])

  useEffect(() => {
    if (!focusedId || loading) return
    const entry = financialState.find((item) => String(item.appointment.id) === String(focusedId))
    if (!entry) return
    if (entry.sale || entry.totals.total <= 0.005) {
      clearQueuedAppointmentCheckout()
      setFocusedId(null)
      return
    }
    openCheckout(entry.appointment, entry.totals)
    setFocusedId(null)
    clearQueuedAppointmentCheckout()
    window.requestAnimationFrame(() => {
      document.querySelector(`[data-yuisync-appointment-checkout="${entry.appointment.id}"]`)?.scrollIntoView({ behavior: 'smooth', block: 'center' })
    })
  }, [financialState, focusedId, loading, openCheckout])

  const pendingCount = financialState.filter((entry) => !entry.sale && entry.totals.total > 0.005).length
  const packageCount = financialState.filter((entry) => !entry.sale && entry.totals.total <= 0.005).length
  const paidCount = financialState.filter((entry) => entry.sale).length
  const totalReceived = sales.reduce((sum, sale) => sum + Number(sale.total_price || 0), 0)

  return (
    <section className="space-y-5 py-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="flex items-center gap-2 text-xl font-black text-text"><Scissors size={20} className="text-amber-400" /> Banho & Tosa</h2>
          <p className="mt-1 text-sm text-muted">Pacotes cobertos apenas consomem o saldo. Somente valores extras ou atendimentos avulsos entram para pagamento.</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <label className="flex items-center gap-2 rounded-xl border border-[var(--border)] bg-card px-3 py-2 text-xs font-bold text-muted">
            <Calendar size={14} className="text-amber-400" />
            <input type="date" className="bg-transparent text-text outline-none" value={date} onChange={(event) => setDate(event.target.value || localDate())} />
          </label>
          <button type="button" onClick={() => void reload()} className="btn btn-secondary"><RefreshCw size={15} /> Atualizar</button>
          {setPage && <button type="button" onClick={() => setPage('caixa')} className="btn btn-secondary"><Wallet size={15} /> Abrir Caixa</button>}
        </div>
      </div>

      <div className="grid gap-3 md:grid-cols-4">
        <div className="rounded-xl border border-[var(--border)] bg-card p-4"><p className="text-[10px] font-black uppercase tracking-widest text-muted">Aguardando pagamento</p><p className="mt-2 text-3xl font-black text-amber-400">{pendingCount}</p></div>
        <div className="rounded-xl border border-[var(--border)] bg-card p-4"><p className="text-[10px] font-black uppercase tracking-widest text-muted">Cobertos pelo pacote</p><p className="mt-2 text-3xl font-black text-sky-400">{packageCount}</p></div>
        <div className="rounded-xl border border-[var(--border)] bg-card p-4"><p className="text-[10px] font-black uppercase tracking-widest text-muted">Lancados no caixa</p><p className="mt-2 text-3xl font-black text-emerald-400">{paidCount}</p></div>
        <div className="rounded-xl border border-[var(--border)] bg-card p-4"><p className="text-[10px] font-black uppercase tracking-widest text-muted">Receita de extras/avulsos</p><p className="mt-2 text-3xl font-black text-violet-400">{fmtCurrency(totalReceived)}</p></div>
      </div>

      {loadError && <p className="rounded-xl border border-red-500/20 bg-red-500/10 px-4 py-3 text-sm text-red-400">{loadError}</p>}

      {loading ? (
        <div className="flex items-center gap-2 py-12 text-sm text-muted"><RefreshCw size={15} className="animate-spin" /> Carregando atendimentos concluidos...</div>
      ) : financialState.length ? (
        <div className="grid gap-4 xl:grid-cols-2">
          {financialState.map(({ appointment, sale, totals }) => (
            <AppointmentFinanceCard
              key={appointment.id}
              appointment={appointment}
              sale={sale}
              totals={totals}
              highlighted={String(focusedId || activeId || '') === String(appointment.id)}
              checkingOut={checkingOut}
              active={activeId === appointment.id}
              paymentMethod={paymentMethod}
              splitEnabled={splitEnabled}
              splits={splits}
              error={activeId === appointment.id ? checkoutError : ''}
              onOpen={() => openCheckout(appointment, totals)}
              onClose={() => setActiveId(null)}
              onPaymentMethod={(method) => { setPaymentMethod(method); setSplitEnabled(false) }}
              onSplitEnabled={setSplitEnabled}
              onSplitChange={updateSplit}
              onCheckout={() => void checkout(appointment, totals)}
            />
          ))}
        </div>
      ) : (
        <div className="rounded-2xl border border-dashed border-[var(--border)] p-12 text-center text-sm text-muted">
          Nenhum atendimento de Banho & Tosa concluido nesta data.
        </div>
      )}
    </section>
  )
}
