'use strict';
// Vues : Presets, Terminal, Réglages. + applyPreset (global, utilisé aussi par l'Accueil).

const FIELD_LABELS = {
  input: 'Entrée', mode: 'Mode d\'écoute', spk: 'Système d\'enceintes', params: 'Précision audio', levels: 'Niveaux des enceintes',
  eq: 'Égaliseur', tone: 'Tonalité (on/off)', bass: 'Graves', treble: 'Aigus', volume: 'Volume', mute: 'Mute', z2: 'Zone 2', tunerPreset: 'Station radio',
};

function describePreset(p) {
  const d = p.data, out = [];
  if (d.input) out.push(App.inputName(d.input));
  if (d.mode) out.push(App.modeName(d.mode));
  if (d.volume !== undefined) out.push(App.volText(d.volume));
  if (d.spk !== undefined) out.push(`SPK ${d.spk}`);
  if (d.levels) out.push('Niveaux'); if (d.eq) out.push('EQ'); if (d.params) out.push('Précision');
  if (d.tone !== undefined) out.push(d.tone ? 'Tonalité on' : 'Tonalité off');
  if (d.z2) out.push('Zone 2'); if (d.tunerPreset) out.push(`Radio ${d.tunerPreset}`); if (d.mute !== undefined) out.push(d.mute ? 'Mute' : 'Son');
  return out;
}

async function applyPreset(p) {
  // Écart compté en dB avec l'échelle du modèle (20 pas ne valent 10 dB qu'à 0,5 dB par pas). Volume actuel inconnu :
  // la hausse ne peut pas être mesurée, on demande en nommant le volume visé. Le volume annoncé est celui qui sera
  // réglé : le moteur plafonne celui du preset à la limite de sécurité.
  const eiscp = App.state?.protocol === 'eiscp';
  const cur = App.state?.volume, to = p.data.volume === undefined || (eiscp && (p.pendingVolume || !p.verifiedVolumes?.main)) ? undefined : Math.min(p.data.volume, App.meta.maxVolume ?? p.data.volume);
  const rise = (a, b) => Math.round((a - b) * 10) / 10;   // au dixième de dB : à 0,1 dB par pas, +10 dB se calculait 10,000000000000014
  const ask = [];
  if (to !== undefined && cur == null) ask.push(`Le volume actuel est inconnu. Le preset le réglera à ${App.volText(to)}.`);
  else if (to !== undefined && rise(App.volDb(to), App.volDb(cur)) > 10) ask.push(`Le volume passera de ${App.volText(cur)} à ${App.volText(to)} (+${rise(App.volDb(to), App.volDb(cur)).toFixed(1)} dB).`);
  // Zone 2 : même question, sauf si le preset l'éteint (il n'écrit alors pas son volume). Zone que l'appli croit éteinte,
  // preset sans consigne d'allumage : le volume est écrit quand même, la question se pose donc aussi. Son volume y est
  // plafonné par le moteur, comme l'autre.
  const z = p.data.z2, zs = App.state?.z2, zTo = z && z.volume != null && (!eiscp || p.verifiedVolumes?.z2) ? Math.min(z.volume, Zones.ceiling(App.meta)) : undefined;
  if (zTo !== undefined && z.power !== false) {
    const up = zs?.volume == null ? null : rise(Zones.db(zTo, App.meta), Zones.db(zs.volume, App.meta));
    if (up === null) ask.push(`Le volume actuel de la zone 2 est inconnu. Le preset le réglera à ${App.zoneText(zTo)}.`);
    else if (up > 10) ask.push(`Le volume de la zone 2 passera de ${App.zoneText(zs.volume)} à ${App.zoneText(zTo)} (+${up.toFixed(Number.isInteger(up) ? 0 : 1)} dB).`);
  }
  if (ask.length && !(await confirmDialog(`Appliquer « ${p.name} » ?`, ask))) return;
  try {
    const r = await App.api(`/api/presets/${encodeURIComponent(p.id)}/apply`);
    if (r.replaced) return;   // un autre preset appliqué entre-temps a pris la suite : c'est lui qui rend compte
    if (r.complete === false) App.toast(`« ${p.name} » appliqué en partie : connexion perdue. Applique-le de nouveau une fois reconnecté.`, true);
    // Sourdine que le preset devait retirer, gardée par le moteur : l'ampli n'a pas dit son volume, ou il l'a dit
    // au-dessus de celui du preset
    else if (r.volumeSkipped) App.toast('Volume ignoré. Recapture ce preset quand le volume est affiché.', true);
    else if (r.muteKept && r.volumeUnknown) App.toast(`« ${p.name} » appliqué, mais le son reste coupé : l'ampli n'a pas dit son volume.`, true);
    else if (r.muteKept) App.toast(`« ${p.name} » appliqué, mais le son reste coupé : le volume n'est pas descendu au niveau du preset.`, true);
    // Niveaux d'enceintes laissés de côté par le moteur : un niveau inconnu du preset comme de l'ampli (bloc ILV incomplet)
    else if (r.levelsSkipped) App.toast(`« ${p.name} » appliqué, sauf les niveaux des enceintes : l'ampli n'a pas dit tous ses niveaux.`, true);
    else App.toast(`« ${p.name} » appliqué · commandes envoyées : ${r.sent.length}`);
  } catch { /* toast déjà affiché */ }
}

