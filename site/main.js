'use strict';
// Vitrine AVRpi : afficheur + bouton de volume de la façade, visite guidée, lien vers le dernier APK.
const REPO = 'domblb/avrpi';
const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];

/* --- barre du haut --- */
const topBar = $('.top');
addEventListener('scroll', () => topBar.classList.toggle('scrolled', scrollY > 8), { passive: true });

/* --- thème clair / sombre : suit le système, sauf choix mémorisé --- */
const themeBtn = $('#themeBtn');
const ICON = {
  sun: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/></svg>',
  moon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z"/></svg>',
};
const systemLight = matchMedia('(prefers-color-scheme: light)');
const isLight = () => (document.documentElement.dataset.theme || (systemLight.matches ? 'light' : 'dark')) === 'light';
function syncTheme() {
  const light = isLight(), label = light ? 'Switch to dark mode' : 'Switch to light mode';
  themeBtn.innerHTML = light ? ICON.moon : ICON.sun;
  themeBtn.setAttribute('aria-label', label); themeBtn.title = label;
  $('meta[name=theme-color]').content = light ? '#e9eaec' : '#050607';
}
themeBtn.addEventListener('click', () => {
  const next = isLight() ? 'dark' : 'light';
  document.documentElement.dataset.theme = next;
  try { localStorage.setItem('theme', next); } catch { /* stockage indisponible : le choix vaut pour cette visite */ }
  syncTheme();
});
systemLight.addEventListener('change', syncTheme);
syncTheme();

/* --- façade : volume affiché par l'afficheur, piloté par le bouton (glisser, clavier) et par le défilement --- */
const knob = $('#knob'), vfdMain = $('#vfdMain'), vfdVol = $('#vfdVol');
const MIN = -80, MAX = 0, SWEEP = 270;   // le bouton couvre 270° de -80 dB à 0 dB
let vol = -40, idleTimer = null, booted = false;
const fmt = (v) => `${v <= -80 ? '---.-' : (v > 0 ? '+' : '') + v.toFixed(1)}dB`;
function setVol(v, announce = true) {
  vol = Math.max(MIN, Math.min(MAX, Math.round(v * 2) / 2));
  knob.style.setProperty('--rot', `${((vol - MIN) / (MAX - MIN) - .5) * SWEEP}deg`);
  knob.setAttribute('aria-valuenow', vol); knob.setAttribute('aria-valuetext', `${vol} dB`);
  vfdVol.textContent = `VOL ${fmt(vol)}`;
  if (announce && booted) {
    // Comme sur l'ampli : le volume prend tout l'afficheur un instant, puis le défilement reprend
    showText(`VOL ${fmt(vol)}`);
    pauseCycle(1400);
  }
}

/* --- afficheur : défile entre le nom, des modèles, des sources et des modes, comme un vrai ampli --- */
const VFD_MSGS = [
  { text: 'AVRpi', tags: ['HDMI', 'DIGITAL', 'WI-FI'] },
  { text: 'PIONEER REMOTE CONTROL', tags: ['WI-FI'] },
  { text: 'VSX-1021', tags: [] },
  { text: 'BD  STANDARD', tags: ['HDMI', 'DIGITAL'] },
  { text: 'SC-LX88', tags: [] },
  { text: 'DOLBY ATMOS', tags: ['HDMI', 'DIGITAL', 'ATMOS'] },
  { text: 'VSX-921', tags: [] },
  { text: 'TUNER  FM 101.50', tags: [] },
  { text: 'VSX-930', tags: [] },
  { text: 'NETWORK  INTERNET RADIO', tags: ['WI-FI'] },
  { text: 'SC-2023', tags: [] },
  { text: 'PURE DIRECT', tags: ['DIGITAL'] },
  { text: 'VSX-LX303', tags: ['HDMI'] },
  { text: 'TV/SAT  AUTO SURROUND', tags: ['HDMI', 'DIGITAL'] },
];
const vfdText = document.createElement('span');
vfdText.className = 'vfd-text';
vfdMain.replaceChildren(vfdText);
let scrollTimer = null;
// Écrit un texte ; s'il dépasse, il défile vers la gauche après une courte pause. Renvoie la durée du défilement (ms).
function showText(text) {
  clearTimeout(scrollTimer);
  vfdText.style.transition = 'none'; vfdText.style.transform = 'translateX(0)';
  vfdText.textContent = text; vfdText.style.fontSize = '';
  const over = vfdText.scrollWidth - vfdMain.clientWidth;
  if (over <= 0) return 0;
  // Animations réduites : pas de défilement, le texte est réduit pour tenir dans l'afficheur
  if (reduced) { vfdText.style.fontSize = `${Math.floor((vfdMain.clientWidth / vfdText.scrollWidth) * 94)}%`; return 0; }
  const ms = Math.round(over / 0.09);   // ~90 px/s
  scrollTimer = setTimeout(() => { vfdText.style.transition = `transform ${ms}ms linear`; vfdText.style.transform = `translateX(${-over}px)`; }, 700);
  return ms + 700;
}
function setTags(on) { $$('.vfd-tag').forEach((t) => t.classList.toggle('on', on.includes(t.textContent))); }

