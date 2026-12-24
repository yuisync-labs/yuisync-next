import { useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { cardClasses } from '../../../components/ui'
import { useAuthCtx } from '../../../context/AuthContext'
import { normalizeTransportOptions } from './agendaOperationalCore'
import { appointmentCheckoutTotals } from './appointmentCheckoutFlow'
import AppointmentFinanceCard, { mapAppointment } from './AppointmentFinanceCard'
import { readAppointmentSales, reconcileCheckoutAppointment, submitAppointmentPayment } from './BanhoTosaPdvPanel'
import { checkoutRejectedBeforeWrite, hasUnverifiedPayment, markUnverifiedPayment } from './appointmentPaymentRecovery'

const MODULE_ID = 'petshop'

async function findCompletedSale({ tenantId, moduleId, appointmentId }) {
  const sales = await readAppointmentSales({ tenantId, moduleId, ids: [appointmentId] })
  return sales.find(sale => sale?.id && String(sale.appointment_id) === String(appointmentId)) || null
}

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
  const scope = useMemo(() => ({ tenantId, moduleId: MODULE_ID, appointmentId: appointment.id }), [tenantId, appointment.id])
  const [paymentUncertain, setPaymentUncertain] = useState(() => hasUnverifiedPayment(scope))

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
      const sale = await findCompletedSale(scope)
      if (!current) return
      if (sale) markUnverifiedPayment(scope, false)
      const unresolved = !sale && hasUnverifiedPayment(scope)
      setPaymentUncertain(unresolved)
      // PATCH completion already reconciles packages and returns the refreshed row.
      // Historical reopen and newly created completed rows still require the targeted check.
      const resolved = sale || unresolved || reconciled ? row : await reconcileCheckoutAppointment(row, { requireConfirmed: appointment.reconciliationPending === true })
      if (current) {
        const totals = appointmentCheckoutTotals(resolved, options)
        setState({ appointment: resolved, totals, sale })
        setSplits([{ method: 'dinheiro', amount: totals.total.toFixed(2) }, { method: 'pix', amount: '' }])
      }
    }
    read().catch(error => { if (current) setLookupError(error?.message || 'Não foi possível conferir este atendimento.') })
    return () => { current = false }
  }, [appointment, attempt, scope, options, reconciled])

  function close() { if (!inFlight.current) onClose() }

  async function verifyPayment() {
    setPaymentUncertain(true)
    try {
      const sale = await findCompletedSale(scope)
      // Empty now is not proof that a request whose connection dropped can't
      // still commit. Only a persisted sale can close this uncertain path.
      if (sale) {
        markUnverifiedPayment(scope, false)
        setState(value => ({ ...value, sale }))
        setPaymentUncertain(false)
      }
    } catch {
      // Leave the payment form locked; the next attempt only reads the sale.
    }
  }

  async function checkAgain() {
    if (inFlight.current) return
    inFlight.current = true
    setCheckingOut(true)
    try {
      await verifyPayment()
    } finally {
      inFlight.current = false
      setCheckingOut(false)
    }
  }

  async function checkout() {
    if (inFlight.current || !state || state.sale || !state.totals.total
      || paymentUncertain || hasUnverifiedPayment(scope)) return
    inFlight.current = true
    markUnverifiedPayment(scope, true)
    setCheckingOut(true)
    setCheckoutError('')
    try {
      const result = await submitAppointmentPayment({ ...scope, totals: state.totals,
        paymentMethod, splitEnabled, splits, notes: 'Fechamento confirmado na Agenda' })
      // An idempotent response may refer to another tab's sale and method.
      if (result.idempotent || !result.payment_method) await verifyPayment()
      else {
        markUnverifiedPayment(scope, false)
        setState(value => ({ ...value, sale: { id: result.sale_id,
          created_at: new Date().toISOString(), payment_method: result.payment_method } }))
      }
    } catch (error) {
      if (checkoutRejectedBeforeWrite(error)) {
        markUnverifiedPayment(scope, false)
        setCheckoutError(error?.message || 'Não foi possível confirmar o pagamento.')
      } else {
        await verifyPayment()
      }
    } finally {
      inFlight.current = false
      setCheckingOut(false)
    }
  }

  return createPortal(
    <dialog ref={dialog} aria-label="Pagamento do atendimento" onCancel={event => { event.preventDefault(); close() }}
      className={cardClasses({ className: 'theme-petshop-modal m-auto w-[min(94vw,36rem)] max-h-[90vh] overflow-auto p-4 text-text backdrop:bg-black/60' })}>
      <header className="mb-3 flex items-center justify-between gap-2">
        <h2 className="text-base font-bold">Pagamento do atendimento</h2>
        <button type="button" className="btn btn-secondary" onClick={close} disabled={checkingOut}>Fechar</button>
      </header>
      {lookupError ? <div role="alert">{lookupError} <button className="btn btn-secondary" onClick={() => setAttempt(n => n + 1)}>Tentar novamente</button></div>
        : !state ? <p role="status">Conferindo pagamento…</p>
          : paymentUncertain ? <div role="alert">
            O servidor não confirmou o pagamento. Não receba novamente até conferir o lançamento no caixa.
            <button type="button" className="btn btn-secondary" onClick={checkAgain} disabled={checkingOut}>
              {checkingOut ? 'Conferindo…' : 'Conferir novamente'}
            </button>
          </div>
          : <fieldset disabled={checkingOut} className="min-w-0"><AppointmentFinanceCard {...state} active highlighted={false} checkingOut={checkingOut}
            paymentMethod={paymentMethod} splitEnabled={splitEnabled} splits={splits} error={checkoutError} onClose={close}
            onPaymentMethod={method => { setSplitEnabled(false); setPaymentMethod(method) }} onSplitEnabled={setSplitEnabled}
            onSplitChange={(index, key, value) => setSplits(items => items.map((item, i) => i === index ? { ...item, [key]: value } : item))}
            onCheckout={checkout} /></fieldset>}
    </dialog>, document.body,
  )
}
