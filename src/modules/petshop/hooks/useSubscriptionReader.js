import { useCallback } from 'react'
import { useAuthCtx } from '../../../context/AuthContext'
import { useModuleCtx } from '../../../context/ModuleContext'
import { distinctSubscriptions, normalizeCatalogPlanServices } from '../lib/catalogPlanServices'
import { loadSubscriptionsCommand } from '../lib/planSubscriptionRead'

export function useSubscriptionReader() {
  const { activeTenantId } = useAuthCtx()
  const { activeModuleId } = useModuleCtx()
  const moduleId = activeModuleId || 'petshop'
  return useCallback(async ({ cycleDates = false, agendaPetId } = {}) => {
    if (!activeTenantId) return []
    const rows = await loadSubscriptionsCommand({ tenantId: activeTenantId, moduleId, cycleDates, agendaPetId })
    return distinctSubscriptions(rows).map((subscription) => ({
      ...subscription,
      subscription_plans: subscription.subscription_plans
        ? {
            ...subscription.subscription_plans,
            services: normalizeCatalogPlanServices(subscription.subscription_plans.services),
          }
        : null,
    }))
  }, [activeTenantId, moduleId])
}
