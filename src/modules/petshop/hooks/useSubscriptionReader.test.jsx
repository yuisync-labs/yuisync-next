import { cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { useSubscriptionReader } from './useSubscriptionReader'

const s = vi.hoisted(() => ({tenant:'loja-a',module:'petshop'}))
vi.mock('../../../context/AuthContext', () => ({useAuthCtx: () => ({activeTenantId:s.tenant})}))
vi.mock('../../../context/ModuleContext', () => ({useModuleCtx: () => ({activeModuleId:s.module})}))
afterEach(() => { cleanup(); s.tenant = 'loja-a'; s.module = 'petshop'; vi.unstubAllGlobals() })

it('preserves scoped pet/date filters, zero balance, deduplication, and fresh reads after a tenant change', async () => {
  const values = [{id:'s',pet_id:'p',services_used:{tosa:2},subscription_plans:{services:[
    {service_type:'tosa',qty_per_cycle:2}
  ]}}]
  const fetch = vi.fn().mockResolvedValueOnce(Response.json({subscriptions:[...values,...values]}))
    .mockResolvedValueOnce(Response.json({subscriptions:[{id:'other'}]}))
  vi.stubGlobal('fetch',fetch)
  const hook = renderHook(() => useSubscriptionReader())
  const fn = hook.result.current
  hook.rerender()
  expect(hook.result.current).toBe(fn)
  const rows = await fn({cycleDates:true,agendaPetId:'p'})
  expect(rows).toHaveLength(1)
  expect(rows[0]).toMatchObject({pet_id:'p',services_used:{tosa:2},subscription_plans:{services:[{service_type:'tosa',service_code:'tosa',qty_per_cycle:2}]}})
  expect(fetch.mock.calls[0]).toEqual(['/api/petshop/subscriptions?cycle_dates=1&agenda_pet_id=p',expect.objectContaining({method:'GET',credentials:'include',headers: expect.objectContaining({'x-tenant-id':'loja-a','x-module-id':'petshop'})})])
  s.tenant='loja-b'; hook.rerender()
  expect(await hook.result.current({agendaPetId:'q'})).toEqual([{id:'other',subscription_plans:null}])
  expect(fetch.mock.calls[1][1].headers['x-tenant-id']).toBe('loja-b')
  s.tenant=''; hook.rerender()
  expect(await hook.result.current()).toEqual([])
  expect(fetch).toHaveBeenCalledTimes(2)
})
