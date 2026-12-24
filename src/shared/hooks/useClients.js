import { Dog, Cat, Bird, Ghost, Fish, PawPrint } from 'lucide-react'
import { useState, useCallback, useEffect, useLayoutEffect, useMemo, useRef } from 'react'
import { accessReadKey, pendingReadPool, readOnceWhilePending, retainReadPool } from './scopedPendingRead'
import { supabase } from '../../lib/supabase'
import { useModuleCtx } from '../../context/ModuleContext'
import { useAuthCtx } from '../../context/AuthContext'
import { applyTenantFilter, buildTenantPayload, runWithTenantFallback } from '../../lib/tenant'
import { searchTerms } from '../lib/searchMatch'
import {
  createClientPetCommand,
  getClientPetCommand,
  listClientPetsCommand,
  removeClientPetCommand,
  removeTutorCommand,
  updateClientPetCommand,
} from '../../modules/petshop/lib/clientCommands'

const BASE_SELECT = 'id, module_id, type, name, document, phone, email, address, neighborhood, city, notes, active, details, created_at'
const CLIENT_PAGE_SIZE = 1000
const EMPTY_CLIENTS = []
const petshopClientListeners = new Set()
const directoryReaders = new WeakMap()

// Share a first-page notification only for the exact same in-flight scoped
// promise. No list is retained across logout, permission change or remount.
function readDirectoryPages(pool, args, onFirstPage) {
  let pending
  pending = readOnceWhilePending(pool, args, () => listClientPetsCommand(args, {
    onFirstPage: rows => {
      const slot = directoryReaders.get(pending)
      if (!slot) return
      slot.preview = rows
      for (const listener of slot.listeners) listener(rows)
    },
  }))
  let slot = directoryReaders.get(pending)
  if (!slot) {
    slot = { listeners: new Set(), preview: null }
    directoryReaders.set(pending, slot)
    pending.then(() => directoryReaders.delete(pending), () => directoryReaders.delete(pending))
  }
  if (onFirstPage) {
    slot.listeners.add(onFirstPage)
    if (slot.preview) onFirstPage(slot.preview)
  }
  return pending
}
const TUTOR_FIELDS = [
  'owner_name', 'owner_cpf', 'phone', 'email', 'tutor_birth_date', 'owner_address',
  'address_number', 'address_complement', 'address_reference', 'owner_neighborhood',
  'owner_city', 'zip_code', 'client_notes',
]

function publishPetshopClientChange(scope, change) {
  scope.pool?.clear()
  for (const listener of petshopClientListeners) listener(scope, change)
}

function applyPetshopClientChange(clients, { client, petId, tutorId, tutorUpdated }) {
  if (!client) return clients.filter((pet) => pet.id !== petId && (!tutorId || pet.tutor_group_id !== tutorId))
  const tutor = tutorUpdated && client.tutor_group_id
    ? Object.fromEntries(TUTOR_FIELDS.map((field) => [field, client[field]]))
    : null
  const updated = clients.map((pet) => {
    if (pet.id === client.id) return client
    if (!tutor || pet.tutor_group_id !== client.tutor_group_id) return pet
    const merged = { ...pet, ...tutor }
    // Same fields as the native clients API: the sibling keeps its own name and species.
    const present = value => Boolean(String(value || '').trim())
    merged.registration_status = !present(merged.owner_cpf) ? 'sem_cpf'
      : !present(merged.owner_address) || !present(merged.owner_neighborhood) ? 'sem_endereco'
      : [merged.owner_name, merged.phone, merged.owner_city, merged.pet_name, merged.species].every(present) ? 'completo' : 'pendente'
    return merged
  })
  return updated.includes(client) ? updated : [client, ...updated]
}

async function fetchAllClientPages(buildQuery) {
  const rows = []
  for (let from = 0; ; from += CLIENT_PAGE_SIZE) {
    const { data, error } = await buildQuery().range(from, from + CLIENT_PAGE_SIZE - 1)
    if (error) return { data: null, error }
    rows.push(...(data || []))
    if (!data || data.length < CLIENT_PAGE_SIZE) break
  }
  return { data: rows, error: null }
}

