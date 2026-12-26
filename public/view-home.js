'use strict';
// Vues : Accueil (afficheur, volume, entrées, mode), Zone 2, Radio.

const SIGNALS = ['ANALOG', 'ANALOG', 'ANALOG', 'PCM', 'PCM', 'DOLBY DIGITAL', 'DTS', 'DTS-ES Matrix', 'DTS-ES Discrete', 'DTS 96/24',
  'DTS 96/24 ES Matrix', 'DTS 96/24 ES Discrete', 'MPEG-2 AAC', 'WMA9 Pro', 'DSD→PCM', 'HDMI THROUGH', 'DOLBY DIGITAL PLUS', 'DOLBY TrueHD',
  'DTS EXPRESS', 'DTS-HD Master Audio', 'DTS-HD High Resolution', ...Array(6).fill('DTS-HD High Resolution'), 'DTS-HD Master Audio',
  'DSD', 'Dolby Atmos', 'Dolby Atmos (DD+)', 'Dolby Atmos (TrueHD)'];
// Fichiers et services réseau (codes 64 à 72, modèles récents)
Object.assign(SIGNALS, { 64: 'MP3', 65: 'WAV', 66: 'WMA', 67: 'MPEG-4 AAC', 68: 'FLAC', 69: 'ALAC', 70: 'AIFF', 71: 'DSD (USB-DAC)', 72: 'Spotify' });
const FREQS = { 0: '32 kHz', 1: '44.1 kHz', 2: '48 kHz', 3: '88.2 kHz', 4: '96 kHz', 5: '176.4 kHz', 6: '192 kHz', 32: '2.8 MHz', 33: '5.6 MHz' };   // point décimal, comme les dB et l'afficheur de l'ampli
const PQLS = { 1: 'PQLS 2ch', 2: 'PQLS Multi Surround', 3: 'PQLS Bitstream' };   // noms de Pioneer, comme les signaux
const signalText = (a) => {
  if (!a) return '—';
  let t = `${SIGNALS[+a.signal] || 'Signal ' + a.signal} · ${FREQS[+a.freq] || ''}`.trim().replace(/·\s*$/, '');
  // Modèles récents : format de sortie (fréquence / résolution) et PQLS
  if (a.outFreq !== undefined && FREQS[+a.outFreq]) t += ` → ${FREQS[+a.outFreq]}${a.outBits ? ` / ${a.outBits} bits` : ''}`;
  if (PQLS[a.pqls]) t += ` · ${PQLS[a.pqls]}`;
  return t;
};

/* ---------- Aides ---------- */
function inputIcon(name) {
  if (/TUNER|RADIO/i.test(name)) return 'radio';
  if (/TV|SAT|CBL|HDMI|MHL/i.test(name)) return 'tv';
  if (/BD|DVD|DVR|CD|PHONO|TAPE/i.test(name)) return 'disc';
  if (/USB|iPod|ADAPTER|NETWORK|MEDIA|H\.M\.G|FAVOR/i.test(name)) return 'usb';
  return 'plug';
}
// Entrées proposées pour une zone : celles du récepteur que la zone accepte (toutes si aucune ne correspond).
// Ampli eISCP avec fiche NRI : celles que la fiche donne à cette zone (state.zoneInputs), moins les entrées masquées.
const zoneInputs = (zid) => {
  const own = App.state?.zoneInputs?.[zid];
  if (Array.isArray(own)) { const hidden = new Set(App.hiddenInputs()); return own.filter((id) => !hidden.has(id)).sort(); }
  // Sources que la zone a refusées sur ce modèle (voir le refus « 53ZEA » → E06 dans core.js)
  const no = App.unsupported({ z2: 'ZS', z3: 'ZT', hdz: 'ZEA' }[zid]).map((n) => String(n).padStart(2, '0'));
  const all = App.inputIds().filter((id) => !no.includes(id)), ok = all.filter((id) => Zones.SOURCES[zid].includes(id));
  return ok.length ? ok : all;
};

