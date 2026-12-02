// Render the plugin's real components, without a browser.
//
// The client bundle is evaluated exactly as the shell evaluates it — the same
// `window.__ModuleLoader__.load` handoff, the same `factory(require)` — and the
// components it registers are then rendered to markup with React's server
// renderer. Nothing here is a mock-up: the markup below is what the components
// produce, including the copy layer, so this is the only check that would notice
// a panel that throws on render, a translated label that never appears, or a
// configuration form that lost its fields.
//
// Server rendering skips effects, which is exactly the shape being checked: the
// first paint, before any fetch resolves.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { renderToStaticMarkup } from 'react-dom/server'
import { createElement } from 'react'
import vm from 'node:vm'

const require = createRequire(import.meta.url)
const code = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8')

/**
 * Evaluate the bundle the way the web shell does, and return what it exports.
 *
 * `options.settingsValue` models a settings service whose form is already ready
 * when the plugin activates — the case that makes the placement/mount answer
 * arrive during `apply()` rather than later. `options.matchMedia` stubs the
 * window query the placement's narrow fallback reads; without it (or in a server
 * render) the window is "wide", which is the normal placement.
 *
 * `contributions` holds live registrations only: the fake registry honours the
 * disposers the plugin returns, so a surface the plugin unmounted (or re-mounted
 * in the other placement) is not found here. That is what lets a placement test
 * assert "one entry, not two".
 */
function loadBundle(locale, options = {}) {
  let handoff = null
  const sandbox = {
    window: {
      __ModuleLoader__: { load: (value) => (handoff = value) },
      ...(options.matchMedia === undefined ? {} : { matchMedia: options.matchMedia }),
    },
    console,
    document: {
      getElementById: () => null,
      createElement: () => ({ id: '', textContent: '' }),
      head: { append: () => {} },
    },
  }
  vm.createContext(sandbox)
  vm.runInContext(code, sandbox, { filename: 'lib/client.js' })
  const exportsObject = handoff.factory(require)

  const contributions = []
  const settingsForm =
    options.settingsValue === undefined
      ? undefined
      : {
          getSnapshot: () => ({ status: 'ready', value: options.settingsValue }),
          subscribe: () => () => {},
        }

  exportsObject.apply(
    strict({
      slots: {
        inject: (_key, callback) => {
          const teardown = callback()
          return typeof teardown === 'function' ? teardown : () => {}
        },
        register: (options, Component) => {
          const entry = { options, Component }
          contributions.push(entry)
          return () => {
            const index = contributions.indexOf(entry)
            if (index >= 0) contributions.splice(index, 1)
          }
        },
      },
      effect: (callback) => (callback(), () => {}),
      // Two services arrive through a scoped injection rather than a property: the
      // right Sidebar's tab registry (contributed on the SERVICE, not on the slot
      // declaration) and the app's locale, which the plugin must read here or it
      // silently falls back to the browser's language. `configForms` is the
      // optional settings service; when it is absent the plugin keeps the 0.3.0
      // interface, which is what the default bundle loads.
      inject: (deps, callback) => {
        const scope = {
          get: (name) => {
            if (name === 'sidebarRightTabs') return { register: () => () => {} }
            if (name === 'locale' && deps.includes('locale')) return { getSnapshot: () => ({ active: locale }) }
            if (name === 'configForms') return settingsForm === undefined ? undefined : { get: () => settingsForm }
            return undefined
          },
        }
        const teardown = callback(scope)
        return {
          dispose() {
            if (typeof teardown === 'function') teardown()
          },
        }
      },
      get: () => undefined,
      logger: { warn: () => {}, info: () => {} },
    }),
  )

  const find = (name) => contributions.find((entry) => entry.options.name === name)
  const findAll = (name) => contributions.filter((entry) => entry.options.name === name)
  return { find, findAll, contributions, exports: exportsObject }
}

/**
 * The shell's context, refusing what Cordis refuses.
 *
 * Reading an undeclared service property is a thrown Error there
 * (`cannot get property "x" without inject`), not a warning — the exact mistake
 * that shipped. Only the injected services, the optional `get()` accessor and the
 * context's own verbs are readable here.
 */
