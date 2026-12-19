# Releasing

Releases are built by `.github/workflows/release.yml` when a version tag is pushed. The workflow builds the app for macOS (Apple silicon and Intel), Windows and Linux, signs the update bundles, and publishes them with `latest.json` to this repo's GitHub Releases. The app reads `latest.json` on launch to offer the update.

## One-time setup

1. The updater signing key was generated with `pnpm tauri signer generate`. The public key is in `src-tauri/tauri.conf.json` (`plugins.updater.pubkey`). The private key is **not** in the repo.
2. In the GitHub repo settings (Secrets and variables, Actions) add:
   - `TAURI_SIGNING_PRIVATE_KEY`: the full contents of the private key file.
   - `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`: the key's password. The current key has no password, so set this to an empty value.
3. Keep a backup of the private key. If it is lost, installed apps can never verify another update and users must reinstall.

## Cutting a release

1. Bump the version to the same value in `package.json`, `src-tauri/Cargo.toml` and `src-tauri/tauri.conf.json`.
2. Commit, then tag and push: `git tag v0.2.0 && git push origin v0.2.0`.
3. The workflow fails early if the tag and the three versions disagree. When it finishes, the release appears under Releases and running apps will be offered the update.

## macOS signing

Builds are unsigned until an Apple Developer ID is available, so macOS users open the app with right-click, Open the first time. To turn on signing and notarization, add these secrets and nothing else needs to change: `APPLE_CERTIFICATE` (base64 of the .p12), `APPLE_CERTIFICATE_PASSWORD`, `APPLE_SIGNING_IDENTITY`, `APPLE_ID`, `APPLE_PASSWORD` (an app-specific password) and `APPLE_TEAM_ID`.

## Windows

The app shells out to `ansible-playbook`, `ssh` and `rsync`. Windows builds install and update, but starting rentals needs those tools to be available there.
