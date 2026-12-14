// Manual gen_ai.* span instrumentation for Sentry Agent Tracing.
//
// If SENTRY_DSN is set and @sentry/node is installed, spans are sent to
// Sentry. Otherwise the same span tree is recorded locally and printed /
// written as JSON, so the demo runs anywhere with zero setup and no account.
//
// Span names follow the OpenTelemetry GenAI semantic conventions that
// Sentry's AI Agents dashboard understands:
//   gen_ai.invoke_agent  -> gen_ai.chat / gen_ai.execute_tool

let Sentry = null;

export async function initTracing() {
  const dsn = process.env.SENTRY_DSN;
  if (!dsn) return { enabled: false, reason: "SENTRY_DSN not set; recording spans locally" };
  try {
    Sentry = await import("@sentry/node");
    Sentry.init({
      dsn,
      tracesSampleRate: 1.0, // demo only; sample down in production
      sendDefaultPii: false,
    });
    return { enabled: true, reason: "Sentry initialized from SENTRY_DSN" };
  } catch (err) {
    return { enabled: false, reason: `@sentry/node unavailable (${err.code || err.message}); recording locally` };
  }
}

export async function flushTracing(timeoutMs = 5000) {
  if (!Sentry?.flush) return false;
  return Sentry.flush(timeoutMs);
}

export class SpanRecorder {
  constructor(conversationId) {
    this.conversationId = conversationId;
    this.spans = [];
    this.seq = 0;
  }

  async span(name, attributes, fn) {
    const id = ++this.seq;
    const start = performance.now();
    const record = {
      id,
      name,
      conversation_id: this.conversationId,
      attributes: { ...attributes },
      status: "ok",
      start_ms: Math.round(start),
    };
    const run = async () => {
      try {
        const result = await fn(record);
        record.duration_ms = Math.round(performance.now() - start);
        this.spans.push(record);
        return result;
      } catch (err) {
        record.status = "error";
        record.error = err.message;
        record.duration_ms = Math.round(performance.now() - start);
        this.spans.push(record);
        throw err;
      }
    };
    if (Sentry?.startSpan) {
      return Sentry.startSpan(
        { name, op: name, attributes: { "gen_ai.conversation.id": this.conversationId, ...attributes } },
        run,
      );
    }
    return run();
  }

  summary() {
    const byName = {};
    for (const s of this.spans) {
      byName[s.name] = byName[s.name] || { count: 0, errors: 0, total_ms: 0 };
      byName[s.name].count += 1;
      byName[s.name].total_ms += s.duration_ms || 0;
      if (s.status === "error") byName[s.name].errors += 1;
    }
    return byName;
  }
}
