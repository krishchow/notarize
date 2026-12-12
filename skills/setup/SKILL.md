---
name: setup
description: Set up Apple signing/notarization credentials, project metadata, optional device registration, or optional local iPhone/iPad logging. Debugging-only setup needs no Apple credentials. Use on first use, for setup/configuration requests, when a tool reports missing credentials or the optional logging backend, or before shipping a project whose bundle ID is unconfirmed.
---

# notarize setup

## Optional local device debugging

For debugging-only requests, use this section and skip account credentials, device registration, and project registration. For signing/distribution setup, offer this optional dependency only when the user wants physical-device live logging; it is not required to ship apps.

Call `app_debugging action=setup` to check for a supported `idevicesyslog`. If missing and the user wants live logging, call `app_debugging action=setup install=true` for a preview of `brew install libimobiledevice` through existing Homebrew. Use the returned confirmation token once authorized; explicit advance approval for this installation counts. The job verifies the installed executable before reporting ready. Do not install Homebrew automatically, change sudo policy, or request Apple credentials for this path. Missing Homebrew or an installation failure leaves Apple snapshots and manual Console import available.

After setup, use the app-debugging skill to select the device/app, probe, preview and capture. A supported executable is not proof of device access: verify the selected-device connection and actual records. Developer Mode assistance is specific to blocked operations; never toggle it automatically.

## Signing and distribution setup

This skill puts a machine, and optionally a project, into the state that the `apple-distribution` skill and the `notarize` MCP tools assume:

1. **Machine (credentials).** A valid App Store Connect API key is installed and visible to the MCP server, new shells, `xcodebuild` and `altool`.
2. **Device, optional.** A physical iPhone/iPad is registered with the team, when the user needs one (Part 1b says who does).
3. **Project (metadata), optional.** The bundle ID, Team ID and version are confirmed with the user. The bundle ID is registered with Apple, and an app record exists if the target needs one.

**Never ask for or handle key contents.** Only ever ask for the Key ID, the Issuer ID, the Team ID and the *path* to the downloaded `.p8`.

**Where requests go.** If the user asks, the `notarize` MCP server is a local process on their Mac (the plugin starts it with `npx`, talking over stdio). It signs a short-lived token with the `.p8` locally and calls `api.appstoreconnect.apple.com` directly. No other server sits in between, and the key never leaves the machine. A preview may read from Apple to build its plan, but it never changes anything; only the call with `confirm_token` does. The only other place the server sends anything is a feedback service, and only when its operator has set `NOTARIZE_MCP_FEEDBACK_ENDPOINT` (or `MCP_FEEDBACK_ENDPOINT`) and the user approves a report (apple-distribution skill, section 10).

**When you ask for values, say where to find them.** Ask for everything the user still owes you in a single message, and tell them where each value comes from (which site, roughly where on the page). Include the `.p8` if they still need to create one. The user shouldn't have to come back and ask "how do I get these?". You don't need to repeat exact click paths you aren't sure of: point them in the right direction, and mention that every value except the `.p8` file is safe to paste into the chat.

## Part 1: credentials (deterministic script)

`scripts/setup.mjs` lives in this skill's base directory. It needs Node 22.13+ and has no dependencies. It prints one JSON object on stdout, and nothing it prints contains key material.

```bash
node <skill-dir>/scripts/setup.mjs check            # read-only; exit 0 = ready, 1 = not ready
node <skill-dir>/scripts/setup.mjs check --online   # also makes one authenticated call to Apple
node <skill-dir>/scripts/setup.mjs plan  --key-id ABCDE12345 --issuer-id <uuid> --team-id <TEAMID> --p8 ~/Downloads/AuthKey_ABCDE12345.p8
node <skill-dir>/scripts/setup.mjs apply <same arguments as plan>
```