const DECLARED = new Set(['slots', 'effect', 'inject', 'get', 'logger'])
function strict(context) {
  return new Proxy(context, {
    get(target, key) {
      if (typeof key === 'symbol') return Reflect.get(target, key)
      const value = Reflect.get(target, key)
      if (value === undefined && !DECLARED.has(key)) {
        throw new Error(`cannot get property "${key}" without inject`)
      }
      return value
    },
  })
}

/** The configuration snapshot the Plugins page hands a row's form. */
const FORM = {
  state: {
    status: 'ready',
    writable: true,
    mode: 'host',
    revision: 7,
    value: {
      endpoint: 'http://127.0.0.1:1933',
      apiKey: '',
      account: 'default',
      user: 'default',
      studioPath: '/studio/',
      cacheTtlMs: 2500,
      recallCacheTtlMs: 15000,
      showSidebarEntry: true,
      showCommitStatus: true,
      showRecallPanel: true,
      showRecallExplain: true,
      showHealthPanel: true,
      recallExplainPlacement: 'turnTail',
    },
    base: { endpoint: '', studioPath: '/studio/', cacheTtlMs: 2500, recallCacheTtlMs: 15000 },
    user: { endpoint: 'http://127.0.0.1:1933' },
  },
  mutate: () => Promise.resolve(true),
}

/** Every `<input type="checkbox">` tag in a rendered form, in document order. */
function checkboxes(markup) {
  return [...markup.matchAll(/<input[^>]*type="checkbox"[^>]*>/g)].map((match) => match[0])
}

/**
 * Whether React's server renderer wrote a boolean attribute as present.
 *
 * `renderToStaticMarkup` writes `checked=""` / `disabled=""` for a true prop and
 * omits the attribute for a false one, so presence is the state.
 */
const hasAttribute = (tag, attribute) => new RegExp(`\\b${attribute}(="")?(?=[\\s/>])`).test(tag)

/** The one `.ove-config-toggle` label block wrapping each switch, in order. */
function toggleBlocks(markup) {
  return [...markup.matchAll(/<label class="ove-config-toggle">([\s\S]*?)<\/label>/g)].map(
    (match) => match[1],
  )
}

/** Render the plugin's configuration page with one form snapshot. */
function renderPage(find, form) {
  return renderToStaticMarkup(
    createElement(find('plugins.row.config').Component, { view: 'page', form }),
  )
}

