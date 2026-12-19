// =====================================================================
//  MFA Cup tournament tracker
//  One file holds the whole app. Sections:
//   1. Data storage (demo mode on one device, or live mode via Firebase)
//   2. Tournament maths (scores, ladders, finals, timetable)
//   3. Screens (games, game/ref screen, ladders, admin)
//   4. Button and form actions
// =====================================================================

const COLLS = ['settings', 'groups', 'teams', 'players', 'games', 'events'];
const DB = {}; COLLS.forEach(c => DB[c] = {});
let backend = null, mode = 'demo', isStaff = true, staffEmail = '', loaded = false;
let EV = {};               // events grouped by game id
let renderQueued = false, renderPending = false;

const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const newId = () => Math.random().toString(36).slice(2, 9) + Date.now().toString(36).slice(-5);
const vals = c => Object.values(DB[c]);
const sortBy = (arr, f) => arr.slice().sort((a, b) => { const x = f(a), y = f(b); return x < y ? -1 : x > y ? 1 : 0; });
const DEFAULT_NAME = 'Z BETA';
const S = () => {
  const s = { start: 9 * 60, slot: 35, pitches: 4, ...(DB.settings.main || {}) };
  if (!s.title || ['MFA Cup', '2026 MFA Cup'].includes(s.title)) s.title = DEFAULT_NAME;   // old default names
  return s;
};

// ---------------------------------------------------------------------
// 1. DATA STORAGE
// ---------------------------------------------------------------------
function demoBackend() {
  const KEY = 'mfa-cup-demo-v1';
  const load = () => { try { return JSON.parse(localStorage.getItem(KEY) || 'null'); } catch { return null; } };
  const save = () => { try { localStorage.setItem(KEY, JSON.stringify(DB)); } catch { /* storage blocked: keep in memory */ } };
  const take = d => { if (d) COLLS.forEach(c => DB[c] = d[c] || {}); };
  return {
    start() {
      take(load()); loaded = true; changed();
      window.addEventListener('storage', e => { if (e.key === KEY) { take(load()); changed(); } });
    },
    async batch(ops) {
      for (const o of ops) {
        if (o.op === 'set') DB[o.c][o.id] = { ...o.data, id: o.id };
        else if (o.op === 'update') { if (DB[o.c][o.id]) DB[o.c][o.id] = { ...DB[o.c][o.id], ...o.data }; }
        else delete DB[o.c][o.id];
      }
      save(); changed();
    }
  };
}

async function firebaseBackend(cfg) {
  const V = '11.10.0';
  const base = `https://www.gstatic.com/firebasejs/${V}/`;
  const [{ initializeApp }, fs, au] = await Promise.all([
    import(base + 'firebase-app.js'), import(base + 'firebase-firestore.js'), import(base + 'firebase-auth.js')]);
  const app = initializeApp(cfg);
  const db = fs.getFirestore(app);
  const auth = au.getAuth(app);
  return {
    start() {
      au.onAuthStateChanged(auth, u => { isStaff = !!u; staffEmail = u?.email || ''; changed(); });
      let waiting = new Set(COLLS);
      for (const c of COLLS) {
        fs.onSnapshot(fs.collection(db, c), snap => {
          const o = {}; snap.forEach(d => o[d.id] = { ...d.data(), id: d.id });
          DB[c] = o; waiting.delete(c); if (!waiting.size) loaded = true; changed();
        }, err => toast('Could not load data: ' + err.message));
      }
    },
    async batch(ops) {
      for (let i = 0; i < ops.length; i += 450) {          // Firebase allows 500 changes per batch
        const b = fs.writeBatch(db);
        for (const o of ops.slice(i, i + 450)) {
          const ref = fs.doc(db, o.c, o.id);
          if (o.op === 'set') b.set(ref, o.data);
          else if (o.op === 'update') b.update(ref, o.data);
          else b.delete(ref);
        }
        await b.commit();
      }
    },
    signIn: (e, p) => au.signInWithEmailAndPassword(auth, e, p),
    signOut: () => au.signOut(auth)
  };
}

async function write(ops) {
  if (!ops.length) return true;
  try { await backend.batch(ops); return true; }
  catch (e) { toast(e.code === 'permission-denied' ? 'Only signed-in staff can change things.' : 'Could not save: ' + e.message); return false; }
}
const setDoc = (c, data, id = newId()) => ({ op: 'set', c, id, data });
const upd = (c, id, data) => ({ op: 'update', c, id, data });
const del = (c, id) => ({ op: 'delete', c, id });

function changed() {
  EV = {};
  for (const e of vals('events')) (EV[e.gameId] = EV[e.gameId] || []).push(e);
  for (const k in EV) EV[k].sort((a, b) => a.at - b.at);
  MN = {}; let nextNo = Math.max(0, ...vals('games').map(g => g.no || 0));
  sortBy(vals('games'), g => [g.t ?? 99999, g.pitch || 0].map(n => String(n).padStart(6, '0')).join('|')).forEach(g => MN[g.id] = g.no || ++nextNo);
  if (renderQueued) return;
  renderQueued = true;
  requestAnimationFrame(() => { renderQueued = false; safeRender(); });
}

// Don't redraw the page while someone is typing in a box.
const typing = () => { const a = document.activeElement; return a && $('#app').contains(a) && /INPUT|TEXTAREA|SELECT/.test(a.tagName); };
function safeRender() { if (typing()) { renderPending = true; return; } renderPending = false; render(); }
document.addEventListener('focusout', () => setTimeout(() => { if (renderPending && !typing()) safeRender(); }, 50));

