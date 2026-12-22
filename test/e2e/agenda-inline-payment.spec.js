import { expect, test } from '@playwright/test'

test('concluir banho abre o pagamento nativo na Agenda só após OK', async ({ page, baseURL }) => {
  const origin = new URL(baseURL)
  expect(['localhost', '127.0.0.1']).toContain(origin.hostname)
  await page.route('**/*', route => new URL(route.request().url()).origin === origin.origin
    ? route.continue() : route.abort())
  await page.goto('/login')
  await page.getByRole('button', { name: 'Explorar interface local' }).click()
  await page.goto('/petshop/agenda')
  await page.getByRole('button', { name: /^Agendar as 08:00/ }).first().click()
  await page.getByRole('option', { name: /L.via Martins/i }).click()
  await page.getByLabel('Buscar servico para adicionar').fill('Banho completo')
  await page.getByRole('option', { name: /Banho completo/i }).click()
  await page.getByRole('button', { name: 'Confirmar reserva' }).click()
  await expect(page.getByRole('heading', { name: 'Novo Agendamento' })).toBeHidden()

  // The local demo stores service codes but does not price them like the Worker.
  // Supply a billed service snapshot in the synthetic store, never a hosted tenant.
  await page.evaluate(() => {
    const key = '@yuisync_visual_preview_data_v1'
    const fixture = JSON.parse(localStorage.getItem(key))
    const row = fixture.appointments.at(-1)
    row.price = 70
    row.service_items = [{ code: 'banho-completo-demo', name: 'Banho completo', unit_price: 70, duration_min: 60 }]
    localStorage.setItem(key, JSON.stringify(fixture))
  })
  await page.reload()

  const complete = page.getByRole('button', { name: 'Concluir agendamento', exact: true }).first()
  const checkout = page.getByRole('dialog', { name: 'Pagamento do atendimento' })
  page.once('dialog', dialog => dialog.dismiss())
  await complete.click()
  await expect(checkout).toBeHidden()
  await expect(complete).toBeVisible()

  page.once('dialog', dialog => dialog.accept())
  await complete.click()
  await expect(checkout).toBeVisible()
  await expect(checkout.getByRole('button', { name: 'Confirmar pagamento' })).toBeEnabled()
  await expect(page).toHaveURL(/\/petshop\/agenda/)
  await checkout.getByRole('button', { name: 'Fechar', exact: true }).click()
  await expect(checkout).toBeHidden()
  await expect(page).toHaveURL(/\/petshop\/agenda/)
})
