'use strict';
// Journal des erreurs et rapport de diagnostic (public/journal.js, logique sans DOM).
const test = require('node:test');
const assert = require('node:assert');
const Diag = require('../public/journal');

test('journal : ajout, regroupement des répétitions, non-lues, plafond, persistance', () => {
  let t = 1000, saved = null;
  const j = Diag.createJournal({ load: () => [], save: (l) => { saved = l; }, now: () => t });
  j.add({ title: 'A', raw: 'x' });
  t += 500; j.add({ title: 'A', raw: 'x' });          // répétition rapprochée : même ligne
  assert.equal(j.list().length, 1);
  assert.equal(j.list()[0].n, 2);
  assert.equal(j.unread, 1);
  t += 10000; j.add({ title: 'A', raw: 'x' });        // plus tard : nouvelle ligne
  assert.equal(j.list().length, 2);
  j.markRead();
  assert.equal(j.unread, 0);
  for (let i = 0; i < Diag.MAX + 20; i++) { t += 5000; j.add({ title: `E${i}` }); }
  assert.equal(j.list().length, Diag.MAX);
  assert.equal(j.unread, Diag.MAX);
  assert.equal(saved, j.list());
  j.add({ title: '' });                                 // sans titre : ignoré
  assert.equal(j.list()[0].title, `E${Diag.MAX + 19}`);
  j.clear();
  assert.equal(j.list().length, 0);
  assert.equal(j.unread, 0);
});

test('journal : reprend les entrées sauvegardées', () => {
  const j = Diag.createJournal({ load: () => [{ t: 1, title: 'vieux', read: true }, { t: 2, title: 'neuf' }] });
  assert.equal(j.list().length, 2);
  assert.equal(j.unread, 1);
  assert.equal(Diag.createJournal({ load: () => 'abîmé' }).list().length, 0);
});

test('refus de l\'ampli : message clair selon le code', () => {
  const e = Diag.rejectedEntry({ cmd: '3ATH', code: 'E04' }, 'Dialog Enhancement');
  assert.equal(e.sev, 'minor');
  assert.match(e.title, /Dialog Enhancement.*ne connaît pas/);
  assert.match(e.advice, /rapport/);
  assert.equal(e.raw, '3ATH → E04');
  assert.match(Diag.rejectedEntry({ cmd: 'XYZ', code: 'E02' }).title, /XYZ.*indisponible/);
  assert.match(Diag.rejectedEntry({ cmd: 'XYZ', code: 'E06' }).title, /hors limites/);
  assert.match(Diag.rejectedEntry({ cmd: 'XYZ', code: 'B00' }).title, /occupé/);
  assert.match(Diag.rejectedEntry({ cmd: 'XYZ', code: 'E09' }).title, /code E09/);
});

test('rapport : masquage, troncature de la trace, objet et nom de fichier', () => {
  const trace = Diag.createTrace(5, () => 0);
  for (let i = 0; i < 8; i++) trace.push(i % 2 ? 'rx' : 'tx', `L${i}`);
  assert.equal(trace.lines().length, 5);
  const r = Diag.buildReport({
    app: { version: '1.2.0' }, platform: 'android', host: '192.168.1.20', note: 'le réglage X ne fait rien',
    state: { model: 'VSX-930', firmware: '1.234', mac: '0009b0123456', params: { ATH: 1 }, names: { '01': 'CD' } },
    journal: [{ t: 0, sev: 'minor', title: 'T', raw: 'r' }], trace: trace.lines(), probe: true, now: () => Date.UTC(2026, 9, 18),
  });
  assert.equal(r.receiver.mac, '00:09:B0:xx:xx:xx');
  assert.equal(r.receiver.host, '192.168.1.x');
  assert.equal(r.trace.length, 5);
  assert.match(r.trace[0], /^00:00:00\.000 ← L3$/);
  assert.deepEqual(r.inputs, ['01']);
  assert.equal(r.probe, true);
  assert.equal(Diag.reportSubject(r), '[AVRpi] Report VSX-930 fw 1.234 (v1.2.0)');
  assert.equal(Diag.reportFileName(r), 'avrpi-report-VSX-930-2026-10-18.json');
  assert.match(Diag.reportBody(r), /le réglage X ne fait rien/);
  // Pas d'adresse de l'auteur dans l'appli : le mail partagé dit où déposer le fichier (issue #3)
  assert.match(Diag.reportBody(r, { repo: 'domblb/avrpi' }), /https:\/\/github\.com\/domblb\/avrpi\/issues\/new/);
  assert.equal(Diag.maskMac(null), null);
  assert.equal(Diag.maskHost('ampli.local'), "nom d'hôte masqué");
  // Sans ampli connecté, le rapport reste valide
  const empty = Diag.buildReport({});
  assert.equal(empty.receiver.model, null);
  assert.match(Diag.reportSubject(empty), /unknown model/);
});

