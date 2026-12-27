// One scheduler invocation, no listener, dotenv, application startup or checkout.
import { supabase } from './config/supabase.js'
import { reconcileTick } from './services/cashfreeReconciliation.js'

try {
  const counts = await reconcileTick(supabase())
  console.log('Cashfree reconciliation', counts)
  if (counts.failed) process.exitCode = 1
} catch {
  console.error('Cashfree reconciliation stopped. Check scope and database availability.')
  process.exitCode = 1
}