test('the bundle registers every seat, and all of them render', () => {
  const { find, contributions } = loadBundle('en')
  const seats = contributions.map((entry) => entry.options.name).sort()
  assert.deepEqual(seats, [
    'conversation.chat.turnTail',
    'conversation.composer.dock',
    'main',
    'plugins.detail.section',
    'plugins.row.config',
    'sidebar.panellist',
    'sidebar.right.pane.tab',
    'sidebar.right.pane.tab',
  ])

  // The configuration form: the page renders it with the view it asked for.
  const markup = renderToStaticMarkup(
    createElement(find('plugins.row.config').Component, { view: 'page', form: FORM }),
  )
  for (const label of [
    'OpenViking address',
    'API key',
    'Account',
    'User',
    'Studio path',
    'Status cache (ms)',
    'Recall cache (ms)',
    // The three interface switches that mount/unmount the surfaces live.
    'Interface',
    'Sidebar entry',
    'Commit status pill',
    'Memory recall tab',
    'In-conversation memory sources',
    'Memory health tab',
    // The placement choice is a select, not a sixth switch.
    'Memory sources placement',
    'Own row (default)',
    'Same row as the actions',
  ]) {
    assert.ok(markup.includes(label), `the form shows ${label}`)
  }
  assert.equal((markup.match(/<select/g) ?? []).length, 1, 'the form has exactly one select')
  assert.equal((markup.match(/<option/g) ?? []).length, 2, 'the placement select offers both layouts')
  assert.match(
    markup,
    /<select[^>]*class="ove-config-select"/,
    'the placement control is the select, with its own class',
  )
  assert.match(
    markup,
    /value="turnTail"[^>]*selected/,
    'the default layout is the one shown when the saved value is turnTail',
  )
  assert.ok(markup.includes('Save'), 'the form has its own save control')
  assert.ok(markup.includes('overridden'), 'a field carried by the profile override is marked as such')

  // The recall tab renders its search row before any answer arrives.
  const recall = renderToStaticMarkup(
    createElement(find('sidebar.right.pane.tab').Component, { sessionId: 'session-1' }),
  )
  assert.ok(recall.includes('Search'), 'the recall tab renders its search control')
  assert.ok(recall.includes('This session&#x27;s last prompt'), 'and its placeholder')

  // The per-turn explanation tail reads the turn's prompt through the Chat
  // standard `useChat` hook; a stand-in snapshot is enough to render its trigger.
  const fakeChat = {
    locations: { getTurn: () => ['node-1'] },
    nodes: { get: () => ({ kind: 'user', data: { content: [{ type: 'text', text: 'Why did this turn recall that?' }] } }) },
  }
  const explain = renderToStaticMarkup(
    createElement(find('conversation.chat.turnTail').Component, {
      sessionId: 'session-1',
      turn: { turn: 1 },
      seq: 1,
      openFile: () => {},
      useChat: (selector) => selector(fakeChat),
    }),
  )
  assert.ok(explain.includes('Memory sources'), 'the recall explanation tail renders its trigger')

  // The Memory health tab renders its header before either request resolves.
  const health = renderToStaticMarkup(
    createElement(
      contributions.find((entry) => entry.options.key === 'dsh-openviking-enhance:health').Component,
      { sessionId: 'session-1' },
    ),
  )
  assert.ok(health.includes('OpenViking health'), 'the health tab renders its header')
  assert.ok(health.includes('Refresh'), 'and its refresh control')

  // The Plugins-page summary renders for this plugin's own page only.
  const summary = renderToStaticMarkup(
    createElement(find('plugins.detail.section').Component, {
      subject: {
        kind: 'bundle',
        pkg: {
          name: 'dsh-openviking-enhance',
          installed: true,
          availability: 'installed',
          official: false,
          enabled: true,
          rows: [],
        },
      },
    }),
  )
  assert.ok(summary.includes('OpenViking health'), 'the plugin-page health summary renders')

  // The pill renders in the dock, and the centre panel renders while it waits
  // for the host: neither may throw with an absent fetch.
  assert.ok(
    renderToStaticMarkup(
      createElement(find('conversation.composer.dock').Component, { sessionId: 'session-1' }),
    ).includes('ove-pill'),
    'the commit pill renders',
  )
  assert.ok(
    renderToStaticMarkup(createElement(find('main').Component)).includes('ove-panel'),
    'the Studio panel renders',
  )
})

test('the commit diff browser renders its filters and an expanded line diff', () => {
  const { exports } = loadBundle('en')
  const diff = {
    archiveUri: 'viking://user/demo/sessions/demo/history/archive_003',
    extractedAt: '2026-10-02T07:55:00Z',
    adds: [],
    updates: [
      {
        uri: 'viking://user/demo/memories/entities/project/sidebar-row-order.md',
        memoryType: 'entity',
        before: 'Rows sort by order.',
        after: 'Rows sort by order ascending.',
      },
    ],
    deletes: [],
    summary: { totalAdds: 0, totalUpdates: 1, totalDeletes: 0, totalSkipped: 0 },
  }
  const markup = renderToStaticMarkup(createElement(exports.DiffView, { diff }))
  for (const label of ['All', 'Added', 'Updated', 'Deleted', 'Export JSON']) {
    assert.ok(markup.includes(label), `the diff browser renders ${label}`)
  }
  assert.ok(markup.includes('ove-diff-filter'), 'the filters are real controls')
  const entry = renderToStaticMarkup(
    createElement(exports.DiffEntry, { entry: diff.updates[0], kind: 'updates', open: true, onToggle: () => {} }),
  )
  assert.ok(entry.includes('ove-diff-line-add'), 'an expanded update shows added lines')
  assert.ok(entry.includes('ove-diff-line-remove'), 'an expanded update shows removed lines')
})

