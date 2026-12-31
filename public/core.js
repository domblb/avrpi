'use strict';
// Noyau : DOM helpers, API, état partagé, routeur de vues, SSE.
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
// Préférences qu'une sauvegarde peut rapporter : une valeur du mauvais type (fichier abîmé ou modifié à la main) est
// ignorée. Elle rendait un écran inutilisable, et restait enregistrée.
const isMap = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const LOCAL_TYPES = {
  hiddenInputs: (v) => Array.isArray(v) && v.every((x) => typeof x === 'string'),
  layout: (v) => isMap(v) && Object.values(v).every((p) => Array.isArray(p) && p.length === 2 && p.every(Number.isFinite)),
  avail: (v) => isMap(v) && Object.values(v).every((l) => Array.isArray(l) && l.every((x) => typeof x === 'string')),
  learnedModes: (v) => isMap(v) && Object.values(v).every((x) => typeof x === 'string'),
  theme: (v) => typeof v === 'string', radioClass: (v) => /^[A-G]$/.test(v), volumeKeys: (v) => typeof v === 'boolean', volumeKeysZone: (v) => typeof v === 'string',
};
function goodLocal(k, v) { return v === null || !LOCAL_TYPES[k] || LOCAL_TYPES[k](v); }
const store = {
  get(k, d) { try { const v = JSON.parse(localStorage.getItem('pr:' + k)); return v == null || !goodLocal(k, v) ? d : v; } catch { return d; } },
  set(k, v) { try { localStorage.setItem('pr:' + k, JSON.stringify(v)); } catch { /* stockage indisponible */ } },
};
// Tout premier lancement après l'installation : rien d'enregistré par l'appli, toutes versions confondues. Relevé avant que
// le reste du code n'écrive quoi que ce soit (voir launchFlags).
const FIRST_RUN = (() => { try { return !Object.keys(localStorage).some((k) => k.startsWith('pr:')); } catch { return false; } })();
// Jusqu'à la 1.5.2, deux changements rapprochés d'un même réglage masquaient à tort des options valides (voir App.set).
// Une seule fois, les options masquées sont réaffichées (pas les modes d'écoute, qui ont leur lien « Réafficher ») : une
// option réellement absente du modèle sera de nouveau détectée à son premier essai.
(() => {
  try {
    if (localStorage.getItem('pr:unsupReset')) return;
    for (const k of Object.keys(localStorage).filter((x) => x.startsWith('pr:unsup:'))) {
      const sr = (JSON.parse(localStorage.getItem(k)) || {}).SR;
      localStorage.setItem(k, JSON.stringify(sr ? { SR: sr } : {}));
    }
    localStorage.setItem('pr:unsupReset', '1');
  } catch { /* stockage indisponible ou entrée illisible : rien à réafficher */ }
})();

function h(tag, props, ...kids) {
  const el = tag === 'svg' || props?.ns ? document.createElementNS('http://www.w3.org/2000/svg', tag) : document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (k === 'ns' || v == null || v === false) continue;
    if (k === 'class') el.setAttribute('class', v);
    else if (k === 'text') el.textContent = v;
    else if (k === 'html') el.innerHTML = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'value') el.value = v;
    else if (k === 'checked') el.checked = !!v;
    else if (k === 'disabled') el.disabled = !!v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat()) if (kid != null && kid !== false) el.append(kid.nodeType ? kid : document.createTextNode(kid));
  return el;
}
const S = (tag, props, ...kids) => h(tag, { ns: true, ...props }, ...kids);
// Texte fait de plusieurs morceaux (« Entrée · Mode », « 0.5 images ») : un nœud de texte par morceau, pour que chacun
// soit traduit seul. Réunis en une seule chaîne, ils restaient en français au milieu d'une interface dans une autre langue.
const partsOf = new WeakMap();
function setParts(el, ...parts) {
  const list = parts.flat().filter((p) => p != null && p !== '').map(String), key = list.join('\u0001');
  if (partsOf.get(el) === key && el.childNodes.length === list.length) return;
  partsOf.set(el, key); el.textContent = ''; el.append(...list);   // replaceChildren : Chrome 86 et plus
}

