import { build, mergeConfig, loadConfigFromFile } from 'vite'
import { fileURLToPath } from 'node:url'
import { readFile, readdir } from 'node:fs/promises'
import { resolve } from 'node:path'

const PRODUCTION = 'https://lifemaps-backend-yzb6.onrender.com'
const qa = process.argv.includes('--qa') // Local synthetic backend, separate package. Never the shipped APK.
const root = fileURLToPath(new URL('../', import.meta.url))
const outDir = resolve(root, qa ? 'mobile-android/out/web-qa' : 'mobile-android/out/web')
const origin = qa ? 'http://127.0.0.1:4410' : PRODUCTION
const { config: base } = await loadConfigFromFile({ command: 'build', mode: 'production' }, resolve(root, 'vite.config.js'))

// Every replacement must match exactly once, so a change in the web app fails this build instead of silently losing an Android fix.
function edit(code, file, pairs) {
  for (const [from, to] of pairs) {
    if (code.split(from).length !== 2) throw Error(`Android build: check ${file}, expected one match for ${from}`)
    code = code.replace(from, () => to)
  }
  return code
}
const TOKEN = /\b(?:window\.)?localStorage\.(getItem|setItem|removeItem)\((['"])(authToken|adminToken)\2/g
const vaulted = new Set(['src/contexts/AuthContext.jsx', 'src/services/api.js', 'src/lib/tabSession.js'])

await build(mergeConfig(base, {
  root, configFile: false, publicDir: false, envFile: false,
  define: { 'import.meta.env.VITE_API_URL': JSON.stringify(origin + '/api') },
  build: { outDir, emptyOutDir: true, target: 'chrome100', cssTarget: 'chrome100', chunkSizeWarningLimit: 1500 },
  plugins: [{
    name: 'lifemap-android',
    enforce: 'pre',
    transformIndexHtml(html) {
      return html.replace(/<link rel="icon"[^>]*>/, '').replace('initial-scale=1.0', 'initial-scale=1.0, interactive-widget=resizes-content')
    },
    transform(code, id) {
      const file = id.replaceAll('\\', '/').replace(root.replaceAll('\\', '/'), '').split('?')[0]
      if (vaulted.has(file)) {
        code = code.replace(TOKEN, "vault.$1('$3'")
        if (file.endsWith('tabSession.js')) code = edit(code, file, [['createTabSession(window.localStorage)', 'createTabSession(vault)']])
        code = `import vault from '/mobile-android/vault.js'\n${code}`
      }
      if (/\.jsx?$/.test(file) && file.startsWith('src/') && !file.includes('/preview/') && new RegExp(TOKEN.source).test(code)) {
        throw Error(`Android build: ${file} reads a session token from localStorage`)
      }
      if (file === 'src/main.jsx') return `import '/mobile-android/exports.js'\n${code}`
      if (file === 'src/components/box/BoxShell.jsx') {
        return "import Pocket, { shortTab } from '/mobile-android/Pocket.jsx'\n" + edit(code, file, [
          ['<aside className="side">', '<Pocket current={pageKey} go={go} view={view} switchView={setViewMode} owned={owned} loading={authLoading} insuranceGaps={insGaps} /><aside className="side">'],
          ['const { user, logout } = useAuth()', 'const { user, logout, loading: authLoading } = useAuth()'],
          ['setMenuOpen((o) => !o) }}>▾</button>', 'setMenuOpen((o) => !o) }}><BoxIcon name="user" /></button>'],
          ["'Save my plan'", "owned ? 'Save' : 'Sign in'"], ["'Saving…'", "'Saving'"],
          ['type="button" role="tab" className', 'type="button" role="tab" aria-selected={tab === t.k} aria-label={t.n} className'],
          ['{t.n}{t.adv ? <span className="adv">ADVISOR</span> : null}', '{shortTab(pageKey, t)}'],
        ])
      }
      if (file === 'src/components/LifemapChrome.jsx') {
        return "import { useStaffCards } from '/mobile-android/staff.js'\n" + edit(code, file, [
          ['export function LifemapAdminShell({ title, kicker, actions, children }) {', 'export function LifemapAdminShell({ title, kicker, actions, children }) {\n  const staffRef = useStaffCards()'],
          ['<div className="lm-shell">', '<div className="lm-shell" data-pocket-staff ref={staffRef}>'],
        ])
      }
      if (file === 'src/components/box/BoxBits.jsx') {
        return edit(code, file, [['export function LineChart(', "export { default as LineChart } from '/mobile-android/PocketChart.jsx'\nfunction WideLineChart("]])
      }
      return vaulted.has(file) ? code : undefined
    },
  }],
}))

// The bundle must hold exactly one API address, and it must be the one asked for.
const js = (await Promise.all((await readdir(outDir + '/assets')).filter((f) => f.endsWith('.js')).map((f) => readFile(`${outDir}/assets/${f}`, 'utf8')))).join('\n')
if (!js.includes(origin + '/api')) throw Error('API address missing from bundle')
if (!qa && /127\.0\.0\.1|localhost:|onrender\.com(?!\/api)/.test(js.replaceAll(origin + '/api', ''))) throw Error('Test address found in the normal bundle')
if (js.includes("localStorage.getItem(\"authToken\")")) throw Error('Token storage was not replaced')
console.log(qa ? 'QA' : 'Normal', 'bundle uses', origin)
