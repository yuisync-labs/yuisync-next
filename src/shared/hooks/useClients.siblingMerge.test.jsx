import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { useClients } from './useClients'
const m = vi.hoisted(() => ({ list:vi.fn(), save:vi.fn() }))
vi.mock('../../context/AuthContext', () => ({ useAuthCtx:()=>({activeTenantId:'t1'}) }))
vi.mock('../../context/ModuleContext', () => ({ useModuleCtx:()=>({activeModuleId:'petshop'}) }))
vi.mock('../../modules/petshop/lib/clientCommands', () => ({
  listClientPetsCommand:m.list,updateClientPetCommand:m.save,
}))
afterEach(cleanup)
it('funde a resposta canônica com irmãos do mesmo tutor, mas não copia notas do pet nem altera homônimos', async()=>{
  const pets = ['g1','g1','g2'].map((g,i)=>({ id:'p'+i,tutor_group_id:g,owner_name:'Ana',address_complement:'apto 9',notes:'privada '+i }))
  m.list.mockResolvedValue(pets)
  const updated = { ...pets[0], owner_name:'Ana Maria', address_complement:'Casa', notes:'alergia' }
  m.save.mockResolvedValue(updated)
  const { result } = renderHook(()=>useClients({syncPetshopDirectory:true}))
  await act(async()=>result.current.load())
  await act(async()=>result.current.update('p0',{owner_name:'Ana Maria'}))
  expect(result.current.clients).toHaveLength(3)
  expect(result.current.clients[0]).toEqual(updated)
  expect(result.current.clients[1]).toMatchObject({id:'p1', owner_name:'Ana Maria',address_complement:'Casa',notes:'privada 1',registration_status:'sem_cpf'})
  expect(result.current.clients[2]).toEqual(pets[2])
  expect(m.list).toHaveBeenCalledTimes(1)
})
