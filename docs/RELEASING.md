# Releasing

Releases are built by `.github/workflows/release.yml` when a version tag is pushed. The workflow builds the app for macOS (Apple silicon and Intel), Windows and Linux, signs the update bundles, and publishes them with `latest.json` to this repo's GitHub Releases. The app reads `latest.json` on launch to offer the update.

## One-time setup

1. The updater signing key was generated with `pnpm tauri signer generate`. The public key is in `src-tauri/tauri.conf.json` (`plugins.updater.pubkey`). The private key is **not** in the repo.
2. In the GitHub repo settings (Secrets and variables, Actions) add:
   - `TAURI_SIGNING_PRIVATE_KEY`: the full contents of the private key file.
   - `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`: the key's password. The current key has no password, so set this to an empty value.
3. Keep a backup of the private key. If it is lost, installed apps can never verify another update and users must reinstall.

## Branches

`develop` holds in-progress work and `master` holds released code. Nobody pushes to either: feature branches (`feature/<name>`) are merged into `develop` with a pull request, and `develop` is merged into `master` with a pull request. Both PRs need the Frontend and Rust checks to pass, and `master` also needs one approval (repo admins can bypass the approval, through the pull request only). For a hotfix, branch from `master`, open a PR into `master`, then merge `master` back into `develop`.

## Cutting a release

1. On `develop`, bump the version to the same value in `package.json`, `src-tauri/Cargo.toml` and `src-tauri/tauri.conf.json`, through a feature PR.
2. Open a pull request from `develop` into `master` and merge it.
3. `release-on-merge.yml` sees an unreleased version, creates the tag `v<version>` and calls `release.yml`, which builds macOS (Apple silicon and Intel), Windows and Linux (`.AppImage`, `.deb`). The release appears under Releases and running apps are offered the update. A merge to `master` without a version bump releases nothing.

Pushing a `v*` tag by hand still runs `release.yml` directly. The workflow fails early if the tag and the three versions disagree.

## macOS signing

Builds are unsigned until an Apple Developer ID is available, so macOS users open the app with right-click, Open the first time. To turn on signing and notarization, add these secrets and nothing else needs to change: `APPLE_CERTIFICATE` (base64 of the .p12), `APPLE_CERTIFICATE_PASSWORD`, `APPLE_SIGNING_IDENTITY`, `APPLE_ID`, `APPLE_PASSWORD` (an app-specific password) and `APPLE_TEAM_ID`.

## Windows

The app shells out to `ansible-playbook`, `ssh` and `rsync`. Windows builds install and update, but starting rentals needs those tools to be available there.