/* ---------- Cadran de volume ---------- */
function VolumeDial(onChange) {
  const C = 100, R = 78, START = 135, SWEEP = 270;
  const MAXf = () => App.volScale().max, ZEROf = () => App.volScale().zero;   // échelle propre à chaque modèle
  const pt = (deg, r = R) => { const a = (deg * Math.PI) / 180; return [C + r * Math.cos(a), C + r * Math.sin(a)]; };
  const arc = (a0, a1) => { const [x0, y0] = pt(a0), [x1, y1] = pt(a1); return `M${x0} ${y0} A${R} ${R} 0 ${a1 - a0 > 180 ? 1 : 0} 1 ${x1} ${y1}`; };
  const track = S('path', { d: arc(START, START + SWEEP), fill: 'none', stroke: 'var(--line2)', 'stroke-width': 12, 'stroke-linecap': 'round' });
  const val = S('path', { fill: 'none', stroke: 'var(--accent)', 'stroke-width': 12, 'stroke-linecap': 'round' });
  const zero = S('line', { stroke: 'var(--muted)', 'stroke-width': 2 });
  const cap = S('line', { stroke: 'var(--bad)', 'stroke-width': 3, 'stroke-linecap': 'round' });
  const knob = S('circle', { r: 11, fill: '#fff', stroke: 'var(--accent)', 'stroke-width': 4, style: 'cursor:grab;filter:drop-shadow(0 2px 5px rgba(0,0,0,.5))' });
  const big = S('text', { x: C, y: C + 4, 'text-anchor': 'middle', 'font-size': 30, 'font-weight': 700 });
  const sub = S('text', { class: 'sub', x: C, y: C + 24, 'text-anchor': 'middle', 'font-size': 10 });
  const lab = S('text', { class: 'sub', x: C, y: C - 26, 'text-anchor': 'middle', 'font-size': 10 }, 'VOLUME');
  const svg = S('svg', { viewBox: '0 0 200 200', class: 'dial' }, track, val, zero, cap, knob, lab, big, sub);
  // `known` : l'ampli a annoncé son volume. Tant que ce n'est pas le cas, le bouton ne se saisit pas : il serait à une
  // position sans rapport avec le volume réel, et le déplacer enverrait ce niveau-là à l'ampli.
  let value = 0, dragging = false, max = 161, muted = false, known = false, epoch = 0;
  // Cadence d'envoi : une consigne retenue (110 ms) ne part que si le volume est resté connu depuis. Liaison reprise
  // entre-temps : le geste est abandonné (`epoch` change), sa dernière consigne partait quand même vers l'ampli.
  const send = throttle((v, at) => { if (at === epoch) onChange(v); }, 110);
  const ang = (v) => START + (v / MAXf()) * SWEEP;
  const tick = (el, v, r0, r1) => { const [x0, y0] = pt(ang(v), r0), [x1, y1] = pt(ang(v), r1); el.setAttribute('x1', x0); el.setAttribute('y1', y0); el.setAttribute('x2', x1); el.setAttribute('y2', y1); };
  function draw() {
    val.setAttribute('d', known && value > 0 ? arc(START, ang(value)) : '');
    val.setAttribute('stroke', muted ? 'var(--muted)' : 'var(--accent)');
    const [kx, ky] = pt(ang(value)); knob.setAttribute('cx', kx); knob.setAttribute('cy', ky);
    knob.style.display = known ? '' : 'none';
    tick(zero, ZEROf(), R - 11, R + 11); tick(cap, Math.min(max, MAXf()), R - 11, R + 11);
    big.textContent = known ? App.volText(value).replace(' dB', '') : '—'; sub.textContent = !known ? '' : muted ? 'MUTE' : `dB · réf ${value}`;
  }
  // Le bouton tourne de ce dont le doigt tourne, depuis l'endroit où il a été saisi : `turn` est sa position en degrés
  // sur la graduation, sans butée (négative avant le minimum, au-delà de SWEEP après le maximum). Passé une butée, le
  // bouton y reste et ne repart que lorsque le doigt est revenu. Avant, le volume suivait la position du doigt : passer
  // par le bas, où il n'y a pas de graduation, le faisait sauter du minimum à la limite de sécurité, et saisir le
  // bouton par son bord le déplaçait de 5 dB au premier tremblement.
  // Près du centre l'angle ne veut plus rien dire (quelques pixels y valent un demi-tour : du minimum, le volume sautait
  // de 60 dB), et un saut d'un coup non plus (doigt passé d'un côté à l'autre entre deux événements). Ces mouvements ne
  // comptent pas : le bouton reste où il est et reprend la rotation du doigt une fois celui-ci revenu vers la graduation.
  const NEAR = 40, JUMP = 60;       // rayon sans effet (la graduation est à 78), écart maximal d'un seul événement en degrés
  let moved = false, grabbed = 0;   // moved : le doigt a vraiment changé la valeur depuis la prise (grabbed)
  let turn = 0, lastA = 0, lastFar = true, owner;   // owner : le doigt qui tient le bouton ; un autre, posé ailleurs, ne compte pas
  const pointerAt = (e) => {
    const r = svg.getBoundingClientRect(), x = ((e.clientX - r.left) / r.width) * 200 - C, y = ((e.clientY - r.top) / r.height) * 200 - C;
    return { a: (Math.atan2(y, x) * 180) / Math.PI, far: Math.hypot(x, y) >= NEAR };
  };
  function fromEvent(e) {
    const p = pointerAt(e), d = ((p.a - lastA + 540) % 360) - 180;   // écart depuis le dernier point, par le plus court chemin
    if (p.far && lastFar && Math.abs(d) <= JUMP) turn += d;
    lastA = p.a; lastFar = p.far;
    return clamp(Math.round((clamp(turn, 0, SWEEP) / SWEEP) * MAXf()), 0, Math.min(max, MAXf()));
  }
  // On ne démarre qu'en saisissant le bouton : évite un saut brutal de volume sur un simple clic. Ailleurs sur la
  // molette, le doigt fait défiler la page (voir grabOnly).
  const onKnob = (p) => {
    if (!known) return false;
    const r = svg.getBoundingClientRect(), [kx, ky] = pt(ang(value));
    return Math.hypot(((p.clientX - r.left) / r.width) * 200 - kx, ((p.clientY - r.top) / r.height) * 200 - ky) <= 24;
  };
  grabOnly(svg, onKnob);
  svg.addEventListener('pointerdown', (e) => {
    if (!onKnob(e)) return;
    dragging = true; moved = false; grabbed = value; owner = e.pointerId; lastA = pointerAt(e).a; lastFar = true; turn = (value / MAXf()) * SWEEP;
    svg.setPointerCapture(e.pointerId); e.preventDefault();
  });
  // Seul le doigt qui tient le bouton le lâche : un autre, posé puis levé ailleurs, mettait fin au réglage. Relâchement
  // jamais reçu (capture perdue, souris relâchée hors de la fenêtre) : la capture perdue ou une souris qui repasse sans
  // bouton enfoncé y mettent fin, sinon le simple survol du cadran continuait de régler le volume.
  const end = (e) => { if (!dragging || e.pointerId !== owner) return; dragging = false; if (known && moved) onChange(value); };
  svg.addEventListener('pointermove', (e) => {
    if (!dragging || e.pointerId !== owner) return;
    if (e.pointerType === 'mouse' && e.buttons === 0) { end(e); return; }   // souris seulement : un doigt posé n'a pas à dire « bouton enfoncé »
    // Doigt posé qui tremble : rien n'est envoyé. L'ancienne valeur repartait, et remontait le son si quelqu'un l'avait
    // baissé entre-temps avec la télécommande.
    const v = fromEvent(e);
    if (!moved && v === grabbed) return;
    moved = true; value = v; draw(); send(value, epoch);
  });
  for (const ev of ['pointerup', 'pointercancel', 'lostpointercapture']) svg.addEventListener(ev, end);
  // Molette : seulement si la souris s'est posée sur le bouton ; une page qu'on fait défiler en passant dessus
  // ne doit pas changer le volume (constaté en essai : −1 dB involontaire).
  // Hausse : 2 dB au plus par geste (crans à moins de 250 ms l'un de l'autre), et 1 dB environ par cran quelle que soit
  // l'échelle du modèle : un lancer de molette, ou l'élan d'un pavé tactile, montait le volume de 15 dB d'un coup.
  // La baisse reste immédiate.
  let restAt = 0, lastPageWheel = 0, lastWheel = 0, risen = 0;
  svg.addEventListener('pointerenter', () => { restAt = Date.now(); });
  svg.addEventListener('pointermove', () => { if (!restAt) restAt = Date.now(); });
  svg.addEventListener('pointerleave', () => { restAt = 0; });
  svg.addEventListener('wheel', (e) => {
    const now = Date.now();
    if (!known || !restAt || now - restAt < 500 || now - lastPageWheel < 400) { lastPageWheel = now; restAt = now; return; }
    if (!e.deltaY || e.ctrlKey) return;   // défilement horizontal ou pincement (zoom) du pavé tactile : pas un réglage de volume
    e.preventDefault();
    const dB = App.volScale().step, n = Math.max(1, Math.round(1 / dB));   // pas de l'ampli pour 1 dB environ
    if (now - lastWheel > 250) risen = 0;
    lastWheel = now;
    const up = e.deltaY < 0;
    if (up && risen && risen + n * dB > 2) return;   // échelle à gros pas : un pas par geste
    const next = clamp(value + (up ? n : -n), 0, Math.min(max, MAXf()));
    if (up) risen += (next - value) * dB;            // seule la hausse réelle compte : au plafond, un cran sans effet ne l'entame pas
    value = next; draw(); send(value, epoch); }, { passive: false });
  return {
    el: svg,
    set(v, m, cp) {
      max = cp; muted = m; known = v != null;
      // Volume redevenu inconnu (reconnexion) pendant qu'on tient le bouton : on lâche, rien n'est envoyé
      if (!known) { dragging = false; epoch++; }
      if (known && !(dragging && moved)) {
        // Volume changé ailleurs pendant que le doigt est posé : le geste partira de cette nouvelle valeur
        if (dragging && v !== value) { grabbed = v; turn = (v / MAXf()) * SWEEP; }
        value = v;
      }
      draw();
    },
    get dragging() { return dragging; },
  };
}