test('the same components render in Chinese when the app is set to it', () => {
  const { find } = loadBundle('zh')
  const markup = renderToStaticMarkup(
    createElement(find('plugins.row.config').Component, { view: 'page', form: FORM }),
  )
  for (const label of [
    'OpenViking 地址',
    'API Key',
    'Account',
    'User',
    'Studio 路径',
    '状态缓存（毫秒）',
    '召回缓存（毫秒）',
    // The three interface switches are translated too, not left in English.
    '界面开关',
    '左侧边栏入口',
    '提交状态胶囊',
    '记忆召回标签页',
    '对话内记忆来源',
    '记忆健康标签页',
    // The placement choice is translated too, options included.
    '「记忆来源」入口位置',
    '单独一行（默认）',
    '与操作按钮同排',
  ]) {
    assert.ok(markup.includes(label), `the form shows ${label}`)
  }
  assert.ok(markup.includes('保存'), 'and its own save control')
  assert.ok(markup.includes('已覆盖'), 'and the overridden badge')
  assert.ok(!markup.includes('Save'), 'nothing falls back to English')
})

test('the form renders the five interface switches as checkboxes that follow the saved values', () => {
  const { find } = loadBundle('en')
  const markup = renderPage(find, FORM)

  const boxes = checkboxes(markup)
  assert.equal(boxes.length, 5, 'exactly five checkbox inputs, one per switch')
  assert.deepEqual(
    boxes.map((tag) => hasAttribute(tag, 'checked')),
    [true, true, true, true, true],
    'all five are checked when the saved values are on',
  )
  assert.deepEqual(
    boxes.map((tag) => hasAttribute(tag, 'disabled')),
    [false, false, false, false, false],
    'a writable form leaves them enabled',
  )

  // The five switches have their own rows, in the order the sidebar, the
  // composer and the conversation, then the right sidebar, appear.
  const blocks = toggleBlocks(markup)
  assert.equal(blocks.length, 5, 'each switch is its own labelled row')
  for (const [index, label] of [
    'Sidebar entry',
    'Commit status pill',
    'Memory recall tab',
    'In-conversation memory sources',
    'Memory health tab',
  ].entries()) {
    assert.ok(blocks[index].includes(label), `switch ${index + 1} is the ${label} row`)
    assert.equal(checkboxes(blocks[index]).length, 1, `the ${label} row has exactly one checkbox`)
  }

  // A saved `false` reaches its own checkbox as unchecked, and does not leak into
  // the other two. This is the whole point of the form: the switch reflects what
  // the browser half will do with the surface.
  const off = renderPage(find, {
    ...FORM,
    state: {
      ...FORM.state,
      value: { ...FORM.state.value, showCommitStatus: false },
      user: { ...FORM.state.user, showCommitStatus: false },
    },
  })
  const offBlocks = toggleBlocks(off)
  assert.equal(checkboxes(off).length, 5)
  assert.equal(
    hasAttribute(checkboxes(offBlocks[0])[0], 'checked'),
    true,
    'the sidebar switch stays on',
  )
  assert.equal(
    hasAttribute(checkboxes(offBlocks[1])[0], 'checked'),
    false,
    'the saved-off commit switch is unchecked',
  )
  assert.equal(
    hasAttribute(checkboxes(offBlocks[2])[0], 'checked'),
    true,
    'the recall switch stays on',
  )
  assert.equal(
    hasAttribute(checkboxes(offBlocks[3])[0], 'checked'),
    true,
    'the explanation switch stays on',
  )
  assert.equal(
    hasAttribute(checkboxes(offBlocks[4])[0], 'checked'),
    true,
    'the health switch stays on',
  )
  // An override is marked where it is edited, the same as every other field.
  assert.ok(offBlocks[1].includes('overridden'), 'the overridden switch carries the override badge')
})

