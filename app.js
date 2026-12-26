'use strict';
const VERSION = '1.6', STAND = '26.12.2026'; // bei jeder Aenderung hochzaehlen, auch ?v= in index.html
/* ---------- Grundlagen ---------- */
const $ = s => document.querySelector(s);
const app = $('#app'), dlg = $('#dlg'), audio = $('#audio');
const MAX_TOKENS = 5, BUY = 3, MAX_TEAMS = 4;
const DECADES = [0, 1960, 1970, 1980, 1990, 2000, 2010, 2020];
const decade = y => y < 1960 ? 0 : Math.min(2020, Math.floor(y / 10) * 10);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const load = (k, d) => { try { return JSON.parse(localStorage.getItem('jk_' + k)) ?? d; } catch { return d; } };
const save = (k, v) => { try { localStorage.setItem('jk_' + k, JSON.stringify(v)); } catch { /* privater Modus */ } };

let lang = load('langmode', 'both'); // 'both' | 'de' | 'zh'
// Platzhalter duerfen Funktionen sein, damit z. B. Teamnamen in jeder Sprache passen
const raw = (l, k, v = {}) => (TEXT[l][k] ?? TEXT.de[k] ?? k).replace(/\{(\w+)\}/g, (_, n) => (typeof v[n] === 'function' ? v[n](l) : v[n]) ?? '');
const versions = (k, v) => lang === 'both' ? [...new Set([raw('de', k, v), raw('zh', k, v)])] : [raw(lang, k, v)];
const plain = (k, v) => versions(k, v).join(' / ');            // fuer Attribute
const t = (k, v) => {                                          // fuer HTML
  const x = versions(k, v);
  return x.length < 2 ? x[0] : `<span class="bi"><span lang="de">${x[0]}</span> <span lang="zh">${x[1]}</span></span>`;
};
const tokenText = n => n === 1 ? t('tok1') : t('tokN', { n });

let banned = new Set(load('banned', []));

/* ---------- Regeln / Voreinstellungen je Modus ---------- */
const team = (nameKey, home, stacks, expert, extra = {}) => ({ nameKey, name: '', home, stacks, expert, tol: 0, ...extra });
function preset(mode) {
  const base = { v: 2, mode, goal: 10, tokens: 2, share: 50, depth: 1, steal: false, buy: 'rand', culture: true, naming: 0 };
  if (mode === 'duel') base.teams = [team('tn_de', 'de', ['de'], [1980, 2010]), team('tn_cn', 'cn', ['cn'], [2000, 2010])];
  if (mode === 'mix') base.teams = [team('tn_a', 'mix', ['cn', 'de', 'int'], [2000]), team('tn_b', 'mix', ['cn', 'de', 'int'], [2010])];
  if (mode === 'coop') { base.teams = [team('tn_all', 'mix', ['cn', 'de', 'int'], [2000, 2010])]; base.tokens = 5; }
  if (mode === 'hybrid') base.teams = [team('tn_cn', 'cn', ['cn'], [2000, 2010]), team('tn_phys', 'de', [], [], { phys: true })];
  base.teams.forEach((x, i) => { x.c = mode === 'coop' ? 2 : i; });
  return base;
}
// Farbe (0 rot, 1 blau, 2 gruen, 3 lila) gehoert fest zum Team, auch wenn ein anderes entfernt wird
const COLOR_NAMES = ['tn_a', 'tn_b', 'tn_c', 'tn_d'];
function addTeam(c) {
  const free = COLOR_NAMES.findIndex((_, i) => !c.teams.some(x => x.c === i));
  const tm = team(COLOR_NAMES[free], 'mix', ['cn', 'de', 'int'], [2000], { c: free });
  const phys = c.teams.findIndex(x => x.phys);
  c.teams.splice(phys < 0 ? c.teams.length : phys, 0, tm); // das Kartenteam bleibt zuletzt
}
const canAdd = c => c.mode !== 'coop' && c.teams.length < MAX_TEAMS;
const canRemove = c => c.mode !== 'coop' && c.teams.length > 2;
let cfg = load('cfg', null) || preset('duel');
if (cfg.v !== 2) { // Einstellungen aus einer aelteren Version
  cfg.teams.forEach((x, i) => { x.c ??= cfg.mode === 'coop' ? 2 : i; });
  Object.assign(cfg, { v: 2, steal: false, buy: 'rand' }); save('cfg', cfg);
}
let G = load('game', null);       // laufendes Spiel
let hist = load('hist', []);      // Schnappschüsse für "Schritt zurück"
if (G && !G.steals) { // laufendes Spiel aus einer aelteren Version (immer hoechstens zwei Teams)
  const o = 1 - G.active;
  G.teams.forEach((x, i) => { x.c ??= G.cfg.mode === 'coop' ? 2 : i; });
  G.steals = G.steal != null ? { [o]: G.steal } : {}; G.thief = G.teams[o] ? o : null; G.named = '';
  if (G.result) G.result.stolen = G.result.stolen ? o : null;
  hist = [];
}
let screen = 'setup';
let audioState = 'idle', audioFail = false;

const nm = tm => l => esc(tm.name || TEXT[l][tm.nameKey]);      // Platzhalter in t()
const teamHtml = tm => tm.name ? esc(tm.name) : t(tm.nameKey);

/* ---------- Songauswahl ---------- */
const eligible = (tm, c) => SONGS.filter(s => tm.stacks.includes(s.o) && !banned.has(s.id) && (tm.expert.includes(decade(s.y)) || s.f <= c.depth));

