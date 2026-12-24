import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { ApptModal } from './AgendaPage'

afterEach(cleanup)
const pet = { id: 'pet', owner_name: 'Rita', pet_name: 'Lua', species: 'dog', weight_kg: 8 }
const item = i => ({ value: 'srv_' + i, label: 'Banho ' + String(i).padStart(3, '0'), duration: 50, price: 55, group_type: 'banho_tosa' })
const catalog = Array.from({ length: 41 }, (_, i) => item(i))
const search = () => screen.getByLabelText('Buscar servico para adicionar')
const toggle = () => screen.getByRole('button', { name: 'Adicionar outro servico' })
const list = () => screen.getByRole('listbox', { name: 'Servicos encontrados' })
const options = () => within(list()).getAllByRole('option')
const mount = (extra = {}) => render(<ApptModal appt={{ serviceGroup: 'banho_tosa', pet_id: pet.id }} pets={[pet]}
  services={catalog.slice().reverse()} onCreate={vi.fn()} onClose={() => {}} {...extra}/>)

it('mantém até doze opções no DOM por vez e dá acesso a todo catálogo em ordem, sem pular nem repetir', async () => {
  mount()
  fireEvent.focus(search())
  const seen = []
  while (true) {
    const page = options().map(x => x.textContent.slice(0, 9))
    expect(page.length).toBeLessThanOrEqual(12)
    seen.push(...page)
    const next = screen.getByRole('button', { name: 'Mostrar mais serviços' })
    if (next.disabled) break
    fireEvent.click(next)
  }
  expect(seen).toEqual(catalog.map(s => s.label))
  expect(screen.getByText('37–41 de 41')).toBeVisible()
  fireEvent.click(screen.getByRole('button', { name: 'Serviços anteriores' }))
  expect(options()[0]).toHaveTextContent('Banho 024')
  await waitFor(() => expect(options()[0]).toHaveFocus())
})

it('busca no catálogo completo a partir de qualquer página, seleciona o item e conserva o escolhido ao reabrir', () => {
  mount()
  fireEvent.focus(search())
  fireEvent.click(screen.getByRole('button', { name: 'Mostrar mais serviços' }))
  fireEvent.change(search(), { target: { value: '040' } })
  expect(options()).toHaveLength(1)
  fireEvent.click(options()[0])
  expect(screen.getByRole('button', { name: 'Remover Banho 040' })).toBeVisible()
  fireEvent.focus(search())
  expect(options()[0]).toHaveTextContent('Banho 000')
  fireEvent.change(search(), { target: { value: '040' } })
  expect(within(list()).queryAllByRole('option')).toHaveLength(0)
  expect(screen.getByText('Nenhum servico encontrado nesta busca.')).toBeVisible()
})

it('prioriza e marca o serviço coberto, mantém peso e catálogo genérico fora da seleção indevida', () => {
  const restricted = { ...item(0), min_weight_kg: 12 }
  const covered = item(40)
  const sub = { id: 'sub', status: 'active', client_id:'owner', pet_id:pet.id,
    subscription_plans:{name:'Plano',active:true,services:[{service_type:covered.value, service_code:covered.value, service_name:covered.label, qty_per_cycle:4}]} }
  mount({ services:[...catalog.slice(1), restricted, { value:'banho', label:'Banho', price:60, duration:60, group_type:'banho_tosa' }], subscriptions:[sub] })
  fireEvent.focus(search())
  expect(options()[0]).toHaveTextContent('Banho 040')
  expect(options()[0]).toHaveTextContent('Pacote')
  expect(options()[0]).toHaveTextContent('0,00')
  expect(options()[1]).toHaveTextContent(restricted.label)
  expect(options()[1]).toBeDisabled()
  expect(options()[1]).toHaveTextContent('Faixa de peso')
  expect(screen.getByText('1–12 de 41')).toBeVisible()
})

it('permite teclado sem roubar Home do campo de pesquisa e devolve foco ao fechar', async () => {
  mount()
  search().focus()
  fireEvent.focus(search())
  fireEvent.keyDown(search(), {key:'Home'})
  expect(search()).toHaveFocus()
  fireEvent.keyDown(search(), {key:'ArrowDown'})
  expect(options()[0]).toHaveFocus()
  fireEvent.keyDown(options()[0], {key:'End'})
  expect(options()[11]).toHaveFocus()
  fireEvent.keyDown(options()[11], {key:'Escape'})
  expect(screen.queryByRole('listbox', {name:'Servicos encontrados'})).toBeNull()
  expect(toggle()).toHaveFocus()
})