test('ticket GitHub pré-rempli : un résumé sur le dépôt du projet, avec le code d\'envoi ou le fichier à joindre', () => {
  const r = Diag.buildReport({
    app: { version: '1.5.1' }, platform: 'android', host: '192.168.1.20', note: 'le réglage X ne fait rien & plus',
    state: { model: 'VSX-930', firmware: '1.234', mac: '0009b0123456' }, trace: [{ t: 0, dir: 'tx', text: '?SECRET' }],
    guided: { yes: 9, no: 2, unknown: 1, skipped: 0, steps: [] }, now: () => Date.UTC(2026, 9, 18),
  });
  const withCode = new URL(Diag.ticketUrl(r, { repo: 'someone/project', id: 'K7F3-9QXM' }));
  assert.equal(withCode.origin + withCode.pathname, 'https://github.com/someone/project/issues/new');
  assert.equal(withCode.searchParams.get('title'), 'Report: VSX-930 (v1.5.1)');
  const body = withCode.searchParams.get('body');
  assert.match(body, /Receiver: VSX-930 · firmware 1\.234/);
  assert.match(body, /App: v1\.5\.1 \(android\)/);
  assert.match(body, /Guided discovery: 9 working, 2 not working, 1 unsure/);
  assert.match(body, /Report code: K7F3-9QXM/);
  assert.match(body, /le réglage X ne fait rien & plus/);
  // Public : ni trace, ni adresse (même masquée), et rien à joindre quand le rapport est déjà parti
  assert.doesNotMatch(body, /SECRET|192\.168|09:B0|attach/i);
  // Sans envoi direct : le fichier du rapport est à joindre
  const noCode = new URL(Diag.ticketUrl(r, { repo: 'someone/project' })).searchParams.get('body');
  assert.match(noCode, /avrpi-report-VSX-930-2026-10-18\.json \(please attach it\)/);
  assert.doesNotMatch(noCode, /Report code/);
  // Longue remarque, ampli inconnu : l'adresse reste courte et valide
  const long = Diag.ticketUrl({ ...Diag.buildReport({}), note: 'я'.repeat(5000) }, { repo: 'someone/project' });
  assert.ok(long.length < 6000, `${long.length}`);
  assert.match(new URL(long).searchParams.get('title'), /unknown model/);
});

test('rapport : résumé de la trace (ce que l\'ampli comprend) et accès réseau annexes', () => {
  // Trace d'un ampli à commandes réduites : vraies réponses, simples « R », réponse partagée, commandes, « R » de veille
  let t = 0;
  const lines = [];
  const tx = (text) => { t += 500; lines.push({ t, dir: 'tx', text }); };
  const rx = (text, after = 60) => { lines.push({ t: t + after, dir: 'rx', text }); };
  lines.push({ t: 0, dir: 'info', text: 'connexion : connected' });
  tx('?V'); rx('VOL037');
  tx('?F'); rx('FN02');
  tx('?FL'); rx('FN02');            // question reconnue à ses premières lettres
  tx('?S'); rx('R');
  tx('?L');                         // aucune réponse
  tx('095VL'); rx('R');
  tx('VU'); rx('VOL039');
  tx('VU'); rx('VOL041');
  tx('0010SR');
  t += 30000; lines.push({ t, dir: 'rx', text: 'R' });
  t += 30000; lines.push({ t, dir: 'rx', text: 'R' });
  t += 30000; lines.push({ t, dir: 'rx', text: 'R' });
  lines.push({ t, dir: 'info', text: 'connexion : connecting' }, { t, dir: 'info', text: 'connexion : connected' });
  const s = Diag.summarize(lines);
  assert.deepEqual({ sent: s.queries.sent, answered: s.queries.answered, ack: s.queries.ack, silent: s.queries.silent }, { sent: 5, answered: 3, ack: 1, silent: 1 });
  assert.deepEqual(s.queries.acked, ['?S']);
  assert.deepEqual(s.queries.unanswered, ['?L']);
  assert.deepEqual(s.queries.shared, { FN02: ['?F', '?FL'] });
  assert.deepEqual(s.writes, [{ cmd: '095VL', n: 1, answers: ['R'] }, { cmd: 'VU', n: 2, answers: ['VOL039', 'VOL041'] }, { cmd: '0010SR', n: 1, answers: [] }]);
  assert.equal(s.idleAck, 30);
  assert.equal(s.drops, 1);

  const r = Diag.buildReport({ trace: lines, network: { ports: { 80: 'open', 8080: 'none', 60128: 'refused' },
    http: { status: { code: 200, server: 'x', body: '{"Z":[]}' + 'y'.repeat(3000) }, home: { code: 200, server: 'x', title: 'VSX-828' } } } });
  assert.equal(r.summary.queries.sent, 5);
  assert.equal(r.network.ports[80], 'open');
  assert.equal(r.network.http.status.body.length, 1500);
  assert.equal(r.network.http.home.title, 'VSX-828');
  assert.equal(Diag.buildReport({ network: { skipped: true } }).network, null);
  assert.deepEqual(Diag.buildReport({}).summary.writes, []);
});