// Erst das Land, dann das Jahrzehnt, dann der Song. Ab CAP Songs zaehlt ein Jahrzehnt voll: So aendert sich
// die Mischung nicht, wenn eine Zeit spaeter viel mehr Songs bekommt als die anderen.
const ORIGIN_WEIGHT = { cn: 2, de: 2, int: 1 }, CAP = 6;
function pickGroup(list, key, weight) {
  const by = new Map();
  list.forEach(s => { const k = key(s); by.has(k) ? by.get(k).push(s) : by.set(k, [s]); });
  const g = [...by], w = g.map(([k, v]) => weight(k, v));
  let r = Math.random() * w.reduce((a, b) => a + b, 0), i = 0;
  while (i < g.length - 1 && (r -= w[i]) > 0) i++;
  return g[i][1];
}
function weightedPick(list) {
  const land = pickGroup(list, s => s.o, k => ORIGIN_WEIGHT[k]);
  const zeit = pickGroup(land, s => decade(s.y), (k, v) => Math.min(CAP, v.length) * (k ? 1 : .6));
  return zeit[Math.floor(Math.random() * zeit.length)];
}
function draw(tm, easy) {
  const c = G.cfg;
  const inPlay = new Set(G.teams.flatMap(x => x.line.map(l => l.id)));
  if (G.song) inPlay.add(G.song.id);
  let pool = eligible(tm, c).filter(s => !G.used.includes(s.id) && !inPlay.has(s.id));
  if (!pool.length) { // alles gespielt: die laengst gehoerte Haelfte dieses Stapels kommt zurueck
    const mine = G.used.filter(id => eligible(tm, c).some(s => s.id === id)); // aelteste zuerst
    const free = new Set(mine.slice(0, Math.ceil(mine.length / 2)));          // die zuletzt gehoerten bleiben noch gesperrt
    G.used = G.used.filter(id => !free.has(id));
    pool = eligible(tm, c).filter(s => free.has(s.id) && !inPlay.has(s.id));
    if (!pool.length) pool = eligible(tm, c).filter(s => !inPlay.has(s.id)); // winziger Stapel
  }
  if (easy) { const e = pool.filter(s => s.f === 1); if (e.length) pool = e; }
  const ex = pool.filter(s => tm.expert.includes(decade(s.y))), rest = pool.filter(s => !tm.expert.includes(decade(s.y)));
  const src = ex.length && (!rest.length || Math.random() * 100 < c.share) ? ex : rest;
  const s = weightedPick(src);
  G.used.push(s.id);
  save('played', G.used); // gilt auch fuer die naechste Partie
  return s;
}

/* ---------- Spiellogik ---------- */
const fits = (line, gap, y, tol) => {
  const lo = gap > 0 ? line[gap - 1].y : -Infinity, hi = gap < line.length ? line[gap].y : Infinity;
  return y + tol >= lo && y - tol <= hi;
};
const insert = (line, card) => { let i = line.findIndex(c => c.y > card.y); if (i < 0) i = line.length; line.splice(i, 0, card); };
const addTokens = (tm, n) => { tm.tokens = Math.max(0, Math.min(MAX_TOKENS, tm.tokens + n)); };
const active = () => G.teams[G.active];
const others = () => G.teams.slice(1).map((_, k) => (G.active + 1 + k) % G.teams.length); // Nummern, in Spielreihenfolge
const thieves = () => G.cfg.steal ? others().filter(i => G.teams[i].phys || G.teams[i].tokens > 0) : [];
const helpers = () => others().filter(i => !G.teams[i].phys);   // wer beim Zug des Kartenteams mitraten kann
const thief = () => G.teams[G.thief];
const physTeam = () => G.teams.find(x => x.phys);
const foreign = (tm, s) => (tm.home === 'cn' && s.o === 'de') || (tm.home === 'de' && s.o === 'cn');

function newGame() {
  G = { cfg: JSON.parse(JSON.stringify(cfg)), used: load('played', []), active: 0, song: null, phase: 'listen', gap: null, steals: {}, thief: null, named: '', result: null };
  G.teams = G.cfg.teams.map(x => ({ ...x, tokens: G.cfg.tokens, line: [] }));
  G.teams.forEach(tm => { if (!tm.phys) insert(tm.line, draw(tm, true)); });
  G.active = Math.floor(Math.random() * G.teams.filter(x => !x.phys).length); // das Kartenteam steht immer hinten
  hist = [];
  beginTurn();
}
function beginTurn() {
  G.gap = G.thief = G.result = null; G.steals = {}; G.named = '';
  if (active().phys) { G.phase = 'phys'; G.thief = helpers()[0]; G.song = null; stopAudio(); }
  else { G.phase = 'listen'; G.song = draw(active()); setAudio(); }
}
function snap() { hist.push(JSON.stringify(G)); if (hist.length > 12) hist.shift(); }
function persist() { save('game', G); save('hist', hist); }

const canSteal = () => thieves().length > 0;

