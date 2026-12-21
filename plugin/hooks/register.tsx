import { atom, read, update } from 'claude-code'
import type {
  Args,
  Elements,
  EngineInterface,
  PluginOptions,
  Register,
  RenderChildren,
  RenderSurface,
  Timer,
  TurnStepResult,
  TurnUsage,
} from 'claude-code'

import type { Behavior, Change, Check, Family, ModelMap, Outcome, Relays, Session } from '../types'
import type { Connection } from './http'
import { checkHealth, fetchBalance, fetchModels, fetchScores } from './insights'
import { candidatesOf, changeKey, EMPTY_MAP, FAMILIES, findChanges, proposeMap, toMapped } from './map'
import { nameOf, relay, reportUsage, WAIT_MS } from './trace'
import { costOf, formatCost, pricedModel, ROW_MODELS } from './prices'
import type { Declared, Measured, Relayed } from './trace'

const SETUP_PANE = 'pnyx-setup'
const HEALTH_EVERY_MS = 60_000
/** How often the band's "… ago" moves on. */
const TICK_MS = 5_000
/** The stop reasons Claude Code takes; a remote model's other one stands as `end_turn`. */
const STOP_REASONS = ['end_turn', 'max_tokens', 'stop_sequence', 'refusal'] as const
const TOAST_MS = 10_000
/** How long a switch question waits for the user before the prompt goes on unchanged. */
const ASK_MS = 30_000
/** Where the API key is set; the bare name opens it for an installed copy and a development one alike. */
const SET_TOKEN = '/plugin configure pnyx'
const NO_TRACES = 'No traces will be recorded'
/** PNYX's portal, where a user signs in to see the token and the balance */
const PORTAL = 'https://app.pnyxai.com'
const NO_TRACE = 'none'
const LABELS: Record<Family, string> = { haiku: 'Haiku', sonnet: 'Sonnet', opus: 'Opus', fable: 'Fable' }
const BEHAVIORS: Record<Behavior, string> = {
  observe: 'PNYX now only shows its recommendation: the model never changes.',
  ask: 'PNYX now asks before switching to the recommended model.',
  switch: 'PNYX now switches to the recommended model without asking.',
}
const DEFAULT_BEHAVIOR: Behavior = 'ask'
const CHANGE_BEHAVIOR = 'Use /pnyx mode observe, ask or switch.'

const session = atom(
  { plugin: 'pnyx', key: 'session' } as const,
  {
    check: { kind: 'checking' },
    models: [],
    saved: null,
    draft: EMPTY_MAP,
    changes: [],
    balance: null,
    down: null,
    off: null,
    spend: { cost: 0, requests: {} },
    stopped: null,
    isStopFinal: false,
    limitedUntil: null,
    relays: { recommended: 0, late: 0, failed: 0, lastError: null },
    lastRequest: null,
    now: 0,
    urlError: null,
    behavior: 'ask',
    decided: null,
    asking: null,
  },
  { shape: 'session-15' },
)

const DEFAULT_URL = 'https://gateway.pnyxai.com'

/** Only the token is plugin configuration: Desktop's confirmation of its Settings reads badly. */
function connectionOf(options: PluginOptions): Connection {
  const token = typeof options.pnyx_token === 'string' ? options.pnyx_token.trim() : ''
  return { url: DEFAULT_URL, token }
}

function describeCheck(check: Check): string {
  switch (check.kind) {
    case 'checking':
      return 'checking'
    case 'no-token':
      return 'not checked, there is no token'
    case 'ok':
      return 'ok'
    case 'invalid-token':
      return check.reason
    case 'no-balance':
      return `no balance (${check.reason})`
    case 'forbidden':
      return 'this routing profile cannot read insights'
    case 'unreachable':
      return `unreachable (${check.reason})`
    case 'rate-limited':
      return 'rate limited'
  }
}

function describeMap(map: ModelMap): string {
  return FAMILIES.map(family => `${LABELS[family]} → ${map[family]?.model_name ?? 'no trace'}`).join('\n')
}

function describeChange({ model_name, kind }: Change): string {
  return kind === 'gone'
    ? `${model_name} is gone from PNYX`
    : `${model_name} stands for two Claude models, and PNYX can only answer with one`
}

type Color = 'green' | 'yellow' | 'red'

/**
 * The band's first line: plain facts, then, once PNYX answers, the behavior, the
 * session's model and the balance; `color` paints the status dot.
 */
type Line = {
  facts: string[]
  behavior?: Behavior
  model?: string
  balance?: string
  color?: Color
  command?: string
  portal?: true
}

/** PNYX's violet, from its logo, and a lighter one for a command to type. */
const BRAND = '#7209B7'
const COMMAND_COLOR = '#C77DFF'

/** One color per behavior and per Claude row, so each is told apart at a glance. */
const BEHAVIOR_COLORS: Record<Behavior, string> = { observe: '#0EA5E9', ask: '#EAB308', switch: '#D946EF' }
const ROW_COLORS: Record<Family, string> = { haiku: '#4ADE80', sonnet: '#60A5FA', opus: '#FB923C', fable: '#F472B6' }

/** PNYX's latency: up to 1 s is fine, up to 3 s slow, more is too slow. */
/** How long ago, as the band says it: seconds in steps of the tick, then minutes, then hours. */
/** A wait ahead, as the band says it: seconds, minutes or hours. */
function inTime(ms: number): string {
  const seconds = Math.max(1, Math.ceil(ms / 1000))
  if (seconds < 60) return `${seconds} s`
  return seconds < 3600 ? `${Math.ceil(seconds / 60)} min` : `${Math.ceil(seconds / 3600)} h`
}

function ago(ms: number): string {
  const seconds = Math.floor(ms / 1000)
  if (seconds < TICK_MS / 1000) return 'just now'
  if (seconds < 60) return `${seconds} s ago`
  return seconds < 3600 ? `${Math.floor(seconds / 60)} min ago` : `${Math.floor(seconds / 3600)} h ago`
}

const latencyColor = (seconds: number): Color => (seconds <= 1 ? 'green' : seconds <= 3 ? 'yellow' : 'red')

const capitalized = (word: string) => word.charAt(0).toUpperCase() + word.slice(1)

