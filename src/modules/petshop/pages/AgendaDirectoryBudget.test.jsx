import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import AgendaPage from './AgendaPage'
import { useClients } from '../../../shared/hooks/useClients'
import { renderHook } from '@testing-library/react'

const m = vi.hoisted(() => ({
  tenant: 'loja-a', empty: [], settings: {}, list: vi.fn(), dates: vi.fn(),
  services: vi.fn().mockResolvedValue([]), packages: vi.fn().mockResolvedValue([]),
}))
vi.mock('../../../context/AuthContext', () => ({ useAuthCtx: () => ({ activeTenantId: m.tenant, storeSettings: m.settings }) }))
vi.mock('../../../context/ModuleContext', () => ({ useModuleCtx: () => ({ activeModuleId: 'petshop' }) }))
vi.mock('../lib/clientCommands', () => ({ listClientPetsCommand: m.list }))
vi.mock('../hooks/usePetshopAdvanced', () => ({ usePetshopAdvanced: () => ({ loadPetshopServices: m.services }) }))
vi.mock('../hooks/useCatalogPlans', () => ({ useCatalogPlans: () => ({ loadSubscriptions: m.packages }) }))
vi.mock('../../../shared/hooks/useAppointments', () => ({ useAppointments: () => ({
  appointments: m.empty, loading: false, load: m.dates, serviceLabel: String, statusBadge: () => ({ label: 'Agendado', cls: '' }),
}) }))
const a = { id: 'a', tutor_group_id: 'tutor-a', owner_name: 'Ana Lima', phone: '3233333333', pet_name: 'Sol', species: 'dog' }
const b = { id: 'b', tutor_group_id: 'tutor-b', owner_name: 'Ana Lima', phone: '3299999999', pet_name: 'Luna', species: 'cat' }
const open = () => fireEvent.click(screen.getAllByRole('button', { name: 'Novo Agendamento' })[0])
beforeEach(() => { m.list.mockReset(); m.tenant = 'loja-a'; vi.clearAllMocks() })
afterEach(() => { cleanup(); vi.useRealTimers() })

it('viewing/navigating Agenda reads no directory, then full grouped local search is preserved; refresh reveals a homonym from another PC', async () => {
  m.list.mockResolvedValueOnce([a]).mockResolvedValueOnce([a, b])
  render(<AgendaPage />)
  await waitFor(() => expect(m.dates).toHaveBeenCalled())
  fireEvent.click(screen.getByRole('button', { name: 'Próximo dia' }))
  expect(m.list).not.toHaveBeenCalled()
  open()
  const search = await screen.findByLabelText('Buscar cliente ou pet')
  fireEvent.change(search, { target: { value: 'Ana' } })
  await screen.findByRole('option', { name: /Ana Lima.*Sol/ })
  expect(m.list).toHaveBeenCalledExactlyOnceWith({ tenantId:'loja-a',moduleId:'petshop',search:'',allPages:true })
  expect(screen.queryByRole('option', { name: /Ana Lima.*Luna/ })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Atualizar lista de clientes' }))
  await screen.findByRole('option', { name: /Ana Lima.*Luna/ })
  expect(screen.getByRole('option', { name: /Ana Lima.*Sol/ })).toBeVisible()
  expect(m.list).toHaveBeenCalledTimes(2)
  fireEvent.click(screen.getByRole('button', { name: 'Fechar agendamento' }))
  open()
  await screen.findByLabelText('Buscar cliente ou pet')
  expect(m.list).toHaveBeenCalledTimes(2)
})

it('coalesces in-flight reads locally, expires on demand, and never shares a shop directory', async () => {
  vi.useFakeTimers()
  let done
  m.list.mockImplementationOnce(() => new Promise(r => { done = r })).mockResolvedValueOnce([a,b]).mockResolvedValueOnce([b])
  const hook = renderHook(() => useClients({ syncPetshopDirectory: true }))
  await act(() => { void hook.result.current.ensureDirectory(); void hook.result.current.ensureDirectory(true) })
  expect(m.list).toHaveBeenCalledTimes(1)
  await act(() => done([a]))
  await act(() => hook.result.current.ensureDirectory())
  expect(m.list).toHaveBeenCalledTimes(1)
  vi.advanceTimersByTime(31 * 60_000)
  expect(m.list).toHaveBeenCalledTimes(1)
  await act(() => hook.result.current.ensureDirectory())
  expect(hook.result.current.clients).toEqual([a,b])
  m.tenant = 'loja-b'; hook.rerender()
  expect(hook.result.current.clients).toEqual([])
  await act(() => hook.result.current.ensureDirectory())
  expect(hook.result.current.clients).toEqual([b])
  expect(m.list).toHaveBeenLastCalledWith(expect.objectContaining({tenantId:'loja-b'}))
})
