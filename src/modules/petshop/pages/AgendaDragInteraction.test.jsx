import React from 'react'
import {afterEach,beforeEach,expect,it,vi} from 'vitest'
import {act,cleanup,render} from '@testing-library/react'
import AgendaResolvedPage from './AgendaResolvedPage'

const env=vi.hoisted(()=>({staff:3,records:[], load:vi.fn(),update:vi.fn(),updateStatus:vi.fn(),serviceLabel:()=> 'Banho',statusBadge:()=>({label:'Agendado'}),ctx:{storeSettings:{},activeTenantId:'shop'}}))
vi.mock('../../../context/AuthContext',()=>({useAuthCtx:()=>env.ctx}))
vi.mock('../../../shared/hooks/useAppointments',()=>({useAppointments:()=>({...env,appointments:env.records})}))
vi.mock('./AgendaPage',()=>({default:()=> <div className="page">
  <div className="yuisync-agenda-daily-grid">
    {Array.from({length:env.staff},(_,c)=><div key={c} data-agenda-staff-column={'s'+c}>{
      Array.from({length:60},(_,r)=><button key={r} data-r={r} data-c={c}
        aria-label={'Agendar as '+[8+Math.floor(r/6),(r%6)*10].map(n=>String(n).padStart(2,'0')).join(':')+' com S'+c}
        data-responsible-staff-key={'s'+c} data-responsible-staff-name={'S'+c}/>)
    }</div>)}
    {env.records.map(a=><div key={a.id} data-yuisync-native-agenda-card="true" data-yuisync-native-appointment-id={a.id} className="relative">
      <button className="w-full text-left"><p className="yuisync-card-pet">Pet {a.id}</p></button></div>)}
  </div></div>}))
let queue,rafId
const rect=(left,top,w,h)=>({left,top,width:w,height:h,right:left+w,bottom:top+h})
function layout(staff,n){
  env.staff=staff
  const date=new Date();date.setHours(8,0,0,0)
  env.records=Array.from({length:n},(_,i)=>({id:'id'+i,version:13,scheduled_at:date.toISOString(),status:'agendado',responsible_staff_key:'s0',pets:{pet_name:'Pet id'+i}}))
  const view=render(<AgendaResolvedPage/>),grid=view.container.querySelector('.yuisync-agenda-daily-grid')
  const reads={slots:0,origin:0}
  grid.getBoundingClientRect=()=>{reads.origin++;return rect(30,10,staff*120,60*20)}
  const slots=[...grid.querySelectorAll('[data-r]')]
  slots.forEach(b=>{b.getBoundingClientRect=()=>{reads.slots++;return rect(30+120*Number(b.dataset.c),10+20*Number(b.dataset.r),120,20)}})
  const card=grid.querySelector('[data-yuisync-native-agenda-card]')
  card.getBoundingClientRect=()=>rect(35,15,110,60)
  return {grid,card,reads,slots,view}
}
function pointer(node,type,x,y,id=1,pointerType='mouse'){
  const event=new MouseEvent(type,{button:0,clientX:x,clientY:y,bubbles:true,cancelable:true})
  Object.defineProperties(event,{pointerId:{value:id},pointerType:{value:pointerType},isPrimary:{value:true}})
  act(()=>node.dispatchEvent(event))
}
const frame=()=>act(()=>{const tasks=[...queue.values()];queue.clear();for(const f of tasks)f()})
beforeEach(()=>{
  env.update.mockReset();env.load.mockClear();env.updateStatus.mockReset();queue=new Map();rafId=0
  vi.stubGlobal('requestAnimationFrame',f=>{queue.set(++rafId,f);return rafId})
  vi.stubGlobal('cancelAnimationFrame',id=>queue.delete(id))
})
afterEach(()=>{cleanup();vi.unstubAllGlobals()})

it.each([[3,36],[3,120],[6,240]])('actual listener: %i staff, %i cards; one geometry hit per frame, final point wins, single versioned save',async(staff,n)=>{
  let resolve
  env.update.mockImplementation(()=>new Promise(r=>{resolve=r}))
  const {card,reads,slots}=layout(staff,n)
  pointer(card,'pointerdown',50,38)
  for(let i=0;i<30;i++) pointer(document,'pointermove',155+i,185+i)
  expect(reads.slots).toBe(0)
  frame()
  expect(reads.slots).toBe(staff*60)
  expect(document.querySelector('[data-yuisync-drop-active]')?.dataset.c).toBe('1')
  const pre=reads.origin
  for(let i=0;i<30;i++){pointer(document,'pointermove',210,230+i);frame()}
  expect(reads.slots).toBe(staff*60)
  expect(reads.origin-pre).toBe(30)
  expect(env.update).not.toHaveBeenCalled()
  pointer(document,'pointerup',44,112,7)
  expect(env.update).not.toHaveBeenCalled()
  pointer(document,'pointerup',30+120*(staff-1)+55,201)
  expect(env.update).toHaveBeenCalledTimes(1)
  expect(env.update.mock.calls[0][0]).toBe('id0')
  expect(env.update.mock.calls[0][1]).toEqual(expect.objectContaining({responsible_staff_key:'s'+(staff-1),expected_move_version:13}))
  const targetDate=new Date(env.update.mock.calls[0][1].scheduled_at)
  expect([targetDate.getHours(),targetDate.getMinutes()]).toEqual([9,30])
  const destination=slots.find(s=>s.dataset.c===String(staff-1)&&s.dataset.r==='9')
  expect(destination.dataset.yuisyncDropCommitting).toMatch(/Salvando 09:30/)
  expect(document.body.textContent).not.toMatch(/Agendamento movido/)
  pointer(card,'pointerdown',50,38);pointer(document,'pointermove',180,320);pointer(document,'pointerup',180,320)
  expect(env.update).toHaveBeenCalledTimes(1)
  await act(async()=>{resolve({id:'id0'})})
  expect(document.body.textContent).toContain('Agendamento movido para 09:30')
  expect(destination.hasAttribute('data-yuisync-drop-committing')).toBe(false)
})

