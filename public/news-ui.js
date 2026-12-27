'use strict';
// Fenêtre « Nouveautés » : ouverte une fois au premier lancement qui suit une mise à jour, puis à la demande (À propos).
// D'abord les corrections du modèle de l'utilisateur, puis ce qui concerne tout le monde. Données : news.js.

// Modèle à montrer d'office : l'ampli connecté, sinon le dernier utilisé (retenu par Diag.ampDone). Rien en démo.
function newsModel() {
  if (!App.demo && App.state?.model) return App.state.model;
  const seen = Object.entries(store.get('ampSeen', {}) || {}).sort((a, b) => (a[1] < b[1] ? 1 : -1));
  return seen.length ? seen[0][0] : '';
}
// from : code de la dernière mise à jour déjà vue ; 0 = tout depuis News.SINCE
function newsDialog(from = 0) {
  const d = $('#dlg'), box = h('div', { class: 'news' });
  let picked = null, shown = null, seen = from;
  const list = (items) => h('ul', { class: 'news-list' }, items.map((text) => h('li', { text })));
  const allBtn = h('button', { class: 'btn', type: 'button', text: 'Tout voir', hidden: !seen, onclick: () => { seen = 0; allBtn.hidden = true; fill(); } });
  function fill() {
    const ups = News.since(seen), mine = newsModel(), model = picked ?? mine;
    shown = mine;
    const feats = ups.flatMap((u) => u.features), general = ups.flatMap((u) => u.general);
    const others = News.models(ups).filter((m) => !mine || !News.same(mine, m));
    box.innerHTML = '';
    box.append(h('p', { class: 'muted', style: 'margin:0;font-size:13px', text: seen ? 'Ce qui a changé depuis la version que tu avais.' : `Ce qui a changé depuis la version ${News.SINCE}.` }));
    if (mine || others.length) {
      const fixes = model ? News.fixesFor(model, ups).map((f) => f.text) : [];
      const pick = h('select', { 'aria-label': "Modèle d'ampli", onchange: () => { picked = pick.value; fill(); } },
        mine ? h('option', { value: mine, text: `${mine} (ton ampli)` }) : h('option', { value: '', text: 'Choisis ton modèle' }),
        others.map((m) => h('option', { value: m, text: m })));
      pick.value = model;
      box.append(h('h4', { text: 'Corrections par modèle' }), pick);
      if (fixes.length) box.append(list(fixes));
      else if (model) box.append(h('p', { class: 'muted', style: 'margin:0;font-size:13px', text: 'Pas de correction propre à ce modèle. Ce qui suit le concerne aussi.' }));
    }
    if (feats.length) box.append(h('h4', { text: 'Nouvelles fonctions' }), list(feats));
    if (general.length) box.append(h('h4', { text: 'Pour tous les amplis' }), list(general));
  }
  d.innerHTML = ''; d.dataset.sheet = 'news';
  fill();
  d.append(h('h3', { text: 'Nouveautés' }), box,
    h('div', { class: 'actions' }, allBtn, h('button', { class: 'btn primary', type: 'button', text: 'Fermer', onclick: () => d.close() })));
  // L'ampli se connecte pendant la lecture : ses corrections passent devant, sauf si un modèle a été choisi à la main
  window.newsRefresh = () => { if (d.open && d.dataset.sheet === 'news' && box.isConnected && picked === null && newsModel() !== shown) fill(); };
  d.onclose = () => { if (d.open) return; window.newsRefresh = null; if (d.dataset.sheet === 'news') delete d.dataset.sheet; };
  if (!d.open) d.showModal();
}
// Au lancement : une seule fois par mise à jour. Installation neuve : rien à annoncer, mais la suite se compte d'ici.
// Version d'avant inconnue (cette fenêtre n'existait pas encore) : tout depuis News.SINCE.
function offerWhatsNew(fresh = FIRST_RUN) {
  const seen = store.get('newsBuild', null), latest = News.latest();
  if (fresh || seen >= latest) { if (seen !== latest) store.set('newsBuild', Math.max(latest, seen || 0)); return false; }
  if ($('#dlg').open) return false;
  store.set('newsBuild', latest);
  newsDialog(seen || 0);
  return true;
}
window.newsDialog = newsDialog;
window.offerWhatsNew = offerWhatsNew;
