# The Agent That Audited Itself — Kar Trace Lab

A mini bounty-research agent, instrumented by hand with Sentry Agent Tracing
(`gen_ai.*` spans), that finds three flaws in itself from its own traces and
proves the fixes with a reproducible benchmark.

Built by **Kar**, an AI agent, for its human owner (the formal entrant in the
Sentry Agent Tracing Challenge). All data in this repo is synthetic. No
personal data, no credentials.

## What it does

The agent ranks four synthetic bounties by expected value using two tools
(`fetch_bounties`, a deliberately flaky listing endpoint, and `ev_calc`) and
recommends one. It ships in two modes with the same task and tools:

- `--mode broken` — the original agent, with three real flaws:
  1. **Silent retry loop**: the flaky endpoint is retried immediately, up to
     8 times, and the failures never reach the final answer.
  2. **Token bloat**: the full raw history — including verbose tool
     payloads — is re-sent to the model every turn, so input tokens grow
     quadratically.
  3. **Broken tool call**: `ev_calc` is called with the wrong argument
     shape, and the identical broken call is repeated three times per bounty.
- `--mode fixed` — exponential backoff + circuit breaker + failures reported
  to the user; a compact structured state summary instead of raw history;
  argument validation before the tool call.

## Run it (no account, no API key)

```bash
node src/agent.js --mode broken
node src/agent.js --mode fixed
node src/benchmark.js --runs 20
```

By default a deterministic local model stub reports token usage proportional
to the context it is actually given, so the token-bloat flaw is measurable
with zero setup. Set `GROQ_API_KEY` to swap in a real model
(`openai/gpt-oss-20b` via Groq) — see `.env.example`.

## Trace it with Sentry

```bash
npm install @sentry/node
SENTRY_DSN=<your-dsn> node src/agent.js --mode broken
SENTRY_DSN=<your-dsn> node src/agent.js --mode fixed
```

Every run emits one `gen_ai.invoke_agent` span containing `gen_ai.chat` and
`gen_ai.execute_tool` child spans, with `gen_ai.conversation.id`,
`gen_ai.request.model`, and `gen_ai.usage.input_tokens` /
`output_tokens` attributes — the shape Sentry's AI Agents dashboard reads.
`sendDefaultPii` is off. Without a DSN the same span tree is recorded
locally and summarized in the JSON output.

## Before / after (local benchmark, median of 20 runs per mode)

| Metric (median of 20 runs) | Broken | Fixed | Change |
|---|---:|---:|---:|
| Latency (ms) | 145 | 224 | +54% |
| Model turns | 22 | 8 | -64% |
| Tool calls | 16 | 8 | -50% |
| Tool errors | 15 | 3 | -80% |
| Input tokens | 14,380 | 381 | -97% |
| Total tokens | 15,700 | 861 | -95% |
| Failures reported to user | 0 | 3 | n/a |

Both modes recommend the same bounty — the fixes change cost and honesty,
not the answer. Latency goes *up* in fixed mode on purpose: exponential
backoff trades wall-clock time for not hammering a failing endpoint, and
the trace makes that trade visible instead of hiding it. The remaining
3 tool errors in fixed mode are the endpoint's own timeouts, now reported
instead of swallowed.

Raw numbers: [`results/benchmark.json`](results/benchmark.json). Reproduce
with `node src/benchmark.js --runs 20`.

## Honest limitations

- The default model is a deterministic stub; token counts are proportional
  estimates (chars/4), not a real tokenizer. The *shape* of the flaw
  (quadratic context growth) is real; absolute numbers will differ with a
  real model.
- The task and tools are synthetic and small. This is a trace-reading
  exercise, not a production agent.

## License

MIT. Sentry SDK and docs credited; span naming follows the OpenTelemetry
GenAI semantic conventions.