// ---------------------------------------------------------------------
// 2. TOURNAMENT MATHS
// ---------------------------------------------------------------------
function fmtTime(m) {
  if (m == null || isNaN(m)) return 'No time yet';
  m = ((m % 1440) + 1440) % 1440;
  let h = Math.floor(m / 60); const mm = m % 60, ap = h >= 12 ? 'pm' : 'am'; h = h % 12 || 12;
  return `${h}:${String(mm).padStart(2, '0')}${ap}`;
}
const toInput = m => m == null ? '' : `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
const fromInput = s => { if (!s) return null; const [h, m] = s.split(':').map(Number); return h * 60 + m; };

const groupsList = () => sortBy(vals('groups'), g => g.created || 0);
const teamsIn = gid => sortBy(vals('teams').filter(t => t.groupId === gid), t => t.name.toLowerCase());
const playersIn = tid => sortBy(vals('players').filter(p => p.teamId === tid), p => p.name.toLowerCase());
const gamesIn = gid => vals('games').filter(g => g.groupId === gid);
const tname = id => DB.teams[id]?.name || '?';
const gname = id => DB.groups[id]?.name || '?';
const COLORS = ['#60a5fa', '#4ade80', '#e879f9', '#facc15', '#fb923c', '#2dd4bf', '#f472b6', '#a3a3a3'];
const gcolor = gid => COLORS[Math.max(0, groupsList().findIndex(g => g.id === gid)) % COLORS.length];
let MN = {};   // match numbers, in kick-off order
const scoreText = (g, x, y) => hasPens(g) && x === y ? `${x} (${g.pens[0]}) – ${y} (${g.pens[1]})` : `${x} – ${y}`;
const gmeta = g => `Match ${MN[g.id] || '?'} · ${fmtTime(g.t)} · Ground ${g.pitch || '?'} · ${gname(g.groupId)}${g.stage !== 'league' ? ' · ' + STAGE[g.stage] : ''}`;
const BALL = '<svg class="ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M12 7.5l4 2.9-1.5 4.6h-5L8 10.4z"/></svg>';
const CUP = '<svg class="ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M8 4h8v5a4 4 0 0 1-8 0z"/><path d="M8 6H5a3 3 0 0 0 3 4M16 6h3a3 3 0 0 1-3 4M12 13v4M8.5 20h7"/></svg>';
const STAGE = { league: '', final: 'Grand final', third: '3rd place playoff' };

function leagueDone(gid) { const lg = gamesIn(gid).filter(g => g.stage === 'league'); return lg.length > 0 && lg.every(g => g.status === 'done'); }
function finalSeeds(gid) { if (!leagueDone(gid)) return null; const l = ladder(gid); return l.length >= 4 ? l.slice(0, 4).map(r => r.t.id) : null; }

// Which two teams are in this game (finals are worked out from the ladder)
function sides(g) {
  if (g.stage === 'league' || g.homeId || g.awayId) return [g.homeId, g.awayId];
  const s = finalSeeds(g.groupId); if (!s) return [null, null];
  return g.stage === 'final' ? [s[0], s[1]] : [s[2], s[3]];
}
function sideName(g, i) {
  const id = sides(g)[i]; if (id) return tname(id);
  return g.stage === 'final' ? (i ? '2nd on ladder' : '1st on ladder') : (i ? '4th on ladder' : '3rd on ladder');
}
function score(g) {
  const [h, a] = sides(g); const s = [0, 0];
  for (const e of EV[g.id] || []) if (e.type === 'goal') { if (e.teamId === h) s[0]++; else if (e.teamId === a) s[1]++; }
  return s;
}
function winnerOf(g) { const [h, a] = sides(g), [x, y] = score(g); if (x !== y) return x > y ? h : a; const p = g.pens || [0, 0]; return p[0] > p[1] ? h : p[1] > p[0] ? a : null; }
const hasPens = g => g.stage !== 'league' && g.pens && (g.pens[0] || g.pens[1]);

function ladder(gid) {
  const rows = {};
  for (const t of teamsIn(gid)) rows[t.id] = { t, P: 0, W: 0, D: 0, L: 0, GF: 0, GA: 0, GD: 0, Pts: 0 };
  for (const g of gamesIn(gid)) {
    if (g.stage !== 'league' || g.status !== 'done' || !rows[g.homeId] || !rows[g.awayId]) continue;
    const [x, y] = score(g);
    for (const [id, f, a] of [[g.homeId, x, y], [g.awayId, y, x]]) {
      const r = rows[id]; r.P++; r.GF += f; r.GA += a;
      if (f > a) r.W++; else if (f === a) r.D++; else r.L++;
    }
  }
  const list = Object.values(rows);
  list.forEach(r => { r.GD = r.GF - r.GA; r.Pts = 3 * r.W + r.D; });
  return list.sort((a, b) => b.Pts - a.Pts || b.GD - a.GD || b.GF - a.GF || a.t.name.localeCompare(b.t.name));
}
function placings(gid) {
  const out = [];
  for (const [stage, i] of [['final', 0], ['third', 2]]) {
    const g = gamesIn(gid).find(x => x.stage === stage);
    if (g && g.status === 'done') { const w = winnerOf(g), [h, a] = sides(g); if (w) { out[i] = w; out[i + 1] = w === h ? a : h; } }
  }
  return out;
}
function topScorers(gid) {
  const c = {};
  for (const e of vals('events')) {
    if (e.type !== 'goal' || !e.playerId || !DB.players[e.playerId]) continue;
    const g = DB.games[e.gameId]; if (!g || g.groupId !== gid) continue;
    c[e.playerId] = (c[e.playerId] || 0) + 1;
  }
  return Object.entries(c).sort((a, b) => b[1] - a[1]).slice(0, 5);
}

// Everyone plays everyone once ("circle method"), split into rounds
function roundRobin(ids) {
  const t = ids.slice(); if (t.length % 2) t.push(null);
  const n = t.length, rounds = [];
  for (let r = 0; r < n - 1; r++) {
    const pairs = [];
    for (let i = 0; i < n / 2; i++) { const a = t[i], b = t[n - 1 - i]; if (a && b) pairs.push(r % 2 ? [b, a] : [a, b]); }
    rounds.push(pairs);
    t.splice(1, 0, t.pop());
  }
  return rounds;
}

// Give every not-yet-started game a time and a pitch
function timetableOps() {
  const s = S(), games = vals('games');
  const started = games.filter(g => g.status !== 'scheduled' && g.t != null);
  const base = started.length ? Math.max(...started.map(g => g.t)) + s.slot : s.start;
  const order = {}; groupsList().forEach((g, i) => order[g.id] = i);
  const todo = games.filter(g => g.status === 'scheduled').sort((a, b) =>
    ((a.stage === 'league' ? 0 : 1) - (b.stage === 'league' ? 0 : 1)) || ((a.round || 0) - (b.round || 0)) ||
    ((order[a.groupId] ?? 99) - (order[b.groupId] ?? 99)) || (a.stage < b.stage ? -1 : 1));
  const slots = [], lastLeague = {}, ops = [];
  for (const g of todo) {
    const busy = g.stage === 'league' ? [g.homeId, g.awayId] : [];
    let i = g.stage === 'league' ? 0 : (lastLeague[g.groupId] ?? -1) + 1;
    for (; ; i++) {
      const sl = slots[i] || (slots[i] = { n: 0, busy: new Set() });
      if (sl.n < s.pitches && busy.every(x => !sl.busy.has(x))) break;
    }
    const sl = slots[i]; sl.n++; busy.forEach(x => sl.busy.add(x));
    if (g.stage === 'league') lastLeague[g.groupId] = Math.max(lastLeague[g.groupId] ?? -1, i);
    ops.push(upd('games', g.id, { t: base + i * s.slot, pitch: sl.n }));
  }
  return ops;
}

// ---------------------------------------------------------------------
// 3. SCREENS
// ---------------------------------------------------------------------
const myPitch = () => localStorage.getItem('mfa-pitch') || 'all';
const myGroup = () => localStorage.getItem('mfa-group') || 'all';

function render() {
  const s = S();
  $('#title').textContent = s.title;
  document.title = s.title;
  $('#mode').textContent = mode === 'demo' ? 'Demo mode' : (isStaff ? 'Staff' : 'Viewing');
  $('#banner').textContent = mode === 'demo' ? 'Demo mode: data is only saved on this device. Set up Firebase to share it between phones.' : '';
  const parts = (location.hash.replace(/^#\/?/, '') || 'games').split('/');
  const tab = parts[0] === 'game' ? 'games' : parts[0];
  document.querySelectorAll('#tabs a').forEach(a => a.classList.toggle('on', a.dataset.tab === tab));
  if (!loaded) { $('#app').innerHTML = '<p class="muted center pad">Loading…</p>'; return; }
  const page = {
    games: pageGames, game: () => pageGame(parts[1]), ladders: pageLadders, admin: () => pageAdmin(parts.slice(1))
  }[parts[0]] || pageGames;
  $('#app').innerHTML = page();
}
window.addEventListener('hashchange', () => { closeSheet(); render(); window.scrollTo(0, 0); });

function gameCard(g) {
  const [x, y] = score(g), started = g.status !== 'scheduled', [hId, aId] = sides(g), w = g.status === 'done' ? winnerOf(g) : null;
  const tag = g.status === 'live' ? '<span class="tag live">Live</span>' : g.status === 'done' ? '<span class="tag done">FT</span>' : '';
  return `<a class="game ${g.status === 'live' ? 'live' : ''}" href="#/game/${g.id}" style="--gc:${gcolor(g.groupId)}">
    <div class="meta"><span>${esc(gmeta(g))}</span>${tag}</div>
    <div class="teams"><span class="${w && w !== hId ? 'lost' : ''}">${esc(sideName(g, 0))}</span><span class="score ${started ? '' : 'vs'}">${started ? scoreText(g, x, y) : 'v'}</span><span class="r ${w && w !== aId ? 'lost' : ''}">${esc(sideName(g, 1))}</span></div></a>`;
}

function pageGames() {
  const groups = groupsList();
  if (!groups.length) return `<div class="card center"><p><b>No tournament set up yet.</b></p>
    <p class="muted">Head to Admin to add groups, teams and games${mode === 'demo' ? ', or load the 2026 Cup to try things out' : ''}.</p>
    <a class="btn" href="#/admin">Go to Admin</a></div>`;
  const P = myPitch(), G = myGroup(), s = S();
  let games = vals('games').filter(g => (P === 'all' || String(g.pitch) === P) && (G === 'all' || g.groupId === G));
  games = sortBy(games, g => [g.t ?? 99999, g.pitch || 0].map(n => String(n).padStart(6, '0')).join('|'));
  const pitchChips = ['all', ...Array.from({ length: s.pitches }, (_, i) => String(i + 1))].map(p =>
    `<button class="chip ${P === p ? 'on' : ''}" data-act="pitch" data-v="${p}">${p === 'all' ? 'All grounds' : 'Ground ' + p}</button>`).join('');
  const groupChips = ['all', ...groups.map(g => g.id)].map(id =>
    `<button class="chip ${G === id ? 'on' : ''}" data-act="groupf" data-v="${esc(id)}">${id === 'all' ? 'All groups' : esc(gname(id))}</button>`).join('');
  const live = games.filter(g => g.status === 'live'), next = games.filter(g => g.status === 'scheduled'), done = games.filter(g => g.status === 'done');
  const byTime = list => {
    let out = '', last;
    for (const g of list) { if (g.t !== last) { out += `<h3>${esc(fmtTime(g.t))}</h3>`; last = g.t; } out += gameCard(g); }
    return out;
  };
  const behind = s.behind || 0;
  return `${behind > 0 ? `<div class="card warn"><b>Running about ${behind} min behind schedule.</b> Times below are already updated.</div>` : ''}
    <div class="chips">${pitchChips}</div><div class="chips">${groupChips}</div>
    ${live.length ? `<h2>Playing now</h2>${live.map(gameCard).join('')}` : ''}
    ${next.length ? `<h2>Coming up</h2>${byTime(next)}` : ''}
    ${done.length ? `<h2>Finished</h2>${done.slice().sort((x, y) => (y.t ?? 0) - (x.t ?? 0) || (x.pitch || 0) - (y.pitch || 0)).map(gameCard).join('')}` : ''}
    ${!games.length ? '<p class="muted center pad">No games match these filters.</p>' : ''}`;
}

function pageGame(id) {
  const g = DB.games[id];
  if (!g) return '<p class="muted center pad">This game no longer exists. <a href="#/games">Back to games</a></p>';
  const [h, a] = sides(g), [x, y] = score(g), evs = EV[g.id] || [];
  const ready = h && a, canEdit = isStaff && ready;
  const statusLine = { scheduled: 'Not started', live: 'Playing now', done: 'Full time' }[g.status];
  const evRow = e => {
    const p = DB.players[e.playerId];
    const icon = e.type === 'goal' ? `<span class="evball">${BALL}</span>` : `<span class="card-${e.type === 'yellow' ? 'y' : 'r'}"></span>`;
    const who = p ? p.name : (e.type === 'goal' ? 'Goal (scorer not recorded)' : 'Unknown player');
    return `<div class="ev">${icon}<div class="grow"><b>${esc(who)}</b><div class="small muted">${esc(tname(e.teamId))}${e.min != null ? ` · ${e.min}'` : ''}</div></div>
      ${canEdit ? `<button class="x" data-act="delev" data-id="${e.id}" title="Remove">✕</button>` : ''}</div>`;
  };
  let controls = '';
  if (!ready) controls = `<p class="muted center">The teams for this game are decided once every ladder game in ${esc(gname(g.groupId))} is finished.</p>`;
  else if (isStaff) {
    if (g.status === 'scheduled') controls = `<button class="btn big" data-act="start" data-id="${g.id}">Start game</button>`;
    else if (g.status === 'live') controls = `
      <div class="goalbtns"><button class="btn" data-act="goal" data-id="${g.id}" data-team="${h}"><span class="gl">Goal</span>${esc(tname(h))}</button>
      <button class="btn" data-act="goal" data-id="${g.id}" data-team="${a}"><span class="gl">Goal</span>${esc(tname(a))}</button></div>
      <div class="goalbtns"><button class="btn alt" data-act="card" data-id="${g.id}"><span class="cards"><span class="card-y"></span><span class="card-r"></span></span>Card</button>
      <button class="btn danger" data-act="finish" data-id="${g.id}">Full time</button></div>`;
    else controls = `<button class="btn alt big" data-act="reopen" data-id="${g.id}">Reopen game to fix something</button>`;
    if (g.status === 'done' && g.stage !== 'league' && x === y) controls = `
      <div class="card center"><b>It's a draw: penalty shootout</b><p class="small muted">Tap + each time a penalty goes in.</p>
      <div class="goalbtns">${[h, a].map((tid, i) => `<div><div class="name">${esc(tname(tid))}</div><div class="pens">${(g.pens || [0, 0])[i]}</div>
        <div class="row" style="justify-content:center"><button class="btn alt sm" data-act="pens" data-id="${g.id}" data-i="${i}" data-v="-1">−</button><button class="btn sm" data-act="pens" data-id="${g.id}" data-i="${i}" data-v="1">+ Scored</button></div></div>`).join('')}</div></div>` + controls;
  }
  const kickoff = g.startedAt ? new Date(g.startedAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : null;
  return `<p><a href="#/games" class="back">‹ All games</a></p>
    <div class="card hero">
      <div class="small muted center"><span class="tag grp" style="--gc:${gcolor(g.groupId)}">${esc(gname(g.groupId))}</span> ${esc(gmeta(g).replace(' · ' + gname(g.groupId), ''))}</div>
      <div class="board"><div class="name">${esc(sideName(g, 0))}</div>
        <div class="big">${x}–${y}</div><div class="name">${esc(sideName(g, 1))}</div></div>
      <div class="center small" style="margin-top:6px">${g.status === 'live' ? '<span class="tag live">Live</span>' : esc(statusLine)}${kickoff ? ` · kicked off ${esc(kickoff)}` : ''}${hasPens(g) && x === y && winnerOf(g) ? ` · ${esc(tname(winnerOf(g)))} won ${Math.max(...g.pens)}–${Math.min(...g.pens)} on penalties` : ''}</div>
      ${controls}
    </div>
    ${isStaff ? '' : (mode === 'live' ? '<p class="small muted center">Referees: sign in on the Admin tab to log this game.</p>' : '')}
    <div class="card log"><b>Match events</b>${evs.length ? evs.slice().reverse().map(evRow).join('') : '<p class="muted small">Nothing logged yet.</p>'}</div>
    ${isStaff ? `<p class="center"><a class="small" href="#/admin/game/${g.id}">Change time, ground or teams</a></p>` : ''}`;
}

function pageLadders() {
  const groups = groupsList();
  if (!groups.length) return '<p class="muted center pad">No groups yet.</p>';
  return groups.map(gr => {
    const rows = ladder(gr.id), pl = placings(gr.id), ts = topScorers(gr.id);
    const finals = gamesIn(gr.id).filter(g => g.stage !== 'league');
    const medals = ['1st', '2nd', '3rd', '4th'];
    const leader = rows.length && rows[0].P ? rows[0] : null;
    const all = gamesIn(gr.id), played = all.filter(g => g.status === 'done').length, live = all.some(g => g.status === 'live');
    const state = !all.length ? ['No games yet', 'idle'] : played === all.length ? ['Group completed', 'done'] :
      (played || live) ? [`In progress · ${played} of ${all.length} games played`, 'prog'] : [`Not started · ${all.length} games to play`, 'idle'];
    return `<div class="card ladder" style="--gc:${gcolor(gr.id)}"><div class="row"><div class="grow"><h2 style="margin:0"><span class="dot"></span>${esc(gr.name)}</h2>
      <div class="gstate ${state[1]}">${esc(state[0])}</div></div>
      ${pl[0] ? `<span class="champ">${CUP}${esc(tname(pl[0]))}</span>` : ''}</div>
      <table style="margin-top:8px"><tr><th></th><th class="tl">Team</th><th>P</th><th>W</th><th>D</th><th>L</th><th>GD</th><th>Pts</th></tr>
      ${rows.map((r, i) => `<tr class="${leader && i === 0 ? 'top' : ''}"><td>${i + 1}</td><td class="tl">${esc(r.t.name)}</td><td>${r.P}</td><td>${r.W}</td><td>${r.D}</td><td>${r.L}</td>
        <td>${r.GD > 0 ? '+' : ''}${r.GD}</td><td class="pts">${r.Pts}</td></tr>`).join('')}</table>
      ${finals.length ? `<h3>Finals</h3>${sortBy(finals, g => g.stage === 'final' ? 0 : 1).map(gameCard).join('')}` : ''}
      ${pl.filter(Boolean).length ? `<h3>Final standings</h3>${pl.map((id, i) => id ? `<div class="place p${i + 1}"><span>${medals[i]}</span>${esc(tname(id))}</div>` : '').join('')}` : ''}
      ${ts.length ? `<h3>Top scorers</h3>${ts.map(([pid, n]) => `<div class="row small"><span class="grow">${esc(DB.players[pid].name)} <span class="muted">(${esc(tname(DB.players[pid].teamId))})</span></span><b>${n}</b></div>`).join('')}` : ''}
      <p class="small muted">Win 3 pts, draw 1. Ties split by goal difference, then goals scored.</p></div>`;
  }).join('');
}

function pageAdmin(parts) {
  if (!isStaff) return `<div class="card"><h2 style="margin-top:0">Staff sign in</h2>
    <p class="muted small">Only tournament staff can set things up or log games. Everyone else can still see games and ladders.</p>
    <form data-form="signin"><label>Email</label><input name="email" type="email" autocomplete="username" required>
    <label>Password</label><input name="password" type="password" autocomplete="current-password" required>
    <p><button class="btn big">Sign in</button></p></form></div>`;
  const [kind, id] = parts;
  if (kind === 'group') return adminGroup(id);
  if (kind === 'team') return adminTeam(id);
  if (kind === 'game') return adminGame(id);
  if (kind === 'schedule') return adminSchedule();
  const s = S(), groups = groupsList(), games = vals('games');
  const untimed = games.filter(g => g.t == null).length;
  return `
    ${mode === 'live' ? `<p class="small muted">Signed in as ${esc(staffEmail)} · <a href="#" data-act="signout">Sign out</a></p>` : ''}
    <div class="card"><h2 style="margin-top:0">Running late?</h2>
      <p class="small muted">Push back every game that hasn't kicked off yet. ${(s.behind || 0) ? `<b>Currently ${s.behind} min behind.</b> ` : 'Currently on time. '}${games.some(g => g.t != null) ? `Last kick-off is ${esc(fmtTime(Math.max(...games.map(g => g.t ?? 0))))}, so the day ends around ${esc(fmtTime(Math.max(...games.map(g => g.t ?? 0)) + s.slot))}.` : ''}</p>
      <div class="shift">${[1, 5, 10, 15].map(m => `<button class="btn" data-act="shift" data-v="${m}">+${m}</button>`).join('')}
      <button class="btn alt" data-act="shift" data-v="-5">−5</button></div><p class="small muted center" style="margin:6px 0 0">minutes</p>
      <p><a class="btn alt" href="#/admin/schedule">See and edit the full timetable</a></p></div>

    <div class="card"><h2 style="margin-top:0">Groups</h2>
      <div class="list">${groups.map(g => {
        const n = teamsIn(g.id).length, gm = gamesIn(g.id).length;
        return `<a class="item" href="#/admin/group/${g.id}"><span><b>${esc(g.name)}</b><br><span class="small muted">${n} team${n === 1 ? '' : 's'} · ${gm} game${gm === 1 ? '' : 's'}</span></span><span>›</span></a>`;
      }).join('') || '<p class="muted small">No groups yet. A group is one mini tournament, like "U9 A".</p>'}</div>
      <form data-form="addgroup" class="row" style="margin-top:8px"><input name="name" placeholder="New group, e.g. U9 A" required><button class="btn">Add</button></form></div>

    <div class="card"><h2 style="margin-top:0">Timetable</h2>
      <p class="small muted">${games.length} games in total${untimed ? `, <b>${untimed} without a time yet</b>` : ''}. "Build timetable" gives every game that hasn't started a time and a ground, ${s.pitches} games at once, so no team plays twice at the same time. Finals go after their group's ladder games.</p>
      <button class="btn" data-act="build">Build timetable</button></div>

    <div class="card"><h2 style="margin-top:0">Event settings</h2>
      <form data-form="settings">
        <label>Tournament name</label><input name="title" value="${esc(s.title)}">
        <label>First kick-off</label><input name="start" type="time" value="${toInput(s.start)}">
        <label>Minutes from one kick-off to the next (game + half-time + changeover)</label><input name="slot" type="number" min="5" max="120" value="${s.slot}">
        <label>Number of grounds</label><input name="pitches" type="number" min="1" max="12" value="${s.pitches}">
        <p><button class="btn">Save settings</button></p></form></div>

    ${mode === 'demo' ? `<div class="card"><h2 style="margin-top:0">Try it out</h2>
      <p class="small muted">Load the 2026 MFA Cup exactly as on the posted sheet: 5 groups, 22 teams, all 44 matches with their numbers, times and grounds. Players are made up. Pick "with results" to see the day as it finished, or "fixtures only" to referee the games yourself.</p>
      <div class="row wrap"><button class="btn" data-act="example" data-res="1">Load 2026 Cup with results</button><button class="btn alt" data-act="example" data-res="">Load 2026 Cup fixtures only</button>
      <button class="btn danger" data-act="wipe">Erase everything</button></div></div>` :
      `<div class="card"><h2 style="margin-top:0">Danger zone</h2><button class="btn danger" data-act="wipe">Erase the whole tournament</button></div>`}`;
}

function adminGroup(id) {
  const g = DB.groups[id]; if (!g) return '<p class="muted center pad">Group not found. <a href="#/admin">Back</a></p>';
  const teams = teamsIn(id), games = sortBy(gamesIn(id), x => x.t ?? 99999);
  return `<p><a href="#/admin" class="back">‹ Admin</a></p>
    <div class="card"><form data-form="renamegroup" data-id="${id}" class="row"><input name="name" value="${esc(g.name)}" required><button class="btn alt">Rename</button></form></div>
    <div class="card"><h2 style="margin-top:0">Teams</h2><div class="list">
      ${teams.map(t => { const n = playersIn(t.id).length; return `<a class="item" href="#/admin/team/${t.id}"><span><b>${esc(t.name)}</b><br><span class="small muted">${n} player${n === 1 ? '' : 's'}</span></span><span>›</span></a>`; }).join('') || '<p class="muted small">No teams yet.</p>'}</div>
      <form data-form="addteam" data-id="${id}" class="row" style="margin-top:8px"><input name="name" placeholder="New team name" required><button class="btn">Add</button></form></div>
    <div class="card"><h2 style="margin-top:0">Games</h2>
      <p class="small muted">Creates a game for every pair of teams so each team plays every other team once.${teams.length === 4 ? ' With 4 teams it also adds a grand final (1st v 2nd) and a 3rd place playoff (3rd v 4th).' : ''} Then use "Build timetable" on the Admin page.</p>
      <button class="btn" data-act="gengames" data-id="${id}" ${teams.length < 2 ? 'disabled' : ''}>${games.length ? 'Recreate games' : 'Create games'}</button>
      <button class="btn alt" data-act="addgame" data-id="${id}" ${teams.length < 2 ? 'disabled' : ''}>Add one game</button>
      ${games.map(gameCard).join('')}</div>
    <p><button class="btn danger" data-act="delgroup" data-id="${id}">Delete this group</button></p>`;
}

function adminTeam(id) {
  const t = DB.teams[id]; if (!t) return '<p class="muted center pad">Team not found. <a href="#/admin">Back</a></p>';
  const ps = playersIn(id);
  return `<p><a href="#/admin/group/${t.groupId}" class="back">‹ ${esc(gname(t.groupId))}</a></p>
    <div class="card"><form data-form="renameteam" data-id="${id}" class="row"><input name="name" value="${esc(t.name)}" required><button class="btn alt">Rename</button></form></div>
    <div class="card"><h2 style="margin-top:0">Players (${ps.length})</h2>
      <div>${ps.map(p => `<span class="player-chip">${esc(p.name)}<button class="x" data-act="delplayer" data-id="${p.id}" title="Remove">✕</button></span>`).join('') || '<p class="muted small">No players yet.</p>'}</div>
      <form data-form="addplayers" data-id="${id}"><label>Add players: one name per line (you can paste a whole list)</label>
      <textarea name="names" placeholder="Ali&#10;Sam&#10;Jordan"></textarea><p><button class="btn">Add players</button></p></form></div>
    <p><button class="btn danger" data-act="delteam" data-id="${id}">Delete this team</button></p>`;
}

function adminGame(id) {
  const g = DB.games[id]; if (!g) return '<p class="muted center pad">Game not found. <a href="#/admin">Back</a></p>';
  const s = S(), teams = teamsIn(g.groupId);
  const opt = (sel) => `<option value="">${g.stage === 'league' ? 'Pick a team' : 'Decided by ladder'}</option>` + teams.map(t => `<option value="${t.id}" ${sel === t.id ? 'selected' : ''}>${esc(t.name)}</option>`).join('');
  return `<p><a href="#/game/${id}" class="back">‹ Back to game</a></p>
    <div class="card"><h2 style="margin-top:0">Edit game</h2><p class="small muted">${esc(gname(g.groupId))}${g.stage !== 'league' ? ' · ' + STAGE[g.stage] : ''}</p>
    <form data-form="editgame" data-id="${id}">
      <label>Kick-off time</label><input type="time" name="t" value="${toInput(g.t)}">
      <label>Ground</label><select name="pitch">${Array.from({ length: Math.max(s.pitches, g.pitch || 0) }, (_, i) => `<option ${g.pitch === i + 1 ? 'selected' : ''}>${i + 1}</option>`).join('')}</select>
      <label>Team 1</label><select name="homeId">${opt(g.homeId)}</select>
      <label>Team 2</label><select name="awayId">${opt(g.awayId)}</select>
      <p><button class="btn big">Save</button></p></form></div>
    <p><button class="btn danger" data-act="delgame" data-id="${id}">Delete this game</button></p>`;
}

function adminSchedule() {
  const games = sortBy(vals('games'), g => [g.t ?? 99999, g.pitch || 0].map(n => String(n).padStart(6, '0')).join('|'));
  let out = '', last;
  for (const g of games) {
    if (g.t !== last) { out += `<h3>${esc(fmtTime(g.t))}</h3>`; last = g.t; }
    out += `<a class="game" href="#/admin/game/${g.id}" style="--gc:${gcolor(g.groupId)}"><div class="meta"><span>${esc(gmeta(g))}</span><span>Edit ›</span></div>
      <div class="teams"><span>${esc(sideName(g, 0))}</span><span class="score">v</span><span class="r">${esc(sideName(g, 1))}</span></div></a>`;
  }
  return `<p><a href="#/admin" class="back">‹ Admin</a></p><h2>Full timetable</h2><p class="small muted">Tap a game to change its time, ground or teams.</p>${out || '<p class="muted">No games yet.</p>'}`;
}

// ---------------------------------------------------------------------
// Pop-up panel for picking a scorer or a card
// ---------------------------------------------------------------------
function openSheet(html) { const el = $('#sheet'); el.innerHTML = `<div class="panel">${html}<p><button class="btn alt big" data-act="closesheet">Cancel</button></p></div>`; el.hidden = false; }
function closeSheet() { const el = $('#sheet'); el.hidden = true; el.innerHTML = ''; }
$('#sheet').addEventListener('click', e => { if (e.target.id === 'sheet') closeSheet(); });

// In-page yes/no question (works everywhere, unlike the browser's own pop-up)
let pendingYes = null;
function ask(msg, yes, danger = true) { pendingYes = yes; openSheet(`<p style="font-size:18px"><b>${esc(msg)}</b></p><button class="btn big ${danger ? 'danger' : ''}" data-act="yes">Yes, go ahead</button>`); }

function toast(msg) { const t = $('#toast'); t.textContent = msg; t.hidden = false; clearTimeout(toast.h); toast.h = setTimeout(() => t.hidden = true, 3500); }

function minuteOf(g) { return g.startedAt ? Math.max(1, Math.ceil((Date.now() - g.startedAt) / 60000)) : null; }
async function logEvent(gameId, type, teamId, playerId) {
  const g = DB.games[gameId];
  closeSheet();
  await write([setDoc('events', { gameId, type, teamId, playerId: playerId || null, at: Date.now(), min: minuteOf(g) })]);
  if (type === 'goal') toast(`Goal: ${playerId ? DB.players[playerId]?.name : tname(teamId)}`);
}

// ---------------------------------------------------------------------
// 4. BUTTONS AND FORMS
// ---------------------------------------------------------------------
const ACT = {
  pitch: d => { localStorage.setItem('mfa-pitch', d.v); render(); },
  groupf: d => { localStorage.setItem('mfa-group', d.v); render(); },
  closesheet: closeSheet,
  yes: () => { const f = pendingYes; pendingYes = null; closeSheet(); f && f(); },
  start: d => {
    const g = DB.games[d.id], [h, a] = sides(g);
    write([upd('games', d.id, { status: 'live', startedAt: Date.now(), homeId: h, awayId: a })]);
  },
  finish: d => { ask('End the game? The result goes straight onto the ladder.', () => write([upd('games', d.id, { status: 'done' })])); },
  reopen: d => write([upd('games', d.id, { status: 'live' })]),
  pens: d => { const p = [...(DB.games[d.id].pens || [0, 0])]; p[d.i] = Math.max(0, p[d.i] + Number(d.v)); write([upd('games', d.id, { pens: p })]); },
  goal: d => {
    const ps = playersIn(d.team);
    openSheet(`<b>Who scored for ${esc(tname(d.team))}?</b><div class="opts">
      ${ps.map(p => `<button class="btn alt" data-act="logev" data-type="goal" data-game="${d.id}" data-team="${d.team}" data-player="${p.id}">${esc(p.name)}</button>`).join('')}
      <button class="btn alt" data-act="logev" data-type="goal" data-game="${d.id}" data-team="${d.team}" data-player="">Not sure / own goal</button></div>`);
  },
  card: d => {
    const g = DB.games[d.id];
    openSheet(`<b>Who got the card?</b>` + sides(g).map(tid => `<h3>${esc(tname(tid))}</h3><div class="opts">
      ${playersIn(tid).map(p => `<button class="btn alt" data-act="cardpick" data-game="${d.id}" data-team="${tid}" data-player="${p.id}">${esc(p.name)}</button>`).join('')}
      <button class="btn alt" data-act="cardpick" data-game="${d.id}" data-team="${tid}" data-player="">Not sure</button></div>`).join(''));
  },
  cardpick: d => openSheet(`<b>${esc(DB.players[d.player]?.name || tname(d.team))}: which card?</b><div class="opts">
      <button class="btn" style="background:var(--yellow);color:#111" data-act="logev" data-type="yellow" data-game="${d.game}" data-team="${d.team}" data-player="${d.player}">Yellow</button>
      <button class="btn" style="background:var(--red)" data-act="logev" data-type="red" data-game="${d.game}" data-team="${d.team}" data-player="${d.player}">Red</button></div>`),
  logev: d => logEvent(d.game, d.type, d.team, d.player),
  delev: d => { ask('Remove this from the game?', () => write([del('events', d.id)])); },
  signout: () => backend.signOut(),
  shift: d => {
    const m = Number(d.v);
    const ops = vals('games').filter(g => g.status === 'scheduled' && g.t != null).map(g => upd('games', g.id, { t: g.t + m }));
    if (!ops.length) return toast('No upcoming games to move.');
    ops.push(setDoc('settings', { ...S(), behind: (S().behind || 0) + m }, 'main'));
    write(ops).then(ok => ok && toast(`Moved ${ops.length} upcoming games ${m > 0 ? 'later' : 'earlier'} by ${Math.abs(m)} min.`));
  },
  build: () => {
    const ops = timetableOps();
    if (!ops.length) return toast('No games waiting for a time. Create games in a group first.');
    ask(`Give ${ops.length} upcoming games new times and grounds? Any times you set by hand will be replaced.`, () =>
      write([...ops, setDoc('settings', { ...S(), behind: 0 }, 'main')]).then(ok => ok && toast('Timetable built.')), false);
  },
  gengames: d => {
    const old = gamesIn(d.id);
    if (old.some(g => g.status !== 'scheduled')) return toast('Some games in this group have already started, so they can\'t be recreated.');
    if (old.length && !d.ok) return ask('Replace all games in this group?', () => ACT.gengames({ ...d, ok: 1 }));
    const teams = teamsIn(d.id).map(t => t.id), ops = old.map(g => del('games', g.id));
    roundRobin(teams).forEach((pairs, r) => pairs.forEach(([h, a]) =>
      ops.push(setDoc('games', { groupId: d.id, homeId: h, awayId: a, stage: 'league', round: r + 1, status: 'scheduled', t: null, pitch: null }))));
    if (teams.length === 4) for (const stage of ['final', 'third'])
      ops.push(setDoc('games', { groupId: d.id, homeId: null, awayId: null, stage, round: 99, status: 'scheduled', t: null, pitch: null }));
    write(ops).then(ok => ok && toast('Games created. Now press "Build timetable" on the Admin page.'));
  },
  addgame: d => {
    const t = teamsIn(d.id), op = setDoc('games', { groupId: d.id, homeId: t[0].id, awayId: t[1].id, stage: 'league', round: 0, status: 'scheduled', t: S().start, pitch: 1 });
    write([op]).then(ok => ok && (location.hash = '#/admin/game/' + op.id));
  },
  delgame: d => { ask('Delete this game and everything logged in it?', () => { write([del('games', d.id), ...(EV[d.id] || []).map(e => del('events', e.id))]); location.hash = '#/admin/schedule'; }); },
  delplayer: d => { ask(`Remove ${DB.players[d.id]?.name}?`, () => write([del('players', d.id)])); },
  delteam: d => {
    const t = DB.teams[d.id];
    if (gamesIn(t.groupId).some(g => g.homeId === d.id || g.awayId === d.id)) return toast('This team is in games. Delete or recreate the group\'s games first.');
    ask(`Delete ${t.name} and its players?`, () => { write([del('teams', d.id), ...playersIn(d.id).map(p => del('players', p.id))]); location.hash = '#/admin/group/' + t.groupId; });
  },
  delgroup: d => {
    if (!d.ok) return ask(`Delete ${gname(d.id)} with all its teams, players and games? This can't be undone.`, () => ACT.delgroup({ ...d, ok: 1 }));
    const teams = teamsIn(d.id), games = gamesIn(d.id);
    write([del('groups', d.id), ...teams.map(t => del('teams', t.id)), ...teams.flatMap(t => playersIn(t.id).map(p => del('players', p.id))),
      ...games.map(g => del('games', g.id)), ...games.flatMap(g => (EV[g.id] || []).map(e => del('events', e.id)))]);
    location.hash = '#/admin';
  },
  wipe: () => {
    ask('Erase EVERYTHING (groups, teams, players, games, results)? This can\'t be undone.', () => write(COLLS.filter(c => c !== 'settings').flatMap(c => vals(c).map(x => del(c, x.id)))));
  },
  example: d => {
    if (vals('groups').length && !d.ok) return ask('This replaces everything that\'s here now with the 2026 Cup. Continue?', () => ACT.example({ ...d, ok: 1 }));
    const wipe = COLLS.filter(c => c !== 'settings').flatMap(c => vals(c).map(x => del(c, x.id)));
    write([...wipe, ...exampleOps(!!d.res)]).then(ok => ok && toast('2026 MFA Cup loaded. Check the Games and Ladders tabs!'));
  }
};

