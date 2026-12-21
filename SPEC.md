# Design: PNYX for Claude Code

What the plugin does and why; install and daily use are in [`README.md`](README.md).
When this file and the code disagree, one of them is a bug: fix it in the same change.
Labels: **read** = known from reading code or types, not run; **tested** = run against
PNYX or Claude Code; **inferred** = reasoned, not checked; **not verified** = nobody
looked. A statement without a label is a decision or what the code does.

## 1. Goal

Anyone with a PNYX account installs the plugin, sets a token, and says which PNYX model
stands for each of Claude's Haiku, Sonnet, Opus and Fable. From then on PNYX sees every
Claude Code model request, says which of those four it recommends, and keeps a trace
with tokens and times. When the recommendation is not the model in use, the plugin
shows it, asks, or switches, as the user prefers. Setup must be the easiest part, and
the plugin never breaks a session because of PNYX. Out of scope: privacy filtering,
trimming the conversation itself, sending Claude's answer text, a separate sidecar
process or proxy, and running PNYX models.

## 2. Decisions

- **A Claude Code plugin with one TypeScript hooks module** (`plugin/hooks/register.tsx`).
  Claude Code still calls Anthropic itself, with the user's own login, so PNYX never
  sees the Claude credentials. A proxy would have to carry them.
- **PNYX is called through its relay in sidecar mode.** The plugin declares the mapped
  models as local suppliers; PNYX picks one, records a trace, and runs no model.
- **Only the token is a plugin setting** (`pnyx_token`, sensitive, optional). A
  `required` setting with no value fails the plugin's load (**read**), and the plugin
  must load to say the token is missing. The URL, the mode and the model map live in
  the plugin's store (`$.store`), shared by every session on the machine, and are set
  with `/pnyx setup` and `/pnyx mode`. So Desktop's Settings asks for the token alone.
- **The token is never typed into the plugin.** A pane's input has no masked mode, the
  store is a plain JSON file, and a slash command's argument shows in the transcript
  (**read**; **tested** for the argument). `/plugin configure` and Desktop's Settings
  keep it masked.
- **One PNYX request per model request**, subagents included. One function,
  `buildPayload` in `trace.ts`, decides what PNYX receives.
- **Every session sends, without asking.** `/pnyx off` stops the current session.
- **A decision holds for the whole prompt.** Claude's prompt cache is kept per model:
  the first request on another model writes the whole conversation again (**tested**).
  Deciding per tool step would pay that again and again, and ask once per step.
- **PNYX trouble never blocks the user.** No balance, a refused token, a dead URL or a
  slow answer: the request goes to Claude unchanged, and the band says why.
- **Requests to PNYX use `$.http.stream`, never `$.http.fetch`.** Outside the terminal
  a pending `fetch` holds the user's next prompt until it ends (**tested**).
- **Requests to PNYX use `redirect: "manual"`**, so the token never follows a redirect:
  `/insights/models/` with a trailing slash redirects to plain HTTP (**tested**). Each
  request times out after 10 s, but a relay after 30 s: it runs on past the 20 s wait, so
  an answer that comes later is still traced and counted as late, not failed. With 10 s
  the cut capped the 20 s wait: a relay of 10 to 20 s failed and its answer was lost (rc.3,
  seen in a session; the fix **tested** in a session against a stub that never answers: the
  request went on at 20 s, `/pnyx` counted 1 late, 0 failed).
- **Rows are priced at their Claude model.** PNYX scores candidates partly by cost. A
  row runs on Claude, not on its mapped PNYX model, so the plugin sends each row's
  Claude list price (3.4). Claude Code gives a plugin no price table, so the prices are
  kept by hand in `plugin/hooks/prices.ts`.

## 3. Behaviour

### 3.1 Session start check

On `session.start`, and on `session.load` (a `/clear` starts a new session with fresh
state and fires no `session.start`, **read**), the plugin registers `/pnyx` and checks
PNYX in the background. The session never waits for it.

The check reads the stored URL, mode and map, then calls
`GET {url}/insights/models?service=text-generation` with the token. That one answer
tests the token and carries the balance in `Pnyx-Budget-Total-Usd`.

