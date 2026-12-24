import { useCallback } from 'react'
import { updatePetshopServiceRules } from '../../../lib/api'
import { useModuleCtx } from '../../../context/ModuleContext'
import { useAuthCtx } from '../../../context/AuthContext'
import { normalizeServices } from '../lib/petshopTeam'
import { closeNativeCashRegister, loadNativeCashDashboard, localDayBounds } from '../lib/cashDashboardApi'
import { defaultServiceCommissionRate } from '../lib/appointmentServices'
import { optionalWeight, normalizeSpeciesTarget } from '../lib/serviceRuleCoercion'
import { usePetshopAdvanced as usePetshopAdvancedCore } from './usePetshopAdvancedCore'
import { useCatalogPlans } from './useCatalogPlans'
import { usePetshopServiceReader } from './usePetshopAdvanced'
import { cancelSubscriptionCommand } from '../lib/planCommands'

export {
  BILLING_CYCLES,
  LIVE_STATUS_FLOW,
  SERVICE_ORDER_FLOW,
  CAMPAIGN_TEMPLATES,
} from './usePetshopAdvancedCore'

const buildCanonicalUsageSummary = (subscription = {}) => (
  (subscription.subscription_plans?.services || []).map((service) => {
    const key = service.service_type || service.service_code || service.code
    const total = Math.max(0, Number(service.qty_per_cycle ?? service.quantity ?? service.qty ?? 0))
    const used = Math.max(0, Number(subscription.services_used?.[key] || 0))
    const reserved = Math.max(0, Number(subscription.services_reserved?.[key] || 0))
    return {
      service_type: key,
      used,
      reserved,
      total,
      remaining: Math.max(0, total - used - reserved),
    }
  })
)

export function usePetshopAdvanced() {
  const core = usePetshopAdvancedCore()
  const { activeModuleId } = useModuleCtx()
  const { activeTenantId } = useAuthCtx()
  const loadPetshopServices = usePetshopServiceReader()
  const moduleId = activeModuleId || 'petshop'
  const {
    loadPlans: loadCanonicalPlans,
    savePlan: saveCanonicalPlan,
    loadSubscriptions: loadCanonicalSubscriptions,
    saveSubscription: saveCanonicalSubscription,
  } = useCatalogPlans()
  const loadCashDashboard = useCallback(async () => {
    const { start, end } = localDayBounds()
    return loadNativeCashDashboard({
      tenantId: activeTenantId,
      moduleId,
      start,
      end,
    })
  }, [activeTenantId, moduleId])

  const closeCashRegister = useCallback(async ({ registerId, closing_balance = 0, notes = '' }) => {
    const { start, end } = localDayBounds()
    return closeNativeCashRegister({
      tenantId: activeTenantId,
      moduleId,
      registerId,
      closingBalance: closing_balance,
      notes,
      start,
      end,
    })
  }, [activeTenantId, moduleId])

  const savePetshopService = useCallback(async (payload) => {
    if (!activeTenantId) throw new Error('Selecione uma empresa ativa antes de salvar o serviço.')

    const bathGrooming = payload.group_type === 'banho_tosa'
    const minWeightKg = bathGrooming ? optionalWeight(payload.min_weight_kg) : null
    const maxWeightKg = bathGrooming ? optionalWeight(payload.max_weight_kg) : null
    const normalizedSpeciesTarget = bathGrooming
      ? normalizeSpeciesTarget(payload.species_target, payload)
      : null
    const speciesTarget = normalizedSpeciesTarget === 'all' ? null : normalizedSpeciesTarget
    const commissionRate = Number.isFinite(Number(payload.commission_rate))
      ? Math.max(0, Number(payload.commission_rate))
      : defaultServiceCommissionRate(payload)

    const productManaged = payload.service_source === 'product' || Boolean(payload.source_product_id)
    if (productManaged) {
      if (!payload.id || !payload.source_product_id) {
        throw new Error('Serviço sincronizado sem vínculo operacional. Atualize o catálogo antes de configurar as regras.')
      }

      const updated = await updatePetshopServiceRules(payload.id, {
        tenantId: activeTenantId,
        moduleId,
        default_duration_min: payload.default_duration_min,
        min_weight_kg: minWeightKg,
        max_weight_kg: maxWeightKg,
        species_target: speciesTarget,
        commission_rate: commissionRate,
      })
      return normalizeServices([{ ...payload, ...updated, service_source: 'product' }])[0]
    }

    const saved = await core.savePetshopService({
      ...payload,
      commission_type: 'percentage',
      commission_rate: commissionRate,
    })
    if (!saved?.id) return saved

    const updated = await updatePetshopServiceRules(saved.id, {
      tenantId: activeTenantId,
      moduleId,
      min_weight_kg: minWeightKg,
      max_weight_kg: maxWeightKg,
      species_target: speciesTarget,
      commission_rate: commissionRate,
    })
    return normalizeServices([{ ...saved, ...updated }])[0]
  }, [activeTenantId, core.savePetshopService, moduleId])

  const loadClientSubscriptions = useCallback(async () => {
    const rows = await loadCanonicalSubscriptions()
    return (rows || []).map((subscription) => ({
      ...subscription,
      usage_summary: buildCanonicalUsageSummary(subscription),
    }))
  }, [loadCanonicalSubscriptions])

  const saveClientSubscription = useCallback(async (payload = {}) => {
    if (payload?.id && payload?.status === 'cancelled') {
      return cancelSubscriptionCommand({
        tenantId: activeTenantId,
        moduleId,
        subscriptionId: payload.id,
      })
    }
    return saveCanonicalSubscription(payload)
  }, [activeTenantId, moduleId, saveCanonicalSubscription])

  return {
    ...core,
    loadPlans: loadCanonicalPlans,
    savePlan: saveCanonicalPlan,
    loadClientSubscriptions,
    saveClientSubscription,
    loadPetshopServices,
    savePetshopService,
    loadCashDashboard,
    closeCashRegister,
  }
}
