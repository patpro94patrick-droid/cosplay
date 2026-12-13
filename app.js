/* Cosplay Competition live leaderboard.
   Three or more judges each score all five criteria for every contestant (solo or team).
   A contestant's final score is the average of all the judges' totals; the highest average wins. */
const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
const { CRITERIA, MIN_JUDGES, MAX_JUDGES, asList, validScore, readSheet, computeBoard } = window.Scoring;
const DEFAULT_TITLE = 'Cosplay Competition';

let db = null, auth = null, storage = null, AUTH_USER = null, ROLE = null, JUDGE_INDEX = null;
let S = { cfg: null, scores: {}, show: true, ready: false, mine: {} }, message = '';
let judgeDraft = null, justLocked = new Set();
let selectedId = null, editingId = null, confettiDone = false, bgBuilt = false;
const openIds = new Set();
let scoresRef = null, scoresCb = null, mineRefs = {};
const loaded = { cfg: false, show: false, scores: false };
const setPart = (k, v) => { S[k] = v; loaded[k] = true; S.ready = Object.values(loaded).every(Boolean); if (S.ready) render(); };

const configOK = !!(window.FIREBASE_CONFIG && window.FIREBASE_CONFIG.apiKey && window.FIREBASE_CONFIG.authDomain && window.FIREBASE_CONFIG.databaseURL && window.FIREBASE_CONFIG.projectId && window.FIREBASE_CONFIG.appId);
if (configOK) {
  try {
    firebase.initializeApp(window.FIREBASE_CONFIG);
    db = firebase.database(); auth = firebase.auth(); storage = firebase.storage();
    auth.setPersistence(firebase.auth.Auth.Persistence.LOCAL).catch(console.warn);
    db.ref('.info/connected').on('value', s => { const el = $('#conn'); if (el) { el.textContent = s.val() ? 'Live' : 'Offline, reconnecting'; el.className = s.val() ? 'on' : ''; } });
    db.ref('cfg').on('value', s => { setPart('cfg', s.val() || {}); syncMine(); });
    db.ref('show').on('value', s => { const next = s.val() !== false, changed = next !== S.show; S.show = next; loaded.show = true; if (changed || !scoresRef) attachScores(); S.ready = Object.values(loaded).every(Boolean); if (S.ready) render(); });
    attachScores();
    auth.onAuthStateChanged(async u => {
      detachMine(); AUTH_USER = u; ROLE = null; JUDGE_INDEX = null; S.mine = {};
      if (u) { try { const r = (await db.ref('roles/' + u.uid).once('value')).val(); ROLE = r?.role || null; JUDGE_INDEX = r?.judgeIndex === undefined ? null : Number(r.judgeIndex); } catch (e) { message = 'Unable to read account role: ' + e.message; } }
      attachScores(); syncMine(); render(true);
    });
  } catch (e) { $('#conn').textContent = 'Connection error'; $('#app').innerHTML = '<div class="wrap"><h1 class="gold">Firebase connection error</h1><p class="err">' + esc(e.message) + '</p></div>'; }
} else { $('#conn').textContent = 'Setup required'; $('#app').innerHTML = '<div class="wrap"><h1 class="gold">Firebase setup required</h1><p class="err">Add your Firebase Web App configuration to firebase-config.js, then reload.</p></div>'; }
addEventListener('hashchange', () => render(true));

/* ---------- data helpers ---------- */
const eventTitle = () => (S.cfg?.event?.title || '').trim() || DEFAULT_TITLE;
const allContestants = () => asList(S.cfg?.contestants).sort((a, b) => (+a.no) - (+b.no));
const active = () => allContestants().filter(p => !p.disqualified);
const judgeSlots = () => { const j = S.cfg?.judges; const arr = Array.isArray(j) ? j : Object.values(j || {}); return Array.from({ length: Math.max(MIN_JUDGES, arr.length) }, (_, i) => arr[i] || {}); };
const judgeCount = () => judgeSlots().length;
const judgeUids = () => judgeSlots().map(j => j.uid || null);
const isAdmin = () => !!AUTH_USER && ROLE === 'admin';
const isJudge = () => !!AUTH_USER && ROLE === 'judge' && Number.isInteger(JUDGE_INDEX) && JUDGE_INDEX >= 0 && JUDGE_INDEX < judgeCount() && judgeUids()[JUDGE_INDEX] === AUTH_USER.uid;
const initials = n => String(n || '').split(/\s+/).slice(0, 2).map(v => v[0] || '').join('').toUpperCase();
/* Participants: each team member with their own character. Older entries only have a comma-separated "members" text, which still works. */
const participantsOf = p => {
  const arr = Array.isArray(p.participants) ? p.participants : Object.values(p.participants || {});
  const list = arr.filter(x => x && x.name).map(x => ({ name: String(x.name), character: String(x.character || '') }));
  return list.length ? list : String(p.members || '').split(/[,\n]/).map(s => s.trim()).filter(Boolean).map(name => ({ name, character: '' }));
};
const membersOf = p => participantsOf(p).map(x => x.name);
const partLine = x => x.character ? `${x.name} (${x.character})` : x.name;
const membersText = p => participantsOf(p).map(partLine).join('; ');
const membersHtml = p => participantsOf(p).map(x => esc(partLine(x))).join('<br>');
const musicHtml = m => /^https?:\/\//i.test(m || '') ? `<a href="${esc(m)}" target="_blank" rel="noopener">${esc(m)}</a>` : esc(m || '');
const participantRow = (x = {}) => `<div class="part-row"><input class="p-name" placeholder="Participant name" maxlength="100" value="${esc(x.name || '')}" aria-label="Participant name"><input class="p-char" placeholder="Their character and series" maxlength="120" value="${esc(x.character || '')}" aria-label="Participant character"><button type="button" class="ghost danger" onclick="this.parentElement.remove()" aria-label="Remove participant">✕</button></div>`;
const participantsBox = (id, list) => `<div class="part-box"><label>Participants and their own characters (teams)</label><p class="muted">Add each member with the character they play. Leave empty for solo entries.</p><div id="${id}-rows">${list.map(participantRow).join('')}</div><button type="button" class="ghost" onclick="addParticipantRow('${id}')">+ Add participant</button></div>`;
function addParticipantRow(id) { const rows = $('#' + id + '-rows'); if (!rows) return; rows.insertAdjacentHTML('beforeend', participantRow()); rows.lastElementChild.querySelector('input').focus(); }
const readParticipants = id => [...document.querySelectorAll('#' + id + '-rows .part-row')].map(r => ({ name: r.querySelector('.p-name').value.trim(), character: r.querySelector('.p-char').value.trim() })).filter(x => x.name || x.character);
const typeLabel = p => p.type === 'team' ? 'Team' + (membersOf(p).length ? ' of ' + membersOf(p).length : '') : 'Solo';
const subtitle = p => [`No. ${p.no}`, typeLabel(p), p.character ? 'as ' + p.character : ''].filter(Boolean).join(' · ');
const typeTag = p => `<span class="tag ${p.type === 'team' ? 'team' : 'solo'}">${p.type === 'team' ? 'TEAM' : 'SOLO'}</span>`;
const avatar = p => `<span class="av">${esc(initials(p.name))}${p.photo ? `<img src="${esc(p.photo)}" alt="" onerror="this.remove()">` : ''}</span>`;
const fmt = n => Number(n).toFixed(2);

