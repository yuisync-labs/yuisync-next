import React from 'react'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import AgendaPage from './AgendaPage'

const mocks = vi.hoisted(() => ({
  appointments: [], scope: 'petshop-a', load: vi.fn(), create: vi.fn(), update: vi.fn(), lookup: vi.fn(),
  services: vi.fn().mockResolvedValue([{ code: 'banho_p', name: 'Banho pequeno', group_type: 'banho_tosa', default_price: 75, default_duration_min: 50 }]),
  subscriptions: vi.fn().mockResolvedValue([]),
}))
vi.mock('../lib/appointmentCommands', () => ({ listAppointmentsCommand: mocks.lookup }))
vi.mock('../../../shared/hooks/useAppointments', () => ({ useAppointments: () => ({
  appointments: mocks.appointments, loading: false, load: mocks.load, create: mocks.create, update: mocks.update,
  updateStatus: vi.fn(), remove: vi.fn(), serviceLabel: () => 'Banho pequeno',
  statusBadge: status => ({ label: status === 'concluido' ? 'Concluído' : 'Agendado', cls: '' }),
}) }))
vi.mock('../../../shared/hooks/useClients', () => ({ useClients: () => ({ clients: [], load: mocks.load, search: vi.fn() }) }))
vi.mock('../hooks/usePetshopAdvanced', () => ({ usePetshopAdvanced: () => ({ loadPetshopServices: mocks.services }) }))
vi.mock('../hooks/useCatalogPlans', () => ({ useCatalogPlans: () => ({ loadSubscriptions: mocks.subscriptions }) }))
vi.mock('../../../context/ModuleContext', () => ({ useModuleCtx: () => ({ activeModuleId: 'petshop' }) }))
vi.mock('../../../context/AuthContext', () => ({ useAuthCtx: () => ({ activeTenantId: mocks.scope, storeSettings: {} }) }))

function dateString(date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
}
let recent, suggested
beforeEach(() => {
  vi.clearAllMocks()
  mocks.scope = 'petshop-a'
  const today = new Date()
  today.setHours(9, 30, 0, 0)
  recent = new Date(today)
  recent.setDate(today.getDate() + 14)
  recent.setHours(10, 40)
  suggested = new Date(recent)
  suggested.setDate(recent.getDate() + 7)
  const pet = { id: 'toto', pet_name: 'Totó', owner_name: 'Maria', species: 'dog' }
  mocks.appointments = [{ id: 'old', pet_id: pet.id, tenant_id: mocks.scope, scheduled_at: today.toISOString(),
    duration_min: 120, status: 'concluido', service_group: 'banho_tosa', service_type: 'banho_p', service_items: [{ code: 'banho_p', unit_price: 5, duration_min: 120 }],
    notes: 'Recibo antigo', subscription_id: 'historical', subscription_benefit_used: true, billing_intent_type: 'subscription', pets: pet }]
  mocks.lookup.mockReset().mockResolvedValueOnce([{ id: 'future', pet_id: pet.id, scheduled_at: recent.toISOString(), status: 'agendado' }]).mockResolvedValue([])
  mocks.create.mockResolvedValue({ id: 'new-visit', status: 'agendado' })
})
afterEach(cleanup)

it('sugere a última data agendada + 7, mantém o horário mais recente e só cria após confirmação editável', async () => {
  render(<AgendaPage/>)
  fireEvent.click(await screen.findByRole('button', { name: 'Reagendar próxima data de Totó' }))
  await screen.findByRole('heading', { name: 'Reagendar próxima data' })
  expect(mocks.lookup).toHaveBeenCalledWith(expect.objectContaining({ tenantId: 'petshop-a', moduleId: 'petshop',
    filters: expect.objectContaining({ pet_id: 'toto', sort: 'desc', valid_only: '1', limit: 1 }) }))
  expect(mocks.create).not.toHaveBeenCalled()
  expect(screen.getByLabelText('Data do agendamento')).toHaveValue(dateString(suggested))
  expect(screen.getByLabelText('Horario do agendamento')).toHaveValue('10:40')
  expect(screen.getByLabelText('Status do agendamento')).toHaveValue('agendado')
  fireEvent.change(screen.getByLabelText('Horario do agendamento'), { target: { value: '11:10' } })
  fireEvent.click(screen.getByRole('button', { name: 'Confirmar reserva' }))
  await waitFor(() => expect(mocks.create).toHaveBeenCalledTimes(1))
  const payload = mocks.create.mock.calls[0][0]
  expect(payload).toMatchObject({ pet_id: 'toto', status: 'agendado', duration_min: 50, price: 75, services: [{ code: 'banho_p' }], notes: '' })
  expect(new Date(payload.scheduled_at).getHours()).toBe(11)
  for (const key of ['id', 'subscription_id', 'subscription_benefit_used', 'billing_intent_type', 'payment_id', 'sale_id']) {
    expect(payload).not.toHaveProperty(key)
  }
  expect(mocks.update).not.toHaveBeenCalled()
  expect(await screen.findByText(/Próxima visita marcada/)).toBeInTheDocument()
})

it('barra horário já ocupado pelo pet e mantém o formulário para revisão', async () => {
  mocks.lookup.mockResolvedValue([{ id: 'collision', pet_id: 'toto', status: 'agendado',
    service_type: 'banho_p', duration_min: 50, scheduled_at: suggested.toISOString() }])
  render(<AgendaPage/>)
  fireEvent.click(await screen.findByRole('button', { name: 'Reagendar próxima data de Totó' }))
  fireEvent.click(await screen.findByRole('button', { name: 'Confirmar reserva' }))
  expect(await screen.findByRole('alert')).toHaveTextContent('já tem um agendamento')
  expect(mocks.create).not.toHaveBeenCalled()
  expect(screen.getByRole('heading', { name: 'Reagendar próxima data' })).toBeInTheDocument()
})

it('descartar a sugestão não grava nada e preserva o atendimento original para edição', async () => {
  render(<AgendaPage/>)
  fireEvent.click(await screen.findByRole('button', {name: 'Reagendar próxima data de Totó'}))
  await screen.findByRole('heading', {name: 'Reagendar próxima data'})
  fireEvent.click(screen.getByRole('button', {name: 'Descartar'}))
  expect(screen.queryByRole('heading', {name: 'Reagendar próxima data'})).toBeNull()
  expect(mocks.lookup).toHaveBeenCalledOnce()
  expect(mocks.create).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', {name: /Totó.*Concluído/}))
  expect(screen.getByLabelText('Status do agendamento')).toHaveValue('concluido')
  expect(screen.getByLabelText('Observacoes do agendamento')).toHaveValue('Recibo antigo')
})

it('abrir a Agenda e imprimir a ficha existente não consultam pacotes, nem um por card nem a lista inteira', async () => {
  const print=vi.fn()
  const popup={closed:false,close:vi.fn(),focus:vi.fn(),print,addEventListener:vi.fn(),document:{readyState:'complete',write:vi.fn(),close:vi.fn(),images:[]}}
  const open=vi.spyOn(window,'open').mockReturnValue(popup)
  try {
    render(<AgendaPage/>)
    fireEvent.click(await screen.findByRole('button',{name:'Imprimir ficha do historico'}))
    fireEvent.click(await screen.findByRole('button',{name:'Imprimir ficha',exact:true}))
    await waitFor(()=>expect(print).toHaveBeenCalledOnce())
    expect(popup.document.write).toHaveBeenCalledWith(expect.stringContaining('Totó'))
    expect(mocks.subscriptions).not.toHaveBeenCalled()
  } finally {open.mockRestore()}
})
