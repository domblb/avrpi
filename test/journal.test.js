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

test('rapport : une réponse arrivée après la question suivante revient à sa question (SC-LX87)', () => {
  // Relevé réel : ?RGB19 à 25.058, ?RGB20 à 25.139, puis RGB19… à 25.159 et RGB20… à 25.245
  const lines = [
    { t: 25058, dir: 'tx', text: '?RGB19' }, { t: 25139, dir: 'tx', text: '?RGB20' },
    { t: 25159, dir: 'rx', text: 'RGB190HDMI 1' }, { t: 25245, dir: 'rx', text: 'RGB200HDMI 2' },
    { t: 25300, dir: 'tx', text: '?F' }, { t: 25380, dir: 'tx', text: '?FL' }, { t: 25400, dir: 'rx', text: 'FN02' },
  ];
  const q = Diag.summarize(lines).queries;
  assert.deepEqual(q.unanswered, ['?F'], 'pas de code à 2 lettres reconnu dans FN02 : il va à la dernière question');
  assert.equal(q.answered, 3);
  assert.deepEqual(q.shared, {});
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
  // La coupure se termine : la ligne reste, comme un fait passé (ni majeure, ni non lue)
  o.ok();
  assert.deepEqual([j.list().length, j.list()[0].sev, j.unread], [1, 'minor', 0]);
  // La coupure suivante est signalée à son tour ; finie, elle rejoint la précédente (une ligne, un compteur)
  t += 5000; o.fail('timeout', '192.168.3.62'); t += 40000; o.fail('timeout', '192.168.3.62');
  assert.deepEqual([j.list().length, j.list()[0].sev, j.unread], [2, 'major', 1]);
  o.ok();
  assert.deepEqual([j.list().length, j.list()[0].n, j.unread], [1, 2, 0]);
});

test('comptage des appareils : premier lancement du jour, du mois, après installation, sans identifiant', () => {
  const mem = {};
  const st = { get: (k, d) => (k in mem ? mem[k] : d), set: (k, v) => { mem[k] = v; } };
  const launch = (fresh, iso) => { const now = new Date(iso), q = Diag.launchFlags(st, fresh, now); Diag.launchDone(st, now); return q; };   // signal reçu par le site
  assert.equal(launch(true, '2026-12-10T08:00:00Z'), '&d=1&m=1&n=1');
  assert.equal(launch(false, '2026-12-10T21:00:00Z'), '', 'deuxième lancement du jour : rien');
  assert.equal(launch(false, '2026-12-11T07:00:00Z'), '&d=1');
  assert.equal(launch(false, '2027-01-02T07:00:00Z'), '&d=1&m=1');
  // Appli déjà utilisée avant 1.5.3 : comptée dans le jour et le mois, pas comme une installation
  assert.equal(Diag.launchFlags({ get: (k, d) => d, set() {} }, false, new Date('2026-12-10T08:00:00Z')), '&d=1&m=1');
});

test('modèle d\'ampli pour l\'étude de compatibilité : une fois par jour et par modèle, rien d\'autre sur l\'ampli', () => {
  const mem = {};
  const st = { get: (k, d) => (k in mem ? mem[k] : d), set: (k, v) => { mem[k] = v; } };
  const amp = { model: 'SC-LX87', mac: '74:5E:1C:00:11:22', friendlyName: 'Salon', protocol: 'pioneer' };
  const q = Diag.ampQuery(st, amp, new Date('2026-12-10T08:00:00Z'));
  assert.equal(q, '&amp=SC-LX87&proto=pioneer&d=1&m=1');
  Diag.ampDone(st, amp, new Date('2026-12-10T08:00:00Z'));   // signal reçu par le site
  assert.ok(!/74|Salon/.test(q), 'ni MAC ni nom');
  assert.equal(Diag.ampQuery(st, amp, new Date('2026-12-10T20:00:00Z')), null, 'déjà signalé aujourd\'hui');
  assert.equal(Diag.ampQuery(st, amp, new Date('2026-12-11T08:00:00Z')), '&amp=SC-LX87&proto=pioneer&d=1');
  assert.equal(Diag.ampQuery(st, { model: 'VSX-LX303', protocol: 'eiscp' }, new Date('2026-12-11T09:00:00Z')), '&amp=VSX-LX303&proto=eiscp&d=1&m=1');
  assert.equal(Diag.ampQuery(st, { model: 'VSX-828', limited: true }, new Date('2026-12-11T09:00:00Z')), '&amp=VSX-828&proto=pioneer&lim=1&d=1&m=1');
  assert.equal(Diag.ampQuery(st, { model: null }), null);
});

