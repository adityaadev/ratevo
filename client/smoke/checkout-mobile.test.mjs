import test from 'node:test'
import assert from 'node:assert/strict'
import { normalizeCheckoutMobile, checkoutPhoneFor, isCheckoutPhoneError } from '../src/utils/checkoutMobile.mjs'
test('checkout mobile normalization agrees with server', () => {
  for (const raw of ['9876543210', '+91 98765-43210', '919876543210', '09876543210', '(98765) 43210']) {
    assert.equal(normalizeCheckoutMobile(raw), '9876543210')
  }
  for (const raw of ['', null, '1234567890', '987654321', '98765432101', 'abcd', '9876543210x', 9876543210]) {
    assert.equal(normalizeCheckoutMobile(raw), '')
  }
})
test('only missing or invalid phone blocks checkout; auth phone is fallback', () => {
  assert.equal(checkoutPhoneFor({phone:'9876543210'}, {}), '9876543210')
  assert.equal(checkoutPhoneFor({phone:null}, {phone:'919876543210'}), '9876543210')
  assert.equal(checkoutPhoneFor({phone:'wrong'}, {phone:'9876543210'}), '')
  assert.equal(checkoutPhoneFor({}, {}), '')
})
test('only exact known backend phone rejection activates recovery prompt', () => {
  const message='Enter a valid Indian mobile number in business settings before payment'
  assert.equal(isCheckoutPhoneError({status:400,message}), true)
  assert.equal(isCheckoutPhoneError({status:500,message}), false)
  assert.equal(isCheckoutPhoneError({status:400,message:'Invalid input'}), false)
})
