// Keep the previous shell's exact module graph available for already-open tabs.
// This is a one-release bridge. Only files pinned by hash are eligible, never HTML.
import { createHash } from 'node:crypto'
import { mkdir, writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'

export const bridgeEnd = Date.parse('2026-12-23T05:30:00Z')
const previous = {
  "index-CD7s6a-x.css": "7497e0d04548cdf114a763f505fcb05aaa0720d75288b5ad6ca4289984b50d44",
  "index-BE8mKkGr.js": "2892c678f9f488cba25d683842fdf49cbb4062bfb15c7e96c3d5762d2379ae4c",
  "SignedInLoans-Cf60cC9r.css": "d6739c38b7fef5afa530780fe13055dc25f5452a34678494c9f94b8ac2871a1b",
  "SignedInLoans-C--_Hyg9.js": "f5179c0f3f67f5ac7ed1530bf6972ebafeff39c6732b8d9534fde7554adf5a48",
  "arrow-right-CI-tQeBz.js": "46c49ff14ddf47906422ac140d92d2541364d810a27b8e417688704bbeab34d4",
  "InsightBits-JSzg5QYm.css": "5fd249bde8d1d9b5a2fbb1cf2b32f907528e1938ab4c05a876bce13cb0f603ba",
  "Record-stOgBMRv.js": "58486583a6fbf6e642ad863691054caef9d37daf7b22d9ed708f80af2357285a",
  "InsightBits-DCFlYWVC.js": "5d89cd8210e6cef1d898fc7f7c1216f73dedf81e89f11b43e3f8e3bbcfcdc02f",
  "Improvement-wmpSjlfJ.js": "e4ca1a2d370010bef2a022c61e22e11e3846ca430b79eb3e7e0572c57ba5a0c4",
  "Analytics-DnEGTyFT.js": "cce8e132d3c4631b8cc4d6bee1363be8fe3c0ec4414d1e7dec5dc892e9644f7c"
}

export async function preserveOpenTabs(directory, request = fetch) {
  const verified = await Promise.all(Object.entries(previous).map(async ([file, expected]) => {
    const url = 'https://lifemap.finance/assets/' + file
    const response = await request(url, { redirect: 'error', signal: AbortSignal.timeout(15000) })
    if (!response.ok) throw new Error('Prior release asset unavailable: ' + file)
    const body = Buffer.from(await response.arrayBuffer())
    if (createHash('sha256').update(body).digest('hex') !== expected) {
      throw new Error('Prior release asset digest mismatch: ' + file)
    }
    return [file, body]
  }))
  await mkdir(directory, { recursive: true })
  await Promise.all(verified.map(([file, data]) => writeFile(join(directory, file), data)))
  console.log('[release] verified prior modules:', verified.length)
}

if (process.argv[1] === fileURLToPath(import.meta.url) &&
    process.env.RENDER === 'true' && process.env.RENDER_SERVICE_NAME === 'lifemaps-frontend' &&
    Date.now() < bridgeEnd) {
  await preserveOpenTabs(fileURLToPath(new URL('../dist/.prior/', import.meta.url)))
}