let cycleIdx = 0, cycleTimer = null, heroVisible = true;
function nextMsg() {
  clearTimeout(cycleTimer);
  if (!heroVisible || document.hidden) return;
  const m = VFD_MSGS[cycleIdx]; cycleIdx = (cycleIdx + 1) % VFD_MSGS.length;
  const scrollMs = showText(m.text); setTags(m.tags);
  cycleTimer = setTimeout(nextMsg, 2600 + scrollMs);
}
function pauseCycle(ms) {
  clearTimeout(cycleTimer); clearTimeout(idleTimer);
  idleTimer = setTimeout(() => { cycleIdx = (cycleIdx + VFD_MSGS.length - 1) % VFD_MSGS.length; nextMsg(); }, ms);
}
function startCycle() {
  new IntersectionObserver(([e]) => { heroVisible = e.isIntersecting; if (heroVisible && booted) nextMsg(); else clearTimeout(cycleTimer); }).observe($('.fascia'));
  document.addEventListener('visibilitychange', () => { if (!document.hidden && heroVisible) nextMsg(); });
  cycleIdx = 1;
  cycleTimer = setTimeout(nextMsg, 2400);
}

// Glisser : angle du pointeur autour du centre du bouton
let drag = null;
knob.addEventListener('pointerdown', (e) => {
  const r = knob.getBoundingClientRect();
  drag = { cx: r.left + r.width / 2, cy: r.top + r.height / 2, last: Math.atan2(e.clientY - (r.top + r.height / 2), e.clientX - (r.left + r.width / 2)) };
  knob.setPointerCapture(e.pointerId);
});
knob.addEventListener('pointermove', (e) => {
  if (!drag) return;
  const a = Math.atan2(e.clientY - drag.cy, e.clientX - drag.cx);
  let d = a - drag.last;
  if (d > Math.PI) d -= 2 * Math.PI; else if (d < -Math.PI) d += 2 * Math.PI;
  drag.last = a;
  setVol(vol + (d * 180 / Math.PI) * (MAX - MIN) / SWEEP);
});
const endDrag = () => { drag = null; };
knob.addEventListener('pointerup', endDrag);
knob.addEventListener('pointercancel', endDrag);
knob.addEventListener('keydown', (e) => {
  const step = { ArrowUp: .5, ArrowRight: .5, ArrowDown: -.5, ArrowLeft: -.5, PageUp: 5, PageDown: -5 }[e.key];
  if (step) { e.preventDefault(); setVol(vol + step); }
});
knob.addEventListener('wheel', (e) => { e.preventDefault(); setVol(vol + (e.deltaY < 0 ? 1 : -1)); }, { passive: false });

// Défilement : en quittant la façade, le volume monte de -40 à -20 dB
let lastScrollVol = null;
if (!reduced) addEventListener('scroll', () => {
  const p = Math.max(0, Math.min(1, scrollY / 520));
  const target = -40 + p * 20;
  if (lastScrollVol === null || Math.abs(target - lastScrollVol) >= .5) { lastScrollVol = target; setVol(target); }
}, { passive: true });

