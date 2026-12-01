// Where the floating recall-explanation layer lands.
//
// The `actions` placement opens the card from a chip inside the native action
// row, in a portal positioned with `position: fixed`. The positioning rules are
// pure arithmetic, so they are pinned here without a browser: the cases that
// matter are the window edges (a chip at the right edge must not push the card
// off screen), the bottom of the window (the card must open upwards when there
// is no room below), and a narrow / short window (the card must shrink rather
// than disappear).
import test from 'node:test'
import assert from 'node:assert/strict'

import {
  POPOVER_EDGE,
  POPOVER_GAP,
  POPOVER_MAX_HEIGHT,
  POPOVER_MAX_WIDTH,
  POPOVER_MIN_HEIGHT,
  popoverBox,
} from '../src/client/explain-popover.ts'

const WIDE = { width: 1440, height: 900 }

/** A chip at x=200..240, one row tall. */
const anchor = (top, left = 200) => ({ left, right: left + 40, top, bottom: top + 28 })

test('with room below, the layer opens below the chip and lines up with it', () => {
  const box = popoverBox(anchor(400), WIDE)
  assert.deepEqual(box, {
    left: 200,
    top: 428 + POPOVER_GAP,
    width: POPOVER_MAX_WIDTH,
    maxHeight: WIDE.height - (428 + POPOVER_GAP) - POPOVER_EDGE,
    side: 'below',
  })
})

test('near the bottom of the window, the layer opens above the chip', () => {
  const box = popoverBox(anchor(800), WIDE)
  assert.equal(box.side, 'above', 'there is no useful room below a chip at y=800')
  // The box sits fully inside the window with the standard edge kept.
  assert.equal(box.top, 800 - POPOVER_GAP - box.maxHeight)
  assert.ok(box.top >= POPOVER_EDGE)
  assert.equal(box.maxHeight, POPOVER_MAX_HEIGHT)
})

test('a chip at the right edge does not push the card past the window', () => {
  const box = popoverBox(anchor(100, 1400), WIDE)
  assert.equal(box.width, POPOVER_MAX_WIDTH)
  assert.equal(box.left, WIDE.width - POPOVER_MAX_WIDTH - POPOVER_EDGE)
  assert.ok(box.left + box.width <= WIDE.width - POPOVER_EDGE)
})

test('a narrow window shrinks the card to the window and keeps both edges', () => {
  const box = popoverBox(anchor(300, 300), { width: 320, height: 800 })
  assert.equal(box.width, 320 - 2 * POPOVER_EDGE)
  assert.equal(box.left, POPOVER_EDGE)
  assert.equal(box.left + box.width, 320 - POPOVER_EDGE)
})

test('a short window still gets a scrollable card rather than a sliver', () => {
  const box = popoverBox(anchor(120), { width: 800, height: 300 })
  assert.equal(box.maxHeight, POPOVER_MIN_HEIGHT)
  assert.equal(box.top, 300 - POPOVER_MIN_HEIGHT - POPOVER_EDGE)
  assert.ok(box.maxHeight >= POPOVER_MIN_HEIGHT)
})

test('the box stays inside the window for every plausible chip and window', () => {
  const viewports = [
    { width: 1920, height: 1080 },
    { width: 1440, height: 900 },
    { width: 1024, height: 768 },
    { width: 640, height: 900 },
    { width: 360, height: 780 },
  ]
  for (const viewport of viewports) {
    for (let top = 0; top <= viewport.height; top += 37) {
      for (const left of [0, 8, 200, viewport.width / 2, viewport.width - 40]) {
        const box = popoverBox({ left, right: left + 40, top, bottom: top + 28 }, viewport)
        assert.ok(box.left >= POPOVER_EDGE, `left ${box.left} inside ${JSON.stringify(viewport)}`)
        assert.ok(
          box.left + box.width <= Math.max(0, viewport.width - POPOVER_EDGE),
          `right edge ${box.left + box.width} inside ${JSON.stringify(viewport)}`,
        )
        assert.ok(box.top >= POPOVER_EDGE, `top ${box.top} inside ${JSON.stringify(viewport)}`)
        assert.ok(box.maxHeight >= POPOVER_MIN_HEIGHT, 'the card is never a sliver')
        assert.ok(box.maxHeight <= POPOVER_MAX_HEIGHT, 'the card never exceeds its max form')
        // The floor of POPOVER_MIN_HEIGHT can only overflow a window shorter
        // than two edges plus that floor; every other box fits vertically.
        const fits = box.top + box.maxHeight <= Math.max(POPOVER_EDGE, viewport.height - POPOVER_EDGE)
        assert.ok(
          fits || viewport.height < POPOVER_MIN_HEIGHT + 2 * POPOVER_EDGE,
          `bottom ${box.top + box.maxHeight} inside ${JSON.stringify(viewport)}`,
        )
      }
    }
  }
})
