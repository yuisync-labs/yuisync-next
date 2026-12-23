// A fetch failure cannot tell us whether the Worker committed. Keep only the
// scoped uncertainty marker (never payment details) across a same-tab reopen.
const memoryOnly = new Set()
const keyFor = ({ tenantId, moduleId, appointmentId }) =>
  'yuisync:appointment-payment-pending:' + JSON.stringify([tenantId, moduleId, appointmentId])

export function hasUnverifiedPayment(scope) {
  const key = keyFor(scope)
  try { return memoryOnly.has(key) || sessionStorage.getItem(key) === '1' } catch { return memoryOnly.has(key) }
}

export function markUnverifiedPayment(scope, pending) {
  const key = keyFor(scope)
  if (!pending) memoryOnly.delete(key)
  try {
    if (pending) sessionStorage.setItem(key, '1')
    else sessionStorage.removeItem(key)
  } catch {
    if (pending) memoryOnly.add(key)
  }
}

// These are the checkout route's explicit pre-write responses, not a
// blanket assumption that a 4xx, 5xx, timeout or malformed response is safe.
const preWriteRejections = new Set([
  'INVALID_PAYMENT_METHOD', 'PAYMENT_REQUIRED', 'PAYMENT_TOTAL_MISMATCH',
  'TRANSPORT_FEE_EXCEEDS_CATALOG', 'PAYMENT_NOT_REQUIRED',
  'APPOINTMENT_NOT_COMPLETED', 'APPOINTMENT_NOT_FOUND', 'APPOINTMENT_ID_REQUIRED',
  'SCOPE_MISMATCH', 'INVALID_SCOPE',
])
export const LOCAL_CHECKOUT_SPLIT_INVALID = 'LOCAL_CHECKOUT_SPLIT_INVALID'
export function checkoutRejectedBeforeWrite(error) {
  return error?.code === LOCAL_CHECKOUT_SPLIT_INVALID
    || (error?.status >= 400 && error?.status < 500 && preWriteRejections.has(error.code))
}
