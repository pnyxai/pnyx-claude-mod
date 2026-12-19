# pnyx-claude-mod

A Claude Code plugin: PNYX recommends a model for each request and keeps a trace. What it
does and why: `SPEC.md`. For users: `README.md`.

## How we work

- Small changes, each tested, one at a time.
- Every feature lands with its test. A bug fix starts with a test that fails.
- No duplicated code: look for an existing function before writing one.
- Comments only for a reason the code cannot show. No step numbers, no narration.
- No code "for later": the only planned seam is the payload builder (`buildPayload`).
- Facts about PNYX or Claude Code are run or read before they are written down, and
  `SPEC.md` says which. When a fact changes, change `SPEC.md` in the same change.
- Decisions and open questions go in `SPEC.md`.
- Match the code style: `npx prettier --no-semi --single-quote --arrow-parens avoid
  --print-width 120 --check <files>` on the files you changed.

## Git

- Commit messages: a title plus one short paragraph at most, in English.
- No AI signature, footer or co-author in commits or pull requests.

## Secrets

- Never put a real token in a file, a test or a log; tests use a fake one.
- Every request that carries the token uses `redirect: "manual"`, through `send` in
  `plugin/hooks/http.ts`.
- A relay call writes a trace and can cost money: run real ones on purpose only.

## Test loop

```bash
claude plugin validate plugin
```
```bash
claude plugin test plugin
```
```bash
claude --plugin-dir ./plugin
```

1. `validate` and `test` after every change. Before a release also
   `claude plugin validate plugin --profile directory`.
2. In a terminal, the third command loads the plugin from this folder; saving reloads it.
3. In Claude Desktop, set `CLAUDE_CODE_PLUGIN_DIRS` to the `plugin` folder (and
   `CLAUDE_CODE_PLUGIN_DIR_WATCH=1` to reload on save) in the `env` block of
   `~/.claude/settings.json`, then open a new session. Remove them when done: they load
   the plugin in every session, other projects included.

UI must pass its test on both the `terminal` and `desktop` surfaces. A change is done when
it works in a real session, not only when the unit tests pass.