const ICONS = {
  home: '<path d="M3 11l9-8 9 8"/><path d="M5 10v10h5v-6h4v6h5V10"/>',
  speaker: '<rect x="6" y="2" width="12" height="20" rx="3"/><circle cx="12" cy="14.5" r="3.5"/><circle cx="12" cy="7" r="1"/>',
  sliders: '<path d="M4 6h10M18 6h2M4 12h4M12 12h8M4 18h12M20 18h0"/><circle cx="16" cy="6" r="2"/><circle cx="10" cy="12" r="2"/><circle cx="18" cy="18" r="2"/>',
  tv: '<rect x="3" y="5" width="18" height="12" rx="2"/><path d="M8 21h8M12 17v4"/>',
  zone: '<path d="M4 10v4M8 7v10M12 4v16M16 7v10M20 10v4"/>',
  radio: '<rect x="3" y="8" width="18" height="12" rx="2"/><path d="M7 8l10-5"/><circle cx="16" cy="14" r="2.5"/><path d="M6 12h4M6 16h4"/>',
  star: '<path d="M12 3l2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.9 1-6.1L3.2 9.5l6.1-.9z"/>',
  terminal: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M7 9l3 3-3 3M13 15h4"/>',
  settings: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.9l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.9-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.9.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.9 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.9l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.9.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.9-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.9V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/>',
  power: '<path d="M12 3v9"/><path d="M6.4 6.6a8 8 0 1 0 11.2 0"/>',
  mute: '<path d="M4 9v6h4l5 4V5L8 9z"/><path d="M17 9l4 6M21 9l-4 6"/>',
  vol: '<path d="M4 9v6h4l5 4V5L8 9z"/><path d="M16.5 8.5a5 5 0 0 1 0 7M19 6a8.5 8.5 0 0 1 0 12"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>',
  moon: '<path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z"/>',
  disc: '<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="2.5"/><path d="M12 3a9 9 0 0 1 6 2.3"/>',
  usb: '<path d="M12 3v14"/><circle cx="12" cy="19" r="2"/><path d="M12 8l-4 3v3M12 11l4-2v3"/><rect x="6.5" y="13.5" width="3" height="3"/><circle cx="16" cy="7.5" r="1.5"/>',
  plug: '<path d="M9 3v5M15 3v5M6 8h12v3a6 6 0 0 1-12 0z"/><path d="M12 17v4"/>',
  tool: '<path d="M14.7 6.3a4 4 0 0 0-5.4 5.4L3 18v3h3l6.3-6.3a4 4 0 0 0 5.4-5.4l-2.6 2.6-2.4-.6-.6-2.4z"/>',
  dpad: '<circle cx="12" cy="12" r="9"/><path d="M12 6.5v2.5M12 15v2.5M6.5 12H9M15 12h2.5"/><circle cx="12" cy="12" r="1.2"/>',
  help: '<circle cx="12" cy="12" r="9"/><path d="M9.5 9.2a2.6 2.6 0 1 1 3.6 2.4c-.8.4-1.1.9-1.1 1.7M12 17h.01"/>',
  more: '<circle cx="5" cy="12" r="1.6"/><circle cx="12" cy="12" r="1.6"/><circle cx="19" cy="12" r="1.6"/>',
  keyboard: '<rect x="2" y="6" width="20" height="12" rx="2"/><path d="M6 10h.01M10 10h.01M14 10h.01M18 10h.01M7 14h10"/>',
  play: '<path d="M7 4l13 8-13 8z"/>',
  pause: '<rect x="6" y="5" width="4" height="14" rx="1"/><rect x="14" y="5" width="4" height="14" rx="1"/>', stop: '<rect x="6" y="6" width="12" height="12" rx="2"/>',
  prev: '<path d="M19 5v14l-10-7z"/><path d="M6 5v14"/>', next: '<path d="M5 5v14l10-7z"/><path d="M18 5v14"/>',
  rew: '<path d="M11 6v12l-8-6z"/><path d="M21 6v12l-8-6z"/>', ff: '<path d="M13 6v12l8-6z"/><path d="M3 6v12l8-6z"/>',
  repeat: '<path d="M17 2l4 4-4 4"/><path d="M3 11V9a3 3 0 0 1 3-3h15"/><path d="M7 22l-4-4 4-4"/><path d="M21 13v2a3 3 0 0 1-3 3H3"/>',
  shuffle: '<path d="M16 3h5v5"/><path d="M4 20L21 3"/><path d="M21 16v5h-5"/><path d="M15 15l6 6"/><path d="M4 4l5 5"/>',
  alert: '<path d="M10.3 3.9L1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z"/><path d="M12 9v4M12 17h.01"/>',
  heart: '<path d="M20.8 4.6a5.5 5.5 0 0 0-7.8 0L12 5.7l-1-1.1a5.5 5.5 0 0 0-7.8 7.8l1 1.1L12 21l7.8-7.5 1-1.1a5.5 5.5 0 0 0 0-7.8z"/>',
  mail: '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="M3 7l9 6 9-6"/>',
  check: '<path d="M4 12.5l5 5L20 6.5"/>', clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3.5 2"/>',
  plus: '<path d="M12 5v14M5 12h14"/>', trash: '<path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/>',
};
const icon = (n) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${ICONS[n] || ''}</svg>`;

const App = {
  state: null, status: 'disconnected', host: null, current: 'home', views: {}, order: [],
  meta: { inputs: {}, modes: {}, params: {}, channels: [], channelNames: {}, eqBands: [], maxVolume: 161, presets: [] },
  learned: store.get('learnedModes', {}), pendingLearn: null, handlers: {},

  on(ev, fn) { (this.handlers[ev] = this.handlers[ev] || []).push(fn); },
  emit(ev, data) { for (const fn of this.handlers[ev] || []) fn(data); },

  // Niveaux des enceintes connus ? Sinon : lecture demandée tout de suite, et l'utilisateur le sait (rien n'est écrit)
  levelsReady() {
    if (this.state?.levels) return true;
    this.toast('Les niveaux des enceintes sont encore en cours de lecture : réessaie dans un instant', true);
    this.api('/api/levels/read').catch(() => {});
    return false;
  },

  toast(msg, err = false) {
    // Fenêtre ouverte : le message y est placé, sinon il reste sous son voile, assombri et flou. L'élément est gardé :
    // une fenêtre qui se vide l'emporte hors de la page.
    const t = this._toast || (this._toast = $('#toast'));
    const host = document.querySelector('dialog[open]') || document.body;
    if (t.parentNode !== host) {
      host.append(t);
      // La fenêtre se ferme pendant que le message est affiché : il retourne dans la page au lieu de disparaître avec elle
      if (host !== document.body) host.addEventListener?.('close', () => { if (t.parentNode === host) document.body.append(t); }, { once: true });
    }
    t.textContent = msg; t.className = 'show' + (err ? ' err' : '');
    clearTimeout(this._tt); this._tt = setTimeout(() => (t.className = ''), err ? 4500 : 2200);
  },
  // Erreurs venant de l'ampli ou du réseau : gardées dans le journal (icône ⚠ de l'en-tête).
  // Les mineures (réglage refusé…) restent silencieuses ; les graves s'affichent aussi tout de suite.
  journal: Diag.createJournal({ load: () => store.get('journal', []), save: (l) => store.set('journal', l) }),
  problem(e) {
    this.journal.add(e);
    if (e.sev === 'major') this.toast(e.title, true);
    this.emit('problem', e);
  },

  async api(path, body, method = 'POST') {
    if (path === '/api/eq') this.emit('touched', { code: 'eq' });
    try {
      const r = await fetch(path, { method, headers: { 'Content-Type': 'application/json' }, body: method === 'GET' ? undefined : JSON.stringify(body || {}) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw Object.assign(new Error(j.error || r.statusText), { data: j, status: r.status });
      return j;
    } catch (e) {
      // Pas de connexion avec l'ampli : l'écran de connexion le dit déjà ; un message bref, pas une alerte par appui
      if (e.data?.offline) this.toast(e.message, true); else this.problem({ sev: 'major', title: e.message, raw: e.data?.diag ? `${path} · ${Diag.diagText(e.data.diag)}` : path });
      throw e;
    }
  },
  cmd(name, arg) { return this.api('/api/cmd', { name, arg }).catch(() => {}); },
  set(code, value, confirm = false) { return this.api('/api/set', { code, value: String(value), confirm }).catch(() => {}); },
  send(cmd) { return this.api('/api/send', { cmd }).catch(() => {}); },

  // La radio ne se pilote que sur l'entrée TUNER (ailleurs l'ampli refuse : « TFI → E02 », relevé sur un VSX-924).
  // Ampli à commandes réduites ou entrée inconnue : on ne sait pas, rien n'est retiré.
  onTuner(s = this.state) { return !s || !!s.limited || s.input == null || s.input === '02'; },

  // --- capacités : ce que l'ampli a réellement répondu pendant la lecture initiale
  caps(s = this.state) {
    if (!s) return {};
    const has = (g) => Object.entries(this.meta.params).some(([c, d]) => d.group === g && s.params[c] !== undefined);
    return {
      zone2: s.z2.power !== null, zone3: s.z3.power !== null, hdzone: s.hdz?.power != null, zone2Tone: s.z2.tone !== null, tuner: s.tuner.freq !== null,
      levels: !!s.levels, eq: !!s.eq, video: Object.keys(s.video).length > 0, tone: s.tone !== null,
      installation: has('installation') || has('hdmi') || has('gestion') || Object.keys(s.speakerSetup || {}).length > 0,
      speakers: !!s.levels || !!s.audio,
      // Ampli à commandes réduites (VSX-828…) : il ne dit que marche, volume, sourdine, entrée et zone 2
      limited: !!s.limited,
    };
  },
  // Entrées masquées par l'utilisateur (n'affecte pas l'ampli)
  hiddenInputs() { return store.get('hiddenInputs', []) || []; },

  // --- noms
  inputIds() {
    const names = this.state?.names || {};
    const hidden = new Set(this.hiddenInputs());
    // Entrées que cet ampli a refusées comme inconnues (« 00FN → E03 ») : retenues pour ce modèle
    for (const n of this.unsupported('FN')) hidden.add(String(n).padStart(2, '0'));
    const ids = Object.keys(names).filter((k) => names[k] && !hidden.has(k));
    if (ids.length) return ids.sort();
    // Ampli qui ne donne pas les noms (commandes réduites) : les entrées qu'il annonce, sinon toutes celles connues
    const present = this.state?.inputsPresent || [];
    return (present.length ? present.filter((k) => !hidden.has(k)) : Object.keys(this.meta.inputs)).sort();
  },
  inputName(id) { return this.state?.names?.[id] || this.meta.inputs[id] || (id ? `Entrée ${id}` : '—'); },
  modeName(id) { return this.modelModes().names?.[id] || this.meta.modes[id] || this.learned[id] || (id ? `Mode ${id}` : '—'); },
  // Règles de modes propres au modèle connecté (noms différents, liste restreinte ou modes absents).
  modelModes() {
    const m = this.state?.model || '';
    return (m && (this.meta.modeRules?.models || []).find((r) => new RegExp(r.re).test(m))) || {};
  },
  // Modes proposés : sans ceux que le modèle n'a pas (le mode en cours reste toujours visible).
  modeIds(s = this.state) {
    // Ampli eISCP : ses propres codes (5000+) ; ampli classique : sans ceux-là
    const eiscp = s?.protocol === 'eiscp', R = this.meta.modeRules || {};
    const r = this.modelModes(), ids = new Set(eiscp ? R.eiscp || [] : r.only || Object.keys(this.meta.modes).filter((id) => +id < 5000));
    for (const id of r.off || []) ids.delete(id);
    // Modes que cet ampli a refusés (« 0037SR → E06 ») : retenus pour ce modèle
    for (const n of this.unsupported('SR')) ids.delete(String(n).padStart(4, '0'));
    if (s?.mode) ids.add(s.mode);
    return [...ids].sort();
  },
  // Mode réservé aux sources stéréo alors que la source est multicanal (ou l'inverse) : false. null si inconnu.
  modeFitsSignal(id, s = this.state) {
    const inp = s?.audio?.input;
    if (!inp || !inp.some(Boolean)) return null;
    const multi = inp[0] && inp[1] && inp[2];   // avant G, centre, avant D présents
    const R = this.meta.modeRules || {};
    if (multi && R.twoCh?.includes(id)) return false;
    if (!multi && R.multi?.includes(id)) return false;
    return true;
  },
  noteModeChange(id) { this.pendingLearn = { id, until: Date.now() + 3500 }; },
  volScale() { return { max: 185, zero: 161, step: 0.5, ...(this.meta.volumeScale || {}) }; },
  volDb(v) { if (v == null) return null; const sc = this.volScale(); return (v - sc.zero) * sc.step; },
  volText(v) { const d = this.volDb(v); return d == null ? '—' : `${d > 0 ? '+' : ''}${d.toFixed(1)} dB`; },

  // Marche / arrêt. Veille réseau coupée : une fois éteint, l'ampli ne répond plus à l'appli (il faut aller le rallumer),
  // donc on demande avant ; le bouton est petit et voisin de la sourdine.
  async togglePower() {
    if (!this.state?.power) return this.cmd('powerOn');
    if (this.state.params?.STJ === 0 && !(await confirmDialog('Éteindre le récepteur ?', "Sa veille réseau est désactivée : une fois éteint, il ne répondra plus à l'appli et il faudra le rallumer à la main."))) return undefined;
    return this.cmd('powerOff');
  },

  // --- vues
  register(id, view) { this.views[id] = view; this.order.push(id); },
  show(id) {
    if (!this.views[id]) return;
    this.current = id; store.set('view', id);
    for (const [k, v] of Object.entries(this.views)) v.el.classList.toggle('active', k === id);
    $$('.navbtn').forEach((b) => b.classList.toggle('active', b.dataset.view === id));
    this.emit('view', id);
    this.views[id].onShow?.();
    Sections.adopt(this.views[id].el);
    this.render();
    window.scrollTo({ top: 0 });
  },
  render() {
    if (this._raf) return;
    this._raf = true;
    // requestAnimationFrame est suspendu dans un onglet masqué : la minuterie sert de repli.
    const run = () => {
      if (!this._raf) return;
      this._raf = false;
      this.renderTop();
      const v = this.views[this.current];
      if (v && this.state) v.update?.(this.state);
      this.emit('render', this.state);
    };
    requestAnimationFrame(run); setTimeout(run, 120);
  },
  renderTop() {
    const s = this.state, on = this.status === 'connected';
    $('#dot').className = 'dot ' + (on ? 'on' : this.status === 'connecting' ? 'wait' : '');
    $('#deviceName').textContent = s?.friendlyName || (s?.model ? `Pioneer ${s.model}` : 'Pioneer');
    setParts($('#deviceSub'), !on ? [this.status === 'connecting' ? 'Connexion…' : 'Non connecté']
      : s?.power === false ? ['En veille'] : [this.inputName(s?.input), ' · ', this.modeName(s?.mode)]);
    if (on && this.host) $('#deviceSub').title = `${this.host}${s?.firmware ? ' · v' + s.firmware : ''}`;
    for (const [id, v] of Object.entries(this.views)) if (v.available) { const ok = !s || v.available(s); $$(`.navbtn[data-view=${id}]`).forEach((b) => { b.hidden = !ok; }); }
    // L'écran affiché n'existe plus pour ce récepteur (profil de démo changé, ampli à commandes réduites) : accueil
    const cur = this.views[this.current];
    if (s && cur?.available && !cur.available(s) && this.views.home && this.current !== 'home') this.show('home');
    const p = $('#topPower'), m = $('#topMute');
    p.classList.toggle('on', !!s?.power); m.classList.toggle('on', !!s?.mute); m.setAttribute('aria-pressed', String(!!s?.mute));
    p.disabled = m.disabled = !on;
    $('#navHost').textContent = this.host ? `${this.host}` : '';
  },
};

// Applique un nouvel état + apprentissage des noms de modes d'écoute (l'afficheur montre le nom après un changement).
function onState(s) {
  const prev = App.state;
  App.state = s;
  const pl = App.pendingLearn;
  if (pl && Date.now() < pl.until && s.display && prev && s.display !== prev.display && s.mode === pl.id && /[A-Za-z]{3}/.test(s.display) && !/NOT AVAILABLE|VOL|MUTE/i.test(s.display)) {
    App.learned[pl.id] = s.display; store.set('learnedModes', App.learned); App.pendingLearn = null;
  }
  if (prev && s.display !== prev.display && /NOT AVAILABLE/i.test(s.display) && Date.now() - (App.lastWrite || 0) < 2500) {
    // Mode qui vient d'être demandé et pas obtenu : il n'est plus conseillé avec cette source (voir soundnow.js)
    if (App.modeAsked && Date.now() - App.modeAsked.at < 2500 && s.mode !== App.modeAsked.id) App.noteModeRefused?.(App.modeAsked.id);
    App.problem({ title: "Réglage indisponible dans le mode d'écoute ou la source actuels", advice: "Change de mode d'écoute ou de source, puis réessaie.", raw: s.display });
  }
  App.render();
}

// Tonalité (graves, aigus compris) et égaliseur refusés par l'ampli : tant que la source, le signal et le mode d'écoute
// sont les mêmes, les curseurs n'envoient plus rien (59 égaliseurs refusés à la suite sur un SC-LX87, 105 « tonalité » sur
// un VSX-1028). Réessayé après HELD_MS : la cause peut être un état que l'ampli ne dit pas.
const HELD_MS = 30000;
const soundKind = (cmd) => (/^\d+(TO|BA|TR)$/.test(cmd) ? 'tone' : /^\d+ATB$/.test(cmd) ? 'eq' : null);
App.soundRefused = {};
App.on('accepted', (r) => { const kind = soundKind(r.cmd); if (kind) delete App.soundRefused[kind]; });
App.signalKey = () => `${App.state?.input}|${App.state?.audio?.signal ?? '--'}`;
App.soundKey = () => `${App.state?.model}|${App.signalKey()}|${App.state?.mode}`;
App.soundHeld = (kind) => { const x = App.soundRefused[kind]; return !!x && x.key === App.soundKey() && Date.now() - x.at < HELD_MS; };
// Même message au plus une fois toutes les 8 s
App.toastOnce = (id, text) => { const seen = (App.toastSeen = App.toastSeen || {}); if (Date.now() - (seen[id] || 0) > 8000) { seen[id] = Date.now(); App.toast(text, true); } };
// Avant un envoi : true si le réglage vient d'être refusé (rappelé à l'écran)
App.soundBlocked = (kind) => {
  if (!App.soundHeld(kind)) return false;
  App.toastOnce(kind, `« ${kind === 'eq' ? 'Égaliseur' : 'Tonalité'} » indisponible pour l'instant`);
  return true;
};

