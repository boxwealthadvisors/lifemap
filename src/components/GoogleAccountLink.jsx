import React, { useEffect, useState } from 'react'
import { toast } from 'sonner'
import ApiService from '../services/api'
import GoogleSignInButton from './GoogleSignInButton'
import { PRIVACY_NOTICE_VERSION_FALLBACK } from '../lib/password'

export default function GoogleAccountLink({ canUseAccount, email }) {
  const [status, setStatus] = useState(null)
  const [otp, setOtp] = useState('')
  const [password, setPassword] = useState('')
  const [consent, setConsent] = useState(false)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (!canUseAccount) return undefined
    let live = true
    ApiService.googleStatus().then((value) => { if (live) setStatus(value) }).catch(() => { if (live) setStatus({ enabled: false, linked: false }) })
    return () => { live = false }
  }, [canUseAccount])

  const load = () => {
    if (!canUseAccount) return
    ApiService.googleStatus().then(setStatus).catch(() => setStatus({ enabled: false, linked: false }))
  }

  if (!canUseAccount) return <p className="muted">Sign in to connect Google.</p>
  if (!status) return <p className="muted">Checking Google sign-in…</p>
  if (!status.enabled && !status.linked) return <p className="muted">Google sign-in is not enabled on this LifeMap service yet. Use email and password.</p>

  const sendCode = async () => {
    try {
      setBusy(true)
      await ApiService.requestOtp({ email, purpose: 'sensitive' })
    } catch (error) {
      toast.error(error.message || 'Could not send a code')
    } finally {
      setBusy(false)
    }
  }

  const unlink = async () => {
    try {
      setBusy(true)
      const result = await ApiService.googleUnlink({ otp, password })
      toast.success(result.message || 'Google sign-in disconnected')
      setOtp('')
      setPassword('')
      if (result.reauthRequired) {
        window.location.assign('/')
        return
      }
      load()
    } catch (error) {
      toast.error(error.message || 'Could not disconnect Google')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="stack" style={{ display: 'grid', gap: 8 }}>
      <p style={{ margin: 0 }}>
        {status.linked
          ? <>Google is connected{status.email ? <> as <b>{status.email}</b></> : null}.</>
          : 'Connect Google after you sign in. LifeMap never attaches Google to an existing account from email alone.'}
      </p>
      {!status.linked && status.enabled ? (
        <>
          <p style={{ margin: 0, fontSize: 13, color: 'var(--muted, #5b6b80)' }}>
            Connecting Google uses Privacy Notice {PRIVACY_NOTICE_VERSION_FALLBACK}. Read the{' '}
            <a href="/privacy" target="_blank" rel="noopener noreferrer">Privacy Notice</a> before you continue.
          </p>
          <label htmlFor="google-link-consent" style={{ display: 'flex', alignItems: 'flex-start', gap: 8, fontSize: 13.5, lineHeight: 1.45, cursor: 'pointer' }}>
            <input
              id="google-link-consent"
              type="checkbox"
              checked={consent}
              onChange={(e) => setConsent(e.target.checked)}
              style={{ marginTop: 3 }}
            />
            <span>
              I have read and agree to the Privacy Notice {PRIVACY_NOTICE_VERSION_FALLBACK} and consent to BOX Wealth
              processing my Google account identifier, name and email as described.
            </span>
          </label>
          <button type="button" className="btn" onClick={sendCode} disabled={busy || !consent}>Email me a security code</button>
          <input className="lm-inp" inputMode="numeric" maxLength={6} placeholder="6-digit code" value={otp} onChange={(e) => setOtp(e.target.value.replace(/\D/g, '').slice(0, 6))} />
          <GoogleSignInButton
            requireConsent
            consentAccepted={consent}
            disabled={busy || otp.length !== 6 || !consent}
            onCredential={async ({ credential, nonce, consentAccepted }) => {
              await ApiService.googleLink({ credential, nonce, otp, consentAccepted: consentAccepted === true })
              toast.success('Google sign-in connected')
              setOtp('')
              setConsent(false)
              load()
            }}
          />
        </>
      ) : null}
      {status.linked ? (
        <>
          <button type="button" className="btn" onClick={sendCode} disabled={busy}>Email me a security code</button>
          <input className="lm-inp" inputMode="numeric" maxLength={6} placeholder="6-digit code" value={otp} onChange={(e) => setOtp(e.target.value.replace(/\D/g, '').slice(0, 6))} />
          <input className="lm-inp" type="password" placeholder="Current password" value={password} onChange={(e) => setPassword(e.target.value)} />
          <button type="button" className="btn" onClick={unlink} disabled={busy || otp.length !== 6 || !password}>Disconnect Google</button>
        </>
      ) : null}
    </div>
  )
}