/* ---------- Accueil ---------- */
(function home() {
  const el = h('section', { class: 'view', 'data-view': 'home' });
  const l1 = h('div', { class: 'l1', text: '—' });
  const sigEl = h('span'), modeEl = h('span'), inEl = h('span');
  const lcd = h('div', { class: 'lcd' }, l1, h('div', { class: 'l2' }, inEl, modeEl, sigEl));
  const dial = VolumeDial((v) => App.cmd('volumeSet', v));
  const muteBtn = h('button', { class: 'btn', id: 'homeMute', html: icon('mute'), 'aria-label': 'Mute', onclick: () => App.cmd(App.state?.mute ? 'muteOff' : 'muteOn') });
  // Zones (selon le modèle) : petits boutons sous les touches de volume, pour les allumer ou les éteindre d'un appui
  const zoneStrip = ZoneStrip();
  // Minuterie de veille à portée de main (même réglage que dans Installation)
  const sleep = lazy(() => ParamRow('SAB', { compact: true }));
  const dialCard = h('div', { class: 'card' },
    lcd,
    h('div', { class: 'dial-wrap' }, dial.el),
    h('div', { class: 'vol-btns' },
      holdRepeat(h('button', { class: 'btn', text: '−', 'aria-label': 'Volume moins' }), 'volumeDown'),
      muteBtn,
      holdRepeat(h('button', { class: 'btn', text: '+', 'aria-label': 'Volume plus' }), 'volumeUp')),
    zoneStrip.el,
    h('p', { class: 'muted', style: 'text-align:center;margin:0;font-size:12px' }, 'Saisis le bouton blanc pour régler (limite de sécurité en rouge). Molette = ±1 dB.'),
    sleep.el);

  const tiles = h('div', { class: 'tiles' });
  const modeSel = h('select', { 'aria-label': 'Mode d\'écoute', onchange: (e) => { if (!e.target.value) return; App.noteModeChange(e.target.value); App.cmd('modeSet', e.target.value); } });
  // Ampli à commandes réduites : il n'accepte que l'équivalent des touches de sa télécommande, dont chaque appui passe au
  // mode suivant de la famille. Les trois premiers sont ceux de l'appli Pioneer, vérifiés sur des VSX-827 et VSX-528 (même
  // châssis que le VSX-828) ; l'ampli n'y répond que par un « R », sans dire le mode obtenu.
  const MODE_KEYS = [['0005', 'Auto / Direct'], ['0010', 'Standard'], ['0100', 'Surround avancé'], ['0001', 'Stéréo'], ['0200', 'Éco']];
  const modeKeys = h('div', { hidden: true },
    h('div', { class: 'chips' }, MODE_KEYS.map(([id, label]) => h('button', { class: 'chip', type: 'button', text: label, onclick: () => App.cmd('modeSet', id) }))),
    h('p', { class: 'muted', style: 'font-size:12px;margin:8px 0 0', text: 'Chaque appui passe au mode suivant, comme la touche de la télécommande.' }));
  const allModes = h('button', { class: 'btn small', text: 'Tous les modes', onclick: () => App.show('sound') });
  const modeCard = h('div', { class: 'card' }, h('header', {}, h('h2', { text: 'Mode d\'écoute' }), allModes), modeSel, modeKeys);
  const presetsRow = h('div', { class: 'chips' });
  const presetsCard = h('div', { class: 'card' }, h('header', {}, h('h2', { text: 'Presets' }), h('button', { class: 'btn small', text: 'Gérer', onclick: () => App.show('presets') })), presetsRow);
  const emph = lazy(() => EmphasisCard());
  // Une carte compacte par zone allumée (rien si éteinte ou absente)
  const zoneCards = ['z2', 'z3', 'hdz'].map((id) => ZoneQuickCard(Zones.def(id)));
  // Lecture : seulement pour les sources réseau, iPod/USB et Bluetooth (l'ampli pilote alors le lecteur)
  const media = (action) => App.api('/api/media', { action }).catch(() => {});
  // Icônes dessinées (les émojis ⏮ ▶ 🔁 changent d'aspect d'un téléphone à l'autre)
  const mbtn = (action, aria) => h('button', { class: 'btn', type: 'button', 'data-a': action, html: icon(action), 'aria-label': aria, title: aria, onclick: () => media(action) });
  // Amplis à commandes réduites : leurs touches de lecture s'arrêtent à ces cinq-là (voir MEDIA_CODES.PB)
  const BASIC_MEDIA = ['prev', 'play', 'pause', 'stop', 'next'];
  const mediaCard = h('div', { class: 'card', hidden: true }, h('header', {}, h('h2', { text: 'Lecture' })),
    h('div', { class: 'row wrap media-btns' },
      mbtn('prev', 'Précédent'), mbtn('rew', 'Retour rapide'), mbtn('play', 'Lecture'), mbtn('pause', 'Pause'),
      mbtn('stop', 'Stop'), mbtn('ff', 'Avance rapide'), mbtn('next', 'Suivant'),
      mbtn('repeat', 'Répétition'), mbtn('shuffle', 'Aléatoire')));
  // Tuner en écoute : l'écran Radio (stations mémorisées, fréquence) à portée. Un propriétaire de SC-LX88 touchait la
  // tuile TUNER en boucle, puis demandait à pouvoir rappeler ses stations.
  const radioBtn = h('button', { class: 'btn small', text: 'Radio', hidden: true, onclick: () => App.show('radio') });
  const inputCard = h('div', { class: 'card' }, h('header', {}, h('h2', { text: 'Entrée' }), radioBtn), tiles);
  // Téléphone : une seule colonne dans l'ordre d'usage (volume, entrée, presets, puis le reste). Les deux colonnes de
  // l'ordinateur s'empilaient : cadran, zones et emphase passaient avant l'entrée, à 1 870 px du haut de l'écran.
  const left = h('div', { class: 'stack' }), right = h('div', { class: 'stack' }), narrow = matchMedia('(max-width:900px)');
  const place = () => {
    const zones = zoneCards.map((c) => c.el);
    if (narrow.matches) left.append(dialCard, inputCard, mediaCard, presetsCard, modeCard, ...zones, emph.el);
    else { left.append(dialCard, ...zones, emph.el); right.append(presetsCard, inputCard, mediaCard, modeCard); }
    right.hidden = narrow.matches;
  };
  place(); narrow.addEventListener?.('change', place);
  el.append(h('div', { class: 'grid g2' }, left, right));

  let tilesKey = '', modesKey = '', presetsKey = '';
  function update(s) {
    // Ampli qui ne transmet pas le texte de son afficheur : on montre au moins l'entrée
    l1.textContent = s.power === false ? 'STANDBY' : s.display || (s.limited && s.input ? App.inputName(s.input) : '—');
    inEl.textContent = `IN ${App.inputName(s.input)}`; modeEl.textContent = App.modeName(s.mode); sigEl.textContent = (s.power !== false && [s.signalAudio, s.signalVideo].filter(Boolean).join(' · ')) || signalText(s.audio);
    dialCard.classList.toggle('standby', s.power === false);
    dial.set(s.volume, s.mute, App.meta.maxVolume);
    sleep.update(s);
    emph.update(s);
    zoneStrip.update(s);
    zoneCards.forEach((c) => c.update(s));
    muteBtn.classList.toggle('on', !!s.mute); muteBtn.setAttribute('aria-pressed', String(!!s.mute));   // état dit aussi aux lecteurs d'écran
    const ids = App.inputIds(), key = ids.join() + JSON.stringify(s.names);
    if (key !== tilesKey) {
      tilesKey = key; tiles.innerHTML = '';
      for (const id of ids) tiles.append(h('button', { class: 'tile', 'data-id': id, onclick: () => App.cmd('inputSet', id) }, h('span', { html: icon(inputIcon(App.inputName(id))) }), h('span', { text: App.inputName(id) })));
    }
    $$('.tile', tiles).forEach((t) => t.classList.toggle('active', t.dataset.id === s.input));
    radioBtn.hidden = !(s.power && s.input === '02' && App.views.radio?.available(s));
    mediaCard.hidden = !(s.power && App.meta.mediaSources?.[+s.input]);
    $$('button', mediaCard).forEach((b) => { b.hidden = !!s.limited && !BASIC_MEDIA.includes(b.dataset.a); });
    // Seuls les modes du modèle et compatibles avec le signal (stéréo / multicanal) sont proposés
    const ids2 = App.modeIds(s).filter((id) => id === s.mode || App.modeFitsSignal(id, s) !== false);
    const mk = ids2.join() + JSON.stringify(App.learned) + s.mode + s.model;
    if (mk !== modesKey) {
      modesKey = mk; modeSel.innerHTML = '';
      // Mode inconnu (l'ampli ne le dit pas) : ne pas afficher le premier de la liste comme s'il était actif
      if (!s.mode) modeSel.add(new Option('—', ''));
      for (const id of ids2) modeSel.add(new Option(App.modeName(id), id));
    }
    if (s.mode) modeSel.value = s.mode;
    modeSel.hidden = allModes.hidden = !!s.limited; modeKeys.hidden = !s.limited;
    // Découverte guidée : touches de mode vues sans effet sur ce modèle
    modeCard.hidden = !!s.limited && App.guidedVerdict?.('modes') === 'no';
    const pk = JSON.stringify(App.meta.presets.map((p) => p.id + p.name));
    if (pk !== presetsKey) {
      presetsKey = pk; presetsRow.innerHTML = '';
      if (!App.meta.presets.length) presetsRow.append(h('span', { class: 'muted', text: 'Aucun preset. Crée-en depuis l\'onglet Presets.' }));
      // Le preset est repris à l'appui : recapturé sous le même nom, le bouton gardait l'ancien contenu et l'alerte de
      // hausse du volume se calculait sur l'ancien volume
      for (const p of App.meta.presets) presetsRow.append(h('button', { class: 'chip', text: p.name, onclick: () => applyPreset(App.meta.presets.find((x) => x.id === p.id) || p) }));
    }
  }
  App.register('home', { el, update, title: 'Accueil', icon: 'home' });
})();