function revealSong() {
  const a = active(), s = G.song;
  const ok = fits(a.line, G.gap, s.y, a.tol);
  const exact = fits(a.line, G.gap, s.y, 0);
  const tried = others().filter(i => G.steals[i] != null);
  tried.forEach(i => { if (!G.teams[i].phys) addTokens(G.teams[i], -1); });
  const hit = ok ? undefined : tried.find(i => fits(a.line, G.steals[i], s.y, G.teams[i].tol)); // bei Gleichstand das naechste Team
  G.result = { ok, tolerance: ok && !exact, stolen: hit ?? null };
  G.phase = 'reveal';
}
/* Auswahl "Wer hat es erkannt?" -> [{key, label, team, n}] */
function nameOptions() {
  const c = G.cfg, a = active(), s = G.song, out = [];
  if (G.result.bought) return out;
  const bonusSong = c.culture && s.o !== 'int';
  const own = c.naming ? 0 : 1;
  if (a.home === 'mix') {
    out.push({ key: 'a', team: G.active, n: own });
    if (bonusSong) out.push({ key: 'a2', team: G.active, n: 2, group: true });
  } else out.push({ key: 'a', team: G.active, n: c.culture && foreign(a, s) ? 2 : own });
  if (c.culture) helpers().filter(i => foreign(G.teams[i], s)).forEach(i => out.push({ key: 'r' + i, team: i, n: 2 }));
  return out;
}
function finishTurn() {
  const c = G.cfg, a = active(), s = G.song, res = G.result, r = G.teams[res.stolen];
  const opt = nameOptions().find(o => o.key === G.named);
  if (opt) addTokens(G.teams[opt.team], opt.n);
  const namedOk = res.bought || !c.naming || (opt && opt.team === G.active);
  if (res.ok && namedOk) insert(a.line, s);
  else if (r && !r.phys) insert(r.line, s);
  if (c.mode === 'coop' && !(res.ok && namedOk)) addTokens(a, -1);
  if (checkEnd()) return;
  G.active = (G.active + 1) % G.teams.length;
  beginTurn();
}
function checkEnd() {
  const w = G.teams.findIndex(x => x.line.length >= G.cfg.goal);
  if (w >= 0) { G.phase = 'end'; G.winner = w; }
  else if (G.cfg.mode === 'coop' && G.teams[0].tokens === 0) { G.phase = 'end'; G.winner = -1; }
  if (G.phase === 'end') { stopAudio(); return true; }
  return false;
}

/* ---------- Audio ---------- */
// Der PC laedt die Hoerprobe schon zu Beginn des Zuges. Klappt das nicht, wird der Song unbemerkt
// ersetzt, solange ihn noch niemand gehoert hat. Haengt es erst beim Abspielen, kommt nach wenigen
// Sekunden (oder nach dreimal schnell Tippen) das Angebot zum kostenlosen Tausch.
const WAIT_RETRY = 4000, WAIT_FAIL = 8000;
let watch = 0, heard = false, taps = [], swaps = 0;
// Zwei Wege zur Musik: Zu Hause liefert der PC (server.py) die Hoerproben. Online gibt es keinen eigenen
// Server, dann holt der Browser die Adresse selbst bei Deezer bzw. nimmt die feste Adresse von Apple.
const DIRECT = location.protocol === 'https:' || new URLSearchParams(location.search).has('direct');
const urls = new Map(); // id -> { u, t }: Deezer-Adressen gelten 15 Minuten
const jsonp = url => new Promise((ok, no) => {
  const cb = 'jk' + Date.now() + Math.floor(Math.random() * 1e6), el = document.createElement('script');
  const end = (fn, v) => { clearTimeout(timer); el.remove(); window[cb] = () => {}; fn(v); };
  const timer = setTimeout(() => end(no, new Error('Zeit')), 5000);
  window[cb] = j => end(ok, j); el.onerror = () => end(no, new Error('Netz'));
  el.src = `${url}?output=jsonp&callback=${cb}`; document.head.append(el);
});
async function resolve(song, fresh) { // -> Adresse der Hoerprobe oder ''
  const id = String(song.id), hit = urls.get(id);
  if (!DIRECT) {
    const u = `audio/${id}${fresh ? '?r=' + Date.now() : ''}`;
    if (fresh) return u;
    try { return (await fetch(u, { method: 'HEAD' })).ok ? u : ''; } catch { return ''; }
  }
  if (id[0] !== 'd') return byId.get(song.id)?.u || song.u;
  if (hit && !fresh && Date.now() - hit.t < 10 * 60e3) return hit.u;
  for (let n = 0; n < 3; n++) {
    try {
      const u = (await jsonp('https://api.deezer.com/track/' + id.slice(1))).preview;
      if (u) { urls.set(id, { u, t: Date.now() }); return u; }
    } catch { /* gleich noch einmal */ }
    await new Promise(r => setTimeout(r, 500 * (n + 1)));
  }
  return '';
}
function setAudio() {
  clearTimeout(watch); audio.pause(); audioState = 'idle'; audioFail = false; heard = false; taps = [];
  if (!G?.song) return;
  if (DIRECT) audio.removeAttribute('src'); else audio.src = 'audio/' + G.song.id;
  audio.load(); // vorigen Song sofort verwerfen, auch die Fortschrittsanzeige
  new Image().src = coverUrl(G.song);
  prepare(G.song);
}
async function prepare(song) {
  const u = await resolve(song);
  if (G?.song?.id !== song.id || audioState === 'playing') return;
  if (u) {
    swaps = 0;
    if (DIRECT && !audio.getAttribute('src')) { audio.src = u; audio.load(); if (audioState === 'loading') playNow(); }
    return;
  }
  if (G.phase === 'listen' && !heard && swaps < 3) { // Song ist noch unbekannt: einfach einen anderen nehmen
    swaps++; const wanted = audioState === 'loading';
    G.gap = null; G.song = draw(active()); setAudio(); persist(); render();
    if (wanted) togglePlay();
  } else if (audioState === 'loading') fail();
}
function stopAudio() { clearTimeout(watch); audio.pause(); audio.removeAttribute('src'); audio.load(); audioState = 'idle'; audioFail = false; }
function fail() { clearTimeout(watch); audio.pause(); audioFail = true; audioState = 'idle'; render(); }
function playNow() {
  audio.play().catch(e => { if (e.name === 'NotAllowedError') { clearTimeout(watch); audioState = 'idle'; paintPlayer(); } });
}
function startLoading(retry) {
  clearTimeout(watch); audioState = 'loading';
  const song = G.song;
  if (retry) resolve(song, true).then(u => {
    if (G?.song?.id !== song.id || audioState !== 'loading' || !u) return;
    audio.src = u; audio.load(); playNow();
  });
  else if (audio.getAttribute('src')) playNow();   // sonst startet prepare(), sobald die Adresse da ist
  watch = setTimeout(() => {
    if (G?.song?.id !== song.id || audioState !== 'loading') return;
    if (retry) fail(); else startLoading(true);
  }, retry ? WAIT_FAIL - WAIT_RETRY : WAIT_RETRY);
  paintPlayer();
}
function togglePlay() {
  const now = Date.now();
  taps = [...taps.filter(x => now - x < 2500), now];
  if (taps.length >= 3 && audioState !== 'playing' && !heard) { taps = []; return fail(); }
  if (audioState === 'loading') return;              // laeuft schon an
  if (!audio.paused) { audio.pause(); return; }
  if (audio.ended) audio.currentTime = 0;
  if (audioFail) { audioFail = false; render(); return startLoading(true); }
  startLoading(!!audio.error);
}
audio.addEventListener('playing', () => {
  clearTimeout(watch); audioState = 'playing'; heard = true; swaps = 0;
  if (audioFail) { audioFail = false; render(); }
  paintPlayer();
  if ('mediaSession' in navigator) navigator.mediaSession.metadata = new MediaMetadata({ title: '?', artist: 'Jahrklang' });
});
audio.addEventListener('pause', () => { if (audioState === 'playing') audioState = 'idle'; paintPlayer(); });
audio.addEventListener('ended', () => { audioState = 'idle'; paintPlayer(); });
audio.addEventListener('timeupdate', paintPlayer);

