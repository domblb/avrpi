'use strict';
// « En ce moment » : la barre fixe au-dessus des onglets et sa fenêtre de détail. Elles disent ce que l'ampli envoie à
// chaque enceinte (d'après lui), à quel niveau, et quels réglages ont un effet avec le mode d'écoute et la source en cours.
// Demandé le 28 décembre : on touchait des réglages sans savoir s'ils servaient à quelque chose.
//   Ce que l'ampli dit : les enceintes que son mode utilise (?AST), leurs réglages de niveau, le volume général.
//   Ce qu'il ne dit pas : la force du son à l'instant. Le niveau montré est celui de l'envoi, pas un vumètre.

// Logique sans DOM (tests Node)
const SoundNowCore = (() => {
  // Modes par code (lib/protocol.js) ; 5000 et plus : amplis eISCP
  const DIRECT = [7, 8, 5001, 5017], PL2_MUSIC = [19, 14, 24], NEO6_MUSIC = [17];
  const PL2_THX = [71, 72, 82], NEO6_THX = [73, 84];   // acceptés aussi, mais pas conseillés : bien des modèles n'ont pas le THX
  const ADVANCED = [101, 102, 103, 104, 105, 106, 107, 109, 110, 116, 117, 118], HEIGHT = [31, 34], HEIGHT_THX = [92, 93, 94, 95, 96, 97];
  const pad = (n) => String(n).padStart(4, '0');
  const NORMAL = [6, 10, 5, 1, 5255, 5128, 5000];   // modes qui ne contournent rien, le plus neutre d'abord
  const WHY = {
    direct: "Direct et Pure Direct contournent ce réglage pour garder le son tel qu'il est.",
    refused: "L'ampli vient de refuser ce réglage avec la source ou le mode d'écoute en cours.",
    pl2: 'Ce réglage ne sert que dans les modes Pro Logic II Music.',
    neo6: 'Ce réglage ne sert que dans le mode Neo:6 Music.',
    advanced: 'Ce réglage ne sert que dans les modes à effet de salle (Action, Drama, Sports…).',
    height: 'Ce réglage ne sert que dans les modes à enceintes de hauteur (Pro Logic IIz).',
    lfe: "La source en cours n'a pas de piste de basses de cinéma (LFE). Le réglage servira au prochain film qui en a une.",
  };
  const ONLY = { ATP: [PL2_MUSIC, 'pl2'], ATR: [PL2_MUSIC, 'pl2'], ATQ: [PL2_MUSIC, 'pl2'], ATS: [NEO6_MUSIC, 'neo6'], ATT: [ADVANCED, 'advanced'], ATU: [HEIGHT, 'height'] };
  // Modes où rien ne dit si le réglage agit : on ne grise pas (Extended Stereo et Phones Surround pour « Effect »)
  const MAYBE = { ATT: [112, 113] };
  const ALSO = { ATP: PL2_THX, ATR: PL2_THX, ATQ: PL2_THX, ATS: NEO6_THX, ATU: HEIGHT_THX };
  const result = (state, why = null, want = []) => ({ state, why, want: want.map(pad) });

  // Un réglage a-t-il un effet maintenant ? ok ; blocked : l'ampli l'ignore ou le refuse dans ce mode ; idle : il se règle,
  // mais la source n'a rien pour lui ; unknown : aucune règle connue, l'appli n'affirme rien.
  function effect(code, s, { held = () => false } = {}) {
    if (!s || s.power === false) return result('unknown');
    const m = s.mode == null ? null : +s.mode;
    if (code === 'tone' || code === 'eq' || code === 'ATH') {
      if (code !== 'ATH' && held(code)) return result('blocked', WHY.refused);
      if (m == null) return result('unknown');
      return DIRECT.includes(m) ? result('blocked', WHY.direct, NORMAL) : result('ok');
    }
    if (code === 'ATM') {
      const inp = s.audio?.input;
      if (!inp || !inp.some(Boolean)) return result('unknown');
      if (!inp[8]) return result('idle', WHY.lfe);
      return s.audio.output?.[8] === false ? result('unknown') : result('ok');   // caisson muet dans ce mode : rien n'est affirmé
    }
    // Refusé en Direct et Pure Direct (SC-91, MM3F-KQTC : E02, « STREAM DIRECT » affiché). Ailleurs, il dépend de la source.
    if (code === 'ATL') return m === 7 || m === 8 ? result('blocked', WHY.direct, NORMAL) : result('unknown');
    const rule = ONLY[code];
    if (!rule || m == null) return result('unknown');
    if (rule[0].includes(m) || ALSO[code]?.includes(m)) return result('ok');
    return MAYBE[code]?.includes(m) ? result('unknown') : result('blocked', WHY[rule[1]], rule[0]);
  }

  // Premier mode souhaité que ce modèle a, qui va avec le signal et que l'ampli n'a pas déjà refusé avec cette source
  function bestMode(want, { ids = [], fits = () => true, refused = () => false } = {}) {
    return want.find((id) => ids.includes(id) && fits(id) !== false && !refused(id)) || null;
  }

  const SUBS = new Set(['SW', 'SW2']);
  // Enceintes de plafond et second caisson : beaucoup d'amplis donnent un niveau à celles qu'ils n'ont pas
  const RARE = new Set(['TML', 'TMR', 'TRL', 'TRR', 'SW2']);
  // Ce que l'ampli envoie : send « on », « none » (aucune enceinte servie), « muted », « cut » (enceintes sur Off), « off »
  // (veille), null (il ne l'a pas dit). Par enceinte : on true / false / null (le caisson est annoncé actif même quand il ne
  // reçoit rien), db = volume général + niveau de l'enceinte.
  function speakers(s, meta, scale) {
    const a = s?.audio, chans = meta.channels || [];
    const send = !s || s.power === false ? 'off' : s.mute ? 'muted' : s.spk === 0 ? 'cut' : !a ? null : a.output.some(Boolean) ? 'on' : 'none';
    const vol = s?.volume == null ? null : (s.volume - scale.zero) * scale.step;
    const list = [];
    chans.forEach((c, i) => {
      const lv = s?.levels?.[i] ?? null, flag = a ? !!a.output[i] : null;
      if (!flag && (lv == null || RARE.has(c))) return;
      const on = send !== 'on' ? (send === null ? null : false) : !flag ? false : SUBS.has(c) ? null : true;
      list.push({ c, on, flag, level: lv == null ? null : (lv - 50) / 2, db: vol == null || lv == null ? null : vol + (lv - 50) / 2 });
    });
    return { send, list };
  }
  // Longueur d'une barre de niveau, de 4 à 100 % : −60 dB et moins, 0 dB et plus
  const bar = (db) => (db == null ? 0 : Math.round(Math.max(4, Math.min(100, ((db + 60) / 60) * 100))));

  // Plan de la pièce vue de dessus, l'écran en haut : trois enceintes au plus par rangée. « me » : la place où on écoute.
  const ROWS = [['FHL', null, 'FHR'], ['FL', 'C', 'FR'], ['FWL', 'SW', 'FWR'], [null, 'SW2', null], ['TML', null, 'TMR'], ['SL', 'me', 'SR'], ['TRL', null, 'TRR'], ['SBL', 'SB', 'SBR']];
  // Le même plan en miniature (48 × 38), dans la barre
  const SPOTS = { FHL: [16, 4], FHR: [32, 4], FL: [7, 8], C: [24, 5], FR: [41, 8], FWL: [5, 15], FWR: [43, 15], SW: [24, 14], SW2: [33, 13], TML: [15, 17], TMR: [33, 17],
    SL: [6, 23], SR: [42, 23], TRL: [15, 28], TRR: [33, 28], SBL: [12, 33], SB: [24, 33], SBR: [36, 33] };
  // Dessinées même muettes : leur silence dit ce que le mode n'utilise pas. Les autres muettes sont peut-être absentes.
  const BASE = new Set(['FL', 'C', 'FR', 'SL', 'SR', 'SW']);
  function plan(list) {
    const drawn = new Map(list.filter((x) => x.on !== false || x.flag || BASE.has(x.c)).map((x) => [x.c, x]));
    const rows = ROWS.map((r) => r.map((c) => (c === 'me' ? c : drawn.get(c) || null))).filter((r) => r.some(Boolean));
    return { rows, rest: list.filter((x) => !drawn.has(x.c)) };
  }
  // Réglages par effet ; ceux qui ont la même raison et le même mode conseillé sont dits une seule fois
  function groups(fx) {
    const off = [];
    for (const e of fx.filter((x) => x.state === 'blocked' || x.state === 'idle')) {
      const g = off.find((x) => x.why === e.why && x.best === e.best);
      if (g) g.items.push(e); else off.push({ why: e.why, best: e.best, items: [e] });
    }
    return { on: fx.filter((e) => e.state === 'ok'), off, unknown: fx.filter((e) => e.state === 'unknown') };
  }

  // Test des enceintes : tour de la pièce, caisson en dernier
  const ROUND = ['FL', 'C', 'FR', 'FWR', 'SR', 'SBR', 'SB', 'SBL', 'SL', 'FWL', 'FHL', 'FHR', 'TML', 'TMR', 'TRL', 'TRR', 'SW', 'SW2'];
  const testList = (s, chans) => ROUND.filter((c) => { const i = chans.indexOf(c); return i >= 0 && s?.levels?.[i] != null && !!s.audio?.output[i]; });
  function advice(c, answer) {
    if (answer === 'yes') return null;
    if (SUBS.has(c)) {
      return answer === 'weak' ? "Monte d'abord le volume du caisson lui-même (bouton à l'arrière), puis « Basses » sur l'accueil."
        : "Vérifie que le caisson est allumé, que son volume est monté et que son câble va à la prise SUBWOOFER de l'ampli. Dans le menu des enceintes de l'ampli, règle le caisson sur YES ou PLUS et les enceintes avant sur SMALL : sur LARGE, elles gardent les basses pour elles.";
    }
    return answer === 'weak' ? "Monte son niveau de 2 à 3 dB dans l'onglet Enceintes. Si l'écart est grand, refais la calibration MCACC avec le micro."
      : "Vérifie son câble des deux côtés (ampli et enceinte), puis qu'elle est déclarée dans le menu des enceintes de l'ampli. Si la source se tait dans cette enceinte, essaie avec une autre musique.";
  }

  // Le mode en une phrase : titre de l'entrée du glossaire (lib/help.js), ou phrase propre
  const LINES = [
    [DIRECT, 'Pure Direct / Direct'], [[1, 9, 11, 5000], 'Stereo'], [[5, 6, 151, 5255], 'Auto Surround / ALC / Stream Direct'],
    [ADVANCED, 'Advanced Surround'], [[152], 'Optimum Surround'], [[3, 4], 'Front Stage Surround Advance'],
  ];
  const UPMIX = [12, 13, 14, 15, 16, 17, 18, 19, 20, 5128, 5129, 5130, 5131, 5134], ALL = [112, 5012];
  function modeLine(id, glossary = []) {
    const m = +id;
    if (UPMIX.includes(m)) return "Transforme une source stéréo en son surround : les voix vont à l'enceinte du milieu, l'ambiance aux enceintes arrière.";
    if (ALL.includes(m)) return 'Toutes les enceintes jouent la même chose que la stéréo : du son partout, mais les voix ne se détachent pas.';
    const t = LINES.find(([l]) => l.includes(m))?.[1] || (m >= 51 && m <= 97 ? 'THX' : null);
    return (t && glossary.flatMap((g) => g.items).find(([x]) => x === t)?.[1]) || null;
  }
  return { effect, bestMode, speakers, bar, plan, groups, testList, advice, modeLine, WHY, SUBS, SPOTS };
})();
/* ---------- interface ---------- */
// Raison pour laquelle un réglage est sans effet maintenant, et le bouton qui passe dans le mode qui l'accepte.
function EffectNote(code) {
  let best = null;
  const why = h('span'), go = h('button', { class: 'btn small', type: 'button', onclick: () => { if (best) App.cmd('modeSet', best); } });
  const el = h('div', { class: 'effect-note', hidden: true }, why, go);
  return { el, update() {
    const e = App.effectOf(code);
    el.hidden = e.state !== 'blocked' && e.state !== 'idle';
    if (el.hidden) return e;
    best = App.bestModeFor(e.want);
    why.textContent = e.why; go.hidden = !best;
    if (best) go.textContent = `Passer en « ${App.modeName(best)} »`;
    return e;
  } };
}

