import React from 'react'
import { render, cleanup, waitFor, act } from '@testing-library/react'
import { afterEach, it, expect, vi } from 'vitest'
import AgendaIntegratedPage from './AgendaIntegratedPage'
import { listAppointmentsCommand } from '../lib/appointmentCommands'

const mocks = vi.hoisted(() => ({ store: {}, pets: [], load: vi.fn().mockResolvedValue([]) }))
vi.mock('../../../context/ModuleContext', () => ({ useModuleCtx: () => ({activeModuleId: 'petshop'}) }))
vi.mock('../../../context/AuthContext', () => ({ useAuthCtx: () => ({activeTenantId: 'synthetic', storeSettings: mocks.store}) }))
vi.mock('../../../shared/hooks/useClients', () => ({ useClients: () => ({ clients: mocks.pets, load: mocks.load, search: mocks.load }) }))
vi.mock('../hooks/usePetshopAdvanced', () => ({ usePetshopAdvanced: () => ({loadPetshopServices: mocks.load}) }))
vi.mock('../hooks/useCatalogPlans', () => ({ useCatalogPlans: () => ({loadSubscriptions: mocks.load}) }))
vi.mock('../lib/appointmentCommands', async (load) => ({...await load(), listAppointmentsCommand: vi.fn()}))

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
