import type { EngineInterface, TurnUsage } from 'claude-code'

import type { Family, MappedModel } from '../types'
import { headerOf, messageOf, parse, printable, retryAfterMs, send } from './http'
import { formatPrice, priceOf, ROW_MODELS } from './prices'
import { redactedDeep } from './redact'
import type { Answer, Connection } from './http'

/** How long a model request waits for PNYX's answer (3.6). */
export const WAIT_MS = 20_000
/** A relay runs on past the wait, so an answer that comes after it is counted late and still traced. */
const RELAY_TIMEOUT_MS = WAIT_MS + 10_000

/** PNYX's default limit for a request body. */
const MAX_BODY_BYTES = 4 * 1024 * 1024
const SIDECAR = { 'Pnyx-Sidecar-Request': 'true' }

/** A mapped model and the row it fills. */
export type Declared = { family: Family; model: MappedModel }

export type Relayed =
  /** `tag` is the recommended model, as `supplier_string` without `external_`. */
  | { kind: 'recommended'; traceId: string; tag: string | null; balance: string | null }
  /** A model of the profile's own answered: `text` is its answer, `cost` what PNYX charged in USD. */
  | {
      kind: 'remote'
      model: string | null
      text: string
      stopReason: string | null
      cost: number
      balance: string | null
    }
  /** PNYX's limit for the token is used up; `ms` is how long it asked to wait. */
  | { kind: 'rate-limited'; ms: number }
  | { kind: 'too-large' }
  /**
   * No relay can work in this session: token, profile or balance.
   * `isFinal`: nothing the mod can check shows it fixed, so only a new session sends again.
   */
  | { kind: 'stopped'; message: string; isFinal: boolean }
  | { kind: 'failed'; message: string }
  | { kind: 'cancelled' }

type Messages = readonly { role: string; content: unknown }[]

export const nameOf = (model: Pick<MappedModel, 'supplier_string'>) => model.supplier_string.replace(/^external_/, '')

/**
 * Claude Code's own blocks in a conversation: its system reminders, and the record of a
 * local command such as /clear, which was never asked of the model.
 */
const OWN_TAGS = [
  'system-reminder',
  'local-command-caveat',
  'command-name',
  'command-message',
  'command-args',
  'local-command-stdout',
  'local-command-stderr',
]
const OWN_BLOCK = new RegExp(OWN_TAGS.map(tag => `<${tag}>[\\s\\S]*?</${tag}>`).join('|'), 'g')

/**
 * The only place that decides what PNYX receives of a request. Claude Code's own blocks
 * go out: they are its setup, not the conversation, and they outweigh a question
 * hundreds of times over, so PNYX would classify them instead. Secrets go out too
 * (`redact.ts`): PNYX keeps the conversation with its trace.
 */
function buildPayload(messages: Messages, known: readonly string[]): string {
  const conversation = messages.flatMap(message => {
    const content = withoutOwnBlocks(message.content)
    return content === null ? [] : [{ ...message, content: redactedDeep(content, known) }]
  })

  return JSON.stringify({ model: 'PNYX/router', messages: conversation })
}

/** `content` with none of Claude Code's own blocks in its text, or null when nothing else is left. */
function withoutOwnBlocks(content: unknown): unknown {
  if (typeof content === 'string') return withoutOwnBlock(content) || null
  if (!Array.isArray(content)) return content

  const blocks = content.flatMap(block => {
    if (block?.type === 'tool_result') {
      const inner = withoutOwnBlocks(block.content)
      return [{ ...block, content: inner ?? (Array.isArray(block.content) ? [] : '') }]
    }
    if (block?.type !== 'text' || typeof block.text !== 'string') return [block]
    const text = withoutOwnBlock(block.text)
    return text === block.text ? [block] : text ? [{ ...block, text }] : []
  })

  return blocks.length > 0 ? blocks : null
}

const withoutOwnBlock = (text: string) => {
  const left = text.replace(OWN_BLOCK, '')
  return left === text ? text : left.trim()
}

