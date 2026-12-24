import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, afterEach, expect, it, vi } from 'vitest'
import Planos from './PlanosResponsivePage'

const ctx = vi.hoisted(() => ({ tenant: 'loja-a' }))
vi.mock('../../../context/AuthContext', () => ({ useAuthCtx: () => ({activeTenantId:ctx.tenant}) }))
vi.mock('../../../context/ModuleContext', () => ({ useModuleCtx: () => ({activeModuleId:'petshop'}) }))
vi.mock('../hooks/usePetshopOperations', () => ({ BILLING_CYCLES: {}, usePetshopAdvanced: () => ({loadPetshopServices: async () => []}) }))
const plan = { id:'p', name: 'Banho semanal', price: 100, billing_cycle:'monthly', active:true, services:[] }
const pet = (name) => ({ id:name, tutor_group_id:'t', pet_name:name, owner_name:'Tutor' })
let directory
let counts
let listed
let saleResult
beforeEach(() => {
  counts={directory:0,plans:0,subscriptions:0}
  ctx.tenant='loja-a'; listed=[]; saleResult=null; sessionStorage.clear()
  directory=async()=>Response.json({clients:[]})
  vi.stubGlobal('fetch',vi.fn(async(url, options)=>{
    if(url.includes('/clients')) { counts.directory++; return directory() }
    if(url.endsWith('/subscriptions') && options?.method==='POST') return Response.json({subscription:saleResult})
    if(url.endsWith('/subscriptions')) return Response.json({subscriptions: saleResult?[saleResult]:[]})
    if(url.endsWith('/plans')) { counts.plans++; return Response.json({plans:[plan]}) }
    if(url.endsWith('/subscriptions?cycle_dates=1')) { counts.subscriptions++; return Response.json({subscriptions:listed}) }
    throw new Error('Chamada inesperada: '+url)
  }))
})
afterEach(()=>{cleanup();vi.unstubAllGlobals()})
it('does not read the directory on browse, filter or explicit refresh; reopening the sale sees changes from another desk',async()=>{
  render(<Planos/>)
  await screen.findByText(plan.name)
  fireEvent.change(screen.getByLabelText('Pesquisar assinantes'), {target:{value:'Banho'}})
  fireEvent.click(screen.getByText('Atualizar'))
  await screen.findByText(plan.name)
  expect(counts).toEqual({directory:0,plans:2,subscriptions:2})
  let name='Bolota'
  directory=async()=>Response.json({clients:[pet(name)]})
  async function pick(){
    fireEvent.click(screen.getByText('Vender pacote'))
    fireEvent.click(await screen.findByText('Pesquisar tutor ou pet'))
    await screen.findByText(name)
    fireEvent.click(screen.getByLabelText('Fechar assinatura'))
  }
  await pick();name='Rex';await pick()
  expect(counts.directory).toBe(2)
})
it('does not open a sale after partial pagination failure, allows retry, discards a late result from the previous tenant', async()=>{
  const page=render(<Planos/>); await screen.findByText(plan.name)
  directory=async()=>counts.directory===1?Response.json({clients:[pet('antigo')],next_cursor:'next'}):Response.json({}, {status:503})
  fireEvent.click(screen.getByText('Vender pacote'))
  await screen.findByText(/Não foi possível carregar os clientes/)
  expect(screen.queryByRole('dialog')).toBeNull()
  let finish
  directory=()=>new Promise(resolve=>{finish=resolve})
  fireEvent.click(screen.getByText('Vender pacote'))
  await waitFor(()=>expect(finish).toBeTypeOf('function'))
  ctx.tenant='loja-b';page.rerender(<Planos/>);await screen.findByText(plan.name)
  await act(async()=>finish(Response.json({clients:[pet('loja-a')]})))
  expect(screen.queryByRole('dialog')).toBeNull()
  directory=async()=>Response.json({clients:[pet('loja-b')]})
  fireEvent.click(screen.getByText('Vender pacote'))
  fireEvent.click(await screen.findByText('Pesquisar tutor ou pet'))
  expect(await screen.findByText('loja-b')).toBeTruthy()
  expect(screen.queryByText('loja-a')).toBeNull()
})

it('goes to checkout for a confirmed pending sale without rereading the plans being left, then reloads on returning', async()=>{
  const name='Bolota'
  directory=async()=>Response.json({clients:[pet(name)]})
  saleResult={id:'subscription-1', pet_id:name, client_id:'t', status:'pending_payment', subscription_plans:plan, client:{pet_name:name}}
  render(<Planos/>);await screen.findByText(plan.name)
  fireEvent.click(screen.getByText('Vender pacote'))
  fireEvent.click(await screen.findByText('Pesquisar tutor ou pet'))
  fireEvent.click(await screen.findByText(name))
  sessionStorage.setItem('yuisync:package-first-appointment-at','2026-12-24T12:00:00Z')
  fireEvent.click(screen.getByText('Continuar para pagamento'))
  expect(await screen.findByRole('heading',{name:'Pagamentos de Pacotes'})).toBeTruthy()
  expect(sessionStorage.getItem('yuisync:subscription-focus')).toBe('subscription-1')
  expect(counts).toEqual({directory:1,plans:1,subscriptions:1})
  fireEvent.click(screen.getByText('Planos e assinantes'))
  await screen.findByText(plan.name)
  expect(counts).toEqual({directory:1,plans:2,subscriptions:2})
})
