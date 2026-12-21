<p align="center">
  <img src="assets/icon.svg" width="96" height="96" alt="PNYX">
</p>

<h1 align="center">PNYX for Claude Code</h1>

<p align="center">
  <a href="https://github.com/pnyxai/pnyx-claude-mod/actions/workflows/check.yml"><img src="https://github.com/pnyxai/pnyx-claude-mod/actions/workflows/check.yml/badge.svg?branch=main" alt="check"></a>
  <a href="https://github.com/pnyxai/pnyx-claude-mod/releases"><img src="https://img.shields.io/github/v/release/pnyxai/pnyx-claude-mod?include_prereleases&sort=semver" alt="release"></a>
  <a href="LICENSE"><img src="https://img.shields.io/github/license/pnyxai/pnyx-claude-mod" alt="license"></a>
</p>

<p align="center">
  A Claude Code mod that asks PNYX which model fits each request, and keeps a trace of
  every one in your PNYX account.
</p>

---

## Quick start

1. Get a token for your routing profile at [app.pnyxai.com](https://app.pnyxai.com), and
   read [Before you install](#before-you-install): every session sends its conversation
   to PNYX.
2. In a terminal:
   ```bash
   claude plugin marketplace add pnyxai/pnyx-claude-mod#next
   ```
   ```bash
   claude plugin install pnyx@pnyx
   ```
3. Set the token: `/plugin configure pnyx` in a terminal session, or in Desktop
   Settings → Plugins → Pnyx → Settings.
4. Open a new session and accept the models PNYX proposes ("Use it"), or run
   `/pnyx setup defaults`.
5. The band above the prompt says `Status: Connected`. That is all.

**Every day:** work as usual; the band shows what PNYX recommended for the last request.
`/pnyx mode observe|ask|switch` sets whether the mod only shows it, asks you (the
default) or switches. `/pnyx off` stops sending for this session, `/pnyx off project` for
this repository. `/pnyx` says what is missing when something is.

Setting it up for someone else, or through an agent? See
[Set up with an agent](#set-up-with-an-agent).

## Before you install

- **Every session sends its conversation to PNYX.** Once a token is set, for each
  request to the model, in every project and every session, subagents included, the mod
  sends PNYX the whole conversation so far: your prompts, Claude's answers, the contents
  of files Claude read and the output of commands it ran. Claude Code's own system
  reminders and the records of local commands such as `/clear` are left out. PNYX stores
  it with the trace, together with the session's id.
- **A model of your routing profile may answer instead of Claude.** If your profile has
  models of its own, PNYX can send the conversation to one of them, from another
  provider, and charge you for its answer. See
  [Answers from your profile's models](#answers-from-your-profiles-models).
- **Secrets with a known shape are replaced by `[redacted]` before it leaves.** Provider
  keys and tokens (Anthropic, OpenAI, GitHub, AWS, Slack, Google), JWTs, private key
  blocks, `Authorization` headers and `Bearer` tokens, values given to names such as
  `PASSWORD`, `TOKEN` or `API_KEY` (quoted or in JSON too), and your PNYX token. A secret with no such shape still goes out: the filter is a safety net, not a
  guarantee.
- **It goes to the URL you set.** The default is `https://gateway.pnyxai.com`. The mod
  takes only an `https://` address (or `http://` on localhost), since your token goes
  with every request.
- **`/pnyx off` stops it for the current session only.** A new session sends again.
  `/pnyx off project` stops it for the repository you are in (or the folder, outside a
  repository), in this and every later session. To stop it everywhere, disable or
  uninstall the plugin.
- **Traces show the PNYX model, not the Claude one.** The request runs on Claude, but the
  trace names the PNYX model mapped to that Claude model, until PNYX can store the real
  one.

## What it does

You map each Claude model (Haiku, Sonnet, Opus, Fable) to one PNYX model. Then, for every
request to the model:

1. The mod declares your mapped models to PNYX and sends the conversation.
2. PNYX answers which one it recommends, and records a trace. Or, if your routing
   profile has models of its own, one of them may answer the request itself.
3. The mod shows the recommendation and lets the request go on to Claude; a profile
   model's answer is shown as the answer instead, and Claude is not called. Only the
   first request of a prompt waits for PNYX, at most 20 seconds; the tool steps that
   follow go on at once and are traced in the background.
4. When Claude answers, the mod completes the trace with tokens and times.

What happens when PNYX recommends another Claude model depends on your behavior, set
with `/pnyx mode` or in `/pnyx setup`:

| Behavior | What happens |
|---|---|
| `observe` | The recommendation is shown; the model never changes |
| `ask` (default) | The band asks once per prompt: switch this prompt, or keep yours; in Desktop also switch for the rest of the session. Left unanswered for 30 seconds, it closes and keeps yours |
| `switch` | The prompt goes on with the recommended model, without asking |

A decision holds for the whole prompt, so a prompt that runs many tools changes model at
most once. Each change of model costs a fresh prompt cache on the new model.

## Install

You need Claude Code, a PNYX account with a balance, and a token for your routing
profile. Your account is at [app.pnyxai.com](https://app.pnyxai.com).

```bash
claude plugin marketplace add pnyxai/pnyx-claude-mod#stable
```
Until 0.1.0 is final there is only a release candidate, on `next`: add
`pnyxai/pnyx-claude-mod#next` instead. Later, `#next` is also where candidates come
before they are final.
```bash
claude plugin install pnyx@pnyx
```

Then set your token:

- **Terminal:** `/plugin configure pnyx`, and paste the token in the masked field.
- **Desktop, Local sessions:** after installing, restart the app, then Settings → Plugins → Pnyx → Settings asks the token.

A session that is already open takes the token only if you set it there. Set it in another
window or in a terminal, and an open session takes it after `/clear` or in a new session.

The PNYX URL defaults to `https://gateway.pnyxai.com`; change it in `/pnyx setup`.

On first start, the mod proposes a map from PNYX's model ranking. Accept it, or edit it
any time with `/pnyx setup`.

### Desktop with WSL or another computer

Desktop runs each session where its environment says, and the session uses the Claude
Code setup of that place:

| Session in Desktop | Plugin, token, map and mode come from |
| --- | --- |
| Local | Windows (or macOS): the app's Settings |
| WSL | the WSL distribution's `~/.claude` |
| SSH or another computer | that computer's `~/.claude` |

So set PNYX up once in each place you run sessions. For WSL (the same for SSH):

1. In a WSL terminal, install the plugin as above (`claude plugin marketplace add` and
   `claude plugin install`).
2. Run `claude`, then `/plugin configure pnyx`, and paste the token. Desktop's
   Settings cannot do this for WSL, and `/plugin` is not available inside a Desktop
   session on WSL.
3. Open a new Desktop session on WSL (one already open takes the token after `/clear`).
   The band should say "Status: Connected"; accept the proposed map there too, since
   each place keeps its own.

### Set up with an agent

Tell your agent: *"Set up the PNYX plugin for Claude Code following
https://github.com/pnyxai/pnyx-claude-mod#set-up-with-an-agent"*. Every step runs in a
shell, with no dialog:

1. Install:
   ```bash
   claude plugin marketplace add pnyxai/pnyx-claude-mod#next && claude plugin install pnyx@pnyx
   ```
2. Set the token without it passing through the chat. The user puts it in `PNYX_TOKEN` in
   their own shell, or runs `/plugin configure pnyx` themselves:
   ```bash
   printf '{"pnyx_token":"%s"}' "$PNYX_TOKEN" | claude plugin configure pnyx@pnyx --values-stdin
   ```
   `claude plugin configure pnyx@pnyx --json` lists `pnyx_token` under `configured` once it
   is set; it never prints the token.
3. Choose the models PNYX proposes, with the default URL and mode:
   ```bash
   claude -p "/pnyx setup defaults"
   ```
   It ends with "the models PNYX proposes" when the map is saved; otherwise it says why.
4. Check the token works: `claude -p "/pnyx balance"` prints `PNYX balance: USD …`, and
   `claude -p "/pnyx models"` the map.
5. Tell the user to open a new session; one already open takes the token after `/clear`.

Do this in each place sessions run: Windows or macOS, each WSL distribution, each SSH
host (see [Desktop with WSL or another computer](#desktop-with-wsl-or-another-computer)).

## Features

### The band

Above the prompt, one band says how PNYX is doing:

```
 PNYX  v0.1.0  Status: Connected  Mode: Ask  Model: Opus     Spent: $0.12 · Haiku 7 · Opus 3 · Balance: $24.9600
  ↳ Switched Opus → Haiku · 1.2 s · 15 s ago
```

- **Version:** the plugin's version, also on the first line of `/pnyx`.
- **Status:** green when all is well, yellow when something needs you, red when PNYX
  refused the token. When something is missing, the band names the command that fixes it.
- **Mode and Model:** your behavior (Observe blue, Ask amber, Switch fuchsia) and the
  session's model (Haiku green, Sonnet blue, Opus orange, Fable pink).
- **Spent:** what this session's requests cost at Claude's list prices, and how many ran
  on each model; `Remote` counts answers from your profile's models, at what PNYX charged.
- **Balance:** your PNYX balance, updated with each request.
- **Second line:** what PNYX decided for the last request, how long it took (green up to
  1 s, yellow up to 3 s, red beyond) and how long ago.

A notice pops up only for what changed behind your back: a switch made by `switch`, or
PNYX stopping for the session.

### Ask before switching

In `ask` mode, when PNYX recommends another model, the band asks once per prompt, with a
30-second countdown:

```
  ↳ Recommends Haiku · switch from Opus?  [Switch to Haiku] [Haiku for the session] [Keep Opus] · 24 s
```

- **Switch:** this prompt runs on the recommended model.
- **For the session** (Desktop only): this prompt, and from your next message the whole
  session, runs on it. The mod runs `/model` when the prompt ends; in Desktop that changes
  this session only. The terminal does not offer it, because there `/model` also saves
  your default for new sessions (it writes `"model"` to `~/.claude/settings.json`).
- **Keep**, or no answer within 30 seconds: the prompt keeps your model. Esc cancels the
  prompt, as always, and closes the question.

With the band collapsed in the terminal, the mod does not ask and keeps your model.

### What the session spent

`Spent: $0.12 · Haiku 7 · Opus 3` is measured, not estimated: the tokens Claude reported
for each request, priced at the list price of the model that answered (see
[Prices](#prices-pnyx-sees)), and how many requests ran on each model. Subagents are not
counted. On a subscription it is what the requests are worth at list price, not what you
pay. The mod does not show what staying on another model would have cost: another model
writes a different number of tokens, so that cannot be measured.

A request a model of your profile answered counts as `Remote`, at what PNYX charged for it,
even when it came too late to be used. That part is PNYX's charge, not a list price, though
the total still reads "(list prices)".

### Answers from your profile's models

If your PNYX routing profile has models of its own, PNYX may let one of them answer a
prompt instead of recommending one of yours. Its answer is shown as the reply, Claude is
not called, and the band says `Answered on PNYX by <model>`, with the model as PNYX names
it (today `pocket_network`, not the profile model's own name). That model gets the
conversation but not Claude Code's tools, so it answers with text only. An answer that
comes after the 20-second wait is not used. To keep every answer on Claude, leave your
profile without models of its own.

### Secrets stay out

Before the conversation leaves, secrets with a known shape are replaced by `[redacted]`:
see [Before you install](#before-you-install). Images are sent as they are.

### Turning it off

- `/pnyx off`: this session sends nothing to PNYX. `/pnyx on` sends again.
- `/pnyx off project`: this repository (or folder, outside one) sends nothing, in this
  and every later session. `/pnyx on project` undoes it. A Desktop session with no folder
  has no project to keep off: use `/pnyx off`.

### When PNYX cannot answer

- **Late:** the first request of a prompt waits at most 20 seconds, then goes on unchanged.
- **Unreachable:** while the minute check of PNYX's health fails, nothing goes to PNYX: the
  band says "Not sent: PNYX unreachable" and requests go to Claude at once, untraced.
- **Rate limited (429):** the band says "Rate limited" and when it will try again, at most
  15 minutes later. Meanwhile requests go to Claude unchanged and no conversation goes to
  PNYX. `/pnyx` tries again at once, for example after you upgrade your plan.
- **Token refused or no balance:** the band says why in PNYX's words ("Token expired",
  "No balance (insufficient budget)") with a link to [app.pnyxai.com](https://app.pnyxai.com).
  Requests go to Claude unchanged, without waiting, and no trace is recorded for the rest
  of the session.

### Commands

| Command | What it does |
|---|---|
| `/pnyx` | The status in the band's words, with what to do for each missing piece. After a refusal it asks PNYX again, so a fixed token or balance takes effect at once |
| `/pnyx setup` | One pane: the PNYX URL, whether the API key is set, the mode, and the map of Claude models to PNYX models |
| `/pnyx setup defaults` | Back to the gateway URL, mode Ask and the models PNYX proposes. The API key stays |
| `/pnyx mode` | Pick the mode; `/pnyx mode observe\|ask\|switch` sets it directly |
| `/pnyx models` | Which PNYX model stands for each Claude model |
| `/pnyx balance` | Your PNYX balance: total, plan and credit, with the portal link |
| `/pnyx off`, `/pnyx on` | Stop or resume sending, for this session |
| `/pnyx off project`, `/pnyx on project` | Stop or resume sending from this repository or folder, in later sessions too |

## Prices PNYX sees

PNYX scores each model partly by cost. The request runs on Claude, not on the PNYX model a
row is mapped to, so the mod sends PNYX the list price of the Claude model each row stands
for. Claude Code gives a mod no price table, so the prices live in
`plugin/hooks/prices.ts`: `PRICES` holds each Claude model's price by context length,
`ROW_MODELS` says which model each row runs, and `priceOf(model, contextTokens)` gives the
price for one request. USD per million tokens:

| Row | Claude model | Context (tokens) | Input | Output | Cache read |
|---|---|---|---|---|---|
| Haiku | `claude-haiku-5-5` | 0 to 100,000 | 0.10 | 0.50 | 0.01 |
| Haiku | `claude-haiku-5-5` | over 100,000 | 0.50 | 2.50 | 0.05 |
| Sonnet | `claude-sonnet-5-5` | any | 2 | 10 | 0.10 |
| Opus | `claude-opus-5-5` | any | 4 | 20 | 0.20 |
| Fable | `claude-fable-5-2` | any | 8 | 40 | 0.20 |

The context length is the input of the session's last answer; a fresh session, before its
first answer, goes at the first range. Source: Anthropic's list prices as of 2026-11-03;
Haiku's cache reads are assumed at a tenth of input. "Spent" uses the same table, with
cache writes at 1.25 times input (2 times for one-hour writes); a session still on an
older model (Opus 4.8, Sonnet 4.6 and others in `prices.ts`) is priced at that model's
own list price. These are list prices: on a Claude
subscription they set how PNYX weighs the models, not what anyone pays. They are updated
by hand when Anthropic changes a price, and `prices.test.ts` checks that every model's
ranges start at 0 and leave no gap.

## Development

```bash
claude plugin validate plugin
```
```bash
claude plugin test plugin
```
```bash
claude --plugin-dir ./plugin
```

To release: set `version` in `plugin/.claude-plugin/plugin.json`, add its `## X.Y.Z`
section to the changelog, commit to `main`, then push a signed tag `vX.Y.Z` on that
commit. CI checks the tag, the version and the changelog, runs the checks, publishes the
GitHub release with that section as its notes, and moves the `stable` branch, which is
what users install. A candidate is `X.Y.Z-rc.N` (tag `vX.Y.Z-rc.N`, notes from the
`## X.Y.Z` section): CI publishes it as a pre-release and moves only `next`; every
release moves `next`. A new version reaches an installed copy when the user updates the
marketplace, or by itself if they turned on auto-update for it in `/plugin`.

How it is built and why: [`SPEC.md`](SPEC.md). How to work on it: [`CLAUDE.md`](CLAUDE.md).
To contribute: [`CONTRIBUTING.md`](CONTRIBUTING.md).
Changes: [`CHANGELOG.md`](CHANGELOG.md). To report a security problem: [`SECURITY.md`](SECURITY.md).

## License

Apache-2.0, see [`LICENSE`](LICENSE). A copy or a fork keeps [`NOTICE`](NOTICE) with it.

PNYX and its logo are trademarks of Pnyx AI and are not licensed: a fork must not use
them to name or brand itself.
