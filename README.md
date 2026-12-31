# AVRpi – Remote control for Pioneer, Onkyo and Integra AV receivers

| Latest beta update | Stable version | New in the beta | Fixes in the beta |
|:---:|:---:|:---:|:---:|
| **30 December 2026** (1.5.6) | **15 December 2026** (1.5.5) | **15 features, 15 receivers confirmed** | **100+** |

<sub>Beta figures are counted since 1.5.5: [details by update](https://github.com/domblb/avrpi/blob/release-1.5.6/BETA.md#updates-by-date).</sub>

**Looking for your model? [See the fixes by receiver](#fixes-by-receiver)**

> ## 📣 Beta testers needed on Google Play
> **Help speed up the release.** Google asks for 12 testers over 14 days in a row before AVRpi can open to everyone on Google Play.
> It takes about two minutes and an Android phone. No receiver needed: the demo mode is enough.
>
> Use the same Google account as your Play Store for all three steps:
> 1. **[Join the testers group](https://groups.google.com/g/avrpi-testers/about)**
> 2. **[Become a tester](https://play.google.com/apps/testing/fr.pioneerremote.app)**
> 3. **[Install AVRpi from Google Play](https://play.google.com/store/apps/details?id=fr.pioneerremote.app)** and stay in the test for at least 14 days
>
> [What's new in the 1.5.6 beta](https://github.com/domblb/avrpi/blob/release-1.5.6/BETA.md)

**Control your network AV receiver from your phone, tablet or computer.** AVRpi covers Pioneer receivers from **2010 to 2023**, plus Onkyo and Integra network receivers in beta.
Free and open source: an Android app, and a web version that only needs Node.js 18 or later.

**What you can do**, depending on what your receiver supports:

- **Everyday control:** power, volume with a safety limit, mute, inputs, radio, network playback, and Zones 2 and 3
- **Sound:** listening modes, bass and treble, dialogue and bass emphasis, equaliser, speaker levels
- **Convenience:** presets, automatic receiver detection, the phone's volume keys, 13 languages, and a demo mode to try it all without a receiver

| Receivers | Years | Protocol | Status |
|---|---|---|---|
| **Pioneer** VSX, SC, SC-LX and Elite | 2010–2015 | Pioneer network commands (ports 23 and 8102) | Main family: the widest set of controls. Tested on the VSX-921 and VSX-1021, others confirmed by their owners |
| **Pioneer** entry-level, such as the VSX-528 and VSX-828 | 2012–2014 | Same, reduced command set | Basic control |
| **Pioneer** VSX, VSX-LX and SC-LX | 2016 | Pioneer network commands or eISCP (port 60128) | VSX-S520D confirmed by its owner, the others not yet |
| **Pioneer** VSX, VSX-LX and SC-LX | 2017–2023 | eISCP | Experimental: main controls. VSX-832 confirmed by its owner, the others not yet |
| **Onkyo and Integra** network receivers | Models with eISCP | eISCP | Beta, testers wanted |

[See every model and its status](#compatible-receivers)

<sub>Also a replacement for Pioneer's iControlAV2 and iControlAV5 apps, which Android 14 and later refuse to install. **Unofficial** app, not affiliated with Pioneer, Onkyo or Integra. Website: https://avrpi.vercel.app</sub>

## What's new

### 1.5.6 – Beta on Google Play

**[Get 1.5.6 on Google Play](https://github.com/domblb/avrpi/blob/release-1.5.6/BETA.md#get-it-in-3-steps)**. It replaces the app you have, keeps your settings, and updates install by themselves.

- **Volume and presets.** On recent Pioneer, Onkyo and Integra receivers, the app checks your limit even when the receiver has not reported its volume scale. If an older or imported preset skips the volume, save it again once the volume appears.
- **Finding your receiver.** Android can now pick up eISCP announcements. AVRpi checks that the receiver answers and remembers its control port.
- **Standby and Basic mode.** AVRpi stops retrying sound settings refused in Basic mode and skips an unnecessary network search after standby.
- **Zones and speakers.** Zones 2 and 3 use the inputs your receiver reports. Solo checks the receiver’s identity before automatically restoring speaker levels, and keeps its backup until the receiver reports the original levels again.
- **Reliability.** After switching receivers or reconnecting, nothing meant for the previous connection reaches the receiver. An older volume or input command is never sent again once you press − or choose another value, and the volume limit is checked again just before each step is sent.
- **Confirmed by owners.** VSX-1122, VSX-1028, SC-LX57, SC-LX59, VSX-2021, VSX-922, VSX-923, VSX-930, VSX-1123, VSX-S520D, SC-91, SC-1223, SC-LX89, VSX-1326 and VSX-832; the VSX-529 joins the basic-control models.
- **Update of 30 December.** A *Right now* bar with a plan of the room, a speaker test, clearer help on every setting, and no more false alert after the app is minimized. [Details](https://github.com/domblb/avrpi/blob/release-1.5.6/BETA.md#updates-by-date).
- **Coming in the next beta update.** The first connection after a search is retried quietly, and a clear screen confirms that your report was received, and *Detect available* also tries the THX modes. [Details](https://github.com/domblb/avrpi/blob/release-1.5.6/BETA.md#coming-in-the-next-beta-update).

Version 1.5.6 is only distributed through Google Play. [Everything that changed, update by update](https://github.com/domblb/avrpi/blob/release-1.5.6/BETA.md).

### Fixes by receiver

What the 1.5.6 beta changes for each model, from the reports owners sent. Not listed? The other improvements apply to every receiver.

<!-- fixes-by-receiver:start -->

| Your receiver | What changed since 1.5.5 |
|---|---|
| **SC-91** | Remote control: the "Audio parameters" key sends the code from Pioneer's official list. <sub>(30 Dec)</sub><br>"Dialog Enhancement": levels Up 1 to 4 are only offered when more than five speakers are playing. <sub>(30 Dec)</sub><br>"Dynamic Range" is greyed out in Direct mode, where the receiver refuses it. <sub>(30 Dec)</sub> |
| **SC-1227** | "Center Width" is sent in the format the receiver expects. <sub>(21 Dec)</sub> |
| **SC-LX57** | Receiver on standby: the app no longer resends commands it can't use. <sub>(21 Dec)</sub> |
| **SC-LX59** | "Extended Stereo" appears under its real name and uses your receiver's own code. <sub>(28 Dec)</sub><br>Qobuz is hidden when the receiver refuses it. <sub>(21 Dec)</sub><br>Zones 2 and 3 can be switched on and off from the home screen. <sub>(21 Dec)</sub> |
| **SC-LX78** | "Dolby Surround" appears under its real name. <sub>(28 Dec)</sub> |
| **SC-LX79** | "Extended Stereo" appears under its real name and uses your receiver's own code. <sub>(28 Dec)</sub> |
| **SC-LX87** | Video: settings are greyed out while the receiver is on standby, where it refuses them. <sub>(next update)</sub><br>Bass, treble and equalizer refused: the app says so and stops resending them. <sub>(22 Dec)</sub><br>The app tells you when the receiver's menu was left open, instead of letting settings snap back. <sub>(21 Dec)</sub> |
| **SC-LX88** | "Dolby Surround" appears under its real name. <sub>(28 Dec)</sub><br>Listening modes the receiver doesn't have are hidden. <sub>(23 Dec)</sub> |
| **VSX-80** | A refusal while the app is reading the receiver is no longer taken for a missing function. <sub>(26 Dec)</sub><br>Inputs the receiver doesn't have are hidden. <sub>(21 Dec)</sub> |
| **VSX-527** | Each tap on a listening mode button is sent only once, so modes are no longer skipped. <sub>(28 Dec)</sub> |
| **VSX-529** | Each tap on a listening mode button is sent only once, so modes are no longer skipped. <sub>(28 Dec)</sub><br>The volume no longer stops halfway when you change your mind while it is moving. <sub>(23 Dec)</sub> |
| **VSX-824** | Volume set right after connecting should no longer get lost. <sub>(28 Dec)</sub><br>The volume no longer stops halfway when you change your mind while it is moving. <sub>(23 Dec)</sub> |
| **VSX-828** | Each tap on a listening mode button is sent only once, so modes are no longer skipped. <sub>(28 Dec)</sub> |
| **VSX-830** | "Extended Stereo" appears under its real name and uses your receiver's own code. <sub>(28 Dec)</sub><br>Qobuz is hidden when the receiver refuses it. <sub>(21 Dec)</sub> |
| **VSX-921** | Remote control: the "HDMI output" key is hidden when the receiver refuses it. <sub>(next update)</sub><br>"Dialog Enhancement": levels Up 1 to 4 are only offered when more than five speakers are playing. <sub>(30 Dec)</sub><br>Voice and bass: the Voice slider is locked, and says why, when the listening mode cannot make voices stand out. <sub>(30 Dec)</sub><br>Bass and treble: a setting the receiver reports as unavailable is no longer resent. <sub>(28 Dec)</sub> |
| **VSX-922** | Video: a resolution the receiver refuses is no longer offered. <sub>(next update)</sub><br>Remote control: the "HDMI output" key is hidden when the receiver refuses it. <sub>(next update)</sub><br>Speakers B: the app explains why nothing changes when the terminals are used for zone 2. <sub>(28 Dec)</sub><br>"Detect available" asks you to turn the receiver on first. <sub>(26 Dec)</sub><br>"Center Width" is sent in the format the receiver expects. <sub>(21 Dec)</sub> |
| **VSX-923** | Speakers B: the app explains why nothing changes when the terminals are used for zone 2. <sub>(28 Dec)</sub><br>"Center Width" is sent in the format the receiver expects. <sub>(21 Dec)</sub><br>Basic mode: the app no longer resends settings the receiver refuses in it. <sub>(21 Dec)</sub><br>Presets no longer send speaker levels that are out of range. <sub>(21 Dec)</sub> |
| **VSX-930** | Guided discovery: the app warns you before a test that cuts the phone's Bluetooth. <sub>(21 Dec)</sub> |
| **VSX-935** | A refused listening mode is no longer resent over and over. <sub>(22 Dec)</sub> |
| **VSX-1028** | HDZone: volume settings the receiver doesn't have are hidden. <sub>(22 Dec)</sub><br>Bass, treble and equalizer refused: the app says so and stops resending them. <sub>(22 Dec)</sub> |
| **VSX-1122** | A refusal while the app is reading the receiver is no longer taken for a missing function. <sub>(26 Dec)</sub><br>A drop right after switching off is no longer taken for a network failure. <sub>(21 Dec)</sub> |
| **VSX-1123** | Inputs the receiver doesn't have are hidden. <sub>(21 Dec)</sub><br>HDZone: only the sources it accepts are offered. <sub>(21 Dec)</sub> |
| **VSX-2021** | Remote control: the "HDMI output" key is hidden when the receiver refuses it. <sub>(next update)</sub><br>"Center Width" is sent in the format the receiver expects. <sub>(21 Dec)</sub><br>Receiver on standby: the app no longer resends commands it can't use. <sub>(21 Dec)</sub><br>Guided discovery picks better listening modes to compare. <sub>(21 Dec)</sub> |
| **VSX-LX105** | "X-Curve" only appears if the receiver has it. <sub>(26 Dec)</sub> |
| **VSX-S520** | A refused listening mode is no longer resent over and over. <sub>(22 Dec)</sub> |
| **XC-HM72** | This micro system is recognised with its basic commands. <sub>(21 Dec)</sub> |

<!-- fixes-by-receiver:end -->

### 1.5.5 – 15 December 2026

**[Download AVRpi-1.5.5.apk](https://github.com/domblb/avrpi/releases/latest)** · [release notes](https://github.com/domblb/avrpi/releases/tag/v1.5.5)

- **Volume you can trust.** The safety limit now also holds when the receiver stops reporting its volume, when you lower the limit while a change is on its way, and when a preset restores the sound: the mute is only lifted once the preset’s volume is confirmed.
- **Recent Pioneer, Onkyo and Integra receivers (eISCP).** The app reads the volume scale each receiver announces: models that count in 1 dB steps no longer show half the real volume. Reports from receivers not yet known now describe what they support, so they can be added sooner. The scale is asked again if the first answer is lost, the guided discovery tries listening modes these receivers know, and remote keys they don’t have are hidden (thanks to VSX-LX303 reports).
- **Bass and treble.** When the receiver’s tone control is bypassed, moving bass or treble switches it on first instead of being refused, and a setting the receiver refuses is no longer sent again and again (seen on an SC-LX56).
- **Newly confirmed:** SC-LX78, SC-LX56 and SC-1227; the VSX-824 joins the basic-control models.
- **Zone 2.** A preset turns the zone on before setting its source and volume, and the zone’s volume is read again after it is switched on.

Earlier versions: **1.5.4** (12 December 2026) nothing left unread after a Wi-Fi drop, balance and speaker levels, Zone 2 bass and treble, receiver list checked against Pioneer’s own · **1.5.3** (11 December 2026) finds your receiver when its address changes, resumes reading after a Wi-Fi drop, receiver details, compatibility check · **1.5.2** (9 December 2026) reports reach the author again, share by e-mail, SC-LX87 confirmed · **1.5.1** (6 December 2026) entry-level receivers such as the VSX-828, guided discovery, sound scenes and equaliser curves, clearer connection screen · **1.5.0** (5 December 2026) zones on the home screen, volume keys per zone, update notices · **1.4.0** (29 November 2026) connection help when the receiver can't be reached, network standby warning, forced port ·
**1.3.0** (18 October 2026) Pioneer Remote becomes AVRpi · **1.2** (18 October 2026) error log, diagnostic report, About screen.
[All releases](https://github.com/domblb/avrpi/releases).

### Coming next

- **Onkyo and Integra, in beta.** The basics already work over eISCP (power, volume, mute, inputs, listening modes, radio, zones); speaker levels come next. Own one? Send a report from the app or [open an issue](https://github.com/domblb/avrpi/issues/new): each report brings your model closer.
- **Google Play.** AVRpi is moving to Google Play so that updates install by themselves. The beta is open: [join the test](https://github.com/domblb/avrpi/blob/release-1.5.6/BETA.md).
- **New features and models**, shaped by the reports sent from the app.

## Compatible receivers

The app detects each model's features as it connects. This list grows with every report sent from the app.

| Status | Receivers |
|---|---|
| **Tested on real hardware** | VSX-921, VSX-1021 |
| **Confirmed by users** | SC-LX88, SC-LX87, SC-LX58, VSX-924, SC-2023, VSX-830, SC-LX78, SC-LX56, SC-1227, VSX-1122, VSX-1028, SC-LX57, SC-LX59, VSX-2021, VSX-923, VSX-930, VSX-922, VSX-1123, VSX-S520D, SC-91, SC-1223, SC-LX89, VSX-1326, VSX-832 |
| **Basic control** (power, volume, mute, inputs; Zone 2 on the VSX-828) | VSX-828, VSX-527, VSX-528, VSX-529, VSX-824 |
| **Basic control, to be confirmed** (sister models of the VSX-828) | VSX-827, VSX-S510, the US VSX-822, VSX-1022, VSX-823, VSX-1023, VSX-1024, VSX-1029 and the Elite VSX-42, VSX-43, VSX-44 |
| **Supported by the protocol**, not confirmed on each model yet | VSX-1020, VSX-1120, VSX-1121, VSX-LX55, VSX-1128, VSX-1124, VSX-1130, SC-1222, SC-1522, SC-2022, SC-1228, SC-1323, SC-1328, SC-1523, SC-1528, SC-1224, SC-2024, SC-LX73, SC-LX83, SC-LX75, SC-LX85, SC-LX76, SC-LX86, SC-LX77, SC-LX79, the US VSX-926, VSX-1026, VSX-1126, SC-1526, VSX-1027, VSX-1127, SC-1527, and the Elite VSX-45, VSX-50, VSX-51, VSX-52, VSX-53, VSX-60, VSX-70, VSX-80, VSX-90, SC-35, SC-37, SC-55, SC-57, SC-61, SC-63, SC-65, SC-67, SC-68, SC-71, SC-72, SC-75, SC-77, SC-79, SC-81, SC-82, SC-85, SC-87, SC-89, SC-95, SC-97, SC-99 |
| **Experimental** (eISCP translation layer) | The network Pioneer receivers from 2017 to 2023: VSX-932, VSX-933, VSX-934, VSX-935, VSX-LX102, VSX-LX302, SC-LX502, VSX-LX103, VSX-LX303, VSX-LX503, VSX-LX104, VSX-LX304, VSX-LX504, SC-LX704, SC-LX904, VSX-LX105, VSX-LX305, VSX-LX505, VSX-LX805 (the Bluetooth-only VSX-534 has no network): power, volume, inputs and listening modes. The 2016 models (VSX-831, VSX-1131, VSX-LX101, VSX-LX301, SC-LX501, SC-LX701, SC-LX801, SC-LX901) speak eISCP and were also supported by Pioneer's own app for the classic protocol, which AVRpi uses when the receiver answers it. Own one? A report from the app is what unlocks the rest |
| **Beta, testers wanted** (eISCP translation layer) | Onkyo and Integra network receivers: power, volume, mute, inputs, listening modes, bass and treble, radio, network playback, zones 2 and 3; no speaker levels yet. Not confirmed on real hardware: own one? Send a report from the app (see below) or [open an issue](https://github.com/domblb/avrpi/issues/new) to join the test |

Your model isn't listed, or sits in the wrong row? Send a report from the app (see below): it is usually all that's needed to move it up.

## Install on Android

1. On your phone, open **[the latest release](https://github.com/domblb/avrpi/releases/latest)** and download `AVRpi-X.Y.Z.apk`.
2. Tap the downloaded file. If Android blocks it: **Settings** → allow this source → go back.
3. Tap **Install** (if Play Protect warns you: "Install anyway").

Updates install over the top and keep your settings. From version 1.5.0 the app shows a banner when a new version is out; **Settings → About → Check for updates** does the same on demand.

Runs on Android 7 through the latest release. Pioneer's iControlAV2 and iControlAV5 were built for Android 2.2 / 2.3, and Android 14 and later refuse to install them.

## Your receiver doesn't behave as expected?

The app detects what each model can do, but many have never been tested on real hardware, so bugs are possible.
Tap the **⚠** icon at the top (or **Settings → About → Send a report**), tick **Full diagnostic** and tap **Send to the author** (you get a short code to quote in an issue or a message; email and file sharing remain available):
it contains the model, the firmware, the receiver's answers and a summary of what it understood (IP and MAC addresses masked), which is usually enough to fix the app for your model.
The full diagnostic only reads: every setting, plus the receiver's web status page when it has one.
You can also [open an issue](https://github.com/domblb/avrpi/issues/new).

Everything works? **Settings → About → My amp works** sends the model and the features the app detected, which is how a model moves up in the list above.

Not sure, or your model has not been confirmed yet? **Settings → About → Guided discovery** (the app also offers it on its own for such a model) reads everything the receiver can report, then tries its functions one at a time: mute, volume, input, listening mode, radio, Zone 2 and, if you agree, standby and power on. After each test you answer yes, no or "I don't know". Every test puts the receiver back as it was, the volume never goes above where it started, and any test can be skipped. The result is sent in one tap.

## Support the project

The app is free and open source. If it's useful to you, you can support its development on [Ko-fi](https://avrpi.vercel.app/#support) (link also in **Settings → About**).

## Privacy

The app talks to your receiver on your local network and nothing else, with two exceptions: **Check for updates** asks GitHub
for the latest release, and at launch the app reads the support link and the latest version number from the website. That request carries the app version,
the platform (Android or web) and whether it is the first launch ever, of the day or of the month, so launches and distinct devices can be counted per day,
with the hour and the country the website works out from the connection. Once a day, when connected, the app also sends the receiver's model, its protocol
family and whether it is a reduced-command model, to study which receivers are in use and improve their compatibility. No identifier is sent, no IP address
is stored, and these totals are kept 400 days.

Reports, guided-discovery results and receiver profiles leave your device only when you send them yourself: **Send to the author**, **My amp works**, the
guided check or **Open a GitHub issue**. They go to the project's website and from there to a private repository that only the author can read, are kept
180 days and carry no identifier; IP and MAC addresses are cut short and the receiver's network name is left out before sending, and you can read the
content first. **Open a GitHub issue** sends the report privately, so that the issue can quote its code, then fills in a public issue with a short
summary: nothing is posted publicly until you submit it yourself.

The full [privacy policy](https://avrpi.vercel.app/privacy.html) is on the website.

## Run the web version

```
cd app
npm start            # http://localhost:3000
```

On first launch: **Find the receiver** (SSDP, then a network scan checking `?P` → `PWR`),
or type its IP address (add `:8102` or another port to force it). The address is saved in `config.json` and reconnected on startup.

If the connection fails, the app tests the control ports (23, 8102, 60128) and tells you which case you are in — nothing answers,
another device answers, or the receiver is reachable but silent — with what to do about it (reserve the IP address in the router,
close other apps using port 8102, unplug the receiver for a few minutes). A banner also warns when the receiver's network standby
is off, since it then becomes unreachable once switched off.

## Compatibility with other receivers

The app doesn't assume a VSX-1021: it **detects what the receiver can do** during the initial read and only shows that.

- **Adaptive screens**: Zones (zone 2 and/or zone 3), Radio, Video and Speakers only appear if the receiver answers.
- **Tolerant formats**: variable number of level channels, equaliser bands and inputs; short or long `?AST` answer.
- **Two families of channel levels**: `ILV` (older VSX, one block) and `CLV` (newer models, channel by channel). The rest of the app doesn't see the difference.
- **Reduced command sets**: some entry-level models (VSX-828 and its sister models from 2012 to 2014) only know power, volume, mute, input and Zone 2, and acknowledge everything else with a bare `R` instead of an error. The app recognises them after a few such answers, keeps to the questions they answer (start-up in seconds instead of minutes), lists only the inputs the receiver reports, and sets the volume step by step without ever passing the target or the volume limit (one step is 1 dB on these models). Radio (30 numbered memories), playback keys and the remote's listening-mode keys (each press moves to the next mode) are sent without feedback. Screens that would have no effect are hidden.
- **eISCP**: Pioneer receivers from 2016 on, and Onkyo and Integra network receivers (beta), use port 60128 and go through a translation layer (`lib/eiscp.js`).
- **Identification**: model (`RGD`), firmware (`SSI`), network name (`SSO`) and MAC address (`SVB`) are read and displayed.
- **Compatibility settings** (Settings → Compatibility): delay between commands (some models need more than 100 ms), volume scale (max, 0 dB value, dB per step) and, on receivers with zones, the zone volume scale (standard 0–81, 81 = 0 dB, 1 dB per step; every documented Pioneer model uses it, change it only if yours differs).
- **Caution**: installation settings (cut-off, surround position, X-curve, speaker configuration, locks) ask for confirmation, and the engine refuses them without `confirm`.

Codes for models other than the VSX-921 / VSX-1021 come from the `aiopioneer` library and haven't been tested on hardware: if a setting
has no effect on your receiver, it simply won't show up (or the receiver will answer "NOT AVAILABLE"). The **demo mode** offers seven
simulated receivers to see these differences without hardware.

## Demo mode

No receiver at hand? On the connection screen (or in **Settings**), **Try the demo** starts a simulated receiver
inside the app: real inputs (CD, TUNER, BD…), radio stations, display, and a speaker plan that follows the listening
mode (STEREO direct = front only, STANDARD = 5.1…). A banner reminds you that no real device is being controlled;
nothing is saved in `config.json`. **Exit demo** turns it off.

## Comfort

- Progress bar during the initial read, **Receiver in standby** banner with a *Power on* button.
- Volume: hold − / + to repeat; keyboard shortcuts (`↑` `↓` volume, `M` mute, `P` power, `1`–`9` screens, `?` help).
- Light/dark theme in one click, input icons, title and description on every screen.
- Mobile: bottom bar (Home, Speakers, Sound, Presets) + **More** menu; no horizontal scrolling.
- Error log (⚠ icon) instead of error pop-ups; the phone's volume keys can drive the receiver, either the main zone (default) or zone 2 / zone 3 (Settings, only zones the receiver has).

## Screens

| Screen | Contents |
|---|---|
| Home | Receiver display, volume dial, mute, inputs, listening mode, presets, **Emphasis card**, and a **Zone 2 / Zone 3 card** while that zone is on (power off, volume, mute, source) |
| Speakers | Room plan: state of each channel, levels (±12 dB), **directed balance** by dragging the listening spot, solo a channel (hold), move speakers, speaker system, `SSC` system settings |
| Sound | **Emphasis**, listening modes (117 codes, detection of available modes), advanced audio settings (≈25 parameters), tone, ±6 dB graphic equaliser |
| Video | Converter, resolution, Pure Cinema, advanced settings (`VT*`) |
| Zone 2 / Radio | Zone 2; frequency and A–G memories |
| Presets | One-tap scenes captured from the current state |
| Terminal / Settings | Raw codes; volume limit, theme, about |

### Dialogue and bass emphasis

"Emphasis" card (Home and Sound):
- **Dialogue**: *Dialog Enhancement* (`ATH`: Off, Flat, +1…+4) and centre channel level (`ILV`).
- **Bass**: subwoofer level (`ILV`), tone bass (`BA`, ±6 dB, tone on) and LFE attenuator (`ATM`: 0, −5, −10, −15, −20 dB, off).
- Quick scenes: *Neutral*, *Dialogue* (ATH +2, centre +3 dB), *Bass* (subwoofer +3 dB, tone +3 dB), *Dialogue + bass*.

Some settings (`ATP`, `ATS`, `ATR`, `ATU`, `ATE`…) are only valid in certain listening modes: the receiver shows
"NOT AVAILABLE" and the app reports it.

## Safety

- **Volume limit**: the engine refuses any volume above the ceiling (dial, presets, terminal), including step-by-step `+` (buttons, phone volume keys). Adjustable in Settings, 0 dB by default.
- **Zones** get the same ceiling in dB, never above the top of the zone volume scale.
- The dial only moves when you grab the knob (no jump on a click).
- The web server listens locally only; for a phone: `HOST=0.0.0.0 npm start` (no authentication, trusted network only).

## Protocol (confirmed on a VSX-1021)

TCP port **23** (telnet) or **8102**; ASCII commands terminated by `\r`. Read: `?V` → `VOL130`. Write: **value before the code**
(`050VL`, `04FN`, `1IS`, `3ATH`, `<17×2 digits>ILV`, `<11×2 digits>ATB`). `50` = neutral for `ILV`/`ATB`/`VT*`, 1 unit = 0.5 dB.
Tables in `lib/protocol.js`; sources: VSX-1021 answers, the iControlAV2 APK and
[aiopioneer](https://github.com/crowbarz/aiopioneer) (listening modes, DSP parameters, `?AST` layout). The reduced command set also draws on
[schaffman5's VSX-1022 command list](https://github.com/schaffman5/VSX-1022_Commands) and [JoKeks2023's VSX-827 integration](https://github.com/JoKeks2023/Pioneer-AVR-Homeassistant).

Good to know:
- Port 8102 accepts one connection at a time; port 23 can be used in parallel.
- Zone 3 and several recent parameters (`ATI`, `ATV`, `ATW`, `ATY`, `ATZ`, `VSP`, `VWD`) aren't handled by this model: they don't appear.
- `ATF` (delay) is expressed in frames (0.1 per step) on this model; `ATM` is written with 1 digit.
- Labels of the `VTE…VTQ` video settings come from community documentation, not verified on the receiver.

## Tests

```
npm run fake         # fake receiver (TCP 8102 + SSDP) to try without hardware
npm test             # protocol, parameters, discovery, API, presets, volume ceiling, error log, demo
```

`test/fuzz-engine.test.js` replays random sequences of actions and faults (late, refused or missing replies, receiver
switches) on simulated receivers and checks the engine rules; `npm test` runs 200 seeds. For a longer run:
`FUZZ_SEEDS=5000 node --test test/fuzz-engine.test.js`. A failing seed can be replayed with `FUZZ_SEED=<seed>` and traced
with `FUZZ_TRACE=1`.

Variables: `PORT`, `HOST`, `PIONEER_CONFIG`, `PIONEER_PRESETS` (paths of the config / presets files).

## Releases

The version lives in `public/version.js`. Pushing a tag `vX.Y.Z` that matches it builds the signed APK on GitHub Actions
and attaches it to the release. The website lives in `site/` (static, deployed on Vercel).
