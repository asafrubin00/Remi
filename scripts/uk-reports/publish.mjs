// Turns verified.json into src/data/annualReports.generated.js, and lists where Remi's
// older hand-entered figures disagree with the reports.
import { readFile, writeFile } from "node:fs/promises";
import { manualVerifiedFtse } from "../../src/data/manualVerifiedFtse.js";
import { normalizeDirectorNameKey } from "../../src/data/governanceData.js";

const work = process.env.UK_REPORTS_DIR || "/tmp/remi-uk-reports";
const verified = JSON.parse(await readFile(`${work}/verified.json`, "utf8"));
const checkedAt = new Date().toISOString();
const shortKey = (name) => { const parts = normalizeDirectorNameKey(name).split(" "); return `${parts.at(-1)}|${parts[0][0]}`; };
const near = (a, b) => Math.abs((a || 0) - (b || 0)) <= Math.max(1000, Math.abs(b || 0) * 0.02);
// In the report, but without a figure we could read or publish.
const unread = { gsk: ["Elizabeth Anderson", "Charles Bancroft", "Hal Barron", "Anne Beal", "Hal Dietz", "Jeannie Lee", "Vishal Sikka"], // paid in dollars, the rest in pounds
  "rio-tinto": ["Dominic Barton", "Dean Dalla Valle", "Simon Henry", "Kaisa Hietala", "Sam Laidlaw", "Susan Lloyd-Hurwitz", "Martina Merz", "Jennifer Nason", "Joc O'Rourke", "Sharon Thorne", "Ngaire Woods", "Ben Wyatt"], // printed in dollars, the executives in pounds
  diploma: ["David Lowden"], "bt-group": ["Raphael Kübler", "Sunil Bharti Mittal", "Gopal Vittal"] };
// Full names where the pay table prints a short one.
const fullNames = { "endeavour-mining": { Venkat: "Srinivasan Venkatakrishnan" } };
const corrections = [];
const reports = {};

for (const [id, item] of Object.entries(verified)) {
  if (!item.accepted?.length) continue;
  const seed = manualVerifiedFtse[id];
  const seedYear = seed?.year || 2024;
  const seedCurrency = seed?.currency || "GBP";
  const manual = [...(seed?.directors || []).map((person) => ({ ...person, type: "executive" })),
    ...(seed?.nonExecutiveDirectors || []).map((person) => ({ ...person, type: "non-executive" }))];
  const reportYear = Number(item.reportYearEnd.slice(0, 4));
  const people = new Map();
  for (const row of item.accepted) {
    if (!row.total && row.year !== reportYear) continue; // not on the board that year
    if (row.total < 0) continue; // money clawed back from someone who has left, not pay
    row.name = fullNames[id]?.[row.name] || row.name;
    const known = manual.filter((person) => person.type === row.type && shortKey(person.name) === shortKey(row.name));
    const name = known.length === 1 ? known[0].name : row.name;
    const key = `${row.type}:${normalizeDirectorNameKey(name)}`;
    const person = people.get(key) || { name, type: row.type, years: {} };
    if (row.year === reportYear || !person.role) person.role = row.role;
    const { salary, bonus, ltip, pensionBenefits, fees, total, page, partYear, year } = row;
    const figures = Object.fromEntries(Object.entries({ year, salary, bonus, ltip, pensionBenefits, fees, total, page, partYear }).filter(([, value]) => value != null));
    if (row.type === "executive" && year === reportYear && item.payRatio?.median && /^(?:chairman (?:&|and) )?(?:group |interim )*(?:ceo|chief executive)/i.test(row.role)) figures.payRatio = item.payRatio.median;
    if (known.length === 1 && year === seedYear) {
      const old = known[0];
      const oldTotal = old.totalCompensation ?? old.totalFees;
      const wrong = seedCurrency !== item.currency ||
        (row.type === "executive" ? !near(old.baseSalary, salary) || !near(old.annualBonus, bonus) : ![fees, total].some((value) => near(old.totalFees, value)));
      const restated = row.type === "executive" && !near(oldTotal, total);
      if (wrong || restated) {
        figures.corrects = true;
        corrections.push({ id, name, year, kind: wrong ? "wrong" : "long-term pay or total updated", was: row.type === "executive" ? { currency: seedCurrency, salary: old.baseSalary, bonus: old.annualBonus, total: oldTotal } : { currency: seedCurrency, fees: old.totalFees, total: oldTotal },
          now: row.type === "executive" ? { currency: item.currency, salary, bonus, total } : { currency: item.currency, fees, total }, page });
      }
    }
    person.years[year] = figures;
    people.set(key, person);
  }
  reports[id] = { yearEnd: item.reportYearEnd, currency: item.currency, sourceUrl: item.sourceUrl, checkedAt, vote: item.vote,
    gaps: [...(unread[id] || []), ...new Set((item.problems || []).map((text) => text.match(/^(?:\(2nd\) )?(.+?) \d{4}:/)?.[1]).filter(Boolean))], people: [...people.values()] };
}

await writeFile(new URL("../../src/data/annualReports.generated.js", import.meta.url),
  `// Made by scripts/uk-reports/publish.mjs. Do not edit by hand.\nexport const annualReports = ${JSON.stringify(reports, null, 1)};\n`);
await writeFile(`${work}/corrections.json`, JSON.stringify(corrections, null, 1));
console.log(`${Object.keys(reports).length} companies published, ${corrections.length} older figures replaced`);
for (const item of corrections) console.log(`${item.id} ${item.name} ${item.year} [${item.kind}]: ${JSON.stringify(item.was)} -> ${JSON.stringify(item.now)}`);
