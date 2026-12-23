import { execFile, spawn } from "node:child_process";
import { mkdir, readFile, writeFile, stat } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { readUsage, reasonToStop } from "./budget.mjs";
import { addToReading, parseNotes } from "./notes.mjs";
import { agreeReadings, candidatePages, verifyExtraction } from "./verify.mjs";

const run = promisify(execFile);
const here = path.dirname(new URL(import.meta.url).pathname);
const root = path.resolve(here, "../..");
const work = process.env.UK_REPORTS_DIR || "/tmp/remi-uk-reports";
const codex = process.env.CODEX_BIN || "/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex";
const model = process.env.CODEX_MODEL || "gpt-6.1-sol";
const parallel = ["find", "extract"].includes(process.argv[2]) ? 1 : Number(process.env.PARALLEL || 5); // Codex: one job at a time
const reading = process.env.READING === "2" ? "extract-2" : "extract";
const force = process.env.FORCE === "1";
const today = new Date().toISOString().slice(0, 10);

const [stage, ...only] = process.argv.slice(2);
const { constituents } = JSON.parse(await readFile(path.join(root, "data/published-ftse100.json"), "utf8"));
const companies = constituents.filter((item) => !only.length || only.includes(item.id));
const file = (...parts) => path.join(work, ...parts);
const exists = (name) => stat(name).then((info) => info.size > 0, () => false);
const readJson = (name) => readFile(name, "utf8").then(JSON.parse, () => null);
const log = (...parts) => console.log(new Date().toISOString().slice(11, 19), ...parts);

for (const name of ["find", "pdf", "text", "extract", "extract-2", "votes", "logs", "empty"]) await mkdir(file(name), { recursive: true });

