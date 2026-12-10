# Sound Presets Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Locked "Original settings" snapshot per receiver, presets grouped by content category, and a comparison of two presets (or a preset and the receiver now).

**Architecture:** Pure logic in `lib/presets-core.js` (fields, categories, receiver matching, completing, diff). The engine (`lib/engine.js`, shared by the web server and the APK) captures and completes the origin after reads and enforces the locks. `lib/avr.js` gains a sound-only re-read used at power-on. The Presets tab (`public/view-more.js`) shows the origin section, categories, the save dialog and the compare dialog.

**Tech Stack:** Plain JavaScript (Node ≥ 18 for tests with `node --test`, Android WebView via Capacitor). No new dependency.

**Spec:** `docs/superpowers/specs/2026-12-10-sound-presets-design.md`

## Global Constraints

- Sound fields only: `SOUND_FIELDS = ['mode', 'params', 'levels', 'eq', 'tone', 'bass', 'treble']`; never `input`, `volume`, `mute`, `z2`, `spk`, `tunerPreset` in an origin or in the "Save current sound" defaults.
- Categories: `movies`, `series`, `music`, `tv`, `games`, `other`, displayed in that order; missing or unknown → `other`.
- An origin is never deleted, renamed, overwritten or replaced; values already in it never change; missing settings may be added (completing).
- No origin in demo mode, receiver in standby, `state.model` null, or reduced-command receivers (`state.limited`).
- New UI texts: French in the source, added to `i18n/catalog.json` and translated into the 12 languages (`de en es it ja ko nl pl pt ru tr zh`), then `node i18n/check.js && node i18n/build.js`. Never assemble a sentence from translated pieces.
- Origin preset name in storage: `'Réglages d\'origine'` (French source; displayed through `I18N.t`).
- Commits in English, no mention of Claude or Anthropic, no co-author line.
- Never `String.replace` with a replacement string when patching sources by script (use a function or split/join).

## Review Focus

1. Receiver switched on long after connecting (standby at start): origin must come from the power-on sound re-read, not from the partial start-up state → test in Task 3.
2. Same receiver reached at a new IP after DHCP renewal: its origin stays its own and Apply stays enabled → test in Task 1 (`sameReceiver`) and Task 3.
3. Backup restored on a new phone that already captured an origin for the same receiver: the existing origin is kept → test in Task 3.
4. Applying an origin while connected to another receiver: refused with an error, nothing sent → test in Task 3.
5. Old backups and old presets without `category`: still import and show under "Other" → test in Task 1 (`sanitizePreset`) and Task 3 (import).

---

### Task 0: Commit the pending 1.5.3 work, branch for the feature

The working tree holds the finished, uncommitted 1.5.3 changes (adaptive pacing, device flags, tester banner, update URL, share menu, summary attribution). They ship first, separately.

- [ ] **Step 1:** `npm test` → all pass except `test/whats-new.test.js` (README/site still announce 1.5.2: expected until the 1.5.3 release).
- [ ] **Step 2:** Commit on `main` without tagging:

```bash
git add -A
git commit -m "1.5.3 groundwork: adaptive query pacing, distinct device counts, tester banner, configurable update link"
```

- [ ] **Step 3:** `git switch -c feature/sound-presets`

### Task 1: Pure preset logic

**Files:**
- Modify: `lib/presets-core.js`
- Test: `test/presets-core.test.js` (new)

