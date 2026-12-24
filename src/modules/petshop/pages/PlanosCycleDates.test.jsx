import { cleanup, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import Planos from './PlanosResponsivePage'

vi.mock('../../../context/AuthContext', () => ({ useAuthCtx: () => ({ activeTenantId: 'loja' }) }))
vi.mock('../../../context/ModuleContext', () => ({ useModuleCtx: () => ({ activeModuleId: 'petshop' }) }))
vi.mock('../../../shared/hooks/useClients', () => ({ useClients: () => ({ clients: [], load: vi.fn() }) }))
vi.mock('../hooks/usePetshopOperations', () => ({ BILLING_CYCLES: {}, usePetshopAdvanced: () => ({ loadPetshopServices: async () => [] }) }))

afterEach(() => { cleanup(); vi.unstubAllGlobals() })

it('mostra as datas do próprio ciclo na tabela Assinantes e separa conclusão, previsão e cancelamento', async () => {
  const cycle = (pet, overrides) => ({
    id: pet, client: { pet_name: pet }, status: 'active', started_at: '2026-12-01T12:00:00Z',
    next_billing_date: '2026-12-29', subscription_plans: { id: 'plano', services: [{ service_type: 'banho', qty_per_cycle: 2 }] },
    services_used: { banho: 2 }, ...overrides,
  })
  const subscriptions = [
    cycle('Finalizado', { cycle_completed_at: '2026-12-18T02:11:00Z' }),
    cycle('Importado', {}),
    cycle('Pendente', { status: 'pending_payment', services_used: {}, started_at: '2026-12-05' }),
    cycle('Reservado', { services_used: {}, services_reserved: { banho: 2 } }),
    cycle('Cancelado', { status: 'cancelled', cancelled_at: '2026-12-12T13:00:00Z' }),
  ]
  const requests = vi.fn(async (url) => {
    if (url === '/api/petshop/plans') return Response.json({ plans: [] })
    if (url === '/api/petshop/subscriptions?cycle_dates=1') return Response.json({ subscriptions })
    throw new Error('Chamada inesperada: ' + url)
  })
  vi.stubGlobal('fetch', requests)
  render(<Planos />)
  const row = async (name) => within((await screen.findByText(name, { selector: 'p' })).closest('tr'))
  const final = await row('Finalizado')
  expect(final.getByText('01/12/2026')).toBeInTheDocument()
  expect(final.getByText('17/12/2026')).toBeInTheDocument() // late evening in São Paulo
  expect(final.queryByText('29/12/2026')).toBeNull()
  expect((await row('Importado')).getByText('Sem data registrada')).toBeInTheDocument()
  const pending = await row('Pendente')
  expect(pending.getByText('Início previsto:')).toBeInTheDocument()
  expect(pending.getByText('05/12/2026')).toBeInTheDocument()
  const open = await row('Reservado')
  expect(open.getByText('29/12/2026')).toBeInTheDocument()
  expect(open.getByText('Renovação prevista:')).toBeInTheDocument()
  expect(open.queryByText('Conclusão:')).toBeNull()
  const cancelled = await row('Cancelado')
  expect(cancelled.getByText('Cancelamento:')).toBeInTheDocument()
  expect(cancelled.getByText('12/12/2026')).toBeInTheDocument()
  expect(cancelled.queryByText('Conclusão:')).toBeNull()
  expect(requests).toHaveBeenCalledTimes(2) // no ledger lookup per row
})
