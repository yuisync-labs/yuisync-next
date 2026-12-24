import React from 'react'
import { render, cleanup, waitFor, act, fireEvent, screen, within } from '@testing-library/react'
import { afterEach, it, expect, vi } from 'vitest'
import AgendaIntegratedPage from './AgendaIntegratedPage'
import ClientHistoryGroomingEnhancer from '../components/ClientHistoryGroomingEnhancer'
import { writeAndPrint } from '../../../lib/agendaReceiptPrint'
import { listAppointmentsCommand, updateAppointmentCommand } from '../lib/appointmentCommands'

const mocks = vi.hoisted(() => ({ store: {}, pets: [], load: vi.fn().mockResolvedValue([]) }))
vi.mock('../../../context/ModuleContext', () => ({ useModuleCtx: () => ({activeModuleId: 'petshop'}) }))
vi.mock('../../../context/AuthContext', () => ({ useAuthCtx: () => ({activeTenantId: 'synthetic', storeSettings: mocks.store}) }))
vi.mock('../../../shared/hooks/useClients', () => ({ useClients: () => ({ clients: mocks.pets, load: mocks.load, search: mocks.load }) }))
vi.mock('../hooks/usePetshopAdvanced', () => ({ usePetshopServiceReader: () => mocks.load }))
vi.mock('../hooks/useSubscriptionReader', () => ({ useSubscriptionReader: () => mocks.load }))
vi.mock('../lib/appointmentCommands', async (load) => ({...await load(), listAppointmentsCommand: vi.fn(), updateAppointmentCommand: vi.fn()}))
vi.mock('../../../lib/agendaReceiptPrint', async load => ({ ...await load(), writeAndPrint: vi.fn(() => true) }))

afterEach(() => { cleanup(); vi.restoreAllMocks() })
const pause = () => act(() => new Promise(resolve => setTimeout(resolve, 90)))

it('indexes 36 visible native cards once per pass; typing in a modal and idling do not rescan the grid', async () => {
  const day = new Date()
  day.setHours(8, 0, 0, 0)
  const rows = Array.from({ length: 36 }, (_, i) => ({
    id: 'pet-' + i, scheduled_at: new Date(day.getTime() + i * 600000).toISOString(),
    duration_min: 15, price: 55, status: 'agendado', service_group: 'banho_tosa',
    service_type: 'banho', service_items: [{ code: 'banho', name: 'Banho' }], pets: {pet_name: 'Pet ' + i},
  }))
  vi.mocked(listAppointmentsCommand).mockResolvedValue(rows)
  const selector = '[data-yuisync-native-appointment-id]'
  const original = Element.prototype.querySelectorAll
  let scans = 0
  vi.spyOn(Element.prototype, 'querySelectorAll').mockImplementation(function (value) {
    if (value === selector && this.matches('.yuisync-agenda-page')) scans++
    return original.call(this, value)
  })
  render(<AgendaIntegratedPage />)
  await waitFor(() => expect(document.querySelectorAll('[data-yuisync-appointment-id]')).toHaveLength(rows.length))
  await pause()
  const opening = scans
  const modal = document.createElement('div')
  modal.className = 'modal-box'
  document.querySelector('.yuisync-agenda-page').appendChild(modal)
  for (let i = 0; i < 3; i++) {
    modal.textContent = 'Filtro ' + i
    await pause()
  }
  modal.remove()
  await pause()
  const typing = scans - opening
  // A genuine grid change still reconciles the agenda and settles without a price mutation loop.
  document.querySelector('.yuisync-agenda-daily-grid').appendChild(document.createElement('div'))
  await pause()
  const changed = scans - opening - typing
  await pause()
  const idle = scans - opening - typing - changed
  expect({ opening, typing, changed, idle }).toEqual({
    opening: expect.any(Number), typing: 0, changed: 1, idle: 0,
  })
  expect(opening).toBeGreaterThan(0)
  expect(opening).toBeLessThan(rows.length)
})

it('short overlapping appointments: full identity by keyboard, no reread or other card churn; native print and grooming confirmation', async () => {
  const day = new Date()
  day.setHours(9, 0, 0, 0)
  const rows = [30, 40, 50].map((min, i) => ({
    id: 'short' + i, responsible_staff_key: 'esteticista-1', tenant_id: 'synthetic', status: 'agendado', price: 90, duration_min: min,
    scheduled_at: day.toISOString(), service_group: 'banho_tosa', service_type: 'tosa_maquina',
    service_items: [{ code: 'tosa_maquina', name: 'Tosa à máquina', unit_price: 90 }],
    pets: { pet_name: 'Mel Flor de Laranjeira', owner_name: 'Família da Conceição ' + i },
  }))
  vi.mocked(listAppointmentsCommand).mockResolvedValue(rows)
  const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
  const { container } = render(<><AgendaIntegratedPage/><ClientHistoryGroomingEnhancer/></>)
  await waitFor(() => expect(container.querySelectorAll('[data-yuisync-appointment-id]')).toHaveLength(3))
  await pause()
  const cards = rows.map(row => container.querySelector(`[data-yuisync-appointment-id="${row.id}"]`))
  expect(cards.map(c => c.dataset.yuisyncCardFit)).toEqual(['short', 'medium', 'stacked'])
  expect(cards.map(c => c.parentElement.style.height)).toEqual(['68px','92px','116px'])
  for (const card of cards) expect(card.querySelector('.yuisync-card-time').textContent).toMatch(/\d\d:\d\d - \d\d:\d\d/)
  const otherToolbar = cards[1].querySelector('[data-yuisync-resolved-actions]')
  const open = cards[0].querySelector('[data-yuisync-action="options"]')
  vi.mocked(listAppointmentsCommand).mockClear()
  const geometry = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect')
  fireEvent.click(open)
  const sheet = screen.getByRole('dialog', {name:'Detalhes do agendamento'})
  expect(sheet).toHaveTextContent('Mel Flor de Laranjeira')
  expect(sheet).toHaveTextContent('Família da Conceição 0')
  expect(sheet).not.toHaveTextContent('Família da Conceição 1')
  fireEvent.keyDown(document.activeElement, {key:'Escape'})
  expect(screen.queryByRole('dialog', {name:'Detalhes do agendamento'})).not.toBeInTheDocument()
  expect(open).toHaveFocus()
  await pause()
  expect(geometry.mock.instances.filter(node => cards.includes(node))).toHaveLength(0)
  expect(cards[1].querySelector('[data-yuisync-resolved-actions]')).toBe(otherToolbar)
  expect(listAppointmentsCommand).not.toHaveBeenCalled()
  expect(updateAppointmentCommand).not.toHaveBeenCalled()
  fireEvent.click(open)
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', {name:'Imprimir agendamento'}))
  expect(writeAndPrint).toHaveBeenCalledOnce()
  expect(vi.mocked(writeAndPrint).mock.calls[0][0]).toContain('Família da Conceição 0')
  fireEvent.click(open)
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', {name:'Concluir agendamento'}))
  expect(screen.getByRole('heading', {name:'Concluir tosa'})).toBeInTheDocument()
  expect(confirm).not.toHaveBeenCalled()
  expect(updateAppointmentCommand).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', {name:'Cancelar',exact:true}))
  expect(screen.queryByRole('heading', {name:'Concluir tosa'})).not.toBeInTheDocument()
})
