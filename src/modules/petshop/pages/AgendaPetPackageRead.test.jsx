import {act, cleanup, fireEvent, render, screen, waitFor} from '@testing-library/react'
import {afterEach,expect,it,vi} from 'vitest'
import {ApptModal} from './AgendaPage'
afterEach(cleanup)
const a={id:'aaa',pet_name:'Luna',owner_name:'Maria',species:'dog',weight_kg:7,address:'Rua A'}
const b={id:'bbb',pet_name:'Mel',owner_name:'Bia',species:'dog',weight_kg:7}
const service={value:'banho_p',label:'Banho pequeno',duration:50,price:55,group_type:'banho_tosa'}
const sub=(p)=>({id:'mensal',pet_id:p,client_id:'cliente',status:'active',subscription_plans:{name:'Pacote de '+p,active:true,services:[{service_type:'banho_p',qty_per_cycle:4},{service_type:'motodog',qty_per_cycle:4}]}})
const def=()=>{let resolve,reject;const promise=new Promise((r,j)=>{resolve=r;reject=j});return {promise,resolve,reject}}
const selectOwner=(name)=>fireEvent.click(screen.getByRole('option',{name}))
const mount=(load,extra={})=>render(<ApptModal appt={{service_type:'banho_p'}} pets={[a,b]} services={[service]} loadPetPackages={load} onClose={()=>{}} onCreate={()=>{}} {...extra}/>)
const save=()=>screen.getByRole('button',{name:'Confirmar reserva'})

it('does not consult a tenant list or show an old balance; late and failed reads cannot silently turn a package into an avulso',async()=>{
  const pa=def(),pb=def(),load=vi.fn().mockReturnValueOnce(pa.promise).mockReturnValueOnce(pb.promise).mockResolvedValueOnce([])
  mount(load)
  expect(load).not.toHaveBeenCalled()
  selectOwner(/Maria/);await waitFor(()=>expect(load).toHaveBeenCalledWith({agendaPetId:'aaa'}))
  expect(save()).toBeDisabled()
  fireEvent.click(screen.getByRole('button',{name:/Alterar$/}));selectOwner(/Bia/)
  await waitFor(()=>expect(load).toHaveBeenCalledWith({agendaPetId:'bbb'}))
  await act(async()=>pa.resolve([sub('aaa')]))
  expect(screen.queryByText('Pacote de aaa')).not.toBeInTheDocument()
  expect(save()).toBeDisabled()
  await act(async()=>pb.reject(new Error('offline')))
  expect(save()).toBeDisabled()
  expect(screen.queryByText(/não possui pacote ativo/)).not.toBeInTheDocument()
  fireEvent.click(screen.getByText('Tentar de novo'))
  await waitFor(()=>expect(save()).toBeEnabled())
  expect(load.mock.calls.map(([x])=>x.agendaPetId)).toEqual(['aaa','bbb','bbb'])
  expect(screen.getByText(/não possui pacote ativo/)).toBeInTheDocument()
})
it('uses live remaining reservations on every open (no persistent cache) and respects the package transport choice',async()=>{
  const load=vi.fn().mockResolvedValueOnce([sub(a.id)]).mockResolvedValueOnce([])
  const opened=mount(load)
  selectOwner(/Maria/)
  fireEvent.focus(screen.getByLabelText('Buscar servico para adicionar'))
  fireEvent.click(screen.getByRole('option',{name:/^Banho pequeno/}))
  await screen.findByText(/Pacote de aaa/, {selector:'p'})
  await waitFor(()=>expect(screen.getByLabelText('Transporte do pet')).toHaveValue('buscar_e_levar'))
  opened.unmount()
  mount(load);selectOwner(/Maria/);await screen.findByText(/não possui pacote ativo/)
  expect(load.mock.calls).toEqual([[{agendaPetId:'aaa'}],[{agendaPetId:'aaa'}]])
})
it('does not override a manual transport choice while data is pending or reload every client after a booking',async()=>{
  const pending=def(),load=vi.fn().mockReturnValue(pending.promise),create=vi.fn().mockResolvedValue({status:'agendado'})
  mount(load,{onCreate:create})
  selectOwner(/Maria/)
  fireEvent.focus(screen.getByLabelText('Buscar servico para adicionar'))
  fireEvent.click(screen.getByRole('option',{name:/^Banho pequeno/}))
  fireEvent.change(screen.getByLabelText('Transporte do pet'),{target:{value:'cliente_leva'}})
  await act(async()=>pending.resolve([sub(a.id)]))
  await waitFor(()=>expect(save()).toBeEnabled())
  expect(screen.getByLabelText('Transporte do pet')).toHaveValue('cliente_leva')
  fireEvent.click(save());await waitFor(()=>expect(create).toHaveBeenCalledOnce())
  expect(load.mock.calls).toEqual([[{agendaPetId:'aaa'}]])
})

it('refreshes the same pet when reselected without resetting its manually edited notes',async()=>{
  const load=vi.fn().mockResolvedValueOnce([sub(a.id)]).mockResolvedValueOnce([])
  mount(load);selectOwner(/Maria/)
  await screen.findByText(/Pacote de aaa/, {selector:'p'})
  fireEvent.change(screen.getByRole('textbox',{name:'Observacoes do agendamento'}),{target:{value:'Anotação da visita'}})
  fireEvent.click(screen.getByRole('button',{name:/Alterar$/}));selectOwner(/Maria/)
  await screen.findByText(/não possui pacote ativo/)
  expect(screen.getByRole('textbox',{name:'Observacoes do agendamento'})).toHaveValue('Anotação da visita')
  expect(load.mock.calls).toEqual([[{agendaPetId:'aaa'}],[{agendaPetId:'aaa'}]])
})
