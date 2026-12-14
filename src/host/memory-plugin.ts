/**
 * What the official `@openviking/dsh-memory-plugin` looks like from here.
 *
 * The plugin has had two architectures, and they need two different probes:
 *
 *  - **`<1.0`** provides the Cordis service `openvikingMemory`. That object is
 *    the authoritative source for the session key, the actor peer and the
 *    fully resolved settings, and it stays the first choice when present.
 *  - **`>=1.0`** (an architecture rewrite) provides no service at all. Mounting
 *    is then read from the profile loader entry, the installed manifest is the
 *    version source, and the effective settings are re-derived from the same
 *    layers the plugin itself reads: its profile row's config, `OPENVIKING_*`
 *    environment variables, `~/.openviking/ovcli.conf` (`plugin` and
 *    `plugin.dsh`), and `~/.openviking/ov.conf`'s `dsh` section, over the
 *    schema defaults published by 1.0.x.
 *
 * Probing the service alone is what made a healthy 1.0.x install look unmounted;
 * treating "the runtime is not introspectable" as "not installed" is worse than
 * saying so, so the state distinguishes the two.
 *
 * Every read here is optional and total: a missing profile, an unreadable file
 * or a host without the loader service degrades to the next signal instead of
 * throwing. Nothing is written and no third-party object is mutated.
 */
import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve as resolvePath } from 'node:path'
import { readMemoryPluginVersion } from './local-state.ts'

/** Package name of the official memory plugin. */
export const MEMORY_PLUGIN_NAME = '@openviking/dsh-memory-plugin'
/** Loader entry id its bundle patch inserts. */
export const MEMORY_PLUGIN_ENTRY_ID = 'openviking-memory-runtime'

/**
 * The slice of the pre-1.0 plugin's `openvikingMemory` service this plugin reads.
 *
 * Kept structural on purpose: the service is a plain `ctx.provide` value, not a
 * published type, and only these two fields are ever touched.
 */
export interface OpenVikingMemoryRuntime {
  /**
   * Per-session runtime state. `config` is the plugin's fully resolved
   * configuration (its own schema merged with the profile/env/ovcli layers), so
   * the Doctor and the recall explanation read effective values from here
   * instead of re-deriving the plugin's precedence.
   */
  states?: Map<
    unknown,
    {
      ovSessionId?: string
      config?: Record<string, unknown> & { peerId?: string; commitTokenThreshold?: number }
    }
  >
}

/** Which architecture answered, when one did. */
export type MemoryPluginMode = 'service' | 'installed' | 'none'

/** One snapshot of the official plugin, as this release can see it. */
export interface MemoryPluginState {
  /** The plugin is installed *and* active in the profile. */
  mounted: boolean
  mode: MemoryPluginMode
  version: string | null
  /** The pre-1.0 service object, when the running plugin provides one. */
  runtime: OpenVikingMemoryRuntime | null
  /**
   * Settings resolved from the plugin's own layers for the 1.0+ architecture.
   * `null` when the service supplied them (pre-1.0), when a service-less legacy
   * install cannot be introspected, or when the files could not be resolved.
   */
  config: Record<string, unknown> | null
}

/** The state for "no official plugin is mounted" — also the unit-test default. */
export function noMemoryPlugin(): MemoryPluginState {
  return { mounted: false, mode: 'none', version: null, runtime: null, config: null }
}

/** The host services this probe needs; narrower than Cordis's full `Context`. */
export interface MemoryPluginHost {
  get(key: string): unknown
}

export interface MemoryPluginProbeOptions {
  host: MemoryPluginHost
  /** Installed-manifest reader; tests pin it so no real profile is required. */
  pluginVersion?: () => string | null
  env?: NodeJS.ProcessEnv
  /** OpenViking home override; defaults to `OPENVIKING_HOME`, else `~/.openviking`. */
  home?: string
}

interface LoaderEntryView {
  config?: unknown
  disabled?: boolean
}

/**
 * Read the official plugin's mount state.
 *
 * The mount and architecture are re-read on every call rather than cached: this
 * plugin's `apply` can run before the memory plugin's (the enhance row sits
 * before it in the desktop profile's bundle list), so "not there yet", "no
 * service yet" and "service now present" are all states a boot can pass
 * through, and the pre-1.0 service must still win once it appears. Both checks
 * are cheap host lookups.
 *
 * What *is* cached is the expensive, boot-fixed part: the installed manifest's
 * version (until it resolves) and the settings derived from files the running
 * plugin read at startup. A changed config file still only takes effect after a
 * DSH restart, exactly as it does for the official plugin.
 */