async function pool(items, task) {
  let cursor = 0;
  await Promise.all(Array.from({ length: Math.min(parallel, items.length) }, async () => {
    while (cursor < items.length) {
      const item = items[cursor++];
      try { await task(item); } catch (error) {
        const limited = error.message.includes("usage limit");
        log(limited ? "USAGE LIMIT" : "FAILED", item.id || item.name, limited ? error.message.match(/try again at [^."]*/)?.[0] : error.message.slice(0, 200));
        if (limited) cursor = items.length;
      }
    }
  }));
}

let lastJob = null;
async function askCodex(job) {
  const usage = await readUsage();
  const stop = reasonToStop({ usage, now: new Date(), after: lastJob, cap: Number(process.env.CODEX_CAP), from: process.env.CODEX_FROM, until: process.env.CODEX_UNTIL });
  if (stop) { log("CODEX STOPPED:", stop); process.exit(0); }
  log("weekly usage", `${usage.week}%`, "before", job.name);
  lastJob = new Date();
  return runCodex(job);
}

function runCodex({ name, prompt, schema, cwd, web }) {
  const output = file("logs", `${name}.json`);
  const args = ["exec", "--ignore-user-config", "--skip-git-repo-check", "-m", model,
    "--effort", process.env.EFFORT || "low", "-s", "read-only", "--web-search", web ? "live" : "disabled",
    "-C", cwd, "--output-schema", path.join(here, schema), "-o", output, "--json", "-"];
  return new Promise((resolve, reject) => {
    const child = spawn(codex, args, { stdio: ["pipe", "pipe", "pipe"] });
    const chunks = [];
    child.stdout.on("data", (chunk) => chunks.push(chunk));
    child.stderr.on("data", (chunk) => chunks.push(chunk));
    child.stdin.end(prompt);
    const timer = setTimeout(() => child.kill(), 20 * 60 * 1000);
    child.on("error", reject);
    child.on("close", async (code) => {
      clearTimeout(timer);
      const transcript = Buffer.concat(chunks).toString();
      await writeFile(file("logs", `${name}.log`), transcript);
      if (code) return reject(new Error(`codex exit ${code}: ${transcript.slice(-250)}`));
      const result = await readJson(output);
      result ? resolve(result) : reject(new Error("codex gave no JSON"));
    });
  });
}

// One request at a time to each site, with a gap, so that nobody's server is hammered.
const siteQueue = new Map();
const siteBlocked = new Set();
function politely(url, task) {
  const { host } = new URL(url);
  const turn = (siteQueue.get(host) || Promise.resolve()).then(async () => {
    if (siteBlocked.has(host)) throw new Error(`${host} asked us to slow down earlier in this run`);
    try { return await task(); } catch (error) {
      if (/error: (429|503)|Failed to connect/.test(error.message)) siteBlocked.add(host);
      throw error;
    } finally { await new Promise((resolve) => setTimeout(resolve, 20000)); }
  });
  siteQueue.set(host, turn.catch(() => {}));
  return turn;
}

const stages = {
  // Readings typed up by hand (or by Claude) in readings.txt, instead of by Codex.
  async notes() {
    for (const [id, result] of parseNotes(await readFile(path.join(here, "readings.txt"), "utf8"))) {
      if (only.length && !only.includes(id)) continue;
      const existing = result.add && (await readJson(file("extract", `${id}.json`)));
      if (result.add && !existing) { log("no reading to add to", id); continue; }
      await writeFile(file("extract", `${id}.json`), JSON.stringify(existing ? addToReading(existing, result) : result, null, 2));
    }
  },

  async find() {
    const wanted = [];
    for (const item of companies) if (force || !(await exists(file("find", `${item.id}.json`)))) wanted.push(item);
    const batches = [];
    for (let i = 0; i < wanted.length; i += 1) batches.push({ name: `find-${wanted[i].id}`, items: wanted.slice(i, i + 1) });
    const template = await readFile(path.join(here, "find.md"), "utf8");
    await pool(batches, async ({ name, items }) => {
      const list = items.map((item) => `- id: ${item.id} | ${item.company} | LSE ticker ${item.ticker} | ISIN ${item.sector}`).join("\n");
      const result = await askCodex({ name, schema: "find.schema.json", cwd: work, web: true,
        prompt: template.replaceAll("{{TODAY}}", today).replace("{{COMPANIES}}", list) });
      for (const found of result.companies) {
        if (items.some((item) => item.id === found.id)) await writeFile(file("find", `${found.id}.json`), JSON.stringify(found, null, 2));
      }
      log("found", items.map((item) => item.id).join(" "));
    });
  },

  async fetch() {
    await pool(companies, async ({ id }) => {
      const found = await readJson(file("find", `${id}.json`));
      if (!found) return log("not searched yet", id);
      if (!force && (await exists(file("text", `${id}.txt`)))) return;
      const pdf = file("pdf", `${id}.pdf`);
      for (const url of [found.report_url, ...found.alternative_urls].filter((value) => /^https:\/\//.test(value || ""))) {
        try {
          await politely(url, () => run("curl", ["-sSL", "--fail", "--proto", "=https", "--proto-redir", "=https", "--compressed", "--max-time", "240", "--max-filesize", "150000000",
            "-A", "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15",
            "-o", pdf, "--", url]));
          if (!(await readFile(pdf)).subarray(0, 1024).includes("%PDF")) throw new Error("not a PDF");
          await run("pdftotext", ["-layout", pdf, file("text", `${id}.tmp`)]);
          const text = await readFile(file("text", `${id}.tmp`), "utf8");
          if (text.length < 20000) throw new Error(`only ${text.length} characters of text`);
          await writeFile(file("text", `${id}.txt`), text);
          await writeFile(file("text", `${id}.url`), url);
          return log("fetched", id, `${text.split("\f").length} pages`);
        } catch (error) {
          log("no luck", id, url, error.message.split("\n").slice(-2).join(" ").slice(0, 160));
        }
      }
      log("NO REPORT", id);
    });
  },

  async extract() {
    const template = await readFile(path.join(here, "extract.md"), "utf8");
    await pool(companies, async (item) => {
      const out = file(reading, `${item.id}.json`);
      if (!force && (await exists(out))) return;
      if (!(await exists(file("text", `${item.id}.txt`)))) return;
      const pages = (await readFile(file("text", `${item.id}.txt`), "utf8")).split("\f");
      const chosen = candidatePages(pages);
      const excerpt = chosen.map((page) => `===== PDF PAGE ${page} =====\n${pages[page - 1].replace(/ {4,}/g, "    ").replace(/\n{3,}/g, "\n\n")}`).join("\n");
      const result = await askCodex({ name: `${reading}-${item.id}`, schema: "extract.schema.json", cwd: file("empty"), web: false,
        prompt: template.replaceAll("{{COMPANY}}", item.company).replace("{{PAGES}}", () => excerpt) });
      await writeFile(out, JSON.stringify(result, null, 2));
      const check = verifyExtraction(result, pages);
      log("read", item.id, `accepted ${check.accepted.length}, problems ${check.problems.length}`);
    });
  },

  // Looks for the vote percentage in the AGM announcement itself.
  async votes() {
    await pool(companies, async ({ id }) => {
      const found = await readJson(file("find", `${id}.json`));
      if (!force && (await readJson(file("votes", `${id}.json`)))?.confirmed) return;
      if (found?.say_on_pay_pct == null || !/^https:\/\//.test(found.vote_url || "")) return;
      const page = file("votes", `${id}.raw`);
      let confirmed = false;
      let reason = "percentage not on the page";
      try {
        await politely(found.vote_url, () => run("curl", ["-sSL", "--fail", "--proto", "=https", "--proto-redir", "=https", "--compressed", "--max-time", "90", "--max-filesize", "50000000",
          "-A", "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15", "-o", page, "--", found.vote_url]));
        let text = await readFile(page, "utf8");
        if (text.slice(0, 1024).includes("%PDF")) {
          await run("pdftotext", ["-layout", page, `${page}.txt`]);
          text = await readFile(`${page}.txt`, "utf8");
        }
        text = text.replace(/<[^>]+>|&nbsp;/g, " ").replace(/\s+/g, " ");
        const digits = String(found.say_on_pay_pct).replace(".", "\\.");
        // The figure can sit just before or just after the name of the resolution, depending on the table.
        const figure = new RegExp(`(?<![\\d.])${digits}0*(?!\\d)`, "g");
        confirmed = [...text.matchAll(figure)].some(({ index }) => {
          const around = text.slice(Math.max(0, index - 250), index + 250);
          return /(?:remuneration|compensation)/i.test(around) && /report/i.test(around);
        });
      } catch (error) { reason = error.message.split("\n").at(-2)?.slice(0, 160) || "could not open the page"; }
      await writeFile(file("votes", `${id}.json`), JSON.stringify({ confirmed, reason: confirmed ? null : reason }));
      log(confirmed ? "vote confirmed" : "vote NOT confirmed", id, found.say_on_pay_pct, confirmed ? "" : reason);
    });
  },

  async verify() {
    const report = {};
    for (const { id } of companies) {
      const result = await readJson(file("extract", `${id}.json`));
      const found = await readJson(file("find", `${id}.json`));
      if (!result) { report[id] = { status: "no extraction", note: found?.note || null }; continue; }
      const pages = (await readFile(file("text", `${id}.txt`), "utf8")).split("\f");
      const again = await readJson(file("extract-2", `${id}.json`));
      const one = verifyExtraction(result, pages);
      const two = again && verifyExtraction(again, pages);
      const both = two ? agreeReadings(one.accepted, two.accepted) : { accepted: one.accepted, problems: [] };
      const vote = await readJson(file("votes", `${id}.json`));
      const url = await readFile(file("text", `${id}.url`), "utf8");
      report[id] = { sourceUrl: url, reportYearEnd: result.year_end, currency: result.currency, payRatio: !again || again.pay_ratio?.median === result.pay_ratio?.median ? result.pay_ratio : null, readings: again ? 2 : 1,
        vote: vote?.confirmed ? { pct: found.say_on_pay_pct, url: found.vote_url, agm: found.agm_date } : null,
        notes: [result.notes, again?.notes], accepted: both.accepted, problems: [...one.problems, ...(two?.problems || []).map((text) => `(2nd) ${text}`), ...both.problems] };
    }
    await writeFile(file("verified.json"), JSON.stringify(report, null, 1));
    const rows = Object.entries(report);
    log("companies", rows.length, "with accepted figures", rows.filter(([, row]) => row.accepted?.length).length);
    for (const [id, row] of rows) if (row.status || row.problems?.length) log(id, row.status || row.problems.join(" ; ").slice(0, 400));
  }
};

if (!stages[stage]) throw new Error("Use find, fetch, extract, notes, votes or verify");
await stages[stage]();
log("DONE", stage);
