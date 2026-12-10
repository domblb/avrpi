# Sound presets: original settings, content categories, comparison

Date: 2026-12-10 · Target: AVRpi 1.6.0 (after 1.5.3)

## Intent

Users experiment with the receiver's sound (scenes, EQ curves, guided discovery, manual tweaks) and want a guaranteed way
back, plus named sound setups for what they watch or listen to (series, action films, music…), and a way to see how two
setups differ. The author asked for three things:

1. Save the receiver's sound settings and restore them. The snapshot taken at the very first launch is kept forever.
2. Named presets per content type (series, action films…).
3. Compare presets.

Scope decided with the author: **sound only**. Installation settings (speaker distances and sizes, crossovers, input
assignment) are a later version (v2).

## Goals

- An automatic, locked "Original settings" snapshot per receiver, restorable at any time.
- "Save current sound" as a named preset with a content category.
- Presets grouped by category in the Presets tab.
- Compare two presets, or a preset with the receiver's current state, showing only what differs.

## Non-goals

- Installation / speaker setup (v2).
- A dated history of many snapshots (approach B, not chosen).
- Detecting content automatically and switching presets.
- Syncing presets between devices beyond the existing backup text.

## Anti-goals (a failure even if it "works")

- Restoring a preset changes the volume or the input. Sound presets never carry volume, input, mute, zone 2, speaker
  system or tuner station.
- The original snapshot is lost or overwritten: by a delete, a rename, an edit, a backup restore, or a second capture.
- An original snapshot of receiver A applied to receiver B.
- Any new UI text left untranslated (the app is read in English and 11 other languages).

## Approaches

- **A. Build on the existing presets (chosen).** The original snapshot is a special locked preset; categories and
  comparison are added to presets. One place for everything; reuses the preset apply path already proven on real
  receivers.
- B. A separate dated history of snapshots next to presets. Richer "go back to last Tuesday", but two close notions and
  two screens. Not chosen: confusing for the gain.
- C. Original snapshot only; categories through preset names; comparison later. Fast but covers half the request.

## Design

### What a sound preset contains

`SOUND_FIELDS = ['mode', 'params', 'levels', 'eq', 'tone', 'bass', 'treble']` in `lib/presets-core.js`, where `params`
is what `captureFromState` already takes (groups `PRESET_GROUPS`: dialogue, espace, synchro, correction, signal).
Excluded on purpose: `input`, `volume`, `mute`, `z2`, `spk`, `tunerPreset`.

Existing presets keep their data and fields unchanged (they may still carry volume etc.: the user chose those fields).

### Data model (presets list, same storage as today)

Each preset gains:

- `category`: one of `movies`, `series`, `music`, `tv`, `games`, `other`. Missing or unknown → `other`.
- For the original snapshot only: `origin: true`, `receiver: { key, model }`, `at` (ISO date of capture).

Receiver identity (builder-check calls, mine): `receiver = { model, mac, host }`. Two identities match when the models
are equal and either both MACs are known and equal, or (at least one MAC unknown) the hosts are equal. When a stored
origin matched by host later sees the MAC, the MAC is written into its `receiver` (identity upgraded, data untouched). No
capture while `state.model` is null. One helper does this matching for capture, Apply and import.

`sanitizeData` is unchanged; a new `sanitizePreset` validates `category`, `origin`, `receiver`, `at` for imports.

### Capturing the original snapshot (engine, shared by the web server and the APK)

In `lib/engine.js`, when a start-up read of a real receiver (never demo) has finished (sync queue empty, same moment the
app considers the state complete), and no `origin` preset exists for this receiver key: capture `SOUND_FIELDS` from the
current state and append `{ id, name: 'Original settings', origin: true, receiver, at, category: 'other', data }`.

