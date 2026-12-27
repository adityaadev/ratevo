
import QRCode from 'qrcode'

export const QR_CARD_WIDTH = 1200
export const QR_CARD_HEIGHT = 1800
export const QR_CARD_DPI = 300

export const QR_DESIGNS = {
  light: { label: 'Light', background: '#FFFFFF', panel: '#F5F5F5', text: '#0A0A0A', muted: '#4B4B4B', rule: '#D9D9D9', tileBorder: '#D9D9D9' },
  dark: { label: 'Dark', background: '#000000', panel: '#0A0A0A', text: '#FFFFFF', muted: '#A1A1A1', rule: '#333333', tileBorder: '#333333' },
}
const FONT = '"Geist", system-ui, -apple-system, "Segoe UI", sans-serif'
const LOGO_FONT = '"Sora", "Geist", system-ui, -apple-system, sans-serif'

function roundedRect(ctx, x, y, width, height, radius) {
  const r = Math.min(radius, width / 2, height / 2)
  ctx.beginPath()
  ctx.moveTo(x + r, y)
  ctx.arcTo(x + width, y, x + width, y + height, r)
  ctx.arcTo(x + width, y + height, x, y + height, r)
  ctx.arcTo(x, y + height, x, y, r)
  ctx.arcTo(x, y, x + width, y, r)
  ctx.closePath()
}

function graphemes(text) {
  if (typeof Intl.Segmenter === 'function') {
    return Array.from(new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(text), part => part.segment)
  }
  return Array.from(text)
}

function wrapText(ctx, text, width) {
  const lines = []
  let line = ''
  for (const word of text.split(/\s+/).filter(Boolean)) {
    const parts = ctx.measureText(word).width <= width ? [word] : (() => {
      // Keep Unicode grapheme clusters intact when a name contains a long unbroken word.
      const chunks = []
      let chunk = ''
      for (const glyph of graphemes(word)) {
        if (chunk && ctx.measureText(chunk + glyph).width > width) {
          chunks.push(chunk)
          chunk = glyph
        } else chunk += glyph
      }
      if (chunk) chunks.push(chunk)
      return chunks
    })()
    for (let i = 0; i < parts.length; i++) {
      const next = line ? line + (i === 0 ? ' ' : '') + parts[i] : parts[i]
      if (line && ctx.measureText(next).width > width) {
        lines.push(line)
        line = parts[i]
      } else line = next
    }
  }
  if (line) lines.push(line)
  return lines
}

function drawBusinessName(ctx, name, colors) {
  const text = String(name || 'Ratevo').trim().replace(/\s+/g, ' ') || 'Ratevo'
  const maxWidth = 980
  let lines = []
  let size = 76
  for (; size >= 24; size -= 2) {
    ctx.font = '650 ' + size + 'px ' + FONT
    lines = wrapText(ctx, text, maxWidth)
    if (lines.length <= 4 && lines.length * size * 1.12 <= 255) break
  }
  // Database names are capped at 100 characters. The low minimum also handles
  // unusual wide glyphs without allowing text into the scan area.
  if (lines.length > 4) {
    lines = lines.slice(0, 4)
    let last = lines[3]
    while (last && ctx.measureText(last + '…').width > maxWidth) last = graphemes(last).slice(0, -1).join('')
    lines[3] = last + '…'
  }
  const lineHeight = Math.max(24, size) * 1.12
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.fillStyle = colors.text
  const top = 278 - (lines.length - 1) * lineHeight / 2
  lines.forEach((line, i) => ctx.fillText(line, QR_CARD_WIDTH / 2, top + i * lineHeight))
}

function text(ctx, value, x, y, { size, color, weight = 400, font = FONT, align = 'center' }) {
  ctx.font = weight + ' ' + size + 'px ' + font
  ctx.textAlign = align
  ctx.textBaseline = 'middle'
  ctx.fillStyle = color
  ctx.fillText(value, x, y)
}

function rule(ctx, color, x1, y, x2) {
  ctx.strokeStyle = color
  ctx.lineWidth = 2
  ctx.beginPath()
  ctx.moveTo(x1, y)
  ctx.lineTo(x2, y)
  ctx.stroke()
}

function drawMatrix(ctx, qrUrl) {
  // No logos, rounded data modules, inversion, image scaling, or interpolation:
  // every code module is an integer number of pixels, with a four-module quiet
  // zone plus the surrounding white tile. Both themes have dark ink on white.
  const matrix = QRCode.create(qrUrl, { errorCorrectionLevel: 'M' }).modules
  const quiet = 4
  const modulePixels = Math.floor(710 / (matrix.size + quiet * 2))
  if (modulePixels < 1) throw new Error('Review link is too long to fit the QR card')
  const codeSize = (matrix.size + quiet * 2) * modulePixels
  const left = Math.floor((QR_CARD_WIDTH - codeSize) / 2)
  const top = Math.floor(1060 - codeSize / 2)
  ctx.fillStyle = '#FFFFFF'
  ctx.fillRect(left, top, codeSize, codeSize)
  ctx.fillStyle = '#000000'
  for (let row = 0; row < matrix.size; row++) {
    for (let col = 0; col < matrix.size; col++) {
      if (matrix.get(row, col)) ctx.fillRect(left + (col + quiet) * modulePixels, top + (row + quiet) * modulePixels, modulePixels, modulePixels)
    }
  }
}

