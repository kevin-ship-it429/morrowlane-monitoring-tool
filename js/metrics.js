// KPI calculations. Every rule here comes from "Monitoring Tool Planning - Morrowlane.docx".
(function () {
  'use strict';

  // Amber band width beyond each target (from the planning doc's green/amber/red column).
  const AMBER = { completion: 4, res: 4, sla: 4, csat: 3, repeat: 2 };
  const PACE = { green: 0.98, amber: 0.93 };
  const DEMAND_GROWTH_FLAG = 0.20;
  const MEASURES = [
    { key: 'completion', label: 'Completion rate', unit: '%', higher: true, target: g => g.completionTarget },
    { key: 'res', label: 'Avg resolution time', unit: 'h', higher: false, target: g => g.resTarget },
    { key: 'sla', label: 'SLA compliance', unit: '%', higher: true, target: g => g.slaTarget },
    { key: 'csat', label: 'Client satisfaction', unit: '%', higher: true, target: g => g.csatTarget },
    { key: 'repeat', label: 'Repeat issue rate', unit: '%', higher: false, target: g => g.repeatMax },
  ];

  const sum = a => a.reduce((s, v) => s + v, 0);
  const isNum = v => typeof v === 'number' && Number.isFinite(v);
  const mean = a => (a.length ? sum(a) / a.length : null);
  const weighted = (pairs) => { // [[value, weight]] ignoring blanks
    const ok = pairs.filter(([v, w]) => isNum(v) && isNum(w));
    const W = sum(ok.map(p => p[1]));
    return W ? sum(ok.map(([v, w]) => v * w)) / W : null;
  };
  const ratio = (a, b) => (isNum(a) && isNum(b) && b !== 0 ? a / b : null);

  function bandMeasure(m, value, target) {
    if (!isNum(value) || !isNum(target)) return null;
    if (m.higher) return value >= target ? 'good' : value >= target - AMBER[m.key] ? 'warn' : 'bad';
    return value <= target ? 'good' : value <= target + AMBER[m.key] ? 'warn' : 'bad';
  }
  const bandPace = v => (!isNum(v) ? null : v >= PACE.green ? 'good' : v >= PACE.amber ? 'warn' : 'bad');
  const bandMisses = (missed, n) => (!n ? null : missed === 0 ? 'good' : missed <= 2 ? 'warn' : 'bad');
  const RANK = { good: 0, warn: 1, bad: 2 };
  const worstBand = bands => bands.filter(b => b in RANK).sort((a, b) => RANK[b] - RANK[a])[0] || null;

  // Service measures for a set of monthly rows (one market's months, or several markets' rows).
  // Percentages are weighted by volume: SLA, CSAT and resolution time by requests completed.
  function aggregate(rows) {
    const R = sum(rows.filter(r => isNum(r.received) && isNum(r.completed)).map(r => r.received));
    const C = sum(rows.filter(r => isNum(r.received) && isNum(r.completed)).map(r => r.completed));
    const repRows = rows.filter(r => isNum(r.repeat) && isNum(r.completed));
    return {
      received: sum(rows.filter(r => isNum(r.received)).map(r => r.received)),
      completed: sum(rows.filter(r => isNum(r.completed)).map(r => r.completed)),
      completion: R ? (C / R) * 100 : null,
      res: weighted(rows.map(r => [r.res, r.completed])),
      sla: weighted(rows.map(r => [r.sla, r.completed])),
      csat: weighted(rows.map(r => [r.csat, r.completed])),
      repeat: repRows.length ? (sum(repRows.map(r => r.repeat)) / sum(repRows.map(r => r.completed))) * 100 : null,
      blanks: MEASURES.filter(m => rows.some(r => (m.key === 'completion' ? !isNum(r.received) || !isNum(r.completed) : m.key === 'repeat' ? !isNum(r.repeat) : !isNum(r[m.key])))).map(m => m.key),
    };
  }

  function scoreTargets(values, goals) {
    let met = 0, n = 0;
    const missing = [];
    for (const m of MEASURES) {
      const v = values[m.key];
      if (!isNum(v)) { missing.push(m.label); continue; }
      n++;
      if (bandMeasure(m, v, m.target(goals)) === 'good') met++;
    }
    return { met, n, missed: n - met, missing, band: bandMisses(n - met, n) };
  }

  function direction(rowsCur, rowsPrev) {
    if (rowsCur.length < 3 || rowsPrev.length < 3) return null;
    const a = aggregate(rowsCur), b = aggregate(rowsPrev);
    const out = {};
    let worse = 0;
    for (const m of MEASURES) {
      if (!isNum(a[m.key]) || !isNum(b[m.key])) { out[m.key] = { dir: null }; continue; }
      const delta = a[m.key] - b[m.key];
      const eps = 1e-9;
      const better = m.higher ? delta > eps : delta < -eps;
      const isWorse = m.higher ? delta < -eps : delta > eps;
      if (isWorse) worse++;
      out[m.key] = { dir: better ? 'better' : isWorse ? 'worse' : 'flat', delta, cur: a[m.key], prev: b[m.key] };
    }
    return { measures: out, worse, watchlist: worse >= 3 };
  }

  function compute(data, M) {
    const months = data.months.filter(k => k.slice(0, 4) === M.slice(0, 4) && k <= M);
    const mElapsed = Number(M.slice(5, 7));
    const share = mElapsed / 12;
    const idx = months.length - 1;
    const cur3 = months.slice(Math.max(0, idx - 2), idx + 1);
    const prev3 = idx >= 5 ? months.slice(idx - 5, idx - 2) : [];
    const firstMonth = months[0];
    const actAsOf = data.activity.asOf;
    const monthlyAvailable = data.coordMonthly.length > 0;
    const rowsFor = (mk, keys) => keys.map(k => data.perf[mk] && data.perf[mk][k]).filter(Boolean);

    // ---------- markets ----------
    const coordCount = Object.create(null); // keyed by market name
    for (const c of data.activity.rows) coordCount[c.market] = (coordCount[c.market] || 0) + 1;

    const markets = data.markets.map(mk => {
      const g = data.goals[mk] || {};
      const ytdRows = rowsFor(mk, months);
      const ytd = aggregate(ytdRows);
      const row = data.perf[mk][M] || {};
      const latest = aggregate([row]);
      latest.completion = ratio(row.completed, row.received) !== null ? ratio(row.completed, row.received) * 100 : null;
      latest.res = isNum(row.res) ? row.res : null;
      latest.sla = isNum(row.sla) ? row.sla : null;
      latest.csat = isNum(row.csat) ? row.csat : null;
      latest.repeat = ratio(row.repeat, row.completed) !== null ? ratio(row.repeat, row.completed) * 100 : null;

      const pace = ratio(ytd.completed, g.fyCompleted) !== null ? ytd.completed / g.fyCompleted / share : null;
      const last3 = mean(rowsFor(mk, cur3).map(r => r.completed).filter(isNum));
      const ytdRate = ytd.completed / mElapsed;
      const projected = isNum(last3) && g.fyCompleted ? (ytd.completed + last3 * (12 - mElapsed)) / g.fyCompleted : null;

      // Market site visits = sum of its coordinators (Monthly Performance has no site visit column).
      let visits = null, visitsSource = null;
      if (M === actAsOf) {
        const rows = data.activity.rows.filter(c => c.market === mk);
        visits = sum(rows.map(c => c.visits).filter(isNum)); visitsSource = 'Coordinator Activity log';
      } else if (monthlyAvailable) {
        const rows = data.coordMonthly.filter(c => c.market === mk && c.month && c.month <= M && c.month.slice(0, 4) === M.slice(0, 4));
        if (rows.length) { visits = sum(rows.map(c => c.visits).filter(isNum)); visitsSource = rows.some(r => r.sample) ? 'Coordinator Monthly (sample values)' : 'Coordinator Monthly'; }
      }
      const visitPace = isNum(visits) && g.fyVisits ? visits / g.fyVisits / share : null;

      const targets = scoreTargets(latest, g);
      const dir = direction(rowsFor(mk, cur3), rowsFor(mk, prev3));

      // Where to invest
      const coords = coordCount[mk] || null;
      const workload = isNum(row.received) && coords ? row.received / coords : null;
      const netAdds = months.map(k => { const r = data.perf[mk][k]; return r && isNum(r.received) && isNum(r.completed) ? r.received - r.completed : null; });
      const backlog = sum(netAdds.filter(isNum));
      const last4 = netAdds.slice(-4);
      const widening = last4.length === 4 && last4.every(isNum) && last4[1] > last4[0] && last4[2] > last4[1] && last4[3] > last4[2];
      const firstRec = data.perf[mk][firstMonth] && data.perf[mk][firstMonth].received;
      const growth = isNum(row.received) && isNum(firstRec) && firstRec ? row.received / firstRec - 1 : null;
      const capacityCase = isNum(growth) && growth > DEMAND_GROWTH_FLAG && !!(dir && dir.watchlist);

      // Combined status: the worse of the completion goal (projected year-end) and the service targets met.
      // A market on the watchlist (3+ measures worsening) is at least "warn", so an early warning is never hidden.
      const status = worstBand([bandPace(projected), targets.band, dir && dir.watchlist ? 'warn' : null]);

      return {
        name: mk, goals: g, ytd, latest, targets, dir, status,
        pace: { value: pace, band: bandPace(pace) },
        projected: { value: projected, band: bandPace(projected), last3, ytdRate },
        visits: { value: visitPace, band: bandPace(visitPace), count: visits, source: visitsSource },
        invest: { coords, workload, netAdds, backlog, widening, growth, capacityCase },
        latestBands: Object.fromEntries(MEASURES.map(m => [m.key, bandMeasure(m, latest[m.key], m.target(g))])),
      };
    });

    // ---------- company ----------
    const allYtd = data.markets.flatMap(mk => rowsFor(mk, months));
    const allLatest = data.markets.flatMap(mk => rowsFor(mk, [M]));
    const companyGoals = {};
    for (const k of ['completionTarget', 'resTarget', 'csatTarget', 'slaTarget', 'repeatMax']) {
      companyGoals[k] = mean(data.markets.map(mk => (data.goals[mk] || {})[k]).filter(isNum));
    }
    const fyTotal = sum(data.markets.map(mk => (data.goals[mk] || {}).fyCompleted).filter(isNum));
    const companyYtd = aggregate(allYtd);
    const companyLatest = aggregate(allLatest);
    const totalCoords = sum(Object.values(coordCount));
    const companyLast3 = mean(cur3.map(k => sum(data.markets.map(mk => (data.perf[mk][k] || {}).completed).filter(isNum))));
    const company = {
      ytd: companyYtd, latest: companyLatest, goals: companyGoals,
      pace: { value: companyYtd.completed / fyTotal / share },
      projected: { value: (companyYtd.completed + companyLast3 * (12 - mElapsed)) / fyTotal },
      workload: totalCoords ? companyLatest.received / totalCoords : null,
      fyTotal,
    };
    // Direction for the summary tiles: latest 3 months against the 3 before, all markets together (volume-weighted).
    const allRows = keys => data.markets.flatMap(mk => rowsFor(mk, keys));
    company.dir = prev3.length === 3 ? direction(allRows(cur3), allRows(prev3)) : null;
    // Projected year-end as it stood 3 months earlier, to show how the projection has moved.
    if (idx >= 3) {
      const pm = months.slice(0, idx - 2), pIdx = pm.length - 1, pElapsed = Number(pm[pIdx].slice(5, 7));
      const pDone = sum(allRows(pm).map(r => r.completed).filter(isNum));
      const pLast3 = mean(pm.slice(Math.max(0, pIdx - 2)).map(k => sum(data.markets.map(mk => (data.perf[mk][k] || {}).completed).filter(isNum))));
      company.projected.prev = (pDone + pLast3 * (12 - pElapsed)) / fyTotal;
      company.projected.prevMonth = pm[pIdx];
    }
    company.pace.band = bandPace(company.pace.value);
    company.projected.band = bandPace(company.projected.value);
    company.latestBands = Object.fromEntries(MEASURES.map(m => [m.key, bandMeasure(m, companyLatest[m.key], m.target(companyGoals))]));
    company.ytdBands = Object.fromEntries(MEASURES.map(m => [m.key, bandMeasure(m, companyYtd[m.key], m.target(companyGoals))]));

    // ---------- coordinators ----------
    const coordinators = computeCoordinators(data, M, months, cur3, mElapsed, share, markets);

    // ---------- trends ----------
    const trends = {};
    for (const m of [...MEASURES, { key: 'received', label: 'Requests received', unit: '' }]) {
      trends[m.key] = data.markets.map(mk => ({
        market: mk,
        points: months.map(k => {
          const r = data.perf[mk][k];
          if (!r) return { month: k, value: null };
          const pct = (a, b) => (ratio(a, b) === null ? null : ratio(a, b) * 100);
          const v = m.key === 'completion' ? pct(r.completed, r.received) : m.key === 'repeat' ? pct(r.repeat, r.completed) : r[m.key];
          return { month: k, value: isNum(v) ? v : null };
        }),
      }));
    }

    return { M, months, mElapsed, share, cur3, prev3, markets, company, coordinators, trends, measures: MEASURES };
  }

  function computeCoordinators(data, M, months, cur3, mElapsed, share, markets) {
    const asOf = data.activity.asOf;
    const useLog = M === asOf;
    const list = data.activity.rows.map(c => {
      const g = data.goals[c.market] || {};
      const monthly = data.coordMonthly.filter(r => r.name === c.name && r.market === c.market && r.month && r.month <= M && r.month.slice(0, 4) === M.slice(0, 4));
      let ytd, source, sample = monthly.some(r => r.sample);
      if (useLog) {
        ytd = { completed: c.completed, withinSla: c.withinSla, visits: c.visits, res: c.res, csat: c.csat };
        source = 'Coordinator Activity log';
      } else if (monthly.length) {
        ytd = {
          completed: sum(monthly.map(r => r.completed).filter(isNum)),
          withinSla: sum(monthly.map(r => r.withinSla).filter(isNum)),
          visits: sum(monthly.map(r => r.visits).filter(isNum)),
          res: weighted(monthly.map(r => [r.res, r.completed])),
          csat: weighted(monthly.map(r => [r.csat, r.completed])),
        };
        source = sample ? 'Coordinator Monthly (sample values)' : 'Coordinator Monthly';
      } else {
        return { ...c, unavailable: true };
      }
      // Market-adjusted average: there is no monthly data per coordinator, so the coordinator's year-to-date average
      // (straight-line pace) is adjusted by their market's recent trend from Monthly Performance:
      // market projected year-end (last-3-month average) ÷ market straight-line pace (year-to-date average).
      // This assumes every coordinator in a market grew at the market's rate.
      const mkt = markets.find(m => m.name === c.market);
      const trend = mkt && isNum(mkt.projected.value) && isNum(mkt.pace.value) && mkt.pace.value > 0 ? mkt.projected.value / mkt.pace.value : 1;
      const goalPace = ytd.completed / c.fyGoal / share;
      const projected = goalPace * trend;
      const slaRaw = ratio(ytd.withinSla, ytd.completed) * 100;
      const visitPace = ytd.visits / c.visitsGoal / share;
      return { ...c, g, source, sample, trend, ytd, goalPace, projected, slaRaw, visitPace };
    }).filter(c => !c.unavailable);

    // SLA is matched to Monthly Performance (the official source): within each market, every coordinator's
    // within-SLA share is scaled by (market SLA Met % ÷ the coordinators' combined within-SLA share) for the same months.
    // This keeps each coordinator's position relative to their peers and makes the market total agree with Monthly Performance.
    const slaFactor = Object.create(null); // keyed by market name
    for (const mk of data.markets) {
      const cs = list.filter(c => c.market === mk);
      const logShare = ratio(sum(cs.map(c => c.ytd.withinSla).filter(isNum)), sum(cs.map(c => c.ytd.completed).filter(isNum)));
      const mktSla = weighted(months.map(k => data.perf[mk] && data.perf[mk][k]).filter(Boolean).map(r => [r.sla, r.completed]));
      slaFactor[mk] = isNum(logShare) && logShare > 0 && isNum(mktSla) ? mktSla / (logShare * 100) : 1;
    }

    const scored = list.map(c => {
      const { g, ytd, projected, visitPace } = c;
      const slaPct = c.slaRaw * (Object.hasOwn(slaFactor, c.market) ? slaFactor[c.market] : 1);
      // Each target is green (met), amber (watch) or red (off target), using the same bands as the table colours.
      const mOf = k => MEASURES.find(m => m.key === k);
      const bandsOf = {
        'Projected year-end': bandPace(projected), 'Site visit pace': bandPace(visitPace),
        CSAT: bandMeasure(mOf('csat'), ytd.csat, g.csatTarget), SLA: bandMeasure(mOf('sla'), slaPct, g.slaTarget),
        'Resolution time': bandMeasure(mOf('res'), ytd.res, g.resTarget),
      };
      const misses = Object.keys(bandsOf).filter(k => bandsOf[k] !== 'good'); // any target not met (blocks the bonus)
      const offTarget = misses.filter(k => bandsOf[k] === 'bad');            // red: needs leadership support
      const watch = misses.filter(k => bandsOf[k] !== 'bad');                // amber: watch only
      return {
        ...c,
        values: { goalPace: c.goalPace, projected, visitPace, csat: ytd.csat, sla: slaPct, slaRaw: c.slaRaw, res: ytd.res, completed: ytd.completed },
        misses, offTarget, watch,
      };
    });
    list.length = 0; list.push(...scored);

    const byMarket = Object.create(null); // keyed by market name
    for (const c of list) (byMarket[c.market] = byMarket[c.market] || []).push(c);

    // Bonus = every coordinator who meets all 5 targets; there is no cap on the number of bonuses.
    // Support = any target off target (red). Watch (amber) targets block the bonus but do not flag for support.
    list.forEach(c => {
      c.eligible = c.misses.length === 0;
      c.flagged = c.offTarget.length > 0;
      c.band = c.eligible ? 'bonus' : c.flagged ? 'support' : 'watch'; // watch = no red, at least one amber
    });
    // Listed by band (Bonus Eligible, Watch, Support needed), then fewest targets off target and on watch, then market and name.
    const BAND_ORDER = { bonus: 0, watch: 1, support: 2 };
    const mIdx = mk => markets.findIndex(m => m.name === mk);
    list.sort((a, b) => BAND_ORDER[a.band] - BAND_ORDER[b.band] || a.offTarget.length - b.offTarget.length
      || a.misses.length - b.misses.length || mIdx(a.market) - mIdx(b.market) || a.name.localeCompare(b.name));
    const marketIssues = Object.entries(byMarket).filter(([, cs]) => cs.length && cs.every(c => c.flagged)).map(([mk]) => mk);
    return { list, marketIssues, useLog, asOf, slaFactor, bonusCount: list.filter(c => c.band === 'bonus').length, anySample: list.some(c => c.sample) };
  }

  // Checks that do not depend on the selected month: reconciliation and cross-tab consistency.
  function checks(data) {
    const asOf = data.activity.asOf;
    const months = data.months.filter(k => k <= asOf && k.slice(0, 4) === asOf.slice(0, 4));
    const issues = [];
    const byMarket = data.markets.map(mk => {
      const rows = months.map(k => data.perf[mk][k]).filter(Boolean);
      const received = sum(rows.map(r => r.received).filter(isNum));
      const completed = sum(rows.map(r => r.completed).filter(isNum));
      const coords = data.activity.rows.filter(c => c.market === mk);
      const assigned = sum(coords.map(c => c.assigned).filter(isNum));
      const cCompleted = sum(coords.map(c => c.completed).filter(isNum));
      const within = sum(coords.map(c => c.withinSla).filter(isNum));
      const mktSla = weighted(rows.map(r => [r.sla, r.completed]));
      return { mk, received, completed, assigned, cCompleted, logSla: cCompleted ? (within / cCompleted) * 100 : null, mktSla };
    });
    for (const r of byMarket) {
      const d = r.assigned - r.received;
      // Assumption (documented in the planning doc): received on Monthly Performance is the official count. A shortfall is
      // requests received but not yet assigned to a coordinator; a surplus is reassignments (one request counted under two
      // coordinators). Completed counts agree within a few requests, so the log is not missing finished work. No score uses "assigned".
      if (d < 0) issues.push({ level: 'info', area: 'Assigned vs received', text: `${r.mk}: ${Math.abs(d)} requests received but not on any coordinator's log (${r.assigned} assigned vs ${r.received} received, year to date). Assumed to be waiting for assignment (part of the open backlog); a minimum if some requests were reassigned. No score uses this figure.` });
      if (d > 0) issues.push({ level: 'info', area: 'Assigned vs received', text: `${r.mk}: ${d} more requests assigned than received (${r.assigned} vs ${r.received}, year to date). Assumed to be reassignments (one request counted under two coordinators); completed counts still agree. No score uses this figure.` });
      const dc = r.cCompleted - r.completed;
      if (Math.abs(dc) > 0) issues.push({ level: 'info', area: 'Completed counts', text: `${r.mk}: coordinator completed total differs from the market total by ${Math.abs(dc)} (${r.cCompleted} vs ${r.completed}).` });
      if (isNum(r.logSla) && isNum(r.mktSla) && Math.abs(r.logSla - r.mktSla) >= 2) {
        // Closed by adjustment (Kevin, 12/5/2026): Monthly Performance is correct and coordinator SLA is scaled to match, so this is a note, not a warning.
        issues.push({ level: 'info', area: 'SLA by source', text: `${r.mk}: Activity Log within-SLA share ${r.logSla.toFixed(1)}% vs Monthly Performance (correct) ${r.mktSla.toFixed(1)}% (year to date), ${Math.abs(r.logSla - r.mktSla).toFixed(1)} pts ${r.logSla > r.mktSla ? 'higher' : 'lower'}. Coordinator SLA on this dashboard is scaled to match (×${(r.mktSla / r.logSla).toFixed(3)}). Figures read straight from the Activity Log, like the leadership update's 93%, ${r.logSla > r.mktSla ? 'overstate' : 'understate'} SLA.` });
      }
    }
    // Do the monthly coordinator rows add up to the YTD log?
    if (data.coordMonthly.length) {
      for (const c of data.activity.rows) {
        const rows = data.coordMonthly.filter(r => r.name === c.name && r.market === c.market && r.month <= asOf);
        const s = sum(rows.map(r => r.completed).filter(isNum));
        if (rows.length && s !== c.completed) issues.push({ level: 'warn', area: 'Coordinator Monthly', text: `${c.name}: monthly completed rows add to ${s}, but the Activity Log shows ${c.completed}.` });
      }
    }
    const allRows = data.markets.flatMap(mk => months.map(k => data.perf[mk][k]).filter(Boolean));
    const official = aggregate(allRows);
    const logCompleted = sum(data.activity.rows.map(c => c.completed).filter(isNum));
    const logWithin = sum(data.activity.rows.map(c => c.withinSla).filter(isNum));
    return {
      issues, asOf,
      reconciliation: {
        completionRate: official.completion, received: official.received, completed: official.completed,
        sla: official.sla, slaBlanks: allRows.filter(r => !isNum(r.sla)).length,
        logWithinShare: logCompleted ? (logWithin / logCompleted) * 100 : null, logWithin, logCompleted,
        logAssigned: sum(data.activity.rows.map(c => c.assigned).filter(isNum)),
        byMarket: byMarket.map(r => ({
          mk: r.mk, completion: r.received ? (r.completed / r.received) * 100 : null, mktSla: r.mktSla, logSla: r.logSla,
          logCompleted: r.cCompleted, waiting: r.received - r.assigned,
          // Requests logged within SLA beyond what the official market rate implies for the same completed requests.
          extraWithin: isNum(r.logSla) && isNum(r.mktSla) ? ((r.logSla - r.mktSla) / 100) * r.cCompleted : null,
        })),
      },
    };
  }

  window.MonitorMetrics = { compute, checks, MEASURES, PACE, AMBER, DEMAND_GROWTH_FLAG };
})();
