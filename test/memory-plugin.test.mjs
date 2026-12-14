// The official memory plugin across its two architectures: the pre-1.0 Cordis
// service, the 1.0+ rewrite that dropped it, and the settings the latter reads
// for itself from the profile row, the environment and the OpenViking files.
//
// These pin the fix for issue #11: a mounted 1.0.x install must be reported as
// mounted, with its recall/capture/peer/threshold settings resolved from the
// same layers the official plugin reads, instead of being declared missing.
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import {
  MEMORY_PLUGIN_ENTRY_ID,
  MEMORY_PLUGIN_NAME,
  MemoryPluginProbe,
  normalizeRewriteMode,
  pluginGeneration,
  resolveMemoryPluginSettings,
} from '../src/host/memory-plugin.ts'
import { CommitService } from '../src/host/commit-service.ts'

/** A throwaway OpenViking home; omitted files simply do not exist. */
async function ovHome(files = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'ove-memory-plugin-'))
  if (files.ovcli !== undefined) await writeFile(join(dir, 'ovcli.conf'), JSON.stringify(files.ovcli))
  if (files.ov !== undefined) await writeFile(join(dir, 'ov.conf'), JSON.stringify(files.ov))
  return dir
}

/** A host whose services are exactly the keys given (undefined for the rest). */
function fakeHost(services = {}) {
  return { get: (key) => services[key] }
}

const loaderWith = (entry) => ({
  loader: {
    entries: function* entries() {
      yield entry
    },
  },
})

const memoryEntry = (overrides = {}) => ({
  options: { name: MEMORY_PLUGIN_NAME, id: MEMORY_PLUGIN_ENTRY_ID, config: {} },
  disabled: false,
  ...overrides,
})

test('the memory plugin generation follows the major version', () => {
  assert.equal(pluginGeneration('1.0.5'), 'modern')
  assert.equal(pluginGeneration('1.1.0'), 'modern')
  assert.equal(pluginGeneration('0.5.44'), 'legacy')
  assert.equal(pluginGeneration('1.0.1'), 'modern')
  assert.equal(pluginGeneration(null), 'unknown')
  assert.equal(pluginGeneration('unknown'), 'unknown')
})

test('1.0+ settings fall back to the published schema defaults', async () => {
  const home = await ovHome()
  const settings = resolveMemoryPluginSettings({ env: {}, home })
  assert.equal(settings.enabled, true)
  assert.equal(settings.autoRecall, true)
  assert.equal(settings.autoCapture, true)
  assert.equal(settings.recallPeerScope, 'all')
  assert.equal(settings.commitTokenThreshold, 100000)
  assert.equal(settings.recallLimit, 10)
  assert.equal(settings.scoreThreshold, 0.35)
  assert.equal(settings.captureToolResults, true, 'the DSH harness default, not the shared one')
  assert.equal(settings.recallRewrite, 'off')
  assert.deepEqual(settings.recallExcludeUris, [])
  assert.equal(settings.peerId, '')
})

test('the 1.0+ layers resolve in the official plugin order', async () => {
  const home = await ovHome({
    ov: {
      dsh: {
        autoRecall: false,
        recallLimit: 7,
        scoreThreshold: 0.5,
        peerId: 'legacy-peer',
      },
    },
    ovcli: {
      url: 'http://127.0.0.1:1933',
      api_key: 'secret',
      actor_peer_id: 'account-peer',
      plugin: {
        recallLimit: 12,
        scoreThreshold: 0.7,
        autoCapture: true,
        recallPeerScope: 'actor',
        commitTokenThreshold: 500,
        dsh: {
          recallLimit: 20,
          syncTurns: false,
          commitTokenThreshold: 5000,
        },
      },
    },
  })
  const settings = resolveMemoryPluginSettings({
    env: { OPENVIKING_RECALL_DEDUP_TURNS: '9', OPENVIKING_AUTO_RECALL: 'off' },
    home,
    // The profile row's config rides the same lowest layer as ov.conf's section
    // and overrides it there, exactly like the official loader.
    profileInput: { autoRecall: true, autoCapture: false },
  })
  assert.equal(settings.autoRecall, false, 'the environment tops every file')
  assert.equal(settings.recallLimit, 20, 'plugin.dsh overrides the shared plugin section')
  assert.equal(settings.scoreThreshold, 0.7, 'ovcli.conf plugin overrides ov.conf')
  // Canonical keys beat aliases inside one layer, exactly like the official loader.
  assert.equal(settings.autoCapture, true, 'the plugin section canonical key wins')
  assert.equal(settings.recallPeerScope, 'actor')
  assert.equal(settings.commitTokenThreshold, 5000)
  assert.equal(settings.recallDedupTurns, 9, 'a numeric env override parses')
  assert.equal(settings.peerId, 'account-peer', 'the account-wide actor_peer_id applies')
})