function paintPlayer() {
  const b = $('.play'); if (!b) return;
  document.querySelectorAll('.player, .reveal').forEach(x => { x.dataset.state = audioState; });
  b.setAttribute('aria-label', audioState === 'playing' ? plain('pause') : audioState === 'loading' ? plain('loading') : plain('play'));
  const d = audio.duration || 30;
  b.style.setProperty('--p', Math.min(1, audio.currentTime / d) || 0);
  const s = $('.secs'); if (s) s.textContent = `${Math.floor(audio.currentTime)} / ${Math.round(d)} s`;
}

/* ---------- Darstellung ---------- */
const seg = (act, opts, cur) => `<div class="seg" role="group">${opts.map(([v, l]) => `<button type="button" data-act="${act}" data-v="${esc(v)}" aria-pressed="${String(v) === String(cur)}">${l}</button>`).join('')}</div>`;
const chips = (act, i, opts, cur) => `<div class="chips">${opts.map(([v, l]) => `<button type="button" data-act="${act}" data-i="${i}" data-v="${v}" aria-pressed="${cur.includes(v)}">${l}</button>`).join('')}</div>`;
const dots = n => `<span class="tokens" role="img" aria-label="${plain('tokensLabel', { n })}">${Array.from({ length: MAX_TOKENS }, (_, i) => `<i class="${i < n ? 'on' : ''}"></i>`).join('')}</span>`;
const langSeg = () => seg('lang', [['both', 'DE + 中文'], ['de', 'Deutsch'], ['zh', '中文']], lang);