// Ambiance prête à l'emploi (scenes.js) : envoie seulement les réglages que l'ampli connaît et qui diffèrent.
const scenePlan = (sc) => Scenes.plan(sc, App.state, App.meta, (c) => App.unsupported(c));
async function applyScene(sc) {
  // Autre valeur du même réglage demandée à l'instant et peut-être en attente d'une relance : celle-ci part aussi, sinon
  // l'ancienne revenait après elle (« Musique » choisie juste après « Dialogues clairs », relevé sur un SC-91)
  const todo = scenePlan(sc).filter((x) => x.from !== x.value || App.stillAsking(x.code, x.value));
  if (!todo.length) { App.toast(`« ${sc.name} » est déjà en place`); return; }
  // Seuls les réglages acceptés sont comptés. Connexion perdue : les suivants ne partiraient pas, l'ambiance n'est pas
  // annoncée appliquée ; un réglage refusé (déjà signalé) n'empêche pas les autres.
  let sent = 0;
  for (const x of todo) {
    App.noteAsked(x.code, x.value);
    try { await App.api('/api/set', { code: x.code, value: String(x.value), confirm: false }); sent++; }
    catch (e) {
      if (e.data?.offline) { App.toast(`« ${sc.name} » appliqué en partie : connexion perdue. Applique-le de nouveau une fois reconnecté.`, true); return; }
    }
  }
  if (sent) App.toast(`« ${sc.name} » appliqué · commandes envoyées : ${sent}`);
}

