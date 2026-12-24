export default function AgendaNotice({ text, onDismiss }) {
  if (!text) return null
  return <div aria-live="polite"><button type="button" onClick={onDismiss}
    className="fixed right-5 top-5 z-[100] max-w-sm rounded-xl border border-amber-300/25 bg-surface px-4 py-3 text-left text-sm font-semibold text-text shadow-2xl"
    title="Fechar aviso">{text}</button></div>
}
