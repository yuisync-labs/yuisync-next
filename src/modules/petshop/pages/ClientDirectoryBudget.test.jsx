import React from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import PetsPage from './PetsPage'

const mocks = vi.hoisted(() => ({
  load: vi.fn(), loadPlans: vi.fn(), loadSubs: vi.fn(), saveSub: vi.fn(), update: vi.fn(), byPet: vi.fn(),
  pets: [], subs: [], tenant: 'demo',
}))
vi.mock('../../../shared/hooks/useClients', () => ({
  useClients: () => ({ clients: mocks.pets, load: mocks.load, update: mocks.update, speciesIcon: () => () => null }),
}))
vi.mock('../../../shared/hooks/useAppointments', () => ({
  useAppointments: () => ({ serviceLabel: name => name, statusBadge: () => ({}) }),
}))
vi.mock('../lib/appointmentCommands', () => ({ listAppointmentsCommand: (...args) => mocks.byPet(...args) }))
vi.mock('../hooks/usePetshopOperations', () => ({
  usePetshopAdvanced: () => ({ loadPlans: mocks.loadPlans, loadClientSubscriptions: mocks.loadSubs, saveClientSubscription: mocks.saveSub }),
}))
vi.mock('../../../context/ModuleContext', () => ({ useModuleCtx: () => ({ activeModuleId: 'petshop' }) }))
vi.mock('../../../context/AuthContext', () => ({ useAuthCtx: () => ({ activeTenantId: mocks.tenant, profile: { role: 'user' } }) }))
const pet = (id, group, owner, name, props) => ({
  id, tutor_group_id: group, owner_name: owner, pet_name: name, species: 'dog', phone: '3211111122',
  owner_address: '', owner_neighborhood: '', owner_city: '', owner_cpf: '', address_complement: '', ...props,
})
beforeEach(() => {
  vi.resetAllMocks(); mocks.tenant='demo'
  mocks.pets = [
    pet('p1','t1','Dóris','Milo',{ address_complement:'Apto 9', owner_address:'Rua Jasmin', owner_cpf:'123.456.789-01' }),
    pet('p2','t1','Dóris','Lua'), pet('p3','t2','Dóris','Rex',{ phone:'(32) 98888-6655' }),
  ]
  mocks.subs = [{ id:'s1', pet_id:'p1', client_id:'t1', status:'active', plan_id:'plan', subscription_plans:{name:'Mensal'} }]
  mocks.loadPlans.mockResolvedValue([{ id:'plan',name:'Mensal',price:70,active:true }])
  mocks.loadSubs.mockImplementation(async()=>mocks.subs)
  mocks.update.mockImplementation(async(id, data)=>({ ...data, id, tutor_group_id: 't1' }))
  mocks.byPet.mockResolvedValue([])
})
afterEach(cleanup)
async function opened() {
  render(<PetsPage/>)
  await waitFor(()=>expect(screen.getByText(/3 cadastros, 1 com plano ativo/)).toBeVisible())
}
const search = v => fireEvent.change(screen.getByLabelText('Pesquisa de clientes'),{ target:{ value:v } })
const field = v => fireEvent.change(screen.getByLabelText('Pesquisar por'),{ target:{ value:v } })
const card = name => screen.queryByRole('button',{name:new RegExp(name+'.*Abrir')})
it('filtra pelo campo escolhido, reconhece acentos e máscaras, sem consultar por tecla ou misturar homônimos', async()=>{
  await opened()
  search('doris'); expect(card('Milo')).not.toBeNull(); expect(card('Rex')).not.toBeNull()
  search('xyz 2'); expect(card('Milo')).toBeNull(); expect(card('Rex')).toBeNull()
  search('Jasmin'); expect(card('Milo')).toBeNull()
  field('address'); expect(card('Milo')).not.toBeNull(); expect(card('Rex')).toBeNull()
  field('contact'); search('Doris 2'); expect(card('Milo')).toBeNull()
  search('123.456.789-01'); expect(card('Milo')).not.toBeNull(); expect(card('Lua')).toBeNull()
  search('(32) 98888-6655'); expect(card('Rex')).not.toBeNull(); expect(card('Milo')).toBeNull()
  search(''); field('name'); expect(card('Lua')).not.toBeNull()
  expect(mocks.load).toHaveBeenCalledTimes(1); expect(mocks.loadSubs).toHaveBeenCalledTimes(1); expect(mocks.byPet).not.toHaveBeenCalled()
})
it('o KPI e o filtro usam o mesmo pet canônico, sem herdar plano do tutor nem recontar o irmão', async()=>{
  await opened()
  fireEvent.change(screen.getByDisplayValue('Todos os planos'),{target:{value:'active'}})
  expect(card('Milo')).not.toBeNull(); expect(card('Rex')).toBeNull(); expect(card('Lua')).toBeNull()
  expect(screen.getByText('1 pacote(s) ativo(s)')).toBeVisible()
  expect(mocks.loadSubs).toHaveBeenCalledTimes(1)
})
it('edição sem mudança de plano preserva complemento e CPF vazio, sem releitura do diretório ou regravação do ciclo', async()=>{
  mocks.pets[0].owner_cpf=''
  await opened()
  fireEvent.click(screen.getAllByRole('button',{name:'Editar cliente'})[0])
  expect(screen.getByDisplayValue('Apto 9')).toBeVisible()
  fireEvent.click(screen.getByRole('button',{name:'Salvar cadastro'}))
  await waitFor(()=>expect(screen.queryByText('Editar cliente e pet')).toBeNull())
  expect(mocks.update).toHaveBeenCalledWith('p1',expect.objectContaining({ address_complement:'Apto 9',owner_cpf:'' }))
  expect(mocks.saveSub).not.toHaveBeenCalled()
  expect(mocks.load).toHaveBeenCalledTimes(1); expect(mocks.loadPlans).toHaveBeenCalledTimes(1); expect(mocks.loadSubs).toHaveBeenCalledTimes(1)
})
it('erro após persistência do pet não permite repetir cadastro nem apresenta o plano como salvo', async()=>{
  mocks.saveSub.mockRejectedValueOnce(new Error('timeout'))
  await opened()
  fireEvent.click(screen.getAllByRole('button',{name:'Editar cliente'})[0])
  fireEvent.change(screen.getByDisplayValue('Ativo'),{target:{value:'paused'}})
  fireEvent.click(screen.getByRole('button',{name:'Salvar cadastro'}))
  expect(await screen.findByRole('alert')).toHaveTextContent('Cadastro salvo.')
  expect(mocks.update).toHaveBeenCalledTimes(1); expect(mocks.saveSub).toHaveBeenCalledTimes(1)
  expect(mocks.saveSub).toHaveBeenCalledWith(expect.objectContaining({pet_id:'p1',client_id:'t1',id:'s1',status:'paused'}))
  expect(screen.queryByText('Editar cliente e pet')).toBeNull()
  fireEvent.click(screen.getAllByRole('button',{name:'Editar cliente'})[0])
  expect(screen.getByDisplayValue('Ativo')).toBeDisabled()
})
it('busca só os 8 atendimentos recentes do pet, descarta resposta atrasada ao trocar e separa falha de vazio', async()=>{
  let late
  mocks.byPet.mockImplementationOnce(()=>new Promise(r=>late=r)).mockRejectedValueOnce(new Error('offline'))
  await opened(); fireEvent.click(card('Milo'))
  expect(mocks.byPet).toHaveBeenCalledWith({tenantId:'demo',moduleId:'petshop', filters:{pet_id:'p1',sort:'desc',limit:8}})
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button',{name:/Lua/}))
  expect(await screen.findByRole('alert')).toHaveTextContent('Não foi possível carregar os atendimentos')
  await act(async()=>late([{id:'before',pet_id:'p1',service_type:'anterior'}]))
  expect(screen.queryByText('anterior')).toBeNull()
  expect(mocks.byPet).toHaveBeenCalledTimes(2)
})
it('acha o último cadastro em 1543 pets, inclusive após trocar de página, sem nova requisição', async()=>{
  mocks.pets=Array.from({length:1543},(_,i)=>pet('p'+i,'t'+i,'Tutor '+i,'Animal '+i,{}))
  mocks.pets[1542].pet_name='Último Pet'
  render(<PetsPage/>)
  await waitFor(()=>expect(screen.getByText(/1543 cadastros, 1 com plano ativo/)).toBeVisible())
  const next=screen.getByRole('button',{name:/pr[oó]xim/i})
  fireEvent.click(next)
  search('ultimo pet')
  expect(card('Último Pet')).not.toBeNull()
  expect(screen.getByText(/de 1 clientes/)).toBeVisible()
  expect(mocks.load).toHaveBeenCalledTimes(1)
})
it('não ressuscita ciclo encerrado nem modifica um plano se houver dois ciclos ativos', async()=>{
  mocks.subs.push({...mocks.subs[0],id:'s2'})
  await opened()
  fireEvent.click(screen.getAllByRole('button',{name:'Editar cliente'})[0])
  expect(screen.getByDisplayValue(/^Mensal - /)).toBeDisabled()
  fireEvent.click(screen.getByRole('button',{name:'Salvar cadastro'}))
  await waitFor(()=>expect(screen.queryByText('Editar cliente e pet')).toBeNull())
  expect(mocks.saveSub).not.toHaveBeenCalled()
  mocks.subs = [{...mocks.subs[0],status:'completed'}]
  fireEvent.click(screen.getByRole('button',{name:'Atualizar'}))
  await waitFor(()=>expect(screen.getByText(/0 com plano ativo/)).toBeVisible())
  fireEvent.click(screen.getAllByRole('button',{name:'Editar cliente'})[0])
  expect(screen.getByDisplayValue('Sem plano ativo')).toBeEnabled()
  fireEvent.click(screen.getByRole('button',{name:'Salvar cadastro'}))
  await waitFor(()=>expect(screen.queryByText('Editar cliente e pet')).toBeNull())
  expect(mocks.saveSub).not.toHaveBeenCalled()
})
