/**
 * The plugin's interface switches and client-only placement, read live from the
 * settings form.
 *
 * The values live in the host `Config` as `.volatile()` fields and are edited on
 * the Plugins page; this module is how the browser half hears about an edit. It
 * deliberately owns no React state: `watchUiSettings` is a subscription, and
 * `index.tsx` turns each emission into slot registrations or their disposal.
 *
 * Two rules make the wiring upgrade-safe:
 *
 *  - **The settings service is optional.** A composition without
 *    `@deepseek-ai/dsh-client-ui-settings` (or a Host that serves no form for
 *    this entry) must keep the plugin working. Nothing here throws: an absent
 *    service, an unavailable namespace, or a malformed value all fall back to
 *    "show everything, in the 0.3.0 layout", which is what the plugin did before
 *    these settings existed.
 *  - **Only a `ready` snapshot is an answer.** A snapshot that has not arrived
 *    yet is not permission to hide a surface: the initial mount happens with
 *    the defaults, and a later answer with `false` disposes the surface then.
 */
import type { ConfigForm } from '@deepseek-ai/dsh-client-ui-settings/client'
import type { ClientContext } from './slot-service.ts'

/** Which surfaces the plugin currently draws. */
export interface FeatureFlags {
  /** The Studio entry in the left sidebar (and its main panel). */
  readonly sidebarEntry: boolean
  /** The per-session commit status pill under the composer. */
  readonly commitStatus: boolean
  /** The Memory recall tab in the right sidebar. */
  readonly recallPanel: boolean
  /** The per-turn memory-sources tail in the conversation. */
  readonly recallExplain: boolean
  /** The Memory health tab and the Plugins-page health summary. */
  readonly healthPanel: boolean
}

/** The state before any settings answer, and the fallback when there is none. */
export const DEFAULT_FEATURE_FLAGS: FeatureFlags = {
  sidebarEntry: true,
  commitStatus: true,
  recallPanel: true,
  recallExplain: true,
  healthPanel: true,
}

/**
 * The Config field behind each surface.
 *
 * One table, so the watcher and the settings form cannot drift: the form renders
 * the same keys, and a renamed field fails to compile here instead of silently
 * making a switch dead.
 */
export const FEATURE_CONFIG_FIELDS = {
  sidebarEntry: 'showSidebarEntry',
  commitStatus: 'showCommitStatus',
  recallPanel: 'showRecallPanel',
  recallExplain: 'showRecallExplain',
  healthPanel: 'showHealthPanel',
} as const satisfies Record<keyof FeatureFlags, string>

/** The surfaces in the order they are mounted (and reverse order for disposal). */
export const FEATURE_ORDER: readonly (keyof FeatureFlags)[] = [
  'sidebarEntry',
  'commitStatus',
  'recallPanel',
  'recallExplain',
  'healthPanel',
]

/** One boolean, or the default when the field is missing or not a boolean. */
function flagOf(config: Record<string, unknown>, field: string): boolean {
  const value = config[field]
  return typeof value === 'boolean' ? value : true
}

/**
 * Read the five switches out of a settings value.
 *
 * `undefined` (no value yet), a missing field, or a non-boolean all mean "on":
 * hiding a surface is the exceptional state, and it must come from a real
 * `false` the user saved.
 */
export function featureFlagsFrom(value: unknown): FeatureFlags {
  const config = configRecord(value)
  return {
    sidebarEntry: flagOf(config, FEATURE_CONFIG_FIELDS.sidebarEntry),
    commitStatus: flagOf(config, FEATURE_CONFIG_FIELDS.commitStatus),
    recallPanel: flagOf(config, FEATURE_CONFIG_FIELDS.recallPanel),
    recallExplain: flagOf(config, FEATURE_CONFIG_FIELDS.recallExplain),
    healthPanel: flagOf(config, FEATURE_CONFIG_FIELDS.healthPanel),
  }
}

/** A settings value as a plain record; anything else is an empty one. */
function configRecord(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {}
}

/** Whether two flag sets describe the same surfaces. */
export function sameFeatureFlags(left: FeatureFlags, right: FeatureFlags): boolean {
  return (
    left.sidebarEntry === right.sidebarEntry &&
    left.commitStatus === right.commitStatus &&
    left.recallPanel === right.recallPanel &&
    left.recallExplain === right.recallExplain &&
    left.healthPanel === right.healthPanel
  )
}

/**
 * Where the per-turn "memory sources" entry is drawn.
 *
 *  - `turnTail` — the entry owns a row under the completed turn (0.3.0);
 *  - `actions`  — a compact chip inside the native copy/like/branch action row,
 *    opening the same card as a floating layer. A narrow window falls back to
 *    `turnTail`, so this is never a way to lose the entry entirely.
 */
export type RecallExplainPlacement = 'turnTail' | 'actions'

/** The placements the settings form offers, in the order it offers them. */
export const RECALL_EXPLAIN_PLACEMENTS: readonly RecallExplainPlacement[] = ['turnTail', 'actions']

