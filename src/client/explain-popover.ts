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
 * ## The layer's height is content-driven
 *
 * The card is sized by its content: a loading frame is a few lines, an empty or
 * failed replay is short, and a full explanation runs to the max height and
 * scrolls. Only the *anchor-side* edge is fixed:
 *
 *  - opening **below** the chip pins its `top` — content grows downward, so the
 *    top edge stays exactly {@link POPOVER_GAP} under the chip;
 *  - opening **above** the chip pins its `bottom` — content grows upward, so the
 *    bottom edge stays exactly the gap above the chip. Pinning `top` there would
 *    leave a short card floating hundreds of pixels above the chip and only
 *    become flush once its content filled the height limit.
 *
 * Everything else (left edge, width, height limit) is derived from the viewport
 * and is immutable once the layer is open, which is also what lets the component
 * skip re-render on irrelevant scrolls (see {@link samePopoverBox}).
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

/** The fixed-position box the layer is rendered into, anchored to one edge. */
interface PopoverBase {
  /** `left` in `position: fixed` coordinates: the chip's left edge, clamped. */
  readonly left: number
  /** The box width; the card fills it. */
  readonly width: number
  /** The box's height limit; the card scrolls inside it. */
  readonly maxHeight: number
}

/** The layer opening downward: its top edge is fixed under the chip. */
export interface PopoverBelow extends PopoverBase {
  readonly side: 'below'
  /** `top` in `position: fixed` coordinates. */
  readonly top: number
}

/** The layer opening upward: its bottom edge is fixed above the chip. */
export interface PopoverAbove extends PopoverBase {
  readonly side: 'above'
  /** `bottom` in `position: fixed` coordinates; the box grows upward from here. */
  readonly bottom: number
}

/** The fixed-position box the layer is rendered into. */
export type PopoverBox = PopoverBelow | PopoverAbove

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
 *   - `left` is clamped so the layer never leaves the window horizontally;
 *   - the vertical anchor is the chip-side edge only (see the module comment):
 *     `top` for below, `bottom` for above, so a short card stays against the
 *     chip instead of floating away from it.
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

  if (below) {
    const maxHeight = Math.min(POPOVER_MAX_HEIGHT, Math.max(POPOVER_MIN_HEIGHT, spaceBelow))
    const wanted = anchor.bottom + POPOVER_GAP
    // A very short window cannot fit the card below the chip without leaving the
    // viewport, so the box is clamped at the bottom edge; the card still scrolls.
    const maxTop = Math.max(POPOVER_EDGE, viewportHeight - maxHeight - POPOVER_EDGE)
    const top = clamp(wanted, POPOVER_EDGE, maxTop)
    return { side: 'below', left, top, width, maxHeight }
  }

  const maxHeight = Math.min(POPOVER_MAX_HEIGHT, Math.max(POPOVER_MIN_HEIGHT, spaceAbove))
  // Pin the BOTTOM edge: `bottom` distance from the viewport's bottom puts the
  // layer's bottom edge exactly one gap above the chip, whatever its content
  // height. A short card then hugs the chip; a full one fills upward to the
  // height limit (and lands flush to the top edge when that limit is the room).
  const bottom = viewportHeight - anchor.top + POPOVER_GAP
  return { side: 'above', left, bottom, width, maxHeight }
}

/** The inline `position: fixed` style for one box. */
export interface PopoverStyle {
  readonly left: number
  readonly width: number
  readonly maxHeight: number
  /** The pinned edge: `top` when opening below, `bottom` when opening above. */
  readonly top?: number
  readonly bottom?: number
}

/**
 * Turn a box into the inline style the layer is rendered with.
 *
 * Which edge is pinned is the whole fix for the above side: a `top` there would
 * anchor the layer's top edge while its content-driven height grows downward,
 * leaving a short card floating away from the chip. Pinning `bottom` keeps the
 * chip-side edge fixed and lets the content grow upward.
 *
 * @param box - the measured box.
 * @returns the fixed-position inline style.
 */
export function popoverStyle(box: PopoverBox): PopoverStyle {
  if (box.side === 'above') {
    return { left: box.left, bottom: box.bottom, width: box.width, maxHeight: box.maxHeight }
  }
  return { left: box.left, top: box.top, width: box.width, maxHeight: box.maxHeight }
}

/**
 * Whether two boxes place the layer identically.
 *
 * The component compares an update against the last box before re-rendering: a
 * scroll that leaves the chip where it is produces the same numbers, and
 * re-rendering on it would re-run the layer's subtree for nothing. The anchored
 * edge is the one that differs between the two sides, so that is what is
 * compared.
 *
 * @param current - the box in the component's state.
 * @param next - the freshly measured box.
 * @returns whether rendering `next` would change anything.
 */
export function samePopoverBox(current: PopoverBox, next: PopoverBox): boolean {
  if (
    current.side !== next.side ||
    current.left !== next.left ||
    current.width !== next.width ||
    current.maxHeight !== next.maxHeight
  ) {
    return false
  }
  if (current.side === 'below' && next.side === 'below') return current.top === next.top
  if (current.side === 'above' && next.side === 'above') return current.bottom === next.bottom
  return false
}