const petNotesFromClient = (client = {}) => {
  const details = client.details || {}
  return Object.prototype.hasOwnProperty.call(details, 'pet_notes')
    ? String(details.pet_notes || '')
    : String(client.notes || '')
}

const mapClientToPet = (c) => ({
  id: c.id,
  owner_name: c.name || '',
  owner_cpf: c.document || '',
  phone: c.phone || '',
  email: c.email || '',
  owner_address: c.address || '',
  owner_neighborhood: c.neighborhood || '',
  owner_city: c.city || '',
  client_notes: c.notes || '',
  notes: petNotesFromClient(c),
  created_at: c.created_at,
  tutor_birth_date: c.details?.tutor_birth_date || '',
  zip_code: c.details?.zip_code || '',
  address_number: c.details?.address_number || '',
  address_complement: c.details?.address_complement || '',
  address_reference: c.details?.address_reference || '',
  registration_status: inferRegistrationStatus(c),
  tutor_group_id: c.details?.tutor_group_id || '',
  pet_name: c.details?.pet_name || '',
  species: c.details?.species || 'other',
  breed: c.details?.breed || '',
  birth_date: c.details?.birth_date || null,
  weight_kg: c.details?.weight_kg || null,
  color: c.details?.color || '',
})

const mapPetToClient = (p, moduleId) => ({
  module_id: moduleId,
  type: moduleId === 'petshop' ? 'pet' : 'company',
  name: p.owner_name || 'Desconhecido',
  document: p.owner_cpf || null,
  phone: p.phone || null,
  email: p.email || null,
  address: p.owner_address || null,
  neighborhood: p.owner_neighborhood || null,
  city: p.owner_city || null,
  notes: p.client_notes || null,
  details: {
    pet_notes: p.notes || null,
    tutor_group_id: p.tutor_group_id || null,
    pet_name: p.pet_name || null,
    species: p.species || null,
    breed: p.breed || null,
    birth_date: p.birth_date || null,
    weight_kg: p.weight_kg || null,
    color: p.color || null,
    tutor_birth_date: p.tutor_birth_date || null,
    zip_code: p.zip_code || null,
    address_number: p.address_number || null,
    address_complement: p.address_complement || null,
    address_reference: p.address_reference || null,
    registration_status: inferRegistrationStatus({
      name: p.owner_name,
      document: p.owner_cpf,
      phone: p.phone,
      address: p.owner_address,
      neighborhood: p.owner_neighborhood,
      city: p.owner_city,
      details: {
        pet_name: p.pet_name,
        species: p.species,
      },
    }),
  }
})

function inferRegistrationStatus(client = {}) {
  const details = client.details || {}
  const present = (value) => String(value || '').trim().length > 0
  if (!present(client.document)) return 'sem_cpf'
  if (!present(client.address) || !present(client.neighborhood)) return 'sem_endereco'
  const coreFields = [client.name, client.phone, client.city, details.pet_name, details.species]
  return coreFields.every(present) ? 'completo' : 'pendente'
}

const sanitizeSearch = (value = '') =>
  String(value || '').replace(/[%,()]/g, ' ').replace(/\s+/g, ' ').trim()

const isSearchFilterError = (error) => {
  const message = String(error?.message || '').toLowerCase()
  return message.includes('failed to parse')
    || message.includes('logic tree')
    || message.includes('unexpected')
    || message.includes('operator')
}

const applyClientSearch = (query, term, includePetFields = true) => {
  const terms = searchTerms(sanitizeSearch(term))
  return terms.reduce((currentQuery, currentTerm) => {
    const filters = [
      `name.ilike.%${currentTerm}%`,
      `phone.ilike.%${currentTerm}%`,
      `email.ilike.%${currentTerm}%`,
    ]
    if (includePetFields) {
      filters.push(
        `details->>pet_name.ilike.%${currentTerm}%`,
        `details->>breed.ilike.%${currentTerm}%`,
      )
    }
    return currentQuery.or(filters.join(','))
  }, query)
}

const normalizeSpecies = (value) => {
  const species = String(value || '').toLowerCase()
  return ['dog', 'cat', 'bird', 'rabbit', 'fish', 'other'].includes(species) ? species : 'other'
}

