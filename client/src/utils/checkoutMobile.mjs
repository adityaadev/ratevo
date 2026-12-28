export function normalizeCheckoutMobile(value) {
  if (typeof value !== 'string') return ''
  const phone = value.trim().replace(/[ ()-]/g, '').replace(/^(?:\+?91|0)(?=[6-9]\d{9}$)/, '')
  return /^[6-9]\d{9}$/.test(phone) ? phone : ''
}

export function checkoutPhoneFor(business, user) {
  return normalizeCheckoutMobile(business?.phone || user?.phone || '')
}

export function isCheckoutPhoneError(error) {
  return error?.status === 400 && error?.message === 'Enter a valid Indian mobile number in business settings before payment'
}