export class MemoryPluginProbe {
  private readonly host: MemoryPluginHost
  private readonly pluginVersion: () => string | null
  private readonly env: NodeJS.ProcessEnv
  private readonly home: string | undefined
  /** Resolved once; a failed read is retried because the profile may still install. */
  private versionCache: string | null | undefined
  private settingsCache: { version: string | null; value: Record<string, unknown> } | undefined

  // Plain field assignment rather than constructor parameter properties: Node's
  // type stripping cannot erase the latter, as `commit-service.ts` documents.
  constructor(options: MemoryPluginProbeOptions) {
    this.host = options.host
    this.pluginVersion = options.pluginVersion ?? readMemoryPluginVersion
    this.env = options.env ?? process.env
    this.home = options.home
    this.versionCache = undefined
    this.settingsCache = undefined
  }

  /** One snapshot of the official plugin as it is right now. */
  state(): MemoryPluginState {
    return this.detect()
  }

  private detect(): MemoryPluginState {
    const version = this.version()
    const runtime = this.runtime()
    if (runtime !== null) {
      return { mounted: true, mode: 'service', version, runtime, config: null }
    }
    const loader = this.loaderEntry()
    if (loader.available) {
      // With the loader in reach, its entry is the honest mount answer: an
      // installed package that the profile never enabled (or disabled later) has
      // no entry, and that is exactly the state the old warning was for.
      if (loader.entry === null || loader.entry.disabled === true) {
        return { ...noMemoryPlugin(), version }
      }
      return {
        mounted: true,
        mode: 'installed',
        version,
        runtime: null,
        config: this.settings(version, loader.entry.config),
      }
    }
    // No loader service (a narrower host, or unit contexts). The installed
    // manifest is then the only signal left; believing it is the better default
    // than repeating the false negative this probe exists to remove.
    if (version !== null) {
      return { mounted: true, mode: 'installed', version, runtime: null, config: this.settings(version, null) }
    }
    return noMemoryPlugin()
  }

  private version(): string | null {
    if (this.versionCache !== undefined) return this.versionCache
    let version: string | null
    try {
      version = this.pluginVersion()
    } catch {
      version = null
    }
    // A null read is retried: the profile may still be installing/starting.
    if (version !== null) this.versionCache = version
    return version
  }

  private runtime(): OpenVikingMemoryRuntime | null {
    try {
      const value = this.host.get('openvikingMemory')
      return value !== null && typeof value === 'object' ? (value as OpenVikingMemoryRuntime) : null
    } catch {
      return null
    }
  }

  private loaderEntry(): { available: boolean; entry: LoaderEntryView | null } {
    try {
      const loader = this.host.get('loader') as { entries?: () => Iterable<unknown> } | undefined
      if (loader === null || typeof loader?.entries !== 'function') return { available: false, entry: null }
      for (const candidate of loader.entries()) {
        const options = (candidate as { options?: { name?: unknown; id?: unknown; config?: unknown } } | null)?.options
        if (options === undefined || options === null) continue
        if (options.name !== MEMORY_PLUGIN_NAME && options.id !== MEMORY_PLUGIN_ENTRY_ID) continue
        const disabled = (candidate as { disabled?: unknown }).disabled === true
        return { available: true, entry: { config: options.config, disabled } }
      }
      return { available: true, entry: null }
    } catch {
      return { available: false, entry: null }
    }
  }

  private settings(version: string | null, profileInput: unknown): Record<string, unknown> | null {
    // A pre-1.0 install whose service is missing is a broken mount, not a
    // config source: reporting this release's schema defaults would be a new
    // lie, so the Doctor keeps its checks skipped for that combination.
    if (pluginGeneration(version) === 'legacy') return null
    if (this.settingsCache !== undefined && this.settingsCache.version === version) return this.settingsCache.value
    try {
      const value = resolveMemoryPluginSettings({ env: this.env, home: this.home, profileInput })
      this.settingsCache = { version, value }
      return value
    } catch {
      return null
    }
  }
}

/** The major-version generation of an installed plugin, when it parses. */
export function pluginGeneration(version: string | null): 'modern' | 'legacy' | 'unknown' {
  if (version === null) return 'unknown'
  const match = /^(\d+)\.\d+\.\d+/.exec(version.trim())
  if (match === null) return 'unknown'
  return Number(match[1]) >= 1 ? 'modern' : 'legacy'
}

