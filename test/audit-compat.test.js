'use strict';
// Audit de compatibilité (Solo, import CLV, zones LX303, tonalité de zone 2, prise muette, WebView ancienne).
// Repose sur test/_dom.js et test/_rig.js du 13/12/2026. Aucune connexion réseau.
// Les assertions expriment le résultat souhaité. Les échecs signalent les écarts.
const test = require('node:test');
const assert = require('node:assert/strict');
const {rig,stop,wait,createDevice,createEiscpDevice} = require('./_rig');
const {load} = require('./_dom');
async function connected(t, opts, port=60128) {
  const r = rig(opts);
  t.after(() => stop(r));
  r.avr.gapMs = 5;
  r.avr.connect('x',port);
  await r.synced();
  return r;
}
test('Solo interrompu, autre ampli à la même adresse', async t => {
  const store = {cfg:{host:'x',port:23,commandDelay:30}};
  function device(model,mac,level) {
    const dev = createDevice({demo:true,profile:'fy11'});
    dev.state.levels.fill(level);
    return {dev,store,echoMs:2,reply:(cmd,lines) => cmd==='?RGD' ? ['RGD<'+model+'/AB>'] : cmd==='?SVB' ? ['SVB'+mac] : lines};
  }
  const a = await connected(t,device('VSX-921','000000000001',54),23);
  await a.post('/api/solo',{index:1});
  await wait(50);
  assert.ok(store.cfg.soloBackup);
  stop(a);
  const b = await connected(t,device('VSX-1021','000000000002',50),23);
  await wait(300);
  assert.equal(b.avr.state.model,'VSX-1021');
  assert.deepEqual(b.written.filter(c => /^\d+ILV$/.test(c)),[]);
});
test('Import CLV vers ILV, aucun champ inconnu converti en 00', async t => {
  const r = await connected(t,{profile:'fy11',echoMs:2},23);
  const original = [...r.avr.state.levels];
  const levels = Array(18).fill(null);
  for (const i of [0,1,2,3,4,8]) levels[i]=54;
  const res = await r.post('/api/presets/import',{presets:[{name:'CLV',data:{levels}}]});
  assert.equal(res.status,200);
  const start = r.written.length;
  await r.post('/api/presets/'+res.body.presets[0].id+'/apply',{});
  await wait(150);
  const writes = r.written.slice(start).filter(s=>/^\d+ILV$/.test(s));
  // Accepter aussi un refus explicite de la partie incompatible.
  for (const s of writes) assert.equal(s,original.map((v,i)=>levels[i]??v).join('')+'ILV');
});
test('VSX-LX303, sources annoncées pour la zone 2', async t => {
  const r = await connected(t,{eiscpDev:createEiscpDevice()});
  const l = load(['core.js','view-home.js']);
  l.ctx.sample = r.avr.state;
  l.ctx.meta = r.engine.snapshot();
  const ids = l.run("App.state=sample;App.meta=meta;zoneInputs('z2')");
  assert.deepEqual([...ids].sort(),['01','02','06','10','17','25','26','33','49']);
});
test('Zone 2, aucune tonalité lue, 0 et +/-3 dB ne doivent pas envoyer -6 dB', async t => {
  const r = await connected(t,{eiscpDev:createEiscpDevice()});
  await r.post('/api/cmd',{name:'z2PowerOn'});
  await wait(120);
  const start = r.frames.length;
  for (const arg of [0,3,-3]) {
    await r.post('/api/cmd',{name:'z2BassSet',arg});
    await wait(180);
  }
  assert.deepEqual(r.frames.slice(start).filter(s=>s==='ZTNB-6'),[]);
});
test('Une prise eISCP muette ne confirme pas la présence du récepteur', async t => {
  const r = rig({eiscpDev:{stream:()=>()=>''}});
  t.after(()=>stop(r));
  r.avr.gapMs=5;
  r.avr.connect('x',60128);
  await wait(5000);
  assert.ok(!(r.avr.status==='connected' && r.avr.heard),'connecté et réponse détectée avec zéro octet reçu');
});
test('WebView sans Object.hasOwn, commande de sourdine', async t => {
  const r = await connected(t,{profile:'fy11',echoMs:2},23);
  const own = Object.hasOwn;
  let res;
  try {
    Object.hasOwn = undefined;
    res = await r.post('/api/cmd',{name:'muteOn'});
  } finally { Object.hasOwn=own; }
  assert.equal(res.status,200,JSON.stringify(res.body));
});
