import AgendaNotice from './AgendaNotice'
import { useAgendaPresentationScope } from './useAgendaPresentationScope'
import { memo, useId, useCallback, useDeferredValue, useMemo, useRef, useState, useEffect, useLayoutEffect } from 'react'
import { createPortal } from 'react-dom'
import {
  Calendar, CalendarPlus, Plus, Search,
  Clock, X, Check, AlertCircle, RefreshCw, Trash2, Edit2, Receipt,
  Scissors, Droplets, Stethoscope, Syringe, PawPrint, ClipboardList,
  CheckCircle, Zap, PartyPopper, XCircle, Play, MapPin, Bike, Wallet
} from 'lucide-react'
import { useAppointments } from '../../../shared/hooks/useAppointments'
import { useClients }         from '../../../shared/hooks/useClients'
import { useAuthCtx }      from '../../../context/AuthContext'
import { Card } from '../../../components/ui'
import { fmtCurrency, todayISO } from '../../../lib/supabase'
import { printThermalReceipt } from '../../../lib/agendaReceiptPrint'
import { usePetshopServiceReader } from '../hooks/usePetshopAdvanced'
import { useSubscriptionReader } from '../hooks/useSubscriptionReader'
import { listAppointmentsCommand } from '../lib/appointmentCommands'
import {
  activeSubscriptionsForClient,
  buildCombinedCatalogUsageSummary,
  packageRoundTripCodes,
} from '../lib/catalogPlanServices'
import { groupPetsByTutor } from '../../../shared/lib/petTutorGroups'
import { serviceIcon } from '../lib/petshopTeam'
import {
  normalizeDeliveryStaff,
  normalizeOperationalStaff,
  PETSHOP_DELIVERY_STAFF_TEMPLATE_KEY,
} from '../../../../shared/petshopOperations'
import './AgendaPage.css'
import { agendaStaffColumns } from './agendaStaffColumns'
import {
  appointmentServiceCodes,
  appointmentServiceGroup,
  appointmentServiceLabel,
  appointmentServiceEligibility,
  calculateAppointmentServiceTotals,
  catalogAppointmentDuration,
  isLegacyGenericBathSeed,
  classifyAppointmentServiceGroup,
  serviceOptionsForAppointmentGroup,
} from '../lib/appointmentServices'
import {
  MANUAL_SLOT_CAPACITY,
  agendaVisualLaneCount,
  appointmentOccupiesManualSlot,
  appointmentTransportAddress,
  appointmentTransportLabel,
  isMotodogTransportMode,
  layoutAgendaOverlapClusters,
} from '../lib/appointmentOperational'
import { normalizeTransportOptions } from './agendaOperationalCore'
import { appointmentCheckoutTotals, appointmentNeedsPayment, completedWithPackage, PACKAGE_COMPLETION_NOTICE } from './appointmentCheckoutFlow'
import { AgendaBillingLabel } from '../components/AgendaBillingLabel'
import { AgendaDateNavigator } from '../components/AgendaDateNavigator'
import { AgendaStaffControls } from '../components/AgendaStaffControls'
import { appointmentPackagePresentation } from '../lib/appointmentBillingPresentation'
import { appointmentRequiresGroomingMachineNumber } from '../lib/groomingMachinePolicy'
import { buildAgendaStats } from '../lib/agendaStats'

// ── Helpers ───────────────────────────────────────────────────────────────────
const asAgendaServices = (services = []) =>
  (Array.isArray(services) ? services : []).map((service) => ({
    ...service,
    value: service.code || service.value,
    label: String(service.name || service.label || service.code || 'Servico').trim(),
    price: Number(service.default_price ?? service.price ?? 0),
    duration: catalogAppointmentDuration(service),
    icon: serviceIcon(service),
    group_type: classifyAppointmentServiceGroup(service),
    active: service.active !== false,
  }))

const SERVICES = []
const EMPTY_SUBSCRIPTIONS = []
// Two to three screens of options at the picker's 13rem viewport; render a fixed
// window even when a large catalog is browsed without a search term.
const SERVICE_PAGE_SIZE = 12

const AGENDA_TABS = [
  { id: 'banho_tosa', label: 'Banho/Tosa', icon: Scissors },
  { id: 'veterinaria', label: 'Veterinária', icon: Stethoscope },
]

