import { authorizeOperation } from './operationAuthorization'
import { getBetterAuthSession, type BetterAuthRuntimeBindings } from './auth/betterAuthRuntime'
import { isCatalogServiceProduct } from '../../../shared/catalogServiceProduct.js'

type Bindings = BetterAuthRuntimeBindings & { DB?: D1Database }
type Row = { id: string; name: string; bot_metadata_json?: string; [key: string]: unknown }
const json = (body: unknown, status = 200) => Response.json(body, { status, headers: { 'cache-control': 'private, no-store' } })
const root = '/api/app/petshop/catalog/'

// This is an operational read, exactly like the two legacy products queries.
// Require the normal scoped authorization even when called outside the router.
export async function handlePetshopCatalogRead(request: Request, bindings: Bindings, getSession = getBetterAuthSession) {
  const url = new URL(request.url)
  if (url.pathname !== root+'critical-stock' && url.pathname !== root+'service-products') return null
  if (request.method !== 'GET') return json({ code: 'METHOD_NOT_ALLOWED' }, 405)
  const denied = await authorizeOperation(request, bindings, 'operational', getSession)
  if (denied) return denied
  const tenant = request.headers.get('x-tenant-id')!
  const name = url.searchParams.get('afterName'), id = url.searchParams.get('afterId')
  if ((name === null) !== (id === null) || (name !== null && (!name || [...name].length > 300 || !id || [...id].length > 160))) return json({ code: 'INVALID_CATALOG_CURSOR' }, 400)
  const args = name === null ? [tenant] : [tenant, name, id!]
  const after = name === null ? '' : ' AND (p.name,p.id)>(?,?)'
  const critical = url.pathname === root+'critical-stock'
  const limit = 500
  const select = critical
    ? `SELECT p.id,p.name,p.category,COALESCE(i.on_hand_milliunits,0)/1000.0 AS stock_quantity,
        COALESCE(i.reorder_milliunits,0)/1000.0 AS min_stock FROM catalog_products p
        LEFT JOIN inventory_balances i ON i.tenant_id=p.tenant_id AND i.module_id=p.module_id AND i.product_id=p.id`
    : `SELECT p.id,p.name,p.category,p.description,p.price_cents/100.0 AS price,p.species_target,p.bot_metadata_json
        FROM catalog_products p`
  const criteria = critical ? ' AND COALESCE(i.on_hand_milliunits,0)<=COALESCE(i.reorder_milliunits,0)' : ''
  const sql = select+` WHERE p.tenant_id=? AND p.module_id='petshop' AND p.status='active'`+after+criteria+' ORDER BY p.name,p.id LIMIT ?'
  const { results } = await bindings.DB!.prepare(sql).bind(...args, limit+1).all<Row>()
  const page = results.slice(0, limit)
  // Cursor comes from the unfiltered page: even a page with zero services is
  // followed, so a legacy/zero-price service after page one cannot vanish.
  const last = page.at(-1)
  const products = critical ? page : page.flatMap(({ bot_metadata_json, ...row }) => {
    const product = { ...row, active: true, bot_metadata: JSON.parse(bot_metadata_json || '{}') }
    return isCatalogServiceProduct(product) ? [product] : []
  })
  return json({ products, nextCursor: results.length > limit && last ? { name: last.name, id: last.id } : null })
}
