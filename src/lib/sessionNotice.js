import { toast } from 'sonner'

// The server measures inactivity between requests. A long local edit can outlast a session.
// Explain the failed save without navigating, retrying the write or changing stored drafts.
export function warnExpiredSave(method, status, message) {
  if (['GET', 'HEAD'].includes(method) || ![401, 403].includes(status) || !/access token/i.test(message || '')) return
  toast.error('Changes were not saved. Your session has expired.', {
    id: 'lifemap-expired-save',
    description: 'Keep a copy of your edits before you sign in again.',
    duration: 15000,
  })
}