**Interfaces:**
- Produces:
  - `SOUND_FIELDS: string[]` (value above)
  - `CATEGORIES: string[]` = `['movies', 'series', 'music', 'tv', 'games', 'other']`
  - `receiverOf(state, host) -> { model, mac, host } | null` (null when `state.model` is null; `mac` from `state.mac` or null)
  - `sameReceiver(a, b) -> boolean`: models equal, and (both MACs set → MACs equal; otherwise hosts equal)
  - `completeOrigin(originData, captured) -> { data, added: number }`: copy of `originData` plus every setting of `captured` absent from it, never changing an existing value. Granularity: a whole field (`mode`, `tone`, `bass`, `treble`, `levels`, `eq`) when absent; inside `params`, each missing code.
  - `sanitizePreset(p) -> preset | null`: validates `name` (1–40 chars), `data` via `sanitizeData`, `category` (unknown/missing → `'other'`), and when `origin === true`: `receiver` (`model` string ≤ 40, `mac` string ≤ 40 or null, `host` matching `/^[\w.\-:]+$/` or null) and `at` (ISO date string); otherwise drops `origin`, `receiver`, `at`. Returns null when `name` or `data` is invalid, or an origin lacks a valid `receiver.model`.
  - `diffPresets(a, b) -> Array<{ key, a, b }>` over two preset `data` objects: keys `mode`, `tone`, `bass`, `treble`, `params.<CODE>`, `levels.<CHANNEL>` (channel names from `CHANNELS` in `lib/protocol.js`), `eq.<index>` (index ≥ 1; index 0 is the EQ mode slot, compared as `eq.0`). Only differing entries; a side lacking the setting gives `undefined`. Order: mode, params (sorted by code), levels (channel order), eq, tone, bass, treble.

- [ ] **Step 1: Write the failing tests** in `test/presets-core.test.js`:
  - `captureFromState(state, SOUND_FIELDS)` on a fake state holding input, volume, mute and sound fields returns no `input`, `volume`, `mute`.
  - `sameReceiver({model:'SC-LX87',mac:'74:5E',host:'10.0.0.5'}, {model:'SC-LX87',mac:'74:5E',host:'10.0.0.9'}) === true`; same with different MACs → false; one MAC null and same host → true; different models → false.
  - `receiverOf({ model: null }, 'x') === null`.
  - `completeOrigin({ mode: '0101', params: { ATH: 1 } }, { mode: '0005', params: { ATH: 3, ATL: 2 }, eq: [0,50,50] })` → `data` equals `{ mode: '0101', params: { ATH: 1, ATL: 2 }, eq: [0,50,50] }`, `added === 2`.
  - `sanitizePreset({ name: 'Film', data: { mode: '0101' } }).category === 'other'`; `category: 'cartoons'` → `'other'`; `category: 'series'` kept; `{ origin: true, receiver: { model: 42 } ... }` → null; non-origin with `receiver` → `receiver` dropped.
  - `diffPresets({ params: { ATH: 1 }, levels: [50,50,50,50,50,50,50] }, { params: { ATH: 3, ATL: 2 }, levels: [50,52,50,50,50,50,50] })` deep-equals `[{ key: 'params.ATH', a: 1, b: 3 }, { key: 'params.ATL', a: undefined, b: 2 }, { key: 'levels.C', a: 50, b: 52 }]` (check `CHANNELS[1] === 'C'` in the test); identical inputs → `[]`.

- [ ] **Step 2:** `node --test test/presets-core.test.js` → FAIL (functions not exported).
- [ ] **Step 3:** Implement the six exports in `lib/presets-core.js` and add them to `module.exports`.
- [ ] **Step 4:** `node --test test/presets-core.test.js` → PASS.
- [ ] **Step 5:** Commit `feat: sound fields, categories, receiver matching and preset diff`.

### Task 2: Sound-only re-read in Avr

**Files:**
- Modify: `lib/protocol.js` (export `SOUND_QUERIES`), `lib/avr.js`
- Test: `test/robust.test.js`

**Interfaces:**
- Produces:
  - `SOUND_QUERIES: string[]` in `lib/protocol.js`: `'?S', '?TO', '?BA', '?TR', '?ILV', '?ATB'`, the param queries (`paramQueries`) of the `PRESET_GROUPS` groups, and `CLV_QUERIES`. Verify each against `QUERIES` (must be a subset).
  - `Avr#readSound(): void`: queues every `SOUND_QUERIES` item not already in `lowQueue` as a background query (same path as `refresh` uses, `{ low: true }`), sets `refreshing = true`, emits `'sync'` like `refresh`. Does nothing when `state.limited` or not connected.

