// Keep these legacy, tenant-scoped SELECTs at their registered compatibility
// boundary. Agenda imports only this reader; full operations live separately.
import { useCallback } from 'react'
import { isCatalogServiceProduct } from '../../../../shared/catalogServiceProduct.js'
import { isVisualPreviewSession } from '../../../lib/visualPreview'
import { readCatalogProducts } from '../lib/catalogReadApi'
import { supabase } from '../../../lib/supabase'
import { useModuleCtx } from '../../../context/ModuleContext'
import { useAuthCtx } from '../../../context/AuthContext'
import { applyTenantFilter, runWithTenantFallback } from '../../../lib/tenant'
import { normalizeCode, normalizeServices } from '../lib/petshopTeam'
import { fetchAllServiceCatalogPages } from '../lib/serviceCatalogPagination'
import { catalogAppointmentDuration, defaultServiceCommissionRate } from '../lib/appointmentServices'
import { optionalWeight, normalizeSpeciesTarget } from '../lib/serviceRuleCoercion'

const VALID_SERVICE_GROUPS = new Set(['banho_tosa', 'veterinaria', 'motoboy', 'outro'])

const normalizeCatalogText = (value = '') => String(value || '')
  .normalize('NFD')
  .replace(/[\u0300-\u036f]/g, '')
  .toLowerCase()
  .trim()

const catalogServiceCode = (productId = '') => `catalog_${String(productId).replace(/-/g, '')}`

const inferCatalogServiceGroup = (service = {}) => {
  const metadata = service.bot_metadata && typeof service.bot_metadata === 'object' ? service.bot_metadata : {}
  if (VALID_SERVICE_GROUPS.has(metadata.service_group)) return metadata.service_group

  const text = normalizeCatalogText([
    service.name,
    service.category,
    service.description,
    service.code,
  ].filter(Boolean).join(' '))

  if (/motodog|moto dog|motoboy|entrega|transporte|retirada|buscar|levar|delivery|frete/.test(text)) return 'motoboy'
  if (/vet|veterin|consulta|vacina|clinica|medico|exame|cirurg|ultrassom|castr|retorno|internac|curativo|vermifug|microchip|aplicacao|hemograma|radiograf|raio[ -]?x|coleta|sorolog|odontolog|anestesia|medicacao|eletrocard|ecocard|emergencia|procedimento/.test(text)) return 'veterinaria'
  if (/banho|tosa|tosagem|tosar|trim|trimming|stripping|acabamento|penteado|desembolo|desembarac|escovac|hidrat|higien|groom|perfume|spa|unha|ouvido|orelha/.test(text)) return 'banho_tosa'
  return 'outro'
}

const isPetshopServicesSchemaError = (error) => {
  const message = String(error?.message || '').toLowerCase()
  return message.includes('petshop_services') && (
    message.includes('does not exist')
    || message.includes('schema cache')
    || message.includes('relation')
    || message.includes('column')
  )
}

const serviceGroup = (explicitGroup, fallbackSource) => (
  VALID_SERVICE_GROUPS.has(explicitGroup)
    ? explicitGroup
    : inferCatalogServiceGroup(fallbackSource)
)

