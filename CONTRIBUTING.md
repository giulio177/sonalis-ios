# Contributing to Sonalis for iOS

Thanks for your interest in contributing to Sonalis for iOS.

## Ways to help

- **Report bugs** using the [Bug report](https://github.com/giulio177/sonalis-ios/issues/new?template=bug_report.yml) template, including your app version (bottom of Settings), Sonalis server version, iPhone model, and iOS version.
- **Suggest features** using the [Feature request](https://github.com/giulio177/sonalis-ios/issues/new?template=feature_request.yml) template.
- **Improve translations**: UI strings live in `src/locales/` (`en.json` is the source, synced with Crowdin); Siri, Shortcuts, and Control Center strings live in `modules/system-audio/ios/Localization/` and `targets/widget/`.
- **Submit pull requests** for bug fixes, UI improvements, or agreed features. For larger changes or native Swift module changes, open an issue first so we can align on the approach.

## Local development setup

Requirements: Node.js 22+ and a running Sonalis server.

```sh
npm install
npx expo start          # Metro bundler for Sonalis-dev.ipa
```

Because the app includes native Swift modules, Expo Go is not supported. Download `Sonalis-dev.ipa` from a recent `main` run of `.github/workflows/ios.yml` and sideload it with SideStore or AltStore to connect to Metro.

### Verification before opening a PR

```sh
npx tsc --noEmit
npx expo lint
```

## Guidelines

- Keep changes focused and small; one logical change per pull request.
- Never assume an Apple Developer account or paid entitlements (CarPlay, Push Notifications, Siri entitlement): the app must keep working with a free Apple ID via sideloading.
- Keep user-facing text in `src/locales/en.json` and `src/locales/it.json` rather than hardcoding strings.
- If you add, remove, or change a setting, also update `docs/SETTINGS.md` in [giulio177/sonalis](https://github.com/giulio177/sonalis).
- Pull requests into `main` must pass the `build (release)` CI check in `.github/workflows/ios.yml`.

## Server and web app

Contributions to the backend, Docker setup, or web UI belong in [giulio177/sonalis](https://github.com/giulio177/sonalis).