- [ ] **Step 1: Write the failing test** `readSound : relit seulement les réglages du son` in `test/robust.test.js` using its `make('fy11')`: after `synced(avr)`, clear `written`, call `avr.readSound()`, wait until the low queue is empty; assert every written command is in `SOUND_QUERIES`, that `'?V'`, `'?F'`, `'?SVB'` are absent, and that `?ATB` is present.
- [ ] **Step 2:** Run → FAIL (`readSound` not a function).
- [ ] **Step 3:** Implement `SOUND_QUERIES` and `readSound`.
- [ ] **Step 4:** Run → PASS.
- [ ] **Step 5:** Commit `feat: sound-only re-read`.

### Task 3: Origin capture, completing, locks (engine)

**Files:**
- Modify: `lib/engine.js`
- Test: `test/origin.test.js` (new), built like `test/native.test.js` (`make()` with `createSocketFactory`, `startDemo`, in-memory store) — for a non-demo receiver use the in-memory fake socket of `test/robust.test.js` (`createDevice({ demo: true, profile })` behind an EventEmitter socket) so the engine sees `demo === false`.

**Interfaces:**
- Consumes: Task 1 exports, `Avr#readSound()`.
- Produces (engine behaviour, no new route):
  - After a read ends (`avr` `'sync'` with `remaining === 0`, then 2500 ms of quiet so `_recheck` can finish): if not demo, `state.power === true`, `!state.limited`, `receiverOf(...)` non-null, `state.mode` set and `params` non-empty → capture `SOUND_FIELDS`. If no origin matches (`sameReceiver`): append `{ id, name: 'Réglages d\'origine', origin: true, receiver, at: new Date().toISOString(), category: 'other', data }`. If one matches: `completeOrigin`, save only when `added > 0`; write `receiver.mac` into it when it was null and is now known.
  - Power false → true while connected, not demo, not limited, and no matching origin → `avr.readSound()` (its end triggers the capture above).
  - `POST /api/presets` with the `id` of an origin → 403 `'Les réglages d\'origine ne se modifient pas'`. `DELETE` of an origin → 403 same message.
  - `POST /api/presets` accepts `category` (sanitized; default `'other'`; kept on rename when absent).
  - `/api/presets/import` uses `sanitizePreset` per entry; an origin entry is added only if no stored origin matches its receiver, never replaces one; a non-origin entry with the same name as an origin does not replace the origin.
  - `snapshot()` (the `/api/state` meta) adds `soundFields: SOUND_FIELDS` and `categories: CATEGORIES`.
  - `POST /api/presets/compare { a, b }` where `a`/`b` are preset ids or `'now'` (live state captured with `SOUND_FIELDS`) → `{ diff: diffPresets(dataA, dataB) }`; unknown id → 404 `'Preset introuvable'`.
  - `POST /api/presets/:id/apply` of an origin when `!sameReceiver(origin.receiver, receiverOf(avr.state, avr.host))` → 409 `'Ces réglages d\'origine sont ceux d\'un autre ampli'`, nothing sent.

- [ ] **Step 1: Write the failing tests** in `test/origin.test.js`:
  - `capture après la première lecture complète` — connect powered-on fy11, wait until an origin exists: `origin === true`, `category === 'other'`, data has `mode` and `params`, no `input`/`volume`/`mute`.
  - `ni en démo ni en veille` — demo engine: no origin after the read; fake receiver in standby: no origin after the read; then `PO` → origin appears and `written` shows `?ATB` after the power-on.
  - `jamais remplacée, seulement complétée` — change `ATH` on the receiver and reconnect: origin `params.ATH` unchanged; delete `params.ATL` from the stored origin before reconnecting: it comes back.
  - `même ampli, autre adresse` — reconnect with another host string and the same MAC: still one origin, Apply returns 200.
  - `verrous` — DELETE and rename of the origin → 403; import of a backup holding an origin for the same receiver with other values → stored origin unchanged; import of an origin for another receiver → added; import of an old preset without category → category `'other'`.
  - `comparaison` — compare an origin with `'now'` after changing `ATH` on the receiver → diff holds `params.ATH` with the origin value in `a`; unknown id → 404.
  - `autre ampli` — origin whose `receiver.model` differs from the connected one: apply → 409, no command written.