| Result | Band | Relays |
|---|---|---|
| no token | red "API key required", with `/plugin configure pnyx`; no request | off |
| 200, no map | yellow "No model map, see /pnyx setup", and the first-map dialog (3.2) | off |
| 200, map saved | green "Connected", the mode, the session's model, the balance | on |
| 401 | red, PNYX's reason ("Invalid token", "Token expired"…), portal link | off |
| 402 | red "No balance (reason)", portal link | off |
| 403 | red "This routing profile cannot read insights" | off |
| 429 | yellow "Rate limited (retry in …)", with `/pnyx` | off until PNYX's `Retry-After`, at most 15 min |
| 3xx, other status, timeout, no network | yellow "Unreachable (reason)" | on, saved map |

Every 60 s, unless the session is off, the plugin calls `GET {url}/healthz`, which
carries no token. A non-200 health answer shows "Unreachable"; the next 200 clears it,
and reads the models again if the start check could not. Health is what says PNYX is
reachable: while it is unreachable nothing is relayed, so a prompt does not wait for PNYX
and PNYX cannot write (and charge) a profile model's answer that would go unused; the band
says "Not sent: PNYX unreachable" and those prompts leave no trace (decision, 2026-12-21;
unit-tested, and **tested** in a session against a stub whose `/healthz` answered 503: the
prompt was answered at once and no relay went out).
The models are not read again on a timer: every call with the token, relays, trace
updates and insights alike, counts against one rate limit for the token (**read**), and a
read every minute from each open session spends much of a small plan's limit. The
balance is refreshed from each relay's `Pnyx-Budget-Total-Usd`.

A 429 from a relay, a usage update or the models read pauses every call with the token
until its `Retry-After` (a minute without one), but never longer than 15 minutes: a daily
limit can ask for hours, and a plan paid for meanwhile lifts it. Meanwhile requests go to Claude
unchanged, except that a prompt PNYX already answered keeps the model it chose, and none
is counted as failed; the band says "Rate limited (retry in …)" and points to `/pnyx`,
which asks PNYX again at once. A models read that answers 200 (`/pnyx`, `/pnyx setup`)
ends the pause early; when it ends on its own, the plugin
checks PNYX again only if the start check was the one refused.

The band above the prompt shows status, mode, session model and balance, then what
PNYX decided for the last request, its latency (green to 1 s, yellow to 3 s, red
beyond) and how long ago, redrawn every 5 s. Green is all well, yellow needs the user,
red is a refusal. Toasts only for what changed behind the user's back: a switch in
`switch` mode (⇄) and PNYX stopping (▲).

### 3.2 The model map

PNYX has no Haiku, Sonnet, Opus or Fable. It needs to know which of **its** models
stands for each, and it answers with one of those names.

- Four rows, least capable first: Haiku, Sonnet, Opus, Fable.
- Candidates (`candidatesOf` in `map.ts`): every model whose `supplier_string` starts
  with `external_`, live or frozen, with a context length. Pocket nodes cannot be
  declared in the header (**read**), PNYX's own router is left out by name, and the
  header needs a context length.
- No model in two rows: PNYX's one name must map back to one row. The pane hides in
  each row the models chosen in the others, and will not save a model in two rows.
- Each row is saved as `{ model_name, supplier_string, max_model_len }`, never changed
  without the user.

**First start.** With a token and no map, `proposeMap` builds one. A model whose name
matches a row (the family word, not the version) takes that row. The other rows fill
from Fable down with the best model left by leaderboard `average`
(`GET {url}/insights/leaderboard`, called only to propose a map), never below a row
under it. With
fewer candidates than rows the lower rows stay empty; if the leaderboard fails, only
the rows matched by name are filled. A dialog offers [Use it] [Edit] [Not now]. "Not
now", a dismissed dialog or no one to answer saves nothing, and the next session asks
again. `/pnyx setup defaults` forgets the stored URL and mode, checks PNYX, and saves
the map PNYX proposes, with no dialog even when there is no map yet, so an agent can
finish setup with `claude -p "/pnyx setup defaults"` (unit-tested; run headless against
PNYX with a refused token only); it never touches the token. The token can be set
without a dialog too: `claude plugin configure pnyx@pnyx --values-stdin` reads it as JSON
from stdin, and `--json` says whether it is set without printing it (**tested**).

