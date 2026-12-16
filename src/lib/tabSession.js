// A different tab can replace localStorage credentials while an old plan is open.
// Capture a tab's session once. Never borrow a newer account's token for a queued save.
export function createTabSession(storage) {
  const read = () => ({ client: storage.getItem('authToken'), staff: storage.getItem('adminToken') })
  const same = (a, b) => a.client === b.client && a.staff === b.staff
  let bound = read()
  let scope = 0
  let generation = 0
  function current() {
    try { return same(bound, read()) } catch { return false }
  }
  function assert(expected = generation) {
    if (!current() || generation !== expected) throw new Error('Session changed. Reopen your plan before saving.')
  }
  return {
    current, assert,
    get scope() { return scope },
    snapshot() {
      assert()
      return { ...bound, generation }
    },
    // Only local sign-in and sign-out paths can replace the owner of this view.
    bind(client = null, staff = null) {
      bound = { client, staff }
      scope++
      generation++
    },
    async resumeClient(id, confirmIdentity) {
      const candidate = read()
      const previous = generation
      if (!id || !bound.client || bound.staff || !candidate.client || candidate.staff) return false
      const verified = await confirmIdentity(candidate.client)
      if (!verified || String(verified) !== String(id) || generation !== previous || !same(candidate, read())) return false
      bound = candidate
      generation++
      return true
    },
  }
}

export const tabSession = typeof window === 'undefined' ? null : createTabSession(window.localStorage)
