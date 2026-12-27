import { test } from 'node:test'
import assert from 'node:assert/strict'

test('GIS cancel reports an error without a credential', async () => {
  const errors = []
  const credentials = []
  let callback
  const host = {
    isConnected: true,
    clientWidth: 320,
    replaceChildren() {},
  }
  globalThis.window = globalThis
  globalThis.document = {
    querySelector() { return null },
    createElement() { return { src: '', async: false, dataset: {}, onload: null, onerror: null } },
    head: { appendChild(script) { queueMicrotask(() => script.onload?.()) } },
  }
  globalThis.window.google = {
    accounts: {
      id: {
        initialize(options) { callback = options.callback },
        renderButton() {},
      },
    },
  }
  const { renderGisButton } = await import('../src/lib/googleSignIn.js')
  await renderGisButton(host, {
    clientId: 'web-client',
    nonce: 'd'.repeat(64),
    onCredential: (value) => credentials.push(value),
    onError: (err) => errors.push(err.message),
  })
  callback({})
  assert.deepEqual(credentials, [])
  assert.deepEqual(errors, ['Google sign-in was cancelled'])
})