function presetDialog(existing) {
  const d = $('#dlg');
  const s = App.state || {};
  const avail = {
    input: !!s.input, mode: !!s.mode, spk: s.spk != null, params: Object.keys(s.params || {}).length > 0, levels: !!s.levels, eq: !!s.eq,
    tone: s.tone != null, bass: s.bass != null, treble: s.treble != null, volume: s.volume != null, mute: s.mute != null, z2: s.z2?.power != null, tunerPreset: !!s.tuner?.preset,
  };
  // Modifier un preset part de ce qu'il contient : les cases par défaut lui faisaient perdre son volume, ou changeaient
  // une simple courbe d'égaliseur en preset complet. Les cases par défaut ne servent qu'à un nouveau preset.
  const defaults = existing ? new Set(Object.keys(existing.data || {})) : new Set(['input', 'mode', 'spk', 'params', 'levels', 'eq', 'tone', 'bass', 'treble']);
  if (existing?.pendingVolume) defaults.add('volume');
  const name = h('input', { placeholder: 'ex. Film, Musique, Nuit…', maxlength: 40, value: existing?.name || '' });
  const checks = {};
  const rows = Object.entries(FIELD_LABELS).map(([f, label]) => {
    // Réglage que le preset contient et que l'ampli ne dit pas à cet instant (station de radio hors de l'entrée radio) :
    // la case reste cochée et le moteur garde la valeur enregistrée. Avant, elle était décochée d'office et recapturer
    // le preset la lui faisait perdre.
    const kept = !avail[f] && !!existing && existing.data?.[f] !== undefined;
    const cb = h('input', { type: 'checkbox', checked: defaults.has(f) && (avail[f] || kept), disabled: !avail[f] && !kept }); checks[f] = cb;
    let detail = '';
    if (avail[f]) {
      if (f === 'input') detail = App.inputName(s.input); else if (f === 'mode') detail = App.modeName(s.mode); else if (f === 'volume') detail = App.volText(s.volume);
      else if (f === 'bass' || f === 'treble') detail = `${s[f] > 0 ? '+' : ''}${s[f]} dB`; else if (f === 'tunerPreset') detail = s.tuner.preset;
    }
    return h('label', { class: 'check' }, cb, h('span', {}, label, detail ? h('small', { class: 'muted' }, ' · ', String(detail)) : null), !avail[f] ? h('small', { class: 'muted', text: kept ? ' (valeur enregistrée gardée)' : ' (indisponible)' }) : null);
  });
  d.innerHTML = '';
  d.append(h('h3', { text: existing ? `Modifier « ${existing.name} »` : 'Nouveau preset' }),
    h('p', { class: 'muted', style: 'margin-top:0', text: existing ? 'Renomme, ou recapture l\'état actuel avec les cases cochées.' : 'Capture l\'état actuel du récepteur. Coche ce que le preset doit restaurer.' }),
    h('label', { class: 'stack' }, h('span', { class: 'muted', text: 'Nom' }), name), h('div', { style: 'margin-top:10px' }, rows),
    h('p', { class: 'muted', style: 'font-size:12px', text: existing ? 'Le volume est plafonné par la limite de sécurité.' : 'Le volume n\'est pas coché par défaut ; il est plafonné par la limite de sécurité.' }),
    h('div', { class: 'actions' },
      h('button', { class: 'btn', text: 'Annuler', onclick: () => d.close() }),
      existing ? h('button', { class: 'btn', text: 'Renommer seulement', onclick: async () => { await App.api('/api/presets', { id: existing.id, name: name.value }); d.close(); } }) : null,
      h('button', { class: 'btn primary', text: existing ? 'Recapturer' : 'Créer', onclick: async () => {
        if (!name.value.trim()) { name.focus(); return; }
        const fields = Object.keys(checks).filter((f) => checks[f].checked);
        if (!fields.length) { App.toast('Coche au moins un réglage', true); return; }
        const result = await App.api('/api/presets', { id: existing?.id, name: name.value, fields });
        d.close();
        if (result.volumeSkipped) App.toast('Volume non mesuré. Recapture ce preset quand le volume est affiché.', true);
        else App.toast('Preset enregistré');
      } })));
  d.showModal(); name.focus();
}

