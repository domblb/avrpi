# AVRpi 1.5.6 beta: what's new, and how to get it

| Latest update on Google Play | New features | Fixes | Receivers confirmed | Beta updates |
|:---:|:---:|:---:|:---:|:---:|
| **30 December 2026** | **15** | **100+** | **15 models** | **6** |

<sub>Counted since version 1.5.5 (15 December 2026). [Details by update](#updates-by-date). Page updated on 31 December 2026; the next update is [on its way](#coming-in-the-next-beta-update).</sub>

**Looking for your model? [See the fixes by receiver](#fixes-by-receiver)**

AVRpi 1.5.6 is ready to try on Google Play. It updates the app you already have and keeps your settings.
From then on, updates install by themselves.

**[Go straight to the 3 steps](#get-it-in-3-steps)** (about two minutes)

## What's new

| Zones on the home screen | Voice and bass | Radio within reach |
|:---:|:---:|:---:|
| <img src="docs/beta/home-zones.png" width="250" alt="Home screen: volume dial, with Zone 2 switched on by the small buttons below it"> | <img src="docs/beta/voice-bass.png" width="250" alt="Voice raised by 4 dB and bass by 2 dB with two sliders, under the Zone 2 card"> | <img src="docs/beta/radio-home.png" width="250" alt="Input tiles with the tuner playing and the Radio button above them"> |

<sub>Real screens of the app, in demo mode.</sub>

- **Zones from the home screen.** Small buttons under the volume switch each zone on or off, on receivers that have them.
- **Voice and bass, made simple.** Two sliders replace five technical settings: one brings voices forward, the other adjusts the subwoofer.
- **Calmer connection.** No more error screen flashing up when the Wi-Fi drops for a moment.
- **A stricter volume limit.** Your limit is checked again just before each volume step is sent.
- **Fewer dead ends.** Inputs your receiver doesn't have are hidden, and the app says so when the receiver's setup menu is blocking a change.
- **Better compatibility, and it keeps improving.** Many fixes come from reports sent by owners, on models such as the VSX-923, VSX-1123, VSX-2021, SC-LX59 and SC-LX87. This is ongoing: new reports are reviewed as they arrive, and fixes are added in the next beta updates.

### Fixes by receiver

Find your model to see what was changed for it. After an update, the app shows this list too, starting with your own receiver.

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

<sub>Only models named in a report, or in the review that followed, are listed. The other improvements apply to every receiver. These changes were checked on simulated receivers: a report from yours tells us how it goes on the real thing.</sub>

### Updates by date

| Update | New features | Fixes |
|---|:---:|:---:|
| Next one: not on Google Play yet | – | 9 |
| **30 December 2026** (latest) | 4 | 9 |
| 28 December 2026 | 1 | 9 |
| 26 December 2026 | 3 | 25 |
| 23 December 2026 | 1 | 7 |
| 22 December 2026 | – | 5 |
| 21 December 2026 (first beta) | 6 | 80+ |

**The 15 new features**

- **First beta:** zone buttons on the home screen, the *Voice and bass* card, the receiver's *Expert/Basic* operation mode in the settings, automatic detection of recent receivers on Android, zone inputs read from recent receivers, and a clear message when the receiver's setup menu is open.
- **23 December:** a report can be sent from the connection screen.
- **26 December:** the incoming signal on recent receivers, the *Radio* button on the home screen, and a second copy of your settings on Android.
- **28 December:** the *What's new* window, with the fixes for your receiver.
- **30 December:** the *Right now* bar with the plan of the room, the speaker test, help on every setting, and a receiver search you can stop.

**The 15 models confirmed by their owners:** VSX-832, VSX-922, VSX-923, VSX-930, VSX-1028, VSX-1122, VSX-1123, VSX-1326, VSX-2021, VSX-S520D, SC-91, SC-1223, SC-LX57, SC-LX59 and SC-LX89.

<sub>Fixes are counted from the [changes made since 1.5.5](https://github.com/domblb/avrpi/compare/v1.5.5...release-1.5.6). Many were found by testing and code reviews, others come from your reports.</sub>

### Coming in the next beta update

This update is not on Google Play yet. It comes from the reports you sent on 30 and 31 December.

- **First connection after a search.** A receiver accepts one app at a time and can need a moment to free the place the search has just used. AVRpi now tries again quietly for a few seconds instead of announcing a failure. This was seen in reports from more than ten models.
- **Your report is received, and you can see it.** A clear screen replaces the small grey line, with the report code. If the website does not answer, the app says that it keeps the report and will send it later.
- **Detect available, THX included.** This button of the *Sound* tab tries each listening mode with the current source and hides those the receiver refuses. It now covers the THX modes too, as the owner of an SC-LX87 asked, and moves on as soon as a mode is refused.
- **Video settings.** They are greyed out while the receiver is on standby, where it refuses them (SC-LX87). A resolution the receiver refuses (VSX-922) and an *HDMI output* key it does not have (VSX-921, VSX-922, VSX-2021) are no longer shown after the first refusal.
- **Help.** Three help texts that stayed in French are translated, and the *i* button no longer stays yellow on touch screens.

These changes were checked with automated tests and on simulated receivers, not yet on a real one.

### Latest beta update (30 December 2026)

It is available now on Google Play and installs by itself for testers. It comes from the reports you sent from 27 to 30 December, and from tests on a real VSX-921.

- **See what your receiver is doing.** A *Right now* bar above the tabs shows the source, the listening mode, the volume, and a small plan of the room. Tap it to see the level sent to each speaker. These levels follow your settings, not the loudness of the sound: receivers do not report that.
- **Test your speakers.** The app plays them one at a time, subwoofer included, and gives advice based on what you hear. Your levels are put back at the end.
- **Clearer help.** Each setting unfolds to show what it does, its current value, the choices your receiver has, and examples.
- **No more dead settings.** A setting that has no effect in the current listening mode is greyed out, with the reason and a mode that accepts it.
- **No more false alert after minimizing the app.** Android cuts the network of a hidden app, and AVRpi took that for a fault. It now lets go of the connection and reconnects when you come back.
- **Calmer connection screen.** One steady message while the receiver starts up, and a search can be stopped.
- **SC-91.** The *Audio parameters* key now sends the code from Pioneer's own list. *Dynamic Range* is greyed out in Direct mode, where the receiver refuses it.
- **Dialog Enhancement.** In the reports, receivers accept levels *Up 1* to *Up 4* only when more than five speakers are playing. The app now offers them in that case only.
- **Voice slider.** It is locked, with the reason, when the listening mode cannot make voices stand out.
- **Five more models confirmed by their owners:** SC-91, SC-1223, SC-LX89, VSX-1326 and VSX-832, the first 2017 model. Thank you!

The bar, the speaker test, the greyed-out settings and the fixes from the latest reports were checked with automated tests, not yet on a real receiver.

### Previous update (28 December 2026)

It comes from the reports you sent on 26 and 27 December.

- **What's new, inside the app.** After an update, the app shows what changed since the version you had, starting with the fixes for your own receiver. You can open it again from *Settings*, *About*.
- **Extended Stereo on 2015 models.** On the VSX-830, SC-LX59 and SC-LX79, this mode was shown under another name, and the *Extended Stereo* button used a code the receiver refuses. *Dolby Surround* also gets its real name on the SC-LX78 and SC-LX88.
- **One tap, one mode.** On basic-control receivers such as the VSX-529, a tap on a listening mode button could be sent up to three times and skip modes. It is now sent once.
- **Bass and treble on the VSX-921.** When the receiver shows *NOT AVAILABLE*, the app no longer sends the setting again.
- **Clearer help when connecting by hand.** If the address is incomplete, or if you typed a name the network does not know, the app says so and asks for the IP address.
- **Speakers B explained.** Some receivers, such as the VSX-922 and VSX-923, ignore *B* and *A+B* when their extra terminals are set up for zone 2. The app now tells you why nothing happens.
- **Volume ready sooner on the VSX-824.** The app asks for the model right after connecting, so volume changes made in the first seconds should no longer be lost.
- **VSX-1123 confirmed** by two owners, and **VSX-S520D confirmed** by its owner, the first 2016 model. Thank you!

### Update of 26 December 2026

- **Back in the app, back in control.** When you return to AVRpi after a break, it tries to reconnect right away instead of waiting for its next attempt.
- **Incoming signal on recent receivers.** The home screen shows the audio and video signal coming in, when a recent Pioneer, Onkyo or Integra receiver reports it.
- **Radio within reach.** A *Radio* button appears on the home screen while the tuner is playing.
- **Safer volume.** Touching the volume knob without moving it sends nothing, and holding the phone's volume keys goes at the same pace as the on-screen buttons.
- **Settings better protected.** On Android, your volume limit, your presets and the receiver's address now have a second copy on the phone, in case the first one is lost.
- **Voice and bass, Solo and presets.** The original levels are kept if the connection drops during a change, and a preset saved during a Solo keeps the real levels.
- **Fewer misleading messages.** *X-Curve* only appears on receivers that have it, a refusal while the app is still reading the receiver is no longer taken for a missing function, and *Detect available* asks you to turn the receiver on first.

These changes were checked on simulated receivers. If something behaves differently on yours, your report tells us.

### Update of 23 December 2026

- **Recent receivers are given more time.** A recent Pioneer, Onkyo or Integra receiver that is slow to wake up is now waited for up to 25 seconds, like the older models.
- **Help even without a connection.** *Send a report* now appears on the connection screen when the receiver can't be reached or found. The report includes the brand and model receivers announce on your network and the ports tested, never their full address or the name you gave them.
- **Clearer connection errors.** The message lists the ports that were really tested.
- **Smoother volume on basic-control models.** On receivers that only accept volume steps, such as the VSX-824, a change of target while the volume is moving no longer stops it halfway.
- **Fewer listening modes that do nothing.** Modes your receiver says it doesn't have are hidden, and *Detect available* no longer fills the error log.

These changes were checked on simulated receivers. If you own one of these models, your report tells us how it goes on the real thing.

## Get it in 3 steps

Use the same Google account for all three: the one the Play Store uses on your phone.

1. **[Join the testers group](https://groups.google.com/g/avrpi-testers/about)**: sign in if asked, then tap *Join group*.
2. **[Become a tester](https://play.google.com/apps/testing/fr.pioneerremote.app)**: tap *Become a tester*. If the page says the app isn't available, wait a few minutes and check which account is signed in.
3. **[Update from Google Play](https://play.google.com/store/apps/details?id=fr.pioneerremote.app)**: tap *Update* or *Install*.

**Please stay in the test for at least 14 days.** Google asks for 12 testers over 14 days in a row before AVRpi can open to everyone on Google Play, so each person counts.

No receiver at hand? The demo mode is enough to take part, so friends with an Android phone can help too.

## Something not right?

In the app, tap the warning icon, then *Send a report*. You can also [open an issue](https://github.com/domblb/avrpi/issues/new).

Prefer to wait? Version 1.5.5 keeps working: tap *Dismiss* on the message in the app.
