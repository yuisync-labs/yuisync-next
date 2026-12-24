import React from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import AgendaPage from './AgendaPage'

const mocks = vi.hoisted(() => ({
  ctx: {}, appointments: [], load: vi.fn(), update: vi.fn(),
  loadServices: vi.fn().mockResolvedValue([{ code: 'banho', name: 'Banho', group_type: 'banho_tosa', default_price: 50 }]),
  loadSubscriptions: vi.fn().mockResolvedValue([]),
}))
vi.mock('../../../shared/hooks/useAppointments', () => ({ useAppointments: () => ({
  appointments: mocks.appointments, loading: false, load: mocks.load, update: mocks.update,
  create: vi.fn(), updateStatus: vi.fn(), remove: vi.fn(), serviceLabel: () => 'Banho',
  statusBadge: status => ({ label: status === 'concluido' ? 'Concluído' : 'Agendado', cls: '' }),
}) }))
vi.mock('../../../shared/hooks/useClients', () => ({ useClients: () => ({ clients: [], load: mocks.load, search: vi.fn() }) }))
vi.mock('../hooks/usePetshopAdvanced', () => ({ usePetshopServiceReader: () => mocks.loadServices }))
vi.mock('../hooks/useSubscriptionReader', () => ({ useSubscriptionReader: () => mocks.loadSubscriptions }))
vi.mock('../../../context/ModuleContext', () => ({ useModuleCtx: () => ({ activeModuleId: 'petshop' }) }))
vi.mock('../../../context/AuthContext', () => ({ useAuthCtx: () => mocks.ctx }))
afterEach(cleanup)
beforeEach(() => {
  vi.clearAllMocks()
  mocks.ctx = {activeTenantId:'shop',session:{user:{id:'old'}},profile:{id:'old',role:'owner',allowed_modules:['petshop']},storeSettings:{petshop_operational_staff:[{key:'a',name:'Ana',active:true}]}}
  mocks.loadServices.mockResolvedValue([{ code: 'banho', name: 'Banho', group_type: 'banho_tosa', default_price: 50 }])
  const day = new Date(); day.setHours(9, 0, 0, 0)
  mocks.appointments = [{ id: 'appt', scheduled_at: day.toISOString(), duration_min: 60,
    status: 'agendado', service_group: 'banho_tosa', service_type: 'banho', responsible_staff_key: null,
    service_items: [{ code: 'banho', name: 'Banho', unit_price: 50 }],
    pets: { id: 'pet', pet_name: 'Rex', owner_name: 'Maria', species: 'dog' } }]
})


const start=async view=>{
  await waitFor(()=>expect(mocks.loadServices).toHaveBeenCalled())
  fireEvent.click(view.container.querySelector('[data-yuisync-native-appointment-id="appt"] .yuisync-card-content'))
  fireEvent.change(screen.getByLabelText('Status do agendamento'),{target:{value:'concluido'}})
  await waitFor(()=>expect(screen.getByRole('button',{name:/Salvar/})).toBeEnabled())
  fireEvent.click(screen.getByRole('button',{name:/Salvar/}))
  await waitFor(()=>expect(mocks.update).toHaveBeenCalledTimes(1))
}
const change=kind=>{
 if(kind==='tenant')mocks.ctx={...mocks.ctx,activeTenantId:'another'}
 if(kind==='user')mocks.ctx={...mocks.ctx,session:{user:{id:'new'}},profile:{id:'new',role:'owner'}}
 if(kind==='role')mocks.ctx={...mocks.ctx,profile:{...mocks.ctx.profile,role:'viewer',allowed_modules:[]}}
 if(kind==='session')mocks.ctx={...mocks.ctx,session:{user:{id:'old'}}}
}
it.each(['tenant','user','role','session'])('editor descarta apresentação tardia após mudar %s',async kind=>{
 const confirm=vi.spyOn(window,'confirm').mockReturnValue(true),open=vi.fn()
 let finish;mocks.update.mockImplementation(()=>new Promise(r=>{finish=r}))
 const old={...mocks.appointments[0],status:'concluido',tenant_id:'shop'}
 const view=render(<AgendaPage onOpenPayment={open}/>)
 try{
   await start(view);expect(mocks.update).toHaveBeenCalledTimes(1)
   change(kind);mocks.appointments=[];view.rerender(<AgendaPage onOpenPayment={open}/>)
   expect(screen.queryByRole('heading',{name:'Editar Agendamento'})).toBeNull()
   await act(()=>finish(old))
   expect(open).not.toHaveBeenCalled()
   expect(screen.queryByText(/Atendimento coberto pelo pacote/)).toBeNull()
   expect(screen.queryByRole('button',{name:'Imprimir ficha',exact:true})).toBeNull()
   expect(mocks.update).toHaveBeenCalledTimes(1)
 }finally{confirm.mockRestore()}
})
it('editor mantém confirmação já iniciada após rerender normal sem trocar acesso',async()=>{
 const confirm=vi.spyOn(window,'confirm').mockReturnValue(true),open=vi.fn()
 let finish;mocks.update.mockImplementation(()=>new Promise(r=>{finish=r}))
 const old={...mocks.appointments[0],status:'concluido',tenant_id:'shop'}
 const view=render(<AgendaPage onOpenPayment={open}/>)
 try{
   await start(view)
   mocks.ctx={...mocks.ctx,storeSettings:{...mocks.ctx.storeSettings,business_name:'Mesma loja'}}
   view.rerender(<AgendaPage onOpenPayment={open}/>)
   await act(()=>finish(old))
   expect(open).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({id:'appt',status:'concluido'}),{reconciled:true})
   expect(mocks.update).toHaveBeenCalledTimes(1)
 }finally{confirm.mockRestore()}
})
it('editor não apresenta erro comprometido antigo no novo perfil; sem novo comando',async()=>{
 const confirm=vi.spyOn(window,'confirm').mockReturnValue(true),open=vi.fn()
 let fail;mocks.update.mockImplementation(()=>new Promise((_r,e)=>{fail=e}))
 const view=render(<AgendaPage onOpenPayment={open}/>)
 try{
   await start(view);change('role');mocks.appointments=[];view.rerender(<AgendaPage onOpenPayment={open}/>)
   await act(()=>fail(Object.assign(new Error('Conciliação pendente anterior'),{completionCommitted:true})))
   expect(screen.queryByText('Conciliação pendente anterior')).toBeNull();expect(open).not.toHaveBeenCalled()
   expect(mocks.update).toHaveBeenCalledTimes(1)
 }finally{confirm.mockRestore()}
})
