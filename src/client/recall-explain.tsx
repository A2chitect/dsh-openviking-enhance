/**
 * The per-turn "memory sources" entry, in either of its two placements.
 *
 * The entry has two faces over one implementation:
 *
 *  - **turnTail** (the default, and the 0.3.0 layout) — mounted into
 *    `conversation.chat.turnTail`, a list slot rendered once under a completed
 *    turn; the trigger owns a row and the card opens under it.
 *  - **actions** — mounted into `conversation.chat.assistant-actions`, a list
 *    slot rendered inside the native copy/like/branch action row for one
 *    finalized assistant message; the trigger is a labeled chip there and the
 *    core card opens as a floating layer (a portal to `document.body`, positioned
 *    against the chip, because the transcript's scroll container would clip it).
 *    On a narrow window the chip has no room to be useful, so the same window
 *    falls back to the `turnTail` row — one face is always visible, never both.
 *
 * Both faces share `useRecallExplain` (the replay request and its lifecycle) and
 * `ExplainCard` (the markup), so the two layouts cannot drift apart. The
 * deliberate choices from 0.3.0 still hold:
 *
 *  - **The prompt comes from the turn, not the session.** The Chat standard kit
 *    hands these slots a `useChat` selector hook, so the turn's own user message
 *    is available without replacing the message renderer (which the roadmap
 *    explicitly avoids). A turn with no human prompt renders nothing. In the
 *    `actions` placement the slot only says which message it is, so the owning
 *    turn is resolved from the Chat snapshot (`turnForMessage`).
 *  - **The answer says it is a replay.** DSH does not retain the memory plugin's
 *    injected block, so the host repeats the same context request under the
 *    session's current state. The card says so, and shows the server-assembled
 *    block it would inject, rather than pretending those numbers are historical.
 *  - **Nothing is fetched until the card is opened**, in both placements: the
 *    chip's count appears only after a first open, and no request is made on
 *    mount.
 */
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { CSSProperties, Ref } from 'react'
import { createPortal } from 'react-dom'
import type { PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import type { TurnTailChatData, UseChat } from '@deepseek-ai/dsh-client-ui-chat/client'
import type {
  RecallExplainEntry,
  RecallExplainStats,
  RecallExplanation,
} from '../shared/protocol.ts'
import { fetchRecallExplain } from './host-api.ts'
import { noticeText, t } from './locale.ts'
import { OpenVikingIcon } from './openviking-icon.tsx'
import { popoverBox, popoverStyle, samePopoverBox, type PopoverBox } from './explain-popover.ts'

/** Props a `conversation.chat.turnTail` occupant receives, plus our inject face. */
export type RecallExplainProps = PropsRuntime<'conversation.chat.turnTail'> & {
  sessionId: string
  /** Chat's standard selector hook, delivered with the slot's session kit. */
  useChat: UseChat
  /** Open the full recall tab, for the case where explanation is not enough. */
  openRecall?: () => void
}

/** Props a `conversation.chat.assistant-actions` occupant receives, plus our inject face. */
export type RecallExplainActionProps = PropsRuntime<'conversation.chat.assistant-actions'> & {
  sessionId: string
  /** Chat's standard selector hook, delivered with the slot's session kit. */
  useChat: UseChat
  /** Open the full recall tab from the floating card. */
  openRecall?: () => void
}

/**
 * The explanation's `RecallEffectiveSettings` names four fields differently from
 * the Doctor's snapshot; borrowing the Doctor namespace without this map would
 * render `doctor.effective.dedupTurns` and friends.
 */
const RECALL_EFFECTIVE_LABELS: Record<string, string> = {
  dedupTurns: 'doctor.effective.recallDedupTurns',
  queryExpansion: 'doctor.effective.recallQueryExpansion',
  rewrite: 'doctor.effective.recallRewrite',
  peerScope: 'doctor.effective.recallPeerScope',
}

const BUCKET_KEYS: Record<string, string> = {
  memories: 'recall.bucket.memories',
  resources: 'recall.bucket.resources',
  skills: 'recall.bucket.skills',
}

/** The turn's initiating user prompt, from the Chat snapshot. Empty when none. */
export function turnPrompt(snapshot: {
  locations: { getTurn(turn: number): readonly string[] }
  nodes: { get(key: string): { kind?: string; data?: unknown } | undefined }
}, turn: number): string {
  const keys = snapshot.locations.getTurn(turn)
  for (const key of keys) {
    const node = snapshot.nodes.get(key)
    // A Chat view node wraps the raw Conversation node in `data`; the user row's
    // kind is the raw kind (`user`), and its content lives in `data.content`.
    if (node?.kind !== 'user') continue
    const data = node.data
    if (data === null || typeof data !== 'object') continue
    const text = textOfBlocks((data as { content?: unknown }).content)
    if (text.length > 0) return text
  }
  return ''
}

/**
 * The turn whose closing assistant message is `messageId`, from the Chat
 * snapshot.
 *
 * The `assistant-actions` slot is owner-lettered with the durable message id of
 * the finalized assistant message it belongs to; the memory-sources entry is
 * per turn, so the owning `turn-tail` node is the bridge. The slot is rendered
 * BY that node in the current framework, so exactly one node matches for any
 * live occurrence; a missing match returns `undefined` and the chip renders
 * nothing rather than guessing at a turn.
 */
function turnForMessage(
  snapshot: { nodes: { values(): readonly { kind?: string; data?: unknown }[] } },
  messageId: string,
): number | undefined {
  for (const node of snapshot.nodes.values()) {
    if (node.kind !== 'turn-tail') continue
    const data = node.data as TurnTailChatData | null | undefined
    if (data?.closing?.finalNode.messageId === messageId) return data.turn
  }
  return undefined
}

/**
 * The closing assistant message id of one turn, from the Chat snapshot.
 *
 * The `actions` placement's chip exists only for a turn whose closing assistant
 * message has an id: the framework renders `conversation.chat.assistant-actions`
 * from that message's turn-tail node, and renders no action row at all when the
 * turn closed without one (an error gap, an interrupted turn, a reply with no
 * text). The fallback row uses this selector to keep the entry for exactly those
 * turns instead of losing it on a wide window.
 */
function turnTailMessageId(
  snapshot: { nodes: { values(): readonly { kind?: string; data?: unknown }[] } },
  turn: number,
): string | undefined {
  for (const node of snapshot.nodes.values()) {
    if (node.kind !== 'turn-tail') continue
    const data = node.data as TurnTailChatData | null | undefined
    if (data?.turn !== turn) continue
    return data.closing?.finalNode.messageId
  }
  return undefined
}

function textOfBlocks(blocks: unknown): string {
  if (!Array.isArray(blocks)) return ''
  const parts: string[] = []
  for (const block of blocks) {
    if (block === null || typeof block !== 'object') continue
    const candidate = block as { type?: unknown; text?: unknown }
    if (candidate.type === 'text' && typeof candidate.text === 'string') parts.push(candidate.text)
  }
  return parts.join('\n').trim()
}

function fileName(uri: string): string {
  const cut = uri.lastIndexOf('/')
  return cut === -1 ? uri : uri.slice(cut + 1)
}

function scoreTone(score: number): string {
  if (score >= 0.8) return 'ove-recall-score-high'
  if (score >= 0.7) return 'ove-recall-score-mid'
  return 'ove-recall-score-low'
}

function metricsOf(explanation: RecallExplanation): Array<{ label: string; value: string }> {
  const stats = explanation.stats
  const metrics: Array<{ label: string; value: string }> = []
  metrics.push({ label: t('explain.mode'), value: explanation.mode === 'context' ? t('explain.mode.context') : t('explain.mode.search') })
  metrics.push({ label: t('explain.latency'), value: `${explanation.latencyMs} ms` })
  if (stats?.usedTokens != null || stats?.maxTokens != null) {
    metrics.push({
      label: t('explain.budget'),
      value: `${stats?.usedTokens ?? '?'} / ${stats?.maxTokens ?? '?'} tokens`,
    })
  }
  if (stats?.deduped != null) metrics.push({ label: t('explain.deduped'), value: String(stats.deduped) })
  if (stats?.dedup?.status != null) {
    metrics.push({ label: t('explain.dedup'), value: `${stats.dedup.status}${stats.dedup.turns != null ? ` · ${stats.dedup.turns} turns` : ''}` })
  }
  if (stats?.peerScope != null) metrics.push({ label: t('explain.peerScope'), value: stats.peerScope })
  if (stats?.queryExpansion != null) metrics.push({ label: t('explain.expansion'), value: stats.queryExpansion })
  if (stats?.excluded != null) metrics.push({ label: t('explain.excluded'), value: String(stats.excluded) })
  if (stats?.dropped != null) metrics.push({ label: t('explain.dropped'), value: String(stats.dropped) })
  return metrics
}

// ---------------------------------------------------------------------------
// Narrow-window detection
// ---------------------------------------------------------------------------

/**
 * The viewport width below which the `actions` chip gives way to the inline
 * row. One query is read by both faces, so they cannot disagree.
 */
const NARROW_VIEWPORT_QUERY = '(max-width: 639px)'

/**
 * The cached `MediaQueryList`.
 *
 * Cached so both faces subscribe to the same object and read the same
 * `matches` value at every render — that equality is what guarantees the two
 * placements never show an entry at the same time while the window is resized.
 * A composition without `matchMedia` (or a server render) is simply "wide",
 * which is the placement's normal state.
 */
let narrowQuery: MediaQueryList | null | undefined

function mediaQuery(): MediaQueryList | null {
  if (narrowQuery !== undefined) return narrowQuery
  try {
    narrowQuery =
      typeof window !== 'undefined' && typeof window.matchMedia === 'function'
        ? window.matchMedia(NARROW_VIEWPORT_QUERY)
        : null
  } catch {
    narrowQuery = null
  }
  return narrowQuery
}

function narrowSnapshot(): boolean {
  const query = mediaQuery()
  return query !== null && query.matches
}

function subscribeNarrow(onChange: () => void): () => void {
  const query = mediaQuery()
  if (query === null) return () => {}
  if (typeof query.addEventListener === 'function') {
    query.addEventListener('change', onChange)
    return () => query.removeEventListener('change', onChange)
  }
  // Safari before 14 only has the deprecated pair; a missing one must not throw.
  const legacy = query as unknown as {
    addListener?: (listener: () => void) => void
    removeListener?: (listener: () => void) => void
  }
  if (typeof legacy.addListener !== 'function') return () => {}
  legacy.addListener(onChange)
  return () => legacy.removeListener?.(onChange)
}

/**
 * Whether the window is narrow enough that the action-row chip gives way to the
 * inline row.
 *
 * `useSyncExternalStore` (rather than a mount effect) makes the very first paint
 * already correct and every change synchronous in both faces, so a resize never
 * leaves the inline trigger and the chip mounted together.
 *
 * @returns `true` on a narrow viewport.
 */
function useNarrowViewport(): boolean {
  return useSyncExternalStore(subscribeNarrow, narrowSnapshot, narrowSnapshot)
}

// ---------------------------------------------------------------------------
// The replay request
// ---------------------------------------------------------------------------

/** The request/expansion state both placements share. */
interface ExplainController {
  readonly open: boolean
  readonly setOpen: (open: boolean) => void
  readonly loading: boolean
  readonly explanation: RecallExplanation | null
  readonly error: string | null
  readonly expanded: string | null
  readonly toggleEntry: (uri: string) => void
  readonly load: (fresh: boolean) => void
}

/**
 * The replay request and the card's open state, shared by both placements.
 *
 * The card is opened by the user, never by mount, and closing it aborts a replay
 * still in flight. `identity` is the owning turn: a fork or an edited message can
 * change the prompt under the same component, and a new turn must not show the
 * previous turn's answer.
 */
function useRecallExplain(sessionId: string, prompt: string, identity: number): ExplainController {
  const [open, setOpen] = useState(false)
  const [loading, setLoading] = useState(false)
  const [explanation, setExplanation] = useState<RecallExplanation | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [expanded, setExpanded] = useState<string | null>(null)
  const generation = useRef(0)
  const controllerRef = useRef<AbortController | null>(null)

  const load = useCallback(
    async (fresh: boolean) => {
      if (prompt.length === 0) return
      const ticket = (generation.current += 1)
      controllerRef.current?.abort()
      const controller = new AbortController()
      controllerRef.current = controller
      setLoading(true)
      try {
        const answer = await fetchRecallExplain(sessionId, prompt, {
          source: 'turn',
          fresh,
          signal: controller.signal,
        })
        if (ticket !== generation.current) return
        // `host-api` reports an abort as `{ok:false,error:'aborted'}` rather than
        // rejecting; closing the card must not surface that as a failed replay.
        if (controller.signal.aborted) return
        if (answer.ok) {
          setExplanation(answer.explanation)
          setError(null)
        } else {
          setError(answer.error)
        }
      } catch (problem) {
        if (ticket !== generation.current || controller.signal.aborted) return
        setError(problem instanceof Error ? problem.message : String(problem))
      } finally {
        if (ticket === generation.current) setLoading(false)
      }
    },
    [prompt, sessionId],
  )

  // A new turn or prompt invalidates the old answer; the component is keyed per
  // turn in practice, but a fork or an edited message can change the prompt.
  useEffect(() => {
    setExplanation(null)
    setError(null)
    setOpen(false)
    setExpanded(null)
    generation.current += 1
    controllerRef.current?.abort()
    controllerRef.current = null
    return () => {
      controllerRef.current?.abort()
      controllerRef.current = null
    }
  }, [sessionId, identity, prompt])

  useEffect(() => {
    if (open && explanation === null && error === null && !loading) void load(false)
  }, [open, explanation, error, loading, load])

  // Closing the card is a user action: do not keep a long replay running in the
  // background just because the component is still mounted for its trigger.
  useEffect(() => {
    if (open) return
    controllerRef.current?.abort()
    controllerRef.current = null
  }, [open])

  const toggleEntry = useCallback((uri: string) => {
    setExpanded((current) => (current === uri ? null : uri))
  }, [])

  return { open, setOpen, loading, explanation, error, expanded, toggleEntry, load }
}

// ---------------------------------------------------------------------------
// The card (shared markup, both placements)
// ---------------------------------------------------------------------------

export interface ExplainCardProps {
  /** The turn prompt the replay was run for. */
  readonly prompt: string
  readonly loading: boolean
  readonly explanation: RecallExplanation | null
  readonly error: string | null
  /** The URI whose entry is expanded, or `null`. */
  readonly expanded: string | null
  readonly onToggleEntry: (uri: string) => void
  /** Replay again, skipping the host's cache. */
  readonly onRerun: () => void
  /** Replay after a failure. */
  readonly onRetry: () => void
  readonly onClose: () => void
  readonly openRecall?: (() => void) | undefined
  /** The floating layout focuses the close control when it opens. */
  readonly closeRef?: Ref<HTMLButtonElement> | undefined
}

/**
 * The explanation card's markup, identical in both placements.
 *
 * Exported (like the diff browser) so the server-rendered component tests can
 * pin its content without a browser: the floating layer is a portal, which the
 * server renderer cannot render at all.
 */
export function ExplainCard(props: ExplainCardProps) {
  const groups = new Map<string, RecallExplainEntry[]>()
  for (const entry of props.explanation?.entries ?? []) {
    const list = groups.get(entry.bucket)
    if (list === undefined) groups.set(entry.bucket, [entry])
    else list.push(entry)
  }
  const shown = props.explanation?.entries.length ?? 0

  return (
    <div className="ove-explain-card" role="dialog" aria-label={t('explain.title')}>
      <div className="ove-explain-head">
        <span className="ove-explain-heading">{t('explain.title')}</span>
        <span className="ove-explain-head-actions">
          <button type="button" className="ove-explain-icon" title={t('explain.rerun')} onClick={props.onRerun} disabled={props.loading}>
            ↻
          </button>
          <button ref={props.closeRef} type="button" className="ove-explain-icon" title={t('explain.close')} onClick={props.onClose}>
            ✕
          </button>
        </span>
      </div>
      <p className="ove-explain-note">{t('explain.replayNote')}</p>
      <div className="ove-explain-query" title={props.prompt}>
        <span className="ove-explain-query-label">{t('explain.query')}</span>
        <span className="ove-explain-query-text">{props.prompt}</span>
      </div>

      {props.loading && props.explanation === null && <p className="ove-explain-status">{t('explain.loading')}</p>}
      {props.error !== null && (
        <p className="ove-explain-error">
          {t('explain.failed', { error: props.error })}{' '}
          <button type="button" className="ove-explain-link" onClick={props.onRetry}>
            {t('explain.retry')}
          </button>
        </p>
      )}

      {props.explanation !== null && (
        <>
          <div className="ove-explain-metrics">
            {metricsOf(props.explanation).map((metric) => (
              <span className="ove-explain-metric" key={metric.label}>
                <span className="ove-explain-metric-label">{metric.label}</span>
                <span className="ove-explain-metric-value">{metric.value}</span>
              </span>
            ))}
          </div>

          {shown === 0 ? (
            <p className="ove-explain-status">{t('explain.empty')}</p>
          ) : (
            <div className="ove-explain-groups">
              {[...groups.entries()].map(([bucket, entries]) => (
                <section key={bucket}>
                  <div className="ove-explain-group">
                    <span>{t(BUCKET_KEYS[bucket] ?? bucket)}</span>
                    <span className="ove-explain-group-count">{entries.length}</span>
                  </div>
                  {entries.map((entry) => (
                    <ExplainEntry
                      key={entry.uri}
                      entry={entry}
                      open={props.expanded === entry.uri}
                      onToggle={() => props.onToggleEntry(entry.uri)}
                    />
                  ))}
                </section>
              ))}
            </div>
          )}

          {props.explanation.effective !== null && (
            <details className="ove-explain-details">
              <summary>{t('explain.effective')}</summary>
              <dl className="ove-explain-stats">
                {Object.entries(props.explanation.effective)
                  .filter(([, value]) => value !== null)
                  .map(([key, value]) => (
                    <div className="ove-explain-stat" key={key}>
                      <dt>{t(RECALL_EFFECTIVE_LABELS[key] ?? `doctor.effective.${key}`)}</dt>
                      <dd>{String(value)}</dd>
                    </div>
                  ))}
              </dl>
            </details>
          )}
          {props.explanation.stats !== null && (
            <details className="ove-explain-details">
              <summary>{t('explain.accounting')}</summary>
              <StatsTable stats={props.explanation.stats} />
            </details>
          )}
          {props.explanation.plan !== null && (
            <details className="ove-explain-details">
              <summary>{t('explain.plan')}</summary>
              <pre>{props.explanation.plan}</pre>
            </details>
          )}
          {props.explanation.rendered !== null && (
            <details className="ove-explain-details">
              <summary>{t('explain.raw')}</summary>
              <pre>{props.explanation.rendered}</pre>
              {props.explanation.renderedTruncated && <p className="ove-explain-hint">{t('explain.truncated')}</p>}
            </details>
          )}
          {props.explanation.warnings.length > 0 && (
            <div className="ove-explain-warnings">
              {props.explanation.warnings.map((warning, index) => (
                <div key={`${warning.code}-${index}`}>{noticeText(warning)}</div>
              ))}
            </div>
          )}
          {props.openRecall !== undefined && (
            <button type="button" className="ove-explain-link" onClick={props.openRecall}>
              {t('explain.openRecall')}
            </button>
          )}
        </>
      )}
    </div>
  )
}

// ---------------------------------------------------------------------------
// Placement 1: the turn-tail row (default, and the narrow-window fallback)
// ---------------------------------------------------------------------------

export function RecallExplainTail(props: RecallExplainProps) {
  const { sessionId, turn, useChat } = props
  const prompt = useChat((snapshot) => turnPrompt(snapshot, turn.turn))
  const explain = useRecallExplain(sessionId, prompt, turn.turn)

  if (prompt.length === 0) return null

  return (
    <div className="ove-explain" data-dsh-plugin="openviking-enhance-recall">
      <button
        type="button"
        className={`ove-explain-trigger${explain.open ? ' ove-explain-trigger-open' : ''}`}
        aria-expanded={explain.open}
        onClick={() => explain.setOpen(!explain.open)}
      >
        <OpenVikingIcon size={12} strokeWidth={1} />
        <span>{t('explain.label')}</span>
        {explain.explanation !== null && (
          <span className="ove-explain-trigger-count">{t('explain.count', { count: explain.explanation.entries.length })}</span>
        )}
        <span className="ove-explain-caret" aria-hidden="true">
          {explain.open ? '▾' : '▸'}
        </span>
      </button>
      {explain.open ? (
        <ExplainCard
          prompt={prompt}
          loading={explain.loading}
          explanation={explain.explanation}
          error={explain.error}
          expanded={explain.expanded}
          onToggleEntry={explain.toggleEntry}
          onRerun={() => void explain.load(true)}
          onRetry={() => void explain.load(true)}
          onClose={() => explain.setOpen(false)}
          openRecall={props.openRecall}
        />
      ) : null}
    </div>
  )
}

/**
 * The `turnTail` occupant used by the `actions` placement: the 0.3.0 row.
 *
 * It draws in two cases, and only those:
 *
 *  - **a narrow window** — the chip has no room there, so the row is the entry;
 *  - **a turn with no chip seat, even on a wide window** — the framework renders
 *    the action row (and therefore our chip) only from a finalized closing
 *    assistant message with a message id. A turn that ended in an error, was
 *    interrupted, or produced no reply text has no action row, so the row keeps
 *    the 0.3.0 entry for it instead of silently losing it (the count/behaviour of
 *    0.3.0 is preserved for those turns).
 *
 * The gate is here rather than as a prop on `RecallExplainTail` so a wide window
 * with a normal turn does not even mount the row's `useChat` selectors.
 */
export function RecallExplainFallbackTail(props: RecallExplainProps) {
  const narrow = useNarrowViewport()
  const chipMessageId = props.useChat((snapshot) => turnTailMessageId(snapshot, props.turn.turn))
  return narrow || chipMessageId === undefined ? <RecallExplainTail {...props} /> : null
}

// ---------------------------------------------------------------------------
// Placement 2: the native action row chip + floating card
// ---------------------------------------------------------------------------

function viewportSize(): { width: number; height: number } {
  return {
    width: typeof window === 'undefined' ? 0 : window.innerWidth,
    height: typeof window === 'undefined' ? 0 : window.innerHeight,
  }
}

/**
 * The labeled chip in the native action row, and its floating card.
 *
 * The chip is one more control in a row that already owns hover-reveal and 28px
 * metrics, so it imitates that rhythm with its own class names (the framework's
 * are hashed module classes — depending on them would be depending on a build
 * detail). The card is portalled to `document.body` and positioned from the
 * chip's rect: rendered in place it would be clipped by the transcript's scroll
 * container.
 *
 * Lazy by design: the count on the chip and the card's content only exist after
 * the first open, so mounting the chip makes no request at all. Closing aborts an
 * in-flight replay (see `useRecallExplain`).
 */
export function RecallExplainAction(props: RecallExplainActionProps) {
  const { sessionId, useChat } = props
  const messageId = String(props.messageId)
  const narrow = useNarrowViewport()
  // Two selectors, both stable across renders: the owning turn first, then the
  // turn's prompt. The chip renders nothing until both resolve, which is the
  // graceful answer to a message the snapshot no longer carries (a fork, a
  // cleared transcript): there is no plausible turn to explain.
  const turn = useChat((snapshot) => turnForMessage(snapshot, messageId))
  const prompt = useChat((snapshot) => (turn === undefined ? '' : turnPrompt(snapshot, turn)))
  const explain = useRecallExplain(sessionId, prompt, turn ?? -1)

  const chipRef = useRef<HTMLButtonElement | null>(null)
  const layerRef = useRef<HTMLDivElement | null>(null)
  const closeRef = useRef<HTMLButtonElement | null>(null)
  /** Whether the open layer has already taken focus once (see the focus effect). */
  const focusArmed = useRef(false)
  const [box, setBox] = useState<PopoverBox | null>(null)

  const setOpen = explain.setOpen
  const close = useCallback(() => {
    setOpen(false)
    setBox(null)
    // Return focus to the control that opened the layer. A pointer user sees no
    // difference; a keyboard user would otherwise be dropped at the document.
    chipRef.current?.focus?.()
  }, [setOpen])

  /** The layer's box for the chip's current position and the window's size. */
  const measure = useCallback((): PopoverBox | null => {
    const chip = chipRef.current
    if (chip === null) return null
    return popoverBox(chip.getBoundingClientRect(), viewportSize())
  }, [])

  const open = () => {
    setBox(measure())
    setOpen(true)
  }

  // The layer is anchored to a control inside a scrolling transcript, so it has
  // to follow the chip when the window resizes or the transcript scrolls. Two
  // things keep that from turning into churn:
  //
  //  - a scroll that originates inside the layer's own list is ignored: the
  //    layer's position does not depend on its content's scroll offset, and
  //    re-rendering the card on it would be pointless;
  //  - a measurement that resolves to the same box does not call `setBox` at all
  //    (see `samePopoverBox`), so scrolling the transcript pixels that leave the
  //    chip in place cannot re-render the open card.
  useEffect(() => {
    if (!explain.open) return
    const update = (event?: Event) => {
      const target = event?.target
      if (target instanceof Node && layerRef.current?.contains(target) === true) return
      const next = measure()
      if (next === null) return
      setBox((current) => (current !== null && samePopoverBox(current, next) ? current : next))
    }
    update()
    const onScroll = (event: Event) => update(event)
    const onResize = () => update()
    window.addEventListener('resize', onResize)
    // Scroll does not bubble, so listen in the capture phase: any scrollable
    // ancestor of the chip is covered.
    window.addEventListener('scroll', onScroll, true)
    return () => {
      window.removeEventListener('resize', onResize)
      window.removeEventListener('scroll', onScroll, true)
    }
  }, [explain.open, measure])

  // Modal-ish dismissal without a scrim: Escape, or a press outside both the
  // layer and its trigger. Capture phase so a handler inside the transcript does
  // not swallow the key first.
  useEffect(() => {
    if (!explain.open) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopPropagation()
      close()
    }
    const onPointerDown = (event: MouseEvent) => {
      const target = event.target as Node | null
      if (target === null) return
      if (layerRef.current?.contains(target) === true) return
      if (chipRef.current?.contains(target) === true) return
      close()
    }
    document.addEventListener('keydown', onKeyDown, true)
    document.addEventListener('mousedown', onPointerDown, true)
    return () => {
      document.removeEventListener('keydown', onKeyDown, true)
      document.removeEventListener('mousedown', onPointerDown, true)
    }
  }, [explain.open, close])

  // Focus enters the layer ONCE, when it opens; `close` is what returns it to the
  // chip. The guard is load-bearing: `box` changes on every scroll that moves the
  // chip, and an unguarded focus effect would snatch focus back to the close
  // control each time (the bug this ref exists for). It also means a box update
  // that arrives after the first paint still focuses the card when it mounts.
  useEffect(() => {
    if (!explain.open) {
      focusArmed.current = false
      return
    }
    if (focusArmed.current) return
    const closeControl = closeRef.current
    if (closeControl === null) return
    focusArmed.current = true
    closeControl.focus?.()
  }, [explain.open, box])

  if (narrow) return null
  if (turn === undefined || prompt.length === 0) return null

  const count = explain.explanation?.entries.length ?? null
  // The chip shows the mark, the localized label and — once a card has been
  // opened and an answer exists — the recalled count. The count only appears
  // after that first open because the fetch is lazy; the accessible name and
  // tooltip carry it too once it exists, so a screen reader hears
  // "Memory sources, 3 recalled" rather than just the visible text.
  const label = count === null ? t('explain.label') : t('explain.chipLabel', { count })
  const layerStyle: CSSProperties = box === null ? {} : popoverStyle(box)

  return (
    <span className="ove-explain-chip-wrap" data-dsh-plugin="openviking-enhance-recall">
      <button
        ref={chipRef}
        type="button"
        className={`ove-explain-chip${explain.open ? ' ove-explain-chip-open' : ''}`}
        aria-expanded={explain.open}
        aria-haspopup="dialog"
        aria-label={label}
        title={label}
        onClick={() => (explain.open ? close() : open())}
      >
        <OpenVikingIcon size={15} strokeWidth={1} />
        <span className="ove-explain-chip-label">{t('explain.label')}</span>
        {count !== null && (
          <span className="ove-explain-chip-count" aria-hidden="true">
            {count}
          </span>
        )}
      </button>
      {explain.open && box !== null && typeof document !== 'undefined'
        ? createPortal(
            <div
              ref={layerRef}
              className="ove-explain-popover"
              data-dsh-plugin="openviking-enhance-recall"
              style={layerStyle}
            >
              <ExplainCard
                prompt={prompt}
                loading={explain.loading}
                explanation={explain.explanation}
                error={explain.error}
                expanded={explain.expanded}
                onToggleEntry={explain.toggleEntry}
                onRerun={() => void explain.load(true)}
                onRetry={() => void explain.load(true)}
                onClose={close}
                openRecall={props.openRecall}
                closeRef={closeRef}
              />
            </div>,
            document.body,
          )
        : null}
    </span>
  )
}