test('a read-only form disables the five switches instead of pretending they can be edited', () => {
  const { find } = loadBundle('en')
  const readOnly = { ...FORM, state: { ...FORM.state, writable: false } }
  const markup = renderPage(find, readOnly)
  const boxes = checkboxes(markup)
  assert.equal(boxes.length, 5)
  assert.deepEqual(
    boxes.map((tag) => hasAttribute(tag, 'disabled')),
    [true, true, true, true, true],
    'every switch is disabled when the profile cannot be written',
  )
  assert.match(markup, /<select[^>]*disabled/, 'the placement select is disabled too')
  assert.ok(markup.includes('read-only'), 'the form also explains why it cannot be edited')
})

test('the placement select follows the saved value and marks an override', () => {
  const { find } = loadBundle('en')
  const saved = renderPage(find, {
    ...FORM,
    state: {
      ...FORM.state,
      value: { ...FORM.state.value, recallExplainPlacement: 'actions' },
      user: { ...FORM.state.user, recallExplainPlacement: 'actions' },
    },
  })
  assert.match(saved, /value="actions"[^>]*selected/, 'a saved actions placement is what the select shows')
  assert.match(saved, /value="turnTail"(?![^>]*selected)/, 'the default is not also selected')
  // An override is marked where it is edited, the same as every other field.
  assert.ok(saved.includes('overridden'), 'the overridden placement carries the override badge')
  assert.ok(!saved.includes('read-only'), 'a writable form offers the choice')
})

test('a deployment that cannot write says so instead of offering a dead save', () => {
  const { find } = loadBundle('en')
  const readOnly = { ...FORM, state: { ...FORM.state, writable: false } }
  const markup = renderToStaticMarkup(
    createElement(find('plugins.row.config').Component, { view: 'page', form: readOnly }),
  )
  assert.ok(markup.includes('read-only'), 'the form explains why it cannot be edited')
})

test('a deployment without the settings service renders an explanation, not a blank page', () => {
  const { find } = loadBundle('en')
  const unavailable = { ...FORM, state: { ...FORM.state, status: 'unavailable' } }
  const markup = renderToStaticMarkup(
    createElement(find('plugins.row.config').Component, { view: 'page', form: unavailable }),
  )
  assert.ok(markup.includes('cordis.patch.yml'), 'the fallback names where to configure it instead')
})

test('the row summary is the one-liner the page asks for', () => {
  const { find } = loadBundle('en')
  const summary = renderToStaticMarkup(
    createElement(find('plugins.row.config').Component, { view: 'summary', form: FORM }),
  )
  assert.ok(summary.includes('http://127.0.0.1:1933'), 'the summary names the endpoint in force')
})

// ---------------------------------------------------------------------------
// The memory-sources placement: the 0.3.0 row and the action-row chip
// ---------------------------------------------------------------------------
//
// The second placement moves the entry into the native copy/like/branch row and
// opens the same card as a floating layer. The layer itself is a portal, which
// the server renderer cannot render at all, so these tests pin what is testable
// without a browser: which seats each placement registers, the chip's collapsed
// markup, the message-id→turn resolution, the narrow-window fallback, and the
// shared card's content (through its exported component).

/** A Chat snapshot with one completed turn whose closing message is `msg-2`. */
const CHAT_SNAPSHOT = {
  order: ['turn-tail-2'],
  nodes: {
    values: () => [
      {
        kind: 'turn-tail',
        data: {
          turn: 2,
          seq: 11,
          time: 1,
          closing: {
            status: 'settled',
            turn: 2,
            step: 0,
            blocks: [],
            time: 1,
            finalNode: { messageId: 'msg-2', seq: 11 },
          },
          branchUnavailable: false,
        },
      },
    ],
    get: (key) =>
      key === 'user-2'
        ? { kind: 'user', data: { content: [{ type: 'text', text: 'Why did this turn recall that?' }] } }
        : undefined,
  },
  locations: { getTurn: (turn) => (turn === 2 ? ['user-2'] : []) },
}

/** Props common to a rendered memory-sources seat. */
const CHAT_PROPS = {
  sessionId: 'session-1',
  useChat: (selector) => selector(CHAT_SNAPSHOT),
}

/** Render one registered seat, asserting it exists first. */
function renderSeat(find, name, props) {
  const seat = find(name)
  assert.ok(seat !== undefined, `${name} is registered`)
  return renderToStaticMarkup(createElement(seat.Component, { ...CHAT_PROPS, ...props }))
}

