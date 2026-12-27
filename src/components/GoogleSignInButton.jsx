import React, { useCallback, useEffect, useRef, useState } from 'react'
import ApiService from '../services/api'
import { nativeGoogle, renderGisButton, requestNativeCredential } from '../lib/googleSignIn'

const NONCE_MS = 9 * 60 * 1000

function GoogleMark() {
  return (
    <svg width="18" height="18" viewBox="0 0 48 48" aria-hidden="true" focusable="false">
      <path fill="#FFC107" d="M43.6 20.5H42V20H24v8h11.3C33.7 32.7 29.3 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.8 1.2 8 3.1l5.7-5.7C34.2 6.1 29.4 4 24 4 12.9 4 4 12.9 4 24s8.9 20 20 20 20-8.9 20-20c0-1.3-.1-2.7-.4-3.5z" />
      <path fill="#FF3D00" d="M6.3 14.7l6.6 4.8C14.7 16 19 12 24 12c3.1 0 5.8 1.2 8 3.1l5.7-5.7C34.2 6.1 29.4 4 24 4 16.3 4 9.6 8.3 6.3 14.7z" />
      <path fill="#4CAF50" d="M24 44c5.2 0 10-2 13.6-5.2l-6.3-5.3C29.2 35.1 26.7 36 24 36c-5.3 0-9.7-3.3-11.3-7.9l-6.5 5C9.5 39.6 16.2 44 24 44z" />
      <path fill="#1976D2" d="M43.6 20.5H42V20H24v8h11.3c-1.1 3.2-3.5 5.8-6.7 7.5l6.3 5.3C37.3 38.3 44 33 44 24c0-1.3-.1-2.7-.4-3.5z" />
    </svg>
  )
}

const brandedButton = {
  width: '100%',
  maxWidth: 320,
  minHeight: 44,
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  gap: 10,
  margin: '0 auto',
  padding: '0 12px',
  border: '1px solid #747775',
  borderRadius: 4,
  background: '#fff',
  color: '#1f1f1f',
  fontSize: 14,
  fontWeight: 500,
  fontFamily: 'Roboto, Arial, sans-serif',
  cursor: 'pointer',
}

export default function GoogleSignInButton({ consentAccepted, onCredential, disabled, requireConsent = false }) {
  const host = useRef(null)
  const live = useRef(true)
  const busyRef = useRef(false)
  const nonceRef = useRef('')
  const nonceAt = useRef(0)
  const generation = useRef(0)
  const onCredentialRef = useRef(onCredential)
  const consentRef = useRef(consentAccepted)
  const [config, setConfig] = useState(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [nonceTick, setNonceTick] = useState(0)

  onCredentialRef.current = onCredential
  consentRef.current = consentAccepted

  const blocked = Boolean(disabled) || busy || (requireConsent && consentAccepted !== true)

  const renewNonce = useCallback(async () => {
    const { nonce } = await ApiService.googleNonce()
    nonceRef.current = nonce
    nonceAt.current = Date.now()
    return nonce
  }, [])

  useEffect(() => {
    live.current = true
    return () => { live.current = false }
  }, [])

  useEffect(() => {
    let cancelled = false
    ApiService.googleConfig().then((value) => { if (!cancelled) setConfig(value) }).catch(() => { if (!cancelled) setConfig({ enabled: false }) })
    return () => { cancelled = true }
  }, [])

  useEffect(() => {
    if (!config?.enabled || nativeGoogle() || blocked) return undefined
    const gen = ++generation.current
    let cancelled = false
    ;(async () => {
      try {
        const stale = !nonceRef.current || Date.now() - nonceAt.current > NONCE_MS
        const nonce = stale ? await renewNonce() : nonceRef.current
        if (cancelled || !live.current || gen !== generation.current || !host.current) return
        await renderGisButton(host.current, {
          clientId: config.webClientId,
          nonce,
          disabled: false,
          onCredential: async (credential) => {
            if (!live.current || gen !== generation.current || busyRef.current) return
            busyRef.current = true
            setBusy(true)
            setError('')
            try {
              await onCredentialRef.current({ credential, nonce, consentAccepted: consentRef.current === true })
            } catch (err) {
              if (live.current) setError(err.message || 'Google sign-in failed')
            } finally {
              busyRef.current = false
              if (live.current) {
                setBusy(false)
                nonceRef.current = ''
                setNonceTick((n) => n + 1)
              }
            }
          },
          onError: (err) => {
            if (!live.current || gen !== generation.current) return
            setError(err.message || 'Google sign-in is unavailable')
            nonceRef.current = ''
            setNonceTick((n) => n + 1)
          },
        })
      } catch (err) {
        if (!cancelled && live.current) setError(err.message || 'Google sign-in is unavailable')
      }
    })()
    return () => {
      cancelled = true
      generation.current += 1
    }
  }, [config, blocked, nonceTick, renewNonce])

  if (!config?.enabled) return null

  const startNative = async () => {
    if (blocked || busyRef.current) return
    busyRef.current = true
    setBusy(true)
    setError('')
    try {
      const nonce = await renewNonce()
      const clientId = config.webClientId
      if (!clientId) throw new Error('Google sign-in is not configured for this app')
      const credential = await requestNativeCredential({ nonce, clientId })
      if (!live.current) return
      await onCredentialRef.current({ credential, nonce, consentAccepted: consentRef.current === true })
    } catch (err) {
      if (live.current) setError(err.message || 'Google sign-in was cancelled')
    } finally {
      busyRef.current = false
      if (live.current) {
        setBusy(false)
        nonceRef.current = ''
      }
    }
  }

  return (
    <div className="lm-google" style={{ display: 'grid', gap: 8, width: '100%' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, color: 'var(--muted, #5b6b80)', fontSize: 13 }}>
        <span style={{ flex: 1, height: 1, background: 'var(--line, #d7deea)' }} />
        or
        <span style={{ flex: 1, height: 1, background: 'var(--line, #d7deea)' }} />
      </div>
      {requireConsent && consentAccepted !== true ? (
        <p style={{ margin: 0, fontSize: 13, color: 'var(--muted, #5b6b80)' }}>Accept the Privacy Notice to continue with Google.</p>
      ) : nativeGoogle() || blocked ? (
        <button
          type="button"
          style={{ ...brandedButton, opacity: blocked ? 0.55 : 1, cursor: blocked ? 'not-allowed' : 'pointer' }}
          onClick={nativeGoogle() ? startNative : undefined}
          disabled={blocked || !nativeGoogle()}
        >
          <GoogleMark />
          {busy ? 'Waiting for Google…' : 'Continue with Google'}
        </button>
      ) : (
        <div ref={host} style={{ display: 'flex', justifyContent: 'center', minHeight: 44, width: '100%', maxWidth: 320, margin: '0 auto' }} />
      )}
      {error ? <p style={{ margin: 0, fontSize: 13, color: 'var(--lm-coral, #c0392b)' }}>{error}</p> : null}
    </div>
  )
}