/* ---------- Boutons des zones, dans la carte du volume : un par zone que l'ampli possède, pour l'allumer ou l'éteindre ---------- */
// Avant, une zone éteinte n'apparaissait pas sur l'Accueil : il fallait passer par « Plus › Zones » pour l'allumer.
// Zone allumée : sa carte rapide (volume, mute, source) s'affiche plus bas. Zone sans réponse de l'ampli : pas de bouton.
function ZoneStrip() {
  const btns = Zones.DEFS.map((z) => {
    const state = h('small', { class: 'zone-state', text: '' });
    const b = h('button', { class: 'chip zone-chip', type: 'button', 'data-zone': z.id, hidden: true,
      onclick: () => App.cmd(App.state?.[z.id]?.power ? z.off : z.on) }, h('span', { text: z.title }), state);
    return { z, b, state };
  });
  const el = h('div', { class: 'chips zone-strip', role: 'group', 'aria-label': 'Zones', hidden: true }, btns.map((x) => x.b));
  return {
    el,
    update(s) {
      let any = false;
      for (const { z, b, state } of btns) {
        const p = s?.[z.id]?.power;
        b.hidden = p == null;
        if (b.hidden) continue;
        any = true;
        b.classList.toggle('active', p === true);
        b.setAttribute('aria-pressed', String(p === true));
        state.textContent = p ? 'allumée' : 'éteinte';
      }
      el.hidden = !any;
    },
  };
}

