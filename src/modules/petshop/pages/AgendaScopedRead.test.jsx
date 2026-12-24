import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import AgendaResolvedPage from './AgendaResolvedPage'
import { useAppointments } from '../../../shared/hooks/useAppointments'

const m = vi.hoisted(() => ({ shop:'alpha', session: null, profile: null, store:{},
  pets:[], directory:vi.fn(), packages:vi.fn(), services:vi.fn(), search:vi.fn(),
}))
vi.mock('../../../context/AuthContext',()=>({useAuthCtx:()=>({activeTenantId:m.shop,session:m.session,profile:m.profile,storeSettings:m.store})}))
vi.mock('../../../context/ModuleContext',()=>({useModuleCtx:()=>({activeModuleId:'petshop'})}))
vi.mock('../../../shared/hooks/useClients',()=>({useClients:()=>({clients:m.pets,ensureDirectory:m.directory,search:m.search})}))
vi.mock('../hooks/usePetshopAdvanced',()=>({usePetshopServiceReader:()=>m.services}))
vi.mock('../hooks/useSubscriptionReader',()=>({useSubscriptionReader:()=>m.packages}))
vi.mock('../../../lib/visualPreview', async (original) => ({ ...await original(), isVisualPreviewSession:()=>false }))

const day = '2026-12-23', next = '2026-12-24'
const row = (id, date, more = {}) => ({
  id, status:'agendado', scheduled_at:date + 'T14:20:00Z', duration_min:50,
  price:55, service_type:'bath', service_group:'banho_tosa', service_items:[{code:'bath',name:'Banho'}],
  pet_id:'pet-A', pets:{ id:'pet-A', pet_name:'Caju',owner_name:'Lia' }, ...more,
})
const deferred = () => { let resolve; const promise = new Promise(r => {resolve=r});return {resolve,promise} }
const json = (rows, status=200) => Promise.resolve({ok: status===200,status,json:async()=>({appointments:rows})})
const currentDate = (date = new Date()) => [date.getFullYear(), String(date.getMonth()+1).padStart(2,'0'), String(date.getDate()).padStart(2,'0')].join('-')
const fire = (detail, tenantId=m.shop) => act(()=>{window.dispatchEvent(new CustomEvent('yuisync:appointments-sync',{detail:{moduleId:'petshop',tenantId,...detail}}))})
const accept = (appointment, tenantId) => fire({type:'upsert',appointment},tenantId)
let fetcher
beforeEach(()=>{
  m.shop='alpha'; m.session={user:{id:'tester'}}; m.profile={id:'tester',role:'owner',module_permissions:{petshop:'admin_pet'}}
  m.services.mockResolvedValue([]);m.packages.mockResolvedValue([]);m.directory.mockResolvedValue();m.search.mockResolvedValue([])
  fetcher=vi.fn().mockImplementation(()=>json([]));vi.stubGlobal('fetch',fetcher)
})
afterEach(()=>{cleanup();vi.unstubAllGlobals();vi.restoreAllMocks()})

