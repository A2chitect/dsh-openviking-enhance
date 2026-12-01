// The interface switches' own contract, as tests.
//
// `feature-toggles.ts` is what decides whether a surface is drawn, so the two
// rules that keep it safe get pinned here without rendering anything:
//
//  - only a literal `false` hides a surface; a missing field, a malformed value,
//    an absent service or a not-yet-ready snapshot all mean "on", because hiding
//    the plugin's UI is the exceptional state and it hides the way back —
//  - the watcher speaks once per distinct answer: it emits immediately when a
//    ready snapshot is already held, never from a pending one, and not again for
//    an unchanged value.
//
// The live mount/unmount order those answers cause is checked against the built
// bundle in `scripts/smoke-client.mjs`.
import test from 'node:test'
import assert from 'node:assert/strict'

import {
  DEFAULT_FEATURE_FLAGS,
  DEFAULT_RECALL_EXPLAIN_PLACEMENT,
  DEFAULT_UI_SETTINGS,
  FEATURE_CONFIG_FIELDS,
  FEATURE_ORDER,
  RECALL_EXPLAIN_PLACEMENTS,
  RECALL_EXPLAIN_PLACEMENT_CONFIG_FIELD,
  featureFlagsFrom,
  recallExplainPlacementFrom,
  sameFeatureFlags,
  sameUiSettings,
  uiSettingsFrom,
  watchFeatureFlags,
  watchUiSettings,
} from '../src/client/feature-toggles.ts'

const ALL_ON = {
  sidebarEntry: true,
  commitStatus: true,
  recallPanel: true,
  recallExplain: true,
  healthPanel: true,
}
const ALL_OFF = {
  sidebarEntry: false,
  commitStatus: false,
  recallPanel: false,
  recallExplain: false,
  healthPanel: false,
}

/** The same states as the settings form carries them: Config field names. */
const FORM_ALL_ON = {
  showSidebarEntry: true,
  showCommitStatus: true,
  showRecallPanel: true,
  showRecallExplain: true,
  showHealthPanel: true,
}
const FORM_ALL_OFF = {
  showSidebarEntry: false,
  showCommitStatus: false,
  showRecallPanel: false,
  showRecallExplain: false,
  showHealthPanel: false,
}

test('the defaults are all on, which is the pre-switch behaviour', () => {
  assert.deepEqual(DEFAULT_FEATURE_FLAGS, ALL_ON)
})

test('each surface names the Config field that carries it', () => {
  // The settings form renders the same table; a renamed Config field must fail
  // here instead of silently making a switch dead.
  assert.deepEqual(FEATURE_CONFIG_FIELDS, {
    sidebarEntry: 'showSidebarEntry',
    commitStatus: 'showCommitStatus',
    recallPanel: 'showRecallPanel',
    recallExplain: 'showRecallExplain',
    healthPanel: 'showHealthPanel',
  })
  assert.deepEqual([...FEATURE_ORDER], [
    'sidebarEntry',
    'commitStatus',
    'recallPanel',
    'recallExplain',
    'healthPanel',
  ])
})

test('only a literal boolean false hides a surface', () => {
  assert.deepEqual(
    featureFlagsFrom({
      showSidebarEntry: false,
      showCommitStatus: true,
      showRecallPanel: false,
      showRecallExplain: false,
      showHealthPanel: false,
    }),
    {
      sidebarEntry: false,
      commitStatus: true,
      recallPanel: false,
      recallExplain: false,
      healthPanel: false,
    },
  )
  // Truthy values are not `false`: a stale string, 0, null or an object must all
  // keep the surface visible rather than hide it.
  const malformed = featureFlagsFrom({
    showSidebarEntry: 'false',
    showCommitStatus: 0,
    showRecallPanel: null,
    showRecallExplain: 'no',
    showHealthPanel: {},
  })
  assert.deepEqual(malformed, ALL_ON)
})

test('a missing value, missing fields or a malformed container mean on', () => {
  for (const value of [undefined, null, {}, { endpoint: 'http://127.0.0.1:1933' }]) {
    assert.deepEqual(featureFlagsFrom(value), ALL_ON)
  }
  // A partially saved document only switches the fields it carries.
  assert.deepEqual(featureFlagsFrom({ showRecallPanel: false }), {
    sidebarEntry: true,
    commitStatus: true,
    recallPanel: false,
    recallExplain: true,
    healthPanel: true,
  })
})

test('reading the flags never mutates the settings value', () => {
  const value = { showSidebarEntry: false, showCommitStatus: true }
  const before = JSON.stringify(value)
  const flags = featureFlagsFrom(value)
  assert.deepEqual(flags, {
    sidebarEntry: false,
    commitStatus: true,
    recallPanel: true,
    recallExplain: true,
    healthPanel: true,
  })
  assert.equal(JSON.stringify(value), before, 'the form\'s value is read, not written')
})