**Later starts.** A mapped model gone from PNYX, or one model in two rows (an older
map), shows a yellow notice with [Update] [Keep as is]. "Keep as is" silences that
change; if it clears and comes back, it shows again. A frozen model is no change: the
user may have chosen it on purpose.

Only mapped rows are declared, and a model gone from PNYX is left out while PNYX lists
models. Requests are relayed while at least one row is declared, whichever Claude
model the session uses.

### 3.3 Which sessions send

Every session with a token and a map sends; the plugin asks nothing.

- `/pnyx off` stops the current session: no conversation is relayed, the minute check
  pauses, and the model is never changed. Commands the user runs (`/pnyx balance`,
  `/pnyx setup`) still call PNYX. `/pnyx` and the band say it is off.
- `/pnyx on` sends again. A new session sends; so does the session after a `/clear`
  (**inferred** from its fresh state). What was already sent stays in PNYX.
- `/pnyx off project` keeps a project off for this and every later session, kept in the
  store: the project is the root of the session's git repository, or the directory it
  runs in outside one. A session whose project is kept off starts off, at start and
  after a `/clear`, and the band says "Off for this project · /pnyx on project".
  `/pnyx on` sends from this session only; `/pnyx on project` takes the project off the
  list. The models read at start still goes out: it carries no conversation
  (**inferred** from `checkSetup`, which does not look at `off`). A session that starts
  off is not offered a first model map (unit-tested).
- A Desktop session with no folder runs in a new directory under `scratch-workspaces`
  each time (**tested** 2026-12-19), so it has no project to keep off: `/pnyx off
  project` says so and keeps nothing. The list is per installation: WSL and Windows
  sessions keep their own.

### 3.4 One PNYX request per model request

On each `turn.step`, before Claude's own request goes out:
`POST {url}/relay/text-generation/v1/messages`.

| Header / field | Value |
|---|---|
| `Authorization` | `Bearer <token>` |
| `Pnyx-Sidecar-Request` | `true` |
| `Pnyx-Local-Suppliers` | per declared row `<name>;<max_model_len>;<input>;<output>;<cache read>`, comma-separated |
| `x-claude-code-session-id` | the Claude Code session id |
| `User-Agent` | `pnyx-claude-mod/<version> claude-code/<version>`, on every request to PNYX |
| body | `{ "model": "PNYX/router", "messages": [...] }` |

The plugin's version comes from its `plugin.json`; Claude Code's from `$.session.version()`.
The router treats `User-Agent` as attribution data (**read** in the router's notes);
whether a trace stores it was not checked. `/pnyx` and the band show the plugin's version.

`<name>` is `supplier_string` without `external_`. Prices are USD per million tokens of
the Claude model the row stands for (`ROW_MODELS`, `PRICES`), picked by context length:
the input of the main session's last answer (`$.session.usage()`). A subagent's request
goes at the main session's length; a fresh session at the first range.

No `Pnyx-Supplier-Allow` is sent (decision, 2026-12-19). The router lets that header
win over the profile's lists and drops every model of the profile it does not name
(**read** in the router: `requestWhiteAndBlacklist`, `UpdateExternalAvailableSuppliers`).
Without it PNYX picks among the declared models and the profile's own, and a model of
the profile can answer the request itself (3.5).

**What is sent.** The whole conversation as Claude Code gives it to a plugin
(`$.session.messages({ as: 'api' })`): prompts, Claude's answers, tool calls and
results, file contents Claude read. Claude Code gives a plugin neither the system
prompt nor the tool list, so PNYX gets neither (**read**). `buildPayload` cuts out
Claude Code's own blocks: `<system-reminder>`, and the record of a local command such
as `/clear` (`<local-command-caveat>`, `<command-name>`, `<command-message>`,
`<command-args>`, `<local-command-stdout>`, `<local-command-stderr>`). A text block or
message left empty is dropped. Reason: the reminders can be nearly all of a short
prompt's text (**tested**), so PNYX would classify them instead of the question.

Every string left, tool inputs and results included, then has its secrets replaced by
`[redacted]` (`redact.ts`), except base64 data such as an image's: keys and tokens with a known shape (Anthropic, OpenAI,
GitHub, AWS, Slack, Google), JWTs, private key blocks, an `Authorization` header's
credentials, `Bearer` tokens, a value given to a name such as `PASSWORD`, `TOKEN` or
`API_KEY` (bare, quoted, or under a JSON key), and the
PNYX token itself (unit-tested). A secret with
no such shape is not caught. Whether redacting changes PNYX's recommendation was not
measured.

