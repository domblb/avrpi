'use strict';
// Carte « Voix et basses » : deux curseurs, comme la fenêtre Emphasis d'iControlAV (Dialogue = enceinte centrale,
// Bass = caisson), sans jargon. Refaite le 19 décembre : l'ancienne carte « Emphase » montrait cinq réglages techniques
// (Dialog Enhancement, centre, caisson, graves de tonalité, LFE) et sa scène « Dialogue » ne montait le centre que de
// 3 dB : les bruits restaient forts.
//   Voix   : enceinte centrale de −6 à +12 dB ; au-delà de +6 dB, les autres enceintes (pas le caisson) baissent de
//            la moitié du surplus, jusqu'à −3 dB : la voix ressort sans que le volume général grimpe.
//   Basses : caisson de −6 à +12 dB.
// Les curseurs partent du réglage de l'ampli au premier geste (souvent loin de 0 dB après MCACC : centre −12 dB vu sur
// un VSX-921) ; « Réglage d'origine » le rétablit. Valeurs en demi-dB, comme les niveaux de l'ampli (50 = 0 dB).

// Logique sans DOM (tests Node)
const EmphasisCore = (() => {
  const LO = 26, HI = 74, DUCK_FROM = 12;
  const BASS = new Set(['SW', 'SW2']);
  const lim = (v) => Math.max(LO, Math.min(HI, Math.round(v)));
  // Niveaux à écrire depuis le réglage d'origine ; une enceinte absente (null) le reste
  function levelsFor(base, channels, { voice = 0, bass = 0 }) {
    const duck = voice > DUCK_FROM ? Math.round((voice - DUCK_FROM) / 2) : 0;
    return base.map((v, i) => {
      if (v == null) return null;
      const c = channels[i];
      if (c === 'C') return lim(v + voice);
      if (BASS.has(c)) return lim(v + bass);
      return lim(v - duck);
    });
  }
  // Position des curseurs : écart entre l'ampli et le réglage d'origine retenu
  function offsets(levels, base, channels) {
    if (!base?.levels || !levels) return { voice: 0, bass: 0 };
    const d = (c) => { const i = channels.indexOf(c); return levels[i] != null && base.levels[i] != null ? levels[i] - base.levels[i] : 0; };
    return { voice: d('C'), bass: d('SW') };
  }
  // Un niveau a changé ailleurs depuis la dernière écriture de cette carte (onglet Enceintes, MCACC, façade). Une enceinte
  // encore à son niveau d'origine, ou à l'un des derniers niveaux écrits par la carte (tried), n'a pas changé ailleurs :
  // l'écriture a été coupée en route ou n'est pas finie. L'origine était alors oubliée, sans retour possible.
  // Origine hors des bornes (« 00 » d'une enceinte absente) : l'ampli ne rendra jamais la valeur écrite, elle ne dit rien.
  function changedElsewhere(levels, base) {
    if (!base?.set || !levels) return false;
    const own = [base.levels, base.set, ...(base.tried || [])].filter(Boolean);
    return levels.some((v, i) => v != null && base.set[i] != null && !(base.levels?.[i] < LO) && !own.some((l) => l[i] === v));
  }
  const isStereo = (mode, names) => /^stereo/i.test(String(names[mode] || ''));
  // Mode qui envoie la voix sur l'enceinte centrale, par ordre de préférence. fits(id) écarte ceux qui ne vont pas avec
  // le signal : Pro Logic et Standard refusés (E02) avec une source multicanal (VSX-80) ; Auto Surround la décode telle quelle.
  const FILM = [/PRO ?LOGIC.*MOVIE/i, /Dolby Surround/i, /Neural:X/i, /^STANDARD$/i, /^AUTO SURROUND$/i];
  function filmMode(ids, names, fits = () => true) {
    const ok = ids.filter((x) => fits(x) !== false);
    for (const re of FILM) { const id = ok.find((x) => re.test(String(names[x] || ''))); if (id) return id; }
    return null;
  }
  return { levelsFor, offsets, changedElsewhere, isStereo, filmMode, LO, HI };
})();

