'use strict';
// Carte « Voix et basses » : deux curseurs, comme la fenêtre Emphasis d'iControlAV (Dialogue = enceinte centrale,
// Bass = caisson), sans jargon. Refaite le 19 décembre : l'ancienne carte « Emphase » montrait cinq réglages techniques
// (Dialog Enhancement, centre, caisson, graves de tonalité, LFE) et sa scène « Dialogue » ne montait le centre que de
// 3 dB : les bruits restaient forts.
//   Voix   : enceinte centrale de −6 à +12 dB ; au-delà de +6 dB, les autres enceintes (pas le caisson) baissent de
//            la moitié du surplus, jusqu'à −3 dB : la voix ressort sans que le volume général grimpe.
//            Centre déjà proche de son maximum (+11 dB relevé le 27 décembre sur un VSX-921) : ce qu'il ne peut plus
//            monter, les autres enceintes et le caisson le baissent. Le curseur affichait +12 dB sans rien changer.
//   Basses : caisson de −6 à +12 dB, dans la course que l'ampli laisse.
// Le mode d'écoute décide si l'enceinte centrale joue : muette, le curseur Voix est désactivé et un mode Film proposé.
// Les curseurs partent du réglage de l'ampli au premier geste (souvent loin de 0 dB après MCACC : centre −12 dB vu sur
// un VSX-921) ; « Réglage d'origine » le rétablit. Valeurs en demi-dB, comme les niveaux de l'ampli (50 = 0 dB).

