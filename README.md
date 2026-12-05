# Morrowlane Service Performance Monitor

A monitoring dashboard for Morrowlane operations leadership. It answers three questions:

- Are markets on target?
- Which market needs support or investment?
- Which coordinators are Bonus Eligible, on Watch, or need support?

Morrowlane is fictional training data for a Vibe Coding class assignment.

## Data

The dashboard reads a Google Sheet (set in `config.js`) each time the page loads, on **Refresh data**, and every 5 minutes. The Sheet must be shared as "Anyone with the link can view". It is downloaded as .xlsx and needs these tabs:

- **Monthly Performance**: market measures by month (source of truth for market figures)
- **Coordinator Activity**: coordinator year-to-date totals
- **2026 Goals**: FY goals and service targets

**Open workbook…** reads a local copy of the workbook instead. If `GOOGLE_SHEET_ID` is empty, the page reads `LOCAL_WORKBOOK`.

There is no build step and no AI call; everything runs in the browser.

## Files

- `index.html`, `styles.css`: page and styling
- `config.js`: data source and tab names
- `js/data.js`: reads and cleans the workbook
- `js/metrics.js`: KPI rules, bands, coordinator status
- `js/chart.js`: trend charts
- `js/app.js`: page sections
- `serve.js`: local preview server (`node serve.js`, then open http://localhost:4173/dashboard/). It serves the parent folder so a local workbook next to `dashboard/` can be read.

## Deploy

Netlify serves this folder as a static site (`netlify.toml`).
