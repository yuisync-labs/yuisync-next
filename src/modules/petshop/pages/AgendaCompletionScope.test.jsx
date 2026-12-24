import React from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, afterEach, expect, it, vi } from 'vitest'
import AgendaResolvedPage from './AgendaResolvedPage'
import { writeAndPrint } from '../../../lib/agendaReceiptPrint'

const mock=vi.hoisted(()=>({ctx:{},rows:[],updateStatus:vi.fn(),load:vi.fn()}))
vi.mock('../../../context/AuthContext',()=>({useAuthCtx:()=>mock.ctx}))
vi.mock('../../../shared/hooks/useAppointments',()=>({useAppointments:()=>({appointments:mock.rows,updateStatus:mock.updateStatus,load:mock.load,serviceLabel:()=> 'Banho',statusBadge:s=>({label:s})})}))
vi.mock('../../../lib/agendaReceiptPrint',async original=>({...await original(),writeAndPrint:vi.fn(()=>true)}))
vi.mock('./AgendaPaymentDialog',()=>({default:({appointment,reconciled})=><div role="dialog" aria-label="Pagamento">{appointment.pets.owner_name}:{String(reconciled)}</div>}))
vi.mock('./AgendaPage',()=>({default:()=> <div className="page">{mock.rows.map(a=><div key={a.id} className="relative" data-yuisync-native-appointment-id={a.id} data-yuisync-native-agenda-card="true"><button className="w-full text-left">{a.pets.pet_name}</button></div>)}</div>}))
const row=()=>({id:'a',tenant_id:'shop',scheduled_at:new Date().toISOString(),duration_min:50,price:90,status:'agendado',pets:{pet_name:'Pet',owner_name:'Tutor A'}})
beforeEach(()=>{
 vi.clearAllMocks()
 mock.rows=[row()]
 mock.ctx={activeTenantId:'shop',storeSettings:{},session:{user:{id:'old'}},profile:{id:'old',role:'owner',allowed_modules:['petshop']}}
})
afterEach(cleanup)
const held=()=>{let finish,fail;mock.updateStatus.mockImplementation(()=>new Promise((a,b)=>{finish=a;fail=b}));return {finish:value=>finish(value),fail:e=>fail(e)}}
const click=async()=>fireEvent.click(await screen.findByRole('button',{name:'Concluir agendamento',exact:true}))
const completed=(extra={})=>({...row(),status:'concluido',...extra})
function change(kind){
 if(kind==='tenant')mock.ctx={...mock.ctx,activeTenantId:'another'}
 if(kind==='user')mock.ctx={...mock.ctx,session:{user:{id:'new'}},profile:{id:'new',role:'owner'}}
 if(kind==='role')mock.ctx={...mock.ctx,profile:{...mock.ctx.profile,role:'viewer',allowed_modules:[]}}
 if(kind==='session')mock.ctx={...mock.ctx,session:{user:{id:'old'}}}
}
it.each(['tenant','user','role','session'])('oculta retorno de pagamento antigo após mudar %s, sem repetir conclusão',async(kind)=>{
 const pending=held(), view=render(<AgendaResolvedPage/>)
 await click()
 change(kind);mock.rows=[];view.rerender(<AgendaResolvedPage/>)
 await act(()=>pending.finish(completed()))
 expect(screen.queryByRole('dialog',{name:'Pagamento'})).toBeNull()
 expect(writeAndPrint).not.toHaveBeenCalled()
 expect(mock.updateStatus).toHaveBeenCalledExactlyOnceWith('a','concluido')
})
it.each([
 completed({price:0,service_items:[{code:'free',unit_price:0}]}),
 completed({price:0,service_items:[{code:'bath',unit_price:50,benefit_used:true}]}),
 completed({reconciliationPending:true}),
])('resposta antiga não imprime, notifica cobertura nem abre conferência',async(response)=>{
 const pending=held(), view=render(<AgendaResolvedPage/>);await click()
 change('role');mock.rows=[];view.rerender(<AgendaResolvedPage/>)
 await act(()=>pending.finish(response))
 expect(screen.queryByRole('dialog',{name:'Pagamento'})).toBeNull()
 expect(screen.queryByText(/Atendimento coberto pelo pacote/)).toBeNull()
 expect(writeAndPrint).not.toHaveBeenCalled()
 expect(mock.updateStatus).toHaveBeenCalledTimes(1)
})
it('erro de compromisso antigo não aparece para o novo perfil',async()=>{
 const pending=held(), view=render(<AgendaResolvedPage/>);await click()
 change('user');mock.rows=[];view.rerender(<AgendaResolvedPage/>)
 await act(()=>pending.fail(Object.assign(new Error('Conciliação anterior pendente'),{completionCommitted:true})))
 expect(screen.queryByText('Conciliação anterior pendente')).toBeNull()
 expect(mock.updateStatus).toHaveBeenCalledTimes(1)
})
it.each([false,true])('re-render normal preserva a resposta original; reconciled=%s',async(pendingReview)=>{
 const pending=held(), view=render(<AgendaResolvedPage/>);await click()
 mock.ctx={...mock.ctx,storeSettings:{business_name:'Mesma loja'}};view.rerender(<AgendaResolvedPage/>)
 await act(()=>pending.finish(completed({reconciliationPending:pendingReview})))
 expect(await screen.findByRole('dialog',{name:'Pagamento'})).toHaveTextContent('Tutor A:'+String(!pendingReview))
 expect(mock.updateStatus).toHaveBeenCalledTimes(1)
 change('role');mock.rows=[];view.rerender(<AgendaResolvedPage/>)
 await waitFor(()=>expect(screen.queryByRole('dialog',{name:'Pagamento'})).toBeNull())
})