function routingLine(
  { check, saved, changes, balance, down, off, stopped, behavior, limitedUntil, now }: Session,
  model: string,
): Line {
  if (off === 'project') return { facts: ['Off for this project'], color: 'yellow', command: '/pnyx on project' }
  if (off) return { facts: ['Off for this session'], color: 'yellow', command: '/pnyx on' }
  if (stopped) return { facts: [`Stopped for this session (${stopped})`], color: 'red', portal: true }
  if (limitedUntil !== null)
    return { facts: [`Rate limited (retry in ${inTime(limitedUntil - now)})`], color: 'yellow', command: '/pnyx' }

  switch (check.kind) {
    case 'checking':
      return { facts: ['Checking…'] }
    case 'no-token':
      return { facts: ['API key required'], color: 'red', command: SET_TOKEN }
    case 'invalid-token':
    case 'forbidden':
      return { facts: [capitalized(describeCheck(check)), NO_TRACES], color: 'red', command: SET_TOKEN, portal: true }
    case 'no-balance':
      return { facts: [capitalized(describeCheck(check)), NO_TRACES], color: 'red', portal: true }
    case 'unreachable':
    case 'rate-limited':
      return { facts: [capitalized(describeCheck(check))], color: 'yellow' }
  }

  const usd = Number(balance)
  const isAllWell = !down && saved !== null && changes.length === 0

  return {
    facts: [down ? `Unreachable (${down})` : 'Connected', ...(saved ? [] : ['No model map, see /pnyx setup'])],
    behavior,
    model: labelOf(familyOfModel(model), model),
    // Four decimals: one relay costs about USD 0.0001, which two would never show.
    ...(balance !== null && Number.isFinite(usd) && { balance: usd.toFixed(4) }),
    color: isAllWell ? 'green' : 'yellow',
  }
}

/** `text` with every Claude row's name in that row's color. */
function painted(Text: Elements[RenderSurface]['Text'], text: string) {
  return text.split(/(Haiku|Sonnet|Opus|Fable)/).map(piece => {
    const family = FAMILIES.find(one => LABELS[one] === piece)
    return family ? (
      <Text color={ROW_COLORS[family]} bold>
        {piece}
      </Text>
    ) : (
      piece
    )
  })
}

async function change($: EngineInterface, part: Partial<Session>): Promise<void> {
  await update($, session, current => ({ ...current, ...part }))
}

async function saveMap($: EngineInterface, map: ModelMap): Promise<void> {
  await $.store.set('map', map)
  await change($, { saved: map, draft: map })
  await keepChanges($)
}

async function keepChanges($: EngineInterface): Promise<void> {
  const { saved, models } = await read($, session)
  await $.store.set('kept', findChanges(saved ?? EMPTY_MAP, models).map(changeKey))
  await change($, { changes: [] })
}

async function openSetup($: EngineInterface): Promise<boolean> {
  return (await $.ui.open({ id: SETUP_PANE, title: 'PNYX setup', focus: true, closeOnEscape: true })).isPlaced
}

/** Reads the saved setup and checks PNYX; with no map yet it asks about PNYX's proposal, unless `ask` is false. */
async function checkSetup($: EngineInterface, connection: Connection, ask = true): Promise<void> {
  const saved = ((await $.store.get('map')) as ModelMap | undefined) ?? null
  const stored = await $.store.get('behavior')
  const behavior = isBehavior(stored as string) ? (stored as Behavior) : DEFAULT_BEHAVIOR
  connection.url = (((await $.store.get('url')) as string | undefined) ?? DEFAULT_URL).replace(/\/+$/, '')
  await update($, session, current => ({ ...current, saved, draft: saved ?? EMPTY_MAP, changes: [], behavior }))

  if (!connection.token) {
    await change($, { check: { kind: 'no-token' }, models: [] })
    return
  }

  const { check, models, balance } = await fetchModels($, connection)
  // A models read that PNYX answered means the token may call again.
  await change($, { check, models, balance, ...(check.kind === 'ok' && { limitedUntil: null }) })
  if (check.kind === 'rate-limited') await limit($, check.ms)

  if (check.kind !== 'ok') return

  if (saved) {
    await noticeChanges($, findChanges(saved, models))
  } else if (ask && !(await read($, session)).off) {
    await proposeFirstMap($, connection)
  }
}

async function noticeChanges($: EngineInterface, changes: Change[]): Promise<void> {
  const kept = ((await $.store.get('kept')) as string[] | undefined) ?? []
  const stillTrue = kept.filter(key => changes.some(one => changeKey(one) === key))

  // A model that came back and goes away again is a new change.
  if (stillTrue.length < kept.length) await $.store.set('kept', stillTrue)

  await change($, { changes: changes.filter(one => !stillTrue.includes(changeKey(one))) })
}

async function proposeFirstMap($: EngineInterface, connection: Connection): Promise<void> {
  const { models } = await read($, session)
  const proposal = proposeMap(models, await fetchScores($, connection))
  await change($, { draft: proposal ?? EMPTY_MAP })

  const question = proposal
    ? `PNYX will record each Claude model as one of its own models:\n${describeMap(proposal)}\nUse this map?`
    : 'PNYX has no model to propose for your Claude models. Choose them yourself?'
  const options = proposal ? ['Use it', 'Edit', 'Not now'] : ['Edit', 'Not now']
  // Dismissed, or nobody there to answer: nothing is saved and the next session asks again.
  const answer = await $.ui.ask(question, { options, header: 'PNYX' }).catch(() => 'Not now')

  if (answer === 'Use it' && proposal) await saveMap($, proposal)
  if (answer === 'Edit') await openSetup($)
}

const isBehavior = (word: string | undefined): word is Behavior => !!word && Object.hasOwn(BEHAVIORS, word)

/** Keeps the URL typed in the setup pane for every session, or says why not, and checks PNYX there. */
async function setUrl($: EngineInterface, connection: Connection, typed: string): Promise<string | null> {
  const url = typed.trim().replace(/\/+$/, '')
  if (!/^https?:\/\/[^\s/]+(\/\S*)?$/.test(url)) return `"${typed.trim()}" is not a URL: it was not saved.`
  // The token goes wherever this points: never in clear over the network, never to a host hidden after an `@`.
  const isLocal = /^http:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?(\/|$)/.test(url)
  if ((!url.startsWith('https://') && !isLocal) || /^https?:\/\/[^/]*@/.test(url)) {
    return `"${typed.trim()}" was not saved: use an https:// URL with no user name (http:// only for localhost).`
  }

  await $.store.set('url', url)
  watch($, connection)
  return null
}

/**
 * `/pnyx setup defaults`: the gateway, Ask, and the models PNYX proposes. The API key is
 * the user's own and is never touched; without it PNYX cannot propose, so the models stay.
 */
