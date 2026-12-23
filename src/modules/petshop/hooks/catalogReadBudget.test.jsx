import { renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { usePetshopAdvanced } from './usePetshopOperations'
import { useProducts } from '../../../shared/hooks/useProducts'

const m = vi.hoisted(() => ({ from: vi.fn() }))
vi.mock('../../../context/AuthContext', () => ({ useAuthCtx: () => ({ activeTenantId:'shop',session:{user:{id:'clerk'}} }) }))
vi.mock('../../../context/ModuleContext', () => ({ useModuleCtx: () => ({ activeModuleId:'petshop' }) }))
vi.mock('../../../lib/supabase', () => ({ supabase: { from:m.from } }))
vi.mock('./usePetshopAdvancedCore', () => ({usePetshopAdvanced:()=>({}), BILLING_CYCLES:[],LIVE_STATUS_FLOW:[],SERVICE_ORDER_FLOW:[],CAMPAIGN_TEMPLATES:[]}))
vi.mock('./useCatalogPlans', () => ({useCatalogPlans:()=>({})}))

beforeEach(() => {
  m.from.mockReset()
  m.from.mockImplementation(table => {
    if (table!=='petshop_services') throw new Error('Broad products call is forbidden')
    const direct={id:'svc',name:'Consulta',code:'consult',group_type:'veterinaria',default_price:25,active:true}
    const linked={id:'lnk',source_product_id:'sku',name:'Banho antigo',code:'code-persisted',group_type:'banho_tosa',default_duration_min:75,min_weight_kg:2,max_weight_kg:9,species_target:'cat',commission_rate:13,active:true}
    const query={select:()=>query,eq:()=>query,order:()=>query,range:async()=>({data:[direct,linked],error:null})}
    return query
  })
})
afterEach(()=>vi.unstubAllGlobals())

it('booking/service hook reads narrow endpoint even across an empty page and preserves native linked and legacy rules',async()=>{
  const fetch=vi.fn().mockResolvedValueOnce(Response.json({products:[],nextCursor:{name:'ração',id:'001'}}))
    .mockResolvedValueOnce(Response.json({products:[
      {id:'sku',name:'Banho gato',price:0,category:'Serviço',active:true,bot_metadata:{duration_min:20}},
      {id:'loose',name:'Hidratação',price:7,category:'legado',active:true,bot_metadata:{duration_min:50}},
    ],nextCursor:null}))
  vi.stubGlobal('fetch',fetch)
  const {result}=renderHook(()=>usePetshopAdvanced())
  const rows=await result.current.loadPetshopServices()
  expect(fetch.mock.calls.map(([u])=>new URL(u,'http://t').pathname)).toEqual(Array(2).fill('/api/app/petshop/catalog/service-products'))
  expect(new URL(fetch.mock.calls[1][0],'http://t').searchParams.get('afterName')).toBe('ração')
  expect(m.from).toHaveBeenCalledTimes(1)
  expect(rows).toEqual(expect.arrayContaining([
    expect.objectContaining({code:'code-persisted',default_duration_min:75,min_weight_kg:2,max_weight_kg:9,species_target:'cat',default_price:0,commission_rate:13}),
    expect.objectContaining({code:'consult',default_price:25}), expect.objectContaining({source_product_id:'loose',default_duration_min:50}),
  ]))
})
it('Dashboard reads fresh stock on the next refresh, coalesces simultaneous identical reads and surfaces failures',async()=>{
  const fetch=vi.fn().mockResolvedValueOnce(Response.json({products:[{id:'p',name:'B',stock_quantity:0}],nextCursor:null}))
    .mockResolvedValueOnce(Response.json({products:[],nextCursor:null}))
    .mockResolvedValueOnce(Response.json({code:'UNAVAILABLE'}, {status:503}))
  vi.stubGlobal('fetch',fetch)
  const {result}=renderHook(()=>useProducts())
  const [a,b]=await Promise.all([result.current.getCriticalStock({throwOnError:true}),result.current.getCriticalStock({throwOnError:true})])
  expect(a).toEqual(b);expect(a[0].id).toBe('p');expect(fetch).toHaveBeenCalledTimes(1)
  expect(await result.current.getCriticalStock({throwOnError:true})).toEqual([])
  await expect(result.current.getCriticalStock({throwOnError:true})).rejects.toThrow('UNAVAILABLE')
  expect(m.from).not.toHaveBeenCalled()
})