const FORM = {
  signin: async f => { try { await backend.signIn(f.get('email'), f.get('password')); } catch (e) { toast('Sign in failed: check the email and password.'); } },
  addgroup: f => write([setDoc('groups', { name: f.get('name').trim(), created: Date.now() })]),
  renamegroup: (f, el) => write([upd('groups', el.dataset.id, { name: f.get('name').trim() })]).then(ok => ok && toast('Saved')),
  addteam: (f, el) => write([setDoc('teams', { name: f.get('name').trim(), groupId: el.dataset.id })]),
  renameteam: (f, el) => write([upd('teams', el.dataset.id, { name: f.get('name').trim() })]).then(ok => ok && toast('Saved')),
  addplayers: (f, el) => {
    const names = f.get('names').split('\n').map(s => s.trim()).filter(Boolean);
    write(names.map(name => setDoc('players', { name, teamId: el.dataset.id })));
  },
  settings: f => write([setDoc('settings', { behind: S().behind || 0,
    title: f.get('title').trim() || DEFAULT_NAME, start: fromInput(f.get('start')) ?? 540,
    slot: Math.max(5, Number(f.get('slot')) || 35), pitches: Math.max(1, Number(f.get('pitches')) || 4)
  }, 'main')]).then(ok => ok && toast('Settings saved')),
  editgame: (f, el) => {
    const h = f.get('homeId') || null, a = f.get('awayId') || null;
    if (h && h === a) return toast('Pick two different teams.');
    write([upd('games', el.dataset.id, { t: fromInput(f.get('t')), pitch: Number(f.get('pitch')), homeId: h, awayId: a })])
      .then(ok => ok && (location.hash = '#/game/' + el.dataset.id));
  }
};