test('an explicit peer outranks the account-wide actor_peer_id', async () => {
  const home = await ovHome({
    ovcli: {
      actor_peer_id: 'account-peer',
      plugin: { dsh: { peerId: 'project-peer', peerSource: 'git' } },
    },
  })
  const settings = resolveMemoryPluginSettings({ env: {}, home })
  assert.equal(settings.peerId, 'project-peer')
  assert.equal(settings.peerSource, 'git')

  const legacy = await ovHome({ ov: { dsh: { peerId: 'legacy-peer' } } })
  assert.equal(
    resolveMemoryPluginSettings({ env: {}, home: legacy }).peerId,
    'legacy-peer',
    'without an actor peer the legacy ov.conf peer is the last resort the official plugin also accepts',
  )
})

test('unknown or out-of-range values fall back or clamp instead of poisoning a layer', async () => {
  const home = await ovHome({
    ovcli: {
      plugin: {
        commitTokenThreshold: 10,
        scoreThreshold: 5,
        recallLimit: 'abc',
        autoRecall: 'definitely',
        recallQueryExpansion: 'sometimes',
      },
    },
  })
  const settings = resolveMemoryPluginSettings({ env: {}, home })
  assert.equal(settings.commitTokenThreshold, 1000, 'clamped to the schema minimum')
  assert.equal(settings.scoreThreshold, 1, 'clamped to the schema maximum')
  assert.equal(settings.recallLimit, 10, 'an unparseable value leaves the default')
  assert.equal(settings.autoRecall, true)
  assert.equal(settings.recallQueryExpansion, 'auto')
})

test('the syncTurns alias still resolves autoCapture when it is the only spelling', async () => {
  const home = await ovHome({ ovcli: { plugin: { dsh: { syncTurns: false } } } })
  assert.equal(resolveMemoryPluginSettings({ env: {}, home }).autoCapture, false)
})

test('the rewrite tri-state normalizes booleans and the recallCompress alias', async () => {
  assert.equal(normalizeRewriteMode('true'), 'auto')
  assert.equal(normalizeRewriteMode('off'), 'off')
  assert.equal(normalizeRewriteMode('client'), 'client')
  assert.equal(normalizeRewriteMode('nonsense'), 'off')

  const home = await ovHome({ ovcli: { plugin: { recallRewrite: 'auto' } } })
  assert.equal(resolveMemoryPluginSettings({ env: {}, home }).recallRewrite, 'auto')

  const envHome = await ovHome()
  assert.equal(
    resolveMemoryPluginSettings({ env: { OPENVIKING_RECALL_COMPRESS: 'server' }, home: envHome }).recallRewrite,
    'server',
  )
})

test('the plugin config file overrides are honoured, including the legacy ovcli shape', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ove-memory-plugin-paths-'))
  const cliPath = join(dir, 'custom-ovcli.json')
  const ovPath = join(dir, 'custom-ov.json')
  await writeFile(cliPath, JSON.stringify({ plugin: { recallLimit: 33 } }))
  await writeFile(ovPath, JSON.stringify({ dsh: { autoRecall: false } }))
  const settings = resolveMemoryPluginSettings({
    env: { OPENVIKING_CLI_CONFIG_FILE: cliPath, OPENVIKING_CONFIG_FILE: ovPath },
    home: dir,
  })
  assert.equal(settings.recallLimit, 33)
  assert.equal(settings.autoRecall, false)

  // Older installs pointed OPENVIKING_CONFIG_FILE at an ovcli-shaped file.
  const legacyPath = join(dir, 'legacy.conf')
  await writeFile(legacyPath, JSON.stringify({ url: 'http://127.0.0.1:1999', plugin: { recallLimit: 44 } }))
  const legacy = resolveMemoryPluginSettings({
    env: { OPENVIKING_CONFIG_FILE: legacyPath },
    home: dir,
  })
  assert.equal(legacy.recallLimit, 44)
})

