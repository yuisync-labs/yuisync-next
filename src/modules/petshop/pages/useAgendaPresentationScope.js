import { useLayoutEffect, useMemo, useRef } from 'react'
import { useAuthCtx } from '../../../context/AuthContext'
import { accessReadKey } from '../../../shared/hooks/scopedPendingRead'

// Presentation only: the mutation is allowed to finish on the server. A
// response belongs to the initiating login/access scope, not whichever account
// happens to be looking at the same shop when the request finishes.
export function useAgendaPresentationScope() {
  const { activeTenantId, session, profile } = useAuthCtx()
  const access = accessReadKey('agenda-presentation', activeTenantId, 'petshop', profile)
  const scope = useMemo(() => ({}), [access, session])
  const current = useRef(scope)
  useLayoutEffect(() => {
    current.current = scope
    return () => { if (current.current === scope) current.current = null }
  }, [scope])
  return { scope, current }
}
