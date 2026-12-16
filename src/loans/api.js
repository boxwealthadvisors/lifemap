import { warnExpiredSave } from '../lib/sessionNotice.js'
import { tabSession } from '../lib/tabSession.js'

export function createApi(base, clientId, preview = false) {
  // Only send the role's own token. Discard responses from superseded sessions.
  const scope = tabSession?.scope
  return async function api(path = '', method = 'GET', data) {
    const ticket = preview ? null : tabSession.snapshot()
    const session = clientId ? ticket?.staff : ticket?.client
    if (!preview && (!session || tabSession.scope !== scope))
      throw new Error('Please reopen the plan after signing in.')
    const url = new URL(base + (clientId ? '/admin' : '') + '/loan-workspace' + path, location.origin)
    if (clientId) url.searchParams.set('userId', clientId)
    const headers = session ? { Authorization: 'Bearer ' + session } : {}
    const config = {
      method,
      headers,
      cache: 'no-store',
      credentials: preview ? 'same-origin' : 'omit',
      redirect: 'error',
    }
    if (data?.file instanceof File) {
      headers['Content-Type'] = data.file.type
      const bytes = new TextEncoder().encode(JSON.stringify(data.metadata))
      headers['X-File-Metadata'] = btoa(String.fromCharCode(...bytes))
      config.body = data.file
    } else if (data !== undefined) {
      headers['Content-Type'] = 'application/json'
      config.body = JSON.stringify(data)
    }
    const response = await fetch(url, config)
    if (ticket) tabSession.assert(ticket.generation)
    if (!response.ok) {
      const error = await response.json().catch(() => ({}))
      if (session) warnExpiredSave(method, response.status, error.error)
      throw new Error(error.error || error.message || 'Request failed. Please refresh and try again.')
    }
    const result = response.headers.get('content-type')?.startsWith('image/')
      ? await response.blob() : response.status === 204 ? null : await response.json()
    if (ticket) tabSession.assert(ticket.generation)
    return result
  }
}
