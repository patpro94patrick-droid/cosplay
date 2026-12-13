/* Cosplay scoring rules. Pure functions only, no DOM or Firebase, so they can be tested on their own.
   Every judge scores all five criteria. A judge's total is the sum of the five criterion points (max 100).
   Any number of judges (MIN_JUDGES to MAX_JUDGES). A contestant's final score is the average of the judges' totals. Highest average wins. */
(function (root) {
  const CRITERIA = [
    { key: 'costume',     name: 'Costume Accuracy and Presentation', max: 30, description: 'Resemblance to the chosen character, costume details, and overall appearance.' },
    { key: 'craft',       name: 'Creativity and Craftsmanship',      max: 25, description: 'Originality, resourcefulness, attention to detail, and effort put into the costume.' },
    { key: 'portrayal',   name: 'Character Portrayal',               max: 20, description: 'Ability to embody the character through expressions, gestures, and mannerisms.' },
    { key: 'presence',    name: 'Stage Presence and Confidence',     max: 15, description: 'Confidence, audience engagement, composure, and effective use of the stage.' },
    { key: 'performance', name: 'Performance and Entertainment',     max: 10, description: 'Overall impact, presentation, and how well the participant delivers their performance.' }
  ];
  const MIN_JUDGES = 3, MAX_JUDGES = 10;

  const asList = x => Array.isArray(x) ? x.filter(v => v !== null && v !== undefined) : Object.values(x || {}).filter(v => v !== null && v !== undefined);

  function validScore(value, index) {
    if (value === '' || value === null || value === undefined) return false;
    const n = Number(value);
    return Number.isFinite(n) && n >= 0 && n <= CRITERIA[index].max;
  }

  /* One judge's sheet for one contestant: returns the five numbers and their total, or null if incomplete. */
  function readSheet(sub) {
    if (!sub || !sub.c) return null;
    const c = [];
    for (let i = 0; i < CRITERIA.length; i++) {
      const v = Array.isArray(sub.c) ? sub.c[i] : sub.c[i];
      if (!validScore(v, i)) return null;
      c.push(Number(v));
    }
    return { c, total: c.reduce((a, b) => a + b, 0) };
  }

  /* contestants: active contestants. judgeUids: array of up to 3 uids by judge position.
     scores: { contestantId: { judgeUid: { c: [5 numbers] } } } */
  function computeBoard(contestants, judgeUids, scores) {
    const list = judgeUids || [];
    const uids = Array.from({ length: Math.max(MIN_JUDGES, list.length) }, (_, i) => list[i] || null);
    const judgeCount = uids.length;
    const entries = (contestants || []).map(p => {
      const sheets = uids.map(uid => uid ? readSheet(scores?.[p.id]?.[uid]) : null);
      const done = sheets.filter(Boolean);
      const n = done.length;
      const avg = n ? done.reduce((a, s) => a + s.total, 0) / n : null;
      const criteriaAvg = CRITERIA.map((_, i) => n ? done.reduce((a, s) => a + s.c[i], 0) / n : null);
      return { ...p, n, avg, criteriaAvg, judgeTotals: sheets.map(s => s ? s.total : null), judgeDone: sheets.map(Boolean) };
    });
    const ranked = entries.filter(e => e.n > 0).sort((a, b) => b.avg - a.avg || (Number(a.no) || 0) - (Number(b.no) || 0));
    let last = null, rank = 0;
    ranked.forEach((r, i) => { const v = r.avg.toFixed(2); if (i === 0 || v !== last) rank = i + 1; r.rank = rank; last = v; });
    const pending = entries.filter(e => e.n === 0).sort((a, b) => (Number(a.no) || 0) - (Number(b.no) || 0));
    const final = entries.length > 0 && entries.every(e => e.n === judgeCount);
    return { judgeCount, ranked, pending, final, scoredCount: ranked.length, total: entries.length, sheetsIn: entries.reduce((a, e) => a + e.n, 0) };
  }

  const api = { CRITERIA, MIN_JUDGES, MAX_JUDGES, asList, validScore, readSheet, computeBoard };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.Scoring = api;
})(typeof window !== 'undefined' ? window : globalThis);
