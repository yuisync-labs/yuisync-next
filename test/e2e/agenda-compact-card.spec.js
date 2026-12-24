import { expect, test } from '@playwright/test'

const fixtures = [
  { id: 'a', minute: 0, minutes: 30, pet: 'Mel Flor de Laranjeira', tutor: 'Ana Valentina Ferreira Lopes' },
  { id: 'b', minute: 0, minutes: 40, pet: 'Mel Flor de Laranjeira', tutor: 'Beatriz Albuquerque Campos' },
  { id: 'c', minute: 0, minutes: 50, pet: 'DinossaurinhoSemEspacos', tutor: 'Camila da Conceição' },
  { id: 'd', minute: 60, minutes: 30, pet: 'Nina', tutor: 'Dora Dias' },
]
const el = (page, id) => page.locator(`[data-yuisync-native-appointment-id="qa-short-${id}"]`)

async function openSyntheticDay(page, baseURL) {
  const origin = new URL(baseURL)
  expect(['127.0.0.1', 'localhost']).toContain(origin.hostname)
  await page.route('**/*', route => new URL(route.request().url()).origin === origin.origin
    ? route.continue() : route.abort())
  await page.goto('/login')
  await page.getByRole('button', { name: 'Explorar interface local' }).click()
  await page.goto('/petshop/agenda')
  await page.evaluate(async rows => {
    const { runVisualPreviewQuery: query } = await import('/src/lib/visualPreviewData.js')
    const sample = query({ table: 'clients' }).data[0]
    for (const row of rows) {
      const customer = 'qa-client-' + row.id
      const code = row.id === 'b' ? 'tosa-maquina-demo' : 'banho-completo-demo'
      const name = row.id === 'b' ? 'Tosa à máquina' : row.id === 'a' ? 'Banho completo para porte pequeno (todos os tipos de pelagem)' : 'Banho completo'
      const time = new Date()
      time.setHours(8, row.minute, 0, 0)
      query({ table: 'clients', action: 'insert', payload: { ...sample, id: customer,
        name: row.tutor, details: { ...sample.details, pet_name: row.pet } } })
      query({ table: 'appointments', action: 'insert', payload: {
        id: 'qa-short-' + row.id, responsible_staff_key:'esteticista-1', responsible_staff_name:'Esteticista 1', tenant_id: sample.tenant_id, module_id: sample.module_id,
        pet_id: customer, client_id: customer, service_type: code, service_group: 'banho_tosa',
        service_items: [{ code, name, unit_price: 70, duration_min: row.minutes, ...(row.id === 'a' ? { benefit_status: 'reserved', benefit_used: true } : {}) }],
        ...(row.id === 'a' ? { transport_mode: 'buscar_e_levar' } : {}),
        scheduled_at: time.toISOString(), duration_min: row.minutes, price: 70, status: 'agendado', source: 'manual',
      } })
    }
  }, fixtures)
  await page.reload()
  for (const row of fixtures) await expect(el(page, row.id)).toHaveClass(/yuisync-resolved-card/)
  await page.evaluate(() => document.fonts.ready.then(() => true))
}

function intersect(a, b) {
  return Math.min(a.right, b.right) - Math.max(a.left, b.left) > 1 &&
    Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 1
}