it('rotas reais e fetch: dia 1, semana 1, dia 1, Atualizar 1; 503 não dispara loop', async()=>{
  let fail=false
  fetcher.mockImplementation(()=>json([],fail?503:200))
  render(<AgendaResolvedPage/>)
  await waitFor(()=>expect(fetcher).toHaveBeenCalledTimes(1))
  fireEvent.click(screen.getByRole('button',{name:'Semanal'}))
  await waitFor(()=>expect(fetcher).toHaveBeenCalledTimes(2))
  fireEvent.click(screen.getByRole('button',{name:'Diaria'}))
  await waitFor(()=>expect(fetcher).toHaveBeenCalledTimes(3))
  fail=true;fireEvent.click(screen.getByTitle('Atualizar'))
  await waitFor(()=>expect(fetcher).toHaveBeenCalledTimes(4))
  await act(()=>new Promise(r=>setTimeout(r,650)))
  expect(fetcher).toHaveBeenCalledTimes(4)
  fail=false;fireEvent.click(screen.getByTitle('Atualizar'))
  await waitFor(()=>expect(fetcher).toHaveBeenCalledTimes(5))
  const urls=fetcher.mock.calls.map(([url])=>url)
  expect(new Set([urls[0],urls[2],urls[3],urls[4]]).size).toBe(1)
  expect(urls[1]).not.toBe(urls[0]); expect(urls.every(u=>u.startsWith('/api/petshop/appointments?'))).toBe(true)
})
it.each(['alpha','beta'])('clicar dia B + alteração de A (%s): cartão B aparece sem Atualizar',async(eventShop)=>{
  const dateA=new Date();const dateB=new Date(dateA); dateB.setDate(dateB.getDate()+1)
  const a=row('a',currentDate(dateA)),b=row('b',currentDate(dateB)),pending=deferred()
  const isB=url=>new URL(url,'https://local.invalid').searchParams.get('start').startsWith(currentDate(dateB))
  fetcher.mockImplementation(url=>isB(url)?pending.promise:json([a]))
  render(<AgendaResolvedPage/>)
  await waitFor(()=>expect(document.querySelector('[data-yuisync-native-appointment-id="a"]')).not.toBeNull())
  fireEvent.click(screen.getByRole('button',{name:'Próximo dia'}));await waitFor(()=>expect(fetcher.mock.calls.some(([url])=>isB(url))).toBe(true))
  await accept({...a, notes:'alterado'},eventShop)
  await act(async()=>{pending.resolve(await json([b]))})
  await waitFor(()=>expect(document.querySelector('[data-yuisync-appointment-id="b"]')).not.toBeNull())
  expect(document.querySelector('[data-yuisync-native-appointment-id="a"]')).toBeNull()
})
it('edição da observação não lista clientes, mas lê o saldo do pet; Alterar abre o diretório',async()=>{
  fetcher.mockImplementation(()=>json([row('nota',currentDate())]))
  render(<AgendaResolvedPage/>)
  await waitFor(()=>expect(document.querySelector('[data-yuisync-appointment-id="nota"] .yuisync-card-content')).not.toBeNull())
  fireEvent.click(document.querySelector('[data-yuisync-appointment-id="nota"] .yuisync-card-content'))
  await waitFor(()=>expect(m.packages).toHaveBeenCalledWith({agendaPetId:'pet-A'}))
  expect(m.directory).not.toHaveBeenCalled()
  const note = document.querySelector('textarea')
  expect(note).not.toBeNull()
  fireEvent.change(note,{target:{value:'observação nova'}})
  expect(m.directory).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button',{name:/Lia.*Alterar/}))
  await waitFor(()=>expect(m.directory).toHaveBeenCalledTimes(1))
})
it('durante a leitura, aplica eventos por id, datas, status, serviço e responsável, respeitando versão do servidor',async()=>{
  const d=deferred();fetcher.mockImplementation(()=>d.promise)
  const h=renderHook(useAppointments)
  const item=(id,fields={})=>row(id,next,{groomer_id:'func',...fields})
  let ready
  act(()=>{ready=h.result.current.load({date:next,status:'agendado',service_type:'bath',employee_id:'func'})})
  await accept(item('into',{scheduled_at:next+'T16:00:00Z'}))
  await accept(item('out',{scheduled_at:day+'T13:00:00Z'}))
  await accept(item('ended',{status:'concluido'}))
  await accept(item('otherService',{service_items:[{code:'nail'}]}))
  await accept(item('staff',{groomer_id:'else'}))
  await accept(item('version',{scheduled_at:day+'T13:00:00Z',updated_at:'2026-12-01T10:00:00Z'}))
  await fire({type:'remove',id:'deleted'})
  await accept(item('wrong-scope'),'other-tenant')
  await act(async()=>{d.resolve(await json([item('persisted'),item('out'),item('ended'),item('otherService'),item('staff'),item('deleted'),item('version',{updated_at:'2026-12-02T10:00:00Z'})]));await ready})
  expect(h.result.current.appointments.map(r=>r.id).sort()).toEqual(['into','persisted','version'])
  expect(fetcher).toHaveBeenCalledTimes(1)
})
it('filtra escopos: leituras simultâneas e filtros diferentes; nenhuma resposta resolvida em cache',async()=>{
  const d=deferred(); fetcher.mockImplementation(()=>d.promise)
  const one=renderHook(useAppointments),two=renderHook(useAppointments)
  let reads
  act(()=>{reads=[one.result.current.load({date:day}),two.result.current.load({date:day}),two.result.current.load({date:next}),one.result.current.load({date:day,status:'confirmado'})]})
  expect(fetcher).toHaveBeenCalledTimes(3)
  await act(async()=>{d.resolve(await json([]));await Promise.all(reads)})
  await act(async()=>{await one.result.current.load({date:day})})
  expect(fetcher).toHaveBeenCalledTimes(4)
})
it.each(['tenant','permission','login','logout'])('não aplica snapshot da identidade anterior após %s',async transition=>{
  const old=deferred()
  fetcher.mockImplementationOnce(()=>json([row('was-visible',day)])).mockImplementationOnce(()=>old.promise).mockImplementation(()=>json([row('new',day)]))
  const h=renderHook(useAppointments)
  await act(async()=>{await h.result.current.load({date:day})})
  expect(h.result.current.appointments).toHaveLength(1)
  let early;act(()=>{early=h.result.current.load({date:day})})
  if(transition==='tenant') m.shop='beta'
  if(transition==='permission') m.profile={...m.profile,module_permissions:{petshop:'viewer'}}
  if(transition==='login') m.session={user:{id:'tester'}}
  if(transition==='logout') m.session=null
  h.rerender()
  expect(h.result.current.appointments).toHaveLength(0)
  await act(async()=>{await h.result.current.load({date:day});old.resolve(await json([row('secret-old',day)]));await early})
  expect(h.result.current.appointments.map(r=>r.id)).toEqual(transition==='logout'?[]:['new'])
  expect(fetcher).toHaveBeenCalledTimes(transition==='logout'?2:3)
})
it('GET após escrita não adere ao GET anterior; fila antiga não remove a nova',async()=>{
  const d=deferred(),e=deferred();fetcher.mockImplementationOnce(()=>d.promise).mockImplementationOnce(()=>e.promise)
  const h=renderHook(useAppointments);let r1,r2,r3
  act(()=>{r1=h.result.current.load({date:day})})
  await accept(row('after',day))
  act(()=>{r2=h.result.current.load({date:day})})
  await act(async()=>{d.resolve(await json([]));await r1})
  act(()=>{r3=h.result.current.load({date:day})})
  expect(fetcher).toHaveBeenCalledTimes(2)
  await act(async()=>{e.resolve(await json([row('after',day)]));await Promise.all([r2,r3])})
  expect(h.result.current.appointments.map(r=>r.id)).toEqual(['after'])
})

