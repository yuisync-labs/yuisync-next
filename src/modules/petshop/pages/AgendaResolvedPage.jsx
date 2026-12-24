import { forwardRef, useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react'
import AgendaPage from './AgendaPage'
import AgendaNotice from './AgendaNotice'
import { useAgendaPresentationScope } from './useAgendaPresentationScope'
import { createPortal, flushSync } from 'react-dom'
import { Check, Clock3, Printer, X } from 'lucide-react'
import { useModalDialog } from '../../../components/ui/useModalDialog'
import { AgendaBillingLabel } from '../components/AgendaBillingLabel'
import { appointmentTransportLabel } from '../lib/appointmentOperational'
import { useAppointments } from '../../../shared/hooks/useAppointments'
import { accessReadKey } from '../../../shared/hooks/scopedPendingRead'
import { useAuthCtx } from '../../../context/AuthContext'
import { fmtCurrency } from '../../../lib/supabase'
import { receiptShell, writeAndPrint } from '../../../lib/agendaReceiptPrint'
import {
  appointmentInterval,
  findAgendaCardCandidate,
  isoDate,
  localDateKey,
  moneyNumber,
  normalizeText,
  normalizeTransportOptions,
  slotTimeFromAria,
  transportFeeForMode,
} from './agendaOperationalCore'
import { appointmentCheckoutTotals, completedWithPackage, PACKAGE_COMPLETION_NOTICE } from './appointmentCheckoutFlow'
import AgendaPaymentDialog from './AgendaPaymentDialog'
import { createAgendaDragGeometry, chooseAgendaSlot, agendaScrollStep } from './agendaDragGeometry'
import { agendaMutationScope, indexAgendaCards } from './agendaDomWork'
import './AgendaResolvedPage.css'

const NON_OPERATIONAL_STATUSES = new Set(['cancelado', 'no_show'])
const RESOLVED_CARD = '[data-yuisync-appointment-id], .yuisync-resolved-card'
const DRAG_TITLE = 'Arraste o card para mudar o horario'

// Enhancements belong to the rendered card/scope, not to a single observer
// installation. Reinstalling fresh event handlers must not destroy its toolbar.
function clearCardEnhancement(card) {
  card.querySelector('[data-yuisync-resolved-actions]')?.remove()
  card.classList.remove('yuisync-resolved-card', 'is-movable')
  card.removeAttribute('data-yuisync-appointment-id')
  card.removeAttribute('data-yuisync-movable')
  if (card.title === DRAG_TITLE) card.removeAttribute('title')
  card.parentElement?.classList.remove('yuisync-resolved-outer')
  for (const detail of card.querySelectorAll('.yuisync-resolved-detail-hidden, .yuisync-resolved-native-print-hidden')) {
    detail.classList.remove('yuisync-resolved-detail-hidden', 'yuisync-resolved-native-print-hidden')
  }
}

function clearAgendaEnhancements(root) {
  root.querySelectorAll(RESOLVED_CARD).forEach(clearCardEnhancement)
  root.querySelectorAll('[data-yuisync-resolved-actions], [data-yuisync-print-day]').forEach(node => node.remove())
}

const ICONS = {
  cancel: '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><line x1="6" y1="6" x2="18" y2="18"/><line x1="18" y1="6" x2="6" y2="18"/></svg>',
  print: '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="6 9 6 2 18 2 18 9"/><path d="M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2"/><rect x="6" y="14" width="12" height="8"/></svg>',
  check: '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>',
}

const escapeHtml = (value = '') => String(value ?? '')
  .replace(/&/g, '&amp;')
  .replace(/</g, '&lt;')
  .replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;')
  .replace(/'/g, '&#039;')

function appointmentServiceText(appointment, serviceLabel) {
  const items = Array.isArray(appointment?.service_items) ? appointment.service_items : []
  const names = items
    .map((item) => item?.name || item?.label || item?.service_name || serviceLabel(item?.code || item?.service_type))
    .map((value) => String(value || '').trim())
    .filter(Boolean)
  return names.length > 0 ? names.join(', ') : (serviceLabel(appointment?.service_type) || 'Servico nao informado')
}

function findScrollableAncestor(element) {
  let current = element?.parentElement || null
  while (current && current !== document.body) {
    const style = window.getComputedStyle(current)
    if (/(auto|scroll)/.test(style.overflowY) && current.scrollHeight > current.clientHeight) return current
    current = current.parentElement
  }
  return document.scrollingElement || document.documentElement
}

// One detail sheet for the selected card, never a portal or listener per appointment.
function CompactCardOptions({ appointment, interval, service, status, transportOptions, busy, onClose, onAction }) {
  const dialog = useModalDialog(onClose)
  const pet = appointment.pets || {}
  return createPortal(
    <div className="theme-petshop-modal ys-appt-backdrop" onClick={event => { if (event.target === event.currentTarget) onClose() }}>
      <section ref={dialog} role="dialog" aria-modal="true" aria-label="Detalhes do agendamento"
        className="ys-appt-sheet" tabIndex={-1}>
        <header className="ys-appt-heading">
          <div>
            <p className="ys-appt-eyebrow">Agendamento</p>
            <h2>{pet.pet_name || 'Pet'}</h2>
            <p className="ys-appt-owner"><span>Tutor:</span> {pet.owner_name || 'Cliente'}</p>
          </div>
          <button type="button" className="ys-appt-close" aria-label="Fechar" title="Fechar" onClick={onClose}><X aria-hidden="true" size={18}/></button>
        </header>
        <div className="ys-appt-meta">
          <span className="ys-appt-time"><Clock3 aria-hidden="true" size={15}/>{interval}</span>
          <span className="ys-appt-status">{status}</span>
        </div>
        <dl className="ys-appt-facts">
          <div className="ys-appt-service"><dt>Serviço</dt><dd>{service}</dd></div>
          <div><dt>Responsável</dt><dd>{appointment.responsible_staff_name || 'Não informado'}</dd></div>
          <div><dt>Transporte</dt><dd>{appointmentTransportLabel(appointment.transport_mode || appointment.motodog?.mode || 'cliente_leva')}</dd></div>
          <div className="ys-appt-value"><dt>Valor</dt><dd><AgendaBillingLabel appointment={appointment} transportOptions={transportOptions}/></dd></div>
        </dl>
        <footer className="ys-appt-actions">
          {appointment.status !== 'concluido' && <button type="button" className="ys-appt-cancel" aria-label="Cancelar agendamento" onClick={() => onAction('cancel')}>Cancelar</button>}
          <button type="button" className="ys-appt-print" aria-label="Imprimir agendamento" onClick={() => onAction('print')}><Printer aria-hidden="true" size={16}/>Imprimir</button>
          {appointment.status !== 'concluido' && <button type="button" className="ys-appt-complete" aria-label="Concluir agendamento" disabled={busy} onClick={() => onAction('complete')}><Check aria-hidden="true" size={17}/>Concluir</button>}
        </footer>
      </section>
    </div>, document.body)
}

// Keep open/close local: opening a sheet must not remount the operational toolbar on every card.
const CompactOptionsHost = forwardRef(function CompactOptionsHost({ appointments, scope, serviceLabel, statusBadge,
  transportOptions, busy }, ref) {
  const [options, setOptions] = useState(null)
  useImperativeHandle(ref, () => (id, card) => setOptions({ id, card, scope }), [scope])
  const selected = options?.scope === scope && appointments.find(item => String(item.id) === options.id)
  if (!selected) return null
  return <CompactCardOptions appointment={selected} interval={appointmentInterval(selected)}
    service={appointmentServiceText(selected, serviceLabel)} status={statusBadge(selected.status).label}
    transportOptions={transportOptions} busy={busy} onClose={() => setOptions(null)}
    onAction={action => {
      // Dispatch the same toolbar click: grooming machine prompt, confirmation,
      // reconciliation/payment, printing and their guards all stay on the native path.
      const card = options.card
      flushSync(() => setOptions(null))
      if (card?.isConnected && card.dataset.yuisyncAppointmentId === String(selected.id)) {
        card.querySelector(`[data-yuisync-resolved-actions] [data-yuisync-action="${action}"]`)?.click()
      }
    }}/>
})

function ResolvedAgendaOperations({ onOpenPayment, selectedDate, agendaPeriod, refreshVersion }) {
  const { storeSettings, activeTenantId, session, profile } = useAuthCtx()
  const accessKey = accessReadKey('appointments', activeTenantId, 'petshop', profile)
  const {
    appointments,
    loading,
    error,
    load,
    update,
    updateStatus,
    serviceLabel,
    statusBadge,
  } = useAppointments()
  // The DOM observer is recreated after each response. Keep its retry budget
  // outside that effect, private to this shop/date, until an explicit refresh.
  const reloadBudget = useMemo(() => ({ attempts: 0, pending: false }), [accessKey, session, selectedDate, agendaPeriod, refreshVersion])
  const [notice, setNotice] = useState('')
  const currentTenant = useRef(activeTenantId)
  currentTenant.current = activeTenantId
  const { scope: presentationScope, current: currentPresentationScope } = useAgendaPresentationScope()
  const openOptions = useRef(null)
  const completingRef = useRef(false)
  const [completingId, setCompletingId] = useState('')
  const dragRef = useRef(null)
  const lastDragAtRef = useRef(0)
  // Scoped to the shop/day. Do not let a late network response paint another schedule.
  const pendingMoves = useMemo(() => new Map(), [accessKey, session, selectedDate, agendaPeriod, presentationScope])
  useEffect(() => {
    setNotice('')
    return () => {
      for (const receipt of pendingMoves.values()) receipt.clear()
      pendingMoves.clear()
    }
  }, [pendingMoves])
  const transportOptions = useMemo(() => normalizeTransportOptions(storeSettings), [storeSettings])

  const operationalAppointments = useMemo(() => (
    (appointments || [])
      .filter((appointment) => !appointment.tenant_id || appointment.tenant_id === activeTenantId)
      .filter((appointment) => !NON_OPERATIONAL_STATUSES.has(appointment.status))
      .filter((appointment) => localDateKey(appointment.scheduled_at) === selectedDate)
      .sort((left, right) => {
        const leftFinished = left.status === 'concluido' ? 1 : 0
        const rightFinished = right.status === 'concluido' ? 1 : 0
        return (leftFinished - rightFinished) || (new Date(left.scheduled_at) - new Date(right.scheduled_at))
      })
  ), [appointments, selectedDate, activeTenantId])

  useEffect(() => {
    if (agendaPeriod === 'day') void load({ date: selectedDate })
  }, [load, selectedDate, refreshVersion, agendaPeriod])

  const printAppointment = useCallback((appointment) => {
    const pet = appointment?.pets || {}
    const status = statusBadge(appointment.status).label
    const title = appointment.status === 'concluido' ? 'FICHA DE ATENDIMENTO' : 'FICHA DE AGENDAMENTO'
    const responsible = appointment.responsible_staff_name || appointment.responsible_staff_key || 'Nao informado'
    const date = new Date(appointment.scheduled_at || '')
    const dateText = Number.isNaN(date.getTime()) ? 'Nao informada' : date.toLocaleDateString('pt-BR')
    const line = (label, value) => `<div class="line"><strong>${escapeHtml(label)}</strong><span>${escapeHtml(value || 'Nao informado')}</span></div>`
    const content = `
      <div class="details">
        ${line('Status', status)}
        ${line('Tutor', pet.owner_name)}
        ${line('Pet', pet.pet_name)}
        ${line('Raca', pet.breed || pet.species)}
        ${line('Data e hora', `${dateText} - ${appointmentInterval(appointment)}`)}
        ${line('Servico', appointmentServiceText(appointment, serviceLabel))}
        ${line('Resp.', responsible)}
        ${line('Obs.', appointment.notes || 'Nenhuma observacao')}
      </div>
    `
    const opened = writeAndPrint(receiptShell({ storeSettings, title, content }))
    setNotice(opened ? '' : 'O navegador bloqueou a janela de impressao. Libere pop-ups para o YuiSync.')
  }, [serviceLabel, statusBadge, storeSettings])

  const printDay = useCallback(() => {
    const rows = operationalAppointments.map((appointment, index) => {
      const pet = appointment?.pets || {}
      const status = statusBadge(appointment.status).label
      return `
        <section class="appointment">
          <div class="appointment-title"><span>${escapeHtml(`${index + 1}. ${appointmentInterval(appointment)}`)}</span><span>${escapeHtml(status)}</span></div>
          <div class="appointment-line"><strong>${escapeHtml(pet.pet_name || 'Pet')}</strong> - Tutor: ${escapeHtml(pet.owner_name || 'Cliente')}</div>
          <div class="appointment-line">Servico: ${escapeHtml(appointmentServiceText(appointment, serviceLabel))}</div>
          ${appointment.notes ? `<div class="appointment-line">Obs.: ${escapeHtml(appointment.notes)}</div>` : ''}
        </section>
      `
    }).join('')
    const date = new Date(`${selectedDate}T12:00:00`)
    const content = `
      <div class="details">
        <div class="line"><strong>Data</strong><span>${escapeHtml(date.toLocaleDateString('pt-BR'))}</span></div>
        <div class="line"><strong>Total</strong><span>${operationalAppointments.length} agendamento(s)</span></div>
      </div>
      ${rows || '<div class="appointment-line">Nenhum agendamento operacional nesta data.</div>'}
    `
    const opened = writeAndPrint(receiptShell({ storeSettings, title: 'AGENDA DO DIA', content }))
    setNotice(opened ? '' : 'O navegador bloqueou a janela de impressao. Libere pop-ups para o YuiSync.')
  }, [operationalAppointments, selectedDate, serviceLabel, statusBadge, storeSettings])

  const completeAppointment = useCallback(async (appointmentId) => {
    if (completingRef.current) return
    completingRef.current = String(appointmentId)
    setCompletingId(appointmentId)
    setNotice('Concluindo atendimento…')
    try {
      const updated = await updateStatus(appointmentId, 'concluido')
      if (currentPresentationScope.current !== presentationScope || currentTenant.current !== activeTenantId || (updated?.tenant_id && updated.tenant_id !== activeTenantId)) return
      if (!updated) { setNotice(''); return }
      if (updated.reconciliationPending) {
        setNotice('')
        onOpenPayment(updated, { reconciled: false })
        return
      }
      const totals = appointmentCheckoutTotals(updated, transportOptions)
      if (totals.total <= 0.005) {
        if (completedWithPackage(updated, totals)) setNotice(PACKAGE_COMPLETION_NOTICE)
        else printAppointment(updated) // free standalone: preserve the existing receipt action
        return
      }
      setNotice('')
      onOpenPayment(updated, { reconciled: true })
    } catch (error) {
      if (currentPresentationScope.current === presentationScope) setNotice(error?.message || 'Nao foi possivel concluir o agendamento.')
    } finally {
      completingRef.current = false
      setCompletingId('')
    }
  }, [activeTenantId, printAppointment, onOpenPayment, transportOptions, updateStatus, presentationScope, currentPresentationScope])

  const cancelAppointment = useCallback(async (appointmentId) => {
    setNotice('')
    try {
      await updateStatus(appointmentId, 'cancelado')
      setNotice('Agendamento cancelado.')
    } catch (error) {
      setNotice(error?.message || 'Nao foi possivel cancelar o agendamento.')
    }
  }, [updateStatus])

  const moveAppointment = useCallback(async (appointmentId, timeText, staffKey, staffName) => {
    const appointment = operationalAppointments.find((item) => String(item.id) === String(appointmentId))
    if (!appointment || appointment.status === 'concluido' || NON_OPERATIONAL_STATUSES.has(appointment.status)) return
    const match = String(timeText || '').match(/(\d{2}):(\d{2})/)
    if (!match) return

    const [year, month, day] = selectedDate.split('-').map(Number)
    const target = new Date(year, month - 1, day, Number(match[1]), Number(match[2]), 0, 0)
    const current = new Date(appointment.scheduled_at)
    const changesStaff = staffKey !== undefined && staffKey !== (appointment.responsible_staff_key || '')
    if (!Number.isNaN(current.getTime()) && current.getTime() === target.getTime() && !changesStaff) return

    const receipt = pendingMoves.get(String(appointmentId))
    setNotice('Salvando novo horário…')
    try {
      await update(appointmentId, {
        scheduled_at: target.toISOString(),
        ...(Number.isSafeInteger(appointment.version) && appointment.version > 0 ? { expected_move_version: appointment.version } : {}),
        ...(staffKey === undefined ? {} : {
          responsible_staff_key: staffKey || null,
          responsible_staff_name: staffKey ? staffName : null,
        }),
      })
      if (receipt !== pendingMoves.get(String(appointmentId))) return
      setNotice(`Agendamento movido para ${match[1]}:${match[2]}.`)
    } catch (error) {
      if (receipt !== pendingMoves.get(String(appointmentId))) return
      const status = Number(error?.status || error?.statusCode)
      setNotice(status >= 400 && status < 500 && status !== 408
        ? (error?.message || 'Não foi possível mover para este horário.')
        : 'Não foi possível confirmar a mudança. Confira a Agenda antes de tentar novamente.')
    }
  }, [operationalAppointments, selectedDate, update, pendingMoves])

  useEffect(() => {
    const pageRoot = document.querySelector('.page')
    if (!pageRoot) return undefined
    return () => clearAgendaEnhancements(pageRoot)
  }, [pendingMoves])

  useEffect(() => {
    const pageRoot = document.querySelector('.page')
    if (!pageRoot) return undefined
    let syncFrame = 0
    let fullSyncPending = false
    let reloadTimer = 0
    let disposed = false
    let dragMoveFrame = 0
    const endingGhosts = new Map()

    const isDailyAgenda = () => agendaPeriod === 'day'

    const slots = () => dragRef.current?.geometry?.snapshot()

    const clearDropHighlight = () => {
      pageRoot.querySelector('[data-yuisync-drop-active]')?.removeAttribute('data-yuisync-drop-active')
    }

    const setActiveSlot = (slot) => {
      const state = dragRef.current
      if (state?.slot === slot) return
      state?.slot?.removeAttribute('data-yuisync-drop-active')
      if (state) state.slot = null
      if (!slot || !isDailyAgenda()) return
      slot.dataset.yuisyncDropActive = 'true'
      if (state) state.slot = slot
    }

    const stopDragMove = () => {
      if (dragMoveFrame) cancelAnimationFrame(dragMoveFrame)
      dragMoveFrame = 0
    }

    const resetDrag = () => {
      stopDragMove()
      const state = dragRef.current
      if (state?.pointerId != null && state.card?.hasPointerCapture?.(state.pointerId)) {
        state.card.releasePointerCapture(state.pointerId)
      }
      state?.geometry?.dispose()
      dragRef.current?.ghost?.remove()
      dragRef.current?.card?.classList.remove('is-yuisync-pointer-dragging')
      dragRef.current = null
      document.body.style.userSelect = ''
      document.body.classList.remove('yuisync-agenda-is-dragging')
      clearDropHighlight()
    }

    const updateDragVisuals = () => {
      dragMoveFrame = 0
      const state = dragRef.current
      if (!state?.active || !state.ghost) return

      const scroller = state.scrollParent
      const isDocument = scroller === document.scrollingElement || scroller === document.documentElement
      const bounds = isDocument ? { top: 0, bottom: window.innerHeight } : scroller.getBoundingClientRect()
      const delta = agendaScrollStep(state.clientY, bounds.top, bounds.bottom, scroller.scrollTop, scroller.scrollHeight - scroller.clientHeight)
      const before = scroller.scrollTop
      if (delta) scroller.scrollTop += delta

      const slot = chooseAgendaSlot(slots(), state.clientX, state.clientY)
      const left = state.clientX - state.ghostOffsetX
      const top = state.clientY - state.ghostOffsetY
      state.ghost.style.transform = `translate3d(${left}px, ${top}px, 0) scale(1.012)`
      setActiveSlot(slot)
      if (delta && scroller.scrollTop !== before) scheduleDragVisuals()
    }

    const scheduleDragVisuals = () => {
      if (dragMoveFrame) return
      dragMoveFrame = requestAnimationFrame(updateDragVisuals)
    }

    const settleDrop = (state, slot) => {
      stopDragMove()
      state.slot?.removeAttribute('data-yuisync-drop-active')
      if (state.pointerId != null && state.card?.hasPointerCapture?.(state.pointerId)) {
        state.card.releasePointerCapture(state.pointerId)
      }
      state.geometry?.dispose()
      dragRef.current = null
      document.body.style.userSelect = ''
      document.body.classList.remove('yuisync-agenda-is-dragging')

      if (!state.ghost || !slot) {
        state.ghost?.remove()
        state.card?.classList.remove('is-yuisync-pointer-dragging')
        return
      }

      const target = slot.getBoundingClientRect()
      state.ghost.classList.add('is-dropping')
      state.ghost.style.transform = `translate3d(${target.left + 8}px, ${target.top + 2}px, 0) scale(0.98)`
      state.ghost.style.opacity = '0'
      const clearEnding = () => {
        state.ghost?.remove()
        state.card?.classList.remove('is-yuisync-pointer-dragging')
      }
      const timer = window.setTimeout(() => {
        clearEnding()
        endingGhosts.delete(timer)
      }, 120)
      endingGhosts.set(timer, clearEnding)
    }

    const syncModal = () => {
      const serviceInput = document.querySelector('input[aria-label="Buscar servico para adicionar"]')
      const modal = serviceInput?.closest('.modal-box')
      if (!modal) return

      const transportSelect = modal.querySelector('select[aria-label="Transporte do pet"]')
      const totalLabel = [...modal.querySelectorAll('span')].find((element) => normalizeText(element.textContent) === 'valor total')
      const totalCard = totalLabel?.parentElement
      const totalValue = totalCard?.querySelector('strong')
      if (totalCard && totalValue) {
        let target = totalCard.querySelector('[data-yuisync-modal-total]')
        if (!target) {
          target = document.createElement('div')
          target.dataset.yuisyncModalTotal = 'true'
          target.className = 'w-full'
          ;[...totalCard.children].forEach((child) => {
            if (child !== target) child.style.display = 'none'
          })
          totalCard.appendChild(target)
        }
        const serviceTotal = moneyNumber(totalValue.textContent)
        const transportFee = transportFeeForMode(transportOptions, transportSelect?.value || 'cliente_leva')
        target.innerHTML = `
          <div class="space-y-1 text-sm">
            <div class="flex items-center justify-between gap-3 text-muted"><span>Servico</span><strong class="text-text">${fmtCurrency(serviceTotal)}</strong></div>
            <div class="flex items-center justify-between gap-3 text-muted"><span>Transporte</span><strong class="text-text">${fmtCurrency(transportFee)}</strong></div>
            <div class="mt-2 flex items-center justify-between gap-3 border-t border-emerald-500/25 pt-2"><span class="font-black uppercase tracking-wider text-emerald-500">Total</span><strong class="text-xl text-emerald-500">${fmtCurrency(serviceTotal + transportFee)}</strong></div>
          </div>
        `
      }

    }

    const compactCard = (card, trigger) => {
      const transportBlock = [...trigger.querySelectorAll('div')].find((element) => {
        const firstLine = element.querySelector(':scope > p:first-child')
        const text = normalizeText(firstLine?.textContent)
        return text.includes('motodog') || text.includes('cliente traz e busca')
      })
      if (transportBlock) {
        ;[...transportBlock.children].slice(1).forEach((detail) => {
          if (!detail.classList.contains('yuisync-resolved-detail-hidden')) detail.classList.add('yuisync-resolved-detail-hidden')
        })
        if (transportBlock.style.marginTop !== '3px') transportBlock.style.marginTop = '3px'
      }

      const responsible = [...trigger.querySelectorAll('p')]
        .find((element) => normalizeText(element.textContent).startsWith('resp.:'))
      if (responsible && responsible.style.marginTop !== '2px') responsible.style.marginTop = '2px'

      card.querySelectorAll('button').forEach((button) => {
        if (button.closest('[data-yuisync-resolved-actions]')) return
        const label = normalizeText(`${button.getAttribute('aria-label') || ''} ${button.getAttribute('title') || ''}`)
        if (label.includes('imprimir') && !button.classList.contains('yuisync-resolved-native-print-hidden')) button.classList.add('yuisync-resolved-native-print-hidden')
      })
    }

    const actionMarkup = (canCancel, canComplete) => `
      ${canCancel ? '<span data-yuisync-drag-grip aria-hidden="true" class="yuisync-drag-grip" title="Arrastar horário">⠿</span>' : ''}
      ${canCancel ? `<button type="button" data-yuisync-action="cancel" class="yuisync-resolved-action is-cancel" aria-label="Cancelar agendamento" title="Cancelar agendamento">${ICONS.cancel}</button>` : ''}
      <button type="button" data-yuisync-action="print" class="yuisync-resolved-action" aria-label="Imprimir agendamento" title="Imprimir agendamento">${ICONS.print}</button>
      ${canComplete ? `<button type="button" data-yuisync-action="complete" ${completingRef.current ? 'disabled' : ''} class="yuisync-resolved-action is-complete" aria-label="Concluir agendamento" title="Concluir agendamento">${ICONS.check}</button>` : ''}
    `

    const syncCards = () => {
      syncFrame = 0
      const daily = isDailyAgenda()
      if (!daily) {
        clearAgendaEnhancements(pageRoot)
        syncModal()
        return
      }

      const byId = indexAgendaCards(pageRoot)
      let candidates
      const usedCards = new Set()
      const retained = new Set()

      operationalAppointments.forEach((appointment) => {
        const nativeCard = byId.get(String(appointment.id))
        const statusLabel = statusBadge(appointment.status).label
        const trigger = nativeCard?.querySelector(':scope > button.w-full.text-left') || findAgendaCardCandidate(candidates ??= [...pageRoot.querySelectorAll('button.w-full.text-left')], {
          interval: appointmentInterval(appointment),
          petName: appointment?.pets?.pet_name || 'pet',
          statusLabel,
        }, usedCards)
        if (!trigger) return

        const card = nativeCard || trigger.parentElement
        if (!card || !card.classList.contains('relative')) return
        usedCards.add(trigger)
        retained.add(card)

        const movable = appointment.status !== 'concluido' && !NON_OPERATIONAL_STATUSES.has(appointment.status)
        const canComplete = appointment.status !== 'concluido'
        const id = String(appointment.id)
        if (card.dataset.yuisyncAppointmentId !== id) card.dataset.yuisyncAppointmentId = id
        if (card.dataset.yuisyncMovable !== String(movable)) card.dataset.yuisyncMovable = String(movable)
        if (!card.classList.contains('yuisync-resolved-card')) card.classList.add('yuisync-resolved-card')
        if (card.classList.contains('is-movable') !== movable) card.classList.toggle('is-movable', movable)
        if (movable && card.title !== DRAG_TITLE) card.title = DRAG_TITLE
        else if (!movable && card.title === DRAG_TITLE) card.removeAttribute('title')

        const outer = card.parentElement
        if (outer?.classList.contains('absolute') && !outer.classList.contains('yuisync-resolved-outer')) outer.classList.add('yuisync-resolved-outer')

        compactCard(card, trigger)


        let actions = card.querySelector('[data-yuisync-resolved-actions]')
        if (!actions) {
          actions = document.createElement('div')
          actions.dataset.yuisyncResolvedActions = 'true'
          actions.className = 'yuisync-resolved-actions'
          card.appendChild(actions)
        }
        const signature = `${appointment.id}:${movable}:${canComplete}`
        if (actions.dataset.yuisyncSignature !== signature) {
          actions.dataset.yuisyncSignature = signature
          actions.innerHTML = actionMarkup(movable, canComplete)
          if (completingRef.current === String(appointment.id)) actions.querySelector('[data-yuisync-action="complete"]')?.setAttribute('aria-busy','true')
        }
      })

      // A canceled/removed appointment may still have a native DOM card until
      // the corresponding response is reconciled. Never retain its old actions.
      pageRoot.querySelectorAll(RESOLVED_CARD).forEach(card => {
        if (!retained.has(card)) clearCardEnhancement(card)
      })

      const header = pageRoot.querySelector('.page-header')
      if (header && !header.querySelector('[data-yuisync-print-day]')) {
        const button = document.createElement('button')
        button.type = 'button'
        button.dataset.yuisyncPrintDay = 'true'
        button.className = 'btn btn-secondary gap-2'
        button.title = 'Imprimir os agendamentos desta data'
        button.innerHTML = `${ICONS.print}<span>Imprimir dia</span>`
        header.appendChild(button)
      }
      syncModal()
    }

    const scheduleSync = (scope = 'page') => {
      if (scope !== 'modal') fullSyncPending = true
      if (syncFrame) return
      syncFrame = requestAnimationFrame(() => {
        syncFrame = 0
        const needsCards = fullSyncPending
        fullSyncPending = false
        if (needsCards) syncCards()
        else syncModal()
      })
    }

    const scheduleOperationalReload = () => {
      if (!isDailyAgenda() || loading || error || reloadBudget.pending || reloadTimer) return
      if (reloadBudget.attempts >= 2) return
      if (!pageRoot.querySelector('[data-yuisync-native-agenda-card="true"]:not(.yuisync-resolved-card)')) return
      reloadTimer = window.setTimeout(async () => {
        reloadTimer = 0
        if (disposed || reloadBudget.pending || reloadBudget.attempts >= 2) return
        reloadBudget.attempts += 1
        reloadBudget.pending = true
        try {
          await load({ date: selectedDate })
        } finally {
          reloadBudget.pending = false
          if (!disposed) scheduleSync()
        }
      }, 120)
    }

    const onPointerDown = (event) => {
      if (event.button !== 0 || event.isPrimary === false || dragRef.current) return
      if (event.pointerType === 'touch' && !event.target.closest?.('[data-yuisync-drag-grip]')) return
      const card = event.target.closest?.('[data-yuisync-appointment-id]')
      if (!card || card.dataset.yuisyncMovable !== 'true' || pendingMoves.has(card.dataset.yuisyncAppointmentId)) return
      const action = event.target.closest?.('[data-yuisync-action]')
      // On compact touch cards the options button doubles as the dedicated grip.
      // A tap opens options; a completed drag is already suppressed by click capture.
      if (action && !(event.pointerType === 'touch' && action.dataset.yuisyncAction === 'options')) return

      dragRef.current = {
        id: card.dataset.yuisyncAppointmentId,
        card,
        startX: event.clientX,
        startY: event.clientY,
        clientX: event.clientX,
        clientY: event.clientY,
        pointerId: event.pointerId,
        active: false,
        slot: null,
        ghost: null,
        ghostOffsetX: 44,
        ghostOffsetY: 24,
        scrollParent: findScrollableAncestor(card),
      }
    }

    const onPointerMove = (event) => {
      const state = dragRef.current
      if (!state || event.pointerId !== state.pointerId) return
      state.clientX = event.clientX
      state.clientY = event.clientY
      const distance = Math.hypot(event.clientX - state.startX, event.clientY - state.startY)
      if (!state.active && distance < 7) return

      if (!state.active) {
        state.active = true
        state.card.classList.add('is-yuisync-pointer-dragging')
        const rect = state.card.getBoundingClientRect()
        state.ghostOffsetX = Math.min(Math.max(event.clientX - rect.left, 28), Math.max(28, Math.min(rect.width - 28, 64)))
        state.ghostOffsetY = Math.min(Math.max(event.clientY - rect.top, 18), Math.max(18, Math.min(rect.height - 18, 48)))
        const ghost = state.card.cloneNode(true)
        ghost.querySelectorAll('[data-yuisync-resolved-actions], .yuisync-compact-options').forEach((node) => node.remove())
        ghost.classList.remove('is-yuisync-pointer-dragging')
        ghost.classList.add('yuisync-resolved-drag-ghost')
        ghost.setAttribute('aria-hidden','true')
        ghost.inert = true
        ghost.style.width = `${rect.width}px`
        ghost.style.setProperty('--yui-ghost-height', `${Math.min(rect.height, 180)}px`)
        ghost.style.transform = `translate3d(${event.clientX - state.ghostOffsetX}px, ${event.clientY - state.ghostOffsetY}px, 0) scale(1.012)`
        document.body.appendChild(ghost)
        state.ghost = ghost
        // Synthetic events and cancelled touch contacts may no longer be capturable.
        if (state.pointerId != null) {
          try { state.card.setPointerCapture?.(state.pointerId) } catch { /* document handlers remain active */ }
        }
        document.body.style.userSelect = 'none'
        document.body.classList.add('yuisync-agenda-is-dragging')
        state.geometry = createAgendaDragGeometry(pageRoot, scheduleDragVisuals)
      }

      event.preventDefault()
      // A burst of moves schedules one paint/hit-test; release reads final coordinates independently.
      scheduleDragVisuals()
    }

    const onPointerUp = (event) => {
      const state = dragRef.current
      if (!state || event.pointerId !== state.pointerId) return
      if (!state.active) {
        resetDrag()
        return
      }

      event.preventDefault()
      // O requestAnimationFrame da pre-visualizacao pode estar um quadro atrasado.
      // A soltura sempre deve usar a posicao final do ponteiro como fonte de verdade.
      const slot = chooseAgendaSlot(slots(), event.clientX, event.clientY)
      const time = slotTimeFromAria(slot)
      const id = state.id
      lastDragAtRef.current = Date.now()
      settleDrop(state, slot)
      if (!id || !time || pendingMoves.has(id)) return
      // The native grid is owned by the confirmed list. Show a pending footprint at
      // the destination without editing native appointments, capacity, or payments.
      const pet = state.card.querySelector('.yuisync-card-pet')?.textContent?.trim() || ''
      const label = `Salvando ${time}${pet ? ' · ' + pet : ''}…`
      const receipt = { clear() {
        if (slot.dataset.yuisyncPendingId === id) {
          delete slot.dataset.yuisyncPendingId
          delete slot.dataset.yuisyncDropCommitting
        }
        if (state.card.dataset.yuisyncMovePending === id) delete state.card.dataset.yuisyncMovePending
      } }
      pendingMoves.set(id, receipt)
      slot.dataset.yuisyncPendingId = id
      slot.dataset.yuisyncDropCommitting = label
      state.card.dataset.yuisyncMovePending = id
      void moveAppointment(id, time, slot?.dataset.responsibleStaffKey, slot?.dataset.responsibleStaffName).finally(() => {
        receipt.clear()
        if (pendingMoves.get(id) === receipt) pendingMoves.delete(id)
      })
    }

    const onClickCapture = (event) => {
      if (Date.now() - lastDragAtRef.current > 500) return
      if (!event.target.closest?.('[data-yuisync-appointment-id]')) return
      event.preventDefault()
      event.stopPropagation()
    }

    const onClick = (event) => {
      const action = event.target.closest?.('[data-yuisync-action]')
      if (action) {
        event.preventDefault()
        event.stopPropagation()
        const card = action.closest('[data-yuisync-appointment-id]')
        const appointment = operationalAppointments.find((item) => String(item.id) === String(card?.dataset?.yuisyncAppointmentId))
        if (!appointment) return
        if (action.dataset.yuisyncAction === 'options') {
          action.focus({ preventScroll: true })
          openOptions.current?.(String(appointment.id), card)
        }
        if (action.dataset.yuisyncAction === 'cancel') void cancelAppointment(appointment.id)
        if (action.dataset.yuisyncAction === 'print') printAppointment(appointment)
        if (action.dataset.yuisyncAction === 'complete') void completeAppointment(appointment.id)
        return
      }

      if (event.target.closest?.('[data-yuisync-print-day]')) {
        event.preventDefault()
        printDay()
        return
      }

      const serviceOption = event.target.closest?.('[role="listbox"][aria-label="Servicos encontrados"] button')
      if (serviceOption) {
        window.setTimeout(() => {
          if (disposed) return
          const input = document.querySelector('input[aria-label="Buscar servico para adicionar"]')
          input?.blur()
          document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))
          syncModal()
        }, 30)
      } else {
        window.setTimeout(() => { if (!disposed) syncModal() }, 0)
      }
    }

    const onChange = (event) => {
      if (event.target?.matches?.('select[aria-label="Transporte do pet"]')) syncModal()
    }

    const onLocalMutation = (event) => {
      if (!activeTenantId || event.detail?.tenantId !== activeTenantId || event.detail?.moduleId !== 'petshop') return
      reloadBudget.attempts = 0
      if (error && !loading && !reloadBudget.pending && isDailyAgenda()) void load({ date: selectedDate })
      else scheduleOperationalReload() // a valid no-op event need not trigger a React render
    }
    window.addEventListener('yuisync:appointments-sync', onLocalMutation)
    syncCards()
    scheduleOperationalReload()
    const observer = new MutationObserver((records) => {
      let modalChanged = false
      for (const record of records) {
        const scope = agendaMutationScope(record)
        if (scope === 'page') {
          scheduleSync()
          scheduleOperationalReload()
          return
        }
        if (scope === 'modal') modalChanged = true
      }
      if (modalChanged) scheduleSync('modal')
    })
    observer.observe(pageRoot, { childList: true, subtree: true })
    pageRoot.addEventListener('pointerdown', onPointerDown)
    pageRoot.addEventListener('click', onClickCapture, true)
    pageRoot.addEventListener('click', onClick)
    document.addEventListener('pointermove', onPointerMove, { passive: false })
    document.addEventListener('pointerup', onPointerUp, { passive: false })
    const onPointerCancel = event => { if (dragRef.current?.pointerId === event.pointerId) resetDrag() }
    document.addEventListener('pointercancel', onPointerCancel)
    document.addEventListener('change', onChange)

    return () => {
      disposed = true
      for (const [timer, clearEnding] of endingGhosts) {
        window.clearTimeout(timer)
        clearEnding()
      }
      window.removeEventListener('yuisync:appointments-sync', onLocalMutation)
      if (syncFrame) cancelAnimationFrame(syncFrame)
      stopDragMove()
      if (reloadTimer) window.clearTimeout(reloadTimer)
      observer.disconnect()
      pageRoot.removeEventListener('pointerdown', onPointerDown)
      pageRoot.removeEventListener('click', onClickCapture, true)
      pageRoot.removeEventListener('click', onClick)
      document.removeEventListener('pointermove', onPointerMove)
      document.removeEventListener('pointerup', onPointerUp)
      document.removeEventListener('pointercancel', onPointerCancel)
      document.removeEventListener('change', onChange)
      resetDrag()
      // Scope/unmount cleanup is separate; here only release listeners tied to
      // stale closures, timers and gestures. Stable toolbars survive responses.
    }
  }, [activeTenantId, agendaPeriod, loading, error, reloadBudget, cancelAppointment, completeAppointment, pendingMoves, load, moveAppointment, operationalAppointments, printAppointment, printDay, selectedDate, statusBadge, storeSettings?.petshop_service_durations, transportOptions])

  useEffect(() => {
    for (const button of document.querySelectorAll('.page [data-yuisync-action="complete"]')) {
      button.disabled = Boolean(completingId)
      if (completingId && button.closest('[data-yuisync-appointment-id]')?.dataset.yuisyncAppointmentId === String(completingId)) button.setAttribute('aria-busy','true')
      else button.removeAttribute('aria-busy')
    }
  }, [completingId])

  return <>
    <CompactOptionsHost ref={openOptions} appointments={operationalAppointments} scope={pendingMoves}
      serviceLabel={serviceLabel} statusBadge={statusBadge} transportOptions={transportOptions}
      busy={Boolean(completingId)}/>
    <AgendaNotice text={notice} onDismiss={() => setNotice('')}/>
  </>
}