for (const device of [
  { name: 'desktop', width: 1366, height: 768, zoom: 1 },
  { name: 'desktop texto ampliado', width: 1366, height: 768, zoom: 1.25 },
  { name: 'estreito com toque', width: 390, height: 844, zoom: 1, hasTouch: true },
]) {
  test.describe(device.name, () => {
    test.use({ viewport: { width: device.width, height: device.height }, hasTouch: Boolean(device.hasTouch) })
    test('mantém as linhas de identidade dentro do tempo real, inclusive com sobreposição', async ({ page, baseURL }, info) => {
      await openSyntheticDay(page, baseURL)
      if (device.zoom !== 1) await page.evaluate(value => { document.documentElement.style.zoom = String(value) }, device.zoom)
      const frames = {}
      for (const row of fixtures) {
        const card = el(page, row.id)
        await card.scrollIntoViewIfNeeded()
        await expect(card.locator('.yuisync-card-pet')).toHaveText(row.pet)
        await expect(card.locator('.yuisync-card-tutor')).toContainText(row.tutor)
        const geometry = await card.evaluate(element => {
          const wrapper = element.closest('[data-agenda-placement]')
          const frame = wrapper.getBoundingClientRect().toJSON()
          const column = wrapper.parentElement.getBoundingClientRect()
          const laneFrame = { top: frame.top - column.top, bottom: frame.bottom - column.top,
            left: frame.left - column.left, right: frame.right - column.left }
          const zoom = frame.height / parseFloat(getComputedStyle(wrapper).height)
          const line = selector => {
            const node = element.querySelector(selector)
            const box = node.getBoundingClientRect().toJSON()
            const style = getComputedStyle(node)
            let top = frame.top, bottom = frame.bottom
            for (let ancestor = node.parentElement; ancestor && ancestor !== wrapper; ancestor = ancestor.parentElement) {
              const ancestorStyle = getComputedStyle(ancestor)
              // display:contents has no box; its computed overflow does not clip children.
              // A zero rectangle here would falsely clip both names at page coordinate 0.
              if (ancestorStyle.display === 'contents') continue
              if (/hidden|clip|auto|scroll/.test(ancestorStyle.overflowY)) {
                const clipping = ancestor.getBoundingClientRect()
                top = Math.max(top, clipping.top)
                bottom = Math.min(bottom, clipping.bottom)
              }
            }
            const lineHeight = Number.parseFloat(style.lineHeight) || 1.2 * Number.parseFloat(style.fontSize)
            return { ...box, lineHeight: lineHeight * zoom, topLimit: top, bottomLimit: bottom }
          }
          const button = [...element.querySelectorAll('button')].find(node =>
            /opções do agendamento/i.test(node.getAttribute('aria-label') || node.textContent || '') && node.getBoundingClientRect().width > 0)
          return { outer: laneFrame, cssHeight: parseFloat(getComputedStyle(wrapper).height),
            pet: line('.yuisync-card-pet'), tutor: line('.yuisync-card-tutor'),
            action: button?.getBoundingClientRect().toJSON() || null }
        })
        frames[row.id] = geometry.outer
        expect(geometry.cssHeight).toBeCloseTo(row.minutes * 2.4 - 4, 1)
        for (const name of ['pet', 'tutor']) {
          const line = geometry[name]
          expect(line.width, `${row.id}/${name}: legible horizontal space`).toBeGreaterThan(10)
          expect(line.height + 1, `${row.id}/${name}: no half line`).toBeGreaterThanOrEqual(line.lineHeight)
          expect(line.top + 1, `${row.id}/${name}: no clipping above`).toBeGreaterThanOrEqual(line.topLimit)
          expect(line.bottom - 1, `${row.id}/${name}: no clipping below`).toBeLessThanOrEqual(line.bottomLimit)
          if (geometry.action) expect(intersect(line, geometry.action), `${row.id}/${name}: action collision`).toBe(false)
        }
        expect(geometry.pet.bottom - 1).toBeLessThanOrEqual(geometry.tutor.top)
      }
      for (const [a,b] of [['a','b'],['a','c'],['b','c']]) expect(intersect(frames[a], frames[b])).toBe(false)
      const card = el(page, 'a')
      await card.scrollIntoViewIfNeeded()
      await info.attach('compact-card', { body: await card.screenshot(), contentType: 'image/png' })
      const button = card.getByRole('button', { name: /opções do agendamento/i })
      if (!await button.isVisible()) {
        // A wide card keeps its direct toolbar instead of duplicating actions.
        for (const label of ['Concluir agendamento', 'Imprimir agendamento', 'Cancelar agendamento']) {
          await expect(card.getByRole('button', { name: label, exact: true })).toBeVisible()
        }
        await page.setViewportSize({ width: 390, height: 844 })
        await card.scrollIntoViewIfNeeded()
      }
      await expect(button).toBeVisible()
      if (device.hasTouch) await button.tap()
      else { await button.focus(); await page.keyboard.press('Enter') }
      const details = page.getByRole('dialog', { name: /detalhes do agendamento/i })
      await expect(details).toBeVisible()
      await expect(details).toContainText(fixtures[0].pet)
      await expect(details).toContainText(fixtures[0].tutor)
      await expect(details).not.toContainText(fixtures[1].tutor)
      for (const label of ['Concluir agendamento', 'Imprimir agendamento', 'Cancelar agendamento']) {
        await expect(details.getByRole('button', { name: label, exact: true })).toBeEnabled()
      }
      await page.keyboard.press('Escape')
      await expect(details).toBeHidden()
      await expect(button).toBeFocused()
      // Secondary actions must not convert a mere details lookup into a status mutation.
      expect(await page.evaluate(() => JSON.parse(localStorage.getItem('@yuisync_visual_preview_data_v1')).appointments.filter(a => a.id.startsWith('qa-short-')).map(a => a.status)))
        .toEqual(['agendado', 'agendado', 'agendado', 'agendado'])
    })
  })
}

