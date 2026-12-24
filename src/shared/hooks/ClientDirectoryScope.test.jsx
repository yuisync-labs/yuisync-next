import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useClients } from './useClients'
const m=vi.hoisted(()=>({tenant:'a', session:null, role:'owner'}))
vi.mock('../../context/AuthContext',()=>({useAuthCtx:()=>({activeTenantId:m.tenant,session:m.session,profile:{role:m.role}})}))
vi.mock('../../context/ModuleContext',()=>({useModuleCtx:()=>({activeModuleId:'petshop'})}))
vi.mock('../../lib/visualPreview',async(original)=>({...await original(),isVisualPreviewSession:()=>false}))
const hold=()=>{let resolve;const promise=new Promise(r=>{resolve=r});return {resolve,promise}}
const ok=id=>({ok:true,json:async()=>({clients:[{id,pet_name:id}]})})
let fetcher
beforeEach(()=>{m.tenant='a';m.role='owner';m.session={user:{id:'staff'}};fetcher=vi.fn();vi.stubGlobal('fetch',fetcher)})
afterEach(()=>{cleanup();vi.unstubAllGlobals()})
it('mesmo login compartilha apenas a paginação pendente. Refresh posterior e busca usam requisições novas.',async()=>{
  const q=hold();fetcher.mockImplementationOnce(()=>q.promise).mockImplementation(()=>Promise.resolve(ok('new')))
  const h=renderHook(()=>[useClients({syncPetshopDirectory:true}),useClients({syncPetshopDirectory:true})])
  let pending;act(()=>{pending=h.result.current.map(x=>x.ensureDirectory())})
  expect(fetcher).toHaveBeenCalledTimes(1)
  await act(async()=>{q.resolve(ok('old'));await Promise.all(pending)})
  expect(h.result.current.map(x=>x.clients[0].id)).toEqual(['old','old'])
  await act(async()=>{await h.result.current[1].ensureDirectory(true)})
  expect(fetcher).toHaveBeenCalledTimes(2)
  await act(async()=>{await Promise.all(h.result.current.map(x=>x.search('lili')))})
  expect(fetcher).toHaveBeenCalledTimes(3)
  expect(fetcher.mock.calls[2][0]).toContain('search=lili')
})
it.each(['session','permission','tenant','logout'])('limpa dados e não reaproveita leitura ou busca após troca de %s',async mode=>{
  const a=hold(),b=hold()
  fetcher.mockImplementationOnce(()=>Promise.resolve(ok('old'))).mockImplementationOnce(()=>a.promise)
    .mockImplementationOnce(()=>b.promise).mockImplementation(()=>Promise.resolve(ok('new')))
  const h=renderHook(()=>useClients({syncPetshopDirectory:true}))
  await act(async()=>{await h.result.current.ensureDirectory()})
  let first,search
  act(()=>{first=h.result.current.ensureDirectory(true);search=h.result.current.search('term')})
  if (mode==='tenant') m.tenant='b'
  if (mode==='permission') m.role='viewer'
  if (mode==='session') m.session={user:{id:'staff'}}
  if (mode==='logout') m.session=null
  h.rerender()
  expect(h.result.current.clients).toEqual([])
  await act(async()=>{await h.result.current.ensureDirectory();a.resolve(ok('private'));b.resolve(ok('private-search'));await first;expect(await search).toEqual([])})
  if(mode==='logout'){expect(h.result.current.clients).toEqual([]);expect(fetcher).toHaveBeenCalledTimes(3)}
  else{expect(h.result.current.clients.map(x=>x.id)).toEqual(['new']);expect(fetcher).toHaveBeenCalledTimes(4)}
})

it('uma primeira página ou resposta final anterior nunca reaparece na outra loja',async()=>{
  const first=hold(), last=hold()
  fetcher.mockImplementationOnce(()=>first.promise).mockImplementationOnce(()=>Promise.resolve(ok('shop-b'))).mockImplementationOnce(()=>last.promise)
  const h=renderHook(()=>useClients({syncPetshopDirectory:true}))
  let oldRead
  act(()=>{oldRead=h.result.current.ensureDirectory()})
  m.tenant='b';h.rerender()
  await act(async()=>{await h.result.current.ensureDirectory()})
  await act(async()=>{first.resolve(Response.json({clients:[{id:'sensitive-old'}],next_cursor:'first-page'}));await new Promise(r=>setTimeout(r,5))})
  expect(h.result.current.clients.map(r=>r.id)).toEqual(['shop-b'])
  await act(async()=>{last.resolve(ok('old-last'));await oldRead})
  expect(h.result.current.clients.map(r=>r.id)).toEqual(['shop-b'])
  expect(h.result.current.directoryReady).toBe(true)
})
