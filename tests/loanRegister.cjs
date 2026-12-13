// Uses a fresh isolated preview process and never opens a production URL.
// Run node backend/preview/build.js first. Supply playwright-core and a local Chrome.
const { chromium } = require('playwright-core')
const { spawn } = require('node:child_process')
const assert = require('node:assert/strict')
const path = require('node:path')
const fs = require('node:fs')
const sharp = require('../backend/node_modules/sharp')
const port = 4382
const root = 'http://127.0.0.1:' + port + '/'
async function run() {
  const server = spawn(process.execPath, ['backend/preview/server.js', String(port)], {
    stdio: ['ignore', 'pipe', 'inherit'],
  })
  let browser
  try {
    await new Promise((ok, fail) => {
      const timer = setTimeout(() => fail(new Error('Local server timeout')), 30000)
      server.on('exit', () => {
        clearTimeout(timer)
        fail(new Error('Preview exited'))
      })
      server.stdout.on('data', (buf) => {
        if (String(buf).includes('Synthetic LifeMap on')) {
          clearTimeout(timer)
          ok()
        }
      })
    })
    browser = await chromium.launch({ channel: 'chrome', headless: true })
    const errors = [],
      external = []
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
    page.setDefaultTimeout(5000)
    page.on('pageerror', (e) => errors.push(e.message))
    page.on('response', (r) => {
      if (!r.ok()) errors.push(r.status() + ' ' + r.url())
    })
    await page.route('**/*', (route) => {
      const url = route.request().url()
      if (url.startsWith(root) || url.startsWith('blob:') || url.startsWith('data:')) return route.continue()
      external.push(url)
      return route.abort()
    })
    const button = (name) => page.getByRole('button', { name, exact: true })
    const label = (name) => page.getByLabel(name, { exact: true }).filter({ visible:true })
    const txt = (s) => page.getByText(s, { exact: true }).filter({ visible:true }).first()
    const size = (width) => page.setViewportSize({ width, height: width < 720 ? 844 : 900 })
    const shot = async (name) => {
      if (!process.env.REVIEW_DIR) return
      fs.mkdirSync(process.env.REVIEW_DIR, { recursive: true })
      await page.screenshot({ path: path.join(process.env.REVIEW_DIR, name + '.png') })
    }
    const fit = async (desc) => {
      const width = await page.evaluate(() =>
        Math.max(
          document.documentElement.scrollWidth - window.innerWidth,
          ...Array.from(
            document.querySelectorAll('dialog[open],.lr-content'),
            (el) => el.scrollWidth - el.clientWidth,
          ),
        ),
      )
      assert.ok(width <= 1, desc + ' overflowed by ' + width + 'px')
    }
    const grid = page.locator('.lr-grid'),
      dialog = page.locator('dialog')
    await page.goto(root)
    await grid.waitFor()
    assert.equal(await grid.locator('tbody tr').count(), 4)
    assert.match(await grid.locator('tfoot').innerText(), /52,98,000/)
    for (const width of process.env.QUICK_TEST ? [] : [360, 390, 768, 1024, 1280, 1440, 1920]) {
      await size(width)
      const mode = width < 921 ? 'Mobile' : 'Desktop'
      await button('Register').click()
      assert.equal(await grid.isVisible(), width >= 921)
      await fit('Register ' + width)
      const capture = [390, 1440].includes(width)
      if (capture) await shot('Register-' + mode)
      if (width >= 921) await page.locator('.lr-name').nth(1).press('Enter')
      else await page.locator('.lr-mobile').nth(1).click()
      await label('Loan name').waitFor()
      assert.equal(await label('Loan name').inputValue(), 'Flat, Sector 62')
      await fit('Record ' + width)
      if (capture) await shot('Record-' + mode)
      const rect = await dialog.boundingBox()
      assert.equal(width >= 921, rect.width < width)
      if (width >= 921) {
        await button('Full page').click()
        assert.equal((await dialog.boundingBox()).width, width)
        await button('Side panel').click()
      }
      for (const [i, name] of [
        'Overview',
        'Loan Terms',
        'Repayments',
        'Planning & Analytics',
        'Documents',
        'Activity',
      ].entries()) {
        if (width <= 720) await label('Record section').selectOption(String(i))
        else await button(name).click()
        if (i === 4) await button('Upload').waitFor()
        await fit(name + ' ' + width)
      }
      await page.keyboard.press('Escape')
      await dialog.waitFor({ state: 'hidden' })
      for (const tab of ['Analytics', 'Improvement']) {
        await button(tab).click()
        await page.locator('.li-insights:visible').first().waitFor()
        await page.waitForTimeout(capture ? 500 : 160)
        await fit(tab + ' ' + width)
        if (capture) await shot(tab + '-' + mode)
      }
      console.log('Responsive OK', width)
    }
    await size(1280)
    await button('Register').click()
    await label('Search loans').fill('family')
    assert.equal(await grid.locator('tbody tr').count(), 1)
    await button('Sort & group').click()
    await page.locator('.lr-options').getByLabel('Group by').selectOption('lender')
    assert.match(await grid.locator('.lr-group').innerText(), /Summit/)
    await button('Columns').click()
    await page.getByRole('checkbox',{ name:'Borrower', exact:true }).uncheck()
    await button('Saved views').click()
    await label('View name').fill('Car only')
    await button('Save as default').click()
    await page.locator('.lr-options').waitFor({ state: 'hidden' })
    await page.reload()
    await grid.waitFor()
    assert.equal(await label('Search loans').inputValue(), 'family')
    assert.equal(await grid.locator('thead th').count(), 7)
    await button('Reset register').click()
    const download = page.waitForEvent('download')
    await button('Export CSV').click()
    const exported = fs.readFileSync(await (await download).path(), 'utf8')
    assert.ok(exported.includes('Solar installation') && !exported.includes('Study abroad'))
    const first = grid.locator('tbody tr').first()
    await first.locator('.lender button').click()
    assert.equal(await dialog.count(), 0)
    await label('Edit Lender').fill('Union Credit')
    await button('Save cell').click()
    await txt('Union Credit').waitFor()
    await button('Add loan').click()
    await label('Loan name').fill('Application test')
    await label('Loan type').fill('Personal loan')
    await label('Principal outstanding').pressSequentially('1234567')
    assert.equal(await label('Principal outstanding').inputValue(), '12,34,567')
    await label('Instalment').fill('34500')
    await label('Frequency').selectOption('monthly')
    await label('Interest % p.a.').fill('9.75')
    await label('Repayment structure').selectOption('emi')
    await label('Interest calculation').selectOption('reducing')
    await button('Loan Terms').click()
    await txt('Interest terms').click()
    await label('Rate type').selectOption('floating')
    await txt('Benchmark & reset').click()
    await label('Benchmark').fill('Demo index')
    await label('Rate type').selectOption('fixed')
    await button('Save loan').click()
    await dialog.waitFor({ state: 'hidden' })
    const row = () => page.locator('.lr-name').filter({ hasText: 'Application test' })
    await row().click()
    await button('Loan Terms').click()
    await txt('Interest terms').click()
    await label('Rate type').selectOption('floating')
    await txt('Benchmark & reset').click()
    assert.equal(await label('Benchmark').inputValue(), 'Demo index')
    await button('Save loan').click()
    await dialog.waitFor({ state: 'hidden' })
    console.log('Saved views, search, grouping, CSV, inline edit, quick entry, conditional round trip OK')
    await size(390)
    await page.locator('.lr-mobile').filter({ hasText: 'Application test' }).click()
    await label('Record section').selectOption('4')
    const png = await sharp({ create: { width: 28, height: 28, channels: 3, background: 'blue' } })
      .png()
      .toBuffer()
    await page
      .locator('input[type=file][multiple]')
      .setInputFiles(
        ['scan-one', 'scan-two'].map((name) => ({ name: name + '.png', mimeType: 'image/png', buffer: png })),
      )
    await button('scan-two.png').waitFor()
    await button('scan-one.png').click()
    await page.locator('.lr-docs img').waitFor()
    await button('Close preview').click()
    const file = page.locator('.lr-file').filter({ hasText: 'scan-one.png' })
    const doc = page.waitForEvent('download')
    await file.getByText('Download').click()
    assert.ok((await doc).suggestedFilename() === 'scan-one.png')
    page.on('dialog', (d) => d.accept())
    await file.getByText('Remove').click()
    await file.waitFor({ state: 'hidden' })
    await button('Removed').click()
    await button('Restore to root').click()
    await file.waitFor({ state: 'hidden' })
    await button('All folders').click()
    await button('scan-one.png').waitFor()
    await button('Close details').click()
    console.log('Mobile file picker, multi-upload, preview, download, remove, restore OK')
    await size(1280)
    await row().click()
    await txt('Manage loan').click()
    await button('Mark repaid').click()
    await dialog.waitFor({ state: 'hidden' })
    await page.locator('.lr-scopes button').filter({ hasText: 'closed' }).click()
    await row().click()
    await txt('Manage loan').click()
    await button('Move to archive').click()
    await dialog.waitFor({ state: 'hidden' })
    await page.locator('.lr-scopes button').filter({ hasText: 'archive' }).click()
    await row().click()
    await button('Restore').click()
    await dialog.waitFor({ state: 'hidden' })
    await page.locator('.lr-scopes button').filter({ hasText: 'closed' }).click()
    await row().waitFor()
    assert.deepEqual(external, [])
    assert.deepEqual(errors, [])
    console.log('Close, archive, recovery and preview isolation OK')
  } finally {
    await browser?.close()
    server.kill()
  }
}
run().catch((err) => {
  console.error(err)
  process.exitCode = 1
})
