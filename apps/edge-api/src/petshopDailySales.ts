import { authorizeOperation } from './operationAuthorization'

// Same operational access as the PDV's existing sales read. This handler
// authorizes every request itself, including ones with absent scope headers.
const DAY = 86_400_000

function startOfDay(url: URL): number | null {
  const date = url.searchParams.get('date') || ''
  const offset = url.searchParams.get('offset') || ''
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !/^[+-](?:(?:0\d|1[0-3]):[0-5]\d|14:00)$/.test(offset)) return null
  const calendar = Date.parse(date + 'T00:00:00Z')
  if (!Number.isFinite(calendar) || new Date(calendar).toISOString().slice(0, 10) !== date) return null
  return Date.parse(date + 'T00:00:00' + offset)
}

const DAY_SALES = `
  WITH per_sale AS (
    SELECT s.id, s.total_cents, CASE
      WHEN s.source='whatsapp' THEN 'WhatsApp'
      WHEN MAX(CASE WHEN LOWER(p.category) LIKE '%banho%' OR LOWER(p.category) LIKE '%tosa%' OR LOWER(p.category) LIKE '%groom%' THEN 1 ELSE 0 END) = 1 THEN 'Banho/Tosa'
      WHEN MAX(CASE WHEN LOWER(p.category) LIKE '%veterin%' THEN 1 ELSE 0 END) = 1 THEN 'Veterinaria'
      WHEN s.source='pdv' OR s.source IS NULL OR s.source='' THEN 'PDV'
      ELSE UPPER(s.source) END AS label,
      COALESCE(SUM(i.upsell),0) AS upsells
    FROM sales s
    LEFT JOIN sale_items i ON i.tenant_id=s.tenant_id AND i.module_id=s.module_id AND i.sale_id=s.id
    LEFT JOIN catalog_products p ON p.tenant_id=i.tenant_id AND p.module_id=i.module_id AND p.id=i.product_id
    WHERE s.tenant_id=?1 AND s.module_id=?2 AND s.status='completed'
      AND s.created_at_ms>=?3 AND s.created_at_ms<?4
    GROUP BY s.id
  )
  SELECT label, SUM(total_cents) AS cents, COUNT(*) AS count, SUM(upsells) AS upsells
  FROM per_sale GROUP BY label ORDER BY cents DESC, label
`
type Mix = { label: string; cents: number; count: number; upsells: number }
type Bindings = Parameters<typeof authorizeOperation>[1]
export async function petshopDailySales(request: Request, bindings: Bindings, getSession?: Parameters<typeof authorizeOperation>[3]): Promise<Response> {
  const json = (payload: unknown, status: number) => Response.json(payload, { status, headers: { 'cache-control': 'no-store' } })
  if (request.method !== 'GET') return json({ code: 'METHOD_NOT_ALLOWED' }, 405)
  const start = startOfDay(new URL(request.url))
  if (start === null) return json({ code: 'INVALID_SALES_DAY' }, 400)
  const denied = await authorizeOperation(request, bindings, 'operational', getSession)
  if (denied) return denied
  const { results } = await bindings.DB!.prepare(DAY_SALES)
    .bind(request.headers.get('x-tenant-id'), 'petshop', start, start + DAY).all<Mix>()
  const total = results.reduce((acc, r) => ({ cents: acc.cents + r.cents, count: acc.count + r.count, upsells: acc.upsells + r.upsells }), { cents: 0, count: 0, upsells: 0 })
  return json({ data: { revenue: total.cents / 100, count: total.count, upsells: total.upsells,
    salesMix: results.slice(0, 5).map(r => ({ label: r.label, amount: r.cents / 100 })) } }, 200)
}