/* ---------- Carte d'une zone allumée sur l'Accueil : arrêt, volume, mute, source ---------- */
function ZoneQuickCard(z) {
  const volTxt = h('b', { class: 'mono', text: '—' });
  const mute = h('button', { class: 'btn', type: 'button', html: icon('mute'), 'aria-label': `${z.title} : mute`, title: 'Mute', onclick: () => App.cmd(App.state?.[z.id]?.mute ? z.muteOff : z.muteOn) });
  const sel = h('select', { 'aria-label': `Entrée ${z.title}`, onchange: (e) => App.cmd(z.input, e.target.value) });
  const levels = h('div', { class: 'vol-btns' },
    holdRepeat(h('button', { class: 'btn', type: 'button', text: '−', 'aria-label': `Volume ${z.title} moins` }), z.down),
    volTxt,
    holdRepeat(h('button', { class: 'btn', type: 'button', text: '+', 'aria-label': `Volume ${z.title} plus` }), z.up),
    mute);
  const card = h('div', { class: 'card zone-quick', hidden: true, 'data-zone': z.id },
    h('header', {}, h('h2', { text: z.title }), h('div', { class: 'row', style: 'gap:6px' },
      h('button', { class: 'btn small', type: 'button', text: 'Zones', onclick: () => App.show('zone2') }),
      h('button', { class: 'btn small', type: 'button', html: icon('power'), 'aria-label': `Éteindre ${z.title}`, title: `Éteindre ${z.title}`, onclick: () => App.cmd(z.off) }))),
    levels,
    sel);
  let selKey = '';
  return {
    el: card,
    update(s) {
      const zs = s[z.id] || {};
      card.hidden = zs.power !== true;
      if (card.hidden) return;
      levels.hidden = Zones.noLevel(z.id, s);
      volTxt.textContent = App.zoneText(zs.volume);
      mute.hidden = zs.mute == null; mute.classList.toggle('on', !!zs.mute); mute.setAttribute('aria-pressed', String(!!zs.mute));
      const ids = zoneInputs(z.id), k = ids.join() + JSON.stringify(s.names);
      if (k !== selKey) { selKey = k; sel.innerHTML = ''; for (const id of ids) sel.add(new Option(App.inputName(id), id)); }
      if (zs.input) sel.value = zs.input;
    },
  };
}