function connectSSE() {
  const es = new EventSource('/events');
  es.addEventListener('init', (e) => {
    const d = JSON.parse(e.data);
    Object.assign(App.meta, { inputs: d.inputs, modes: d.modes, modeRules: d.modeRules, mediaSources: d.mediaSources || {}, params: d.params, channels: d.channels, inputChannels: d.inputChannels, channelNames: d.channelNames, eqBands: d.eqBands, eqRange: d.eqRange, maxVolume: d.maxVolume, zoneMaxVolume: d.zoneMaxVolume ?? 81, volumeScale: d.volumeScale, zoneScale: d.zoneScale, commandDelay: d.commandDelay, presets: d.presets, videoHelp: d.videoHelp, glossary: d.glossary, queries: d.queries || [], fullQueries: d.fullQueries || [] });
    App.status = d.status; App.host = d.host; App.port = d.port; App.demo = !!d.demo; App.demoProfile = d.demoProfile; App.demoProfiles = d.demoProfiles || App.demoProfiles; App.state = d.state; App.reading = !!d.reading;
    App.emit('meta'); App.emit('status', d); App.render();
  });
  es.addEventListener('state', (e) => onState(JSON.parse(e.data)));
  // App.reading : le moteur lit encore l'ampli (zones pas toutes annoncées). Vrai dès que la liaison s'établit, jusqu'au
  // « sync » qui dit qu'il ne reste rien à demander ; les touches de volume du téléphone en tiennent compte.
  es.addEventListener('status', (e) => { const d = JSON.parse(e.data); App.reading = d.status === 'connected' && (App.status !== 'connected' || !!App.reading); App.status = d.status; App.host = d.host; App.port = d.port; App.demo = !!d.demo; App.demoProfile = d.demoProfile; App.emit('status', d); App.render(); });
  es.addEventListener('progress', (e) => App.emit('progress', JSON.parse(e.data)));
  es.addEventListener('discovering', (e) => App.emit('discovering', JSON.parse(e.data)));
  es.addEventListener('sync', (e) => { const p = JSON.parse(e.data); App.reading = !!p.total && p.remaining > 0; App.emit('sync', p); });
  es.addEventListener('presets', (e) => { App.meta.presets = JSON.parse(e.data); App.emit('presets'); App.render(); });
  es.addEventListener('config', (e) => { Object.assign(App.meta, JSON.parse(e.data)); App.emit('config'); App.render(); });
  es.addEventListener('log', (e) => App.emit('log', JSON.parse(e.data)));
  // Ampli retrouvé par sa MAC à une nouvelle adresse IP : l'appli s'y est reconnectée seule
  es.addEventListener('relocated', (e) => { const d = JSON.parse(e.data); App.emit('relocated', d); App.toast(`Récepteur retrouvé à une nouvelle adresse : ${d.to}`); });
  // Réglage refusé plus tôt et cette fois accepté : noté avec l'état de l'ampli, à côté du refus (voir diag.js)
  es.addEventListener('accepted', (e) => App.emit('accepted', JSON.parse(e.data)));
  es.addEventListener('rejected', (e) => {
    const r = JSON.parse(e.data);
    // Gardé avec l'état de l'ampli à ce moment, pour le rapport (voir diag.js)
    App.emit('rejected', r);
    // Lecture de l'ampli en cours : l'erreur peut répondre à une de ses questions, pas à cette commande (VSX-1122 :
    // « PO » → E04 alors qu'il s'allume ; VSX-80 : « SW_55CLV » → E06 juste avant son écho). Rien n'est masqué ni noté au
    // journal ; le rapport garde le refus. « Pas maintenant » (E02) a déjà été redemandé : il reste dit.
    if (!r.sure && App.reading && !App.detectingModes && /^E0[346]$/.test(r.code)) return;
    // Mode d'écoute que ce modèle n'a pas (« 0037SR → E06 », « 0012SR → E03 » sur un SC-LX88) : retenu pour ce modèle, il
    // disparaît de la liste. E03 seulement si le refus répond sûrement à cette commande.
    const mode = /^(\d{4})SR$/.exec(r.cmd)?.[1];
    // Ampli en veille : il refuse tout ou presque, son refus ne dit rien de ce que le modèle sait faire.
    const awake = App.state?.power !== false;
    const absent = mode && awake && (r.code === 'E06' || (r.code === 'E03' && r.sure)) && App.state?.model;
    if (absent) App.markUnsupported('SR', +mode);
    // « Détecter les disponibles » essaie tous les modes : ses refus sont attendus, ni message ni ligne au journal
    if (mode && App.detectingModes) return;
    if (absent) {
      const name = App.modeName(mode);
      App.problem({ title: `Le mode « ${name} » n'existe pas sur ce modèle`, advice: 'Il est désormais masqué pour ce modèle.', raw: `${r.cmd} → ${r.code}` });
      App.toast(`Le mode « ${name} » n'existe pas sur ce modèle`);
      App.render();
      return;
    }
    // Entrée nommée par l'ampli mais absente (VSX-1123 : PHONO « 00FN » → E03, CD-R/TAPE « 03FN » → E06) : retenue pour ce
    // modèle, elle disparaît de la liste. Seulement si le refus répond sûrement à cette commande.
    const input = /^(\d{2})FN$/.exec(r.cmd)?.[1];
    if (input && awake && (r.code === 'E03' || r.code === 'E06') && r.sure && App.state?.model) {
      // Service réseau nommé par l'ampli mais refusé (Qobuz « 62FN » → E03 sur VSX-830 et SC-LX59) : il existe, il ne
      // s'ouvre pas d'ici ; le titre ne prétend pas le contraire
      const title = App.meta.mediaSources?.[+input] === 'NW'
        ? `Le récepteur refuse l'entrée « ${App.inputName(input)} »`
        : `L'entrée « ${App.inputName(input)} » n'existe pas sur ce modèle`;
      App.markUnsupported('FN', +input);
      App.problem({ title, advice: 'Elle est désormais masquée pour ce modèle.', raw: `${r.cmd} → ${r.code}` });
      App.toast(title);
      App.render();
      return;
    }
    // Source refusée par une zone (VSX-1123 : la HDZone refuse « 33ZEA », « 44ZEA », « 53ZEA » → E06) : retirée de la
    // liste de cette zone pour ce modèle (voir zoneInputs)
    const zin = /^(\d{2})(ZS|ZT|ZEA)$/.exec(r.cmd);
    if (zin && (r.code === 'E03' || r.code === 'E06') && r.sure && App.state?.model) {
      const zone = { ZS: 'Zone 2', ZT: 'Zone 3', ZEA: 'HDZone' }[zin[2]];
      const title = `« ${App.inputName(zin[1])} » n'est pas disponible pour ${zone}`;
      App.markUnsupported(zin[2], +zin[1]);
      App.problem({ title, advice: 'Elle est désormais masquée pour cette zone.', raw: `${r.cmd} → ${r.code}` });
      App.toast(title);
      App.render();
      return;
    }
    // Spotify refusé : l'entrée ne s'ouvre que depuis l'appli Spotify, qui allume le récepteur et passe sur Spotify seule
    if (r.cmd === '53FN' && r.code === 'E02') {
      const title = "Spotify se lance depuis l'appli Spotify";
      App.problem({ title, advice: "Ouvre Spotify sur ton téléphone, lance un morceau et choisis le récepteur dans la liste des appareils (Spotify Connect) : il passe seul sur cette entrée.", raw: `${r.cmd} → ${r.code}` });
      App.toast(title, true);
      return;
    }
    // Menu de réglage du récepteur ouvert sur son afficheur (relevé sur un SC-LX87 resté dans Input Setup) : il refuse les
    // réglages du son tant qu'il reste affiché. Le curseur revenait à la valeur de l'ampli sans un mot (refus au journal
    // seulement) : dit à l'écran, une fois par geste, avec la façon d'en sortir.
    if (r.code === 'E02' && r.menu) {
      const title = 'Le menu de réglage du récepteur est ouvert';
      App.problem({ title, advice: "Tant que ce menu est affiché, le récepteur refuse les réglages du son. Ferme-le avec la touche HOME MENU ou RETURN de sa télécommande, ou avec « ⌂ Menu principal » dans l'onglet Télécommande, puis recommence.", raw: `${r.cmd} → ${r.code}` });
      if (Date.now() - (App.menuToastAt || 0) > 8000) { App.menuToastAt = Date.now(); App.toast(title, true); }
      return;
    }
    // Tonalité de la zone 2 refusée pour l'instant : dit sous le réglage (carte de la zone), pas au journal
    if (Zones.toneRefused(r)) { App.z2ToneRefused = Zones.toneSnapshot(App.state); App.render(); return; }
    const code2 =/^\d+([A-Z]+)$/.exec(r.cmd)?.[1], def = App.meta.params?.[code2];
    if (def) (App.rejected = App.rejected || {})[code2] = Date.now();
    // Mode de fonctionnement Basic (« SSA2 », relevé sur un VSX-923, qui affiche alors « Basic Mode Now ») : l'ampli refuse
    // les réglages du son. Le journal dit comment en sortir, plutôt que « indisponible pour l'instant ».
    if (r.code === 'E02' && (App.state?.params?.SSA === 2 || /BASIC MODE/i.test(App.state?.display || ''))) {
      App.problem({ title: 'Le récepteur est en mode de fonctionnement Basic', advice: "Dans ce mode, il refuse la plupart des réglages du son. Choisis « Expert » dans Installation › Gestion de l'ampli › Mode de fonctionnement, ou dans le menu du récepteur.", raw: `${r.cmd} → ${r.code}` });
      return;
    }
    // Volume de zone resté sans réponse après les relances (voir _expectReply)
    const zone = r.code === 'silent' && Zones.ofVolume(r.cmd);
    if (zone) {
      const title = `Le volume de « ${zone} » ne répond pas`;
      App.problem({ title, advice: "Le récepteur n'a pas réagi après trois essais. Envoie un rapport pour que l'appli s'adapte.", raw: r.cmd, merge: true });
      App.toastOnce('zoneVolume', title);
      return;
    }
    // Mode que la source en cours n'accepte pas : « Détecter les disponibles » les essaie tous et masque les refusés
    if (mode && r.code === 'E02') {
      App.noteModeRefused?.(mode);
      if (App.canDetectModes?.()) {
        const title = `Le mode « ${App.modeName(mode)} » n'est pas disponible pour l'instant`;
        App.modeRefused = App.signalKey();
        App.problem({ title, advice: "La source ou le signal en cours ne l'accepte pas. Dans l'onglet Son, « Détecter les disponibles » essaie chaque mode et masque ceux qui sont refusés.", raw: `${r.cmd} → ${r.code}` });
        App.toast(title, true);
        App.render();
        return;
      }
    }
    // Tonalité ou égaliseur refusés : une ligne et un message pour tout le geste, et plus rien ne part (voir soundHeld)
    const kind = r.code === 'E02' && soundKind(r.cmd);
    if (kind) {
      const entry = Diag.rejectedEntry(r, Diag.rejectedWhat(r, App.meta).label);
      App.problem({ ...entry, merge: true });
      App.soundRefused[kind] = { key: App.soundKey(), at: Date.now() };
      App.toastOnce(kind, entry.title);
      App.emit('soundRefused', kind);
      App.render();
      return;
    }
    // Configuration des enceintes que ce modèle n'a pas (« 07SSF » → E06 sur un VSX-921) : retirée de sa liste
    if (code2 === 'SSF' && r.code === 'E06' && r.sure && awake) App.markUnsupported('SSF', parseInt(r.cmd, 10));
    // Résolution vidéo (« 09VTC » → E06) et touche « Sortie HDMI » (« HPA » → E04) absentes du VSX-922 : même règle
    if (code2 === 'VTC' && r.code === 'E06' && r.sure && awake) App.markUnsupported('VTC', parseInt(r.cmd, 10));
    if (r.cmd === 'HPA' && r.code === 'E04' && r.sure && awake) App.markUnsupported('key', 'HPA');
    if (code2 === 'ATH' && r.code === 'E02') App.markUnsupported('ATH', parseInt(r.cmd, 10));
    const what = Diag.rejectedWhat(r, App.meta);
    if (!what.skip) App.problem(Diag.rejectedEntry(r, what.label));
    App.render();   // le choix refusé ne reste pas affiché dans sa liste
  });
  es.onerror = () => { App.status = 'disconnected'; App.emit('status', { status: 'disconnected', error: 'serveur local injoignable' }); App.render(); };
}

