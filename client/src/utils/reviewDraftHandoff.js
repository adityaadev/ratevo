// One-use, in-memory handoff: do not persist customer feedback in browser storage.
let pendingDraft = null
export function rememberReviewDraft(value) {
  pendingDraft = { ...value, expiresAt: Date.now() + 120000 }
}
export function takeReviewDraft(businessSlug, sessionId) {
  const candidate = pendingDraft
  pendingDraft = null
  if (!candidate || candidate.expiresAt < Date.now() || candidate.businessSlug !== businessSlug || candidate.sessionId !== sessionId) return null
  return candidate
}