test('conclusão pelo menu compacto exige a etapa da máquina e o OK antes do pagamento', async ({ page, baseURL }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await openSyntheticDay(page, baseURL)
  const card = el(page, 'b')
  await expect(card).toHaveAttribute('data-yuisync-requires-machine-number', 'true')
  const open = card.getByRole('button', { name: /opções do agendamento/i })
  const details = page.getByRole('dialog', { name: /detalhes do agendamento/i })
  const machine = page.getByRole('heading', { name: 'Concluir tosa' })
  const checkout = page.getByRole('dialog', { name: 'Pagamento do atendimento' })
  async function start() {
    await open.click()
    await details.getByRole('button', { name: 'Concluir agendamento', exact: true }).click()
    await expect(machine).toBeVisible()
    await expect(checkout).toBeHidden()
  }
  await start()
  await page.getByRole('button', { name: 'Cancelar', exact: true }).click()
  await expect(machine).toBeHidden()
  await expect(checkout).toBeHidden()
  await start()
  await page.getByRole('button', { name: '7', exact: true }).click()
  page.once('dialog', d => d.accept())
  await page.getByRole('button', { name: 'Concluir atendimento', exact: true }).click()
  await expect(checkout).toBeVisible()
  await expect(checkout.getByRole('button', { name: 'Confirmar pagamento' })).toBeEnabled()
  await expect(page).toHaveURL(/\/petshop\/agenda/)
})

test('detalhes de pacote: retrato, desktop, paisagem e temas sem recorte ou perda de controles', async ({ page, baseURL }, info) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await openSyntheticDay(page, baseURL)
  const trigger = el(page, 'a').getByRole('button', { name: /opções do agendamento/i })
  await trigger.click()
  const sheet = page.getByRole('dialog', { name: 'Detalhes do agendamento' })
  await expect(sheet).toBeVisible()
  const value = sheet.locator('[data-billing-source="subscription"]')
  await expect(value).toContainText('PACOTE')
  for (const [width, height, dark] of [[390, 844, false], [1366, 768, false], [1366, 768, true], [320, 568, true], [640, 320, true]]) {
    await page.setViewportSize({ width, height })
    await page.evaluate(on => document.body.classList.toggle('yuisync-dark', on), dark)
    const geometry = await sheet.evaluate(node => {
      const v = node.querySelector('[data-billing-source]'), st = getComputedStyle(node)
      return { bounds: node.getBoundingClientRect().toJSON(), width: node.clientWidth, scroll: node.scrollWidth,
        fee: parseFloat(getComputedStyle(v).fontSize), bg: st.backgroundColor, fg: st.color,
        actions: [...node.querySelectorAll('button')].map(b => b.getBoundingClientRect().toJSON()),
        backdrop: getComputedStyle(node.parentElement).backdropFilter }
    })
    expect(geometry.bounds.left).toBeGreaterThanOrEqual(0)
    expect(geometry.bounds.right).toBeLessThanOrEqual(width)
    expect(geometry.bounds.bottom).toBeLessThanOrEqual(height)
    expect(geometry.scroll).toBeLessThanOrEqual(geometry.width + 1)
    expect(geometry.fee).toBeGreaterThanOrEqual(14)
    const luminance = rgb => rgb.match(/[0-9.]+/g).slice(0, 3).reduce((sum, n, i) => {
      const channel = Number(n) / 255
      return sum + [0.2126, 0.7152, 0.0722][i] * (channel <= .04045 ? channel / 12.92 : ((channel + .055) / 1.055) ** 2.4)
    }, 0)
    const [lo, hi] = [geometry.bg, geometry.fg].map(luminance).sort((a, b) => a-b)
    expect((hi + .05) / (lo + .05)).toBeGreaterThanOrEqual(4.5)
    expect(luminance(geometry.bg) < .3).toBe(dark)
    expect(geometry.backdrop).toBe('none')
    for (const b of geometry.actions) expect(b.height).toBeGreaterThanOrEqual(44)
    if (height > 400) {
      const name = 'detalhes-' + width + (dark ? '-escuro' : '-claro')
      const path = info.outputPath(name + '.png')
      await sheet.screenshot({ path })
      await info.attach(name, { path, contentType: 'image/png' })
    }
  }
  await sheet.getByRole('button', { name: 'Imprimir agendamento' }).scrollIntoViewIfNeeded()
  await expect(sheet.getByRole('button', { name: 'Imprimir agendamento' })).toBeInViewport()
  await page.keyboard.press('Escape')
  await expect(sheet).toBeHidden()
})