test('a mounted 1.0+ plugin is detected without the service, via its loader row', async () => {
  const home = await ovHome({ ovcli: { plugin: { commitTokenThreshold: 20000 } } })
  const probe = new MemoryPluginProbe({
    host: fakeHost({ ...loaderWith(memoryEntry({ options: { name: MEMORY_PLUGIN_NAME, id: MEMORY_PLUGIN_ENTRY_ID, config: { autoRecall: false, commitTokenThreshold: 30000 } } })) }),
    pluginVersion: () => '1.0.5',
    env: {},
    home,
  })
  const state = probe.state()
  assert.equal(state.mounted, true)
  assert.equal(state.mode, 'installed')
  assert.equal(state.version, '1.0.5')
  assert.equal(state.runtime, null)
  assert.equal(state.config?.autoRecall, false, 'the profile row config is a layer above the defaults')
  assert.equal(state.config?.commitTokenThreshold, 20000, 'but ovcli.conf plugin outranks the profile row, as it does for the plugin')
})

test('an installed-but-disabled plugin is not mounted, and the version is still known', async () => {
  const probe = new MemoryPluginProbe({
    host: fakeHost({ ...loaderWith(memoryEntry({ disabled: true })) }),
    pluginVersion: () => '1.0.5',
    env: {},
    home: await ovHome(),
  })
  const state = probe.state()
  assert.equal(state.mounted, false)
  assert.equal(state.mode, 'none')
  assert.equal(state.version, '1.0.5')
  assert.equal(state.config, null)
})

test('an installed package with no loader row is not mounted (never enabled)', async () => {
  const probe = new MemoryPluginProbe({
    host: fakeHost({
      loader: {
        entries: function* entries() {
          yield { options: { name: 'some-other-plugin', id: 'other', config: {} } }
        },
      },
    }),
    pluginVersion: () => '1.0.5',
    env: {},
    home: await ovHome(),
  })
  assert.equal(probe.state().mounted, false)
})

test('the pre-1.0 service still wins, and keeps its own resolved config', async () => {
  const runtime = { states: new Map() }
  const probe = new MemoryPluginProbe({
    host: fakeHost({ openvikingMemory: runtime, ...loaderWith(memoryEntry()) }),
    pluginVersion: () => '0.5.44',
    env: {},
    home: await ovHome(),
  })
  const state = probe.state()
  assert.equal(state.mounted, true)
  assert.equal(state.mode, 'service')
  assert.equal(state.runtime, runtime)
  assert.equal(state.config, null, 'the service carries the settings, not the files')
})

test('without a loader service the installed manifest is the mount signal', async () => {
  const probe = new MemoryPluginProbe({
    host: fakeHost(),
    pluginVersion: () => '1.0.5',
    env: {},
    home: await ovHome(),
  })
  assert.equal(probe.state().mounted, true)
  assert.equal(probe.state().mode, 'installed')
})

test('a service-less legacy install is mounted but not introspectable', async () => {
  const probe = new MemoryPluginProbe({
    host: fakeHost(),
    pluginVersion: () => '0.5.44',
    env: {},
    home: await ovHome(),
  })
  const state = probe.state()
  assert.equal(state.mounted, true)
  assert.equal(state.mode, 'installed')
  assert.equal(state.config, null, 'its settings only ever lived in the service')
})

test('no plugin at all is reported as none, and host failures stay silent', async () => {
  const probe = new MemoryPluginProbe({
    host: { get: () => { throw new Error('no such service') } },
    pluginVersion: () => null,
    env: {},
    home: await ovHome(),
  })
  assert.deepEqual(probe.state(), { mounted: false, mode: 'none', version: null, runtime: null, config: null })
})

