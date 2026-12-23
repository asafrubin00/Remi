const money = String.raw`\(?-?[£$€]?\d[\d,]*(?:\.\d+)?\)?`;
const flat = (value) => String(value).replace(/\s+/g, " ");
const nameKey = (value) => String(value).normalize("NFKD").replace(/[^\p{L} -]/gu, "").toLowerCase().trim().split(/\s+/).at(-1);

export function parsePrinted(value) {
  const text = String(value ?? "").replace(/[£$€,\s]/g, "").replace(/(?<=\d)[a-z]?p$/i, "");
  if (/^(?:-|–|—|nil|n\/a|zero|)$/i.test(text)) return 0;
  const match = text.match(/^\(?-?(\d+(?:\.\d+)?)\)?$/);
  if (!match) return null;
  return /^[(-]/.test(text) ? -Number(match[1]) : Number(match[1]);
}

export function candidatePages(pages) {
  return pages.map((text, index) => {
    const body = flat(text);
    const hits = (pattern) => (body.match(pattern) || []).length;
    const numbers = hits(new RegExp(`(?:^| )${money}(?= |$)`, "g"));
    const score = 6 * Math.min(3, hits(/single (?:total )?figure/gi)) + 3 * Math.min(2, hits(/\(?audited\)?/gi)) +
      3 * Math.min(2, hits(/non-executive directors?['’]? (?:fees|remuneration)/gi)) + 4 * Math.min(2, hits(/pay ratio/gi)) +
      2 * Math.min(3, hits(/annual bonus|LTIP|taxable benefits/gi)) + Math.min(4, numbers / 15);
    return { page: index + 1, score };
  }).filter((item) => item.score >= 10).sort((a, b) => b.score - a.score).slice(0, 18).map((item) => item.page).sort((a, b) => a - b);
}

function printedOnPage(printed, page) {
  const digits = String(printed).replace(/[£$€\s()-]/g, "");
  if (!/\d/.test(digits)) return true;
  const escaped = digits.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(?<![\\d.,])${escaped}(?![\\d]|[.,]\\d)`).test(page);
}

export function verifyExtraction(result, pages) {
  const accepted = [];
  const problems = [];
  const unit = Number(result.unit);
  for (const row of result.rows) {
    const label = `${row.name} ${row.year}`;
    const reject = (reason) => problems.push(`${label}: ${reason}`);
    const page = pages[row.page - 1];
    if (!page) { reject("page does not exist"); continue; }
    if (![1, 1000, 1000000].includes(unit)) { reject("unknown unit"); continue; }
    const nearby = flat([pages[row.page - 2], page, pages[row.page]].join(" ")).normalize("NFKD").toLowerCase();
    if (!nearby.includes(nameKey(row.name))) { reject("name is not on the page"); continue; }
    const missing = [...row.components.map((item) => item.printed), row.total_printed].filter((value) => !printedOnPage(value, page));
    if (missing.length) { reject(`not on page ${row.page}: ${missing.join(", ")}`); continue; }
    const parts = row.components.map((item) => ({ bucket: item.bucket, value: parsePrinted(item.printed) }));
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
    accepted.push({ name: row.name, role: row.role, type: row.type, year: row.year, page: row.page, partYear: row.part_year_note || null,
      salary: bucket("salary"), bonus: bucket("bonus"), ltip: bucket("ltip"), pensionBenefits: bucket("pension_benefits_other"),
      fees: bucket("ned_fees"), total: Math.round(total * unit) });
  }
  return { accepted, problems };
}