document.addEventListener('click', e => {
  const b = e.target.closest('[data-act]'); if (!b) return;
  e.preventDefault(); ACT[b.dataset.act]?.(b.dataset, b);
});
document.addEventListener('submit', e => {
  const f = e.target.closest('form[data-form]'); if (!f) return;
  e.preventDefault();
  const data = new FormData(f);
  document.activeElement?.blur();
  FORM[f.dataset.form]?.(data, f);
  if (!['signin', 'settings', 'editgame', 'renamegroup', 'renameteam'].includes(f.dataset.form)) f.reset();
});

// The real 2026 MFA Cup (12th Edition, 12 Dec 2026), copied from the posted sheet.
// match no, kick-off, group, team 1, score 1, score 2, team 2, ground, stage ('' = ladder game), round
const CUP2026 = [
  [1, '9:00', 'E', 'Pele', 7, 12, 'Maradona', 1, '', 1], [2, '9:00', 'E', 'Ronaldinho', 14, 5, 'Cruyff', 2, '', 1],
  [3, '9:00', 'D', 'Madrid', 4, 3, 'Barcelona', 3, '', 1], [4, '9:00', 'D', 'Manchester Red', 13, 4, 'Arsenal', 4, '', 1],
  [5, '9:35', 'C', 'Chelsea Blues', 2, 9, 'Liverpool Reds', 1, '', 1], [6, '9:35', 'C', 'Milan', 1, 6, 'Napoli', 2, '', 1],
  [7, '9:35', 'A', 'Van Dijk FC', 1, 1, 'Ronaldo FC', 3, '', 1], [8, '9:35', 'A', 'FC Messi', 3, 7, 'Mbappe FC', 4, '', 1],
  [9, '10:10', 'B', 'Saka FC', 3, 3, 'Haaland City', 1, '', 1], [10, '10:10', 'B', 'Bellingham FC', 0, 2, 'Salah FC', 2, '', 1],
  [11, '10:10', 'E', 'Maradona', 10, 11, 'Ronaldinho', 3, '', 2], [12, '10:10', 'E', 'Pele', 7, 14, 'Cruyff', 4, '', 2],
  [13, '10:45', 'D', 'Ajax FC', 4, 8, 'Barcelona', 3, '', 2], [14, '10:45', 'D', 'Madrid', 3, 4, 'Manchester Red', 4, '', 2],
  [15, '10:45', 'C', 'Spurs FC', 7, 5, 'Milan', 1, '', 2], [16, '10:45', 'C', 'Napoli', 3, 4, 'Chelsea Blues', 2, '', 2],
  [17, '11:20', 'B', 'Haaland City', 1, 3, 'Salah FC', 1, '', 2], [18, '11:20', 'B', 'Saka FC', 3, 3, 'Bellingham FC', 2, '', 2],
  [19, '11:20', 'A', 'Ronaldo FC', 2, 0, 'FC Messi', 3, '', 2], [20, '11:20', 'A', 'Mbappe FC', 4, 1, 'Van Dijk FC', 4, '', 2],
  [21, '11:55', 'E', 'Cruyff', 3, 4, 'Maradona', 1, '', 3], [22, '11:55', 'E', 'Ronaldinho', 7, 7, 'Pele', 2, '', 3],
  [23, '11:55', 'D', 'Manchester Red', 8, 5, 'Ajax FC', 3, '', 3], [24, '11:55', 'D', 'Arsenal', 5, 3, 'Madrid', 4, '', 3],
  [25, '12:30', 'C', 'Napoli', 4, 3, 'Liverpool Reds', 3, '', 3], [26, '12:30', 'C', 'Chelsea Blues', 2, 3, 'Spurs FC', 4, '', 3],
  [27, '12:30', 'A', 'Mbappe FC', 1, 1, 'Ronaldo FC', 1, '', 3], [28, '12:30', 'A', 'FC Messi', 2, 1, 'Van Dijk FC', 2, '', 3],
  [29, '13:05', 'B', 'Bellingham FC', 2, 0, 'Haaland City', 1, '', 3], [30, '13:05', 'B', 'Salah FC', 2, 0, 'Saka FC', 2, '', 3],
  [31, '13:05', 'D', 'Ajax FC', 6, 8, 'Arsenal', 3, '', 4], [32, '13:05', 'D', 'Barcelona', 7, 3, 'Manchester Red', 4, '', 4],
  [35, '13:40', 'C', 'Spurs FC', 0, 4, 'Napoli', 3, '', 4], [36, '13:40', 'C', 'Milan', 2, 4, 'Liverpool Reds', 4, '', 4],
  [33, '13:40', 'E', 'Pele', 9, 11, 'Cruyff', 2, 'third', 99], [34, '13:40', 'E', 'Ronaldinho', 7, 5, 'Maradona', 1, 'final', 99],
  [37, '14:10', 'B', 'Salah FC', 2, 2, 'Bellingham FC', 1, 'final', 99], [38, '14:10', 'B', 'Saka FC', 6, 5, 'Haaland City', 2, 'third', 99],
  [39, '14:10', 'A', 'Mbappe FC', 4, 2, 'Ronaldo FC', 3, 'final', 99], [40, '14:10', 'A', 'FC Messi', 1, 0, 'Van Dijk FC', 4, 'third', 99],
  [41, '14:50', 'D', 'Madrid', null, null, 'Ajax FC', 1, '', 5], [42, '14:50', 'D', 'Barcelona', null, null, 'Arsenal', 2, '', 5],
  [43, '14:50', 'C', 'Chelsea Blues', null, null, 'Milan', 3, '', 5], [44, '14:50', 'C', 'Liverpool Reds', null, null, 'Spurs FC', 4, '', 5]
];
const CUP2026_PENS = { 37: [3, 2] };