The whole conversation goes, not only the last prompt (decision, 2026-12-19). PNYX
recommends the strongest model any part of what it receives needs (**tested**), so a
long, hard conversation keeps a strong model even for a trivial new question. Sending
the last prompt alone lets the model fall on a topic change, but also on a short
follow-up such as "go ahead" that continues the hard task (**tested**); no window in
between gets both right. This is for PNYX to weigh (8).

A body over 4 MiB, PNYX's default limit (**read**), is not sent and is counted.

**The answer.** A recommendation is 200 with `Pnyx-Local-Request: true` and the trace id
in `Pnyx-Trace-Router`. The recommendation is only in the body, as `relay_data.model_tag`
(**tested**), so the plugin reads the whole body and matches the tag to a row by name.
Each relay is charged the routing profile's routing price (**tested**).

A 200 without `Pnyx-Local-Request: true` is a model of the profile's answer, in the
Messages API's shape, with what PNYX charged in `Pnyx-Cost-Usd` (**tested**, with no
local model declared). Its content can start with a `thinking` block, which is dropped,
and its `model` is `pocket_network`, not the profile model's name, so the band shows that
(**tested**). On the first request of a prompt in the main
conversation, answered in time, its text is the request's answer: Claude is not called,
the band says "Answered on PNYX by <model>". Only the text is kept: the request carried
no tools, so the remote model cannot call one. Anywhere else (a later step, a subagent, a
late answer) it is paid and not used. Every remote answer of the main conversation, used
or not, adds its charge to the session's spend as "Remote" (unit-tested); a subagent's,
like its Claude requests, is not counted. No usage report follows it; that PNYX records a remote answer's usage itself
is what the OpenCode mod relies on, not checked here.

### 3.5 Which answers stop relays and which are counted

| Relay answer | What the plugin does |
|---|---|
| 200, `Pnyx-Local-Request: true`, trace id | use the recommendation; report usage later |
| 200 without `Pnyx-Local-Request: true` | a model of the profile answered: use its text (3.4); no text counts as failed |
| 401, 402 | stop; `/pnyx` clears it once PNYX answers OK again |
| 403, or a message with "Service not configured" | stop until a new session |
| 200 without a trace id, any other status, timeout, no network | count as failed; the next request tries again |
| Esc pressed during the relay | "Cancelled with the prompt", not a failure |

A stop shows "Stopped for this session (reason)" in red, with a toast and the portal
link. Some stops last until a new session because no check the plugin can make shows
them fixed. The plugin never retries a relay.

PNYX silently drops a declared model it cannot route, or a frozen one when the profile
does not allow frozen models, and answers 503 only when none is left (**read**).

### 3.6 What each mode does with a recommendation

The mode is `observe`, `ask` (the default) or `switch`, kept in the store.

| PNYX recommends | `observe` | `ask` | `switch` |
|---|---|---|---|
| the row in use | "Confirms Opus" | same | same |
| another row | shown only | the user is asked; the answer decides | the request goes out on it, with a toast |
| a model not in the map, or nothing | shown; unchanged | same | same |

