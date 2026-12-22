import { Banknote, CheckCircle2, CreditCard, PawPrint, Smartphone, Wallet } from 'lucide-react'
import { fmtCurrency } from '../../../lib/supabase'
import { appointmentServiceNames } from '../lib/appointmentPackageUi'

function splitTotal(splits = []) {
  return splits.reduce((sum, item) => sum + Math.max(0, Number(item.amount || 0)), 0)
}

const PAYMENT_METHODS = [
  { value: 'dinheiro', label: 'Dinheiro', icon: Banknote },
  { value: 'debito', label: 'Debito', icon: CreditCard },
  { value: 'credito', label: 'Credito', icon: CreditCard },
  { value: 'pix', label: 'Pix', icon: Smartphone },
]

const PAYMENT_LABELS = Object.fromEntries([
  ...PAYMENT_METHODS.map((item) => [item.value, item.label]),
  ['multiplo', 'Pagamento dividido'],
  ['pacote', 'Sem cobranca - pacote'],
])

export function mapAppointment(row = {}) {
  const client = row.clients || {}
  const details = client.details || {}
  const pet = row.pets || {}
  return {
    ...row,
    client: {
      id: client.id || row.client_id,
      owner_name: pet.owner_name || client.name || 'Cliente',
      phone: pet.phone || client.phone || '',
      pet_name: pet.pet_name || details.pet_name || 'Pet',
      breed: pet.breed || pet.species || details.breed || details.species || '',
    },
    clients: undefined,
  }
}