// Logique sans DOM (tests Node)
const EmphasisCore = (() => {
  const LO = 26, HI = 74, DUCK_FROM = 12;
  const BASS = new Set(['SW', 'SW2']);
  const lim = (v) => Math.max(LO, Math.min(HI, Math.round(v)));
  // Ce que le centre ne peut plus monter (déjà à son maximum), en demi-dB
  function overflow(base, channels, voice) {
    const c = base?.[channels.indexOf('C')];
    return c == null ? 0 : Math.max(0, c + voice - HI);
  }
  // Course utile d'un curseur : rien au-delà de ce que l'ampli accepte (la voix garde toute sa course vers le haut)
  function range(key, levels, channels) {
    const v = levels?.[channels.indexOf(key === 'voice' ? 'C' : 'SW')];
    if (v == null) return { min: -12, max: 24 };
    return { min: Math.min(0, Math.max(-12, LO - v)), max: key === 'voice' ? 24 : Math.max(0, Math.min(24, HI - v)) };
  }
  // Niveaux à écrire depuis le réglage d'origine ; une enceinte absente (null) le reste
  function levelsFor(base, channels, { voice = 0, bass = 0 }) {
    const over = overflow(base, channels, voice);
    const duck = Math.max(voice > DUCK_FROM ? Math.round((voice - DUCK_FROM) / 2) : 0, over);
    return base.map((v, i) => {
      if (v == null) return null;
      const c = channels[i];
      if (c === 'C') return lim(v + voice);
      if (BASS.has(c)) return lim(v + bass - over);
      return lim(v - duck);
    });
  }
  // Position des curseurs : écart entre l'ampli et le réglage d'origine retenu
  function offsets(levels, base, channels) {
    if (!base?.levels || !levels) return { voice: 0, bass: 0 };
    // Centre et caisson tels que la carte les a écrits : la position retenue vaut (le centre à son maximum ne la dit plus)
    const as = (c) => { const i = channels.indexOf(c); return i < 0 || levels[i] == null || levels[i] === base.set?.[i]; };
    if (base.off && as('C') && as('SW') && levels.some((v, i) => v !== base.levels[i])) return { ...base.off };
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
  // Même chose, enceinte par enceinte : une ou deux enceintes réglées ailleurs décalent seulement leur propre origine, la
  // voix et les basses gardent leur position. Tout oublier faisait du centre déjà monté la nouvelle origine, et « Réglage
  // d'origine » ne le rendait plus. Plus de deux (préréglage, nouvelle mesure MCACC) : null, l'état de l'ampli fait foi.
  // Centre ou caisson réglé lui-même ailleurs : cette valeur est voulue, elle devient le 0 de son curseur.
  function rebase(levels, base, channels) {
    if (!changedElsewhere(levels, base)) return base;
    const own = [base.levels, base.set, ...(base.tried || [])].filter(Boolean);
    const moved = levels.map((v, i) => i).filter((i) => levels[i] != null && base.set[i] != null && !(base.levels[i] < LO) && !own.some((l) => l[i] === levels[i]));
    if (moved.length > 2) return null;
    const b = { ...base, levels: [...base.levels], set: [...base.set], off: { voice: 0, bass: 0, ...base.off } };
    const C = channels.indexOf('C'), SW = channels.indexOf('SW');
    if (moved.includes(C)) { b.levels = levels.map((v, i) => (i === SW ? base.levels[i] : v ?? base.levels[i])); b.off.voice = 0; }
    if (moved.includes(SW)) { b.levels[SW] = levels[SW]; b.off.bass = 0; }
    for (const i of moved) { if (i !== C && i !== SW) b.levels[i] = lim(base.levels[i] + levels[i] - base.set[i]); b.set[i] = levels[i]; }
    return b;
  }
  // L'enceinte centrale porte-t-elle les voix ? « silent » : elle ne joue pas ; « all » : toutes les enceintes jouent la
  // même chose, la monter ne détache pas les voix ; null : oui, ou on ne sait pas. output : enceintes qui jouent, dites
  // par l'ampli (Direct, Pure Direct et Auto Surround coupent aussi le centre avec une source stéréo, vu dans les rapports).
  function voicePath(mode, names, output, channels) {
    if (/^(EXT(ENDED|\.)?|ALL ?CH(ANNEL)?S?\.?|\d ?CH) ?STEREO|^FULL MONO/i.test(String(names[mode] || ''))) return 'all';
    const plays = (c) => !!output?.[channels.indexOf(c)];
    if (plays('C')) return null;
    if (plays('FL') || plays('FR') || isStereo(mode, names)) return 'silent';
    return null;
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
  const WHY = {
    silent: "L'enceinte du milieu ne joue pas dans ce mode d'écoute : le réglage Voix n'aurait aucun effet.",
    all: "Dans ce mode d'écoute, toutes les enceintes jouent la même chose : les voix ne peuvent pas ressortir.",
  };
  return { levelsFor, overflow, range, offsets, changedElsewhere, rebase, isStereo, voicePath, filmMode, WHY, LO, HI };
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
    b.set = l; b.off = { ...o }; save(b); wroteAt = Date.now();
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
      App.emit('touched', { code: key });
      drag = true; off[key] = +r.value; rangeFill(r); show(+r.value); write({ ...off });
    });
    r.addEventListener('change', () => { drag = false; });
    function show(v) {
      val.textContent = dbText(v);
      if (key !== 'voice') return;
      const over = E.overflow(load()?.levels || App.state?.levels, chans(), v) > 0;
      extra.hidden = !(v > 12) && !over;
      extra.textContent = over ? "L'enceinte du milieu est au maximum : ce sont les autres qui baissent. Remonte le volume si besoin."
        : 'Les autres enceintes baissent un peu pour que les voix ressortent.';
    }
    const el = h('div', { class: 'emph-row' },
      h('div', { class: 'row between', style: 'align-items:flex-start;flex-wrap:nowrap' }, h('div', {}, h('b', { text: title }), h('small', { text: hint })), val),
      r, h('div', { class: 'emph-scale muted' }, h('span', { text: 'moins' }), h('span', { class: 'emph-zero', text: '0' }), h('span', { text: 'plus' })), extra);
    // Course utile de l'ampli : le 0 se déplace avec elle
    const limits = ({ min, max }) => {
      if (drag || (+r.min === min && +r.max === max)) return;
      r.min = min; r.max = max; el.style.setProperty('--zero', `${max > min ? (-min / (max - min)) * 100 : 50}%`); rangeFill(r);
    };
    return { el, limits, lock(on) { r.disabled = on; el.classList.toggle('off', on); }, set(v) { if (drag) return; off[key] = v; r.value = v; rangeFill(r); show(v); }, get dragging() { return drag; } };
  }
  const voice = Slider('voice', 'Voix', "Fait ressortir les dialogues (enceinte du milieu)");
  const bass = Slider('bass', 'Basses', 'Plus ou moins de basses (caisson de basses)');

  // Le mode d'écoute n'envoie pas les voix à l'enceinte du milieu (muette), ou envoie la même chose partout
  let filmId = null;
  const filmBtn = h('button', { class: 'btn small', type: 'button', text: 'Passer en mode Film', onclick: () => { if (filmId) App.cmd('modeSet', filmId); } });
  const why = h('p', {});
  const stereo = h('div', { class: 'conn-help emph-stereo', hidden: true }, why, filmBtn);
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
    stereo, voice.el, bass.el, waiting, note, adv);

  return { el, update(s) {
    ath.update(s); lfe.update(s);
    const levels = s.levels, hasC = levels?.[chIdx('C')] != null, hasSW = levels?.[chIdx('SW')] != null;
    let b = load();
    // Niveau changé ailleurs (pas l'écho de nos propres écritures) : son origine suit
    if (b && !voice.dragging && !bass.dragging && Date.now() - wroteAt > 4000 && E.changedElsewhere(levels, b)) {
      b = E.rebase(levels, b, chans()); save(b);
    }
    const from = b?.levels || levels;
    voice.limits(E.range('voice', from, chans())); bass.limits(E.range('bass', from, chans()));
    // Écriture en cours : l'ampli rend les niveaux un par un, le curseur revenait en arrière entre-temps
    const o = b?.off && Date.now() - wroteAt < 2500 ? b.off : E.offsets(levels, b, chans());
    voice.set(o.voice); bass.set(o.bass);
    voice.el.hidden = !!levels && !hasC; bass.el.hidden = !!levels && !hasSW;
    waiting.hidden = !!levels;
    reset.disabled = !b;
    note.hidden = !levels || (!hasC && !hasSW);
    const ids = App.modeIds(s), names = Object.fromEntries(ids.map((id) => [id, App.modeName(id)]));
    filmId = E.filmMode(ids, names, (id) => App.modeFitsSignal(id, s) !== false && !App.modeRefusedHere?.(id));
    const path = hasC && s.power !== false ? E.voicePath(s.mode, names, s.audio?.output, chans()) : null;
    if (path) why.textContent = E.WHY[path];
    stereo.hidden = !path; filmBtn.hidden = !filmId || filmId === s.mode;
    voice.lock(!!path);
    // Ampli sans aucun niveau « Up » : ce réglage n'a plus rien à offrir pour la voix
    if ([2, 3, 4, 5].every((v) => App.unsupported('ATH').includes(v))) ath.el.hidden = true;
    adv.hidden = ath.el.hidden && lfe.el.hidden;
    el.hidden = !!levels && !hasC && !hasSW && adv.hidden;
  } };
}

if (typeof module !== 'undefined') module.exports = { EmphasisCore };
