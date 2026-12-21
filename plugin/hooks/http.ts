import type { EngineInterface } from 'claude-code'

const TIMEOUT_MS = 10_000

/** `agent`: the `User-Agent` of every request, with the plugin's version and Claude Code's. */
export type Connection = { url: string; token: string; agent?: string }

/** `cancelled`: the user pressed Esc, so Claude Code stopped the request with its prompt. */
export type Answer =
  | { status: number; headers: Readonly<Record<string, string>>; text: string }
  | { error: string; isCancelled?: true }

/** `timeoutMs`: how long the call may run, 10 s when not given. */
type Post = { headers?: Record<string, string>; body: string; timeoutMs?: number }

/** One request to PNYX, a POST when there is something to post. Never rejects. */
/** A response header, whatever its case. */
export const headerOf = (headers: Readonly<Record<string, string>>, name: string) =>
  Object.entries(headers).find(([key]) => key.toLowerCase() === name.toLowerCase())?.[1]

/** How long PNYX asks to wait after a 429: its `Retry-After` in seconds, a minute without one. */
export function retryAfterMs(headers: Readonly<Record<string, string>>): number {
  const seconds = Number(headerOf(headers, 'retry-after'))
  return (Number.isFinite(seconds) && seconds > 0 ? seconds : 60) * 1000
}

export async function send(
  $: EngineInterface,
  { url, token, agent }: Connection,
  path: string,
  post?: Post,
): Promise<Answer> {
  try {
    // A stream, because outside the terminal a pending `$.http.fetch` holds the user's next prompt.
    const response = $.http.stream(`${url}${path}`, {
      ...(post && { method: 'POST', body: post.body }),
      headers: {
        ...(post && { 'Content-Type': 'application/json', ...post.headers }),
        ...(token && { Authorization: `Bearer ${token}` }),
        ...(agent && { 'User-Agent': agent }),
      },
      // PNYX redirects some paths to plain HTTP: the token must never follow.
      redirect: 'manual',
      timeoutMs: post?.timeoutMs ?? TIMEOUT_MS,
    })

    let text = ''
    for await (const piece of response) text += piece.text
    const { status, headers } = await response.result

    return { status, headers, text }
  } catch (error) {
    const message = String(error)
    const reason = reasonOf(token ? message.replaceAll(token, '[token]') : message)
    return reason === 'user-cancel' ? { error: 'cancelled', isCancelled: true } : { error: reason }
  }
}

/**
 * A failed request's reason, without the engine's wrapping: `HooksError: pnyx:
 * $.http.fetch(<url>) failed: <reason>` (or `aborted:`) in a session, `pnyx: $.http.fetch: <reason>` in a test.
 */
function reasonOf(message: string): string {
  const reason =
    /\$\.http\.\w+(?:\(.*?\) (?:failed|aborted))?: (.+)$/s.exec(message)?.[1] ?? message.replace(/^(\w*Error: )+/, '')
  return printable(plainOf(reason))
}

/**
 * Text from the server, fit for the band: no terminal escapes or control characters, one line,
 * at most `PRINTABLE_LENGTH` characters. Whatever a gateway sends is drawn as plain words.
 */
export function printable(text: string): string {
  const flat = text
    .replace(/\x1b\][^\x07\x1b]*(\x07|\x1b\\)?/g, '')
    .replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '')
    .replace(/[\x00-\x1f\x7f-\x9f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  return flat.length > PRINTABLE_LENGTH ? `${flat.slice(0, PRINTABLE_LENGTH - 1)}…` : flat
}

const PRINTABLE_LENGTH = 120

/** Node's network error codes, as a person would say them. */
function plainOf(reason: string): string {
  const notFound = /ENOTFOUND (\S+)/.exec(reason)
  if (notFound) return `${notFound[1]} not found`
  if (reason.includes('ECONNREFUSED')) return 'connection refused'
  if (reason.includes('ETIMEDOUT')) return 'timed out'
  if (reason.includes('ECONNRESET')) return 'connection reset'
  const cut = /no complete answer within (\d+) ?ms/.exec(reason)
  if (cut) return `no answer within ${Number(cut[1]) / 1000} s`
  return reason
}

export function parse(text: string): Record<string, unknown> | null {
  try {
    const value = JSON.parse(text)
    return value && typeof value === 'object' ? value : null
  } catch {
    return null
  }
}

/** PNYX's `message` in an error answer, or the start of the answer. */
export function messageOf(text: string): string {
  return printable(String(parse(text)?.message ?? text))
}