// Envoi retenu puis ampli changé (autre adresse, démo) : abandonné, il réglait le nouvel ampli avec la valeur de l'ancien
function throttle(fn, ms) {
  let last = 0, timer = null, pending, from;
  const link = () => `${App.host}|${!!App.demo}|${App.demoProfile}`;
  return (...args) => {
    pending = args; from = link();
    const run = () => { timer = null; if (link() !== from) return; last = Date.now(); fn(...pending); };
    const wait = ms - (Date.now() - last);
    if (wait <= 0) run(); else if (!timer) timer = setTimeout(run, wait);
  };
}
function debounce(fn, ms) { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; }
// Curseur de réglage enregistré après un court délai : la valeur envoyée est celle du dernier geste (pas celle du curseur
// au moment de l'envoi, qu'un rafraîchissement d'état a pu remettre à l'ancienne : la limite de volume « enregistrée »
// était alors l'ancienne), et « busy » dit de ne pas replacer le curseur tant que l'enregistrement n'est pas fait.
function pendingSave(save, ms = 400) {
  let t = null, busy = false;
  return {
    get busy() { return busy; },
    push(v) { busy = true; clearTimeout(t); t = setTimeout(() => Promise.resolve().then(() => save(v)).catch(() => {}).then(() => { busy = false; }), ms); },
  };
}
// Zone graphique (molette de volume, plan de la salle, courbes) : elle ne retient le doigt que s'il part d'une commande ;
// ailleurs le geste fait défiler la page, au lieu de ne rien faire sur toute la surface du dessin.
// hit(point, événement) dit si l'appui tombe sur une commande.
function grabOnly(el, hit) {
  el.style.touchAction = 'pan-y';
  el.addEventListener('touchstart', (e) => { const p = e.touches?.[0]; if (p && e.touches.length === 1 && hit(p, e)) e.preventDefault(); }, { passive: false });
}
// Curseur sensible (volume d'une zone, limite de sécurité) : il ne bouge que si on saisit son bouton. Un simple appui
// ailleurs sur la piste le ferait sauter d'un coup à cet endroit, jusqu'au maximum ; le clavier reste libre.
// Renvoie une fonction à appeler dans « input » : true si le geste est parti hors du bouton (valeur remise, rien à envoyer).
function grabThumb(input) {
  let before = null, off = false, downX = 0, moved = false, moves = 0, held = 0, owner;
  input.addEventListener('pointerdown', (e) => {
    if (before !== null && e.isPrimary === false) return;   // second doigt pendant un geste : la garde du premier reste
    const r = input.getBoundingClientRect(), min = +input.min || 0, max = +input.max || 100;
    const frac = max > min ? (+input.value - min) / (max - min) : 0;
    owner = e.pointerId; before = input.value; downX = e.clientX; moved = false; moves = 0; held = 0;
    off = Math.abs(e.clientX - (r.left + 10 + frac * (r.width - 20))) > 28;   // bouton de 20 px
  });
  // Doigt posé près du bouton sans glisser : le navigateur amène quand même le bouton sous le doigt (relevé dans Chrome :
  // « input » dès l'appui, 1,5 dB sur un niveau d'enceinte pour 15 px d'écart). Rien n'est pris tant que le doigt n'a
  // pas glissé de quelques pixels (un doigt qui tremble sur place change plusieurs fois la valeur d'un curseur à pas
  // fins). Navigateur qui ne signalerait aucun mouvement : le troisième changement du même geste passe, le curseur ne
  // reste jamais bloqué.
  input.addEventListener('pointermove', (e) => { if (before === null || e.pointerId !== owner) return; moves++; if (Math.abs(e.clientX - downX) > 6) moved = true; });
  const end = (e) => { if (e && e.pointerId !== owner) return; off = false; before = null; };
  input.addEventListener('pointerup', end); input.addEventListener('pointercancel', end);
  return () => {
    if (before === null) return false;   // clavier : aucun appui en cours
    if (!off && (moved || (!moves && ++held >= 3))) return false;
    input.value = before; return true;
  };
}
// Un appui = une commande ; maintenu, la commande se répète (volume, flèches de la télécommande).
// Un lecteur d'écran (TalkBack) n'envoie qu'un « clic », sans doigt posé : il vaut un appui. Le clic qui suit un vrai
// appui, au doigt ou au clavier, est ignoré : la commande partirait deux fois.
// Une seule répétition à la fois : un second doigt posé sur le bouton reprend celle du premier (deux minuteries, dont
// une que plus rien n'arrêtait, montaient le volume doigts levés). Et elle ne tourne jamais sans doigt dessus : elle
// s'arrête d'elle-même si le bouton n'est plus affiché, si l'appli passe en arrière-plan ou si la fenêtre perd le focus,
// cas où le relâchement n'arrive pas toujours jusqu'au bouton. L'arrêt est définitif : l'appli revenue au premier plan
// avant la répétition suivante ne la reprend pas. Au doigt, le navigateur garde le bouton « tenu » quand le doigt glisse
// à côté (aucun « pointerleave ») : le doigt sorti du bouton arrête donc lui aussi la répétition.
const heldRepeats = new Set();   // arrêts des répétitions en cours
const haltRepeats = () => { for (const f of [...heldRepeats]) f(); };
window.addEventListener('blur', haltRepeats);
document.addEventListener('visibilitychange', () => { if (document.hidden) haltRepeats(); });
function holdRepeat(btn, name) {
  let t1, t2, handled = 0;
  const mark = () => { handled = Date.now(); };
  const halt = () => { clearTimeout(t1); clearInterval(t2); heldRepeats.delete(halt); };
  const outside = (e) => { const r = btn.getBoundingClientRect(); return e.clientX < r.left || e.clientX > r.left + r.width || e.clientY < r.top || e.clientY > r.top + r.height; };
  const stop = () => { halt(); mark(); };
  const isKey = (e) => e.key === 'Enter' || e.key === ' ';
  const again = () => { if (document.hidden || !btn.getClientRects().length) halt(); else App.cmd(name); };
  btn.addEventListener('pointerdown', (e) => { if (e.button) return; stop(); App.cmd(name); heldRepeats.add(halt); t1 = setTimeout(() => { t2 = setInterval(again, 160); }, 450); });
  for (const ev of ['pointerup', 'pointerleave', 'pointercancel']) btn.addEventListener(ev, stop);
  btn.addEventListener('pointermove', (e) => { if (heldRepeats.has(halt) && outside(e)) stop(); });
  btn.addEventListener('keydown', (e) => { if (isKey(e)) { e.preventDefault(); mark(); App.cmd(name); } });
  btn.addEventListener('keyup', (e) => { if (isKey(e)) mark(); });
  btn.addEventListener('click', () => { if (Date.now() - handled > 400) App.cmd(name); });
  return btn;
}
// Copie un texte et le confirme par un message : sans lui, rien ne dit que le bouton a fait quelque chose. Le
// presse-papiers moderne n'existe pas sur une adresse http du réseau local, et peut être refusé : repli sur
// l'ancienne méthode (zone de texte sélectionnée puis « copier »).
async function copyText(text, okMsg) {
  let ok = false;
  try { if (navigator.clipboard?.writeText) { await navigator.clipboard.writeText(text); ok = true; } } catch { ok = false; }
  if (!ok) try {
    const ta = document.createElement('textarea');
    ta.value = text; ta.setAttribute('readonly', ''); ta.style.position = 'fixed'; ta.style.opacity = '0';
    (document.querySelector('dialog[open]') || document.body).append(ta);
    ta.select(); ok = !!document.execCommand?.('copy'); ta.remove();
  } catch { ok = false; }
  if (ok) App.toast(okMsg); else App.toast('Copie impossible : sélectionne le texte et copie-le à la main', true);
  return ok;
}
// Bouton « i » qui déplie une explication sous le libellé d'un réglage.
function InfoToggle(text) {
  const box = h('div', { class: 'info-box', text, hidden: true });
  const btn = h('button', { class: 'info-btn', type: 'button', 'aria-label': 'Aide', title: 'Aide', text: 'i', onclick: (e) => { e.stopPropagation(); box.hidden = !box.hidden; btn.classList.toggle('on', !box.hidden); } });
  return { btn, box };
}

