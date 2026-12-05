// Small multi-series line chart (SVG) with a target line, end labels and a hover/keyboard crosshair.
(function () {
  'use strict';
  const NS = 'http://www.w3.org/2000/svg';
  // Series names come from the workbook, so they are escaped before going into the tooltip HTML.
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const el = (tag, attrs = {}, parent) => {
    const n = document.createElementNS(NS, tag);
    for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
    if (parent) parent.appendChild(n);
    return n;
  };

  function niceTicks(min, max, count) {
    const span = max - min || 1;
    const step0 = span / count;
    const mag = Math.pow(10, Math.floor(Math.log10(step0)));
    const step = [1, 2, 2.5, 5, 10].map(m => m * mag).find(s => s >= step0);
    const lo = Math.floor(min / step) * step, hi = Math.ceil(max / step) * step;
    const ticks = [];
    for (let v = lo; v <= hi + step / 2; v += step) ticks.push(+v.toFixed(6));
    return ticks;
  }

  function lineChart({ months, monthLabel, series, target, targetLabel, fmt, title }) {
    const W = 380, H = 190, m = { l: 38, r: 92, t: 10, b: 24 };
    const iw = W - m.l - m.r, ih = H - m.t - m.b;
    const vals = series.flatMap(s => s.values).filter(v => v !== null);
    if (target !== null && target !== undefined) vals.push(target);
    let min = Math.min(...vals), max = Math.max(...vals);
    const pad = (max - min) * 0.12 || 1;
    const ticks = niceTicks(min - pad, max + pad, 4);
    min = ticks[0]; max = ticks[ticks.length - 1];
    const x = i => m.l + (months.length === 1 ? iw / 2 : (i / (months.length - 1)) * iw);
    const y = v => m.t + ih - ((v - min) / (max - min)) * ih;

    const svg = el('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': title, tabindex: '0' });
    for (const t of ticks) {
      el('line', { x1: m.l, x2: m.l + iw, y1: y(t), y2: y(t), stroke: 'var(--grid)', 'stroke-width': 1 }, svg);
      const tx = el('text', { x: m.l - 6, y: y(t) + 3.5, 'text-anchor': 'end', class: 'num' }, svg);
      tx.textContent = fmt(t, true);
    }
    el('line', { x1: m.l, x2: m.l + iw, y1: m.t + ih, y2: m.t + ih, stroke: 'var(--axis)', 'stroke-width': 1 }, svg);
    months.forEach((k, i) => {
      if (months.length > 8 && i % 2) return;
      const tx = el('text', { x: x(i), y: H - 6, 'text-anchor': 'middle' }, svg);
      tx.textContent = monthLabel(k).split(' ')[0];
    });
    if (target !== null && target !== undefined) {
      el('line', { x1: m.l, x2: m.l + iw, y1: y(target), y2: y(target), stroke: 'var(--ink-2)', 'stroke-width': 1.25, 'stroke-dasharray': '4 3' }, svg);
    }

    // Lines (broken at blanks) and end markers.
    const ends = [];
    for (const s of series) {
      let d = '', pen = false;
      s.values.forEach((v, i) => {
        if (v === null) { pen = false; return; }
        d += `${pen ? 'L' : 'M'}${x(i).toFixed(1)},${y(v).toFixed(1)}`;
        pen = true;
      });
      el('path', { d, fill: 'none', stroke: s.color, 'stroke-width': 2, 'stroke-linejoin': 'round', 'stroke-linecap': 'round' }, svg);
      // Isolated points (neighbours blank) need a dot to be visible.
      s.values.forEach((v, i) => {
        if (v !== null && (s.values[i - 1] ?? null) === null && (s.values[i + 1] ?? null) === null) {
          el('circle', { cx: x(i), cy: y(v), r: 3, fill: s.color }, svg);
        }
      });
      const li = s.values.map((v, i) => (v === null ? -1 : i)).filter(i => i >= 0).pop();
      if (li !== undefined) {
        el('circle', { cx: x(li), cy: y(s.values[li]), r: 4, fill: s.color, stroke: 'var(--surface)', 'stroke-width': 2 }, svg);
        ends.push({ s, y: y(s.values[li]), v: s.values[li], missingLast: li !== months.length - 1 });
      }
    }
    // End labels with simple collision avoidance.
    ends.sort((a, b) => a.y - b.y);
    for (let i = 1; i < ends.length; i++) if (ends[i].y - ends[i - 1].y < 13) ends[i].y = ends[i - 1].y + 13;
    const overflow = ends.length ? ends[ends.length - 1].y - (m.t + ih + 4) : 0;
    if (overflow > 0) ends.forEach(e => { e.y -= overflow; });
    for (const e of ends) {
      const t = el('text', { x: m.l + iw + 8, y: e.y + 3.5, class: 'end-label' }, svg);
      t.textContent = `${e.s.short || e.s.name} ${fmt(e.v)}${e.missingLast ? '*' : ''}`;
    }
    if (target !== null && target !== undefined && targetLabel) {
      const t = el('text', { x: m.l + 4, y: y(target) - 4, class: 'target-label' }, svg);
      t.textContent = targetLabel;
    }

    // Hover / keyboard crosshair.
    const cross = el('g', { visibility: 'hidden' }, svg);
    const vline = el('line', { y1: m.t, y2: m.t + ih, stroke: 'var(--axis)', 'stroke-width': 1 }, cross);
    const dots = series.map(s => el('circle', { r: 4, fill: s.color, stroke: 'var(--surface)', 'stroke-width': 2 }, cross));
    const hit = el('rect', { x: m.l - 10, y: m.t, width: iw + 20, height: ih, fill: 'transparent' }, svg);
    const tip = document.getElementById('tooltip');
    let current = -1;

    function show(i, clientX, clientY) {
      current = i;
      cross.setAttribute('visibility', 'visible');
      vline.setAttribute('x1', x(i)); vline.setAttribute('x2', x(i));
      series.forEach((s, j) => {
        const v = s.values[i];
        dots[j].setAttribute('visibility', v === null ? 'hidden' : 'visible');
        if (v !== null) { dots[j].setAttribute('cx', x(i)); dots[j].setAttribute('cy', y(v)); }
      });
      const rows = series.map(s => ({ s, v: s.values[i] })).sort((a, b) => (b.v ?? -Infinity) - (a.v ?? -Infinity));
      tip.innerHTML = `<div class="tt-title">${esc(title)} · ${esc(monthLabel(months[i]))}</div>` + rows.map(r =>
        `<div class="tt-row"><span><i class="swatch" style="background:${esc(r.s.color)}"></i>${esc(r.s.name)}</span><b>${r.v === null ? 'blank' : esc(fmt(r.v))}</b></div>`).join('') +
        (target !== null && target !== undefined ? `<div class="tt-row"><span>Target</span><b>${esc(fmt(target))}</b></div>` : '');
      tip.hidden = false;
      const box = svg.getBoundingClientRect();
      const px = clientX ?? box.left + (x(i) / W) * box.width;
      const py = clientY ?? box.top + 20;
      const tw = tip.offsetWidth;
      tip.style.left = `${Math.min(window.innerWidth - tw - 8, px + 14)}px`;
      tip.style.top = `${Math.max(8, py - 10)}px`;
    }
    function hide() { cross.setAttribute('visibility', 'hidden'); tip.hidden = true; current = -1; }
    const indexAt = clientX => {
      const box = svg.getBoundingClientRect();
      const sx = ((clientX - box.left) / box.width) * W;
      return Math.max(0, Math.min(months.length - 1, Math.round(((sx - m.l) / iw) * (months.length - 1))));
    };
    hit.addEventListener('mousemove', e => show(indexAt(e.clientX), e.clientX, e.clientY));
    hit.addEventListener('mouseleave', hide);
    svg.addEventListener('focus', () => show(months.length - 1));
    svg.addEventListener('blur', hide);
    svg.addEventListener('keydown', e => {
      if (e.key === 'ArrowLeft') { show(Math.max(0, current - 1)); e.preventDefault(); }
      if (e.key === 'ArrowRight') { show(Math.min(months.length - 1, current + 1)); e.preventDefault(); }
      if (e.key === 'Escape') hide();
    });
    return svg;
  }

  window.MonitorChart = { lineChart };
})();
