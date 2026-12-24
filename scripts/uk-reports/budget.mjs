// Decides whether another Codex job may start, from Codex's own usage records on this Mac.
import { readdir, readFile, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

export function latestUsage(lines) {
  let latest = null;
  for (const line of lines) {
    if (!line.includes('"rate_limits"')) continue;
    let record;
    try { record = JSON.parse(line); } catch { continue; }
    const limits = record.payload?.rate_limits;
    const week = limits && [limits.primary, limits.secondary].find((item) => item?.window_minutes === 10080);
    if (typeof week?.used_percent !== "number" || !record.timestamp) continue;
    if (!latest || record.timestamp > latest.at) latest = { at: record.timestamp, week: week.used_percent };
  }
  return latest;
}

// Returns a reason to stop, or null when a job may start. `after` is when the last job started:
// without a newer record we can't tell what that job used, so we stop.
export function reasonToStop({ usage, now, after, cap, from, until }) {
  if (!from || !until || !cap) return "CODEX_FROM, CODEX_UNTIL and CODEX_CAP must be set";
  if (now < new Date(from)) return `too early, allowed from ${from}`;
  if (now >= new Date(until)) return `no new job after ${until}`;
  if (!usage) return "can't read the weekly usage";
  if (after && new Date(usage.at) < after) return "no usage record from the last job";
  if (usage.week >= cap) return `${usage.week}% of the week used, cap ${cap}%`;
  return null;
}

export async function readUsage(root = path.join(os.homedir(), ".codex/sessions")) {
  const files = (await readdir(root, { recursive: true })).filter((name) => name.endsWith(".jsonl")).map((name) => path.join(root, name));
  const dated = await Promise.all(files.map(async (name) => ({ name, time: (await stat(name)).mtimeMs })));
  const lines = [];
  for (const { name } of dated.sort((a, b) => b.time - a.time).slice(0, 12)) lines.push(...(await readFile(name, "utf8")).split("\n"));
  return latestUsage(lines);
}
