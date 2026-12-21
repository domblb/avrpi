# AVRpi — Android app (APK)

Standalone app: no PC or server needed. The interface is the same as the browser version (`../public`); the engine
(`../lib/engine.js`, protocol, presets, discovery) runs inside the WebView. A small Java plugin
(`android/app/src/main/java/fr/pioneerremote/app/PioneerNetPlugin.java`) provides TCP sockets, SSDP multicast, local addresses,
sharing of diagnostic reports and opening external links.

- Android 7.0 (API 24) and later, targeting Android 16 (API 36).
- Presets and settings are stored in the app (WebView).
- Demo mode works without a network (simulated receiver in memory).
- The version comes from `../public/version.js` (versionCode = X×100000 + Y×1000 + Z×10 + R). R is a revision from 0 to 9,
  0 by default, set with `-PversionRevision=R` or `PIONEER_VERSION_REVISION`: Google Play never accepts a versionCode twice,
  so R lets the same X.Y.Z be uploaded again.

## Build the APK

Requirements: Node 22+, JDK 21, Android SDK (platform 36, build-tools). `ANDROID_HOME` or `android/local.properties` (`sdk.dir=…`).

```bash
cd mobile
npm install
npm run debug      # test APK          → android/app/build/outputs/apk/debug/app-debug.apk
npm run release    # signed release APK → android/app/build/outputs/apk/release/app-release.apk
```

Without a local SDK: the GitHub workflow `../.github/workflows/android.yml` builds the APK in the cloud
(Actions tab → "APK Android" → Run workflow, or push a tag `vX.Y.Z`, which publishes the APK in the release).

## Signing (distribution)

`keystore/pioneer-release.jks` + `keystore/keystore.properties` are generated locally and kept out of Git.
**Back up this folder**: every update installed over the app must be signed with the same key.
For CI: secrets `PIONEER_KEYSTORE_B64` (base64 of `keystore/pioneer-release.jks`), `PIONEER_STORE_PASSWORD`, `PIONEER_KEY_PASSWORD`.

## Distribute

Share the latest release link: https://github.com/domblb/avrpi/releases/latest. On the phone: open the file, allow
"install unknown apps" for the app used to open it, then install. Play Protect may show a warning for an app from outside
the Play Store: "Install anyway".

## Google Play build

`npm run play` builds the Android App Bundle for Google Play (`android/app/build/outputs/bundle/release/app-release.aab`), signed with
the same key as the APK. It is the same app without `../public/update-apk.js`: an app installed from Google Play is updated by
Google Play only, so this build never offers an APK and never asks GitHub for a release, and `build-web.js --play` fails if
anything in `www/` still leads to one. It reports itself to the website as `play` instead of `android`.

In CI the bundle is the artifact `avrpi-play-bundle` of the workflow: it is uploaded to Play Console by hand and never attached
to the GitHub release. The listing texts and the answers to the Play Console forms are in `play/`.

## Test without a phone

`node build-web.js && node serve-www.js`, then http://127.0.0.1:3002: the local engine runs in the browser, demo only.
Automated engine test without a network: `node --test test/native.test.js` (from the parent folder).
