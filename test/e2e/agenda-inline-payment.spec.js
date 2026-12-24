import { expect, test } from '@playwright/test'

for (const service of [
  { label: 'Banho completo', code: 'banho-completo-demo', price: 70, duration: 60, seed: false },
  { label: 'Tosa à máquina', code: 'tosa-maquina-teste', price: 90, duration: 75, seed: true },
]) {
  test(`concluir ${service.label} abre o pagamento nativo na Agenda só após OK`, async ({ page, baseURL }) => {
    const origin = new URL(baseURL)
    expect(['localhost', '127.0.0.1']).toContain(origin.hostname)
    await page.route('**/*', route => new URL(route.request().url()).origin === origin.origin
      ? route.continue() : route.abort())
    await page.goto('/login')
    await page.getByRole('button', { name: 'Explorar interface local' }).click()
    await page.goto('/petshop/agenda')
    if (service.seed) {
      await page.evaluate(async (fixtureService) => {
        const { runVisualPreviewQuery } = await import('/src/lib/visualPreviewData.js')
        const table = 'petshop_services'
        const base = runVisualPreviewQuery({ table, action: 'select' }).data[0]
        runVisualPreviewQuery({ table, action: 'insert', payload: { ...base, id: 'preview-service-tosa',
          code: fixtureService.code, name: fixtureService.label, default_price: fixtureService.price,
          default_duration_min: fixtureService.duration } })
      }, service)
      await page.reload()
    }
    await page.getByRole('button', { name: /^Agendar as 08:00/ }).first().click()
    await page.getByLabel('Buscar cliente ou pet').fill('Martins')
    await page.getByRole('option', { name: /L.via Martins/i }).click()
    await page.getByLabel('Buscar servico para adicionar').fill(service.label)
    await page.getByRole('option', { name: new RegExp(service.label, 'i') }).click()
    await page.getByRole('button', { name: 'Confirmar reserva' }).click()
    await expect(page.getByRole('heading', { name: 'Novo Agendamento' })).toBeHidden()

    // The local demo stores service codes but does not price them like the Worker.
    // Supply a billed service snapshot in the synthetic store, never a hosted tenant.
    await page.evaluate((fixtureService) => {
      const key = '@yuisync_visual_preview_data_v1'
      const fixture = JSON.parse(localStorage.getItem(key))
      const row = fixture.appointments.at(-1)
      row.price = fixtureService.price
      row.service_items = [{ code: fixtureService.code, name: fixtureService.label,
        unit_price: fixtureService.price, duration_min: fixtureService.duration }]
      localStorage.setItem(key, JSON.stringify(fixture))
    }, service)
    await page.reload()

    const complete = page.getByRole('button', { name: 'Concluir agendamento', exact: true }).first()
    const checkout = page.getByRole('dialog', { name: 'Pagamento do atendimento' })
    if (service.seed) {
      const machine = page.getByRole('heading', { name: 'Concluir tosa' })
      await complete.click()
      await expect(machine).toBeVisible()
      await expect(checkout).toBeHidden()
      await page.getByRole('button', { name: 'Cancelar', exact: true }).click()
      await expect(machine).toBeHidden()
      await expect(complete).toBeVisible()
      await complete.click()
      await page.getByRole('button', { name: '7', exact: true }).click()
      page.once('dialog', dialog => dialog.accept())
      await page.getByRole('button', { name: 'Concluir atendimento', exact: true }).click()
    } else {
      page.once('dialog', dialog => dialog.dismiss())
      await complete.click()
      await expect(checkout).toBeHidden()
      await expect(complete).toBeVisible()
      page.once('dialog', dialog => dialog.accept())
      await complete.click()
    }
    await expect(checkout).toBeVisible()
    await expect(checkout.getByRole('button', { name: 'Confirmar pagamento' })).toBeEnabled()
    await expect(page).toHaveURL(/\/petshop\/agenda/)
    await checkout.getByRole('button', { name: 'Fechar', exact: true }).click()
    await expect(checkout).toBeHidden()
    await expect(page).toHaveURL(/\/petshop\/agenda/)
  })
}
