// Where the floating recall-explanation layer lands.
//
// The `actions` placement opens the card from a chip inside the native action
// row, in a portal positioned with `position: fixed`. The positioning rules are
// pure arithmetic, so they are pinned here without a browser: the cases that
// matter are the window edges (a chip at the right edge must not push the card
// off screen), the bottom of the window (the card must open upwards when there
// is no room below), and a narrow / short window (the card must shrink rather
// than disappear).
//
// The layer's height is content-driven, so only the chip-side edge is pinned:
// `top` for the below side, `bottom` for the above side. The short-content cases
// below exist because pinning the wrong edge is invisible with a full card and
// glaring with a loading frame.
import test from 'node:test'
import assert from 'node:assert/strict'

import {
  POPOVER_EDGE,
  POPOVER_GAP,
  POPOVER_MAX_HEIGHT,
  POPOVER_MAX_WIDTH,
  POPOVER_MIN_HEIGHT,
  popoverBox,
  popoverStyle,
  samePopoverBox,
} from '../src/client/explain-popover.ts'

const WIDE = { width: 1440, height: 900 }

/** A chip at x=200..240, one row tall. */
const anchor = (top, left = 200) => ({ left, right: left + 40, top, bottom: top + 28 })

test('with room below, the layer opens below the chip and lines up with it', () => {
  const box = popoverBox(anchor(400), WIDE)
  assert.deepEqual(box, {
    side: 'below',
    left: 200,
    top: 428 + POPOVER_GAP,
    width: POPOVER_MAX_WIDTH,
    maxHeight: WIDE.height - (428 + POPOVER_GAP) - POPOVER_EDGE,
  })
})

test('near the bottom of the window, the layer opens above the chip', () => {
  const box = popoverBox(anchor(800), WIDE)
  assert.deepEqual(box, {
    side: 'above',
    left: 200,
    // Pinned to the viewport's bottom: the layer's bottom edge lands the gap
    // above the chip (900 - 106 = 794 = 800 - 6), not at a fixed top edge.
    bottom: WIDE.height - 800 + POPOVER_GAP,
    width: POPOVER_MAX_WIDTH,
    maxHeight: POPOVER_MAX_HEIGHT,
  })
  assert.equal(WIDE.height - box.bottom, 800 - POPOVER_GAP, 'flush above the chip')
  assert.equal(800 - POPOVER_GAP - box.maxHeight, 74, 'a full card still fits inside the window')
})

test('a short card opened above stays against the chip, however short its content is', () => {
  // The card is sized by its content (a loading frame is a few lines). Because
  // the above side pins `bottom`, a 180px card occupies the 180px directly above
  // the chip rather than the top of a 720px slot that the content does not fill.
  const box = popoverBox(anchor(800), WIDE)
  const contentHeight = 180
  const bottomEdge = WIDE.height - box.bottom
  const topEdge = bottomEdge - contentHeight
  assert.equal(bottomEdge, 800 - POPOVER_GAP)
  assert.equal(topEdge, 800 - POPOVER_GAP - contentHeight, 'content grows upward from the pinned edge')
  assert.ok(topEdge > 0, 'and stays inside the window')
})