// Plattencover der vier Spielmodi
const art = x => `<svg class="art" viewBox="0 0 120 120" preserveAspectRatio="xMidYMid slice" aria-hidden="true">${x}</svg>`;
const ART = {
  duel: art('<path fill="#c4301c" d="M0 0h120L0 120z"/><path fill="#1f4bc9" d="M120 0v120H0z"/><path fill="#ffd23e" d="M27 93a46.7 46.7 0 0 1 66-66z"/><path fill="#fff" d="M93 27a46.7 46.7 0 0 1-66 66z"/>'),
  mix: art('<path fill="#ffd23e" d="M0 0h120v120H0z"/><circle cx="44" cy="60" r="34" fill="#c4301c"/><circle cx="76" cy="60" r="34" fill="#1f4bc9"/><path fill="#15171f" d="M60 30a34 34 0 0 1 0 60a34 34 0 0 1 0-60z"/>'),
  coop: art('<path fill="#0a6b50" d="M0 0h120v120H0z"/><g fill="none" stroke="#fff" stroke-width="7"><circle cx="60" cy="60" r="44"/><circle cx="60" cy="60" r="29"/></g><circle cx="60" cy="60" r="15" fill="#ffd23e"/>'),
  hybrid: art('<path fill="#15171f" d="M0 0h120v120H0z"/><rect x="16" y="26" width="42" height="60" rx="4" fill="#fff" transform="rotate(-10 37 56)"/><rect x="28" y="30" width="42" height="60" rx="4" fill="#c4301c" transform="rotate(4 49 60)"/><rect x="58" y="42" width="50" height="62" rx="6" fill="#1f4bc9" stroke="#fff" stroke-width="4"/><circle cx="83" cy="73" r="14" fill="#ffd23e"/>'),
};
function setupView() {
  const c = cfg;
  const row = (label, ctl, hint) => `<div class="row"><div><h3>${t(label)}</h3>${hint ? `<p>${t(hint)}</p>` : ''}</div>${ctl}</div>`;
  const onoff = [['1', t('on')], ['0', t('off')]];
  const digital = c.teams.filter(x => !x.phys);
  return `<div class="setup">
  <header><div class="hero"><h1>Jahrklang <span lang="zh">听年</span></h1><p>${t('tagline', { n: c.goal })}</p>${langSeg()}<p class="ver">Version ${VERSION} · ${STAND} · ${SONGS.length} Songs</p>${newer ? `<button type="button" class="plain" data-act="update">${t('update', { n: newer })}</button>` : ''}</div><div class="herodisc" aria-hidden="true">${vinyl()}</div></header>
  ${G && G.phase !== 'end' ? `<button type="button" class="big alt" data-act="resume">${t('resume')}</button>` : ''}
  <section><h2>${t('mode')}</h2><div class="modes">${['duel', 'mix', 'coop', 'hybrid'].map(m => `<button type="button" data-act="mode" data-v="${m}" aria-pressed="${c.mode === m}">${ART[m]}<b>${t('m_' + m)}</b><span>${t('m_' + m + '_d')}</span></button>`).join('')}</div></section>
  <section><h2>${t(digital.length > 1 ? 'teams' : 'team')}</h2><div class="teams n${digital.length}">${c.teams.map((x, i) => x.phys ? '' : `<div class="teamcfg c${x.c}">
    <input type="text" maxlength="20" data-name="${i}" value="${esc(x.name)}" placeholder="${esc(plain(x.nameKey))}" aria-label="${plain('team')}">
    ${c.mode === 'coop' ? '' : `<h3>${t('home')}</h3>${`<div class="seg">${['de', 'cn', 'mix'].map(h => `<button type="button" data-act="home" data-i="${i}" data-v="${h}" aria-pressed="${x.home === h}">${t('home_' + h)}</button>`).join('')}</div>`}`}
    <h3>${t('stacks')}</h3>${chips('stack', i, ['cn', 'de', 'int'].map(o => [o, t('o_' + o)]), x.stacks)}
    <h3>${t('expert')}</h3><p>${t('expert_d')}</p>${chips('expert', i, DECADES.map(d => [d, t('d' + d)]), x.expert)}
    <h3>${t('tol')}</h3><div class="seg">${[0, 1, 2, 3].map(n => `<button type="button" data-act="tol" data-i="${i}" data-v="${n}" aria-pressed="${x.tol === n}">${n ? t('tolN', { n }) : t('tol0')}</button>`).join('')}</div>
    <div class="teamfoot"><p class="count">${t('songsAvail', { n: eligible(x, c).length })}</p>${canRemove(c) ? `<button type="button" class="plain" data-act="delteam" data-i="${i}">${t('delTeam')}</button>` : ''}</div></div>`).join('')}</div>${canAdd(c) ? `<button type="button" class="plain addteam" data-act="addteam">${t('addTeam')}</button>` : ''}</section>
  <section><h2>${t('rules')}</h2><div class="rules">
    ${row('goal', seg('goal', [5, 7, 10, 12].map(n => [n, n]), c.goal))}
    ${row('tokens', seg('tokens', [0, 1, 2, 3, 5].map(n => [n, n]), c.tokens))}
    ${row('share', seg('share', [25, 50, 75].map(n => [n, n + ' %']), c.share), 'share_d')}
    ${row('depth', seg('depth', [1, 2, 3].map(n => [n, t('depth' + n)]), c.depth))}
    ${row('naming', seg('naming', [[0, t('naming0')], [1, t('naming1')]], c.naming))}
    ${c.mode === 'coop' ? '' : row('steal', seg('steal', onoff, c.steal ? 1 : 0), 'steal_d')}
    ${row('buyRule', seg('buyrule', [['rand', t('buyRand')], ['cur', t('buyCur')]], c.buy), c.buy === 'cur' ? 'buyCur_d' : 'buyRand_d')}
    ${row('culture', seg('culture', onoff, c.culture ? 1 : 0), 'culture_d')}
    ${banned.size ? `<div class="row"><h3>${t('banned', { n: banned.size })}</h3><button type="button" class="plain" data-act="unban">${t('restore')}</button></div>` : ''}
  </div></section>
  <p class="err" role="alert"></p>
  <button type="button" class="big" data-act="start">${t('start')}</button></div>`;
}

const byId = new Map(SONGS.map(s => [s.id, s]));
const coverUrl = c => c.c || byId.get(c.id)?.c || '';
const sleeve = c => `<span class="sleeve d${decade(c.y)}">${coverUrl(c) ? `<img src="${esc(coverUrl(c))}" alt="" onerror="this.remove()">` : ''}</span>`;
const cardHtml = (c, cls = '') => `<div class="card ${cls}">${sleeve(c)}<b class="tag">${c.y}</b><div class="lbl"><span class="ti" ${c.o === 'cn' ? 'lang="zh"' : ''}>${esc(c.t)}</span>${c.p && c.p !== c.t ? `<span class="py">${esc(c.p)}</span>` : ''}<span class="ar">${esc(c.a)}</span></div></div>`;

function lineHtml(tm, pickable, extra) { // extra: gerade aufgedeckter Song, steht schon an seinem richtigen Platz
  const L = tm.line.slice(), units = [];
  if (extra) insert(L, extra.card);
  for (let i = 0; i <= L.length; i++) {
    const out = [];
    if (pickable) {
      const v = { a: L[i - 1]?.y, b: L[i]?.y };
      const lab = i === 0 ? plain('gapBefore', v) : i === L.length ? plain('gapAfter', v) : plain('gapBetween', v);
      const mine = G.gap === i, by = Object.keys(G.steals).find(k => G.steals[k] === i), st = by !== undefined;
      const lockd = G.phase === 'steal' && (mine || (st && +by !== G.thief));
      out.push(`<button type="button" class="gap ${mine ? 'mine' : ''} ${st ? 'steal' : ''}" data-act="gap" data-v="${i}" aria-label="${esc(lab)}" aria-pressed="${G.phase === 'steal' ? st : mine}" ${lockd ? 'disabled' : ''}>${mine || st ? '?' : ''}${st && G.teams.length > 2 ? `<small>${teamHtml(G.teams[by])}</small>` : ''}</button>`);
    }
    if (L[i]) out.push(cardHtml(L[i], extra && L[i] === extra.card ? extra.cls : ''));
    if (i === L.length && units.length) units[i - 1] += out.join(''); // letzte Luecke bricht nie allein um
    else units.push(out.join(''));
  }
  return `<div class="line">${units.map(u => `<div class="unit">${u}</div>`).join('')}</div>`;
}
const SPIN = 1.8; // Sekunden je Umdrehung, wie bei 33 1/3 U/min
const spinAt = () => `animation-delay:-${((audio.currentTime || 0) % SPIN).toFixed(2)}s`;
const vinyl = (inner = '') => `<span class="vinyl"><span class="disc" style="${spinAt()}"><span class="label"><i>听年</i></span></span><span class="shine"></span>${inner}</span>`;
const player = () => `<div class="player" data-state="${audioState}"><button type="button" class="play" data-act="play" aria-label="${plain('play')}">${vinyl('<svg viewBox="0 0 100 100" aria-hidden="true"><circle class="trk" cx="50" cy="50" r="48.5"/><circle class="prg" cx="50" cy="50" r="48.5" pathLength="1"/><path class="ico-play" d="M44 39 L63 50 L44 61 Z"/><path class="ico-pause" d="M41 40h6v20h-6zM53 40h6v20h-6z"/></svg>')}</button>
  <svg class="arm" viewBox="0 0 60 200" aria-hidden="true"><circle cx="40" cy="22" r="17"/><circle class="hub" cx="40" cy="22" r="7"/><path d="M40 22 V120 L22 160"/><rect x="11" y="154" width="15" height="27" rx="3" transform="rotate(24 18 167)"/></svg><span class="secs"></span></div>`;