/* ---------- Zones (2 et 3 selon le modèle) ---------- */
(function zones() {
  const el = h('section', { class: 'view', 'data-view': 'zone2' });
  function ZoneCard(z) {
    const pw = h('input', { type: 'checkbox', 'aria-label': `${z.title} : alimentation`, onchange: () => App.cmd(pw.checked ? z.on : z.off) });
    const mt = h('input', { type: 'checkbox', 'aria-label': `${z.title} : mute`, onchange: () => App.cmd(mt.checked ? z.muteOn : z.muteOff) });
    const vol = h('input', { type: 'range', min: 0, max: 81, value: 0, 'aria-label': `Volume ${z.title}` });
    const volTxt = h('b', { text: '—' });
    const sel = h('select', { 'aria-label': `Entrée ${z.title}`, onchange: (e) => App.cmd(z.input, e.target.value) });
    let dragging = false, selKey = '', epoch = 0;   // epoch : change quand le volume de la zone redevient inconnu
    const sendVol = throttle((v, at) => { if (at === epoch) App.cmd(z.vol, v); }, 120);
    const stray = grabThumb(vol);
    vol.addEventListener('input', () => { if (stray()) { rangeFill(vol); return; } dragging = true; const cap = Zones.ceiling(App.meta); if (+vol.value > cap) vol.value = cap; rangeFill(vol); volTxt.textContent = App.zoneText(+vol.value); sendVol(+vol.value, epoch); });
    vol.addEventListener('change', () => { dragging = false; });
    // Tonalité de la zone 2 (modèles récents seulement)
    const tone = z.id === 'z2' ? (() => {
      const sw = h('input', { type: 'checkbox', 'aria-label': 'Tonalité zone 2', onchange: () => App.cmd(sw.checked ? 'z2ToneOn' : 'z2ToneOff') });
      const mk = (label, cmd) => { const r = h('input', { type: 'range', min: -6, max: 6, step: 1, value: 0, 'aria-label': label }); const v = h('b', { text: '—' }); const send = throttle((n) => App.cmd(cmd, n), 140);
        r.addEventListener('input', () => { rangeFill(r); v.textContent = `${r.value > 0 ? '+' : ''}${r.value} dB`; send(+r.value); });
        return { r, v, row: h('div', { class: 'stack' }, h('div', { class: 'row between' }, label, v), r) }; };
      const b = mk('Graves', 'z2BassSet'), t = mk('Aigus', 'z2TrebleSet');
      const note = h('p', { class: 'muted', style: 'margin:0;font-size:12px', hidden: true });
      let said = null;
      const toggle = h('label', { class: 'switch' }, sw, h('i'));
      const box = h('div', { class: 'stack', hidden: true }, h('div', { class: 'row between' }, h('b', { text: 'Tonalité' }), toggle), b.row, t.row, note);
      return { box, update(s) { const has = s.z2.tone !== null; box.hidden = !has; if (!has) return; sw.checked = !!s.z2.tone;
        toggle.hidden = s.protocol === 'eiscp';
        // Réglage refusé par l'ampli : dit ici tant que rien n'a changé (configuration d'enceintes, valeur acceptée…)
        const refusal = Zones.toneNote(App.z2ToneRefused, s, App.meta);
        if (!refusal) App.z2ToneRefused = null;
        if (refusal !== said) { said = refusal; note.hidden = !refusal; note.textContent = refusal || ''; }
        const lim = s.z2.toneScale === 'old' ? 6 : 10;
        for (const x of [b, t]) if (+x.r.max !== lim) { x.r.min = -lim; x.r.max = lim; }
        if (s.z2.bass != null) { b.r.value = s.z2.bass; rangeFill(b.r); b.v.textContent = `${s.z2.bass > 0 ? '+' : ''}${s.z2.bass} dB`; }
        if (s.z2.treble != null) { t.r.value = s.z2.treble; rangeFill(t.r); t.v.textContent = `${s.z2.treble > 0 ? '+' : ''}${s.z2.treble} dB`; } } };
    })() : null;
    const muteRow = h('label', { class: 'param' }, h('div', {}, 'Mute'), h('span', { class: 'switch' }, mt, h('i')));
    const volRow = h('div', { class: 'stack' }, h('div', { class: 'row between' }, 'Volume', volTxt), vol,
      h('div', { class: 'row' }, holdRepeat(h('button', { class: 'btn', type: 'button', text: '−', 'aria-label': `Volume ${z.title} moins` }), z.down), holdRepeat(h('button', { class: 'btn', type: 'button', text: '+', 'aria-label': `Volume ${z.title} plus` }), z.up)));
    const card = h('div', { class: 'card' },
      h('header', {}, h('h2', { text: z.title })),
      h('label', { class: 'param' }, h('div', {}, 'Alimentation'), h('span', { class: 'switch' }, pw, h('i'))),   // le libellé bascule aussi
      muteRow, volRow,
      h('label', { class: 'stack' }, h('span', { class: 'muted', text: 'Entrée' }), sel),
      tone ? tone.box : null);
    return {
      el: card,
      update(s) {
        const zs = s[z.id] || {};
        card.hidden = zs.power == null;
        pw.checked = !!zs.power; mt.checked = !!zs.mute;
        muteRow.hidden = volRow.hidden = Zones.noLevel(z.id, s);
        const zmax = Zones.scale(App.meta).max;
        if (+vol.max !== zmax) vol.max = zmax;   // échelle propre au modèle
        // Volume de la zone inconnu (autre récepteur, liaison reprise) : le curseur gardait l'ancienne valeur, et un petit
        // geste envoyait à l'ampli un volume absolu proche de celle-ci. Il reste inactif, sans valeur affichée, tant que
        // l'ampli n'a pas dit ce volume (« − » et « + » restent utilisables) ; une consigne retenue par la cadence ne part pas.
        const heard = zs.volume != null;
        if (!heard) { dragging = false; epoch++; volTxt.textContent = '—'; }
        vol.disabled = !heard;
        if (!dragging && heard) { vol.value = zs.volume; rangeFill(vol); volTxt.textContent = App.zoneText(zs.volume); }
        const ids = zoneInputs(z.id), k = ids.join() + JSON.stringify(s.names);
        if (k !== selKey) { selKey = k; sel.innerHTML = ''; for (const id of ids) sel.add(new Option(App.inputName(id), id)); }
        if (zs.input) sel.value = zs.input;
        tone?.update(s);
      },
    };
  }
  const cards = Zones.DEFS.map(ZoneCard);
  el.append(h('div', { class: 'grid g2' }, cards.map((c) => c.el)),
    h('p', { class: 'muted', id: 'zoneNote', style: 'font-size:12px' }));
  function update(s) {
    cards.forEach((c) => c.update(s));
    $('#zoneNote', el).textContent = s.z3.power === null ? "Zone 3 : non prise en charge par ce modèle (aucune réponse de l'ampli)." : '';
  }
  App.register('zone2', { el, update, title: 'Zones', icon: 'zone', available: (s) => App.caps(s).zone2 || App.caps(s).zone3 || App.caps(s).hdzone });
})();

