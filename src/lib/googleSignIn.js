const GIS_SRC = 'https://accounts.google.com/gsi/client'
let gisLoad = null

export function nativeGoogle() {
  return typeof window !== 'undefined' && window.LifeMapNative && typeof window.LifeMapNative.googleSignIn === 'function'
}

function gisReady() {
  return typeof window !== 'undefined' && window.google?.accounts?.id
}

export function loadGis() {
  if (typeof window === 'undefined') return Promise.reject(new Error('Google sign-in needs a browser'))
  if (gisReady()) return Promise.resolve(window.google.accounts.id)
  if (gisLoad) return gisLoad

  gisLoad = new Promise((resolve, reject) => {
    const finish = (error) => {
      if (error) {
        gisLoad = null
        reject(error)
      } else if (gisReady()) {
        resolve(window.google.accounts.id)
      } else {
        gisLoad = null
        reject(new Error('Could not load Google sign-in'))
      }
    }

    const existing = document.querySelector(`script[src="${GIS_SRC}"]`)
    if (existing) {
      if (existing.dataset.lifemapGis === 'error') {
        finish(new Error('Could not load Google sign-in'))
        return
      }
      if (existing.dataset.lifemapGis === 'loaded' || gisReady()) {
        finish()
        return
      }
      const onLoad = () => {
        existing.dataset.lifemapGis = 'loaded'
        cleanup()
        finish()
      }
      const onError = () => {
        existing.dataset.lifemapGis = 'error'
        cleanup()
        finish(new Error('Could not load Google sign-in'))
      }
      const cleanup = () => {
        existing.removeEventListener('load', onLoad)
        existing.removeEventListener('error', onError)
      }
      existing.addEventListener('load', onLoad)
      existing.addEventListener('error', onError)
      if (gisReady()) {
        cleanup()
        finish()
      }
      return
    }

    const script = document.createElement('script')
    script.src = GIS_SRC
    script.async = true
    script.onload = () => {
      script.dataset.lifemapGis = 'loaded'
      finish()
    }
    script.onerror = () => {
      script.dataset.lifemapGis = 'error'
      finish(new Error('Could not load Google sign-in'))
    }
    document.head.appendChild(script)
  })

  return gisLoad
}

export function renderGisButton(element, { clientId, nonce, onCredential, onError, disabled = false }) {
  if (!element) return Promise.resolve()
  if (disabled) {
    element.replaceChildren()
    return Promise.resolve()
  }
  return loadGis().then((gis) => {
    if (!element.isConnected) return
    gis.initialize({
      client_id: clientId,
      nonce,
      auto_select: false,
      cancel_on_tap_outside: true,
      ux_mode: 'popup',
      callback: (response) => {
        if (response?.credential) onCredential(response.credential)
        else onError?.(new Error('Google sign-in was cancelled'))
      },
    })
    const width = Math.max(200, Math.min(320, element.clientWidth || 320))
    element.replaceChildren()
    gis.renderButton(element, {
      type: 'standard',
      theme: 'outline',
      size: 'large',
      text: 'continue_with',
      shape: 'rectangular',
      width,
      logo_alignment: 'left',
    })
  }).catch((error) => onError?.(error))
}

export function requestNativeCredential({ nonce, clientId }) {
  return new Promise((resolve, reject) => {
    const timer = window.setTimeout(() => {
      cleanup()
      reject(new Error('Google sign-in timed out. Try again.'))
    }, 120000)
    const cleanup = () => {
      window.clearTimeout(timer)
      window.removeEventListener('lifemap-google', onResult)
    }
    const onResult = (event) => {
      cleanup()
      const detail = event.detail || {}
      if (detail.credential) resolve(detail.credential)
      else reject(new Error(detail.error || 'Google sign-in was cancelled'))
    }
    window.addEventListener('lifemap-google', onResult)
    try {
      window.LifeMapNative.googleSignIn(String(nonce), String(clientId || ''))
    } catch (error) {
      cleanup()
      reject(error)
    }
  })
}
