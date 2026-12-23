import { useEffect, useState } from 'react'
import { ChevronLeft, ChevronRight } from 'lucide-react'
import { Card } from '../../../components/ui'
import { isoDate } from '../pages/agendaOperationalCore'

// Keep the draft out of the page state: entering a year, clearing the field,
// or opening the native calendar must not fetch or redraw the agenda.
export function AgendaDateNavigator({ selectedDate, onSelectDate, isToday }) {
  const selectedKey = isoDate(selectedDate)
  const [draft, setDraft] = useState(selectedKey)
  useEffect(() => setDraft(selectedKey), [selectedKey])

  function open(value) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return
    // Parsing YYYY-MM-DD alone uses UTC and opens the previous day in Brazil.
    const date = new Date(value + 'T12:00:00')
    if (!Number.isFinite(date.getTime()) || isoDate(date) !== value) return
    setDraft(value)
    if (value !== selectedKey) onSelectDate(date)
  }

  function step(days) {
    const day = new Date(selectedDate)
    day.setDate(day.getDate() + days)
    open(isoDate(day))
  }

  return (
    <Card as="form" aria-label="Navegação por data" className="flex flex-wrap items-center gap-1 p-1 yuisync-agenda-date-nav"
      onSubmit={(event) => { event.preventDefault(); open(draft) }}>
      <button type="button" aria-label="Dia anterior" title="Dia anterior"
        className="btn btn-ghost btn-sm btn-icon" onClick={() => step(-1)}><ChevronLeft size={15}/></button>
      <input type="date" aria-label="Pesquisar data na agenda" title="Digite ou escolha a data e confirme em Ir"
        className="inp w-auto min-w-0 max-w-full px-1.5 py-1 text-xs" lang="pt-BR" required
        min="1000-01-01" max="9999-12-31" value={draft} onChange={(event) => setDraft(event.target.value)} />
      <button type="submit" aria-label="Ir para data" title="Ir para data"
        className="btn btn-ghost btn-sm font-bold">Ir</button>
      <button type="button" aria-label="Próximo dia" title="Próximo dia"
        className="btn btn-ghost btn-sm btn-icon" onClick={() => step(1)}><ChevronRight size={15}/></button>
      <button type="button" title="Voltar para hoje" className={'btn btn-ghost btn-sm ' + (isToday ? 'text-[var(--primary)]' : '')}
        onClick={() => open(isoDate(new Date()))}>Hoje</button>
    </Card>
  )
}