(function presets() {
  const el = h('section', { class: 'view', 'data-view': 'presets' });
  const grid = h('div', { class: 'grid g3' });
  el.append(h('div', { class: 'row between', style: 'margin-bottom:16px' }, h('div', {}, h('h1', { text: 'Presets', style: 'font-size:22px' }), h('div', { class: 'muted', text: 'Des ambiances en un clic : entrée, mode, niveaux, égaliseur…' })),
    h('button', { class: 'btn primary', text: '+ Nouveau depuis l\'état actuel', onclick: () => presetDialog() })), grid);
  // Ambiances prêtes à l'emploi : ce que chacune règle sur cet ampli, à appliquer ou à copier dans ses presets
  const sceneGrid = h('div', { class: 'grid g3' });
  const sceneCard = h('div', { class: 'card', style: 'margin-top:16px', hidden: true },
    h('header', {}, h('h2', { text: 'Ambiances' }), h('span', { class: 'badge', text: "prêtes à l'emploi" })),
    h('p', { class: 'muted', style: 'margin:0;font-size:13px', text: 'Des réglages audio tout faits, limités à ce que ton ampli sait faire.' }), sceneGrid);
  el.append(sceneCard);
  let sceneKey = null;
  function renderScenes(s) {
    const plans = s ? Scenes.SCENES.map((sc) => [sc, scenePlan(sc)]).filter(([, p]) => p.length) : [];
    const key = plans.map(([sc, p]) => `${sc.id}:${p.map((x) => `${x.code}${x.value}${x.from}`).join()}`).join('|');
    if (key === sceneKey) return;
    sceneKey = key;
    sceneGrid.innerHTML = ''; sceneCard.hidden = !plans.length;
    for (const [sc, p] of plans) {
      const save = () => App.api('/api/presets', { name: I18N.t(sc.name), data: { params: Object.fromEntries(p.map((x) => [x.code, x.value])) } }).then(() => App.toast('Preset enregistré')).catch(() => {});
      sceneGrid.append(h('div', { class: 'scene' },
        h('div', { class: 'row between' }, h('b', { text: sc.name }), Scenes.isActive(p) ? h('span', { class: 'badge ok', text: 'en place' }) : null),
        h('p', { class: 'muted', text: sc.hint }),
        h('div', { class: 'chips' }, p.map((x) => h('span', { class: 'badge' }, x.label, ' ', h('b', { text: x.text })))),
        h('div', { class: 'row' }, h('button', { class: 'btn small primary', type: 'button', text: 'Appliquer', onclick: () => applyScene(sc) }),
          h('button', { class: 'btn small', type: 'button', text: 'Ajouter à mes presets', onclick: save }))));
    }
  }
  function render() {
    grid.innerHTML = '';
    if (!App.meta.presets.length) grid.append(h('div', { class: 'card', style: 'grid-column:1/-1;text-align:center' }, h('p', { class: 'muted', text: 'Aucun preset pour l\'instant. Règle ton récepteur comme tu veux, puis clique « Nouveau ».' })));
    for (const p of App.meta.presets) {
      grid.append(h('div', { class: 'card preset' },
        h('header', {}, h('h3', { text: p.name }), h('div', { class: 'row', style: 'gap:10px' },   // 10 px entre Modifier et Supprimer : pas d'appui sur le mauvais
          h('button', { class: 'icon-btn act', html: icon('settings'), title: 'Modifier', 'aria-label': 'Modifier', onclick: () => presetDialog(p) }),
          h('button', { class: 'icon-btn act', html: icon('trash'), title: 'Supprimer', 'aria-label': 'Supprimer', onclick: async () => { if (await confirmDialog(`Supprimer « ${p.name} » ?`, 'Cette action est définitive.')) App.api(`/api/presets/${encodeURIComponent(p.id)}`, {}, 'DELETE'); } }))),
        h('div', { class: 'chips' }, describePreset(p).map((t) => h('span', { class: 'badge', text: t }))),
        h('button', { class: 'btn primary', text: 'Appliquer', onclick: () => applyPreset(p) })));
    }
  }
  App.on('presets', () => { if (App.current === 'presets') render(); });
  App.on('meta', () => render());
  App.register('presets', { el, update: renderScenes, onShow: render, title: 'Presets', icon: 'star' });
})();

(function terminal() {
  const el = h('section', { class: 'view', 'data-view': 'terminal' });
  const log = h('pre', { id: 'log' }), input = h('input', { placeholder: 'Code brut : ?V   ·   050VL   ·   04FN   ·   ?ILV', 'aria-label': 'Code brut', autocomplete: 'off', spellcheck: 'false' });
  const history = []; let hi = 0;
  const add = (dir, text) => { const d = h('div', { class: dir }, `${dir === 'tx' ? '→' : '←'} ${text}`); log.append(d); while (log.childElementCount > 400) log.firstChild.remove(); if (App.current === 'terminal') log.scrollTop = log.scrollHeight; };
  App.on('log', (l) => add(l.dir, l.text));
  const form = h('form', { class: 'row', onsubmit: (e) => { e.preventDefault(); const v = input.value.trim(); if (!v) return; history.push(v); hi = history.length; App.send(v); input.value = ''; } }, input, h('button', { class: 'btn primary', text: 'Envoyer' }));
  input.addEventListener('keydown', (e) => { if (e.key === 'ArrowUp' && hi > 0) { input.value = history[--hi]; e.preventDefault(); } if (e.key === 'ArrowDown') { input.value = history[++hi] || ''; hi = Math.min(hi, history.length); } });
  el.append(h('div', { class: 'card' }, h('header', {}, h('h2', { text: 'Terminal' }), h('button', { class: 'btn small', text: 'Effacer', onclick: () => (log.innerHTML = '') })), form, log,
    h('p', { class: 'muted', style: 'margin:0;font-size:12px', text: 'Format Pioneer : valeur AVANT le code pour écrire (050VL, 1IS, 040201SSC), « ? » pour lire (?V, ?IS).' })));
  App.register('terminal', { el, update: () => {}, onShow: () => { log.scrollTop = log.scrollHeight; }, title: 'Terminal', icon: 'terminal' });
})();

