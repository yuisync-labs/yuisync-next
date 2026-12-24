import React from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import AgendaResolvedPage from './AgendaResolvedPage'
import { writeAndPrint } from '../../../lib/agendaReceiptPrint'

const mock = vi.hoisted(() => ({
  rows: [], ctx: {}, load: vi.fn(), update: vi.fn(), updateStatus: vi.fn(),
  serviceLabel: () => 'Banho', statusBadge: status => ({ label: status }),
}))
vi.mock('../../../context/AuthContext', () => ({ useAuthCtx: () => mock.ctx }))
vi.mock('../../../shared/hooks/useAppointments', () => ({
  useAppointments: () => ({ ...mock, appointments: mock.rows }),
}))
vi.mock('../../../lib/agendaReceiptPrint', async (load) => ({ ...await load(), writeAndPrint: vi.fn(() => true) }))
vi.mock('./AgendaPage', () => ({
  default: ({ onAgendaPeriodChange, onSelectDate }) => (
    <div className="page yuisync-agenda-page">
      <div className="page-header">
        <button onClick={() => onAgendaPeriodChange('week')}>Semana</button>
        <button onClick={() => onAgendaPeriodChange('day')}>Dia</button>
        <button onClick={() => onSelectDate(new Date(Date.now() + 86400000))}>Amanhã</button>
        <button onClick={() => onSelectDate(new Date())}>Hoje</button>
      </div>
      <div className="yuisync-agenda-daily-grid">
        {mock.rows.map(a => (
          <div className="absolute" key={a.id}>
            <div className="relative yuisync-agenda-card-surface" data-yuisync-native-appointment-id={a.id} data-yuisync-native-agenda-card="true">
              <button className="w-full text-left"><p>{a.pets.pet_name}</p></button>
            </div>
          </div>
        ))}
      </div>
    </div>
  ),
}))

const cards = root => [...root.querySelectorAll('[data-yuisync-native-appointment-id]')]
const toolbar = card => card.querySelector('[data-yuisync-resolved-actions]')
const cardById = (root,id) => root.querySelector(`[data-yuisync-native-appointment-id="${id}"]`)
const row = (i, tenant = 'shop') => {
  const date = new Date()
  date.setHours(8, i % 50, 0, 0)
  return { id: 'a' + i, tenant_id: tenant, scheduled_at: date.toISOString(), duration_min: 30,
    status: 'agendado', service_type: 'banho', price: 55, pets: { pet_name: 'Pet ' + i, owner_name: 'Tutor ' + i } }
}
const pause = () => act(() => new Promise(resolve => setTimeout(resolve, 50)))

beforeEach(() => {
  mock.ctx = { storeSettings: {}, activeTenantId: 'shop', session: { user: { id: 'user' } }, profile: { id: 'user', role: 'owner' } }
  mock.rows = []
  vi.clearAllMocks()
})
afterEach(cleanup)

it.each([36,120,240])('%i cards retain exact toolbar and button identities on a note-only write and fresh print', async (n) => {
  mock.rows = Array.from({length:n}, (_,i) => row(i))
  const view = render(<AgendaResolvedPage/>)
  await waitFor(() => expect(cards(view.container).filter(toolbar)).toHaveLength(n))
  await pause()
  const original = cards(view.container).map(card => ({card, toolbar: toolbar(card), print: toolbar(card).querySelector('[data-yuisync-action="print"]')}))
  const records = []
  const observer = new MutationObserver(items => records.push(...items))
  observer.observe(view.container, {subtree:true, childList:true, attributes:true, characterData:true})
  mock.rows = [{...mock.rows[0], notes:'Observacao nova'}, ...mock.rows.slice(1)]
  view.rerender(<AgendaResolvedPage/>)
  await pause()
  observer.disconnect()
  expect(original.every(x => toolbar(x.card) === x.toolbar && x.toolbar.querySelector('[data-yuisync-action="print"]') === x.print)).toBe(true)
  expect(records.filter(record => record.target.closest?.('[data-yuisync-native-appointment-id]'))).toHaveLength(0)
  fireEvent.click(original[0].print)
  expect(writeAndPrint).toHaveBeenCalledTimes(1)
  expect(vi.mocked(writeAndPrint).mock.calls[0][0]).toContain('Observacao nova')
})