- Only once per receiver, ever. Nothing replaces it.
- Completing (author's choice, 2026-12-10): when a later read of the same receiver holds a sound setting absent from its
  origin (a param hidden by the listening mode at capture time, levels or EQ first read later), that setting is added
  to the origin. A value already in the origin is never changed. Accepted trade-off: a value added later may differ
  from the true original if the user changed it in between.
- Completeness (builder-check call, mine): capture only when the read ran with the power on and the state holds `mode`
  and a non-empty `params`, plus `levels` and `eq` when the receiver's caps say it has them. Otherwise wait.
- Receiver in standby at connection: when it is switched on and no origin exists yet, the engine asks the sound
  settings again once (params, levels, EQ, on top of the existing power-on re-read), then captures when that read is
  done. A change in `lib/avr.js`/`lib/engine.js`, one extra read per receiver, only until its origin exists.
- Settings that the current listening mode hides (e.g. Dialog Enhancement in Direct) are simply absent; restoring sends
  what was captured.
- Reduced-command receivers (VSX-827/828 family) answer no sound field: no origin, the "Original settings" section is
  hidden for them.
- Existing users: their real first launch is past, so the snapshot is taken at the first connection after the update.
  The UI shows its date ("Original settings · 10 Dec 2026").

### Locking

The engine refuses, with a clear error, to delete, rename or overwrite an `origin` preset. `/api/presets/import`
(backup restore) never replaces an existing origin; an origin from the backup is added only if none exists for that
receiver key. Backup export includes origins (so a phone change keeps them).

### Restoring

Applying a preset uses the existing apply path (`buildCommands`), which already orders commands safely. An origin preset
can be applied only when connected to the matching receiver key; for another receiver its Apply button is disabled with
the reason shown.

### Presets tab

- Top section "Original settings": the origin of the connected receiver (others listed below it, greyed, with their
  model), with Apply and Compare; no edit, no delete.
- "Save current sound" button: dialog with name, category picker (icon + label), and the field checkboxes preselected to
  `SOUND_FIELDS` (the user can still tick others, as today).
- Presets grouped by category, each group with its icon and label, in the order movies, series, music, tv, games,
  other; empty groups hidden. A preset's category can be changed in its edit dialog.
- Copying a ready-made scene into presets sets a category: Film / Night movie → movies, Music / Compressed music →
  music, Clear dialogue → tv.

### Comparison

A "Compare" action opens a dialog with two pickers (A and B). Choices: every preset, plus "Receiver now" (the live state
captured with `SOUND_FIELDS`). The result lists only the settings whose values differ, one row each: setting label,
value in A, value in B; a setting present on one side only shows "—" on the other. "Same sound settings" when nothing
differs. Values are shown as the app shows them elsewhere (mode names, param option texts, levels and EQ in dB).

Pure function `diffPresets(a, b)` in `lib/presets-core.js` returns `[{ key, a, b }]` where `key` is a field name, a
param code (`params.ATH`), a level channel (`levels.C`) or an EQ band (`eq.3`); the UI formats it.

### Texts

All new texts in French in the source, added to `i18n/catalog.json` and translated into the 12 languages, then
`node i18n/check.js && node i18n/build.js`. Category labels: Films / Movies, Séries / Series, Musique / Music,
TV / info, Jeux / Games, Autre / Other.

## Tests (fake receiver)

- Origin captured once after the first full read, with sound fields only (no volume, no input); not captured in demo or
  standby (captured after the power-on re-read instead); a second connection does not replace existing values but adds
  missing settings; a second receiver gets its own; same receiver at a new IP with the same MAC keeps its origin.
- Engine refuses delete / rename / overwrite of an origin; import keeps the existing origin and adds a missing one.
- `sanitizePreset`: unknown category → `other`; malformed origin fields rejected.
- `diffPresets`: params, levels, EQ bands, one-sided settings, identical presets.
- Applying an origin to a non-matching receiver is refused.
- i18n check passes; no French left (existing coverage test).

## Left to the builder

- Exact layout and icons of category headers (reuse the app's icon set).
- Where "Compare" sits in the Presets tab (header button and/or per-preset action).
- Wording details of errors, within the translation rules above.