// ---------------------------------------------------------------------------
// The card's pieces
// ---------------------------------------------------------------------------

function ExplainEntry({ entry, open, onToggle }: { entry: RecallExplainEntry; open: boolean; onToggle: () => void }) {
  const tags = [
    ...new Set(
      [entry.category, entry.detail === null ? '' : entry.detail, entry.origin === null ? '' : entry.origin, ...entry.tags].filter(
        (tag) => tag.length > 0,
      ),
    ),
  ]
  return (
    <div className={`ove-explain-item${open ? ' ove-explain-item-open' : ''}`}>
      <button type="button" className="ove-explain-row" onClick={onToggle}>
        <span className="ove-explain-line">
          <span className="ove-explain-title" title={entry.uri}>
            {fileName(entry.uri)}
          </span>
          <span className={`ove-explain-score ${scoreTone(entry.score)}`}>{entry.score.toFixed(2)}</span>
          <span className="ove-explain-caret">{open ? '▾' : '▸'}</span>
        </span>
        {!open && <span className="ove-explain-uri-line">{entry.uri}</span>}
        {!open && entry.abstract.length > 0 && <span className="ove-explain-abstract">{entry.abstract}</span>}
        {!open && tags.length > 0 && (
          <span className="ove-explain-tags">
            {tags.map((tag) => (
              <span className="ove-explain-tag" key={tag}>
                {tag}
              </span>
            ))}
          </span>
        )}
      </button>
      {open && (
        <div className="ove-explain-detail">
          <span className="ove-explain-uri">{entry.uri}</span>
          {tags.length > 0 && (
            <span className="ove-explain-tags">
              {tags.map((tag) => (
                <span className="ove-explain-tag" key={tag}>
                  {tag}
                </span>
              ))}
            </span>
          )}
          {entry.abstract.length > 0 ? <pre>{entry.abstract}</pre> : <p className="ove-explain-hint">{t('explain.noText')}</p>}
        </div>
      )}
    </div>
  )
}