function crc32(bytes) {
  let crc = 0xFFFFFFFF
  for (const byte of bytes) {
    crc ^= byte
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (0xEDB88320 & -(crc & 1))
  }
  return (crc ^ 0xFFFFFFFF) >>> 0
}

// Canvas PNGs commonly default to 96 DPI. Write the correct PNG pHYs density
// (300 pixels/inch) for physical 4×6 inch print placement.
async function withPrintDensity(blob) {
  const bytes = new Uint8Array(await blob.arrayBuffer())
  const view = new DataView(bytes.buffer)
  if (bytes.length < 33 || view.getUint32(0) !== 0x89504E47) throw new Error('Invalid QR PNG')
  const density = new Uint8Array(21)
  const densityView = new DataView(density.buffer)
  densityView.setUint32(0, 9)
  density.set([112, 72, 89, 115], 4) // pHYs
  const ppm = Math.round(QR_CARD_DPI / 0.0254)
  densityView.setUint32(8, ppm)
  densityView.setUint32(12, ppm)
  density[16] = 1 // metres
  densityView.setUint32(17, crc32(density.subarray(4, 17)))
  const chunks = [bytes.slice(0, 8)]
  let position = 8
  let inserted = false
  while (position + 12 <= bytes.length) {
    const length = view.getUint32(position)
    const end = position + 12 + length
    if (end > bytes.length) throw new Error('Invalid QR PNG chunk')
    const type = String.fromCharCode(...bytes.subarray(position + 4, position + 8))
    if (type === 'IDAT' && !inserted) {
      chunks.push(density)
      inserted = true
    }
    if (type !== 'pHYs') chunks.push(bytes.slice(position, end))
    position = end
  }
  if (!inserted || position !== bytes.length) throw new Error('Unable to encode print resolution')
  return new Blob(chunks, { type: 'image/png' })
}

export async function renderQrCard({ businessName, qrUrl, design = 'light' }) {
  if (!qrUrl || !QR_DESIGNS[design]) throw new Error('Missing QR card information')
  const colors = QR_DESIGNS[design]
  // Reuse the site's wordmark font when it is ready; never block a download
  // indefinitely on a font request.
  if (document.fonts?.load) {
    await Promise.race([
      document.fonts.load('600 58px Sora').catch(() => {}),
      new Promise(resolve => setTimeout(resolve, 700)),
    ])
  }
  const canvas = document.createElement('canvas')
  canvas.width = QR_CARD_WIDTH
  canvas.height = QR_CARD_HEIGHT
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('QR card rendering is unavailable')
  ctx.fillStyle = colors.background
  ctx.fillRect(0, 0, QR_CARD_WIDTH, QR_CARD_HEIGHT)
  ctx.lineWidth = 2
  ctx.strokeStyle = colors.rule
  roundedRect(ctx, 36, 36, 1128, 1728, 28)
  ctx.stroke()
  // Business identity, with enough vertical space for long or multilingual names.
  text(ctx, 'WE VALUE YOUR FEEDBACK', 600, 128, { size: 28, color: colors.muted, weight: 600 })
  drawBusinessName(ctx, businessName, colors)
  rule(ctx, colors.rule, 104, 440, 1096)
  text(ctx, 'Scan to share', 600, 530, { size: 76, color: colors.text, weight: 700 })
  text(ctx, 'Your honest feedback helps us improve.', 600, 607, { size: 33, color: colors.muted })
  // White QR card inset is the same in both designer themes.
  ctx.fillStyle = colors.panel
  roundedRect(ctx, 160, 655, 880, 810, 28)
  ctx.fill()
  ctx.strokeStyle = colors.tileBorder
  ctx.lineWidth = 2
  ctx.stroke()
  ctx.fillStyle = '#FFFFFF'
  roundedRect(ctx, 210, 670, 780, 780, 16)
  ctx.fill()
  drawMatrix(ctx, qrUrl)
  text(ctx, 'Open your phone camera and scan', 600, 1527, { size: 34, color: colors.text, weight: 600 })
  text(ctx, 'Share your experience in your own words.', 600, 1579, { size: 30, color: colors.muted })
  rule(ctx, colors.rule, 104, 1633, 1096)
  text(ctx, 'Ratevo', 600, 1681, { size: 58, color: colors.text, weight: 600, font: LOGO_FONT })
  text(ctx, 'BY XOIEX', 600, 1730, { size: 23, color: colors.muted, weight: 500 })
  const blob = await new Promise((resolve, reject) => canvas.toBlob(result => result ? resolve(result) : reject(new Error('Unable to export QR card')), 'image/png'))
  return withPrintDensity(blob)
}
