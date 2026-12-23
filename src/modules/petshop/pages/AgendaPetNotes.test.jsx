import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { ApptModal } from './AgendaPage'

afterEach(cleanup)
const luna = { id: 'luna', tutor_group_id: 'marcia', owner_name: 'Márcia', pet_name: 'Luna', notes: 'Cuidado com a pata' }
const mel = { ...luna, id: 'mel', pet_name: 'Mel', notes: '  Não usar secador  ' }
const sol = { id: 'sol', owner_name: 'Paula', pet_name: 'Sol', notes: '' }
const bath = { value: 'banho_p', label: 'Banho pequeno', duration: 50, price: 55, group_type: 'banho_tosa' }
const booked = { id: 'visita', pets: luna, scheduled_at: '2026-12-23T08:00:00-03:00', service_type: bath.value, notes: 'Instrução exclusiva desta visita' }
const notes = () => screen.getByRole('textbox', { name: 'Observacoes do agendamento' })
const changePet = () => fireEvent.click(screen.getByRole('button', { name: /Alterar$/ }))
const chooseTutor = (name) => fireEvent.click(screen.getByRole('option', { name }))
const write = (value) => fireEvent.change(notes(), { target: { value } })
function open(appt = booked) {
  const handlers = { onUpdate: vi.fn(), onCreate: vi.fn(), onClose: vi.fn() }
  render(<ApptModal appt={appt} pets={[luna, mel, sol]} services={[bath]} {...handlers} />)
  return handlers
}

it('limpa o texto ao trocar para outro tutor sem observação e salva vazio', async () => {
  const {onUpdate} = open()
  expect(notes()).toHaveValue(booked.notes)
  write('Não pode acompanhar o outro pet')
  changePet()
  chooseTutor(/Paula/)
  expect(notes()).toHaveValue('')
  fireEvent.click(screen.getByRole('button', { name: 'Salvar alteracoes' }))
  await waitFor(() => expect(onUpdate).toHaveBeenCalledWith(booked.id, expect.objectContaining({ pet_id: sol.id, notes: '' })))
})

it('troca para o outro pet do mesmo tutor, usa somente sua ficha e permite complementar', async () => {
  const {onUpdate} = open()
  changePet()
  chooseTutor(/Márcia/)
  fireEvent.click(screen.getByRole('button', { name: /^Mel/ }))
  expect(notes()).toHaveValue('Não usar secador')
  write('Não usar secador. Telefonar na saída.')
  fireEvent.click(screen.getByRole('button', { name: 'Salvar alteracoes' }))
  await waitFor(() => expect(onUpdate).toHaveBeenCalledWith(booked.id, expect.objectContaining({
    pet_id: mel.id, notes: 'Não usar secador. Telefonar na saída.',
  })))
  expect(mel.notes.trim()).toBe('Não usar secador')
})

it('reselecionar o mesmo pet mantém o texto desta visita, inclusive uma edição manual', () => {
  const {onUpdate} = open()
  write('Ajuste feito agora')
  changePet()
  chooseTutor(/Márcia/)
  fireEvent.click(screen.getByRole('button', { name: /^Luna/ }))
  expect(notes()).toHaveValue('Ajuste feito agora')
  expect(onUpdate).not.toHaveBeenCalled()
})

it('não transporta texto entre pets no novo agendamento e cancelar a edição não grava nada', () => {
  const {onCreate, onUpdate} = open({ serviceGroup: 'banho_tosa' })
  chooseTutor(/Márcia/)
  fireEvent.click(screen.getByRole('button', { name: /^Luna/ }))
  expect(notes()).toHaveValue(luna.notes)
  write('Observação da Luna')
  changePet()
  chooseTutor(/Paula/)
  expect(notes()).toHaveValue('')
  fireEvent.click(screen.getByRole('button', { name: 'Fechar agendamento' }))
  expect(onUpdate).not.toHaveBeenCalled()
  expect(onCreate).not.toHaveBeenCalled()
})
