# Security Policy

## Supported versions

Security fixes are released on the latest version distributed via GitHub Releases and `altstore-source.json`.

| Version | Supported |
| --- | --- |
| Latest release (`0.1.x`) | Yes |
| Earlier releases | No |

## Reporting a vulnerability

Please **do not** report security vulnerabilities through public GitHub issues.

Instead, use GitHub's private vulnerability reporting for this repository:

- Open the **Security** tab -> **Advisories** -> **Report a vulnerability** at https://github.com/giulio177/sonalis-ios/security/advisories/new.

Include as much detail as possible:

- Affected screen, module, or native component
- Steps to reproduce or proof of concept
- Potential impact and any suggested mitigation

For backend, session token, or Docker security issues, report them in [giulio177/sonalis](https://github.com/giulio177/sonalis/security/advisories/new).

## Client security notes

- Session tokens and server addresses are stored in the iOS Keychain via `expo-secure-store`.
- Plain HTTP is permitted for local network and VPN use; for public internet access, connect to your Sonalis server over HTTPS or a VPN (Tailscale, WireGuard).
- Unsigned `.ipa` builds are produced transparently in GitHub Actions and signed locally on install with your own Apple ID.
