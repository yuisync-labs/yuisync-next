import { StrictMode } from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import EquipePage from './EquipePage'

const mocks = vi.hoisted(() => ({
  scope: { activeTenantId: 'tenant-a', storeSettings: {} },
  snapshot: vi.fn(), catalog: vi.fn(), deliveries: vi.fn(), assignSale: vi.fn(), assignAppointment: vi.fn(),
}))
vi.mock('../../../context/ModuleContext', () => ({ useModuleCtx: () => ({ activeModuleId: 'petshop' }) }))
vi.mock('../../../context/AuthContext', () => ({ useAuthCtx: () => mocks.scope }))
vi.mock('../hooks/usePetshopOperations', () => ({ usePetshopAdvanced: () => ({
  loadTeamSnapshot: mocks.snapshot, loadPetshopServices: mocks.catalog,
}) }))
vi.mock('../lib/packageCommissionOperations', () => ({
  enrichPackageCommissionAppointments: async ({ appointments }) => appointments,
}))
vi.mock('../lib/deliveryOperations', () => ({
  deliveryStaffFromSettings: () => [{ key: 'motorista', name: 'Motorista de teste', active: true }],
  loadDeliveryTeamSnapshot: mocks.deliveries, assignSaleDeliveryStaff: mocks.assignSale,
  assignAppointmentDeliveryStaff: mocks.assignAppointment,
}))

const button = name => screen.getByRole('button', { name })
const click = name => fireEvent.click(button(name))
const ready = () => waitFor(() => expect(document.querySelector('[aria-busy="false"]')).not.toBeNull())
const sale = { id: 'sale:mock', sale_id: 'mock', record_type: 'sale', delivery_value: 20, occurred_at: '2030-06-01', client_name: 'Venda teste', source_label: 'Entrega' }

beforeEach(() => {
  vi.resetAllMocks()
  mocks.scope.activeTenantId = 'tenant-a'
  mocks.snapshot.mockResolvedValue({ pendingServices: [], serviceHistory: [] })
  mocks.catalog.mockResolvedValue([])
  mocks.deliveries.mockResolvedValue([])
  mocks.assignSale.mockResolvedValue({})
})
afterEach(cleanup)

it('carrega somente a aba solicitada; ida e volta, atualizar e reatribuir não repetem o outro relatório', async () => {
  mocks.deliveries.mockResolvedValue([sale])
  render(<StrictMode><EquipePage /></StrictMode>)
  await ready()
  click('Esteticistas')
  click('Comissoes')
  expect(mocks.snapshot).toHaveBeenCalledTimes(1)
  expect(mocks.catalog).toHaveBeenCalledTimes(1)
  expect(mocks.deliveries).not.toHaveBeenCalled()
  click('Motoboy')
  await screen.findByText('Venda teste')
  expect(mocks.deliveries).toHaveBeenCalledTimes(1)
  click('Comissoes')
  click('Motoboy')
  expect(mocks.deliveries).toHaveBeenCalledTimes(1)
  fireEvent.change(screen.getByRole('combobox'), { target: { value: 'motorista' } })
  await waitFor(() => expect(mocks.deliveries).toHaveBeenCalledTimes(2))
  expect(mocks.assignSale).toHaveBeenCalledWith(expect.objectContaining({ saleId: 'mock', tenantId: 'tenant-a', deliveryValue: 20 }))
  await ready()
  click('Atualizar')
  await waitFor(() => expect(mocks.deliveries).toHaveBeenCalledTimes(3))
  expect(mocks.snapshot).toHaveBeenCalledTimes(1)
  expect(mocks.catalog).toHaveBeenCalledTimes(1)
})

it('aplica período só após recalcular, não mistura escopos e descarta resposta antiga que chega depois', async () => {
  let resolveOld
  mocks.deliveries.mockImplementationOnce(() => new Promise(resolve => { resolveOld = resolve }))
  const view = render(<EquipePage />)
  await ready()
  click('Motoboy')
  await waitFor(() => expect(mocks.deliveries).toHaveBeenCalledTimes(1))
  expect(button('Imprimir total')).toBeDisabled()
  fireEvent.change(screen.getByLabelText('Inicio'), { target: { value: '2030-06-01' } })
  fireEvent.change(screen.getByLabelText('Fim'), { target: { value: '2030-06-10' } })
  expect(mocks.deliveries).toHaveBeenCalledTimes(1)
  mocks.deliveries.mockResolvedValue([sale])
  click('Recalcular')
  await screen.findByText('Venda teste')
  expect(mocks.deliveries.mock.calls[1][0]).toMatchObject({ startDate: '2030-06-01', endDate: '2030-06-10', tenantId: 'tenant-a' })
  await act(async () => resolveOld([{ ...sale, client_name: 'Antigo' }]))
  expect(screen.queryByText('Antigo')).not.toBeInTheDocument()
  mocks.scope.activeTenantId = 'tenant-b'
  mocks.deliveries.mockResolvedValue([])
  view.rerender(<EquipePage />)
  expect(screen.queryByText('Venda teste')).not.toBeInTheDocument()
  await ready()
  expect(mocks.deliveries.mock.calls.at(-1)[0].tenantId).toBe('tenant-b')
})

it('não confunde falha de entregas com total zero; permite retentar sem recarregar comissões', async () => {
  mocks.deliveries.mockRejectedValueOnce(new Error('Falha simulada nas entregas'))
  render(<EquipePage />)
  await ready()
  click('Motoboy')
  await screen.findByText('Falha simulada nas entregas')
  expect(screen.queryByText('Sem entregas concluidas no periodo.')).not.toBeInTheDocument()
  expect(button('Imprimir total')).toBeDisabled()
  click('Atualizar')
  await screen.findByText('Sem entregas concluidas no periodo.')
  expect(button('Imprimir total')).toBeEnabled()
  expect(mocks.snapshot).toHaveBeenCalledTimes(1)
})

it('não apresenta nem exporta totais parciais de um período de 501 atendimentos limitado a 500 pela API', async () => {
  const returned = Array.from({ length: 501 }, (_, n) => ({ id: String(n) })).slice(0, 500)
  mocks.snapshot.mockResolvedValue({ pendingServices: returned.slice(0, 32), serviceHistory: returned.slice(32) })
  render(<EquipePage />)
  await screen.findByText(/limite de 500 atendimentos/)
  expect(button('Exportar CSV')).toBeDisabled()
  expect(button('Imprimir resumo geral')).toBeDisabled()
  expect(screen.queryByText('Total a pagar')).not.toBeInTheDocument()
  expect(mocks.deliveries).not.toHaveBeenCalled()
  mocks.snapshot.mockResolvedValue({ pendingServices: [], serviceHistory: [] })
  fireEvent.change(screen.getByLabelText('Fim'), { target: { value: screen.getByLabelText('Inicio').value } })
  click('Recalcular')
  await waitFor(() => expect(button('Exportar CSV')).toBeEnabled())
})