async function setDefaults($: EngineInterface, connection: Connection): Promise<string> {
  await $.store.delete('url')
  await $.store.delete('behavior')
  await change($, { urlError: null, decided: null })
  await checkSetup($, connection, false)

  const said = `PNYX defaults: URL ${DEFAULT_URL}, mode ${capitalized(DEFAULT_BEHAVIOR)}`
  if (!connection.token) return `${said}. The models stay as they are until the API key is set: ${SET_TOKEN}`

  const { check, models } = await read($, session)
  if (check.kind !== 'ok') return `${said}. The models stay as they are: PNYX is ${describeCheck(check)}.`
  const proposal = proposeMap(models, await fetchScores($, connection))
  if (!proposal) return `${said}. The models stay as they are: PNYX has none to propose.`
  await saveMap($, proposal)
  return `${said}, the models PNYX proposes. The API key is unchanged.`
}

const MODE_OPTIONS = [
  { value: 'observe', label: 'Observe: only show the recommendation' },
  { value: 'ask', label: 'Ask: ask before switching' },
  { value: 'switch', label: 'Switch: switch without asking' },
]

/** `/pnyx mode`: offers the modes, or keeps the one named, for this and later sessions. */
async function setBehavior($: EngineInterface, choice: string | undefined): Promise<string> {
  if (choice === undefined) {
    const now = (await read($, session)).behavior
    const label = await $.ui
      .ask(
        `PNYX mode, now ${capitalized(now)}:`,
        MODE_OPTIONS.map(option => option.label),
      )
      .catch(() => undefined)
    const picked = MODE_OPTIONS.find(option => option.label === label)?.value
    if (!picked) return `Behavior: ${now}. ${CHANGE_BEHAVIOR}`
    choice = picked
  }
  if (!isBehavior(choice)) return `Unknown behavior "${choice}". ${CHANGE_BEHAVIOR}`

  await $.store.set('behavior', choice)
  await change($, { behavior: choice, decided: null })
  return BEHAVIORS[choice]
}

/**
 * After a refusal, `/pnyx status` asks PNYX again, so a token or a balance put right
 * takes effect without a new session. Otherwise it only reads: a check would reset a map
 * being edited in the pane.
 */
async function checkAgainIfRefused($: EngineInterface, connection: Connection): Promise<void> {
  const { check, stopped, isStopFinal, limitedUntil } = await read($, session)
  const isRefused = ['invalid-token', 'no-balance', 'forbidden', 'unreachable', 'rate-limited'].includes(check.kind)
  if (!isRefused && limitedUntil === null && (!stopped || isStopFinal)) return

  await checkSetup($, connection)
  const now = await read($, session)
  if (now.check.kind === 'ok' && !now.isStopFinal) await change($, { stopped: null })
}

/** `/pnyx balance`: one line; it changes no request, no model and no band. */
async function describeBalance($: EngineInterface, connection: Connection): Promise<string> {
  if (!connection.token) return `PNYX balance not read: there is no token. Set it with ${SET_TOKEN}`

  const balance = await fetchBalance($, connection)
  const usd = (value: number) => value.toFixed(4)
  switch (balance.kind) {
    case 'read':
      return `PNYX balance: USD ${usd(balance.total)} (plan ${usd(balance.plan)}, credit ${usd(balance.credit)}) · ${PORTAL}`
    case 'refused':
      return `PNYX balance not read: ${balance.reason} · ${PORTAL}`
    case 'busy':
      return `PNYX balance not read: ${balance.reason}, try again in a moment`
    case 'failed':
      return `Could not read the PNYX balance (${balance.reason})`
  }
}

/**
 * `/pnyx status`: the band's own words, one fact a line, each missing piece with what to do.
 * The model map is `/pnyx models`: it is a step of the setup, not of the status.
 */
async function describeStatus($: EngineInterface, connection: Connection): Promise<string> {
  const current = await read($, session)
  const { saved, relays, behavior, lastRequest } = current
  const { facts, balance, command, portal } = routingLine(current, '')
  const keyState = keyStateOf(current, connection)
  const now = await $.clock.now()

  const ours = await versionOf($)
  return [
    `PNYX ${ours ? `v${ours} · ` : ''}${connection.url}`,
    ['Status: ' + facts.join(' · '), ...(command ? [command] : []), ...(portal ? [PORTAL] : [])].join(' · '),
    `API key: ${keyState}${keyState === 'Set' ? '' : ` · ${SET_TOKEN}`}`,
    `Mode: ${capitalized(behavior)}`,
    ...(balance ? [`Balance: $${balance}`] : []),
    ...(saved ? [] : ['Models: none yet · /pnyx setup']),
    `Requests: ${relays.recommended} recommended · ${relays.late} late · ${relays.failed} failed`,
    ...(lastRequest
      ? [
          [
            `Last: ${lastRequest.text}`,
            ...(lastRequest.seconds !== null ? [`${lastRequest.seconds} s`] : []),
            ago(now - lastRequest.at),
          ].join(' · '),
        ]
      : []),
    ...(spentOf(current.spend) ? [`Spent: ${spentOf(current.spend)} (list prices)`] : []),
    ...(relays.lastError ? [`Last error: ${relays.lastError}`] : []),
    '/pnyx setup · /pnyx models · /pnyx balance',
  ].join('\n')
}

/** What the session's main requests cost and where they ran, as `$0.12 · Haiku 7 · Opus 3`; none before the first. */
function spentOf({ cost, requests }: Session['spend']): string | null {
  const ran = FAMILIES.filter(family => requests[family])
  const remote = requests.remote ? [`Remote ${requests.remote}`] : []
  if (ran.length === 0 && remote.length === 0) return null
  return [formatCost(cost), ...ran.map(family => `${LABELS[family]} ${requests[family]}`), ...remote].join(' · ')
}

/**
 * Adds one main request to the session's spend, priced at the model that answered it; a
 * model the mod has no price for is priced as the newest of its row, and one of no row is left out.
 */
async function addSpend($: EngineInterface, usage: TurnUsage): Promise<void> {
  const ran = familyOfModel(usage.model)
  if (!ran) return
  const tokens = usage
  await update($, session, current => ({
    ...current,
    spend: {
      cost: current.spend.cost + costOf(pricedModel(usage.model) ?? ROW_MODELS[ran], tokens),
      requests: { ...current.spend.requests, [ran]: (current.spend.requests[ran] ?? 0) + 1 },
    },
  }))
}

/** Adds one main request a model of PNYX's profile answered, at what PNYX charged for it. */
async function addRemoteSpend($: EngineInterface, cost: number): Promise<void> {
  await update($, session, current => ({
    ...current,
    spend: {
      cost: current.spend.cost + cost,
      requests: { ...current.spend.requests, remote: (current.spend.requests.remote ?? 0) + 1 },
    },
  }))
}