function EmphasisCard() {
  const E = EmphasisCore;
  const chans = () => App.meta.channels;
  const chIdx = (c) => chans().indexOf(c);
  const baseKey = () => `emphBase2:${App.state?.model || ''}`;
  const load = () => store.get(baseKey(), null);
  const save = (b) => store.set(baseKey(), b);
  store.set(`emphBase:${App.state?.model || ''}`, null);   // ancienne carte : réglage retenu sous un autre format
  const dbText = (v) => { const d = v / 2; return d === 0 ? '0 dB' : `${d > 0 ? '+' : ''}${Number.isInteger(d) ? d : d.toFixed(1)} dB`; };

  const off = { voice: 0, bass: 0 };
  let wroteAt = 0;   // dernière écriture de cette carte : une autre commande (volume…) ne retarde pas la relecture des niveaux
  // Valeur passée en argument : relue plus tard, elle pouvait avoir été remplacée par la réponse de l'ampli
  const write = throttle((o) => {
    if (!App.levelsReady()) return;
    const cur = App.state.levels;
    let b = load();
    if (!b) b = { levels: [...cur] };
    b.levels = b.levels.map((v, i) => v ?? cur[i]);   // enceinte lue depuis : son niveau actuel sert d'origine
    const l = E.levelsFor(b.levels, chans(), o);
    if (b.set) b.tried = [...(b.tried || []), b.set].slice(-6);
    b.set = l; save(b); wroteAt = Date.now();
    App.state.levels = l; App.markWrite();
    App.api('/api/levels', { values: l }).catch(() => {});
  }, 140);

  // Un curseur : titre, phrase simple, valeur, « moins / plus » sous la piste
  function Slider(key, title, hint) {
    const r = h('input', { type: 'range', min: -12, max: 24, step: 1, value: 0, 'aria-label': title, class: 'emph-range' });
    const val = h('b', { class: 'mono emph-val', text: '0 dB' });
    const extra = h('small', { class: 'emph-extra', hidden: true });
    let drag = false;
    const stray = grabThumb(r);
    r.addEventListener('input', () => {
      if (stray()) { rangeFill(r); return; }
      if (!App.levelsReady()) { r.value = off[key]; rangeFill(r); return; }
      drag = true; off[key] = +r.value; rangeFill(r); show(+r.value); write({ ...off });
    });
    r.addEventListener('change', () => { drag = false; });
    function show(v) { val.textContent = dbText(v); if (key === 'voice') extra.hidden = !(v > 12); }
    if (key === 'voice') extra.textContent = 'Les autres enceintes baissent un peu pour que les voix ressortent.';
    const el = h('div', { class: 'emph-row' },
      h('div', { class: 'row between', style: 'align-items:flex-start;flex-wrap:nowrap' }, h('div', {}, h('b', { text: title }), h('small', { text: hint })), val),
      r, h('div', { class: 'emph-scale muted' }, h('span', { text: 'moins' }), h('span', { class: 'emph-zero', text: '0' }), h('span', { text: 'plus' })), extra);
    return { el, set(v) { if (drag) return; off[key] = v; r.value = v; rangeFill(r); show(v); }, get dragging() { return drag; } };
  }
  const voice = Slider('voice', 'Voix', "Rend les dialogues plus clairs (monte l'enceinte du milieu)");
  const bass = Slider('bass', 'Basses', 'Plus ou moins de basses (caisson de basses)');

  // Mode Stéréo : la voix n'est pas envoyée à l'enceinte du milieu, le curseur Voix ne change rien
  let filmId = null;
  const filmBtn = h('button', { class: 'btn small', type: 'button', text: 'Passer en mode Film', onclick: () => { if (filmId) App.cmd('modeSet', filmId); } });
  const stereo = h('div', { class: 'conn-help emph-stereo', hidden: true },
    h('p', { text: "En mode Stéréo, la voix ne passe pas par l'enceinte du milieu : le curseur Voix n'a pas d'effet." }), filmBtn);

  const reset = h('button', { class: 'btn small', type: 'button', text: "Réglage d'origine", onclick: () => {
    const b = load();
    if (!b?.levels || !App.levelsReady()) return;
    const cur = App.state.levels, l = cur.map((v, i) => (b.levels[i] ?? v));
    save(null); off.voice = 0; off.bass = 0; voice.set(0); bass.set(0);
    App.state.levels = l; App.markWrite();
    App.api('/api/levels', { values: l }).catch(() => {});
  } });

  // Réglages de l'ampli qui vont dans le même sens, pour qui veut aller plus loin : libellés sans jargon
  const ath = ParamRow('ATH', { label: "Voix plus claires (traitement de l'ampli)", hint: "Flat = neutre ; Up 1 à 4 mettent la voix de plus en plus en avant. Sans effet en Direct et Pure Direct." });
  const lfe = ParamRow('ATM', { label: 'Explosions et grondements des films', hint: 'Baisse les effets de basses des films Dolby et DTS, sans toucher à la musique.' });
  const adv = h('details', { class: 'emph-adv' }, h('summary', { class: 'muted', text: 'Réglages avancés' }), ath.el, lfe.el);
  const waiting = h('p', { class: 'muted', style: 'margin:0;font-size:12px', text: 'Niveaux inconnus (interrogation en cours)' });
  const note = h('p', { class: 'muted', style: 'margin:0;font-size:12px', text: "Les curseurs partent de ton réglage actuel. « Réglage d'origine » le rétablit." });

  const el = h('div', { class: 'card' },
    h('header', {}, h('h2', { text: 'Voix et basses' }), reset),
    voice.el, stereo, bass.el, waiting, note, adv);

  return { el, update(s) {
    ath.update(s); lfe.update(s);
    const levels = s.levels, hasC = levels?.[chIdx('C')] != null, hasSW = levels?.[chIdx('SW')] != null;
    let b = load();
    // Niveau changé ailleurs (pas l'écho de nos propres écritures) : l'état actuel devient le réglage d'origine
    if (b && !voice.dragging && !bass.dragging && Date.now() - wroteAt > 4000 && E.changedElsewhere(levels, b)) {
      b = null; save(null);
    }
    const o = E.offsets(levels, b, chans());
    voice.set(o.voice); bass.set(o.bass);
    voice.el.hidden = !!levels && !hasC; bass.el.hidden = !!levels && !hasSW;
    waiting.hidden = !!levels;
    reset.disabled = !b;
    note.hidden = !levels || (!hasC && !hasSW);
    const ids = App.modeIds(s), names = Object.fromEntries(ids.map((id) => [id, App.modeName(id)]));
    filmId = E.filmMode(ids, names, (id) => App.modeFitsSignal(id, s));
    stereo.hidden = !hasC || !E.isStereo(s.mode, names); filmBtn.hidden = !filmId;
    adv.hidden = ath.el.hidden && lfe.el.hidden;
    el.hidden = !!levels && !hasC && !hasSW && adv.hidden;
  } };
}

if (typeof module !== 'undefined') module.exports = { EmphasisCore };