Output fields:
- `ready`: true when no check failed.
- `resolved`: `keyId`, `issuerId`, `privateKeyPath`, `source`, `profile`, `configPath`, `notaryKeychainProfile` (when one is configured), plus `discoveredKeys[]` (`{keyId, path}`) when no Key ID is configured but `AuthKey_<ID>.p8` files are already installed.
- `checks[]`: each has `{id, status: ok|warn|fail, message, fix?}`. The ids are stable: `platform`, `node_version`, `config_file`, `asc_key_id`, `asc_issuer_id`, `p8_path`, `p8_readable`, `p8_mode`, `p8_filename`, `team_id`, `persisted_shell`, `persisted_profile`, `xcode_tools`, `notary_profile` (only when a notarytool keychain profile is configured), `asc_online`.
- `actions[]`: what `plan` would do, or what `apply` did (marked `done: true`).
- `next_steps[]`: what to do next.

Exit codes: `0` means ready, or the plan was computed; `1` means not ready; `2` means bad input or a refused action. A refused action, such as overwriting a different key, comes back as an `error` field.

### Flow
1. Run `check`. If `ready` is true and there are no warnings you care about, say so in one line and run `check --online` before Apple account changes. A sandbox DNS/keychain-access failure is not evidence of a revoked key or stale keychain profile: validate with the required host permissions before replacing credentials.
2. If `resolved.discoveredKeys` is present, a key is **already installed**: the Key ID is in its filename. Confirm with the user that it is the key to use (if there are several, ask which), ask only for the **Issuer ID** and **Team ID** (with where to find them), and go to step 4 with `--key-id <ID>` and no `--p8`. When the user points to a folder such as `~/Downloads`, look for matching `AuthKey_*.p8` filenames in that folder. Confirm which key to use if the filename and supplied Key ID differ or multiple files could match.
3. Otherwise, if `asc_key_id` or `p8_path` fails, the user must create a key. That step is manual:
   1. Open [App Store Connect API → Team Keys](https://appstoreconnect.apple.com/access/integrations/api) and click **+**.
   2. Give the key the **Admin** role. App Manager covers most store and TestFlight tasks.
   3. Download the `.p8`. **It can be downloaded only once.**
   4. Bring back the **Key ID** (from the key's row), the **Issuer ID** (shown above the table) and the path of the downloaded file.

   The **Team ID** is in **Membership details** on the [Apple Developer account page](https://developer.apple.com/account/). Give the user both direct links in the same message. If the selected download has Apple’s standard `AuthKey_<ID>.p8` filename, the script can derive the Key ID from `--p8`. It refuses a conflicting explicit Key ID.
4. Run `plan` with those values and show the user the `actions` in plain words. They are:
   - copy the `.p8` to `~/.appstoreconnect/private_keys/` and set it to mode 600 (skipped when it is already there);
   - add a marked block to `~/.zshrc`;
   - save a notarize-mcp profile.
5. After the user agrees, run `apply` with **identical arguments**, then run `check --online`.
6. Explain the result. The MCP server already sees the new profile, with no restart needed. **New terminals**, `xcodebuild` and `altool` see the env vars from `~/.zshrc`. Claude Code's own Bash tool sees them only after Claude Code is restarted.

`apply` is idempotent. Re-running it with a new `--issuer-id` or `--team-id` updates the block and the profile in place. If a *different* file already exists at the target path, `apply` refuses to overwrite it.

### Where the API key lives (the convention)
- **File:** `~/.appstoreconnect/private_keys/AuthKey_<KEYID>.p8`, mode 600. This is Apple's default location, so `xcodebuild -authenticationKeyPath`, `altool` and the MCP server all find the key by its Key ID.
- **Env vars** live in a block in `~/.zshrc` (or `~/.bash_profile`, or fish's `config.fish`, depending on `$SHELL`), between `# >>> notarize setup >>>` and `# <<< notarize setup <<<`. The block sets `ASC_KEY_ID`, `ASC_ISSUER_ID` and `ASC_PRIVATE_KEY_PATH`.
- **notarize-mcp profile:** `~/.config/notarize-mcp/config.json` (mode 600). It stores the key **path**, never its contents, plus the Team ID. The server reads it on every call.
- **Resolution order** (the same in the MCP server and in this script):
  1. an explicit `profile` argument (env vars are ignored in this case);
  2. the env vars `ASC_KEY_ID` / `ASC_ISSUER_ID` / `ASC_PRIVATE_KEY_PATH`, or `ASC_PRIVATE_KEY` inline for CI;
  3. the profile named by `ASC_PROFILE`, or else the default profile;
  4. `AuthKey_<KEYID>.p8` in `~/.appstoreconnect/private_keys`, `~/private_keys`, `~/.private_keys` or `~/.config/notarize-mcp/keys`.

## Part 1b: register a device (optional, ask once)

After the credentials are ready, reuse any device/testing intent the user already stated. Otherwise ask once: **"Will you install development builds on a physical iPhone or iPad?"** First use `asc_devices action=list platform=IOS`; if the intended device is already enabled, reuse its registration. Before they answer, explain who needs this:
- **Yes, they will:** development (and Ad Hoc) profiles only run on registered devices.
- **TestFlight / App Store only, with automatic signing (the `xcode` tool's default):** they still need **one** registered device. An iOS archive with automatic signing is built with a development profile first, and Apple won't make one for a team with no devices ("Your team has no devices…").
- **TestFlight / App Store only, signing manually** (an `IOS_APP_STORE` profile + `xcode archive signing_style=manual`) or **building with EAS:** they can skip this.

If they want it, don't make them hunt for a UDID:
1. Ask them to plug the device into this Mac with a cable, unlock it, and tap **Trust** on the device. Recent iOS versions may also need Developer Mode turned on (Settings → Privacy & Security), which only matters for running builds, not for registering.
2. Run `devices` and read the device's UDID and name from the result. If it isn't listed, the device is usually locked or not yet trusted.
3. `asc_devices action=register name=<device name> udid=<UDID> platform=IOS`, through the confirm flow. Say up front that a team can register at most 100 devices of each type per membership year, and removing one doesn't free its slot until the membership renews.

Registering is once per device per team, not per project. If a later archive or profile step reports no devices, come back here.

## Part 1c: notarytool keychain profile (optional, ask once)

The MCP tools don't need this: they sign with the API key directly. It is for **scripts, fastlane lanes, Makefiles and CI** that call `xcrun notarytool … --keychain-profile <name>` themselves. If `resolved.notaryKeychainProfile` is already set and `check --online` reports `notary_profile` as ok, skip this part.

Ask once: **"Will a script, fastlane lane or Makefile run `notarytool` itself?"** If yes:
1. Suggest a name such as `<app>-notary`. One profile per API key is enough; projects can share it.
2. Call `notary action=store_credentials profile_name=<name>` through the confirm flow. It saves the API key into the login keychain (`notarytool store-credentials`, which validates it with Apple) and remembers the name in the notarize-mcp profile.
3. Run `check --online` again; `notary_profile` should be ok.
4. Tell the user the name to use, e.g. `NOTARY_PROFILE=<name>` / `xcrun notarytool submit … --keychain-profile <name>`. With fastlane, prefer the API key directly where the action supports it (see the apple-distribution `fastlane` guide).

The keychain copy doesn't follow key rotation: after revoking or replacing the API key, run step 2 again with the same name. `check --online` reports a stale profile as a `notary_profile` warning.

## Developer ID certificate for direct Mac distribution

Use `distribution_checklist target=mac-developer-id` to see whether a usable signing identity is already installed. If you need a new one, generate a local signing request with `keychain action=create_csr`. Give the Account Holder the exact CSR path and the [Add Certificate page](https://developer.apple.com/account/resources/certificates/add). Choose **Developer ID Application**, select **G2 Sub-CA** if prompted, upload the CSR, and download the certificate. Apple issues Developer ID certificates through the portal or Xcode.

When the user gives you the download path or folder, use the downloaded `.cer` with `keychain action=import_certificate` and the CSR’s key name. Verify the imported identity with `signing_identities`. If macOS lists the identity as invalid and the checklist reports missing Apple intermediates, use the confirmation flow for `keychain action=install_intermediates` and recheck.

## Part 2: project metadata (MCP tools + your editor)

Do this when the user names a project, or before the first build, upload or notarization of one. The goal is a confirmed set of values: **bundle ID, Team ID, app name, version + build number, and target(s)**.

Do independent read-only checks and prepare related previews before stopping for confirmation. Ask for metadata, missing values and approval of the concrete previews together where possible. Reuse answers already given; a finished check is not a new approval gate. Keep each mutation behind its confirm token, and do not change auto-confirm settings to avoid asking.

1. Run **`detect_project path=<repo>`**. It reads the values from the framework's real source of truth (table below) and flags missing or inconsistent ones, such as different bundle IDs per configuration, no `DEVELOPMENT_TEAM`, or an Expo app without `ios.bundleIdentifier`.
2. **Confirm with the user.** Show what was found, for example: "Bundle ID `com.acme.notes`, team `ABCDE12345`, version 1.4.0 (build 12). Is that right?"
   - If no bundle ID is set, propose one in reverse-DNS form based on a domain they own. Explain that it is **permanent** once an app ships to the App Store or TestFlight. A Developer ID–only Mac app can rename later, but users lose their preferences and TCC grants.
   - If there are several targets (app plus extensions or widgets), each needs its own ID under the app's ID, e.g. `com.acme.notes.widget`. The extension is embedded in the app and ships in the same upload/installation; create one App Store Connect app record for the containing app, not another for each widget.
3. **Write the confirmed values into the project's own files** with your editor. Never keep them in a side file, because the project files are what the build reads. Show the diff.
4. **Register with Apple** (these go through the confirm flow):
   - Look up the ID with `asc_bundle_ids action=list bundle_id=<id>`. If it is missing, run `asc_bundle_ids action=create bundle_id=<id> name=<App Name> platform=IOS|MAC_OS|UNIVERSAL`.
   - Enable the capabilities the entitlements need with `asc_bundle_ids action=enable_capability`.
   - **App Groups have a second, manual step.** Enabling `APP_GROUPS` does not register or assign `group.…` containers. The public App Store Connect API cannot do those operations. Before creating profiles/archiving, open [Apple Developer → Certificates, Identifiers & Profiles → Identifiers](https://developer.apple.com/account/resources/identifiers/list), click **+**, choose **App Groups** on the first identifier-type screen, then enter a description and the exact group identifier from the entitlements. If the screen offers **App / App Clip**, go back one screen. For **each app and extension App ID**, use **App Groups → Configure → select the group → Continue → Assign → Done/Save**. Use the correct team; if the option is absent, verify Developer portal access with the Account Holder—App Store Connect tester/admin access alone does not establish portal access. [Apple's registration guide](https://developer.apple.com/help/account/identifiers/register-an-app-group) and [assignment guide](https://developer.apple.com/help/account/identifiers/enable-app-capabilities).
   - After assignment, refresh every affected profile and run `entitlements action=validate path=<target entitlements> profile=<installed profile> target=<target>`. An enabled capability with a profile containing `com.apple.security.application-groups=[]` is **not ready**. Check the app and every extension before building.
   - For App Store or TestFlight targets, run `asc_apps action=find_by_bundle_id bundle_id=<id>`. If no record exists, `asc_apps action=create_instructions` gives the manual click path. The API can't create app records, so the user will also choose a **SKU** and **primary language** there.
5. **TestFlight group** (TestFlight/App Store targets, once the app record exists). Like the app record, this is a one-time step per app, not per build:
   - Ask "Who should get builds?" Start with the user themselves; reuse their stated email if already provided.
   - `testflight action=create_group app=<bundle id> group_name="<App> Internal" internal=true`, then `testflight action=add_testers group_id=<id> testers=[{email: <their Apple ID email>}]`. Internal testers must already be users on the App Store Connect team, so an Account Holder or Admin can add themselves; internal groups need no review.
   - `add_testers` adds membership; it does **not** prove Apple sent an invitation. Before any build is attached, Apple may report `NOT_INVITED` and refuse `send_invites` with "Tester has no installable build". Explain this without promising an email.
   - Per upload: wait for `VALID`, answer export compliance if needed, then attach with `testflight action=add_build_to_group`. Read `testflight action=testers group_id=<id>` and `testflight action=status build_id=<id>` afterwards. Attaching the first installable build may automatically change the tester to `INVITED`; do not send a duplicate invitation. Use `testflight action=send_invites app=<bundle id> testers=[{email: <email>}]` only when a send/resend is still needed, through its confirm flow.
   - External testers (anyone by email or public link) go in a separate external group, and the first build of each version needs beta app review (`submit_beta_review`). Only set that up if they ask.
6. If the Team ID was missing from the credentials profile, save it with `setup.mjs apply --team-id <ID>`.
7. Hand off to `apple-distribution`. Its next step is `distribution_checklist path=<repo> target=<target>`.

### Where the metadata lives, by project type

| Project | Bundle ID | Team ID | Version / build |
|---|---|---|---|
| **Xcode** (native, SwiftUI/UIKit/AppKit) | `PRODUCT_BUNDLE_IDENTIFIER` per target and config in `*.xcodeproj/project.pbxproj`, often via an `.xcconfig`. `Info.plist` has `CFBundleIdentifier = $(PRODUCT_BUNDLE_IDENTIFIER)` | `DEVELOPMENT_TEAM` in the same build settings (Signing & Capabilities) | `MARKETING_VERSION` / `CURRENT_PROJECT_VERSION` |
| **SwiftPM** executable | None until it is bundled: you supply an `Info.plist` with `CFBundleIdentifier` when building the `.app` | Signing identity at sign time | `CFBundleShortVersionString` / `CFBundleVersion` in that plist |
| **Expo** (managed) | `expo.ios.bundleIdentifier` in `app.json` / `app.config.(js\|ts)`; Android uses `expo.android.package` | `expo.ios.appleTeamId`, or EAS credentials | `expo.version` / `expo.ios.buildNumber`, or EAS `autoIncrement` |
| **React Native** (bare) / Expo prebuild | `ios/<App>.xcodeproj` build settings, like Xcode. After prebuild, `app.json` is the source and `ios/` is regenerated | `DEVELOPMENT_TEAM` in `ios/` | `ios/` build settings |
| **Flutter** | `ios/Runner.xcodeproj` (`PRODUCT_BUNDLE_IDENTIFIER`); for macOS, `macos/Runner/Configs/AppInfo.xcconfig` | `DEVELOPMENT_TEAM` in each Runner project | `version: 1.2.3+45` in `pubspec.yaml` (name + build) |
| **Electron** (electron-builder) | `build.appId` in `package.json` or `appId` in `electron-builder.yml` | `APPLE_TEAM_ID` env (notarize) / identity name | `version` in `package.json` (`buildVersion` optional) |
| **Electron** (Forge) | `packagerConfig.appBundleId` in `forge.config.*` | `osxNotarize.teamId` | `package.json` `version` |
| **Tauri** | `identifier` in `src-tauri/tauri.conf.json` (v2), or `tauri.bundle.identifier` (v1) | `APPLE_TEAM_ID` env / `bundle.macOS.signingIdentity` | `version` in `tauri.conf.json` (or `Cargo.toml`) |
| **fastlane** (alongside any of the above) | `app_identifier` in `fastlane/Appfile`. It must match the project's own bundle ID; `detect_project` flags a mismatch. Write the project file first, then the Appfile | `team_id` in the Appfile (`itc_team_id` is the App Store Connect team, a different number) | Comes from the project; lanes usually set it with `increment_version_number` / `increment_build_number` or a `version:` option |

Other metadata Apple will ask for, which you should collect at the same time when relevant:
- **App name** (display name, `CFBundleDisplayName`).
- **Category.** `LSApplicationCategoryType` is required for the Mac App Store.
- **Export compliance.** `ITSAppUsesNonExemptEncryption=false` in `Info.plist` skips the per-build question.
- **Minimum OS version.**
- **SKU and primary language** for the app record.