A switch rewrites the request (`next({ ...e, model })`); the session's model setting
does not change, unless the user picks it for the session (below). A subagent's requests are relayed and traced, and a subagent's own
answer never decides. Each run of a subagent is a turn of its own, with its own turn id
(**read** in Claude Code's types, not seen in a live session): its requests never wait for
PNYX and leave the prompt's decision alone, so the prompt is not asked or switched again
when the subagent returns (unit-tested).

**Waiting.** The first model request of a prompt waits for PNYX up to 20 s, long enough
for a model of the profile to write a whole answer (decision, 2026-12-19; it was 6 s
while PNYX only recommended). An answer in
time that maps to a row decides the prompt: its later requests (one per tool step) keep
that decision, do not wait, and are relayed in the background. With no answer in 20 s the
request goes on unchanged and is counted as late; a late answer is shown and decides
nothing. A relay cut at its 30 s timeout keeps the band's late line and only keeps its
error (unit-tested). A late or failed answer, or a tag not in the map, still settles the prompt on
its current model, so no later request of that prompt waits (unit-tested).

**Asking.** One question per prompt, in the band: "Recommends Haiku · switch from
Opus?" with [Switch to Haiku] [Haiku for the session] [Keep Opus] and the seconds left.
The request waits for the answer. Left unanswered for 30 s, the question closes, the
current model is kept and the band says "ignored". A session that draws nowhere
(`claude -p`) is not asked and keeps the model. Nor is a terminal whose band is
collapsed when the answer comes ("band hidden"): the question could not be seen there.
Collapsing the band while a question is open leaves it counting down (**tested**). The question is in the band because
Claude Code's own question dialog cannot be closed by a plugin: in Desktop it stayed on
screen after the plugin gave up (**tested** 2026-12-18).

"For the session" sends this prompt on the recommended model and, when its turn ends,
runs `/model` with it. In Desktop that changes this session only: the band shows the
new model at once, Desktop's own model picker only from the next prompt, and the next
prompt goes on the new model (**tested** 2026-12-18). A terminal session does not offer
it, whichever surface shows the band: there `/model haiku` answered "Set model to Haiku
5.5 and saved as your default for new sessions" and wrote `"model": "haiku"` to the
user's `settings.json` (**tested** 2026-12-18), where Desktop answered "for this session
only" and wrote nothing. A prompt that ends with its question open, cancelled
included, keeps its model; a reload of the mod closes an open question (unit-tested).
`/model` is run after the turn because inside it would wait on the turn the plugin is
holding (**tested**).

### 3.7 Refusals: 401 and 402

A refusal interrupts nobody: no dialog, no question. The band shows PNYX's reason in
plain words with a link to the PNYX portal, `https://app.pnyxai.com`, where the user
signs in. The request goes to Claude unchanged and without waiting, and no relay
follows in that session (the minute check goes on).

PNYX's messages (**read**; the 401 **tested**): 401 `invalid token`, `token disabled`,
`token expired`, `token has no routing profile`, `routing profile not available`; 402
`insufficient budget` (balance at 0 or below) and `no budget available`. The band shows
whatever message PNYX sends. Only a 402 means "no balance": the plugin compares no
numbers.

`/pnyx` asks PNYX again after a refusal, so a fixed token or a topped-up balance takes
effect without a new session. Otherwise `/pnyx` only reads, since a check would reset a
map being edited in the pane.

### 3.8 The balance

The band shows `Pnyx-Budget-Total-Usd` from the models answer with four decimals: one
relay costs about USD 0.0001, which two decimals would hide.

`/pnyx balance` calls `GET {url}/consumption/budget` and prints one line, "PNYX
balance: USD 12.4000 (plan 10.0000, credit 2.4000)", with the portal link. PNYX does not
charge this read (**read**; no answer carried a cost header, **tested**). It changes no
request, model or band. A 401 or 402 prints PNYX's reason and the link; a 429 "try
again in a moment"; anything else "Could not read the PNYX balance (reason)". With no
token, no request is made.

### 3.9 Usage report

When Claude's answer ends, for a relay that gave a trace id:
`POST {url}/traces/{id}/update-usage` with `Pnyx-Sidecar-Request: true`, within one hour
of the relay (**read**). Metrics only, `-1` when not measured, mapped as PNYX maps
Anthropic usage (**read**):

`prompt_tokens` = input + cache read + cache creation, `completion_tokens` = output,
`cached_tokens` = cache read, `cache_creation_tokens` = cache creation, and
`time_to_first_token_ms` and `total_generation_time_ms` from the start of the step.
`status_code: 200` is sent only when the answer carried usage: without it the plugin
cannot tell a failure from the user pressing Esc.

### 3.10 What the session spent

The band and `/pnyx` show "Spent: $0.12 · Haiku 7 · Opus 3": what the session's main
requests (not subagents) cost at list price, and how many ran on each model. Every main
request counts, also those PNYX is not asked about (no map, rate limited). Each is priced
with the tokens Claude reported, at the model that answered (`usage.model`) in the table
in `prices.ts`: cache writes at 1.25 times input, the one-hour part
(`ephemeral_1h_input_tokens`) at 2 times. A dated id (`claude-haiku-4-5-20251001`) is
priced as its model (unit-tested; which ids Claude Code reports for older models was not
checked). A model missing from the table is priced as the
newest of its row; one of no row is not counted. The band hides the figure while PNYX is
off or refuses (stopped, bad token, no balance) (unit-tested).

Only what ran is shown, not what staying on another model would have cost. That cannot
be measured: another model writes a different number of tokens, and a switch makes the
new model write the cache that the old one would have read. An estimate built on the same
tokens showed $0.44 saved for "1+1" (**tested** 2026-12-19), almost all of it that cache
write. A subscription does not pay per token; the figure is list price.

## 4. PNYX endpoints

All through `send()` in `http.ts`: `$.http.stream`, `redirect: "manual"`, 10 s timeout (30 s for a relay),
`Authorization: Bearer <token>` when there is one.

| Call | Token | When |
|---|---|---|
| `GET /insights/models?service=text-generation` | yes | session start and load, a URL saved in `/pnyx setup`, `/pnyx` after a refusal, `/pnyx setup defaults` |
| `GET /insights/leaderboard` | yes | first start without a map, `/pnyx setup defaults` |
| `GET /healthz` | no | every 60 s |
| `POST /relay/text-generation/v1/messages` | yes | each model request |
| `POST /traces/{id}/update-usage` | yes | after each relayed request ends |
| `GET /consumption/budget` | yes | `/pnyx balance` |

## 5. The URL, the token and text from PNYX

- The URL defaults to `https://gateway.pnyxai.com`. The token goes wherever it points,
  so `/pnyx setup` saves only an `https://` URL, or `http://` for `localhost`,
  `127.0.0.1` and `[::1]`, and refuses a URL with a user name (`user@host`).
- The token is never shown: `/pnyx` and the pane say Set, Missing or Rejected. Error
  messages have it replaced with `[token]`.
- Text from PNYX (error messages, the recommended model name, network errors) is drawn
  as plain words: terminal escapes and control characters removed, whitespace collapsed
  to one line, cut to 120 characters with an ellipsis (`printable` in `http.ts`).

## 6. Testing

- `claude plugin validate plugin` checks the manifest.
- `claude plugin test plugin` runs the unit tests in `plugin/hooks/*.test.ts`. HTTP is
  answered by the test, with PNYX answers trimmed into `fixtures.ts`. UI is tested on
  both the `terminal` and `desktop` surfaces. Tests use a fake token, and some check that
  it never reaches `/pnyx`, a toast or a log.
- CI (`.github/workflows/check.yml`) runs `validate --strict` and `test` on every push
  to `main` and every pull request, with Claude Code pinned to the version last tested.
  Both run with no login, and `test` exits 1 when a test fails (**tested** on a clean
  copy). The type check (`tsc -p plugin`) is not in CI: its types are written only when
  Claude Code loads the plugin, so a clean checkout has none.
- Releases (`.github/workflows/release.yml`): a tag `vX.Y.Z` on `main` whose version
  matches `plugin.json` and has a changelog section runs the same checks, publishes the
  GitHub release and moves `stable` and `next` forward. A candidate, `vX.Y.Z-rc.N` with
  the `## X.Y.Z` notes, is a pre-release and moves only `next`. Users add the marketplace
  at `#stable` (testers at `#next`), so a commit on `main` reaches nobody until it is
  released. Claude Code gives an installed
  copy a new version only when `version` changes, and does not update third-party
  marketplaces by itself unless the user turns it on (**read** in Claude Code's plugin
  docs). That a marketplace added at a branch follows the branch on update is
  **inferred**: the docs say a ref pins a branch or tag, not how an update moves it.
- By hand: `claude --plugin-dir ./plugin` in a terminal, and a Desktop session. Real
  PNYX needs a token, and each relay costs the routing price.

## 7. Known limits

- **Traces name the mapped PNYX model**, not the Claude model that ran (**read**).
- **The title request is not seen.** In the terminal Claude Code makes one more request
  per prompt, for the session title. It skips `turn.step`, so it is neither traced nor
  moved (**tested**).
- **`claude -p` ends without waiting**, so its last trace may get no metrics
  (**tested**). `$.session.waitUntil` would fix it by delaying the run; it is not used.
- **Large conversations.** The relay answer repeats the whole request, and Claude Code
  refuses an answer over 4 MiB (**read**): a request near that size may lose its
  recommendation and metrics. One ending more than an hour after its relay loses its
  metrics.

## 8. Open questions

- **Which model ran.** Traces name the mapped PNYX model (7). Claude's cache is warm
  for the model that ran, which after `observe`, "Keep" or a late answer is not the one
  PNYX recommended. Could `update-usage` take the Claude model that actually ran, so
  PNYX can weigh the cache of the right row?
- **The last turn against the history.** Could PNYX weigh the current turn above the
  history, so that a new topic can lower the model while a follow-up keeps it?
- **The question can be missed.** A survey that holds the band hides the question, and
  Desktop does not mark the session as waiting for input: the 30 s then look like a slow
  answer.
- **How long a plugin may hold a request.** Claude Code's types state no limit
  (**read**). One run that held a request 120 s saw it reach Claude after about 40 s,
  unexplained (**tested** once).
- **The cost of a switch.** The question does not show what the change of model costs.
- **Prices kept by hand.** `prices.ts` holds Anthropic's list prices as of 2026-11-03.
  Haiku's cache read is **assumed** at a tenth of input; how the higher Haiku range over
  100K tokens applies was not checked. The table, and the README's, must be updated by
  hand. `prices.test.ts` checks only that each model's ranges start at 0 with no gap.

## 9. Risks

- **Privacy.** With a token, every session sends its whole conversation, file contents
  included, and PNYX stores it with the trace. Secrets with a known shape are redacted
  first; others are not. The README says so before install and names `/pnyx off`.
- **Answers from the profile's models.** With models of its own in the profile, PNYX can
  hand the conversation to another provider's model and charge for its answer; the
  README says so before install. That model gets no tools, so a prompt that needed one
  (edit a file, run a command) ends with text and nothing done. The band names the model
  as PNYX does, `pocket_network`, not which one answered (**tested**).
- **Latency.** The first request of each prompt waits up to 20 s. Relays with tiny bodies took about 0.6 s and real prompts 1 to 2.6 s
  (**tested**); long conversations were not timed.
- **Cost of a switch.** A one-request switch pays a cache write on the other model.
  Going down to Haiku cost about what staying did (**tested**); a pricier model can cost
  many times more (computed from list prices). PNYX does not know what Claude cached.
- **The ranking moves.** Few PNYX models are live and scores change; a saved map is
  never re-ranked by itself.
- **Background sessions.** Desktop may start a session when its new-session screen
  opens, which could cost one models read and show the first-map dialog unseen
  (**not verified**).
- **Host control.** Anthropic can switch plugins off; an organization can refuse
  them (**read**).
- **Sessions in PNYX.** A subagent sends another conversation under the same session id,
  so its traces could land under another session (**not verified**).