// Sélecteur de langue (Réglages, écran de connexion, bandeau démo) : tous restent synchronisés.
function LangSelect(props = {}) {
  const sel = h('select', { 'aria-label': 'Langue / Language', title: 'Langue / Language', ...props, onchange: () => I18N.set(sel.value) },
    Object.entries(I18N.LANGS).map(([c, n]) => h('option', { value: c, text: n })));
  sel.value = I18N.lang;
  window.addEventListener('langchange', () => { sel.value = I18N.lang; });
  return sel;
}
// Sélecteur du modèle simulé : en démo, change de récepteur à chaud ; sinon choisit celui à lancer.
function DemoModelSelect(props = {}) {
  const sel = h('select', { 'aria-label': 'Modèle simulé', title: 'Modèle simulé', ...props });
  const fill = () => {
    const list = App.demoProfiles || {};
    if (sel.options.length !== Object.keys(list).length) { sel.innerHTML = ''; for (const [id, p] of Object.entries(list)) sel.add(new Option(p.label, id)); }
    sel.value = App.demoProfile || store.get('demoProfile', 'fy11');
  };
  sel.addEventListener('change', () => { store.set('demoProfile', sel.value); if (App.demo) App.api('/api/demo', { on: true, profile: sel.value }).then(() => App.toast('Modèle simulé changé')).catch(() => {}); });
  App.on('meta', fill); App.on('status', fill); fill();
  return sel;
}

