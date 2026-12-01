/**
 * Where the floating recall-explanation layer goes.
 *
 * In the `actions` placement the "memory sources" card is opened from a chip
 * inside the native assistant action row. Rendered in place it would be clipped
 * by the transcript's scroll container, so it is portalled to `document.body`
 * and positioned with `position: fixed` against the chip's viewport rect. That
 * positioning is the only non-trivial part of the floating layer, so it lives
 * here as a pure function: `test/explain-popover.test.mjs` can pin the edge
 * cases (bottom of the window, a narrow window, an anchor above/below the
 * middle) without a browser.
 *
 * All numbers are CSS pixels in the viewport's coordinate space.
 */

/** The chip's `getBoundingClientRect()` subset this module needs. */
export interface PopoverAnchor {
  readonly left: number
  readonly right: number
  readonly top: number
  readonly bottom: number
}

/** The window's inner size. */
export interface PopoverViewport {
  readonly width: number
  readonly height: number
}

/** The fixed-position box the layer is rendered into. */
export interface PopoverBox {
  /** `left` in `position: fixed` coordinates. */
  readonly left: number
  /** `top` in `position: fixed` coordinates. */
  readonly top: number
  /** The box width; the card fills it. */
  readonly width: number
  /** The box's height limit; the card scrolls inside it. */
  readonly maxHeight: number
  /** Whether the layer opens below or above the chip. */
  readonly side: 'above' | 'below'
}

/** Space between the chip and the layer. */
export const POPOVER_GAP = 6
/** Minimum space kept between the layer and the window edge. */
export const POPOVER_EDGE = 8
/** The card's widest form: the inline card's max width. */
export const POPOVER_MAX_WIDTH = 620
/** The card's tallest form, matching the inline card's 720px limit. */
export const POPOVER_MAX_HEIGHT = 720
/** Below this much free room the layer prefers the other side. */
export const POPOVER_MIN_HEIGHT = 160

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max)
}

/**
 * Compute the floating box for one chip.
 *
 * Rules, in order:
 *   - the width is the card's max width, shrunk to the window minus both edges;
 *   - it opens below when there is at least {@link POPOVER_MIN_HEIGHT} of room
 *     there, otherwise on whichever side has more room;
 *   - its height limit is that side's free room, capped at the card's max and
 *     floored at {@link POPOVER_MIN_HEIGHT} (an extremely short window still
 *     gets a scrollable card rather than a sliver);
 *   - left and top are clamped so the layer never leaves the window, which also
 *     keeps a chip at the right edge from pushing the card off screen.
 *
 * @param anchor - the chip's viewport rect.
 * @param viewport - the window's inner size.
 * @returns the fixed-position box for the layer.
 */
export function popoverBox(anchor: PopoverAnchor, viewport: PopoverViewport): PopoverBox {
  const viewportWidth = Math.max(0, viewport.width)
  const viewportHeight = Math.max(0, viewport.height)

  const width = Math.min(POPOVER_MAX_WIDTH, Math.max(0, viewportWidth - 2 * POPOVER_EDGE))
  const maxLeft = Math.max(POPOVER_EDGE, viewportWidth - width - POPOVER_EDGE)
  const left = clamp(anchor.left, POPOVER_EDGE, maxLeft)

  const spaceBelow = viewportHeight - anchor.bottom - POPOVER_GAP - POPOVER_EDGE
  const spaceAbove = anchor.top - POPOVER_GAP - POPOVER_EDGE
  const below = spaceBelow >= POPOVER_MIN_HEIGHT || spaceBelow >= spaceAbove
  const side: PopoverBox['side'] = below ? 'below' : 'above'
  const room = below ? spaceBelow : spaceAbove
  const maxHeight = Math.min(POPOVER_MAX_HEIGHT, Math.max(POPOVER_MIN_HEIGHT, room))

  const wanted = below ? anchor.bottom + POPOVER_GAP : anchor.top - POPOVER_GAP - maxHeight
  const maxTop = Math.max(POPOVER_EDGE, viewportHeight - maxHeight - POPOVER_EDGE)
  const top = clamp(wanted, POPOVER_EDGE, maxTop)

  return { left, top, width, maxHeight, side }
}
