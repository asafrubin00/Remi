// Reads the short form used in readings.txt:
//   @company-id 2025-12-31 GBP 1000 ratio 69 p109
//   e p102 Tufan Erginbilgic | Chief Executive | 2025 s1432 b2996 o261 = 4689 | 2024 s1296 b2556 o261 = 4113
//   n p110 Dame Anita Frew | Chair | 2025 f702 o10 = 712 | 2024 f572 o7 = 579
// s salary, b bonus, l long-term, o pension, benefits and other, f non-executive fees.
// x1 after the page sets the unit for that line, for a table printed in whole pounds.
// `add` at the end of the company line adds these people to a Codex reading instead of replacing it.
// A year can end with a note in brackets, such as (Joined 1 May 2025).
const buckets = { s: "salary", b: "bonus", l: "ltip", o: "pension_benefits_other", f: "ned_fees" };
const printed = (value) => {
  const [whole, decimals] = value.replace("-", "").split(".");
  const text = whole.replace(/\B(?=(\d{3})+$)/g, ",") + (decimals ? `.${decimals}` : "");
  return value.startsWith("-") ? `(${text})` : text;
};

export function parseNotes(text) {
  const companies = new Map();
  let current = null;
  let unit = 1000;
  for (const [index, raw] of text.split("\n").entries()) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const fail = (reason) => { throw new Error(`readings.txt line ${index + 1}: ${reason}`); };
    const head = line.match(/^@(\S+) (\d{4}-\d\d-\d\d) ([A-Z]{3}) (\d+)(?: ratio ([\d.]+) p(\d+))?( add)?$/);
    if (head) {
      unit = Number(head[4]);
      current = { year_end: head[2], currency: head[3], rows: [], pay_ratio: head[5] ? { median: Number(head[5]), page: Number(head[6]) } : null, notes: null, ...(head[7] && { add: true }) };
      companies.set(head[1], current);
      continue;
    }
    const person = line.match(/^([en]) p(\d+)(?: x(\d+))? (.+)$/);
    if (!person || !current) fail("not understood");
    const [name, role, ...years] = person[4].split("|").map((part) => part.trim());
    for (const entry of years) {
      const parts = entry.match(/^(\d{4}) (.+?) = (-?[\d.]+)(?: \((.+)\))?$/);
      if (!parts) fail(`year not understood: ${entry}`);
      const components = parts[2].split(/\s+/).map((item) => {
        if (!buckets[item[0]] || !/^.-?\d+(\.\d+)?$/.test(item)) fail(`part not understood: ${item}`);
        return { label: item[0], printed: printed(item.slice(1)), bucket: buckets[item[0]] };
      });
      current.rows.push({ name, role, type: person[1] === "e" ? "executive" : "non-executive", year: Number(parts[1]), page: Number(person[2]), unit: Number(person[3] || unit),
        components, total_printed: printed(parts[3]), part_year_note: parts[4] || null });
    }
  }
  return companies;
}

// Puts typed rows into an existing reading. A typed row wins over a read one for the same person and year.
export function addToReading(reading, { add, rows, pay_ratio: ratio }) {
  const key = (row) => `${row.type}|${row.name}|${row.year}`;
  const typed = new Set(rows.map(key));
  return { ...reading, pay_ratio: ratio || reading.pay_ratio, rows: [...reading.rows.filter((row) => !typed.has(key(row))), ...rows] };
}