it('abas independentes não compartilham fetch; duas visões em cada aba podem compartilhar',async()=>{
  // Browser tabs load independent ES module graphs. Deliberately give both
  // copies even the same JS session object: sharing a promise must be impossible.
  const tabA=await import('../../../shared/hooks/scopedPendingRead')
  vi.resetModules()
  const tabB=await import('../../../shared/hooks/scopedPendingRead')
  const key=tabA.accessReadKey('appointments','alpha','petshop',m.profile)
  const a=tabA.pendingReadPool(m.session,key),b=tabB.pendingReadPool(m.session,key)
  expect(a).not.toBe(b)
  const d=deferred();let n=0
  const read=()=>{n++;return d.promise}
  const all=[tabA.readOnceWhilePending(a,{day},read),tabA.readOnceWhilePending(a,{day},read),
    tabB.readOnceWhilePending(b,{day},read),tabB.readOnceWhilePending(b,{day},read)]
  expect(n).toBe(2);d.resolve([]);await Promise.all(all);expect(a.size+b.size).toBe(0)
})

it('desmontar apenas o overlay não duplica GET; sair da última tela invalida o pendente',async()=>{
  const old=deferred(),fresh=deferred()
  fetcher.mockImplementationOnce(()=>old.promise).mockImplementationOnce(()=>fresh.promise)
  const one=renderHook(useAppointments),two=renderHook(useAppointments)
  let a,b,c,d
  act(()=>{a=one.result.current.load({date:day});b=two.result.current.load({date:day})})
  two.unmount()
  act(()=>{c=one.result.current.load({date:day})})
  expect(fetcher).toHaveBeenCalledTimes(1)
  one.unmount()
  const reopened=renderHook(useAppointments)
  act(()=>{d=reopened.result.current.load({date:day})})
  expect(fetcher).toHaveBeenCalledTimes(2)
  await act(async()=>{old.resolve(await json([row('antigo',day)]));fresh.resolve(await json([row('novo',day)]));await Promise.all([a,b,c,d])})
  expect(reopened.result.current.appointments.map(r=>r.id)).toEqual(['novo'])
})