export default function AppointmentFinanceCard({
  appointment,
  sale,
  totals,
  highlighted,
  checkingOut,
  active,
  paymentMethod,
  splitEnabled,
  splits,
  error,
  onOpen,
  onClose,
  onPaymentMethod,
  onSplitEnabled,
  onSplitChange,
  onCheckout,
}) {
  const names = appointmentServiceNames(appointment)
  const completedAt = sale?.created_at || appointment.updated_at || appointment.scheduled_at
  const zeroTotal = totals.total <= 0.005

  return (
    <article data-yuisync-appointment-checkout={appointment.id} className={`rounded-2xl border p-4 ${highlighted ? 'ring-2 ring-amber-400/60' : ''} ${sale || zeroTotal ? 'border-emerald-500/25 bg-emerald-500/[0.06]' : 'border-[var(--border)] bg-card'}`}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="flex items-center gap-2 text-base font-black text-text">
            <PawPrint size={16} className="text-amber-400" />
            {appointment.client.pet_name}
          </p>
          <p className="mt-1 text-sm font-semibold text-text">Tutor: {appointment.client.owner_name}</p>
          <p className="text-xs text-muted">{appointment.client.breed || appointment.client.phone || 'Cadastro sem detalhes adicionais'}</p>
        </div>
        {sale ? (
          <span className="badge badge-green">Lancado no caixa</span>
        ) : zeroTotal ? (
          <span className="badge badge-blue">Coberto pelo pacote</span>
        ) : (
          <span className="badge badge-amber">Aguardando pagamento</span>
        )}
      </div>

      <div className="mt-4 rounded-xl border border-[var(--border2)] bg-white/[0.03] p-3">
        <p className="text-[10px] font-black uppercase tracking-widest text-muted">Servicos realizados</p>
        <div className="mt-2 space-y-1">
          {names.map((name) => <p key={name} className="text-sm font-semibold text-text">{name}</p>)}
        </div>
        {appointment.notes && (
          <div className="mt-3 border-t border-[var(--border2)] pt-3">
            <p className="text-[10px] font-black uppercase tracking-widest text-muted">Instrucoes para o profissional</p>
            <p className="mt-1 whitespace-pre-wrap text-xs text-text">{appointment.notes}</p>
          </div>
        )}
      </div>

      <div className="mt-4 grid grid-cols-3 gap-2 text-sm">
        <div className="rounded-xl bg-white/[0.04] p-3">
          <p className="text-[10px] font-bold uppercase tracking-wider text-muted">Catalogo</p>
          <p className="mt-1 font-bold text-text">{fmtCurrency(totals.catalogTotal)}</p>
        </div>
        <div className="rounded-xl bg-white/[0.04] p-3">
          <p className="text-[10px] font-bold uppercase tracking-wider text-muted">Pacote/desconto</p>
          <p className="mt-1 font-bold text-sky-400">-{fmtCurrency(totals.discount)}</p>
        </div>
        <div className="rounded-xl bg-emerald-500/10 p-3">
          <p className="text-[10px] font-bold uppercase tracking-wider text-muted">A receber</p>
          <p className="mt-1 font-black text-emerald-400">{fmtCurrency(totals.total)}</p>
        </div>
      </div>

      {sale ? (
        <div className="mt-4 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-emerald-500/20 bg-emerald-500/10 px-4 py-3 text-sm">
          <div>
            <p className="font-bold text-emerald-300">Pagamento conferido</p>
            <p className="text-xs text-muted">{PAYMENT_LABELS[sale.payment_method] || sale.payment_method || 'Nao informado'} · {new Date(completedAt).toLocaleString('pt-BR')}</p>
          </div>
          <strong className="text-emerald-300">Venda #{String(sale.id || '').slice(0, 8)}</strong>
        </div>
      ) : zeroTotal ? (
        <div className="mt-4 rounded-xl border border-emerald-500/25 bg-emerald-500/10 px-4 py-3 text-sm">
          <p className="flex items-center gap-2 font-bold text-emerald-300"><CheckCircle2 size={15} /> Beneficio consumido pelo pacote</p>
          <p className="mt-1 text-xs text-muted">Nenhuma cobranca adicional e nenhuma nova receita. O valor ja entrou no caixa na ativacao do pacote.</p>
        </div>
      ) : active ? (
        <div className="mt-4 space-y-4 rounded-2xl border border-amber-500/25 bg-amber-500/[0.06] p-4">
          <div>
            <p className="text-[10px] font-black uppercase tracking-widest text-muted">Forma de pagamento</p>
            <div className="mt-2 grid grid-cols-2 gap-2 md:grid-cols-4">
              {PAYMENT_METHODS.map((method) => {
                const Icon = method.icon
                const selected = !splitEnabled && paymentMethod === method.value
                return (
                  <button
                    key={method.value}
                    type="button"
                    onClick={() => onPaymentMethod(method.value)}
                    className={`rounded-xl border px-3 py-3 text-left text-xs font-bold transition-colors ${selected ? 'border-emerald-400/50 bg-emerald-500/15 text-emerald-300' : 'border-[var(--border2)] bg-white/[0.03] text-muted hover:text-text'}`}
                  >
                    <Icon size={15} className="mb-2" />
                    {method.label}
                  </button>
                )
              })}
            </div>
          </div>

          <label className="flex items-center gap-2 text-xs font-bold text-text">
            <input
              type="checkbox"
              checked={splitEnabled}
              onChange={(event) => onSplitEnabled(event.target.checked)}
            />
            Dividir pagamento em duas formas
          </label>

          {splitEnabled && (
            <div className="grid gap-3 md:grid-cols-2">
              {splits.map((split, index) => (
                <div key={index} className="grid grid-cols-[1fr_120px] gap-2">
                  <select
                    className="inp"
                    value={split.method}
                    onChange={(event) => onSplitChange(index, 'method', event.target.value)}
                  >
                    {PAYMENT_METHODS.map((method) => <option key={method.value} value={method.value}>{method.label}</option>)}
                  </select>
                  <input
                    aria-label={`Valor da forma ${index + 1}`}
                    className="inp"
                    type="number"
                    min="0"
                    step="0.01"
                    value={split.amount}
                    onChange={(event) => onSplitChange(index, 'amount', event.target.value)}
                    placeholder="0,00"
                  />
                </div>
              ))}
              <p className="text-xs text-muted md:col-span-2">
                Informado: {fmtCurrency(splitTotal(splits))} · Necessario: {fmtCurrency(totals.total)}
              </p>
            </div>
          )}

          {error && <p className="text-sm text-red-400">{error}</p>}

          <div className="flex flex-wrap gap-2">
            <button type="button" onClick={onClose} className="btn btn-secondary flex-1 justify-center">Cancelar</button>
            <button type="button" disabled={checkingOut} onClick={onCheckout} className="btn btn-primary flex-1 justify-center">
              <CheckCircle2 size={15} /> {checkingOut ? 'Lancando...' : 'Confirmar pagamento'}
            </button>
          </div>
        </div>
      ) : (
        <button type="button" onClick={onOpen} className="btn btn-primary mt-4 w-full justify-center">
          <Wallet size={15} /> Conferir pagamento e lancar no caixa
        </button>
      )}
    </article>
  )
}