test('a card that fills its limit above lands flush to the window edge', () => {
  // Room above is smaller than the card's max form, so the height limit is the
  // room; a full card then reaches exactly one edge margin from the top.
  const viewport = { width: 1440, height: 520 }
  const box = popoverBox(anchor(400), viewport)
  assert.equal(box.side, 'above', 'no room below a chip near the bottom of a short window')
  assert.equal(box.maxHeight, 400 - POPOVER_GAP - POPOVER_EDGE, 'the height limit is the room above')
  assert.equal(viewport.height - box.bottom, 400 - POPOVER_GAP)
  assert.equal(viewport.height - box.bottom - box.maxHeight, POPOVER_EDGE, 'flush to the top edge')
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
  assert.equal(box.side, 'below')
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
        const chip = { left, right: left + 40, top, bottom: top + 28 }
        const box = popoverBox(chip, viewport)
        assert.ok(box.left >= POPOVER_EDGE, `left ${box.left} inside ${JSON.stringify(viewport)}`)
        assert.ok(
          box.left + box.width <= Math.max(0, viewport.width - POPOVER_EDGE),
          `right edge ${box.left + box.width} inside ${JSON.stringify(viewport)}`,
        )
        assert.ok(box.maxHeight >= POPOVER_MIN_HEIGHT, 'the card is never a sliver')
        assert.ok(box.maxHeight <= POPOVER_MAX_HEIGHT, 'the card never exceeds its max form')
        if (box.side === 'below') {
          assert.ok(box.top >= POPOVER_EDGE, `top ${box.top} inside ${JSON.stringify(viewport)}`)
          const fits = box.top + box.maxHeight <= Math.max(POPOVER_EDGE, viewport.height - POPOVER_EDGE)
          assert.ok(
            fits || viewport.height < box.maxHeight + 2 * POPOVER_EDGE,
            `bottom ${box.top + box.maxHeight} inside ${JSON.stringify(viewport)}`,
          )
        } else {
          // The chip-side edge is the invariant; the far edge is only in the
          // window when the height limit is not floored above the room.
          assert.equal(
            viewport.height - box.bottom,
            chip.top - POPOVER_GAP,
            `bottom edge anchored above the chip in ${JSON.stringify(viewport)}`,
          )
          const room = chip.top - POPOVER_GAP - POPOVER_EDGE
          const topEdge = viewport.height - box.bottom - box.maxHeight
          assert.ok(
            topEdge >= POPOVER_EDGE || room < POPOVER_MIN_HEIGHT,
            `top edge ${topEdge} inside ${JSON.stringify(viewport)}`,
          )
        }
      }
    }
  }
})

test('two boxes place the layer identically only when every number matches', () => {
  const below = popoverBox(anchor(400), WIDE)
  const above = popoverBox(anchor(800), WIDE)
  assert.equal(samePopoverBox(below, popoverBox(anchor(400), WIDE)), true)
  assert.equal(samePopoverBox(above, popoverBox(anchor(800), WIDE)), true)
  assert.equal(samePopoverBox(below, above), false, 'a side change is a different box')
  // The anchored edge is what differs between the sides: a below box has no
  // `bottom`, so comparing it against an above box cannot rely on a shared field.
  assert.equal(
    samePopoverBox(below, { ...below, left: below.left + 1 }),
    false,
    'a moved left edge re-renders',
  )
  assert.equal(
    samePopoverBox(above, { ...above, bottom: above.bottom + 1 }),
    false,
    'a moved anchored edge re-renders',
  )
  assert.equal(
    samePopoverBox(below, { ...below, maxHeight: below.maxHeight + 1 }),
    false,
    'a changed height limit re-renders',
  )
  assert.equal(
    samePopoverBox(above, { ...above, width: above.width + 1 }),
    false,
    'a changed width re-renders',
  )
})

test('the inline style pins the bottom edge above and the top edge below', () => {
  // This is the B1 fix at the level the component consumes it: an above-side
  // style with a `top` would detach a short card from the chip.
  const above = popoverStyle(popoverBox(anchor(800), WIDE))
  assert.equal('top' in above, false, 'the above layer must not also pin a top edge')
  assert.equal(above.bottom, WIDE.height - 800 + POPOVER_GAP, 'the bottom edge hugs the chip')
  assert.equal(above.left, 200)
  assert.equal(above.width, POPOVER_MAX_WIDTH)
  assert.equal(above.maxHeight, POPOVER_MAX_HEIGHT)

  const below = popoverStyle(popoverBox(anchor(400), WIDE))
  assert.equal('bottom' in below, false, 'the below layer must not also pin a bottom edge')
  assert.equal(below.top, 428 + POPOVER_GAP, 'the top edge hugs the chip')
  assert.equal(below.left, 200)
})
