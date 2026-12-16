'use strict';
// Audit de la 1.5.6 (veille, mode Basic, ECN, volume eISCP sans fiche) : simulateurs en m?moire.
const test=require('node:test');
const assert=require('node:assert/strict');
const {rig,stop,wait,until,createEiscpDevice}=require('./_rig');
const {frame,toLatin1}=require('../lib/eiscp');
const {nriXml}=require('../lib/fake-eiscp');
const {parseEcn}=require('../lib/discovery-core');
const {Avr}=require('../lib/avr');
const {createEngine}=require('../lib/engine');
const {EventEmitter}=require('node:events');
function classic(t) {
  t.mock.timers.enable({apis:['Date','setTimeout'],now:100000});
  const sent=[],changes=[],stored={host:'sim',port:23};
  let scans=0;
  class Socket extends EventEmitter {
    setEncoding(){} setTimeout(){} destroy(){}
    write(d){sent.push(d.trim())}
  }
  const avr=new Avr({createSocket:()=>new Socket()});
  const engine=createEngine({avr,discoverFn:async()=>{scans++;return [];},store:{getConfig:()=>stored,saveConfig:v=>Object.assign(stored,v),loadPresets:()=>[]}});
  avr.refresh=()=>{}; avr.gapMs=10; avr.on('status',s=>changes.push(s));
  avr.connect('sim',23); const sock=avr.sock; sock.emit('connect');
  const data=s=>sock.emit('data',s+'\r');
  const advance=ms=>{for(let i=0;i<ms;i+=10)t.mock.timers.tick(10)};
  t.after(()=>avr.disconnect());
  return {avr,engine,sock,sent,changes,data,advance,scans:()=>scans};
}
test('Veille après allumage puis extinction volontaire, cause de coupure',t=>{
  const r=classic(t); r.data('PWR1'); r.avr.send('PO'); r.advance(200); r.data('PWR0');
  r.advance(2000);r.avr.send('PF');r.advance(100);r.data('PWR1');r.advance(1000);
  r.sock.emit('error',new Error('offline'));r.sock.emit('close');
  assert.equal(!!r.changes.at(-1).standbyDrop,true,JSON.stringify(r.changes.at(-1)));
});
test('Veille réseau désactivée, aucune recherche de nouvelle IP au premier échec',async t=>{
  const r=classic(t); r.data('PWR0'); r.data('STJ0');r.advance(200);r.data('PWR1');
  r.sock.emit('error',new Error('offline'));r.sock.emit('close');
  assert.ok(r.changes.at(-1).standbyDrop);
  await Promise.resolve(); await Promise.resolve();
  assert.equal(r.scans(),0);
});
test('Mode Basic connu via SSA2, refus audio E02 sans texte sur afficheur',t=>{
  const r=classic(t);r.data('PWR0');r.data('SSA2');assert.equal(r.avr.state.params.SSA,2);
  r.avr.send('1TO');
  for(let i=0;i<5;i++){r.advance(30);r.data('E02');r.advance(500*(i+1));}
  assert.deepEqual(r.sent,['1TO']);
});
test('Une consigne en attente de reprise devient inutile si la zone principale passe en veille',t=>{
  const r=classic(t);r.data('PWR0');r.avr.send('01FN');r.advance(20);r.data('E02');
  r.advance(150);r.data('PWR1');r.advance(500);assert.deepEqual(r.sent,['01FN']);
});
test('Identification eISCP par ECN sur un port annoncé différent de 60128',async t=>{
  const r=classic(t);
  const d=parseEcn('sim','!1ECNVSX-LX303/60129/XX/000000000000\r');
  assert.equal(d.eiscp,true);
  // Même passage par le scan et le moteur qu'en application, y compris si un ancien client oublie proto.
  const engine = createEngine({avr:r.avr, discoverFn:async()=>[d],store:{getConfig:()=>({}),saveConfig:()=>{},loadPresets:()=>[]}});
  const found = (await engine.handle('POST','/api/discover',{})).body.found[0];
  await engine.handle('POST','/api/connect',{host:found.host,port:found.port});
  assert.equal(r.avr.proto,'eiscp');
});
test('eISCP sans fiche, la limite utilisateur à -20 dB est respectée',async t=>{
  const dev=createEiscpDevice({nri:false,zones:{1:{volstep:1}}});
  dev.state.MVL=62; // 62 - 82 = -20 dB.
  const r=rig({eiscpDev:dev,store:{cfg:{maxVolume:121,commandDelay:30}}});
  t.after(()=>stop(r)); r.avr.gapMs=5;
  r.avr.connect('sim',60128); await r.synced();
  assert.equal(r.avr.state.volume,null); assert.equal(r.engine.snapshot().maxVolume,121);
  for(let i=0;i<4;i++){await r.post('/api/cmd',{name:'volumeUp'});await wait(150)}
  assert.ok(dev.state.MVL<=62,'compte final '+dev.state.MVL+', commandes '+r.frames.filter(f=>f==='MVLUP').length);
});
test('NRI tardive, réintégrer modèle, sélecteurs et zones dans la session',async t=>{
  const dev=createEiscpDevice({nri:false});
  const r=rig({eiscpDev:dev}); t.after(()=>stop(r));r.avr.gapMs=5;
  r.avr.connect('sim',60128);await r.synced();
  const after=r.frames.length;
  const xml=nriXml({3:{value:1,volmax:82,volstep:0}});
  r.raws.at(-1).emit('data',frame('!1NRI'+toLatin1(xml)+'\x1a\r\n')); await wait(800);
  const s=r.avr.state;
  assert.equal(s.eiscp.card.model,'VSX-LX303');
  assert.equal(s.model,'VSX-LX303',JSON.stringify({model:s.model,card:s.eiscp.card.model,z3:s.z3.power,sent:r.frames.slice(after)}));
});
test('Une réponse NRI indisponible ne doit pas compter comme fiche valide',async t=>{
  const dev=createEiscpDevice({nri:false});const r=rig({eiscpDev:dev});t.after(()=>stop(r));
  r.avr.gapMs=5;r.avr.connect('sim',60128);
  await until(()=>r.frames.includes('NRIQSTN'));
  r.raws.at(-1).emit('data',frame('!1NRIN/A\x1a\r\n'));
  await r.synced();
  assert.equal(r.avr.state.volume,null,'volume dévoilé malgré NRI indisponible, valeur '+r.avr.state.volume);
});