/** `/pnyx models`: which PNYX model stands for each Claude model. */
async function describeModels($: EngineInterface): Promise<string> {
  const { saved } = await read($, session)
  if (!saved) return 'No PNYX models chosen yet. Choose them with /pnyx setup'
  return `PNYX models, for each Claude model:\n${describeMap(saved)}\nChange them with /pnyx setup`
}

/** Whether the API key is there and PNYX takes it, as the pane and `/pnyx status` say it. */
function keyStateOf({ check }: Session, { token }: Connection): 'Missing' | 'Rejected' | 'Set' {
  if (!token) return 'Missing'
  return check.kind === 'invalid-token' || check.kind === 'forbidden' ? 'Rejected' : 'Set'
}

/** The models a request declares, or null when this session sends nothing. */
function declaredOf({ check, saved, models, off, stopped, limitedUntil }: Session): Declared[] | null {
  if (off || stopped || limitedUntil !== null || !saved || (check.kind !== 'ok' && check.kind !== 'unreachable')) {
    return null
  }

  const declared = FAMILIES.flatMap(family => {
    const model = saved[family]
    return model ? [{ family, model }] : []
  }).filter(({ model }) => check.kind !== 'ok' || models.some(one => one.supplier_string === model.supplier_string))

  return declared.length > 0 ? declared : null
}

/** The row a recommended `tag` fills in the map, if any. */
function familyOfTag({ saved }: Session, tag: string): Family | undefined {
  return FAMILIES.find(one => saved?.[one] && nameOf(saved[one]) === tag)
}

/**
 * The Claude model this request goes on with, by the user's behavior; null keeps the
 * one in use. Decided once per prompt: the first answer holds for its other requests,
 * since every change of model pays a cache write, and only that first one is announced.
 * A late answer decides nothing.
 */
async function chooseModel($: EngineInterface, e: Args<'turn.step'>, first: Answered | null): Promise<Family | null> {
  if (first?.answer.kind !== 'recommended') return null

  const current = await read($, session)
  const { answer, seconds } = first
  const target = answer.tag ? familyOfTag(current, answer.tag) : undefined
  const prior = current.decided?.turnId === e.turnId ? current.decided : null

  if (!answer.tag || !target) {
    const text = answer.tag ? `Recommends ${answer.tag}, which is not in your map` : 'Gave no recommendation'
    await decided($, { text: `${text} · request unchanged`, seconds })
    return prior?.model ?? null
  }

  const inUse = familyOfModel(e.model)
  const pick = LABELS[target]
  const from = labelOf(inUse, e.model)

  if (prior) {
    const staysOn = prior?.model ? ` · prompt stays on ${LABELS[prior.model]}` : ''
    await decided($, { text: `Recommends ${pick}${staysOn}`, seconds })
    return prior?.model ?? null
  }

  let model: Family | null = null
  if (target === inUse) {
    await decided($, { text: `Confirms ${pick}`, seconds })
  } else if (current.behavior === 'observe') {
    await decided($, { text: `Recommends ${pick}`, seconds })
  } else {
    const answer = current.behavior === 'switch' ? 'yes' : await askSwitch($, e.turnId, target, from)
    if (answer === 'yes' || answer === 'session') {
      model = target
      if (answer === 'session') sessionModel = { turnId: e.turnId, model: target }
      await decided(
        $,
        {
          text: `Switched ${from} → ${pick}${answer === 'session' ? ` · session on ${pick} from your next message` : ''}`,
          seconds,
        },
        current.behavior === 'switch' ? { notify: '⇄' } : {},
      )
    } else {
      const why = { no: '', unanswered: ', ignored', nobody: ', nobody to ask', hidden: ', band hidden' }[answer]
      await decided($, { text: `Recommends ${pick} · kept ${from}${why}`, seconds })
    }
  }

  await change($, { decided: { turnId: e.turnId, model } })
  return model
}

type Pressed = 'yes' | 'session' | 'no'

/** Answers the band's open question; set only while one is open. */
let answering: ((pressed: Pressed) => void) | undefined
/** The row `/model` moves the session to once the turn that chose it ends. */
let sessionModel: { turnId: string; model: Family } | undefined
/** The terminal's band is collapsed, as it was last drawn; Desktop's cannot collapse. */
let isTerminalBandHidden = false

/**
 * Asks in the band whether this prompt moves to `pick`, counting down each second. The
 * prompt waits for the answer: a question left open closes after ASK_MS and keeps the
 * model. The engine's own dialog cannot be closed by a plugin, so it would stay open.
 */
async function askSwitch(
  $: EngineInterface,
  turnId: string,
  pick: Family,
  from: string,
): Promise<Pressed | 'unanswered' | 'nobody' | 'hidden'> {
  const surfaces = await $.session.surfaces()
  if (surfaces.length === 0) return 'nobody'
  if (isTerminalBandHidden && surfaces.every(surface => surface === 'terminal')) return 'hidden'

  const pressed = new Promise<Pressed>(resolve => (answering = resolve))
  const now = await $.clock.now()
  // In a terminal session /model also saves the default for new sessions, whichever surface presses.
  const offersSession = !surfaces.includes('terminal')
  await change($, { asking: { turnId, pick, from, until: now + ASK_MS, offersSession }, now })
  try {
    for (let left = ASK_MS; left > 0; left -= 1000) {
      const answer = await Promise.race([pressed, $.clock.sleep(1000).then(() => null)])
      if (answer) return answer
      await change($, { now: await $.clock.now() })
    }
    return 'unanswered'
  } finally {
    answering = undefined
    await change($, { asking: null })
  }
}

/** A press on the band's question, if it is still the one open. */
async function press($: EngineInterface, turnId: string, pressed: Pressed): Promise<void> {
  if ((await read($, session)).asking?.turnId === turnId) answering?.(pressed)
}

const labelOf = (family: Family | undefined, otherwise: string) => (family ? LABELS[family] : otherwise)

/** The row a Claude model id or alias belongs to, as `claude-opus-5-5` or `opus`. */
const familyOfModel = (model: string) => FAMILIES.find(family => model.includes(family))

/** A relay's answer and how long PNYX took, in seconds with one decimal. */
type Answered = { answer: Relayed; seconds: string }

/** Adds one to `what`; with no `what`, only keeps the error. */
async function count($: EngineInterface, what: keyof Omit<Relays, 'lastError'> | null, error?: string): Promise<void> {
  await update($, session, current => ({
    ...current,
    relays: {
      ...current.relays,
      ...(what && { [what]: current.relays[what] + 1 }),
      lastError: error ?? current.relays.lastError,
    },
  }))
}

