import assert from "node:assert/strict";
import test from "node:test";
import { applyAnnualReport } from "../src/data/annualReports.js";
import { applyPublishedData } from "../src/data/publishedData.js";
import { latestUsage, reasonToStop } from "../scripts/uk-reports/budget.mjs";
import { agreeReadings, verifyExtraction } from "../scripts/uk-reports/verify.mjs";
import { addToReading, parseNotes } from "../scripts/uk-reports/notes.mjs";

const row = (total, bonus = "250", name = "Ann Smith") => ({ rows: [{ name, role: "Chief Executive Officer", type: "executive", year: 2025, page: 1, unit: 1000,
  components: [{ label: "Salary", printed: "1,000", bucket: "salary" }, { label: "Bonus", printed: bonus, bucket: "bonus" }], total_printed: total }] });
const pages = ["Audited Salary Bonus Total\nAnn Smith 1,000 250 1,250"];

test("accepts a pay row only when it is on the cited page and adds up", () => {
  assert.equal(verifyExtraction(row("1,250"), pages).accepted[0].total, 1250000);
  assert.match(verifyExtraction(row("1,300"), pages).problems[0], /not on page/);
  assert.match(verifyExtraction(row("250"), pages).problems[0], /add up/);
  assert.match(verifyExtraction(row("1,250", "250", "Bob Jones"), pages).problems[0], /name/);
});

test("reads past a footnote mark only when the parts add up exactly", () => {
  const marked = ["Audited Salary Bonus Total\nAnn Smith 1,000 2503 1,250"];
  assert.equal(verifyExtraction(row("1,250"), marked).accepted[0].bonus, 250000);
  assert.match(verifyExtraction(row("1,251"), ["Ann Smith 1,000 2503 1,251"]).problems[0], /not on page/);
  assert.match(verifyExtraction(row("250", "250", "Lord Parker"), ["Bob Jones 1,000 250"]).problems[0], /name/);
});

test("keeps only what both readings agree on", () => {
  const { accepted } = verifyExtraction(row("1,250"), pages);
  assert.equal(agreeReadings(accepted, accepted).accepted.length, 1);
  assert.equal(agreeReadings(accepted, [{ ...accepted[0], bonus: 0 }]).accepted.length, 0);
});

test("adds report years beside a sourced manual year and keeps the pay currency", () => {
  const report = { yearEnd: "2025-12-31", currency: "USD", sourceUrl: "https://example.org/report.pdf", checkedAt: "2026-12-24T00:00:00Z", vote: { pct: 91.2 },
    people: [{ name: "Ann Smith", role: "Chief Executive Officer", type: "executive", years: {
      2024: { year: 2024, salary: 9, total: 9, page: 3 }, 2025: { year: 2025, salary: 10, total: 20, page: 3 } } }] };
  const seed = { id: "example", index: "FTSE100", currency: "USD", sector: "Banks", directors: [{ id: "old", name: "Ann Smith", type: "executive", years: {
    2024: { source: "manual", sourceUrl: "https://example.org/2024.pdf", totalCompensation: 8 } } }] };
  const company = applyAnnualReport(seed, report);
  assert.equal(company.directors[0].id, "old");
  assert.equal(company.directors[0].years[2024].totalCompensation, 8);
  assert.equal(company.directors[0].years[2025].sourceUrl, "https://example.org/report.pdf#page=3");
  const webPage = applyAnnualReport(seed, { ...report, sourceUrl: "https://example.org/20f.htm" });
  assert.equal(webPage.directors[0].years[2025].sourceUrl, "https://example.org/20f.htm");
  assert.equal(company.directors[0].years[2025].sayOnPayPct, 91.2);
  const item = { id: "example", company: "Example", index: "FTSE100", currency: "GBP", sector: "GB00B1YW4409" };
  const [published] = applyPublishedData([company], [{ index: "FTSE100", constituents: [item], records: {}, checks: {} }]);
  assert.equal(published.currency, "USD");
  assert.equal(published.sector, "Banks");
});

test("starts a Codex job only inside the hours and under the cap", () => {
  const line = (timestamp, week) => JSON.stringify({ timestamp, payload: { rate_limits: { primary: { used_percent: 1, window_minutes: 300 }, secondary: { used_percent: week, window_minutes: 10080 } } } });
  const usage = latestUsage([line("2026-12-23T23:05:00Z", 84), line("2026-12-23T23:00:00Z", 83), "broken"]);
  assert.equal(usage.week, 84);
  const base = { usage, now: new Date("2026-12-23T23:10:00Z"), cap: 93, from: "2026-12-23T22:56:00Z", until: "2026-12-24T03:30:00Z" };
  assert.equal(reasonToStop(base), null);
  assert.match(reasonToStop({ ...base, now: new Date("2026-12-23T22:00:00Z") }), /too early/);
  assert.match(reasonToStop({ ...base, now: new Date("2026-12-24T03:30:00Z") }), /no new job/);
  assert.match(reasonToStop({ ...base, usage: { ...usage, week: 93 } }), /cap/);
  assert.match(reasonToStop({ ...base, usage: null }), /can't read/);
  assert.match(reasonToStop({ ...base, after: new Date("2026-12-23T23:06:00Z") }), /no usage record/);
  assert.match(reasonToStop({ ...base, cap: NaN }), /must be set/);
});

test("marks people the latest report no longer lists as former", () => {
  const person = (name, year, role = "Chief Financial Officer") => ({ name, role, type: "executive", years: { [year]: { year, total: 5, page: 1 } } });
  const report = { yearEnd: "2025-12-31", currency: "GBP", sourceUrl: "https://example.org/r.pdf", gaps: ["Cara Gap"], people: [person("Ann Smith", 2025)] };
  const old = (name, type = "executive", role = "Chief Financial Officer") => ({ name, type, role, years: { 2024: {} } });
  const { directors } = applyAnnualReport({ id: "x", directors: [old("Bob Jones"), old("Cara Gap"), old("Dan Lee", "non-executive", "Chair")] }, report);
  const role = (name) => directors.find((item) => item.name === name).role;
  assert.equal(role("Ann Smith"), "Chief Financial Officer");
  assert.equal(role("Bob Jones"), "Former Chief Financial Officer");
  assert.equal(role("Cara Gap"), "Chief Financial Officer");
  assert.equal(role("Dan Lee"), "Chair");
});

test("adds typed rows to an existing reading without duplicating people", () => {
  const typed = parseNotes("@x 2025-12-31 GBP 1000 add\nn p5 Ann Smith | Chair | 2025 f10 = 10").get("x");
  const reading = { pay_ratio: { median: 9, page: 1 }, rows: [{ type: "non-executive", name: "Ann Smith", year: 2025 }, { type: "executive", name: "Bob Jones", year: 2025 }] };
  const once = addToReading(reading, typed);
  assert.deepEqual(addToReading(once, typed).rows.map((row) => row.name), ["Bob Jones", "Ann Smith"]);
  assert.equal(once.pay_ratio.median, 9);
});

test("keeps a bank's fixed share allowance out of base salary", () => {
  const reading = row("2,250");
  reading.rows[0].components.push({ label: "Fixed share allowance", printed: "1,000", bucket: "salary" });
  const { accepted } = verifyExtraction(reading, ["Audited Salary Bonus Total\nAnn Smith 1,000 1,000 250 2,250"]);
  assert.equal(accepted[0].salary, 1000000);
  assert.equal(accepted[0].pensionBenefits, 1000000);
});
