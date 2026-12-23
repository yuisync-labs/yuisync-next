import React from 'react'
import { act, cleanup, render, renderHook, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import DashboardPage from './DashboardPage'
import { useSales } from '../../../shared/hooks/useSales'

const m = vi.hoisted(() => ({
  summary: vi.fn(), from: vi.fn(), checkout: vi.fn(), load: vi.fn(), loadSessions: vi.fn(),
  stock: vi.fn(), chatQuality: vi.fn(),
}))
vi.mock('../../../lib/supabase', () => ({
  supabase: { from: m.from }, todayISO: () => '2026-12-23', getTimezoneOffset: () => '-03:00',
  fmtCurrency: n => `R$ ${n}`, fmtTime: String,
}))
vi.mock('../../../lib/api', () => ({ getPetshopDailySalesSummary: m.summary, checkoutPetshop: m.checkout, issueFiscalForSale: vi.fn() }))
vi.mock('../../../context/AuthContext', () => ({ useAuthCtx: () => ({ activeTenantId: 'shop', profile: { role: 'admin' } }) }))
vi.mock('../../../context/ModuleContext', () => ({ useModuleCtx: () => ({ activeModuleId: 'petshop' }) }))
vi.mock('../../../context/PerformanceContext', () => ({ usePerformanceCtx: () => ({ isFluidMode: false }) }))
vi.mock('../../../shared/hooks/useProducts', () => ({ useProducts: () => ({ getCriticalStock: m.stock }) }))
vi.mock('../../../shared/hooks/useAnalytics', () => ({ useAnalytics: () => ({ getChatResolutionMetrics: m.chatQuality }) }))
vi.mock('../../../shared/hooks/useChat', () => ({ useChat: () => ({ loadSessions: m.loadSessions, sessions: [] }) }))
vi.mock('../../../shared/hooks/useAppointments', () => ({ useAppointments: () => ({
  load: m.load, appointments: [], todayStats: () => ({ total: 0, agendado: 0, confirmado: 0, concluido: 0 }),
}) }))
vi.mock('../components/AIHoursSavedCard', () => ({ default: () => null }))
vi.mock('recharts', () => ({ ResponsiveContainer: () => null, Pie: () => null, PieChart: () => null, Cell: () => null, Tooltip: () => null }))

const requests = []
beforeEach(() => {
  requests.length = 0
  m.summary.mockReset().mockResolvedValue({count:1, revenue:47, upsells:0, salesMix:[]})
  m.stock.mockResolvedValue([])
  m.chatQuality.mockResolvedValue({ blockedReasons: {}, avgCsat: null })
  m.from.mockImplementation(table => {
    const filters = []
    const chain = { then: (yes, no) => Promise.resolve({ data: [{ id: 's1', total_price: 47 }], error: null }).then(yes, no) }
    for (const op of ['select', 'eq', 'order', 'gte', 'lte', 'limit']) {
      chain[op] = (...args) => { filters.push([op, ...args]); return chain }
    }
    requests.push({ table, filters })
    return chain
  })
})
afterEach(() => { cleanup(); vi.useRealTimers() })

function expectOnlyTodaysSales(expected) {
  expect(requests).toHaveLength(expected)
  for (const { table, filters } of requests) {
    expect(table).toBe('sales')
    expect(filters).toEqual(expect.arrayContaining([
      ['eq', 'tenant_id', 'shop'], ['eq', 'module_id', 'petshop'],
      ['gte', 'created_at', '2026-12-23T00:00:00-03:00'],
      ['lte', 'created_at', '2026-12-23T23:59:59.999-03:00'],
    ]))
  }
}

it('dashboard keeps today’s revenue accurate without fetching this month on mount or idle refresh', async () => {
  vi.useFakeTimers()
  await act(async () => { render(<DashboardPage setPage={() => {}} />) })
  expect(screen.getAllByText('R$ 47').length).toBeGreaterThan(0)
  expect(m.summary).toHaveBeenCalledTimes(1)
  expect(m.summary).toHaveBeenCalledWith({ tenantId:'shop', moduleId:'petshop',date:'2026-12-23',offset:'-03:00' })
  expectOnlyTodaysSales(0)
  await act(async () => { await vi.advanceTimersByTimeAsync(60_000) })
  expect(m.summary).toHaveBeenCalledTimes(1)
  expectOnlyTodaysSales(0)
})

it('successful checkout refreshes today’s sale list without reading a month of sales', async () => {
  m.checkout.mockResolvedValue({ sale: { id: 's1' } })
  const { result } = renderHook(useSales)
  await act(async () => {
    const sale = await result.current.createSale({ idempotency_key: 'operation-1' },
      [{ product_id: 'p1', unit_price: 47, quantity: 1 }])
    expect(sale.id).toBe('s1')
  })
  expect(m.checkout).toHaveBeenCalledOnce()
  expect(result.current.sales).toHaveLength(1)
  expectOnlyTodaysSales(1)
})

it('surfaces a failed dashboard aggregate without falling back to a full sales listing', async () => {
  const { result } = renderHook(useSales)
  m.summary.mockRejectedValue(new Error('indisponível'))
  await expect(result.current.getDailyStats('2026-12-23', {throwOnError: true})).rejects.toThrow('indisponível')
  expectOnlyTodaysSales(0)
})