async function syncPetRecord(client, moduleId) {
  if (moduleId !== 'petshop' || !client?.id) return

  const payload = {
    id: client.id,
    client_id: client.tutor_group_id || client.id,
    module_id: moduleId,
    owner_name: client.owner_name || 'Cliente',
    owner_cpf: client.owner_cpf || null,
    phone: client.phone || 'sem telefone',
    email: client.email || null,
    owner_address: client.owner_address || null,
    owner_neighborhood: client.owner_neighborhood || null,
    owner_city: client.owner_city || null,
    pet_name: client.pet_name || client.owner_name || 'Pet',
    species: normalizeSpecies(client.species),
    breed: client.breed || null,
    birth_date: client.birth_date || null,
    weight_kg: client.weight_kg || null,
    color: client.color || null,
    notes: client.notes || null,
    updated_at: new Date().toISOString(),
  }

  const { error } = await supabase.from('pets').upsert(payload, { onConflict: 'id' })
  if (error) throw error
}

export function useClients({ syncPetshopDirectory = false } = {}) {
  const [directory, setDirectory] = useState(null)
  const [readyScope, setReadyScope] = useState(null)
  const [loading, setLoading]   = useState(false)
  const [error, setError]       = useState(null)
  const { activeModuleId }      = useModuleCtx()
  const { activeTenantId, session, profile } = useAuthCtx()
  const accessKey = accessReadKey('client-directory', activeTenantId, activeModuleId, profile)
  const scope = useMemo(() => ({ key: accessKey, session, pool: pendingReadPool(session, accessKey) }), [session, accessKey])
  const activeScope = useRef(scope)
  const pendingLoad = useRef(null)
  const fullDirectory = useRef(null)
  const directoryIsComplete = useRef(null)
  const clients = directory?.scope === scope ? directory.clients : EMPTY_CLIENTS

  useLayoutEffect(() => {
    const releasePool = retainReadPool(scope.pool)
    activeScope.current = scope
    setDirectory(null)
    setReadyScope(null)
    setLoading(false)
    setError(null)
    return () => {
      releasePool()
      activeScope.current = null
      pendingLoad.current = null
      fullDirectory.current = null
      directoryIsComplete.current = null
    }
  }, [scope])

  const setClients = useCallback((update) => {
    if (activeScope.current !== scope) return
    setDirectory((current) => ({
      scope,
      clients: typeof update === 'function'
        ? update(current?.scope === scope ? current.clients : EMPTY_CLIENTS)
        : update,
    }))
  }, [scope])

  useEffect(() => {
    if (!syncPetshopDirectory || activeModuleId !== 'petshop' || !activeTenantId) return
    const syncClients = (source, change) => {
      if (source.session !== scope.session || source.key !== scope.key) return
      pendingLoad.current?.changes.push(change)
      setClients((current) => applyPetshopClientChange(current, change))
    }
    petshopClientListeners.add(syncClients)
    return () => { petshopClientListeners.delete(syncClients) }
  }, [activeModuleId, activeTenantId, setClients, syncPetshopDirectory, scope])

  const load = useCallback(async (search = '', confirmDirectory = false) => {
    if (!activeModuleId || activeScope.current !== scope || (activeModuleId === 'petshop' && session === null)) return
    const loadRequest = { changes: [] }
    pendingLoad.current = loadRequest
    setLoading(true); setError(null)
    try {
      if (activeModuleId === 'petshop') {
        const args = {
          tenantId: activeTenantId,
          moduleId: activeModuleId,
          search: sanitizeSearch(search),
          allPages: true,
        }
        const rows = await readDirectoryPages(scope.pool, args, confirmDirectory ? partial => {
          if (activeScope.current !== scope || pendingLoad.current !== loadRequest) return
          // A manual refresh must not shrink an already complete list.
          if (directoryIsComplete.current === scope) return
          setClients(loadRequest.changes.reduce(applyPetshopClientChange, partial))
        } : null)
        if (pendingLoad.current === loadRequest) {
          setClients(loadRequest.changes.reduce(applyPetshopClientChange, rows))
          if (confirmDirectory) {
            directoryIsComplete.current = scope
            setReadyScope(scope)
            return true
          }
        }
        return
      }

      const term = sanitizeSearch(search)
      const runSearch = (includePetFields = true) => runWithTenantFallback(activeTenantId, async (includeTenant) => {
        return fetchAllClientPages(() => {
          let q = supabase.from('clients').select(BASE_SELECT)
            .eq('module_id', activeModuleId)
            .eq('active', true)
            .order('name')

          q = applyTenantFilter(q, activeTenantId, includeTenant)
          return applyClientSearch(q, term, includePetFields)
        })
      })

      let response = await runSearch(true)
      if (response.error && term && isSearchFilterError(response.error)) {
        response = await runSearch(false)
      }

      if (response.error) throw response.error
      if (pendingLoad.current === loadRequest) setClients((response.data || []).map(mapClientToPet))
    } catch (e) {
      if (pendingLoad.current === loadRequest) {
        if ([401,403].includes(e?.status)) {
          scope.pool?.clear()
          directoryIsComplete.current = null
          setReadyScope(null)
          fullDirectory.current = null
          setDirectory(null)
        }
        setError(e.message)
      }
    } finally {
      if (pendingLoad.current === loadRequest) {
        pendingLoad.current = null
        setLoading(false)
      }
    }
  }, [activeModuleId, activeTenantId, scope, setClients, session])

  // Opt-in, Agenda only. Keep the full, locally searchable result within
  // this mounted instance. Never share names or pending reads between shops.
  const ensureDirectory = useCallback(async (force = false) => {
    if (!activeTenantId || activeModuleId !== 'petshop' || activeScope.current !== scope) return
    const previous = fullDirectory.current
    if (previous?.scope === scope) {
      if (previous.pending) return previous.pending
      if (!force && Date.now() - previous.loadedAt < 30 * 60_000) return
    }
    const entry = { scope, loadedAt: -Infinity, pending: null }
    fullDirectory.current = entry
    entry.pending = load('', true).then(ok => {
      if (ok) entry.loadedAt = Date.now()
    }).finally(() => { entry.pending = null })
    return entry.pending
  }, [activeModuleId, activeTenantId, scope, load])

  const search = useCallback(async (searchTerm = '', options = {}) => {
    if (!activeModuleId || !activeTenantId) return []
    const term = sanitizeSearch(searchTerm)
    if (!term) return []
    const limit = Math.min(50, Math.max(1, Number(options.limit || 20)))

    if (activeModuleId === 'petshop') {
      if (activeScope.current !== scope || session === null) return []
      const args = { tenantId: activeTenantId, moduleId: activeModuleId, search: term, limit }
      const rows = await readOnceWhilePending(scope.pool, args, () => listClientPetsCommand(args))
      return activeScope.current === scope ? rows : []
    }

    const runSearch = (includePetFields = true) => runWithTenantFallback(activeTenantId, async (includeTenant) => {
      let query = supabase
        .from('clients')
        .select(BASE_SELECT)
        .eq('module_id', activeModuleId)
        .eq('active', true)
        .order('name')
        .limit(limit)

      query = applyTenantFilter(query, activeTenantId, includeTenant)
      return applyClientSearch(query, term, includePetFields)
    })

    let response = await runSearch(true)
    if (response.error && isSearchFilterError(response.error)) {
      response = await runSearch(false)
    }
    if (response.error) throw response.error
    return (response.data || []).map(mapClientToPet)
  }, [activeModuleId, activeTenantId, scope, session])

  const getById = useCallback(async (id) => {
    if (activeModuleId === 'petshop') {
      return getClientPetCommand({ tenantId: activeTenantId, moduleId: activeModuleId, id })
    }

    const { data } = await runWithTenantFallback(activeTenantId, async (includeTenant) => {
      let q = supabase
        .from('clients')
        .select(`${BASE_SELECT}, appointments(id,service_type,scheduled_at,status)`)
        .eq('id', id)
        .eq('module_id', activeModuleId)
        .eq('active', true)
        .single()

      q = applyTenantFilter(q, activeTenantId, includeTenant)
      return q
    })
    
    if (!data) return null;
    const petData = mapClientToPet(data);
    petData.appointments = data.appointments;
    return petData;
  }, [activeModuleId, activeTenantId])

  const create = useCallback(async (payload) => {
    if (!activeTenantId) throw new Error('Selecione uma empresa ativa antes de salvar o cliente.')
    if (activeModuleId === 'petshop') {
      const newPet = await createClientPetCommand({ tenantId: activeTenantId, moduleId: activeModuleId, payload })
      setClients(prev => [newPet, ...prev])
      publishPetshopClientChange(scope, { client: newPet })
      return newPet
    }

    const clientPayload = mapPetToClient(payload, activeModuleId)
    const { data, error } = await runWithTenantFallback(activeTenantId, async (includeTenant) => {
      const payloadWithTenant = buildTenantPayload(clientPayload, activeTenantId, includeTenant)
      return supabase
        .from('clients')
        .insert(payloadWithTenant)
        .select(BASE_SELECT)
        .single()
    })

    if (error) throw error
    const newPet = mapClientToPet(data)
    await syncPetRecord(newPet, activeModuleId)
    setClients(prev => [newPet, ...prev])
    return newPet
  }, [activeModuleId, activeTenantId, setClients, scope])

  const update = useCallback(async (id, payload) => {
    if (!activeTenantId) throw new Error('Selecione uma empresa ativa antes de salvar o cliente.')
    if (activeModuleId === 'petshop') {
      const updatedPet = await updateClientPetCommand({ tenantId: activeTenantId, moduleId: activeModuleId, id, payload })
      setClients(prev => applyPetshopClientChange(prev, { client: updatedPet, tutorUpdated: true }))
      publishPetshopClientChange(scope, { client: updatedPet, tutorUpdated: true })
      return updatedPet
    }

    const clientPayload = mapPetToClient(payload, activeModuleId)
    // Avoid updating module_id
    delete clientPayload.module_id; 

    const { data, error } = await runWithTenantFallback(activeTenantId, async (includeTenant) => {
      let q = supabase
        .from('clients')
        .update(clientPayload)
        .eq('id', id)
        .eq('module_id', activeModuleId)
        .select(BASE_SELECT)
        .single()

      q = applyTenantFilter(q, activeTenantId, includeTenant)
      return q
    })

    if (error) throw error
    const updatedPet = mapClientToPet(data)
    await syncPetRecord(updatedPet, activeModuleId)
    setClients(prev => prev.map(p => p.id === id ? updatedPet : p))
    return updatedPet
  }, [activeModuleId, activeTenantId, setClients, scope])

  const remove = useCallback(async (id) => {
    if (activeModuleId === 'petshop') {
      await removeClientPetCommand({ tenantId: activeTenantId, moduleId: activeModuleId, id })
      setClients(prev => prev.filter(p => p.id !== id))
      publishPetshopClientChange(scope, { petId: id })
      return
    }

    const { error } = await runWithTenantFallback(activeTenantId, async (includeTenant) => {
      let q = supabase.from('clients').delete().eq('id', id).eq('module_id', activeModuleId)
      q = applyTenantFilter(q, activeTenantId, includeTenant)
      return q
    })

    if (error) throw error
    setClients(prev => prev.filter(p => p.id !== id))
  }, [activeModuleId, activeTenantId, setClients, scope])

  const removeTutor = useCallback(async (id) => {
    const result = await removeTutorCommand({ tenantId: activeTenantId, moduleId: activeModuleId, id })
    setClients(prev => prev.filter(p => p.tutor_group_id !== result.client_id && p.id !== id))
    if (activeModuleId === 'petshop') publishPetshopClientChange(scope, { petId: id, tutorId: result.client_id })
  }, [activeModuleId, activeTenantId, setClients, scope])

  const speciesIcon = (s) => ({
    dog:Dog, cat:Cat, bird:Bird, rabbit:Ghost, fish:Fish, other:PawPrint
  }[s] || PawPrint)

  const age = (birthDate) => {
    if (!birthDate) return null
    const months = Math.floor((Date.now() - new Date(birthDate)) / (1000*60*60*24*30.44))
    return months < 12 ? `${months}m` : `${Math.floor(months/12)}a`
  }

  return { clients, directoryReady: readyScope === scope, loading, error, load, ensureDirectory, search, getById, create, update, remove, removeTutor, speciesIcon, age }
}