export function usePetshopServiceReader() {
  const { activeModuleId } = useModuleCtx()
  const { activeTenantId, session } = useAuthCtx()
  const principalId = session?.user?.id
  const moduleId = activeModuleId || 'petshop'
  const runScoped = useCallback(
    (runner) => runWithTenantFallback(activeTenantId, runner),
    [activeTenantId],
  )

  return useCallback(async () => {
    const [productsRes, servicesRes] = await Promise.all([
      moduleId === 'petshop' && !isVisualPreviewSession()
        ? readCatalogProducts('service-products', { tenantId: activeTenantId, moduleId, principalId }).then(data => ({ data }))
        : runScoped(async (includeTenant) => fetchAllServiceCatalogPages(() => {
        let query = supabase
          .from('products')
          .select('id,name,category,description,price,active,bot_metadata,species_target')
          .eq('module_id', moduleId)
          .eq('active', true)
          .order('name', { ascending: true })
          .order('id', { ascending: true })
        return applyTenantFilter(query, activeTenantId, includeTenant)
      })),
      runScoped(async (includeTenant) => fetchAllServiceCatalogPages(() => {
        let query = supabase
          .from('petshop_services')
          .select('*')
          .eq('module_id', moduleId)
          .order('id', { ascending: true })
        return applyTenantFilter(query, activeTenantId, includeTenant)
      })),
    ])

    if (productsRes.error) throw productsRes.error
    if (servicesRes.error && !isPetshopServicesSchemaError(servicesRes.error)) {
      throw servicesRes.error
    }

    const serviceRows = servicesRes.error ? [] : (servicesRes.data || [])
    const linkedByProductId = new Map(
      serviceRows
        .filter((service) => service.source_product_id)
        .map((service) => [service.source_product_id, service]),
    )

    const independentServices = serviceRows
      .filter((service) => !service.source_product_id)
      .map((service) => {
        const groupType = serviceGroup(service.group_type, service)
        return {
          ...service,
          code: service.code || normalizeCode(service.name),
          name: String(service.name || '').trim(),
          category: String(service.category || groupType || '').trim(),
          description: String(service.description || '').trim(),
          group_type: groupType,
          default_price: Number(service.default_price ?? service.price ?? 0),
          default_duration_min: catalogAppointmentDuration(service),
          min_weight_kg: optionalWeight(service.min_weight_kg),
          max_weight_kg: optionalWeight(service.max_weight_kg),
          species_target: groupType === 'banho_tosa'
            ? normalizeSpeciesTarget(service.species_target, service)
            : null,
          commission_type: service.commission_type || 'percentage',
          commission_rate: service.commission_rate === null || service.commission_rate === undefined
            ? defaultServiceCommissionRate(service)
            : Number(service.commission_rate),
          active: service.active !== false,
          service_source: 'petshop_service',
        }
      })

    const productServices = (productsRes.data || [])
      .filter(isCatalogServiceProduct)
      .map((product) => {
        const linked = linkedByProductId.get(product.id) || {}
        const metadata = product.bot_metadata && typeof product.bot_metadata === 'object'
          ? product.bot_metadata
          : {}
        const groupType = serviceGroup(linked.group_type, product)
        const mergedForRules = {
          ...product,
          ...linked,
          name: product.name || linked.name,
          category: product.category || linked.category,
          description: product.description || linked.description,
          species_target: linked.species_target
            ?? metadata.species
            ?? product.species_target,
        }

        return {
          ...linked,
          id: linked.id || product.id,
          code: linked.code || catalogServiceCode(product.id),
          name: String(product.name || linked.name || '').trim(),
          category: String(product.category || linked.category || '').trim(),
          description: String(product.description || linked.description || '').trim(),
          group_type: groupType,
          default_price: Number(product.price ?? linked.default_price ?? 0),
          default_duration_min: catalogAppointmentDuration({
            name: mergedForRules.name,
            default_duration_min: linked.default_duration_min,
            duration_min: metadata.duration_min ?? metadata.service_duration_min,
          }),
          min_weight_kg: optionalWeight(
            linked.min_weight_kg
            ?? metadata.min_weight_kg
            ?? metadata.minWeightKg,
          ),
          max_weight_kg: optionalWeight(
            linked.max_weight_kg
            ?? metadata.max_weight_kg
            ?? metadata.maxWeightKg,
          ),
          species_target: groupType === 'banho_tosa'
            ? normalizeSpeciesTarget(mergedForRules.species_target, mergedForRules)
            : null,
          commission_type: linked.commission_type || 'percentage',
          commission_rate: linked.commission_rate === null || linked.commission_rate === undefined
            ? defaultServiceCommissionRate(mergedForRules)
            : Number(linked.commission_rate),
          active: product.active !== false && linked.active !== false,
          sort_order: Number(linked.sort_order ?? 500),
          icon: linked.icon || (
            groupType === 'veterinaria'
              ? 'stethoscope'
              : groupType === 'banho_tosa'
                ? 'droplets'
                : groupType === 'motoboy' ? 'bike' : 'paw'
          ),
          source_product_id: product.id,
          service_source: 'product',
        }
      })

    return normalizeServices([...independentServices, ...productServices])
  }, [activeTenantId, moduleId, principalId, runScoped])
}