it('preserves native touch scroll; dedicated grip, cancel by matching pointer only and release outside never saves',()=>{
  const {card}=layout(3,36),grip=card.querySelector('[data-yuisync-drag-grip]')
  pointer(card,'pointerdown',50,38,3,'touch');pointer(document,'pointermove',160,100,3,'touch');frame()
  expect(document.querySelector('.yuisync-resolved-drag-ghost')).toBeNull()
  pointer(grip,'pointerdown',50,38,3,'touch');pointer(document,'pointermove',160,100,3,'touch');frame()
  expect(document.querySelector('.yuisync-resolved-drag-ghost')).not.toBeNull()
  pointer(document,'pointercancel',160,100,4,'touch')
  expect(document.querySelector('.yuisync-resolved-drag-ghost')).not.toBeNull()
  pointer(document,'pointercancel',160,100,3,'touch')
  expect(document.querySelector('.yuisync-resolved-drag-ghost')).toBeNull()
  pointer(card,'pointerdown',50,38);pointer(document,'pointermove',165,235);frame();pointer(document,'pointerup',990,235)
  expect(env.update).not.toHaveBeenCalled()
})

it('unknown network outcome clears pending footprint without success or automatic repeat',async()=>{
  let reject;env.update.mockImplementation(()=>new Promise((_,r)=>{reject=r}))
  const {card}=layout(3,36);pointer(card,'pointerdown',50,38);pointer(document,'pointermove',180,320);pointer(document,'pointerup',180,320)
  await act(async()=>{reject(new Error('network'))})
  expect(document.body.textContent).toContain('Não foi possível confirmar a mudança')
  expect(document.querySelector('[data-yuisync-drop-committing]')).toBeNull()
  expect(env.update).toHaveBeenCalledTimes(1)
})

it('completing keeps every other card action DOM identity and guards all completion buttons',async()=>{
  let resolve; env.updateStatus.mockImplementation(()=>new Promise(r=>{resolve=r}))
  const {grid}=layout(3,120),buttons=[...grid.querySelectorAll('[data-yuisync-action="complete"]')]
  expect(buttons).toHaveLength(120)
  act(()=>buttons[0].click())
  expect(buttons[0]).toHaveAttribute('aria-busy','true')
  expect(buttons[80]).toBeDisabled()
  expect(grid.querySelectorAll('[data-yuisync-action="complete"]')[80]).toBe(buttons[80])
  act(()=>buttons[80].click())
  expect(env.updateStatus).toHaveBeenCalledTimes(1)
  await act(async()=>resolve(null))
  expect(buttons[80]).not.toBeDisabled()
  expect(grid.querySelectorAll('[data-yuisync-action="complete"]')[0]).toBe(buttons[0])
})

it('stationary pointer at bottom stops scheduling; scroll, lunch and release before RAF use fresh geometry',async()=>{
  env.update.mockResolvedValue({id:'id0'})
  const {grid,card,reads,slots}=layout(3,36)
  const scroller=grid.parentElement
  scroller.style.overflowY='auto'
  scroller.getBoundingClientRect=()=>rect(0,0,600,400)
  Object.defineProperties(scroller,{scrollTop:{value:800,writable:true},scrollHeight:{value:1200},clientHeight:{value:400}})
  pointer(card,'pointerdown',50,38);pointer(document,'pointermove',220,393);frame()
  const before=reads.slots
  for(let i=0;i<30;i++)frame()
  expect(reads.slots).toBe(before)
  expect(queue.size).toBe(0)
  const current=grid.querySelector('[data-yuisync-drop-active]')
  current.disabled=true
  // The mutation has not been delivered; force an immediate drop on the new slot.
  const final=slots.find(s=>s.dataset.c==='2'&&s.dataset.r==='12')
  pointer(document,'pointerup',290,252)
  await act(async()=>{})
  expect(env.update).toHaveBeenCalledTimes(1)
  expect(env.update.mock.calls[0][1].responsible_staff_key).toBe(final.dataset.responsibleStaffKey)
  expect(new Date(env.update.mock.calls[0][1].scheduled_at).getHours()).toBe(10)
})

it('rejected conflict clears footprint and keeps the original native card; a second save is never sent',async()=>{
  let reject; env.update.mockImplementation(()=>new Promise((_,r)=>{reject=r}))
  const {grid,card}=layout(3,36)
  pointer(card,'pointerdown',50,38);pointer(document,'pointermove',180,320);pointer(document,'pointerup',180,320)
  const conflict=Object.assign(new Error('Horário alterado por outra pessoa.'),{status:409})
  await act(async()=>reject(conflict))
  expect(document.body.textContent).toContain('Horário alterado por outra pessoa.')
  expect(grid.querySelector('[data-yuisync-native-appointment-id="id0"]')).toBe(card)
  expect(document.querySelector('[data-yuisync-drop-committing]')).toBeNull()
  expect(env.update).toHaveBeenCalledTimes(1)
})