/** One knob as the 1.0.x schema declares it; the fields this release reads. */
interface Knob {
  name: string
  type: 'bool' | 'int' | 'number' | 'enum' | 'string' | 'list' | 'template'
  default: unknown
  env?: string
  aliases?: string[]
  values?: string[]
  min?: number
  max?: number
}

/**
 * The slice of `@openviking/dsh-memory-plugin@1.0.x`'s `shared/config-schema.mjs`
 * this release resolves and displays.
 *
 * Copied rather than imported: the package's export map exposes only its entry
 * point, and reaching into another plugin's private files from a published
 * bundle would break on its next internal reshuffle. The names, env vars,
 * aliases, defaults and clamps are its published contract; a future 1.0.x that
 * adds knobs simply leaves them out of the Doctor's table rather than showing a
 * wrong value. `harness` overrides are already folded in for DSH where the
 * official loader would apply one (`captureToolResults`).
 */
const KNOBS: readonly Knob[] = [
  { name: 'enabled', type: 'bool', default: true, env: 'OPENVIKING_MEMORY_ENABLED' },
  { name: 'mcpEnabled', type: 'bool', default: true },
  { name: 'peerId', type: 'string', default: '', env: 'OPENVIKING_PEER_ID', aliases: ['peer_id'] },
  { name: 'peerSource', type: 'template', default: '', env: 'OPENVIKING_PEER_SOURCE' },
  { name: 'autoRecall', type: 'bool', default: true, env: 'OPENVIKING_AUTO_RECALL' },
  { name: 'recallLimit', type: 'int', default: 10, min: 1, max: 50, env: 'OPENVIKING_RECALL_LIMIT' },
  {
    name: 'scoreThreshold',
    type: 'number',
    default: 0.35,
    min: 0,
    max: 1,
    env: 'OPENVIKING_SCORE_THRESHOLD',
    aliases: ['recallScoreThreshold'],
  },
  {
    name: 'recallTokenBudget',
    type: 'int',
    default: 2000,
    min: 200,
    max: 50000,
    env: 'OPENVIKING_RECALL_TOKEN_BUDGET',
    aliases: ['recallBudget'],
  },
  { name: 'recallMaxTokens', type: 'int', default: 1600, min: 64, max: 200000, env: 'OPENVIKING_RECALL_MAX_TOKENS' },
  { name: 'recallDedupTurns', type: 'int', default: 5, min: 0, max: 20, env: 'OPENVIKING_RECALL_DEDUP_TURNS' },
  {
    name: 'recallQueryExpansion',
    type: 'enum',
    values: ['auto', 'off'],
    default: 'auto',
    env: 'OPENVIKING_RECALL_QUERY_EXPANSION',
  },
  {
    name: 'recallCompress',
    type: 'string',
    default: 'off',
    env: 'OPENVIKING_RECALL_COMPRESS',
    aliases: ['recallRewrite'],
  },
  {
    name: 'recallPeerScope',
    type: 'enum',
    values: ['all', 'actor'],
    default: 'all',
    env: 'OPENVIKING_RECALL_PEER_SCOPE',
  },
  {
    name: 'commitTokenThreshold',
    type: 'int',
    default: 100000,
    min: 1000,
    max: 1000000,
    env: 'OPENVIKING_COMMIT_TOKEN_THRESHOLD',
  },
  {
    name: 'profileTokenBudget',
    type: 'int',
    default: 10000,
    min: 500,
    max: 50000,
    env: 'OPENVIKING_PROFILE_TOKEN_BUDGET',
    aliases: ['profileBudget'],
  },
  { name: 'captureToolResults', type: 'bool', default: true, env: 'OPENVIKING_CAPTURE_TOOL_RESULTS' },
  { name: 'autoCapture', type: 'bool', default: true, env: 'OPENVIKING_AUTO_CAPTURE', aliases: ['syncTurns'] },
  { name: 'recallExcludeUris', type: 'list', default: [], env: 'OPENVIKING_RECALL_EXCLUDE_URIS' },
]

export interface MemorySettingsInput {
  env?: NodeJS.ProcessEnv
  home?: string
  /** Raw config of the plugin's profile loader row, when the loader supplies it. */
  profileInput?: unknown
}

