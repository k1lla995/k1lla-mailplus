import { test } from 'node:test'
import assert from 'node:assert/strict'
import { applyPrimaryColor } from '../src/utils/theme.js'

function channels(hex) {
  return hex.match(/[0-9a-f]{2}/gi).map(part => parseInt(part, 16))
}

function luminance(rgb) {
  const [r, g, b] = rgb.map(value => {
    const c = value / 255
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
  })
  return r * 0.2126 + g * 0.7152 + b * 0.0722
}

test('sender actions follow the active theme and remain legible on both surfaces', t => {
  const css = new Map()
  globalThis.document = {
    documentElement: { style: { setProperty: (key, value) => css.set(key, value) } },
    querySelector: () => null
  }
  t.after(() => { delete globalThis.document })
  for (const primary of ['#1890ff', '#ffffff', '#000000', '#008579', '#743ab8', '#ff0']) {
    applyPrimaryColor(primary)
    assert.equal(css.get('--el-color-primary'), primary)
    for (const [mode, surface] of [['light', 255], ['dark', 20]]) {
      const ink = channels(css.get('--mail-action-' + mode))
      for (const tint of [0, 0.07, 0.13]) {
        const background = ink.map(value => Math.round(value * tint + surface * (1 - tint)))
        const ratio = (luminance(ink) + 0.05) / (luminance(background) + 0.05)
        assert.ok(Math.max(ratio, 1 / ratio) >= 4.5, primary + ' ' + mode)
      }
    }
  }
  applyPrimaryColor('#743ab8')
  assert.equal(css.get('--mail-action-light'), '#743ab8')
  applyPrimaryColor('#ff0')
  assert.equal(css.get('--mail-action-dark'), '#ffff00')
})