// Mise sous tension : les indicateurs s'allument, le nom s'écrit, le volume monte. Le seul mouvement automatique de la page.
function boot() {
  const name = 'AVRpi', tags = $$('.vfd-tag');
  if (reduced) { showText(name); setVol(-40, false); booted = true; startCycle(); return; }
  showText(''); tags.forEach((t) => { t.dataset.on = t.classList.contains('on'); t.classList.remove('on'); });
  let i = 0;
  const type = setInterval(() => {
    showText(name.slice(0, ++i));
    if (i >= name.length) {
      clearInterval(type);
      tags.forEach((t, k) => setTimeout(() => t.classList.toggle('on', t.dataset.on === 'true'), 120 * k));
      let v = MIN;
      const ramp = setInterval(() => { v += 2.5; setVol(Math.min(v, -40), false); if (v >= -40) { clearInterval(ramp); booted = true; startCycle(); } }, 22);
    }
  }, 55);
}
setVol(MIN, false);
setTimeout(boot, 350);

/* --- visite : l'écran du téléphone suit le texte --- */
const tourImg = $('#tourImg');
const steps = $$('.tour-steps li');
const src = (name) => `assets/screens/${name}.webp`;
const wide = matchMedia('(min-width: 901px)');   // mise en page avec le téléphone fixe à côté des étapes
for (const li of steps) {
  // Mobile : chaque étape a sa propre capture (le téléphone fixe est masqué)
  const img = new Image(983, 2130);
  img.className = 'step-shot'; img.loading = 'lazy'; img.src = src(li.dataset.screen); img.alt = li.dataset.alt;
  li.append(img);
  // Préchargement pour un changement d'écran sans saut : utile au téléphone fixe seulement. Sur mobile il est masqué,
  // et les captures de chaque étape se chargent à l'approche (loading=lazy).
  if (wide.matches) new Image().src = src(li.dataset.screen);
}
let current = 'home';
const io = new IntersectionObserver((entries) => {
  for (const e of entries) {
    if (!e.isIntersecting) continue;
    steps.forEach((s) => s.classList.toggle('active', s === e.target));
    const name = e.target.dataset.screen;
    if (name === current) continue;
    current = name;
    if (reduced) { tourImg.src = src(name); tourImg.alt = e.target.dataset.alt; continue; }
    tourImg.classList.add('swap');
    setTimeout(() => { tourImg.src = src(name); tourImg.alt = e.target.dataset.alt; tourImg.classList.remove('swap'); }, 180);
  }
}, { rootMargin: '-45% 0px -45% 0px' });
steps.forEach((s) => io.observe(s));

/* --- téléchargement : lien direct vers l'APK de la dernière version --- */
(async () => {
  try {
    const r = await fetch(`https://api.github.com/repos/${REPO}/releases/latest`, { headers: { Accept: 'application/vnd.github+json' } });
    if (!r.ok) return;
    const rel = await r.json();
    const apk = (rel.assets || []).find((a) => /\.apk$/i.test(a.name));
    if (!apk) return;
    $$('[data-download]').forEach((a) => { a.href = apk.browser_download_url; });
    const mb = (apk.size / 1048576).toFixed(1);
    $('#dlInfo').textContent = `Version ${rel.tag_name.replace(/^v/, '')}, ${mb} MB, Android 7 or later. Install it straight from the file, no Play Store needed.`;
  } catch { /* hors ligne ou limite de l'API : les liens de la page mènent déjà droit à l'APK annoncé (_links.json) */ }
})();

/* --- soutien : lien lu dans links.json (le même fichier que l'appli) --- */
fetch('links.json?src=site', { cache: 'no-cache' }).then((r) => r.json()).then(({ support }) => {
  if (!support?.url || !/^https:\/\//.test(support.url)) return;
  const b = $('#supportBtn');
  b.href = support.url;
  b.textContent = support.name ? `Support on ${support.name}` : 'Support the project';
  b.hidden = false;
  $$('[data-support]').forEach((a) => { a.href = support.url; });
}).catch(() => { /* pas de lien : bouton masqué */ });