test('journal : « merge » regroupe avec la dernière ligne de même titre, sans limite de temps', () => {
  let t = 1000;
  const j = Diag.createJournal({ now: () => t });
  j.add({ title: 'Le récepteur ne répond pas', raw: 'a', merge: true });
  t += 60000; j.add({ title: 'Le récepteur ne répond pas', raw: 'b', merge: true });
  assert.equal(j.list().length, 1);
  assert.equal(j.list()[0].n, 2);
  assert.equal(j.list()[0].raw, 'b', 'le détail le plus récent est gardé');
  assert.equal(j.unread, 1);
  j.add({ title: 'Autre' });
  j.add({ title: 'Le récepteur ne répond pas', raw: 'c', merge: true });
  assert.equal(j.list().length, 3, 'une autre erreur entre les deux : nouvelle ligne');
});

test('erreur de connexion : un titre court par famille, le texte brut reste à part', () => {
  const kind = (e) => Diag.connectionProblem(e).kind;
  assert.equal(kind('failed to connect to /192.168.3.62 (port 8102) from /192.168.3.37 (port 54820) after 5000ms: isConnected failed: EHOSTUNREACH (No route to host)'), 'unreachable');
  assert.equal(kind('failed to connect to /192.168.3.62 (port 8102) from /192.168.3.37 (port 34536) after 5000ms'), 'unreachable');
  assert.equal(kind('connect ETIMEDOUT 192.168.3.62:8102'), 'unreachable');
  assert.equal(kind('timeout'), 'unreachable');
  assert.equal(kind('connect ECONNREFUSED 192.168.3.62:23'), 'refused');
  assert.equal(kind('Software caused connection abort'), 'dropped');
  assert.equal(kind('read ECONNRESET'), 'dropped');
  assert.equal(kind('serveur local injoignable'), 'local');
  assert.equal(kind('autre chose'), 'other');
  assert.equal(kind(undefined), 'other');
  for (const e of ['timeout', 'connect ECONNREFUSED x', 'read ECONNRESET', 'serveur local injoignable', 'x']) {
    const p = Diag.connectionProblem(e);
    assert.ok(p.title && p.advice && !/\d/.test(p.title), `titre sans adresse ni port : ${p.title}`);
  }
});

test('coupure de connexion : rien au journal si elle est brève, une seule ligne si elle dure', () => {
  let t = 0;
  const j = Diag.createJournal({ now: () => t });
  const o = Diag.createOutage({ journal: j, now: () => t, graceMs: 30000 });
  // Sortie de veille du téléphone : trois tentatives ratées puis ça repart
  o.fail('Software caused connection abort', '192.168.3.62');
  t += 8000; o.fail('failed to connect to /192.168.3.62 (port 8102) from /192.168.3.37 (port 34536) after 5000ms', '192.168.3.62');
  t += 12000; o.fail('failed to connect to /192.168.3.62 (port 8102) from /192.168.3.37 (port 34124) after 5000ms', '192.168.3.62');
  t += 1000; o.ok();
  assert.equal(j.list().length, 0);
  // Ampli éteint : la coupure dure, une ligne et une seule
  t += 100000; o.fail('timeout', '192.168.3.62');
  for (let i = 0; i < 6; i++) { t += 20000; o.fail('connect EHOSTUNREACH 192.168.3.62:8102', '192.168.3.62'); }
  assert.equal(j.list().length, 1);
  assert.equal(j.list()[0].n, 1);
  assert.equal(j.list()[0].title, Diag.connectionProblem('timeout').title);
  assert.match(j.list()[0].raw, /192\.168\.3\.62/);
  // La coupure suivante, si la ligne est encore en tête, s'ajoute à son compteur
  o.ok(); t += 5000; o.fail('timeout', '192.168.3.62'); t += 40000; o.fail('timeout', '192.168.3.62');
  assert.equal(j.list().length, 1);
  assert.equal(j.list()[0].n, 2);
});
