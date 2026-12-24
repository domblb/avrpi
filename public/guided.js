'use strict';
// Découverte guidée d'un modèle : l'appli essaie les fonctions une par une et l'utilisateur dit ce qu'il a constaté.
// Logique pure (aucun DOM) : utilisée par l'interface et par les tests Node. Règles de sécurité de chaque essai :
// l'ampli est remis dans son état de départ, et le volume ne monte jamais au-dessus du niveau de départ.
//
// Un essai reçoit `io` : cmd(nom, argument) → Promise<bool> (commande acceptée par le moteur), state() → état courant,
// inputs() → entrées proposées, inputName(id), connected() → bool, speed (1 dans l'appli, plus petit dans les tests).
const Guided = (() => {
  // Modèles déjà confirmés (matériel de l'auteur, propriétaires). La liste lue sur le site la complète sans nouvelle version.
  const CONFIRMED = ['VSX-921', 'VSX-1021', 'SC-LX88', 'SC-LX87', 'SC-LX58', 'VSX-924', 'SC-2023', 'VSX-830'];
  const norm = (m) => String(m || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  const isConfirmed = (model, extra = []) => {
    const m = norm(model);
    return !!m && [...CONFIRMED, ...(Array.isArray(extra) ? extra : [])].some((c) => norm(c) && m.startsWith(norm(c)));
  };

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const ms = (io, n) => Math.max(10, n * (io.speed ?? 1));
  const hold = (io) => sleep(ms(io, 3000));   // temps laissé à l'utilisateur pour constater le changement
  // Attend que l'état annoncé par l'ampli remplisse la condition ; false si rien n'est venu dans le délai
  async function until(io, cond, delay) {
    const end = Date.now() + ms(io, delay);
    for (;;) {
      if (cond(io.state() || {})) return true;
      if (Date.now() >= end) return false;
      await sleep(Math.min(100, ms(io, 100)));
    }
  }

  // Entrée d'essai : une entrée courante et sans risque, différente de celle en cours (ni AirPlay ni DMR, non sélectionnables)
  const SAFE_INPUTS = ['01', '04', '25', '05', '06', '15', '10', '02'];
  function otherInput(io) {
    const cur = io.state()?.input, ids = io.inputs().filter((id) => id !== cur && id !== '46' && id !== '47');
    return SAFE_INPUTS.find((id) => ids.includes(id)) || ids[0] || null;
  }

  // Chaque essai : available(état, io) ; prepare(io) → contexte ; run(io, contexte) → { echo, restored, lost }
  //   echo     : l'ampli a lui-même annoncé le changement (true / false), null s'il ne peut pas le dire
  //   restored : l'état de départ a été retrouvé (null : pas de retour possible, ou état de départ inconnu)
  const STEPS = [
    {
      id: 'mute', title: 'Sourdine',
      about: "L'appli coupe le son trois secondes, puis le remet.",
      question: () => "Le son s'est-il coupé un instant, ou le témoin MUTE s'est-il allumé ?",
      // Sourdine pas encore annoncée : pas d'essai, il remettrait le son d'un ampli peut-être coupé
      available: (s) => typeof s?.mute === 'boolean',
      async run(io) {
        // Ampli déjà en sourdine : rien n'est envoyé ({ muted: true }, l'écran dit de remettre le son). L'essai
        // commençait alors par rétablir le son, au volume en place, pendant trois secondes.
        if (io.state()?.mute !== false) return { muted: true, echo: null, restored: null };
        await io.cmd('muteOn');
        const changed = await until(io, (s) => s.mute === true, 1500);
        await hold(io);
        await io.cmd('muteOff');
        const back = await until(io, (s) => s.mute === false, 1500);
        return { echo: changed, restored: back || !changed };
      },
    },
    {
      id: 'volume', title: 'Volume',
      about: "L'appli baisse un peu le volume trois secondes, puis le remonte au niveau de départ, jamais plus haut.",
      question: () => 'Le volume a-t-il baissé un instant ?',
      available: () => true,
      async run(io) {
        const start = io.state()?.volume, known = Number.isInteger(start);
        // Volume que l'ampli dit en ce moment, null s'il ne le dit plus (liaison reprise) : « null < départ » est vrai en
        // JavaScript, l'essai y voyait une baisse annoncée et envoyait un pas vers le haut sans rien avoir mesuré.
        const now = () => { const v = io.state()?.volume; return Number.isInteger(v) ? v : null; };
        // Baisse d'environ 3 dB (6 unités), six appuis au plus ; deux seulement si l'ampli ne dit pas son volume,
        // puisque l'appli ne pourra pas le remonter
        for (let i = 0; i < (known ? 6 : 2); i++) {
          if (known && (now() === null || start - now() >= 6)) break;
          await io.cmd('volumeDown');
          await sleep(ms(io, 300));
        }
        const down = known ? await until(io, () => now() !== null && now() < start, 1500) : false;
        await hold(io);
        // Retour : seulement si l'ampli a annoncé la baisse, un pas à la fois, et tant qu'un pas ne dépasse pas le départ
        if (down) {
          for (let i = 0; i < 8; i++) {
            const s = io.state(), before = now();
            if (before === null || !(before + (s.volumeStep || 1) <= start)) break;
            if (!(await io.cmd('volumeUp'))) break;
            if (!(await until(io, () => now() !== before, 1200))) break;
          }
        }
        return { echo: known ? down : null, restored: known ? now() === start : null };
      },
    },
    {
      id: 'input', title: 'Entrée', leavesInput: true,
      about: "L'appli passe sur une autre entrée trois secondes, puis revient à celle de départ.",
      question: (c) => `L'ampli est-il passé sur l'entrée ${c.name} ?`,
      available: (s, io) => !!s.input && !!otherInput(io),
      prepare: (io) => { const target = otherInput(io); return { target, name: io.inputName(target) }; },
      async run(io, c) {
        const cur = io.state().input;
        await io.cmd('inputSet', c.target);
        const went = await until(io, (s) => s.input === c.target, 2500);
        await hold(io);
        await io.cmd('inputSet', cur);
        const back = await until(io, (s) => s.input === cur, 2500);
        return { echo: went, restored: back };
      },
    },
    {
      id: 'modes', title: "Mode d'écoute",
      about: "L'appli change le mode d'écoute trois secondes, puis revient à celui de départ.",
      // Commandes réduites : la touche passe au mode suivant de sa famille et l'ampli ne dit pas lequel est actif
      aboutLimited: "L'appli appuie sur la touche de mode « Standard ». Sur cet ampli chaque appui passe au mode suivant : l'appli ne peut pas revenir en arrière toute seule.",
      question: () => "Le mode d'écoute a-t-il changé sur l'afficheur de l'ampli ?",
      available: (s) => !!s.limited || !!s.mode,
      async run(io) {
        const s = io.state();
        if (s.limited) { await io.cmd('modeSet', '0010'); return { echo: null, restored: null }; }
        // Ampli eISCP : ses propres codes (5000 + LMD) ; « 0001 », code Pioneer classique, y est refusé par le pont
        const [one, two] = s.protocol === 'eiscp' ? ['5000', '5001'] : ['0001', '0010'];
        // « STEREO (direct) » (0009) sonne et s'affiche comme « STEREO » (0001) : depuis l'un des deux, l'essai passe sur
        // l'autre mode (VSX-2021, 19 décembre : rien de visible, « non » à raison)
        const was = s.mode, target = (was === one || (one === '0001' && was === '0009')) ? two : one;
        await io.cmd('modeSet', target);
        const changed = await until(io, (x) => x.mode && x.mode !== was, 3000);
        await hold(io);
        await io.cmd('modeSet', was);
        const back = await until(io, (x) => x.mode === was, 3000);
        return { echo: changed, restored: back || !changed };
      },
    },
    {
      id: 'radio', title: 'Radio', leavesInput: true,
      about: "L'appli passe sur la radio, va à la station mémorisée suivante, puis revient à la station et à l'entrée de départ.",
      question: () => "L'ampli est-il passé sur la radio, et la station a-t-elle changé ?",
      available: (s) => !!s.input && (s.tuner?.freq != null || !!s.limited),
      async run(io) {
        const cur = io.state().input, away = cur !== '02';
        if (away) { await io.cmd('inputSet', '02'); await until(io, (s) => s.input === '02', 2500); await sleep(ms(io, 1500)); }
        const t = io.state().tuner || {}, before = `${t.preset}|${t.freq}`;
        await io.cmd('tunerPresetUp');
        const changed = await until(io, (s) => `${s.tuner?.preset}|${s.tuner?.freq}` !== before, 2500);
        await hold(io);
        await io.cmd('tunerPresetDown');
        await sleep(ms(io, 800));
        let back = true;
        if (away) { await io.cmd('inputSet', cur); back = await until(io, (s) => s.input === cur, 2500); }
        return { echo: io.state().limited ? null : changed, restored: back };
      },
    },
    {
      id: 'zone2', title: 'Zone 2',
      about: "L'appli change l'état de la zone 2 (allumée ou éteinte) trois secondes, puis le rétablit.",
      question: () => "La zone 2 a-t-elle changé d'état ? Si tu ne peux pas le voir, réponds « Je ne sais pas ».",
      available: (s) => s.z2?.power != null,
      async run(io) {
        const was = !!io.state().z2.power;
        await io.cmd(was ? 'z2PowerOff' : 'z2PowerOn');
        const changed = await until(io, (s) => !!s.z2?.power !== was, 2500);
        await hold(io);
        await io.cmd(was ? 'z2PowerOn' : 'z2PowerOff');
        const back = await until(io, (s) => !!s.z2?.power === was, 2500);
        return { echo: changed, restored: back || !changed };
      },
    },
    {
      id: 'power', title: 'Veille et allumage', optional: true, leavesInput: true,
      about: "L'appli éteint l'ampli, attend cinq secondes, puis le rallume. Si la veille réseau de l'ampli est désactivée, il ne se rallumera pas tout seul : il faudra le rallumer à la main.",
      question: () => "L'ampli s'est-il éteint, puis rallumé tout seul ?",
      available: (s) => s.power === true,
      async run(io) {
        await io.cmd('powerOff');
        const off = await until(io, (s) => s.power === false, 4000);
        await sleep(ms(io, 5000));
        const sent = await io.cmd('powerOn');
        const on = await until(io, (s) => s.power === true, 10000);
        return { echo: off && on, restored: on, lost: !sent || !io.connected() };
      },
    },
  ];

  // Essais qui ont un sens pour cet ampli, avec leur contexte (entrée choisie…) et leur texte de présentation
  // Quitter l'entrée Bluetooth déconnecte le téléphone qui y joue (VSX-930, 20 décembre : « la connexion Bluetooth est
  // coupée pendant les essais ») : les essais qui la quittent le disent avant de commencer
  const BT_WARNING = "L'ampli quitte l'entrée Bluetooth pendant cet essai : ton téléphone s'en déconnecte. Reconnecte-le ensuite.";
  function plan(io) {
    const s = io.state() || {};
    const bt = ['33', '56'].includes(s.input);
    return STEPS.filter((st) => st.available(s, io)).map((st) => {
      const ctx = st.prepare ? st.prepare(io) : {};
      const warning = bt && st.leavesInput ? { warning: BT_WARNING } : {};
      return { id: st.id, title: st.title, optional: !!st.optional, about: s.limited && st.aboutLimited ? st.aboutLimited : st.about, question: st.question(ctx), ctx, ...warning };
    });
  }
  // Un essai fait sans connexion ne dit rien de l'ampli (relevé : sept « non » enregistrés pendant que le réseau d'un
  // VSX-828 redémarrait après l'allumage). { offline: true } : à refaire, jamais à juger. L'essai d'extinction garde
  // sa propre issue (« lost ») : perdre la connexion en éteignant est justement ce qu'il mesure.
  async function run(id, io, ctx = {}) {
    if (!io.connected()) return { offline: true, echo: null, restored: null };
    let down = false;
    const watched = { ...io, cmd: async (...a) => { const ok = await io.cmd(...a); if (!ok && !io.connected()) down = true; return ok; } };
    const r = await STEPS.find((st) => st.id === id).run(watched, ctx);
    return id !== 'power' && (down || !io.connected()) ? { ...r, offline: true } : r;
  }
  // Des commandes sont parties et rien n'est revenu, pas même un refus : la liaison ne passait pas (elle peut rester
  // « connectée » de longues secondes après la disparition de l'ampli). Rien à juger non plus.
  const silent = (id, r = {}) => id !== 'power' && !!r.sent?.length && !r.answers?.length;
  // Un résultat sans un seul « oui » ne dit rien de l'ampli (l'appli ne le pilotait pas) : il ne masque aucun écran.
  const usable = (verdicts) => Object.values(verdicts || {}).includes('yes');

  // Ce qui a été échangé avec l'ampli depuis l'instant t0 (lignes de la trace : { t, dir, text })
  function exchange(lines = [], t0 = 0) {
    const pick = (dir) => [...new Set(lines.filter((l) => l.t >= t0 && l.dir === dir).map((l) => l.text))].slice(0, 20);
    return { sent: pick('tx'), answers: pick('rx') };
  }

  // Lecture automatique, en clair : questions comprises et fonctions détectées (libellés en français, traduits à l'affichage)
  const FEATURES = [['zone2', 'Zone 2'], ['zone3', 'Zone 3'], ['hdzone', 'HDZone'], ['tuner', 'Radio'], ['levels', 'Niveaux des enceintes'],
    ['eq', 'Égaliseur'], ['tone', 'Tonalité'], ['video', 'Vidéo'], ['installation', 'Installation']];
  function autoVerdict(state = {}, caps = {}, summary = null) {
    const q = summary?.queries || {};
    return {
      asked: q.sent || 0, answered: q.answered || 0, limited: !!state.limited, display: !!state.display,
      inputs: Object.keys(state.names || {}).filter((k) => state.names[k]).length || (state.inputsPresent || []).length,
      features: FEATURES.filter(([k]) => caps[k]).map(([, label]) => label),
    };
  }

  // Résultat à joindre au rapport et à garder dans l'appli. Avis : 'yes' | 'no' | 'unknown' | 'skipped'
  function result(steps = []) {
    const count = (v) => steps.filter((s) => s.verdict === v).length;
    return {
      yes: count('yes'), no: count('no'), unknown: count('unknown'), skipped: count('skipped'),
      steps: steps.map((s) => ({ id: s.id, verdict: s.verdict, echo: s.echo ?? null, restored: s.restored ?? null, lost: !!s.lost, sent: s.sent || [], answers: s.answers || [] })),
    };
  }
  const verdicts = (steps = []) => Object.fromEntries(steps.filter((s) => s.verdict && s.verdict !== 'skipped').map((s) => [s.id, s.verdict]));

  return { CONFIRMED, STEPS, isConfirmed, plan, run, silent, usable, exchange, autoVerdict, result, verdicts };
})();
if (typeof module !== 'undefined') module.exports = Guided;
