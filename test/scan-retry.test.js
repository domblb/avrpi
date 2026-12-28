'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { Avr } = require('../lib/avr');
const { createEngine } = require('../lib/engine');
const { createProbes } = require('../lib/discovery-core');

function rig(t) {
  const calls = [], log = [], cfg = {};
  class Socket extends EventEmitter {
    constructor(h) { super(); this.host = h; }
    setTimeout() {} setEncoding() {} destroy() {}
    write(d) { calls.push([this.host, d.trim()]); }
  }
  const avr = new Avr({ createSocket: (h) => new Socket(h) });
  const store = { getConfig: () => cfg, saveConfig: (v) => Object.assign(cfg, v), loadPresets: () => [] };
  const make = (extra = {}) => {
    const engine = createEngine({ avr, store, ...extra });
    engine.subscribe((ev, data) => { if (ev === 'log' && data.dir === 'info') log.push(data.text); });
    return (path, body) => engine.handle('POST', '/api/' + path, body);
  };
  t.after(() => avr.disconnect());
  const open = (host) => { avr.connect(host, 23); avr.sock.emit('connect'); return avr.sock; };
  return { avr, calls, cfg, open, make, log };
}

for (const reply of ['B00', 'E02', '']) {
  test('aucune relance sur un autre ampli après ' + (reply || 'absence de réponse'), (t) => {
    t.mock.timers.enable({ apis: ['Date','setTimeout'], now: 100000 });
    const {avr, calls, open} = rig(t);
    avr.refresh = () => {};
    const a = open('ancien');
    avr.send('MO');
    if (reply) a.emit('data', reply + '\r');
    open('nouveau');
    t.mock.timers.tick(1500);
    assert.deepEqual(calls, [['ancien','MO']]);
  });
}
test('les derniers octets du précédent récepteur sont ignorés', t => {
  const {avr,open} = rig(t);
  avr.refresh = () => {};
  const old = open('ancien');
  open('nouveau').emit('data','VOL051\r');
  old.emit('data','VOL127\r');
  assert.equal(avr.state.volume,51);
});
test('SC-LX58, 18,26 s de silence initial sans lecture inutile', t => {
  t.mock.timers.enable({apis:['Date','setTimeout'],now:100000});
  const {avr,calls,open} = rig(t);
  const s = open('lent');
  for (let i=0;i<1826;i++) t.mock.timers.tick(10);
  const premature = calls.filter(([,cmd]) => cmd !== '?P').length;
  s.emit('data','PWR1\r');
  for (let i=0;i<40;i++) t.mock.timers.tick(10);
  assert.ok(calls.some(([,cmd])=>cmd!=='?P'));
  assert.equal(premature,0);
});
test('une identification tardive ne remplace pas le choix suivant', async t => {
  const {cfg,make} = rig(t);
  let finish;
  const post = make({identifyFn: () => new Promise(resolve=>{finish=resolve;})});
  const slow = post('connect',{host:'ancien'});
  await post('connect',{host:'nouveau',port:23});
  finish({port:8102}); await slow;
  assert.equal(cfg.host,'nouveau');
});
test('deux recherches simultanées partagent leur résultat et leur diagnostic', async t => {
  const {make,log} = rig(t);
  let n = 0;
  const post=make({discoverFn:async () => {n++;return {found:[{host:'nom-prive',source:'verified',port:23}]};}});
  const [a,b]=await Promise.all([post('discover'),post('discover')]);
  assert.deepEqual(a.body,b.body);
  assert.equal(n,1);
  assert.ok(log.some(s=>s.includes('scan') && s.includes('verified=1')));
  assert.ok(!log.join('').includes('nom-prive'));
});
test('un appareil muet ne supprime pas le second passage pour un ampli lent', async () => {
  const probes=createProbes((host,port)=>{
    const s=new EventEmitter();
    s.setEncoding=s.destroy=()=>{};
    let delay=1000;
    s.setTimeout=(ms)=>{delay=ms;};
    s.write=()=>{if(host.endsWith('.2')) setImmediate(()=>s.emit('data','PWR2\r'));};
    setImmediate(()=>s.emit(port!==23?'error':host.endsWith('.2')&&delay<50?'timeout':'connect'));
    return s;
  });
  const skip=Array.from({length:252},(_,i)=>'10.0.0.'+(i+3));
  const result=await probes.scan({prefixes:['10.0.0'],skip,ports:[23],timeout:20,retryTimeout:100,askTimeout:30});
  assert.deepEqual(result.map(d=>d.source).sort(),['silent','verified']);
});
test('sortie de veille interrompue, aucune relance sur une prise fermée', async () => {
  let n=0;
  const probes=createProbes(()=>{
    const s=new EventEmitter();
    s.setEncoding=s.destroy=()=>{};
    s.write=()=>{n++;if(n===1) setImmediate(()=>s.emit('close'));};
    setImmediate(()=>s.emit('connect'));
    return s;
  });
  assert.equal(await probes.wake('lent',23,{connectMs:90,patience:260,every:30}),false);
  assert.equal(n,1);
});
test('diagnostic sans adresse, délai réel et cause de la prochaine tentative', t=>{
  const {make,open,log}=rig(t); make();
  const s=open('nom-prive');
  s.emit('data','PWR2\r');
  s.emit('close');
  assert.ok(log.some(l=>l.includes('firstReplyMs=')));
  assert.ok(log.some(l=>l.includes('retryMs=3000') && l.includes('cause=close')));
  assert.ok(!log.join('').includes('nom-prive'));
});
test('relance légitime sur la même liaison, annulée par un contre-ordre', t=>{
  t.mock.timers.enable({apis:['Date','setTimeout'],now:100000});
  const {avr,open,calls}=rig(t);
  avr.refresh=()=>{};
  const s=open('local');
  avr.send('MO');
  s.emit('data','B00\r');
  for(let i=0;i<60;i++) t.mock.timers.tick(10);
  assert.deepEqual(calls.map(x=>x[1]),['MO','MO']);
  s.emit('data','B00\r');
  avr.send('MF');
  s.emit('data','MUT1\r');
  for(let i=0;i<150;i++) t.mock.timers.tick(10);
  assert.deepEqual(calls.map(x=>x[1]),['MO','MO','MF']);
});
test('écran de recherche, pas de connexion automatique à un candidat muet ou après un choix manuel', async ()=>{
  const src = require('node:fs').readFileSync(require.resolve('../public/boot.js'),'utf8');
  const vm=require('node:vm');
  const calls=[];
  let finish;
  const empty=()=>{};
  const ctx=vm.createContext({
    App:{status:'disconnected',api:(url,params)=>url==='/api/discover'?new Promise(r=>{finish=r;}):url==='/api/discover/stop'?Promise.resolve({}):calls.push(params.host)},
    $:()=>({classList:{add:empty,remove:empty},style:{}}),connState:{hidden:true},connReport:{hidden:true},lostHost:null,foundEl:{},logEl:{},
    hideDiag:empty,endWait:empty,showWait:empty,setConnState:empty,syncConnButtons:empty,noteLost:empty,lostAgain:()=>false,plog:empty,setMsg:empty,addFound:empty,lastTarget:null,diagFor:null,shown:null,
  });
  const start = src.indexOf('let connectionChoice')>=0 ? src.indexOf('let connectionChoice') : src.indexOf('async function connect(host');
  vm.runInContext(src.slice(start,src.indexOf('for (const [b] of scanBtns) b.onclick')),ctx);
  const outcome = source=>({found:[{host:'result',port:23,source}]});
  let pending=ctx.discover();finish(outcome('silent'));await pending;
  pending=ctx.discover();await ctx.connect('manual',23);finish(outcome('verified'));await pending;
  pending=ctx.discover();finish(outcome('verified'));await pending;
  assert.deepEqual(calls,['manual','result']);
});
// Coupure qui dure (ampli débranché pour la nuit) : une ligne par tentative tant que le délai grandit, plus rien une
// fois au plafond. La trace est circulaire : une ligne toutes les 30 s effaçait ce qui avait précédé la coupure.
test('coupure longue : plus de ligne de relance une fois le délai au plafond, de nouveau après une liaison rétablie', (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 100000 });
  const { avr, make, log } = rig(t); make();
  const delays = () => log.filter((l) => l.includes('retryMs=')).map((l) => /retryMs=(\d+)/.exec(l)[1]);
  avr.connect('local', 23);
  for (let i = 0; i < 12; i++) { avr.sock.emit('close'); t.mock.timers.tick(30000); }
  assert.deepEqual(delays(), ['3000', '6000', '12000', '24000', '30000']);
  avr.sock.emit('connect'); avr.sock.emit('data', 'PWR0\r');
  t.mock.timers.tick(60000);
  avr.sock.emit('close');
  assert.equal(delays().length, 6, 'la coupure suivante est de nouveau notée');
});
// Démo lancée pendant qu'une recherche tourne : le résultat de la recherche ne doit pas la remplacer par une connexion
test('écran de recherche, pas de connexion automatique après le lancement de la démo', async () => {
  const src = require('node:fs').readFileSync(require.resolve('../public/boot.js'), 'utf8');
  const vm = require('node:vm');
  const calls = [];
  let finish;
  const empty = () => {};
  const ctx = vm.createContext({
    App: { status: 'disconnected', api: (url, params) => (url === '/api/discover' ? new Promise((r) => { finish = r; }) : url === '/api/connect' ? calls.push(params.host) : Promise.resolve({})) },
    $: () => ({ classList: { add: empty, remove: empty }, style: {} }), connState: { hidden: true },connReport:{hidden:true}, lostHost: null, foundEl: {}, logEl: {},
    hideDiag: empty, endWait: empty, showWait: empty, setConnState: empty, syncConnButtons: empty, noteLost: empty, lostAgain: () => false, plog: empty, setMsg: empty, addFound: empty, lastTarget: null, diagFor: null, shown: null,
  });
  const a = src.indexOf('let connectionChoice'), demo = src.indexOf('const startDemo');
  assert.ok(a >= 0 && demo >= 0);
  vm.runInContext(src.slice(a, src.indexOf('for (const [b] of scanBtns) b.onclick')), ctx);
  vm.runInContext(src.slice(demo, src.indexOf('\n', demo)).split('const startDemo').join('var startDemo'), ctx);
  const pending = ctx.discover();
  ctx.startDemo('fy11');                                   // l'état « démo » n'est pas encore revenu du moteur
  finish({ found: [{ host: 'result', port: 23, source: 'verified' }] });
  await pending;
  assert.deepEqual(calls, [], 'la démo choisie n\'est pas remplacée par l\'ampli trouvé');
});