function rangeFill(input) { const p = ((input.value - input.min) / (input.max - input.min)) * 100; input.style.setProperty('--p', p + '%'); }

function confirmDialog(title, text) {
  return new Promise((resolve) => {
    const d = $('#dlg');
    d.innerHTML = '';
    const done = (v) => { d.onclose = null; d.close(); resolve(v); };
    // Plusieurs phrases : un paragraphe chacune (la traduction se fait par paragraphe entier)
    d.append(h('h3', { text: title }), ...[].concat(text).map((x) => h('p', { class: 'muted', text: x })),
      h('div', { class: 'actions' },
        h('button', { class: 'btn', text: 'Annuler', onclick: () => done(false) }),
        h('button', { class: 'btn primary', text: 'Confirmer', onclick: () => done(true) })));
    // « close » arrive en différé : celui d'une fenêtre fermée juste avant (bouton « Restaurer » de la sauvegarde) tombait
    // ici et répondait « non » avant tout clic. Seule une fermeture de cette fenêtre-ci compte.
    d.onclose = () => { if (!d.open) resolve(false); };
    d.showModal();
  });
}

/* ---------- Réglage générique d'un paramètre du récepteur (bool / liste / plage) ---------- */
function paramFromCode(def, code) { return (code - (def.codeOffset || 0)) * (def.codeStep || 1); }
function paramToCode(def, v) { return Math.round(v / (def.codeStep || 1)) + (def.codeOffset || 0); }
function fmtParamValue(def, v, code) {
  if (def.autoCodes && def.autoCodes.includes(code)) return 'Auto';
  const dec = (def.step || 1) < 1 ? 1 : 0;
  const t = v.toFixed(dec);
  return `${def.min < 0 && v > 0 ? '+' : ''}${t}${def.unit ? ' ' + def.unit : ''}`;
}

