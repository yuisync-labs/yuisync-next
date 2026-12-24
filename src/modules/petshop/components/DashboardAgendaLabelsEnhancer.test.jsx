import { act, cleanup, render, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { DashboardAgendaLabelsEnhancer } from './DashboardAgendaLabelsEnhancer'

const m = vi.hoisted(() => ({ tenant: 'shop-a', lookup: vi.fn() }))
vi.mock('../../../context/AuthContext', () => ({ useAuthCtx: () => ({ activeTenantId: m.tenant }) }))
vi.mock('../../../context/ModuleContext', () => ({ useModuleCtx: () => ({ activeModuleId: 'petshop' }) }))
vi.mock('../../../lib/supabase', () => ({ supabase: { from: () => {
  const builder = { select: () => builder, eq: (key, value) => key === 'tenant_id' ? m.lookup(value) : builder }
  return builder
} } }))

const table = (text) => <section className="rounded-xl2"><h2>Agenda de hoje</h2><table>
  <thead><tr><th>Pet</th><th>Serviço</th></tr></thead>
  <tbody><tr><td><p>Sul</p><p>dog</p></td><td>{text}</td></tr></tbody>
</table></section>
const view = (text) => <>{table(text)}<DashboardAgendaLabelsEnhancer/></>
// Wait until the queued DOM work has had an opportunity to run (not just effect setup).
const frame = () => act(async () => { await new Promise(resolve => window.requestAnimationFrame(() => window.requestAnimationFrame(resolve))) })
afterEach(() => { cleanup(); m.tenant = 'shop-a'; m.lookup.mockReset(); window.history.replaceState(null, '', '/') })

it('opens no label query on Agenda or readable Dashboard rows; lazily resolves the first code once', async () => {
  m.lookup.mockResolvedValue({data:[{id:'s',code:'catalog_s',name:'Banho especial'}]})
  window.history.replaceState(null, '', '/petshop/agenda')
  const v = render(view('catalog_s'))
  await frame()
  expect(m.lookup).not.toHaveBeenCalled()
  window.history.replaceState(null, '', '/petshop/dashboard')
  v.rerender(view('Tosa pronta'))
  await waitFor(() => expect(v.getByText('CÃO')).toBeInTheDocument())
  expect(m.lookup).not.toHaveBeenCalled()
  v.rerender(view('catalog_s'))
  await waitFor(() => expect(v.getByText('Banho especial')).toBeInTheDocument())
  await frame()
  expect(m.lookup).toHaveBeenCalledExactlyOnceWith('shop-a')
  v.rerender(view('Serviço recente'))
  await frame()
  expect(v.getByText('Serviço recente')).not.toHaveAttribute('title')
  expect(m.lookup).toHaveBeenCalledTimes(1)
})

it('never reuses a delayed service label after the tenant changes', async () => {
  let finish
  m.lookup.mockImplementationOnce(() => new Promise(resolve => {finish = resolve}))
    .mockResolvedValueOnce({data:[{id:'s',code:'catalog_s',name:'Loja B serviço'}]})
  window.history.replaceState(null, '', '/petshop/dashboard')
  const v = render(view('catalog_s'))
  await waitFor(() => expect(m.lookup).toHaveBeenCalledWith('shop-a'))
  m.tenant = 'shop-b'
  v.rerender(view('catalog_s'))
  await waitFor(() => expect(v.getByText('Loja B serviço')).toBeInTheDocument())
  await act(async () => finish({data:[{id:'s',code:'catalog_s',name:'Loja A serviço'}]}))
  await frame()
  expect(v.queryByText('Loja A serviço')).not.toBeInTheDocument()
  expect(m.lookup.mock.calls).toEqual([['shop-a'], ['shop-b']])
})

it('still intercepts the commission receipt on the user click without waiting for a catalog lookup', async () => {
  window.history.replaceState(null, '', '/petshop/comissao')
  const pop = { document: {write:vi.fn(),close:vi.fn(),images:[]},addEventListener:vi.fn(),focus:vi.fn(),print:vi.fn() }
  const open = vi.spyOn(window,'open').mockReturnValue(pop)
  try {
    const oldHandler = vi.fn()
    const v = render(<><button onClick={oldHandler}>Imprimir resumo geral</button><DashboardAgendaLabelsEnhancer/></>)
    v.getByRole('button').click()
    expect(open).toHaveBeenCalledExactlyOnceWith('', '_blank')
    expect(pop.document.write.mock.calls[0][0]).toContain('Resumo geral de comissoes')
    expect(pop.print).toHaveBeenCalledTimes(1)
    expect(oldHandler).not.toHaveBeenCalled()
    await frame()
    expect(m.lookup).not.toHaveBeenCalled()
  } finally { open.mockRestore() }
})
