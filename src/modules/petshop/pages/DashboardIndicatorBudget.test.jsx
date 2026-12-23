import React, { Suspense } from 'react'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { MODULES } from '../../../config/modules'

const m = vi.hoisted(() => ({
  role: 'admin', tenant: 'shop', date: '2026-12-23', stock: vi.fn(), quality: vi.fn(),
  revenue: vi.fn(), agenda: vi.fn(), sessions: vi.fn(), legacyMount: vi.fn(),
}))
vi.mock('../../../context/AuthContext', () => ({ useAuthCtx: () => ({ activeTenantId: m.tenant, profile: { role: m.role } }) }))
vi.mock('../../../context/ModuleContext', () => ({ useModuleCtx: () => ({ activeModuleId: 'petshop' }) }))
vi.mock('../../../context/PerformanceContext', () => ({ usePerformanceCtx: () => ({ isFluidMode: false }) }))
vi.mock('../../../lib/supabase', () => ({ todayISO: () => m.date, fmtCurrency: n => `R$ ${n}`, fmtTime: String }))
vi.mock('../../../shared/hooks/useSales', () => ({ useSales: () => ({ getDailyStats: m.revenue }) }))
vi.mock('../../../shared/hooks/useAnalytics', () => ({ useAnalytics: () => ({ getChatResolutionMetrics: m.quality }) }))
vi.mock('../../../shared/hooks/useProducts', () => ({ useProducts: () => ({ getCriticalStock: m.stock }) }))
vi.mock('../../../shared/hooks/useChat', () => ({ useChat: () => ({ loadSessions: m.sessions, sessions: [] }) }))
vi.mock('../../../shared/hooks/useAppointments', () => ({ useAppointments: () => ({
  load: m.agenda, appointments: [], todayStats: () => ({ total: 0, agendado: 0, confirmado: 0, concluido: 0 }),
}) }))
vi.mock('../components/DashboardServiceKpiEnhancer', () => ({ DashboardServiceKpiEnhancer: m.legacyMount }))
vi.mock('../components/ClientHistoryGroomingEnhancer', () => ({ ClientHistoryGroomingEnhancer: () => null }))
vi.mock('../components/AIHoursSavedCard', () => ({ default: () => null }))
vi.mock('recharts', () => ({ ResponsiveContainer: () => null, Pie: () => null, PieChart: () => null, Cell: () => null, Tooltip: () => null }))

const Route = MODULES.petshop.pages.dashboard
const page = () => <Suspense fallback="abrindo"><Route setPage={() => {}} /></Suspense>
const mount = async () => {
  const result = render(page())
  await act(async () => { await vi.dynamicImportSettled() })
  return result
}
const advance = async ms => act(() => vi.advanceTimersByTimeAsync(ms))
const clickRefresh = async () => act(() => fireEvent.click(screen.getByRole('button', { name: 'Atualizar indicadores' })))
const setHidden = hidden => Object.defineProperty(document, 'hidden', { configurable: true, value: hidden })
beforeEach(() => {
  vi.clearAllMocks()
  vi.useFakeTimers()
  setHidden(false); m.role = 'admin'; m.tenant = 'shop'; m.date = '2026-12-23'
  m.stock.mockResolvedValue([])
  m.quality.mockResolvedValue({ avgCsat: null, csatCount: 0, aiResolved: 0, humanResolved: 0, closedCount: 0 })
  m.revenue.mockResolvedValue({ revenue: 47, count: 1, upsells: 0, salesMix: [] })
})
afterEach(() => { cleanup(); delete document.hidden; vi.useRealTimers() })

it('through the application dashboard route, agenda stays live without polling the legacy enhancer or every indicator', async () => {
  await mount()
  expect(m.legacyMount).not.toHaveBeenCalled()
  expect(screen.getByText('R$ 47')).toBeTruthy()
  expect(m.stock).toHaveBeenCalledTimes(1)
  await advance(60_000)
  expect(m.agenda).toHaveBeenCalledTimes(2)
  expect(m.revenue).toHaveBeenCalledTimes(1)
  expect(m.stock).toHaveBeenCalledTimes(1)
  expect(m.quality).toHaveBeenCalledTimes(1)
  await advance(4 * 60_000)
  expect(m.revenue).toHaveBeenCalledTimes(2)
  expect(m.stock).toHaveBeenCalledTimes(1)
  await advance(10 * 60_000)
  expect(m.stock).toHaveBeenCalledTimes(2)
  expect(m.quality).toHaveBeenCalledTimes(2)
})

it('hidden initial mount and hidden idle make no reads; clerk never loads revenue even on manual refresh', async () => {
  m.role = 'clerk'; setHidden(true)
  await mount()
  await advance(20 * 60_000)
  expect(m.agenda).not.toHaveBeenCalled()
  expect(m.stock).not.toHaveBeenCalled()
  expect(m.sessions).not.toHaveBeenCalled()
  expect(m.quality).not.toHaveBeenCalled()
  expect(m.revenue).not.toHaveBeenCalled()
  setHidden(false)
  await act(() => document.dispatchEvent(new Event('visibilitychange')))
  expect(m.stock).toHaveBeenCalledTimes(1)
  await advance(6_000); await clickRefresh()
  expect(m.stock).toHaveBeenCalledTimes(2)
  expect(m.revenue).not.toHaveBeenCalled()
  expect(screen.queryByText('Faturamento hoje')).toBeNull()
  setHidden(true)
  await advance(30 * 60_000)
  expect(m.agenda).toHaveBeenCalledTimes(1)
  expect(m.quality).toHaveBeenCalledTimes(2)
})

it('keeps the last successful reading on failure and does not expose another shop or day as current', async () => {
  m.stock.mockResolvedValue([{ id: 'x', name: 'Estoque A', stock_quantity: 0 }])
  const ui = await mount()
  expect(screen.getByText('Estoque A')).toBeTruthy()
  m.stock.mockRejectedValue(Error('stock offline')); m.revenue.mockRejectedValue(Error('sales offline'))
  await advance(6000); await clickRefresh()
  expect(screen.getByText('Estoque A')).toBeTruthy()
  expect(screen.getByText('R$ 47')).toBeTruthy()
  expect(screen.getAllByText(/Falha ao atualizar/).length).toBeGreaterThan(0)
  m.date = '2026-12-24'; await advance(60_000)
  expect(screen.queryByText('R$ 47')).toBeNull()
  m.tenant = 'other'
  await act(() => ui.rerender(page()))
  expect(screen.queryByText('Estoque A')).toBeNull()
  expect(screen.getByText('Estoque indisponível')).toBeTruthy()
  expect(screen.queryByText('Estoque em dia')).toBeNull()
})
