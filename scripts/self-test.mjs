import { chromium } from 'playwright'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import JSZip from 'jszip'
import {
  formatBytes,
  isAcceptedImage,
  toWebpName,
  uniqueZipName,
} from '../src/utils.js'

function pass(name) {
  console.log(`PASS  ${name}`)
}

function fail(name, error) {
  console.error(`FAIL  ${name}`)
  console.error(error)
  process.exitCode = 1
}

// --- Unit tests ---
try {
  assert.equal(formatBytes(0), '0 B')
  assert.equal(formatBytes(512), '512 B')
  assert.equal(formatBytes(2048), '2.0 KB')
  assert.equal(formatBytes(null), '—')
  assert.equal(toWebpName('photo.PNG'), 'photo.webp')
  assert.equal(toWebpName('a.b.jpeg'), 'a.b.webp')
  assert.equal(toWebpName('noext'), 'noext.webp')

  const used = new Set()
  assert.equal(uniqueZipName('a.png', used), 'a.webp')
  assert.equal(uniqueZipName('a.jpg', used), 'a-2.webp')
  assert.equal(uniqueZipName('a.gif', used), 'a-3.webp')

  assert.equal(isAcceptedImage({ type: 'image/png', name: 'x.png' }), true)
  assert.equal(isAcceptedImage({ type: '', name: 'x.JPG' }), true)
  assert.equal(isAcceptedImage({ type: 'application/pdf', name: 'x.pdf' }), false)
  pass('utils helpers')
} catch (error) {
  fail('utils helpers', error)
}

// --- Browser E2E ---
const baseUrl = process.env.APP_URL || 'http://localhost:5173/'

async function makePngFile(page, name, color) {
  return page.evaluate(
    async ({ name, color }) => {
      const canvas = document.createElement('canvas')
      canvas.width = 64
      canvas.height = 64
      const ctx = canvas.getContext('2d')
      ctx.fillStyle = color
      ctx.fillRect(0, 0, 64, 64)
      const blob = await new Promise((resolve) =>
        canvas.toBlob(resolve, 'image/png'),
      )
      return {
        name,
        type: 'image/png',
        buffer: Array.from(new Uint8Array(await blob.arrayBuffer())),
      }
    },
    { name, color },
  )
}

async function makePngBuffer(page, width, height) {
  const bytes = await page.evaluate(
    async ({ width, height }) => {
      const canvas = document.createElement('canvas')
      canvas.width = width
      canvas.height = height
      const ctx = canvas.getContext('2d')
      ctx.fillStyle = 'rgba(40, 160, 120, 0.5)'
      ctx.fillRect(0, 0, width, height)
      const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'))
      return Array.from(new Uint8Array(await blob.arrayBuffer()))
    },
    { width, height },
  )
  return Buffer.from(bytes)
}

function waitAllSettled(page, count) {
  return page.waitForFunction(
    (count) => {
      const cards = [...document.querySelectorAll('[data-testid="image-card"]')]
      return (
        cards.length === count &&
        cards.every((card) => ['ready', 'error'].includes(card.dataset.status))
      )
    },
    count,
    { timeout: 30000 },
  )
}

function cardStatuses(page) {
  return page.$$eval('[data-testid="image-card"]', (cards) =>
    Object.fromEntries(
      cards.map((card) => [card.querySelector('h3').textContent, card.dataset.status]),
    ),
  )
}

