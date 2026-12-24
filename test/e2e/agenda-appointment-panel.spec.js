import { expect, test } from '@playwright/test'

async function createAppointment(page) {
  await page.goto('/login')
  await page.getByRole('button', { name: 'Explorar interface local' }).click()
  await page.goto('/petshop/agenda')

  await page.getByRole('button', { name: /^Agendar as 08:00/ }).first().click()
  await expect(page.getByRole('heading', { name: 'Novo Agendamento' })).toBeVisible()
  await page.getByLabel('Buscar cliente ou pet').fill('Martins')
  await page.getByRole('option', { name: /L.via Martins/i }).click()

  const serviceSearch = page.getByLabel('Buscar servico para adicionar')
  await serviceSearch.fill('Banho completo')
  await page.getByRole('option', { name: /Banho completo/i }).click()
  await page.getByRole('button', { name: 'Confirmar reserva' }).click()
  await expect(page.getByRole('heading', { name: 'Novo Agendamento' })).toBeHidden()
}

test('clique no atendimento abre edicao diretamente e preserva filtros ao fechar', async ({ page }) => {
  await createAppointment(page)
  const search = page.getByLabel('Buscar pet ou tutor')
  await search.fill('Martins')
  await page.locator('[data-yuisync-native-agenda-card="true"] .yuisync-card-content').first().click()
  await expect(page.getByRole('heading', { name: 'Editar Agendamento' })).toBeVisible()
  await expect(page.locator('[data-qa="agenda-appointment-panel"]')).toHaveCount(0)
  await page.getByRole('button', { name: 'Fechar agendamento' }).click()
  await expect(page.getByRole('heading', { name: 'Editar Agendamento' })).toHaveCount(0)
  await expect(search).toHaveValue('Martins')
})

test('no mobile o clique tambem abre o formulario de edicao diretamente', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await createAppointment(page)
  await page.locator('[data-yuisync-native-agenda-card="true"] .yuisync-card-content').first().click()
  await expect(page.getByRole('heading', { name: 'Editar Agendamento' })).toBeVisible()
  await expect(page.locator('[data-qa="agenda-appointment-panel"]')).toHaveCount(0)
  await page.getByRole('button', { name: 'Fechar agendamento' }).click()
})

test('abrir nova ficha não busca o diretório; digitar retorna um cliente pela API', async ({ page, baseURL }) => {
  test.skip(!/^http:\/\/127\.0\.0\.1:|^http:\/\/localhost:/.test(baseURL || ''), 'Somente a interface local com API simulada.')
  // A demonstração local normalmente lê clientes do localStorage, sem rede.
  // Para validar o orçamento real de GETs neste navegador, desvie somente a
  // leitura da coleção de clientes para a API simulada; as outras operações
  // continuam no modo de demonstração. Nenhuma credencial ou banco remoto.
  let interceptedModule = false
  await page.route('**/src/modules/petshop/lib/clientCommands.js*', async (route) => {
    const response = await route.fetch()
    const source = await response.text()
    const marker = 'if (isVisualPreviewSession()) {'
    expect(source).toContain(marker)
    interceptedModule = true
    await route.fulfill({ response, body: source.replace(marker,
      'if (isVisualPreviewSession() && !(method === "GET" && path.startsWith("?"))) {') })
  })
  const requests = []
  await page.route('**/api/petshop/clients?**', async (route) => {
    requests.push(route.request().method())
    await route.fulfill({ json: { clients: [
      { id: 'qa-pet', tutor_group_id: 'qa-tutor', owner_name: 'Rita Pesquisa', pet_name: 'Luna', species: 'dog', weight_kg: 8 },
    ] } })
  })
  await page.goto('/login')
  await page.getByRole('button', { name: 'Explorar interface local' }).click()
  await page.goto('/petshop/agenda')
  await page.getByRole('button', { name: /^Agendar as 08:00/ }).first().click()
  await expect(page.getByRole('heading', { name: 'Novo Agendamento' })).toBeVisible()
  const picker = page.getByRole('listbox', { name: 'Resultados de clientes' })
  await expect(picker.getByRole('option')).toHaveCount(0)
  expect(interceptedModule).toBe(true)
  expect(requests).toEqual([])
  await page.getByLabel('Buscar cliente ou pet').fill('Rita')
  await expect(picker.getByRole('option', { name: /Rita Pesquisa.*Luna/ })).toBeVisible()
  expect(requests).toEqual(['GET'])
})
