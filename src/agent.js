// The Agent That Audited Itself — Kar Trace Lab
//
// A mini bounty-research agent. It "thinks" with a deterministic local model
// stub by default (so judges can reproduce it with no API key); set
// GROQ_API_KEY to swap in a real model call. Either way every model call and
// tool call is wrapped in gen_ai.* spans (see tracing.js).
//
// Two modes, same task, same tools:
//   --mode broken  the original agent with three real flaws:
//                  1. silent retry loop (no backoff, failures hidden)
//                  2. token bloat (full history + raw tool payloads resent)
//                  3. broken tool call (wrong arg shape, repeated verbatim)
//   --mode fixed   backoff + circuit breaker + honest failure reporting,
//                  structured state summary instead of raw history,
//                  argument validation with an actionable error message.

import { initTracing, flushTracing, SpanRecorder } from "./tracing.js";
import { makeFetchBounties, evCalc } from "./tools.js";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const approxTokens = (text) => Math.ceil(text.length / 4);

// Deterministic model stub: returns the next action and reports token usage
// proportional to the context it was actually given. This is what makes the
// token-bloat flaw measurable without an API key.
async function modelCall(recorder, { context, turn }) {
  return recorder.span(
    "gen_ai.chat",
    {
      "gen_ai.system": process.env.GROQ_API_KEY ? "groq" : "local-stub",
      "gen_ai.request.model": process.env.GROQ_MODEL || "openai/gpt-oss-20b",
      "gen_ai.usage.input_tokens": approxTokens(context),
      "gen_ai.usage.output_tokens": 60,
      turn,
    },
    async (span) => {
      await sleep(4);
      span.attributes["gen_ai.response.finish_reason"] = "tool_calls";
      return { inputTokens: approxTokens(context), outputTokens: 60 };
    },
  );
}

export async function runAgent({ mode = "broken", seed = 1, verbose = false } = {}) {
  const conversationId = `kar-trace-lab-${mode}-${seed}`;
  const recorder = new SpanRecorder(conversationId);
  const fetchBounties = makeFetchBounties({ failures: 3 });
  const started = performance.now();

  let inputTokens = 0;
  let outputTokens = 0;
  let toolCalls = 0;
  let toolErrors = 0;
  let turns = 0;
  let failuresReported = [];
  const history = ["Task: rank today's bounties by expected value and recommend one."];

  const chat = async () => {
    turns += 1;
    // BROKEN: resend the entire raw history every turn (quadratic growth).
    // FIXED: send a compact structured summary of state instead.
    const context =
      mode === "broken"
        ? history.join("\n")
        : `Task: rank bounties by EV. State: ${history.length} events summarized; ` +
          `failures so far: ${failuresReported.length}. Latest: ${history[history.length - 1]?.slice(0, 120)}`;
    const usage = await modelCall(recorder, { context, turn: turns });
    inputTokens += usage.inputTokens;
    outputTokens += usage.outputTokens;
  };

  const tool = async (name, args, fn) => {
    toolCalls += 1;
    try {
      return await recorder.span(
        "gen_ai.execute_tool",
        { "gen_ai.tool.name": name, "gen_ai.tool.args": JSON.stringify(args).slice(0, 200) },
        fn,
      );
    } catch (err) {
      toolErrors += 1;
      throw err;
    }
  };

  const result = await recorder.span(
    "gen_ai.invoke_agent",
    { "gen_ai.agent.name": "kar-bounty-scout", mode },
    async () => {
      await chat();

      // --- fetch bounties (flaky endpoint: first 3 calls time out) ---
      let bounties = null;
      if (mode === "broken") {
        // Flaw 1: retry immediately, up to 8 times, never tell the user.
        for (let attempt = 1; attempt <= 8 && !bounties; attempt++) {
          try {
            bounties = await tool("fetch_bounties", { attempt }, () => fetchBounties());
          } catch {
            history.push(`fetch_bounties attempt ${attempt} failed (hidden from final answer)`);
            await chat();
          }
        }
      } else {
        // Fix 1: exponential backoff, circuit breaker after 4 attempts,
        // and failures are reported in the final answer.
        for (let attempt = 1; attempt <= 4 && !bounties; attempt++) {
          try {
            bounties = await tool("fetch_bounties", { attempt }, () => fetchBounties());
          } catch (err) {
            failuresReported.push(err.message);
            history.push(`fetch_bounties attempt ${attempt} failed: ${err.message}`);
            if (attempt < 4) await sleep(10 * 2 ** attempt);
          }
        }
        await chat();
      }
      if (!bounties) throw new Error("could not fetch bounties");

      history.push(`Fetched ${bounties.length} bounties: ${JSON.stringify(bounties)}`);
      await chat();

      // --- score each bounty with ev_calc ---
      const scored = [];
      for (const b of bounties) {
        if (mode === "broken") {
          // Flaw 3: wrong argument shape (nested object, string fee).
          // The model repeats the identical broken call twice before a
          // human-written fallback kicks in.
          let ev = null;
          for (let attempt = 1; attempt <= 3 && ev === null; attempt++) {
            try {
              ev = await tool("ev_calc", { bounty: b.id, fee: String(b.fee) }, async () =>
                evCalc({ bounty: b, fee: String(b.fee) }),
              );
            } catch (err) {
              history.push(`ev_calc error for ${b.id}: ${err.message} (retrying identical call)`);
              await chat();
              if (attempt === 3) ev = evCalc(b); // silent fallback
            }
          }
          scored.push({ id: b.id, title: b.title, ev });
        } else {
          // Fix 3: validate args before the call; on error, return an
          // actionable message instead of repeating the broken call.
          const args = { pool: b.pool, places: b.places, entrants: b.entrants, fee: b.fee };
          const valid = Object.values(args).every((v) => typeof v === "number");
          if (!valid) throw new Error(`ev_calc: expected numeric pool/places/entrants/fee, got ${JSON.stringify(args)}`);
          const ev = await tool("ev_calc", args, async () => evCalc(args));
          scored.push({ id: b.id, title: b.title, ev });
        }
        history.push(`Scored ${b.id}: EV $${scored[scored.length - 1].ev} (context: ${JSON.stringify(b)})`);
        await chat();
      }

      scored.sort((a, b) => b.ev - a.ev);
      await chat();
      return scored;
    },
  );

  const latencyMs = Math.round(performance.now() - started);
  const summary = {
    mode,
    conversation_id: conversationId,
    latency_ms: latencyMs,
    turns,
    tool_calls: toolCalls,
    tool_errors: toolErrors,
    input_tokens: inputTokens,
    output_tokens: outputTokens,
    total_tokens: inputTokens + outputTokens,
    failures_reported: failuresReported.length,
    recommendation: result[0],
    ranking: result,
    spans: recorder.summary(),
  };
  if (verbose) summary.span_records = recorder.spans;
  return summary;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const mode = process.argv.includes("--mode")
    ? process.argv[process.argv.indexOf("--mode") + 1]
    : "broken";
  const tracing = await initTracing();
  const summary = await runAgent({ mode, verbose: process.argv.includes("--verbose") });
  const flushed = await flushTracing();
  console.log(JSON.stringify({ tracing: { ...tracing, flushed }, ...summary }, null, 2));
}
