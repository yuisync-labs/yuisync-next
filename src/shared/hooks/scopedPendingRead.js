// This pool contains *pending promises only*, in the current document. Neither
// rows nor the login cookie are cached. A changed session (even same user),
// effective permission, tenant or module must start an independent request.
const sessions = new WeakMap()
const tags = new WeakMap()
const subscribers = new WeakMap()

// Unmounting the overlay must not cancel coalescing for a native reader
// still mounted in the same session/tenant. Once the last consumer leaves,
// nobody entering later may inherit a pending request from the old screen.
export function retainReadPool(pool) {
  if (!pool) return () => {}
  subscribers.set(pool, (subscribers.get(pool) || 0) + 1)
  return () => {
    const left = subscribers.get(pool) - 1
    if (left > 0) subscribers.set(pool, left)
    else { subscribers.delete(pool); pool.clear() }
  }
}

export function readScopeTag(pool) {
  if (!pool) return undefined
  if (!tags.has(pool)) tags.set(pool, Symbol('agenda-scope'))
  return tags.get(pool)
}
export function pendingReadPool(session, accessKey) {
  if (!session?.user?.id) return null
  let scopes = sessions.get(session)
  if (!scopes) sessions.set(session, scopes = new Map())
  if (!scopes.has(accessKey)) scopes.set(accessKey, new Map())
  return scopes.get(accessKey)
}

export function readOnceWhilePending(pool, filters, start) {
  if (!pool) return start()
  const key = JSON.stringify(filters)
  if (pool.has(key)) return pool.get(key)
  const pending = start().finally(() => {
    // A confirmed local write or auth change may have already replaced it.
    if (pool.get(key) === pending) pool.delete(key)
  })
  pool.set(key, pending)
  return pending
}

export function accessReadKey(domain, tenantId, moduleId, profile) {
  return JSON.stringify([domain, tenantId, moduleId, profile?.id, profile?.active, profile?.role, profile?.module_permissions?.[moduleId], profile?.allowed_modules])
}
