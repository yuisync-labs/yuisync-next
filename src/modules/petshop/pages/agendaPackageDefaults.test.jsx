import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { ApptModal } from './AgendaPage'
import { activeSubscriptionsForClient, effectiveSubscriptionStatus, buildCombinedCatalogUsageSummary } from '../lib/catalogPlanServices'

const bath = { service_type: 'bath_small', service_code: 'bath_small', service_name: 'Banho pequeno', qty_per_cycle: 4 }
const ride = { service_type: 'motodog', qty_per_cycle: 4 }
const catalog = [{ value: bath.service_code, label: bath.service_name, group_type: 'banho_tosa', active: true, price: 50, duration: 50 }]
const pet = { id: 'pet-a', tutor_group_id: 'owner', owner_name: 'Alice', pet_name: 'Mel', owner_address: 'Rua A', species: 'dog' }
const subscription = (overrides = {}) => ({
  id: 's1', client_id: 'owner', pet_id: pet.id, status: 'active',
  subscription_plans: { active: true, name: 'Quatro visitas', services: [bath, ride] }, ...overrides,
})

afterEach(cleanup)
it('exclui ciclos consumidos e repetições do mesmo ID, sem apagar reservas ou compras distintas', () => {
  const past = subscription({ id: 'past', services_used: { bath_small: 4, motodog: 4 } })
  const reserved = subscription({ id: 'reserved', services_reserved: { bath_small: 4, motodog: 4 } })
  const current = subscription()
  const sibling = subscription({ id: 'sibling', pet_id: 'pet-b' })
  const legacy = subscription({ id: 'legacy', pet_id: null, client_id: pet.id })
  const unbound = subscription({ id: 'owner-only', pet_id: null })
  const rows = [current, current, past, reserved, sibling, legacy, unbound, subscription({ id: 'other-purchase' })]
  expect(effectiveSubscriptionStatus(past)).toBe('completed')
  expect(effectiveSubscriptionStatus(reserved)).toBe('active')
  const eligible = activeSubscriptionsForClient(rows, pet.id)
  expect(eligible.map((row) => row.id)).toEqual(['s1','reserved','legacy','other-purchase'])
  const [balance] = buildCombinedCatalogUsageSummary(eligible)
  expect(balance).toMatchObject({ total: 16, reserved: 4, used: 0, remaining: 12 })
  expect(activeSubscriptionsForClient(rows, 'pet-b')).toEqual([sibling])
})

function modal(subscriptions = [subscription()], options = {}) {
  const onCreate = vi.fn().mockResolvedValue(true)
  render(<ApptModal appt={{ serviceGroup: 'banho_tosa' }} pets={[pet]}
    services={catalog} subscriptions={subscriptions} onCreate={onCreate} onClose={() => {}}
    transportOptions={[{ id: 'buscar_e_levar', active: true, fee: 20 }]} {...options} />)
  return onCreate
}
function selectPet() { fireEvent.click(screen.getByRole('option', { name: /Alice/ })) }
const transport = () => screen.getByLabelText('Transporte do pet')
const apply = () => fireEvent.click(screen.getByRole('button', { name: 'Usar Quatro visitas' }))

it('oculta o painel da Agenda se todos os benefícios do pacote já estão reservados', () => {
  const reserved = subscription({ services_used: { bath_small: 1 }, services_reserved: { bath_small: 3, motodog: 4 } })
  modal([reserved])
  selectPet()
  expect(activeSubscriptionsForClient([reserved], pet.id)).toEqual([reserved])
  expect(screen.queryByText('Pacote ativo · prioridade')).not.toBeInTheDocument()
  expect(screen.queryByText(/0\/4 disponíveis/)).not.toBeInTheDocument()
  expect(screen.queryByText(/não possui pacote ativo/)).not.toBeInTheDocument()
})

it('mantém o painel e a opção de aplicar pacote se ainda houver saldo', () => {
  modal([subscription({ services_used: { bath_small: 1 }, services_reserved: { bath_small: 2, motodog: 4 } })])
  selectPet()
  expect(screen.getByText('Pacote ativo · prioridade')).toBeVisible()
  expect(screen.getByText(/Banho pequeno: 1\/4 disponíveis/)).toBeVisible()
  expect(screen.queryByText(/0\/4 disponíveis/)).not.toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'Usar Quatro visitas' })).toBeEnabled()
})

it('pré-seleciona ida e volta e endereço após aplicar pacote; não salva tarifa automaticamente; preserva override', () => {
  const create = modal()
  selectPet()
  expect(transport()).toHaveValue('cliente_leva')
  apply()
  expect(transport()).toHaveValue('buscar_e_levar')
  expect(screen.getByPlaceholderText('Rua, numero e complemento')).toHaveValue('Rua A')
  expect(screen.getByText(/Tarifa cadastrada/)).toHaveTextContent('20,00')
  fireEvent.click(screen.getByRole('button', { name: 'Confirmar reserva' }))
  expect(create).not.toHaveBeenCalled()
  expect(screen.getByText(/Confirme a tarifa do MotoDog sugerido/)).toBeVisible()
  fireEvent.change(transport(), { target: { value: 'cliente_leva' } })
  apply()
  expect(transport()).toHaveValue('cliente_leva')
})
it('não sugere transporte de outro pacote, esgotado, nem ao editar uma reserva existente', () => {
  modal([subscription({ services_reserved: { motodog: 4 } }), subscription({ id: 'separate', subscription_plans: { active:true, name: 'Só transporte', services:[ride] } })])
  selectPet()
  fireEvent.click(screen.getByRole('button', { name: 'Usar 2 pacotes ativos' }))
  expect(transport()).toHaveValue('cliente_leva')
  cleanup()
  modal([subscription()], { appt: { id: 'existing', pets: pet, service_type: 'bath_small', service_group: 'banho_tosa', scheduled_at:'2026-12-22T15:00:00Z', motodog:{mode:'somente_levar'} } })
  apply()
  expect(transport()).toHaveValue('somente_levar')
})
it('remove a sugestão ao tirar o serviço e mantém a tarifa somente por ação explícita', () => {
  modal()
  selectPet(); apply()
  fireEvent.click(screen.getByRole('button', { name:'Remover Banho pequeno' }))
  expect(transport()).toHaveValue('cliente_leva')
  apply()
  fireEvent.click(screen.getByRole('button', { name:/Usar MotoDog com a tarifa/ }))
  expect(transport()).toHaveValue('buscar_e_levar')
  expect(screen.queryByRole('button', { name: /Usar MotoDog com a tarifa/ })).toBeNull()
})
