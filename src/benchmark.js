// Benchmark broken vs fixed over N runs each; writes results/benchmark.json
// and prints the before/after table used in the README and dev.to post.
import { writeFileSync, mkdirSync } from "node:fs";
import { runAgent } from "./agent.js";
import { initTracing } from "./tracing.js";

const runs = process.argv.includes("--runs")
  ? Number(process.argv[process.argv.indexOf("--runs") + 1])
  : 20;

const median = (xs) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];

await initTracing();
const out = {};
for (const mode of ["broken", "fixed"]) {
  const rows = [];
  for (let i = 1; i <= runs; i++) rows.push(await runAgent({ mode, seed: i }));
  out[mode] = {
    runs,
    latency_ms_median: median(rows.map((r) => r.latency_ms)),
    turns_median: median(rows.map((r) => r.turns)),
    tool_calls_median: median(rows.map((r) => r.tool_calls)),
    tool_errors_median: median(rows.map((r) => r.tool_errors)),
    input_tokens_median: median(rows.map((r) => r.input_tokens)),
    total_tokens_median: median(rows.map((r) => r.total_tokens)),
    failures_reported_median: median(rows.map((r) => r.failures_reported)),
    recommendation: rows[0].recommendation,
  };
}

mkdirSync(new URL("../results", import.meta.url), { recursive: true });
writeFileSync(new URL("../results/benchmark.json", import.meta.url), JSON.stringify(out, null, 2));

const pct = (a, b) => (a === 0 ? "n/a" : `${(((b - a) / a) * 100).toFixed(0)}%`);
console.log(`| Metric (median of ${runs} runs) | Broken | Fixed | Change |`);
console.log("|---|---:|---:|---:|");
for (const [label, key] of [
  ["Latency (ms)", "latency_ms_median"],
  ["Model turns", "turns_median"],
  ["Tool calls", "tool_calls_median"],
  ["Tool errors", "tool_errors_median"],
  ["Input tokens", "input_tokens_median"],
  ["Total tokens", "total_tokens_median"],
  ["Failures reported to user", "failures_reported_median"],
]) {
  console.log(`| ${label} | ${out.broken[key]} | ${out.fixed[key]} | ${pct(out.broken[key], out.fixed[key])} |`);
}
console.log("\nRecommendation (both modes):", JSON.stringify(out.fixed.recommendation));