/**
 * Resolve the 1.0+ plugin's effective settings from the layers it reads.
 *
 * Order, lowest first, matching `resolveConfig()` in the official plugin:
 * `ov.conf`'s `dsh` section, the profile loader row's config, `ovcli.conf`'s
 * shared `plugin` keys, its `plugin.dsh` override, then the `OPENVIKING_*`
 * environment. The per-workspace `.openviking/config.json` layer is the one
 * approximation here: the Doctor knows a session id, not the session's working
 * directory, so a workspace override is not applied (the plugin's own session
 * paths still use it at runtime).
 */
export function resolveMemoryPluginSettings(input: MemorySettingsInput = {}): Record<string, unknown> {
  const env = input.env ?? process.env
  const files = readMemoryConfigFiles(env, input.home)
  const legacy: Record<string, unknown> = {
    ...objectSection(files.ov.dsh),
    ...objectSection(input.profileInput),
  }
  const plugin = objectSection(files.cli.plugin)
  const shared: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(plugin)) {
    // `plugin.dsh` is the per-harness override, merged below; every other
    // object-valued key is another harness's section.
    if (key === 'dsh' || (value !== null && typeof value === 'object' && !Array.isArray(value))) continue
    shared[key] = value
  }
  // Both spellings of the harness name find the same override, as the official
  // loader accepts both.
  const scoped: Record<string, unknown> = {
    ...objectSection(plugin.dsh),
    ...objectSection(plugin['dsh-memory-plugin']),
  }
  const layers = [
    { name: 'ov.conf', data: legacy },
    { name: 'ovcli.conf', data: { ...shared, ...scoped } },
  ]

  const settings: Record<string, unknown> = {}
  const sources: Record<string, string> = {}
  for (const knob of KNOBS) {
    let value = cloneDefault(knob.default)
    for (const layer of layers) {
      // Aliases first so the canonical spelling wins when one layer carries both.
      for (const key of [...(knob.aliases ?? []), knob.name]) {
        if (!Object.prototype.hasOwnProperty.call(layer.data, key)) continue
        if (layer.data[key] === undefined) continue
        const parsed = coerceKnob(knob, layer.data[key])
        if (parsed === UNPARSEABLE) continue
        value = parsed
        sources[knob.name] = layer.name
      }
    }
    if (knob.env !== undefined) {
      const raw = env[knob.env]
      if (raw !== undefined && raw !== null && String(raw) !== '') {
        const parsed = coerceKnob(knob, raw)
        if (parsed !== UNPARSEABLE) {
          value = parsed
          sources[knob.name] = 'env'
        }
      }
    }
    settings[knob.name] = value
  }

  // The Doctor displays the tri-state name the 1.0.x config normalizes to.
  settings.recallRewrite = normalizeRewriteMode(
    env.OPENVIKING_RECALL_COMPRESS ?? env.OPENVIKING_RECALL_REWRITE ?? settings.recallCompress,
  )
  // The resolved peer the plugin would send as its actor: an explicit setter of
  // this harness outranks the account-wide `actor_peer_id`, which outranks the
  // legacy `ov.conf` block. A workspace-derived peer needs the session's cwd and
  // is therefore not guessed here.
  settings.peerId = resolveExplicitPeer(settings, sources, files.cli.actor_peer_id)
  return settings
}

const UNPARSEABLE = Symbol('unparseable')

const TRUE_WORDS = new Set(['1', 'true', 'yes', 'on'])
const FALSE_WORDS = new Set(['0', 'false', 'no', 'off'])

/**
 * Coerce one raw value to the knob's type, mirroring the official loader: an
 * out-of-range value is clamped, a wrong-shaped value is ignored (so the lower
 * layer keeps the field) rather than failing the whole resolution.
 */
function coerceKnob(knob: Knob, raw: unknown): unknown {
  switch (knob.type) {
    case 'bool': {
      if (typeof raw === 'boolean') return raw
      const word = String(raw).trim().toLowerCase()
      if (TRUE_WORDS.has(word)) return true
      if (FALSE_WORDS.has(word)) return false
      return UNPARSEABLE
    }
    case 'int':
    case 'number': {
      if (typeof raw === 'string' && raw.trim() === '') return UNPARSEABLE
      const number = knob.type === 'int' ? Math.round(Number(raw)) : Number(raw)
      if (!Number.isFinite(number)) return UNPARSEABLE
      const floored = knob.min === undefined ? number : Math.max(knob.min, number)
      return knob.max === undefined ? floored : Math.min(knob.max, floored)
    }
    case 'enum': {
      const word = String(raw ?? '').trim()
      return (knob.values ?? []).includes(word) ? word : UNPARSEABLE
    }
    case 'template': {
      if (Array.isArray(raw)) {
        const items = raw.filter((item): item is string => typeof item === 'string').map((item) => item.trim()).filter(Boolean)
        return items.length > 0 ? items : UNPARSEABLE
      }
      const text = String(raw ?? '').trim()
      return text !== '' ? text : UNPARSEABLE
    }
    case 'list': {
      const items = Array.isArray(raw) ? raw : typeof raw === 'string' ? raw.split(',') : null
      if (items === null) return UNPARSEABLE
      return items.filter((item): item is string => typeof item === 'string').map((item) => item.trim()).filter(Boolean)
    }
    default: {
      const text = String(raw ?? '').trim()
      return text !== '' ? text : UNPARSEABLE
    }
  }
}