/** The turn-tail owner props every turn-tail occupant receives. */
const TURN_OWNER = { turn: { turn: 2 }, seq: 11, openFile: () => {} }

test('the default placement keeps the 0.3.0 single row and registers no chip', () => {
  const { find, findAll } = loadBundle('en')
  assert.equal(findAll('conversation.chat.assistant-actions').length, 0, 'no chip seat by default')
  const row = renderSeat(find, 'conversation.chat.turnTail', TURN_OWNER)
  assert.ok(row.includes('ove-explain-trigger'), 'the 0.3.0 trigger renders in its own row')
  assert.ok(row.includes('Memory sources'), 'with its label')
  assert.ok(!row.includes('ove-explain-chip'), 'and no action-row chip')
})

test('the actions placement registers one chip and keeps the row as a narrow fallback', () => {
  const { find, findAll } = loadBundle('en', {
    settingsValue: { recallExplainPlacement: 'actions' },
  })
  const chips = findAll('conversation.chat.assistant-actions')
  assert.equal(chips.length, 1, 'exactly one chip registration (a second would duplicate the entry)')
  assert.equal(
    findAll('conversation.chat.turnTail').length,
    1,
    'exactly one fallback-row registration, not two entries',
  )

  // The chip carries the mark AND the visible localized label; the recalled
  // count joins them only after a first open (the fetch is lazy). The accessible
  // name and tooltip are the same label before that.
  const chip = renderToStaticMarkup(
    createElement(chips[0].Component, { ...CHAT_PROPS, messageId: 'msg-2' }),
  )
  assert.ok(chip.includes('ove-explain-chip'), 'the action row gains a chip')
  assert.ok(chip.includes('aria-expanded="false"'), 'the chip is collapsed before its first open')
  assert.ok(chip.includes('aria-haspopup="dialog"'), 'the chip advertises a dialog')
  assert.ok(
    chip.includes('<span class="ove-explain-chip-label">Memory sources</span>'),
    'the chip shows the visible Memory sources label, not just the mark',
  )
  assert.ok(chip.includes('aria-label="Memory sources"'), 'the chip names itself for screen readers')
  assert.ok(chip.includes('title="Memory sources"'), 'the tooltip says the same thing as the label')
  assert.ok(!chip.includes('ove-explain-card'), 'no card is drawn on mount')
  assert.ok(!chip.includes('ove-explain-chip-count'), 'the count only exists after a first open')

  // On a wide window (no matchMedia in this render) the fallback row is empty,
  // so the chip is the only entry.
  assert.equal(renderSeat(find, 'conversation.chat.turnTail', TURN_OWNER), '', 'the fallback row renders nothing wide')
})

test('the visible chip label follows the app language', () => {
  const { find } = loadBundle('zh', { settingsValue: { recallExplainPlacement: 'actions' } })
  const chip = renderToStaticMarkup(
    createElement(find('conversation.chat.assistant-actions').Component, {
      ...CHAT_PROPS,
      messageId: 'msg-2',
    }),
  )
  assert.ok(chip.includes('<span class="ove-explain-chip-label">记忆来源</span>'), 'the chip label is translated')
  assert.ok(chip.includes('aria-label="记忆来源"'), 'and so is the accessible name')
  assert.ok(chip.includes('title="记忆来源"'), 'and the tooltip')
})

test('the chip renders nothing when its message or prompt cannot be resolved', () => {
  const { find } = loadBundle('en', { settingsValue: { recallExplainPlacement: 'actions' } })
  const seat = find('conversation.chat.assistant-actions')
  // A message the snapshot no longer carries (a fork, a cleared transcript):
  // there is no plausible turn to explain, so the entry is absent rather than
  // guessing at the newest turn.
  assert.equal(
    renderToStaticMarkup(createElement(seat.Component, { ...CHAT_PROPS, messageId: 'msg-missing' })),
    '',
    'an unresolvable message id renders nothing',
  )
  const promptless = { ...CHAT_SNAPSHOT, locations: { getTurn: () => [] } }
  assert.equal(
    renderToStaticMarkup(
      createElement(seat.Component, {
        sessionId: 'session-1',
        messageId: 'msg-2',
        useChat: (selector) => selector(promptless),
      }),
    ),
    '',
    'a turn with no human prompt renders nothing',
  )
})