// label, hint : libellé et explication sans jargon à la place de ceux du protocole (carte « Voix et basses »)
function ParamRow(code, { compact = false, label: plainLabel = null, hint: plainHint = null } = {}) {
  const def = App.meta.params[code];
  const row = h('div', { class: 'param' });
  const fx = typeof EffectNote === 'function' ? EffectNote(code) : null;   // sans effet dans ce mode : dit pourquoi
  const info = def.help && !plainHint ? InfoToggle(def.help.startsWith(`${def.label} : `) ? def.help.slice(def.label.length + 3) : def.help) : null;
  const hint = plainHint || def.hint;
  const label = h('div', {}, plainLabel || def.label, info?.btn, def.risky ? h('span', { class: 'badge warn', style: 'margin-left:8px', text: 'installation' }) : null,
    hint && !compact ? h('small', { text: hint }) : null);
  row.append(label); if (info) row.append(info.box);
  let setUI = () => {}, dragging = false, lastRaw;
  // Écriture : les réglages d'installation demandent une confirmation (et reviennent à leur valeur si on annule).
  const write = async (value, revert) => {
    if (def.risky) {
      const ok = await confirmDialog(`Modifier « ${def.label} » ?`, "Ce réglage touche à la configuration de l'ampli ou de la salle. Assure-toi de savoir ce que tu fais ; tu pourras le remettre à sa valeur d'origine.");
      if (!ok) { revert?.(); if (lastRaw !== undefined) setUI(lastRaw); return; }
    }
    App.set(code, value, !!def.risky);
  };
  const readBadge = (text) => h('span', { class: 'badge mono', text });
  if (def.readOnly) {
    const b = readBadge('—'); row.append(b);
    setUI = (raw) => { b.textContent = def.type === 'bool' ? (raw === 1 ? 'Oui' : 'Non') : def.type === 'enum' ? (def.options[raw] ?? String(raw)) : fmtParamValue(def, paramFromCode(def, raw), raw); };
  } else if (def.type === 'bool') {
    const cb = h('input', { type: 'checkbox', 'aria-label': def.label, onchange: () => write(cb.checked ? 1 : 0, () => { cb.checked = !cb.checked; }) });
    row.append(h('label', { class: 'switch' }, cb, h('i')));
    setUI = (raw) => { cb.checked = raw === 1; };
  } else if (def.type === 'enum') {
    const opts = Object.entries(def.options);
    if (opts.length <= 6 && opts.every(([, l]) => l.length <= 16)) {
      const seg = h('div', { class: 'seg wrap' }, opts.map(([v, l]) => h('button', { 'data-v': v, type: 'button', text: l, onclick: () => write(v) })));
      row.append(seg);
      setUI = (raw) => {
        const no = App.unsupported(code);
        $$('button', seg).forEach((b) => { b.classList.toggle('active', +b.dataset.v === raw && !def.writeOnly); b.hidden = no.includes(+b.dataset.v) && +b.dataset.v !== raw; });
      };
    } else {
      const sel = h('select', { 'aria-label': def.label, style: 'max-width:220px', onchange: () => write(sel.value) }, opts.map(([v, l]) => h('option', { value: v, text: l })));
      row.append(sel);
      let optKey = '';
      setUI = (raw) => {
        // Liste propre au modèle connecté (ex. configuration des enceintes de la famille SC-LX79)
        const m = App.state?.model || '', alt = def.byModel?.find((b) => new RegExp(b.re).test(m));
        const no = App.unsupported(code), key = (alt ? m : '') + no.join();
        if (key !== optKey) { optKey = key; sel.innerHTML = ''; for (const [v, l] of Object.entries(alt ? alt.options : def.options)) if (!no.includes(+v)) sel.add(new Option(l, v)); }
        if (![...sel.options].some((o) => o.value === String(raw))) sel.add(new Option(`Valeur ${raw}`, String(raw)));
        sel.value = String(raw);
      };
    }
  } else {
    const r = h('input', { type: 'range', min: def.min, max: def.max, step: def.step || 1, 'aria-label': def.label, style: 'flex:1;min-width:110px' });
    const val = h('b', { class: 'mono', style: 'min-width:64px;text-align:right' });
    const send = throttle((v) => App.set(code, paramToCode(def, v), false), 140);
    r.addEventListener('input', () => { dragging = true; rangeFill(r); val.textContent = fmtParamValue(def, +r.value, paramToCode(def, +r.value)); if (!def.risky) send(+r.value); });
    r.addEventListener('change', () => { dragging = false; if (def.risky) write(paramToCode(def, +r.value)); });
    row.append(h('div', { class: 'row', style: 'flex:1;justify-content:flex-end;flex-wrap:nowrap' }, r, val));
    setUI = (raw) => {
      if (dragging) return;
      const v = paramFromCode(def, raw);
      r.value = clamp(v, def.min, def.max); rangeFill(r); val.textContent = fmtParamValue(def, v, raw);
    };
  }
  const controls = fx ? $$('input, select, .seg button', row) : [];
  if (fx) row.append(fx.el);
  return {
    el: row, code,
    update(s) {
      const blocked = fx?.update().state === 'blocked';
      if (fx) { row.classList.toggle('na-now', blocked); for (const c of controls) c.disabled = blocked; }
      const raw = s.params[code];
      // Les réglages en écriture seule n'ont pas de valeur lisible : on les montre tant que l'ampli est connecté.
      // (sauf sur un ampli eISCP, qui n'a aucun de ces réglages classiques)
      row.hidden = raw === undefined && (!def.writeOnly || s.protocol === 'eiscp');
      if (raw !== undefined) { lastRaw = raw; setUI(raw); } else if (def.writeOnly) setUI(-1);
    },
  };
}

