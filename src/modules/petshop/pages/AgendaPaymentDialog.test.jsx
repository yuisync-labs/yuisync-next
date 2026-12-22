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
afterEach(() => { cleanup(); vi.resetAllMocks() })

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