const confetti = () => `<div class="confetti" aria-hidden="true">${Array.from({ length: 44 }, (_, i) => `<i style="left:${(i * 37) % 100}%;--c:${i % 5};animation-delay:${((i * 13) % 20) / 10}s;animation-duration:${2.6 + (i % 7) * .3}s"></i>`).join('')}</div>`;

function gameView() {
  const c = G.cfg, a = active();
  const color = (G.phase === 'steal' && !thief().phys ? thief() : a).c;
  // Teamauswahl beim Klauen und beim Zug des Kartenteams, nur wenn es etwas zu waehlen gibt
  const pick = list => list.length < 2 ? '' : `<div class="chips named">${list.map(i => `<button type="button" data-act="thief" data-v="${i}" aria-pressed="${G.thief === i}">${teamHtml(G.teams[i])}</button>`).join('')}</div>`;
  const bar = `<header class="bar n${G.teams.length}">${G.teams.map((x, i) => `<div class="score ${i === G.active && G.phase !== 'end' ? 'act' : ''}"><b>${teamHtml(x)}</b>${x.phys ? '' : `<span class="cnt" role="img" aria-label="${plain('cards', { n: x.line.length, g: c.goal })}">${x.line.length} / ${c.goal}</span>${dots(x.tokens)}`}</div>`).join('')}<div class="tools"><button type="button" class="ghost" data-act="menu">${t('menu')}</button></div></header>`;
  let body = '';
  const fail = audioFail ? `<div class="notice" role="alert"><p>${t('audioErr')}</p><div class="acts"><button type="button" class="big" data-act="freeskip">${t('freeSkip')}</button><button type="button" class="plain" data-act="retry">${t('retry')}</button></div></div>` : '';

  if (G.phase === 'listen') {
    const skipMin = c.mode === 'coop' ? 2 : 1;
    body = `<div class="stage">${player()}<div class="say"><h1>${t('turn', { t: nm(a) })}</h1><p>${t(G.gap === null ? 'listen' : 'placed')}</p>${fail}
      <div class="acts"><button type="button" class="big" data-act="lock" ${G.gap === null ? 'disabled' : ''}>${t(canSteal() ? 'lock' : 'reveal')}</button>
      <button type="button" class="plain" data-act="skip" ${a.tokens < skipMin ? 'disabled' : ''}>${t('skip')}<small>${tokenText(1)}</small></button>
      <button type="button" class="plain" data-act="buy" ${a.tokens < BUY + (c.mode === 'coop' ? 1 : 0) ? 'disabled' : ''}>${t(c.buy === 'cur' ? 'buyThis' : 'buy')}<small>${tokenText(BUY)}</small></button></div></div></div>${lineHtml(a, true)}`;
  } else if (G.phase === 'steal') {
    const list = thieves(), many = list.length > 1, r = thief();
    body = `<div class="stage">${player()}<div class="say"><h1>${many ? t('stealWho') : t('stealAsk', { t: nm(r) })}</h1><p>${t(r.phys ? 'stealHintPhys' : many ? 'stealHintN' : 'stealHint')}</p>${pick(list)}${fail}
      <div class="acts"><button type="button" class="big" data-act="reveal">${t(Object.keys(G.steals).length ? 'stealGo' : 'reveal')}</button></div></div></div>${lineHtml(a, true)}`;
  } else if (G.phase === 'reveal') {
    const s = G.song, res = G.result, r = G.teams[res.stolen], ph = physTeam(), q = encodeURIComponent(s.a + ' ' + s.t), opts = nameOptions();
    const head = res.bought ? t('bought') : res.ok ? t('right') : r ? (r.phys ? t('stolenPhys') : t('stolen', { t: nm(r) })) : t('wrong');
    body = `<div class="stage rev"><div class="reveal" data-state="${audioState}"><div class="album">${vinyl()}${sleeve(s)}<b class="tag">${s.y}</b></div><div class="info"><h2 ${s.o === 'cn' ? 'lang="zh"' : ''}>${esc(s.t)}</h2>${s.p && s.p !== s.t ? `<p>${esc(s.p)}</p>` : ''}${lang !== 'zh' && s.m && s.m !== s.t ? `<p>„${esc(s.m)}“</p>` : ''}<p class="ar">${esc(s.a)}</p></div></div>
      <div class="say"><h1 role="status">${head}</h1>${res.tolerance ? `<p>${t('nearly')}</p>` : ''}
      ${res.bought ? '' : `<h3>${t('whoNamed')}</h3>${c.naming && res.ok ? `<p>${t('mustName')}</p>` : ''}
      <div class="chips named"><button type="button" data-act="named" data-v="" aria-pressed="${!G.named}">${t('nobody')}</button>${opts.map(o => `<button type="button" data-act="named" data-v="${o.key}" aria-pressed="${G.named === o.key}">${o.group ? t('otherGroup') : o.n ? t('named', { t: nm(G.teams[o.team]), n: o.n }) : t('namedReq', { t: nm(G.teams[o.team]) })}</button>`).join('')}</div>`}
      ${ph && c.culture && foreign(ph, s) ? `<p>${t('physBonus')}</p>` : ''}
      <div class="acts"><button type="button" class="big" data-act="next">${t('next')}</button>${player()}</div>
      <p class="links">${t('full')} <a target="_blank" rel="noopener" href="https://music.youtube.com/search?q=${q}">YouTube Music</a> <a target="_blank" rel="noopener" href="https://open.spotify.com/search/${q}">Spotify</a> <button type="button" class="link" data-act="ban" ${banned.has(s.id) ? 'disabled' : ''}>${t(banned.has(s.id) ? 'banDone' : 'ban')}</button></p></div></div>${lineHtml(a, false, { card: s, cls: res.ok ? 'new' : 'miss' })}`;
  } else if (G.phase === 'phys') {
    const list = helpers(), many = list.length > 1, d = thief(), after = G.teams[others()[0]];
    body = `<div class="stage"><div class="say"><h1>${t('physTurn')}</h1><p>${many ? t('physHintN') : t('physHint', { t: nm(d) })}</p>${pick(list)}
      <div class="acts">${c.steal ? `<button type="button" class="plain" data-act="physsteal" ${d.tokens < 1 ? 'disabled' : ''}>${t('physSteal')}<small>−1</small></button><button type="button" class="plain" data-act="physmiss" ${d.tokens < 1 ? 'disabled' : ''}>${t('physMiss')}<small>−1</small></button>` : ''}
      ${c.culture ? `<button type="button" class="plain" data-act="physknow" ${d.tokens >= MAX_TOKENS ? 'disabled' : ''}>${t('physKnow')}<small>+2</small></button>` : ''}
      <button type="button" class="big" data-act="physdone">${many ? t('turn', { t: nm(after) }) : t('physDone')}</button></div></div></div>${lineHtml(d, false)}`;
  } else {
    const w = G.winner;
    body = `${w >= 0 ? confetti() : ''}<div class="stage"><div class="say"><h1>${c.mode === 'coop' ? t(w < 0 ? 'coopLose' : 'coopWin') : t('win', { t: nm(G.teams[w]) })}</h1><div class="acts"><button type="button" class="big" data-act="again">${t('again')}</button></div></div></div>${G.teams.filter(x => !x.phys).sort((x, y) => y.line.length - x.line.length).map(x => `<h2 class="lh">${teamHtml(x)}</h2>${lineHtml(x, false)}`).join('')}`;
  }
  return `<div class="game c${G.phase === 'end' ? (G.teams[Math.max(0, G.winner)].c) : color}">${bar}${body}</div>`;
}

