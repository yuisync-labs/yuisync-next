const API_BASE = (import.meta.env.VITE_API_URL || '/api').replace(/\/$/, '')

// Coalesce only simultaneous callers in the same session; no data cached after
// settlement. A later refresh always sees changes made at another workstation.
const pending = new Map()
export function readCatalogProducts(kind, { tenantId, moduleId, principalId }) {
  if (!tenantId || moduleId !== 'petshop') return Promise.reject(new Error('Selecione uma empresa ativa.'))
  const key = principalId ? JSON.stringify([kind, tenantId, moduleId, principalId]) : Symbol('isolated read')
  if (pending.has(key)) return pending.get(key)
  const request = (async () => {
    const unique = new Map()
    const seen = new Set()
    let cursor = null
    do {
      const params = new URLSearchParams()
      if (cursor) { params.set('afterName', cursor.name); params.set('afterId', cursor.id) }
      const response = await fetch(`${API_BASE}/app/petshop/catalog/${kind}?${params}`, {
        credentials: 'include',
        headers: { 'x-tenant-id': tenantId, 'x-module-id': moduleId },
      })
      const payload = await response.json()
      if (!response.ok || !Array.isArray(payload.products)) throw new Error(payload.message || payload.code || 'Falha ao carregar o catálogo.')
      for (const row of payload.products) unique.set(row.id, row)
      cursor = payload.nextCursor
      if (cursor) {
        const token = JSON.stringify([cursor.name, cursor.id])
        if (typeof cursor.name !== 'string' || typeof cursor.id !== 'string' || !cursor.id || seen.has(token)) throw new Error('Cursor de catálogo inválido.')
        seen.add(token)
      }
    } while (cursor)
    return [...unique.values()]
  })()
  pending.set(key, request)
  request.then(() => pending.delete(key), () => pending.delete(key))
  return request
}
