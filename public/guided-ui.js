'use strict';
// Découverte guidée : une fenêtre qui lit d'abord ce que l'ampli sait dire, puis fait essayer ses fonctions une par une.
// Les essais eux-mêmes sont dans guided.js ; la lecture complète et l'envoi sont ceux du rapport (diag.js).

// Avis donnés pour le modèle connecté, gardés dans l'appli : ce que le testeur a vu sans effet n'est plus proposé.
App.guidedFor = (model = App.state?.model) => (model && !App.demo ? (store.get('guided', {}) || {})[model] : null) || null;
// Un résultat sans aucun « oui » (essais faits pendant une coupure, relevé sur un VSX-828) ne masque rien
App.guidedVerdict = (id) => { const v = App.guidedFor()?.verdicts; return Guided.usable(v) ? v[id] || null : null; };

function guidedDialog() {
  const d = $('#dlg'); d.innerHTML = '';
  let network = null, auto = null, steps = [];
  // Fenêtre fermée, ou reprise par un autre contenu (une autre fenêtre, ou une nouvelle découverte) : cette découverte
  // s'arrête là. Un essai en cours va tout de même à son terme, pour remettre l'ampli comme il était.
  const run = {};
  d.guidedRun = run;
  const closed = () => !d.open || d.guidedRun !== run || !$('.guided-count', d);
  const results = [];
  const io = {
    speed: 1,
    cmd: (name, arg) => App.api('/api/cmd', { name, arg }).then(() => true, () => false),
    state: () => App.state || {},
    inputs: () => App.inputIds(),
    inputName: (id) => App.inputName(id),
    connected: () => App.status === 'connected',
  };
  const pause = (ms) => new Promise((r) => setTimeout(r, ms));
  const btn = (text, onclick, cls = '') => h('button', { class: `btn ${cls}`, type: 'button', text, onclick });
  const actions = (...b) => h('div', { class: 'actions', style: 'flex-wrap:wrap' }, ...b);
  const closeBtn = () => btn('Fermer', () => d.close());
  // Chaque écran garde le même titre et dit où on en est
  const screen = (where, ...kids) => { d.innerHTML = ''; d.append(h('h3', { text: 'Découverte guidée' }), h('p', { class: 'guided-count' }, where), ...kids.filter(Boolean)); };
  const small = (text) => h('p', { class: 'muted', style: 'font-size:13px', text });

  function intro() {
    const connected = App.status === 'connected', off = connected && App.state?.power === false;
    const start = btn('Commencer', autoRead, 'primary');
    start.disabled = !connected || off;
    const standby = h('p', { class: 'muted msg err', hidden: !off }, h('span', { text: "L'ampli est en veille. Allume-le pour commencer." }), ' ',
      btn('Allumer', async () => {
        await App.cmd('powerOn');
        for (let i = 0; i < 24 && App.state?.power !== true && !closed(); i++) await pause(500);
        if (!closed()) intro();
      }, 'small'));
    screen(h('span', { text: App.state?.model || 'Modèle inconnu' }),
      h('p', { text: "L'appli lit d'abord tout ce que ton ampli sait dire, puis essaie ses fonctions une par une. Après chaque essai, dis ce que tu as constaté." }),
      small("Reste près de l'ampli, avec une source en lecture si possible. Le volume ne monte jamais au-dessus du niveau actuel et chaque essai remet l'ampli comme il était. Compte deux à trois minutes."),
      connected ? standby : h('p', { class: 'muted msg err', text: "Connecte-toi d'abord à ton ampli." }),
      actions(closeBtn(), start));
  }

  // 1. Lecture automatique : toutes les questions de l'appli (rien n'est modifié), puis les autres accès réseau
  async function autoRead() {
    const status = h('p', { class: 'muted msg', text: 'Lecture de tous les réglages de l\'ampli…' });
    const bar = h('progress', { max: 100, value: 0 });
    screen(h('span', { text: 'Lecture automatique' }), small("L'appli pose toutes ses questions à l'ampli. Rien n'est modifié."), bar, status, actions(closeBtn()));
    const t0 = Date.now();
    await runProbe((done, total) => { status.textContent = `Lecture de tous les réglages de l'ampli : ${done} / ${total}`; bar.max = total; bar.value = done; });
    if (closed()) return;
    if (!App.demo) { status.textContent = 'Test des autres accès réseau de l\'ampli…'; network = await App.api('/api/netprobe').catch(() => null); }
    if (closed()) return;
    auto = Guided.autoVerdict(App.state, App.caps(), Diag.summarize(App.trace.lines().filter((l) => l.t >= t0)));
    steps = Guided.plan(io);
    autoDone();
  }

  function autoDone() {
    screen(h('span', { text: 'Lecture automatique terminée' }),
      h('p', { text: `L'ampli a répondu à ${auto.answered} questions sur ${auto.asked}.` }),
      auto.limited ? h('p', { text: "Cet ampli n'accepte par le réseau que les commandes de base. Les essais qui suivent diront lesquelles fonctionnent vraiment." })
        : auto.features.length ? h('div', {}, small('Fonctions détectées'), h('div', { class: 'chips' }, auto.features.map((f) => h('span', { class: 'chip', text: f })))) : null,
      small(`${steps.length} essais suivent, un par un. Tu peux en passer.`),
      actions(closeBtn(), btn('Continuer', () => (steps.length ? stepScreen(0) : final()), 'primary')));
  }

  // 2. Un essai : présentation, exécution, puis la question
  function stepScreen(i) {
    const st = steps[i];
    const where = [h('span', { text: `Essai ${i + 1} sur ${steps.length}` }), ' · ', h('b', { text: st.title })];
    const next = (verdict, r = {}) => { results[i] = { id: st.id, title: st.title, verdict, ...r }; if (i + 1 < steps.length) stepScreen(i + 1); else final(); };
    const status = h('p', { class: 'muted msg' });
    const go = btn('Essayer', async () => {
      go.disabled = skip.disabled = true; status.textContent = 'Essai en cours…';
      const t0 = Date.now();
      let r;
      try { r = await Guided.run(st.id, io, st.ctx); } catch { r = { echo: null, restored: null }; }
      await pause(400);   // les dernières réponses de l'ampli
      if (!closed()) ask(i, where, { ...r, ...Guided.exchange(App.trace.lines(), t0) }, next);
    }, 'primary');
    const skip = btn('Passer', () => next('skipped'));
    screen(where, h('p', { text: st.about }), st.warning ? h('p', { class: 'warn', text: st.warning }) : null, st.optional ? small('Cet essai est facultatif.') : null, status, actions(closeBtn(), skip, go));
  }

  // Essai fait sans connexion, ou resté sans aucune réponse : rien à juger, il se refait quand l'ampli est revenu
  // Liaison tombée avant la remise en place : l'ampli est peut-être resté sur l'entrée ou le mode de l'essai, il faut le dire
  function offline(i, where, next, text, r = {}) {
    screen(where, h('p', { class: 'muted msg err', text }),
      r.restored === false ? h('p', { class: 'muted msg err', text: "L'état de départ n'a pas été retrouvé : vérifie l'ampli avant de continuer." }) : null,
      actions(closeBtn(), btn('Passer', () => next('skipped')), btn('Réessayer', () => stepScreen(i), 'primary')));
  }

  function ask(i, where, r, next) {
    const st = steps[i];
    if (r.muted) return offline(i, where, next, "L'ampli est en sourdine. Remets le son, puis réessaie.");
    if (r.offline || Guided.silent(st.id, r)) return offline(i, where, next, r.offline ? "Pas de connexion avec l'ampli pour l'instant. Attends qu'elle revienne, puis réessaie."
      : "L'ampli n'a rien répondu pendant cet essai : la connexion est peut-être coupée. Vérifie qu'il est allumé, puis réessaie.", r);
    const echo = r.echo === true ? "L'ampli a confirmé le changement." : r.echo === false ? "L'ampli n'a rien confirmé." : 'Cet ampli ne confirme pas cette commande : seul ton avis compte.';
    const warn = r.lost ? "L'ampli ne répond plus : rallume-le à la main. Sa veille réseau est sans doute désactivée."
      : r.restored === false ? (st.id === 'volume' ? 'Le volume est resté plus bas qu\'au départ : remonte-le si besoin.' : "L'état de départ n'a pas été retrouvé : vérifie l'ampli avant de continuer.") : '';
    screen(where, h('p', { class: 'guided-q', text: st.question }), small(echo), warn ? h('p', { class: 'muted msg err', text: warn }) : null,
      actions(btn('Réessayer', () => stepScreen(i)), btn('Je ne sais pas', () => next('unknown', r)), btn('Non', () => next('no', r)), btn('Oui', () => next('yes', r), 'primary')));
  }

  // 3. Résultat : gardé dans l'appli pour ce modèle, et envoyé à l'auteur si l'utilisateur le veut
  function final() {
    const model = App.state?.model, result = Guided.result(results);
    // Sur un ampli à commandes réduites, l'appli ne sait rien de la radio ni des modes : l'avis du testeur décide
    const removed = !App.demo && !!App.state?.limited && Guided.usable(Guided.verdicts(results)) && results.some((r) => r.verdict === 'no' && (r.id === 'modes' || r.id === 'radio'));
    if (model && !App.demo) {
      store.set('guided', { ...(store.get('guided', {}) || {}), [model]: { at: Date.now(), verdicts: Guided.verdicts(results) } });
      App.lastGuided = { model, result };
      App.render();
      // L'écran affiché vient peut-être d'être retiré (radio vue sans effet) : retour à l'accueil
      const view = App.views[App.current];
      if (view?.available && !view.available(App.state)) App.show('home');
    }
    const MARK = { yes: '✓', no: '✗', unknown: '?', skipped: '–' }, SAID = { yes: 'Oui', no: 'Non', unknown: 'Je ne sais pas', skipped: 'Passé' };
    const list = h('ul', { class: 'guided-list' }, results.map((r) => h('li', { class: r.verdict },
      h('span', { class: 'mark', 'aria-hidden': 'true', text: MARK[r.verdict] }), h('span', { text: r.title }), h('small', { text: SAID[r.verdict] }))));
    const note = h('textarea', { class: 'note', placeholder: 'Une remarque sur ce que tu as constaté ? (facultatif)', 'aria-label': 'Remarque' });
    const status = h('p', { class: 'muted msg', text: App.demo ? 'En démo, rien n\'est envoyé.' : '' });
    const code = h('p', { hidden: true, style: 'text-align:center;margin:6px 0' });
    const report = () => Diag.buildReport({ ...reportInput(note.value.trim(), true, network), guided: result });
    // Secours quand l'envoi direct échoue : un ticket GitHub pré-rempli (résumé du résultat, fichier à joindre)
    const ticket = btn('Ouvrir un ticket GitHub', () => openTicket(report(), null).catch(() => {}));
    ticket.hidden = true;
    const send = btn("Envoyer à l'auteur", async () => {
      send.disabled = true; status.classList.remove('err'); status.textContent = 'Préparation du rapport…';
      const r = await outbox.submit(report());
      const id = r.id || null;
      if (closed()) return;
      if (id) {
        code.innerHTML = ''; code.hidden = false;
        code.append(h('strong', { style: 'font-size:20px;letter-spacing:2px;margin-right:10px', text: id }), btn('Copier le code', () => copyText(id, 'Code copié'), 'small'));
        status.textContent = 'Merci ! Résultat envoyé. Indique ce code si tu écris à l\'auteur.';
        status.classList.add('ok'); send.hidden = true;
        store.set('lastReport', Date.now());
      } else if (r.queued) status.textContent = "Merci ! Le site ne répond pas pour l'instant : le résultat sera envoyé automatiquement plus tard.";
      else { status.textContent = 'Le site a refusé ce résultat. Ouvre plutôt un ticket GitHub.'; status.classList.add('err'); send.disabled = false; ticket.hidden = false; }
    }, 'primary');
    send.hidden = !!App.demo;
    screen([h('span', { text: 'Résultat' }), ' · ', h('b', { text: model || 'Modèle inconnu' })],
      results.length ? list : null,
      removed ? small("La radio ou les modes d'écoute vus sans effet ne sont plus proposés pour ce modèle. Refais la découverte pour les rétablir.") : null,
      note, small("Le résultat part avec le rapport de diagnostic (modèle, firmware, réponses de l'ampli). Aucune donnée personnelle : l'adresse IP et l'adresse MAC sont masquées."),
      status, code, actions(closeBtn(), ticket, send));
  }

  d.onclose = null;
  if (!d.open) d.showModal();
  intro();
}
window.guidedDialog = guidedDialog;