test('sameFeatureFlags compares surface by surface', () => {
  assert.equal(sameFeatureFlags(ALL_ON, { ...ALL_ON }), true)
  assert.equal(sameFeatureFlags(ALL_ON, { ...ALL_ON, recallPanel: false }), false)
  assert.equal(sameFeatureFlags(ALL_ON, { ...ALL_ON, recallExplain: false }), false)
  assert.equal(sameFeatureFlags(ALL_ON, { ...ALL_ON, healthPanel: false }), false)
  assert.equal(sameFeatureFlags(ALL_OFF, ALL_OFF), true)
})

/** A fake settings service: one snapshot, replaced by the returned controller. */
function fakeShell({ status = 'ready', value = {} } = {}) {
  const state = {
    snapshot: status === 'ready' ? { status, value } : { status },
    listeners: new Set(),
    entryIds: [],
  }
  const form = {
    getSnapshot: () => state.snapshot,
    subscribe(listener) {
      state.listeners.add(listener)
      return () => state.listeners.delete(listener)
    },
  }
  const context = {
    inject(deps, callback) {
      assert.deepEqual(deps, ['configForms'], 'the watcher waits on the settings service alone')
      const scope = {
        get(name) {
          if (name !== 'configForms') return undefined
          return {
            get(entryId) {
              state.entryIds.push(entryId)
              return form
            },
          }
        },
      }
      const teardown = callback(scope)
      return {
        dispose() {
          if (typeof teardown === 'function') teardown()
        },
      }
    },
    logger: { warn: () => {}, info: () => {} },
  }
  const controller = {
    setSnapshot(next) {
      state.snapshot = next
      for (const listener of [...state.listeners]) listener()
    },
    notify() {
      for (const listener of [...state.listeners]) listener()
    },
  }
  return { state, context, controller }
}

test('the watcher emits immediately from a ready snapshot and then on changes', () => {
  const shell = fakeShell({
    status: 'ready',
    value: {
      showSidebarEntry: false,
      showCommitStatus: true,
      showRecallPanel: true,
      showRecallExplain: true,
      showHealthPanel: true,
    },
  })
  const calls = []
  const dispose = watchFeatureFlags(shell.context, 'openviking-enhance', (flags) => calls.push(flags))

  assert.equal(shell.state.entryIds.length, 1, 'the form is read once at subscribe')
  assert.equal(shell.state.entryIds[0], 'openviking-enhance', 'under the namespace it was given')
  assert.deepEqual(calls, [
    { sidebarEntry: false, commitStatus: true, recallPanel: true, recallExplain: true, healthPanel: true },
  ])

  shell.controller.setSnapshot({
    status: 'ready',
    value: {
      showSidebarEntry: true,
      showCommitStatus: false,
      showRecallPanel: true,
      showRecallExplain: true,
      showHealthPanel: true,
    },
  })
  assert.deepEqual(calls.at(-1), {
    sidebarEntry: true,
    commitStatus: false,
    recallPanel: true,
    recallExplain: true,
    healthPanel: true,
  })
  assert.equal(calls.length, 2)

  dispose()
  shell.controller.setSnapshot({ status: 'ready', value: { ...FORM_ALL_OFF } })
  assert.equal(calls.length, 2, 'a disposed watcher stops speaking')
})

test('a not-ready snapshot is not an answer, and unchanged flags are not re-emitted', () => {
  const shell = fakeShell({ status: 'loading' })
  const calls = []
  const dispose = watchFeatureFlags(shell.context, 'openviking-enhance', (flags) => calls.push(flags))
  assert.deepEqual(calls, [], 'nothing is emitted before the form is ready')

  // The caller mounts the defaults in the meantime; a ready answer with all on is
  // still an answer (the caller dedupes its own mounts), but a repeated one is not.
  shell.controller.setSnapshot({ status: 'ready', value: { ...FORM_ALL_ON } })
  assert.equal(calls.length, 1)
  shell.controller.notify()
  assert.equal(calls.length, 1, 'the same snapshot is not re-emitted')
  shell.controller.setSnapshot({ status: 'unavailable' })
  assert.equal(calls.length, 1, 'a snapshot that stopped being ready is not an answer')
  shell.controller.setSnapshot({ status: 'ready', value: { ...FORM_ALL_ON } })
  assert.equal(calls.length, 1, 'the same ready value arriving again is not re-emitted')

  shell.controller.setSnapshot({ status: 'ready', value: { ...FORM_ALL_OFF } })
  assert.equal(calls.length, 2)
  assert.deepEqual(calls.at(-1), ALL_OFF)
  dispose()
})

test('an absent settings service is silent rather than fatal', () => {
  const context = {
    inject() {
      // A composition without the settings package: the callback still runs, but
      // there is no service to read. This must not throw and must not emit.
      return { dispose() {} }
    },
    logger: { warn: () => {}, info: () => {} },
  }
  const calls = []
  assert.doesNotThrow(() => watchFeatureFlags(context, 'openviking-enhance', (flags) => calls.push(flags)))
  assert.deepEqual(calls, [])
})

// ---------------------------------------------------------------------------
// The placement: a choice, not a switch
// ---------------------------------------------------------------------------
//
// The memory-sources entry has two placements. The default must stay the 0.3.0
// row — moving a working entry is an explicit choice — and a malformed or stale
// value must never move it. These pin the read; the mount swap is checked
// against the built bundle in `scripts/smoke-client.mjs`.