/**
 * Shows one request's outcome in the band until the next one. Only what changed behind
 * the user's back also gets a toast, which starts with `notify`: ⇄ a switch made without
 * asking, ▲ PNYX stopped for the session. The toast carries the plugin's name already.
 */
async function decided(
  $: EngineInterface,
  outcome: Omit<Outcome, 'at'>,
  { notify }: { notify?: '⇄' | '▲' } = {},
): Promise<void> {
  const latency = outcome.seconds === null ? '' : ` · ${outcome.seconds} s`
  if (notify) $.ui.toast(`${notify} ${outcome.text}${latency}`, { timeoutMs: TOAST_MS })
  const now = await $.clock.now()
  await change($, { lastRequest: { ...outcome, at: now }, now })
}

/**
 * Counts what PNYX answered and shows any answer that decides nothing: a failure, or a
 * recommendation too late to apply (quietly, as the wait was shown already). An answer
 * in time is shown once the behavior has decided (`chooseModel`).
 */
async function record(
  $: EngineInterface,
  relayed: Relayed,
  isLate: boolean,
  seconds: string,
  isMain: boolean,
): Promise<void> {
  const failed = isLate ? null : 'failed'

  switch (relayed.kind) {
    case 'recommended': {
      const current = await read($, session)
      const family = relayed.tag ? familyOfTag(current, relayed.tag) : undefined
      const pick = family ? LABELS[family] : relayed.tag
      if (isLate) return decided($, { text: `Recommended ${pick ?? 'nothing'} too late · request unchanged`, seconds })

      if (relayed.balance !== null) await change($, { balance: relayed.balance })
      await count($, 'recommended')
      return
    }
    case 'remote':
      // PNYX charges a remote answer whether or not it is used.
      if (isMain) await addRemoteSpend($, relayed.cost)
      if (relayed.balance !== null) await change($, { balance: relayed.balance })
      if (isLate)
        await decided($, { text: `Answered on PNYX by ${relayed.model ?? 'a model'} too late · not used`, seconds })
      return
    case 'too-large':
      await decided($, { text: 'Skipped: the conversation is over 4 MB', seconds: null })
      return count($, failed, 'a request over 4 MB was not sent')
    case 'stopped':
      await decided($, { text: `Stopped for this session (${relayed.message})`, seconds }, { notify: '▲' })
      await change($, { stopped: relayed.message, isStopFinal: relayed.isFinal })
      return count($, failed, relayed.message)
    case 'cancelled':
      return decided($, { text: 'Cancelled with the prompt', seconds: null })
    case 'rate-limited':
      await decided($, { text: 'Rate limited by PNYX · request unchanged', seconds })
      return limit($, relayed.ms)
    case 'failed':
      // Already shown and counted as late: the error is only kept.
      if (isLate) return count($, null, relayed.message)
      await decided($, { text: `Failed (${relayed.message}) · request unchanged`, seconds })
      return count($, failed, relayed.message)
  }
}

/** A session's project: the root of its git repository, or the directory it runs in outside one. */
const projectOf = async ($: EngineInterface) => (await $.session.repo())?.root ?? (await $.session.cwd())

/** A project's folder name, as `my-app` for `/home/me/my-app`. */
const folderOf = (project: string) => project.split(/[\\/]/).filter(Boolean).at(-1) ?? project

const projectsOff = async ($: EngineInterface) => ((await $.store.get('projectsOff')) as string[] | undefined) ?? []

/** Keeps `project` off for later sessions, or no longer. */
async function keepProjectOff($: EngineInterface, project: string, isOff: boolean): Promise<void> {
  const others = (await projectsOff($)).filter(one => one !== project)
  await $.store.set('projectsOff', isOff ? [...others, project] : others)
}

/** Turns a session off when its project is kept off; a session turned off by hand stays so. */
async function offIfProjectOff($: EngineInterface): Promise<void> {
  const isProjectOff = (await projectsOff($)).includes(await projectOf($))
  const { off } = await read($, session)
  if (isProjectOff) await change($, { off: 'project' })
  else if (off === 'project') await change($, { off: null })
}

/** The longest pause after a 429: a daily limit can ask for hours, and a plan paid for meanwhile lifts it. */
const RETRY_MS = 15 * 60_000

/** Pauses every call to PNYX for `ms`, as a 429 asked, but never longer than `RETRY_MS`. */
async function limit($: EngineInterface, ms: number): Promise<void> {
  const now = await $.clock.now()
  await change($, { limitedUntil: now + Math.min(ms, RETRY_MS), now })
}

/** The minute timer of the session being watched, and the band's clock; a /clear replaces both. */
let watching: Timer | undefined
let icon: Promise<string | null> | undefined
const ICON_COLUMNS = 2
/** Cells between the band's parts; the last decision's arrow is indented to the middle of the badge. */
const GAP = 2

/** PNYX's logo as PNG bytes, read once; only a desktop draws it, a terminal mostly cannot. */
const iconOf = ($: EngineInterface): Promise<string | null> =>
  (icon ??= $.fs
    .read(`${$.plugin.root}/assets/icon.png`, { as: 'bytes' })
    .then(({ base64 }) => base64)
    .catch(() => {
      icon = undefined
      return null
    }))
let version: Promise<string | null> | undefined

/** The plugin's version, from its plugin.json, read once; null if it cannot be read. */
const versionOf = ($: EngineInterface): Promise<string | null> =>
  (version ??= $.fs
    .read(`${$.plugin.root}/.claude-plugin/plugin.json`)
    .then(text => {
      const { version } = JSON.parse(String(text)) as { version?: unknown }
      return typeof version === 'string' ? version : null
    })
    .catch(() => null))

/** What every request to PNYX says it comes from, as `pnyx-claude-mod/0.1.0 claude-code/2.1.353`. */
async function agentOf($: EngineInterface): Promise<string> {
  const ours = await versionOf($)
  const claude = await $.session
    .version()
    .then(({ version }) => version)
    .catch(() => null)
  return [`pnyx-claude-mod${ours ? `/${ours}` : ''}`, ...(claude ? [`claude-code/${claude}`] : [])].join(' ')
}

let ticking: Timer | undefined
/** When a timer last read the models after a failed start check. */
let modelsTriedAt = -Infinity

