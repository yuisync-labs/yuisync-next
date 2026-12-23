import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import {
  catalogAppointmentDuration, calculateAppointmentServiceTotals, isLegacyGenericBathSeed,
} from '../src/modules/petshop/lib/appointmentServices.js'
import { layoutAgendaOverlapClusters } from '../src/modules/petshop/lib/appointmentOperational.js'

test('catálogo vence regras legadas; só o banho simples sem duração recebe 50', () => {
  const simple = { code: 'banho-variante', name: 'Banho porte pequeno', duration: 40, default_duration_min: 50 }
  const groom = { code: 'tosa', name: 'Banho e tosa', default_duration_min: 90 }
  assert.equal(calculateAppointmentServiceTotals([simple.code, groom.code], [simple, groom]).duration, 140)
  assert.equal(catalogAppointmentDuration({ name: 'Banho porte grande', category: 'Banho e tosa', weight_kg: 32 }), 50)
  assert.equal(catalogAppointmentDuration({ name: 'Banho', default_duration_min: 55 }), 55)
  for (const name of ['Tosa', 'Banho e Tosa', 'Consulta', 'Hidratação pós-banho']) {
    assert.equal(catalogAppointmentDuration({ name }), 60)
  }
})

test('esconde apenas os dois seeds históricos confirmados, não produtos nem variantes', () => {
  const bath = { code: 'banho', name: 'Banho', default_price: 60, default_duration_min: 60 }
  assert.equal(isLegacyGenericBathSeed(bath), true)
  assert.equal(isLegacyGenericBathSeed({ value: 'banho_e_tosa', label: 'Banho e Tosa', price: 120, duration: 90 }), true)
  for (const change of [{ code: 'banho-2' }, { name: 'Banho Premium' }, { source_product_id: 'sku1' },
    { service_source: 'product' }, { min_weight_kg: 0 }, { species_target: 'cat' },
    { default_price: 70 }, { default_duration_min: 50 }]) {
    assert.equal(isLegacyGenericBathSeed({ ...bath, ...change }), false)
  }
})

test('os limites de 09:00–09:50 só sobrepõem visualmente 09:40, não 09:50', () => {
  const fixture = (start, minutes) => {
    const date = new Date(`2026-12-22T${start}:00-03:00`)
    return { responsible_staff_key: 'same', bounds: { start: date, end: new Date(date.getTime() + minutes * 60000) } }
  }
  const bath = fixture('09:00', catalogAppointmentDuration({ name: 'Banho' }))
  assert.deepEqual(layoutAgendaOverlapClusters([bath, fixture('09:40', 50)]).map(x => x.laneCount), [2, 2])
  assert.deepEqual(layoutAgendaOverlapClusters([bath, fixture('09:50', 50)]).map(x => x.laneCount), [1, 1])
})

test('nenhum enhancer recalcula minutos escrevendo por fora do formulário React', async () => {
  for (const file of ['pages/AgendaResolvedPage.jsx', 'components/DashboardAgendaLabelsEnhancer.jsx']) {
    const src = await readFile(new URL('../src/modules/petshop/' + file, import.meta.url), 'utf8')
    assert.doesNotMatch(src, /resolvePetshopServiceDuration|enhanceAgendaDurationAfterServiceChange/)
  }
})
