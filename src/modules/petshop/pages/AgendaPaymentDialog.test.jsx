import React from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import AgendaPaymentDialog from './AgendaPaymentDialog'

const mocks = vi.hoisted(() => ({ from: vi.fn(), rpc: vi.fn() }))
vi.mock('../../../context/AuthContext', () => ({ useAuthCtx: () => ({ storeSettings: {} }) }))
vi.mock('../../../lib/supabase', () => ({
  supabase: mocks, fmtCurrency: n => `R$ ${Number(n).toFixed(2)}`,
}))
const appt = { id: 'a1', price: 55, tenant_id: 't1', status: 'concluido', pets: { pet_name: 'Rex', owner_name: 'João' }, service_items: [{ name: 'Banho', unit_price: 55 }] }
const reconcile = 'reconcile_petshop_completed_appointment_package'
const confirm = 'checkout_petshop_appointment_transaction'
const open = (onClose=vi.fn(), appointment=appt) => render(<AgendaPaymentDialog tenantId="t1" appointment={appointment} onClose={onClose}/>)
function lookup(data = [], error = null) {
  const eq = vi.fn()
  const chain = { eq, select: vi.fn(), limit: vi.fn().mockResolvedValue({ data, error }) }
  eq.mockReturnValue(chain); chain.select.mockReturnValue(chain)
  mocks.from.mockReturnValue(chain)
  return chain
}
beforeEach(() => {
  lookup()
  mocks.rpc.mockImplementation(async name => name === reconcile ? { data: {} } : { data: { sale_id: 'sale1', payment_method: 'pix' } })
})
afterEach(() => { cleanup(); sessionStorage.clear(); vi.resetAllMocks() })

it('abre o card nativo no local e lê apenas a venda do agendamento no tenant; cancelar não cobra', async () => {
  const chain = lookup(), close = vi.fn()
  open(close)
  expect(screen.getByRole('dialog', { name: 'Pagamento do atendimento' })).toBeInTheDocument()
  expect(await screen.findByText('Rex')).toBeInTheDocument()
  expect(chain.eq.mock.calls).toEqual([['tenant_id','t1'],['module_id','petshop'],['status','concluido'],['appointment_id','a1']])
  expect(chain.limit).toHaveBeenCalledWith(1)
  expect(mocks.from).toHaveBeenCalledTimes(1)
  expect(mocks.rpc.mock.calls).toEqual([[reconcile,{p_appointment_id:'a1'}]])
  fireEvent.click(screen.getByRole('button', {name:'Cancelar'})); expect(close).toHaveBeenCalledOnce()
})

it('lança apenas uma vez, depois de confirmação explícita, mesmo com clique repetido', async () => {
  let finish
  mocks.rpc.mockImplementation((name) => name === reconcile ? Promise.resolve({data:{}}) : new Promise(r => { finish=r }))
  const close = vi.fn(); open(close)
  fireEvent.click(await screen.findByRole('button',{name:'Pix'}))
  const btn = screen.getByRole('button',{name:'Confirmar pagamento'}); fireEvent.click(btn); fireEvent.click(btn)
  expect(mocks.rpc.mock.calls.filter(([n]) => n===confirm)).toEqual([[confirm, {p_payload:expect.objectContaining({
    appointment_id:'a1',tenant_id:'t1',module_id:'petshop',payment_method:'pix',payment_splits:[],
  })}]])
  fireEvent.click(screen.getByRole('button',{name:'Fechar'})); expect(close).not.toHaveBeenCalled()
  expect(screen.queryByText('Pagamento conferido')).toBeNull()
  await act(async()=>finish({ data:{sale_id:'sale1',payment_method:'pix'} }))
  expect(screen.getByText('Pagamento conferido')).toBeInTheDocument()
  expect(screen.queryByRole('button',{name:'Confirmar pagamento'})).toBeNull()
})

