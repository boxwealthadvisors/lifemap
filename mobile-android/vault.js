// Android build only. Replaces localStorage for the two session tokens; see build-web.mjs.
// Tokens live in memory here and Keystore-encrypted on disk through MainActivity's bridge.
const NAMES = ['authToken', 'adminToken']
const native = typeof window === 'undefined' ? null : window.LifeMapNative
const cache = {}
try { Object.assign(cache, JSON.parse(native?.read() || '{}')) } catch { /* signed out */ }

if (native) for (const name of NAMES) {
  // v0.2 kept tokens in WebView storage. Move them once, then erase the readable copy.
  const old = localStorage.getItem(name)
  if (old === null) continue
  if (!cache[name] && native.write(name, old)) cache[name] = old
  localStorage.removeItem(name)
}

export default {
  getItem: name => cache[name] ?? null,
  setItem(name, value) {
    cache[name] = String(value)
    native?.write(name, cache[name])
  },
  removeItem(name) {
    delete cache[name]
    native?.write(name, '')
  },
}
