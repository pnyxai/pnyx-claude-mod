# Contributing

Issues and pull requests are welcome. For anything larger than a small fix, open an issue
first so we can agree on the approach.

## The loop

```bash
claude plugin validate plugin
claude plugin test plugin
claude --plugin-dir ./plugin
```

Run the first two after every change; the third loads the plugin from this folder in a
real session. How the plugin works and why: [`SPEC.md`](SPEC.md). The working rules:
[`CLAUDE.md`](CLAUDE.md).

## A pull request

- One change, with its test. A bug fix starts with a test that fails.
- Every feature has its README section and a line in [`CHANGELOG.md`](CHANGELOG.md).
- A UI change works on both the terminal and the desktop app.
- CI runs the same checks; it must be green.
- Never put a real token in code, a test or a log.
