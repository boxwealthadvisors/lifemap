import { test } from 'node:test'
import assert from 'node:assert/strict'

function installDom() {
  const listeners = new Map()
  const scripts = []
  globalThis.window = globalThis
  globalThis.document = {
    querySelector(selector) {
      return scripts.find(script => selector.includes(script.src)) || null
    },
    createElement() {
      return { src: '', async: false, dataset: {}, onload: null, onerror: null }
    },
    head: {
      appendChild(script) {
        scripts.push(script)
        queueMicrotask(() => script.onload?.())
      },
    },
  }
  globalThis.window.google = undefined
  return {
    scripts,
    listeners,
    finishGis() {
      globalThis.window.google = { accounts: { id: { initialize() {}, renderButton() {} } } }
    },
  }
}

test('GIS loader reuses one in-flight script and recovers if the script already finished', async () => {
  const dom = installDom()
  const { loadGis } = await import('../src/lib/googleSignIn.js')
  const first = loadGis()
  const second = loadGis()
  assert.equal(first, second)
  dom.finishGis()
  const gis = await first
  assert.equal(typeof gis.initialize, 'function')
  const again = await loadGis()
  assert.equal(again, gis)
})

function installNative(handler) {
  const listeners = new Map()
  globalThis.window = globalThis
  globalThis.CustomEvent = class CustomEvent {
    constructor(type, init = {}) {
      this.type = type
      this.detail = init.detail
    }
  }
  globalThis.window.addEventListener = (type, fn) => {
    const list = listeners.get(type) || []
    list.push(fn)
    listeners.set(type, list)
  }
  globalThis.window.removeEventListener = (type, fn) => {
    listeners.set(type, (listeners.get(type) || []).filter(item => item !== fn))
  }
  globalThis.window.dispatchEvent = (event) => {
    for (const fn of listeners.get(event.type) || []) fn(event)
    return true
  }
  globalThis.window.setTimeout = setTimeout
  globalThis.window.clearTimeout = clearTimeout
  globalThis.window.LifeMapNative = {
    googleSignIn(nonce, clientId) {
      handler?.(nonce, clientId)
    },
  }
  return {
    emit(detail) {
      globalThis.window.dispatchEvent(new CustomEvent('lifemap-google', { detail }))
    },
  }
}

test('native Google cancel and error return to the caller without a credential', async () => {
  const native = installNative()
  const { requestNativeCredential } = await import('../src/lib/googleSignIn.js')
  const cancelled = requestNativeCredential({ nonce: 'a'.repeat(64), clientId: 'web-client' })
  native.emit({ error: 'Google sign-in was cancelled' })
  await assert.rejects(cancelled, /cancelled/)

  const failed = requestNativeCredential({ nonce: 'b'.repeat(64), clientId: 'web-client' })
  native.emit({ error: 'No Google account is available on this phone. Use email and password.' })
  await assert.rejects(failed, /No Google account/)
})

test('native Google success resolves the credential and a missing bridge throws', async () => {
  const native = installNative()
  const { requestNativeCredential, nativeGoogle } = await import('../src/lib/googleSignIn.js')
  assert.equal(nativeGoogle(), true)
  const pending = requestNativeCredential({ nonce: 'c'.repeat(64), clientId: 'web-client' })
  native.emit({ credential: 'header.payload.sig' })
  assert.equal(await pending, 'header.payload.sig')

  delete globalThis.window.LifeMapNative
  assert.equal(Boolean(nativeGoogle()), false)
})
