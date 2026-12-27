import { supabase, createPasswordVerificationClient } from '../lib/supabase'

export const displayNameFor = user => {
  const m = user?.user_metadata || {}
  return [m.display_name, m.full_name, m.name].find(value => typeof value === 'string' && value.trim()) || ''
}
export const hasEmailPassword = user => !!user?.email && (
  user.app_metadata?.provider === 'email' ||
  user.app_metadata?.providers?.includes?.('email') ||
  user.identities?.some?.(identity => identity.provider === 'email')
)

export class AccountSettingError extends Error {}
const fail = message => { throw new AccountSettingError(message) }
async function validateOwner(auth, expectedId) {
  if (!expectedId) fail('Please sign in first.')
  const {data,error} = await auth.getUser()
  if (error || data?.user?.id !== expectedId) fail('Your session changed. Please sign in again.')
  return data.user
}

export async function saveDisplayName(expectedId, name, {auth=supabase.auth}={}) {
  const clean = typeof name === 'string' ? name.trim() : ''
  if (!clean || clean.length > 80 || /[\u0000-\u001f\u007f]/.test(clean)) fail('Enter a display name of 1 to 80 characters.')
  await validateOwner(auth, expectedId)
  const {data,error} = await auth.updateUser({data:{display_name:clean}})
  if (error || data?.user?.id !== expectedId || data.user.user_metadata?.display_name !== clean) {
    fail('Your display name could not be saved. Please try again.')
  }
  return data.user
}

export async function changeAccountPassword(expectedId, current, next, {
  auth=supabase.auth, createVerificationClient=createPasswordVerificationClient
}={}) {
  if (typeof current !== 'string' || !current || current.length > 128 ||
      typeof next !== 'string' || next.length < 8 || next.length > 128) {
    fail('Enter your current password and a new password of 8 to 128 characters.')
  }
  if (current === next) fail('Choose a different new password.')
  const original = await validateOwner(auth, expectedId)
  if (!hasEmailPassword(original)) fail('This account does not have an email/password sign-in method.')
  const verifier = createVerificationClient().auth
  try {
    // Non-persistent dedicated client verifies current credential without
    // replacing the main browser session.
    const {data:verified,error:verifyError} = await verifier.signInWithPassword({
      email:original.email,password:current,
    })
    if (verifyError || verified?.user?.id !== expectedId ||
        verified?.session?.user?.id !== expectedId) {
      fail('Current password could not be verified. No password change was requested.')
    }
    const stillOwner = await validateOwner(auth, expectedId)
    if (stillOwner.email !== original.email) fail('Your session changed. Please sign in again.')
    const {data,error} = await verifier.updateUser({password:next,current_password:current})
    if (error || data?.user?.id !== expectedId) {
      fail('Password change could not be confirmed. Check your sign-in before retrying or contact support.')
    }
    return true
  } finally {
    // Revoke only the ephemeral session. Never use global sign-out.
    try { await verifier.signOut({scope:'local'}) } catch { /* non-persistent client has no saved token */ }
  }
}