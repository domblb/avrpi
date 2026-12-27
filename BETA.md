# AVRpi 1.5.6 beta: what's new, and how to get it

| Latest update on Google Play | New features | Fixes | Receivers confirmed | Beta updates |
|:---:|:---:|:---:|:---:|:---:|
| **26 December 2026** | **10** | **100+** | **9 models** | **4** |

<sub>Counted since version 1.5.5 (15 December 2026). [Details by update](#updates-by-date). Page updated on 27 December 2026; the next update is [ready](#coming-in-the-next-beta-update), with 5 more fixes.</sub>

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

### Updates by date

| Update | New features | Fixes |
|---|:---:|:---:|
| Next one: ready, not on Google Play yet | – | 5 |
| **26 December 2026** (latest) | 3 | 25 |
| 23 December 2026 | 1 | 7 |
| 22 December 2026 | – | 5 |
| 21 December 2026 (first beta) | 6 | 80+ |

**The 10 new features**

- **First beta:** zone buttons on the home screen, the *Voice and bass* card, the receiver's *Expert/Basic* operation mode in the settings, automatic detection of recent receivers on Android, zone inputs read from recent receivers, and a clear message when the receiver's setup menu is open.
- **23 December:** a report can be sent from the connection screen.
- **26 December:** the incoming signal on recent receivers, the *Radio* button on the home screen, and a second copy of your settings on Android.

**The 9 models confirmed by their owners:** VSX-922, VSX-923, VSX-930, VSX-1028, VSX-1122, VSX-1123, VSX-2021, SC-LX57 and SC-LX59.

<sub>Fixes are counted from the [changes made since 1.5.5](https://github.com/domblb/avrpi/compare/v1.5.5...release-1.5.6). Many were found by testing and code reviews, others come from your reports.</sub>

### Coming in the next beta update

These fixes are ready and not on Google Play yet. They come from the reports you sent on 26 and 27 December.

- **Clearer help when connecting by hand.** If the address is incomplete, or if you typed a name the network does not know, the app says so and asks for the IP address.
- **Speakers B explained.** Some receivers, such as the VSX-922 and VSX-923, ignore *B* and *A+B* when their extra terminals are set up for zone 2. The app now tells you why nothing happens.
- **Volume ready sooner on the VSX-824.** The app asks for the model right after connecting, so volume changes made in the first seconds should no longer be lost.
- **VSX-1123 confirmed** by two owners. Thank you!

### Latest beta update (26 December 2026)

It is available now on Google Play and installs by itself for testers.

- **Back in the app, back in control.** When you return to AVRpi after a break, it tries to reconnect right away instead of waiting for its next attempt.
- **Incoming signal on recent receivers.** The home screen shows the audio and video signal coming in, when a recent Pioneer, Onkyo or Integra receiver reports it.
- **Radio within reach.** A *Radio* button appears on the home screen while the tuner is playing.
- **Safer volume.** Touching the volume knob without moving it sends nothing, and holding the phone's volume keys goes at the same pace as the on-screen buttons.
- **Settings better protected.** On Android, your volume limit, your presets and the receiver's address now have a second copy on the phone, in case the first one is lost.
- **Voice and bass, Solo and presets.** The original levels are kept if the connection drops during a change, and a preset saved during a Solo keeps the real levels.
- **Fewer misleading messages.** *X-Curve* only appears on receivers that have it, a refusal while the app is still reading the receiver is no longer taken for a missing function, and *Detect available* asks you to turn the receiver on first.

These changes were checked on simulated receivers. If something behaves differently on yours, your report tells us.

### Previous update (23 December 2026)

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