/** Checks PNYX for this session, then its health and balance every minute. */
function watch($: EngineInterface, connection: Connection): void {
  // Not awaited: the prompt never waits for PNYX.
  void checkSetup($, connection).catch(error => $.ui.log(`setup check failed: ${String(error)}`, { to: 'debug' }))
  watching?.cancel()
  ticking?.cancel()
  modelsTriedAt = -Infinity
  ticking = $.clock.every(TICK_MS, () => {
    void (async () => {
      const { lastRequest, limitedUntil } = await read($, session)
      const now = await $.clock.now()
      if (lastRequest || limitedUntil !== null) await change($, { now })
      if (limitedUntil !== null && now >= limitedUntil) {
        await change($, { limitedUntil: null })
        const { off, check } = await read($, session)
        if (!off && check.kind === 'rate-limited') await checkSetup($, connection)
      }
    })()
  })
  if (!connection.token) return

  watching = $.clock.every(HEALTH_EVERY_MS, () => {
    void (async () => {
      // Only /healthz, which carries no token: every call with the token counts against its limit.
      const { off, check } = await read($, session)
      if (off) return
      const down = await checkHealth($, connection)
      await change($, { down })
      // A start check that found PNYX unreachable reads the models again once PNYX answers, at most every RETRY_MS.
      const now = await $.clock.now()
      if (!down && check.kind === 'unreachable' && now - modelsTriedAt >= RETRY_MS) {
        modelsTriedAt = now
        await checkSetup($, connection)
      }
    })()
  })
}