test('rapport : aucune adresse complète, aucun nom réseau ni modèle de téléphone, où que ce soit', () => {
  const ua = 'Mozilla/5.0 (Linux; Android 14; SM-G991B Build/UP1A.231005.007; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/131.0.6778.135 Mobile Safari/537.36';
  const r = Diag.buildReport({
    app: { version: '1.5.3' }, platform: 'android', host: '192.168.1.20',
    state: { model: 'VSX-921', firmware: '1-234', mac: '0005CD123456', friendlyName: 'Salon de Dom', params: {} },
    config: { commandDelay: 80, userAgent: ua },
    trace: [
      { t: 1, dir: 'info', text: 'connected 192.168.1.20:8102' },
      { t: 2, dir: 'tx', text: '?SVB' }, { t: 3, dir: 'rx', text: 'SVB0005CD123456' },
      { t: 4, dir: 'tx', text: '?SSO' }, { t: 5, dir: 'rx', text: 'SSOSalon de Dom' },
      { t: 6, dir: 'tx', text: '?V' }, { t: 7, dir: 'rx', text: 'VOL091' },
    ],
    journal: [{ t: 8, sev: 'major', title: 'Récepteur injoignable (192.168.1.20)', raw: '192.168.1.20 · failed to connect to /192.168.1.20 (port 8102) from /192.168.1.57 (port 41234)', n: 2 }],
    network: { ports: { 80: true }, http: { status: { code: 200, server: 'x', body: 'MAC 00:05:CD:12:34:56 IP 192.168.1.20 name Salon de Dom' }, home: { code: 200, title: 'Salon de Dom' } } },
  });
  const all = JSON.stringify(r);
  for (const secret of ['123456', '12:34:56', '192.168.1.20', '192.168.1.57', 'Salon de Dom', 'SM-G991B', 'Build/']) assert.ok(!all.includes(secret), `« ${secret} » présent dans le rapport`);
  // Ce qui sert au diagnostic reste lisible
  assert.equal(r.receiver.name, null);
  assert.equal(r.receiver.mac, '00:05:CD:xx:xx:xx');
  assert.deepEqual(r.trace.map((l) => l.replace(/^\S+ /, '')), ['· connected 192.168.1.x:8102', '→ ?SVB', '← SVB00:05:CD:xx:xx:xx', '→ ?SSO', '← SSO(masked)', '→ ?V', '← VOL091']);
  assert.equal(r.journal[0].raw, '192.168.1.x · failed to connect to /192.168.1.x (port 8102) from /192.168.1.x (port 41234)');
  assert.equal(r.journal[0].title, 'Récepteur injoignable (192.168.1.x)');
  assert.equal(r.config.userAgent, 'Android 14 · Chrome 131');
  assert.equal(r.config.commandDelay, 80);
  assert.ok(r.summary.queries.answered >= 2, 'le résumé compte toujours les réponses, masquées ou non');
});

test('rapport : identifiant du navigateur réduit au système et au moteur', () => {
  const ua = (u) => Diag.buildReport({ config: { userAgent: u } }).config.userAgent;
  assert.equal(ua('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'), 'Windows · Chrome 131');
  assert.equal(ua('Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0'), 'Linux · Firefox 133');
  assert.equal(ua('Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1'), 'iOS 18 · Safari 18');
  assert.equal(ua(''), null);
  assert.equal(Diag.buildReport({}).config.userAgent, undefined, 'pas de champ ajouté quand il n\'y en avait pas');
});

