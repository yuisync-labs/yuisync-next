// Native cards keep stable appointment ids; index once per sync, not once per row.
export function indexAgendaCards(root) {
  const byId = new Map()
  for (const card of root.querySelectorAll('[data-yuisync-native-appointment-id]')) {
    const id = card.dataset.yuisyncNativeAppointmentId
    if (!byId.has(id)) byId.set(id, card)
  }
  return byId
}

const managed = '[data-yuisync-resolved-actions], [data-yuisync-print-day], [data-yuisync-modal-total], [data-yuisync-lunch-marker], [data-yuisync-lunch-toggle]'
const modal = '.modal-overlay, .modal-box'
const grid = '.yuisync-agenda-daily-grid, .yuisync-agenda-card-surface'
const elementOf = (node) => node?.nodeType === 1 ? node : node?.parentElement
const changed = (record) => [...record.addedNodes, ...record.removedNodes]

export function agendaMutationScope(record) {
  const target = elementOf(record.target)
  if (target?.closest(managed)) return 'managed'
  if (target?.closest(modal)) return 'modal'
  const nodes = changed(record)
  if (nodes.length && nodes.every(node => elementOf(node)?.matches(managed))) return 'managed'
  if (nodes.length && nodes.every(node => elementOf(node)?.matches(modal))) return 'modal'
  return 'page'
}

export function affectsAgendaLayout(record) {
  if (agendaMutationScope(record) !== 'page') return false
  if (elementOf(record.target)?.closest(grid)) return true
  return changed(record).some(node => node.matches?.(grid) || node.querySelector?.(grid))
}