export const register: Register = (on, options) => {
  const connection = connectionOf(options)
  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'pnyx',
      description: 'Show the PNYX status, or change it with /pnyx setup',
      argumentHint: '[status|setup [defaults]|mode observe|ask|switch|models|balance|off|on [project]]',
    })
    await offIfProjectOff($)
    connection.agent = await agentOf($)
    watch($, connection)
    // A reload drops the answer a question was waiting for: what is left of it is closed.
    await change($, { asking: null })

    return next(e)
  })

  // A /clear starts a new session with fresh state and no `session.start`.
  // A failure of the mod never stops a session from loading: the session loads without the check.
  on('session.load', async ($, e, next) => {
    const loaded = await next(e)
    if (loaded.id) {
      await offIfProjectOff($)
      watch($, connection)
    }

    return loaded
  }).catch(($, e, next) => {
    $.ui.log(`session.load: ${String(next.error)}`, { to: 'debug' })
    return next(e)
  })

  on('turn.step', async function* ($, e, next) {
    const current = await read($, session)
    // /healthz decides whether PNYX is reachable: while it is not, nothing is relayed, so
    // nothing is waited for and PNYX cannot write (and charge) an answer that goes unused.
    const declared = current.down ? null : declaredOf(current)

    if (current.down && declaredOf(current) && !e.agentId && current.decided?.turnId !== e.turnId) {
      await decided($, { text: `Not sent: PNYX unreachable (${current.down}) · request unchanged`, seconds: null })
      await change($, { decided: { turnId: e.turnId, model: null } })
    }

    // A prompt PNYX can no longer answer keeps the model its first answer chose.
    if (!declared) {
      const kept = current.decided?.turnId === e.turnId ? current.decided.model : null
      for await (const chunk of next(kept ? { ...e, model: kept } : e)) {
        if (chunk.kind === 'stop' && chunk.usage && !e.agentId) await addSpend($, chunk.usage)
        yield chunk
      }
      return
    }

    const startedAt = await $.clock.now()
    let isLate = false
    const relayed = (async (): Promise<Relayed> => {
      const messages = await $.session.messages({ as: 'api', agentId: e.agentId })
      if (!Array.isArray(messages)) return { kind: 'failed', message: `conversation not readable: ${messages.deny}` }
      return relay($, connection, declared, messages)
    })()
      .catch((error): Relayed => ({ kind: 'failed', message: String(error).replaceAll(connection.token, '[token]') }))
      .then(async (answer): Promise<Answered> => {
        const seconds = (((await $.clock.now()) - startedAt) / 1000).toFixed(1)
        await record($, answer, isLate, seconds, !e.agentId)
        return { answer, seconds }
      })

    // Only the prompt's first answer decides; a later step keeps that and is traced in the background.
    // A subagent's run is a turn of its own: it is traced the same way, never waits and never decides.
    const { decided: prior } = await read($, session)
    let model: Family | null = null
    if (prior?.turnId === e.turnId) {
      model = prior.model
    } else if (!e.agentId) {
      const first = await Promise.race([relayed, $.clock.sleep(WAIT_MS).then(() => null)])
      if (first === null) {
        isLate = true
        await decided($, { text: `No answer within ${WAIT_MS / 1000} s · request unchanged`, seconds: null })
        await count($, 'late')
      }
      if (first?.answer.kind === 'remote') {
        const { text, stopReason, model: ran } = first.answer
        await change($, { decided: { turnId: e.turnId, model: null } })
        await decided($, { text: `Answered on PNYX by ${ran ?? 'a model'}`, seconds: first.seconds })
        const stop = (STOP_REASONS as readonly string[]).includes(stopReason ?? '')
          ? (stopReason as TurnStepResult['stopReason'])
          : 'end_turn'
        yield { kind: 'text', index: 0, text }
        yield { kind: 'stop', stopReason: stop, usage: null }
        return { turnId: e.turnId, index: e.index, answer: text, toolUses: [], stopReason: stop, usage: null }
      }
      model = await chooseModel($, e, first)
      if ((await read($, session)).decided?.turnId !== e.turnId)
        await change($, { decided: { turnId: e.turnId, model } })
    }

    let firstTokenAt: number | undefined
    let usage: Measured['usage'] = null

    try {
      for await (const chunk of next(model ? { ...e, model } : e)) {
        if (chunk.kind === 'stop') usage = chunk.usage
        else if (chunk.kind !== 'engine') firstTokenAt ??= await $.clock.now()
        yield chunk
      }
    } finally {
      const endedAt = await $.clock.now()
      if (usage && !e.agentId) await addSpend($, usage)
      void relayed
        .then(async ({ answer }) => {
          if (answer.kind !== 'recommended') return
          const error = await reportUsage($, connection, answer.traceId, {
            usage,
            firstTokenMs: firstTokenAt === undefined ? -1 : firstTokenAt - startedAt,
            totalMs: endedAt - startedAt,
          })
          if (typeof error === 'object' && error) await limit($, error.retryMs)
          else if (error) await count($, 'failed', `usage update: ${error}`)
        })
        .catch(error => $.ui.log(`usage update failed: ${String(error)}`, { to: 'debug' }))
    }
  })

  on('turn.complete', async ($, e, next) => {
    const ended = await next(e)
    // A prompt that ended, cancelled included, answers its open question: keep the model.
    if ((await read($, session)).asking?.turnId === e.turnId) answering?.('no')
    if (sessionModel?.turnId === e.turnId && !e.agentId) {
      const { model } = sessionModel
      sessionModel = undefined
      // Not awaited: /model waits for the turn this hook is ending.
      void $.command
        .run({ command: 'model', args: model })
        .catch(error => $.ui.log(`/model ${model} failed: ${String(error)}`, { to: 'debug' }))
    }
    return ended
  })

  on('command.run', { command: 'pnyx' }, async ($, e) => {
    const [word = '', choice] = e.args.trim().split(/\s+/)
    switch (word) {
      case 'models':
        return { text: await describeModels($) }
      case 'balance':
        return { text: await describeBalance($, connection) }
      case 'mode':
        return { text: await setBehavior($, choice) }
      case 'setup':
        if (choice === 'defaults') return { text: await setDefaults($, connection) }
        return { text: (await openSetup($)) ? 'PNYX setup opened.' : 'The PNYX setup pane cannot be drawn here.' }
      case 'off':
        if (choice === 'project') {
          const project = await projectOf($)
          // Desktop gives a session with no folder a new scratch directory each time.
          if (/[\\/]scratch-workspaces[\\/]/.test(project))
            return {
              text: 'No folder to keep off here; /pnyx off stops this session.',
            }
          await keepProjectOff($, project, true)
          await change($, { off: 'project' })
          return {
            text: `PNYX is off for ${folderOf(project)}, now and in later sessions. /pnyx on project undoes it.`,
          }
        }
        await change($, { off: 'session' })
        return { text: 'PNYX is off for this session: no conversation goes to PNYX. /pnyx on sends again.' }
      case 'on': {
        const project = await projectOf($)
        if (choice === 'project') await keepProjectOff($, project, false)
        await change($, { off: null })
        await checkAgainIfRefused($, connection)
        if (choice === 'project') return { text: `PNYX is on again for ${folderOf(project)}.` }
        const isProjectOff = (await projectsOff($)).includes(project)
        return {
          text: isProjectOff
            ? `PNYX is on for this session; ${folderOf(project)} stays off for later ones.`
            : 'PNYX is on for this session.',
        }
      }
      default:
        await checkAgainIfRefused($, connection)
        return { text: await describeStatus($, connection) }
    }
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    if (e.surface === 'terminal') isTerminalBandHidden = e.props.isCollapsed
    if (e.props.hasSurvey) return next(e)

    const current = await read($, session)
    const { changes, lastRequest, asking } = current
    const { facts, behavior, model, balance, color, command, portal } = routingLine(current, await $.session.model())
    const spent = current.off || portal ? null : spentOf(current.spend)
    const { Box, Button, Image, Link, Text } = $.ui.resolve(e)
    const png = e.surface === 'desktop' ? await iconOf($) : null
    const ours = await versionOf($)
    const line = (
      <Box flexDirection="column">
        <Box key="routing" justifyContent="space-between" gap={GAP}>
          <Box gap={GAP}>
            {png && <Image key="icon" source={{ png }} columns={ICON_COLUMNS} rows={1} alt=" " />}
            <Text backgroundColor={BRAND} color="white" bold>
              {' PNYX '}
            </Text>
            {ours && <Text dimColor>{`v${ours}`}</Text>}
            {facts.map((fact, index) => (
              <Box key="part">
                {index === 0 && <Text dimColor>Status: </Text>}
                <Text color={index === 0 ? color : undefined}>{fact}</Text>
              </Box>
            ))}
            {behavior && (
              <Box key="part">
                <Text dimColor>Mode: </Text>
                <Text color={BEHAVIOR_COLORS[behavior]} bold>
                  {capitalized(behavior)}
                </Text>
              </Box>
            )}
            {model && (
              <Box key="part">
                <Text dimColor>Model: </Text>
                <Text>{painted(Text, model)}</Text>
              </Box>
            )}
            {portal && <Text dimColor>│</Text>}
            {portal && <Link href={PORTAL} label="app.pnyxai.com" />}
            {command && <Text dimColor>│</Text>}
            {command && (
              <Box key="hint">
                <Text color={COMMAND_COLOR} bold>
                  {command}
                </Text>
              </Box>
            )}
          </Box>
          {(spent || balance) && (
            <Box key="part">
              {spent && <Text dimColor>Spent: </Text>}
              {spent && <Text>{spent}</Text>}
              {spent && balance && <Text dimColor> · </Text>}
              {balance && <Text dimColor>Balance: </Text>}
              {balance && <Text bold>${balance}</Text>}
            </Box>
          )}
        </Box>
        {asking && answering && current.now < asking.until && (
          <Box key="question" paddingLeft={(png ? ICON_COLUMNS + GAP : 0) + 2}>
            <Text dimColor>↳ </Text>
            <Box key="ask">
              <Text>{painted(Text, `Recommends ${LABELS[asking.pick]} · switch from ${asking.from}?`)}</Text>
            </Box>
            <Text> </Text>
            <Button
              key="switch"
              label={`Switch to ${LABELS[asking.pick]}`}
              onPress={() => press($, asking.turnId, 'yes')}
            />
            {asking.offersSession && <Text> </Text>}
            {asking.offersSession && (
              <Button
                key="session"
                label={`${LABELS[asking.pick]} for the session`}
                onPress={() => press($, asking.turnId, 'session')}
              />
            )}
            <Text> </Text>
            <Button key="keep" label={`Keep ${asking.from}`} onPress={() => press($, asking.turnId, 'no')} />
            <Box key="left">
              <Text dimColor>{` · ${inTime(asking.until - current.now)}`}</Text>
            </Box>
          </Box>
        )}
        {!(asking && answering) && lastRequest && (
          <Box key="last" paddingLeft={(png ? ICON_COLUMNS + GAP : 0) + 2}>
            <Text dimColor>↳ </Text>
            <Box flexShrink={1}>
              <Text wrap="truncate-end">{painted(Text, lastRequest.text)}</Text>
            </Box>
            {lastRequest.seconds !== null && (
              <Box key="latency" flexShrink={0}>
                <Text color={latencyColor(Number(lastRequest.seconds))}>
                  {' · '}
                  {lastRequest.seconds} s
                </Text>
              </Box>
            )}
            <Box key="ago" flexShrink={0}>
              <Text dimColor> · {ago(current.now - lastRequest.at)}</Text>
            </Box>
          </Box>
        )}
      </Box>
    )

    if (changes.length === 0) return line

    return (
      <Box flexDirection="column">
        {line}
        <Text color="yellow">PNYX: {changes.map(describeChange).join('; ')}.</Text>
        <Box>
          <Button key="update" label="Update" onPress={() => openSetup($)} />
          <Text> </Text>
          <Button key="keep" label="Keep as is" onPress={() => keepChanges($)} />
        </Box>
      </Box>
    )
  })

  on('ui.render', { component: 'Pane', requestId: SETUP_PANE }, async ($, e) => {
    const { Box, Image, Input, Select, Text } = $.ui.resolve(e)
    const current = await read($, session)
    const { check, behavior, urlError } = current
    const keyState = keyStateOf(current, connection)
    const png = e.surface === 'desktop' ? await iconOf($) : null

    return (
      <Box flexDirection="column" gap={1}>
        <Box key="header" gap={1}>
          {png && <Image key="icon" source={{ png }} columns={ICON_COLUMNS} rows={1} alt="" />}
          <Text backgroundColor={BRAND} color="white" bold>
            {' PNYX '}
          </Text>
          <Text bold>Setup</Text>
        </Box>
        {card($, e, { id: 'connection', title: 'Connection' }, [
          row($, e, { label: 'URL', id: 'url' }, <Text>{connection.url}</Text>),
          <Box paddingLeft={LABEL_WIDTH}>
            <Input
              key="new-url"
              value=""
              placeholder="Another URL, then Enter"
              onSubmit={typed => void setUrl($, connection, typed).then(error => change($, { urlError: error }))}
            />
          </Box>,
          urlError && (
            <Box paddingLeft={LABEL_WIDTH}>
              <Text color="red">{urlError}</Text>
            </Box>
          ),
          row($, e, { label: 'API key', id: 'api-key' }, [
            <Text color={keyState === 'Set' ? 'green' : 'red'} bold>
              {keyState}
            </Text>,
            keyState !== 'Set' && <Text dimColor> │ </Text>,
            keyState !== 'Set' && (
              <Text color={COMMAND_COLOR} bold>
                {SET_TOKEN}
              </Text>
            ),
          ]),
        ])}
        {card(
          $,
          e,
          { id: 'behavior', title: 'Mode', subtitle: 'What to do when PNYX recommends another model' },
          <Select
            key="mode"
            value={behavior}
            options={MODE_OPTIONS}
            onSelect={choice => void setBehavior($, choice)}
          />,
        )}
        {card(
          $,
          e,
          { id: 'models', title: 'Models', subtitle: 'Which PNYX model stands for each Claude model?' },
          check.kind === 'ok' ? (
            modelRows($, e, current)
          ) : check.kind === 'no-token' ? (
            <Text dimColor>Models appear here once the API key is set.</Text>
          ) : (
            <Text>PNYX models are not available: {describeCheck(check)}.</Text>
          ),
        )}
      </Box>
    )
  })
}