test('repeated reads report the same mounted answer', async () => {
  const host = fakeHost()
  const probe = new MemoryPluginProbe({ host, pluginVersion: () => '1.0.5', env: {}, home: await ovHome() })
  const first = probe.state()
  const second = probe.state()
  assert.equal(second.mounted, first.mounted)
  assert.equal(second.mode, first.mode)
  assert.equal(second.config, first.config, 'the file-derived settings are resolved once')
})

test('the pre-1.0 service wins as soon as it appears, even if 1.0 detection ran first', async () => {
  // The enhance row may activate before the memory plugin's row. At that moment a
  // 0.5.x install is visible only through its loader row; once the plugin's
  // `apply` has run, the service must take over so per-session settings are read
  // from it rather than skipped.
  const services = { ...loaderWith(memoryEntry()) }
  const host = { get: (key) => services[key] }
  const probe = new MemoryPluginProbe({ host, pluginVersion: () => '0.5.44', env: {}, home: await ovHome() })
  assert.equal(probe.state().mode, 'installed')
  assert.equal(probe.state().config, null, 'a service-less 0.5.x install has no file-derived settings')
  services.openvikingMemory = { states: new Map() }
  assert.equal(probe.state().mode, 'service', 'the service now answers')
})

test('a "none" answer is retried, because the profile may still be activating entries', async () => {
  // The enhance row can be loaded before the memory plugin's row: at that moment
  // neither the service nor the loader entry exists yet. Caching that answer
  // would keep reporting "not mounted" for the whole process lifetime.
  const services = {}
  const host = { get: (key) => services[key] }
  let version = null
  const probe = new MemoryPluginProbe({ host, pluginVersion: () => version, env: {}, home: await ovHome() })
  assert.equal(probe.state().mounted, false)
  version = '1.0.5'
  assert.equal(probe.state().mounted, true, 'the now-installed plugin is picked up')
})

test('the commit service reads the threshold, peer and settings of a 1.0+ install', async () => {
  const settings = await ovHome({ ovcli: { plugin: { commitTokenThreshold: 20000, peerId: 'project-peer', peerSource: 'git' } } })
  const config = resolveMemoryPluginSettings({ env: {}, home: settings })
  const memoryPlugin = () => ({ mounted: true, mode: 'installed', version: '1.0.5', runtime: null, config })
  const api = {
    user: 'default',
    async getSession(id) {
      return { ok: true, result: { session_id: id, uri: `viking://user/default/sessions/${id}`, commit_count: 0, pending_tokens: 15000 } }
    },
    async listHistory() {
      return { ok: true, result: [] }
    },
  }
  const service = new CommitService({ api, memoryPlugin })
  assert.equal(service.pluginMounted(), true)
  assert.equal(service.pluginMode(), 'installed')
  assert.equal(service.pluginRuntimeAvailable(), false)
  assert.equal(service.pluginVersion(), '1.0.5')
  const status = await service.status('abc')
  assert.equal(status.threshold, 20000)
  assert.equal(status.ratio, 0.75)
  assert.equal(service.actorPeer('abc'), 'project-peer')
  assert.equal(service.pluginPeerSource('abc'), 'git')
  assert.equal(service.pluginConfig('abc')?.autoRecall, true)
})

test('the commit service still prefers per-session runtime config when the service exists', async () => {
  const runtime = {
    states: new Map([
      ['abc', { ovSessionId: 'dsh-custom', config: { peerId: 'runtime-peer', commitTokenThreshold: 7777 } }],
    ]),
  }
  const memoryPlugin = () => ({ mounted: true, mode: 'service', version: '0.5.44', runtime, config: null })
  const api = {
    user: 'default',
    async getSession(id) {
      return { ok: true, result: { session_id: id, uri: `viking://user/default/sessions/${id}`, commit_count: 0, pending_tokens: 777 } }
    },
    async listHistory() {
      return { ok: true, result: [] }
    },
  }
  const service = new CommitService({ api, memoryPlugin })
  assert.equal(service.ovSessionId('abc'), 'dsh-custom')
  assert.equal(service.actorPeer('abc'), 'runtime-peer')
  assert.equal((await service.status('abc')).threshold, 7777)
})
