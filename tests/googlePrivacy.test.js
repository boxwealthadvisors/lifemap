import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const root = join(import.meta.dirname, '..')
const read = (path) => readFileSync(join(root, path), 'utf8')

test('approved Privacy Notice v1.2 is published without a draft banner', () => {
  const page = read('src/pages/PrivacyPage.jsx')
  assert.match(read('src/lib/password.js'), /PRIVACY_NOTICE_VERSION_FALLBACK = 'v1.2-2026-12-27'/)
  assert.match(read('backend/lib/security.js'), /PRIVACY_NOTICE_VERSION = 'v1.2-2026-12-27'/)
  assert.match(page, /Google’s account identifier for LifeMap/)
  assert.match(page, /If you later connect Google to an existing account/)
  assert.doesNotMatch(page, /draft|being prepared|review draft/i)
})

test('connecting Google shows the current notice and requires the consent checkbox', () => {
  const link = read('src/components/GoogleAccountLink.jsx')
  assert.match(link, /id="google-link-consent"/)
  assert.match(link, /href="\/privacy"/)
  assert.match(link, /PRIVACY_NOTICE_VERSION_FALLBACK/)
  assert.match(link, /disabled=\{busy \|\| otp\.length !== 6 \|\| !consent\}/)
  assert.match(link, /consentAccepted: consentAccepted === true/)
  assert.match(read('backend/routes/googleAuth.js'), /code: 'consent_required'/)
})
