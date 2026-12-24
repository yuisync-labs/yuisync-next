import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import ServicosPage from './ServicosPage'

const api = vi.hoisted(() => ({ loadPetshopServices: vi.fn(), savePetshopService: vi.fn() }))
vi.mock('../hooks/usePetshopOperations', () => ({ usePetshopAdvanced: () => api }))
afterEach(cleanup)

it('oferece 50 ao criar banho e não perde a duração depois de uma escolha manual', async () => {
  api.loadPetshopServices.mockResolvedValue([])
  render(<ServicosPage />)
  await screen.findByText(/Nenhum serviço nesta área/)
  fireEvent.click(screen.getByRole('button', { name: 'Novo serviço' }))
  const name = screen.getByPlaceholderText('Ex.: Banho porte pequeno')
  const minutes = screen.getByLabelText('Duração do serviço em minutos')
  fireEvent.change(name, { target: { value: 'Banho porte médio' } })
  expect(minutes).toHaveValue(50)
  fireEvent.change(minutes, { target: { value: '55' } })
  fireEvent.change(name, { target: { value: 'Banho especial' } })
  expect(minutes).toHaveValue(55)
})

it('permite alterar só a duração de um produto vinculado sem editar nome ou preço', async () => {
  api.loadPetshopServices.mockResolvedValue([{
    id: 'srv', code: 'banho-p', name: 'Banho porte pequeno', source_product_id: 'sku',
    service_source: 'product', group_type: 'banho_tosa', default_price: 55, default_duration_min: 60,
  }])
  render(<ServicosPage />)
  fireEvent.click(await screen.findByRole('button', { name: 'Regras' }))
  expect(screen.getByDisplayValue('Banho porte pequeno')).toBeDisabled()
  fireEvent.change(screen.getByLabelText('Duração do serviço em minutos'), { target: { value: '50' } })
  fireEvent.click(screen.getByRole('button', { name: 'Salvar regras' }))
  await waitFor(() => expect(api.savePetshopService).toHaveBeenCalledWith(expect.objectContaining({
    id: 'srv', source_product_id: 'sku', default_duration_min: 50, default_price: 55,
  })))
})