/** A remote model's Messages API response; only its text is kept, as no tools went with the request. */
function readRemote(text: string, cost: number, balance: string | null): Relayed {
  const body = parse(text) as { model?: unknown; content?: unknown; stop_reason?: unknown } | undefined
  const blocks = Array.isArray(body?.content) ? (body.content as { type?: unknown; text?: unknown }[]) : []
  const answer = blocks
    .flatMap(block => (block?.type === 'text' && typeof block.text === 'string' ? [block.text] : []))
    .join('')
  if (!answer) return { kind: 'failed', message: 'PNYX answered with no text' }

  const model = typeof body?.model === 'string' ? printable(body.model) : null
  const stopReason = typeof body?.stop_reason === 'string' ? body.stop_reason : null
  return { kind: 'remote', model, text: answer, stopReason, cost, balance }
}

function readAnswer(answer: Answer): Relayed {
  if ('error' in answer) return answer.isCancelled ? { kind: 'cancelled' } : { kind: 'failed', message: answer.error }

  const { status, text } = answer
  const header = (name: string) => headerOf(answer.headers, name)

  if (status === 200) {
    const traceId = header('pnyx-trace-router')

    const balance = header('pnyx-budget-total-usd') ?? null
    if (header('pnyx-local-request') !== 'true') return readRemote(text, Number(header('pnyx-cost-usd')) || 0, balance)
    if (!traceId) return { kind: 'failed', message: 'PNYX sent no trace id' }

    const tag = (parse(text)?.relay_data as { model_tag?: unknown } | undefined)?.model_tag

    return { kind: 'recommended', traceId, tag: typeof tag === 'string' ? printable(tag) : null, balance }
  }

  if (status === 429) return { kind: 'rate-limited', ms: retryAfterMs(answer.headers) }

  const message = messageOf(text)

  if (status === 401 || status === 402) return { kind: 'stopped', message, isFinal: false }
  if (status === 403 || message.includes('Service not configured')) return { kind: 'stopped', message, isFinal: true }

  return { kind: 'failed', message: `HTTP ${status}: ${message}` }
}

/** Declares `models` and asks PNYX which one it recommends for this request, or lets a model of the profile answer it. */
export async function relay(
  $: EngineInterface,
  connection: Connection,
  rows: readonly Declared[],
  messages: Messages,
): Promise<Relayed> {
  const body = buildPayload(messages, [connection.token])

  if (new TextEncoder().encode(body).length > MAX_BODY_BYTES) return { kind: 'too-large' }

  // The last answer's input stands for this request's size; a fresh session has none yet.
  const tokens = (await $.session.usage()).context.tokens ?? 0
  const headers = {
    ...SIDECAR,
    'Pnyx-Local-Suppliers': rows
      .map(
        ({ family, model }) =>
          `${nameOf(model)};${model.max_model_len};${formatPrice(priceOf(ROW_MODELS[family], tokens))}`,
      )
      .join(','),
    'x-claude-code-session-id': await $.session.id(),
  }

  return readAnswer(
    await send($, connection, '/relay/text-generation/v1/messages', { headers, body, timeoutMs: RELAY_TIMEOUT_MS }),
  )
}

export type Measured = { usage: TurnUsage | null; firstTokenMs: number; totalMs: number }

/** Resolves to what went wrong, how long a 429 asked to wait, or `null`. */
export async function reportUsage(
  $: EngineInterface,
  connection: Connection,
  traceId: string,
  { usage, firstTokenMs, totalMs }: Measured,
): Promise<string | { retryMs: number } | null> {
  const body = JSON.stringify({
    prompt_tokens: usage ? usage.input_tokens + usage.cache_read_input_tokens + usage.cache_creation_input_tokens : -1,
    completion_tokens: usage?.output_tokens ?? -1,
    cached_tokens: usage?.cache_read_input_tokens ?? -1,
    cache_creation_tokens: usage?.cache_creation_input_tokens ?? -1,
    time_to_first_token_ms: firstTokenMs,
    total_generation_time_ms: totalMs,
    // Without usage the mod cannot tell a failure from the user pressing Esc.
    ...(usage && { status_code: 200 }),
  })
  const answer = await send($, connection, `/traces/${encodeURIComponent(traceId)}/update-usage`, {
    headers: SIDECAR,
    body,
  })

  if ('error' in answer) return answer.error
  if (answer.status === 429) return { retryMs: retryAfterMs(answer.headers) }

  return answer.status === 200 ? null : `HTTP ${answer.status}: ${messageOf(answer.text)}`
}
