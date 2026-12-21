# Changelog

## 0.1.0

First public release.

- For each request to the model, PNYX recommends one of four Claude models you map to
  PNYX models, and records a trace with tokens and times.
- Three modes: observe, ask (the default; an unanswered question keeps your model after
  30 seconds) and switch. A decision holds for the whole prompt, and only its first
  request waits for PNYX, at most 20 seconds. A relay may run on to 30 seconds, so an answer
  after the wait is counted late, not failed, and a cut relay reads "no answer within 30 s".
  While PNYX's health check fails, nothing is sent to it and prompts do not wait.
- A model of your routing profile can answer a prompt itself: its text is the answer,
  Claude is not called, and the band says it was answered on PNYX. It gets no tools, so
  it answers with text only.
- A band above the prompt with the version, status, mode, model, balance and the last
  decision. Every request to PNYX names the plugin's and Claude Code's versions in its
  `User-Agent`.
- In Desktop, "for the session" switches the rest of the session from your next message.
- What the session spent at list prices, and on which models, in the band and `/pnyx`.
- Secrets with a known shape are replaced by `[redacted]` before the conversation goes
  to PNYX.
- A quick start, and steps an agent can run with no dialog: `/pnyx setup defaults` now
  saves the models PNYX proposes even before there is a map.
- `/pnyx`, `/pnyx setup`, `/pnyx setup defaults`, `/pnyx models`, `/pnyx mode`,
  `/pnyx balance`, `/pnyx off`, `/pnyx on`, and `/pnyx off project` / `on project` to
  keep a repository off in later sessions.
- A refused token or no balance shows PNYX's reason and a link to app.pnyxai.com; requests
  then go to Claude unchanged.