test('modèle d\'ampli : une seule requête par jour même si le stockage local ne retient rien', () => {
  const dead = { get: (k, d) => d, set() {} }, day = new Date('2026-12-10T10:00:00Z');
  const s = { model: 'VSX-DEAD1', protocol: 'pioneer' };
  assert.ok(Diag.ampQuery(dead, s, day), 'première fois : signalé');
  assert.equal(Diag.ampQuery(dead, s, day), null, 'même jour, même modèle : plus rien (le rendu l\'appelle à chaque état)');
  assert.ok(Diag.ampQuery(dead, s, new Date('2026-12-11T10:00:00Z')), 'le lendemain : de nouveau');
});

// Un signal de comptage n'est noté « fait » qu'une fois reçu par le site : hors ligne ou site indisponible, il repart au
// lancement suivant, sinon le téléphone manquerait dans le compte du jour, du mois, ou des installations.
const memStore = () => { const mem = {}; return { mem, get: (k, d) => (k in mem ? mem[k] : d), set: (k, v) => { mem[k] = v; } }; };
const relaunch = () => { delete require.cache[require.resolve('../public/journal')]; return require('../public/journal'); };   // l'appli redémarre

test('comptage des appareils : un signal non reçu (hors ligne, site en panne) repart au lancement suivant, installation comprise', async () => {
  const st = memStore(), asked = [];
  const offline = (q) => { asked.push(q); return Promise.reject(new Error('offline')); };
  const down = (q) => { asked.push(q); return Promise.resolve({ ok: false }); };
  const up = (q) => { asked.push(q); return Promise.resolve({ ok: true }); };
  await Diag.launchPing(st, true, offline, new Date('2026-12-10T08:00:00Z')).catch(() => {});
  // Au lancement suivant l'appli a déjà écrit ses réglages : ce n'est plus un « premier lancement » pour elle
  await Diag.launchPing(st, false, down, new Date('2026-12-10T21:00:00Z'));
  await Diag.launchPing(st, false, up, new Date('2026-12-12T07:00:00Z'));
  await Diag.launchPing(st, false, up, new Date('2026-12-12T09:00:00Z'));
  await Diag.launchPing(st, false, up, new Date('2026-12-13T09:00:00Z'));
  assert.deepEqual(asked, ['&d=1&m=1&n=1', '&d=1&m=1&n=1', '&d=1&m=1&n=1', '', '&d=1']);
});

test('comptage des appareils : la réponse du site est rendue telle quelle à l\'appelant, l\'échec aussi', async () => {
  const res = { ok: true, json: async () => ({ latest: { version: '1.5.3' } }) };
  assert.equal(await Diag.launchPing(memStore(), false, () => Promise.resolve(res)), res);
  await assert.rejects(Diag.launchPing(memStore(), false, () => Promise.reject(new Error('offline'))), /offline/);
});

test('modèle d\'ampli : un signal non reçu repart au lancement suivant, avec le drapeau du mois ; jamais une requête par rendu', async () => {
  const st = memStore(), asked = [], amp = { model: 'VSX-RETRY', protocol: 'pioneer' };
  const offline = (q) => { asked.push(q); return Promise.reject(new Error('offline')); };
  const up = (q) => { asked.push(q); return Promise.resolve({ ok: true }); };
  let D = relaunch();
  await D.ampPing(st, amp, offline, new Date('2026-12-10T08:00:00Z'));
  await D.ampPing(st, amp, up, new Date('2026-12-10T08:00:05Z'));          // rendu suivant, même lancement : rien
  D = relaunch();
  await D.ampPing(st, amp, up, new Date('2026-12-10T20:00:00Z'));
  D = relaunch();
  await D.ampPing(st, amp, up, new Date('2026-12-10T22:00:00Z'));          // déjà reçu aujourd'hui : rien
  await D.ampPing(st, amp, up, new Date('2026-12-11T08:00:00Z'));
  assert.deepEqual(asked, ['&amp=VSX-RETRY&proto=pioneer&d=1&m=1', '&amp=VSX-RETRY&proto=pioneer&d=1&m=1', '&amp=VSX-RETRY&proto=pioneer&d=1']);
  assert.equal(await D.ampPing(st, { model: null }, up), undefined, 'pas de modèle : aucune requête');
  assert.equal(asked.length, 3);
});