function attachScores() {
  if (!db) return;
  if (scoresRef && scoresCb) scoresRef.off('value', scoresCb);
  scoresRef = db.ref('scores');
  scoresCb = s => setPart('scores', s.val() || {});
  // Reads are refused while the administrator hides scores; the board then simply shows nothing.
  scoresRef.on('value', scoresCb, () => setPart('scores', {}));
}
function detachMine() { Object.values(mineRefs).forEach(x => x.ref.off('value', x.cb)); mineRefs = {}; }
function syncMine() {
  if (!(db && AUTH_USER && ROLE === 'judge')) { detachMine(); return; }
  const ids = new Set(active().map(p => p.id));
  Object.keys(mineRefs).forEach(id => { if (!ids.has(id)) { mineRefs[id].ref.off('value', mineRefs[id].cb); delete mineRefs[id]; delete S.mine[id]; } });
  ids.forEach(id => {
    if (mineRefs[id]) return;
    const ref = db.ref(`scores/${id}/${AUTH_USER.uid}`), cb = s => { if (s.exists()) S.mine[id] = s.val(); else delete S.mine[id]; render(); };
    ref.on('value', cb, () => {}); mineRefs[id] = { ref, cb };
  });
}

function ensureBackgroundEffects(){if(bgBuilt)return;bgBuilt=true;const root=document.createElement('div');root.id='leaderboard-effects';root.className='bg-anim';root.setAttribute('aria-hidden','true');root.innerHTML='<div class="spotlight teal"></div><div class="spotlight orange"></div><div class="spotlight red"></div><div class="streaks"></div><div class="embers"></div>';document.body.prepend(root);const streaks=root.querySelector('.streaks');for(let i=0;i<7;i++){const x=document.createElement('i');x.className='streak';x.style.setProperty('--delay',`${-i*1.17}s`);x.style.setProperty('--duration',`${6+(i%5)}s`);x.style.setProperty('--left',`${(i*17)%100}%`);streaks.append(x)}const n=matchMedia('(max-width: 599px)').matches?12:24,embers=root.querySelector('.embers');for(let i=0;i<n;i++){const x=document.createElement('i');x.className='ember';x.style.setProperty('--size',`${2+(i%3)}px`);x.style.setProperty('--left',`${(i*37.7)%100}%`);x.style.setProperty('--duration',`${10+(i%11)}s`);x.style.setProperty('--delay',`${-(i%17)}s`);x.style.setProperty('--drift',`${(i%2?1:-1)*(12+(i%30))}px`);x.classList.add(i%3?'gold':'red');embers.append(x)}if(!window.__leaderVisibility){document.addEventListener('visibilitychange',()=>document.body.classList.toggle('tab-hidden',document.hidden));window.__leaderVisibility=true}}
function removeBackgroundEffects(){document.getElementById('leaderboard-effects')?.remove();bgBuilt=false}