it('adds just the new toolbar, keeps fresh actions on status change, removes canceled record enhancements', async () => {
  mock.rows = [row(0), row(1)]
  const view = render(<AgendaResolvedPage/>)
  const a = cardById(view.container, 'a0'), b = cardById(view.container,'a1')
  const t0=toolbar(a), t1=toolbar(b), p1=t1.querySelector('[data-yuisync-action="print"]')
  mock.rows = [...mock.rows, row(2)]
  view.rerender(<AgendaResolvedPage/>)
  await pause()
  expect(toolbar(a)).toBe(t0)
  expect(toolbar(b)).toBe(t1)
  expect(toolbar(cardById(view.container,'a2'))).toBeTruthy()
  mock.rows = [{...mock.rows[0], status:'concluido'}, ...mock.rows.slice(1)]
  view.rerender(<AgendaResolvedPage/>)
  await pause()
  expect(toolbar(a)).toBe(t0)
  expect(a).toHaveAttribute('data-yuisync-movable','false')
  expect(t0.querySelector('[data-yuisync-action="complete"]')).toBeNull()
  expect(t0.querySelector('[data-yuisync-action="cancel"]')).toBeNull()
  expect(t1.querySelector('[data-yuisync-action="print"]')).toBe(p1)
  mock.rows = [{...mock.rows[0], status:'cancelado'}, ...mock.rows.slice(1)]
  view.rerender(<AgendaResolvedPage/>)
  await pause()
  expect(toolbar(a)).toBeNull()
  expect(a).not.toHaveAttribute('data-yuisync-appointment-id')
  expect(toolbar(b)).toBe(t1)
})

it('releases old enhancements for week/date/access changes, even with a reused native node', async () => {
  mock.rows = [row(0)]
  const view = render(<AgendaResolvedPage/>)
  const a=cardById(view.container,'a0')
  let previous=toolbar(a)
  fireEvent.click(view.getByText('Semana'))
  expect(toolbar(a)).toBeNull()
  fireEvent.click(view.getByText('Dia'))
  expect(toolbar(a)).not.toBe(previous)
  fireEvent.click(view.getByText('Amanhã'))
  expect(toolbar(a)).toBeNull()
  fireEvent.click(view.getByText('Hoje'))
  previous=toolbar(a)
  expect(previous).toBeTruthy()
  // effective permission changes are independent scopes within the same tenant.
  mock.ctx = {...mock.ctx, profile: {...mock.ctx.profile, role:'staff'}}
  view.rerender(<AgendaResolvedPage/>)
  expect(toolbar(a)).not.toBe(previous)
  // A previous tenant's native row can remain momentarily while loading.
  mock.ctx = {...mock.ctx, activeTenantId:'other'}
  view.rerender(<AgendaResolvedPage/>)
  expect(toolbar(a)).toBeNull()
  mock.rows = [{...row(0,'other'), notes:'Novo escopo', pets:{pet_name:'Pet novo', owner_name:'Outro tutor'}}]
  view.rerender(<AgendaResolvedPage/>)
  const fresh = toolbar(a)
  expect(fresh).toBeTruthy()
  fireEvent.click(fresh.querySelector('[data-yuisync-action="print"]'))
  const printed = vi.mocked(writeAndPrint).mock.calls.at(-1)[0]
  expect(printed).toContain('Outro tutor')
  expect(printed).not.toContain('Tutor 0')
  view.unmount()
  expect(a.querySelector('[data-yuisync-resolved-actions]')).toBeNull()
})

it('a retained toolbar invokes the new mutation callback without stale permissions or duplicate listeners', async () => {
  mock.rows = [row(0)]
  const originalUpdate = mock.updateStatus
  const view = render(<AgendaResolvedPage/>)
  const a = cardById(view.container,'a0')
  const originalCancel = toolbar(a).querySelector('[data-yuisync-action="cancel"]')
  const replacement = vi.fn().mockResolvedValue(undefined)
  mock.updateStatus = replacement
  view.rerender(<AgendaResolvedPage/>)
  expect(toolbar(a).querySelector('[data-yuisync-action="cancel"]')).toBe(originalCancel)
  fireEvent.click(originalCancel)
  await waitFor(() => expect(replacement).toHaveBeenCalledExactlyOnceWith('a0','cancelado'))
  expect(originalUpdate).not.toHaveBeenCalled()
  mock.updateStatus = originalUpdate
})
