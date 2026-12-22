import React from 'react'
import { act, render, cleanup, waitFor, fireEvent, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import AgendaResolvedPage from './AgendaResolvedPage'
import { listAppointmentsCommand } from '../lib/appointmentCommands'
const s=vi.hoisted(()=>({store:{},pets:[],load:vi.fn().mockResolvedValue([])}))
vi.mock('../../../context/ModuleContext',()=>({ useModuleCtx:()=>({activeModuleId:'petshop'}) }))
vi.mock('../../../context/AuthContext',()=>({ useAuthCtx:()=>({activeTenantId:'testshop',storeSettings:s.store}) }))
vi.mock('../../../shared/hooks/useClients',()=>({useClients:()=>({clients:s.pets,load:s.load,search:s.load})}))
vi.mock('../hooks/usePetshopAdvanced',()=>({usePetshopAdvanced:()=>({loadPetshopServices:s.load})}))
vi.mock('../hooks/useCatalogPlans',()=>({useCatalogPlans:()=>({loadSubscriptions:s.load})}))
vi.mock('../lib/appointmentCommands',async(importOriginal)=>({...await importOriginal(),listAppointmentsCommand:vi.fn()}))
afterEach(() => { cleanup(); vi.clearAllMocks() })
const localDayRow = () => {
  const day = new Date(); day.setHours(9, 0, 0, 0)
  return {id:'known',status:'agendado',scheduled_at:day.toISOString(),duration_min:60,service_group:'banho_tosa',service_type:'banho',price:55,service_items:[{name:'Banho',code:'banho'}],pets:{pet_name:'Rex',owner_name:'Tutor'}}
}
const pause = async (steps=7) => { for (let i=0; i<steps; i++) await act(()=>new Promise(r=>setTimeout(r,95))) }
const delayed = (fn) => new Promise((resolve,reject)=>setTimeout(()=>{try {resolve(fn())} catch (error){reject(error)}},80))

it('does not refetch a failed overlay because the DOM changed; explicit refresh restores actions',async()=>{
  const row = localDayRow()
  const list = vi.mocked(listAppointmentsCommand)
  list.mockResolvedValueOnce([row]).mockImplementation(()=>delayed(()=>{ throw new Error('Synthetic 503') }))
  render(<AgendaResolvedPage/>)
  await waitFor(()=>expect(document.querySelector('[data-yuisync-native-appointment-id="known"]')).not.toBeNull())
  await pause(10)
  expect(list).toHaveBeenCalledTimes(2)
  expect(new Set(list.mock.calls.map(([args])=>JSON.stringify(args))).size).toBe(1)
  list.mockImplementation(()=>delayed(()=>[row]))
  fireEvent.click(screen.getByTitle('Atualizar'))
  await waitFor(()=>expect(document.querySelector('[data-yuisync-appointment-id="known"]')).not.toBeNull())
  await pause()
  expect(list).toHaveBeenCalledTimes(4)
})

it('bounds reconciliation of a successfully fetched yet unmatched card to two attempts for the scope', async()=>{
  const row = localDayRow()
  const list = vi.mocked(listAppointmentsCommand)
  list.mockResolvedValueOnce([row]).mockImplementation(()=>delayed(()=>[]))
  render(<AgendaResolvedPage/>)
  await waitFor(()=>expect(document.querySelector('[data-yuisync-native-appointment-id="known"]')).not.toBeNull())
  await pause(16)
  expect(list).toHaveBeenCalledTimes(4)
  await pause(5)
  expect(list).toHaveBeenCalledTimes(4)
  // A new unresolved card changes the DOM signature, not the shop/day budget.
  const mirror = document.createElement('div')
  mirror.dataset.yuisyncNativeAgendaCard = 'true'
  mirror.dataset.yuisyncNativeAppointmentId = 'another-card'
  document.querySelector('.page').appendChild(mirror)
  await pause(4)
  mirror.remove()
  await pause(4)
  expect(list).toHaveBeenCalledTimes(4)
  // A mutation from another tenant must not re-arm the retry budget.
  await act(async()=>window.dispatchEvent(new CustomEvent('yuisync:appointments-sync',{detail:{moduleId:'petshop',tenantId:'another-shop',type:'remove',id:'other'}})))
  await pause(4)
  expect(list).toHaveBeenCalledTimes(4)
  list.mockImplementation(()=>delayed(()=>[row]))
  await act(async()=>window.dispatchEvent(new CustomEvent('yuisync:appointments-sync',{detail:{moduleId:'petshop',tenantId:'testshop',type:'remove',id:'other'}})))
  await waitFor(()=>expect(document.querySelector('[data-yuisync-appointment-id="known"]')).not.toBeNull())
  expect(list).toHaveBeenCalledTimes(5)
})
