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
vi.mock('../hooks/usePetshopAdvanced', () => ({ usePetshopServiceReader: () => m.services }))
vi.mock('../hooks/useSubscriptionReader', () => ({ useSubscriptionReader: () => m.packages }))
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
  expect(m.list).toHaveBeenCalledExactlyOnceWith({ tenantId:'loja-a',moduleId:'petshop',search:'',allPages:true }, {onFirstPage:expect.any(Function)})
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
  expect(m.list).toHaveBeenLastCalledWith(expect.objectContaining({tenantId:'loja-b'}), expect.any(Object))
})

it('unused New form costs no directory read; real search publishes page one, then the same tutor gains a late sibling without auto-picking the wrong pet', async () => {
  let publish, finish
  m.list.mockImplementationOnce((args, options) => {
    publish = options.onFirstPage
    return new Promise(resolve => { finish = resolve })
  })
  const marcia = { ...a, owner_name:'Márcia', pet_name:'Lobinho' }
  const sibling = { ...marcia, id:'sibling',pet_name:'Pituca' }
  render(<AgendaPage/>)
  open()
  const input = await screen.findByLabelText('Buscar cliente ou pet')
  expect(m.list).not.toHaveBeenCalled()
  fireEvent.change(input,{target:{value:'Marcia'}})
  await waitFor(()=>expect(m.list).toHaveBeenCalledTimes(1))
  await act(()=>publish([marcia, b]))
  fireEvent.click(await screen.findByRole('option',{name:/Márcia.*Lobinho/}))
  expect(screen.getByRole('button',{name:/Lobinho/})).toBeVisible()
  expect(screen.queryByRole('button',{name:/Pituca/})).toBeNull()
  expect(m.packages).not.toHaveBeenCalled()
  await act(()=>finish([marcia,b,sibling]))
  expect(await screen.findByRole('button',{name:/Pituca/})).toBeVisible()
  fireEvent.click(screen.getByRole('button',{name:/Pituca/}))
  await waitFor(()=>expect(m.packages).toHaveBeenCalledWith({agendaPetId:'sibling'}))
  expect(m.list).toHaveBeenCalledTimes(1)
})

it('finds a late page by typing only, never presents late results as absent and never falls back to an exhaustive search per term on the complete snapshot', async () => {
  let publish, finish
  m.list.mockImplementationOnce((args, {onFirstPage}) => { publish=onFirstPage; return new Promise(r=>{finish=r}) })
  const last={ ...b,owner_name:'Açucena',pet_name:'Picolé' }
  render(<AgendaPage/>);open()
  const input=await screen.findByLabelText('Buscar cliente ou pet')
  fireEvent.change(input,{target:{value:'cole'}})
  await waitFor(()=>expect(publish).toBeTypeOf('function'))
  await act(()=>publish([a]))
  expect(screen.queryByText(/Nenhum cliente encontrado/)).toBeNull()
  await act(()=>finish([a,last]))
  expect(await screen.findByRole('option',{name:/Açucena.*Picolé/})).toBeVisible()
  fireEvent.change(input,{target:{value:'nome inexistente'}})
  await waitFor(()=>expect(screen.getByText(/Nenhum cliente encontrado nesta lista/)).toBeVisible())
  await act(()=>new Promise(r=>setTimeout(r,450)))
  expect(m.list).toHaveBeenCalledTimes(1)
})