(function system() {
  const el = h('section', { class: 'view', 'data-view': 'system' });
  const info = h('div', { class: 'stack' });
  const maxIn = h('input', { type: 'range', min: 60, max: 185, value: 161, 'aria-label': 'Sécurité volume' }); const maxTxt = h('b');
  const saveMax = pendingSave((v) => App.api('/api/config', { maxVolume: v }).then(() => App.toast('Limite enregistrée')));
  const strayMax = grabThumb(maxIn);
  maxIn.addEventListener('input', () => { if (strayMax()) { rangeFill(maxIn); return; } rangeFill(maxIn); maxTxt.textContent = App.volText(+maxIn.value); saveMax.push(+maxIn.value); });
  const delayIn = h('input', { type: 'range', min: 30, max: 500, step: 10, value: 80, 'aria-label': 'Délai entre commandes' }); const delayTxt = h('b', { class: 'mono', text: '80 ms' });
  const saveDelay = pendingSave((v) => App.api('/api/config', { commandDelay: v }).then(() => App.toast('Délai enregistré')));
  delayIn.addEventListener('input', () => { rangeFill(delayIn); delayTxt.textContent = `${delayIn.value} ms`; saveDelay.push(+delayIn.value); });
  const mkNum = (label, v, step) => h('input', { type: 'number', value: v, step, 'aria-label': label, title: label, style: 'width:90px' });
  const scMax = mkNum('Valeur maximale', 185, 1), scZero = mkNum('Valeur de 0 dB', 161, 1), scStep = mkNum('dB par pas', 0.5, 0.1);
  const applyScale = () => App.api('/api/config', { volumeScale: { max: +scMax.value, zero: +scZero.value, step: +scStep.value } }).then(() => App.toast('Échelle de volume enregistrée')).catch(() => {});
  // Échelle des zones secondaires : 0..81 (81 = 0 dB) sur tous les modèles documentés ; réglable si le tien diffère
  const zsMax = mkNum('Valeur maximale', 81, 1), zsZero = mkNum('Valeur de 0 dB', 81, 1), zsStep = mkNum('dB par pas', 1, 0.1);
  const applyZoneScale = (v) => App.api('/api/config', { zoneScale: v || { max: +zsMax.value, zero: +zsZero.value, step: +zsStep.value } }).then(() => App.toast('Échelle de volume des zones enregistrée')).catch(() => {});
  const zoneScaleRow = h('div', { class: 'stack', hidden: true },
    h('div', { class: 'row between' }, 'Échelle de volume des zones', h('button', { class: 'btn small', type: 'button', text: 'Standard Pioneer', onclick: () => applyZoneScale({ max: 81, zero: 81, step: 1 }) })),
    h('div', { class: 'row' }, zsMax, zsZero, zsStep, h('button', { class: 'btn small', type: 'button', text: 'Appliquer', onclick: () => applyZoneScale() })),
    h('p', { class: 'muted', style: 'margin:0;font-size:12px', text: "Zones 2 et 3 : valeur max, valeur de 0 dB et dB par pas. Standard : 81 · 81 · 1. La limite de sécurité s'applique aussi aux zones." }));
  // Échelles réglables pour les amplis classiques seulement : en eISCP le moteur garde les échelles standard (le pont y
  // convertit tout), une échelle saisie n'y changerait rien
  const volScaleRow = h('div', { class: 'stack' }, h('div', { class: 'row between' }, 'Échelle de volume', h('button', { class: 'btn small', type: 'button', text: 'Standard Pioneer', onclick: () => App.api('/api/config', { volumeScale: { max: 185, zero: 161, step: 0.5 } }).then(() => App.toast('Échelle standard rétablie')).catch(() => {}) })),
    h('div', { class: 'row' }, scMax, scZero, scStep, h('button', { class: 'btn small', type: 'button', text: 'Appliquer', onclick: applyScale })),
    h('p', { class: 'muted', style: 'margin:0;font-size:12px', text: "Valeur max de la commande de volume, valeur correspondant à 0 dB, et dB par pas. Standard : 185 · 161 · 0,5 (VSX récents)." }));
  // Touches de volume du téléphone : zone pilotée (seulement les zones que l'ampli a)
  const keyZone = h('select', { 'aria-label': 'Zone pilotée par les boutons de volume', style: 'max-width:200px', onchange: () => store.set('volumeKeysZone', keyZone.value) });
  const keyZoneRow = h('div', { class: 'param', hidden: true }, h('div', {}, 'Zone pilotée'), keyZone);
  let keyZoneKey = '';
  const theme = h('div', { class: 'seg' }, [['auto', 'Auto'], ['dark', 'Sombre'], ['light', 'Clair']].map(([v, l]) => h('button', { 'data-v': v, text: l, onclick: () => { store.set('theme', v); applyTheme(); refreshTheme(); window.syncThemeIcon?.(); } })));
  const langSel = LangSelect();
  const refreshTheme = () => $$('button', theme).forEach((b) => b.classList.toggle('active', b.dataset.v === store.get('theme', 'dark')));
  el.append(h('div', { class: 'grid g2' },
    h('div', { class: 'card' }, h('header', {}, h('h2', { text: 'Récepteur' })), info,
      h('div', { class: 'row' }, h('button', { class: 'btn', text: 'Rafraîchir l\'état', onclick: () => App.api('/api/refresh').catch(() => {}) }), h('button', { class: 'btn danger', text: 'Changer de récepteur', onclick: () => App.api('/api/disconnect') }))),
    h('div', { class: 'stack' },
      h('div', { class: 'card' }, h('header', {}, h('h2', { text: 'Sécurité volume' }), maxTxt), maxIn,
        h('p', { class: 'muted', style: 'margin:0;font-size:12px', text: 'Le serveur refuse tout volume au-dessus de cette limite (cadran, presets, terminal). 0 dB = réf 161.' })),
      h('div', { class: 'card' }, h('header', {}, h('h2', { text: 'Compatibilité' }), h('span', { class: 'badge', text: 'autres modèles' })),
        h('div', { class: 'stack' }, h('div', { class: 'row between' }, 'Délai entre commandes', delayTxt), delayIn,
          h('p', { class: 'muted', style: 'margin:0;font-size:12px', text: "Augmente-le si ton ampli ignore des commandes (certains modèles exigent plus de 100 ms)." })),
        volScaleRow,
        zoneScaleRow),
      h('div', { class: 'card' }, h('header', {}, h('h2', { text: 'Langue / Language' })), langSel),
      window.PIONEER_NATIVE?.native ? (() => {
        const cb = h('input', { type: 'checkbox', checked: !!store.get('volumeKeys', false), 'aria-label': 'Boutons de volume du téléphone', onchange: () => { store.set('volumeKeys', cb.checked); window.syncVolumeKeys?.(); } });
        return h('div', { class: 'card' }, h('label', { class: 'param' }, h('div', {}, 'Boutons de volume du téléphone', h('small', { text: "Quand l'appli est ouverte et l'ampli connecté, ils règlent le volume de l'ampli." })), h('span', { class: 'switch' }, cb, h('i'))), keyZoneRow);
      })() : null,
      h('div', { class: 'card' }, h('header', {}, h('h2', { text: 'Sauvegarde' })),
        h('p', { class: 'muted', style: 'margin:0;font-size:13px', text: 'Exporte tes presets et réglages, ou transfère-les entre le PC et le téléphone.' }),
        h('div', { class: 'row' }, h('button', { class: 'btn', type: 'button', text: 'Sauvegarder / restaurer…', onclick: () => backupDialog() }))),
      AboutCard(),
      h('div', { class: 'card' }, h('header', {}, h('h2', { text: 'Apparence' })), theme),
      h('div', { class: 'card' }, h('header', {}, h('h2', { text: 'Mode démo' }), h('span', { class: 'badge', id: 'demoBadge' })),
        h('p', { class: 'muted', style: 'margin:0;font-size:13px', text: 'Un récepteur simulé pour essayer l\'appli sans matériel : entrées, modes, enceintes et réglages réagissent comme sur un VSX.' }),
        h('label', { class: 'stack' }, h('span', { class: 'muted', text: 'Modèle simulé' }), DemoModelSelect()),
        h('div', { class: 'row' }, h('button', { class: 'btn primary', id: 'demoToggle', onclick: () => App.api('/api/demo', { on: !App.demo, profile: store.get('demoProfile', 'fy11') }) }), h('button', { class: 'btn', text: 'Raccourcis clavier', onclick: () => window.showShortcuts() }))),
      h('div', { class: 'card' }, h('header', {}, h('h2', { text: 'Noms de modes appris' }), h('button', { class: 'btn small', text: 'Oublier', onclick: () => { App.learned = {}; store.set('learnedModes', {}); App.render(); } })),
        h('div', { class: 'chips' }, h('span', { class: 'muted', id: 'learnedList' }))))));
  const row = (k, v) => h('div', { class: 'param' }, h('span', { class: 'muted', text: k }), h('b', { class: 'mono', text: v }));
  let infoKey = '';
  function update(s) {
    const rows = [['Modèle', s.model || '—'], ['Version', s.firmware || '—'], ['Adresse', `${App.host || '—'}`], ['État', App.status === 'connected' ? 'Connecté' : App.status === 'connecting' ? 'Connexion…' : 'Non connecté'], ['Entrée', App.inputName(s.input)], ['Mode', `${s.mode || '—'} · ${App.modeName(s.mode)}`], ['Entrées détectées', String(App.inputIds().length)], ['Mémoires radio nommées', String(Object.values(s.tuner.names).filter(Boolean).length)]];
    const ik = JSON.stringify(rows);
    if (ik !== infoKey) { infoKey = ik; info.innerHTML = ''; info.append(...rows.map(([k, v]) => row(k, v))); }
    if (!saveDelay.busy) { delayIn.value = App.meta.commandDelay || 80; rangeFill(delayIn); delayTxt.textContent = `${delayIn.value} ms`; }
    if (document.activeElement !== scMax && document.activeElement !== scZero && document.activeElement !== scStep) { const sc = App.volScale(); scMax.value = sc.max; scZero.value = sc.zero; scStep.value = sc.step; }
    const zc = App.caps(s), eiscp = s.protocol === 'eiscp';
    volScaleRow.hidden = eiscp;
    zoneScaleRow.hidden = eiscp || !(zc.zone2 || zc.zone3);
    if (!zoneScaleRow.hidden && ![zsMax, zsZero, zsStep].includes(document.activeElement)) { const zs = Zones.scale(App.meta); zsMax.value = zs.max; zsZero.value = zs.zero; zsStep.value = zs.step; }
    const kz = Zones.keyZones(s);
    keyZoneRow.hidden = kz.length < 2;
    if (kz.join() !== keyZoneKey) { keyZoneKey = kz.join(); keyZone.innerHTML = ''; for (const z of kz) keyZone.add(new Option(z === 'main' ? 'Zone principale' : Zones.def(z).title, z)); }
    keyZone.value = Zones.keyTarget(s, store.get('volumeKeysZone', 'main'));
    if (!saveMax.busy) { maxIn.value = App.meta.maxVolume; rangeFill(maxIn); maxTxt.textContent = App.volText(App.meta.maxVolume); }
    $('#learnedList', el).textContent = Object.keys(App.learned).length ? Object.entries(App.learned).map(([k, v]) => `${k} → ${v}`).join('  ·  ') : 'Aucun pour l\'instant';
    refreshTheme();
    $('#demoToggle', el).textContent = App.demo ? 'Quitter la démo' : 'Lancer la démo';
    $('#demoBadge', el).textContent = App.demo ? 'actif' : 'inactif';
  }
  App.register('system', { el, update, title: 'Réglages', icon: 'settings' });
})();