test('the placement defaults to the 0.3.0 row and only a literal actions moves it', () => {
  assert.equal(DEFAULT_RECALL_EXPLAIN_PLACEMENT, 'turnTail')
  assert.deepEqual([...RECALL_EXPLAIN_PLACEMENTS], ['turnTail', 'actions'])
  assert.equal(RECALL_EXPLAIN_PLACEMENT_CONFIG_FIELD, 'recallExplainPlacement')

  assert.equal(recallExplainPlacementFrom({ recallExplainPlacement: 'actions' }), 'actions')
  assert.equal(recallExplainPlacementFrom({ recallExplainPlacement: 'turnTail' }), 'turnTail')
  // Missing, malformed, or a value from a newer schema keeps the row: the chip is
  // never a silent upgrade of an existing installation.
  for (const value of [
    undefined,
    null,
    {},
    { recallExplainPlacement: 'Actions' },
    { recallExplainPlacement: 'chip' },
    { recallExplainPlacement: true },
    { recallExplainPlacement: 1 },
  ]) {
    assert.equal(recallExplainPlacementFrom(value), 'turnTail', `${JSON.stringify(value)} keeps the row`)
  }
})

test('the UI settings combine the switches and the placement, and both decide equality', () => {
  assert.deepEqual(DEFAULT_UI_SETTINGS, {
    flags: DEFAULT_FEATURE_FLAGS,
    recallExplainPlacement: 'turnTail',
  })
  const actions = uiSettingsFrom({ showRecallPanel: false, recallExplainPlacement: 'actions' })
  assert.deepEqual(actions, {
    flags: { sidebarEntry: true, commitStatus: true, recallPanel: false, recallExplain: true, healthPanel: true },
    recallExplainPlacement: 'actions',
  })
  // An unchanged answer is unchanged; a move of the entry alone is a change, so
  // the mount table hears about it.
  assert.equal(sameUiSettings(DEFAULT_UI_SETTINGS, uiSettingsFrom({})), true)
  assert.equal(
    sameUiSettings(DEFAULT_UI_SETTINGS, { ...DEFAULT_UI_SETTINGS, recallExplainPlacement: 'actions' }),
    false,
  )
  assert.equal(
    sameUiSettings(DEFAULT_UI_SETTINGS, {
      ...DEFAULT_UI_SETTINGS,
      flags: { ...DEFAULT_FEATURE_FLAGS, recallExplain: false },
    }),
    false,
  )
})

test('the watcher publishes a placement change and not a repeated one', () => {
  const shell = fakeShell({ status: 'ready', value: { ...FORM_ALL_ON } })
  const calls = []
  const dispose = watchUiSettings(shell.context, 'openviking-enhance', (settings) => calls.push(settings))

  assert.equal(calls.length, 1, 'the ready snapshot is published immediately')
  assert.deepEqual(calls[0], { flags: ALL_ON, recallExplainPlacement: 'turnTail' })

  // A placement-only edit is a change: it must remount the seat in the new slot.
  shell.controller.setSnapshot({
    status: 'ready',
    value: { ...FORM_ALL_ON, recallExplainPlacement: 'actions' },
  })
  assert.equal(calls.length, 2)
  assert.deepEqual(calls.at(-1), { flags: ALL_ON, recallExplainPlacement: 'actions' })

  // The same answer again, or a notification with no change, is not re-emitted.
  shell.controller.notify()
  assert.equal(calls.length, 2)
  shell.controller.setSnapshot({
    status: 'ready',
    value: { ...FORM_ALL_ON, recallExplainPlacement: 'actions' },
  })
  assert.equal(calls.length, 2, 'an unchanged answer mounts nothing again')

  // A not-ready snapshot is not permission to move the entry back.
  shell.controller.setSnapshot({ status: 'loading' })
  assert.equal(calls.length, 2)

  dispose()
  shell.controller.setSnapshot({ status: 'ready', value: { ...FORM_ALL_ON } })
  assert.equal(calls.length, 2, 'a disposed watcher stops speaking')
})

test('the feature-flags watcher keeps speaking only about the switches', () => {
  const shell = fakeShell({ status: 'ready', value: { ...FORM_ALL_ON } })
  const calls = []
  const dispose = watchFeatureFlags(shell.context, 'openviking-enhance', (flags) => calls.push(flags))
  assert.deepEqual(calls, [ALL_ON])
  shell.controller.setSnapshot({
    status: 'ready',
    value: { ...FORM_ALL_ON, recallExplainPlacement: 'actions' },
  })
  assert.equal(calls.length, 1, 'a placement-only change is not a switch change')
  shell.controller.setSnapshot({
    status: 'ready',
    value: { ...FORM_ALL_ON, showRecallExplain: false, recallExplainPlacement: 'actions' },
  })
  assert.deepEqual(calls.at(-1), { ...ALL_ON, recallExplain: false })
  dispose()
})
