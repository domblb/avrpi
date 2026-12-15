'use strict';
// Light theme contrast (WCAG 2.x): reads public/style.css, resolves the custom properties of each theme and checks the
// contrast of every foreground/background pair the light theme draws. A guard checks the dark theme did not move.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const CSS = fs.readFileSync(path.join(__dirname, '..', 'public', 'style.css'), 'utf8');
const LIGHT = ':root[data-theme=light]';

// ---- a small CSS reader: flat list of { selectors, decls, media } in source order (nested @media included) ----
function parseRules(src) {
  src = src.replace(/\/\*[\s\S]*?\*\//g, '');
  const rules = [];
  const walk = (text, media) => {
    let i = 0;
    while (i < text.length) {
      const open = text.indexOf('{', i);
      if (open < 0) break;
      const head = text.slice(i, open).trim();
      let depth = 1, j = open + 1;
      while (j < text.length && depth) { if (text[j] === '{') depth++; else if (text[j] === '}') depth--; j++; }
      const body = text.slice(open + 1, j - 1);
      if (head.startsWith('@media')) walk(body, head);
      else if (!head.startsWith('@')) {
        const decls = {};
        for (const part of body.split(';')) {
          const k = part.indexOf(':');
          if (k > 0) decls[part.slice(0, k).trim()] = part.slice(k + 1).trim().replace(/\s*!important$/, '');
        }
        const selectors = head.split(',').map((s) => s.trim().replace(/\s+/g, ' ')).filter(Boolean);
        rules.push({ selectors, decls, media });
      }
      i = j;
    }
  };
  walk(src, null);
  return rules;
}
const RULES = parseRules(CSS);
const block = (sel) => Object.assign({}, ...RULES.filter((r) => r.selectors.includes(sel) && !r.media).map((r) => r.decls));
const tokens = (theme) => {
  const root = Object.fromEntries(Object.entries(block(':root')).filter(([k]) => k.startsWith('--')));
  return theme === 'light' ? { ...root, ...Object.fromEntries(Object.entries(block(LIGHT)).filter(([k]) => k.startsWith('--'))) } : root;
};

function resolve(value, toks, depth = 0) {
  if (depth > 10) throw new Error(`var() loop in ${value}`);
  return value.replace(/var\((--[\w-]+)\s*(?:,\s*([^()]*))?\)/g, (m, name, fb) => {
    if (toks[name] !== undefined) return resolve(toks[name], toks, depth + 1);
    if (fb !== undefined) return resolve(fb.trim(), toks, depth + 1);
    return m;   // a local property such as --p (slider position) carries no colour
  });
}

// Declared value of a property for the first selector of the list that declares it, in the given theme.
// A light-scoped rule (":root[data-theme=light] sel") beats the plain one; among equals, the last one wins.
function declared(selList, prop, theme) {
  for (const sel of [].concat(selList)) {
    const cands = theme === 'light' ? [`${LIGHT} ${sel}`, sel] : [sel];
    for (const s of cands) {
      const hits = RULES.filter((r) => r.selectors.includes(s) && r.decls[prop] !== undefined);
      if (hits.length) return resolve(hits[hits.length - 1].decls[prop], tokens(theme));
    }
  }
  throw new Error(`no ${prop} for ${selList}`);
}

// ---- colours ----
function colours(value) {
  const out = [];
  const re = /#([0-9a-f]{8}|[0-9a-f]{6}|[0-9a-f]{3,4})\b|rgba?\(([^)]+)\)|\b(white|black)\b/gi;
  let m;
  while ((m = re.exec(value))) {
    if (m[1]) {
      let h = m[1];
      if (h.length <= 4) h = h.split('').map((c) => c + c).join('');
      out.push({ r: parseInt(h.slice(0, 2), 16), g: parseInt(h.slice(2, 4), 16), b: parseInt(h.slice(4, 6), 16), a: h.length === 8 ? parseInt(h.slice(6, 8), 16) / 255 : 1 });
    } else if (m[2]) {
      const p = m[2].split(/[\s,/]+/).filter(Boolean).map(Number);
      out.push({ r: p[0], g: p[1], b: p[2], a: p.length > 3 ? p[3] : 1 });
    } else out.push(m[3].toLowerCase() === 'white' ? { r: 255, g: 255, b: 255, a: 1 } : { r: 0, g: 0, b: 0, a: 1 });
  }
  if (!out.length) throw new Error(`no colour in ${value}`);
  return out;
}
const over = (top, bot, alpha = 1) => {
  const a = top.a * alpha;
  return { r: top.r * a + bot.r * (1 - a), g: top.g * a + bot.g * (1 - a), b: top.b * a + bot.b * (1 - a), a: 1 };
};
const lum = (c) => {
  const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
  return 0.2126 * f(c.r) + 0.7152 * f(c.g) + 0.0722 * f(c.b);
};
const ratio = (a, b) => { const x = lum(a), y = lum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };
const hex = (c) => '#' + [c.r, c.g, c.b].map((v) => Math.round(v).toString(16).padStart(2, '0')).join('');

// ---- the pairs ----
// fg / bg: [selectors, property] looked up in the stylesheet, or a literal colour. A bg may list several layers,
// from the top one down (translucent layers are composited); every colour of a gradient is checked (worst case).
// min: 4.5 text, 3 large text (>= 24 px) or non-text marks. alpha: opacity applied to the foreground.
const LIGHT_PAGE = [[':root'], '--bg'];
const PAIRS = [
  // status badges and alerts
  { use: '.badge.warn text', fg: [['.badge.warn'], 'color'], bg: [[['.badge'], 'background']], min: 4.5 },
  { use: '.badge.ok text (Speakers "active output", "Connect")', fg: [['.badge.ok'], 'color'], bg: [[['.badge'], 'background']], min: 4.5 },
  { use: '.badge text (muted)', fg: [['.badge'], 'color'], bg: [[['.badge'], 'background']], min: 4.5 },
  { use: '#topDiag icon (.icon-btn.diag)', fg: [['.icon-btn.diag'], 'color'], bg: [[['.icon-btn'], 'background']], min: 4.5 },
  { use: '#topDiag count (.icon-btn.diag .count)', fg: [['.icon-btn.diag .count'], 'color'], bg: [[['.icon-btn.diag .count'], 'background']], min: 4.5 },
  { use: '.btn.danger text', fg: [['.btn.danger'], 'color'], bg: [[['.btn'], 'background']], min: 4.5 },
  { use: '.msg.err text (connect card)', fg: [['.msg.err'], 'color'], bg: [[['.connect-card'], 'background']], min: 4.5 },
  { use: '.msg.err text (card bottom)', fg: [['.msg.err'], 'color'], bg: [[['.card'], 'background']], min: 4.5 },
  { use: '#progressLog li.ok text', fg: [['#progressLog li.ok'], 'color'], bg: [[['.connect-card'], 'background']], min: 4.5 },
  { use: '.guided-list .yes .mark', fg: [['.guided-list .yes .mark'], 'color'], bg: [[['.guided-list li'], 'background']], min: 4.5 },
  { use: '.guided-list .no .mark', fg: [['.guided-list .no .mark'], 'color'], bg: [[['.guided-list li'], 'background']], min: 4.5 },
  { use: '.journal li left border warn (mark)', fg: [['.journal li'], 'border-left'], bg: [[['.journal li'], 'background']], min: 3 },
  { use: '.journal li.major left border (mark)', fg: [['.journal li.major'], 'border-left-color'], bg: [[['.journal li'], 'background']], min: 3 },
  // connection dot in the header (status mark)
  { use: '.dot (off) mark', fg: [['.dot'], 'background'], bg: [LIGHT_PAGE], min: 3 },
  { use: '.dot.on mark', fg: [['.dot.on'], 'background'], bg: [LIGHT_PAGE], min: 3 },
  { use: '.dot.wait mark', fg: [['.dot.wait'], 'background'], bg: [LIGHT_PAGE], min: 3 },
  // terminal
  { use: 'terminal .tx', fg: [['.tx'], 'color'], bg: [[['#log'], 'background']], min: 4.5 },
  { use: 'terminal .rx', fg: [['.rx'], 'color'], bg: [[['#log'], 'background']], min: 4.5 },
  // focus ring (non-text, 3:1) on the page, a card and an input
  { use: 'focus ring on page', fg: [['button:focus-visible'], 'outline'], bg: [LIGHT_PAGE], min: 3 },
  { use: 'focus ring on card', fg: [['button:focus-visible'], 'outline'], bg: [[['.card'], 'background']], min: 3 },
  // accent as text
  { use: '#bottomnav .navbtn.active label', fg: [['#bottomnav .navbtn.active'], 'color'], bg: [[['#bottomnav .navbtn.active'], 'background']], min: 4.5 },
  { use: '#bottomnav .navbtn label (muted)', fg: [['.navbtn'], 'color'], bg: [[['#bottomnav'], 'background']], min: 4.5 },
  { use: '.navbtn.active (side nav)', fg: [['.navbtn.active'], 'color'], bg: [[['.navbtn.active'], 'background']], min: 4.5 },
  { use: '.check-chip under the device name', fg: [['.check-chip'], 'color'], bg: [LIGHT_PAGE], min: 4.5 },
  // accent as fill behind dark text, and as non-text mark
  { use: '.seg button.active text on accent', fg: [['.seg button.active'], 'color'], bg: [[['.seg button.active'], 'background']], min: 4.5 },
  { use: '.chip.active text on accent', fg: [['.chip.active'], 'color'], bg: [[['.chip.active'], 'background']], min: 4.5 },
  { use: '.tile.active text on accent gradient', fg: [['.tile.active'], 'color'], bg: [[['.tile.active'], 'background']], min: 4.5 },
  { use: '.btn.primary text on accent gradient', fg: [['.btn.primary'], 'color'], bg: [[['.btn.primary'], 'background']], min: 4.5 },
  { use: '.icon-btn.on icon on accent', fg: [['.icon-btn.on'], 'color'], bg: [[['.icon-btn.on'], 'background']], min: 4.5 },
  { use: '.btn.on icon on accent (Home and zone Mute)', fg: [['.btn.on'], 'color'], bg: [[['.btn.on'], 'background']], min: 4.5 },
  { use: '.station.active text on accent', fg: [['.station.active'], 'color'], bg: [[['.station.active'], 'background']], min: 4.5 },
  { use: '.station.active small (station name) on accent', fg: [['.station.active small', '.station.active'], 'color'], bg: [[['.station.active'], 'background']], min: 4.5, alphaOf: '.station.active small', alphaFallback: '.station small' },
  { use: '.info-btn.on text on accent', fg: [['.info-btn.on'], 'color'], bg: [[['.info-btn.on'], 'background']], min: 4.5 },
  { use: '.skip link text on accent', fg: [['.skip'], 'color'], bg: [[['.skip'], 'background']], min: 4.5 },
  { use: '.logo letter on accent gradient', fg: [['.logo'], 'color'], bg: [[['.logo'], 'background']], min: 4.5 },
  { use: 'switch track (on) vs card', fg: [['.switch input:checked + i'], 'background'], bg: [[['.card'], 'background']], min: 3 },
  { use: 'switch track (off) vs card', fg: [['.switch i'], 'background'], bg: [[['.card'], 'background']], min: 3 },
  { use: 'switch knob vs track (off)', fg: [['.switch i::after'], 'background'], bg: [[['.switch i'], 'background']], min: 3 },
  { use: 'slider fill vs card', fg: [['input[type=range]'], 'background'], bg: [[['.card'], 'background']], min: 3, fgFirstOnly: true },
  { use: 'slider thumb border vs card', fg: [['input[type=range]::-webkit-slider-thumb'], 'border'], bg: [[['.card'], 'background']], min: 3 },
  // ok as fill behind the icon (power button on)
  { use: '.icon-btn.power.on icon on ok', fg: [[':root'], '--fg'], bg: [[['.icon-btn.power.on'], 'background']], min: 3 },
  // muted texts
  { use: '.seg button (muted) on .seg', fg: [['.seg button'], 'color'], bg: [[['.seg'], 'background']], min: 4.5 },
  { use: '.muted text on card', fg: [['.muted'], 'color'], bg: [[['.card'], 'background']], min: 4.5 },
  { use: 'h2 (muted) on card', fg: [['h2'], 'color'], bg: [[['.card'], 'background']], min: 4.5 },
  { use: '.chip.add (muted) on chip', fg: [['.chip.add'], 'color'], bg: [[['.chip'], 'background']], min: 4.5 },
  { use: '.info-btn (muted)', fg: [['.info-btn'], 'color'], bg: [[['.info-btn'], 'background']], min: 4.5 },
  { use: 'input text on input', fg: [[':root'], '--fg'], bg: [[['input[type=text]'], 'background']], min: 4.5 },
  // radio frequency: 38 to 48 px, large text
  { use: '.freq on card', fg: [['.freq'], 'color'], bg: [[['.card'], 'background']], min: 3 },
  // Home LCD keeps its look
  { use: '.lcd .l1 on .lcd', fg: [['.lcd .l1'], 'color'], bg: [[['.lcd'], 'background']], min: 4.5 },
  { use: '.lcd .l2 on .lcd', fg: [['.lcd .l2'], 'color'], bg: [[['.lcd'], 'background']], min: 4.5 },
  // speakers map
  { use: '.spk .lvl on .room', fg: [['.spk .lvl'], 'fill'], bg: [[['.room'], 'background']], min: 4.5 },
  { use: '.spk name on speaker body', fg: [['.spk text'], 'fill'], bg: [[['.spk circle.body'], 'fill']], min: 4.5 },
  { use: '.spk.off .lvl on .room', fg: [['.spk.off .lvl', '.spk.off text', '.spk .lvl'], 'fill'], bg: [[['.room'], 'background']], min: 4.5, alphaOf: '.spk.off' },
  { use: '.spk.off name on body', fg: [['.spk.off text', '.spk text'], 'fill'], bg: [[['.spk circle.body'], 'fill']], min: 4.5, alphaOf: '.spk.off' },
  { use: 'room "AVANT" (muted) on .room', fg: [[':root'], '--muted'], bg: [[['.room'], 'background']], min: 4.5 },
  { use: '.spk.sel ring vs .room (mark)', fg: [['.spk.sel circle.body'], 'stroke'], bg: [[['.room'], 'background']], min: 3 },
  { use: '.puck text on puck', fg: [['.puck text'], 'fill'], bg: [[['.puck circle'], 'fill'], [['.room'], 'background']], min: 4.5 },
  { use: '.puck (listening point) vs .room (mark)', fg: [['.puck circle'], 'fill'], bg: [[['.room'], 'background']], min: 3 },
];

function lookup([sels, prop], theme) {
  if (sels[0] === ':root' && prop.startsWith('--')) return resolve(tokens(theme)[prop], tokens(theme));
  return declared(sels, prop, theme);
}
const alphaFor = (p, theme) => {
  if (!p.alphaOf) return 1;
  try { return Number(declared([p.alphaOf, ...(p.alphaFallback ? [p.alphaFallback] : [])], 'opacity', theme)); } catch { return 1; }
};
// Worst-case contrast of a pair; returns { ratio, fg, bg }
function measure(p, theme) {
  let fgs = colours(lookup(p.fg, theme));
  if (p.fgFirstOnly) fgs = fgs.slice(0, 1);
  // Background: layers from top to bottom; the bottom one must be opaque (each colour of a gradient checked)
  const layers = p.bg.map((l) => colours(lookup(l, theme)));
  let bases = layers[layers.length - 1].map((c) => ({ ...c, a: 1 }));
  for (let i = layers.length - 2; i >= 0; i--) bases = bases.flatMap((b) => layers[i].map((c) => over(c, b)));
  const a = alphaFor(p, theme);
  let worst = null;
  for (const b of bases) for (const f of fgs) {
    // a faded element (opacity) is composited over what lies behind it
    const fc = over(f, b, a), r = ratio(fc, b);
    if (!worst || r < worst.ratio) worst = { ratio: r, fg: hex(fc), bg: hex(b) };
  }
  return worst;
}

test('light theme: every listed pair reaches its WCAG contrast threshold', () => {
  const bad = [];
  for (const p of PAIRS) {
    const m = measure(p, 'light');
    if (m.ratio < p.min) bad.push(`${p.use}: ${m.fg} on ${m.bg} = ${m.ratio.toFixed(2)}:1 (needs ${p.min}:1)`);
  }
  assert.deepStrictEqual(bad, [], `\n${bad.join('\n')}`);
});

test('light theme: the speakers map has no hard-coded dark colour', () => {
  const bg = declared(['.room'], 'background', 'light');
  for (const c of colours(bg)) assert.ok(lum(c) > 0.5, `.room keeps a dark stop ${hex(c)} in the light theme`);
});

// ---- dark theme guard: values recorded before the light theme was fixed (2026-12-14) ----
const DARK_TOKENS = {
  '--bg': '#0a0c11', '--bg2': '#0f121a', '--panel': '#151a24', '--panel2': '#1c2230', '--line': '#262d3f', '--line2': '#323b52',
  '--fg': '#eef1f8', '--muted': '#8e97ad', '--accent': '#ff9f1c', '--accent-d': '#c97800', '--accent2': '#4cc9f0',
  '--ok': '#35d07f', '--bad': '#ff5d6c', '--warn': '#ffcf5c', '--radius': '14px', '--shadow': '0 10px 30px rgba(0,0,0,.35)',
  '--lcd-bg': '#07130e', '--lcd-fg': '#6dffb0',
};
// Dark-theme values of every pair above (foreground | background layers | opacity), fully resolved, recorded from the
// stylesheet before the light theme was fixed.
const darkValues = () => Object.fromEntries(PAIRS.map((p) => [p.use,
  [lookup(p.fg, 'dark'), ...p.bg.map((l) => lookup(l, 'dark')), alphaFor(p, 'dark')].join(' | ').replace(/\s+/g, ' ')]));
const DARK_RESOLVED = {
  ".badge.warn text": "#ffcf5c | #1c2230 | 1",
  ".badge.ok text (Speakers \"active output\", \"Connect\")": "#35d07f | #1c2230 | 1",
  ".badge text (muted)": "#8e97ad | #1c2230 | 1",
  "#topDiag icon (.icon-btn.diag)": "#ffcf5c | #151a24 | 1",
  "#topDiag count (.icon-btn.diag .count)": "#fff | #ff5d6c | 1",
  ".btn.danger text": "#ff5d6c | #1c2230 | 1",
  ".msg.err text (connect card)": "#ff5d6c | #151a24 | 1",
  ".msg.err text (card bottom)": "#ff5d6c | linear-gradient(180deg,#151a24,#0f121a) | 1",
  "#progressLog li.ok text": "#35d07f | #151a24 | 1",
  ".guided-list .yes .mark": "#35d07f | #1c2230 | 1",
  ".guided-list .no .mark": "#ff5d6c | #1c2230 | 1",
  ".journal li left border warn (mark)": "3px solid #ffcf5c | #1c2230 | 1",
  ".journal li.major left border (mark)": "#ff5d6c | #1c2230 | 1",
  ".dot (off) mark": "#ff5d6c | #0a0c11 | 1",
  ".dot.on mark": "#35d07f | #0a0c11 | 1",
  ".dot.wait mark": "#ffcf5c | #0a0c11 | 1",
  "terminal .tx": "#4cc9f0 | #0f121a | 1",
  "terminal .rx": "#35d07f | #0f121a | 1",
  "focus ring on page": "2px solid #4cc9f0 | #0a0c11 | 1",
  "focus ring on card": "2px solid #4cc9f0 | linear-gradient(180deg,#151a24,#0f121a) | 1",
  "#bottomnav .navbtn.active label": "#ff9f1c | #1c2230 | 1",
  "#bottomnav .navbtn label (muted)": "#8e97ad | #151a24 | 1",
  ".navbtn.active (side nav)": "#eef1f8 | #1c2230 | 1",
  ".check-chip under the device name": "#ff9f1c | #0a0c11 | 1",
  ".seg button.active text on accent": "#1a1000 | #ff9f1c | 1",
  ".chip.active text on accent": "#1a1000 | #ff9f1c | 1",
  ".tile.active text on accent gradient": "#1a1000 | linear-gradient(135deg,#ff9f1c,#ff7a1c) | 1",
  ".btn.primary text on accent gradient": "#1a1000 | linear-gradient(135deg,#ff9f1c,#ff7a1c) | 1",
  ".icon-btn.on icon on accent": "#1a1000 | #ff9f1c | 1",
  ".btn.on icon on accent (Home and zone Mute)": "#1a1000 | #ff9f1c | 1",
  ".station.active text on accent": "#1a1000 | #ff9f1c | 1",
  ".station.active small (station name) on accent": "#1a1000 | #ff9f1c | 0.7",
  ".info-btn.on text on accent": "#1a1000 | #ff9f1c | 1",
  ".skip link text on accent": "#1a1000 | #ff9f1c | 1",
  ".logo letter on accent gradient": "#1a1000 | linear-gradient(135deg,#ff9f1c,#ff6b1c) | 1",
  "switch track (on) vs card": "#ff9f1c | linear-gradient(180deg,#151a24,#0f121a) | 1",
  "switch track (off) vs card": "#323b52 | linear-gradient(180deg,#151a24,#0f121a) | 1",
  "switch knob vs track (off)": "#fff | #323b52 | 1",
  "slider fill vs card": "linear-gradient(90deg,#ff9f1c var(--p),#323b52 var(--p)) | linear-gradient(180deg,#151a24,#0f121a) | 1",
  "slider thumb border vs card": "3px solid #ff9f1c | linear-gradient(180deg,#151a24,#0f121a) | 1",
  ".icon-btn.power.on icon on ok": "#eef1f8 | #35d07f | 1",
  ".seg button (muted) on .seg": "#8e97ad | #0f121a | 1",
  ".muted text on card": "#8e97ad | linear-gradient(180deg,#151a24,#0f121a) | 1",
  "h2 (muted) on card": "#8e97ad | linear-gradient(180deg,#151a24,#0f121a) | 1",
  ".chip.add (muted) on chip": "#8e97ad | #1c2230 | 1",
  ".info-btn (muted)": "#8e97ad | #1c2230 | 1",
  "input text on input": "#eef1f8 | #0f121a | 1",
  ".freq on card": "#6dffb0 | linear-gradient(180deg,#151a24,#0f121a) | 1",
  ".lcd .l1 on .lcd": "#6dffb0 | #07130e | 1",
  ".lcd .l2 on .lcd": "#3fae7a | #07130e | 1",
  ".spk .lvl on .room": "#8e97ad | radial-gradient(circle at 50% 52%, #1b2233 0%, #0f121a 70%) | 1",
  ".spk name on speaker body": "#eef1f8 | #1c2230 | 1",
  ".spk.off .lvl on .room": "#8e97ad | radial-gradient(circle at 50% 52%, #1b2233 0%, #0f121a 70%) | 0.45",
  ".spk.off name on body": "#eef1f8 | #1c2230 | 0.45",
  "room \"AVANT\" (muted) on .room": "#8e97ad | radial-gradient(circle at 50% 52%, #1b2233 0%, #0f121a 70%) | 1",
  ".spk.sel ring vs .room (mark)": "#4cc9f0 | radial-gradient(circle at 50% 52%, #1b2233 0%, #0f121a 70%) | 1",
  ".puck text on puck": "#001 | #4cc9f0 | radial-gradient(circle at 50% 52%, #1b2233 0%, #0f121a 70%) | 1",
  ".puck (listening point) vs .room (mark)": "#4cc9f0 | radial-gradient(circle at 50% 52%, #1b2233 0%, #0f121a 70%) | 1",
};

test('dark theme: the original tokens keep their values', () => {
  const t = tokens('dark');
  for (const [k, v] of Object.entries(DARK_TOKENS)) assert.strictEqual(t[k], v, `dark ${k} changed`);
  // Tokens added for the light theme carry, in the dark theme, the exact colour their rules used before
  const was = { '--ok-ink': '#35d07f', '--accent-ink': '#ff9f1c', '--accent2-ink': '#4cc9f0', '--room-glow': '#1b2233', '--switch-off': '#323b52' };
  for (const [k, v] of Object.entries(was)) if (t[k] !== undefined) assert.strictEqual(t[k], v, `dark ${k} must stay ${v}`);
});

test('dark theme: every pair resolves to the same values as before', () => {
  const now = darkValues();
  assert.strictEqual(Object.keys(DARK_RESOLVED).length, PAIRS.length, 'the dark record must cover every pair');
  for (const [use, was] of Object.entries(DARK_RESOLVED)) assert.strictEqual(now[use], was, `dark rendering of "${use}" changed`);
});

module.exports = { PAIRS, measure, darkValues };
