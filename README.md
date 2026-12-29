<p align="center">
  <img src="docs/screenshots/icon.png" alt="Sonalis icon" width="84" />
</p>

<h1 align="center">Sonalis for iOS</h1>

<p align="center">
  Native iPhone client for <a href="https://github.com/giulio177/sonalis">Sonalis</a> — offline-first Jellyfin playback, single-track requests, and shared playback with the web app.
</p>

<p align="center">
  <a href="#install"><strong>Install</strong></a> ·
  <a href="#features">Features</a> ·
  <a href="#requirements">Requirements</a> ·
  <a href="#siri-and-shortcuts">Siri &amp; Shortcuts</a> ·
  <a href="https://github.com/giulio177/sonalis/blob/main/docs/SETTINGS.md">Settings guide</a>
</p>

<p align="center">
  <a href="https://github.com/giulio177/sonalis-ios/releases"><img src="https://img.shields.io/github/v/release/giulio177/sonalis-ios?sort=semver" alt="Release" /></a>
  <a href="https://github.com/giulio177/sonalis-ios/actions/workflows/ios.yml"><img src="https://img.shields.io/github/actions/workflows/ios.yml/badge.svg?branch=main" alt="iOS build" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue.svg" alt="License: MIT" /></a>
  <a href="https://buymeacoffee.com/giulio17"><img src="https://img.shields.io/badge/Buy%20Me%20a%20Coffee-support-ffdd00?logo=buymeacoffee&logoColor=black" alt="Buy Me a Coffee" /></a>
</p>

<p align="center">
  <img src="docs/screenshots/hero.png" alt="Sonalis for iOS — Home, Search, Player with lyrics, and Offline Downloads" width="100%" />
</p>

