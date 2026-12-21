import type { On } from 'claude-code'
import { expect, mock, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'

import type { Model, ModelMap } from '../types'
import { LEADERBOARD, MODELS, SCORES } from './fixtures'
import { candidatesOf, FAMILIES, proposeMap } from './map'
import { ROW_MODELS } from './prices'

const SECRET = 'secret-value-123'
const WITH_TOKEN = { options: { pnyx_token: SECRET } }
const SURFACES = ['terminal', 'desktop'] as const
const DEFAULT_MAP = proposeMap(MODELS, SCORES)!
/** What the version before the "no model in two rows" rule saved. */
const REPEATED_MAP: ModelMap = { ...DEFAULT_MAP, opus: DEFAULT_MAP.fable }

type Reply = { status: number; body?: unknown; headers?: Record<string, string> } | Error

type World = {
  models?: Reply | (() => Reply)
  leaderboard?: Reply
  /** A function answers each `/healthz` anew. */
  healthz?: Reply | (() => Reply)
  stored?: Record<string, unknown>
  /** The button pressed in the dialog; left out, the dialog is dismissed. */
  answer?: string
  /** How long PNYX takes to answer. */
  delayMs?: number
  /** PNYX's answer to each relay. */
  relay?: Reply | (() => Reply)
  /** PNYX's answer to a trace's usage update. */
  traces?: Reply
  /** PNYX's answer to `/consumption/budget`. */
  budget?: Reply
  /** How long PNYX takes to answer a relay. */
  relayDelayMs?: number
  /** The conversation, as `$.session.messages({ as: 'api' })` gives it. */
  messages?: readonly unknown[]
  /** The mode `/pnyx mode` or the setup pane kept; left out, none. */
  behavior?: string
  /** The PNYX URL the setup pane kept; `null` for none. */
  url?: string | null
  /** Input tokens of the last answer, as `$.session.usage()` reports them; none before the first. */
  contextTokens?: number
  /** The button pressed when PNYX's band asks to switch; none leaves the question open. */
  pressed?: 'switch' | 'session' | 'keep'
  /** What Claude reports for each answer; left out, USAGE. */
  usage?: typeof USAGE
  /** Where the session draws; none in a -p run. */
  surfaces?: (typeof SURFACES)[number][]
  /** The surface the band's question is answered on. */
  pressedOn?: (typeof SURFACES)[number]
  /** The git repository the session runs in, by its root; none outside one. */
  repo?: { root: string } | (() => { root: string } | null) | null
  /** The directory the session runs in. */
  cwd?: string
  /** The plugin's icon cannot be read. */
  isIconMissing?: boolean
}

/** A made-up version, so a test shows it is read from plugin.json. */
const VERSION = '9.9.9'
const USER_AGENT = `pnyx-claude-mod/${VERSION} claude-code/2.1.999`

const ok = (body: unknown): Reply => ({ status: 200, body })
/** Recorded from PNYX on 2026-12-18: a local request, its trace id, and the body repeated with the pick. */
const recommends = (tag: string): Reply => ({
  status: 200,
  body: { messages: [], model: 'local', relay_data: { model_tag: tag } },
  headers: { 'Pnyx-Local-Request': 'true', 'Pnyx-Trace-Router': 'trace1', 'Pnyx-Cost-Usd': '0.0001' },
})
const MESSAGES = [{ role: 'user', content: 'What colour is a ripe banana?' }]
const USAGE = {
  model: 'claude-opus-5-5',
  input_tokens: 10,
  output_tokens: 5,
  cache_read_input_tokens: 200,
  cache_creation_input_tokens: 30,
}

/** Stands for the engine and for PNYX, and records what the mod did. */
function worldOf(
  on: On,
  {
    models = ok(MODELS),
    leaderboard = ok(LEADERBOARD),
    healthz = ok('ok'),
    stored = {},
    answer,
    delayMs = 0,
    relay = recommends('grok-4.5'),
    traces = ok({ success: true }),
    budget = ok({
      success: true,
      data: { budget: { plan_balance_usd: 10, credit_balance_usd: 2.4, total_usd: 12.4 } },
    }),
    relayDelayMs = 0,
    contextTokens,
    messages = MESSAGES,
    behavior,
    url = 'https://pnyx.test/',
    pressed,
    surfaces = ['terminal'],
    pressedOn = 'terminal',
    usage = USAGE,
    repo = { root: '/work/app' },
    cwd = '/work/app/src',
    isIconMissing = false,
  }: World = {},
) {
  /** The model each request reached Claude with. */
  const sentToClaude: string[] = []
  const toasts: string[] = []
  const requests: {
    url: string
    init?: { headers?: Record<string, string>; redirect?: string; method?: string; body?: unknown; timeoutMs?: number }
  }[] = []
  const questions: string[] = []
  /** What `/model` was run with. */
  const modelCommands: string[] = []
  const statuses: (string | undefined)[] = []
  const opened: string[] = []
  const logs: string[] = []
  const clock = mock.clock(on)

  mock.store(on, { ...(url !== null && { url }), ...(behavior && { behavior }), ...stored })
  on('command.register', () => ({ value: { command: 'pnyx' } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('ui.status', (_, e) => {
    statuses.push(e.text)
    return { value: undefined }
  })
  on('ui.log', (_, e) => {
    logs.push(e.text)
    return { value: undefined }
  })
  on('ui.open', (_, e) => {
    opened.push(e.id)
    return { value: { isPlaced: true } }
  })
  on('http.fetch', async (_, e) => {
    requests.push(e)
    const isRelay = e.url.includes('/relay/')
    if (isRelay ? relayDelayMs : delayMs) await clock.sleep(isRelay ? relayDelayMs : delayMs)
    const reply = e.url.includes('/insights/leaderboard')
      ? leaderboard
      : e.url.endsWith('/healthz')
        ? typeof healthz === 'function'
          ? healthz()
          : healthz
        : isRelay
          ? typeof relay === 'function'
            ? relay()
            : relay
          : e.url.includes('/traces/')
            ? traces
            : e.url.includes('/consumption/budget')
              ? budget
              : typeof models === 'function'
                ? models()
                : models
    if (reply instanceof Error) return { deny: reply.message }
    const text = typeof reply.body === 'string' ? reply.body : JSON.stringify(reply.body ?? {})
    return { value: { status: reply.status, ok: reply.status === 200, headers: reply.headers ?? {}, text } }
  })
  on('tool.call', { tool: 'AskUserQuestion' }, (_, e) => {
    const { question } = e.questions[0]!
    questions.push(question)
    if (!answer) return { deny: 'dismissed' }
    return { result: { questions: e.questions, answers: { [question]: answer } } }
  })

  on('ui.toast', (_, e) => {
    if (e.text) toasts.push(e.text)
    return { value: undefined }
  })
  on('session.id', () => ({ value: 'session-1' }))
  on('session.surfaces', () => ({ value: surfaces }))
  on('session.repo', () => ({ value: typeof repo === 'function' ? repo() : repo }) as never)
  on('session.cwd', () => ({ value: cwd }))
  on('command.run', { command: 'model' }, (_, e) => {
    modelCommands.push(e.args)
    return { text: `Set model to ${e.args}` }
  })
  on('turn.complete', (_, e) => ({ text: e.answer }))
  on('session.model', () => ({ value: 'claude-opus-5-5' }))
  on('session.messages', () => ({ value: messages }) as never)
  on('fs.read', (_, e) =>
    String(e.path).endsWith('/.claude-plugin/plugin.json')
      ? { value: JSON.stringify({ name: 'pnyx', version: VERSION }) }
      : String(e.path).endsWith('/assets/icon.png') && !isIconMissing
        ? { value: { base64: FAKE_PNG } }
        : { deny: `no file ${e.path}` },
  )
  on('session.version', () => ({ value: { version: '2.1.999', base: '2.1.999', builtAt: '' } }))
  on('session.usage', () => ({ value: { context: { tokens: contextTokens, window: 1_000_000 }, limits: [] } }) as never)
  on('turn.step', async function* (_, e) {
    sentToClaude.push(e.model)
    // Claude reports the model that answered by its id; the mod switches by row name.
    const answered = { ...usage, model: ROW_MODELS[e.model as keyof typeof ROW_MODELS] ?? e.model }
    yield { kind: 'text', index: 0, text: 'Red.' }
    yield { kind: 'stop', stopReason: 'end_turn', usage: answered }
    return { turnId: e.turnId, index: e.index, answer: 'Red.', toolUses: [], stopReason: 'end_turn', usage: answered }
  })

  /**
   * One model request, read to its end, and its turn ended; a question the band asks is
   * recorded and answered with `pressed`. The clock moves only when the test moves it.
   */
  const ask = async ($: Engine, model = 'claude-opus-5-5', agentId?: string, turnId = 't1'): Promise<string> => {
    const stepping = (async () => {
      let text = ''
      for await (const chunk of $.turn.step({ turnId, index: 0, model, messageCount: 1, agentId })) {
        if (chunk.kind === 'text') text += chunk.text
      }
      return text
    })()
    await clock.settle()
    const band = await bandOn($, pressedOn)
    const question = await band.find({ type: 'Box', key: 'ask' })
    if (question) questions.push(question.text)
    if (question && pressed) await band.press({ key: pressed })
    await band.unmount()
    const text = await stepping
    await $.turn.complete({ turnId, agentId, answer: text, durationMs: 1, isAborted: false, reason: 'answer' })
    await clock.settle()
    return text
  }

  /** Starts a session; the check it leaves running goes as far as the clock lets it. */
  const start = async ($: Engine): Promise<void> => {
    await $.session.start({ cwd: '/', surface: null, isInteractive: false })
    await clock.settle()
  }

  return { requests, questions, modelCommands, statuses, opened, logs, clock, start, ask, sentToClaude, toasts }
}

async function run($: Engine, args = ''): Promise<string> {
  const { text } = await $.command.run({
    command: 'pnyx',
    args,
    origin: { kind: 'composer' },
    presentation: { isFullscreen: false, columns: 80 },
  })

  return text ?? ''
}

/** The status word: the Text after "Status: ". */
async function statusOf(ui: Awaited<ReturnType<typeof bandOn>>) {
  const texts = await ui.findAll({ type: 'Text' })
  return texts[texts.findIndex(text => text.text === 'Status: ') + 1]
}

const bandOn = ($: Engine, surface: (typeof SURFACES)[number], isCollapsed = false) =>
  $.ui.mount({
    plugin: 'pnyx',
    surface,
    component: 'AbovePrompt',
    props: { hasSurvey: false, isCollapsed, isWorking: false, maxRows: 10, bodyColumns: 80, view: {} },
  } as never)

/** The band's first line as one string of its facts, and the color of its status word. */
async function routingOn($: Engine, surface: (typeof SURFACES)[number] = 'terminal') {
  const ui = await bandOn($, surface)
  const parts = await ui.findAll({ type: 'Box', key: 'part' })
  const status = await statusOf(ui)
  expect(await ui.find({ type: 'Text', text: '●' })).toBe(undefined)
  await ui.unmount()
  const text = parts.map(part => part.text.replace(/\s+/g, ' ').trim()).join(' · ')
  return status && { text: `PNYX Routing: ${text}`, props: { color: status.props.color } }
}

/** List prices of the Claude model each row stands for, USD per million tokens: input;output;cache read. */
const LIST_PRICES = { haiku: '0.1;0.5;0.01', sonnet: '2;10;0.1', opus: '4;20;0.2', fable: '8;40;0.2' }
/** Stands for the icon's PNG bytes, which the test engine does not read from disk. */
const FAKE_PNG = 'iVBORw0KGgo'.padEnd(200, 'A')
const BALANCE = { 'Pnyx-Budget-Total-Usd': '12.4' }

const paneOn = ($: Engine, surface: (typeof SURFACES)[number]) =>
  $.ui.mount({
    plugin: 'pnyx',
    surface,
    component: 'Pane',
    requestId: 'pnyx-setup',
    props: {
      title: 'PNYX setup',
      isFocused: true,
      bodyColumns: 60,
      placement: 'dock',
      scroll: { offset: 0, bodyRows: 20 },
      view: {},
    },
  } as never)

test('without a token nothing is requested or asked', { options: { pnyx_token: '' } }, async ($, on) => {
  const world = worldOf(on)
  await world.start($)

  expect(world.requests.length).toBe(0)
  expect(world.questions.length).toBe(0)
  const routing = await routingOn($)
  expect(routing?.text).toBe('PNYX Routing: Status: API key required')
  expect(routing?.props.color).toBe('red')
  expect(await hintOn($, 'terminal')).toBe('/plugin configure pnyx')
  expect(await hintOn($, 'desktop')).toBe('/plugin configure pnyx')
  expect(await run($)).toContain('API key: Missing · /plugin configure pnyx')
})

/** The command the band highlights after its facts, with what follows it. */
async function hintOn($: Engine, surface: (typeof SURFACES)[number]) {
  const ui = await bandOn($, surface)
  const hint = await ui.find({ type: 'Box', key: 'hint' })
  await ui.unmount()
  return hint?.text
}

test('insights is asked once, with the token, no trailing slash and no redirects', WITH_TOKEN, async ($, on) => {
  const world = worldOf(on, { stored: { map: DEFAULT_MAP } })
  await world.start($)

  expect(world.requests.length).toBe(1)
  expect(world.requests[0]!.url).toBe('https://pnyx.test/insights/models?service=text-generation')
  expect(world.requests[0]!.init?.headers).toEqual({ Authorization: `Bearer ${SECRET}`, 'User-Agent': USER_AGENT })
  expect(world.requests[0]!.init?.redirect).toBe('manual')
  expect((await routingOn($))?.text).toBe('PNYX Routing: Status: Connected · Mode: Ask · Model: Opus')
  expect(world.questions.length).toBe(0)
})

for (const [status, words] of [
  [401, 'invalid token'],
  [403, 'cannot read insights'],
] as const) {
  test(`${status} shows the red band on every surface`, WITH_TOKEN, async ($, on) => {
    const world = worldOf(on, { models: { status } })
    await world.start($)

    for (const surface of SURFACES) {
      const ui = await bandOn($, surface)
      const routing = await ui.find({ type: 'Box', key: 'routing' })
      expect(routing?.text).toMatch(new RegExp(words, 'i'))
      expect(routing?.text).toContain('No traces will be recorded')
      expect((await ui.find({ type: 'Box', key: 'hint' }))?.text).toContain('/plugin configure pnyx')
      expect((await statusOf(ui))?.props.color).toBe('red')
      await ui.unmount()
    }
    expect(world.statuses.at(-1)).toBe(undefined)
    expect(world.questions.length).toBe(0)
    expect(await run($)).toMatch(new RegExp(words, 'i'))
  })
}

for (const [name, models] of [
  ['a redirect', { status: 301 }],
  ['a server error', { status: 500 }],
  ['an answer that is not JSON', { status: 200, body: '<html>' }],
  ['an answer that is not a list', { status: 200, body: { message: 'x' } }],
  ['no network', new Error(`connect failed with ${SECRET}`)],
] as const) {
  test(`${name} reads as unreachable and keeps the saved map`, WITH_TOKEN, async ($, on) => {
    const world = worldOf(on, { models, stored: { map: DEFAULT_MAP } })
    await world.start($)

    expect(world.requests.length).toBe(1)
    expect((await routingOn($))?.text).toMatch(/^PNYX Routing: Status: Unreachable \(.+\)$/)
    const text = await run($)
    expect(text).toMatch(/^Status: Unreachable \(.+\)$/m)
    expect(await run($, 'models')).toContain('Haiku → anthropic/claude-haiku-4.5')
    expect(text + world.logs.join()).not.toContain(SECRET)
  })
}

test('the session starts while PNYX has not answered', WITH_TOKEN, async ($, on) => {
  const world = worldOf(on, { stored: { map: DEFAULT_MAP }, delayMs: 9000 })
  await world.start($)

  expect(await run($)).toContain('Status: Checking…')
  await world.clock.advance(9000)
  expect(await run($)).toContain('Status: Connected')
})

test('[Use it] saves the proposed map and the next session does not ask', WITH_TOKEN, async ($, on) => {
  const world = worldOf(on, { answer: 'Use it' })
  await world.start($)

  expect(world.questions.length).toBe(1)
  expect(world.questions[0]).toContain('Opus → x-ai/grok-4.5')
  expect(await run($, 'models')).toContain('Opus → x-ai/grok-4.5')

  await world.start($)
  expect(world.questions.length).toBe(1)
  expect(world.requests.filter(request => request.url.includes('leaderboard')).length).toBe(1)
})

for (const answer of ['Not now', undefined, 'something typed']) {
  test(`"${answer ?? 'dismissed'}" saves nothing and the next session asks again`, WITH_TOKEN, async ($, on) => {
    const world = worldOf(on, { answer })
    await world.start($)
    expect((await routingOn($))?.text).toContain('Connected · No model map, see /pnyx setup')

    await world.start($)
    expect(world.questions.length).toBe(2)
  })
}

test('without a ranking the dialog offers the rows matched by name', WITH_TOKEN, async ($, on) => {
  const world = worldOf(on, { leaderboard: { status: 500 }, answer: 'Use it' })
  await world.start($)

  expect(world.questions[0]).toContain('Sonnet → anthropic/claude-sonnet-4.6')
  expect(world.questions[0]).toContain('Opus → no trace')
  expect(await run($, 'models')).toContain('Opus → no trace')
})

test('with nothing to propose the dialog only offers to edit', WITH_TOKEN, async ($, on) => {
  const unusable = MODELS.filter(model => model.max_model_len === null)
  const world = worldOf(on, { models: ok(unusable), answer: 'Edit' })
  await world.start($)

  expect(world.questions[0]).toContain('no model to propose')
  expect(world.opened).toEqual(['pnyx-setup'])
})

test('a saved map of frozen models shows no notice', WITH_TOKEN, async ($, on) => {
  const world = worldOf(on, { stored: { map: DEFAULT_MAP } })
  await world.start($)

  const ui = await bandOn($, 'desktop')
  expect(await ui.find({ type: 'Text', text: /is gone|two Claude models/ })).toBe(undefined)
  await ui.unmount()
})

for (const surface of SURFACES) {
  test(
    `the setup pane shows the URL, the API key, the mode and the models, on ${surface}`,
    WITH_TOKEN,
    async ($, on) => {
      const world = worldOf(on, { stored: { map: DEFAULT_MAP } })
      await world.start($)

      const ui = await paneOn($, surface)
      expect((await ui.find({ type: 'Box', key: 'url' }))?.text).toBe('URLhttps://pnyx.test')
      const field = await ui.find({ type: 'Input', key: 'new-url' })
      expect(field?.props.value).toBe('')
      expect(field?.props.placeholder).toBe('Another URL, then Enter')
      expect((await ui.find({ type: 'Box', key: 'api-key' }))?.text).toContain('Set')
      expect((await ui.find({ type: 'Select', key: 'mode' }))?.props.value).toBe('ask')
      expect(await ui.find({ type: 'Select', key: 'haiku' })).toBeDefined()
      await ui.unmount()
    },
  )
}

for (const surface of SURFACES) {
  test(
    `the setup pane is headed by PNYX and keeps each section in a card, rows lined up, on ${surface}`,
    WITH_TOKEN,
    async ($, on) => {
      const world = worldOf(on, { stored: { map: DEFAULT_MAP } })
      await world.start($)

      const ui = await paneOn($, surface)
      expect((await ui.find({ type: 'Box', key: 'header' }))?.text).toBe(' PNYX Setup')
      expect((await ui.find({ type: 'Text', text: ' PNYX ' }))?.props.backgroundColor).toBe('#7209B7')
      for (const [key, title] of [
        ['connection', 'Connection'],
        ['behavior', 'Mode'],
        ['models', 'Models'],
      ] as const) {
        const card = await ui.find({ type: 'Box', key })
        expect(card?.props.borderStyle).toBe('round')
        expect(card?.text.startsWith(title)).toBe(true)
      }
      const labels = await ui.findAll({ type: 'Box', key: 'label' })
      expect(labels.map(label => label.text)).toEqual(['URL', 'API key', 'Haiku', 'Sonnet', 'Opus', 'Fable'])
      expect(new Set(labels.map(label => `${label.props.width}/${label.props.flexShrink}`))).toEqual(new Set(['9/0']))
      expect((await ui.find({ type: 'Box', key: 'behavior' }))?.text).toContain(
        'What to do when PNYX recommends another model',
      )
      expect((await ui.find({ type: 'Text', text: 'Opus' }))?.props.color).toBe('#FB923C')
      expect((await ui.find({ type: 'Box', key: 'save-state' }))?.text).toBe('✓ Saved')
      await ui.unmount()
    },
  )
}

for (const [raw, reason] of [
  ['ENOTFOUND: getaddrinfo ENOTFOUND pnyx.invalid', 'pnyx.invalid not found'],
  ['connect ECONNREFUSED 127.0.0.1:443', 'connection refused'],
  ['ETIMEDOUT: connect ETIMEDOUT 10.0.0.1:443', 'timed out'],
  ['ECONNRESET: socket hang up', 'connection reset'],
  ['certificate has expired', 'certificate has expired'],
  ['no complete answer within 10000ms', 'no answer within 10 s'],
] as const) {
  test(`a network error reads in plain words: ${reason}`, WITH_TOKEN, async ($, on) => {
    const world = worldOf(on, { models: FETCH_FAILED(raw) })
    await world.start($)
    expect((await routingOn($))?.text).toBe(`PNYX Routing: Status: Unreachable (${reason})`)
  })
}

test(
  '/pnyx setup defaults puts back the gateway, Ask and the models PNYX proposes, and keeps the key',
  WITH_TOKEN,
  async ($, on) => {
    const world = worldOf(on, { url: 'https://other.test', behavior: 'switch', stored: { map: REPEATED_MAP } })
    await world.start($)
    const before = world.requests.length

    expect(await run($, 'setup defaults')).toBe(
      'PNYX defaults: URL https://gateway.pnyxai.com, mode Ask, the models PNYX proposes. The API key is unchanged.',
    )
    expect(world.requests.slice(before).map(one => new URL(one.url).pathname)).toEqual([
      '/insights/models',
      '/insights/leaderboard',
    ])
    expect(world.requests.at(-1)!.url.startsWith('https://gateway.pnyxai.com/')).toBe(true)
    expect(world.requests.at(-1)!.init?.headers).toEqual({
      Authorization: `Bearer ${SECRET}`,
      'User-Agent': USER_AGENT,
    })
    expect((await routingOn($))?.text).toBe('PNYX Routing: Status: Connected · Mode: Ask · Model: Opus')
    expect(await run($, 'models')).toContain(`Opus → ${DEFAULT_MAP.opus!.model_name}`)

    await world.start($)
    expect(await run($)).toContain('PNYX v9.9.9 · https://gateway.pnyxai.com')
    expect(await run($)).toContain('Mode: Ask')
    expect(world.questions.length).toBe(0)
  },
)

test('/pnyx setup defaults with no map yet saves the one PNYX proposes, without asking', WITH_TOKEN, async ($, on) => {
  const world = worldOf(on, { answer: 'Not now' })
  await world.start($)
  const asked = world.questions.length

  expect(await run($, 'setup defaults')).toBe(
    'PNYX defaults: URL https://gateway.pnyxai.com, mode Ask, the models PNYX proposes. The API key is unchanged.',
  )
  expect(world.questions.length).toBe(asked)
  expect(await run($, 'models')).toContain(`Opus → ${DEFAULT_MAP.opus!.model_name}`)
})

test(
  '/pnyx setup defaults without a key resets the URL and the mode, and leaves the models',
  { options: { pnyx_token: '' } },
  async ($, on) => {
    const world = worldOf(on, { url: 'https://other.test', behavior: 'switch', stored: { map: REPEATED_MAP } })
    await world.start($)

    expect(await run($, 'setup defaults')).toBe(
      'PNYX defaults: URL https://gateway.pnyxai.com, mode Ask. The models stay as they are until the API key is set: /plugin configure pnyx',
    )
    expect(world.requests.length).toBe(0)
    expect(await run($, 'models')).toContain(`Opus → ${REPEATED_MAP.opus!.model_name}`)
  },
)

for (const typed of [
  'http://gateway.example.com',
  'https://gateway.pnyxai.com@attacker.example',
  'https://user:pass@gateway.pnyxai.com',
]) {
  test(
    `the setup pane refuses ${typed}: the token would leave in clear or to another host`,
    WITH_TOKEN,
    async ($, on) => {
      const world = worldOf(on, { stored: { map: DEFAULT_MAP } })
      await world.start($)
      const before = world.requests.length

      const ui = await paneOn($, 'terminal')
      await ui.input({ key: 'new-url', text: typed })
      expect((await ui.find({ type: 'Text', text: /not saved/ }))?.text).toContain('https')
      await ui.unmount()
      expect(world.requests.length).toBe(before)
      expect(await run($)).toContain('PNYX v9.9.9 · https://pnyx.test')
    },
  )
}

for (const typed of ['http://localhost:8080', 'http://127.0.0.1:18771/ok']) {
  test(`the setup pane takes ${typed}, a PNYX on this computer`, WITH_TOKEN, async ($, on) => {
    const world = worldOf(on, { stored: { map: DEFAULT_MAP } })
    await world.start($)
    const ui = await paneOn($, 'terminal')
    await ui.input({ key: 'new-url', text: typed })
    await ui.unmount()
    expect(await run($)).toContain(`PNYX v${VERSION} · ${typed}`)
  })
}

test('the setup pane still draws on desktop when the icon cannot be read', WITH_TOKEN, async ($, on) => {
  const world = worldOf(on, { stored: { map: DEFAULT_MAP }, isIconMissing: true })
  await world.start($)
  const ui = await paneOn($, 'desktop')
  expect((await ui.find({ type: 'Box', key: 'header' }))?.text).toBe(' PNYX Setup')
  await ui.unmount()
})

test('the setup pane changes the mode', WITH_TOKEN, async ($, on) => {
  const world = worldOf(on, { stored: { map: DEFAULT_MAP } })
  await world.start($)

  const ui = await paneOn($, 'terminal')
  await ui.select({ key: 'mode', value: 'switch' })
  await ui.unmount()

  expect(await run($)).toContain('Mode: Switch')
  expect((await routingOn($))?.text).toBe('PNYX Routing: Status: Connected · Mode: Switch · Model: Opus')
})

test('the setup pane saves a new URL, and PNYX is asked there from then on', WITH_TOKEN, async ($, on) => {
  const world = worldOf(on, { stored: { map: DEFAULT_MAP } })
  await world.start($)

  const ui = await paneOn($, 'terminal')
  await ui.input({ key: 'new-url', text: 'https://other.test/' })
  expect((await ui.find({ type: 'Box', key: 'url' }))?.text).toBe('URLhttps://other.test')
  await ui.unmount()

  await world.ask($)
  expect(relaysOf(world).at(-1)?.url).toStartWith('https://other.test/relay/')
  await world.start($)
  expect(await run($)).toContain('PNYX v9.9.9 · https://other.test')
})

test('with no URL kept PNYX is the default gateway', WITH_TOKEN, async ($, on) => {
  const world = worldOf(on, { stored: { map: DEFAULT_MAP }, url: null })
  await world.start($)
  await world.ask($)
  expect(relaysOf(world).at(-1)?.url).toStartWith('https://gateway.pnyxai.com/relay/')
})

test('the setup pane refuses a URL that is not one', WITH_TOKEN, async ($, on) => {
  const world = worldOf(on, { stored: { map: DEFAULT_MAP } })
  await world.start($)

  const ui = await paneOn($, 'terminal')
  await ui.input({ key: 'new-url', text: 'gateway pnyx' })
  expect((await ui.find({ type: 'Text', text: /not a URL/ }))?.text).toBe(
    '"gateway pnyx" is not a URL: it was not saved.',
  )
  await ui.unmount()
  expect(await run($)).toContain('PNYX v9.9.9 · https://pnyx.test')
})

test('without an API key the setup pane says where to set it', { options: { pnyx_token: '' } }, async ($, on) => {
  const world = worldOf(on)
  await world.start($)

  const ui = await paneOn($, 'terminal')
  expect((await ui.find({ type: 'Box', key: 'api-key' }))?.text).toBe('API keyMissing │ /plugin configure pnyx')
  expect((await ui.find({ type: 'Select', key: 'mode' }))?.props.value).toBe('ask')
  expect((await ui.find({ type: 'Text', text: /Models appear/ }))?.text).toBe(
    'Models appear here once the API key is set.',
  )
  expect((await ui.find({ type: 'Box', key: 'url' }))?.text).toBe('URLhttps://pnyx.test')
  await ui.unmount()

  const desktop = await paneOn($, 'desktop')
  expect((await desktop.find({ type: 'Box', key: 'api-key' }))?.text).toBe('API keyMissing │ /plugin configure pnyx')
  await desktop.unmount()
})

test('the band leads with the PNYX icon where the surface draws pictures', WITH_TOKEN, async ($, on) => {
  const world = worldOf(on, { stored: { map: DEFAULT_MAP } })
  await world.start($)

  const desktop = await bandOn($, 'desktop')
  const icon = await desktop.find({ type: 'Image', key: 'icon' })
  expect(icon?.props.alt).toBe(' ')
  expect((icon?.props.source as { png: string }).png.length).toBeGreaterThan(100)
  await desktop.unmount()

  const terminal = await bandOn($, 'terminal')
  expect(await terminal.find({ type: 'Image', key: 'icon' })).toBe(undefined)
  await terminal.unmount()
})

test(
  'the last decision starts under the middle of the PNYX badge, after the icon where there is one',
  WITH_TOKEN,
  async ($, on) => {
    const world = worldOf(on, pickingHaiku('observe'))
    await world.start($)
    await world.ask($)

    const indentOn = async (surface: (typeof SURFACES)[number]) => {
      const ui = await bandOn($, surface)
      const last = await ui.find({ type: 'Box', key: 'last' })
      await ui.unmount()
      return last?.props.paddingLeft
    }
    expect(await indentOn('terminal')).toBe(2)
    expect(await indentOn('desktop')).toBe(6)
  },
)

const labelsOf = async (ui: Awaited<ReturnType<typeof paneOn>>, key: string) =>
  ((await ui.find({ type: 'Select', key }))?.props.options as { label: string }[]).map(option => option.label)

test('the pane does not save a map with one model in two rows', WITH_TOKEN, async ($, on) => {
  const world = worldOf(on, { stored: { map: REPEATED_MAP } })
  await world.start($)

  const ui = await paneOn($, 'desktop')
  expect(await ui.find({ type: 'Button', key: 'save' })).toBe(undefined)
  expect((await ui.find({ type: 'Text', text: /two rows/ }))?.text).toContain('deepseek/deepseek-v4.1-flash')
  await ui.select({ key: 'opus', value: 'external_grok-4.5' })
  await ui.press({ key: 'save' })
  await ui.unmount()

  expect(await run($, 'models')).toContain('Opus → x-ai/grok-4.5')
})

for (const surface of SURFACES) {
  test(`the pane edits one row and keeps it, on ${surface}`, WITH_TOKEN, async ($, on) => {
    const world = worldOf(on, { answer: 'Edit' })
    await world.start($)
    expect(world.opened).toEqual(['pnyx-setup'])

    const ui = await paneOn($, surface)
    await ui.select({ key: 'haiku', value: 'external_qwen3.8-flash' })
    await ui.select({ key: 'fable', value: 'none' })
    expect(await run($)).toContain('Models: none yet · /pnyx setup')
    expect((await ui.find({ type: 'Box', key: 'save-state' }))?.text).toBe('Unsaved changes')
    await ui.press({ key: 'save' })
    expect((await ui.find({ type: 'Box', key: 'save-state' }))?.text).toBe('✓ Saved')
    await ui.unmount()

    await world.start($)
    const text = await run($, 'models')
    expect(text).toContain('Haiku → qwen/qwen3.8-flash')
    expect(text).toContain('Sonnet → anthropic/claude-sonnet-4.6')
    expect(text).toContain('Fable → no trace')
    expect(world.questions.length).toBe(1)
  })

  test(`the pane marks each model frozen or live and offers none twice, on ${surface}`, WITH_TOKEN, async ($, on) => {
    const world = worldOf(on, { answer: 'Edit' })
    await world.start($)

    const ui = await paneOn($, surface)
    expect(await labelsOf(ui, 'haiku')).toEqual([
      'no trace',
      'anthropic/claude-haiku-4.5 (frozen)',
      'qwen/qwen3.8-flash (live)',
      'qwen/qwen4-35b-a3b (live)',
    ])
    await ui.select({ key: 'haiku', value: 'external_qwen3.8-flash' })
    expect(await labelsOf(ui, 'opus')).toEqual([
      'no trace',
      'anthropic/claude-haiku-4.5 (frozen)',
      'qwen/qwen4-35b-a3b (live)',
      'x-ai/grok-4.5 (frozen)',
    ])
    await ui.unmount()
  })

  test(`a model in two rows shows a notice, [Keep as is] silences it, on ${surface}`, WITH_TOKEN, async ($, on) => {
    const world = worldOf(on, { stored: { map: REPEATED_MAP } })
    await world.start($)

    const ui = await bandOn($, surface)
    expect((await ui.find({ type: 'Text', text: /two Claude models/ }))?.text).toContain('deepseek/deepseek-v4.1-flash')
    await ui.press({ key: 'update' })
    expect(world.opened).toEqual(['pnyx-setup'])
    await ui.press({ key: 'keep' })
    expect(await ui.find({ type: 'Text', text: /two Claude models/ })).toBe(undefined)

    await world.start($)
    expect(await ui.find({ type: 'Text', text: /two Claude models/ })).toBe(undefined)
    await ui.unmount()
    expect(await run($, 'models')).toContain('Opus → deepseek/deepseek-v4.1-flash')
  })
}

test('silencing a new change keeps the earlier one silenced', WITH_TOKEN, async ($, on) => {
  const left: Model[] = MODELS.filter(model => model.model_name !== 'anthropic/claude-haiku-4.5')
  const stored = { map: REPEATED_MAP, kept: ['external_deepseek-v4.1-flash repeated'] }
  const world = worldOf(on, { models: ok(left), stored })
  await world.start($)
  const ui = await bandOn($, 'desktop')
  expect((await ui.find({ type: 'Text', text: /is gone/ }))?.text).not.toContain('two Claude models')
  await ui.press({ key: 'keep' })

  await world.start($)
  expect(await ui.find({ type: 'Text', text: /is gone/ })).toBe(undefined)
  await ui.unmount()
})

test('/pnyx never prints the token', WITH_TOKEN, async ($, on) => {
  const world = worldOf(on, { answer: 'Use it' })
  await world.start($)
  const text = (await run($)) + (await run($, 'setup'))

  expect(text).toContain('API key: Set')
  expect(text + world.questions.join() + world.statuses.join() + world.logs.join()).not.toContain(SECRET)
})

for (const surface of SURFACES) {
  test(
    `with a map the band is green, says only the connection and the balance, on ${surface}`,
    WITH_TOKEN,
    async ($, on) => {
      const world = worldOf(on, { models: { ...ok(MODELS), headers: BALANCE }, stored: { map: DEFAULT_MAP } })
      await world.start($)

      const line = await routingOn($, surface)
      expect(line?.text).toBe('PNYX Routing: Status: Connected · Mode: Ask · Model: Opus · Balance: $12.4000')
      expect(line?.props.color).toBe('green')
      expect(world.statuses.filter(Boolean)).toEqual([])

      const ui = await bandOn($, surface)
      expect((await ui.find({ type: 'Text', text: 'Connected' }))?.props.color).toBe('green')
      const mode = await ui.find({ type: 'Text', text: 'Ask' })
      expect(mode?.props.backgroundColor).toBe(undefined)
      expect(mode?.props.color).toBe('#EAB308')
      await ui.unmount()
    },
  )
}

test('a mapped model that is gone is not green', WITH_TOKEN, async ($, on) => {
  const left = MODELS.filter(model => model.model_name !== 'deepseek/deepseek-v4.1-flash')
  const world = worldOf(on, { models: ok(left), stored: { map: DEFAULT_MAP } })
  await world.start($)

  expect((await routingOn($))?.props.color).toBe('yellow')
})

test('/healthz every minute, with no token, turns connected into unreachable and back', WITH_TOKEN, async ($, on) => {
  const world = worldOf(on, { stored: { map: DEFAULT_MAP }, healthz: { status: 503 } })
  await world.start($)

  await world.clock.advance(60_000)
  const checks = world.requests.filter(request => request.url === 'https://pnyx.test/healthz')
  expect(checks.length).toBe(1)
  expect(checks[0]!.init?.headers).toEqual({ 'User-Agent': USER_AGENT })
  expect(checks[0]!.init?.redirect).toBe('manual')
  expect((await routingOn($))?.text).toBe('PNYX Routing: Status: Unreachable (HTTP 503) · Mode: Ask · Model: Opus')
  expect(world.requests.filter(request => request.url.includes('/insights/models')).length).toBe(1)
})

test('the next 200 from /healthz turns it back to connected', WITH_TOKEN, async ($, on) => {
  let down = true
  const world = worldOf(on, { stored: { map: DEFAULT_MAP }, healthz: () => (down ? { status: 503 } : ok('ok')) })
  await world.start($)

  await world.clock.advance(60_000)
  expect((await routingOn($))?.text).toContain('Unreachable (HTTP 503)')
  down = false
  await world.clock.advance(60_000)
  expect((await routingOn($))?.text).toBe('PNYX Routing: Status: Connected · Mode: Ask · Model: Opus')
})

const MAPPED = { stored: { map: DEFAULT_MAP } }
const relaysOf = ({ requests }: ReturnType<typeof worldOf>) => requests.filter(one => one.url.includes('/relay/'))
const tracesOf = ({ requests }: ReturnType<typeof worldOf>) => requests.filter(one => one.url.includes('/traces/'))
const updatesOf = ({ requests }: ReturnType<typeof worldOf>) => requests.filter(one => one.url.includes('/traces/'))
const refusal = (status: number, message: string): Reply => ({ status, body: { message, success: false } })
/** The fetch refused beneath the plugin, as Claude Code does when the user presses Esc. */
const FETCH_FAILED = (reason: string) => new Error(reason)

test('a request declares the four mapped models with the headers and body of the SPEC', WITH_TOKEN, async ($, on) => {
  const world = worldOf(on, MAPPED)
  await world.start($)
  expect(await world.ask($)).toBe('Red.')

  expect(relaysOf(world).length).toBe(1)
  const { url, init } = relaysOf(world)[0]!
  expect(url).toBe('https://pnyx.test/relay/text-generation/v1/messages')
  expect(init?.method).toBe('POST')
  expect(init?.redirect).toBe('manual')
  const names = FAMILIES.map(family => DEFAULT_MAP[family]!.supplier_string.replace('external_', ''))
  expect(init?.headers).toEqual({
    'Content-Type': 'application/json',
    Authorization: `Bearer ${SECRET}`,
    'Pnyx-Sidecar-Request': 'true',
    'Pnyx-Local-Suppliers': FAMILIES.map(
      (family, i) => `${names[i]};${DEFAULT_MAP[family]!.max_model_len};${LIST_PRICES[family]}`,
    ).join(','),
    'x-claude-code-session-id': 'session-1',
    'User-Agent': USER_AGENT,
  })
  expect(JSON.parse(String(init?.body))).toEqual({ model: 'PNYX/router', messages: MESSAGES })
})

const REMINDER = (text: string) => `<system-reminder>\n${text}\n</system-reminder>`

test("PNYX gets the conversation without Claude Code's system reminders", WITH_TOKEN, async ($, on) => {
  const tool = { type: 'tool_result', tool_use_id: 'u1', content: 'ok' }
  const world = worldOf(on, {
    ...MAPPED,
    messages: [
      {
        role: 'user',
        content: [
          { type: 'text', text: REMINDER('The following skills are available…') },
          { type: 'text', text: 'What is the capital of France?' },
          { type: 'text', text: `${REMINDER("Today's date is 2026-12-18.")}\nAnd of Spain?` },
        ],
      },
      { role: 'assistant', content: [{ type: 'text', text: 'Paris.' }] },
      { role: 'user', content: [tool, { type: 'text', text: REMINDER('auto mode') }] },
      { role: 'user', content: REMINDER('only a reminder') },
    ],
  })
  await world.start($)
  await world.ask($)

  expect(JSON.parse(String(relaysOf(world)[0]!.init?.body)).messages).toEqual([
    {
      role: 'user',
      content: [
        { type: 'text', text: 'What is the capital of France?' },
        { type: 'text', text: 'And of Spain?' },
      ],
    },
    { role: 'assistant', content: [{ type: 'text', text: 'Paris.' }] },
    { role: 'user', content: [tool] },
  ])
})

test('PNYX gets the conversation with its secrets redacted, in text and in tool input', WITH_TOKEN, async ($, on) => {
  const key = 'gh' + 'p_' + 'a'.repeat(36)
  const world = worldOf(on, {
    ...MAPPED,
    messages: [
      { role: 'user', content: `my token is ${key}` },
      {
        role: 'assistant',
        content: [{ type: 'tool_use', id: 'u1', name: 'Bash', input: { command: `curl -H "x: ${SECRET}"` } }],
      },
    ],
  })
  await world.start($)
  await world.ask($)

  expect(JSON.parse(String(relaysOf(world)[0]!.init?.body)).messages).toEqual([
    { role: 'user', content: 'my token is [redacted]' },
    {
      role: 'assistant',
      content: [{ type: 'tool_use', id: 'u1', name: 'Bash', input: { command: 'curl -H "x: [redacted]"' } }],
    },
  ])
})

test('PNYX gets the prompt without the record of a local command like /clear', WITH_TOKEN, async ($, on) => {
  const cleared = [
    '<local-command-caveat>The command below was run directly in Claude Code.</local-command-caveat>',
    '',
    '<command-name>/clear</command-name>',
    '            <command-message>clear</command-message>',
    '            <command-args></command-args>',
    '',
    '<local-command-stdout></local-command-stdout>',
    '',
    'What is the capital of France?',
  ].join('\n')
  const world = worldOf(on, { ...MAPPED, messages: [{ role: 'user', content: [{ type: 'text', text: cleared }] }] })
  await world.start($)
  await world.ask($)

  expect(JSON.parse(String(relaysOf(world)[0]!.init?.body)).messages).toEqual([
    { role: 'user', content: [{ type: 'text', text: 'What is the capital of France?' }] },
  ])
})

test('the recommendation is shown and the request reaches Claude unchanged', WITH_TOKEN, async ($, on) => {
  const world = worldOf(on, {
    stored: { map: DEFAULT_MAP },
    behavior: 'observe',
    relay: recommends('claude-haiku-4.5'),
  })
  await world.start($)
  await world.ask($, 'claude-opus-5-5')

  expect(world.sentToClaude).toEqual(['claude-opus-5-5'])
  expect(world.toasts).toEqual([])
  expect((await lastRequestOn($))?.text).toBe('PNYX last request: Recommends Haiku')
  const text = await run($)
  expect(text).toMatch(/^Last: Recommends Haiku · 0\.0 s · (just now|.+ ago)$/m)
  expect(text).toContain('Requests: 1 recommended · 0 late · 0 failed')
})

test('a "no trace" row is not declared', WITH_TOKEN, async ($, on) => {
  const world = worldOf(on, { stored: { map: { ...DEFAULT_MAP, haiku: null } } })
  await world.start($)
  await world.ask($)

  expect(relaysOf(world)[0]!.init?.headers?.['Pnyx-Local-Suppliers']).not.toContain('haiku')
})

test('the trace is completed with tokens and times', WITH_TOKEN, async ($, on) => {
  const world = worldOf(on, MAPPED)
  await world.start($)
  await world.ask($)

  expect(updatesOf(world).length).toBe(1)
  const { url, init } = updatesOf(world)[0]!
  expect(url).toBe('https://pnyx.test/traces/trace1/update-usage')
  expect(init?.headers?.['Pnyx-Sidecar-Request']).toBe('true')
  expect(JSON.parse(String(init?.body))).toMatchObject({
    prompt_tokens: 240,
    completion_tokens: 5,
    cached_tokens: 200,
    cache_creation_tokens: 30,
    status_code: 200,
  })
})

test('PNYX hanging holds the request for 20 s at most, then it goes out unchanged', WITH_TOKEN, async ($, on) => {
  const world = worldOf(on, { ...MAPPED, relayDelayMs: 60_000 })
  await world.start($)
  const answer = world.ask($)

  await world.clock.advance(19_999)
  expect(world.sentToClaude).toEqual([])
  await world.clock.advance(1)
  expect(await answer).toBe('Red.')
  expect(world.sentToClaude).toEqual(['claude-opus-5-5'])
  expect(await run($)).toContain('Requests: 0 recommended · 1 late · 0 failed')
})

test('without a map nothing is sent', WITH_TOKEN, async ($, on) => {
  const world = worldOf(on)
  await world.start($)
  await world.ask($)
  expect(relaysOf(world).length).toBe(0)

  await world.ask($)
  expect(world.sentToClaude.length).toBe(2)
})

test('a request PNYX is not asked about still counts in what the session spent', WITH_TOKEN, async ($, on) => {
  const world = worldOf(on)
  await world.start($)
  await world.ask($)

  expect(await run($)).toContain('Spent: <$0.01 · Opus 1 (list prices)')
})

test('a request is priced at the model that answered it, not the newest of its row', WITH_TOKEN, async ($, on) => {
  const usage = { ...USAGE, input_tokens: 10_000, output_tokens: 0 }
  const world = worldOf(on, { usage: { ...usage, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } })
  await world.start($)
  await world.ask($, 'claude-opus-4-8')

  // 10,000 input tokens at Opus 4.8's $5 per million; Opus 5.5's $4 would read $0.04.
  expect(await run($)).toContain('Spent: $0.05 · Opus 1 (list prices)')
})

test('/pnyx off stops the relays for this session, /pnyx on brings them back', WITH_TOKEN, async ($, on) => {
  const world = worldOf(on, MAPPED)
  await world.start($)

  expect(await run($, 'off')).toContain('off for this session')
  await world.ask($)
  expect(relaysOf(world).length).toBe(0)
  expect((await routingOn($))?.text).toBe('PNYX Routing: Status: Off for this session')
  expect(await hintOn($, 'terminal')).toBe('/pnyx on')
  expect(await run($)).toContain('Status: Off for this session · /pnyx on')

  expect(await run($, 'on')).toContain('on')
  await world.ask($)
  expect(relaysOf(world).length).toBe(1)
})

test('/pnyx off project keeps every later session of that repository off', WITH_TOKEN, async ($, on) => {
  let root = '/work/app'
  const world = worldOf(on, { ...MAPPED, repo: () => ({ root }) })
  await world.start($)

  expect(await run($, 'off project')).toBe(
    'PNYX is off for app, now and in later sessions. /pnyx on project undoes it.',
  )
  await world.start($)
  await world.ask($)
  expect(relaysOf(world).length).toBe(0)
  expect((await routingOn($))?.text).toBe('PNYX Routing: Status: Off for this project')
  expect(await hintOn($, 'terminal')).toBe('/pnyx on project')

  root = '/work/other'
  await world.start($)
  await world.ask($)
  expect(relaysOf(world).length).toBe(1)

  root = '/work/app'
  await world.start($)
  expect(await run($, 'on project')).toBe('PNYX is on again for app.')
  await world.ask($)
  expect(relaysOf(world).length).toBe(2)
  await world.start($)
  expect((await routingOn($))?.text).toContain('Status: Connected')
})

test('outside a repository the project is the directory the session runs in', WITH_TOKEN, async ($, on) => {
  const world = worldOf(on, { ...MAPPED, repo: null, cwd: '/tmp/scratch' })
  await world.start($)
  expect(await run($, 'off project')).toContain('PNYX is off for scratch,')
})

test('a Desktop session with no folder has no project to keep off', WITH_TOKEN, async ($, on) => {
  const scratch = 'C:\\Users\\me\\AppData\\Roaming\\Claude\\scratch-workspaces\\a1\\b2\\scratch-2026-12-19-e01a5a'
  const world = worldOf(on, { ...MAPPED, repo: null, cwd: scratch })
  await world.start($)
  expect(await run($, 'off project')).toBe('No folder to keep off here; /pnyx off stops this session.')
  await world.ask($)
  expect(relaysOf(world).length).toBe(1)
})

test('/pnyx on in a project kept off turns it on for this session only', WITH_TOKEN, async ($, on) => {
  const world = worldOf(on, MAPPED)
  await world.start($)
  await run($, 'off project')
  expect(await run($, 'on')).toBe('PNYX is on for this session; app stays off for later ones.')
  await world.ask($)
  expect(relaysOf(world).length).toBe(1)
  await world.start($)
  expect((await routingOn($))?.text).toBe('PNYX Routing: Status: Off for this project')
})

for (const [name, reply] of [
  ['401', refusal(401, 'invalid token')],
  ['402', refusal(402, 'insufficient budget')],
  [
    'a profile with no text-generation',
    refusal(400, 'Invalid request: Service not configured in routing profile: text-generation'),
  ],
] as const) {
  test(`${name} stops the relays for the session and shows why`, WITH_TOKEN, async ($, on) => {
    const world = worldOf(on, { ...MAPPED, relay: reply as Reply })
    await world.start($)
    await world.ask($)
    await world.ask($)

    expect(relaysOf(world).length).toBe(1)
    expect(world.sentToClaude.length).toBe(2)
    const line = await routingOn($)
    expect(line?.text).toMatch(/^PNYX Routing: Status: Stopped for this session \(.+\)$/)
    expect(line?.props.color).toBe('red')
    expect(world.toasts).toEqual([expect.stringMatching(/^▲ Stopped for this session \(.+\) · [\d.]+ s$/)])
  })
}

/** The portal link the band offers, as one surface draws it. */
async function portalOn($: Engine, surface: (typeof SURFACES)[number] = 'terminal') {
  const ui = await bandOn($, surface)
  const link = await ui.find({ type: 'Link' })
  await ui.unmount()
  return link?.props.href
}

for (const [message, words] of [
  ['token expired', 'Token expired'],
  ['token disabled', 'Token disabled'],
  ['invalid token', 'Invalid token'],
] as const) {
  test(
    `a 401 "${message}" at start shows PNYX's reason and the portal, and nothing is relayed`,
    WITH_TOKEN,
    async ($, on) => {
      const world = worldOf(on, { ...MAPPED, models: refusal(401, message) })
      await world.start($)
      await world.ask($)

      const line = await routingOn($)
      expect(line?.text).toBe(`PNYX Routing: Status: ${words} · No traces will be recorded`)
      expect(line?.props.color).toBe('red')
      for (const surface of SURFACES) expect(await portalOn($, surface)).toBe('https://app.pnyxai.com')
      expect(relaysOf(world).length).toBe(0)
      expect(world.sentToClaude).toEqual(['claude-opus-5-5'])
      expect(world.questions.length).toBe(0)
    },
  )
}

test(
  'no balance at start shows the reason and the portal, and requests go out unchanged at once',
  WITH_TOKEN,
  async ($, on) => {
    const world = worldOf(on, { ...MAPPED, models: refusal(402, 'insufficient budget') })
    await world.start($)
    await world.ask($)

    const line = await routingOn($)
    expect(line?.text).toBe('PNYX Routing: Status: No balance (insufficient budget) · No traces will be recorded')
    expect(line?.props.color).toBe('red')
    expect(await portalOn($, 'desktop')).toBe('https://app.pnyxai.com')
    expect(relaysOf(world).length).toBe(0)
    expect(world.sentToClaude).toEqual(['claude-opus-5-5'])
    expect(world.questions.length).toBe(0)
    expect(await run($)).toContain('Status: No balance (insufficient budget)')
  },
)

test('a relay stopped by 402 offers the portal', WITH_TOKEN, async ($, on) => {
  const world = worldOf(on, { ...MAPPED, relay: refusal(402, 'insufficient budget') })
  await world.start($)
  expect(await portalOn($)).toBe(undefined)
  await world.ask($)
  expect(await portalOn($)).toBe('https://app.pnyxai.com')
})

test('with balance back, /pnyx status clears the band and the mod relays again', WITH_TOKEN, async ($, on) => {
  let isBroke = true
  const world = worldOf(on, {
    ...MAPPED,
    models: () => (isBroke ? refusal(402, 'insufficient budget') : ok(MODELS)),
    relay: () => (isBroke ? refusal(402, 'insufficient budget') : recommends('grok-4.5')),
  })
  await world.start($)
  expect((await routingOn($))?.text).toContain('No balance')

  isBroke = false
  expect(await run($, 'status')).toContain('Status: Connected')
  expect((await routingOn($))?.text).toBe('PNYX Routing: Status: Connected · Mode: Ask · Model: Opus')
  await world.ask($)
  expect(relaysOf(world).length).toBe(1)
})

test(
  '/pnyx balance shows the total, the plan and the credit with the portal, and changes nothing else',
  WITH_TOKEN,
  async ($, on) => {
    const world = worldOf(on, MAPPED)
    await world.start($)
    const band = (await routingOn($))?.text

    expect(await run($, 'balance')).toBe(
      'PNYX balance: USD 12.4000 (plan 10.0000, credit 2.4000) · https://app.pnyxai.com',
    )
    const read = world.requests.at(-1)!
    expect(read.url).toBe('https://pnyx.test/consumption/budget')
    expect(read.init?.headers).toEqual({ Authorization: `Bearer ${SECRET}`, 'User-Agent': USER_AGENT })
    expect(read.init?.redirect).toBe('manual')
    expect((await routingOn($))?.text).toBe(band)
    expect(relaysOf(world).length).toBe(0)
  },
)

for (const [name, budget, text] of [
  ['401', refusal(401, 'token expired'), 'PNYX balance not read: token expired · https://app.pnyxai.com'],
  ['402', refusal(402, 'no budget available'), 'PNYX balance not read: no budget available · https://app.pnyxai.com'],
  ['429', refusal(429, 'too many requests'), 'PNYX balance not read: too many requests, try again in a moment'],
  ['a server error', { status: 500, body: 'oops' }, 'Could not read the PNYX balance (HTTP 500)'],
  ['a redirect', { status: 302, body: '' }, 'Could not read the PNYX balance (HTTP 302)'],
  ['an answer without numbers', ok({ success: true }), 'Could not read the PNYX balance (unexpected answer)'],
  ['no network', FETCH_FAILED('connection refused'), 'Could not read the PNYX balance (connection refused)'],
] as const) {
  test(`/pnyx balance on ${name} says why in one line`, WITH_TOKEN, async ($, on) => {
    const world = worldOf(on, { ...MAPPED, budget: budget as Reply })
    await world.start($)
    const band = (await routingOn($))?.text
    expect(await run($, 'balance')).toBe(text)
    expect((await routingOn($))?.text).toBe(band)
  })
}

test('/pnyx balance without a token asks for it and reads nothing', { options: { pnyx_token: '' } }, async ($, on) => {
  const world = worldOf(on)
  await world.start($)
  expect(await run($, 'balance')).toBe('PNYX balance not read: there is no token. Set it with /plugin configure pnyx')
  expect(world.requests.length).toBe(0)
})

test('/pnyx status says what the band says, in the same words, with what to do next', WITH_TOKEN, async ($, on) => {
  const world = worldOf(on, { ...MAPPED, behavior: 'observe', models: { ...ok(MODELS), headers: BALANCE } })
  await world.start($)
  await world.ask($)

  expect(await run($)).toMatch(
    new RegExp(
      [
        '^PNYX v9\\.9\\.9 · https://pnyx\\.test',
        'Status: Connected',
        'API key: Set',
        'Mode: Observe',
        'Balance: \\$12\\.4000',
        'Requests: 1 recommended · 0 late · 0 failed',
        'Last: Confirms Opus · 0\\.0 s · (just now|.+ ago)',
        'Spent: <\\$0\\.01 · Opus 1 \\(list prices\\)',
        '/pnyx setup · /pnyx models · /pnyx balance$',
      ].join('\n'),
    ),
  )
  expect(await run($)).not.toMatch(/→/)
})

test(
  '/pnyx status with no token and no balance says what to do for each',
  { options: { pnyx_token: '' } },
  async ($, on) => {
    const world = worldOf(on)
    await world.start($)
    const text = await run($)
    expect(text).toContain('Status: API key required · /plugin configure pnyx')
    expect(text).toContain('API key: Missing · /plugin configure pnyx')
  },
)

test('/pnyx models lists the map, or says how to make one', WITH_TOKEN, async ($, on) => {
  const world = worldOf(on, MAPPED)
  await world.start($)
  expect(await run($, 'models')).toBe(
    [
      'PNYX models, for each Claude model:',
      'Haiku → anthropic/claude-haiku-4.5',
      'Sonnet → anthropic/claude-sonnet-4.6',
      'Opus → x-ai/grok-4.5',
      'Fable → deepseek/deepseek-v4.1-flash',
      'Change them with /pnyx setup',
    ].join('\n'),
  )
})

test("PNYX's words are shown without control characters and cut to one short line", WITH_TOKEN, async ($, on) => {
  const message = `\x1b]8;;https://evil.example\x07Re-enter\x1b]8;;\x07 your\x1b[31m token\nat evil ${'x'.repeat(300)}`
  const world = worldOf(on, { ...MAPPED, models: { status: 401, body: { message } } })
  await world.start($)

  const status = (await run($)).split('\n').find(line => line.startsWith('Status: '))!
  expect(status).not.toMatch(/[\x00-\x1f\x7f-\x9f]/)
  expect(status).toContain('Re-enter your token at evil xxx')
  expect(status.length).toBeLessThan(220)
})

test('a /healthz that cannot be reached says why in plain words', WITH_TOKEN, async ($, on) => {
  const world = worldOf(on, { ...MAPPED, healthz: FETCH_FAILED('getaddrinfo ENOTFOUND pnyx.test') })
  await world.start($)
  await world.clock.advance(60_000)
  expect((await routingOn($))?.text).toBe(
    'PNYX Routing: Status: Unreachable (pnyx.test not found) · Mode: Ask · Model: Opus',
  )
})

test('while /healthz finds PNYX down, a prompt goes out at once and nothing is relayed', WITH_TOKEN, async ($, on) => {
  const world = worldOf(on, { ...MAPPED, healthz: { status: 503 }, relay: remotely() })
  await world.start($)
  await world.clock.advance(60_000)

  await world.ask($)
  expect(world.sentToClaude.length).toBe(1)
  expect(world.requests.some(request => request.url.includes('/relay/'))).toBe(false)
  expect((await lastRequestOn($))?.text).toBe(
    'PNYX last request: Not sent: PNYX unreachable (HTTP 503) · request unchanged',
  )
})

test('once a prompt is decided, its later steps go out without waiting for PNYX', WITH_TOKEN, async ($, on) => {
  const world = worldOf(on, { ...MAPPED, relayDelayMs: 3_000 })
  await world.start($)
  const first = world.ask($)
  await world.clock.advance(3_000)
  await first
  expect(world.sentToClaude.length).toBe(1)

  const second = world.ask($)
  await world.clock.settle()
  expect(world.sentToClaude.length).toBe(2)
  await world.clock.advance(3_000)
  await second
  expect(relaysOf(world).length).toBe(2)
  expect(await run($)).toContain('Requests: 2 recommended · 0 late · 0 failed')
})

test('when PNYX is late for a prompt, its later steps do not wait again', WITH_TOKEN, async ($, on) => {
  const world = worldOf(on, { ...MAPPED, relayDelayMs: 22_000 })
  await world.start($)
  const first = world.ask($)
  await world.clock.advance(20_000)
  expect(world.sentToClaude.length).toBe(1)

  const second = world.ask($)
  await world.clock.settle()
  expect(world.sentToClaude.length).toBe(2)
  await world.clock.advance(23_000)
  await Promise.all([first, second])
  expect(await run($)).toContain('Requests: 1 recommended · 1 late · 0 failed')
})

test(
  'a switch question nobody answers counts down, closes after 30 s and keeps the model',
  WITH_TOKEN,
  async ($, on) => {
    const world = worldOf(on, pickingHaiku('ask'))
    await world.start($)
    const answer = world.ask($)
    await world.clock.settle()
    expect(await askedOn($)).toEqual({ text: 'Recommends Haiku · switch from Opus?', left: ' · 30 s' })
    await world.clock.advance(10_000)
    expect((await askedOn($))?.left).toBe(' · 20 s')
    await world.clock.advance(20_000)
    await answer

    expect(world.questions).toEqual(['Recommends Haiku · switch from Opus?'])
    expect(await askedOn($)).toBe(undefined)
    expect(world.sentToClaude).toEqual(['claude-opus-5-5'])
    expect((await lastRequestOn($))?.text).toBe('PNYX last request: Recommends Haiku · kept Opus, ignored')
  },
)

test('the desktop band offers the switch for the session', WITH_TOKEN, async ($, on) => {
  const world = worldOf(on, { ...pickingHaiku('ask'), surfaces: ['desktop'] })
  await world.start($)
  const answer = world.ask($)
  await world.clock.settle()
  expect((await askedOn($, 'desktop'))?.text).toBe('Recommends Haiku · switch from Opus?')
  await world.clock.advance(30_000)
  await answer
})

test(
  'a terminal session seen from another surface is not offered the switch for the session',
  WITH_TOKEN,
  async ($, on) => {
    const world = worldOf(on, { ...pickingHaiku('ask'), surfaces: ['terminal', 'desktop'] })
    await world.start($)
    const answer = world.ask($)
    await world.clock.settle()
    const ui = await bandOn($, 'desktop')
    expect(await ui.find({ type: 'Button', key: 'session' })).toBe(undefined)
    expect(await ui.find({ type: 'Button', key: 'switch' })).toBeDefined()
    await ui.unmount()
    await world.clock.advance(30_000)
    await answer
  },
)

test('a reload while the band asks leaves no dead question', WITH_TOKEN, async ($, on) => {
  const world = worldOf(on, pickingHaiku('ask'))
  await world.start($)
  const answer = world.ask($)
  await world.clock.settle()
  expect(await askedOn($)).toBeDefined()
  await world.start($)
  expect(await askedOn($)).toBe(undefined)
  await world.clock.advance(30_000)
  await answer
})

test('a prompt cancelled while the band asks closes its question and keeps the model', WITH_TOKEN, async ($, on) => {
  const world = worldOf(on, { ...pickingHaiku('ask'), surfaces: ['desktop'] })
  await world.start($)
  const answer = world.ask($)
  await world.clock.settle()
  await $.turn.complete({ turnId: 't1', answer: '', durationMs: 1, isAborted: true, reason: 'aborted' })
  await world.clock.settle()
  expect(await askedOn($, 'desktop')).toBe(undefined)
  await answer

  expect(world.sentToClaude).toEqual(['claude-opus-5-5'])
  expect(world.modelCommands).toEqual([])
})

test('a band collapsed in the terminal is not asked: the request goes on at once', WITH_TOKEN, async ($, on) => {
  const world = worldOf(on, pickingHaiku('ask'))
  await world.start($)
  await (await bandOn($, 'terminal', true)).unmount()
  await world.ask($)

  expect(world.questions).toEqual([])
  expect(world.sentToClaude).toEqual(['claude-opus-5-5'])
  expect((await lastRequestOn($))?.text).toBe('PNYX last request: Recommends Haiku · kept Opus, band hidden')
})

test('with nobody to ask (-p) the request goes on at once with its model', WITH_TOKEN, async ($, on) => {
  const world = worldOf(on, { ...pickingHaiku('ask'), surfaces: [] })
  await world.start($)
  await world.ask($)

  expect(world.questions).toEqual([])
  expect(world.sentToClaude).toEqual(['claude-opus-5-5'])
  expect((await lastRequestOn($))?.text).toBe('PNYX last request: Recommends Haiku · kept Opus, nobody to ask')
})

/** A remote model's answer, as PNYX relays it: the Messages API response, no `Pnyx-Local-Request`. */
const remotely = (
  body: unknown = { model: 'kimi-k3', content: [{ type: 'text', text: 'Yellow.' }], stop_reason: 'end_turn' },
): Reply => ({
  status: 200,
  body,
  headers: { 'Pnyx-Trace-Router': 'trace1', 'Pnyx-Cost-Usd': '0.02', 'Pnyx-Budget-Total-Usd': '12.38' },
})

test("a remote model's answer is the request's, and Claude is not called", WITH_TOKEN, async ($, on) => {
  const world = worldOf(on, { ...MAPPED, relay: remotely() })
  await world.start($)

  expect(await world.ask($)).toBe('Yellow.')
  expect(world.sentToClaude).toEqual([])
  expect((await lastRequestOn($))?.text).toBe('PNYX last request: Answered on PNYX by kimi-k3')
  const status = await run($)
  expect(status).toContain('Spent: $0.02 · Remote 1 (list prices)')
  expect(status).toContain('Balance: $12.38')
  expect(status).not.toContain('Stopped')

  await world.ask($)
  expect(relaysOf(world).length).toBe(2)
  expect(tracesOf(world)).toEqual([])
})

test('a remote answer with no text leaves the request to Claude', WITH_TOKEN, async ($, on) => {
  const world = worldOf(on, { ...MAPPED, relay: remotely({ content: [] }) })
  await world.start($)

  expect(await world.ask($)).toBe('Red.')
  expect(world.sentToClaude).toEqual(['claude-opus-5-5'])
  expect((await lastRequestOn($))?.text).toBe(
    'PNYX last request: Failed (PNYX answered with no text) · request unchanged',
  )
})

test('a remote answer that comes late is not used, and what PNYX charged still counts', WITH_TOKEN, async ($, on) => {
  const world = worldOf(on, { ...MAPPED, relay: remotely(), relayDelayMs: 30_000 })
  await world.start($)
  const answer = world.ask($)
  await world.clock.advance(20_000)

  expect(await answer).toBe('Red.')
  await world.clock.advance(10_000)
  expect((await lastRequestOn($))?.text).toBe('PNYX last request: Answered on PNYX by kimi-k3 too late · not used')
  expect(await run($)).toMatch(/Spent: \$0\.02 · Opus 1 · Remote 1 /)
})

test("a subagent's request never takes a remote answer", WITH_TOKEN, async ($, on) => {
  const world = worldOf(on, { ...MAPPED, relay: remotely() })
  await world.start($)

  expect(await world.ask($, 'claude-opus-5-5', 'agent-1')).toBe('Red.')
  expect(world.sentToClaude).toEqual(['claude-opus-5-5'])
  expect(await run($)).not.toContain('Remote')
})

test("PNYX gets tool results without Claude Code's system reminders", WITH_TOKEN, async ($, on) => {
  const world = worldOf(on, {
    ...MAPPED,
    messages: [
      {
        role: 'user',
        content: [
          { type: 'tool_result', tool_use_id: 'u1', content: `file text\n${REMINDER('watch out')}` },
          {
            type: 'tool_result',
            tool_use_id: 'u2',
            content: [
              { type: 'text', text: 'listing' },
              { type: 'text', text: REMINDER('only a reminder') },
            ],
          },
        ],
      },
    ],
  })
  await world.start($)
  await world.ask($)

  expect(JSON.parse(String(relaysOf(world)[0]!.init?.body)).messages).toEqual([
    {
      role: 'user',
      content: [
        { type: 'tool_result', tool_use_id: 'u1', content: 'file text' },
        { type: 'tool_result', tool_use_id: 'u2', content: [{ type: 'text', text: 'listing' }] },
      ],
    },
  ])
})

test('another failure is counted and the next request tries again', WITH_TOKEN, async ($, on) => {
  const world = worldOf(on, { ...MAPPED, relay: refusal(500, 'boom') })
  await world.start($)
  await world.ask($)
  await world.ask($)

  expect(relaysOf(world).length).toBe(2)
  expect(await run($)).toContain('Requests: 0 recommended · 0 late · 2 failed')
  expect(await run($)).toContain('Last error: HTTP 500: boom')
})

test('the token never reaches a toast, a log or /pnyx', WITH_TOKEN, async ($, on) => {
  const world = worldOf(on, { ...MAPPED, relay: new Error(`connect failed with ${SECRET}`) })
  await world.start($)
  await world.ask($)

  expect((await run($)) + world.toasts.join() + world.logs.join()).not.toContain(SECRET)
})

test('/pnyx off also stops the /healthz check', WITH_TOKEN, async ($, on) => {
  const world = worldOf(on, MAPPED)
  await world.start($)
  await run($, 'off')
  const before = world.requests.length

  await world.clock.advance(120_000)
  expect(world.requests.length).toBe(before)
})

test('a relay that hangs is counted once, as late', WITH_TOKEN, async ($, on) => {
  const world = worldOf(on, { ...MAPPED, relayDelayMs: 60_000, relay: new Error('no complete answer within 10000ms') })
  await world.start($)
  const answer = world.ask($)
  await world.clock.advance(60_000)
  await answer

  const text = await run($)
  expect(text).toContain('Requests: 0 recommended · 1 late · 0 failed')
  expect(text).toContain('Last error: ')
})

test('a relay cut after the wait still reads as late in the band', WITH_TOKEN, async ($, on) => {
  const world = worldOf(on, { ...MAPPED, relayDelayMs: 30_000, relay: new Error('no complete answer within 30000ms') })
  await world.start($)
  const answer = world.ask($)
  await world.clock.advance(30_000)
  await answer

  expect((await lastRequestOn($))?.text).toBe('PNYX last request: No answer within 20 s · request unchanged')
  expect(await run($)).toContain('Last error: no answer within 30 s')
})

test('a switch made without asking is the one notice of its prompt', WITH_TOKEN, async ($, on) => {
  const world = worldOf(on, { stored: { map: DEFAULT_MAP }, behavior: 'switch', relay: recommends('claude-haiku-4.5') })
  await world.start($)
  await world.ask($, 'claude-opus-5-5')
  await world.ask($, 'claude-opus-5-5')
  expect(world.toasts).toEqual(['⇄ Switched Opus → Haiku · 0.0 s'])

  await world.ask($, 'claude-opus-5-5', undefined, 't2')
  expect(world.toasts.length).toBe(2)
})

test('PNYX picking the model in use is a quiet confirmation', WITH_TOKEN, async ($, on) => {
  const world = worldOf(on, MAPPED)
  await world.start($)
  await world.ask($)

  expect(world.toasts).toEqual([])
  expect(await lastRequestOn($)).toEqual({
    text: 'PNYX last request: Confirms Opus',
    latency: ' · 0.0 s',
    color: 'green',
    ago: 'just now',
  })
})

for (const [ms, color] of [
  [1_000, 'green'],
  [1_100, 'yellow'],
  [3_000, 'yellow'],
  [3_100, 'red'],
] as const) {
  test(`an answer in ${ms / 1000} s shows its latency in ${color}`, WITH_TOKEN, async ($, on) => {
    const world = worldOf(on, { ...MAPPED, relayDelayMs: ms })
    await world.start($)
    const answer = world.ask($)
    await world.clock.advance(ms)
    await answer

    expect((await lastRequestOn($))?.color).toBe(color)
  })
}

test('a relay may run past the wait, so an answer after it is counted late, not failed', WITH_TOKEN, async ($, on) => {
  const world = worldOf(on, MAPPED)
  await world.start($)
  await world.ask($)

  const relay = world.requests.find(request => request.url.includes('/relay/'))
  expect(relay?.init?.timeoutMs).toBeGreaterThan(20_000)
})

for (const surface of ['terminal', 'desktop'] as const) {
  test(
    `on the ${surface} the latency and its age never shrink: a long last request is cut`,
    WITH_TOKEN,
    async ($, on) => {
      const world = worldOf(on, { ...MAPPED, relay: FETCH_FAILED('x'.repeat(110)) })
      await world.start($)
      await world.ask($)

      const ui = await bandOn($, surface)
      const kept = [await ui.find({ type: 'Box', key: 'latency' }), await ui.find({ type: 'Box', key: 'ago' })]
      await ui.unmount()
      expect(kept.map(box => box?.props.flexShrink)).toEqual([0, 0])
    },
  )
}

test('a late relay is shown in the band only', WITH_TOKEN, async ($, on) => {
  const late = worldOf(on, { ...MAPPED, relayDelayMs: 60_000 })
  await late.start($)
  const answer = late.ask($)
  await late.clock.advance(20_000)
  await answer
  expect(late.toasts).toEqual([])
})

test('a relay cancelled with its prompt is not a failure', WITH_TOKEN, async ($, on) => {
  const world = worldOf(on, { ...MAPPED, relay: FETCH_FAILED('user-cancel') })
  await world.start($)
  await world.ask($)

  expect(world.toasts).toEqual([])
  expect((await lastRequestOn($))?.text).toBe('PNYX last request: Cancelled with the prompt')
  expect(await run($)).toContain('0 failed')
})

test('a failed fetch says only why it failed', WITH_TOKEN, async ($, on) => {
  const world = worldOf(on, { ...MAPPED, relay: FETCH_FAILED('connection refused') })
  await world.start($)
  await world.ask($)

  expect((await lastRequestOn($))?.text).toBe('PNYX last request: Failed (connection refused) · request unchanged')
})

test('a failed relay says why in the band only', WITH_TOKEN, async ($, on) => {
  const world = worldOf(on, { ...MAPPED, relay: { status: 500, body: { message: 'boom' } } })
  await world.start($)
  await world.ask($)
  expect(world.toasts).toEqual([])
  expect((await lastRequestOn($))?.text).toBe('PNYX last request: Failed (HTTP 500: boom) · request unchanged')
})

for (const surface of SURFACES) {
  test(`the band keeps the last decision on screen, on ${surface}`, WITH_TOKEN, async ($, on) => {
    const world = worldOf(on, MAPPED)
    await world.start($)
    await world.ask($)

    const ui = await bandOn($, surface)
    expect((await ui.find({ type: 'Box', key: 'last' }))?.text).toBe('↳ Confirms Opus · 0.0 s · just now')
    await ui.unmount()
  })
}

test('the band says when the last request got no answer in time', WITH_TOKEN, async ($, on) => {
  const world = worldOf(on, { ...MAPPED, relayDelayMs: 60_000 })
  await world.start($)
  const answer = world.ask($)
  await world.clock.advance(20_000)
  await answer

  expect((await lastRequestOn($))?.text).toBe('PNYX last request: No answer within 20 s · request unchanged')

  await world.clock.advance(40_000)
  expect(await lastRequestOn($)).toEqual({
    text: 'PNYX last request: Recommended Opus too late · request unchanged',
    latency: ' · 60.0 s',
    color: 'red',
    ago: 'just now',
  })
  expect(world.toasts).toEqual([])
})

const HAIKU_AT = [
  { contextTokens: undefined, price: '0.1;0.5;0.01' },
  { contextTokens: 100_000, price: '0.1;0.5;0.01' },
  { contextTokens: 100_001, price: '0.5;2.5;0.05' },
]

for (const { contextTokens, price } of HAIKU_AT) {
  test(
    `with ${contextTokens ?? 'no'} tokens of conversation, the Haiku row goes at ${price}`,
    WITH_TOKEN,
    async ($, on) => {
      const world = worldOf(on, { ...MAPPED, contextTokens })
      await world.start($)
      await world.ask($)

      const rows = String(relaysOf(world)[0]!.init?.headers?.['Pnyx-Local-Suppliers']).split(',')
      expect(rows[0]).toEndWith(`;${price}`)
      expect(rows.slice(1).map(row => row.split(';').slice(2).join(';'))).toEqual(['2;10;0.1', '4;20;0.2', '8;40;0.2'])
    },
  )
}

test('a quiet session reads the models once, and the balance comes with each relay', WITH_TOKEN, async ($, on) => {
  let balance = '12.4'
  const world = worldOf(on, {
    models: () => ({ ...ok(MODELS), headers: { 'Pnyx-Budget-Total-Usd': balance } }),
    relay: () => {
      const reply = recommends('grok-4.5') as Exclude<Reply, Error>
      return { ...reply, headers: { ...reply.headers, 'Pnyx-Budget-Total-Usd': '12.3997' } }
    },
    stored: { map: DEFAULT_MAP },
  })
  await world.start($)
  expect((await routingOn($))?.text).toBe(
    'PNYX Routing: Status: Connected · Mode: Ask · Model: Opus · Balance: $12.4000',
  )

  balance = '9'
  await world.clock.advance(180_000)
  const reads = (path: string) => world.requests.filter(request => request.url.includes(path)).length
  expect(reads('/insights/models')).toBe(1)
  expect(reads('/healthz')).toBe(3)
  expect((await routingOn($))?.text).toContain('Balance: $12.4000')

  await world.ask($)
  expect((await routingOn($))?.text).toContain('Balance: $12.3997')
})

const LIMITED = (seconds: string): Reply => ({
  status: 429,
  body: { message: 'too many requests' },
  headers: { 'Retry-After': seconds },
})

test('a 429 at start pauses PNYX until its Retry-After, and requests go out unchanged', WITH_TOKEN, async ($, on) => {
  let limited = true
  const world = worldOf(on, { ...MAPPED, models: () => (limited ? LIMITED('3600') : ok(MODELS)) })
  await world.start($)
  expect((await routingOn($))?.text).toContain('Status: Rate limited (retry in 15 min)')

  await world.ask($)
  expect(relaysOf(world).length).toBe(0)
  expect(world.sentToClaude).toEqual(['claude-opus-5-5'])
  expect(await run($)).toContain('Requests: 0 recommended · 0 late · 0 failed')

  limited = false
  await world.clock.advance(3_600_000)
  expect((await routingOn($))?.text).toContain('Status: Connected')
  await world.ask($)
  expect(relaysOf(world).length).toBe(1)
})

test(
  'a relay answered 429 pauses the relays until its Retry-After, not counted as a failure',
  WITH_TOKEN,
  async ($, on) => {
    let limited = true
    const world = worldOf(on, { ...MAPPED, relay: () => (limited ? LIMITED('120') : recommends('grok-4.5')) })
    await world.start($)
    await world.ask($)
    expect((await routingOn($))?.text).toContain('Status: Rate limited (retry in 2 min)')

    await world.ask($, 'claude-opus-5-5', undefined, 't2')
    expect(relaysOf(world).length).toBe(1)

    limited = false
    await world.clock.advance(120_000)
    await world.ask($, 'claude-opus-5-5', undefined, 't3')
    expect(relaysOf(world).length).toBe(2)
    expect((await routingOn($))?.text).toContain('Status: Connected')
    expect(await run($)).toContain('Requests: 1 recommended · 0 late · 0 failed')
  },
)

test(
  'a start check that found PNYX unreachable turns connected once /healthz answers again',
  WITH_TOKEN,
  async ($, on) => {
    let up = false
    const world = worldOf(on, { ...MAPPED, models: () => (up ? ok(MODELS) : { status: 503 }) })
    await world.start($)
    expect((await routingOn($))?.text).toContain('Status: Unreachable (HTTP 503)')

    up = true
    await world.clock.advance(60_000)
    expect((await routingOn($))?.text).toContain('Status: Connected')
  },
)

test('a usage update answered 429 pauses PNYX and is not a failure', WITH_TOKEN, async ($, on) => {
  const world = worldOf(on, { ...MAPPED, traces: LIMITED('300') })
  await world.start($)
  await world.ask($)
  expect((await routingOn($))?.text).toContain('Status: Rate limited (retry in 5 min)')
  expect(await run($)).toContain('Requests: 1 recommended · 0 late · 0 failed')
})

test('a 429 in the middle of a prompt keeps the model the prompt switched to', WITH_TOKEN, async ($, on) => {
  let relays = 0
  const world = worldOf(on, {
    ...pickingHaiku('switch'),
    relay: () => (++relays === 1 ? recommends('claude-haiku-4.5') : LIMITED('600')),
  })
  await world.start($)
  await world.ask($)
  await world.ask($)
  await world.ask($)
  expect(relaysOf(world).length).toBe(2)
  expect(new Set(world.sentToClaude).size).toBe(1)
  expect(world.sentToClaude[0]).not.toBe('claude-opus-5-5')
})

test('a check that reads the models again ends a 429 pause', WITH_TOKEN, async ($, on) => {
  const world = worldOf(on, { ...MAPPED, relay: () => LIMITED('57600') })
  await world.start($)
  await world.ask($)
  expect((await routingOn($))?.text).toContain('Rate limited (retry in 15 min)')

  await run($, 'setup defaults')
  expect((await routingOn($))?.text).toContain('Status: Connected')
  await world.ask($, 'claude-opus-5-5', undefined, 't2')
  expect(relaysOf(world).length).toBe(2)
})

test('the end of a 429 pause calls nothing when the session is off', WITH_TOKEN, async ($, on) => {
  const world = worldOf(on, { ...MAPPED, models: LIMITED('60') })
  await world.start($)
  await run($, 'off')
  await world.clock.advance(120_000)
  expect(world.requests.filter(request => request.url.includes('/insights/models')).length).toBe(1)
})

test(
  'a long Retry-After is tried again every 15 minutes, so a plan paid for takes effect',
  WITH_TOKEN,
  async ($, on) => {
    let limited = true
    const world = worldOf(on, { ...MAPPED, relay: () => (limited ? LIMITED('57600') : recommends('grok-4.5')) })
    await world.start($)
    await world.ask($)
    expect((await routingOn($))?.text).toContain('Status: Rate limited (retry in 15 min)')

    limited = false
    await world.clock.advance(15 * 60_000)
    await world.ask($, 'claude-opus-5-5', undefined, 't2')
    expect(relaysOf(world).length).toBe(2)
    expect(await run($)).toContain('Requests: 1 recommended')
  },
)

test('/pnyx during a 429 pause asks PNYX again and points to itself in the band', WITH_TOKEN, async ($, on) => {
  let limited = true
  const world = worldOf(on, { ...MAPPED, models: () => (limited ? LIMITED('57600') : ok(MODELS)) })
  await world.start($)
  const band = await bandOn($, 'terminal')
  expect(await band.find({ type: 'Text', text: '/pnyx' })).not.toBe(undefined)
  await band.unmount()

  limited = false
  expect(await run($)).toContain('Status: Connected')
  await world.ask($)
  expect(relaysOf(world).length).toBe(1)
})

test(
  'a failing models read behind a healthy /healthz is tried again only every 15 minutes',
  WITH_TOKEN,
  async ($, on) => {
    const world = worldOf(on, { ...MAPPED, models: { status: 503 } })
    await world.start($)
    await world.clock.advance(10 * 60_000)
    expect(world.requests.filter(request => request.url.includes('/insights/models')).length).toBe(2)
  },
)

test('/pnyx on after a pause that ended while off asks PNYX again', WITH_TOKEN, async ($, on) => {
  let limited = true
  const world = worldOf(on, { ...MAPPED, models: () => (limited ? LIMITED('60') : ok(MODELS)) })
  await world.start($)
  await run($, 'off')
  await world.clock.advance(120_000)
  limited = false
  await run($, 'on')
  expect((await routingOn($))?.text).toContain('Status: Connected')
  await world.ask($)
  expect(relaysOf(world).length).toBe(1)
})

/** The band's second line: its text, and the latency with its color when it has one. */
async function lastRequestOn($: Engine) {
  const ui = await bandOn($, 'terminal')
  const line = await ui.find({ type: 'Box', key: 'last' })
  const latency = await ui.find({ type: 'Text', text: /^ · [\d.]+ s$/ })
  const ago = await ui.find({ type: 'Text', key: undefined, text: /^ · (just now|\d+ (s|min|h) ago)$/ })
  await ui.unmount()
  return (
    line && {
      text: line.text
        .replace(/ · (just now|\d+ (s|min|h) ago)$/, '')
        .replace(/ · [\d.]+ s$/, '')
        .replace(/^↳ /, 'PNYX last request: '),
      ...(latency && { latency: latency.text, color: latency.props.color }),
      ...(ago && { ago: ago.text.slice(3) }),
    }
  )
}

test('the band says how long ago the last request was, and keeps counting', WITH_TOKEN, async ($, on) => {
  const world = worldOf(on, {
    stored: { map: DEFAULT_MAP },
    behavior: 'observe',
    relay: recommends('claude-haiku-4.5'),
  })
  await world.start($)
  await world.ask($)
  expect((await lastRequestOn($))?.ago).toBe('just now')

  await world.clock.advance(15_000)
  expect((await lastRequestOn($))?.ago).toBe('15 s ago')

  await world.clock.advance(165_000)
  expect((await lastRequestOn($))?.ago).toBe('3 min ago')

  await world.ask($, 'claude-opus-5-5', undefined, 't2')
  expect((await lastRequestOn($))?.ago).toBe('just now')
})

/** A map saved, PNYX picking the Haiku row, and `behavior` configured when given. */
const pickingHaiku = (behavior?: string, pressed?: World['pressed']) => ({
  stored: { map: DEFAULT_MAP },
  behavior,
  relay: recommends('claude-haiku-4.5'),
  pressed,
})

/** The band's open question and the seconds it has left, or undefined when none is open. */
async function askedOn($: Engine, surface: (typeof SURFACES)[number] = 'terminal') {
  const ui = await bandOn($, surface)
  const question = await ui.find({ type: 'Box', key: 'ask' })
  const left = await ui.find({ type: 'Box', key: 'left' })
  const buttons = await ui.findAll({ type: 'Button' })
  await ui.unmount()
  if (!question) return undefined
  // In the terminal /model also saves the default for new sessions, so the session is not offered there.
  expect(buttons.map(button => button.props.label)).toEqual(
    surface === 'terminal'
      ? ['Switch to Haiku', 'Keep Opus']
      : ['Switch to Haiku', 'Haiku for the session', 'Keep Opus'],
  )
  return { text: question.text, left: left?.text }
}

for (const surface of SURFACES) {
  test(`with no behavior chosen the band asks before switching, on ${surface}`, WITH_TOKEN, async ($, on) => {
    const world = worldOf(on, { ...pickingHaiku(undefined, 'switch'), pressedOn: surface })
    await world.start($)
    await world.ask($)

    expect(world.questions).toEqual(['Recommends Haiku · switch from Opus?'])
    expect(world.sentToClaude).toEqual(['haiku'])
    expect(world.modelCommands).toEqual([])
    expect(await askedOn($)).toBe(undefined)
    expect((await lastRequestOn($))?.text).toBe('PNYX last request: Switched Opus → Haiku')
  })
}

test('"for the session" switches this prompt and runs /model once its turn ends', WITH_TOKEN, async ($, on) => {
  const world = worldOf(on, { ...pickingHaiku('ask', 'session'), surfaces: ['desktop'], pressedOn: 'desktop' })
  await world.start($)
  await world.ask($)
  await world.ask($)

  expect(world.sentToClaude).toEqual(['haiku', 'haiku'])
  expect(world.modelCommands).toEqual(['haiku'])
  expect((await lastRequestOn($))?.text).toBe(
    'PNYX last request: Switched Opus → Haiku · session on Haiku from your next message',
  )
})

test('"observe" shows the recommendation and never changes the model', WITH_TOKEN, async ($, on) => {
  const world = worldOf(on, pickingHaiku('observe'))
  await world.start($)
  await world.ask($)

  expect(world.questions).toEqual([])
  expect(world.sentToClaude).toEqual(['claude-opus-5-5'])
})

test('"switch" sends the request on the recommended Claude model, and says so', WITH_TOKEN, async ($, on) => {
  const world = worldOf(on, pickingHaiku('switch'))
  await world.start($)
  await world.ask($)

  expect(world.questions).toEqual([])
  expect(world.sentToClaude).toEqual(['haiku'])
  expect(world.toasts).toEqual(['⇄ Switched Opus → Haiku · 0.0 s'])
  expect((await lastRequestOn($))?.text).toBe('PNYX last request: Switched Opus → Haiku')
})

test('"switch" leaves the request alone when PNYX picks the model in use', WITH_TOKEN, async ($, on) => {
  const world = worldOf(on, pickingHaiku('switch'))
  await world.start($)
  await world.ask($, 'claude-haiku-5-5')

  expect(world.sentToClaude).toEqual(['claude-haiku-5-5'])
})

test(
  'the band and /pnyx show what the main requests cost at list price and where they ran',
  WITH_TOKEN,
  async ($, on) => {
    const world = worldOf(on, pickingHaiku('switch'))
    await world.start($)
    expect((await routingOn($))?.text).not.toContain('Spent')
    await world.ask($)
    await world.ask($, 'claude-opus-5-5', 'agent-1')

    // The subagent's request is not counted.
    expect((await routingOn($))?.text).toContain('Spent: <$0.01 · Haiku 1')
    expect(await run($)).toContain('Spent: <$0.01 · Haiku 1 (list prices)')
  },
)

test('a request that was kept counts on the model it was asked of', WITH_TOKEN, async ($, on) => {
  const world = worldOf(on, pickingHaiku('ask', 'keep'))
  await world.start($)
  await world.ask($)

  expect((await routingOn($))?.text).toContain('Spent: <$0.01 · Opus 1')
})

test('"ask" answered Keep keeps the model', WITH_TOKEN, async ($, on) => {
  const world = worldOf(on, pickingHaiku('ask', 'keep'))
  await world.start($)
  await world.ask($)

  expect(world.questions.length).toBe(1)
  expect(world.sentToClaude).toEqual(['claude-opus-5-5'])
  expect(world.toasts).toEqual([])
  expect((await lastRequestOn($))?.text).toBe('PNYX last request: Recommends Haiku · kept Opus')
})

test('"ask" asks once per prompt and the answer holds for its other requests', WITH_TOKEN, async ($, on) => {
  const world = worldOf(on, pickingHaiku('ask', 'switch'))
  await world.start($)
  await world.ask($)
  await world.ask($)
  await world.ask($, 'claude-opus-5-5', undefined, 't2')

  expect(world.questions.length).toBe(2)
  expect(world.sentToClaude).toEqual(['haiku', 'haiku', 'haiku'])
})

test("a subagent's run, a turn of its own, leaves its prompt's decision alone", WITH_TOKEN, async ($, on) => {
  const world = worldOf(on, pickingHaiku('switch'))
  await world.start($)
  await world.ask($)
  await world.ask($, 'claude-opus-5-5', 'agent-1', 't2')
  await world.ask($)

  expect(world.sentToClaude).toEqual(['haiku', 'claude-opus-5-5', 'haiku'])
  expect(world.toasts).toHaveLength(1)
})

test('a subagent never waits for PNYX', WITH_TOKEN, async ($, on) => {
  const world = worldOf(on, { ...pickingHaiku('switch'), relayDelayMs: 60_000 })
  await world.start($)
  const answer = world.ask($, 'claude-opus-5-5', 'agent-1', 't2')
  await world.clock.advance(1_000)

  expect(world.sentToClaude).toEqual(['claude-opus-5-5'])
  await world.clock.advance(60_000)
  await answer
})

test('a project kept off is not offered a model map', WITH_TOKEN, async ($, on) => {
  const world = worldOf(on, { answer: 'Not now' })
  await world.start($)
  world.questions.length = 0
  await run($, 'off project')
  await world.start($)

  expect(world.questions).toEqual([])
})

test("a subagent's requests are never switched", WITH_TOKEN, async ($, on) => {
  const world = worldOf(on, pickingHaiku('switch'))
  await world.start($)
  await world.ask($, 'claude-opus-5-5', 'agent-1')

  expect(world.sentToClaude).toEqual(['claude-opus-5-5'])
})

test('a late answer never switches', WITH_TOKEN, async ($, on) => {
  const world = worldOf(on, { ...pickingHaiku('switch'), relayDelayMs: 60_000 })
  await world.start($)
  const answer = world.ask($)
  await world.clock.advance(20_000)
  await answer

  expect(world.sentToClaude).toEqual(['claude-opus-5-5'])
})

test('/pnyx mode alone offers the three modes and keeps the one picked', WITH_TOKEN, async ($, on) => {
  const world = worldOf(on, { ...pickingHaiku(), answer: 'Switch: switch without asking' })
  await world.start($)

  expect(await run($, 'mode')).toBe('PNYX now switches to the recommended model without asking.')
  expect(world.questions.at(-1)).toBe('PNYX mode, now Ask:')
  expect((await routingOn($))?.text).toBe('PNYX Routing: Status: Connected · Mode: Switch · Model: Opus')
})

test('/pnyx mode changes the behavior for this and later sessions', WITH_TOKEN, async ($, on) => {
  const world = worldOf(on, pickingHaiku())
  await world.start($)
  expect(await run($, 'mode')).toContain('ask')

  expect(await run($, 'mode switch')).toBe('PNYX now switches to the recommended model without asking.')
  expect((await routingOn($))?.text).toBe('PNYX Routing: Status: Connected · Mode: Switch · Model: Opus')
  expect(await run($)).toContain('Mode: Switch')
  await world.start($)
  await world.ask($)
  expect(world.sentToClaude).toEqual(['haiku'])

  expect(await run($, 'mode sometimes')).toBe('Unknown behavior "sometimes". Use /pnyx mode observe, ask or switch.')
})

test('the plugin says its version in /pnyx and in the band', WITH_TOKEN, async ($, on) => {
  const world = worldOf(on, { stored: { map: DEFAULT_MAP } })
  await world.start($)

  expect(await run($)).toMatch(/^PNYX v9\.9\.9 · https:\/\/pnyx\.test\n/)
  const band = await bandOn($, 'terminal')
  expect(await band.find({ type: 'Text', text: 'v9.9.9' })).toBeDefined()
  await band.unmount()
})

for (const surface of SURFACES) {
  test(`on ${surface}, the balance keeps its distance from a band line that wraps`, WITH_TOKEN, async ($, on) => {
    const world = worldOf(on, { answer: 'Not now' })
    await world.start($)

    const band = await bandOn($, surface)
    expect((await band.find({ type: 'Box', key: 'routing' }))?.props.gap).toBeGreaterThan(0)
    await band.unmount()
  })
}