/* ---------- Radio ---------- */
(function radio() {
  const el = h('section', { class: 'view', 'data-view': 'radio' });
  const freq = h('div', { class: 'freq', text: '—' });
  const presetTxt = h('b', { text: '—' });
  let cls = store.get('radioClass', 'A');
  const seg = h('div', { class: 'seg bank' });
  const band = h('div', { class: 'seg' }, h('button', { type: 'button', 'data-b': 'FM', text: 'FM', onclick: () => App.cmd('tunerBandFm') }), h('button', { type: 'button', 'data-b': 'AM', text: 'AM', onclick: () => App.cmd('tunerBandAm') }));
  const grid = h('div', { class: 'tiles', style: 'grid-template-columns:repeat(auto-fill,minmax(92px,1fr))' });
  for (const c of 'ABCDEFG') seg.append(h('button', { 'data-c': c, type: 'button', text: c, onclick: () => { cls = c; store.set('radioClass', c); update(App.state); } }));
  const direct = h('input', { placeholder: 'Fréquence : 101.5 ou 1008', inputmode: 'decimal', 'aria-label': 'Fréquence à syntoniser', autocomplete: 'off' });
  const go = (e) => {
    e?.preventDefault();
    const v = parseFloat(String(direct.value).replace(',', '.'));
    const band = v >= 76 && v <= 108 ? 'FM' : v >= 500 && v <= 1700 ? 'AM' : null;
    if (!band) { App.toast('Saisis une fréquence FM (76 à 108 MHz) ou AM (500 à 1700 kHz)', true); direct.focus(); return; }
    App.markWrite(); App.api('/api/tune', { freq: v, band }).then(() => App.toast(`Syntonisation ${band} ${v}…`)).catch(() => {});
  };
  // Ampli à commandes réduites : l'écran reste proposé, mais rien ne revient de l'ampli
  const blind = h('p', { class: 'muted', hidden: true, style: 'margin:0;font-size:12px', text: "Cet ampli n'indique ni la fréquence ni la mémoire en cours. Les commandes partent sans confirmation." });
  // Commandes que l'ampli refuse hors de l'entrée TUNER : inactives tant qu'il n'y est pas, le bouton d'accès mis en avant
  const toTuner = h('button', { class: 'btn small', type: 'button', text: 'Passer sur TUNER', onclick: () => App.cmd('inputSet', '02') });
  const stepBtn = (text, name) => h('button', { class: 'btn', type: 'button', text, onclick: () => App.cmd(name) });
  const freqDown = stepBtn('◀ Fréq', 'tunerFreqDown'), freqUp = stepBtn('Fréq ▶', 'tunerFreqUp'), presetDown = stepBtn('◀ Preset', 'tunerPresetDown'), presetUp = stepBtn('Preset ▶', 'tunerPresetUp');
  const goBtn = h('button', { class: 'btn', text: 'Aller à' });
  const tunerOnly = [...$$('button', band), freqDown, freqUp, direct, goBtn, presetDown, presetUp];
  const namesNote = h('p', { class: 'muted', style: 'margin:0;font-size:12px', text: 'Les noms viennent du récepteur. Pour mémoriser une station, utilise la face avant ou la télécommande.' });
  el.append(h('div', { class: 'grid g2' },
    h('div', { class: 'card' },
      h('header', {}, h('h2', { text: 'Tuner' }), toTuner),
      blind, freq,
      h('div', { class: 'row', style: 'justify-content:center' }, band),
      h('div', { class: 'row', style: 'justify-content:center' },
        freqDown, freqUp),
      h('form', { class: 'row', onsubmit: go }, direct, goBtn),
      h('div', { class: 'row', style: 'justify-content:center' },
        presetDown, h('span', {}, 'Preset ', presetTxt), presetUp)),
    h('div', { class: 'card' }, h('header', {}, h('h2', { text: 'Mémoires' }), seg), grid, namesNote)));
  let gridKey = '';
  function update(s) {
    if (!s) return;
    blind.hidden = !s.limited;
    seg.hidden = namesNote.hidden = !!s.limited;
    const away = !App.onTuner(s);
    for (const c of tunerOnly) c.disabled = away;
    toTuner.classList.toggle('primary', away);
    freq.textContent = s.tuner.freq == null ? '—' : s.tuner.band === 'FM' ? `${s.tuner.freq.toFixed(2)} MHz` : `${s.tuner.freq} kHz`;
    $$('button', band).forEach((b) => b.classList.toggle('active', b.dataset.b === s.tuner.band));
    presetTxt.textContent = s.tuner.preset || '—';
    $$('button', seg).forEach((b) => b.classList.toggle('active', b.dataset.c === cls));
    // Reconstruit seulement si quelque chose a changé : un bouton remplacé entre l'appui et le relâchement perd le clic.
    const gk = cls + s.tuner.preset + JSON.stringify(s.tuner.names) + !!s.limited;
    if (gk === gridKey) return;
    gridKey = gk; grid.innerHTML = '';
    // Amplis à commandes réduites : 30 mémoires numérotées, sans classes (liste relevée sur un VSX-1022, même famille)
    if (s.limited) {
      for (let n = 1; n <= 30; n++) grid.append(h('button', { type: 'button', class: 'station', text: String(n), 'aria-label': `Preset ${n}`, onclick: () => App.cmd('tunerPreset', String(n).padStart(2, '0')) }));
      return;
    }
    for (let n = 1; n <= 9; n++) {
      const id = `${cls}${String(n).padStart(2, '0')}`, name = s.tuner.names[`${cls}${n}`];
      grid.append(h('button', { type: 'button', class: `station ${name ? 'has' : ''} ${s.tuner.preset === id ? 'active' : ''}`, onclick: () => App.cmd('tunerPreset', id) }, `${cls}${n}`, h('small', { text: name || '—' })));
    }
  }
  // Commandes réduites : l'ampli ne dit rien de sa radio, l'écran reste proposé sauf si la découverte guidée l'a vue sans effet
  App.register('radio', { el, update, title: 'Radio', icon: 'radio', available: (s) => App.caps(s).tuner || (App.caps(s).limited && App.guidedVerdict?.('radio') !== 'no') });
})();
