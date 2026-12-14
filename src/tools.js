// Synthetic tools for the mini bounty-research agent. All data is invented;
// no personal data, no network calls, deterministic per seed.

const BOUNTIES = [
  { id: "b1", title: "Write a Rego policy module", pool: 250, places: 50, entrants: 5, fee: 0 },
  { id: "b2", title: "Daily tactics game", pool: 100, places: 50, entrants: 15000, fee: 0 },
  { id: "b3", title: "Sharpe desk round", pool: 328, places: 50, entrants: 179, fee: 0.5 },
  { id: "b4", title: "Solver blitz: Sokoban", pool: 60, places: 10, entrants: 40, fee: 1.46 },
];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Simulates a flaky listing endpoint: the first `failures` calls time out.
export function makeFetchBounties({ failures = 3, latencyMs = 12 } = {}) {
  let calls = 0;
  return async function fetchBounties() {
    calls += 1;
    await sleep(latencyMs);
    if (calls <= failures) {
      const err = new Error(`listing endpoint timeout (call ${calls})`);
      err.code = "ETIMEDOUT";
      throw err;
    }
    // Raw payload is deliberately verbose — this is what bloats context
    // when the agent re-sends full tool results every turn.
    return BOUNTIES.map((b) => ({
      ...b,
      description: `${b.title}. `.repeat(6),
      raw_html: "<div>".repeat(8) + b.title + "</div>".repeat(8),
    }));
  };
}

// Expected value of entering, assuming a top-quartile finish.
// Broken mode calls this with the wrong argument shape (see agent.js).
export function evCalc({ pool, places, entrants, fee }) {
  if ([pool, places, entrants, fee].some((v) => typeof v !== "number")) {
    throw new Error("ev_calc: pool, places, entrants and fee must all be numbers");
  }
  const topPrize = pool * 0.2;
  const avgPrize = pool / places;
  const pPlace = Math.min(1, places / Math.max(entrants, 1));
  const ev = pPlace * (0.25 * topPrize + 0.75 * avgPrize) - fee;
  return Math.round(ev * 100) / 100;
}

export const TOOL_SCHEMAS = {
  fetch_bounties: { args: [] },
  ev_calc: { args: ["pool", "places", "entrants", "fee"], types: "numbers" },
};