for (const via of ['card', 'edição']) {
  test(`pacote coberto concluído via ${via}: fecha e notifica, sem abrir ficha, impressão ou cobrança`, async ({ page, baseURL }) => {
    await page.setViewportSize({ width: 390, height: 844 })
    await openSyntheticDay(page, baseURL)
    await page.evaluate(async () => {
      const { runVisualPreviewQuery: query } = await import('/src/lib/visualPreviewData.js')
      query({ table: 'appointments', action: 'update', filters: [{ op: 'eq', column: 'id', value: 'qa-short-a' }],
        payload: { transport_mode: 'cliente_leva' } })
    })
    await page.reload()
    const card = el(page, 'a')
    await expect(card).toHaveClass(/yuisync-resolved-card/)
    await page.evaluate(() => {
      window.attemptedPrints = 0
      window.open = () => { window.attemptedPrints++; return null }
      window.print = () => { window.attemptedPrints++ }
    })
    page.once('dialog', dialog => dialog.accept())
    if (via === 'card') {
      await card.getByRole('button', { name: /opções do agendamento/i }).click()
      await page.getByRole('dialog', { name: /detalhes do agendamento/i })
        .getByRole('button', { name: 'Concluir agendamento', exact: true }).click()
    } else {
      await card.locator('.yuisync-card-content').click()
      await page.getByLabel('Status do agendamento').selectOption('concluido')
      await page.getByRole('button', { name: 'Salvar alteracoes' }).click()
    }
    await expect(page.getByText('Atendimento coberto pelo pacote. Nenhuma nova venda foi criada.', { exact: true })).toBeVisible()
    await expect(page.getByRole('dialog', { name: /detalhes do agendamento|pagamento do atendimento/i })).toHaveCount(0)
    await expect(page.getByRole('heading', { name: 'Editar Agendamento' })).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'Imprimir ficha', exact: true })).toHaveCount(0)
    expect(await page.evaluate(() => window.attemptedPrints)).toBe(0)
    const recorded = await page.evaluate(() => JSON.parse(localStorage.getItem('@yuisync_visual_preview_data_v1')).appointments.filter(a => a.id === 'qa-short-a'))
    expect(recorded).toHaveLength(1)
    expect(recorded[0].status).toBe('concluido')
    await page.getByRole('button', { name: 'Imprimir ficha do historico' }).first().click()
    await expect(page.getByRole('button', { name: 'Imprimir ficha', exact: true })).toBeVisible()
    await page.getByRole('button', { name: 'Imprimir ficha', exact: true }).click()
    expect(await page.evaluate(() => window.attemptedPrints)).toBe(1)
  })
}