async function runEdgeCases(browser) {
  const context = await browser.newContext({ acceptDownloads: true })
  const page = await context.newPage()
  const pageErrors = []
  page.on('pageerror', (error) => pageErrors.push(String(error)))

  try {
    await page.goto(baseUrl, { waitUntil: 'networkidle' })
    const input = page.locator('[data-testid="file-input"]')

    // Corrupt file must fail on its own without blocking good files; large image is resized
    await input.setInputFiles([
      { name: 'bad.png', mimeType: 'image/png', buffer: Buffer.from('not an image') },
      { name: 'big.png', mimeType: 'image/png', buffer: await makePngBuffer(page, 3000, 2000) },
    ])
    await waitAllSettled(page, 2)
    let statuses = await cardStatuses(page)
    assert.equal(statuses['bad.png'], 'error')
    assert.equal(statuses['big.png'], 'ready')
    pass('corrupt file errors, valid file still converts')

    const dims = await page.$$eval('.dims', (nodes) => nodes.map((node) => node.textContent))
    assert.deepEqual(dims, ['1620×1080'])
    pass('resize respects 1920×1080 bounds and keeps aspect ratio')

    // Files added while a conversion is running must be queued, not dropped
    await input.setInputFiles([
      { name: 'slow.png', mimeType: 'image/png', buffer: await makePngBuffer(page, 4000, 4000) },
    ])
    await input.setInputFiles([
      { name: 'late.png', mimeType: 'image/png', buffer: await makePngBuffer(page, 50, 50) },
    ])
    await waitAllSettled(page, 4)
    statuses = await cardStatuses(page)
    assert.equal(statuses['slow.png'], 'ready')
    assert.equal(statuses['late.png'], 'ready')
    pass('files added during conversion are queued and converted')

    // ZIP contains only ready files, each a real WebP
    const [download] = await Promise.all([
      page.waitForEvent('download'),
      page.locator('[data-testid="download-zip"]').click(),
    ])
    const zip = await JSZip.loadAsync(fs.readFileSync(await download.path()))
    const names = Object.keys(zip.files).sort()
    assert.deepEqual(names, ['big.webp', 'late.webp', 'slow.webp'])
    for (const name of names) {
      const buf = await zip.file(name).async('nodebuffer')
      assert.equal(buf.subarray(0, 4).toString(), 'RIFF')
      assert.equal(buf.subarray(8, 12).toString(), 'WEBP')
    }
    pass('ZIP holds only converted files, all valid WebP')

    // Single download is a valid WebP with the right name
    const readyCard = page.locator('[data-testid="image-card"][data-status="ready"]').first()
    const [single] = await Promise.all([
      page.waitForEvent('download'),
      readyCard.locator('[data-testid="download-one"]').click(),
    ])
    assert.match(single.suggestedFilename(), /\.webp$/)
    const singleBuf = fs.readFileSync(await single.path())
    assert.equal(singleBuf.subarray(8, 12).toString(), 'WEBP')
    await page.waitForFunction(() =>
      [...document.querySelectorAll('[data-testid="download-one"]')].some(
        (button) => button.textContent === 'Downloaded',
      ),
    )
    pass('single download is valid WebP and marks card as downloaded')

    // Browser without a WebP encoder (older Safari returns PNG) must show an error
    await page.getByRole('button', { name: 'Clear' }).click()
    await page.evaluate(() => {
      const original = HTMLCanvasElement.prototype.toBlob
      HTMLCanvasElement.prototype.toBlob = function (callback, _type, quality) {
        return original.call(this, callback, 'image/png', quality)
      }
    })
    await input.setInputFiles([
      { name: 'safari.png', mimeType: 'image/png', buffer: await makePngBuffer(page, 20, 20) },
    ])
    await waitAllSettled(page, 1)
    statuses = await cardStatuses(page)
    assert.equal(statuses['safari.png'], 'error')
    assert.equal(await page.locator('[data-testid="download-zip"]').isEnabled(), false)
    pass('no fake .webp when browser cannot encode WebP')

    assert.deepEqual(pageErrors, [])
    pass('no page errors')
  } finally {
    await context.close()
  }
}

async function runE2E() {
  const browser = await chromium.launch({ headless: true })
  const page = await browser.newPage()

  try {
    const response = await page.goto(baseUrl, { waitUntil: 'networkidle' })
    assert.ok(response && response.ok(), `page load failed: ${response?.status()}`)
    await page.waitForSelector('[data-testid="dropzone"]')
    pass('app loads')

    const files = []
    for (const [name, color] of [
      ['one.png', '#ff0000'],
      ['two.png', '#00ff00'],
      ['two.png', '#0000ff'], // duplicate name for zip uniqueness path
    ]) {
      files.push(await makePngFile(page, name, color))
    }

    await page.locator('[data-testid="file-input"]').setInputFiles(
      files.map((file) => ({
        name: file.name,
        mimeType: file.type,
        buffer: Buffer.from(file.buffer),
      })),
    )

    await page.waitForFunction(
      () => {
        const cards = [...document.querySelectorAll('[data-testid="image-card"]')]
        return (
          cards.length === 3 &&
          cards.every((card) => card.getAttribute('data-status') === 'ready')
        )
      },
      null,
      { timeout: 15000 },
    )
    pass('3 images convert to WebP ready')

    const readyText = await page.locator('[data-testid="ready-count"]').innerText()
    assert.match(readyText, /3 converted/)
    pass('ready count shows 3')

    const webpSizes = await page.locator('[data-testid="webp-size"]').allInnerTexts()
    assert.equal(webpSizes.length, 3)
    for (const size of webpSizes) {
      assert.notEqual(size, 'WebP: —')
      assert.match(size, /WebP: \d/)
    }
    pass('webp sizes populated')

    const zipEnabled = await page.locator('[data-testid="download-zip"]').isEnabled()
    assert.equal(zipEnabled, true)
    pass('download zip enabled')

    const downloadButtons = page.locator('[data-testid="download-one"]')
    assert.equal(await downloadButtons.count(), 3)
    for (let i = 0; i < 3; i += 1) {
      assert.equal(await downloadButtons.nth(i).isEnabled(), true)
    }
    pass('individual download buttons enabled')

    // Re-convert still works
    await page.getByRole('button', { name: 'Re-convert' }).click()
    await page.waitForFunction(
      () =>
        [...document.querySelectorAll('[data-testid="image-card"]')].every(
          (card) => card.getAttribute('data-status') === 'ready',
        ),
      null,
      { timeout: 15000 },
    )
    pass('re-convert succeeds')

    await page.getByRole('button', { name: 'Clear' }).click()
    await page.waitForFunction(
      () => document.querySelectorAll('[data-testid="image-card"]').length === 0,
    )
    pass('clear removes all cards')

    await runEdgeCases(browser)
  } finally {
    await browser.close()
  }
}

try {
  await runE2E()
} catch (error) {
  fail('browser e2e', error)
}

if (process.exitCode) {
  console.error('\nSelf-test FAILED')
  process.exit(1)
}

console.log('\nSelf-test PASSED')
