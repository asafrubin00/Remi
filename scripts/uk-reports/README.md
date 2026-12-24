# UK annual report reader

Fills Remi's FTSE 100 pay data from the companies' own annual reports. It runs on a
computer signed in to Codex, not on Vercel, and uses no paid API key.

    node scripts/uk-reports/run.mjs find     # Codex finds each latest annual report and AGM vote
    node scripts/uk-reports/run.mjs fetch    # downloads the PDFs and turns them into text
    node scripts/uk-reports/run.mjs extract  # Codex reads the audited pay tables
    READING=2 node scripts/uk-reports/run.mjs extract  # optional second, separate reading
    node scripts/uk-reports/run.mjs notes    # instead of extract: uses readings.txt, no Codex
    node scripts/uk-reports/run.mjs votes    # looks for each vote in the AGM announcement
    node scripts/uk-reports/run.mjs verify   # checks every figure against the report text

Add company ids after the command to limit it, for example `run.mjs extract wpp diageo`.
Finished companies are skipped unless `FORCE=1` is set. Working files go to `UK_REPORTS_DIR`
(default `/tmp/remi-uk-reports`).

A figure is only accepted when the printed number is on the page Codex cites, and the parts of
each director's pay add up to the printed total, and, where there are two readings, both agree. Anything else is left out and listed as a gap.

Years are labelled by the calendar year in which the financial year ends.

BAT, Haleon, National Grid, Rio Tinto and Unilever come from their Form 20-F on sec.gov, a web page rather than a PDF.
`sec-pages.py` splits those by the page numbers printed in the report. Their tables are typed in `readings.txt`.
