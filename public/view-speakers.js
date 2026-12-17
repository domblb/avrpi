'use strict';
// Vue Enceintes : salle interactive, état des canaux (AST), niveaux (ILV), emphase par glisser-déposer, écoute isolée.
// Enceinte (ou point d'écoute) visée par un appui en (x, y), en unités du plan : la plus proche, à moins de `radius` ou de
// son propre disque. Sur un téléphone le plan fait ~300 px de large : les disques (12 à 25 px) étaient trop petits pour un
// doigt ; deux voisines se partagent la zone commune, la plus proche gagne et aucune ne devient inaccessible.
function spkPick(x, y, spots, radius) {
  let best = null, bd = Infinity;
  for (const s of spots) { const d = Math.hypot(s.x - x, s.y - y); if (d <= Math.max(radius, s.r || 0) && d < bd) { best = s; bd = d; } }
  return best;
}
(function speakers() {
  const el = h('section', { class: 'view', 'data-view': 'speakers' });
  const W = 600, H = 520, LISTENER = { x: 300, y: 285 };
  const DEFAULT_POS = {
    FL: [150, 110], C: [300, 78], FR: [450, 110], FWL: [78, 205], FWR: [522, 205], SL: [62, 300], SR: [538, 300],
    SBL: [150, 440], SB: [300, 468], SBR: [450, 440], FHL: [220, 160], FHR: [380, 160], SW: [48, 52],
    TML: [205, 262], TMR: [395, 262], TRL: [215, 368], TRR: [385, 368], SW2: [552, 52],
  };
  // Enceintes de plafond et second caisson : montrés seulement quand l'ampli a donné leur niveau (la plupart des modèles
  // ne les ont pas). Ils étaient absents de cette vue, mais « Tous à 0 dB » les remettait à zéro.
  const EXTRA = new Set(['TML', 'TMR', 'TRL', 'TRR', 'SW2']);
  const SMALL = new Set(['FHL', 'FHR', 'FWL', 'FWR', 'TML', 'TMR', 'TRL', 'TRR']);
  // Jamais d'après un bloc de niveaux unique (VSX-1021 : 17 valeurs, dont les dernières ne sont pas ces enceintes)
  const absent = (c, lv) => EXTRA.has(c) && (lv == null || App.state?.levelsMode !== 'CLV');
  let pos = { ...DEFAULT_POS, ...store.get('layout', {}) };
  let selected = 'FL', editLayout = false, emphasis = false, base = null, puck = { ...LISTENER }, draggingLevel = false;

  const chans = () => App.meta.channels;
  const idxOf = (c) => chans().indexOf(c);
  const dbOf = (v) => (v - 50) / 2;
  const fmtDb = (v) => `${dbOf(v) > 0 ? '+' : ''}${dbOf(v).toFixed(1)} dB`;

  /* --- salle --- */
  const svg = S('svg', { viewBox: `0 0 ${W} ${H}`, class: 'room', role: 'group', 'aria-label': 'Plan de la salle et des enceintes' });
  for (const r of [90, 170, 250]) svg.append(S('circle', { class: 'ring', cx: LISTENER.x, cy: LISTENER.y, r }));
  svg.append(S('text', { x: W / 2, y: 22, 'text-anchor': 'middle', 'font-size': 11, fill: 'var(--muted)', style: 'letter-spacing:.2em' }, 'AVANT'));
  svg.append(S('g', { transform: `translate(${LISTENER.x},${LISTENER.y})`, style: 'pointer-events:none' },
    S('circle', { r: 15, fill: 'var(--panel2)', stroke: 'var(--line2)', 'stroke-width': 2 }),
    S('circle', { r: 3, cy: -5, fill: 'var(--muted)' }), S('path', { d: 'M-8 6a9 7 0 0 0 16 0', fill: 'none', stroke: 'var(--muted)', 'stroke-width': 2 })));
  const links = S('g', { style: 'pointer-events:none' });
  svg.append(links);
  const nodes = {};
  function buildNodes() {
    for (const n of Object.values(nodes)) n.g.remove();
    for (const c of Object.keys(DEFAULT_POS)) {
      const r = SMALL.has(c) ? 17 : 22;
      const g = S('g', { class: 'spk', tabindex: 0, role: 'button', 'aria-label': App.meta.channelNames[c] || c },
        S('circle', { class: 'wave', r: 20, cx: 0, cy: 0 }), S('circle', { class: 'body', r }),
        S('text', { y: 4, ...(c.length > 2 ? { class: 'l3' } : {}) }, c), S('text', { class: 'lvl', y: r + 14 }, ''));
      g.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { selected = c; update(App.state); } });
      svg.append(g); nodes[c] = { g, r };
    }
  }
  const puckEl = S('g', { class: 'puck', style: 'display:none' }, S('circle', { r: 13 }), S('text', { y: 4 }, 'ÉCOUTE'));
  svg.append(puckEl);
  const toSvg = (e) => { const p = svg.createSVGPoint(); p.x = e.clientX; p.y = e.clientY; const q = p.matrixTransform(svg.getScreenCTM().inverse()); return { x: clamp(q.x, 20, W - 20), y: clamp(q.y, 30, H - 20) }; };

  /* --- glisser : enceintes (mode disposition) et point d'écoute (emphase) --- */
  let drag = null, moved = false;
  // Cible d'un appui : rayon de 30 px à l'écran (un carré de 40 px autour de chaque enceinte), quelle que soit l'échelle
  const spots = () => [...(puckEl.style.display === 'none' ? [] : [{ puck: true, x: puck.x, y: puck.y, r: 13 }]),
    ...Object.entries(nodes).filter(([, n]) => n.g.style.display !== 'none').map(([c, n]) => ({ c, x: pos[c][0], y: pos[c][1], r: n.r }))];
  const pick = (e) => {
    const m = svg.getScreenCTM(); if (!m) return null;
    const p = svg.createSVGPoint(); p.x = e.clientX; p.y = e.clientY; const q = p.matrixTransform(m.inverse());
    return spkPick(q.x, q.y, spots(), 30 / (m.a || 1));
  };
  // Le plan ne retient le doigt que sur ce qui se déplace : le point d'écoute, ou une enceinte en mode disposition
  grabOnly(svg, (p) => { const t = pick(p); return !!(t && (t.puck || editLayout)); });
  // Sur le disque même du point d'écoute : il est saisi sans calcul
  puckEl.addEventListener('pointerdown', (e) => { moved = false; drag = { puck: true }; svg.setPointerCapture(e.pointerId); e.preventDefault(); });
  svg.addEventListener('pointerdown', (e) => {
    if (drag?.puck) return;
    moved = false;
    const t = pick(e);
    if (t?.puck) drag = { puck: true }; else if (t && editLayout) drag = { c: t.c }; else return;
    svg.setPointerCapture(e.pointerId); e.preventDefault();
  });
  svg.addEventListener('click', (e) => { if (moved) return; const t = pick(e); if (t?.c) { selected = t.c; update(App.state); } });
  svg.addEventListener('pointermove', (e) => {
    if (!drag) return;
    moved = true;
    const p = toSvg(e);
    if (drag.puck) { puck = p; placePuck(); applyEmphasis(); }
    // Enceinte déplacée pendant que la balance dirigée est active : les niveaux suivent sa nouvelle place
    else { pos[drag.c] = [p.x, p.y]; placeNode(drag.c); applyEmphasis(); }
  });
  const endDrag = () => { if (drag?.c) store.set('layout', pos); drag = null; setTimeout(() => (moved = false), 0); };
  svg.addEventListener('pointerup', endDrag); svg.addEventListener('pointercancel', endDrag);

  const placeNode = (c) => { nodes[c].g.setAttribute('transform', `translate(${pos[c][0]},${pos[c][1]})`); };
  const placePuck = () => { puckEl.setAttribute('transform', `translate(${puck.x},${puck.y})`); };

  // Emphase : plus le point d'écoute est proche d'une enceinte, plus elle monte (±6 dB max, centrée sur la moyenne).
  // Seuls les canaux que la balance a changés (« touched ») partent de son instantané : les autres gardent leur niveau
  // du moment. Elle renvoyait tout l'instantané, et défaisait un réglage du caisson fait entre-temps.
  const sendLevels = throttle((vals, amp) => { if (sameAmp(amp, ampNow())) App.api('/api/levels', { values: vals }).catch(() => {}); }, 140);   // envoi retenu : jamais vers un autre ampli
  let touched = new Set();
  // La balance dirigée ne suit pas d'un ampli à l'autre : son point de retour (« base ») est celui de la pièce où elle
  // a été activée, et l'arrêter après un changement d'ampli écrivait ces niveaux-là sur le nouveau. Autre ampli, ou
  // autre modèle de démo : elle s'arrête sans rien écrire.
  const ampNow = () => ({ at: App.demo ? `demo ${App.demoProfile || ''}` : App.host || '', model: App.state?.model || '' });
  const sameAmp = (a, b) => !!a && a.at === b.at && (!a.model || !b.model || a.model === b.model);   // modèle pas encore redit (reconnexion) : même ampli jusqu'à preuve du contraire, mais un autre modèle à la même adresse est un autre ampli
  let baseFor = null;
  function movedAmp() {
    if (!emphasis || sameAmp(baseFor, ampNow())) return false;
    emphasis = false; base = null; touched = new Set(); emphToggle.checked = false; puckEl.style.display = 'none';
    return true;
  }
  function applyEmphasis() {
    if (movedAmp() || !emphasis || !base || !App.state?.levels) return;
    const act = Object.keys(pos).filter((c) => c !== 'SW' && c !== 'SW2' && idxOf(c) >= 0 && base[idxOf(c)] != null && isActive(c));
    if (!act.length) return;
    const dist = (c) => Math.hypot(pos[c][0] - puck.x, pos[c][1] - puck.y);
    const mean = act.reduce((a, c) => a + dist(c), 0) / act.length;
    const vals = [...App.state.levels];
    for (const c of act) {
      const off = clamp(((mean - dist(c)) / 110) * 6, -6, 6), i = idxOf(c), v = clamp(Math.round(base[i] + off * 2), 26, 74);
      // « Touché » : seulement une fois que la balance l'a vraiment déplacé. Une enceinte active restée à son niveau
      // garde celui du moment (réglé entre-temps au curseur ou sur l'ampli), ici comme à l'arrêt de la balance.
      if (v !== base[i]) touched.add(c);
      if (touched.has(c)) vals[i] = v;
    }
    sendLevels(vals, ampNow());
  }

  /* --- état d'un canal --- */
  const hasAudio = () => !!App.state?.audio;
  const isActive = (c) => { const a = App.state?.audio; const i = idxOf(c); return !!(a && i >= 0 && a.output[i]); };
  const isInput = (c) => { const a = App.state?.audio; const i = (App.meta.inputChannels || []).indexOf(c); return !!(a && i >= 0 && a.input[i]); };
  const flatLevels = () => Array((App.state?.levels || chans()).length).fill(50);
  const levelOf = (c) => { const l = App.state?.levels, i = idxOf(c); return l && i >= 0 ? l[i] : null; };

  /* --- panneau de détail --- */
  const dName = h('h3'), dBadges = h('div', { class: 'chips' });
  const dSlider = h('input', { type: 'range', min: 26, max: 74, step: 1, value: 50, 'aria-label': 'Niveau de l\'enceinte' });
  const dVal = h('b', { text: '—' });
  // Sous le plan (téléphone seulement, voir style.css) : enceinte choisie et son niveau, en texte de taille normale
  const capName = h('span'), capLvl = h('b', { class: 'mono' }), roomCap = h('p', { class: 'room-cap' }, capName, ' ', capLvl);
  const sendOne = throttle((c, v) => {
    if (!App.levelsReady()) return;
    const l = [...App.state.levels]; l[idxOf(c)] = v;
    App.state.levels = l; App.api('/api/levels', { values: l }).catch(() => {});
  }, 120);
  // Un appui sur la piste envoyait d'un coup jusqu'à ±12 dB : seul le bouton se saisit (le clavier reste libre)
  const strayLevel = grabThumb(dSlider);
  dSlider.addEventListener('input', () => { if (strayLevel()) { rangeFill(dSlider); return; } draggingLevel = true; rangeFill(dSlider); dVal.textContent = fmtDb(+dSlider.value); sendOne(selected, +dSlider.value); });
  dSlider.addEventListener('change', () => { draggingLevel = false; });
  const solo = h('button', { class: 'btn', text: 'Isoler (maintenir)', title: 'Maintiens appuyé : les autres canaux descendent au minimum' });
  const restoreSolo = () => App.api('/api/solo', { restore: true }).catch(() => {});
  // Sauvegarde Solo en attente : chaque choix vaut pour la sauvegarde et la liaison montrées (soloKey), que le moteur
  // vérifie de nouveau. Rien n'est envoyé à un autre ampli, rien n'est effacé sans confirmation.
  const soloAsk = async (body, title, text) => {
    const key = App.state?.soloKey;
    if (key && await confirmDialog(title, text)) App.api('/api/solo', { ...body, key }).catch(() => {});
  };
  const recover = h('button', { class: 'btn', hidden: true, text: 'Récupérer les niveaux avant Solo', onclick: () =>
    soloAsk({ recover: true }, 'Restaurer les niveaux ?', 'Identité non confirmée. Continue seulement si cet ampli est celui du dernier Solo.') });
  const forget = h('button', { class: 'btn danger', hidden: true, text: 'Oublier la sauvegarde Solo', onclick: () =>
    soloAsk({ discard: true }, 'Oublier la sauvegarde Solo ?', 'Les niveaux sauvegardés seront effacés. Les niveaux de cet ampli resteront inchangés.') });
  const SOLO_NOTES = {
    host: "Cette sauvegarde Solo appartient à un autre ampli.",
    plan: "Les canaux de cet ampli ne correspondent pas à la sauvegarde Solo.",
    pending: "Une sauvegarde Solo est en attente",
  };
  const soloNote = h('p', { class: 'muted', hidden: true, style: 'margin:0;font-size:12px' });
  let soloOn = false;
  // Refusé (remise en cours, sauvegarde en attente) : rien à relâcher, une seule alerte
  solo.addEventListener('pointerdown', (e) => { soloOn = true; solo.setPointerCapture(e.pointerId); App.api('/api/solo', { index: idxOf(selected) }).catch(() => { soloOn = false; }); });
  for (const ev of ['pointerup', 'pointercancel', 'lostpointercapture']) solo.addEventListener(ev, () => { if (soloOn) { soloOn = false; restoreSolo(); } });
  window.addEventListener('blur', () => { if (soloOn) { soloOn = false; restoreSolo(); } });
  // Appli passée en arrière-plan ou fermée bouton tenu : niveaux remis tout de suite. Dans l'APK, seul fetch atteint le
  // moteur (sendBeacon partait vers le serveur de fichiers de l'appli) ; sur le Web, sendBeacon survit à la fermeture.
  document.addEventListener('visibilitychange', () => { if (document.hidden && soloOn) { soloOn = false; restoreSolo(); } });
  window.addEventListener('pagehide', () => {
    if (!soloOn) return;
    soloOn = false;
    if (window.PIONEER_NATIVE?.native) restoreSolo();
    else navigator.sendBeacon?.('/api/solo', new Blob([JSON.stringify({ restore: true })], { type: 'application/json' }));
  });
  const detail = h('div', { class: 'card' },
    h('header', {}, dName, dBadges),
    h('div', { class: 'stack' }, h('div', { class: 'row between' }, h('span', { class: 'muted', text: 'Niveau du canal' }), dVal), dSlider,
      h('div', { class: 'row' }, h('button', { class: 'btn small', text: '0 dB', onclick: () => { dSlider.value = 50; dSlider.dispatchEvent(new Event('input')); dSlider.dispatchEvent(new Event('change')); } }), solo), soloNote, recover, forget),
    h('p', { class: 'muted', style: 'margin:0;font-size:12px', text: 'Niveaux au pas de 0,5 dB (±12 dB). Active = le canal reçoit du signal dans le mode d\'écoute actuel.' }));

  /* --- commandes de la vue --- */
  const emphToggle = h('input', { type: 'checkbox', onchange: () => {
    // Sans savoir quelles enceintes jouent, le point d'écoute n'aurait aucun effet : on le dit au lieu de ne rien faire
    if (movedAmp()) return;
    if (emphToggle.checked && !App.levelsReady()) { emphToggle.checked = false; return; }
    if (emphToggle.checked && !hasAudio()) { emphToggle.checked = false; App.toast("L'ampli n'a pas encore indiqué quelles enceintes jouent : réessaie dans un instant", true); return; }
    emphasis = emphToggle.checked;
    if (emphasis) { base = [...App.state.levels]; baseFor = ampNow(); touched = new Set(); puck = { ...LISTENER }; placePuck(); puckEl.style.display = ''; App.toast('Balance dirigée : glisse le point bleu, les niveaux changent en direct'); }
    else {
      puckEl.style.display = 'none';
      if (base) {
        const vals = [...(App.state?.levels || base)];
        for (const c of touched) vals[idxOf(c)] = base[idxOf(c)];
        App.api('/api/levels', { values: vals }).catch(() => {}); base = null; App.toast('Niveaux d\'origine rétablis');
      }
    }
  } });
  const editToggle = h('input', { type: 'checkbox', onchange: () => { editLayout = editToggle.checked; svg.style.cursor = editLayout ? 'move' : ''; App.toast(editLayout ? 'Glisse les enceintes pour les placer' : 'Disposition enregistrée'); } });
  const resetLayout = h('button', { class: 'btn small', text: 'Disposition par défaut', onclick: () => { pos = { ...DEFAULT_POS }; store.set('layout', {}); for (const c of Object.keys(nodes)) placeNode(c); } });
  const resetLevels = h('button', { class: 'btn small danger', text: 'Tous à 0 dB', onclick: async () => {
    if (App.levelsReady() && await confirmDialog('Remettre tous les niveaux à 0 dB ?', 'Tous les niveaux de canaux seront remis à zéro sur le récepteur.')) { base = null; emphToggle.checked = false; emphasis = false; puckEl.style.display = 'none'; App.api('/api/levels', { values: flatLevels() }); }
  } });
  const spkSeg = h('div', { class: 'seg' });
  const spkHint = h('small', { class: 'muted' });
  const table = h('table', { class: 'ctable' });
  const sscList = h('div', { class: 'chips' });

  el.append(
    h('div', { class: 'grid g-spk' },
      h('div', { class: 'stack' },
        h('div', { class: 'card' },
          h('header', {}, h('h2', { text: 'Salle d\'écoute' }), h('span', { class: 'badge', id: 'spkMode' })),
          svg, roomCap,
          h('div', { class: 'row between' },
            h('label', { class: 'row', style: 'gap:8px' }, h('span', { class: 'switch' }, emphToggle, h('i')), 'Balance dirigée (point d\'écoute)'),
            h('label', { class: 'row', style: 'gap:8px' }, h('span', { class: 'switch' }, editToggle, h('i')), 'Déplacer les enceintes'),
            resetLayout))),
      h('div', { class: 'stack' }, detail,
        h('div', { class: 'card' }, h('header', {}, h('h2', { text: 'Système d\'enceintes' }), spkHint), spkSeg),
        h('div', { class: 'card' }, h('header', {}, h('h2', { text: 'Niveaux' }), resetLevels), table))),
    h('div', { class: 'card', style: 'margin-top:16px' }, h('header', {}, h('h2', { text: 'Réglages système (SSC, lecture)' }), h('span', { class: 'muted', text: 'Écriture : voir Terminal, format « ccivv SSC »' })), sscList));

  let built = false, tableKey = '';
  App.on('meta', () => { built = false; tableKey = ''; spkSeg.innerHTML = ''; });
  function build() {
    if (built || !chans().length) return;
    built = true; buildNodes();
    for (const c of Object.keys(pos)) placeNode(c);
    placePuck();
  }

  function update(s) {
    build(); movedAmp();
    const a = s.audio;
    $('#spkMode', el).textContent = App.modeName(s.mode);
    for (const [c, { g }] of Object.entries(nodes)) {
      const act = isActive(c), lv = levelOf(c), off = a && !act;
      g.style.display = absent(c, lv) ? 'none' : '';
      g.classList.toggle('active', act); g.classList.toggle('sel', c === selected); g.classList.toggle('off', !!off);
      g.lastChild.textContent = lv == null ? '' : `${dbOf(lv) > 0 ? '+' : ''}${dbOf(lv).toFixed(1)}`;
    }
    const c = selected, lv = levelOf(c);
    // Deux nœuds de texte : le nom du canal (« Avant G ») est ainsi traduit seul
    const chName = App.meta.channelNames[c] || c;
    if (dName.dataset.ch !== c + chName) {
      dName.dataset.ch = c + chName;
      // replaceChildren : Chrome 86 et plus (WebView ancienne)
      for (const el of [dName, capName]) { el.textContent = ''; el.append(`${c} · `, chName); }
    }
    capLvl.textContent = lv == null ? '' : fmtDb(lv);
    dBadges.innerHTML = '';
    dBadges.append(h('span', { class: `badge ${isActive(c) ? 'ok' : ''}`, text: !a ? 'état inconnu' : isActive(c) ? 'sortie active' : 'inactive' }));
    if (isInput(c)) dBadges.append(h('span', { class: 'badge', text: 'dans le signal source' }));
    if (!draggingLevel && lv != null) { dSlider.value = lv; rangeFill(dSlider); dVal.textContent = fmtDb(lv); }
    const soloWhy = App.state.soloBlocked ? SOLO_NOTES[App.state.soloBlocked] || SOLO_NOTES.host : App.state.soloPending ? SOLO_NOTES.pending : '';
    recover.hidden = !App.state.soloPending || !!App.state.soloBlocked;
    forget.hidden = soloNote.hidden = !soloWhy;
    soloNote.textContent = soloWhy;
    // Remise des niveaux d'un Solo en cours (relecture jusqu'à une dizaine de secondes) : pas de nouveau Solo d'ici là
    solo.disabled = lv == null || !!soloWhy || !!App.state.soloRestoring; dSlider.disabled = lv == null;

    // Système d'enceintes (SPK)
    const sp = App.meta.params.SPK;
    if (sp) {
      if (!spkSeg.childElementCount) {
        for (const [v, label] of Object.entries(sp.options)) spkSeg.append(h('button', { 'data-v': v, text: label, onclick: () => App.set('SPK', v) }));
        spkHint.textContent = sp.hint || '';
      }
      $$('button', spkSeg).forEach((b) => b.classList.toggle('active', s.spk === +b.dataset.v));
    }
    // Tableau des canaux et SSC : reconstruits seulement quand leur contenu change (sinon un clic peut se perdre)
    const tk = JSON.stringify([s.levels, s.levelsMode, a?.output, s.ssc, App.meta.channelNames]);
    if (tk === tableKey) return;
    tableKey = tk;
    table.innerHTML = '';
    table.append(h('thead', {}, h('tr', {}, h('th', { text: 'Canal' }), h('th', { text: 'État' }), h('th', { text: 'Niveau' }))));
    const body = h('tbody');
    for (const ch of Object.keys(DEFAULT_POS)) {
      const l = levelOf(ch);
      if (absent(ch, l)) continue;
      const pick =() => { selected = ch; update(App.state); };
      body.append(h('tr', { tabindex: 0, onclick: pick, onkeydown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pick(); } } },
        h('td', {}, h('span', { class: `pill ${isActive(ch) ? 'on' : ''}` }), App.meta.channelNames[ch] || ch),
        h('td', { class: 'muted', text: !a ? '—' : isActive(ch) ? 'actif' : 'inactif' }),
        h('td', { class: 'mono', text: l == null ? '—' : fmtDb(l) })));
    }
    table.append(body);
    // SSC
    sscList.innerHTML = '';
    const ssc = Object.entries(s.ssc || {});
    if (!ssc.length) sscList.append(h('span', { class: 'muted', text: 'Aucune donnée (interrogation en cours…)' }));
    for (const [k, v] of ssc) sscList.append(h('span', { class: 'badge mono', text: `${k.slice(0, 2)}.${k.slice(2)} = ${String(v).padStart(2, '0')}` }));
  }
  // La disposition peut venir d'une sauvegarde restaurée : on la relit à chaque ouverture.
  const onShow = () => { pos = { ...DEFAULT_POS, ...store.get('layout', {}) }; if (built) for (const c of Object.keys(nodes)) placeNode(c); };
  App.register('speakers', { el, update, onShow, title: 'Enceintes', icon: 'speaker', available: (s) => App.caps(s).speakers });
})();
