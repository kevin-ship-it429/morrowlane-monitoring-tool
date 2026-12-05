// Reads the four source tabs (from a Google Sheet or an .xlsx workbook) and
// normalizes them into one data model. No calculations happen here beyond
// cleaning: KPI math lives in metrics.js.
(function () {
  'use strict';

  // ---------- .xlsx reader (zip + XML, no libraries) ----------
  async function inflateRaw(bytes) {
    const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
    return new Uint8Array(await new Response(stream).arrayBuffer());
  }

  async function unzip(buf) {
    const dv = new DataView(buf);
    const u8 = new Uint8Array(buf);
    let eocd = -1;
    for (let i = buf.byteLength - 22; i >= Math.max(0, buf.byteLength - 66000); i--) {
      if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
    }
    if (eocd < 0) throw new Error('Not a valid .xlsx file');
    const count = dv.getUint16(eocd + 10, true);
    let p = dv.getUint32(eocd + 16, true);
    const files = {};
    const dec = new TextDecoder();
    for (let n = 0; n < count; n++) {
      const method = dv.getUint16(p + 10, true);
      const size = dv.getUint32(p + 20, true);
      const nameLen = dv.getUint16(p + 28, true);
      const extraLen = dv.getUint16(p + 30, true);
      const commentLen = dv.getUint16(p + 32, true);
      const local = dv.getUint32(p + 42, true);
      const name = dec.decode(u8.subarray(p + 46, p + 46 + nameLen));
      const start = local + 30 + dv.getUint16(local + 26, true) + dv.getUint16(local + 28, true);
      const raw = u8.subarray(start, start + size);
      files[name] = { method, raw };
      p += 46 + nameLen + extraLen + commentLen;
    }
    return {
      async text(name) {
        const f = files[name];
        if (!f) return null;
        const bytes = f.method === 0 ? f.raw : await inflateRaw(f.raw);
        return dec.decode(bytes);
      },
    };
  }

  const xml = s => new DOMParser().parseFromString(s, 'application/xml');
  const colIndex = ref => {
    const letters = ref.replace(/[0-9]/g, '');
    let n = 0;
    for (const c of letters) n = n * 26 + (c.charCodeAt(0) - 64);
    return n - 1;
  };

  async function readWorkbook(buf) {
    const zip = await unzip(buf);
    const shared = [];
    const sst = await zip.text('xl/sharedStrings.xml');
    if (sst) for (const si of xml(sst).getElementsByTagName('si')) {
      shared.push([...si.getElementsByTagName('t')].map(t => t.textContent).join(''));
    }
    const wb = xml(await zip.text('xl/workbook.xml'));
    const rels = xml(await zip.text('xl/_rels/workbook.xml.rels'));
    const relTarget = {};
    for (const r of rels.getElementsByTagName('Relationship')) relTarget[r.getAttribute('Id')] = r.getAttribute('Target');
    const sheets = {};
    for (const s of wb.getElementsByTagName('sheet')) {
      const rid = s.getAttribute('r:id') || s.getAttributeNS('http://schemas.openxmlformats.org/officeDocument/2006/relationships', 'id');
      let target = relTarget[rid].replace(/^\//, '');
      if (!target.startsWith('xl/')) target = 'xl/' + target;
      const doc = xml(await zip.text(target));
      const rows = [];
      for (const row of doc.getElementsByTagName('row')) {
        const r = Number(row.getAttribute('r')) - 1;
        const cells = [];
        for (const c of row.getElementsByTagName('c')) {
          const t = c.getAttribute('t');
          const v = c.getElementsByTagName('v')[0];
          let val = null;
          if (t === 's') val = v ? shared[Number(v.textContent)] : null;
          else if (t === 'inlineStr') val = [...c.getElementsByTagName('t')].map(x => x.textContent).join('');
          else if (t === 'str') val = v ? v.textContent : null;
          else if (t === 'b') val = v ? v.textContent === '1' : null;
          else val = v && v.textContent !== '' ? Number(v.textContent) : null;
          cells[colIndex(c.getAttribute('r'))] = val;
        }
        rows[r] = cells;
      }
      sheets[s.getAttribute('name')] = Array.from(rows, r => r || []);
    }
    return sheets;
  }

  // ---------- Google Sheet reader ----------
  // Downloads the whole Sheet as .xlsx and reads it like the local workbook.
  // (The per-tab CSV feed drops header text in numeric columns and silently
  // returns the first tab when a tab name is missing, so it is not used.)
  async function readGoogleSheet(id) {
    const url = `https://docs.google.com/spreadsheets/d/${encodeURIComponent(id)}/export?format=xlsx`;
    let res;
    try { res = await fetch(url, { cache: 'no-store' }); } catch (e) {
      throw new Error('Could not reach Google Sheets. Check the internet connection, and that the Sheet is shared as "Anyone with the link can view".');
    }
    const buf = res.ok ? await res.arrayBuffer() : null;
    const isZip = buf && buf.byteLength > 4 && new Uint8Array(buf, 0, 2)[0] === 0x50 && new Uint8Array(buf, 0, 2)[1] === 0x4b;
    if (!isZip) throw new Error(`Could not read the Google Sheet (HTTP ${res.status}). Check the Sheet is shared as "Anyone with the link can view".`);
    return readWorkbook(buf);
  }

  // ---------- cleaning helpers ----------
  const MARKET_ALIASES = { 'mpls.': 'Minneapolis', 'mpls': 'Minneapolis', 'chi': 'Chicago', 'atx': 'Austin', 'den': 'Denver' };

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
    if (h < 0) throw new Error(`The "${tabName}" tab has no header row starting with "Market".`);
    const header = rows[h].map(c => String(c || '').toLowerCase());
    const cols = {};
    for (const [key, test] of Object.entries(wanted)) {
      const i = header.findIndex(test);
      if (i < 0) throw new Error(`The "${tabName}" tab is missing a column for ${key}.`);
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
      if (!sheets[name]) throw new Error(`The workbook has no "${name}" tab.`);
      return sheets[name];
    };
    const marketName = (raw, where) => {
      const s = String(raw || '').trim();
      const alias = MARKET_ALIASES[s.toLowerCase()];
      if (alias) {
        issues.push({ level: 'warn', area: 'Labels', text: `${where} labels ${alias} as "${s}". Mapped to ${alias}; correct the label at source.` });
        return alias;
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
    const perf = {};
    const monthSet = new Set();
    for (const r of perfT.rows) {
      const m = marketName(r.market, `${tabs.performance} row ${r._row}`);
      const key = toMonthKey(r.month);
      if (!m || !key) continue;
      if (!perf[m]) { perf[m] = {}; markets.push(m); }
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
    const goals = {};
    for (const r of goalsT.rows) {
      if (String(r.market || '').trim().toLowerCase() === 'total') continue;
      const m = marketName(r.market, `${tabs.goals} row ${r._row}`);
      goals[m] = {
        fyCompleted: toNum(r.fyCompleted), fyVisits: toNum(r.fyVisits), completionTarget: toNum(r.completionTarget),
        resTarget: toNum(r.resTarget), csatTarget: toNum(r.csatTarget), slaTarget: toNum(r.slaTarget), repeatMax: toNum(r.repeatMax),
      };
    }
    for (const m of markets) if (!goals[m]) issues.push({ level: 'error', area: 'Goals', text: `No goals row for ${m} on ${tabs.goals}.` });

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
      market: marketName(r.market, `${tabs.activity} row ${r._row}`), name: String(r.name).trim(),
      assigned: toNum(r.assigned), completed: toNum(r.completed), fyGoal: toNum(r.fyGoal), withinSla: toNum(r.withinSla),
      visits: toNum(r.visits), visitsGoal: toNum(r.visitsGoal), res: toNum(r.res), csat: toNum(r.csat),
    }));
    if (!asOf) {
      asOf = months[months.length - 1];
      issues.push({ level: 'info', area: 'Activity Log', text: `No "through" date found on ${tabs.activity}; assumed it runs through ${monthLabel(asOf)}.` });
    }

    // Coordinator Monthly (optional tab)
    let coordMonthly = [];
    if (sheets[tabs.monthly]) {
      const cmT = table(sheets[tabs.monthly], tabs.monthly, {
        market: c => c === 'market', name: has('coordinator'), month: c => c === 'month',
        assigned: has('assigned'), completed: c => c === 'requests completed', withinSla: has('within sla'),
        visits: has('site visits'), res: has('resolution'), csat: has('satisfaction'), repeat: has('repeat'), status: has('status'),
      });
      coordMonthly = cmT.rows.filter(r => r.name).map(r => ({
        market: marketName(r.market, `${tabs.monthly} row ${r._row}`), name: String(r.name).trim(), month: toMonthKey(r.month),
        assigned: toNum(r.assigned), completed: toNum(r.completed), withinSla: toNum(r.withinSla), visits: toNum(r.visits),
        res: toNum(r.res), csat: toNum(r.csat), repeat: toNum(r.repeat), sample: String(r.status || '').toUpperCase() === 'SAMPLE',
      }));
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

  async function load(config, file) {
    let sheets, source;
    if (file) {
      sheets = await readWorkbook(await file.arrayBuffer());
      source = { kind: 'file', label: file.name };
    } else if (config.GOOGLE_SHEET_ID) {
      sheets = await readGoogleSheet(config.GOOGLE_SHEET_ID);
      source = { kind: 'google', label: 'Google Sheet' };
    } else {
      const res = await fetch(encodeURI(config.LOCAL_WORKBOOK), { cache: 'no-store' });
      if (!res.ok) throw new Error(`Could not load the workbook at ${config.LOCAL_WORKBOOK} (HTTP ${res.status}).`);
      sheets = await readWorkbook(await res.arrayBuffer());
      source = { kind: 'local', label: decodeURIComponent(config.LOCAL_WORKBOOK.split('/').pop()) };
    }
    const data = normalize(sheets, config.TABS);
    data.source = { ...source, loadedAt: new Date() };
    return data;
  }

  window.MonitorData = { load, monthLabel };
})();
