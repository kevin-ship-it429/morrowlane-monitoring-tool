// Reads the source tabs (from a Google Sheet or an .xlsx workbook) and
// normalizes them into one data model. No calculations happen here beyond
// cleaning: KPI math lives in metrics.js.
(function () {
  'use strict';

  // ---------- limits ----------
  // A real Morrowlane workbook is about 25 KB with a few hundred rows; these
  // caps are far above that but stop a corrupt or hostile file from freezing the page.
  const LIMITS = {
    fileBytes: 15 * 1024 * 1024,   // .xlsx file (compressed)
    entries: 500,                  // files inside the .xlsx zip
    entryBytes: 20 * 1024 * 1024,  // one decompressed part
    totalBytes: 60 * 1024 * 1024,  // all decompressed parts together
    sheets: 50,
    rows: 10000,                   // per tab
    cols: 200,                     // per row
  };
  const MB = n => `${Math.round(n / 1024 / 1024)} MB`;

  // Errors the reader raises on purpose carry a message written for the user.
  class WorkbookError extends Error {}
  WorkbookError.prototype.name = 'WorkbookError';
  const fail = msg => { throw new WorkbookError(msg); };
  const NOT_XLSX = 'This file could not be read as an Excel workbook (.xlsx). Save it from Excel or Google Sheets as .xlsx and try again.';

  // ---------- .xlsx reader (zip + XML, no libraries) ----------
  // Inflates a raw-deflate stream, stopping as soon as the output passes `max` bytes.
  async function inflateRaw(bytes, max) {
    const reader = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader();
    const chunks = [];
    let total = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > max) { await reader.cancel(); fail(`The workbook is too large to read here (a part expands past ${MB(max)}).`); }
      chunks.push(value);
    }
    const out = new Uint8Array(total);
    let o = 0;
    for (const c of chunks) { out.set(c, o); o += c.byteLength; }
    return out;
  }

  function unzip(buf) {
    const len = buf.byteLength;
    if (len < 22) fail(NOT_XLSX);
    if (len > LIMITS.fileBytes) fail(`The workbook is ${MB(len)}; the limit is ${MB(LIMITS.fileBytes)}.`);
    const dv = new DataView(buf);
    const u8 = new Uint8Array(buf);
    const inside = (start, size) => Number.isInteger(start) && start >= 0 && size >= 0 && start + size <= len;
    // End of central directory: last 22 bytes, plus up to 64 KB of comment.
    let eocd = -1;
    for (let i = len - 22; i >= Math.max(0, len - 22 - 65535); i--) {
      if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
    }
    if (eocd < 0) fail(NOT_XLSX);
    const count = dv.getUint16(eocd + 10, true);
    if (count > LIMITS.entries) fail(`The workbook holds ${count} internal files; the limit is ${LIMITS.entries}.`);
    let p = dv.getUint32(eocd + 16, true);
    const files = new Map();
    const dec = new TextDecoder();
    for (let n = 0; n < count; n++) {
      if (!inside(p, 46) || dv.getUint32(p, true) !== 0x02014b50) fail(NOT_XLSX);
      const method = dv.getUint16(p + 10, true);
      const csize = dv.getUint32(p + 20, true);
      const usize = dv.getUint32(p + 24, true);
      const nameLen = dv.getUint16(p + 28, true);
      const extraLen = dv.getUint16(p + 30, true);
      const commentLen = dv.getUint16(p + 32, true);
      const local = dv.getUint32(p + 42, true);
      if (!inside(p + 46, nameLen + extraLen + commentLen)) fail(NOT_XLSX);
      const name = dec.decode(u8.subarray(p + 46, p + 46 + nameLen));
      if (!inside(local, 30) || dv.getUint32(local, true) !== 0x04034b50) fail(NOT_XLSX);
      const start = local + 30 + dv.getUint16(local + 26, true) + dv.getUint16(local + 28, true);
      if (!inside(start, csize)) fail(NOT_XLSX);
      if (method !== 0 && method !== 8) fail(NOT_XLSX);
      files.set(name, { method, usize, raw: u8.subarray(start, start + csize) });
      p += 46 + nameLen + extraLen + commentLen;
    }
    let used = 0;
    return {
      async text(name) {
        const f = files.get(name);
        if (!f) return null;
        if (f.usize > LIMITS.entryBytes) fail(`The workbook is too large to read here (a part expands past ${MB(LIMITS.entryBytes)}).`);
        const bytes = f.method === 0 ? f.raw : await inflateRaw(f.raw, LIMITS.entryBytes);
        used += bytes.byteLength;
        if (used > LIMITS.totalBytes) fail(`The workbook is too large to read here (more than ${MB(LIMITS.totalBytes)} of data).`);
        return dec.decode(bytes);
      },
    };
  }

  function xml(s, part) {
    if (typeof s !== 'string') fail(`${NOT_XLSX} (${part} is missing.)`);
    const doc = new DOMParser().parseFromString(s, 'application/xml');
    if (doc.getElementsByTagName('parsererror').length) fail(`${NOT_XLSX} (${part} is damaged.)`);
    return doc;
  }
  // "AB12" -> 27. Returns -1 for a missing or malformed reference.
  const colIndex = ref => {
    const m = /^([A-Z]{1,3})\d*$/.exec(String(ref || ''));
    if (!m) return -1;
    let n = 0;
    for (const c of m[1]) n = n * 26 + (c.charCodeAt(0) - 64);
    return n - 1;
  };

  async function parseWorkbook(buf) {
    const zip = unzip(buf);
    const shared = [];
    const sst = await zip.text('xl/sharedStrings.xml');
    if (sst) for (const si of xml(sst, 'Shared strings').getElementsByTagName('si')) {
      shared.push([...si.getElementsByTagName('t')].map(t => t.textContent).join(''));
    }
    const wb = xml(await zip.text('xl/workbook.xml'), 'The workbook index');
    const rels = xml(await zip.text('xl/_rels/workbook.xml.rels'), 'The workbook links');
    const relTarget = new Map();
    for (const r of rels.getElementsByTagName('Relationship')) relTarget.set(r.getAttribute('Id'), r.getAttribute('Target'));
    const sheetEls = [...wb.getElementsByTagName('sheet')];
    if (sheetEls.length > LIMITS.sheets) fail(`The workbook has ${sheetEls.length} tabs; the limit is ${LIMITS.sheets}.`);
    const sheets = new Map();
    for (const s of sheetEls) {
      const rid = s.getAttribute('r:id') || s.getAttributeNS('http://schemas.openxmlformats.org/officeDocument/2006/relationships', 'id');
      const tabName = s.getAttribute('name') || '';
      let target = String(relTarget.get(rid) || '').replace(/^\//, '');
      if (!target) fail(`${NOT_XLSX} (The "${tabName}" tab has no data part.)`);
      if (!target.startsWith('xl/')) target = 'xl/' + target;
      const doc = xml(await zip.text(target), `The "${tabName}" tab`);
      const rows = [];
      let nextRow = 0;
      for (const row of doc.getElementsByTagName('row')) {
        const rAttr = Number(row.getAttribute('r'));
        const r = Number.isInteger(rAttr) && rAttr >= 1 ? rAttr - 1 : nextRow;
        if (r >= LIMITS.rows) fail(`The "${tabName}" tab is longer than the ${LIMITS.rows.toLocaleString('en-US')}-row limit.`);
        nextRow = r + 1;
        const cells = [];
        let nextCol = 0;
        for (const c of row.getElementsByTagName('c')) {
          const ci = colIndex(c.getAttribute('r'));
          const col = ci >= 0 ? ci : nextCol;
          if (col >= LIMITS.cols) fail(`The "${tabName}" tab is wider than the ${LIMITS.cols}-column limit.`);
          nextCol = col + 1;
          const t = c.getAttribute('t');
          const v = c.getElementsByTagName('v')[0];
          let val = null;
          if (t === 's') val = v ? (shared[Number(v.textContent)] ?? null) : null;
          else if (t === 'inlineStr') val = [...c.getElementsByTagName('t')].map(x => x.textContent).join('');
          else if (t === 'str') val = v ? v.textContent : null;
          else if (t === 'b') val = v ? v.textContent === '1' : null;
          else val = v && v.textContent !== '' ? Number(v.textContent) : null;
          cells[col] = val;
        }
        rows[r] = cells;
      }
      sheets.set(tabName, Array.from(rows, r => r || []));
    }
    return sheets;
  }

  // Any unexpected failure inside the reader becomes one plain message.
  async function readWorkbook(buf) {
    try {
      return await parseWorkbook(buf);
    } catch (e) {
      if (e instanceof WorkbookError) throw e;
      console.error(e);
      throw new WorkbookError(NOT_XLSX);
    }
  }

  // Reads a fetch response body, stopping once it passes `max` bytes.
  async function readCapped(res, max) {
    const declared = Number(res.headers.get('content-length'));
    if (declared > max) fail(`The Google Sheet download is ${MB(declared)}; the limit is ${MB(max)}.`);
    if (!res.body) {
      const buf = await res.arrayBuffer();
      if (buf.byteLength > max) fail(`The Google Sheet download is larger than ${MB(max)}.`);
      return buf;
    }
    const reader = res.body.getReader();
    const chunks = [];
    let total = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > max) { await reader.cancel(); fail(`The Google Sheet download is larger than ${MB(max)}.`); }
      chunks.push(value);
    }
    const out = new Uint8Array(total);
    let o = 0;
    for (const c of chunks) { out.set(c, o); o += c.byteLength; }
    return out.buffer;
  }

  const SHARE_HINT = 'Check your internet connection and try again. If it keeps failing, the Google Sheet may no longer be shared as "Anyone with the link can view".';

  // ---------- Google Sheet reader ----------
  // Downloads the whole Sheet as .xlsx and reads it like the local workbook.
  // (The per-tab CSV feed drops header text in numeric columns and silently
  // returns the first tab when a tab name is missing, so it is not used.)
  async function readGoogleSheet(id, signal) {
    const url = `https://docs.google.com/spreadsheets/d/${encodeURIComponent(id)}/export?format=xlsx`;
    let res;
    try { res = await fetch(url, { cache: 'no-store', signal }); } catch (e) {
      if (e && e.name === 'AbortError') throw e;
      fail(`Could not reach the Google Sheet. ${SHARE_HINT}`);
    }
    if (!res.ok) fail(`The Google Sheet could not be downloaded (error ${res.status}). ${SHARE_HINT}`);
    const buf = await readCapped(res, LIMITS.fileBytes);
    const u = new Uint8Array(buf, 0, Math.min(2, buf.byteLength));
    if (buf.byteLength < 22 || u[0] !== 0x50 || u[1] !== 0x4b) fail(`The Google Sheet did not send a workbook. ${SHARE_HINT}`);
    return readWorkbook(buf);
  }

  // ---------- cleaning helpers ----------
  // Market names become keys of lookup objects, so they are checked before use:
  // a Map for aliases, prototype-free objects for per-market data, own-key checks,
  // and a name rule that also rejects reserved property names.
  const MARKET_ALIASES = new Map([['mpls.', 'Minneapolis'], ['mpls', 'Minneapolis'], ['chi', 'Chicago'], ['atx', 'Austin'], ['den', 'Denver']]);
  const VALID_MARKET = /^[A-Za-z][A-Za-z .'-]{0,40}$/;
  const RESERVED_NAMES = new Set(['__proto__', 'constructor', 'prototype']);
  const isValidMarket = s => VALID_MARKET.test(s) && !RESERVED_NAMES.has(s.toLowerCase());
  const clip = (s, n = 60) => (s.length > n ? s.slice(0, n) + '…' : s);

  function toNum(v) {
    if (v === null || v === undefined || v === '') return null;
    if (typeof v === 'number') return Number.isFinite(v) ? v : null;
    const n = Number(String(v).replace(/[%,$\s]/g, ''));
    return Number.isFinite(n) ? n : null;
  }

  const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
  function toMonthKey(v) {
    if (v === null || v === undefined || v === '') return null;
    if (typeof v === 'number' || /^\d+(\.\d+)?$/.test(String(v))) {
      const d = new Date(Date.UTC(1899, 11, 30) + Number(v) * 86400000); // Excel serial date
      return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
    }
    const s = String(v).trim();
    let m = s.match(/^(\d{4})-(\d{1,2})/);
    if (m) return `${m[1]}-${m[2].padStart(2, '0')}`;
    m = s.match(/^(\d{1,2})\/\d{1,2}\/(\d{4})/);
    if (m) return `${m[2]}-${m[1].padStart(2, '0')}`;
    m = s.match(/^([A-Za-z]{3})[a-z]*\.?\s+(\d{4})/);
    if (m && MONTHS.includes(m[1].toLowerCase())) return `${m[2]}-${String(MONTHS.indexOf(m[1].toLowerCase()) + 1).padStart(2, '0')}`;
    const d = new Date(s);
    return isNaN(d) ? null : `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
  }

  // Find the header row (first row whose first cell is "Market") and map columns by name.
  function table(rows, tabName, wanted) {
    const h = rows.findIndex(r => r && String(r[0] || '').trim().toLowerCase() === 'market');
    if (h < 0) throw new WorkbookError(`The "${tabName}" tab has no header row starting with "Market".`);
    const header = rows[h].map(c => String(c || '').toLowerCase());
    const cols = {};
    for (const [key, test] of Object.entries(wanted)) {
      const i = header.findIndex(test);
      if (i < 0) throw new WorkbookError(`The "${tabName}" tab is missing a column for ${key}.`);
      cols[key] = i;
    }
    const out = [];
    for (let r = h + 1; r < rows.length; r++) {
      const row = rows[r] || [];
      if (row.every(c => c === null || c === undefined || c === '')) continue;
      const rec = { _row: r + 1 };
      for (const [key, i] of Object.entries(cols)) rec[key] = row[i] ?? null;
      out.push(rec);
    }
    return { rows: out, headerRow: h, preamble: rows.slice(0, h) };
  }

  const has = (...words) => c => words.every(w => c.includes(w));

  function normalize(sheets, tabs) {
    const issues = [];
    const tab = name => {
      if (!sheets.has(name)) throw new WorkbookError(`The workbook has no "${name}" tab.`);
      return sheets.get(name);
    };
    const marketName = (raw, where) => {
      const s = String(raw ?? '').trim();
      if (!s) return null;
      const alias = MARKET_ALIASES.get(s.toLowerCase());
      if (alias) {
        issues.push({ level: 'warn', area: 'Labels', text: `${where} labels ${alias} as "${s}". Mapped to ${alias}; correct the label at source.` });
        return alias;
      }
      if (!isValidMarket(s)) {
        issues.push({ level: 'error', area: 'Market names', text: `${where}: "${clip(s)}" is not a valid market name, so the row is ignored. Market names start with a letter and use letters, spaces, periods, apostrophes and hyphens (up to 41 characters).` });
        return null;
      }
      return s;
    };

    // Monthly Performance
    const perfT = table(tab(tabs.performance), tabs.performance, {
      market: c => c === 'market', month: c => c === 'month',
      received: has('received'), completed: has('completed'),
      res: has('resolution'), csat: has('satisfaction'), sla: has('sla'), repeat: has('repeat'),
    });
    const markets = [];
    const perf = Object.create(null);
    const monthSet = new Set();
    for (const r of perfT.rows) {
      const m = marketName(r.market, `${tabs.performance} row ${r._row}`);
      const key = toMonthKey(r.month);
      if (!m || !key) continue;
      if (!Object.hasOwn(perf, m)) { perf[m] = Object.create(null); markets.push(m); }
      monthSet.add(key);
      const rec = {
        received: toNum(r.received), completed: toNum(r.completed), res: toNum(r.res),
        csat: toNum(r.csat), sla: toNum(r.sla), repeat: toNum(r.repeat),
      };
      const labels = { received: 'Requests received', completed: 'Requests completed', res: 'Resolution time', csat: 'Client satisfaction', sla: 'SLA met %', repeat: 'Repeat issues' };
      for (const [k, label] of Object.entries(labels)) {
        if (rec[k] === null) issues.push({ level: 'warn', area: 'Blanks', text: `${m} ${monthLabel(key)}: ${label} is blank (${tabs.performance} row ${r._row}). Excluded from averages and flagged.` });
      }
      perf[m][key] = rec;
    }
    const months = [...monthSet].sort();

    // Goals
    const goalsT = table(tab(tabs.goals), tabs.goals, {
      market: c => c === 'market', fyCompleted: has('completed', 'goal'), fyVisits: has('site', 'goal'),
      completionTarget: has('completion', 'target'), resTarget: has('resolution'),
      csatTarget: has('satisfaction'), slaTarget: has('sla'), repeatMax: has('repeat'),
    });
    const goals = Object.create(null);
    for (const r of goalsT.rows) {
      if (String(r.market || '').trim().toLowerCase() === 'total') continue;
      const m = marketName(r.market, `${tabs.goals} row ${r._row}`);
      if (!m) continue;
      goals[m] = {
        fyCompleted: toNum(r.fyCompleted), fyVisits: toNum(r.fyVisits), completionTarget: toNum(r.completionTarget),
        resTarget: toNum(r.resTarget), csatTarget: toNum(r.csatTarget), slaTarget: toNum(r.slaTarget), repeatMax: toNum(r.repeatMax),
      };
    }
    for (const m of markets) if (!Object.hasOwn(goals, m)) issues.push({ level: 'error', area: 'Goals', text: `No goals row for ${m} on ${tabs.goals}.` });

    // Coordinator Activity (YTD log)
    const actSheet = tab(tabs.activity);
    const actT = table(actSheet, tabs.activity, {
      market: c => c === 'market', name: has('coordinator'), assigned: has('assigned'),
      completed: c => c.includes('completed') && c.includes('ytd') && !c.includes('sla'),
      fyGoal: has('completed', 'goal'), withinSla: has('within sla'), visits: c => c.includes('site visits') && c.includes('ytd'),
      visitsGoal: has('site visits', 'goal'), res: has('resolution'), csat: has('satisfaction (%)'),
    });
    let asOf = null;
    for (const row of actT.preamble) for (const c of row || []) {
      const m = String(c || '').match(/through\s+(\d{1,2})\/(\d{1,2})\/(\d{4})/i);
      if (m) asOf = `${m[3]}-${m[1].padStart(2, '0')}`;
    }
    const activity = actT.rows.filter(r => r.name).map(r => ({
      market: marketName(r.market, `${tabs.activity} row ${r._row}`), name: clip(String(r.name).trim(), 80),
      assigned: toNum(r.assigned), completed: toNum(r.completed), fyGoal: toNum(r.fyGoal), withinSla: toNum(r.withinSla),
      visits: toNum(r.visits), visitsGoal: toNum(r.visitsGoal), res: toNum(r.res), csat: toNum(r.csat),
    })).filter(r => r.market);
    if (!asOf) {
      asOf = months[months.length - 1];
      issues.push({ level: 'info', area: 'Activity Log', text: `No "through" date found on ${tabs.activity}; assumed it runs through ${monthLabel(asOf)}.` });
    }

    // Coordinator Monthly (optional tab)
    let coordMonthly = [];
    if (sheets.has(tabs.monthly)) {
      const cmT = table(sheets.get(tabs.monthly), tabs.monthly, {
        market: c => c === 'market', name: has('coordinator'), month: c => c === 'month',
        assigned: has('assigned'), completed: c => c === 'requests completed', withinSla: has('within sla'),
        visits: has('site visits'), res: has('resolution'), csat: has('satisfaction'), repeat: has('repeat'), status: has('status'),
      });
      coordMonthly = cmT.rows.filter(r => r.name).map(r => ({
        market: marketName(r.market, `${tabs.monthly} row ${r._row}`), name: String(r.name).trim(), month: toMonthKey(r.month),
        assigned: toNum(r.assigned), completed: toNum(r.completed), withinSla: toNum(r.withinSla), visits: toNum(r.visits),
        res: toNum(r.res), csat: toNum(r.csat), repeat: toNum(r.repeat), sample: String(r.status || '').toUpperCase() === 'SAMPLE',
      })).filter(r => r.market);
      // Rows marked SAMPLE are test values, not real data: they are ignored everywhere.
      const nSample = coordMonthly.filter(r => r.sample).length;
      coordMonthly = coordMonthly.filter(r => !r.sample);
      if (nSample) issues.push({ level: 'info', area: 'Sample data', text: `${nSample} rows on ${tabs.monthly} are marked SAMPLE (test values) and are ignored. Coordinator figures come from the ${tabs.activity} tab (year to date) only.` });
    }

    return { markets, months, perf, goals, activity: { asOf, rows: activity }, coordMonthly, issues };
  }

  function monthLabel(key, long) {
    if (!key) return '';
    const [y, m] = key.split('-').map(Number);
    return new Date(y, m - 1, 1).toLocaleString('en-US', { month: long ? 'long' : 'short', year: 'numeric' });
  }

  async function load(config, file, { signal } = {}) {
    let sheets, source;
    if (file) {
      if (file.size > LIMITS.fileBytes) fail(`"${clip(file.name)}" is ${MB(file.size)}; the limit is ${MB(LIMITS.fileBytes)}.`);
      sheets = await readWorkbook(await file.arrayBuffer());
      source = { kind: 'file', label: file.name };
    } else if (config.GOOGLE_SHEET_ID) {
      sheets = await readGoogleSheet(config.GOOGLE_SHEET_ID, signal);
      source = { kind: 'google', label: 'Google Sheet' };
    } else {
      const res = await fetch(encodeURI(config.LOCAL_WORKBOOK), { cache: 'no-store', signal });
      if (!res.ok) fail(`The test workbook could not be loaded (error ${res.status}). Use "Open workbook…" to choose a copy.`);
      sheets = await readWorkbook(await readCapped(res, LIMITS.fileBytes));
      source = { kind: 'local', label: decodeURIComponent(config.LOCAL_WORKBOOK.split('/').pop()) };
    }
    const data = normalize(sheets, config.TABS);
    data.source = { ...source, loadedAt: new Date() };
    return data;
  }

  window.MonitorData = { load, monthLabel, LIMITS, isValidMarket };
})();