test('the narrow fallback replaces the chip rather than doubling it', () => {
  const { find } = loadBundle('en', {
    settingsValue: { recallExplainPlacement: 'actions' },
    matchMedia: () => ({ matches: true, addEventListener: () => {}, removeEventListener: () => {} }),
  })
  const row = renderSeat(find, 'conversation.chat.turnTail', TURN_OWNER)
  assert.ok(row.includes('ove-explain-trigger'), 'on a narrow window the row carries the entry again')
  assert.ok(row.includes('Memory sources'), 'with the full label')
  assert.equal(
    renderToStaticMarkup(
      createElement(find('conversation.chat.assistant-actions').Component, {
        ...CHAT_PROPS,
        messageId: 'msg-2',
      }),
    ),
    '',
    'and the chip renders nothing, so exactly one entry is visible',
  )
})

test('a turn with no closing assistant message keeps the row on a wide window', () => {
  // The framework renders the action row (and so the chip seat) only for a turn
  // whose finalized closing assistant message has an id. A turn that ended in an
  // error, was interrupted, or produced no reply text has no action row at all,
  // so in the actions placement the fallback row is the only place the entry can
  // live — this is the 0.3.0 behaviour kept for exactly those turns.
  const { find } = loadBundle('en', { settingsValue: { recallExplainPlacement: 'actions' } })
  const renderRow = (snapshot) =>
    renderToStaticMarkup(
      createElement(find('conversation.chat.turnTail').Component, {
        sessionId: 'session-1',
        turn: { turn: 2 },
        seq: 11,
        openFile: () => {},
        useChat: (selector) => selector(snapshot),
      }),
    )
  const userNode = {
    kind: 'user',
    data: { content: [{ type: 'text', text: 'Why did this turn recall that?' }] },
  }
  const base = {
    order: [],
    get: (key) => (key === 'user-2' ? userNode : undefined),
    locations: { getTurn: (turn) => (turn === 2 ? ['user-2'] : []) },
  }

  const closingless = {
    ...base,
    nodes: {
      values: () => [
        { kind: 'turn-tail', data: { turn: 2, seq: 11, time: 1, closing: null, branchUnavailable: true } },
      ],
      get: base.get,
    },
  }
  assert.ok(
    renderRow(closingless).includes('ove-explain-trigger'),
    'a turn with no closing assistant message keeps the 0.3.0 row',
  )

  // The theoretical case the framework already handles the same way: a closing
  // message whose id is absent renders no assistant-actions seat, so there is
  // nothing to chip from and the row has to carry the entry.
  const idless = {
    ...base,
    nodes: {
      values: () => [
        {
          kind: 'turn-tail',
          data: {
            turn: 2,
            seq: 11,
            time: 1,
            closing: { status: 'settled', turn: 2, step: 0, blocks: [], time: 1, finalNode: { seq: 11 } },
            branchUnavailable: false,
          },
        },
      ],
      get: base.get,
    },
  }
  assert.ok(
    renderRow(idless).includes('ove-explain-trigger'),
    'a closing message with no id cannot be chipped, so the row carries the entry',
  )

  // A normal turn (message id present) has the chip and the row stays empty; the
  // sibling tests above pin that, including on a narrow window.
})

