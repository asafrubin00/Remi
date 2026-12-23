// Keeps strangers from running up the Anthropic bill through /api/analyze.
// Counts live in memory, so each server instance keeps its own. The hard stop is
// the monthly spend limit in the Anthropic Console.
export const MAX_PAYLOAD_BYTES = 60_000;
const WINDOW_MS = 10 * 60 * 1000;
const PER_VISITOR = 60;
const DAY_MS = 24 * 60 * 60 * 1000;
const PER_INSTANCE_PER_DAY = 300;

export function createAnalyzeGuard(now = Date.now) {
  const visitors = new Map();
  let day = { start: now(), count: 0 };

  return function check(request) {
    const site = request.headers["sec-fetch-site"];
    if (site && site !== "same-origin") return { status: 403, reason: "cross-site" };

    const size = Buffer.byteLength(JSON.stringify(request.body?.currentViewData ?? null), "utf8");
    if (size > MAX_PAYLOAD_BYTES) return { status: 413, reason: "too large" };

    const time = now();
    if (time - day.start >= DAY_MS) day = { start: time, count: 0 };
    if (day.count >= PER_INSTANCE_PER_DAY) return { status: 429, reason: "daily limit" };

    const forwarded = String(request.headers["x-forwarded-for"] || "").split(",")[0].trim();
    const visitor = forwarded || request.socket?.remoteAddress || "unknown";
    const recent = (visitors.get(visitor) || []).filter((at) => time - at < WINDOW_MS);
    if (recent.length >= PER_VISITOR) return { status: 429, reason: "visitor limit" };

    if (visitors.size > 5000) visitors.clear();
    visitors.set(visitor, [...recent, time]);
    day.count += 1;
    return null;
  };
}
