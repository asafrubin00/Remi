const money = String.raw`\(?-?[£$€]?\d[\d,]*(?:\.\d+)?\)?`;
const flat = (value) => String(value).replace(/\s+/g, " ");
const words = (value) => String(value).normalize("NFKD").replace(/\p{M}/gu, "").replace(/[^\p{L}]+/gu, " ").toLowerCase().trim().split(" ");
const titles = new Set(["sir", "dame", "lord", "lady", "baroness", "dr", "professor", "the", "rt", "hon", "obe", "cbe", "mbe", "of"]);
// "Lord Parker" has no first name to drop, so a single remaining word is the surname.
const surnames = (name) => { const rest = words(name).filter((word) => !titles.has(word)); return rest.length > 1 ? rest.slice(1) : rest; };

export function parsePrinted(value) {
  const text = String(value ?? "").replace(/[£$€,\s]/g, "").replace(/(?<=\d)[a-z]?p$/i, "");
  if (/^(?:-|–|—|nil|n\/a|zero|)$/i.test(text)) return 0;
  const match = text.match(/^\(?-?(\d+(?:\.\d+)?)\)?$/);
  if (!match) return null;
  return /^[(-]/.test(text) ? -Number(match[1]) : Number(match[1]);
}

export function candidatePages(pages) {
  const ranked = pages.map((text, index) => {
    const body = flat(text);
    const hits = (pattern) => (body.match(pattern) || []).length;
    const numbers = hits(new RegExp(`(?:^| )${money}(?= |$)`, "g"));
    const score = 6 * Math.min(3, hits(/single (?:total )?figure/gi)) + 3 * Math.min(2, hits(/\(?audited\)?/gi)) +
      3 * Math.min(2, hits(/non-executive directors?['’]? (?:fees|remuneration)/gi)) + 4 * Math.min(2, hits(/pay ratio/gi)) +
      2 * Math.min(3, hits(/annual bonus|LTIP|taxable benefits/gi)) + Math.min(4, numbers / 15);
    return { page: index + 1, score };
  }).filter((item) => item.score >= 10).sort((a, b) => b.score - a.score);
  // Tables often run on to the next page, so keep the page after each of the best ones.
  const chosen = new Set();
  for (const { page } of ranked) {
    if (chosen.size >= 14) break;
    chosen.add(page);
    if (page < pages.length && chosen.size < 8) chosen.add(page + 1);
  }
  return [...chosen].sort((a, b) => a - b);
}

function printedOnPage(printed, page, footnote = "") {
  const digits = String(printed).replace(/[£$€\s()-]/g, "");
  // Codex writes "0" for a dash, so a zero can't be looked up. The total check still catches a wrong one.
  if (!/[1-9]/.test(digits)) return true;
  const escaped = digits.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(?<![\\d.,])${escaped}${footnote}(?![\\d]|[.,]\\d)`).test(page);
}

// Banks pay part of fixed pay in shares, on top of base salary.
const fixedAllowance = /fixed (?:pay|share) (?:allowance|award)/i;

export function verifyExtraction(result, pages) {
  const accepted = [];
  const problems = [];
  for (const row of result.rows) {
    const unit = Number(row.unit);
    const label = `${row.name} ${row.year}`;
    const reject = (reason) => problems.push(`${label}: ${reason}`);
    const page = pages[row.page - 1];
    if (!page) { reject("page does not exist"); continue; }
    if (![1, 1000, 1000000].includes(unit)) { reject("unknown unit"); continue; }
    const nearby = flat([pages[row.page - 2], page, pages[row.page]].join(" "));
    const nearbyWords = new Set(words(nearby));
    // A footnote letter can be stuck to the surname ("Chisholmg").
    const named = (word) => nearbyWords.has(word) || (word.length > 4 && [..."abcdefghijkl"].some((mark) => nearbyWords.has(word + mark)));
    if (!surnames(row.name).some(named)) { reject("name is not on the page"); continue; }
    const missing = [...row.components.map((item) => item.printed), row.total_printed].filter((value) => !printedOnPage(value, page));
    // A footnote mark can be stuck to the figure ("3575" for 357 with note 5). Allow that only when the parts add up exactly.
    const values = row.components.map((item) => parsePrinted(item.printed));
    const exact = Math.abs(values.reduce((sum, value) => sum + value, 0) - parsePrinted(row.total_printed)) < 0.001;
    const absent = missing.filter((value) => !(exact && value !== row.total_printed && printedOnPage(value, page, "[1-9]")));
    if (absent.length) { reject(`not on page ${row.page}: ${absent.join(", ")}`); continue; }
    const parts = row.components.map((item) => ({ bucket: item.bucket === "salary" && fixedAllowance.test(item.label) ? "pension_benefits_other" : item.bucket, value: parsePrinted(item.printed) }));
    const total = parsePrinted(row.total_printed);
    if (total == null || parts.some((item) => item.value == null)) { reject("unreadable number"); continue; }
    if (!row.components.length) { reject("no components"); continue; }
    const sum = parts.reduce((value, item) => value + item.value, 0);
    const step = Math.max(...row.components.map((item) => 10 ** -(String(item.printed).split(".")[1]?.replace(/\D/g, "").length || 0)));
    if (Math.abs(sum - total) > step * (row.components.length / 2 + 1)) { reject(`parts add up to ${sum}, total is ${total}`); continue; }
    if (total * unit > 60_000_000 || (total && total * unit < 500)) { reject(`implausible total ${total} x ${unit}`); continue; }
    const bucket = (name) => {
      const items = parts.filter((item) => item.bucket === name);
      return items.length ? Math.round(items.reduce((value, item) => value + item.value, 0) * unit) : null;
    };
    if (total === 0) continue; // Not on the board that year.
    accepted.push({ name: row.name, role: row.role, type: row.type, year: row.year, page: row.page, partYear: row.part_year_note || null,
      salary: bucket("salary"), bonus: bucket("bonus"), ltip: bucket("ltip"), pensionBenefits: bucket("pension_benefits_other"),
      fees: bucket("ned_fees"), total: Math.round(total * unit) });
  }
  return { accepted, problems };
}

const personKey = (row) => `${surnames(row.name).at(-1) || row.name}|${words(row.name).filter((word) => !titles.has(word))[0][0]}|${row.type}|${row.year}`;
const figures = ["salary", "bonus", "ltip", "pensionBenefits", "fees", "total"];

// Two separate readings of the same report. Only rows where both agree are kept.
export function agreeReadings(first, second) {
  const other = new Map(second.map((row) => [personKey(row), row]));
  const accepted = [];
  const problems = [];
  for (const row of first) {
    const match = other.get(personKey(row));
    other.delete(personKey(row));
    if (!match) { problems.push(`${row.name} ${row.year}: only in the first reading`); continue; }
    const differs = figures.filter((field) => (row[field] || 0) !== (match[field] || 0));
    if (differs.length) problems.push(`${row.name} ${row.year}: readings differ on ${differs.map((field) => `${field} ${row[field]} / ${match[field]}`).join(", ")}`);
    else accepted.push(row);
  }
  for (const row of other.values()) problems.push(`${row.name} ${row.year}: only in the second reading`);
  return { accepted, problems };
}
