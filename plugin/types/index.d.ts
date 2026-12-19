export type Model = {
  model_name: string
  supplier_string: string
  max_model_len: number | null
  live: boolean
}

export type Family = 'haiku' | 'sonnet' | 'opus' | 'fable'

/** What the mod does when PNYX recommends another Claude model. */
export type Behavior = 'observe' | 'ask' | 'switch'

export type MappedModel = Pick<Model, 'model_name' | 'supplier_string'> & { max_model_len: number }

/** `null`: the user chose no trace for that family. */
export type ModelMap = Record<Family, MappedModel | null>

export type Change = {
  model_name: string
  supplier_string: string
  kind: 'gone' | 'repeated'
}

/** `reason` is PNYX's own message for a 401 or a 402. */
export type Failure =
  | { kind: 'invalid-token'; reason: string }
  | { kind: 'no-balance'; reason: string }
  | { kind: 'forbidden' }
  | { kind: 'unreachable'; reason: string }
  /** PNYX's limit for the token is used up; `ms` is how long it asked to wait. */
  | { kind: 'rate-limited'; ms: number }

export type Check = { kind: 'checking' | 'no-token' | 'ok' } | Failure

export type Session = {
  check: Check
  models: Model[]
  /** What `$.store` holds. */
  saved: ModelMap | null
  /** What `/pnyx setup` shows until it is saved. */
  draft: ModelMap
  /** Changes the user has not answered yet. */
  changes: Change[]
  /** `Pnyx-Budget-Total-Usd` of the models read, as PNYX sent it. */
  balance: string | null
  /** Why the last `/healthz` failed; null while it answers. */
  down: string | null
  /** `/pnyx off` for this session, or `/pnyx off project` for the project it runs in. */
  off: 'session' | 'project' | null
  /** What this session's main requests cost at list price, and how many ran on each row or on PNYX (`remote`). */
  spend: { cost: number; requests: Partial<Record<Family | 'remote', number>> }
  /** Why PNYX refused every relay of this session, if it did. */
  stopped: string | null
  /** The stop is one that `/pnyx status` cannot see fixed: a charge, or the profile. */
  isStopFinal: boolean
  /** Until when PNYX asked not to be called (a 429); nothing goes to it before then. */
  limitedUntil: number | null
  relays: Relays
  /** What happened to the last request that went to PNYX, and how long PNYX took. */
  lastRequest: Outcome | null
  /** The clock as the band last read it, so "… ago" moves on. */
  now: number
  /** Why the URL typed in the setup pane was not saved. */
  urlError: string | null
  /** What `$.store` holds, or the default. */
  behavior: Behavior
  /** The model a prompt goes on with once decided; null keeps the one in use. */
  decided: { turnId: string; model: Family | null } | null
  /**
   * The band's open question: whether a prompt moves to `pick`, until when it waits, and
   * whether it offers the rest of the session.
   */
  asking: { turnId: string; pick: Family; from: string; until: number; offersSession: boolean } | null
}

/** One request's outcome as the band shows it; `seconds` is PNYX's latency, when it answered, and `at` when it was shown. */
export type Outcome = { text: string; seconds: string | null; at: number }

export type Relays = { recommended: number; late: number; failed: number; lastError: string | null }

declare module 'claude-code' {
  interface PluginState {
    pnyx: { session: Shaped<Session> }
  }
}