function StatsTable({ stats }: { stats: RecallExplainStats }) {
  const rows: Array<[string, string]> = []
  for (const [key, value] of Object.entries(stats.searched)) rows.push([t('explain.searched', { category: key }), String(value)])
  for (const [key, value] of Object.entries(stats.quotas)) rows.push([t('explain.quota', { category: key }), String(value)])
  for (const [key, value] of Object.entries(stats.tierCounts)) rows.push([t('explain.tier', { tier: key }), String(value)])
  for (const [key, value] of Object.entries(stats.origins)) rows.push([t('explain.origin', { origin: key }), String(value)])
  if (stats.candidates != null) rows.push([t('explain.candidates'), String(stats.candidates)])
  if (stats.returned != null) rows.push([t('explain.returned'), String(stats.returned)])
  if (stats.plannedQueries.length > 0) rows.push([t('explain.planned'), stats.plannedQueries.join(' · ')])
  if (stats.rewrite != null) rows.push([t('explain.rewrite'), stats.rewrite])
  if (stats.scoreThreshold != null) rows.push([t('explain.threshold'), String(stats.scoreThreshold)])
  for (const [key, value] of Object.entries(stats.fill ?? {})) rows.push([t('explain.fill', { key }), String(value)])
  return (
    <dl className="ove-explain-stats">
      {rows.map(([label, value], index) => (
        <div className="ove-explain-stat" key={`${label}-${index}`}>
          <dt>{label}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  )
}
