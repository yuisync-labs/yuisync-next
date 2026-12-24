import React from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render } from '@testing-library/react'
import { AgendaTimelineView } from './AgendaPage'
import { AgendaFluidRefinement } from './AgendaIntegratedPage'

afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.useRealTimers() })
const day = new Date(2026, 9, 14, 8)
const days = [day]
const staff = new Map(Array.from({ length: 3 }, (_, i) => [String(i), { key: String(i), name: 'Equipe ' + i }]))
const makeRows = (n) => Array.from({ length: n }, (_, i) => ({
  id: 'a' + i, pets: { pet_name: 'Pet ' + i, owner_name: 'Tutor ' + i }, price: 55,
  responsible_staff_key: String(i % 3), scheduled_at: new Date(+day + (i % 12) * 600000).toISOString(),
  duration_min: 15, status: 'agendado', service_type: 'banho',
}))
const flush = async () => {
  await act(async () => { await Promise.resolve(); vi.advanceTimersByTime(32) })
}
const props = () => ({ days, selectedDate: day, divideByStaff: true, staffById: staff, onEdit: vi.fn(),
  serviceLabel: vi.fn(() => 'Banho'), statusBadge: () => ({ label: 'Agendado', cls: '' }) })

it.each([36, 120, 240])('%i cards: updating one tutor redraws only their card; click uses fresh data', async (n) => {
  vi.useFakeTimers()
  const rows = makeRows(n)
  const stable = props()
  const geom = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect')
  const show = (appointments) => <><AgendaTimelineView {...stable} appointments={appointments}/><AgendaFluidRefinement/></>
  const { container, rerender } = render(show(rows))
  await flush()
  const cards = container.querySelectorAll('.yuisync-agenda-card-surface')
  expect(cards.length).toBe(n)
  expect(stable.serviceLabel).toHaveBeenCalledTimes(n)
  stable.serviceLabel.mockClear()
  geom.mockClear()
  const updated = { ...rows[0], pets: { ...rows[0].pets, owner_name: 'Novo tutor' } }
  rerender(show([updated, ...rows.slice(1)]))
  await flush()
  expect(stable.serviceLabel).toHaveBeenCalledTimes(1)
  expect(stable.serviceLabel).toHaveBeenCalledWith(updated)
  const measuredCards = geom.mock.instances.filter(node => node.matches?.('.yuisync-agenda-card-surface'))
  expect(measuredCards).toEqual([cards[0]])
  expect(cards[0]).toHaveTextContent('Novo tutor')
  fireEvent.click(cards[0].querySelector('.yuisync-card-content'))
  expect(stable.onEdit).toHaveBeenCalledWith(updated)
})
it('card text changes preserve manual lunch, transport state and explicit resize refresh', async () => {
  vi.useFakeTimers()
  const stable = props()
  const { container } = render(<><AgendaTimelineView {...stable} appointments={makeRows(3)}/><AgendaFluidRefinement/></>)
  await flush()
  const cards = [...container.querySelectorAll('.yuisync-agenda-card-surface')]
  const grid = container.querySelector('.yuisync-agenda-daily-grid')
  expect(grid.dataset.yuisyncLunchCollapsed).toBe('true')
  fireEvent.click(grid.querySelector('[data-yuisync-lunch-marker="content"]'))
  await flush()
  expect(grid.dataset.yuisyncLunchCollapsed).toBe('false')
  const time = cards[1].querySelector('.yuisync-card-time')
  time.textContent = '11:00 - 11:30'
  cards[1].querySelector('.yuisync-card-tutor').textContent = 'Buscar e trazer'
  await flush()
  expect(container.querySelector('[data-yuisync-lunch-toggle]')).toBeDisabled()
  expect(cards[1].dataset.yuisyncMotodog).toBe('true')
  const geom = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect')
  fireEvent(window, new Event('resize'))
  await flush()
  expect(geom.mock.instances.filter(node => cards.includes(node))).toHaveLength(3)
})