/** `recallCompress`/`recallRewrite` booleans and the tri-state share one normal form. */
export function normalizeRewriteMode(value: unknown, fallback = 'off'): string {
  const raw = String(value ?? '').trim().toLowerCase()
  if (raw === 'off' || raw === 'client' || raw === 'server' || raw === 'auto') return raw
  if (raw === '1' || raw === 'true' || raw === 'yes') return 'auto'
  if (raw === '0' || raw === 'false' || raw === 'no') return 'off'
  return fallback
}

function resolveExplicitPeer(
  settings: Record<string, unknown>,
  sources: Record<string, string>,
  credentialPeer: unknown,
): string {
  const named = text(settings.peerId)
  const source = sources.peerId ?? ''
  if (source === 'env') return named
  if (source === 'ovcli.conf') return named
  const fromCredentials = text(credentialPeer)
  if (fromCredentials !== '') return fromCredentials
  if (source === 'ov.conf') return named
  return ''
}

function cloneDefault(value: unknown): unknown {
  return Array.isArray(value) ? [...value] : value
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function objectSection(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {}
}

interface MemoryConfigFiles {
  cli: Record<string, unknown>
  ov: Record<string, unknown>
}

/**
 * Read `ovcli.conf` and `ov.conf` from the same paths the official plugin uses,
 * including its `OPENVIKING_*_FILE` overrides and the older layout where a
 * `OPENVIKING_CONFIG_FILE` pointed at an ovcli-shaped file.
 */
function readMemoryConfigFiles(env: NodeJS.ProcessEnv, home: string | undefined): MemoryConfigFiles {
  const base = home !== undefined && home.trim() !== '' ? home.trim() : memoryHome(env)
  const cliConfigured = text(env.OPENVIKING_CLI_CONFIG_FILE)
  const ovConfigured = text(env.OPENVIKING_CONFIG_FILE)
  const cliPath = cliConfigured !== '' ? expandHome(cliConfigured, env) : join(base, 'ovcli.conf')
  const ovPath = ovConfigured !== '' ? expandHome(ovConfigured, env) : join(base, 'ov.conf')
  let cli = readJsonFile(cliPath)
  let ov = readJsonFile(ovPath)
  if (ov !== null && cliConfigured === '' && ovConfigured !== '' && looksLikeOvcli(ov)) {
    // Backward compatibility the official plugin keeps: one file configured for
    // both roles used to be an ovcli.conf.
    cli = ov
    ov = null
  }
  return { cli: cli ?? {}, ov: ov ?? {} }
}

function memoryHome(env: NodeJS.ProcessEnv): string {
  const configured = text(env.OPENVIKING_HOME)
  return configured !== '' ? expandHome(configured, env) : join(homedir(), '.openviking')
}

function expandHome(value: string, env: NodeJS.ProcessEnv): string {
  const home = process.platform === 'win32' ? text(env.USERPROFILE) || homedir() : text(env.HOME) || homedir()
  if (value === '~') return home
  if (value.startsWith('~/')) return join(home, value.slice(2))
  if (process.platform === 'win32' && value.startsWith('~\\')) return join(home, value.slice(2))
  return value
}

function readJsonFile(path: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(readFileSync(path === '' ? '/' : resolvePath(path), 'utf8'))
    return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null
  } catch {
    return null
  }
}

function looksLikeOvcli(file: Record<string, unknown>): boolean {
  if (file.server !== null && typeof file.server === 'object') return false
  return ['url', 'api_key', 'account', 'account_id', 'user', 'user_id', 'actor_peer_id'].some(
    (key) => typeof file[key] === 'string',
  )
}