function exampleOps(withResults) {
  const ops = [], now = Date.now(), groupIds = {}, teamIds = {};
  const first = ['Ali', 'Sam', 'Noah', 'Leo', 'Zane', 'Omar', 'Luca', 'Ethan', 'Jack', 'Adam', 'Max', 'Kai', 'Isa', 'Theo', 'Ryan', 'Hugo', 'Eli', 'Jay', 'Mia', 'Ava', 'Zara', 'Lily', 'Ruby', 'Yusuf'];
  let k = 0;
  // Groups and teams, in the order of the ladder on the sheet
  const teams = { A: ['Mbappe FC', 'Ronaldo FC', 'FC Messi', 'Van Dijk FC'], B: ['Salah FC', 'Bellingham FC', 'Saka FC', 'Haaland City'],
    C: ['Napoli', 'Spurs FC', 'Liverpool Reds', 'Chelsea Blues', 'Milan'], D: ['Manchester Red', 'Arsenal', 'Barcelona', 'Madrid', 'Ajax FC'],
    E: ['Ronaldinho', 'Maradona', 'Cruyff', 'Pele'] };
  Object.entries(teams).forEach(([letter, names], gi) => {
    const g = setDoc('groups', { name: 'Group ' + letter, created: now + gi }); ops.push(g); groupIds[letter] = g.id;
    for (const name of names) {
      const t = setDoc('teams', { name, groupId: g.id }); ops.push(t); teamIds[name] = t.id;
      for (let i = 0; i < 6; i++) ops.push(setDoc('players', { name: first[k++ % first.length] + ' ' + 'ABCDEFGHJKLMNPRSTW'[(k * 7) % 18] + '.', teamId: t.id }));
    }
  });
  for (const [no, time, grp, home, hs, as, away, ground, stage, round] of CUP2026) {
    const played = withResults && hs != null;
    const game = setDoc('games', { no, groupId: groupIds[grp], homeId: teamIds[home], awayId: teamIds[away], stage: stage || 'league', round,
      status: played ? 'done' : 'scheduled', t: fromInput(time.padStart(5, '0')), pitch: ground, ...(played && CUP2026_PENS[no] ? { pens: CUP2026_PENS[no] } : {}) });
    ops.push(game);
    if (played) [[home, hs], [away, as]].forEach(([team, n]) => {
      for (let i = 0; i < n; i++) ops.push(setDoc('events', { gameId: game.id, type: 'goal', teamId: teamIds[team], playerId: null, at: now + ops.length, min: null }));
    });
  }
  ops.push(setDoc('settings', { ...S(), start: 540, slot: 35, pitches: 4, behind: 0 }, 'main'));
  return ops;
}

// ---------------------------------------------------------------------
// START
// ---------------------------------------------------------------------
(async () => {
  const cfg = window.MFA_FIREBASE_CONFIG;
  if (cfg) {
    try { backend = await firebaseBackend(cfg); mode = 'live'; isStaff = false; }
    catch (e) { toast('Could not connect to Firebase, using demo mode. ' + e.message); backend = demoBackend(); }
  } else backend = demoBackend();
  backend.start();
  render();
})();
