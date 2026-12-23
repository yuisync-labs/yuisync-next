import { fmtCurrency } from '../../../lib/supabase'
import { appointmentCheckoutTotals } from '../pages/appointmentCheckoutFlow'
import { appointmentPackagePresentation } from '../lib/appointmentBillingPresentation'

export function AgendaBillingLabel({ appointment, transportOptions = [] }) {
  const presentation = appointmentPackagePresentation(appointment)
  const amount = appointment?.service_items?.length
    ? appointmentCheckoutTotals(appointment, transportOptions).total
    : presentation.usesPackage ? 0 : appointment?.price

  if (presentation.usesPackage) {
    return (
      <span
        className="yuisync-package-label shrink-0 font-bold text-amber-100"
        data-billing-source="subscription"
        data-benefit-state={presentation.benefitState || ''}
      >
        PACOTE · {fmtCurrency(amount)}
      </span>
    )
  }

  return (
    <span
      className="shrink-0 font-bold text-emerald-400"
      data-billing-source="standalone"
      data-benefit-state={presentation.benefitState || ''}
    >
      {fmtCurrency(amount)}
    </span>
  )
}