- [ ] **Step 2:** `node --test test/origin.test.js` → FAIL.
- [ ] **Step 3:** Implement in `lib/engine.js`.
- [ ] **Step 4:** `node --test test/origin.test.js` → PASS; then `npm test` → no new failure.
- [ ] **Step 5:** Commit `feat: locked original sound settings per receiver`.

### Task 4: Presets tab, compare dialog, backup, texts

**Files:**
- Modify: `public/view-more.js` (Presets tab, `presetDialog`, scene "add to presets", `backupText`), `public/style.css` (category headers and compare table only if existing classes do not fit), `i18n/catalog.json`, `i18n/*.json`, generated `public/lang-*.js`
- Test: existing `test/i18n-coverage.test.js`, `test/i18n.test.js`, `test/ui.test.js`; new assertion in `test/backup.test.js`

**Interfaces:**
- Consumes: `/api/presets` (with `category`), origin fields, `App.meta.soundFields`, `App.meta.categories`, `POST /api/presets/compare` (Task 3). `lib/presets-core.js` uses Node `require` and is not loaded in the page: the page never computes the diff itself.
- Produces: UI only.

- [ ] **Step 1:** Origin section at the top of the Presets tab: title `Réglages d'origine`, the connected receiver's origin with its date (`Réglages d'origine · {}` with the localized date), Apply and Compare buttons, no edit/delete; origins of other receivers below, greyed, with their model and a disabled Apply (`Réglages d'un autre ampli ({})`). Hidden when there is no origin.
- [ ] **Step 2:** Presets grouped by category (order of `CATEGORIES`, empty groups hidden), header = icon + label: `Films`, `Séries`, `Musique`, `TV / info`, `Jeux`, `Autre`.
- [ ] **Step 3:** Header button `Enregistrer le son actuel` opens `presetDialog` with the category picker and checkboxes preselected to `SOUND_FIELDS`; the edit dialog shows the category picker too (sends `category`).
- [ ] **Step 4:** Scene "Ajouter à mes presets" sends `category`: movie, night → `movies`; music, stream → `music`; voice → `tv`.
- [ ] **Step 5:** Compare dialog (`Comparer`): two selects (presets by category + `L'ampli maintenant`), result table `Réglage | {A name} | {B name}` with only differing rows, values formatted with `App.modeName`, param option texts / On-Off as in the scenes, levels and EQ in dB (unit 50 = 0 dB, 0.5 dB per unit), `—` for a missing side; `Mêmes réglages du son` when empty.
- [ ] **Step 6:** `backupText` exports `category`, and for origins `origin`, `receiver`, `at`. Add to `test/backup.test.js`: a backup holding an origin and a categorized preset round-trips through `/api/presets/import` with those fields kept.
- [ ] **Step 7:** Add every new text to `i18n/catalog.json` and translate into the 12 languages; `node i18n/check.js && node i18n/build.js` → all `OK`.
- [ ] **Step 8:** `npm test` → all pass (except `whats-new` if 1.5.3 is still unreleased). Check the English rendering of the new texts in `public/lang-en.js`.
- [ ] **Step 9:** Commit `feat: presets by category, original settings section and comparison`.

### Task 5: Release notes (when the author releases 1.6.0)

Only when the author asks for the release: version `1.6.0` in `public/version.js`, "What's new" in `README.md` and `site/index.html` (strip + section, 1.5.3 moves to earlier versions), build, tag, release notes, `site/api/_links.json` `latest.version` after the APK is published, site deploy. Short, neutral wording; no issue details.
