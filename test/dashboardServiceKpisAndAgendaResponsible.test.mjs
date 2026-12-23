import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'

const root = new URL('../', import.meta.url)
const read = (path) => readFile(new URL(path, root), 'utf8')

test('rotas atuais não montam o atualizador legado do dashboard', async () => {
  const source = await read('src/config/modules.jsx')
  assert.doesNotMatch(source, /DashboardServiceKpiEnhancer|DashboardWithServiceKpis/)
  assert.match(source, /dashboard: DashboardPage/)
  assert.match(source, /agenda: AgendaWithClientHistory/)
})

test('cards compactos mantem a linha de responsavel visivel', async () => {
  const source = await read('src/modules/petshop/components/AgendaCardLayoutEnhancer.jsx')

  assert.match(source, /data-yuisync-density='compact'[^}]+yuisync-card-responsible/s)
  assert.match(source, /display: block !important/)
  assert.match(source, /text-overflow: ellipsis !important/)
})
