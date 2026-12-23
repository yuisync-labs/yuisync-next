import { useCallback, useEffect, useRef, useState } from 'react'

// One mount = one authenticated tenant/role. Never persist data in the browser or
// share a read between tenants. Reopening the page after an edit starts fresh.
export function useDashboardReading(read, maxAgeMs) {
  const [sample, setSample] = useState({ key: '', value: null, at: null, failed: false })
  const gate = useRef({ key: '', at: -Infinity, running: false, token: 0 })
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  }, [])
  const refresh = useCallback(async (key, manual = false) => {
    if (document.hidden) return
    const now = Date.now()
    const prev = gate.current
    if (key === prev.key && (prev.running || now - prev.at < (manual ? 5_000 : maxAgeMs))) return
    const token = prev.token + 1
    gate.current = { key, at: now, running: true, token }
    try {
      const value = await read(key)
      if (mounted.current && gate.current.token === token) {
        setSample({ key, value, at: Date.now(), failed: false })
      }
    } catch {
      if (mounted.current && gate.current.token === token) {
        setSample(old => ({ key, value: key === old.key ? old.value : null, at: key === old.key ? old.at : null, failed: true }))
      }
    } finally {
      if (gate.current.token === token) gate.current.running = false
    }
  }, [maxAgeMs, read])
  return [sample, refresh]
}

export function readingTime(sample) {
  if (sample.at == null) return sample.failed ? 'Indisponível' : 'Aguardando leitura'
  const time = new Date(sample.at).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })
  return sample.failed ? `Falha ao atualizar · última leitura ${time}` : `Atualizado às ${time}`
}