it('venda já paga é somente leitura; pacote reconciliado sem saldo a pagar não cria venda', async () => {
  lookup([{id:'sale1',appointment_id:'a1',payment_method:'credito',created_at:'2026-10-15'}]); open()
  expect(await screen.findByText('Pagamento conferido')).toBeInTheDocument()
  expect(mocks.rpc).not.toHaveBeenCalled(); cleanup()
  lookup(); mocks.rpc.mockResolvedValue({data:{appointment:{price:0, service_items:[]}}}); open()
  expect(await screen.findByText('Nenhuma cobranca adicional e nenhuma nova receita.',{exact:false})).toBeInTheDocument()
  expect(screen.queryByRole('button',{name:'Confirmar pagamento'})).toBeNull()
})

it('não cobra split com centavo faltando; dois valores corretos usam a mesma transação do PDV', async () => {
  open()
  fireEvent.click(await screen.findByRole('checkbox'))
  fireEvent.change(screen.getByLabelText('Valor da forma 1'),{target:{value:'30'}})
  fireEvent.change(screen.getByLabelText('Valor da forma 2'),{target:{value:'24.99'}})
  fireEvent.click(screen.getByRole('button',{name:'Confirmar pagamento'}))
  expect(await screen.findByText(/precisam fechar exatamente/)).toBeInTheDocument()
  expect(mocks.rpc.mock.calls.filter(([name])=>name===confirm)).toHaveLength(0)
  fireEvent.change(screen.getByLabelText('Valor da forma 2'),{target:{value:'25'}})
  fireEvent.click(screen.getByRole('button',{name:'Confirmar pagamento'}))
  await waitFor(()=>expect(mocks.rpc).toHaveBeenCalledWith(confirm,{p_payload:expect.objectContaining({payment_splits:[
    {method:'dinheiro',amount:30,position:1},{method:'pix',amount:25,position:2},
  ]})}))
})

it('não inicia cobrança se a leitura falha e não confirma venda sem uma resposta real', async () => {
  lookup(null,{message:'Sem conexão'}); open()
  expect(await screen.findByRole('alert')).toHaveTextContent('Sem conexão')
  expect(mocks.rpc).not.toHaveBeenCalled(); lookup()
  fireEvent.click(screen.getByRole('button',{name:'Tentar novamente'}))
  const btn = await screen.findByRole('button',{name:'Confirmar pagamento'})
  mocks.rpc.mockResolvedValue({data:{}})
  fireEvent.click(btn)
  expect(await screen.findByText(/servidor não confirmou/)).toBeInTheDocument()
  expect(screen.queryByText('Pagamento conferido')).toBeNull()
})

it('após o PATCH confirmado só consulta a venda, sem reconciliar o pacote pela segunda vez', async () => {
  render(<AgendaPaymentDialog tenantId="t1" appointment={appt} reconciled onClose={vi.fn()}/>)
  expect(await screen.findByRole('button',{name:'Confirmar pagamento'})).toBeInTheDocument()
  expect(mocks.from).toHaveBeenCalledOnce()
  expect(mocks.rpc).not.toHaveBeenCalled()
})

it('recupera uma única venda concluída quando a resposta se perde e exibe o método realmente salvo', async () => {
  const chain = lookup()
  const records = []
  chain.limit.mockImplementation(async () => ({ data: [...records] }))
  mocks.rpc.mockImplementation(async name => {
    if (name === reconcile) return { data: {} }
    records.push({ id: 'sale1', appointment_id: appt.id, payment_method: 'credito', created_at: '2026-10-15' })
    throw new TypeError('Failed to fetch')
  })
  open()
  const btn = await screen.findByRole('button', { name: 'Confirmar pagamento' })
  fireEvent.click(screen.getByRole('button', { name: 'Pix' }))
  fireEvent.click(btn)
  fireEvent.click(btn)
  expect(await screen.findByText('Pagamento conferido')).toBeInTheDocument()
  expect(screen.getByText(/^Credito ·/)).toBeInTheDocument()
  expect(screen.queryByText(/^Pix ·/)).not.toBeInTheDocument()
  expect(screen.queryByRole('button', { name: 'Confirmar pagamento' })).not.toBeInTheDocument()
  expect(records).toHaveLength(1)
  expect(mocks.rpc.mock.calls.filter(([name]) => name === confirm)).toHaveLength(1)
  expect(chain.eq.mock.calls.slice(-4)).toEqual([
    ['tenant_id', 't1'], ['module_id', 'petshop'], ['status', 'concluido'], ['appointment_id', appt.id],
  ])
})