const normalizeServiceType = (type = '') =>
  String(type || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()

const compactText = (value = '') => normalizeServiceType(value).trim()
const safeLower = (value = '') => compactText(value)

function filterTutorGroups(groups, query) {
  if (!query) return groups.slice(0, 8)
  return groups.filter((group) => group.pets.some((pet) => safeLower([
    pet.pet_name, pet.owner_name, pet.phone, pet.email, pet.breed, pet.species,
  ].filter(Boolean).join(' ')).includes(query))).slice(0, 8)
}

const getAppointmentServiceGroup = (appointment, services = SERVICES) =>
  appointmentServiceGroup(
    typeof appointment === 'object' ? appointment : { service_type: appointment },
    services,
  )

const serviceOptionsForGroup = (group, services = SERVICES) =>
  serviceOptionsForAppointmentGroup(services || SERVICES, group)

const agendaTimeFormatter = new Intl.DateTimeFormat('pt-BR', { hour: '2-digit', minute: '2-digit' })
const formatAgendaTime = (date) => Number.isFinite(date.getTime()) ? agendaTimeFormatter.format(date) : 'Invalid Date'
const fmtAppointmentInterval = (appt) => {
  if (!appt?.scheduled_at) return '-'
  const start = new Date(appt.scheduled_at)
  const duration = Math.max(15, Number(appt.duration_min || 60))
  const end = new Date(start.getTime() + duration * 60 * 1000)
  return `${formatAgendaTime(start)} - ${formatAgendaTime(end)}`
}

const motodogAddressText = (appt) => appointmentTransportAddress(appt)

const motodogDefaultsFromClient = (client = {}) => {
  const appendUnique = (base, value, separator = ', ') => {
    const cleanValue = String(value || '').trim()
    if (!cleanValue) return base
    if (safeLower(base).includes(safeLower(cleanValue))) return base
    return base ? `${base}${separator}${cleanValue}` : cleanValue
  }

  let address = String(client.owner_address || '').trim()
  address = appendUnique(address, client.address_number)
  address = appendUnique(address, client.address_complement, ' - ')
  if (client.zip_code && !safeLower(address).includes(safeLower(client.zip_code))) {
    address = appendUnique(address, `CEP ${client.zip_code}`, ' - ')
  }

  return {
    transport_address: address,
    transport_neighborhood: String(client.owner_neighborhood || '').trim(),
    transport_city: String(client.owner_city || '').trim(),
    transport_reference: String(client.address_reference || '').trim(),
  }
}

const fillMotodogFromClient = (current, client, { overwrite = false } = {}) => {
  const defaults = motodogDefaultsFromClient(client)
  return Object.fromEntries(Object.entries(defaults).map(([key, value]) => [
    key,
    overwrite ? value : (current[key] || value),
  ]))
}

function MotodogAgendaInfo({ appt, compact = false }) {
  if (!appt?.motodog?.mode) return null
  const address = motodogAddressText(appt)
  const motodog = isMotodogTransportMode(appt.motodog.mode)
  const contactPhone = appt?.pets?.phone || ''
  const contactEmail = appt?.pets?.email || ''
  return (
    <div className={`yuisync-card-transport ${compact ? "mt-1 text-[10px]" : "rounded-lg border border-emerald-500/20 bg-emerald-500/8 px-2.5 py-2 text-[11px]"} ${motodog ? "text-emerald-300" : "text-sky-300"}`}>
      <p className="flex items-center gap-1 font-bold">
        <Bike size={compact ? 10 : 12}/> {appointmentTransportLabel(appt.motodog.mode)}
      </p>
      {motodog && address && (
        <p className="mt-1 flex items-start gap-1 text-muted">
          <MapPin size={compact ? 9 : 11} className="mt-0.5 shrink-0"/>
          <span>{address}</span>
        </p>
      )}
      {motodog && appt.motodog.reference && (
        <p className="mt-1 text-muted">Referencia: {appt.motodog.reference}</p>
      )}
      {motodog && contactPhone && <p className="mt-1 text-muted">Contato: {contactPhone}</p>}
      {motodog && appt.motodog?.staff_name && <p className="mt-1 text-muted">Motoboy: {appt.motodog.staff_name}</p>}
      {motodog && contactEmail && <p className="mt-1 text-muted">E-mail: {contactEmail}</p>}
    </div>
  )
}

const agendaCardTone = (status) => ({
  agendado: 'border-amber-400/35 bg-amber-500/12 text-amber-100',
  confirmado: 'border-blue-400/35 bg-blue-500/12 text-blue-100',
  em_andamento: 'border-violet-400/40 bg-violet-500/14 text-violet-100',
  concluido: 'border-emerald-400/35 bg-emerald-500/12 text-emerald-100',
  cancelado: 'border-red-400/25 bg-red-500/10 text-red-100 opacity-70',
  no_show: 'border-red-400/25 bg-red-500/10 text-red-100 opacity-70',
}[status] || 'border-white/12 bg-white/7 text-text')

const serviceLabelFallbackLegacy = (type = '') =>
  SERVICES.find((service) => service.value === type)?.label || String(type || 'Serviço')

const serviceLabelFallback = (type = '', services = SERVICES) =>
  (services || SERVICES).find((service) => service.value === type)?.label || serviceLabelFallbackLegacy(type)

const STATUSES = [
  { value: 'agendado',      label: 'Agendado'      },
  { value: 'confirmado',    label: 'Confirmado'    },
  { value: 'em_andamento',  label: 'Em andamento'  },
  { value: 'concluido',     label: 'Concluído'     },
  { value: 'cancelado',     label: 'Cancelado'     },
  { value: 'no_show',       label: 'No-show'       },
]

const isoDate = (d) =>
  `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`

const REPEAT_SOURCE_STATUSES = new Set(['agendado', 'confirmado', 'em_andamento', 'concluido'])
const addDays = (d, n) => { const r = new Date(d); r.setDate(r.getDate() + n); return r }
const startOfWeek = (d) => addDays(d, -((d.getDay() + 6) % 7))
const AGENDA_HOURS = Array.from({ length: 10 }, (_, i) => i + 8)
const localDateKey = (value) => value ? isoDate(new Date(value)) : ''
const localHour = (value) => value ? new Date(value).getHours() : -1

const appointmentHourSlotKeys = (appt = {}) => {
  if (!appt?.scheduled_at) return []
  const start = new Date(appt.scheduled_at)
  if (Number.isNaN(start.getTime())) return []

  const cursor = new Date(start)
  cursor.setMinutes(0, 0, 0)

  const duration = Math.max(15, Number(appt.duration_min || 60))
  const end = new Date(start.getTime() + duration * 60 * 1000)
  const expandOverlappingHours = appointmentOccupiesManualSlot(appt)
  const keys = []

  do {
    keys.push(`${localDateKey(cursor)}-${cursor.getHours()}`)
    cursor.setHours(cursor.getHours() + 1)
  } while (expandOverlappingHours && cursor < end)

  return keys
}


const DAILY_SLOT_MINUTES = 10
const DAILY_ROW_HEIGHT = 24

const minutesOfDay = (value) => {
  const date = value instanceof Date ? value : new Date(value)
  if (Number.isNaN(date.getTime())) return 0
  return date.getHours() * 60 + date.getMinutes()
}

const timeFromMinutes = (minutes) => {
  const safe = Math.max(0, Math.min(23 * 60 + 59, Number(minutes || 0)))
  return `${String(Math.floor(safe / 60)).padStart(2, '0')}:${String(safe % 60).padStart(2, '0')}`
}

const appointmentIntervalBounds = (appt = {}) => {
  const start = new Date(appt.scheduled_at)
  if (Number.isNaN(start.getTime())) return null
  const duration = Math.max(15, Number(appt.duration_min || 60))
  return { start, end: new Date(start.getTime() + duration * 60 * 1000) }
}

const fmtInterval = (appt) => fmtAppointmentInterval(appt)

const PT_WEEKDAYS = ['Dom','Seg','Ter','Qua','Qui','Sex','Sáb']
const PT_MONTHS   = ['Janeiro','Fevereiro','Março','Abril','Maio','Junho',
                     'Julho','Agosto','Setembro','Outubro','Novembro','Dezembro']

// ── Modal de Recibo de Serviço ────────────────────────────────────────────────
const escapeReceiptHtml = (value = '') => String(value ?? '')
  .replace(/&/g, '&amp;')
  .replace(/</g, '&lt;')
  .replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;')
  .replace(/'/g, '&#039;')

function ReceiptModal({ appt, onClose, serviceLabel, staffById = new Map() }) {
  const { storeSettings } = useAuthCtx()
  const pet = appt.pets || {}
  const assigned = staffById.get(appt.responsible_staff_key)
  const responsible = assigned?.name || appt.responsible_staff_name || 'Nao informado'
  const scheduled = appt.scheduled_at ? new Date(appt.scheduled_at) : null
  const date = scheduled && !Number.isNaN(scheduled.getTime())
    ? scheduled.toLocaleDateString('pt-BR')
    : 'Nao informada'
  const interval = fmtAppointmentInterval(appt)
  const title = appt.status === 'concluido' ? 'FICHA DE ATENDIMENTO' : 'FICHA DE AGENDAMENTO'

  const handlePrint = () => {
    const printWindow = window.open('', '_blank')
    if (!printWindow) return
    const logoUrl = String(
      storeSettings?.receipt_logo_data_url
      || storeSettings?.store_logo_url
      || storeSettings?.logo_url
      || `${window.location.origin}/brand/quatro-patas-logo-mono.png`,
    )
    const row = (label, value) => `
      <div class="row">
        <div class="label">${escapeReceiptHtml(label)}</div>
        <div class="value">${escapeReceiptHtml(value || 'Nao informado')}</div>
      </div>
    `

    const receiptHtml = `
      <html>
        <head>
          <meta charset="utf-8"/>
          <title>${escapeReceiptHtml(title)}</title>
          <style>
            @page { margin: 0; }
            * { box-sizing: border-box; }
            html, body { width: 80mm; margin: 0; padding: 0; color: #000; background: #fff; }
            body { font-family: Arial, Helvetica, sans-serif; padding: 3mm 0 3mm 2mm; }
            .receipt { width: 64mm; max-width: 64mm; }
            .center { text-align: center; }
            .logo { display: block; width: auto; max-width: 56mm; max-height: 22mm; margin: 0 auto 2.5mm; object-fit: contain; filter: grayscale(1) contrast(2); }
            .title { margin: 3mm 0 2mm; border-top: 1px dashed #000; border-bottom: 1px dashed #000; padding: 1.6mm 0; font-size: 13px; font-weight: 900; }
            .row { display: grid; grid-template-columns: 18mm minmax(0, 1fr); gap: 1.5mm; padding: .8mm 0; border-bottom: 1px dotted #777; font-size: 10.5px; line-height: 1.32; }
            .label { font-size: 9.5px; font-weight: 900; text-transform: uppercase; }
            .value { min-width: 0; font-size: 10.5px; font-weight: 700; white-space: pre-wrap; overflow-wrap: anywhere; }
            .footer { margin-top: 3mm; font-size: 8.5px; line-height: 1.3; }
            @media print { body { position: absolute; inset: 0 auto auto 0; } }
          </style>
        </head>
        <body>
          <main class="receipt">
            <div class="center">
              <img class="logo" src="${escapeReceiptHtml(logoUrl)}" alt="Logo da empresa"/>
              <div class="title">${escapeReceiptHtml(title)}</div>
            </div>
            ${row('Tutor', pet.owner_name)}
            ${row('Pet', pet.pet_name)}
            ${row('Raca', pet.breed || pet.species)}
            ${row('Data e hora', `${date} - ${interval}`)}
            ${row('Servico', serviceLabel(appt))}
            ${row('Resp.', responsible)}
            ${row('Obs.', appt.notes || 'Nenhuma observacao')}
            <div class="footer center">Impresso em ${escapeReceiptHtml(new Date().toLocaleString('pt-BR'))}</div>
          </main>
        </body>
      </html>
    `
    printWindow.document.write(receiptHtml)
    printWindow.document.close()

    let printed = false
    const printWhenReady = () => {
      if (printed) return
      printed = true
      printThermalReceipt(printWindow)
    }
    const images = [...printWindow.document.images]
    const pendingImages = images.filter((image) => !image.complete)
    if (pendingImages.length === 0) {
      window.setTimeout(printWhenReady, 80)
    } else {
      let remaining = pendingImages.length
      const settleImage = () => {
        remaining -= 1
        if (remaining <= 0) window.setTimeout(printWhenReady, 80)
      }
      pendingImages.forEach((image) => {
        image.addEventListener('load', settleImage, { once: true })
        image.addEventListener('error', settleImage, { once: true })
      })
      window.setTimeout(printWhenReady, 1500)
    }
  }

  return createPortal(
    <div className="modal-overlay theme-petshop-modal" onClick={(event) => event.target === event.currentTarget && onClose()}>
      <div className="modal-box max-w-md">
        <div className="modal-header">
          <h2 className="font-display font-bold text-xl text-text">Ficha / comprovante</h2>
          <button type="button" aria-label="Fechar impressao" title="Fechar" onClick={onClose} className="text-muted hover:text-text"><X size={18}/></button>
        </div>
        <div className="modal-body space-y-5">
          <div className="rounded-2xl border border-[var(--border)] bg-card p-5 space-y-3 text-sm">
            <p><span className="text-muted">Tutor:</span> <strong>{pet.owner_name || 'Nao informado'}</strong></p>
            <p><span className="text-muted">Pet:</span> <strong>{pet.pet_name || 'Nao informado'}</strong></p>
            <p><span className="text-muted">Horario:</span> <strong>{date} · {interval}</strong></p>
            <p><span className="text-muted">Servico:</span> <strong>{serviceLabel(appt)}</strong></p>
            <p><span className="text-muted">Responsavel:</span> <strong>{responsible}</strong></p>
            <p><span className="text-muted">Observacoes:</span> <strong>{appt.notes || 'Nenhuma observacao'}</strong></p>
          </div>
          <button onClick={handlePrint} className="btn btn-primary w-full justify-center gap-2 py-3">
            <Receipt size={16}/> Imprimir ficha
          </button>
        </div>
      </div>
    </div>,
    document.body,
  )
}

// ── Modal de Agendamento ──────────────────────────────────────────────────────
export function ApptModal({ appt, onClose, onCreate, onUpdate, onCompleted, onRepeat, repeatNotice, onReceipt, loadPetPackages, onManagePets, pets, services = SERVICES, subscriptions = EMPTY_SUBSCRIPTIONS, staff = [], deliveryStaff = [], transportOptions = [], onSearchClients, onOpenDirectory, onRefreshDirectory, directoryLoading = false, directoryReady, directoryError, appointments = [], slotCapacity = MANUAL_SLOT_CAPACITY }) {
  const isEdit = !!appt?.id
  const repeating = Boolean(appt?.repeatFrom)
  const now = new Date()
  const defaultDate = appt?.date || isoDate(now)
  const defaultTime = appt?.time || `${String(now.getHours() + 1).padStart(2, '0')}:00`
  const scheduledDate = isEdit && appt?.scheduled_at ? new Date(appt.scheduled_at) : null
  const hasValidScheduledDate = scheduledDate && !Number.isNaN(scheduledDate.getTime())
  const serviceGroup = useMemo(() => isEdit
    ? getAppointmentServiceGroup(appt, services)
    : (appt?.serviceGroup || 'banho_tosa'), [isEdit, appt, services])
  const groupOptions = useMemo(() => serviceOptionsForGroup(serviceGroup, services), [serviceGroup, services])
  const existingCodes = useMemo(() => isEdit ? appointmentServiceCodes(appt) : [], [isEdit, appt])
  const serviceOptions = useMemo(() => {
    const existingSnapshots = Array.isArray(appt?.service_items) ? appt.service_items : []
    const legacyOptions = existingCodes.map((code) => {
      const catalogService = (services || SERVICES).find((service) => service.value === code)
      if (catalogService) return catalogService
      const snapshot = existingSnapshots.find((item) => item?.code === code) || {}
      return {
        value: code,
        label: snapshot.name || serviceLabelFallback(code, services),
        price: Number(snapshot.unit_price ?? snapshot.price ?? 0),
        duration: Number(snapshot.duration_min || 60),
        group_type: snapshot.group_type || serviceGroup,
        active: true,
        icon: PawPrint,
      }
    })
    return [...new Map([...groupOptions, ...legacyOptions].map((service) => [service.value, service])).values()]
  }, [services, existingCodes, appt?.service_items, groupOptions, serviceGroup])
  const initialServiceCodes = repeating
    ? appt.repeatCodes.filter((code) => groupOptions.some((service) => service.value === code && !isLegacyGenericBathSeed(service)))
    : existingCodes
  const serviceGroupLabel = serviceGroup === 'veterinaria' ? 'Servicos veterinarios' : 'Servicos de banho/tosa'
  const staffOptions = normalizeOperationalStaff(staff).filter((person) => person.active)
  const deliveryStaffOptions = normalizeDeliveryStaff(deliveryStaff).filter((person) => person.active)

  const [form, setForm] = useState({
    pet_id: isEdit ? appt.pets?.id || appt.pet_id || appt.client_id || '' : appt?.pet_id || '',
    pet_search: '',
    service_codes: initialServiceCodes,
    date: hasValidScheduledDate ? isoDate(scheduledDate) : defaultDate,
    time: hasValidScheduledDate
      ? `${String(scheduledDate.getHours()).padStart(2, '0')}:${String(scheduledDate.getMinutes()).padStart(2, '0')}`
      : defaultTime,
    status: isEdit ? appt.status || 'agendado' : 'agendado',
    notes: isEdit ? appt.notes || '' : '',
    notesFromProfile: !isEdit,
    responsible_staff_key: repeating
      ? staffOptions.find((person) => person.key === appt.responsible_staff_key)?.key || ''
      : appt.responsible_staff_key || '',
    delivery_staff_key: isEdit ? appt.delivery_staff_key || appt.motodog?.staff_key || ''
      : repeating ? deliveryStaffOptions.find((person) => person.key === appt.motodog?.staff_key)?.key || '' : '',
    transport_choice: isEdit || repeating ? 'manual' : 'unset',
    transport_mode: isEdit || repeating ? appt?.motodog?.mode || 'cliente_leva' : 'cliente_leva',
    transport_address: isEdit || repeating ? appt?.motodog?.address || '' : '',
    transport_neighborhood: isEdit || repeating ? appt?.motodog?.neighborhood || '' : '',
    transport_city: isEdit || repeating ? appt?.motodog?.city || '' : '',
    transport_reference: isEdit || repeating ? appt?.motodog?.reference || '' : '',
  })
  const initialEdit = useRef({ id: appt?.id, form })
  const [completionCommitted, setCompletionCommitted] = useState(false)
  const [saving, setSaving] = useState(false)
  const savingRef = useRef(false)
  const [err, setErr] = useState('')
  const [clientPickerOpen, setClientPickerOpen] = useState(() => !form.pet_id)
  const [selectedClient, setSelectedClient] = useState(() => appt?.pets || null)
  const [remoteSearch, setRemoteSearch] = useState(null)
  const [pendingTutorPets, setPendingTutorPets] = useState([])
  const [serviceSearch, setServiceSearch] = useState('')
  const [servicePickerOpen, setServicePickerOpen] = useState(false)
  const [servicePage, setServicePage] = useState(0)
  const serviceListId = useId()
  const serviceListRef = useRef(null)
  const serviceToggleRef = useRef(null)
  const [durationOverride, setDurationOverride] = useState('')
  const clientPickerRef = useRef(null)
  const clientSearchRef = useRef(null)
  const servicePickerRef = useRef(null)
  const serviceSearchRef = useRef(null)

  const set = (key, value) => setForm((current) => ({ ...current, [key]: value }))
  const petSearch = (form.pet_search || '').trim()
  const deferredPetSearch = useDeferredValue(petSearch)
  const searchIsActive = petSearch.length > 0
  useEffect(() => {
    // A blank New form paints without downloading the tenant directory.
    // Typing is sufficient: no "show all" precondition to find any pet.
    if (clientPickerOpen && (searchIsActive || form.pet_id)) void onOpenDirectory?.()
  }, [clientPickerOpen, searchIsActive, form.pet_id, onOpenDirectory])
  const currentRemoteSearch = remoteSearch?.query === petSearch && remoteSearch.source === onSearchClients
    ? remoteSearch
    : null
  const remotePets = currentRemoteSearch?.pets
  const searchingClients = currentRemoteSearch?.loading
  const [petPackageRead, setPetPackageRead] = useState(null)
  const [packageRevision, setPackageRevision] = useState(0)
  const requestedPet = loadPetPackages && serviceGroup === 'banho_tosa' ? form.pet_id : null
  useEffect(() => {
    if (!requestedPet) return
    let active = true
    const refresh = () => { if (document.visibilityState === 'visible') setPackageRevision(n => n + 1) }
    document.addEventListener('visibilitychange', refresh)
    // Defer until the effect has survived a React Strict Mode probe.
    Promise.resolve().then(async () => {
      if (!active) return
      try {
        const rows = await loadPetPackages({ agendaPetId: requestedPet })
        if (active) setPetPackageRead({ pet: requestedPet, loader: loadPetPackages, revision: packageRevision, rows })
      } catch {
        if (active) setPetPackageRead({ pet: requestedPet, loader: loadPetPackages, revision: packageRevision, error: true })
      }
    })
    return () => { active = false; document.removeEventListener('visibilitychange', refresh) }
  }, [loadPetPackages, requestedPet, packageRevision])
  const currentRead = requestedPet && petPackageRead?.pet === requestedPet && petPackageRead.loader === loadPetPackages && petPackageRead.revision === packageRevision ? petPackageRead : null
  const packagePending = Boolean(requestedPet && !currentRead)
  const packageFailed = Boolean(requestedPet && currentRead?.error)
  const currentPackageRows = requestedPet ? currentRead?.rows : subscriptions
  const activeSubscriptions = useMemo(
    () => activeSubscriptionsForClient(currentPackageRows, form.pet_id),
    [currentPackageRows, form.pet_id],
  )
  const packageUsage = useMemo(
    () => buildCombinedCatalogUsageSummary(activeSubscriptions, services),
    [activeSubscriptions, services],
  )
  const availablePackageUsage = packageUsage.filter((item) => item.remaining > 0)
  const packageServiceEntries = useMemo(() => packageUsage.filter((item) => (
    item.service_kind === 'catalog'
    && item.catalog_service
    && item.catalog_service.group_type === serviceGroup
    && Number(item.remaining || 0) > 0
  )), [packageUsage, serviceGroup])
  const packageServiceCodes = useMemo(
    () => new Set(packageServiceEntries.map((item) => String(item.service_code || item.service_type))),
    [packageServiceEntries],
  )
  const packageTransport = useMemo(
    () => packageUsage.find((item) => item.service_kind === 'transport' || item.service_type === 'motodog') || null,
    [packageUsage],
  )
  const roundTripCodes = useMemo(() => packageRoundTripCodes(activeSubscriptions), [activeSubscriptions])
  const roundTripTariff = transportOptions.find((option) => option.id === 'buscar_e_levar' && option.active !== false)?.fee
  const packageNames = useMemo(() => [...new Set(activeSubscriptions
    .map((subscription) => subscription.subscription_plans?.name)
    .filter(Boolean))], [activeSubscriptions])
  const packageName = activeSubscriptions.length > 1
    ? `${activeSubscriptions.length} pacotes ativos`
    : packageNames[0] || 'Pacote ativo'
  const serviceTotals = useMemo(() => {
    const totals = calculateAppointmentServiceTotals(form.service_codes, serviceOptions)
    const packageAdjustedPrice = totals.services.reduce((sum, service) => (
      sum + (packageServiceCodes.has(String(service.value)) ? 0 : Number(service.price || 0))
    ), 0)
    return { ...totals, price: packageAdjustedPrice }
  }, [form.service_codes, serviceOptions, packageServiceCodes])
  // Note-only edits keep the booked interval, even if the catalog changed.
  const sameBookedServices = isEdit && existingCodes.length === form.service_codes.length
    && existingCodes.every((code) => form.service_codes.includes(code))
  const displayedTotal = durationOverride || (sameBookedServices && appt.duration_min) || serviceTotals.duration || ''
  const effectiveDuration = Math.max(10, Number(displayedTotal))
  const availableServiceOptions = useMemo(() => {
    if (!servicePickerOpen) return []
    const query = safeLower(serviceSearch)
    const selectedCodes = new Set(form.service_codes.map(String))
    return serviceOptions
      .filter((service) => !selectedCodes.has(String(service.value)) && !isLegacyGenericBathSeed(service))
      .filter((service) => !query || safeLower([service.label, service.value].filter(Boolean).join(' ')).includes(query))
      .sort((left, right) => {
        const packagePriority = Number(packageServiceCodes.has(String(right.value))) - Number(packageServiceCodes.has(String(left.value)))
        if (packagePriority !== 0) return packagePriority
        return String(left.label || '').localeCompare(String(right.label || ''), 'pt-BR')
      })
  }, [servicePickerOpen, serviceOptions, form.service_codes, serviceSearch, packageServiceCodes])
  const lastServicePage = Math.max(0, Math.ceil(availableServiceOptions.length / SERVICE_PAGE_SIZE) - 1)
  const shownServicePage = Math.min(servicePage, lastServicePage)
  const serviceOffset = shownServicePage * SERVICE_PAGE_SIZE
  const visibleServiceOptions = availableServiceOptions.slice(serviceOffset, serviceOffset + SERVICE_PAGE_SIZE)
  const changeServicePage = (page) => {
    setServicePage(page)
    requestAnimationFrame(() => {
      const list = serviceListRef.current
      if (!list) return
      list.scrollTop = 0
      ;(list.querySelector('button:not(:disabled)') || list).focus({ preventScroll: true })
    })
  }
  const servicePickerKeys = (event) => {
    if (event.key === 'Escape' && servicePickerOpen) {
      event.preventDefault()
      event.stopPropagation()
      setServicePickerOpen(false)
      serviceToggleRef.current?.focus()
      return
    }
    if (!servicePickerOpen || !['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return
    const list = serviceListRef.current
    if (!list) return
    const atInput = event.target === serviceSearchRef.current
    if (!list.contains(event.target) && !atInput) return
    if (atInput && ['Home', 'End'].includes(event.key)) return
    const options = Array.from(list.querySelectorAll('button:not(:disabled)'))
    if (!options.length) return
    const i = options.indexOf(event.target)
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? options.length - 1
      : event.key === 'ArrowDown' ? Math.min(i + 1, options.length - 1) : (i < 0 ? options.length - 1 : Math.max(i - 1, 0))
    event.preventDefault()
    options[next].focus()
  }
  const localTutorGroups = useMemo(() => groupPetsByTutor(pets), [pets])
  const [pendingGroupKey, setPendingGroupKey] = useState(null)
  const displayingPartialGroup = pendingTutorPets.length > 0 && Boolean(pendingGroupKey)
  const listedGroup = displayingPartialGroup ? localTutorGroups.find(g => g.key === pendingGroupKey) : null
  const visibleTutorPets = listedGroup?.pets || (displayingPartialGroup ? [] : pendingTutorPets)
  const query = safeLower(deferredPetSearch)
  const localMatches = useMemo(() => filterTutorGroups(localTutorGroups, query), [localTutorGroups, query])
  const filteredTutorGroups = useMemo(() => {
    if (!remotePets?.length) return localMatches
    const unique = new Map([...(pets || []), ...remotePets].map((pet) => [pet.id, pet]))
    return filterTutorGroups(groupPetsByTutor([...unique.values()]), query)
  }, [localMatches, pets, remotePets, query])
  const selectedPet = useMemo(() => (
    (selectedClient?.id === form.pet_id ? selectedClient : null)
    || (pets || []).find((pet) => pet.id === form.pet_id)
    || (appt?.pets?.id === form.pet_id ? appt.pets : null)
  ), [selectedClient, pets, form.pet_id, appt?.pets])
  useEffect(() => {
    if (!selectedPet?.id) return
    const petNotes = String(selectedPet.notes || '').trim()
    setForm((current) => current.notesFromProfile && current.pet_id === selectedPet.id && current.notes !== petNotes
      ? { ...current, notes: petNotes }
      : current)
  }, [selectedPet?.id, selectedPet?.notes])

  const selectedTutorPets = useMemo(() => {
    if (!form.pet_id) return []
    const unique = new Map()
    ;[...(pets || []), ...(remotePets || []), selectedClient].filter(Boolean).forEach((pet) => unique.set(pet.id, pet))
    const group = groupPetsByTutor([...unique.values()]).find((item) => item.pets.some((pet) => pet.id === form.pet_id))
    return group?.pets || []
  }, [pets, remotePets, selectedClient, form.pet_id])

  useEffect(() => {
    if (!clientPickerOpen || directoryLoading || directoryReady === true || !onSearchClients || petSearch.length < 2 || deferredPetSearch !== petSearch || localMatches.length) {
      setRemoteSearch(null)
      return
    }

    const search = { query: petSearch, source: onSearchClients }
    setRemoteSearch({ ...search, loading: true })
    let active = true
    const timer = setTimeout(async () => {
      try {
        const results = await onSearchClients(petSearch, { limit: 20 })
        if (active) setRemoteSearch({ ...search, pets: results || [] })
      } catch (searchError) {
        if (!active) return
        setRemoteSearch(null)
        console.warn('Falha ao buscar clientes da agenda:', searchError)
      }
    }, 350)

    return () => {
      active = false
      clearTimeout(timer)
    }
  }, [clientPickerOpen, directoryLoading, directoryReady, deferredPetSearch, localMatches.length, onSearchClients, petSearch])

  useEffect(() => {
    if (!clientPickerOpen && !servicePickerOpen) return undefined
    const closePicker = (event) => {
      if (clientPickerOpen && clientPickerRef.current && !clientPickerRef.current.contains(event.target)) {
        setClientPickerOpen(false)
      }
      if (servicePickerOpen && servicePickerRef.current && !servicePickerRef.current.contains(event.target)) {
        setServicePickerOpen(false)
      }
    }
    document.addEventListener('mousedown', closePicker)
    return () => document.removeEventListener('mousedown', closePicker)
  }, [clientPickerOpen, servicePickerOpen])

  const openClientPicker = () => {
    setPendingTutorPets([])
    setClientPickerOpen(true)
    requestAnimationFrame(() => clientSearchRef.current?.focus())
  }

  const selectClient = (pet) => {
    if (pet.id !== form.pet_id) setPetPackageRead(null)
    else if (requestedPet) setPackageRevision(n => n + 1) // explicit reselection: another desk may have used the credit
    setForm((current) => {
      const next = { ...current, pet_id: pet.id, pet_search: '' }
      if (current.pet_id === pet.id) return next
      // Reassign the note together with the pet, never after a separate render/save.
      // Keep text entered before the first pick; it was not tied to another pet.
      if (current.pet_id || current.notesFromProfile) {
        next.notes = String(pet.notes || '').trim()
        next.notesFromProfile = true
      }
      if (isEdit) return isMotodogTransportMode(current.transport_mode)
        ? { ...next, ...fillMotodogFromClient(current, pet, { overwrite: true }) }
        : next
      const eligible = packageRoundTripCodes(activeSubscriptionsForClient(subscriptions, pet.id))
      return withPackageTransport({
        ...next, transport_choice: 'unset', transport_mode: 'cliente_leva', delivery_staff_key: '',
        ...motodogDefaultsFromClient({}),
      }, current.service_codes, eligible, pet)
    })
    setSelectedClient(pet)
    setPendingTutorPets([])
    setErr('')
    setClientPickerOpen(false)
  }

  const selectTutor = (group) => {
    const tutorPets = Array.isArray(group?.pets) ? group.pets : []
    if (tutorPets.length === 1 && !directoryLoading && !directoryError) {
      selectClient(tutorPets[0])
      return
    }
    setPendingGroupKey(localTutorGroups.some(g => g.key === group.key) ? group.key : null)
    setPendingTutorPets(tutorPets)
    set('pet_search', '')
  }

  const openServicePicker = () => {
    setServicePage(0)
    setServicePickerOpen(true)
    requestAnimationFrame(() => serviceSearchRef.current?.focus())
  }

  // Derive an editable default only while the selected service is covered by
  // a package with a remaining round trip. Never turn an ordinary booking
  // into a paid ride or overwrite the operator's explicit choice.
  function withPackageTransport(current, codes, eligible = roundTripCodes, pet = selectedPet) {
    const next = { ...current, service_codes: codes }
    if (isEdit || current.transport_choice === 'manual') return next
    if (codes.some((code) => eligible.has(code))) {
      return { ...next, transport_mode: 'buscar_e_levar', transport_choice: 'package',
        ...fillMotodogFromClient(current, pet || {}) }
    }
    if (current.transport_choice !== 'package') return next
    return { ...next, transport_mode: 'cliente_leva', transport_choice: 'unset', delivery_staff_key: '' }
  }

  // A preselected service may be present before its scoped package request
  // returns. Apply the covered round-trip only if the operator hasn't chosen.
  useEffect(() => {
    if (!currentRead || currentRead.error || isEdit) return
    setForm(current => current.pet_id === currentRead.pet && current.transport_choice !== 'manual'
      ? withPackageTransport(current, current.service_codes, roundTripCodes, selectedPet)
      : current)
  }, [currentRead, isEdit, roundTripCodes, selectedPet])

  const addService = (serviceCode) => {
    setForm((current) => withPackageTransport(current, [...new Set([...current.service_codes, serviceCode])]))
    setServiceSearch('')
    setServicePickerOpen(false)
    setErr('')
  }

  const addPackageServices = () => {
    const codes = packageServiceEntries.map((item) => String(item.service_code || item.service_type)).filter(Boolean)
    if (!codes.length) return setErr('O pacote ativo não possui serviço disponível nesta aba.')
    setForm((current) => withPackageTransport(current, [...new Set([...current.service_codes, ...codes])]))
    setServiceSearch('')
    setServicePickerOpen(false)
    setErr('')
  }

  const removeService = (serviceCode) => {
    setForm((current) => withPackageTransport(current, current.service_codes.filter((code) => code !== serviceCode)))
    setErr('')
  }

  async function handleSubmit() {
    if (completionCommitted || savingRef.current || packagePending || packageFailed) return
    if (form.transport_choice === 'package') return setErr('Confirme a tarifa do MotoDog sugerido ou escolha Cliente traz e busca.')
    if (!form.pet_id) return setErr('Selecione um cliente/pet')
    if (!form.service_codes.length) return setErr('Selecione pelo menos um servico')
    if (!form.date) return setErr('Informe a data')
    if (!form.time) return setErr('Informe o horario')
    if (!serviceTotals.services.length) return setErr('Os servicos selecionados nao estao mais disponiveis')
    const incompatible = serviceTotals.services.find((service) => !appointmentServiceEligibility(service, selectedPet).eligible)
    if (incompatible) return setErr(`${incompatible.label}: ${appointmentServiceEligibility(incompatible, selectedPet).reason}. Confira o peso e a espécie no cadastro do pet.`)

    const candidateStart = new Date(`${form.date}T${form.time}:00`)
    if (Number.isNaN(candidateStart.getTime())) return setErr('Horario invalido')
    if (repeating && (candidateStart.getTime() <= Date.now() || candidateStart <= new Date(appt.repeatFromDate))) {
      return setErr('Escolha um horário futuro, depois do atendimento anterior.')
    }
    const completing = form.status === 'concluido' && appt?.status !== 'concluido'
    if (completing && !window.confirm('O serviço, valores e cliente/pet estão preenchidos corretamente?')) return
    savingRef.current = true
    setSaving(true)
    setErr('')
    try {
      const scheduled_at = candidateStart.toISOString()
      const payload = {
        pet_id: form.pet_id,
        service_type: form.service_codes[0],
        services: form.service_codes.map((code) => ({ code })),
        service_group: serviceGroup,
        scheduled_at,
        duration_min: effectiveDuration,
        price: serviceTotals.price,
        status: repeating ? 'agendado' : form.status,
        notes: form.notes,
        responsible_staff_key: form.responsible_staff_key || null,
        responsible_staff_name: staffOptions.find((person) => person.key === form.responsible_staff_key)?.name || null,
        delivery_staff_key: isMotodogTransportMode(form.transport_mode) ? (form.delivery_staff_key || null) : null,
        delivery_staff_name: isMotodogTransportMode(form.transport_mode) ? deliveryStaffOptions.find((person) => person.key === form.delivery_staff_key)?.name || null : null,
        transport_mode: form.transport_mode || 'cliente_leva',
        transport_label: appointmentTransportLabel(form.transport_mode),
        transport_address: isMotodogTransportMode(form.transport_mode) ? form.transport_address || null : null,
        transport_neighborhood: isMotodogTransportMode(form.transport_mode) ? form.transport_neighborhood || null : null,
        transport_city: isMotodogTransportMode(form.transport_mode) ? form.transport_city || null : null,
        transport_reference: isMotodogTransportMode(form.transport_mode) ? form.transport_reference || null : null,
        source: 'manual',
      }
      // The note belongs to the pet that was visible when editing started.
      // Do not serialize stale catalog prices, services or a lifecycle state
      // merely because the operator typed in the observations field.
      const baseline = initialEdit.current
      const notesOnly = isEdit && baseline.id === appt.id && !durationOverride
        && form.notes !== baseline.form.notes
        && Object.keys(form).every(key => ['notes', 'notesFromProfile', 'pet_search'].includes(key)
          || (key === 'service_codes' ? form[key].length === baseline.form[key].length && form[key].every((v, i) => v === baseline.form[key][i]) : form[key] === baseline.form[key]))
      const change = notesOnly ? {
        notes: form.notes, expected_notes: baseline.form.notes, expected_pet_id: baseline.form.pet_id,
      } : payload
      const saved = isEdit ? await onUpdate(appt.id, change) : await onCreate(payload)
      onClose()
      if (completing && saved?.status === 'concluido') onCompleted?.(saved, { reconciled: isEdit })
    } catch (error) {
      if (error?.completionCommitted) setCompletionCommitted(true)
      setErr(error.message)
    } finally {
      savingRef.current = false
      setSaving(false)
    }
  }

  return createPortal(
    <div className="modal-overlay theme-petshop-modal" onClick={(event) => event.target === event.currentTarget && onClose()}>
      <div className="modal-box max-w-2xl">
        <div className="modal-header">
          <h2 className="font-display font-bold text-xl text-text">
            {repeating ? 'Reagendar próxima data' : isEdit ? 'Editar Agendamento' : 'Novo Agendamento'}
          </h2>
          <button type="button" aria-label="Fechar agendamento" title="Fechar" onClick={onClose} className="text-muted hover:text-text"><X size={18}/></button>
        </div>

        <div className="modal-body">
          <div className="space-y-6">
            {repeating && <p className="text-sm text-muted">Sugestão: 7 dias depois, no mesmo horário. Confira os dados antes de confirmar a nova reserva.</p>}
            {repeating && initialServiceCodes.length < appt.repeatCodes.length && (
              <p className="text-sm text-amber-400">Alguns serviços antigos não estão mais disponíveis. Confira a seleção.</p>
            )}
            <div ref={clientPickerRef} className="bg-card border border-[var(--border)] rounded-2xl p-5 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <label className="inp-label mb-0 flex items-center gap-2"><Plus size={14}/> Selecionar cliente e pet</label>
                {clientPickerOpen && onRefreshDirectory && <button type="button" className="btn btn-ghost btn-sm" disabled={directoryLoading} onClick={onRefreshDirectory}>Atualizar lista de clientes</button>}
                {onManagePets && <button type="button" onClick={onManagePets} className="btn btn-ghost btn-sm"><PawPrint size={13}/> Gerenciar clientes e pets</button>}
              </div>
              {clientPickerOpen && directoryError && <p role="status" className="text-xs text-amber-400">Não foi possível atualizar o cadastro. Tente novamente ou pesquise pelo nome.</p>}
              {!clientPickerOpen && selectedPet ? (
                <button
                  type="button"
                  onClick={openClientPicker}
                  className="w-full rounded-xl border border-amber-400/30 bg-amber-500/10 px-4 py-3 text-left flex items-center justify-between gap-3 hover:bg-amber-500/15 transition-colors"
                >
                  <span className="min-w-0">
                    <span className="block text-sm font-bold text-text [overflow-wrap:anywhere]">{selectedPet.owner_name || 'Cliente sem nome'}</span>
                    <span className="block text-xs text-muted [overflow-wrap:anywhere]">
                      {selectedTutorPets.length > 1
                        ? `Pet selecionado: ${selectedPet.pet_name || 'sem nome'} · ${selectedTutorPets.length} pets no cadastro`
                        : [selectedPet.pet_name, selectedPet.breed || selectedPet.species, selectedPet.phone].filter(Boolean).join(' - ') || 'Cadastro sem pet informado'}
                    </span>
                    {selectedPet.weight_kg != null && <span className="block text-xs text-muted">Peso cadastrado: {Number(selectedPet.weight_kg).toLocaleString('pt-BR', { maximumFractionDigits: 3 })} kg</span>}
                  </span>
                  <span className="text-[11px] font-bold text-amber-400 flex-shrink-0">Alterar</span>
                </button>
              ) : !clientPickerOpen ? (
                <button type="button" onClick={openClientPicker} className="btn btn-secondary w-full justify-center">
                  <Search size={14}/> Buscar cliente ou pet
                </button>
              ) : (
                <div className="space-y-3">
                  <div className="relative">
                    <Search size={14} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-muted"/>
                    <input
                      ref={clientSearchRef}
                      aria-label="Buscar cliente ou pet"
                      className="inp pl-9 py-2 text-xs"
                      placeholder="Buscar cliente, pet ou telefone..."
                      value={form.pet_search}
                      onChange={(event) => set('pet_search', event.target.value)}
                      autoComplete="off"
                    />
                  </div>
                  <div role="listbox" aria-label="Resultados de clientes" className="max-h-64 rounded-xl border border-[var(--border2)] bg-surface/60 overflow-y-auto">
                    {pendingTutorPets.length > 0 ? (
                      <div className="p-3 space-y-2">
                        <div className="flex items-center justify-between gap-3">
                          <div>
                            <p className="text-xs font-bold text-text">Escolha o pet para este agendamento</p>
                            <p className="text-[11px] text-muted">{directoryLoading ? 'Procurando os outros pets deste tutor…' : visibleTutorPets.length ? (visibleTutorPets[0]?.owner_name || 'Cliente') + ' · ' + visibleTutorPets.length + ' pet(s) nesta lista' : 'Nenhum pet disponível neste cadastro.'}</p>
                          </div>
                          <button type="button" onClick={() => setPendingTutorPets([])} className="btn btn-ghost btn-sm">Voltar</button>
                        </div>
                        {visibleTutorPets.map((pet) => (
                          <button
                            type="button"
                            key={pet.id}
                            onClick={() => selectClient(pet)}
                            className="w-full rounded-xl border border-[var(--border2)] px-3 py-2 text-left hover:bg-amber-500/10"
                          >
                            <span className="block text-sm font-bold text-text">{pet.pet_name || 'Pet sem nome'}</span>
                            <span className="block text-[11px] text-muted">{[pet.breed || pet.species, pet.weight_kg ? `${pet.weight_kg} kg` : ''].filter(Boolean).join(' - ')}</span>
                          </button>
                        ))}
                      </div>
                    ) : (
                      <>
                        {filteredTutorGroups.map((group) => {
                          const active = group.pets.some((pet) => form.pet_id === pet.id)
                          const petNames = group.pets.map((pet) => pet.pet_name || 'Pet sem nome').join(', ')
                          return (
                            <button
                              type="button"
                              role="option"
                              aria-selected={active}
                              key={group.key}
                              onClick={() => selectTutor(group)}
                              className={`w-full px-3 py-2 text-left flex items-center justify-between gap-3 border-b border-[var(--border2)] last:border-b-0 transition-colors ${
                                active ? 'bg-amber-500/15 text-text' : 'hover:bg-white/5 text-muted'
                              }`}
                            >
                              <span className="min-w-0">
                                <span className="block text-xs font-bold text-text truncate">{group.owner_name || 'Cliente sem nome'}</span>
                                <span className="block text-[11px] truncate">
                                  {group.pets.length === 1
                                    ? [petNames, group.pets[0]?.breed || group.pets[0]?.species, group.phone].filter(Boolean).join(' - ')
                                    : `${group.pets.length} pets: ${petNames}`}
                                </span>
                              </span>
                              {group.pets.length > 1
                                ? <span className="text-[10px] font-bold text-amber-400">Escolher pet</span>
                                : active && <Check size={14} className="text-amber-400 flex-shrink-0"/>}
                            </button>
                          )
                        })}
                        {(directoryReady || (onSearchClients && !onOpenDirectory && query)) && filteredTutorGroups.length === 0 && !directoryLoading && !directoryError && !searchingClients && (
                          <p className="px-3 py-3 text-xs text-muted">Nenhum cliente encontrado nesta lista. Para verificar cadastros de outro computador, atualize a lista.</p>
                        )}
                      </>
                    )}
                  </div>
                  <p className="text-[11px] text-muted">
                    {directoryLoading ? 'Buscando em todos os cadastros. Os primeiros resultados já podem ser usados.' : searchingClients
                      ? 'Buscando mais clientes...'
                      : deferredPetSearch
                        ? 'Mostrando ate 8 resultados.'
                        : 'Digite um nome, pet ou telefone para refinar a lista.'}
                  </p>
                </div>
              )}
            </div>

            <div ref={servicePickerRef} onKeyDown={servicePickerKeys}>
              <label className="inp-label">{serviceGroupLabel}</label>
              {serviceGroup === 'banho_tosa' && availablePackageUsage.length > 0 && (
                <section data-yuisync-native-package-panel className="mb-3 rounded-2xl border border-emerald-400/35 bg-emerald-500/10 p-4">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div>
                      <p className="text-[10px] font-black uppercase tracking-[0.16em] text-emerald-300">Pacote ativo · prioridade</p>
                      <p className="mt-1 text-base font-black text-text">{packageName}</p>
                      {packageNames.length > 1 && (
                        <p className="mt-1 text-xs text-emerald-200">{packageNames.join(' + ')}</p>
                      )}
                      <p className="mt-1 text-xs text-muted">{selectedPet?.pet_name || 'Pet'} · Tutor: {selectedPet?.owner_name || 'Cliente'}</p>
                    </div>
                    <span className="badge badge-green">Agenda nativa v1</span>
                  </div>
                  <div className="mt-3 flex flex-wrap gap-2">
                    {availablePackageUsage.map((item) => (
                      <span key={item.service_type} className="badge badge-blue">
                        {item.label}: {item.remaining}/{item.total} disponíveis{item.reserved > 0 ? ` · ${item.reserved} reservado(s)` : ''}
                      </span>
                    ))}
                  </div>
                  {packageTransport && Number(packageTransport.remaining || 0) > 0 && (
                    <p className="mt-2 text-xs font-semibold text-sky-300">MotoDog disponível: {packageTransport.remaining}/{packageTransport.total}. Confira a seleção em Transporte do pet antes de salvar.</p>
                  )}
                  {packageServiceEntries.length > 0 ? (
                    <>
                      <button type="button" onClick={addPackageServices} className="btn btn-primary mt-3 w-full justify-center">
                        Usar {packageName}
                      </button>
                      <div className="mt-3 space-y-2">
                        {packageServiceEntries.map((entry) => (
                          <button
                            key={entry.service_type}
                            type="button"
                            onClick={() => addService(String(entry.service_code || entry.service_type))}
                            className="flex w-full items-center gap-3 rounded-xl border border-emerald-500/20 bg-emerald-500/8 px-3 py-2 text-left hover:bg-emerald-500/15"
                          >
                            <CheckCircle size={15} className="shrink-0 text-emerald-300"/>
                            <span className="min-w-0 flex-1">
                              <span className="block truncate text-sm font-bold text-text">{entry.label}</span>
                              <span className="block text-xs text-muted">{entry.remaining} disponível(is) · R$ 0,00</span>
                            </span>
                            <span className="badge badge-green">Pacote</span>
                          </button>
                        ))}
                      </div>
                    </>
                  ) : (
                    <p className="mt-3 rounded-xl border border-amber-500/25 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">O pacote está ativo, mas não possui serviço de banho/tosa disponível neste ciclo.</p>
                  )}
                </section>
              )}
              {packagePending && <p role="status" className="text-xs text-muted">Consultando pacotes deste pet…</p>}
              {packageFailed && <div role="alert" className="mb-3 text-xs text-amber-300">Não foi possível conferir os pacotes deste pet. <button type="button" className="underline" onClick={() => setPackageRevision(n => n + 1)}>Tentar de novo</button></div>}
              {serviceGroup === 'banho_tosa' && selectedPet && !packagePending && !packageFailed && activeSubscriptions.length === 0 && (
                <div className="mb-3 rounded-xl border border-[var(--border2)] bg-white/[0.03] px-4 py-3 text-xs text-muted">
                  <strong className="text-text">{selectedPet.pet_name || 'Este pet'}</strong> não possui pacote ativo. Os serviços selecionados serão cobrados como atendimento avulso.
                </div>
              )}
              {serviceOptions.length === 0 ? (
                <div className="rounded-xl border border-red-500/20 bg-red-500/10 px-4 py-3 text-sm text-red-400">
                  Nenhum servico real esta classificado nesta aba. Revise a area do servico no cadastro.
                </div>
              ) : (
                <div className="space-y-3">
                  <div className="relative">
                    <div className="flex overflow-hidden rounded-xl border border-[var(--border2)] bg-white/5 focus-within:border-amber-400/45 focus-within:ring-2 focus-within:ring-amber-400/10">
                      <button
                        type="button"
                        ref={serviceToggleRef}
                        aria-expanded={servicePickerOpen}
                        aria-controls={servicePickerOpen ? serviceListId : undefined}
                        aria-label="Adicionar outro servico"
                        title="Adicionar servico"
                        onClick={openServicePicker}
                        className="flex w-11 flex-shrink-0 items-center justify-center border-r border-[var(--border2)] text-amber-400 hover:bg-amber-500/10"
                      >
                        <Plus size={17}/>
                      </button>
                      <div className="relative min-w-0 flex-1">
                        <Search size={14} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-muted"/>
                        <input
                          ref={serviceSearchRef}
                          aria-label="Buscar servico para adicionar"
                          className="h-11 w-full bg-transparent pl-9 pr-3 text-sm text-text outline-none placeholder:text-muted"
                          placeholder="Buscar e adicionar servico..."
                          value={serviceSearch}
                          onFocus={() => { if (!servicePickerOpen) setServicePage(0); setServicePickerOpen(true) }}
                          onChange={(event) => {
                            setServicePage(0)
                            setServiceSearch(event.target.value)
                            setServicePickerOpen(true)
                          }}
                          autoComplete="off"
                        />
                      </div>
                    </div>

                    {servicePickerOpen && (
                      <div className="absolute z-30 mt-2 w-full overflow-hidden rounded-xl border border-[var(--border2)] bg-surface shadow-2xl">
                        <div ref={serviceListRef} id={serviceListId} role="listbox" tabIndex={-1} aria-label="Servicos encontrados" className="max-h-52 overflow-y-auto">
                          {visibleServiceOptions.map((service) => {
                            const Icon = service.icon || PawPrint
                            const coveredByPackage = packageServiceCodes.has(String(service.value))
                            const eligibility = appointmentServiceEligibility(service, selectedPet)
                            return (
                              <button
                                key={service.value}
                                type="button"
                                role="option"
                                aria-selected="false"
                                disabled={!eligibility.eligible}
                                onClick={() => addService(service.value)}
                                className={`flex w-full items-center gap-3 border-b border-[var(--border2)] px-3 py-2.5 text-left transition-colors last:border-b-0 disabled:cursor-not-allowed disabled:opacity-60 ${coveredByPackage ? 'bg-emerald-500/10 hover:bg-emerald-500/15' : 'hover:bg-white/7'}`}
                              >
                                <span className="flex h-7 w-7 flex-shrink-0 items-center justify-center rounded-lg bg-amber-500/10 text-amber-400"><Icon size={14}/></span>
                                <span className="min-w-0 flex-1">
                                  <span className="block truncate text-sm font-bold text-text">{service.label}</span>
                                  <span className={`block text-xs ${coveredByPackage ? 'font-semibold text-emerald-300' : 'text-muted'}`}>{coveredByPackage ? 'Pacote · R$ 0,00' : fmtCurrency(service.price)} · {catalogAppointmentDuration(service)} min</span>
                                  {!eligibility.eligible && <span className="block text-xs text-amber-400">{eligibility.reason}</span>}
                                </span>
                                {coveredByPackage ? <span className="badge badge-green">Pacote</span> : <Plus size={15} className="flex-shrink-0 text-amber-400"/>}
                              </button>
                            )
                          })}
                          {availableServiceOptions.length === 0 && (
                            <p className="px-3 py-3 text-xs text-muted">
                              {form.service_codes.length === serviceOptions.length
                                ? 'Todos os servicos desta area ja foram adicionados.'
                                : 'Nenhum servico encontrado nesta busca.'}
                            </p>
                          )}
                        </div>
                        {lastServicePage > 0 && (
                          <div className="flex flex-wrap items-center justify-between gap-x-2 border-t border-[var(--border2)] px-2 text-xs">
                            <button type="button" aria-label="Serviços anteriores" disabled={shownServicePage === 0}
                              className="min-h-11 px-2 font-semibold text-amber-300 disabled:opacity-40"
                              onClick={() => changeServicePage(shownServicePage - 1)}>Anterior</button>
                            <span aria-live="polite" aria-atomic="true" className="text-muted">
                              {serviceOffset + 1}–{serviceOffset + visibleServiceOptions.length} de {availableServiceOptions.length}
                            </span>
                            <button type="button" aria-label="Mostrar mais serviços" disabled={shownServicePage === lastServicePage}
                              className="min-h-11 px-2 font-semibold text-amber-300 disabled:opacity-40"
                              onClick={() => changeServicePage(shownServicePage + 1)}>Mostrar mais</button>
                          </div>
                        )}
                      </div>
                    )}
                  </div>

                  {serviceTotals.services.length > 0 ? (
                    <div className="divide-y divide-[var(--border2)] overflow-hidden rounded-xl border border-[var(--border2)] bg-white/[0.03]">
                      {serviceTotals.services.map((service) => {
                        const Icon = service.icon || PawPrint
                        const displayedDuration = catalogAppointmentDuration(service)
                        return (
                          <div key={service.value} className="flex items-center gap-3 px-3 py-2.5">
                            <Icon size={14} className="flex-shrink-0 text-amber-400"/>
                            <span className="min-w-0 flex-1">
                              <span className="block truncate text-sm font-semibold text-text">{service.label}</span>
                              <span className="block text-xs text-muted">{packageServiceCodes.has(String(service.value)) ? 'Pacote · R$ 0,00' : fmtCurrency(service.price)} · {displayedDuration} min</span>
                            </span>
                            <button
                              type="button"
                              aria-label={`Remover ${service.label}`}
                              title="Remover servico"
                              onClick={() => removeService(service.value)}
                              className="rounded-lg p-1.5 text-muted hover:bg-red-500/10 hover:text-red-400"
                            >
                              <X size={14}/>
                            </button>
                          </div>
                        )
                      })}
                    </div>
                  ) : (
                    <p className="rounded-xl border border-dashed border-[var(--border2)] px-3 py-3 text-xs text-muted">
                      Nenhum servico adicionado. Use a busca acima para selecionar apenas itens cadastrados nesta area.
                    </p>
                  )}
                </div>
              )}
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div>
                <label className="inp-label">Status da visita</label>
                <select aria-label="Status do agendamento" className="inp" disabled={repeating} value={form.status} onChange={(event) => set('status', event.target.value)}>
                  {STATUSES.map((status) => <option key={status.value} value={status.value}>{status.label}</option>)}
                </select>
              </div>
              <div>
                <label className="inp-label">Responsavel pelo servico</label>
                <select aria-label="Responsavel pelo atendimento" className="inp" value={form.responsible_staff_key} onChange={(event) => set('responsible_staff_key', event.target.value)}>
                  <option value="">Sem responsavel</option>
                  {staffOptions.map((person) => (
                    <option key={person.key} value={person.key}>{person.name}</option>
                  ))}
                </select>
              </div>

              <div className="grid grid-cols-2 gap-3 md:col-span-2 bg-surface/80 border border-[var(--border)] rounded-2xl p-5">
                <div>
                  <label className="inp-label">Data reservada</label>
                  <input aria-label="Data do agendamento" className="inp" type="date" value={form.date} onChange={(event) => set('date', event.target.value)}/>
                </div>
                <div>
                  <label className="inp-label">Inicio</label>
                  <input aria-label="Horario do agendamento" className="inp" type="time" value={form.time} onChange={(event) => set('time', event.target.value)}/>
                </div>
              </div>

              <div className="rounded-xl border border-[var(--border)] bg-white/5 px-4 py-3">
                <label className="block text-[11px] font-bold uppercase tracking-wider text-muted">Duracao total (min)</label>
                <input
                  aria-label="Duracao total do agendamento"
                  className="inp mt-2"
                  type="number"
                  min="10"
                  step="1"
                  value={displayedTotal}
                  onChange={(event) => setDurationOverride(event.target.value)}
                />
                <p className="mt-1 text-[10px] text-muted">Duração do catálogo de Serviços. Você pode ajustá-la só para este agendamento.</p>
              </div>
              <div className="rounded-xl border border-emerald-500/20 bg-emerald-500/10 px-4 py-3">
                <span className="block text-[11px] font-bold uppercase tracking-wider text-muted">Valor total</span>
                <strong className="mt-1 block text-lg text-emerald-400">{fmtCurrency(serviceTotals.price)}</strong>
              </div>
            </div>

            <div className="rounded-2xl border border-[var(--border)] bg-surface/70 p-5 space-y-4">
              <div>
                <label className="inp-label">Transporte do pet</label>
                <select
                  aria-label="Transporte do pet"
                  className="inp"
                  value={form.transport_mode}
                  onChange={(event) => {
                    const mode = event.target.value
                    setForm((current) => ({
                      ...current,
                      transport_choice: 'manual',
                      transport_mode: mode,
                      delivery_staff_key: isMotodogTransportMode(mode) ? current.delivery_staff_key : '',
                      ...(isMotodogTransportMode(mode) && selectedPet
                        ? fillMotodogFromClient(current, selectedPet)
                        : {}),
                    }))
                  }}
                >
                  <option value="cliente_leva">Cliente traz e busca</option>
                  <option value="buscar_e_levar">MotoDog - buscar e levar</option>
                  <option value="buscar_e_levar_fora_muriae">MotoDog - buscar e levar (fora de Muriaé)</option>
                  <option value="somente_buscar">MotoDog - somente buscar</option>
                  <option value="somente_levar">MotoDog - somente levar</option>
                </select>
              </div>

              {form.transport_choice === 'package' && (
                <div className="rounded-lg border border-amber-500/30 p-3 text-sm">
                  <p>MotoDog sugerido pelo pacote. O abatimento não está confirmado.
                    {Number.isFinite(roundTripTariff) ? ` Tarifa cadastrada: ${fmtCurrency(roundTripTariff)}.` : ' Confira a tarifa da loja.'}
                  </p>
                  <button type="button" className="btn btn-secondary btn-sm mt-2"
                    onClick={() => { set('transport_choice', 'manual'); setErr('') }}>Usar MotoDog com a tarifa da loja</button>
                  <button type="button" className="btn btn-ghost btn-sm mt-2"
                    onClick={() => { setForm((current) => ({ ...current, transport_choice: 'manual', transport_mode: 'cliente_leva', delivery_staff_key: '' })); setErr('') }}>Cliente traz e busca</button>
                </div>
              )}

              {isMotodogTransportMode(form.transport_mode) && (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3"><div className="md:col-span-2"><label className="inp-label">Motoboy responsavel</label><select className="inp" value={form.delivery_staff_key} onChange={(event) => set('delivery_staff_key', event.target.value)}><option value="">Definir depois</option>{deliveryStaffOptions.map((person) => <option key={person.key} value={person.key}>{person.name}</option>)}</select>{deliveryStaffOptions.length === 0 && <p className="mt-1 text-xs text-amber-400">Cadastre o motoboy em Configuracoes &gt; Geral.</p>}</div>
                  <div className="md:col-span-2">
                    <label className="inp-label">Rua e numero</label>
                    <input className="inp" value={form.transport_address} onChange={(event) => set('transport_address', event.target.value)} placeholder="Rua, numero e complemento"/>
                  </div>
                  <div>
                    <label className="inp-label">Bairro</label>
                    <input className="inp" value={form.transport_neighborhood} onChange={(event) => set('transport_neighborhood', event.target.value)}/>
                  </div>
                  <div>
                    <label className="inp-label">Cidade</label>
                    <input className="inp" value={form.transport_city} onChange={(event) => set('transport_city', event.target.value)}/>
                  </div>
                  <div className="md:col-span-2">
                    <label className="inp-label">Ponto de referencia</label>
                    <input className="inp" value={form.transport_reference} onChange={(event) => set('transport_reference', event.target.value)}/>
                  </div>
                </div>
              )}
            </div>

            <div>
              <label className="inp-label">Instrucoes e especificacoes para o profissional</label>
              <textarea
                aria-label="Observacoes do agendamento"
                className="inp h-24 resize-none p-4"
                placeholder="Ex: alergias, comportamento ou observacoes importantes..."
                value={form.notes}
                onChange={(event) => {
                  const notes = event.target.value
                  setForm((current) => ({ ...current, notes, notesFromProfile: false }))
                }}
              />
              {form.notesFromProfile && selectedPet?.notes && <p className="mt-2 text-xs text-muted">Pré-preenchido com as observações do pet. Você pode complementar sem alterar o cadastro permanente.</p>}
            </div>

            {isEdit && repeatNotice && <p role="status" className="text-sm text-muted">{repeatNotice}</p>}
            {err && (
              <p role="alert" className="text-sm bg-red-500/10 text-red-400 border border-red-500/20 rounded-xl px-4 py-3 flex items-center gap-2">
                <AlertCircle size={14}/> {err}
              </p>
            )}

            <div className="flex flex-wrap gap-3 pt-2">
              {isEdit && appt.status === 'concluido' && (
                <button type="button" onClick={() => onReceipt(appt)} className="btn btn-secondary justify-center">
                  <Receipt size={15}/> Imprimir ficha
                </button>
              )}
              {isEdit && onRepeat && REPEAT_SOURCE_STATUSES.has(appt.status) && (
                <button type="button" disabled={saving} onClick={() => onRepeat(appt)} className="btn btn-secondary justify-center">
                  <CalendarPlus size={15}/> Reagendar próxima data
                </button>
              )}
              <button onClick={onClose} className="btn btn-secondary flex-1 justify-center">Descartar</button>
              <button onClick={handleSubmit} disabled={completionCommitted || saving || packagePending || packageFailed || serviceOptions.length === 0} className="btn btn-primary flex-1 justify-center shadow-lg">
                {saving ? 'Confirmando...' : isEdit ? 'Salvar alteracoes' : 'Confirmar reserva'}
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>,
    document.body,
  )
}

// ── Coluna de Status (Kanban) ──────────────────────────────────────────────────
function KanbanCard({ appt, serviceLabel, statusBadge, onEdit, onStatus, onReceipt, onCompletedAction, needsPayment, services = SERVICES, staffById = new Map(), transportOptions = [] }) {
  const sb = statusBadge(appt.status)
  const assigned = staffById.get(appt.responsible_staff_key)
  return (
    <div className="bg-surface border border-[var(--border)] rounded-xl p-3.5 space-y-2.5 hover:border-amber-500/30 transition-colors">
      <div className="flex items-start justify-between gap-2">
        <div>
          <p className="font-semibold text-text text-sm">{appt.pets?.pet_name || '—'}</p>
          <p className="text-xs text-muted">{appt.pets?.owner_name}</p>
        </div>
        <div className="flex items-center gap-1 mt-0.5">
          {appt.status === 'concluido' && (
            <button type="button" aria-label={appt.reconciliationPending ? 'Conferir atendimento' : needsPayment(appt) ? 'Receber atendimento' : 'Imprimir ficha'} onClick={() => onCompletedAction(appt)} className="text-muted hover:text-emerald-400" title={appt.reconciliationPending ? 'Conferir atendimento' : needsPayment(appt) ? 'Receber e lancar no caixa' : 'Imprimir ficha'}>
              {needsPayment(appt) ? <Wallet size={13}/> : <Receipt size={13}/>}
            </button>
          )}
            <button type="button" aria-label="Editar agendamento" title="Editar" onClick={() => onEdit(appt)} className="text-muted hover:text-amber-400">
            <Edit2 size={13}/>
          </button>
        </div>
      </div>
      <div className="flex items-start gap-2 text-xs text-muted">
        <Clock size={11} className="mt-0.5 flex-shrink-0"/>
        <div>
          <p className="text-amber-400 font-bold leading-none">{fmtInterval(appt)}</p>
          <p className="mt-1 opacity-70 flex items-center gap-1">
             {(() => {
               const firstCode = appointmentServiceCodes(appt)[0]
               const selectedService = (services || SERVICES).find((item) => item.value === firstCode)
               const Icon = selectedService?.icon || PawPrint
               return <><Icon size={10}/> {serviceLabel(appt)}</>
             })()}
          </p>
          <p className={`mt-1 ${assigned ? 'text-muted' : 'text-amber-400'}`}>
            {assigned ? `Resp.: ${assigned.name}` : appt.responsible_staff_name ? `Resp.: ${appt.responsible_staff_name}` : 'Sem responsavel'}
          </p>
        </div>
      </div>
      <MotodogAgendaInfo appt={appt}/>
      {appt.notes && <p className="whitespace-pre-wrap rounded-lg border border-amber-500/20 bg-amber-500/8 px-2.5 py-2 text-xs text-amber-100"><ClipboardList size={12} className="mr-1 inline"/> {appt.notes}</p>}
      <div className="flex items-center justify-between">
        <span className={`badge ${sb.cls} text-[10px]`}>{sb.label}</span>
        <AgendaBillingLabel appointment={appt} transportOptions={transportOptions}/>
      </div>
      {/* Quick status actions */}
      <div className="flex gap-1.5 pt-1">
        {appt.status === 'agendado' && (
          <button onClick={() => onStatus(appt.id, 'confirmado')}
            className="btn btn-success btn-sm flex-1 justify-center text-[10px] py-1">
            <Check size={10}/> Confirmar
          </button>
        )}
        {appt.status === 'confirmado' && (
          <button onClick={() => onStatus(appt.id, 'em_andamento')}
            className="btn btn-secondary btn-sm flex-1 justify-center text-[10px] py-1 gap-1">
            <Play size={10}/> Iniciar
          </button>
        )}
        {appt.status === 'em_andamento' && (
          <button onClick={() => onStatus(appt.id, 'concluido')}
            className="btn btn-success btn-sm flex-1 justify-center text-[10px] py-1">
            ✓ Concluir
          </button>
        )}
        {['agendado','confirmado'].includes(appt.status) && (
          <button type="button" aria-label="Cancelar agendamento" title="Cancelar agendamento" onClick={() => onStatus(appt.id, 'cancelado')}
            className="btn btn-danger btn-sm justify-center text-[10px] py-1 px-2">
            <X size={10}/>
          </button>
        )}
      </div>
    </div>
  )
}

// ── Página Principal ──────────────────────────────────────────────────────────
const EMPTY_TRANSPORT_OPTIONS = []
const AgendaTimelineCard = memo(function AgendaTimelineCard({ appt, fit, assigned, serviceLabel, statusBadge, onEdit, onReceipt, transportOptions }) {
  const sb = statusBadge(appt.status)
  const billingPresentation = appointmentPackagePresentation(appt)
  return (
    <div
      data-yuisync-native-agenda-card="true"
      data-yuisync-card-fit={fit}
      data-yuisync-native-appointment-id={String(appt.id)}
      data-yuisync-card-kind={billingPresentation.cardKind}
      data-yuisync-benefit-state={billingPresentation.benefitState || ''}
      data-yuisync-requires-machine-number={String(appointmentRequiresGroomingMachineNumber(appt))}
      className={`yuisync-agenda-card-surface relative w-full rounded-lg border p-2 text-left shadow-sm ${agendaCardTone(appt.status)}`}
    >
      <button type="button" onClick={() => onEdit(appt)} className="yuisync-card-content w-full text-left">
        <div className="yuisync-card-header flex min-w-0 flex-wrap items-start gap-1">
          <p className="yuisync-card-time shrink-0 whitespace-nowrap text-[10px] font-black leading-tight">{fmtAppointmentInterval(appt)}</p>
          <span className={`yuisync-card-status badge ${sb.cls} max-w-full truncate text-[9px]`}>{sb.label}</span>
        </div>
        <div className="yuisync-card-body min-w-0">
          <p className="yuisync-card-pet truncate text-xs font-bold text-text">{appt.pets?.pet_name || 'Pet'}</p>
          <p className="yuisync-card-tutor truncate text-[11px] font-semibold text-text/90"><span className="yuisync-tutor-prefix">Tutor: </span>{appt.pets?.owner_name || 'Cliente'}</p>
          <div className="yuisync-card-service flex items-center justify-between gap-2 text-[10px] text-muted">
            <span className="truncate">{serviceLabel(appt)}</span>
            <AgendaBillingLabel appointment={appt} transportOptions={transportOptions}/>
          </div>
          <MotodogAgendaInfo appt={appt} compact/>
          <p className={`yuisync-card-responsible truncate text-[10px] ${assigned ? "text-muted" : "text-amber-300"}`}>
            {assigned ? `Resp.: ${assigned.name}` : appt.responsible_staff_name ? `Resp.: ${appt.responsible_staff_name}` : 'Sem responsavel'}
          </p>
        </div>
      </button>
      {fit && (
        <button type="button" data-yuisync-action="options" data-yuisync-drag-grip=""
          aria-label="Opções do agendamento" aria-haspopup="dialog"
          title="Opções do agendamento" className="yuisync-compact-options yuisync-resolved-action">
          <span aria-hidden="true">•••</span>
        </button>
      )}
      {appt.status === 'concluido' && (
        <button
          type="button"
          aria-label="Imprimir ficha do agendamento"
          title="Imprimir ficha 80 mm"
          onClick={() => onReceipt(appt)}
          className="absolute right-1.5 top-1.5 rounded-md bg-black/20 p-1 text-emerald-300 hover:bg-black/35"
        >
          <Receipt size={11}/>
        </button>
      )}
    </div>
  )
})

export const AgendaTimelineView = memo(function AgendaTimelineView({
  days,
  selectedDate,
  appointments,
  serviceLabel,
  statusBadge,
  staffById,
  divideByStaff = false,
  onEdit,
  onReceipt,
  onCompletedAction,
  onRepeat,
  needsPayment,
  onCreateAt,
  onSelectDate,
  slotCapacity = MANUAL_SLOT_CAPACITY,
  transportOptions = EMPTY_TRANSPORT_OPTIONS,
}) {
  const selectedKey = isoDate(selectedDate)
  const isDaily = days.length === 1
  const hours = useMemo(() => {
    if (isDaily) return []
    const appointmentHours = (appointments || [])
      .map((appt) => localHour(appt.scheduled_at))
      .filter((hour) => hour >= 0 && hour <= 23)
    const min = Math.min(AGENDA_HOURS[0], ...(appointmentHours.length ? appointmentHours : [AGENDA_HOURS[0]]))
    const max = Math.max(AGENDA_HOURS[AGENDA_HOURS.length - 1], ...(appointmentHours.length ? appointmentHours : [AGENDA_HOURS[AGENDA_HOURS.length - 1]]))
    return Array.from({ length: max - min + 1 }, (_, index) => min + index)
  }, [appointments, isDaily])

  const bySlot = useMemo(() => {
    const map = new Map()
    if (isDaily) return map
    ;(appointments || []).forEach((appt) => {
      appointmentHourSlotKeys(appt).forEach((key) => {
        const list = map.get(key) || []
        list.push(appt)
        map.set(key, list)
      })
    })
    map.forEach((list) => list.sort((a, b) => new Date(a.scheduled_at) - new Date(b.scheduled_at)))
    return map
  }, [appointments, isDaily])

  const appointmentCard = (appt, fit) => (
    <AgendaTimelineCard key={appt.id} appt={appt} fit={fit} assigned={staffById.get(appt.responsible_staff_key)}
      serviceLabel={serviceLabel} statusBadge={statusBadge} onEdit={onEdit} onReceipt={onReceipt}
      transportOptions={transportOptions}/>
  )

  if (days.length === 1) {
    const day = days[0]
    const dayKey = isoDate(day)
    const dayItems = (appointments || [])
      .filter((appt) => localDateKey(appt.scheduled_at) === dayKey)
      .sort((a, b) => new Date(a.scheduled_at) - new Date(b.scheduled_at))
    const blocking = dayItems.filter(appointmentOccupiesManualSlot)
    const history = dayItems.filter((item) => !appointmentOccupiesManualSlot(item))
    const blockingBounds = blocking.map(appointmentIntervalBounds).filter(Boolean)
    const earliestMinute = Math.min(8 * 60, ...(blockingBounds.length ? blockingBounds.map((bounds) => minutesOfDay(bounds.start)) : [8 * 60]))
    const latestMinute = Math.max(18 * 60, ...(blockingBounds.length ? blockingBounds.map((bounds) => minutesOfDay(bounds.end)) : [18 * 60]))
    const rangeStart = Math.floor(earliestMinute / DAILY_SLOT_MINUTES) * DAILY_SLOT_MINUTES
    const rangeEnd = Math.ceil(latestMinute / DAILY_SLOT_MINUTES) * DAILY_SLOT_MINUTES
    const slotCount = Math.max(1, Math.ceil((rangeEnd - rangeStart) / DAILY_SLOT_MINUTES))
    const slots = Array.from({ length: slotCount }, (_, index) => rangeStart + index * DAILY_SLOT_MINUTES)
    const timelineHeight = slots.length * DAILY_ROW_HEIGHT
    const columns = divideByStaff
      ? agendaStaffColumns([...staffById.values()], blocking)
      : [{ key: '', name: 'Agendamentos' }]
    const activeKeys = new Set(columns.map((person) => person.key))
    const withoutColumn = divideByStaff
      ? blocking.filter((appointment) => !activeKeys.has(appointment.responsible_staff_key || ''))
      : []
    const gridColumns = columns.length
      ? `76px repeat(${columns.length}, minmax(260px, 1fr))`
      : '76px minmax(260px, 1fr)'

    return (
      <div className="bg-card border border-[var(--border)] rounded-xl2 overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 border-b border-[var(--border)]">
          <div>
            <p className="text-sm font-bold text-text">Agenda diaria em intervalos de 10 minutos</p>
            <p className="text-xs text-muted">{day.toLocaleDateString('pt-BR', { weekday: 'long', day: '2-digit', month: '2-digit' })}</p>
          </div>
          <div className="flex items-center gap-2 text-xs text-muted">
            <span className="inline-flex h-2.5 w-2.5 rounded-full bg-emerald-400" />
            Horários disponíveis
          </div>
        </div>

        <div className="overflow-x-auto">
          <div className="yuisync-agenda-daily-grid grid" style={{ gridTemplateColumns: gridColumns }}>
            <div className="border-b border-[var(--border)] bg-surface/35 p-3 text-xs text-muted">Horário</div>
            {columns.map((person) => (
              <div key={person.key} className="border-b border-l border-[var(--border)] px-4 py-3 text-sm font-bold text-text">
                {person.name}{person.active === false ? ' (inativa)' : ''}
              </div>
            ))}
            {columns.length === 0 && <div className="border-b border-l border-[var(--border)] p-3 text-sm text-muted">Nenhuma esteticista ativa</div>}
            <div data-agenda-time-column="true" className="relative bg-surface/35" style={{ height: timelineHeight }}>
              {slots.map((minute, index) => (
                <div
                  key={`label-${minute}`}
                  className="absolute inset-x-0 border-b border-[var(--border)] px-2 text-[10px] font-bold text-muted"
                  style={{ top: index * DAILY_ROW_HEIGHT, height: DAILY_ROW_HEIGHT }}
                >
                  <span className="relative top-1">{timeFromMinutes(minute)}</span>
                </div>
              ))}
            </div>

            {columns.length === 0 && <div className="border-l border-[var(--border)] p-5 text-sm text-muted">Ative uma esteticista nos marcadores da agenda para usar as colunas.</div>}
            {columns.map((person) => {
              const columnAppointments = divideByStaff
                ? blocking.filter((item) => (item.responsible_staff_key || '') === person.key)
                : blocking
              const positioned = layoutAgendaOverlapClusters(columnAppointments, appointmentIntervalBounds)
              return (
                <div key={person.key} data-agenda-staff-column={person.key} className="relative border-l border-[var(--border)]" style={{ height: timelineHeight }}>
                  {slots.map((minute, index) => (
                    <button
                      key={`slot-${minute}`}
                      type="button"
                      aria-label={`Agendar as ${timeFromMinutes(minute)}${divideByStaff ? ` com ${person.name}` : ''}`}
                      data-responsible-staff-key={divideByStaff ? person.key : undefined}
                      data-responsible-staff-name={divideByStaff ? person.name : undefined}
                      disabled={person.active === false}
                      title={person.active === false ? 'Esteticista inativa: altere o responsável para reagendar' : `Novo agendamento as ${timeFromMinutes(minute)}`}
                      onClick={() => onCreateAt(day, timeFromMinutes(minute), divideByStaff ? person.key : '')}
                      className="absolute inset-x-0 border-b border-[var(--border)] text-left hover:bg-emerald-500/[0.04]"
                      style={{ top: index * DAILY_ROW_HEIGHT, height: DAILY_ROW_HEIGHT }}
                    />
                  ))}

                  {positioned.map(({ item: appt, bounds, lane, laneCount, laneSpan }) => {
                    if (!bounds) return null
                    const startMinute = minutesOfDay(bounds.start)
                    const endMinute = minutesOfDay(bounds.end)
                    const top = ((startMinute - rangeStart) / DAILY_SLOT_MINUTES) * DAILY_ROW_HEIGHT + 2
                    const height = Math.max(34, ((endMinute - startMinute) / DAILY_SLOT_MINUTES) * DAILY_ROW_HEIGHT - 4)
                    const laneWidth = 100 / Math.max(1, laneCount)
                    // Derive density from the existing rectangle. Do not measure the card or change its slot.
                    const fit = height < 60 ? 'tiny' : height <= 68 ? 'short' : height <= 92 ? 'medium' : (height <= 116 || laneSpan < laneCount) ? 'stacked' : undefined
                    return (
                      <div
                        key={appt.id}
                        data-agenda-placement={`${startMinute}:${endMinute}:${lane}:${laneCount}:${laneSpan}`}
                        className="absolute z-10 overflow-hidden rounded-lg"
                        style={{
                          top,
                          height,
                          left: `calc(${lane * laneWidth}% + 4px)`,
                          width: `calc(${laneWidth * laneSpan}% - 8px)`,
                        }}
                      >
                        {appointmentCard(appt, fit)}
                      </div>
                    )
                  })}
                </div>
              )
            })}
          </div>
        </div>

        {withoutColumn.length > 0 && (
          <section data-agenda-pending-assignments="true" className="border-t border-amber-400/20 bg-amber-500/5 p-3">
            <p className="text-sm font-semibold text-text">Atendimentos sem coluna ativa ({withoutColumn.length})</p>
            <p className="mb-3 mt-1 text-xs text-muted">Escolha uma esteticista ativa ao editar ou arraste o card para a coluna desejada. Os responsaveis existentes sao preservados.</p>
            <div className="grid gap-2 md:grid-cols-2 xl:grid-cols-3">
              {withoutColumn.map((appointment) => <div key={appointment.id} className="h-40 min-w-0">{appointmentCard(appointment)}</div>)}
            </div>
          </section>
        )}

        {history.length > 0 && (
          <div className="border-t border-[var(--border)] p-3">
            <p className="mb-2 text-[10px] font-black uppercase tracking-widest text-muted">Historico do dia</p>
            <div className="grid gap-2 md:grid-cols-2">
              {history.map((appt) => {
                return (
                  <div key={appt.id} className="flex items-center gap-2 rounded-lg border border-white/10 bg-white/[0.03] px-3 py-2 text-xs text-muted">
                    <button type="button" onClick={() => onEdit(appt)} className="min-w-0 flex-1 truncate text-left hover:text-text">
                      {fmtAppointmentInterval(appt)} · {appt.pets?.pet_name || 'Pet'} · {statusBadge(appt.status).label}
                    </button>
                    {appt.status === 'concluido' && onRepeat && (
                      <button type="button" onClick={() => onRepeat(appt)}
                        aria-label={`Reagendar próxima data de ${appt.pets?.pet_name || 'Pet'}`}
                        className="shrink-0 rounded-md p-1.5 text-amber-300 hover:bg-amber-500/15"
                        title="Reagendar próxima data">
                        <CalendarPlus size={14}/>
                      </button>
                    )}
                    {appt.status === 'concluido' && (appt.reconciliationPending || needsPayment?.(appt)) && (
                      <button type="button" onClick={() => onCompletedAction?.(appt)}
                        aria-label={appt.reconciliationPending ? 'Conferir atendimento' : `Ver pagamento de ${appt.pets?.pet_name || 'Pet'}`}
                        className="shrink-0 rounded-md p-1.5 text-amber-300 hover:bg-amber-500/15" title="Ver pagamento">
                        <Wallet size={13}/>
                      </button>
                    )}
                    <button
                      type="button"
                      aria-label="Imprimir ficha do historico"
                      title="Imprimir ficha 80 mm"
                      onClick={() => onReceipt(appt)}
                      className="shrink-0 rounded-md p-1.5 text-emerald-300 hover:bg-emerald-500/15"
                    >
                      <Receipt size={13}/>
                    </button>
                  </div>
                )
              })}
            </div>
          </div>
        )}
      </div>
    )
  }

  return (
    <div className="bg-card border border-[var(--border)] rounded-xl2 overflow-hidden">
      <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 border-b border-[var(--border)]">
        <div>
          <p className="text-sm font-bold text-text">Agenda {days.length === 1 ? 'diaria' : 'semanal'}</p>
          <p className="text-xs text-muted">
            {days.length === 1 ? (
              days[0]?.toLocaleDateString('pt-BR', { weekday: 'long', day: '2-digit', month: '2-digit' })
            ) : (
              <>
                {days[0]?.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' })}
                {' ate '}
                {days[days.length - 1]?.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' })}
              </>
            )}
          </p>
        </div>
        <div className="flex items-center gap-2 text-xs text-muted">
          <span className="inline-flex h-2.5 w-2.5 rounded-full bg-emerald-400" />
          Horários disponíveis
        </div>
      </div>

      <div className="overflow-x-auto">
        <div className={days.length === 1 ? 'min-w-[520px]' : 'min-w-[1160px]'}>
          <div className="grid border-b border-[var(--border)] bg-surface/50" style={{ gridTemplateColumns: `76px repeat(${days.length}, minmax(${days.length === 1 ? '360px' : '250px'}, 1fr))` }}>
            <div className="px-3 py-3 text-[10px] font-black uppercase tracking-widest text-muted">Hora</div>
            {days.map((day) => {
              const key = isoDate(day)
              const isSelected = key === selectedKey
              const dayCount = (appointments || []).filter((appt) => localDateKey(appt.scheduled_at) === key).length
              return (
                <button key={key} type="button" onClick={() => onSelectDate(day)} className={`text-left px-3 py-3 border-l border-[var(--border)] transition-colors ${isSelected ? "bg-amber-500/14" : "hover:bg-white/5"}`}>
                  <p className={`text-xs font-black uppercase tracking-widest ${isSelected ? "text-amber-300" : "text-muted"}`}>{PT_WEEKDAYS[day.getDay()]}</p>
                  <div className="mt-1 flex items-center justify-between gap-2">
                    <span className="text-lg font-display font-black text-text">{String(day.getDate()).padStart(2, '0')}</span>
                    <span className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${isSelected ? "bg-amber-500 text-gray-950" : "bg-white/8 text-muted"}`}>{dayCount}</span>
                  </div>
                </button>
              )
            })}
          </div>

          {hours.map((hour) => (
            <div key={hour} className="grid border-b border-[var(--border)] last:border-b-0" style={{ gridTemplateColumns: `76px repeat(${days.length}, minmax(${days.length === 1 ? '360px' : '250px'}, 1fr))` }}>
              <div className="px-3 py-3 text-xs font-bold text-muted bg-surface/35">{String(hour).padStart(2, '0')}:00</div>
              {days.map((day) => {
                const dayKey = isoDate(day)
                const slotItems = bySlot.get(`${dayKey}-${hour}`) || []
                const occupying = slotItems.filter(appointmentOccupiesManualSlot)
                const nonBlocking = slotItems.filter((item) => !appointmentOccupiesManualSlot(item))
                const visualLaneCount = agendaVisualLaneCount(occupying.length)
                const lanes = Array.from({ length: visualLaneCount }, (_, index) => occupying[index] || null)
                return (
                  <div key={`${dayKey}-${hour}`} className="min-h-[118px] border-l border-[var(--border)] p-2 hover:bg-white/[0.03] transition-colors">
                    <div className="overflow-x-auto">
                      <div
                        className="grid gap-2"
                        style={{
                          gridTemplateColumns: `repeat(${visualLaneCount}, minmax(0, 1fr))`,
                          width: '100%',
                        }}
                      >
                      {lanes.map((appt, laneIndex) => appt ? appointmentCard(appt) : (
                        <button
                          key={`available-${laneIndex}`}
                          type="button"
                          onClick={() => onCreateAt(day, hour)}
                          className="min-h-[92px] rounded-lg border border-dashed border-emerald-500/25 bg-emerald-500/[0.04] px-2 py-3 text-center text-[10px] font-bold text-emerald-300 hover:border-emerald-400/50 hover:bg-emerald-500/10"
                        >
                          <Plus size={14} className="mx-auto mb-1"/>
                          Espaco visual {laneIndex + 1}
                        </button>
                      ))}
                      </div>
                    </div>
                    {nonBlocking.length > 0 && (
                      <div className="mt-2 space-y-1">
                        {nonBlocking.map((appt) => {
                          const completed = ['concluido', 'completed', 'finalizado'].includes(normalizeServiceType(appt.status))
                          return (
                            <div
                              key={appt.id}
                              className={`flex items-center gap-1 rounded-md border px-2 py-1 text-[10px] ${completed ? "border-emerald-500/20 bg-emerald-500/8 text-emerald-200" : "border-red-500/15 bg-red-500/5 text-muted"}`}
                            >
                              <button
                                type="button"
                                onClick={() => onEdit(appt)}
                                className={`min-w-0 flex-1 text-left ${completed ? "" : "line-through"}`}
                              >
                                {fmtAppointmentInterval(appt)} · {appt.pets?.pet_name || 'Pet'} · {statusBadge(appt.status).label}
                              </button>
                              <button
                                type="button"
                                aria-label="Imprimir ficha do historico"
                                title="Imprimir ficha 80 mm"
                                onClick={() => onReceipt(appt)}
                                className="shrink-0 rounded p-1 text-emerald-300 hover:bg-emerald-500/15"
                              >
                                <Receipt size={11}/>
                              </button>
                            </div>
                          )
                        })}
                      </div>
                    )}
                  </div>
                )
              })}
            </div>
          ))}
        </div>
      </div>
    </div>
  )
})

export default function AgendaPage({ setPage, onOpenPayment, selectedDate: controlledDate, onSelectDate, agendaPeriod: controlledAgendaPeriod, onAgendaPeriodChange, onRefresh }) {
  const { appointments, loading, load, create, update, updateStatus, remove, serviceLabel: legacyServiceLabel, statusBadge } =
    useAppointments()
  const { clients: pets, ensureDirectory, loading: directoryLoading, directoryReady, error: directoryError, search: searchPets } = useClients({ syncPetshopDirectory: true })
  const loadPetshopServices = usePetshopServiceReader()
  const loadSubscriptions = useSubscriptionReader()
  const { activeTenantId, storeSettings } = useAuthCtx()
  const currentTenant = useRef(activeTenantId)
  currentTenant.current = activeTenantId
  const { scope: presentationScope, current: currentPresentationScope } = useAgendaPresentationScope()

  const [localDate, setLocalDate] = useState(() => new Date())
  const selectedDate = controlledDate ?? localDate
  const setSelectedDate = onSelectDate ?? setLocalDate
  const [modal, setModal]           = useState(null)   // null | {} | {appt}
  const [completionNotice, setCompletionNotice] = useState('')
  const [receipt, setReceipt]       = useState(null) // appt to print
  const [repeatNotice, setRepeatNotice] = useState(null)
  const repeatAttempt = useRef(0)
  useLayoutEffect(() => {
    setCompletionNotice('')
    setModal(null) // no previous login's form or package balance after scope changes
    setReceipt(null)
    setRepeatNotice(null)
    return () => { repeatAttempt.current += 1 }
  }, [presentationScope])
  const view = 'agenda'
  const [localAgendaPeriod, setLocalAgendaPeriod] = useState('day') // 'day' | 'week'
  const agendaPeriod = controlledAgendaPeriod ?? localAgendaPeriod
  const setAgendaPeriod = (period) => {
    setLocalAgendaPeriod(period)
    onAgendaPeriodChange?.(period)
  }
  const [filterStatus, setFilterStatus] = useState('')
  const [search, setSearch]         = useState('')
  const [activeAgendaTab, setActiveAgendaTab] = useState('banho_tosa')
  const [agendaServices, setAgendaServices] = useState(SERVICES)
  const staff = useMemo(() => normalizeOperationalStaff(storeSettings?.petshop_operational_staff), [storeSettings?.petshop_operational_staff])
  const deliveryStaff = useMemo(() => normalizeDeliveryStaff(storeSettings?.petshop_delivery_staff || storeSettings?.message_templates?.[PETSHOP_DELIVERY_STAFF_TEMPLATE_KEY]), [storeSettings?.petshop_delivery_staff, storeSettings?.message_templates])

  const staffById = useMemo(() => new Map((staff || []).map((person) => [person.key, person])), [staff])
  const transportOptions = useMemo(() => normalizeTransportOptions(storeSettings), [storeSettings])
  const needsPayment = useCallback((appointment) => appointmentNeedsPayment(appointment, transportOptions), [transportOptions])
  const handleCompletedAction = useCallback((appointment, options) => {
    if (!appointment || currentPresentationScope.current !== presentationScope || (appointment.tenant_id && appointment.tenant_id !== currentTenant.current)) return
    if (appointment.reconciliationPending) {
      onOpenPayment?.(appointment, { reconciled: false })
      return
    }
    const totals = appointmentCheckoutTotals(appointment, transportOptions)
    if (totals.total <= 0.005) {
      setReceipt(appointment)
      return
    }
    onOpenPayment?.(appointment, options)
  }, [onOpenPayment, transportOptions, presentationScope, currentPresentationScope])
  const handleAppointmentCompleted = useCallback((appointment, options) => {
    if (!appointment || currentPresentationScope.current !== presentationScope || (appointment.tenant_id && appointment.tenant_id !== currentTenant.current)) return
    if (completedWithPackage(appointment, appointmentCheckoutTotals(appointment, transportOptions))) {
      setCompletionNotice(PACKAGE_COMPLETION_NOTICE)
      return
    }
    handleCompletedAction(appointment, options)
  }, [handleCompletedAction, transportOptions, presentationScope, currentPresentationScope])
  const serviceLabel = useCallback((value) => {
    if (value && typeof value === 'object') return appointmentServiceLabel(value, agendaServices)
    return serviceLabelFallback(value, agendaServices) || legacyServiceLabel(value)
  }, [agendaServices, legacyServiceLabel])
  const weekStart = useMemo(() => startOfWeek(selectedDate), [selectedDate])
  const weekDays = useMemo(() => Array.from({ length: 7 }, (_, index) => addDays(weekStart, index)), [weekStart])
  const weekEnd = useMemo(() => addDays(weekStart, 6), [weekStart])
  const agendaDays = useMemo(() => agendaPeriod === 'day' ? [selectedDate] : weekDays, [agendaPeriod, selectedDate, weekDays])
  const agendaStart = agendaPeriod === 'day' ? selectedDate : weekStart
  const agendaEnd = agendaPeriod === 'day' ? selectedDate : weekEnd

  useEffect(() => {
    loadPetshopServices().then((items) => setAgendaServices(asAgendaServices(items))).catch((err) => console.warn('Falha ao carregar servicos:', err))
  }, [loadPetshopServices])

  // Selecting another day inside the displayed week changes the highlight,
  // not the requested range. Keep the network effect keyed by that range.
  const requestStart = isoDate(view === 'agenda' ? agendaStart : selectedDate)
  const requestEnd = isoDate(view === 'agenda' ? agendaEnd : selectedDate)
  useEffect(() => {
    const range = view === 'agenda' ? { startDate: requestStart, endDate: requestEnd } : { date: requestStart }
    load({ ...range, status: filterStatus || undefined })
  }, [filterStatus, view, requestStart, requestEnd, load])

  const appointmentsByTab = useMemo(() => {
    const groups = new Map()
    for (const row of appointments) {
      const group = getAppointmentServiceGroup(row, agendaServices)
      if (!groups.has(group)) groups.set(group, [])
      groups.get(group).push(row)
    }
    return groups
  }, [appointments, agendaServices])

  const displayed = useMemo(() => {
    const rows = appointmentsByTab.get(activeAgendaTab) || []
    if (!search) return rows
    const q = search.toLowerCase()
    return rows.filter(a =>
      a.pets?.pet_name?.toLowerCase().includes(q) ||
      a.pets?.owner_name?.toLowerCase().includes(q) ||
      serviceLabel(a).toLowerCase().includes(q) ||
      (staffById.get(a.responsible_staff_key)?.name || a.responsible_staff_name || '').toLowerCase().includes(q)
    )
  }, [appointmentsByTab, activeAgendaTab, search, serviceLabel, staffById])
  const stats = useMemo(() => buildAgendaStats(displayed, selectedDate, agendaServices), [displayed, selectedDate, agendaServices])

  const isToday = isoDate(selectedDate) === todayISO()
  const reloadCurrentView = () => {
    if (view === 'agenda') {
      load({ startDate: isoDate(agendaStart), endDate: isoDate(agendaEnd), status: filterStatus || undefined })
      return
    }
    load({ date: isoDate(selectedDate), status: filterStatus || undefined })
  }
  const openSlotModal = useCallback((day, timeOrHour, responsibleStaffKey = '') => {
    const time = typeof timeOrHour === 'number'
      ? `${String(timeOrHour).padStart(2, '0')}:00`
      : String(timeOrHour || '08:00')
    setModal({
      serviceGroup: activeAgendaTab,
      date: isoDate(day),
      time,
      responsible_staff_key: responsibleStaffKey,
    })
  }, [activeAgendaTab])
  const openRepeat = useCallback(async (appointment) => {
    const scope = activeTenantId
    const previous = new Date(appointment.scheduled_at || '')
    const petId = appointment.pet_id || appointment.pets?.id
    if (!scope || (appointment.tenant_id && appointment.tenant_id !== scope)
      || !REPEAT_SOURCE_STATUSES.has(appointment.status) || !appointment.id || !petId || Number.isNaN(previous.getTime())) return
    const attempt = ++repeatAttempt.current
    const isCurrent = () => currentTenant.current === scope && repeatAttempt.current === attempt
    let latest = previous
    setRepeatNotice('Consultando a última data deste pet…')
    try {
      const [lastAppointment] = await listAppointmentsCommand({
        tenantId: scope,
        moduleId: 'petshop',
        filters: { pet_id: petId, start: previous.toISOString(), valid_only: '1', sort: 'desc', limit: 1 },
      })
      if (!isCurrent()) return
      const lastStart = new Date(lastAppointment?.scheduled_at || '')
      if (String(lastAppointment?.pet_id || lastAppointment?.pets?.id) === String(petId) && lastStart > latest) latest = lastStart
    } catch {
      if (isCurrent()) setRepeatNotice('Não foi possível conferir a última data deste pet. Tente novamente.')
      return
    }
    const mode = appointment.motodog?.mode || appointment.transport_mode
    const motodog = isMotodogTransportMode(mode) && transportOptions.some((option) => option.id === mode && option.active !== false)
      ? {
          mode,
          address: appointment.motodog?.address || appointment.transport_address,
          neighborhood: appointment.motodog?.neighborhood || appointment.transport_neighborhood,
          city: appointment.motodog?.city || appointment.transport_city,
          reference: appointment.motodog?.reference || appointment.transport_reference,
          staff_key: appointment.motodog?.staff_key || appointment.delivery_staff_key,
        }
      : null
    setRepeatNotice(null)
    setModal({
      tenantId: scope,
      repeatFrom: appointment.id,
      repeatFromDate: latest.toISOString(),
      repeatCodes: appointmentServiceCodes(appointment),
      serviceGroup: getAppointmentServiceGroup(appointment, agendaServices),
      date: isoDate(addDays(latest, 7)),
      time: timeFromMinutes(minutesOfDay(latest)),
      pet_id: petId,
      pets: appointment.pets,
      responsible_staff_key: appointment.responsible_staff_key,
      motodog,
    })
  }, [activeTenantId, agendaServices, transportOptions])

  async function createRepeat(payload) {
    const scope = modal.tenantId
    const petId = payload.pet_id
    const checkScope = () => {
      if (!scope || currentTenant.current !== scope) throw new Error('A empresa ativa mudou. Abra o reagendamento novamente.')
    }
    checkScope()
    const start = new Date(payload.scheduled_at)
    const end = new Date(start.getTime() + payload.duration_min * 60_000)
    const before = addDays(start, -1)
    before.setHours(0, 0, 0, 0)
    const until = new Date(end)
    until.setHours(23, 59, 59, 999)
    const rows = await listAppointmentsCommand({
      tenantId: scope,
      moduleId: 'petshop',
      filters: { pet_id: petId, start: before.toISOString(), end: until.toISOString(), valid_only: '1', limit: 50 },
    })
    checkScope()
    const repeatCodes = new Set(payload.services.map(({ code }) => String(code)))
    const existing = rows.find((appointment) => {
      if (String(appointment.pet_id || appointment.pets?.id || '') !== String(petId)
        || !appointmentOccupiesManualSlot(appointment)) return false
      const otherStart = new Date(appointment.scheduled_at || '')
      const otherEnd = new Date(otherStart.getTime() + Math.max(15, Number(appointment.duration_min || 60)) * 60_000)
      const otherCodes = appointmentServiceCodes(appointment)
      const sameServices = otherCodes.length === repeatCodes.size && otherCodes.every((code) => repeatCodes.has(code))
      return (otherStart < end && otherEnd > start) || (sameServices && isoDate(otherStart) === isoDate(start))
    })
    if (existing) throw new Error('Este pet já tem um agendamento nesse horário ou para os mesmos serviços nessa data. Confira a Agenda antes de marcar de novo.')
    if (rows.length >= 50) throw new Error('Não foi possível confirmar se já existe um agendamento para a nova data.')
    const saved = await create({
      ...payload,
      idempotency_key: `agenda-repeat:${modal.repeatFrom}:${petId}:${payload.scheduled_at}`,
    })
    if (currentTenant.current === scope && saved?.id) setRepeatNotice(
      `Próxima visita marcada para ${start.toLocaleDateString('pt-BR')} às ${timeFromMinutes(minutesOfDay(start))}.`,
    )
    return saved
  }
  const handleStatusChange = async (appointmentId, status) => {
    const updated = await updateStatus(appointmentId, status)
    if (status === 'concluido' && updated) handleAppointmentCompleted(updated, { reconciled: true })
    return updated
  }

  return (
    <div className="page animate-fade-up yuisync-agenda-page">
      <AgendaNotice text={completionNotice} onDismiss={() => setCompletionNotice('')}/>
      {/* Header */}
      <div className="page-header yuisync-agenda-header">
        <div>
          <h1 className="page-title flex items-center gap-2">
            <Calendar size={22} className="text-amber-400"/> Agenda
          </h1>
          <p className="page-sub">
            {selectedDate.toLocaleDateString('pt-BR', { weekday:'long', day:'2-digit', month:'long', year:'numeric' })}
            {isToday && <span className="ml-2 badge badge-amber text-[10px]">Hoje</span>}
          </p>
        </div>
        <div className="flex flex-wrap gap-2 yuisync-agenda-header-actions">
          <button type="button" onClick={() => setPage?.('pets')} className="btn btn-secondary"><PawPrint size={15}/> Clientes & Pets</button>
          <button onClick={() => setModal({ serviceGroup: activeAgendaTab, date: isoDate(selectedDate) })} className="btn btn-primary">
            <Plus size={16}/> Novo Agendamento
          </button>
        </div>
      </div>

      {/* Stats do dia */}
      <div className="grid grid-cols-3 sm:grid-cols-6 gap-3 yuisync-agenda-stats">
        {[
          { label: 'Total',        value: stats.total,        cls: 'text-text'       },
          { label: 'Agendados',    value: stats.agendado,     cls: 'text-[var(--ui-warning-fg)]' },
          { label: 'Banhos',       value: stats.baths,        cls: 'text-[var(--ui-info-fg)]' },
          { label: 'Tosas',        value: stats.grooming,     cls: 'text-[var(--ui-progress-fg)]' },
          { label: 'Concluídos',   value: stats.concluido,    cls: 'text-[var(--ui-success-fg)]' },
          { label: 'Cancelados',   value: stats.cancelado,    cls: 'text-[var(--ui-danger-fg)]' },
        ].map(s => (
          <Card key={s.label} className="p-3 text-center yuisync-agenda-stat">
            <p className={`font-display font-bold text-2xl ${s.cls}`}>{s.value}</p>
            <p className="text-xs text-muted mt-0.5">{s.label}</p>
          </Card>
        ))}
      </div>

      <Card className="flex w-fit max-w-full flex-wrap gap-2 p-1 yuisync-agenda-tabs">
        {AGENDA_TABS.map(tab => {
          const Icon = tab.icon
          const active = activeAgendaTab === tab.id
          return (
            <button
              key={tab.id}
              onClick={() => setActiveAgendaTab(tab.id)}
              className={`px-3 py-2 rounded-lg text-xs font-bold flex items-center gap-2 transition-colors ${
                active ? 'bg-[var(--primary)] text-[var(--primary-contrast)]' : 'text-muted hover:text-text hover:bg-white/5'
              }`}
            >
              <Icon size={14}/>
              {tab.label}
              <span className={`rounded-full px-2 py-0.5 text-[10px] ${active ? 'bg-gray-950/15' : 'bg-white/8 text-muted'}`}>
                {appointmentsByTab.get(tab.id)?.length || 0}
              </span>
            </button>
          )
        })}
      </Card>

      {activeAgendaTab === 'banho_tosa' && <AgendaStaffControls />}

      {/* Controls */}
      <div className="flex flex-wrap items-center gap-3 yuisync-agenda-controls">
        {/* Date Navigator */}
        <AgendaDateNavigator selectedDate={selectedDate} onSelectDate={setSelectedDate} isToday={isToday} />

        {/* Search */}
        <div className="relative flex-1 min-w-[200px] yuisync-agenda-search">
          <Search size={14} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-muted"/>
          <input aria-label="Buscar pet ou tutor" className="inp pl-9 py-2" placeholder="Buscar pet, tutor..."
            value={search} onChange={e => setSearch(e.target.value)}/>
        </div>

        {/* Status filter */}
        <select aria-label="Filtrar por status" className="inp py-2 w-auto yuisync-agenda-status-filter" value={filterStatus} onChange={e => setFilterStatus(e.target.value)}>
          <option value="">Todos os status</option>
          {STATUSES.map(s => <option key={s.value} value={s.value}>{s.label}</option>)}
        </select>

        {view === 'agenda' && (
          <Card className="flex p-1 yuisync-agenda-period-toggle">
            {[
              { id: 'day', label: 'Diaria' },
              { id: 'week', label: 'Semanal' },
            ].map((period) => (
              <button
                key={period.id}
                type="button"
                onClick={() => setAgendaPeriod(period.id)}
                className={`px-3 py-1.5 text-xs font-semibold rounded-lg transition-all ${
                  agendaPeriod === period.id ? 'bg-[var(--primary)] text-[var(--primary-contrast)]' : 'text-muted hover:text-text'
                }`}
              >
                {period.label}
              </button>
            ))}
          </Card>
        )}

        <button onClick={() => { onRefresh?.(); reloadCurrentView() }}
          className="btn btn-ghost btn-sm btn-icon yuisync-agenda-refresh" title="Atualizar">
          <RefreshCw size={14} className={loading ? 'animate-spin' : ''}/>
        </button>
      </div>

      {/* Content */}
      <div>
        {repeatNotice && !modal?.id && <p role="status" className="mb-3 text-sm text-muted">{repeatNotice}</p>}
        <div className="min-w-0" aria-busy={loading || undefined}>
          {loading && appointments.length > 0 && (
            <div role="status" aria-live="polite" className="mb-3 flex items-center gap-2 rounded-lg border border-[var(--border2)] bg-surface px-3 py-2 text-xs text-muted">
              <RefreshCw size={13} className="animate-spin"/> Atualizando agenda…
            </div>
          )}
          <div
            key={`${view}-${agendaPeriod}-${isoDate(selectedDate)}-${activeAgendaTab}`}
            className="yuisync-agenda-view-transition"
          >
      {loading && appointments.length === 0 ? (
        <div className="flex items-center justify-center py-16 text-muted text-sm">
          <RefreshCw size={16} className="animate-spin mr-2"/> Carregando...
        </div>
      ) : displayed.length === 0 && view !== 'agenda' ? (
        <div className="flex flex-col items-center justify-center py-20 gap-4 bg-card border border-[var(--border)] rounded-xl2">
          <Calendar size={40} className="text-muted/30"/>
          <div className="text-center">
            <p className="text-text font-semibold">Nenhum agendamento</p>
            <p className="text-muted text-sm mt-1">
              {filterStatus || search ? 'Tente remover os filtros' : 'Clique em "+ Novo Agendamento" para começar'}
            </p>
          </div>
          <button onClick={() => setModal({ serviceGroup: activeAgendaTab, date: isoDate(selectedDate) })} className="btn btn-primary">
            <Plus size={15}/> Novo Agendamento
          </button>
        </div>
      ) : view === 'agenda' ? (
        <AgendaTimelineView
          divideByStaff={activeAgendaTab === 'banho_tosa'}
          days={agendaDays}
          selectedDate={selectedDate}
          appointments={displayed}
          serviceLabel={serviceLabel}
          statusBadge={statusBadge}
          staffById={staffById}
          onEdit={setModal}
          onReceipt={setReceipt}
          onCompletedAction={handleCompletedAction}
          onRepeat={activeTenantId ? openRepeat : undefined}
          needsPayment={needsPayment}
          transportOptions={transportOptions}
          slotCapacity={MANUAL_SLOT_CAPACITY}
          onCreateAt={openSlotModal}
          onSelectDate={setSelectedDate}
        />
      ) : view === 'list' ? (
        /* ── LIST VIEW ── */
        <div className="bg-card border border-[var(--border)] rounded-xl2 overflow-hidden">
          <div className="overflow-x-auto">
            <table className="tbl">
              <thead><tr>
                <th>Hora</th><th>Pet</th><th>Tutor e endereço</th><th>Serviço</th>
                <th>Responsavel</th><th>Status</th><th>Valor</th><th>Obs.</th><th></th>
              </tr></thead>
              <tbody>
                {displayed.map(a => {
                  const sb = statusBadge(a.status)
                  return (
                    <tr key={a.id}>
                      <td><span className="font-bold text-amber-400 font-display whitespace-nowrap">{fmtInterval(a)}</span></td>
                      <td>
                        <p className="text-base font-black text-text">{a.pets?.pet_name || '—'}</p>
                        <p className="text-xs text-muted">{a.pets?.breed || a.pets?.species}</p>
                      </td>
                      <td>
                        <p className="text-sm font-bold text-text">{a.pets?.owner_name || '—'}</p>
                        <p className="text-xs text-muted">{[a.pets?.owner_address, a.pets?.owner_neighborhood, a.pets?.owner_city].filter(Boolean).join(' - ') || a.motodog?.address || 'Endereço não informado'}</p>
                        <p className="text-xs text-muted">{a.pets?.phone}</p>
                      </td>
                      <td className="text-xs">
                        <span>{serviceLabel(a)}</span>
                        <MotodogAgendaInfo appt={a} compact/>
                      </td>
                      <td className="text-xs">
                        {staffById.get(a.responsible_staff_key)?.name || a.responsible_staff_name || (
                          <span className={a.status === 'concluido' ? 'text-amber-400 font-semibold' : 'text-muted'}>Sem responsavel</span>
                        )}
                      </td>
                      <td><span className={`badge ${sb.cls}`}>{sb.label}</span></td>
                      <td><AgendaBillingLabel appointment={a} transportOptions={transportOptions}/></td>
                      <td><span className="text-xs text-muted truncate max-w-[120px] block">{a.notes || '—'}</span></td>
                      <td>
                        <div className="flex items-center gap-1">
                          <button type="button" aria-label="Editar agendamento" title="Editar" onClick={() => setModal(a)} className="btn btn-ghost btn-sm btn-icon">
                            <Edit2 size={13}/>
                          </button>
                          {a.status === 'concluido' && (
                            <button type="button" aria-label={a.reconciliationPending ? 'Conferir atendimento' : needsPayment(a) ? 'Receber atendimento' : 'Imprimir ficha'} onClick={() => handleCompletedAction(a)}
                              className={`btn btn-ghost btn-sm btn-icon border ${needsPayment(a) ? 'text-amber-400 border-amber-500/20' : 'text-emerald-400 border-emerald-500/20'}`} title={a.reconciliationPending ? 'Conferir atendimento' : needsPayment(a) ? 'Receber e lancar no caixa' : 'Imprimir ficha'}>
                              {needsPayment(a) ? <Wallet size={13}/> : <Receipt size={13}/>}
                            </button>
                          )}
                          {['agendado','confirmado'].includes(a.status) && (
                            <button type="button" aria-label="Concluir agendamento" onClick={() => handleStatusChange(a.id, 'concluido')}
                              className="btn btn-success btn-sm btn-icon" title="Concluir">
                              <Check size={13}/>
                            </button>
                          )}
                          <button type="button" aria-label="Excluir agendamento" onClick={() => remove(a.id)}
                            className="btn btn-danger btn-sm btn-icon" title="Excluir">
                            <Trash2 size={13}/>
                          </button>
                        </div>
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        </div>
      ) : (
        /* ── KANBAN VIEW ── */
        <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-5 gap-4">
          {[
            { status:'agendado',     label:'Agendado',       cls:'text-amber-400',   icon: ClipboardList },
            { status:'confirmado',   label:'Confirmado',     cls:'text-amber-400',    icon: CheckCircle },
            { status:'em_andamento', label:'Em andamento',   cls:'text-violet-400',  icon: Zap },
            { status:'concluido',    label:'Concluído',      cls:'text-emerald-400', icon: CheckCircle },
            { status:'cancelado',    label:'Cancelado',      cls:'text-red-400',     icon: XCircle },
          ].map(col => {
            const colItems = displayed.filter(a => a.status === col.status)
            return (
              <div key={col.status} className="space-y-3">
                <div className="flex items-center justify-between px-1">
                  <div className={`flex items-center gap-1.5 text-xs font-bold ${col.cls}`}>
                    <col.icon size={13}/> {col.label}
                  </div>
                  <span className="text-xs text-muted bg-white/8 rounded-full px-2 py-0.5">{colItems.length}</span>
                </div>
                <div className="space-y-2.5 min-h-[100px]">
                  {colItems.map(a => (
                    <KanbanCard key={a.id} appt={a} serviceLabel={serviceLabel} statusBadge={statusBadge}
                      onEdit={(a) => setModal(a)} onStatus={handleStatusChange} onReceipt={setReceipt}
                      onCompletedAction={handleCompletedAction} needsPayment={needsPayment}
                      services={agendaServices} staffById={staffById} transportOptions={transportOptions}/>
                  ))}
                  {colItems.length === 0 && (
                    <div className="border border-dashed border-[var(--border)] rounded-xl p-4 text-center">
                      <p className="text-xs text-muted/40">Vazio</p>
                    </div>
                  )}
                </div>
              </div>
            )
          })}
        </div>
      )}
          </div>
        </div>

      </div>

      {/* Modals */}
      {modal !== null && (!modal.repeatFrom || modal.tenantId === activeTenantId) && (
        <ApptModal
          key={modal.repeatFrom ? `repeat:${modal.repeatFrom}` : modal.id || 'new'}
          appt={modal}
          pets={pets}
          services={agendaServices}
          loadPetPackages={activeTenantId ? loadSubscriptions : undefined}
          staff={staff}
          deliveryStaff={deliveryStaff}
          transportOptions={transportOptions}
          onSearchClients={searchPets}
          onOpenDirectory={ensureDirectory}
          onRefreshDirectory={ensureDirectory ? () => ensureDirectory(true) : undefined}
          directoryLoading={directoryLoading}
          directoryReady={directoryReady}
          directoryError={directoryError}
          appointments={appointments}
          slotCapacity={MANUAL_SLOT_CAPACITY}
          onClose={() => { if (currentPresentationScope.current === presentationScope) { repeatAttempt.current += 1; setModal(null) } }}
          onCreate={modal.repeatFrom ? createRepeat : create}
          onUpdate={update}
          onRepeat={activeTenantId ? openRepeat : undefined}
          repeatNotice={repeatNotice}
          onCompleted={handleAppointmentCompleted}
          onManagePets={() => { setModal(null); setPage?.('pets') }}
          onReceipt={setReceipt}
        />
      )}

      {receipt !== null && (
        <ReceiptModal 
          appt={receipt} 
          onClose={() => setReceipt(null)}
          serviceLabel={serviceLabel}
          staffById={staffById}
        />
      )}
    </div>
  )
}
