import { createHash } from 'node:crypto'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

function apiOrigin(apiUrl) {
  if (!apiUrl || /^\/(?![\\/])/.test(apiUrl)) return "'self'"
  const url = new URL(apiUrl)
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
  if (url.username || url.password || url.hostname.includes('*') ||
      (url.protocol !== 'https:' && !(local && url.protocol === 'http:'))) {
    throw new Error('VITE_API_URL must use HTTPS or a local development server')
  }
  return url.origin
}

function policy(script, connect, frame) {
  const gis = frame ? '' : ' https://accounts.google.com/gsi/client'
  const gisFrame = frame ? "'none'" : "'self' https://accounts.google.com/gsi/"
  const gisConnect = frame ? connect : connect + ' https://accounts.google.com/gsi/'
  const gisStyle = frame ? "'self' 'unsafe-inline' https://fonts.googleapis.com" : "'self' 'unsafe-inline' https://fonts.googleapis.com https://accounts.google.com/gsi/style"
  return [
    "default-src 'none'", "base-uri 'none'", "object-src 'none'", "form-action 'none'",
    "script-src " + script + gis, "script-src-attr 'none'",
    "style-src " + gisStyle,
    "font-src 'self' https://fonts.gstatic.com",
    "img-src 'self' data: blob:", "connect-src " + gisConnect,
    frame ? "frame-src 'none'" : "frame-src " + gisFrame,
    frame ? "frame-ancestors 'self'" : "frame-ancestors 'none'",
  ].join('; ')
}

// Calculate hashes once, from the exact built files. HTML parsing normalizes
// line endings before the browser checks a script's digest.
export function frontendHeaders(directory, apiUrl) {
  const shellPolicy = policy("'self'", apiOrigin(apiUrl), false)
  const framePolicies = new Map()
  const folder = join(directory, 'lifemap')
  for (const name of readdirSync(folder).filter(name => name.endsWith('.html'))) {
    const file = join(folder, name)
    const html = readFileSync(file, 'utf8').replace(/\r\n?/g, '\n')
    const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)]
    if (scripts.length !== 1) throw new Error('Expected one calculator script in ' + name)
    const hash = createHash('sha256').update(scripts[0][1]).digest('base64')
    framePolicies.set(file, policy("'sha256-" + hash + "'", "'none'", true))
  }

  return (file) => {
    const frame = framePolicies.get(file)
    return {
      'Content-Security-Policy': frame || shellPolicy,
      'X-Frame-Options': frame ? 'SAMEORIGIN' : 'DENY',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': frame ? 'no-referrer' : 'strict-origin-when-cross-origin',
      'Strict-Transport-Security': 'max-age=31536000',
      'Cross-Origin-Opener-Policy': frame ? 'same-origin' : 'same-origin-allow-popups',
      'Cross-Origin-Resource-Policy': 'same-origin',
      'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=()',
      'Cache-Control': file.endsWith('.html') ? 'no-store' : 'no-cache',
    }
  }
}
