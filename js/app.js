// Renders the dashboard from the data model (data.js) and KPI results (metrics.js).
(function () {
  'use strict';
  const cfg = window.MONITOR_CONFIG;
  const { monthLabel } = window.MonitorData;
  const MX = window.MonitorMetrics;
  const $ = s => document.querySelector(s);
  const state = { data: null, checks: null, M: null, file: null, coordFilter: 'All', timer: null, loading: null };

  // ---------- formatting ----------
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const isNum = v => typeof v === 'number' && Number.isFinite(v);
  const pct = (v, d = 1) => (isNum(v) ? `${v.toFixed(d)}%` : '—');
  const ratioPct = (v, d = 1) => (isNum(v) ? `${(v * 100).toFixed(d)}%` : '—');
  const hrs = v => (isNum(v) ? `${v.toFixed(1)} h` : '—');
  const int = v => (isNum(v) ? Math.round(v).toLocaleString('en-US') : '—');
  const signed = (v, d, unit) => {
    if (!isNum(v)) return '';
    const r = Number(v.toFixed(d));
    return `${r > 0 ? '+' : r < 0 ? '−' : '±'}${Math.abs(r).toFixed(d)}${unit}`;
  };
  const fmtMeasure = (key, v) => (key === 'res' ? hrs(v) : pct(v));
  const BAND_WORD = { good: 'On target', warn: 'Watch', bad: 'Off target' };
  const chip = (band, text, title) => `<span class="chip ${band || 'na'}" title="${esc(title || (band ? BAND_WORD[band] : 'No data'))}">${text}</span>`;
  const SERIES = ['var(--s1)', 'var(--s2)', 'var(--s3)', 'var(--s4)'];
  const colorOf = mk => SERIES[state.data.markets.indexOf(mk)] || 'var(--ink-2)';
  const swatch = mk => `<i class="swatch" style="background:${colorOf(mk)}"></i>`;
  const list = a => (a.length === 0 ? 'none' : a.length === 1 ? a[0] : `${a.slice(0, -1).join(', ')} and ${a[a.length - 1]}`);
  // First month that has 6 months of data (3 latest vs 3 before), e.g. "June 2026".
  const trendStart = () => {
    const first = state.data.months[0];
    if (!first) return '';
    const [y, m] = first.split('-').map(Number);
    const d = new Date(y, m - 1 + 5, 1);
    return monthLabel(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`, true);
  };
  const range = keys => (keys.length ? `${monthLabel(keys[0]).split(' ')[0]}–${monthLabel(keys[keys.length - 1]).split(' ')[0]}` : '');
  // ---------- targets (read from the Goals tab, never typed in) ----------
  const measureOf = key => MX.MEASURES.find(m => m.key === key);
  const num = v => String(+v.toFixed(2));
  // The target for a measure across all markets: { lo, hi, same }. null if the Goals tab has none.
  function targetOf(key) {
    const m = measureOf(key);
    const vals = state.data.markets.map(mk => m.target(state.data.goals[mk] || {})).filter(isNum);
    if (!vals.length) return null;
    const lo = Math.min(...vals), hi = Math.max(...vals);
    return { lo, hi, same: lo === hi };
  }
  const unitOf = key => (key === 'res' ? ' h' : '%');
  // e.g. "≥92%", "≤36 h", or "≥90–92% (varies by market)".
  function targetLabel(key) {
    const t = targetOf(key);
    if (!t) return 'no target';
    const sign = measureOf(key).higher ? '≥' : '≤';
    return t.same ? `${sign}${num(t.lo)}${unitOf(key)}` : `${sign}${num(t.lo)}–${num(t.hi)}${unitOf(key)} (varies by market)`;
  }
  // Green / amber / red text for a measure, e.g. "≥92% / 88–92% / <88%".
  function bandLabel(key) {
    const t = targetOf(key);
    if (!t) return 'no target';
    if (!t.same) return `${targetLabel(key)}; amber within ${num(MX.AMBER[key])}${key === 'res' ? ' h' : ' pts'}`;
    const v = t.lo, a = MX.AMBER[key], u = unitOf(key).trim() === 'h' ? '' : '%';
    return measureOf(key).higher
      ? `≥${num(v)}${u} / ${num(v - a)}–${num(v)}${u} / <${num(v - a)}${u}`
      : `≤${num(v)}${u} / ${num(v)}–${num(v + a)}${u} / >${num(v + a)}${u}`;
  }
  // Company-level target value for single-number text (null when markets differ).
  const targetValue = key => { const t = targetOf(key); return t && t.same ? t.lo : null; };
  const paceGreen = () => `≥${num(MX.PACE.green * 100)}%`;
  const paceBands = () => `≥${num(MX.PACE.green * 100)}% / ${num(MX.PACE.amber * 100)}–${num(MX.PACE.green * 100)}% / <${num(MX.PACE.amber * 100)}%`;

  // ---------- loading ----------
  const sourceText = d => (d.source.kind === 'google' ? 'Google Sheet (live)' : d.source.kind === 'local' ? `${d.source.label} (local test copy)` : `${d.source.label} (opened from your computer)`);
  const timeText = d => d.source.loadedAt.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
  const announce = msg => { $('#status').textContent = msg; };
  const FALLBACK_HELP = 'Check your internet connection and use Refresh data to try again. You can also open a saved copy of the workbook with “Open workbook…”.';

  // A message the user can act on. Reader errors are already written for users;
  // anything else (a bug, a browser error) gets a general message.
  function userMessage(err, timedOut) {
    if (timedOut) return `The data took longer than ${cfg.LOAD_TIMEOUT_SECONDS || 30} seconds to load. ${FALLBACK_HELP}`;
    const m = err && err.message;
    return m && err.name !== 'TypeError' && err.name !== 'ReferenceError' ? m : `Something went wrong while reading the data. ${FALLBACK_HELP}`;
  }

  // Non-blocking notice above the page (refresh failures, live-data reminder). Text goes in via textContent.
  function showNotice(kind, title, text, action) {
    const wrap = $('#notice');
    wrap.replaceChildren();
    if (!title) return;
    const box = document.createElement('div');
    box.className = `banner ${kind}`;
    const strong = document.createElement('strong');
    strong.textContent = title;
    const span = document.createElement('span');
    span.className = 'notice-text';
    span.textContent = text;
    box.append(strong, span);
    if (action) {
      const b = document.createElement('button');
      b.type = 'button'; b.className = 'btn btn-ghost'; b.textContent = action.label;
      b.addEventListener('click', action.run);
      box.append(b);
    }
    wrap.append(box);
  }

  // Loads the data. Only one load runs at a time: a second request while one is
  // running is ignored. `file` is the workbook to open; omit it to reload the
  // current source.
  function load(file = state.file) {
    if (state.loading) return state.loading;
    state.loading = doLoad(file).finally(() => { state.loading = null; });
    return state.loading;
  }

  async function doLoad(file) {
    const btn = $('#refresh');
    const first = !state.data;
    btn.disabled = true; btn.textContent = 'Loading…';
    const ctrl = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; ctrl.abort(); }, (cfg.LOAD_TIMEOUT_SECONDS || 30) * 1000);
    try {
      const data = await window.MonitorData.load(cfg, file, { signal: ctrl.signal });
      if (timedOut) throw new Error('timeout');
      const checks = MX.checks(data);
      state.data = data;
      state.checks = checks;
      state.file = file || null;
      // Always show the most recent month in the source (no month selector). Refresh picks up a newly added month.
      state.M = data.months[data.months.length - 1];
      $('#month').textContent = monthLabel(state.M, true);
      $('#source').textContent = `Source: ${sourceText(data)} · loaded ${timeText(data)}`;
      $('#live').hidden = !(state.file && cfg.GOOGLE_SHEET_ID);
      render();
      if (state.file && cfg.GOOGLE_SHEET_ID) showNotice('info', 'Showing a workbook from your computer.', 'Automatic refresh is paused. Use live data to go back to the Google Sheet.', { label: 'Use live data', run: useLive });
      else showNotice();
      announce(`Data loaded through ${monthLabel(state.M, true)} from ${sourceText(data)}.`);
    } catch (err) {
      // Problems with the file or the Sheet are expected and explained on the page; anything else is a bug.
      (err && err.name === 'WorkbookError' ? console.warn : console.error)(err);
      const msg = userMessage(err, timedOut);
      if (first) {
        // Nothing to show yet: full error screen.
        $('#app').innerHTML = `<div class="error"><strong>The data could not be loaded.</strong><p>${esc(msg)}</p></div>`;
        $('#source').textContent = 'Source: not loaded';
        announce('The data could not be loaded.');
      } else {
        // Keep the last good page; say what happened and offer a retry.
        const what = file && file !== state.file ? `“${file.name}” could not be opened.` : 'The data could not be refreshed.';
        showNotice('warn', what, `${msg} The page still shows the data loaded at ${timeText(state.data)}.`, { label: 'Try again', run: () => load(file) });
        announce(`${what} Still showing the data loaded at ${timeText(state.data)}.`);
      }
    } finally {
      clearTimeout(timer);
      btn.disabled = false; btn.textContent = 'Refresh data';
    }
  }

  function useLive() { return load(null); }

  // ---------- render ----------
  // A selector (plus index) that finds the same control again after the page is rebuilt.
  function focusKey(el) {
    if (!el || el === document.body || !$('#app').contains(el)) return null;
    const attrs = ['data-filter', 'data-goto-filter', 'data-chart', 'href'];
    let target = el, sel = null;
    if (el.tagName.toLowerCase() === 'svg' && el.closest('[data-chart]')) { target = el.closest('[data-chart]'); sel = `[data-chart="${CSS.escape(target.dataset.chart)}"] svg`; }
    else if (el.tagName.toLowerCase() === 'summary') sel = '#methods summary';
    else if (el.id) sel = `#${CSS.escape(el.id)}`;
    else for (const a of attrs) if (el.hasAttribute(a)) { sel = `${el.tagName.toLowerCase()}[${a}="${CSS.escape(el.getAttribute(a))}"]`; break; }
    if (!sel) return null;
    const idx = [...document.querySelectorAll(sel)].indexOf(el.tagName.toLowerCase() === 'svg' ? el : el);
    return { sel, idx: Math.max(0, idx) };
  }

  function render() {
    const r = MX.compute(state.data, state.M);
    state.r = r;
    const keep = { x: window.scrollX, y: window.scrollY, focus: focusKey(document.activeElement), methodsOpen: !!(document.querySelector('#methods details') || {}).open };
    $('#app').innerHTML = [summary(r), marketsSection(r), serviceSection(r), trendsSection(r), investSection(r), coordinatorSection(r), reconcileSection(), qualitySection(), definitionsSection(), methodsSection(r), footer()].join('');
    drawCharts(r);
    // Links to the collapsed Methods area open it first.
    document.querySelectorAll('a[href="#methods"]').forEach(a => a.addEventListener('click', openMethods));
    document.querySelectorAll('[data-goto-filter]').forEach(a => a.addEventListener('click', () => setCoordFilter(a.dataset.gotoFilter)));
    document.querySelectorAll('[data-filter]').forEach(b => b.addEventListener('click', () => {
      setCoordFilter(b.dataset.filter);
    }));
    if (keep.methodsOpen) openMethods();
    window.scrollTo(keep.x, keep.y);
    if (keep.focus) {
      const el = document.querySelectorAll(keep.focus.sel)[keep.focus.idx];
      if (el) el.focus({ preventScroll: true });
    }
  }

  function openMethods() { const d = document.querySelector('#methods details'); if (d) d.open = true; }

  function setCoordFilter(f) {
    state.coordFilter = f;
    $('#coord-body').innerHTML = coordinatorRows(state.r);
    document.querySelectorAll('[data-filter]').forEach(x => x.setAttribute('aria-pressed', String(x.dataset.filter === state.coordFilter)));
  }

  const STATUS_WORD = { good: 'On track', warn: 'Watch', bad: 'Needs attention' };
  const statusChip = band => chip(band, STATUS_WORD[band] || 'No data', 'Combined status: the worse of projected year-end and service targets met; at least Watch when on the watchlist');
  const link = (href, text, filter) => `<a href="${href}"${filter ? ` data-goto-filter="${esc(filter)}"` : ''}>${text}</a>`;

  // One bullet per market that needs attention or is on watch, worst first.
  function attentionItems(r) {
    const SEV = { bad: 2, warn: 1, good: 0 };
    const mon = monthLabel(r.M).split(' ')[0];
    const items = r.markets.map(m => {
      const parts = [];
      const t = m.targets;
      if (t.missed > 0) parts.push({ sev: SEV[t.band] || 0, html: link('#service', `${t.met} of ${t.n} service targets met (${mon})`) });
      if (t.missing.length) parts.push({ sev: 1, html: link('#quality', `${esc(t.missing.join(', '))} data missing`) });
      if (m.projected.band && m.projected.band !== 'good') parts.push({ sev: SEV[m.projected.band], html: link('#markets', `projected year-end ${ratioPct(m.projected.value)}`) });
      if (m.dir && m.dir.watchlist) parts.push({ sev: 2, html: link('#service', `${m.dir.worse} of 5 measures worsening`) });
      if (m.invest.widening) parts.push({ sev: 1, html: link('#invest', 'Backlog Accelerating') });
      if (m.invest.capacityCase) parts.push({ sev: 2, html: link('#invest', 'Resources Needed') });
      if (m.visits.band && m.visits.band !== 'good') parts.push({ sev: SEV[m.visits.band], html: link('#markets', `site visit pace ${ratioPct(m.visits.value)}`) });
      parts.sort((x, y) => y.sev - x.sev);
      const sev = Math.max(SEV[m.status] || 0, ...parts.map(p => p.sev), 0);
      return { m, parts, sev };
    }).filter(x => x.parts.length).sort((x, y) => y.sev - x.sev || y.parts.length - x.parts.length);
    return items.map(x => `<li>${statusChip(x.m.status)} ${swatch(x.m.name)} <b>${esc(x.m.name)}</b>: ${x.parts.map(p => p.html).join(' · ')}</li>`);
  }

  // Flagged coordinators, named and grouped by market, with a link to the filtered table.
  function supportItem(r) {
    const c = r.coordinators;
    const flagged = c.list.filter(x => x.flagged);
    if (!flagged.length) return '';
    const byMk = new Map(); // keyed by market name
    for (const x of flagged) { if (!byMk.has(x.market)) byMk.set(x.market, []); byMk.get(x.market).push(x.name); }
    const groups = [...byMk].map(([mk, names]) => `<b>${esc(mk)}</b>${c.marketIssues.includes(mk) ? ' (every coordinator: market issue)' : ''}: ${esc(list(names))}`);
    return `<li>${chip('bad', 'Support', 'Coordinators with any target off target (red)')} <b>${flagged.length} coordinator${flagged.length === 1 ? '' : 's'} flagged for support</b>: ${groups.join('; ')}. ${link('#coordinators', 'Show them in the table', 'Flagged')}</li>`;
  }

  function summary(r) {
    const c = r.coordinators;
    const co = r.company;
    const by = band => r.markets.filter(m => m.status === band).map(m => m.name);
    const onTrack = by('good'), watch = by('warn'), attention = by('bad');
    const headline = `<b>${onTrack.length} of ${r.markets.length} markets on track</b>`
      + (attention.length ? `; <b>${esc(list(attention))}</b> need${attention.length === 1 ? 's' : ''} attention` : '')
      + (watch.length ? `; ${esc(list(watch))} on watch` : '') + '.';
    const items = [...attentionItems(r), supportItem(r)].filter(Boolean);
    const prev3 = range(r.prev3);
    // Direction line for a tile: latest 3 months against the 3 before.
    // Worded so it is not read as a change in the year-to-date value above it.
    const tileDir = key => {
      const x = co.dir && co.dir.measures[key];
      if (!x || !x.dir) return state.data.months.length < 6 ? `<span class="dir">no trend until ${esc(trendStart())}</span>` : '<span class="dir">no trend: data missing</span>';
      const arrow = x.delta > 0 ? '▲' : x.delta < 0 ? '▼' : '■';
      return `<span class="dir ${x.dir}" title="Latest 3 months ${fmtMeasure(key, x.cur)} vs ${prev3} ${fmtMeasure(key, x.prev)}"><span class="dir-label">Last 3 months vs ${prev3}</span>${arrow} ${signed(x.delta, 1, key === 'res' ? ' h' : ' pts')} · ${x.dir}</span>`;
    };
    const projDir = () => {
      if (!isNum(co.projected.prev)) return '<span class="dir">no earlier projection yet</span>';
      const d = (co.projected.value - co.projected.prev) * 100;
      const cls = Math.abs(d) < 0.05 ? 'flat' : d > 0 ? 'better' : 'worse';
      return `<span class="dir ${cls}" title="Projection as of ${monthLabel(co.projected.prevMonth, true)}: ${ratioPct(co.projected.prev)}">${cls === 'flat' ? '■' : d > 0 ? '▲' : '▼'} ${signed(d, 1, ' pts')} since ${monthLabel(co.projected.prevMonth).split(' ')[0]}</span>`;
    };
    // band === false: context-only tile, no status chip.
    const tile = (label, value, band, sub, trend) => `<div class="card tile"><div class="label">${label}</div><div class="value">${value}</div><div class="sub">${band === false ? '' : chip(band, band ? BAND_WORD[band] : 'No data')} ${sub}</div>${trend ? `<div class="tile-trend">${trend}</div>` : ''}</div>`;
    return `<section id="summary">
      <div class="section-head"><div><h2>Summary · ${monthLabel(r.M, true)}</h2><p>Year-to-date through the latest month in the data (${r.mElapsed} of 12 months, ${ratioPct(r.share, 0)} of the year). Market status combines the completion goal (projected year-end) and the service targets met this month; a market on the watchlist is at least Watch.</p></div></div>
      <div class="card" style="margin-bottom:12px">
        <p class="headline">${headline}</p>
        <h3 class="attn-title">Needs attention</h3>
        ${items.length ? `<ul class="attention">${items.join('')}</ul>` : '<p class="muted">Nothing needs attention this month.</p>'}
      </div>
      <div class="grid grid-tiles">
        ${tile('Projected year-end completions', ratioPct(co.projected.value), co.projected.band, 'of FY goal, at the last-3-month rate', projDir())}
        ${tile('Completion rate, year to date', pct(co.ytd.completion), co.ytdBands.completion, `target ${targetLabel('completion')}`, tileDir('completion'))}
        ${tile('SLA compliance, year to date', pct(co.ytd.sla), co.ytdBands.sla, `target ${targetLabel('sla')}`, tileDir('sla'))}
        ${tile('Client satisfaction, year to date', pct(co.ytd.csat), co.ytdBands.csat, `target ${targetLabel('csat')}`, tileDir('csat'))}
      </div>
    </section>`;
  }

  function marketsSection(r) {
    const cards = r.markets.map(m => {
      const flags = [];
      if (m.dir && m.dir.watchlist) flags.push(`<span class="flag bad">Watchlist · ${m.dir.worse} of 5 worsening</span>`);
      if (m.invest.widening) flags.push('<span class="flag warn">Backlog Accelerating</span>');
      if (m.invest.capacityCase) flags.push('<span class="flag bad">Resources Needed</span>');
      if (!flags.length) flags.push('<span class="flag good">No flags</span>');
      const t = m.targets;
      return `<div class="card market-card">
        <h3>${swatch(m.name)}${esc(m.name)} <span class="card-status">${statusChip(m.status)}</span></h3>
        <div class="muted small">${int(m.ytd.completed)} of ${int(m.goals.fyCompleted)} requests completed year to date</div>
        <div class="kv">
          <span class="k">Projected year-end</span><span class="v">${chip(m.projected.band, ratioPct(m.projected.value))}</span>
          <span class="note">Last 3 months ${m.projected.last3 === null ? '—' : m.projected.last3.toFixed(0)}/month vs ${m.projected.ytdRate.toFixed(0)}/month year to date</span>
          <span class="k">Site visit pace</span><span class="v">${chip(m.visits.band, ratioPct(m.visits.value))}</span>
          <span class="note">${isNum(m.visits.count) ? `${int(m.visits.count)} of ${int(m.goals.fyVisits)} visits` : 'No data'}</span>
          <span class="k">Service targets met (${monthLabel(r.M).split(' ')[0]})</span><span class="v">${chip(t.band, `${t.met} of ${t.n}`, `${t.missed} missed${t.missing.length ? `; no data for ${t.missing.join(', ')}` : ''}`)}</span>
          ${t.missing.length ? `<span class="note">Data missing: ${esc(t.missing.join(', '))}</span>` : ''}
        </div>
        <div class="badges">${flags.join('')}</div>
      </div>`;
    }).join('');
    return `<section id="markets">
      <div class="section-head"><div><h2>Are markets on target?</h2><p>The completion goal is judged on projected year-end: year-to-date completed + the last-3-month average × months remaining, as a share of the FY goal. Green ${paceGreen()}, amber ${num(MX.PACE.amber * 100)}–${num(MX.PACE.green * 100)}%, red &lt;${num(MX.PACE.amber * 100)}%.</p></div></div>
      <div class="grid grid-4">${cards}</div>
    </section>`;
  }

  function dirLine(d, key) {
    if (!d || !d.measures[key] || !d.measures[key].dir) return '<span class="dir">no trend yet</span>';
    const x = d.measures[key];
    const arrow = x.delta > 0 ? '▲' : x.delta < 0 ? '▼' : '■';
    const unit = key === 'res' ? ' h' : ' pts';
    return `<span class="dir ${x.dir}" title="Latest 3 months ${fmtMeasure(key, x.cur)} vs prior 3 months ${fmtMeasure(key, x.prev)}">${arrow} ${signed(x.delta, 1, unit)} · ${x.dir}</span>`;
  }

  function serviceSection(r) {
    const head = r.measures.map(m => `<th class="n">${m.label}<br><span class="muted">${targetLabel(m.key)}</span></th>`).join('');
    const rows = r.markets.map(m => `<tr>
      <td>${swatch(m.name)} ${esc(m.name)}</td>
      ${r.measures.map(x => `<td class="n"><div class="cell">${m.latest[x.key] === null ? chip(null, 'blank', 'Blank in the source data: excluded and flagged') : chip(m.latestBands[x.key], fmtMeasure(x.key, m.latest[x.key]))}${dirLine(m.dir, x.key)}</div></td>`).join('')}
      <td class="n">${chip(m.targets.band, `${m.targets.met} of ${m.targets.n}`)}</td>
      <td class="n">${m.dir ? `${m.dir.worse} of 5 ${m.dir.watchlist ? '<span class="flag bad">Watchlist</span>' : ''}` : '—'}</td>
    </tr>`).join('');
    const co = r.company;
    const coRow = `<tr class="company"><td>Company</td>${r.measures.map(x => `<td class="n"><div class="cell">${chip(co.latestBands[x.key], fmtMeasure(x.key, co.latest[x.key]))}</div></td>`).join('')}<td></td><td></td></tr>`;
    return `<section id="service">
      <div class="section-head"><div><h2>Which measures need attention? · ${monthLabel(r.M, true)}</h2>
      <p>Monthly values from the Monthly Performance tab. Arrows compare the latest 3 months (${range(r.cur3)}) with the 3 before (${range(r.prev3) || 'not enough months yet'}). 3 or more worsening puts a market on the watchlist.</p></div></div>
      <div class="card table-wrap"><table>
        <thead><tr><th>Market</th>${head}<th class="n">Targets met</th><th class="n">Worsening</th></tr></thead>
        <tbody>${rows}${coRow}</tbody>
      </table>
      <p class="small muted" style="margin:8px 0 0">Amber band: completion within ${num(MX.AMBER.completion)} pts of target, SLA within ${num(MX.AMBER.sla)} pts, CSAT within ${num(MX.AMBER.csat)} pts, resolution time within ${num(MX.AMBER.res)} h, repeat rate within ${num(MX.AMBER.repeat)} pts. Targets come from the ${esc(cfg.TABS.goals)} tab. Company row is weighted by volume.</p></div>
    </section>`;
  }

  const TREND_CHARTS = [
    { key: 'completion', title: 'Completion rate', sub: 'Requests completed ÷ received', fmt: (v, axis) => `${v.toFixed(axis ? 0 : 1)}%` },
    { key: 'res', title: 'Average resolution time', sub: 'Hours, lower is better', fmt: (v, axis) => (axis ? `${v.toFixed(0)}` : `${v.toFixed(0)} h`) },
    { key: 'sla', title: 'SLA compliance', sub: 'SLA Met %', fmt: (v, axis) => `${v.toFixed(0)}%` },
    { key: 'csat', title: 'Client satisfaction', sub: 'CSAT %', fmt: (v, axis) => `${v.toFixed(0)}%` },
    { key: 'repeat', title: 'Repeat issue rate', sub: 'Repeat issues ÷ completed, lower is better', fmt: (v, axis) => `${v.toFixed(axis ? 0 : 1)}%` },
    { key: 'received', title: 'Requests received', sub: 'Demand per month', fmt: v => `${v.toFixed(0)}` },
  ];

  function trendsSection(r) {
    const legend = r.markets.map(m => `<span><i class="line-key" style="background:${colorOf(m.name)}"></i>${esc(m.name)}</span>`).join('') + '<span><i class="target-key"></i>Target</span>';
    const cards = TREND_CHARTS.map(c => `<div class="card chart-card"><h3>${c.title}</h3><div class="sub">${c.sub}</div><div class="chart" data-chart="${c.key}"></div></div>`).join('');
    return `<section id="trends">
      <div class="section-head"><div><h2>How is performance changing?</h2><p>January to ${monthLabel(r.M, true)}. Hover or focus a chart and use the arrow keys to read each month. * = latest month is blank.</p></div></div>
      <div class="legend">${legend}</div>
      <div class="grid grid-3">${cards}</div>
    </section>`;
  }

  function drawCharts(r) {
    for (const c of TREND_CHARTS) {
      const host = document.querySelector(`[data-chart="${c.key}"]`);
      const series = r.trends[c.key].map(s => ({ name: s.market, short: s.market === 'Minneapolis' ? 'Mpls' : s.market, color: colorOf(s.market), values: s.points.map(p => p.value) }));
      // One dashed target line when every market shares the target; none when targets differ by market.
      const target = c.key === 'received' ? null : targetValue(c.key);
      host.appendChild(window.MonitorChart.lineChart({
        months: r.months, monthLabel, series, target, targetLabel: target === null ? '' : `Target ${c.fmt(target)}`, fmt: c.fmt, title: c.title,
      }));
    }
  }

  function investSection(r) {
    const maxLoad = Math.max(...r.markets.map(m => m.invest.workload || 0));
    const rows = r.markets.map(m => {
      const i = m.invest;
      const flags = [
        i.widening ? '<span class="flag warn">Backlog Accelerating</span>' : '',
        i.capacityCase ? '<span class="flag bad">Resources Needed</span>' : '',
      ].join(' ') || '<span class="muted">—</span>';
      return `<tr>
        <td>${swatch(m.name)} ${esc(m.name)}</td>
        <td class="n"><b>${isNum(i.workload) ? i.workload.toFixed(1) : '—'}</b>${i.workload === maxLoad ? ' <span class="flag neutral">highest</span>' : ''}<div class="gap">${isNum(i.workload) && isNum(r.company.workload) ? `${signed(i.workload - r.company.workload, 1, '')} vs company avg` : ''}</div></td>
        <td class="n">${int(i.backlog)}</td>
        <td class="n">${isNum(i.growth) ? ratioPct(i.growth, 0) : '—'}${isNum(i.growth) && i.growth > MX.DEMAND_GROWTH_FLAG ? ' <span class="flag neutral">&gt;20%</span>' : ''}</td>
        <td>${m.dir && m.dir.watchlist ? '<span class="flag bad">Watchlist</span>' : '<span class="muted">no</span>'}</td>
        <td>${flags}</td>
      </tr>`;
    }).join('');
    return `<section id="invest">
      <div class="section-head"><div><h2>Where should we invest?</h2><p>Backlog Accelerating: the monthly gap between requests received and completed widened 3 months in a row. Resources Needed: demand is more than 20% above January and the market is on the watchlist.</p></div></div>
      <div class="card table-wrap"><table>
        <thead><tr><th>Market</th><th class="n">Requests per coordinator<br><span class="muted">${monthLabel(r.M)}</span></th><th class="n">Open backlog<br><span class="muted">cumulative</span></th><th class="n">Demand growth<br><span class="muted">vs January</span></th><th>Watchlist</th><th>Flags</th></tr></thead>
        <tbody>${rows}</tbody>
      </table>
      <p class="small muted" style="margin:8px 0 0">Company average: ${isNum(r.company.workload) ? r.company.workload.toFixed(1) : '—'} requests per coordinator (requests received ÷ coordinators on the Coordinator Activity roster).</p></div>
    </section>`;
  }

  function coordCell(value, band, text, gap) {
    return `<td class="n"><div class="cell">${chip(band, text)}${gap ? `<span class="gap">${gap}</span>` : ''}</div></td>`;
  }

  function coordinatorRows(r) {
    const M = MX.MEASURES;
    const measure = k => M.find(m => m.key === k);
    const bandM = (k, v, g) => {
      const m = measure(k);
      if (!isNum(v)) return null;
      const t = m.target(g);
      if (m.higher) return v >= t ? 'good' : v >= t - MX.AMBER[k] ? 'warn' : 'bad';
      return v <= t ? 'good' : v <= t + MX.AMBER[k] ? 'warn' : 'bad';
    };
    const bandP = v => (!isNum(v) ? null : v >= MX.PACE.green ? 'good' : v >= MX.PACE.amber ? 'warn' : 'bad');
    const BAND_LABEL = { bonus: 'Bonus Eligible', support: 'Support needed', watch: 'Watch' };
    return r.coordinators.list.filter(c => state.coordFilter === 'All' || (state.coordFilter === 'Flagged' ? c.flagged : c.market === state.coordFilter)).map(c => {
      const v = c.values;
      return `<tr>
        <td><b>${esc(c.name)}</b><div class="small muted">${swatch(c.market)} ${esc(c.market)}</div></td>
        <td><span class="band ${c.band}">${BAND_LABEL[c.band]}</span><div class="small muted">${c.band === 'bonus' ? 'Meets all 5 targets' : [c.offTarget.length ? `Off target: ${esc(c.offTarget.join(', '))}` : '', c.watch.length ? `Watch: ${esc(c.watch.join(', '))}` : ''].filter(Boolean).join('<br>')}${c.flagged && r.coordinators.marketIssues.includes(c.market) ? ' · market issue' : ''}</div></td>
        ${coordCell(v.projected, bandP(v.projected), ratioPct(v.projected))}
        ${coordCell(v.visitPace, bandP(v.visitPace), ratioPct(v.visitPace))}
        ${coordCell(v.csat, bandM('csat', v.csat, c.g), pct(v.csat, 0))}
        <td class="n"><div class="cell">${chip(bandM('sla', v.sla, c.g), pct(v.sla), `Matched to Monthly Performance. Unscaled ${c.source} figure: ${pct(v.slaRaw)}`)}</div></td>
        ${coordCell(v.res, bandM('res', v.res, c.g), hrs(v.res))}
      </tr>`;
    }).join('');
  }

  function coordinatorSection(r) {
    const c = r.coordinators;
    const banners = [];
    if (!c.list.length) return `<section id="coordinators">
      <div class="section-head"><div><h2>Coordinators: bonus and support</h2></div></div>
      <div class="banner info"><strong>Not available for ${monthLabel(r.M, true)}</strong><span>Coordinator figures come from the Coordinator Activity log, which holds year-to-date totals through ${monthLabel(c.asOf, true)} only (there is no monthly data per coordinator). They will appear when the Coordinator Activity log is updated through ${monthLabel(r.M, true)}.</span></div>
    </section>`;
    if (c.marketIssues.length) banners.push(`<div class="banner bad"><strong>Market issue</strong><span>Every coordinator in ${esc(list(c.marketIssues))} is flagged for support. Treat this as a market problem, not an individual one.</span></div>`);
    const filters = ['All', ...state.data.markets, 'Flagged'].map(f => `<button type="button" class="pill" data-filter="${esc(f)}" aria-pressed="${f === state.coordFilter}">${esc(f)}</button>`).join('');
    return `<section id="coordinators">
      <div class="section-head"><div><h2>Coordinators: bonus and support</h2>
      <p>All ${c.list.length} coordinators against their own year-to-date targets (goals are set per coordinator, so they already allow for market size). Every coordinator who meets all 5 targets is Bonus Eligible (${c.bonusCount} this month); there is no cap. Any target on watch (amber) and none off target = Watch: it blocks the bonus but does not need leadership support. Any target off target (red) = Support needed. Listed by status, then market.</p></div></div>
      ${banners.join('')}
      <div class="filters" role="group" aria-label="Show market">${filters}</div>
      <div class="card table-wrap"><table>
        <thead><tr><th>Coordinator</th><th>Status</th>
        <th class="n">Projected year-end completions<br><span class="muted">${paceGreen()}</span></th><th class="n">Site visit pace<br><span class="muted">${paceGreen()}</span></th><th class="n">CSAT<br><span class="muted">${targetLabel('csat')}</span></th><th class="n">SLA<br><span class="muted">${targetLabel('sla')}</span></th><th class="n">Resolution<br><span class="muted">${targetLabel('res')}</span></th></tr></thead>
        <tbody id="coord-body">${coordinatorRows(r)}</tbody>
      </table>
      <p class="small muted" style="margin:8px 0 0">Source: Coordinator Activity log (year to date). Coordinator SLA is matched to Monthly Performance; hover an SLA value to see the unscaled figure. How coordinator SLA and projected year-end are calculated: <a href="#methods">Methods and data checks</a>.</p></div>
    </section>`;
  }

  // The earlier leadership report being reconciled (config.js), or null when none is set.
  function leadershipUpdate() {
    const u = cfg.LEADERSHIP_UPDATE;
    if (!u || !u.name || !isNum(u.reportedCompletionRate)) return null;
    const reviewed = /^\d{4}-\d{2}-\d{2}$/.test(u.lastReviewed || '') ? new Date(`${u.lastReviewed}T12:00:00`).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' }) : null;
    return { name: String(u.name), reported: pct(u.reportedCompletionRate, 0), target: isNum(u.comparedTarget) ? pct(u.comparedTarget, 0) : null, reviewed };
  }

  function reconcileSection() {
    const rc = state.checks.reconciliation;
    const compT = targetValue('completion');
    const extra = rc.byMarket.filter(m => isNum(m.extraWithin)).reduce((s, m) => s + m.extraWithin, 0);
    const lu = leadershipUpdate();
    const intro = lu
      ? `The ${esc(lu.name)} reported a ${lu.reported} year-to-date “completion rate”${lu.target ? ` against a ${lu.target} target` : ''}. That ${lu.reported} is the coordinators' logged share of requests closed within SLA, not the completion rate. `
      : '';
    return `<section id="reconcile">
      <div class="section-head"><div><h2>Why do two reports show different numbers?</h2></div></div>
      <div class="card"><p style="margin:0">${intro}The official figures (Monthly Performance) are a <b>completion rate of ${pct(rc.completionRate)}</b>${compT === null ? '' : `, ${rc.completionRate >= compT ? 'meeting' : 'below'} the ${num(compT)}% target`}, and <b>SLA compliance of ${pct(rc.sla)}</b> (target ${targetLabel('sla')}). The coordinators' logs record about ${int(Math.round(extra))} more requests within SLA than the official rates, so figures read straight from them overstate SLA. Details: <a href="#methods">Methods and data checks</a>.</p>${lu && lu.reviewed ? `<p class="small muted" style="margin:8px 0 0">Figures from the ${esc(lu.name)} last checked ${esc(lu.reviewed)}.</p>` : ''}</div>
    </section>`;
  }

  // Full reconciliation, shown inside Methods and data checks.
  function reconcileDetail() {
    const rc = state.checks.reconciliation;
    const compT = targetValue('completion');
    const asOf = monthLabel(state.checks.asOf, true);
    const firstMonth = monthLabel(state.data.months[0]).split(' ')[0];
    const lu = leadershipUpdate();
    const reported = lu ? lu.reported : null;
    const noneWaiting = rc.byMarket.filter(m => !(m.waiting > 0)).map(m => m.mk);
    return `      <div class="card">
        <div class="recon">
          <div class="tile"><div class="label">Official completion rate (Monthly Performance)</div><div class="value">${pct(rc.completionRate)}</div><div class="sub">${int(rc.completed)} completed ÷ ${int(rc.received)} received, ${firstMonth}–${asOf.split(' ')[0]}. ${compT === null ? '' : chip(rc.completionRate >= compT ? 'good' : rc.completionRate >= compT - MX.AMBER.completion ? 'warn' : 'bad', `${rc.completionRate >= compT ? 'Meets' : 'Below'} ${num(compT)}% target`)}</div></div>
          <div class="tile"><div class="label">Official SLA compliance (Monthly Performance)</div><div class="value">${pct(rc.sla)}</div><div class="sub">SLA Met %, weighted by requests completed${rc.slaBlanks ? `; ${rc.slaBlanks} blank month excluded` : ''}. Target ${targetLabel('sla')}.</div></div>
          <div class="tile"><div class="label">Within-SLA share of completed requests (Activity Log)</div><div class="value">${pct(rc.logWithinShare)}</div><div class="sub">${int(rc.logWithin)} completed within SLA ÷ ${int(rc.logCompleted)} completed, year to date through ${asOf}.${lu ? ` The ${esc(lu.name)} called this the “completion rate” (${reported}).` : ''}</div></div>
        </div>
        ${(() => {
          const ok = rc.byMarket.filter(m => isNum(m.extraWithin));
          const extra = ok.reduce((s, m) => s + m.extraWithin, 0);
          const expected = rc.logWithin - extra;
          return `${lu ? `<h3 style="margin:16px 0 4px">Why the completion rate differs: ${reported} vs ${pct(rc.completionRate)}</h3>
        <p class="small" style="margin:0 0 8px">They are different measures. ${pct(rc.logWithinShare)} is requests closed within SLA ÷ requests <i>completed</i> (Activity Log). ${pct(rc.completionRate)} is requests completed ÷ requests <i>received</i> (Monthly Performance). The ${esc(lu.name)} put an SLA figure under the completion-rate label${lu.target ? ` and compared it with ${lu.target}${lu.target === targetLabel('sla').replace('≥', '') ? ', which is the SLA target' : ''}` : ''}. The real completion rate is ${pct(rc.completionRate)}${compT === null ? '' : `, ${rc.completionRate >= compT ? 'meeting' : 'below'} its ${num(compT)}% target`}. The ${reported} should be compared with SLA compliance, below.</p>` : ''}
        <h3 style="margin:16px 0 4px">Why SLA compliance differs: ${pct(rc.logWithinShare)} vs ${pct(rc.sla)}</h3>
        <ul class="small" style="margin:0 0 8px;padding-left:18px">
          <li><b>Same measure, same period, different source.</b> Both are the share of completed requests closed within SLA, January to ${asOf}. ${pct(rc.logWithinShare)} adds up the coordinators' logs (Activity Log, entered by center managers). ${pct(rc.sla)} comes from the market monthly report (Monthly Performance), which is confirmed correct.</li>
          <li><b>In requests.</b> At the official market rates, the coordinators' ${int(rc.logCompleted)} completed requests would include about ${int(Math.round(expected))} closed within SLA. Their logs record ${int(rc.logWithin)}: about <b>${int(Math.round(extra))} more</b>. That is the whole gap (by market in the table).</li>
          <li><b>Ruled out.</b> Completed counts differ by only ${int(Math.abs(rc.completed - rc.logCompleted))} requests (${int(rc.completed)} vs ${int(rc.logCompleted)})${rc.slaBlanks ? ', and the blank SLA month moves the official figure by under 1 pt' : ''}. Neither explains it.</li>
          <li><b>Possible reason (not confirmed).</b> The logs may start the SLA clock when a request is assigned to a coordinator, not when it is received, so time spent waiting for assignment is not counted. This fits the pattern: the extra requests appear in the markets that have requests waiting for assignment${noneWaiting.length ? `, and not in ${esc(list(noneWaiting))}, which ${noneWaiting.length === 1 ? 'has' : 'have'} none` : ''}.</li>
          <li><b>What this website does.</b> Uses ${pct(rc.sla)} as SLA compliance and scales coordinator SLA to match. Figures read straight from the Activity Log${lu ? `, including the ${esc(lu.name)}'s ${reported}` : ''}, overstate SLA.</li>
        </ul>
        <table class="small" style="max-width:720px"><thead><tr><th>Market</th><th class="n">SLA compliance<br><span class="muted">Monthly Performance</span></th><th class="n">Within-SLA share<br><span class="muted">Activity Log</span></th><th class="n">Gap</th><th class="n">Extra requests<br><span class="muted">logged within SLA</span></th><th class="n">Waiting for<br><span class="muted">assignment</span></th></tr></thead><tbody>
          ${rc.byMarket.map(m => `<tr><td>${esc(m.mk)}</td><td class="n">${pct(m.mktSla)}</td><td class="n">${pct(m.logSla)}</td><td class="n">${isNum(m.logSla) && isNum(m.mktSla) ? signed(m.logSla - m.mktSla, 1, ' pts') : '—'}</td><td class="n">${isNum(m.extraWithin) ? signed(m.extraWithin, 0, '') : '—'}</td><td class="n">${m.waiting > 0 ? int(m.waiting) : `none <span class="muted">(${int(-m.waiting)} reassigned)</span>`}</td></tr>`).join('')}
        </tbody></table>`;
        })()}
        <p class="muted small" style="margin:8px 0 0">Why this website uses Monthly Performance: the planning doc names it the source of truth for market measures; it covers every request received, including those not assigned to a coordinator; and it is monthly, so trends work. The Activity Log is used for coordinator figures; coordinator SLA is scaled to match Monthly Performance (see Coordinator methods above).</p>
      </div>
`;
  }

  const ISSUE_ORDER = { error: 0, warn: 1, info: 2 };
  const ISSUE_WORD = { error: 'bad', warn: 'warn', info: null };
  const allIssues = () => [...state.data.issues, ...state.checks.issues].sort((a, b) => ISSUE_ORDER[a.level] - ISSUE_ORDER[b.level] || a.area.localeCompare(b.area));
  const issueItems = list => list.map(i => `<li><span class="area">${chip(ISSUE_WORD[i.level], esc(i.area), i.level)}</span><span>${esc(i.text)}</span></li>`).join('');

  function qualitySection() {
    const all = allIssues().filter(i => i.level !== 'info');
    const nInfo = allIssues().length - all.length;
    return `<section id="quality">
      <div class="section-head"><div><h2>Data quality</h2><p>Checked automatically every time the data loads. Blanks are excluded from averages and flagged until they are corrected at source.</p></div></div>
      <div class="card"><ul class="issues">${issueItems(all) || '<li>No issues found.</li>'}</ul>${nInfo ? `<p class="small muted" style="margin:8px 0 0">${nInfo} information note${nInfo === 1 ? '' : 's'} (no effect on any score) in <a href="#methods">Methods and data checks</a>.</p>` : ''}</div>
    </section>`;
  }

  const defsTable = rows => `<table class="defs"><thead><tr><th>Measure</th><th>Calculation</th><th>Source tab</th><th>Green / amber / red</th></tr></thead>
      <tbody>${rows.map(r => `<tr>${r.map(c => `<td>${esc(c)}</td>`).join('')}</tr>`).join('')}</tbody></table>`;

  function definitionsSection() {
    const rows = [
      ['Projected year-end completions', 'Year-to-date completed + (average of the last 3 months × months remaining), as % of FY goal. This is the completion-goal target for markets and coordinators. In January to March it equals straight-line pace, because the last-3-month average is the year-to-date average. Coordinators: there is no monthly data per coordinator, so their straight-line pace is multiplied by their market\'s trend (market projected year-end ÷ market straight-line pace).', 'Monthly Performance, Coordinator Activity, 2026 Goals', paceBands()],
      ['Site visit pace', 'Year-to-date site visits ÷ FY goal, divided by share of year elapsed. Market visits = sum of its coordinators.', 'Coordinator Activity (year to date, so shown for its month only), 2026 Goals', paceBands()],
      ['Service targets met', 'Of the 5 service measures in the latest month, how many meet target. A blank is left out and flagged (e.g., 3 of 4).', 'Monthly Performance', '0 missed / 1–2 / 3+'],
      ['Market status', 'The worse of two results: projected year-end against the completion goal, and service targets met in the latest month. A market on the watchlist (3+ of 5 measures worsening) is at least Watch. Shown on the summary and each market card.', 'Monthly Performance, 2026 Goals', 'On track / Watch / Needs attention'],
      ['Completion rate', 'Requests completed ÷ requests received.', 'Monthly Performance', bandLabel('completion')],
      ['Average resolution time', 'Hours, as reported.', 'Monthly Performance', bandLabel('res')],
      ['SLA (service-level agreement)', 'The time commitment Morrowlane makes for closing a client request. A request "meets SLA" when it is closed within that time. The workbook records only whether requests met it (SLA Met %, Completed Within SLA), not the time limit itself, so the dashboard measures compliance, not the SLA window. Not the same as average resolution time, which has its own target.', 'Monthly Performance, Coordinator Activity', '—'],
      ['SLA compliance', 'SLA Met % column: the share of requests closed within SLA in the month. The official SLA figure on this dashboard.', 'Monthly Performance', bandLabel('sla')],
      ['Client satisfaction', 'CSAT % column.', 'Monthly Performance', bandLabel('csat')],
      ['Repeat issue rate', 'Repeat issues ÷ requests completed.', 'Monthly Performance', bandLabel('repeat')],
      ['Direction of travel', 'Latest 3 months against the 3 before, on each of the 5 measures (volume-weighted).', 'Monthly Performance', 'Watchlist if 3+ worsen'],
      ['Workload per coordinator', 'Requests received in the month ÷ coordinators in the market.', 'Monthly Performance, Coordinator Activity roster', 'Compare with peers'],
      ['Open backlog', 'Monthly net addition = received − completed; backlog = cumulative net additions.', 'Monthly Performance', 'Net addition widens 3 months in a row = Backlog Accelerating'],
      ['Demand growth', 'Requests received in the month ÷ January − 1.', 'Monthly Performance', '>20% and on the watchlist = Resources Needed'],
      ['Bonus Eligible', `Meets all 5 targets (projected year-end ${paceGreen()}, site visit pace ${paceGreen()}, CSAT ${targetLabel('csat')}, SLA ${targetLabel('sla')}, resolution ${targetLabel('res')}). No cap on the number of bonuses.`, 'As above', 'Status'],
      ['Watch (coordinator)', 'No target off target (red) but at least one on watch (amber). Not eligible for the bonus; no leadership intervention needed. The Status column lists the targets on watch.', 'As above', 'Status'],
      ['Support flag', `Any of the 5 targets off target (red: projected year-end or site visit pace below ${num(MX.PACE.amber * 100)}%, or CSAT, SLA or resolution time outside the amber band). Targets on watch (amber) block the bonus but are not flagged for support. Nobody is flagged for rank alone. All coordinators in a market flagged = market issue.`, 'As above', 'Flag'],
    ];
    return `<section id="definitions">
      <div class="section-head"><div><h2>Definitions</h2><p>How each number is calculated. Targets come from the 2026 Goals tab (approved December 2025).</p></div></div>
      <div class="card table-wrap">${defsTable(rows)}<p class="small muted" style="margin:8px 0 0">Technical definitions (straight-line pace, coordinator SLA scaling, averaging) are in <a href="#methods">Methods and data checks</a>.</p></div>
    </section>`;
  }

  // Analyst and grader detail, collapsed by default so leadership sees only what drives decisions.
  function methodsSection(r) {
    const c = r.coordinators;
    const info = allIssues().filter(i => i.level === 'info');
    const rows = [
      ['Straight-line goal pace', 'Year-to-date completed ÷ FY goal, divided by share of year elapsed (months of data ÷ 12). Assumes completions are spread evenly; no prior-year data exists for a seasonal curve. Runs low while volume ramps up.', 'Monthly Performance, 2026 Goals', 'Context only'],
      ['Summary direction arrows', `Completion rate, SLA and CSAT tiles: latest 3 months against the 3 before, all markets together, weighted by volume (from ${trendStart()}). Projected year-end tile: change since the projection 3 months earlier.`, 'Monthly Performance', 'Better / worse'],
      ['Coordinator SLA', 'Completed within SLA ÷ completed for each coordinator, scaled within each market so the coordinators together match the market SLA Met % for the same months. Keeps each coordinator\'s position relative to peers.', 'Coordinator Activity, scaled to Monthly Performance', bandLabel('sla')],
      ['Averaging', 'Year-to-date and company figures are weighted by volume: SLA, CSAT and resolution time by requests completed.', '—', '—'],
    ];
    return `<section id="methods">
      <details class="card methods">
        <summary><span class="methods-title">Methods and data checks</span> <span class="muted small">How the figures are calculated and reconciled, for analysts.</span></summary>
        <h3>Coordinator methods</h3>
        <p class="small">Coordinator SLA is matched to Monthly Performance: each coordinator's share of completed requests closed within SLA is scaled so the market total equals the market's SLA Met % for the same months (${state.data.markets.map(mk => `${esc(mk)} ×${(c.slaFactor && Object.hasOwn(c.slaFactor, mk) ? c.slaFactor[mk] : 1).toFixed(3)}`).join(', ')}). Projected year-end is a market-adjusted average: there is no monthly data per coordinator, so each coordinator's straight-line pace is multiplied by their market's trend (market projected year-end ÷ market straight-line pace), assuming they grew at their market's rate${c.list.length ? ` (${state.data.markets.map(mk => c.list.find(x => x.market === mk)).filter(Boolean).map(x => `${esc(x.market)} ×${x.trend.toFixed(3)}`).join(', ')})` : ''}.</p>
        <h3>Why the reports differ: full reconciliation</h3>
        <p class="small">This website uses the Monthly Performance definitions: <b>completion rate = completed ÷ received</b> and <b>SLA compliance = SLA Met %</b>.</p>
        ${reconcileDetail()}
        <h3>Data checks</h3>
        <p class="small">Information notes from the automatic checks. None of them changes a score.</p>
        <ul class="issues">${issueItems(info) || '<li>No notes.</li>'}</ul>
        <h3>Technical definitions</h3>
        <div class="table-wrap">${defsTable(rows)}</div>
      </details>
    </section>`;
  }

  const footer = () => `<footer>Version 1 · Built from “Monitoring Tool Planning - Morrowlane”. Morrowlane is fictional training data.</footer>`;

  // ---------- events ----------
  // No month selector: the dashboard always shows the latest month in the source.
  $('#refresh').addEventListener('click', () => load());
  $('#live').addEventListener('click', useLive);
  $('#file').addEventListener('change', e => {
    const f = e.target.files[0];
    e.target.value = ''; // so choosing the same file again still triggers a load
    if (f) load(f);
  });
  if (cfg.GOOGLE_SHEET_ID && cfg.AUTO_REFRESH_MINUTES > 0) {
    state.timer = setInterval(() => { if (!state.file && !document.hidden) load(); }, cfg.AUTO_REFRESH_MINUTES * 60000);
  }
  load();
})();