/** One complete explanation answer, as the host would return it. */
const EXPLANATION = {
  sessionId: 'session-1',
  ovSessionId: 'dsh-session-1',
  sessionUri: 'viking://user/default/sessions/dsh-session-1',
  peer: null,
  query: { text: 'release checklist', source: 'turn' },
  mode: 'context',
  entries: [
    {
      uri: 'viking://user/default/memories/entities/release-checklist.md',
      score: 0.91,
      bucket: 'memories',
      category: 'entity',
      detail: 'abstract',
      origin: 'self',
      abstract: 'The release checklist lives in RELEASING.md.',
      memoryType: 'entity',
      level: 2,
      tags: ['release'],
    },
    {
      uri: 'viking://user/default/skills/release.md',
      score: 0.62,
      bucket: 'skills',
      category: 'skill',
      detail: null,
      origin: null,
      abstract: '',
      memoryType: 'skill',
      level: 1,
      tags: [],
    },
  ],
  stats: {
    searched: { events: 18 },
    candidates: 20,
    returned: 2,
    dropped: 1,
    deduped: 3,
    excluded: 0,
    maxTokens: 4000,
    usedTokens: 900,
    quotas: { events: 5 },
    tierCounts: { overview: 1, full: 1 },
    origins: { self: 2 },
    peerScope: null,
    plannedQueries: ['release'],
    queryExpansion: null,
    rewrite: null,
    scoreThreshold: 0.35,
    dedup: { turns: 2, status: 'cooled', cooled: 1, turn: 4 },
    fill: null,
  },
  rendered: '<memory>release checklist</memory>',
  renderedTruncated: false,
  plan: 'search entities',
  targets: ['memories'],
  total: 2,
  latencyMs: 123,
  searchedAt: '2026-12-01T00:00:00Z',
  warnings: [{ code: 'unreachable', params: { endpoint: 'http://127.0.0.1:1933', error: 'down' } }],
  replay: true,
  effective: {
    scoreThreshold: 0.35,
    recallLimit: 5,
    recallMaxTokens: 4000,
    recallTokenBudget: null,
    dedupTurns: 2,
    queryExpansion: 'on',
    rewrite: 'off',
    peerScope: null,
    commitTokenThreshold: null,
  },
}

test('the exported card carries the same explanation the floating layer renders', () => {
  const { exports } = loadBundle('en')
  assert.equal(typeof exports.ExplainCard, 'function', 'the card is exported for the tests')
  const markup = renderToStaticMarkup(
    createElement(exports.ExplainCard, {
      prompt: 'release checklist',
      loading: false,
      explanation: EXPLANATION,
      error: null,
      expanded: null,
      onToggleEntry: () => {},
      onRerun: () => {},
      onRetry: () => {},
      onClose: () => {},
      openRecall: () => {},
    }),
  )
  for (const label of [
    'Recall for this turn',
    'release checklist',
    'Source',
    'context face',
    'Latency',
    '123 ms',
    'Injection budget',
    '900 / 4000 tokens',
    'De-duplicated',
    'Memories',
    'Skills',
    'release-checklist.md',
    '0.91',
    'Effective settings (from the memory plugin)',
    'Server accounting',
    'Retrieval plan',
    'Injected block (server-assembled)',
    'Open the recall tab',
  ]) {
    assert.ok(markup.includes(label), `the card shows ${label}`)
  }
  // The warnings go through the shared notice vocabulary, and the failure that
  // produced one is never silently dropped.
  assert.ok(markup.includes('OpenViking is not reachable'), 'the card renders the host warning')
  // The card is explicit that the numbers are a replay, in both placements.
  assert.ok(markup.includes('DSH does not keep the memory plugin'), 'the replay caveat is on the card')
  assert.ok(markup.includes('role="dialog"'), 'the card is the dialog the chip advertises')
})

test('the card shows its loading and failure states, which are what the popover opens with', () => {
  const { exports } = loadBundle('en')
  const base = {
    prompt: 'release checklist',
    expanded: null,
    onToggleEntry: () => {},
    onRerun: () => {},
    onRetry: () => {},
    onClose: () => {},
  }
  const loading = renderToStaticMarkup(
    createElement(exports.ExplainCard, { ...base, loading: true, explanation: null, error: null }),
  )
  assert.ok(loading.includes('Searching…'), 'a first open shows the loading state')

  const failed = renderToStaticMarkup(
    createElement(exports.ExplainCard, { ...base, loading: false, explanation: null, error: 'boom' }),
  )
  assert.ok(failed.includes('Could not read the recall explanation: boom'), 'a failure is explained')
  assert.ok(failed.includes('Retry'), 'with a retry control')
})