function render(force = false) {
  const active_ = document.activeElement; if (!force && active_ && /INPUT|TEXTAREA|SELECT/.test(active_.tagName)) return;
  const route = (location.hash || '#/').replace('#/', '') || '';
  document.body.classList.toggle('leaderboard-page', route === '');
  document.body.classList.toggle('judge-page', route === 'judge');
  if (route === '') ensureBackgroundEffects(); else removeBackgroundEffects();
  ['n0', 'n1', 'n2'].forEach((id, i) => { const el = $('#' + id); if (el) el.className = ((route === '' && i === 0) || (route === 'judge' && i === 1) || (route === 'admin' && i === 2)) ? 'on' : ''; });
  const bt = $('#brand-title'); if (bt) bt.textContent = eventTitle(); document.title = eventTitle() + ' | Live Leaderboard';
  if (!S.ready) return;
  $('#app').innerHTML = route === 'judge' ? judgeView() : route === 'admin' ? adminView() : leaderboardView();
  if (route === '' && $('.spot.final') && !confettiDone) { confettiDone = true; burst($('.spot.final')); }
}
function burst(target) {
  if (!target || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  // The burst lives outside #app so a live re-render of the board does not wipe it.
  const r = target.getBoundingClientRect(), host = document.createElement('div');
  host.style.cssText = `position:fixed;left:${r.left + r.width / 2}px;top:${Math.max(80, r.top + r.height / 2)}px;width:0;height:0;pointer-events:none;z-index:50`;
  for (let i = 0; i < 36; i++) { const e = document.createElement('i'), a = Math.random() * Math.PI * 2, d = 90 + Math.random() * 200; e.className = 'winner-confetti'; e.style.setProperty('--dx', Math.cos(a) * d + 'px'); e.style.setProperty('--dy', Math.sin(a) * d * .6 + 'px'); e.style.setProperty('--delay', Math.random() * .35 + 's'); host.append(e); }
  document.body.append(host); setTimeout(() => host.remove(), 2600);
}
function keepOpen(id, open) { open ? openIds.add(id) : openIds.delete(id); }

/* ---------- sign in ---------- */
function signIn(role) {
  if (!auth || !db) { message = 'Firebase is not initialized. Check firebase-config.js.'; render(true); return; }
  const email = $('#login-email')?.value.trim(), password = $('#login-password')?.value;
  if (!email || !password) { message = 'Enter your email and password.'; render(true); return; }
  auth.signInWithEmailAndPassword(email, password).then(async cred => {
    const r = (await db.ref('roles/' + cred.user.uid).once('value')).val();
    if (!r || r.role !== role) { await auth.signOut(); message = 'This account does not have the required access. Ask the administrator to verify its role.'; render(true); return; }
    message = ''; // onAuthStateChanged finishes loading the role and re-renders
  }).catch(e => { message = (e.code === 'auth/invalid-credential' || e.code === 'auth/wrong-password' || e.code === 'auth/user-not-found') ? 'Email or password is incorrect.' : e.message; render(true); });
}
function signOut() { auth?.signOut(); selectedId = null; message = ''; }
function loginView(role) { return `<div class="wrap"><h1 class="gold">${role === 'admin' ? 'Administrator' : 'Judge'} sign in</h1><div class="card"><label for="login-email">Email address</label><input id="login-email" type="email" autocomplete="username"><label for="login-password">Password</label><input id="login-password" type="password" autocomplete="current-password" onkeydown="if(event.key==='Enter')signIn('${role}')"><button onclick="signIn('${role}')">Sign in</button><div class="err">${esc(message)}</div></div></div>`; }
function noAccess(title, text) { return `<div class="wrap"><h1 class="gold">${title}</h1><p class="err">${text}</p><button class="ghost" onclick="signOut()">Sign out</button></div>`; }
function signedInShell(title, body) {
  const label = ROLE === 'judge' ? (judgeSlots()[JUDGE_INDEX]?.name || AUTH_USER?.email) : AUTH_USER?.email;
  return `<div class="jh"><div><div class="muted">${title}</div><h1 class="gold">${esc(label || 'Account')}</h1></div><button class="ghost" onclick="signOut()" style="margin:0;width:auto">Sign out</button></div>${body}`;
}

/* ---------- public leaderboard ---------- */
function leaderboardView() {
  const title = esc(eventTitle()), list = active();
  if (!list.length) return `<div class="hero"><h1 class="gold">${title}</h1><p>Official live standings</p><p class="muted">No contestants have been added yet.</p></div>`;
  const board = computeBoard(list, judgeUids(), S.show ? S.scores : {});
  const status = !S.show ? '' : board.final ? '<span class="tag fin">FINAL RESULTS</span>' : '<span class="tag live">LIVE · PROVISIONAL</span>';
  const hero = `<div class="hero"><h1 class="gold">${title}</h1><p>Official live standings</p><p class="muted">${S.show ? `Each of the ${judgeCount()} judges scores every contestant on five criteria. A contestant's score is the average of the judges' totals out of 100, and the highest average wins. Standings update as soon as a judge submits.` : 'The organizers have hidden the scores for now.'}</p><div class="stat">${S.show ? `<b>${board.scoredCount}</b> of ${board.total} contestants scored` : 'Scores hidden'}</div> ${status}</div>`;
  const tops = S.show ? board.ranked.filter(r => r.rank === 1) : [];
  const spot = tops.map(p => {
    const tie = tops.length > 1;
    const label = board.final ? (tie ? 'Champions (tie)' : 'Champion') : (tie ? 'Tied for the lead' : 'Current leader');
    return `<section class="spot ${board.final ? 'final' : ''}">${avatar(p)}<div><div class="spot-kicker">${label} ${typeTag(p)}</div><h2>${esc(p.name)}</h2><p class="spot-sub muted">${esc(subtitle(p))}</p></div><div class="spot-score">${fmt(p.avg)}<small>average of ${p.n} judge${p.n > 1 ? 's' : ''} · out of 100</small></div></section>`;
  }).join('');
  const chips = x => `<span class="chips">${x.judgeDone.map((d, i) => `<span class="jc ${d ? 'on' : ''}">J${i + 1}</span>`).join('')}</span>`;
  const detail = x => {
    const mem = x.type === 'team' && membersOf(x).length ? `<p class="team-members muted">Team members:<br>${membersHtml(x)}</p>` : '';
    return `<details class="bd" ${openIds.has(x.id) ? 'open' : ''} ontoggle="keepOpen('${x.id}',this.open)"><summary>Score breakdown</summary><div class="bd-body">${mem}${CRITERIA.map((cr, i) => `<div class="crit-bar"><span>${esc(cr.name)}</span><span class="track"><i style="width:${x.criteriaAvg[i] / cr.max * 100}%"></i></span><b>${fmt(x.criteriaAvg[i])} / ${cr.max}</b></div>`).join('')}</div></details>`;
  };
  const ranked = board.ranked.map(x => `<li><div class="row${x.rank <= 3 ? ' r' + x.rank : ''}"><span class="rk">${x.rank}</span>${avatar(x)}<span class="nm">${esc(x.name)}<small>${esc(subtitle(x))}</small>${chips(x)}<span class="score-meter"><span class="score-fill" style="width:${Math.min(100, x.avg)}%"></span></span></span><span class="sc">${fmt(x.avg)}<small>/ 100</small></span></div>${detail(x)}</li>`).join('');
  const pending = board.pending.map(x => `<li><div class="row pending"><span class="rk">–</span>${avatar(x)}<span class="nm">${esc(x.name)}<small>${esc(subtitle(x))}</small>${chips(x)}</span><span class="sc">${S.show ? 'Awaiting scores' : 'Hidden'}</span></div></li>`).join('');
  const ties = board.ranked.some((r, i) => i && r.rank === board.ranked[i - 1].rank);
  const rubric = `<section class="card"><h3>How the winner is decided</h3><p class="muted">All ${judgeCount()} judges score all five criteria below. A judge's total is out of 100, and the final score is the average of the ${judgeCount()} totals.</p><div class="rubric">${CRITERIA.map(c => `<div><b>${c.max}%</b><span>${esc(c.name)}</span></div>`).join('')}</div></section>`;
  return `${hero}${spot}<section class="card board-card"><div class="board-top"><h2>Rankings</h2><span class="muted">${S.show ? 'Tap “Score breakdown” to see the criteria averages.' : ''}</span></div><ol class="tbl"><li class="board-head"><span>RANK</span><span></span><span>CONTESTANT</span><span>SCORE / 100</span></li>${ranked}${pending}</ol>${ties ? '<p class="muted">Contestants with the same average share a rank.</p>' : ''}</section>${rubric}`;
}

/* ---------- judge flow: pick a contestant, score the five criteria, submit, next ---------- */
const draftKey = () => 'cosplay2026-draft-' + AUTH_USER.uid;
function getDraft() { try { return JSON.parse(localStorage.getItem(draftKey()) || '{}'); } catch { return {}; } }
function setDraft(d) { try { localStorage.setItem(draftKey(), JSON.stringify(d)); } catch {} }
const draftValues = id => { const d = getDraft()[id] || {}; return CRITERIA.map((_, i) => d[i] ?? ''); };
const draftTotal = vals => vals.reduce((a, v, i) => a + (validScore(v, i) ? Number(v) : 0), 0);
const draftComplete = vals => vals.every((v, i) => validScore(v, i));

/* Judges fill in every card first. One SUBMIT ALL button appears only when every contestant has all five scores. */
function readyState() {
  const list = active(), todo = list.filter(p => !S.mine[p.id]), ready = todo.filter(p => draftComplete(draftValues(p.id)));
  return { list, todo, ready, all: todo.length > 0 && ready.length === todo.length, complete: list.length - todo.length + ready.length };
}
function dockHtml() {
  const r = readyState();
  if (!r.todo.length) return '<p class="done">You have scored every contestant. Thank you!</p>';
  if (!r.all) return `<p class="muted">${r.ready.length} of ${r.todo.length} contestants fully scored. The submit button appears once every contestant has all five scores.</p>`;
  return `<button id="submit-all" onclick="submitAll()">SUBMIT ALL SCORES</button><p class="muted">All ${r.todo.length} contestants are scored. Check your scores, then submit. You cannot change them after submitting.</p><div class="err" id="submit-err"></div>`;
}
function refreshDock() {
  const r = readyState(), dock = $('#submit-dock'), t = $('#prog-text'), b = $('#prog-bar');
  if (dock) dock.innerHTML = dockHtml();
  if (t) t.textContent = `${r.complete} of ${r.list.length} contestants scored`;
  if (b) b.style.width = (r.list.length ? r.complete / r.list.length * 100 : 0) + '%';
}
function judgeView() {
  if (!AUTH_USER) return loginView('judge');
  if (!isJudge()) return noAccess('Judge access', 'This account is not saved as one of the judges. Contact the administrator.');
  const r = readyState(), list = r.list;
  if (!list.length) return signedInShell('JUDGE SCORING', '<div class="card"><p class="muted">No contestants have been added yet.</p></div>');
  const header = `<div class="card"><b id="prog-text">${r.complete} of ${list.length} contestants scored</b><div class="progress-line"><i id="prog-bar" style="width:${r.complete / list.length * 100}%"></i></div><p class="muted">Enter all five scores on every contestant's card. Your scores are saved on this device as you type. When every contestant is scored, a submit button appears at the bottom to send all your scores at once. Submitted scores are locked; only the administrator can reopen one.</p></div>`;
  return signedInShell('JUDGE SCORING', header + `<div class="judge-grid">${list.map((p, i) => scoreCard(p, i)).join('')}</div><div class="card jg-dock" id="submit-dock">${dockHtml()}</div>`);
}
/* One contestant's card in the judge grid: header, five score boxes, live total, submit. */
function cardHead(p) {
  const mem = p.type === 'team' && membersOf(p).length ? `<div class="jg-members">${membersHtml(p)}</div>` : '';
  const sub = [p.character, p.section].filter(Boolean).map(esc).join(' · ');
  return `<div class="jg-head">${avatar(p)}<div class="jg-who"><div class="jg-kicker">${typeTag(p)}</div><h3>No. ${p.no} · ${esc(p.name)}</h3>${sub ? `<div class="jg-sub">${sub}</div>` : ''}</div></div>${mem}`;
}
function scoreCard(p, idx = 0) {
  const mine = S.mine[p.id];
  if (mine) {
    const sheet = readSheet(mine);
    return `<section class="card jg-card locked ${justLocked.has(p.id) ? 'just-locked' : ''}" style="--i:${idx}">${cardHead(p)}${CRITERIA.map((cr, i) => `<div class="jg-crit"><label>${esc(cr.name)}<small>(max ${cr.max})</small></label><b class="jg-val">${sheet ? fmt(sheet.c[i]) : '–'}</b></div>`).join('')}<div class="jg-total">Your total <b>${sheet ? fmt(sheet.total) : '–'}</b><small>/ 100</small></div><div class="jg-locked">Submitted and locked ✓</div></section>`;
  }
  const vals = draftValues(p.id), ok = draftComplete(vals);
  return `<section class="card jg-card">${cardHead(p)}${CRITERIA.map((cr, i) => `<div class="jg-crit" title="${esc(cr.description)}"><label for="sc-${p.id}-${i}">${esc(cr.name)}<small>(max ${cr.max})</small></label><input id="sc-${p.id}-${i}" type="number" min="0" max="${cr.max}" step="0.01" inputmode="decimal" value="${esc(vals[i])}" oninput="editScore('${p.id}',${i},this.value)" onkeydown="scoreKey(event,this)"></div>`).join('')}<div class="jg-total">Your total <b id="tot-${p.id}">${fmt(draftTotal(vals))}</b><small>/ 100</small></div><p class="jg-state ${ok ? 'ok' : ''}" id="hint-${p.id}">${ok ? 'Complete ✓' : 'Enter all five scores.'}</p></section>`;
}
function scoreKey(e, el) {
  if (e.key !== 'Enter') return; e.preventDefault();
  const card = el.closest('.jg-card'), ins = [...card.querySelectorAll('input')], i = ins.indexOf(el);
  (ins[i + 1] || card.nextElementSibling?.querySelector('input'))?.focus();
}
function editScore(id, i, v) {
  const d = getDraft(); d[id] ??= {}; d[id][i] = v; setDraft(d);
  const vals = draftValues(id), ok = draftComplete(vals);
  const t = $('#tot-' + id), h = $('#hint-' + id);
  if (t) t.textContent = fmt(draftTotal(vals));
  if (h) { h.textContent = ok ? 'Complete ✓' : 'Enter all five scores.'; h.classList.toggle('ok', ok); }
  refreshDock();
}
async function submitAll() {
  const r = readyState(), err = $('#submit-err'), btn = $('#submit-all');
  if (!isJudge() || !r.all) return;
  if (!confirm(`Submit your scores for all ${r.todo.length} contestants?\n\nYou cannot change them after submitting.`)) return;
  if (btn) { btn.disabled = true; btn.textContent = 'Submitting…'; }
  if (err) err.textContent = '';
  const updates = {}, mine = {};
  r.todo.forEach(p => {
    const c = draftValues(p.id).map(Number);
    updates[`scores/${p.id}/${AUTH_USER.uid}`] = { c, submittedAt: firebase.database.ServerValue.TIMESTAMP };
    mine[p.id] = { c, submittedAt: Date.now() };
  });
  try {
    await db.ref().update(updates); // one atomic write: either every score is saved or none
    const d = getDraft(); r.todo.forEach(p => delete d[p.id]); setDraft(d);
    Object.assign(S.mine, mine);
    justLocked = new Set(Object.keys(mine)); render(true); setTimeout(() => justLocked.clear(), 60); celebrate(r.todo.length);
  } catch (e) {
    if (btn) { btn.disabled = false; btn.textContent = 'SUBMIT ALL SCORES'; }
    if (err) err.textContent = `Submission failed (${e?.code || 'error'}): ${e?.message || e}. Nothing was saved. Check the database rules and that your account is saved as a judge.`;
  }
}
// Confirmation animation after the database has accepted the scores: crown drop, light rings, confetti arc, count-up, tap to skip.
function celebrate(count = 0) {
  document.getElementById('submission-celebration')?.remove();
  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const colors = ['#dec26e', '#d5e279', '#fff6e8', '#e08ac9', '#f2a65a'];
  const pieces = reduce ? '' : Array.from({ length: 72 }, (_, i) => {
    const ang = (i / 72) * Math.PI * 2 + (i % 3) * 0.17, dist = 160 + (i * 37 % 260);
    const x = Math.round(Math.cos(ang) * dist), up = -Math.round(120 + (i * 53 % 190)), fall = Math.round(180 + (i * 29 % 260));
    return `<i style="--x:${x}px;--up:${up}px;--fall:${fall}px;--r:${(i * 83) % 720 - 360}deg;--d:${(i % 12) * 28}ms;--c:${colors[i % colors.length]};--w:${6 + (i % 3) * 2}px;--h:${9 + (i % 4) * 3}px"></i>`;
  }).join('');
  const o = document.createElement('div');
  o.id = 'submission-celebration'; o.setAttribute('role', 'status'); o.setAttribute('aria-live', 'polite');
  o.innerHTML = `<div class="cel-glow"></div><div class="cel-stage"><div class="cel-rings"><i></i><i></i><i></i></div><div class="cel-crown" aria-hidden="true">♛<span class="cel-shine"></span></div><div class="cel-confetti" aria-hidden="true">${pieces}</div><div class="cel-msg"><strong>SCORES SUBMITTED</strong><span><b class="cel-count">0</b> contestant${count === 1 ? '' : 's'} scored · now on the leaderboard</span><small>Tap anywhere to continue</small></div></div>`;
  document.body.appendChild(o);
  const close = () => { o.classList.add('cel-out'); setTimeout(() => o.remove(), 500); };
  o.addEventListener('click', close);
  const el = o.querySelector('.cel-count'), t0 = performance.now(), dur = 900;
  if (reduce || !count) el.textContent = count; else {
    const tick = now => { const k = Math.min(1, (now - t0 - 700) / dur); el.textContent = Math.round(count * (1 - Math.pow(1 - Math.max(0, k), 3))); if (k < 1 && o.isConnected) requestAnimationFrame(tick); };
    requestAnimationFrame(tick);
  }
  setTimeout(() => { if (o.isConnected) close(); }, reduce ? 2200 : 4200);
}

/* ---------- administrator ---------- */
function adminView() {
  if (!AUTH_USER) return loginView('admin');
  if (!isAdmin()) return noAccess('Administrator access', 'This account is not an administrator.');
  const slots = judgeSlots(), people = allContestants();
  const board = computeBoard(people.filter(p => !p.disqualified), judgeUids(), S.scores);
  const draft = judgeDraft || slots, canRemove = draft.length > MIN_JUDGES;
  const judgeRows = draft.map((_, i) => `<div class="grid score-setting"><div><label>Judge ${i + 1} display name</label><input id="judge-name-${i}" value="${esc(draft[i].name || 'Judge ' + (i + 1))}"></div><div><label>Firebase Auth UID</label><input id="judge-uid-${i}" value="${esc(draft[i].uid || '')}" placeholder="Paste the user's Firebase UID"></div>${canRemove && i === draft.length - 1 ? `<div><button class="ghost danger" onclick="removeLastJudge()">Remove Judge ${i + 1}</button></div>` : ''}</div>`).join('');

  const manage = people.map(p => editingId === p.id ? editForm(p) : `<div class="admin-person ${p.disqualified ? 'disqualified' : ''}"><div class="person-info">${p.photo ? `<img class="candidate-thumb" src="${esc(p.photo)}" alt="${esc(p.name)} photo">` : ''}<b>No. ${p.no} · ${esc(p.name)}</b><div class="muted">${esc(typeLabel(p))}${p.character ? ' · ' + esc(p.character) : ''}${p.type === 'team' && membersOf(p).length ? ' · ' + esc(membersText(p)) : ''}</div>${p.music ? `<div class="muted">Music: ${musicHtml(p.music)}</div>` : ''}<div class="${p.disqualified ? 'status-dq' : 'status-active'}">${p.disqualified ? 'DISQUALIFIED' : 'ACTIVE'}</div></div><div class="person-actions"><label class="muted">Photo <input type="file" accept="image/png,.png" onchange="replacePhoto('${p.id}',this.files[0])"></label><button class="ghost" onclick="startEdit('${p.id}')">Edit details</button><button class="ghost" onclick="toggleDQ('${p.id}',${!p.disqualified})">${p.disqualified ? 'Reinstate' : 'Disqualify'}</button><button class="ghost danger" onclick="removeContestant('${p.id}')">Remove</button></div></div>`).join('') || '<p class="muted">No contestants yet.</p>';

  const cell = (x, i) => { const uid = judgeUids()[i]; return x.judgeDone[i] ? `${fmt(x.judgeTotals[i])}<br><button class="ghost" onclick="reopen('${x.id}','${uid}')">Reopen</button>` : '<span class="muted">waiting</span>'; };
  const resultRow = x => `<tr><td>${x.rank ?? '–'}</td><td>${x.no} · ${esc(x.name)}<br><small class="muted">${esc(typeLabel(x))}${x.character ? ' · ' + esc(x.character) : ''}</small></td>${slots.map((_, i) => `<td>${cell(x, i)}</td>`).join('')}<td><b>${x.avg === null ? '–' : fmt(x.avg)}</b></td></tr>`;
  const results = `<div class="table-scroll"><table class="matrix"><tr><th>Rank</th><th>Contestant</th>${slots.map((_, i) => `<th>${esc(slots[i].name || 'Judge ' + (i + 1))}<br><small>total / 100</small></th>`).join('')}<th>Average</th></tr>${[...board.ranked, ...board.pending].map(resultRow).join('') || `<tr><td colspan="${slots.length + 3}">No contestants yet.</td></tr>`}</table></div><p class="muted">${board.final ? 'All judges have scored every contestant: results are FINAL.' : `Results are provisional until all ${slots.length} judges have scored every contestant.`}</p>`;

  return signedInShell('ADMIN DASHBOARD', `
<div class="card backup-card"><h3>Backup and data export</h3><p class="muted">Download an Excel workbook with the results, every judge's criterion scores, the judges and the criteria.</p><button onclick="downloadCompleteScores()">Download Complete Scores (.xlsx)</button><span id="backup-export-msg" class="muted" aria-live="polite"></span></div>
<div class="card"><h3>Event title and score visibility</h3><label for="event-title">Event title shown at the top of the site</label><input id="event-title" value="${esc(S.cfg?.event?.title || '')}" placeholder="${DEFAULT_TITLE}" maxlength="80"><button onclick="saveTitle()">Save title</button><span id="title-save-msg" class="err"></span><p class="muted">Scores are currently ${S.show ? 'visible to everyone' : 'hidden from the public'}.</p><button onclick="setVisibility(${!S.show})">${S.show ? 'Hide scores' : 'Show scores'}</button></div>
<div class="card"><h3>The judges (${draft.length})</h3><p class="muted">Create each judge's user in Firebase Authentication first, then paste the UID. Saving assigns the judge role in the database. Minimum ${MIN_JUDGES}, maximum ${MAX_JUDGES}. Adding a judge means every contestant needs that judge's score before results are FINAL.</p>${judgeRows}<div class="btn-row"><button class="ghost" onclick="addJudgeRow()" ${draft.length >= MAX_JUDGES ? 'disabled' : ''}>+ Add another judge</button><button onclick="saveJudges()">Save judges</button></div><span id="judge-save-msg" class="err"></span></div>
<div class="card candidate-entry"><h3>Add a contestant</h3><p class="muted">Add solo cosplayers and teams the same way. The PNG photo is optional.</p><div class="grid score-setting"><div><label for="new-no">Contestant number</label><input id="new-no" type="number" min="1" step="1" placeholder="e.g. 1"></div><div><label for="new-type">Entry type</label><select id="new-type"><option value="solo">Solo</option><option value="team">Team</option></select></div><div><label for="new-name">Cosplayer name or team name</label><input id="new-name" maxlength="100"></div><div><label for="new-character">Character and series (optional)</label><input id="new-character" maxlength="120" placeholder="e.g. Nezuko Kamado, Demon Slayer"></div><div><label for="new-members">Team members (teams only, separated by commas)</label><input id="new-members" maxlength="400"></div><div><label for="new-section">Section or school (optional)</label><input id="new-section" maxlength="80"></div><div><label for="new-music">Music (link or where the file is, optional)</label><input id="new-music" maxlength="300" placeholder="e.g. https://youtu.be/... or In the drive"></div><div><label for="new-photo">Photo (PNG only)</label><input id="new-photo" type="file" accept="image/png,.png"><small class="muted">PNG · maximum 5 MB</small></div></div>${participantsBox('new-part', [])}<button id="add-btn" onclick="addContestant()">Add contestant</button><span id="add-msg" class="err"></span></div>
<div class="card"><h3>Contestants</h3><p class="muted">Disqualified contestants are hidden from judges and from the leaderboard. Their scores are kept.</p>${manage}</div>
<div class="card"><h3>Results and submissions</h3>${results}</div>
<div class="card"><h3>Scoring criteria</h3><p class="muted">Fixed for every contestant. Every judge scores all five criteria.</p><ul>${CRITERIA.map(c => `<li><b>${esc(c.name)}</b> — ${c.max} points. ${esc(c.description)}</li>`).join('')}</ul></div>`);
}
function editForm(p) {
  return `<div class="admin-person"><div style="width:100%"><b>Editing No. ${p.no}</b><div class="edit-row"><div><label>Entry type</label><select id="ed-type"><option value="solo" ${p.type !== 'team' ? 'selected' : ''}>Solo</option><option value="team" ${p.type === 'team' ? 'selected' : ''}>Team</option></select></div><div><label>Cosplayer name or team name</label><input id="ed-name" value="${esc(p.name)}" maxlength="100"></div><div><label>Character and series</label><input id="ed-character" value="${esc(p.character || '')}" maxlength="120"></div><div><label>Section or school</label><input id="ed-section" value="${esc(p.section || '')}" maxlength="80"></div><div class="wide"><label>Team members (commas)</label><input id="ed-members" value="${esc(p.members || '')}" maxlength="400"></div><div class="wide"><label>Music (link or where the file is)</label><input id="ed-music" value="${esc(p.music || '')}" maxlength="300"></div><div class="wide">${participantsBox('ed-part', p.type === 'team' ? participantsOf(p) : [])}</div></div><div class="btn-row"><button onclick="saveEdit('${p.id}')">Save changes</button><button class="ghost" onclick="cancelEdit()">Cancel</button></div><div class="err" id="edit-msg"></div></div></div>`;
}
const startEdit = id => { editingId = id; render(true); };
const cancelEdit = () => { editingId = null; render(true); };
async function saveEdit(id) {
  const name = $('#ed-name').value.trim(); if (!name) { $('#edit-msg').textContent = 'The name cannot be empty.'; return; }
  const type = $('#ed-type').value, parts = type === 'team' ? readParticipants('ed-part') : [];
  if (parts.some(x => !x.name)) { $('#edit-msg').textContent = 'Every participant needs a name.'; return; }
  const typedMembers = $('#ed-members').value.trim();
  try { await db.ref('cfg/contestants/' + id).update({ type, name, character: $('#ed-character').value.trim(), section: $('#ed-section').value.trim(), music: $('#ed-music').value.trim() || null, members: type === 'team' ? (parts.length ? parts.map(x => x.name).join(', ') : typedMembers) : '', participants: parts.length ? parts : null }); editingId = null; render(true); }
  catch (e) { $('#edit-msg').textContent = 'Could not save: ' + e.message; }
}
async function saveTitle() {
  const m = $('#title-save-msg'); try { await db.ref('cfg/event/title').set($('#event-title').value.trim() || null); m.className = 'done'; m.textContent = 'Saved.'; } catch (e) { m.className = 'err'; m.textContent = 'Could not save: ' + e.message; }
}
async function setVisibility(v) { if (!isAdmin()) return; try { await db.ref('show').set(!!v); render(true); } catch (e) { alert('Could not update visibility: ' + e.message); } }
function readJudgeInputs() {
  const n = judgeDraft ? judgeDraft.length : judgeSlots().length, out = [];
  for (let i = 0; i < n; i++) out.push({ name: ($('#judge-name-' + i)?.value || '').trim(), uid: ($('#judge-uid-' + i)?.value || '').trim() });
  return out;
}
function addJudgeRow() {
  const cur = readJudgeInputs(); if (cur.length >= MAX_JUDGES) return;
  judgeDraft = [...cur, { name: 'Judge ' + (cur.length + 1), uid: '' }]; render(true);
}
function removeLastJudge() {
  const cur = readJudgeInputs(); if (cur.length <= MIN_JUDGES) return;
  const last = cur[cur.length - 1];
  if (last.uid && judgeSlots().some(j => j.uid === last.uid) && !confirm(`Remove Judge ${cur.length}? Their saved scores are kept in the database but no longer count until they are added again.`)) return;
  judgeDraft = cur.slice(0, -1); render(true);
}
async function saveJudges() {
  const msg = $('#judge-save-msg'), arr = [], roles = {}, cur = readJudgeInputs();
  for (let i = 0; i < cur.length; i++) {
    const { name, uid } = cur[i];
    if (!name || !uid) { msg.className = 'err'; msg.textContent = `Enter a display name and Firebase UID for Judge ${i + 1}.`; return; }
    if (arr.some(x => x.uid === uid)) { msg.className = 'err'; msg.textContent = 'Each judge must have a unique UID.'; return; }
    arr.push({ name, uid }); roles['roles/' + uid] = { role: 'judge', judgeIndex: i };
  }
  if (arr.some(j => j.uid === AUTH_USER.uid)) { msg.className = 'err'; msg.textContent = 'The administrator account cannot also be a judge.'; return; }
  judgeSlots().filter(old => old.uid && !arr.some(j => j.uid === old.uid)).forEach(old => roles['roles/' + old.uid] = null);
  try { await db.ref().update({ ...roles, 'cfg/judges': arr }); judgeDraft = null; msg.className = 'done'; msg.textContent = 'Judges saved.'; render(true); }
  catch (e) { msg.className = 'err'; msg.textContent = 'Could not save judges: ' + e.message; }
}
async function addContestant() {
  if (!isAdmin()) return;
  const no = $('#new-no').value.trim(), type = $('#new-type').value, name = $('#new-name').value.trim(), character = $('#new-character').value.trim(), members = $('#new-members').value.trim(), section = $('#new-section').value.trim(), music = $('#new-music').value.trim();
  const parts = type === 'team' ? readParticipants('new-part') : [];
  const file = $('#new-photo').files?.[0] || null, msg = $('#add-msg'), btn = $('#add-btn');
  msg.className = 'err';
  if (!/^\d+$/.test(no) || Number(no) < 1) { msg.textContent = 'Enter a valid contestant number.'; return; }
  if (!name) { msg.textContent = 'Enter the cosplayer or team name.'; return; }
  if (parts.some(x => !x.name)) { msg.textContent = 'Every participant needs a name.'; return; }
  if (allContestants().some(p => Number(p.no) === Number(no))) { msg.textContent = 'That contestant number is already used.'; return; }
  if (file && (file.type !== 'image/png' || !file.name.toLowerCase().endsWith('.png') || file.size > 5 * 1024 * 1024)) { msg.textContent = 'Choose a PNG image no larger than 5 MB.'; return; }
  btn.disabled = true; msg.className = 'muted'; msg.textContent = 'Saving contestant…';
  const id = 'c' + Number(no); let photoPath = null;
  try {
    const rec = { id, no: Number(no), type, name, character, members: type === 'team' ? (parts.length ? parts.map(x => x.name).join(', ') : members) : '', section, disqualified: false };
    if (music) rec.music = music;
    if (parts.length) rec.participants = parts;
    if (file) { photoPath = `contestant-photos/${AUTH_USER.uid}/cosplay/${id}/${Date.now()}_${file.name.replace(/[^a-zA-Z0-9._-]/g, '_')}`; const ref = storage.ref(photoPath); await ref.put(file, { contentType: 'image/png' }); rec.photo = await ref.getDownloadURL(); rec.photoPath = photoPath; }
    await db.ref('cfg/contestants/' + id).set(rec);
    ['#new-no', '#new-name', '#new-character', '#new-members', '#new-section', '#new-music', '#new-photo'].forEach(s => $(s).value = '');
    $('#new-part-rows').innerHTML = '';
    msg.className = 'done'; msg.textContent = 'Contestant added.'; render(true);
  } catch (e) { if (photoPath) await storage.ref(photoPath).delete().catch(() => {}); msg.className = 'err'; msg.textContent = 'Could not add contestant: ' + e.message; }
  finally { const b = $('#add-btn'); if (b) b.disabled = false; }
}
async function replacePhoto(id, file) {
  if (!isAdmin() || !file) return; const p = allContestants().find(x => x.id === id); if (!p) return;
  if (file.type !== 'image/png' || !file.name.toLowerCase().endsWith('.png') || file.size > 5 * 1024 * 1024) { alert('Choose a PNG image up to 5 MB.'); return; }
  try { const path = `contestant-photos/${AUTH_USER.uid}/cosplay/${id}/${Date.now()}_${file.name.replace(/[^a-zA-Z0-9._-]/g, '_')}`, ref = storage.ref(path); await ref.put(file, { contentType: file.type }); const url = await ref.getDownloadURL(); await db.ref('cfg/contestants/' + id).update({ photo: url, photoPath: path }); if (p.photoPath) await storage.ref(p.photoPath).delete().catch(() => {}); render(true); }
  catch (e) { alert('Photo upload failed: ' + e.message); }
}
async function toggleDQ(id, value) {
  const p = allContestants().find(x => x.id === id); if (!isAdmin() || !p) return;
  if (!confirm(`${value ? 'Disqualify' : 'Reinstate'} ${p.name}? ${value ? 'They will disappear from the leaderboard and judge lists. Their scores are kept.' : 'They will return to the leaderboard and judge lists.'}`)) return;
  try { await db.ref('cfg/contestants/' + id + '/disqualified').set(!!value); render(true); } catch (e) { alert('Could not update contestant: ' + e.message); }
}
async function removeContestant(id) {
  const p = allContestants().find(x => x.id === id); if (!isAdmin() || !p) return;
  if (!confirm(`Permanently remove ${p.name} and all scores given to them? This cannot be undone.`)) return;
  try { await db.ref().update({ ['cfg/contestants/' + id]: null, ['scores/' + id]: null }); if (p.photoPath) await storage.ref(p.photoPath).delete().catch(() => {}); render(true); } catch (e) { alert('Could not remove contestant: ' + e.message); }
}
async function reopen(id, uid) {
  const p = allContestants().find(x => x.id === id); if (!isAdmin() || !uid) return;
  if (!confirm(`Reopen this judge's score for ${p?.name || 'this contestant'}? Their score is deleted and they can submit a new one.`)) return;
  try { await db.ref(`scores/${id}/${uid}`).remove(); render(true); } catch (e) { alert('Could not reopen: ' + e.message); }
}

/* ---------- Excel export ---------- */
function downloadCompleteScores() {
  if (!isAdmin()) return; const status = $('#backup-export-msg');
  if (!window.XLSX) { if (status) status.textContent = 'The Excel library did not load. Check your internet connection and reload.'; return; }
  try {
    const wb = XLSX.utils.book_new(), slots = judgeSlots(), uids = judgeUids(), people = allContestants();
    const board = computeBoard(people.filter(p => !p.disqualified), uids, S.scores), byId = Object.fromEntries([...board.ranked, ...board.pending].map(x => [x.id, x]));
    const jn = i => slots[i].name || `Judge ${i + 1}`;
    const results = [[eventTitle() + ' — COMPLETE SCORE BACKUP'], ['Generated', new Date().toLocaleString('en-PH')], ['Status', board.final ? 'FINAL' : 'PROVISIONAL'], [],
      ['Rank', 'No.', 'Entry type', 'Name', 'Character', 'Team members', 'Section', 'Music', ...CRITERIA.map(c => `${c.name} avg (/${c.max})`), ...slots.map((_, i) => `${jn(i)} total (/100)`), 'Average score (/100)', 'Judges scored', 'Entry status']];
    people.forEach(p => { const x = byId[p.id]; results.push([x?.rank ?? '', p.no, p.type === 'team' ? 'Team' : 'Solo', p.name, p.character || '', membersText(p), p.section || '', p.music || '', ...CRITERIA.map((_, i) => x && x.criteriaAvg[i] !== null ? Number(x.criteriaAvg[i].toFixed(2)) : ''), ...slots.map((_, i) => x && x.judgeTotals[i] !== null ? Number(x.judgeTotals[i].toFixed(2)) : ''), x && x.avg !== null ? Number(x.avg.toFixed(2)) : '', (x?.n || 0) + '/' + slots.length, p.disqualified ? 'DISQUALIFIED' : 'ACTIVE']); });
    const detail = [['No.', 'Name', 'Judge', 'Judge UID', ...CRITERIA.map(c => `${c.name} (/${c.max})`), 'Total (/100)', 'Submitted at']];
    people.forEach(p => slots.forEach((_, i) => { const uid = uids[i], raw = uid ? S.scores?.[p.id]?.[uid] : null, sh = readSheet(raw); detail.push([p.no, p.name, jn(i), uid || '', ...CRITERIA.map((_, k) => sh ? sh.c[k] : ''), sh ? sh.total : '', raw?.submittedAt ? new Date(raw.submittedAt).toLocaleString('en-PH') : '']); }));
    const judgesSheet = [['Position', 'Name', 'Firebase UID'], ...slots.map((_, i) => [`Judge ${i + 1}`, slots[i].name || '', slots[i].uid || ''])];
    const crit = [['No.', 'Criterion', 'Maximum points (weight)', 'Description'], ...CRITERIA.map((c, i) => [i + 1, c.name, c.max, c.description])];
    const add = (name, rows, widths, headerRow = 0) => { const ws = XLSX.utils.aoa_to_sheet(rows); ws['!cols'] = widths.map(w => ({ wch: w })); const end = XLSX.utils.decode_range(ws['!ref']).e.r; ws['!autofilter'] = { ref: `A${headerRow + 1}:${XLSX.utils.encode_col(widths.length - 1)}${end + 1}` }; XLSX.utils.book_append_sheet(wb, ws, name); };
    add('Results', results, [7, 6, 11, 28, 28, 34, 18, 28, 20, 20, 20, 20, 20, ...slots.map(() => 18), 20, 13, 14], 4);
    add('All Judge Scores', detail, [6, 28, 20, 36, 22, 22, 22, 22, 22, 13, 22]);
    add('Judges', judgesSheet, [12, 26, 38]); add('Criteria', crit, [6, 36, 22, 80]);
    XLSX.writeFile(wb, `Cosplay-COMPLETE-SCORES-${new Date().toISOString().slice(0, 10)}.xlsx`);
    if (status) status.textContent = 'Workbook generated. Keep this file as your offline backup.';
  } catch (e) { console.error(e); if (status) status.textContent = 'Export failed: ' + (e.message || e); }
}
