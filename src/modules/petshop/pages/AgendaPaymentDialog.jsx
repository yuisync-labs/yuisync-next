import { useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useAuthCtx } from '../../../context/AuthContext'
import { normalizeTransportOptions } from './agendaOperationalCore'
import { appointmentCheckoutTotals } from './appointmentCheckoutFlow'
import AppointmentFinanceCard, { mapAppointment } from './AppointmentFinanceCard'
import { readAppointmentSales, reconcileCheckoutAppointment, submitAppointmentPayment } from './BanhoTosaPdvPanel'

// Uses the PDV's native card and transaction, but reads only this appointment.
// Parent keys the dialog by tenant + appointment and unmounts it on tenant change.
export default function AgendaPaymentDialog({ tenantId, appointment, reconciled = false, onClose }) {
  const { storeSettings } = useAuthCtx()
  const transportSettings = storeSettings?.pet_transport_options
  const options = useMemo(() => normalizeTransportOptions({ pet_transport_options: transportSettings }), [transportSettings])
  const [state, setState] = useState(null)
  const [lookupError, setLookupError] = useState('')
  const [attempt, setAttempt] = useState(0)
  const [paymentMethod, setPaymentMethod] = useState('dinheiro')
  const [splitEnabled, setSplitEnabled] = useState(false)
  const [splits, setSplits] = useState([{ method: 'dinheiro', amount: '' }, { method: 'pix', amount: '' }])
  const [checkoutError, setCheckoutError] = useState('')
  const [checkingOut, setCheckingOut] = useState(false)
  const inFlight = useRef(false)
  const dialog = useRef(null)
  const moduleId = 'petshop'

  useEffect(() => {
    const el = dialog.current
    if (el.showModal) el.showModal()
    else el.setAttribute('open', '')
    return () => { if (el.open && el.close) el.close() }
  }, [])

  useEffect(() => {
    let current = true
    setState(null)
    setLookupError('')
    async function read() {
      const row = mapAppointment(appointment)
      const sales = await readAppointmentSales({ tenantId, moduleId, ids: [row.id] })
      if (!current) return
      const sale = sales[0] || null
      // PATCH completion already reconciles packages and returns the refreshed row.
      // Historical reopen and newly created completed rows still require the targeted check.
      const resolved = sale || reconciled ? row : await reconcileCheckoutAppointment(row)
      if (current) {
        const totals = appointmentCheckoutTotals(resolved, options)
        setState({ appointment: resolved, totals, sale })
        setSplits([{ method: 'dinheiro', amount: totals.total.toFixed(2) }, { method: 'pix', amount: '' }])
      }
    }
    read().catch(error => { if (current) setLookupError(error?.message || 'Não foi possível conferir este atendimento.') })
    return () => { current = false }
  }, [appointment, attempt, tenantId, options, reconciled])

  function close() { if (!inFlight.current) onClose() }
  async function checkout() {
    if (inFlight.current || !state || state.sale || !state.totals.total) return
    inFlight.current = true
    setCheckingOut(true)
    setCheckoutError('')
    try {
      const result = await submitAppointmentPayment({ tenantId, moduleId, appointmentId: appointment.id,
        totals: state.totals, paymentMethod, splitEnabled, splits, notes: 'Fechamento confirmado na Agenda' })
      // A replay can acknowledge a sale made in another tab with a different method.
      // In that case read back the real payment instead of displaying the user's choice.
      if (result.idempotent) setAttempt(n => n + 1)
      else setState(value => ({ ...value, sale: { id: result.sale_id, created_at: new Date().toISOString(),
        payment_method: result.payment_method || (splitEnabled ? 'multiplo' : paymentMethod) } }))
    } catch (error) {
      setCheckoutError(error?.message || 'Não foi possível confirmar o pagamento.')
    } finally {
      inFlight.current = false
      setCheckingOut(false)
    }
  }

  return createPortal(
    <dialog ref={dialog} aria-label="Pagamento do atendimento" onCancel={event => { event.preventDefault(); close() }}
      className="theme-petshop-modal m-auto w-[min(94vw,36rem)] max-h-[90vh] overflow-auto rounded-2xl border border-[var(--border)] bg-card p-4 text-text backdrop:bg-black/60">
      <header className="mb-3 flex items-center justify-between gap-2">
        <h2 className="text-base font-bold">Pagamento do atendimento</h2>
        <button type="button" className="btn btn-secondary" onClick={close} disabled={checkingOut}>Fechar</button>
      </header>
      {lookupError ? <div role="alert">{lookupError} <button className="btn btn-secondary" onClick={() => setAttempt(n => n + 1)}>Tentar novamente</button></div>
        : !state ? <p role="status">Conferindo pagamento…</p>
          : <fieldset disabled={checkingOut} className="min-w-0"><AppointmentFinanceCard {...state} active highlighted={false} checkingOut={checkingOut}
            paymentMethod={paymentMethod} splitEnabled={splitEnabled} splits={splits} error={checkoutError} onClose={close}
            onPaymentMethod={method => { setSplitEnabled(false); setPaymentMethod(method) }} onSplitEnabled={setSplitEnabled}
            onSplitChange={(index, key, value) => setSplits(items => items.map((item, i) => i === index ? { ...item, [key]: value } : item))}
            onCheckout={checkout} /></fieldset>}
    </dialog>, document.body,
  )
}