it('se a releitura falha, não encontra venda ou a tela é reaberta, só permite conferir sem lançar', async () => {
  const chain = lookup()
  chain.limit.mockResolvedValueOnce({ data: [] }).mockRejectedValueOnce(new TypeError('offline'))
  mocks.rpc.mockImplementation(async name => {
    if (name === reconcile) return { data: {} }
    throw new TypeError('connection reset')
  })
  const first = open()
  fireEvent.click(await screen.findByRole('button', { name: 'Confirmar pagamento' }))
  expect(await screen.findByRole('alert')).toHaveTextContent('Não receba novamente')
  const retry = screen.getByRole('button', { name: 'Conferir novamente' })
  await waitFor(() => expect(retry).toBeEnabled())
  fireEvent.click(retry)
  await waitFor(() => expect(retry).toBeEnabled())
  expect(chain.limit).toHaveBeenCalledTimes(3)
  expect(screen.queryByRole('button', { name: 'Confirmar pagamento' })).not.toBeInTheDocument()
  first.unmount()
  open()
  expect(await screen.findByRole('alert')).toHaveTextContent('Não receba novamente')
  expect(mocks.rpc.mock.calls.filter(([name]) => name === confirm)).toHaveLength(1)
  expect(mocks.rpc.mock.calls.filter(([name]) => name === reconcile)).toHaveLength(1)
  // The original request may commit after a previous empty read.
  chain.limit.mockResolvedValueOnce({ data: [{ id: 'late', appointment_id: appt.id, payment_method: 'pix' }] })
  fireEvent.click(screen.getByRole('button', { name: 'Conferir novamente' }))
  expect(await screen.findByText('Pagamento conferido')).toBeInTheDocument()
  expect(mocks.rpc.mock.calls.filter(([name]) => name === confirm)).toHaveLength(1)
})

it('uma rejeição explícita anterior à gravação mantém a correção manual, sem reenvio automático', async () => {
  const chain = lookup()
  mocks.rpc.mockImplementation(async name => name === reconcile ? { data: {} }
    : { error: { status: 409, code: 'PAYMENT_TOTAL_MISMATCH', message: 'Confira os valores informados' } })
  open()
  const btn = await screen.findByRole('button', { name: 'Confirmar pagamento' })
  fireEvent.click(btn)
  expect(await screen.findByText('Confira os valores informados')).toBeInTheDocument()
  expect(btn).toBeEnabled()
  expect(chain.limit).toHaveBeenCalledTimes(1)
  expect(mocks.rpc.mock.calls.filter(([name]) => name === confirm)).toHaveLength(1)
})

it('uma resposta idempotente confere a venda persistida sem exibir o meio escolhido na segunda tentativa', async () => {
  const chain = lookup()
  chain.limit.mockResolvedValueOnce({ data: [] }).mockResolvedValueOnce({
    data: [{ id: 'existing', appointment_id: appt.id, payment_method: 'pix' }],
  })
  mocks.rpc.mockImplementation(async name => name === reconcile ? { data: {} }
    : { data: { sale_id: 'existing', idempotent: true } })
  open()
  fireEvent.click(await screen.findByRole('button', { name: 'Confirmar pagamento' }))
  expect(await screen.findByText(/^Pix ·/)).toBeInTheDocument()
  expect(screen.queryByText(/^Dinheiro ·/)).not.toBeInTheDocument()
  expect(mocks.rpc.mock.calls.filter(([name]) => name === confirm)).toHaveLength(1)
})

it.each([{}, { appointment_id:'a1', appointment:{id:'a1',status:'scheduled'} }, { appointment_id:'a2', appointment:{id:'a2',status:'completed'} }])(
  'bloqueia cobrança de conclusão pendente sem resposta canônica do mesmo atendimento', async data => {
    mocks.rpc.mockResolvedValue({ data })
    open(vi.fn(), { ...appt, reconciliationPending:true })
    expect(await screen.findByRole('alert')).toHaveTextContent('Nenhuma cobrança foi iniciada')
    expect(screen.queryByRole('button',{name:/confirmar pagamento/i})).not.toBeInTheDocument()
    expect(mocks.rpc.mock.calls.map(([name])=>name)).toEqual([reconcile])
  })
