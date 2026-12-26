'use strict';
// Récepteur Pioneer récent simulé (protocole eISCP, type VSX-LX303) : démo et tests du pont lib/eiscp.js.
// stream() renvoie une fonction qui reçoit les octets envoyés (chaîne latin1) et rend les octets de réponse.
const { frame, createDeframer, toLatin1 } = require('./eiscp');

// Zones de la fiche. volstep 0 : 0,5 dB par pas, volstep 1 : 1 dB par pas. volmax n'est qu'annoncé : comme les vrais
// appareils (Pioneer annonçant volmax="82" et montant à 200 pas, TX-NR676 annonçant 82 et montant à 100), le volume va
// jusqu'au maximum du protocole, 100 dB absolus.
const ZONES = { 1: { value: 1, name: 'Main', volmax: 82, volstep: 0 }, 2: { value: 1, name: 'Zone2', volmax: 82, volstep: 0 }, 3: { value: 0, name: 'Zone3', volmax: 0, volstep: 0 } };
const zoneOf = (zones, id) => ({ ...ZONES[id], ...zones[id] });
// Attribut à null : absent de la fiche
const zoneTag = (id, z) => `<zone id="${id}"${['value', 'name', 'volmax', 'volstep'].map((k) => (z[k] == null ? '' : ` ${k}="${z[k]}"`)).join('')}/>`;
// extra : XML ajouté à la fiche (liste de fonctions <controllist>, ou champs privés pour les tests de confidentialité)
const nriXml = (zones = {}, extra = '') => `<?xml version="1.0" encoding="utf-8"?><response status="ok"><device id="VSX-LX303">
<brand>Pioneer</brand><category>AV Receiver</category><year>2018</year><model>VSX-LX303</model><destination>xx</destination>
<friendlyname>Salon LX303</friendlyname><firmwareversion>1050-6000-3070-0010</firmwareversion>
<zonelist>${[1, 2, 3].map((id) => zoneTag(id, zoneOf(zones, id))).join('')}</zonelist>
<selectorlist count="11"><selector id="10" value="1" name="BD/DVD" zone="03" iconid="10"/><selector id="01" value="1" name="CBL/SAT" zone="03" iconid="01"/>
<selector id="02" value="1" name="GAME" zone="03" iconid="02"/><selector id="11" value="1" name="STRM BOX" zone="03" iconid="11"/>
<selector id="12" value="1" name="TV" zone="01" iconid="12"/><selector id="23" value="1" name="CD" zone="03" iconid="23"/>
<selector id="24" value="1" name="FM" zone="03" iconid="24"/><selector id="25" value="1" name="AM" zone="03" iconid="25"/>
<selector id="29" value="1" name="USB" zone="03" iconid="29"/><selector id="2B" value="1" name="NET" zone="03" iconid="2B"/>
<selector id="2E" value="1" name="BLUETOOTH" zone="03" iconid="2E"/><selector id="55" value="1" name="HDMI 5" zone="01" iconid="55"/></selectorlist>
<presetlist count="40"><preset id="01" band="1" freq="8750" name="France Inter"/><preset id="02" band="1" freq="10550" name="FIP"/><preset id="03" band="1" freq="9010" name="Nostalgie"/><preset id="04" band="0" freq="0" name=""/></presetlist>
<tuners><tuner band="FM" min="87500" max="108000" step="50"/><tuner band="AM" min="522" max="1611" step="9"/></tuners>${extra}
</device></response>`;
const NRI = nriXml();

const PIONEER_LMD = ['00', '01', '03', '05', '06', '08', '09', '0A', '0B', '0C', '0D', '0E', '0F', '11', '13', '40', '80', '82', 'FF'];
const hex2 = (n) => n.toString(16).toUpperCase().padStart(2, '0');
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