let lastKey = '';
function render() {
  document.documentElement.lang = lang === 'zh' ? 'zh-CN' : 'de';
  const y = window.scrollY;
  const key = screen + (G ? G.phase + G.active + (G.song?.id ?? '') : '');
  app.innerHTML = screen === 'setup' ? setupView() : gameView();
  app.classList.toggle('fresh', key !== lastKey); // Animationen nur beim Wechsel, nicht bei jedem Tippen
  lastKey = key;
  window.scrollTo(0, y);
  paintPlayer();
}

/* ---------- Dialoge ---------- */
function openDialog(html) { dlg.innerHTML = html; if (!dlg.open) dlg.showModal(); }
const menuDialog = () => openDialog(`<h2>${t('menu')}</h2>${langSeg()}<button type="button" class="plain" data-act="undo" ${hist.length ? '' : 'disabled'}>${t('undo')}</button><button type="button" class="plain" data-act="quit">${t('quit')}</button><button type="button" class="big" data-act="close">${t('close')}</button>`);
const quitDialog = () => openDialog(`<h2>${t('quitAsk')}</h2><button type="button" class="big" data-act="quityes">${t('quit')}</button><button type="button" class="plain" data-act="close">${t('cancel')}</button>`);
const cardDialog = () => openDialog(`<form><h2>${t('addCard')}</h2><label>${t('year')}<input name="y" inputmode="numeric" maxlength="4" required autocomplete="off"></label><label>${t('title')}<input name="t" maxlength="60" autocomplete="off"></label><label>${t('artist')}<input name="a" maxlength="60" autocomplete="off"></label><p class="err" role="alert"></p><button type="submit" class="big">${t('add')}</button><button type="button" class="plain" data-act="close">${t('cancel')}</button></form>`);
dlg.addEventListener('submit', e => {
  e.preventDefault();
  const f = new FormData(e.target), y = +f.get('y'), max = new Date().getFullYear() + 1;
  if (!Number.isInteger(y) || y < 1900 || y > max) { dlg.querySelector('.err').innerHTML = t('badYear', { n: max }); return; }
  snap();
  const d = thief(); addTokens(d, -1); insert(d.line, { id: 'x' + Date.now(), y, t: f.get('t').trim(), a: f.get('a').trim(), o: '' });
  dlg.close(); checkEnd(); persist(); render();
});