/* ---------- Sauvegarde : presets, réglages de sécurité et préférences de l'appli dans un seul texte JSON ---------- */
const LOCAL_KEYS = ['layout', 'hiddenInputs', 'learnedModes', 'avail', 'theme', 'radioClass', 'volumeKeys', 'volumeKeysZone', 'lang'];
function backupText() {
  const local = {};
  for (const k of LOCAL_KEYS) { const v = store.get(k); if (v !== undefined) local[k] = v; }
  const m = App.meta;
  // Format 2 : chaque preset garde ce qui dit si son volume a été mesuré (verifiedVolumes, pendingVolume). Sans eux, une
  // capture qui n'avait pas pu mesurer le volume d'un ampli eISCP retirait la sourdine une fois restaurée.
  return JSON.stringify({ app: 'pioneer-remote', version: 2, date: new Date().toISOString(),
    presets: m.presets.map(({ name, data, verifiedVolumes, pendingVolume }) => ({ name, data, ...(verifiedVolumes ? { verifiedVolumes } : {}), ...(pendingVolume ? { pendingVolume } : {}) })),
    config: { maxVolume: m.maxVolume, commandDelay: m.commandDelay, volumeScale: m.volumeScale, zoneScale: m.zoneScale }, local }, null, 1);
}
async function restoreBackup(text) {
  let b;
  try { b = JSON.parse(text); } catch { App.toast('Ce texte n\'est pas une sauvegarde valide (JSON illisible)', true); return false; }
  if (!b || b.app !== 'pioneer-remote') { App.toast('Ce texte n\'est pas une sauvegarde AVRpi', true); return false; }
  const ok = await confirmDialog('Restaurer cette sauvegarde ?', `${(b.presets || []).length} preset(s) ; les presets de même nom seront remplacés. La limite de volume et les préférences seront aussi restaurées.`);
  if (!ok) return false;
  try {
    if (Array.isArray(b.presets) && b.presets.length) await App.api('/api/presets/import', { presets: b.presets });
    const c = b.config || {}, next = {};
    if (Number.isInteger(c.maxVolume)) next.maxVolume = c.maxVolume;
    if (Number.isInteger(c.commandDelay)) next.commandDelay = c.commandDelay;
    if (c.volumeScale) next.volumeScale = c.volumeScale;
    if (c.zoneScale) next.zoneScale = c.zoneScale;
    if (Object.keys(next).length) await App.api('/api/config', next);
  } catch { return false; }
  for (const k of LOCAL_KEYS) if (b.local && b.local[k] !== undefined && k !== 'lang' && goodLocal(k, b.local[k])) store.set(k, b.local[k]);
  App.learned = store.get('learnedModes', {}) || {};
  applyTheme(); window.syncThemeIcon?.(); window.syncVolumeKeys?.();
  if (b.local?.lang && I18N.LANGS[b.local.lang]) I18N.set(b.local.lang);
  App.toast('Sauvegarde restaurée');
  App.render();
  return true;
}
function backupDialog() {
  const d = $('#dlg'); d.innerHTML = '';
  const area = h('textarea', { rows: 8, spellcheck: 'false', 'aria-label': 'Sauvegarde (JSON)', style: 'width:100%;font:12px ui-monospace,monospace' });
  area.value = backupText();
  const file = h('input', { type: 'file', accept: '.json,application/json,text/plain', hidden: true, onchange: async () => {
    const f = file.files[0]; if (!f) return;
    area.value = await f.text(); file.value = '';
  } });
  const native = !!window.PIONEER_NATIVE?.native;
  d.append(h('h3', { text: 'Sauvegarde et restauration' }),
    h('p', { class: 'muted', style: 'margin-top:0', text: 'Ce texte contient tes presets, la limite de volume et tes préférences. Copie-le pour le garder, ou colle ici une sauvegarde (du PC ou du téléphone) puis « Restaurer ».' }),
    area, file,
    h('div', { class: 'actions', style: 'flex-wrap:wrap' },
      h('button', { class: 'btn', type: 'button', text: 'Copier', onclick: () => copyText(area.value, 'Sauvegarde copiée') }),
      native ? null : h('button', { class: 'btn', type: 'button', text: 'Télécharger', onclick: () => {
        const a = h('a', { href: URL.createObjectURL(new Blob([area.value], { type: 'application/json' })), download: `avrpi-remote-${new Date().toISOString().slice(0, 10)}.json` });
        document.body.append(a); a.click(); a.remove();
      } }),
      h('button', { class: 'btn', type: 'button', text: 'Ouvrir un fichier', onclick: () => file.click() }),
      h('button', { class: 'btn', type: 'button', text: 'Fermer', onclick: () => d.close() }),
      h('button', { class: 'btn primary', type: 'button', text: 'Restaurer', onclick: async () => { const text = area.value; d.close(); await restoreBackup(text); } })));
  d.onclose = null; d.showModal();
}

function applyTheme() {
  const t = store.get('theme', 'dark');
  const light = t === 'light' || (t === 'auto' && matchMedia('(prefers-color-scheme: light)').matches);
  document.documentElement.dataset.theme = light ? 'light' : 'dark';
  window.dispatchEvent(new Event('themechange'));
}
