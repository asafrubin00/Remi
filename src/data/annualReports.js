import { annualReports } from "./annualReports.generated.js";
import { normalizeDirectorNameKey } from "./governanceData.js";

// Adds the figures read from the latest annual report (scripts/uk-reports) to a company.
// A sourced manual figure for the same year stays, unless the report gives a different one.
export function applyAnnualReport(company, report = annualReports[company?.id]) {
  if (!report) return company;
  const people = new Map(company.directors.map((person) => [personKey(person), person]));

  for (const person of report.people) {
    const key = personKey(person);
    const existing = people.get(key);
    const years = { ...existing?.years };
    for (const [year, figures] of Object.entries(person.years)) {
      const current = years[year];
      if (current?.sourceUrl && current.source === "manual" && !figures.corrects) continue;
      years[year] = buildYear(person.type, figures, report);
    }
    const latest = Math.max(...Object.keys(years).map(Number));
    people.set(key, {
      ...existing,
      id: existing?.id || `${company.id}-${person.type === "executive" ? "exec" : "ned"}-${normalizeDirectorNameKey(person.name).replace(/ /g, "-")}`,
      name: person.name,
      role: person.role,
      type: person.type,
      source: years[latest].source,
      sourceUrl: years[latest].sourceUrl,
      payRatio: years[latest].payRatio ?? null,
      sayOnPayPct: years[latest].sayOnPayPct ?? null,
      lastUpdated: years[latest].lastUpdated,
      years
    });
  }

  // The report lists everyone who served in its year, so someone missing from it has left.
  // report.gaps names people who are in the report but whose figures couldn't be read.
  const reportYear = Number(report.yearEnd.slice(0, 4));
  const listed = new Set(report.people.filter((person) => person.years[reportYear]).map((person) => person.type));
  const gaps = new Set((report.gaps || []).map(normalizeDirectorNameKey));
  for (const [key, person] of people) {
    const latest = Math.max(...Object.keys(person.years || {}).map(Number));
    if (!listed.has(person.type) || latest >= reportYear || gaps.has(normalizeDirectorNameKey(person.name)) || /^(?:former|ex-)/i.test(person.role || "")) continue;
    people.set(key, { ...person, role: person.role ? `Former ${person.role}` : "Former director" });
  }

  return {
    ...company,
    currency: report.currency,
    directors: [...people.values()],
    sayOnPayPct: report.vote?.pct ?? null,
    lastUpdated: report.checkedAt,
    scrape: { status: "verified", source: "annual-report", jurisdiction: "UK", message: `Read from the annual report for the year ended ${report.yearEnd}.` }
  };
}

function buildYear(type, figures, report) {
  const isReportYear = figures.year === Number(report.yearEnd.slice(0, 4));
  return {
    currency: report.currency,
    baseSalary: figures.salary ?? null,
    annualBonus: figures.bonus ?? null,
    ltip: figures.ltip ?? null,
    pensionBenefits: figures.pensionBenefits ?? null,
    ...(type === "non-executive" ? { nedFees: figures.fees ?? null } : {}),
    totalCompensation: figures.total,
    payRatio: figures.payRatio ?? null,
    sayOnPayPct: isReportYear ? report.vote?.pct ?? null : null,
    partYear: figures.partYear ?? null,
    source: "annual-report",
    // A web page, such as a Form 20-F on sec.gov, has no PDF page to jump to.
    sourceUrl: /\.html?$/i.test(report.sourceUrl) ? report.sourceUrl : `${report.sourceUrl}#page=${figures.page}`,
    page: figures.page,
    lastUpdated: report.checkedAt
  };
}

function personKey(person) {
  return `${person.type}:${normalizeDirectorNameKey(person.name)}`;
}
