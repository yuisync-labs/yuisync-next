import { useEffect } from 'react'
import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useClients } from '../../../shared/hooks/useClients'
import { ApptModal } from './AgendaPage'

const commands = vi.hoisted(() => ({
  listClientPetsCommand: vi.fn(),
  createClientPetCommand: vi.fn(),
  updateClientPetCommand: vi.fn(),
  removeTutorCommand: vi.fn(),
}))
vi.mock('../lib/clientCommands', () => commands)
vi.mock('../../../context/AuthContext', () => ({ useAuthCtx: () => ({ activeTenantId: 'agenda-tenant' }) }))
vi.mock('../../../context/ModuleContext', () => ({ useModuleCtx: () => ({ activeModuleId: 'petshop' }) }))

const luna = { id: 'luna', tutor_group_id: 'tutor', owner_name: 'Márcia', pet_name: 'Luna', species: 'dog' }
const mel = { ...luna, id: 'mel', pet_name: 'Mel' }

function AppointmentWithDirectory() {
  const { clients, load, search } = useClients({ syncPetshopDirectory: true })
  useEffect(() => { void load() }, [load])
  return <ApptModal appt={{ serviceGroup: 'banho_tosa' }} pets={clients} onSearchClients={search} />
}

const search = (value) => fireEvent.change(screen.getByLabelText('Buscar cliente ou pet'), { target: { value } })
const waitForSearch = () => act(async () => { await vi.advanceTimersByTimeAsync(400) })

beforeEach(() => {
  vi.resetAllMocks()
  vi.useFakeTimers()
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

it('busca na lista já carregada e oferece todos os pets do tutor sem chamar a API', async () => {
  commands.listClientPetsCommand.mockResolvedValue([luna, mel])
  await act(async () => { render(<AppointmentWithDirectory />) })
  commands.listClientPetsCommand.mockClear()

  search('Marcia')
  await waitForSearch()
  fireEvent.click(screen.getByRole('option', { name: /Márcia/ }))
  expect(screen.getByRole('button', { name: /Luna/ })).toBeInTheDocument()
  expect(screen.getByRole('button', { name: /Mel/ })).toBeInTheDocument()
  expect(commands.listClientPetsCommand).not.toHaveBeenCalled()
})

it('consulta o servidor uma vez quando a busca não encontra o cliente na lista local', async () => {
  commands.listClientPetsCommand.mockResolvedValueOnce([luna]).mockResolvedValueOnce([
    { id: 'nina', tutor_group_id: 'novo-tutor', owner_name: 'Paula', pet_name: 'Nina', species: 'cat' },
  ])
  await act(async () => { render(<AppointmentWithDirectory />) })
  commands.listClientPetsCommand.mockClear()

  search('Pa')
  search('Pau')
  search('Paula')
  await waitForSearch()

  expect(screen.getByRole('option', { name: /Paula/ })).toBeInTheDocument()
  expect(commands.listClientPetsCommand).toHaveBeenCalledExactlyOnceWith({
    tenantId: 'agenda-tenant', moduleId: 'petshop', search: 'Paula', limit: 20,
  })
})

it('descarta a resposta remota quando a pessoa troca para uma busca local', async () => {
  let resolveSearch
  commands.listClientPetsCommand.mockResolvedValueOnce([luna]).mockReturnValueOnce(new Promise((resolve) => {
    resolveSearch = resolve
  }))
  await act(async () => { render(<AppointmentWithDirectory />) })

  search('Paula')
  await waitForSearch()
  search('Luna')
  await act(async () => { resolveSearch([{ id: 'nina', owner_name: 'Paula', pet_name: 'Nina' }]) })

  expect(screen.getByRole('option', { name: /Márcia.*Luna/ })).toBeInTheDocument()
  expect(screen.queryByRole('option', { name: /Paula/ })).not.toBeInTheDocument()
  expect(commands.listClientPetsCommand).toHaveBeenCalledTimes(2)
})

it('mantém mudanças feitas por outro formulário durante o carregamento da agenda', async () => {
  let resolveDirectory
  commands.listClientPetsCommand.mockReturnValue(new Promise((resolve) => { resolveDirectory = resolve }))
  const newPet = { ...luna, id: 'novo-pet', pet_name: 'Sol' }
  commands.createClientPetCommand.mockResolvedValue(newPet)
  commands.updateClientPetCommand.mockResolvedValue({ ...newPet, owner_name: 'Márcia Souza' })
  commands.removeTutorCommand.mockResolvedValue({ client_id: 'tutor' })
  render(<AppointmentWithDirectory />)
  const { result } = renderHook(() => useClients())

  await act(async () => { await result.current.create(newPet) })
  await act(async () => { await result.current.update(newPet.id, { owner_name: 'Márcia Souza' }) })
  await act(async () => { resolveDirectory([luna]) })

  search('Marcia Souza')
  await waitForSearch()
  const option = screen.getByRole('option', { name: /Márcia Souza.*Sol.*Luna|Márcia Souza.*Luna.*Sol/ })
  expect(option).toBeInTheDocument()
  expect(commands.listClientPetsCommand).toHaveBeenCalledTimes(1)

  await act(async () => { await result.current.removeTutor(newPet.id) })
  expect(screen.queryByRole('option', { name: /Márcia Souza/ })).not.toBeInTheDocument()
})