/** Wide enough for the longest label, "API key", and two spaces. */
const LABEL_WIDTH = 9

/** One section of the setup pane: a rounded card with its title. */
function card(
  $: EngineInterface,
  e: Args<'ui.render'>,
  { id, title, subtitle }: { id: string; title: string; subtitle?: string },
  children: RenderChildren,
) {
  const { Box, Text } = $.ui.resolve(e)
  return (
    <Box key={id} flexDirection="column" borderStyle="round" borderColor={BRAND} paddingX={1} gap={1}>
      <Box flexDirection="column">
        <Text color={COMMAND_COLOR} bold>
          {title}
        </Text>
        {subtitle && <Text dimColor>{subtitle}</Text>}
      </Box>
      <Box flexDirection="column">{children}</Box>
    </Box>
  )
}

/** A label in a fixed column, so every control of the pane starts at the same place. */
function row(
  $: EngineInterface,
  e: Args<'ui.render'>,
  { label, id, color }: { label: string; id?: string; color?: string },
  children: RenderChildren,
) {
  const { Box, Text } = $.ui.resolve(e)
  return (
    <Box key={id} alignItems="center">
      <Box key="label" width={LABEL_WIDTH} flexShrink={0}>
        <Text color={color} dimColor={!color} bold={Boolean(color)}>
          {label}
        </Text>
      </Box>
      {children}
    </Box>
  )
}

/** The setup pane's model map: one picker per Claude row, and Save. */
function modelRows($: EngineInterface, e: Args<'ui.render'>, { models, saved, draft }: Session) {
  const { Box, Button, Select, Text } = $.ui.resolve(e)

  const listed = candidatesOf(models).sort((a, b) => a.model_name.localeCompare(b.model_name))
  const choices = new Map(listed.map(model => [model.supplier_string, toMapped(model)]))
  const repeated = findChanges(draft, models).filter(one => one.kind === 'repeated')

  return (
    <Box flexDirection="column">
      {FAMILIES.map(family => {
        const current = draft[family]
        const isUnlisted = current !== null && !choices.has(current.supplier_string)
        const isGone = !models.some(model => model.supplier_string === current?.supplier_string)
        const isOffered = (name: string) =>
          name === current?.supplier_string ||
          !FAMILIES.some(other => other !== family && draft[other]?.supplier_string === name)

        return row(
          $,
          e,
          { label: LABELS[family], color: ROW_COLORS[family] },
          <Select
            key={family}
            value={current?.supplier_string ?? NO_TRACE}
            options={[
              { value: NO_TRACE, label: 'no trace' },
              ...(isUnlisted
                ? [
                    {
                      value: current.supplier_string,
                      label: `${current.model_name} (${isGone ? 'gone' : 'not usable'})`,
                    },
                  ]
                : []),
              ...listed
                .filter(model => isOffered(model.supplier_string))
                .map(model => ({
                  value: model.supplier_string,
                  label: `${model.model_name} (${model.live ? 'live' : 'frozen'})`,
                })),
            ]}
            onSelect={value =>
              update($, session, now => ({
                ...now,
                draft: {
                  ...now.draft,
                  [family]: choices.get(value) ?? (value === NO_TRACE ? null : current),
                },
              }))
            }
          />,
        )
      })}
      {repeated.length > 0 ? (
        <Text color="yellow">
          In two rows: {repeated.map(one => one.model_name).join(', ')}. Change one of them to save.
        </Text>
      ) : (
        <Box key="footer" gap={2} alignItems="center" paddingLeft={LABEL_WIDTH}>
          <Button key="save" label="Save" variant="primary" onPress={() => saveMap($, draft)} />
          <Box key="save-state">
            {JSON.stringify(saved) === JSON.stringify(draft) ? (
              <Text color="green">✓ Saved</Text>
            ) : (
              <Text color="yellow">Unsaved changes</Text>
            )}
          </Box>
        </Box>
      )}
    </Box>
  )
}