/** The 0.3.0 layout: a row of its own, which is also the no-settings fallback. */
export const DEFAULT_RECALL_EXPLAIN_PLACEMENT: RecallExplainPlacement = 'turnTail'

/** The Config field that carries the placement. */
export const RECALL_EXPLAIN_PLACEMENT_CONFIG_FIELD = 'recallExplainPlacement'

/**
 * Read the placement out of a settings value.
 *
 * Only the literal `'actions'` moves the entry: a missing field, `undefined`, a
 * stale string, or a value from a newer schema all keep the 0.3.0 row, because
 * moving a working entry away from where its user expects it must be an
 * explicit choice.
 */
export function recallExplainPlacementFrom(value: unknown): RecallExplainPlacement {
  return configRecord(value)[RECALL_EXPLAIN_PLACEMENT_CONFIG_FIELD] === 'actions' ? 'actions' : 'turnTail'
}

/** Everything the browser half reads live from the settings form. */
export interface UiSettings {
  readonly flags: FeatureFlags
  readonly recallExplainPlacement: RecallExplainPlacement
}

/** Before the first answer, and whenever there is no settings service. */
export const DEFAULT_UI_SETTINGS: UiSettings = {
  flags: DEFAULT_FEATURE_FLAGS,
  recallExplainPlacement: DEFAULT_RECALL_EXPLAIN_PLACEMENT,
}

/** Read every live setting out of one settings value. */
export function uiSettingsFrom(value: unknown): UiSettings {
  return {
    flags: featureFlagsFrom(value),
    recallExplainPlacement: recallExplainPlacementFrom(value),
  }
}

/** Whether two answers describe the same interface. */
export function sameUiSettings(left: UiSettings, right: UiSettings): boolean {
  return (
    sameFeatureFlags(left.flags, right.flags) &&
    left.recallExplainPlacement === right.recallExplainPlacement
  )
}

/** The slice of the settings domain service this module consumes. */
interface ConfigFormsService {
  get<T>(entryId: string): ConfigForm<T>
}

/**
 * Observe every live setting for as long as the plugin lives.
 *
 * `namespace` is the Loader row id (`openviking-enhance`), which is what DSH
 * serves a row's form under (`plugins.row.config` is keyed by
 * `<package>#<row id>`, and the page hands the row id to `configForms.get`).
 *
 * The callback runs once per distinct state: immediately when a ready snapshot
 * is already held, then after every edit that changes one of the values. The
 * returned disposer removes the listener and the optional service injection.
 */
export function watchUiSettings(
  context: ClientContext,
  namespace: string,
  onChange: (settings: UiSettings) => void,
): () => void {
  let unsubscribe: (() => void) | undefined
  let last: UiSettings | undefined

  const publish = (form: ConfigForm<Record<string, unknown>>): void => {
    const snapshot = form.getSnapshot()
    // A pending or unavailable form is not an answer: keep whatever the caller
    // already drew rather than resetting a hidden surface to visible.
    if (snapshot.status !== 'ready') return
    const next = uiSettingsFrom(snapshot.value)
    if (last !== undefined && sameUiSettings(last, next)) return
    last = next
    onChange(next)
  }

  const handle = context.inject(['configForms'], (scope) => {
    const forms = scope.get('configForms') as ConfigFormsService | undefined
    if (forms === undefined) return

    let form: ConfigForm<Record<string, unknown>>
    try {
      form = forms.get<Record<string, unknown>>(namespace)
    } catch (error) {
      const logger = context.logger
      const detail = error instanceof Error ? error.message : String(error)
      if (typeof logger?.warn === 'function') {
        logger.warn(`[openviking-enhance] settings form unavailable: ${detail}`, error)
      }
      return
    }

    // An earlier callback (the service was replaced) must not leave a listener
    // behind; the framework disposes the previous returned effect, but being
    // explicit here keeps a double emission impossible.
    unsubscribe?.()
    unsubscribe = form.subscribe(() => publish(form))
    publish(form)

    return () => {
      unsubscribe?.()
      unsubscribe = undefined
    }
  })

  return () => {
    try {
      handle.dispose()
    } catch {
      // Disposal is best effort: an unload must not throw.
    }
  }
}

/**
 * Observe only the surface switches.
 *
 * Kept as the narrow face of `watchUiSettings` so a caller that only draws
 * surfaces does not have to know about the placement. There is no production
 * caller any more — `index.tsx` needs both halves — but the function is the
 * documented contract the switch tests are written against.
 */
export function watchFeatureFlags(
  context: ClientContext,
  namespace: string,
  onChange: (flags: FeatureFlags) => void,
): () => void {
  let last: FeatureFlags | undefined
  return watchUiSettings(context, namespace, (settings) => {
    // The broader watcher also speaks when the placement alone changes; this
    // narrow face must not, exactly as it did when it owned the whole callback.
    if (last !== undefined && sameFeatureFlags(last, settings.flags)) return
    last = settings.flags
    onChange(settings.flags)
  })
}
