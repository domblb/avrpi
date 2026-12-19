'use strict';
// Sections repliables et aide « ? » de chaque carte.
//  - toute carte qui a un titre se replie en touchant son en-tête ; l'état est gardé par écran et par titre ;
//  - le « ? » ouvre une fenêtre : à quoi sert la section, ce que fait chaque réglage (seulement ceux que l'ampli a)
//    et des exemples. Les explications des réglages sont celles du bouton « i » et de la vue Aide (lib/help.js).
const Sections = (() => {
  // Clé : « écran:titre de la carte ». gloss : entrées du glossaire (groupe → noms, null = tout le groupe) ;
  // params / groups : réglages de l'ampli ; video : réglages vidéo (lettres VT) ; items : [terme, explication].
  const HELP = {
    "sound:Mode d'écoute": {
      intro: "Le mode d'écoute décide comment le son est réparti entre tes enceintes : tel qu'il est enregistré, étendu à toutes les enceintes, ou avec un effet de salle.",
      gloss: { "Modes d'écoute": null },
      examples: [
        'Film ou série en surround : Auto Surround ou Standard.',
        'Musique stéréo sur toutes les enceintes : Extended Stereo.',
        "Écoute la plus fidèle d'un CD : Pure Direct (la tonalité et l'égaliseur sont alors contournés).",
      ],
    },
    'sound:Voix et basses': {
      intro: "Deux curseurs pour mieux entendre les voix ou régler les basses, sans chercher dans les réglages. Ils partent de ton réglage actuel ; « Réglage d'origine » le rétablit.",
      params: ['ATH', 'ATM'], gloss: { 'Son et acoustique': ['Niveaux des canaux', 'LFE'] },
      examples: [
        "Dialogues couverts par la musique ou les bruits d'un film : monte Voix vers +6 dB ; au-delà, les autres enceintes baissent un peu pour que la voix ressorte.",
        'Basses trop présentes le soir : baisse Basses de 3 dB, ou baisse « Explosions et grondements des films » dans les réglages avancés.',
      ],
    },
    'sound:Réglages audio': {
      intro: "Les traitements audio de l'ampli, rangés par famille. Seuls ceux que ton modèle connaît sont affichés ; certains dépendent du mode d'écoute et de la source. Les ambiances en haut de la carte en règlent plusieurs d'un coup.",
      groups: ['dialogue', 'espace', 'synchro', 'correction', 'signal'],
      examples: [
        'Film tard le soir : Dynamic Range sur Max et LFE Attenuator à -10 dB (ambiance « Film de nuit »).',
        "Son en avance sur l'image : augmente Sound Delay jusqu'à ce que les lèvres soient synchronisées.",
        'Musique compressée (MP3, radio internet) : active Sound Retriever.',
      ],
    },
    'sound:Tonalité': {
      intro: 'Graves et aigus, comme sur une chaîne hi-fi : de -6 à +6 dB chacun.',
      gloss: { 'Son et acoustique': ['Tonalité'] },
      examples: [
        'Petites enceintes qui manquent de corps : graves +2 à +4 dB.',
        'Son agressif à fort volume : aigus -2 dB.',
        "En Direct et Pure Direct la tonalité est contournée : l'ampli affiche NOT AVAILABLE.",
      ],
    },
    "sound:Niveau d'entrée": {
      gloss: { 'Son et acoustique': ["Niveau d'entrée"] },
      examples: ["La TV sonne plus fort que le lecteur réseau : baisse la TV de 3 dB, ou monte le lecteur d'autant."],
    },
    'sound:Courbes 3D': {
      intro: "Une vue d'ensemble de ce qui modifie la réponse en fréquence : égaliseur, tonalité et courbe X, plus leur somme.",
      gloss: { 'Son et acoustique': ['Égaliseur graphique', 'Tonalité', 'Courbe X'] },
      examples: ['Touche « Égaliseur » puis glisse un point vers le haut pour renforcer cette bande : la courbe blanche montre le résultat total.'],
    },
    'sound:Égaliseur graphique': {
      intro: "Corrige le son bande par bande, de -6 à +6 dB. Les courbes prêtes à l'emploi donnent un point de départ ; « Enregistrer cette courbe » garde la tienne.",
      gloss: { 'Son et acoustique': ['Égaliseur graphique'] },
      items: [
        ['31 – 125 Hz', 'Graves profonds et impact : grosse caisse, basse, explosions.'],
        ['250 – 500 Hz', 'Corps des voix et des instruments. En excès : son sourd, effet de boîte.'],
        ['1 – 4 kHz', 'Présence et clarté des voix. En excès : son dur ou nasillard.'],
        ['8 – 16 kHz', "Brillance et sensation d'air. En excès : sifflantes agressives."],
      ],
      examples: [
        'Voix peu claires : +2 à +3 dB entre 1 et 4 kHz (courbe « Voix claires »).',
        'Écoute à bas volume : remonte les graves et les aigus (courbe « Loudness »).',
        "Reste modéré : 3 dB s'entendent déjà nettement, et une bande trop poussée sature plus tôt.",
      ],
    },
    'video:Mode vidéo': {
      intro: "Le convertisseur vidéo de l'ampli met l'image à l'échelle et la corrige avant de l'envoyer au téléviseur.",
      video: ['B', 'C', 'D', 'R', 'S', 'F', 'G', 'T'],
      examples: ['DVD ou décodeur en basse définition : Résolution sur 1080p.', 'Film saccadé : Pure Cinema sur Auto.'],
    },
    'video:Réglages avancés': {
      intro: "Retouches fines de l'image autour d'une valeur neutre. Elles n'agissent que si le convertisseur vidéo est actif.",
      video: ['E', 'H', 'I', 'J', 'K', 'L', 'M', 'N', 'O', 'P', 'Q'],
      examples: ["Image granuleuse d'une vieille source : monte un peu Y NR et C NR.", 'Contours trop marqués : baisse Sharpness et Detail.'],
    },
    "speakers:Salle d'écoute": {
      intro: "Le plan de ta pièce. Touche une enceinte pour régler son niveau ; déplace le point d'écoute pour que l'appli rééquilibre les niveaux vers l'endroit où tu es assis.",
      examples: [
        "Pour entendre davantage les enceintes de gauche, glisse le point d'écoute vers la gauche. Elles montent et celles de droite baissent.",
        '« Déplacer les enceintes » reproduit ta vraie disposition sur le plan ; avec la balance dirigée, les niveaux sont recalculés.',
      ],
    },
    "speakers:Système d'enceintes": {
      params: ['SPK'],
      examples: ['Enceintes B dans une autre pièce : choisis A+B pour les deux, ou B seule.'],
    },
    'speakers:Niveaux': {
      intro: "Le niveau de chaque enceinte, par pas de 0,5 dB. Il sert à équilibrer les enceintes entre elles, pas à régler le volume.",
      gloss: { 'Son et acoustique': ['Niveaux des canaux', 'MCACC'] },
      examples: ['Dialogues trop faibles : centre +2 dB.', 'Effets arrière inaudibles : surround +2 à +3 dB.'],
    },
    'install:Enceintes & calibration': {
      intro: "Réglages d'installation : ils modifient la calibration de la salle, d'où la confirmation demandée à chaque changement.",
      groups: ['installation'],
      examples: ['Petites enceintes satellites : fréquence de coupure à 100 ou 120 Hz, pour laisser les graves au caisson.'],
    },
    'install:HDMI': {
      groups: ['hdmi'], gloss: { 'Entrées et zones': ['HDMI'] },
      examples: ["Son de la TV dans l'ampli par le même câble : active ARC HDMI et le contrôle HDMI."],
    },
    "install:Gestion de l'ampli": {
      groups: ['gestion'], gloss: { 'Entrées et zones': ['Veille réseau'] },
      examples: ["L'appli ne trouve plus l'ampli quand il est éteint : active la veille réseau."],
    },
    'home:Entrée': { gloss: { 'Entrées et zones': ['Entrées'] } },
    'home:Lecture': { gloss: { 'Entrées et zones': ['Lecture'] } },
    'presets:Ambiances': {
      intro: "Une ambiance règle d'un coup plusieurs traitements audio. Seuls les réglages que ton ampli connaît sont envoyés ; « Ajouter à mes presets » en fait un preset que tu peux renommer ou supprimer.",
      params: ['ATL', 'ATM', 'ATH', 'ATW', 'ATG', 'ATA'],
      examples: ['Série le soir avec des voisins : « Film de nuit ».', 'Radio internet qui sonne plat : « Musique compressée ».'],
    },
    'system:Sécurité volume': {
      intro: "Un plafond que l'appli ne dépasse jamais, quel que soit l'écran : cadran, presets, boutons du téléphone, terminal.",
      examples: ['Enfants à la maison ou voisins proches : limite à -20 dB.'],
    },
    'system:Compatibilité': {
      intro: "À ne modifier que si ton modèle se comporte autrement : commandes ignorées, ou volume affiché différent de celui de l'ampli.",
      gloss: { Connexion: ['Réglage refusé', 'Commande refusée'] },
      examples: ["L'ampli saute des commandes quand tu enchaînes vite : passe le délai à 150 ms."],
    },
  };
  const ALIAS = { "home:Mode d'écoute": "sound:Mode d'écoute" };
  const helpFor = (view, title) => HELP[`${view}:${title}`] || HELP[ALIAS[`${view}:${title}`]] || null;

  // Termes expliqués dans l'aide d'une section : [terme, explication]. Sans les réglages que l'ampli n'a pas répondus
  // (state connu) : l'aide ne parle que de ce qui existe sur ce modèle.
  function entries(help, meta = {}, state = null) {
    const out = [], params = meta.params || {};
    for (const [group, names] of Object.entries(help.gloss || {})) {
      const g = (meta.glossary || []).find((x) => x.title === group);
      for (const [t, d] of g?.items || []) if (!names || names.includes(t)) out.push([t, d]);
    }
    const codes = [...(help.params || []), ...Object.keys(params).filter((c) => (help.groups || []).includes(params[c].group))];
    for (const c of codes) {
      const d = params[c];
      if (!d?.help || (state && state.params?.[c] === undefined && !d.writeOnly)) continue;
      out.push([d.label, d.help.startsWith(`${d.label} : `) ? d.help.slice(d.label.length + 3) : d.help]);
    }
    for (const k of help.video || []) {
      const t = meta.videoHelp?.[k];
      if (!t || (state && state.video?.[k] === undefined)) continue;
      const i = t.indexOf(' : ');
      out.push(i > 0 ? [t.slice(0, i), t.slice(i + 3)] : [`VT${k}`, t]);
    }
    return [...out, ...(help.items || [])];
  }

  /* ---------- interface ---------- */
  const folded = () => store.get('folded', {}) || {};
  function setFolded(card, on, save = true) {
    card.classList.toggle('folded', on);
    card.querySelector(':scope > header .fold-btn')?.setAttribute('aria-expanded', on ? 'false' : 'true');
    if (!save) return;
    const f = folded();
    if (on) f[card.dataset.fold] = 1; else delete f[card.dataset.fold];
    store.set('folded', f);
  }
  const shown = (view) => [...view.querySelectorAll('.card[data-fold]')].filter((c) => !c.closest('[hidden]'));
  // Bouton « Tout replier / Tout déplier » de l'en-tête de l'écran : proposé à partir de trois sections
  function syncHead(view) {
    const btn = view.querySelector(':scope > .view-head .fold-all');
    if (!btn) return;
    const cards = shown(view);
    btn.hidden = cards.length < 3;
    btn.textContent = cards.length && cards.every((c) => c.classList.contains('folded')) ? 'Tout déplier' : 'Tout replier';
  }
  function foldAll(view) {
    const cards = shown(view), on = !cards.every((c) => c.classList.contains('folded'));
    cards.forEach((c) => setFolded(c, on));
    syncHead(view);
  }

  function helpDialog(title, help) {
    const d = $('#dlg'); d.innerHTML = '';
    const list = entries(help, App.meta, App.state);
    d.append(h('h3', { text: title }),
      h('div', { class: 'help-body' },
        help.intro ? h('p', { text: help.intro }) : null,
        list.length ? h('h4', { text: 'Les réglages et leur effet' }) : null,
        list.length ? h('dl', { class: 'gloss' }, list.flatMap(([t, x]) => [h('dt', { text: t }), h('dd', { text: x })])) : null,
        help.examples?.length ? h('h4', { text: 'Exemples' }) : null,
        help.examples?.length ? h('ul', {}, help.examples.map((x) => h('li', { text: x }))) : null),
      h('div', { class: 'actions' }, h('button', { class: 'btn primary', type: 'button', autofocus: true, text: 'Fermer', onclick: () => d.close() })));
    d.onclose = null; d.showModal();
  }

  // Titre d'origine (français) de la carte, même si l'affichage est déjà traduit
  function titleOf(h2) {
    const n = [...h2.childNodes].find((x) => x.nodeType === 3 && x.data.trim());
    return (n ? (I18N.source(n) ?? n.data) : h2.textContent).trim();
  }
  // Rend repliables les cartes de `root` (un écran ou une carte) qui ont un titre, et leur ajoute le « ? » s'il y a une aide
  function adopt(root) {
    const view = root?.closest?.('.view'), id = view?.dataset.view;
    if (!id) return;
    for (const card of [...(root.matches('.card') ? [root] : []), ...root.querySelectorAll('.card')]) {
      if (card.dataset.fold) continue;
      const head = card.querySelector(':scope > header'), h2 = head?.querySelector(':scope > h2');
      if (!h2) continue;
      const title = titleOf(h2);
      card.dataset.fold = `${id}:${title}`;
      const toggle = () => { setFolded(card, !card.classList.contains('folded')); syncHead(view); };
      h2.prepend(h('button', { class: 'fold-btn', type: 'button', title: 'Replier ou déplier', 'aria-label': 'Replier ou déplier', 'aria-expanded': 'true', onclick: (e) => { e.stopPropagation(); toggle(); } }));
      head.addEventListener('click', (e) => { if (!e.target.closest('button, input, select, label, a')) toggle(); });
      const help = helpFor(id, title);
      if (help) h2.append(h('button', { class: 'info-btn help-btn', type: 'button', text: '?', title: 'Aide de cette section', 'aria-label': 'Aide de cette section', onclick: (e) => { e.stopPropagation(); helpDialog(title, help); } }));
      setFolded(card, !!folded()[card.dataset.fold], false);
    }
    syncHead(view);
  }

  return { HELP, helpFor, entries, adopt, foldAll, syncHead, helpDialog };
})();
if (typeof module !== 'undefined') module.exports = Sections;