export default function AgendaResolvedPage({ setPage }) {
  const { activeTenantId } = useAuthCtx()
  const { scope: presentationScope, current: currentPresentationScope } = useAgendaPresentationScope()
  const [payment, setPayment] = useState(null)
  const openPayment = useCallback((appointment, { reconciled = false } = {}) => {
    if (currentPresentationScope.current === presentationScope && appointment?.id && activeTenantId && (!appointment.tenant_id || appointment.tenant_id === activeTenantId)) {
      setPayment({ tenantId: activeTenantId, appointment, reconciled, presentationScope })
    }
  }, [activeTenantId, presentationScope, currentPresentationScope])
  useEffect(() => { setPayment(null) }, [presentationScope])
  const [selectedDate, setSelectedDate] = useState(() => new Date())
  const [agendaPeriod, setAgendaPeriod] = useState('day')
  const [refreshVersion, setRefreshVersion] = useState(0)

  return (
    <>
      <AgendaPage
        setPage={setPage}
        selectedDate={selectedDate}
        onSelectDate={setSelectedDate}
        onOpenPayment={openPayment}
        agendaPeriod={agendaPeriod}
        onAgendaPeriodChange={setAgendaPeriod}
        onRefresh={() => setRefreshVersion((version) => version + 1)}
      />
      <ResolvedAgendaOperations onOpenPayment={openPayment} selectedDate={isoDate(selectedDate)} agendaPeriod={agendaPeriod} refreshVersion={refreshVersion} />
      {payment && payment.tenantId === activeTenantId && payment.presentationScope === presentationScope && (
        <AgendaPaymentDialog key={payment.tenantId + ":" + payment.appointment.id} appointment={payment.appointment} reconciled={payment.reconciled} tenantId={payment.tenantId} onClose={() => setPayment(null)} />
      )}
    </>
  )
}
