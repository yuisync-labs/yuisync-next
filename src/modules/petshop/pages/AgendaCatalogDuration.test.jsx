import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { ApptModal } from './AgendaPage'

afterEach(cleanup)
const pet = { id: 'luna', owner_name: 'Tutor', pet_name: 'Luna', species: 'dog', weight_kg: 8 }
const bath = { code: 'catalog_bath', value: 'catalog_bath', label: 'Banho premium', default_duration_min: 50, duration: 40, price: 55, group_type: 'banho_tosa' }
const seed = { value: 'banho', label: 'Banho', duration: 60, price: 60, group_type: 'banho_tosa' }
const complement = { value: 'nail', label: 'Unhas', duration: 20, price: 10, group_type: 'banho_tosa' }
const saved = { id: 'existing', service_type: bath.value, pets: pet, duration_min: 70, scheduled_at: '2026-12-22T09:00:00-03:00' }
const open = (appt) => {
  const onUpdate = vi.fn(), onCreate = vi.fn()
  render(<ApptModal appt={appt} pets={[pet]} services={[bath, seed, complement]} onCreate={onCreate} onUpdate={onUpdate} onClose={() => {}} />)
  return { onCreate, onUpdate }
}
const search = () => fireEvent.focus(screen.getByLabelText('Buscar servico para adicionar'))
const minutes = () => screen.getByRole('spinbutton', { name: 'Duracao total do agendamento' })
const pick = (query) => { search(); fireEvent.click(screen.getByRole('option', { name: query })) }

it('mostra 50 min na busca e no item, aplica ao salvar sem trocar pela regra de peso', async () => {
  const { onCreate } = open({ serviceGroup: 'banho_tosa', date: '2026-12-22', time: '09:00' })
  fireEvent.change(screen.getByLabelText('Buscar cliente ou pet'), { target: { value: 'Tutor' } })
  fireEvent.click(screen.getByRole('option', { name: /Tutor/ }))
  search()
  expect(screen.queryByRole('option', { name: /^Banho .*60 min/ })).not.toBeInTheDocument()
  fireEvent.click(screen.getByRole('option', { name: /Banho premium.*50 min/i }))
  expect(screen.getByRole('button', { name: 'Remover Banho premium' }).parentElement).toHaveTextContent('50 min')
  expect(minutes()).toHaveValue(50)
  fireEvent.click(screen.getByRole('button', { name: 'Confirmar reserva' }))
  await waitFor(() => expect(onCreate).toHaveBeenCalledWith(expect.objectContaining({ duration_min: 50, service_type: bath.value })))
})

it('preserva duração já reservada ao abrir ou salvar sem mudar os serviços', async () => {
  const { onUpdate } = open(saved)
  expect(minutes()).toHaveValue(70)
  fireEvent.click(screen.getByRole('button', { name: 'Salvar alteracoes' }))
  await waitFor(() => expect(onUpdate).toHaveBeenCalledWith(saved.id, expect.objectContaining({ duration_min: 70 })))
})

it('recalcula a mudança de serviço e respeita a edição manual durante a seleção', async () => {
  const { onUpdate } = open(saved)
  fireEvent.click(screen.getByRole('button', { name: 'Remover Banho premium' }))
  pick(/Unhas/)
  expect(minutes()).toHaveValue(20)
  fireEvent.change(minutes(), { target: { value: '85' } })
  pick(/Banho premium/)
  expect(minutes()).toHaveValue(85)
  fireEvent.click(screen.getByRole('button', { name: 'Salvar alteracoes' }))
  await waitFor(() => expect(onUpdate).toHaveBeenCalledWith(saved.id, expect.objectContaining({ duration_min: 85 })))
})

it('continua exibindo e salvando o serviço genérico num agendamento antigo', async () => {
  const { onUpdate } = open({ ...saved, service_type: seed.value })
  expect(screen.getByRole('button', { name: 'Remover Banho' })).toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: 'Salvar alteracoes' }))
  await waitFor(() => expect(onUpdate).toHaveBeenCalledWith(saved.id, expect.objectContaining({ service_type: 'banho', duration_min: 70 })))
})
