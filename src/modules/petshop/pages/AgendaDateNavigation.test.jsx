import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import AgendaPackageIntegratedPage from './AgendaPackageIntegratedPage'
import { listAppointmentsCommand } from '../lib/appointmentCommands'
import { isoDate } from './agendaOperationalCore'

const mocks = vi.hoisted(() => ({ settings: {}, empty: [], load: vi.fn().mockResolvedValue([]) }))
vi.mock('../../../context/ModuleContext', () => ({ useModuleCtx: () => ({ activeModuleId: 'petshop' }) }))
vi.mock('../../../context/AuthContext', () => ({ useAuthCtx: () => ({ activeTenantId: 'test-agenda-date', storeSettings: mocks.settings }) }))
vi.mock('../../../shared/hooks/useClients', () => ({ useClients: () => ({ clients: mocks.empty, load: mocks.load, search: mocks.load }) }))
vi.mock('../hooks/usePetshopAdvanced', () => ({ usePetshopAdvanced: () => ({ loadPetshopServices: mocks.load }) }))
vi.mock('../hooks/useCatalogPlans', () => ({ useCatalogPlans: () => ({ loadSubscriptions: mocks.load }) }))
vi.mock('../lib/appointmentCommands', async (original) => ({ ...await original(), listAppointmentsCommand: vi.fn() }))

afterEach(() => { cleanup(); vi.clearAllMocks() })
const jumpField = () => screen.getByLabelText('Pesquisar data na agenda')
const changeDraft = value => fireEvent.change(jumpField(), { target: { value } })
const submitDate = () => fireEvent.click(screen.getByRole('button', { name: 'Ir para data' }))
const waitIdle = () => act(() => new Promise(resolve => setTimeout(resolve, 80)))

it('abre apenas o dia confirmado; a grade, as ações e um novo atendimento usam a mesma data', async () => {
  const date = '2032-02-29' // leap day; UTC date parsing would be one day off in São Paulo
  const list = vi.mocked(listAppointmentsCommand)
  const row = { id: 'synthetic-date-card', scheduled_at: date + 'T09:00:00', duration_min: 50, price: 55,
    status: 'agendado', service_group: 'banho_tosa', service_type: 'banho', service_items: [{ code: 'banho', name: 'Banho' }], pets: { pet_name: 'Pet de teste' } }
  list.mockImplementation(async ({ filters }) => filters.start.startsWith(date) ? [row] : [])
  render(<AgendaPackageIntegratedPage />)
  await waitFor(() => expect(list).toHaveBeenCalledTimes(2))
  const initial = document.querySelector('.page-sub').textContent
  list.mockClear()
  changeDraft('')
  submitDate()
  changeDraft('2031-05-12')
  changeDraft(date)
  await waitIdle()
  expect(list).not.toHaveBeenCalled()
  expect(document.querySelector('.page-sub').textContent).toBe(initial)
  submitDate()
  await waitFor(() => expect(document.querySelector('[data-yuisync-appointment-id="synthetic-date-card"]')).not.toBeNull())
  expect(document.querySelector('.page-sub').textContent).toMatch(/29 de fevereiro de 2032/)
  expect(list.mock.calls.every(([{ filters }]) => filters.start.startsWith(date) && filters.end.startsWith(date))).toBe(true)
  expect(list).toHaveBeenCalledTimes(2) // native and operational, same budget as normal day navigation
  submitDate()
  await waitIdle()
  expect(list).toHaveBeenCalledTimes(2)
  fireEvent.click(screen.getByRole('button', { name: 'Novo Agendamento' }))
  expect(screen.getByLabelText('Data do agendamento').value).toBe(date)
})

it('mantém a semana e os filtros; setas e Hoje atualizam o mesmo campo', async () => {
  const list = vi.mocked(listAppointmentsCommand).mockResolvedValue([])
  render(<AgendaPackageIntegratedPage />)
  await waitFor(() => expect(list).toHaveBeenCalledTimes(2))
  fireEvent.click(screen.getByRole('button', { name: 'Semanal' }))
  fireEvent.change(screen.getByLabelText('Filtrar por status'), { target: { value: 'confirmado' } })
  await waitIdle()
  list.mockClear()
  changeDraft('2030-01-02') // Wednesday in a week that spans two years
  submitDate()
  await waitFor(() => expect(list).toHaveBeenCalledTimes(1))
  const { filters } = list.mock.calls[0][0]
  expect(filters.start).toMatch(/^2029-12-31T00:00:00/)
  expect(filters.end).toMatch(/^2030-01-06T23:59:59/)
  expect(filters.status).toBe('confirmado')
  changeDraft('2030-10-01')
  fireEvent.click(screen.getByRole('button', { name: 'Dia anterior' }))
  expect(jumpField().value).toBe('2030-01-01')
  fireEvent.click(screen.getByRole('button', { name: 'Próximo dia' }))
  expect(jumpField().value).toBe('2030-01-02')
  await waitIdle()
  expect(list).toHaveBeenCalledTimes(1) // same week: no lookup for adjacent days
  fireEvent.click(screen.getByRole('button', { name: 'Hoje' }))
  expect(jumpField().value).toBe(isoDate(new Date()))
  await waitIdle()
})
