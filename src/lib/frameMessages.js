// Only the active, same-origin calculator is allowed to control the shell.
const routes = new Set([
  '/', '/assets', '/work-assets', '/goals', '/expenses', '/loans', '/insurance',
  '/profile', '/growth-assumptions', '/privacy-data', '/privacy', '/terms',
])

export function planMessage(event, frame, page) {
  if (!frame?.contentWindow || event.source !== frame.contentWindow ||
      event.origin !== window.location.origin) return null
  const data = event.data
  if (!data || data.source !== 'lifemap-mockup' || data.page !== page) return null
  if (data.type === 'navigate' && !routes.has(data.payload?.path)) return null
  return data
}