test('NRI sans volstep puis fiche complète, rappel de preset sans augmentation',async t=>{
  const dev=createEiscpDevice({zones:{1:{volstep:null}}});dev.state.MVL=40;
  const r=rig({eiscpDev:dev}); t.after(()=>stop(r));r.avr.gapMs=5;
  r.avr.connect('sim',60128);await r.synced();
  const saved=await r.post('/api/presets',{name:'Volume',fields:['volume']});
  assert.equal(saved.status,200);
  const preset=r.store.presets[0];
  const xml=nriXml({1:{volstep:0}});
  r.raws.at(-1).emit('data',frame('!1NRI'+toLatin1(xml)+'\x1a\r\n'));
  await until(()=>r.avr.state.volume===37,2000);
  const result=await r.post('/api/presets/'+preset.id+'/apply',{});
  assert.equal(result.status,200); await wait(300);
  assert.ok(dev.state.MVL<=40,JSON.stringify({start:40,saved:preset.data,applied:dev.state.MVL,sent:result.body.sent}));
});
test('NRI indisponible puis fiche complète, rappel de preset sans augmentation',async t=>{
  const dev=createEiscpDevice({nri:false});dev.state.MVL=40;
  const r=rig({eiscpDev:dev}); t.after(()=>stop(r));r.avr.gapMs=5;
  r.avr.connect('sim',60128);await until(()=>r.frames.includes('NRIQSTN'));
  r.raws.at(-1).emit('data',frame('!1NRIN/A\x1a\r\n')); await r.synced();
  const saved=await r.post('/api/presets',{name:'Volume',fields:['volume']});
  assert.equal(saved.status,200);const preset=r.store.presets[0];
  r.raws.at(-1).emit('data',frame('!1NRI'+toLatin1(nriXml())+'\x1a\r\n'));
  await until(()=>r.avr.state.volume===37,2000);
  const result=await r.post('/api/presets/'+preset.id+'/apply',{});
  assert.equal(result.status,200); await wait(300);
  assert.ok(dev.state.MVL<=40,JSON.stringify({start:40,saved:preset.data,applied:dev.state.MVL,sent:result.body.sent}));
});

test('Rappel dans une nouvelle session avec volstep désormais connu',async ()=>{
  const store={cfg:{commandDelay:30},presets:[]};
  const dev1=createEiscpDevice({zones:{1:{volstep:null}}});dev1.state.MVL=40;
  const r1=rig({eiscpDev:dev1,store});
  try {
    r1.avr.gapMs=5;r1.avr.connect('sim',60128);await r1.synced();
    const res=await r1.post('/api/presets',{name:'Soir',fields:['input','volume']});
    assert.equal(res.status,200);
  } finally {stop(r1)}
  const dev2=createEiscpDevice();dev2.state.MVL=40;
  const r2=rig({eiscpDev:dev2,store});
  try{
    r2.avr.gapMs=5;r2.avr.connect('sim',60128);await r2.synced();
    assert.equal(r2.avr.state.volume,37);
    const res=await r2.post('/api/presets/'+store.presets[0].id+'/apply',{});
    assert.equal(res.status,200);await wait(250);
    assert.ok(dev2.state.MVL<=40,JSON.stringify({start:40,saved:store.presets[0].data,applied:dev2.state.MVL,sent:res.body.sent}));
  } finally {stop(r2)}
});
test('Zone 2 eISCP sans fiche, la limite utilisateur à -20 dB est respectée',async t=>{
  const dev=createEiscpDevice({nri:false,zones:{2:{volstep:1}}});
  dev.state.ZVL=62;dev.state.ZPW='01';
  const r=rig({eiscpDev:dev,store:{cfg:{maxVolume:121,commandDelay:30}}});
  t.after(()=>stop(r));r.avr.gapMs=5;r.avr.connect('sim',60128);await r.synced();
  assert.equal(r.engine.snapshot().zoneMaxVolume,61);
  for(let i=0;i<4;i++){await r.post('/api/cmd',{name:'z2VolUp'});await wait(150)}
  assert.ok(dev.state.ZVL<=62,'compte zone 2 final '+dev.state.ZVL+', commandes '+r.frames.filter(f=>f==='ZVLUP').length);
});