if (typeof App !== 'undefined') (function soundNow() {
  const N = SoundNowCore;
  const POLL_MS = 6000;
  const chans = () => App.meta.channels;
  const dbText = (db) => `${db > 0 ? '+' : ''}${db.toFixed(1)} dB`;
  const nameOf = (c) => App.meta.channelNames[c] || c;
  const read = (s = App.state) => N.speakers(s, App.meta, App.volScale());

  // Modes refusés par l'ampli avec cette source, ce signal et ces enceintes : plus conseillés tant que rien ne change. Un
  // VSX-LX55 branché sur deux enceintes refuse tous les Pro Logic et Neo:6.
  const refusedModes = new Map();
  const where = () => `${App.host}|${App.state?.model}|${App.signalKey()}|${App.state?.spk}`;
  App.noteModeRefused = (id) => { const k = where(); if (!refusedModes.has(k)) refusedModes.set(k, new Set()); refusedModes.get(k).add(id); };
  const modeRefused = (id) => !!refusedModes.get(where())?.has(id);
  App.effectOf = (code) => effectOf(code, App.state);
  App.bestModeFor = (want) => N.bestMode(want, { ids: App.modeIds(), fits: (id) => App.modeFitsSignal(id), refused: modeRefused });
  App.modeRefusedHere = modeRefused;

  // Voix : l'enceinte du milieu porte-t-elle les dialogues ? (même règle que la carte « Voix et basses »)
  function voiceEffect(s) {
    if (s.levels?.[chans().indexOf('C')] == null || s.power === false) return { state: 'unknown', why: null, want: [] };
    const ids = App.modeIds(s), names = Object.fromEntries(ids.map((id) => [id, App.modeName(id)]));
    const path = EmphasisCore.voicePath(s.mode, names, s.audio?.output, chans());
    if (!path) return { state: s.audio ? 'ok' : 'unknown', why: null, want: [] };
    const film = EmphasisCore.filmMode(ids, names, (id) => App.modeFitsSignal(id, s) !== false && !modeRefused(id));
    return { state: 'blocked', why: EmphasisCore.WHY[path], want: film && film !== s.mode ? [film] : [] };
  }
  const SUB_WHY = "L'appli règle son niveau, mais l'ampli ne dit pas si le caisson reçoit vraiment des basses. « Tester les enceintes » permet de le vérifier.";
  const LABELS = { voice: 'Voix', bass: 'Basses', tone: 'Tonalité', eq: 'Égaliseur graphique' };
  const effectOf = (code, s) => (code === 'voice' ? voiceEffect(s) : code === 'bass' ? { state: 'unknown', why: SUB_WHY, want: [] } : N.effect(code, s, { held: (k) => App.soundHeld(k) }));
  const labelOf = (code) => LABELS[code] || App.meta.params[code]?.label || code;

  /* --- barre --- */
  const bar = h('button', { id: 'nowbar', type: 'button', hidden: true, title: "Voir ce que l'ampli fait en ce moment", onclick: () => openDetail() });
  // À gauche la pièce en miniature (une enceinte par point, plus gros quand elle reçoit plus fort), au milieu la source et le
  // mode, à droite le volume. Un message prend la place du milieu : la pièce et le volume restent visibles.
  const mini = S('svg', { viewBox: '0 0 48 38', class: 'now-mini', 'aria-hidden': 'true' }, S('rect', { x: 1, y: 1, width: 46, height: 36, rx: 7 }), S('circle', { class: 'me', cx: 24, cy: 23, r: 2 }));
  const dots = S('g'), src = h('b'), mode = h('span'), vol = h('b', { class: 'now-vol' });
  mini.append(dots);
  const main = h('span', { class: 'now-main' }, src, mode), msg = h('span', { class: 'now-msg', role: 'status', hidden: true });
  // Ampli qui ne dit rien de ses enceintes (modèles récents) : l'icône de la source, plutôt qu'une pièce vide
  const pic = h('span', { class: 'now-src', 'aria-hidden': 'true', hidden: true }); let picName = '';
  const srcIcon = (name) => icon(typeof inputIcon === 'function' ? inputIcon(name) : 'speaker');
  bar.append(mini, pic, main, msg, vol, S('svg', { viewBox: '0 0 24 24', class: 'now-open', 'aria-hidden': 'true' }, S('path', { d: 'M6 15l6-6 6 6' })));
  $('#app').append(bar);
  let msgTimer = null;
  function say(text, kind = '') {
    msg.textContent = text; msg.className = `now-msg ${kind}`; msg.hidden = false; main.hidden = true;
    clearTimeout(msgTimer);
    msgTimer = setTimeout(() => { msg.hidden = true; main.hidden = false; }, 5000);
  }
  const SEND = {
    muted: 'Son coupé (sourdine)', cut: "Les enceintes sont coupées : dans l'onglet Enceintes, choisis A.",
    none: "L'ampli n'envoie rien aux enceintes pour l'instant : source en pause ou muette ?",
  };
  const said = (el, text) => { if (el.textContent !== text) el.textContent = text; };
  const volOf = (s) => (s.mute ? 'Son coupé' : App.volText(s.volume));
  // Part du plein niveau, de 0 à 1 ; 0 quand rien n'arrive à l'enceinte. Au carré : quelques dB d'écart se voient.
  const force = (x, send) => (send !== 'on' && send !== null || x.on === false ? 0 : (N.bar(x.db) / 100) ** 2);
  const look = (x) => (x.on === false ? 'off' : x.on === null ? 'maybe' : 'on');
  let dotKey = ''; const dotOf = {};
  function drawBar(s) {
    const show = App.status === 'connected' && !!s && s.power === true;
    bar.hidden = !show; document.body.classList.toggle('has-now', show);
    document.documentElement.style.setProperty('--nav-h', `${$('#bottomnav').offsetHeight || 0}px`);
    if (!show) return;
    said(src, App.inputName(s.input)); said(mode, s.mode ? App.modeName(s.mode) : ''); said(vol, volOf(s));
    vol.classList.toggle('muted-now', !!s.mute);
    const r = read(s), shown = N.plan(r.list).rows.flat().filter((x) => x && x !== 'me' && N.SPOTS[x.c]), key = shown.map((x) => x.c).join();
    if (key !== dotKey) {
      dotKey = key; dots.innerHTML = '';
      for (const { c } of shown) dots.append(dotOf[c] = S('circle', { cx: N.SPOTS[c][0], cy: N.SPOTS[c][1], r: 1.5 }));
    }
    mini.classList.toggle('none', !shown.length); pic.hidden = !!shown.length;
    if (!shown.length && picName !== src.textContent) { picName = src.textContent; pic.innerHTML = srcIcon(picName); }
    for (const x of shown) { const f = force(x, r.send); dotOf[x.c].setAttribute('class', look(x)); dotOf[x.c].setAttribute('r', (1.5 + 2.7 * f).toFixed(1)); }
  }

  /* --- effet du réglage qu'on vient de toucher --- */
  let asked = null;
  App.on('touched', ({ code, value }) => {
    const s = App.state;
    if (!s || !(code in LABELS || App.meta.params[code])) return;
    const e = effectOf(code, s), label = labelOf(code);
    asked = null;
    if (e.state === 'blocked') say(`« ${label} » : sans effet dans ce mode d'écoute`, 'warn');
    else if (e.state === 'idle') say(`« ${label} » : sans effet avec cette source`, 'warn');
    else if (code === 'bass') say("« Basses » : agit sur le caisson, s'il reçoit du son");
    else if (e.state === 'ok') say(`« ${label} » : agit dans ce mode d'écoute`, 'ok');
    if (value !== undefined && e.state === 'unknown' && App.meta.params[code]) asked = { code, value, until: Date.now() + 4000 };
  });
  // Refus discrets jusqu'ici (journal seulement) : dits dans la barre, au moment où on règle
  App.on('problem', (e) => { if (e.sev !== 'major' && Date.now() - (App.lastWrite || 0) < 6000) say(e.title, 'warn'); });
  function confirmAsked(s) {
    if (!asked) return;
    if (Date.now() > asked.until) { asked = null; return; }
    if (s.params[asked.code] === asked.value) { say(`« ${labelOf(asked.code)} » : pris en compte par l'ampli`, 'ok'); asked = null; }
  }

  /* --- fenêtre de détail --- */
  let body = null, testBtn = null, keys = {}, cells = {};
  const EFFECTS = ['ATH', 'ATL', 'ATM', 'ATP', 'ATR', 'ATQ', 'ATS', 'ATT', 'ATU'];
  function effectRows(s) {
    const caps = App.caps(s), known = (c) => s.params[c] !== undefined;
    const has = (c) => s.levels?.[chans().indexOf(c)] != null;
    return [...(has('C') ? ['voice'] : []), ...(has('SW') ? ['bass'] : []), ...(caps.tone ? ['tone'] : []), ...(caps.eq ? ['eq'] : []), ...EFFECTS.filter(known)]
      .map((code) => ({ code, label: labelOf(code), ...effectOf(code, s) }));
  }
  // Une partie n'est refaite que si son contenu change ; les ronds de la pièce, eux, sont seulement mis à jour : on voit
  // chaque enceinte grossir ou diminuer quand on touche au volume ou au mode.
  function part(name, data, make) {
    const key = JSON.stringify(data);
    if (keys[name] === key) return;
    keys[name] = key; body.parts[name].innerHTML = ''; body.parts[name].append(...make().filter(Boolean));
  }
  function cell(x) {
    const dot = h('span', { class: 'now-dot', 'aria-hidden': 'true' }, h('i')), db = h('span', { class: 'now-db' });
    const el = h('div', { class: 'now-cell', role: 'listitem' }, dot, h('b', { text: nameOf(x.c) }), db);
    return { el, set(y, send) {
      el.setAttribute('class', `now-cell ${look(y)}`);
      el.style.setProperty('--f', String(force(y, send)));
      said(db, y.on === false ? (send === 'on' ? 'Ne joue pas' : '—') : y.db == null ? '—' : dbText(y.db));
    } };
  }
  const ME = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="8" r="3.4"/><path d="M5 20c.6-4 3.4-6 7-6s6.4 2 7 6"/></svg>';
  const tags = (items, cls) => h('div', { class: `now-tags ${cls}` }, items.map((e) => h('span', { text: e.label })));
  function drawDetail(s) {
    if (!body || !s) return;
    const live = App.status === 'connected' && s.power === true;
    if (testBtn) testBtn.disabled = !live || !s.levels;
    if (!live) {
      part('head', 'off', () => [h('p', { text: "L'ampli est en veille ou n'est plus connecté." })]);
      for (const p of ['room', 'fx']) part(p, 'off', () => []);
      return;
    }
    const r = read(s), line = N.modeLine(s.mode, App.meta.glossary), sig = s.signalAudio || signalText(s.audio), name = App.inputName(s.input), modeName = App.modeName(s.mode);
    part('head', [name, sig, modeName, line, volOf(s)], () => [
      h('div', { class: 'now-head' }, h('span', { class: 'now-src', 'aria-hidden': 'true', html: srcIcon(name) }),
        h('div', { class: 'now-what' }, h('b', { text: name }), h('small', { text: sig === '—' ? 'Source' : sig })),
        h('div', { class: `now-level ${s.mute ? 'muted-now' : ''}` }, h('b', { text: volOf(s) }), h('small', { text: 'Volume général' }))),
      s.mode ? h('div', { class: 'now-mode' }, h('small', { text: "Mode d'écoute" }), h('b', { text: modeName }), line ? h('p', { text: line }) : null) : null]);

    const p = N.plan(r.list), drawn = p.rows.flat().filter((x) => x && x !== 'me'), quiet = r.send === 'on' ? p.rest : [], maybe = r.send === 'on' && drawn.some((x) => x.on === null);
    part('room', [r.send, maybe, drawn.map((x) => [x.c, nameOf(x.c)]), quiet.map((x) => nameOf(x.c))], () => {
      cells = {};
      return [h('h4', { text: 'Enceintes qui reçoivent du son' }),
        r.send === null ? h('p', { class: 'muted', text: "Cet ampli n'indique pas quelles enceintes jouent." }) : SEND[r.send] ? h('p', { class: 'now-alert', text: SEND[r.send] }) : null,
        drawn.length ? h('div', { class: 'now-room', role: 'list' }, p.rows.flat().map((x) => (x === 'me' ? h('span', { class: 'now-me', 'aria-hidden': 'true', html: ME }) : x ? (cells[x.c] = cell(x)).el : h('span')))) : null,
        maybe ? h('p', { class: 'muted', text: "En gris : l'ampli ne confirme pas que cette enceinte reçoit du son." }) : null,
        quiet.length ? h('p', { class: 'muted' }, 'Ne jouent pas dans ce mode (ou absentes) :', ' ', ...quiet.flatMap((x, i) => [i ? ', ' : null, h('span', { text: nameOf(x.c) })])) : null,
        drawn.length ? h('p', { class: 'muted', text: "Niveau envoyé = volume général + niveau de l'enceinte. Il suit tes réglages, pas les passages forts ou faibles du son." }) : null];
    });
    for (const x of drawn) cells[x.c]?.set(x, r.send);

    const g = N.groups(effectRows(s).map((e) => ({ ...e, best: App.bestModeFor(e.want) })));
    part('fx', [g, g.off.map((x) => x.best && App.modeName(x.best))], () => (g.on.length + g.off.length + g.unknown.length ? [
      h('h4', { text: 'Réglages et leur effet maintenant' }),
      g.on.length ? h('div', { class: 'now-fx ok' }, h('p', { text: 'Ils agissent sur le son' }), tags(g.on, 'ok')) : null,
      ...g.off.map((x) => h('div', { class: 'now-fx none' }, tags(x.items, 'none'), h('p', { text: x.why }),
        x.best ? h('button', { class: 'btn small', type: 'button', text: `Passer en « ${App.modeName(x.best)} »`, onclick: () => App.cmd('modeSet', x.best) }) : null)),
      g.unknown.length ? h('div', { class: 'now-fx' }, h('p', { text: "L'ampli ne dit pas s'ils agissent" }), tags(g.unknown, ''), ...g.unknown.filter((e) => e.why).map((e) => h('p', { class: 'muted', text: e.why }))) : null] : []));
  }
  // Fenêtre qui monte de la barre sur un téléphone (style.css, data-look)
  $('#dlg').addEventListener('close', () => { const d = $('#dlg'); if (!d.open) delete d.dataset.look; });
  function openDetail() {
    const d = $('#dlg'); d.innerHTML = ''; d.dataset.look = 'now';
    const parts = { head: h('div'), room: h('div'), fx: h('div') };
    const box = h('div', { class: 'help-body now-detail' }, parts.head, parts.room, parts.fx);
    body = { parts }; keys = {};
    testBtn = h('button', { class: 'btn', type: 'button', text: 'Tester les enceintes', onclick: () => App.testSpeakers() });
    d.append(h('h3', { text: 'En ce moment' }), box, h('div', { class: 'actions' }, testBtn, h('button', { class: 'btn', type: 'button', autofocus: true, text: 'Fermer', onclick: () => d.close() })));
    d.onclose = () => { if (!d.open) body = null; };
    drawDetail(App.state); if (!d.open) d.showModal(); ask();
  }
  App.showNow = openDetail;

  App.on('render', (s) => { drawBar(s); drawDetail(s); if (s) confirmAsked(s); });

  /* --- signal relu tant que l'écran est affiché : la plupart des amplis n'annoncent pas un changement --- */
  // fetch et non App.api : un essai manqué n'est pas une erreur à montrer
  function ask() {
    if (document.hidden || App.demo || App.reading || App.status !== 'connected' || App.state?.power !== true || !App.state.audio) return;
    fetch('/api/signal', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }).catch(() => {});
  }
  setInterval(ask, POLL_MS);

  /* --- test des enceintes, une par une --- */
  // Aucune commande réseau connue ne lance le bruit de test de l'ampli : c'est le son en cours qui sert. Le moteur garde les
  // niveaux d'origine et les remet, même après une coupure (voir /api/solo).
  let stopTest = null;
  const EXTENDED = /^(EXT(ENDED|\.)? ?STEREO|ALL ?CH(ANNEL)?S?\.? ?STEREO)/i;
  App.testSpeakers = function testSpeakers() {
    stopTest?.();
    App.emit('speakerTest');
    const d = $('#dlg'), box = h('div', { class: 'help-body' }), actions = h('div', { class: 'actions' });
    body = null; d.innerHTML = ''; d.dataset.look = 'now';
    d.append(h('h3', { text: 'Tester les enceintes' }), box, actions);
    const orig = App.state?.mode, all = App.modeIds().find((id) => EXTENDED.test(App.modeName(id)) && App.modeFitsSignal(id) !== false && !modeRefused(id));
    let over = false, solo = false, swapped = false, results = [];
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    const until = async (ok, ms) => { for (let t = 0; t < ms && !over; t += 100) { if (ok()) return true; await sleep(100); } return !over && ok(); };
    const button = (text, onclick, kind = '') => h('button', { class: `btn ${kind}`, type: 'button', text, onclick });
    const show = (parts, buttons) => { box.innerHTML = ''; box.append(...parts); actions.innerHTML = ''; actions.append(...buttons); };
    const P = (text, cls = '') => h('p', { class: cls, text });
    // Niveaux et mode remis ; une seule fois, quel que soit le chemin (fin, fermeture, appli masquée, page quittée)
    function restore(leaving = false) {
      if (solo) {
        solo = false;
        if (leaving && !window.PIONEER_NATIVE?.native) navigator.sendBeacon?.('/api/solo', new Blob([JSON.stringify({ restore: true })], { type: 'application/json' }));
        else App.api('/api/solo', { restore: true }).catch(() => {});
      }
      if (swapped) { swapped = false; if (App.state?.mode === all && orig) App.cmd('modeSet', orig); }
    }
    stopTest = (leaving) => { if (over) return; over = true; stopTest = null; restore(leaving); };
    const quit = () => { stopTest?.(); if (d.open) d.close(); };

    function intro() {
      const useAll = h('input', { type: 'checkbox', checked: true }), r = read();
      show([
        P("Lance d'abord une musique ou un film, à un volume normal. L'appli met chaque enceinte en avant l'une après l'autre : les autres baissent au minimum, sans se taire tout à fait."),
        SEND[r.send] ? P(SEND[r.send], 'now-alert') : null,
        all && all !== orig ? h('label', { class: 'row', style: 'gap:8px;flex-wrap:nowrap' }, useAll, h('span', { text: "Faire jouer toutes les enceintes pendant le test. Sans cela, celles que le mode d'écoute n'utilise pas ne sont pas testées." })) : null,
        P("À la fin, ou si tu arrêtes, tes niveaux et ton mode d'écoute reviennent comme avant.", 'muted'),
      ].filter(Boolean), [button('Annuler', quit), button('Commencer', () => start(all && all !== orig && useAll.checked), 'primary')]);
    }
    async function start(swap) {
      if (!App.levelsReady()) return;
      if (App.state.mute) { App.toast('Le son est coupé : remets-le avant le test', true); return; }
      show([P('Préparation…', 'muted')], [button('Arrêter', quit)]);
      if (swap) {
        swapped = true; App.cmd('modeSet', all);
        if (await until(() => App.state.mode === all, 5000)) { await sleep(1800); ask(); await sleep(900); }
      }
      // Niveaux d'un essai précédent encore en cours de remise : le moteur refuserait le suivant
      await until(() => !App.state.soloRestoring, 15000);
      if (over) return;
      const list = N.testList(App.state, chans());
      if (!list.length) { show([P("L'ampli n'envoie de son à aucune enceinte. Lance une musique, puis recommence.", 'now-alert')], [button('Fermer', quit, 'primary')]); return; }
      step(list, 0);
    }
    async function step(list, i) {
      if (i >= list.length) { summary(); return; }
      const c = list[i], idx = chans().indexOf(c), sub = N.SUBS.has(c);
      const next = (a) => { results.push([c, a]); step(list, i + 1); };
      const wait = P("L'ampli prépare cette enceinte…", 'muted');
      const answers = [button("Je l'entends", () => next('yes'), 'primary'), button('Trop faible', () => next('weak')), button('Rien entendu', () => next('no'))];
      for (const b of answers) b.disabled = true;
      show([h('p', { class: 'test-count muted', text: `Enceinte ${i + 1} sur ${list.length}` }), h('p', { class: 'test-name' }, nameOf(c)),
        P(sub ? "Écoute les basses : un son grave et sourd, sans voix. Il faut un passage qui en contient." : 'Approche-toi de cette enceinte : elle doit jouer plus fort que toutes les autres.'), wait,
        h('div', { class: 'test-answers' }, answers)], [button('Arrêter', quit)]);
      solo = true;
      try { await App.api('/api/solo', { index: idx }); } catch { solo = false; quit(); return; }
      if (over) return;
      // Prêt quand l'ampli a redit les niveaux demandés ; au plus 15 s (son menu les retient parfois une dizaine de secondes)
      const ready = await until(() => { const l = App.state?.levels; return !!l && l[idx] >= 50 && l.every((v, k) => v == null || k === idx || v <= 26); }, 15000);
      if (over) return;
      wait.textContent = ready ? 'Tu peux écouter.' : "L'ampli n'a pas confirmé tous les niveaux : le résultat est à prendre avec prudence.";
      for (const b of answers) b.disabled = false;
    }
    function summary() {
      restore(); over = true; stopTest = null;
      const SAID = { yes: 'Entendue', weak: 'Trop faible', no: 'Rien entendu' };
      show([
        P(results.every(([, a]) => a === 'yes') ? "Toutes les enceintes testées jouent. Tes réglages sont remis comme avant." : 'Voici quoi vérifier. Tes réglages sont remis comme avant.'),
        h('ul', { class: 'test-list' }, results.map(([c, a]) => h('li', { class: a === 'yes' ? 'ok' : 'blocked' }, h('span', { class: 'mark', 'aria-hidden': 'true', text: a === 'yes' ? '✓' : '!' }),
          h('div', {}, h('b', { text: nameOf(c) }), h('small', { text: SAID[a] }), N.advice(c, a) ? h('p', { text: N.advice(c, a) }) : null)))),
      ], [button('Recommencer', () => App.testSpeakers()), button('Fermer', quit, 'primary')]);
    }
    d.onclose = () => { stopTest?.(); };
    intro();
    if (!d.open) d.showModal();
  };
  App.on('status', (x) => { if (x.status !== 'connected' && stopTest) { stopTest(); $('#dlg').close(); } });
  document.addEventListener('visibilitychange', () => { if (document.hidden && stopTest) { stopTest(); $('#dlg').close(); } });
  window.addEventListener('pagehide', () => stopTest?.(true));
})();

if (typeof module !== 'undefined') module.exports = { SoundNowCore };