// Les réglages dépendant du mode d'écoute répondent « NOT AVAILABLE » sur l'afficheur : on le signale.
App.markWrite = function markWrite() { this.lastWrite = Date.now(); };
const _origSet = App.set, _origCmd = App.cmd;
// Après une écriture, l'ampli renvoie la valeur réellement appliquée : si elle diffère, il a refusé (mode/source incompatible).
// Seule la dernière écriture d'un réglage est jugée : une écriture plus récente du même réglage (autre option tapée
// aussitôt, curseur qu'on déplace) rend la comparaison fausse. Elle faisait croire à un refus, masquait des options
// valides pour le modèle et annulait le choix de l'utilisateur.
// Délai au bout duquel une écriture est jugée. Ampli lent : la consigne puis sa relecture attendent chacune un délai.
App.echoWait = function echoWait() { return Math.max(1800, 3 * (this.meta.commandDelay || 0) + 600); };
App.set = function set(code, value, confirm) {
  this.markWrite(); this.noteAsked(code, value); this.emit('touched', { code, value: +value });
  const def = this.meta.params?.[code], before = this.state?.params?.[code], r = _origSet.call(this, code, value, confirm);
  // Ampli changé avant le jugement (autre adresse, démo) : la valeur lue est celle d'un autre, on ne juge ni n'annule rien
  const link = () => `${this.host}|${!!this.demo}|${this.state?.model || ''}`, from = link();
  const seq = (this.setSeq = this.setSeq || {}), mine = seq[code] = (seq[code] || 0) + 1;
  // Enceintes B ou A+B : l'ampli les ignore quand ses bornes supplémentaires servent à autre chose (VSX-922 et VSX-923
  // réglés sur « Zone 2 » : douze essais, il reste sur A). Le choix n'est pas masqué : il dépend de cette configuration.
  if (code === 'SPK' && +value >= 2) {
    setTimeout(() => {
      const now = this.state?.spk;
      if (seq[code] !== mine || link() !== from || now == null || now === +value || this.state.power === false) return;
      const title = 'Les enceintes B ne sont pas disponibles';
      this.problem({ title, advice: this.state.params?.SSF === 4 ? "Les bornes supplémentaires de l'ampli sont réglées pour la zone 2. Pour utiliser des enceintes B, change « Configuration des enceintes » dans son menu de réglage."
        : "Vérifie que des enceintes B sont déclarées dans le menu de réglage de l'ampli.", raw: `SPK ${value} → ${now}` });
      this.toast(title, true);
      this.render();
    }, this.echoWait());
  } else if (def && !def.writeOnly && !def.readOnly) {
    setTimeout(() => {
      if (seq[code] !== mine || link() !== from) return;
      const now = this.state?.params?.[code];
      if (now !== undefined && now !== +value && !(Date.now() - (this.rejected?.[code] || 0) < 3000)) {
        // « Up » ramené à Off : la valeur d'avant est rendue. Ramené à Flat, il y reste : c'est le plus proche de la demande.
        const back = code === 'ATH' && now === 0 && before > 0;
        const o = def.options?.[back ? before : now];
        // L'ampli a changé de valeur, mais pas pour celle demandée : ce modèle ne connaît pas cette option.
        // On la retire de la liste pour ce modèle (Dialog Enhancement Up 1 à 4 : pour ce mode d'écoute, voir voiceUp).
        if (code === 'ATH' && VOICE_UP.includes(+value)) { this.markUnsupported(code, +value); if (back) _origSet.call(this, code, before, confirm); }
        if (code !== 'ATH' && def.type === 'enum' && before !== undefined && now !== before) {
          this.markUnsupported(code, +value);
          _origSet.call(this, code, before, confirm);   // on annule ce changement non demandé
          this.problem({ title: `« ${def.label} : ${def.options[value] ?? value} » n'existe pas sur ce modèle (l'ampli est passé à ${o ?? now})`, advice: 'Cette option est désormais masquée pour ce modèle.', raw: `${code} ${value} → ${now}` });
        } else this.problem({ title: o ? `« ${def.label} » refusé par l'ampli (reste sur ${o}) : indisponible avec la source ou le mode d'écoute actuels`
          : `« ${def.label} » refusé par l'ampli : indisponible avec la source ou le mode d'écoute actuels`, advice: "Change de mode d'écoute ou de source, puis réessaie.", raw: `${code} ${value} → ${now}` });
        this.render();
      }
    }, this.echoWait());
  }
  return r;
};
// Dialog Enhancement « Up 1 à 4 » : question d'enceintes, pas de modèle. Dans tous les rapports reçus, acceptés seulement
// quand plus de cinq enceintes jouent, surround arrière ou hauteur (VSX-80, VSX-1028, VSX-921) ; en stéréo et en 5.1, refusés
// ou ramenés à Flat (SC-91, SC-LX88, VSX-830, VSX-922, VSX-923). Rien n'est donc retenu pour le modèle : un essai en 5.1 les
// masquait pour toujours, et tous les VSX-921 les avaient perdus. Aucune enceinte ne joue (pause) : la dernière réponse vaut.
const VOICE_UP = [2, 3, 4, 5], FIVE_ONE = new Set(['FL', 'C', 'FR', 'SL', 'SR', 'SW', 'SW2']);
App.voiceUpKey = function voiceUpKey() { return `${this.state?.model || ''}|${this.state?.mode || ''}`; };
App.voiceUp = function voiceUp() {
  const model = this.state?.model || '', out = this.state?.audio?.output, chans = this.meta.channels || [];
  if (chans.length && out?.some(Boolean)) this.voiceUpSeen = { model, up: chans.some((c, i) => out[i] && !FIVE_ONE.has(c)) };
  if (this.voiceUpRefused === this.voiceUpKey()) return false;
  return this.voiceUpSeen?.model === model ? this.voiceUpSeen.up : null;
};
// Options qu'un modèle remplace par une autre : mémorisées par modèle, masquées dans les listes.
App.unsupported = function unsupported(code) {
  if (code === 'ATH') return this.voiceUp() === false ? [...VOICE_UP] : [];
  return [...new Set(store.get(`unsup:${this.state?.model || ''}`, {})[code] || [])];
};
App.markUnsupported = function markUnsupported(code, v) {
  if (code === 'ATH') { if (VOICE_UP.includes(v)) this.voiceUpRefused = this.voiceUpKey(); return; }   // ce mode seulement
  const k = `unsup:${this.state?.model || ''}`, all = store.get(k, {});
  all[code] = [...new Set([...(all[code] || []), v])];
  store.set(k, all);
};
// Dernière valeur demandée d'un réglage. Refusée pour l'instant (E02), elle est reposée par le moteur pendant 5 s environ :
// tant qu'elle peut revenir, la valeur que l'ampli donne ne suffit pas pour dire « déjà en place » (voir applyScene).
App.noteAsked = function noteAsked(code, value) { (this.asked = this.asked || {})[code] = { value: +value, at: Date.now() }; };
App.stillAsking = function stillAsking(code, value) { const a = this.asked?.[code]; return !!a && a.value !== +value && Date.now() - a.at < 8000; };
App.cmd = function cmd(name, arg) {
  if (name === 'modeSet') this.modeAsked = { id: arg, at: Date.now() };
  if (/^(tone|bass|treble)/.test(name)) this.emit('touched', { code: 'tone' });
  // Pas « + » déjà au plafond : le moteur le refuserait, on ne l'envoie pas (pas d'erreur à chaque répétition du bouton)
  if (Zones.stepBlocked(name, this.state, this.meta)) { this.toast('Limite de sécurité atteinte'); return Promise.resolve(); }
  // Pas écarté par le moteur pour la même raison (taille du pas pas encore lue, un cran sous la limite) : même message
  this.markWrite(); return _origCmd.call(this, name, arg).then((r) => { if (r?.limit) this.toast('Limite de sécurité atteinte'); return r; });
};
// Graves ou aigus réglés tonalité contournée (« TO0 ») : l'ampli les refuse (« NOT AVAILABLE », relevé sur un SC-LX56).
// La tonalité est d'abord activée, comme sur la courbe ; une seule fois tant que l'ampli n'a pas dit qu'elle l'est.
// Rend une promesse : la valeur part après la mise en marche de la tonalité, dans cet ordre.
// Refus tout juste reçu : la promesse rend false, rien n'est à envoyer.
App.toneFirst = function toneFirst() {
  if (this.soundBlocked('tone')) return Promise.resolve(false);
  if (this.state?.tone !== false) return Promise.resolve();
  if (Date.now() - (this.toneAskedAt || 0) < 2000) return this.toneAsking || Promise.resolve();
  this.toneAskedAt = Date.now();
  return (this.toneAsking = this.cmd('toneOn'));
};
// Touche de volume du téléphone (APK) : zone pilotée au choix (Réglages), principale par défaut ; zone choisie éteinte =
// rien n'est envoyé. Tout passe par le moteur.
App.volumeKey = function volumeKey(dir) {
  if (this.status !== 'connected' || !this.state) return;
  const r = Zones.keyCommand(this.state, store.get('volumeKeysZone', 'main'), dir, this.reading);
  if (r.wait) return;   // zone choisie pas encore annoncée, lecture de l'ampli en cours : rien n'est envoyé
  if (r.off) this.toast(`${Zones.def(r.off).title} est éteinte`); else this.cmd(r.cmd);
};
// Échelle de volume des zones secondaires (propre au modèle, réglable dans Compatibilité)
App.zoneText = function zoneText(v) { return Zones.text(v, this.meta); };

// Construit un composant dès que les métadonnées du serveur (liste des paramètres) sont arrivées.
function lazy(factory) {
  const el = h('div'); let inst = null;
  return { el, update(s) { if (!inst && Object.keys(App.meta.params).length) { inst = factory(); el.append(inst.el); Sections.adopt(el); } inst?.update(s); } };
}
