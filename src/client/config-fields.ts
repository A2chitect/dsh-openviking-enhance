/**
 * The Configure form's field tables, as data.
 *
 * Kept apart from the component so `test/config-ops.test.mjs` can drive the real
 * table through `configOps` without rendering anything: the table is what decides
 * which staged control becomes a `set`/`unset` and with which type, and a control
 * missing from it would be staged and then silently dropped on save. Nothing here
 * is React — the component only renders these rows.
 *
 * Three kinds of control live here:
 *
 *  - the connection text fields the host half reads;
 *  - the interface switches (booleans, staged as `'true'`/`'false'`);
 *  - the memory-sources placement (an enum of the two layouts).
 */

import type { ConfigOpField } from './config-ops.ts'
import { RECALL_EXPLAIN_PLACEMENTS, type RecallExplainPlacement } from './feature-toggles.ts'

/** One host-read configuration text field. */
export interface FieldSpec {
  readonly key: string
  readonly label: string
  readonly hint: string
  readonly placeholder?: string
  readonly secret?: boolean
  readonly numeric?: boolean
}

/** The Config fields in the order a person should meet them. */
export const FIELDS: readonly FieldSpec[] = [
  {
    key: 'endpoint',
    label: 'config.endpoint',
    hint: 'config.endpointHint',
    placeholder: 'http://127.0.0.1:1933',
  },
  { key: 'apiKey', label: 'config.apiKey', hint: 'config.apiKeyHint', secret: true },
  { key: 'account', label: 'config.account', hint: 'config.accountHint' },
  { key: 'user', label: 'config.user', hint: 'config.userHint' },
  { key: 'studioPath', label: 'config.studioPath', hint: 'config.studioPathHint', placeholder: '/studio/' },
  { key: 'cacheTtlMs', label: 'config.cacheTtl', hint: 'config.cacheTtlHint', numeric: true, placeholder: '2500' },
  { key: 'recallCacheTtlMs', label: 'config.recallCacheTtl', hint: 'config.recallCacheTtlHint', numeric: true, placeholder: '15000' },
]

/** One client-only interface switch. */
export interface ToggleSpec {
  readonly key: string
  readonly label: string
  readonly hint: string
}

/**
 * The interface switches, in the order they appear inside the left sidebar, the
 * composer and the right sidebar. Their Config keys match
 * `feature-toggles.ts`'s `FEATURE_CONFIG_FIELDS`, and their values are staged as
 * the strings `'true'`/`'false'` (see `config-ops.ts`).
 */
export const FEATURE_TOGGLES: readonly ToggleSpec[] = [
  {
    key: 'showSidebarEntry',
    label: 'config.showSidebarEntry',
    hint: 'config.showSidebarEntryHint',
  },
  {
    key: 'showCommitStatus',
    label: 'config.showCommitStatus',
    hint: 'config.showCommitStatusHint',
  },
  {
    key: 'showRecallPanel',
    label: 'config.showRecallPanel',
    hint: 'config.showRecallPanelHint',
  },
  {
    key: 'showRecallExplain',
    label: 'config.showRecallExplain',
    hint: 'config.showRecallExplainHint',
  },
  {
    key: 'showHealthPanel',
    label: 'config.showHealthPanel',
    hint: 'config.showHealthPanelHint',
  },
]

/**
 * The placement choice: which of the two layouts the memory-sources entry uses.
 *
 * It is an enum, not a switch — both layouts are first-class, and the 0.3.0 row
 * is the default — so it is edited with a select instead of a checkbox. The
 * staged strings are exactly the Config enum's values; `config-ops.ts` refuses
 * anything else before a write leaves.
 */
export const PLACEMENT_KEY = 'recallExplainPlacement'
export const PLACEMENT_SPEC = {
  key: PLACEMENT_KEY,
  label: 'config.recallExplainPlacement',
  hint: 'config.recallExplainPlacementHint',
} as const

export const PLACEMENT_OPTIONS: readonly { readonly value: RecallExplainPlacement; readonly label: string }[] =
  RECALL_EXPLAIN_PLACEMENTS.map((value) => ({
    value,
    label: value === 'actions' ? 'config.placement.actions' : 'config.placement.turnTail',
  }))

/** Every field `configOps` has to understand, text, switches and the choice alike. */
export const CONFIG_OP_FIELDS: readonly ConfigOpField[] = [
  ...FIELDS.map((field) => ({ key: field.key, numeric: field.numeric === true })),
  ...FEATURE_TOGGLES.map((toggle) => ({ key: toggle.key, boolean: true })),
  { key: PLACEMENT_KEY, enum: RECALL_EXPLAIN_PLACEMENTS },
]

/** Every labelled control, for wording a refused write. */
export const LABELLED_FIELDS: readonly { readonly key: string; readonly label: string }[] = [
  ...FIELDS,
  ...FEATURE_TOGGLES,
  PLACEMENT_SPEC,
]