// zones : attributs de zone de la fiche à remplacer ({ 1: { volmax: 80, volstep: 1 } } : ampli à pas de 1 dB).
// nri: false : la fiche ne vient jamais (le pont part sur ses valeurs par défaut au bout de 3 s).
// nriExtra : XML ajouté à la fiche (voir nriXml).
// nriSkip : nombre de premières questions NRIQSTN laissées sans réponse (réponse perdue, ampli occupé).
function createEiscpDevice({ zones = {}, nri = true, nriExtra = '', nriSkip = 0 } = {}) {
  let skip = nriSkip;
  const xml = nriXml(zones, nriExtra);
  // Compte d'un volume en dB absolus selon le pas de la zone (départ : 53 dB = −29 dB, zones 40 dB = −42 dB)
  const step = (id) => (String(zoneOf(zones, id).volstep) === '1' ? 1 : 0.5);
  const count = (id, db) => Math.round(db / step(id));
  const maxOf = { MVL: count(1, 100), ZVL: count(2, 100), VL3: count(3, 100) };
  const s = { PWR: '01', AMT: '00', MVL: count(1, 53), SLI: '10', LMD: '80', B: 0, T: 0, TUN: 8750, PRS: 1, ZPW: '00', ZVL: count(2, 40), ZMT: '00', SLZ: '23',
    PW3: '00', VL3: count(3, 40), MT3: '00', SL3: '23', NTI: 'Demo Track', play: 'S', DIM: '01',
    IFA: 'HDMI 1,Dolby Digital,48 kHz,5.1 ch,Dolby Surround,5.1.2 ch,', IFV: 'HDMI 1,1920 x 1080p  60 Hz,YCbCr 4:4:4,24 bit,HDMI OUT,1920 x 1080p  60 Hz,YCbCr 4:4:4,24 bit,' };
  const tone = (d) => (d === 0 ? '00' : `${d > 0 ? '+' : '-'}${Math.abs(d).toString(16).toUpperCase()}`);
  const status = {
    PWR: () => s.PWR, AMT: () => s.AMT, MVL: () => hex2(s.MVL), SLI: () => s.SLI, LMD: () => s.LMD, TFR: () => `B${tone(s.B)}T${tone(s.T)}`,
    TUN: () => String(s.TUN).padStart(5, '0'), PRS: () => hex2(s.PRS), ZPW: () => s.ZPW, ZVL: () => hex2(s.ZVL), ZMT: () => s.ZMT, SLZ: () => s.SLZ,
    PW3: () => s.PW3, VL3: () => hex2(s.VL3), MT3: () => s.MT3, SL3: () => s.SL3,
    NTI: () => toLatin1(s.NTI), NRI: () => toLatin1(xml), DIM: () => s.DIM,
    IFA: () => s.IFA || 'N/A', IFV: () => s.IFV || 'N/A',
  };
  // Une commande eISCP (sans "!1") → liste de réponses (sans "!1")
  function handle(body) {
    const code = body.slice(0, 3), v = body.slice(3);
    const reply = (c) => [`${c}${status[c]()}`];
    if (code === 'NRI' && (!nri || skip-- > 0)) return [];
    if (v === 'QSTN') return status[code] ? reply(code) : [`${code}N/A`];
    switch (code) {
      case 'PWR': case 'AMT': case 'ZPW': case 'ZMT': case 'PW3': case 'MT3': if (/^0[01]$/.test(v)) { s[code] = v; return reply(code); } break;
      case 'MVL': case 'ZVL': case 'VL3': {
        const max = maxOf[code];
        if (v === 'UP' || v === 'DOWN') s[code] = clamp(s[code] + (v === 'UP' ? 1 : -1), 0, max);
        else if (/^[0-9A-F]{2}$/.test(v)) s[code] = clamp(parseInt(v, 16), 0, max); else break;
        return reply(code);
      }
      case 'SLI': case 'SLZ': case 'SL3': if (/^[0-9A-F]{2}$/.test(v)) { s[code] = v; const out = reply(code); if (code === 'SLI' && ['24', '25', '26'].includes(v)) { if (v === '25') s.TUN = 531; if (v === '24') s.TUN = 8750; out.push(...reply('TUN')); } return out; } break;
      case 'LMD': if (PIONEER_LMD.includes(v)) { s.LMD = v; return reply('LMD'); } break;
      case 'TFR': {
        let m;
        if ((m = /^([BT])([+-][0-9A-F]|00)$/.exec(v))) s[m[1]] = clamp(m[2] === '00' ? 0 : parseInt(m[2].slice(1), 16) * (m[2][0] === '-' ? -1 : 1), -10, 10);
        else if ((m = /^([BT])(UP|DOWN)$/.exec(v))) s[m[1]] = clamp(s[m[1]] + (m[2] === 'UP' ? 1 : -1), -10, 10);
        else break;
        return reply('TFR');
      }
      case 'TUN':
        if (v === 'UP' || v === 'DOWN') { s.TUN += (s.TUN >= 2000 ? 5 : 9) * (v === 'UP' ? 1 : -1); return reply('TUN'); }
        if (v === 'DIRECT') { s.digits = ''; return []; }
        if (/^\d$/.test(v) && s.digits !== undefined) { s.digits += v; if (s.digits.length >= 4 && s.TUN >= 2000) { s.TUN = +s.digits; s.digits = undefined; return reply('TUN'); } return []; }
        break;
      case 'PRS':
        if (v === 'UP' || v === 'DOWN') s.PRS = clamp(s.PRS + (v === 'UP' ? 1 : -1), 1, 40);
        else if (/^[0-9A-F]{2}$/.test(v)) s.PRS = clamp(parseInt(v, 16), 1, 40); else break;
        return reply('PRS');
      case 'NTC': if (['PLAY', 'PAUSE', 'STOP', 'TRUP', 'TRDN', 'REPEAT', 'RANDOM'].includes(v)) { if (v === 'TRUP') s.NTI = 'Next Track'; if (v === 'TRDN') s.NTI = 'Previous Track'; return reply('NTI'); } break;
      case 'OSD': if (['UP', 'DOWN', 'LEFT', 'RIGHT', 'ENTER', 'EXIT', 'HOME', 'MENU'].includes(v)) return []; break;
      default: break;
    }
    return [`${code}N/A`];
  }
  function stream() {
    const deframe = createDeframer();
    // L'ampli termine ses messages par EOF CR LF
    return (chunk) => deframe(chunk).flatMap(handle).map((b) => frame(`!1${b}\x1a\r\n`)).join('');
  }
  return { state: s, model: 'VSX-LX303', eiscp: true, handle, stream };
}

module.exports = { createEiscpDevice, NRI, nriXml };