/* ---------- Aktualisierung ---------- */
// Die App auf dem Home-Bildschirm haelt ihre Startseite gern lange fest. Darum fragt sie beim Oeffnen am Zwischenspeicher
// vorbei nach, welche Version online ist, und laedt sich auf der Startseite selbst neu. Nie mitten im Spiel.
let newer = '';
const isNewer = (a, b) => { const x = a.split('.').map(Number), y = b.split('.').map(Number); return x[0] !== y[0] ? x[0] > y[0] : (x[1] || 0) > (y[1] || 0); };
async function checkUpdate() {
  if (screen !== 'setup') return;
  try {
    const html = await (await fetch(location.pathname + '?t=' + Date.now(), { cache: 'no-store' })).text();
    const v = html.match(/app\.js\?v=([\d.]+)/)?.[1];
    if (!v || !isNewer(v, VERSION) || screen !== 'setup') return;
    if (sessionStorage.getItem('jk_update') === v) { newer = v; return render(); } // hat schon einmal nicht geklappt: Knopf anbieten
    sessionStorage.setItem('jk_update', v);
    await update(v);
  } catch { /* kein Netz: mit der vorhandenen Version weiterspielen */ }
}
async function update(v) {
  await Promise.all(['./', location.pathname, 'index.html'].map(u => fetch(u, { cache: 'reload' }).catch(() => {}))); // gemerkte Startseite ersetzen
  if (screen !== 'setup') return;
  const q = new URLSearchParams(location.search); q.set('v', v);
  location.replace(location.pathname + '?' + q);
}
document.addEventListener('visibilitychange', () => { if (!document.hidden) checkUpdate(); });
window.addEventListener('pageshow', e => { if (e.persisted) checkUpdate(); });

/* ---------- Bedienung ---------- */
const toggle = (arr, v) => arr.includes(v) ? arr.splice(arr.indexOf(v), 1) : arr.push(v);
const setupActs = {
  mode: d => { cfg = preset(d.v); },
  home: d => { cfg.teams[d.i].home = d.v; },
  stack: d => toggle(cfg.teams[d.i].stacks, d.v),
  expert: d => toggle(cfg.teams[d.i].expert, +d.v),
  tol: d => { cfg.teams[d.i].tol = +d.v; },
  goal: d => { cfg.goal = +d.v; }, tokens: d => { cfg.tokens = +d.v; }, share: d => { cfg.share = +d.v; }, depth: d => { cfg.depth = +d.v; },
  naming: d => { cfg.naming = +d.v; }, steal: d => { cfg.steal = d.v === '1'; }, buyrule: d => { cfg.buy = d.v; },
  addteam: () => { if (canAdd(cfg)) addTeam(cfg); }, delteam: d => { if (canRemove(cfg)) cfg.teams.splice(+d.i, 1); }, culture: d => { cfg.culture = d.v === '1'; },
  unban: () => { banned.clear(); save('banned', []); },
};
const gameActs = { // true = vorher Schnappschuss für "Schritt zurück"
  lock: [true, () => { if (canSteal()) { G.phase = 'steal'; G.thief = thieves()[0]; } else revealSong(); }],
  reveal: [true, revealSong],
  next: [true, finishTurn],
  skip: [true, () => { addTokens(active(), -1); G.gap = null; G.song = draw(active()); setAudio(); }],
  freeskip: [true, () => { G.gap = G.thief = null; G.steals = {}; G.phase = 'listen'; G.song = draw(active()); setAudio(); }],
  buy: [true, () => { const a = active(); addTokens(a, -BUY); G.gap = null;
    if (G.cfg.buy === 'cur') { G.result = { ok: true, tolerance: false, stolen: null, bought: true }; G.phase = 'reveal'; } // Zug endet nach "Weiter"
    else { insert(a.line, draw(a)); checkEnd(); } }],
  thief: [false, d => { G.thief = +d.v; }],
  gap: [false, d => { const v = +d.v; if (G.phase !== 'steal') G.gap = v; else if (G.steals[G.thief] === v) delete G.steals[G.thief]; else G.steals[G.thief] = v; }],
  named: [false, d => { G.named = d.v; }],
  ban: [false, () => { banned.add(G.song.id); save('banned', [...banned]); }],
  physmiss: [true, () => addTokens(thief(), -1)],
  physknow: [true, () => addTokens(thief(), 2)],
  physdone: [true, () => { G.active = others()[0]; beginTurn(); }],
};
document.addEventListener('click', e => {
  const b = e.target.closest('[data-act]'); if (!b || b.disabled) return;
  const d = b.dataset, act = d.act;
  if (act === 'play') return togglePlay();
  if (act === 'retry') { taps = []; audioFail = false; render(); return startLoading(true); }
  if (act === 'lang') { lang = d.v; save('langmode', lang); render(); if (dlg.open) menuDialog(); return; }
  if (act === 'menu') return menuDialog();
  if (act === 'close') return dlg.close();
  if (act === 'quit') return quitDialog();
  if (act === 'quityes' || act === 'again') { if (dlg.open) dlg.close(); stopAudio(); G = null; hist = []; persist(); screen = 'setup'; render(); checkUpdate(); return window.scrollTo(0, 0); }
  if (act === 'update') return update(newer);
  if (act === 'physsteal') return cardDialog();
  if (act === 'undo') { const old = G.song?.id; G = JSON.parse(hist.pop()); G.used = [...new Set([...G.used, ...load('played', [])])]; if (G.song?.id !== old) setAudio(); dlg.close(); persist(); return render(); }
  if (act === 'resume') { screen = 'game'; setAudio(); render(); return window.scrollTo(0, 0); }
  if (act === 'start') {
    const bad = cfg.teams.find(x => !x.phys && eligible(x, cfg).length < 30);
    if (bad) { $('.setup .err').innerHTML = t('noSongs', { t: nm(bad) }); return; }
    newGame(); screen = 'game'; persist(); render(); return window.scrollTo(0, 0);
  }
  if (setupActs[act]) { setupActs[act](d); save('cfg', cfg); return render(); }
  if (gameActs[act]) { const [s, fn] = gameActs[act]; if (s) snap(); fn(d); persist(); render(); }
});
document.addEventListener('input', e => { const i = e.target.dataset.name; if (i !== undefined) { cfg.teams[i].name = e.target.value.trim(); save('cfg', cfg); } });

if (G && G.phase !== 'end') screen = 'setup'; else G = null;
render();
checkUpdate();
