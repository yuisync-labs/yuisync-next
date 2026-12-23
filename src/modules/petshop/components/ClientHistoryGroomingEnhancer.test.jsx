import React from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { ClientHistoryGroomingEnhancer } from './ClientHistoryGroomingEnhancer'

const mocks = vi.hoisted(() => ({ save: vi.fn(), read: vi.fn(), tenant: 'tenant' }))
vi.mock('../../../context/AuthContext', () => ({ useAuthCtx: () => ({ activeTenantId: mocks.tenant }) }))
vi.mock('../../../context/ModuleContext', () => ({ useModuleCtx: () => ({ activeModuleId: 'petshop' }) }))
vi.mock('../../../lib/supabase', () => ({ supabase: { from: () => {
  let writing = false
  const q = { select: () => q, eq: () => q, update: () => { writing = true; return q },
    then: resolve => (writing ? mocks.save() : (mocks.read() || Promise.resolve({ data: [], error: null }))).then(resolve) }
  return q
} } }))
afterEach(() => { cleanup(); document.querySelector('[data-test-machine-card]')?.remove(); vi.resetAllMocks(); mocks.tenant = 'tenant' })

it('continua a conclusao no card atual quando o anterior foi substituido durante o salvamento da maquina', async () => {
  let resolve
  mocks.save.mockImplementation(() => new Promise(r => { resolve = r }))
  const card = document.createElement('div')
  card.dataset.testMachineCard = 'true'
  card.dataset.yuisyncAppointmentId = 'bebe'
  card.dataset.yuisyncRequiresMachineNumber = 'true'
  card.innerHTML = '<button data-yuisync-action="complete">Concluir tosa BEBÊ</button>'
  document.body.append(card)
  render(<ClientHistoryGroomingEnhancer />)
  fireEvent.click(card.firstElementChild)
  fireEvent.click(await screen.findByRole('button', { name: '10', exact: true }))
  fireEvent.click(screen.getByRole('button', { name: 'Concluir atendimento' }))
  await waitFor(() => expect(mocks.save).toHaveBeenCalledOnce())
  const replacement = card.firstElementChild.cloneNode(true)
  card.replaceChildren(replacement)
  const completed = vi.fn()
  replacement.addEventListener('click', completed)
  await act(async () => resolve({ data: null, error: null }))
  expect(completed).toHaveBeenCalledOnce()
  expect(screen.queryByRole('heading', { name: 'Concluir tosa' })).not.toBeInTheDocument()
})

it('não lê clientes ao montar; dois cliques simultâneos fazem só uma leitura e a troca de loja descarta a resposta', async () => {
  let finish
  mocks.read.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
  const Wrap = () => <><button data-yuisync-client-history="group:t1">Abrir A</button><ClientHistoryGroomingEnhancer /></>
  const view = render(<Wrap/>)
  expect(mocks.read).not.toHaveBeenCalled()
  fireEvent.click(screen.getByText('Abrir A'))
  fireEvent.click(screen.getByText('Abrir A'))
  await waitFor(() => expect(mocks.read).toHaveBeenCalledTimes(1))
  mocks.tenant = 'outra-loja'
  view.rerender(<Wrap/>)
  await act(async () => finish({ data: [{id:'p',name:'Cliente anterior', details:{ tutor_group_id:'t1' }}], error:null }))
  expect(screen.queryByText('Cliente anterior')).toBeNull()
  expect(mocks.read).toHaveBeenCalledTimes(1)
})
