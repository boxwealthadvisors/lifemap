import { useLayoutEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { tabSession } from '../lib/tabSession'
import ApiService from '../services/api'

// Conceal the entire application, including open dialogs. Keep unsaved edits in memory.
// A client may unlock only by proving the same account to the server again. Staff must
// reopen a fresh authorized view because their adviser assignments may have changed.
export default function TabPrivacy({ user, admin }) {
  const [notice, setNotice] = useState('')
  const check = () => {
    document.documentElement.toggleAttribute('data-plan-locked', !tabSession.current())
  }
  useLayoutEffect(() => {
    const hideCached = event => {
      if (event.persisted) document.documentElement.setAttribute('data-plan-locked', '')
    }
    check()
    window.addEventListener('storage', check)
    window.addEventListener('pageshow', check)
    window.addEventListener('focus', check)
    document.addEventListener('visibilitychange', check)
    window.addEventListener('pagehide', hideCached)
    return () => {
      window.removeEventListener('storage', check)
      window.removeEventListener('pageshow', check)
      window.removeEventListener('focus', check)
      document.removeEventListener('visibilitychange', check)
      window.removeEventListener('pagehide', hideCached)
    }
  }, [])

  async function resume() {
    try {
      const ok = await tabSession.resumeClient(user?.id, async token => {
        const res = await fetch(ApiService.baseURL + '/profile', {
          headers: { Authorization: 'Bearer ' + token }, redirect: 'error',
          cache: 'no-store', credentials: 'omit', signal: AbortSignal.timeout(10000),
        })
        return res.ok ? (await res.json()).user?.id : null
      })
      if (ok) {
        setNotice('')
        check()
        return
      }
    } catch { /* Keep the prior view hidden on any verification problem. */ }
    setNotice('Unable to reopen this tab. Sign in to the original account in a separate tab and try again.')
  }

  return createPortal(
    <main id="lifemap-session-cover" role="alert">
      <h1>This tab is locked</h1>
      <p>The sign-in changed in another tab. Your previous view is hidden.</p>
      {user?.id && !admin && <>
        <p>To recover edits, sign in to the same account in a separate tab, then return here.</p>
        <button type="button" onClick={resume}>Verify and reopen this tab</button>
      </>}
      {!user && !admin && <p>This guest view will reopen when the other account signs out.</p>}
      <a href="/" target="_blank" rel="noopener noreferrer">Open LifeMap in a new tab</a>
      {notice && <p role="status">{notice}</p>}
    </main>, document.body
  )
}