Built for iPhone and distributed via [BariStore](https://github.com/barismd/BariStore) (recommended), [SideStore](https://sidestore.io), or [AltStore](https://altstore.io) with a free Apple ID (no Apple Developer account required; not on the App Store).

## Overview

| Area | How Sonalis for iOS handles it |
| --- | --- |
| Offline-first playback | Launches straight into your library, plays downloaded tracks from disk even when online, and caches streamed songs for exact seeks. |
| Native iOS 26 experience | Liquid Glass tab bar with bottom-accessory mini player, Siri phrases, Shortcuts, Control Center controls, Action button, and Spotlight indexing. |
| Single-track requests | Preview 30-second catalog clips, request songs/albums or YouTube links, and track the server download queue in real time. |
| Cross-device sync | Shares live playback, queue, accent color, and crossfade settings with the [Sonalis web app](https://github.com/giulio177/sonalis) over WebSocket. |
| Open-source builds | Unsigned `.ipa` builds are compiled transparently on GitHub Actions and signed locally on install with your own Apple ID. |

## Features

### Playback and offline library

- **Offline downloads**: save songs, albums, and playlists with embedded lyrics to Documents (`<Artist>/<Album>/<NN> <Title>`), visible in the iOS Files app.
- **Native dual-deck crossfade**: equal-power crossfade (1 to 12 seconds), plus volume stabilizer using Jellyfin loudness normalization (`v0.3.0+` server).
- **Synced lyrics and editor**: live `.lrc` view with instrumental break indicators, plus an in-app lyrics editor (LRCLIB search, paste, live line timing) when enabled on the server.
- **Apple Music-style player**: artwork swipe gestures, hybrid listening history above Up Next, AirPlay picker, sleep timer with fade-out, and lock screen sync.
- **Listening stats and Replay**: weekly/monthly/yearly stats and a full-screen Replay story with one-tap Top 20 playlist creation.

### Browse, request, and manage

- **Library and recommendations**: Home feed with recently played, playlists, and Picked for you; full browsing for playlists, artists, albums, songs, and Recently Added.
- **Catalog and YouTube requests**: search with previews, request missing album tracks or artist releases, send requests straight to a playlist, or paste a YouTube / YouTube Music link (`v0.3.1+` server).
- **Playlist management**: create playlists, add tracks from any context menu, and remove entries from playlists you own.
- **Administrator tools**: edit server settings, artist aliases, lossless waveform audio trim, and exact YouTube audio replacement directly from iPhone.

### Multi-device and native integration

- **Shared playback**: mirror what is playing on the web app, control its queue remotely, or tap **Play on this iPhone** to hand off audio.
- **Multi-address server failover**: store local LAN, VPN, and public URLs for the same server; the app prefers your home network automatically when reachable.
- **System integration**: background Shortcuts execution (even on a locked iPhone), Control Center buttons, Action button, Spotlight indexing, and a 7-day sideloading signature countdown.
- **Localization**: English and Italian. Every web and iOS setting is documented in the [settings guide](https://github.com/giulio177/sonalis/blob/main/docs/SETTINGS.md).

## Requirements

| Requirement | Details |
| --- | --- |
| Device | iPhone only (no iPad or Android build). |
| iOS | **iOS 26 or later** for the full experience (tab bar mini player, Siri, Shortcuts, Control Center, Action button, Spotlight). The IPA targets iOS 16.4 minimum, so older versions install without those features. |
| Sonalis server | `v0.1.0` or later (`v0.5.x` recommended for all features). |
| Sideloading | [BariStore](https://github.com/barismd/BariStore) (recommended), [SideStore](https://sidestore.io), or [AltStore](https://altstore.io) with a free Apple ID. |

## Install

1. Install [BariStore](https://github.com/barismd/BariStore) (recommended: runs on-device in a-Shell / a-Shell mini with fast refresh and Shortcuts automation), [SideStore](https://sidestore.io), or [AltStore](https://altstore.io) on your iPhone.
2. Add this source URL in BariStore, SideStore, or AltStore:

   ```
   https://github.com/giulio177/sonalis-ios/releases/latest/download/altstore-source.json
   ```

3. Install **Sonalis** from the source.
   - Choose **Keep App Extensions** when prompted to enable Control Center buttons (uses one extra App ID), or skip it to save an App ID.
   - Alternatively, download `Sonalis.ipa` from the [latest release](https://github.com/giulio177/sonalis-ios/releases/latest) and open it in BariStore, SideStore, or AltStore.
4. Open Sonalis and enter your server address (for example `192.168.1.10:8000`; an `http://` address without a port tries `:8000` automatically).

With a free Apple ID, sideloaded apps expire after 7 days. BariStore, SideStore, and AltStore refresh them before expiry, and **Settings > This iPhone > Signature** tracks the days remaining (with an optional in-app reminder under 3 days).

## Network

- Connects over plain HTTP on your LAN; iOS prompts for **Local Network** access on first use.
- For remote access, use a VPN (Tailscale, WireGuard) or put Sonalis behind HTTPS.
- Add multiple addresses for the same server under **Settings > This iPhone > Server** (LAN, VPN, domain) without losing your session.
- Downloaded songs play with no network connection.

## Free Apple ID limits

| Supported | Not supported |
| --- | --- |
| Background audio, lock screen controls, AirPlay, Bluetooth | CarPlay (requires an Apple entitlement) |
| Offline downloads and Files app access | Push notifications |
| Siri phrases naming the app ("Play my downloads in Sonalis"), Shortcuts, Control Center, Action button, Spotlight | Siri requests without the app name ("Play Road Trip") |

A free Apple ID allows up to 3 active sideloaded apps and 10 App IDs per week. Keeping the Control Center extension uses one extra App ID; the main app works without it.

## Siri and Shortcuts

Requires iOS 26 or later.

| Action | What it does |
| --- | --- |
| Play Playlist, Play Album, Play Artist | Choose all songs or downloaded only; optional shuffle. |
| Play Downloads, Play Recently Added, Shuffle Library, Play Song | Starts playback. |
| Resume Listening, Control Playback, Set Repeat, Set Shuffle | Controls the active device, including the web app. |
| Play on This iPhone | Moves playback from the web app to this iPhone. |
| Add Song to Queue, Add Album to Queue, Add Current Song to Playlist | Updates the queue or a playlist. |
| Request Song, Server Downloads | Requests a song from the catalog or checks active server downloads. |
| Download Current Song, Download Album, Download Playlist | Saves songs to this iPhone for offline listening. |
| What's Playing | Reports the current song, playback state, and active device. |
| Mark Signature Refreshed | Resets the 7-day sideloading signature timer in the background (for refresh automations). |

- Actions run in the background, even when the app is closed or the iPhone is locked (for example from Bluetooth automations).
- Playlists and albums are indexed in Spotlight; tapping a result opens the page and starts playback.

## Development

Built with Expo (React Native) and local Swift native modules.

```bash
npm install
npx expo start          # Metro bundler for the development build
npx tsc --noEmit        # type check
npx expo lint           # lint
```

Because the app includes native Swift modules, Expo Go is not supported:

1. Download `Sonalis-dev.ipa` from a `main` run of the **iOS build** workflow (or trigger the workflow manually with `development`).
2. Install `Sonalis-dev.ipa` with BariStore, SideStore, or AltStore.
3. Run `npx expo start` and connect from the app for live JavaScript reloads.

## Builds and releases

`.github/workflows/ios.yml` runs TypeScript and lint checks, then builds unsigned `.ipa` archives on a macOS runner; BariStore, SideStore, and AltStore sign them on install.

| Trigger | Result |
| --- | --- |
| Push to `main` | Release (`Sonalis.ipa`), development (`Sonalis-dev.ipa`) artifacts, and the `nightly` pre-release (`altstore-source-nightly.json`). |
| Pull request | Type check, lint, and release `.ipa` artifact. |
| Tag `vX.Y.Z` | GitHub release with `Sonalis.ipa` and `altstore-source.json`. |
| Manual run | Release or development `.ipa` artifact. |

Versions follow Semantic Versioning; the git tag is the version source.

## Translations

- UI strings live in `src/locales/` (`en.json` is the source) and sync with Crowdin via `crowdin.yml`.
- Siri, Shortcuts, and Control Center strings live in `modules/system-audio/ios/Localization/` and `targets/widget/` (`en.lproj` is the source).

## Support and license

Sonalis for iOS is free, open-source beta software under the [MIT License](LICENSE). Bug reports and feedback in [Issues](https://github.com/giulio177/sonalis-ios/issues) are welcome.

The app is distributed via sideloading because an Apple Developer Program membership costs $99/year and this is a spare-time project. If donations cover the yearly fee, TestFlight or App Store distribution may be explored (subject to Apple's review guidelines). If you find Sonalis useful, you can [buy me a coffee](https://buymeacoffee.com/giulio17).

Sonalis is an independent project and is not affiliated with Jellyfin or Apple.
