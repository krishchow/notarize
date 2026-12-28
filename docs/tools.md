# Tool reference

<!-- Generated from src/tools/*.ts by `UPDATE_DOCS=1 pnpm exec vitest run test/docs.test.ts`. Do not edit by hand. -->

50 tools. **Mutating** tools also accept `confirm_token`: the first call returns a preview and changes nothing; repeat the identical call with the token to execute (see [agent-integration.md](agent-integration.md)).

| Tool | Kind | Title |
|---|---|---|
| [`package_inspect`](#package_inspect) | read-only | Inspect package sources or artifacts |
| [`package_build`](#package_build) | mutating | Build package artifacts |
| [`package_verify`](#package_verify) | mutating | Verify a package installation |
| [`npm_registry`](#npm_registry) | mutating | npm releases |
| [`pypi_registry`](#pypi_registry) | mutating | Python package releases |
| [`package_ci`](#package_ci) | mutating | Trusted publishing workflows |
| [`doctor`](#doctor) | read-only | Check this Mac's signing/notarization readiness |
| [`apple_platform_context`](#apple_platform_context) | mutating | Apple project and toolchain context |
| [`apple_docs`](#apple_docs) | mutating | Official Apple documentation with provenance |
| [`apple_feature_context`](#apple_feature_context) | mutating | Apple feature discovery and implementation evidence |
| [`detect_project`](#detect_project) | read-only | Detect app/project type and current signing setup |
| [`distribution_checklist`](#distribution_checklist) | read-only | What is missing to ship this app to a target? |
| [`signing_identities`](#signing_identities) | read-only | List keychain signing identities and certificates |
| [`inspect_code_signature`](#inspect_code_signature) | read-only | Inspect and verify a code signature |
| [`inspect_binary`](#inspect_binary) | read-only | Inspect Mach-O binaries (archs, SDK, linked libraries) |
| [`entitlements`](#entitlements) | mutating | Read, validate, explain or generate entitlements |
| [`provisioning_profiles`](#provisioning_profiles) | mutating | List, inspect, install or embed provisioning profiles |
| [`gatekeeper`](#gatekeeper) | mutating | Test Gatekeeper acceptance like an end user |
| [`quarantine`](#quarantine) | mutating | Read / set / clear the com.apple.quarantine attribute |
| [`system_logs`](#system_logs) | read-only | Query macOS unified logs for signing / sandbox / privacy problems |
| [`crash_reports`](#crash_reports) | read-only | Find and explain recent crash reports |
| [`privacy`](#privacy) | mutating | Audit privacy permissions (TCC) / reset prompts |
| [`devices`](#devices) | read-only | List this Mac's UDID, connected devices and simulators |
| [`app_debugging`](#app_debugging) | mutating | Collect target-aware app debugging evidence |
| [`jobs`](#jobs) | mutating | Status of long-running background jobs |
| [`keychain`](#keychain) | mutating | Create CSRs and manage signing identities in the keychain |
| [`sign`](#sign) | mutating | Code sign an app, bundle, binary or DMG (inside-out) |
| [`resign`](#resign) | mutating | Re-sign a prebuilt .app or .ipa for a new identity/profile |
| [`package`](#package) | mutating | Package an app as .zip, .dmg or .pkg (optionally signed) |
| [`notary`](#notary) | mutating | Apple notary service (notarytool) |
| [`staple`](#staple) | mutating | Staple / validate notarization tickets |
| [`notarize_and_staple`](#notarize_and_staple) | mutating | One-shot: preflight → notarize → staple → Gatekeeper check |
| [`asc_auth`](#asc_auth) | mutating | App Store Connect API key setup and validation |
| [`asc_bundle_ids`](#asc_bundle_ids) | mutating | Register bundle IDs (App IDs) and manage capabilities |
| [`asc_certificates`](#asc_certificates) | mutating | Signing certificates in the Apple Developer portal |
| [`asc_devices`](#asc_devices) | mutating | Registered test devices |
| [`asc_profiles`](#asc_profiles) | mutating | Provisioning profiles in the Apple Developer portal |
| [`asc_apps`](#asc_apps) | read-only | App Store Connect app records |
| [`asc_builds`](#asc_builds) | mutating | Uploaded builds and processing status |
| [`asc_api`](#asc_api) | mutating | Raw App Store Connect API request (escape hatch) |
| [`xcode`](#xcode) | mutating | Xcode: schemes, signing settings, archive, export / upload |
| [`upload_build`](#upload_build) | mutating | Upload an .ipa / .pkg to App Store Connect |
| [`testflight`](#testflight) | mutating | TestFlight: groups, testers, builds, beta review |
| [`testflight_feedback`](#testflight_feedback) | mutating | TestFlight feedback: sync, review and track actions |
| [`app_store`](#app_store) | mutating | App Store versions, metadata, review submission and release |
| [`ci_config`](#ci_config) | mutating | Generate a CI workflow for signing + notarization / upload |
| [`chrome_extension_inspect`](#chrome_extension_inspect) | read-only | Inspect a Chrome extension folder, .zip or .crx |
| [`chrome_extension_package`](#chrome_extension_package) | mutating | Build a Chrome Web Store zip or a CRX3, or generate an extension key |
| [`chrome_extension_install`](#chrome_extension_install) | mutating | Guide loading an unpacked extension into Chrome on this Mac |
| [`chrome_web_store`](#chrome_web_store) | mutating | Chrome Web Store API: item status, upload a package, publish |

## package_inspect

**Inspect package sources or artifacts** — read-only

Discover npm workspaces and Python projects recursively or read one .tgz, .whl or .tar.gz. No project code runs. Source trees report a file count and up to 100 candidate files per project; archives show exact contents.

| Argument | Type | Required | Description |
|---|---|---|---|
| `profile` | string |  | Named profile in ~/.notarize/registries.json. Required for GitHub Packages or AWS CodeArtifact. Never pass credentials. |
| `path` | string | yes | Project root or archive (absolute, or ~/...) |

## package_build

**Build package artifacts** — mutating (preview → confirm_token)

Run the selected package manager and inspect a fresh output directory. Python builds require twine check --strict. May execute project code.

| Argument | Type | Required | Description |
|---|---|---|---|
| `profile` | string |  | Named profile in ~/.notarize/registries.json. Required for GitHub Packages or AWS CodeArtifact. Never pass credentials. |
| `path` | string | yes | Single package directory (absolute, or ~/...) |
| `manager` | `npm` \| `pnpm` \| `yarn` \| `yarn-classic` \| `uv` \| `python` | yes | Pack tool or Python build frontend |
| `build_script` | boolean | yes | Run the npm-family build script before packing |

## package_verify

**Verify a package installation** — mutating (preview → confirm_token)

Install each reviewed archive in a fresh environment, check imports and executables, optionally compare registry digests first. Public Python checks install dependencies from pypi.org, never TestPyPI. Executes untrusted code with host access.

| Argument | Type | Required | Description |
|---|---|---|---|
| `profile` | string |  | Named profile in ~/.notarize/registries.json. Required for GitHub Packages or AWS CodeArtifact. Never pass credentials. |
| `path` | string | yes | Source directory for routing checks (absolute, or ~/...) |
| `artifacts` | string[] | yes | Absolute paths of reviewed artifacts for one release |
| `destination` | `npm` \| `pypi` \| `testpypi` |  | Select a public destination or supply profile for offline dependency-free checks |
| `published` | boolean | yes | Require matching registry SHA-256 digests |
| `imports` | string[] | yes | Override default import names |

## npm_registry

**npm releases** — mutating (preview → confirm_token)

auth_status checks login, availability and status query npm, stage uploads for later approval, stages lists candidates, stage_status resumes an ID, approve verifies staged bytes then requests publication, publish releases directly, verify compares published bytes. For public npm prefer stage. A profile selects GitHub Packages or CodeArtifact with direct publishing only.

| Argument | Type | Required | Description |
|---|---|---|---|
| `profile` | string |  | Named profile in ~/.notarize/registries.json. Required for GitHub Packages or AWS CodeArtifact. Never pass credentials. |
| `path` | string | yes | Package source directory to check before any registry query (absolute, or ~/...) |
| `name` | string | yes | Package name |
| `version` | string |  | Exact version for status or stage recovery |
| `artifacts` | string[] |  | Absolute paths of reviewed artifacts for one release |
| `sha256` | string[] |  | Expected reviewed digests in artifact order. Pass these when resuming or auto-confirming. |
| `token_env` | string |  | Token environment variable name only. Defaults to NPM_TOKEN, PYPI_TOKEN or TESTPYPI_TOKEN |
| `demurely_ref` | string |  | Optional Demurely keyring://service/account reference |
| `action` | `auth_status` \| `availability` \| `status` \| `stage` \| `stages` \| `stage_status` \| `approve` \| `publish` \| `verify` | yes | npm operation |
| `stage_id` | string |  | Defaults to saved stage for this version |
| `tag` | string |  | Release dist-tag. Omit to let npm apply latest, which it refuses for a prerelease or a version below the current latest |

## pypi_registry

**Python package releases** — mutating (preview → confirm_token)

auth_status checks token presence, availability and status query project records, validate runs strict Twine checks, trusted_publisher prepares GitHub settings, publish uploads missing files, verify compares SHA-256 digests. Use a profile for AWS CodeArtifact.

| Argument | Type | Required | Description |
|---|---|---|---|
| `profile` | string |  | Named profile in ~/.notarize/registries.json. Required for GitHub Packages or AWS CodeArtifact. Never pass credentials. |
| `path` | string | yes | Package source directory to check before any registry query (absolute, or ~/...) |
| `name` | string | yes | Package name |
| `version` | string |  | Exact version for status or stage recovery |
| `artifacts` | string[] |  | Absolute paths of reviewed artifacts for one release |
| `sha256` | string[] |  | Expected reviewed digests in artifact order. Pass these when resuming or auto-confirming. |
| `token_env` | string |  | Token environment variable name only. Defaults to NPM_TOKEN, PYPI_TOKEN or TESTPYPI_TOKEN |
| `demurely_ref` | string |  | Optional Demurely keyring://service/account reference |
| `action` | `auth_status` \| `availability` \| `status` \| `validate` \| `trusted_publisher` \| `publish` \| `verify` | yes | Python operation |
| `destination` | `pypi` \| `testpypi` |  | For public releases choose PyPI or TestPyPI. For CodeArtifact pass profile instead. |
| `account` | string |  | Locally verified PyPI token owner label |
| `uploader` | `uv` \| `twine` | yes | Local publishing client |
| `repository` | string |  | GitHub owner/repo |
| `workflow` | string |  | Workflow filename, default publish.yml |
| `environment` | string |  | GitHub environment, defaults to destination |

## package_ci

**Trusted publishing workflows** — mutating (preview → confirm_token)

For public registries only. Inspect or validate a GitHub workflow, generate a preview, write a new file without replacing existing conventions, or separately dispatch a matching remote workflow on a tag. Configure protected environment reviewers on GitHub.

| Argument | Type | Required | Description |
|---|---|---|---|
| `action` | `inspect` \| `validate` \| `generate` \| `write` \| `dispatch` | yes | Workflow operation |
| `path` | string | yes | Repository directory (absolute, or ~/...) |
| `workflow` | string | yes | Workflow filename |
| `targets` | object[] | yes | One target per package and destination |
| `repository` | string |  | Explicit GitHub owner/repo for dispatch |
| `tag` | string |  | Existing release tag for dispatch |

## doctor

**Check this Mac's signing/notarization readiness** — read-only

Start here. Checks macOS and Xcode / Command Line Tools versions against App Store minimums, required CLIs (codesign, notarytool, stapler, altool, productbuild…), keychain signing identities (expired, missing private keys, duplicates), Apple intermediate certificates, App Store Connect API key configuration and the notarytool keychain profile. Returns a checklist with exact fixes. Read-only.

| Argument | Type | Required | Description |
|---|---|---|---|
| `profile` | string |  | Credential profile to check (default profile / env vars if omitted). |

## apple_platform_context

**Apple project and toolchain context** — mutating (preview → confirm_token)

inspect reads the effective Xcode version, SDK list, MCP bridge presence, and selected project/scheme build settings per target. snapshot (confirm) inspects and saves this context in private MCP state for feature investigations. get reads a saved snapshot without running Xcode. Non-Mac inspection reports gaps. No Apple credentials needed. SDK/build settings do not prove runtime hardware support or compilation. Xcode may resolve project dependencies while evaluating build settings; select a trusted project.

| Argument | Type | Required | Description |
|---|---|---|---|
| `action` | `inspect` \| `snapshot` \| `get` | yes | Read current facts, save a context snapshot, or read saved facts. |
| `path` | string |  | Exact .xcodeproj or .xcworkspace path; use detect_project to locate it. |
| `scheme` | string |  | Required with path: explicit scheme for per-target build settings. |
| `configuration` | string | yes | Build configuration to inspect. |
| `destination` | string |  | Explicit xcodebuild destination, e.g. generic/platform=iOS or generic/platform=macOS. |
| `developer_dir` | string |  | Optional per-command DEVELOPER_DIR override; never changes global xcode-select. |
| `beta_policy` | `stable_only` \| `allow_beta` | yes | Whether this investigation may recommend beta APIs; does not install or change Xcode. |
| `snapshot_id` | string |  | get: ID returned by snapshot. |

## apple_docs

**Official Apple documentation with provenance** — mutating (preview → confirm_token)

fetch (confirm) retrieves an exact official Apple documentation or HIG URL and caches a bounded JSON/Markdown representation in private server state; revalidates cached responses with ETag/Last-Modified when available. read is offline and exposes retrieval timestamps, source content hash, structured availability when provided by DocC, and freshness. Paging returns the cached document without truncating the stored evidence. This is exact-page retrieval, not web search or a historical SDK documentation service; use apple_feature_context discover or the host's search to find URLs. New documentation does not prove compatibility with an older SDK. No Apple account needed.

| Argument | Type | Required | Description |
|---|---|---|---|
| `action` | `fetch` \| `read` | yes | Fetch/revalidate and cache an official page, or read its cached copy. |
| `url` | string | yes | HTTPS developer.apple.com/documentation/... or /design/human-interface-guidelines/... URL. Optional language=swift or changes selector retained. |
| `offset` | integer | yes | Character offset in the cached normalized content. |
| `content_hash` | string |  | read: exact cached revision hash from an investigation; omit for latest. |
| `max_chars` | integer | yes | Maximum content characters returned; metadata is always included. |
| `max_age_hours` | integer | yes | Freshness window for reporting; never silently refreshes an offline read. |

## apple_feature_context

**Apple feature discovery and implementation evidence** — mutating (preview → confirm_token)

discover searches a small dated feature-to-framework index, initially focused on iPhone 18 Pro buttons, variable aperture and Reference Image. It is not an exhaustive Apple documentation search or a device-support guarantee. record (confirm) saves an agent-reported feature plan, fallback, constraints and verification, binding it to a saved project fingerprint and exact cached Apple source revisions. get reads the investigation and flags changed/expired sources and context mismatches. Availability comparisons are version checks, never proof of compilation, hardware or runtime behavior. No Apple account needed.

| Argument | Type | Required | Description |
|---|---|---|---|
| `action` | `discover` \| `record` \| `get` | yes | Discover official entry points, save evidence, or revisit an investigation. |
| `query` | string |  | discover: feature keywords, framework, or exact feature ID; omit to list starter coverage. |
| `device` | string | yes | Intended device; first curated profile is iphone-18-pro. Other names remain unverified. |
| `investigation_id` | string |  | record/get: stable caller-chosen ID, e.g. my-app-camera-control. |
| `feature` | string |  | record: feature ID or description; new features need not be in the starter index. |
| `snapshot_id` | string |  | record: saved project snapshot ID. get: optional latest snapshot to compare after project/toolchain selection changes. |
| `project_fingerprint` | string |  | record: exact fingerprint from the inspected snapshot; rejects silently changed context. |
| `sources` | object[] |  | record: exact URL and content_hash pairs returned by apple_docs; binds the decision to the revisions actually read, not whatever is latest later. |
| `decision` | object |  | record: complete replacement investigation decision. Results are explicitly agent-reported; passed checks require concrete evidence. |
| `max_age_hours` | integer | yes | Refresh window used to flag cached evidence; never establishes SDK compatibility by itself. |

## detect_project

**Detect app/project type and current signing setup** — read-only

Identify what lives at a path: Xcode project/workspace, SwiftPM package, Electron (electron-builder/forge), Tauri, Flutter, React Native, Expo (managed/bare), or a prebuilt .app/.xcarchive/.ipa/.dmg/.pkg/.zip, plus any fastlane setup (Appfile app_identifier/team_id cross-checked against the project, Fastfile lanes). Reports platforms, bundle IDs, team IDs, current signing configuration, problems found, suggested distribution targets, build commands, and framework-specific config snippets / environment variables to enable signing + notarization (apply them with your editor). Read-only.

| Argument | Type | Required | Description |
|---|---|---|---|
| `path` | string | yes | Project directory or artifact path (absolute, or ~/...). |
| `depth` | integer |  | Directory scan depth (default 2). |

## distribution_checklist

**What is missing to ship this app to a target?** — read-only

The zero-context entry point. For a project/artifact path and a target (mac-developer-id, mac-app-store, testflight-mac, ios-app-store, testflight-ios, ios-ad-hoc, ios-development, mac-development, enterprise) it checks: developer tools / Xcode version, App Store Connect API key (and therefore membership), notarization credentials, required certificates in the keychain (and in the portal), Apple intermediates, sandbox / debug entitlements, bundle ID registration + capabilities, provisioning profiles (local and portal), the App Store Connect app record and build numbers, export compliance and category keys, plus the human-only steps. Each item has a status and the exact tool call or manual step that fixes it, in order. Read-only.

| Argument | Type | Required | Description |
|---|---|---|---|
| `target` | `mac-developer-id` \| `mac-app-store` \| `testflight-mac` \| `ios-app-store` \| `testflight-ios` \| `ios-ad-hoc` \| `ios-development` \| `mac-development` \| `enterprise` | yes |  |
| `path` | string |  | Project directory or built artifact. |
| `bundle_id` | string |  | Override the detected bundle identifier. |
| `profile` | string |  | Credential profile name from asc_auth configure (defaults to env vars / default profile). |

## signing_identities

**List keychain signing identities and certificates** — read-only

List code-signing identities (certificate + private key) in the keychain with type (Developer ID Application/Installer, Apple Distribution, Apple Development, Mac Installer Distribution…), team ID, SHA-1, expiry and validity; also lists developer certificates that are missing their private key and explains which certificate each distribution target needs. Read-only.

| Argument | Type | Required | Description |
|---|---|---|---|
| `keychain` | string |  | Specific keychain path (default: user search list). |
| `include_reference` | boolean |  | Include the certificate-type reference table (default true). |

## inspect_code_signature

**Inspect and verify a code signature** — read-only

Deep inspection of a signed .app/.framework/.appex/.dylib/binary/.dmg/.pkg/.ipa: signer and certificate chain, team ID, hardened runtime, secure timestamp, stapled ticket, entitlements, embedded provisioning profile, strict deep verification, and every nested component (unsigned, ad-hoc, missing runtime/timestamp, mismatched Team IDs). Pass a target to get readiness findings for that distribution path. Read-only.

| Argument | Type | Required | Description |
|---|---|---|---|
| `path` | string | yes | Path to the artifact. |
| `target` | `mac-developer-id` \| `mac-app-store` \| `testflight-mac` \| `ios-app-store` \| `testflight-ios` \| `ios-ad-hoc` \| `ios-development` \| `mac-development` \| `enterprise` |  | Distribution target to evaluate readiness for. |
| `deep` | boolean |  | Inspect nested code individually (default true). |

## inspect_binary

**Inspect Mach-O binaries (archs, SDK, linked libraries)** — read-only

For a Mach-O file or every Mach-O in a bundle: architectures (lipo), platform / minimum OS / SDK version (LC_BUILD_VERSION), linked libraries and @rpath entries (otool). Flags binaries built with an SDK older than 10.9 (notarization rejects them), simulator slices in device builds, and @rpath libraries that are not embedded. Read-only.

| Argument | Type | Required | Description |
|---|---|---|---|
| `path` | string | yes | Binary or bundle path. |
| `max_files` | integer |  | Max binaries to inspect in a bundle (default 40). |

## entitlements

**Read, validate, explain or generate entitlements** — mutating (preview → confirm_token)

action=read: entitlements of a signed app/binary, an .entitlements/.plist file, or a provisioning profile, annotated with what each key does. action=validate: check them against a provisioning profile (wildcards supported), a distribution target (sandbox required, get-task-allow forbidden…), Info.plist usage descriptions, risky hardened-runtime exceptions and helper inherit rules. action=explain: describe keys (or the whole catalog). action=generate: build an .entitlements plist from a preset (electron, electron-mas, electron-mas-inherit, tauri, sandbox-basic, developer-id-minimal) plus capability shorthands; writing to output_path requires confirmation.

| Argument | Type | Required | Description |
|---|---|---|---|
| `action` | `read` \| `validate` \| `explain` \| `generate` | yes |  |
| `path` | string |  | read/validate: app bundle, binary, .entitlements/.plist file, or profile. |
| `profile` | string |  | validate: provisioning profile to validate against (default: the bundle's embedded profile). |
| `target` | `mac-developer-id` \| `mac-app-store` \| `testflight-mac` \| `ios-app-store` \| `testflight-ios` \| `ios-ad-hoc` \| `ios-development` \| `mac-development` \| `enterprise` |  | validate/generate: distribution target. |
| `keys` | string[] |  | explain: entitlement keys to describe (omit for the full catalog). |
| `preset` | string |  | generate: one of developer-id-minimal, electron, electron-mas, electron-mas-inherit, tauri, sandbox-basic |
| `capabilities` | string[] |  | generate: shorthands — sandbox, network-client, network-server, files-user-selected-read, files-user-selected-write, downloads, camera, microphone, usb, bluetooth, location, contacts, calendars, photos, apple-events, print, jit, unsigned-executable-memory, disable-library-validation, dyld-env |
| `extra` | object |  | generate: additional raw key/value pairs. |
| `output_path` | string |  | generate: write the plist here (requires confirmation). |

## provisioning_profiles

**List, inspect, install or embed provisioning profiles** — mutating (preview → confirm_token)

action=list_installed: profiles installed for Xcode (both ~/Library/Developer/Xcode/UserData/Provisioning Profiles and the legacy MobileDevice folder) with expiry and type, optionally filtered by bundle_id. action=inspect: decode a .mobileprovision/.provisionprofile (app ID, team, type, devices, entitlements, embedded certificates and whether their private keys are in this keychain). action=install (confirm): copy a profile into Xcode's folders. action=embed (confirm): copy a profile into an app bundle (Contents/embedded.provisionprofile or embedded.mobileprovision) — re-sign afterwards.

| Argument | Type | Required | Description |
|---|---|---|---|
| `action` | `list_installed` \| `inspect` \| `install` \| `embed` | yes |  |
| `path` | string |  | inspect/install/embed: the profile file. |
| `bundle_id` | string |  | list_installed: filter by bundle ID (wildcard profiles also match). |
| `app_path` | string |  | embed: the .app bundle to embed into. |

## gatekeeper

**Test Gatekeeper acceptance like an end user** — mutating (preview → confirm_token)

action=assess: spctl assessment with the right type for .app (execute), .pkg (install) and .dmg (open, primary signature), explaining rejections (unnotarized, no usable signature, wrong certificate…). action=syspolicy_check: Apple's macOS 14+ pre-distribution checker (`syspolicy_check distribution|notary-submission`). action=simulate_download: copy the artifact to a temp folder, add the com.apple.quarantine attribute exactly like a Safari download (mounting DMGs / extracting zips), then assess it, check the stapled ticket and run syspolicy_check — the closest thing to a user's first launch. launch=true (confirm) also opens the app and collects Gatekeeper/AMFI log lines.

| Argument | Type | Required | Description |
|---|---|---|---|
| `action` | `assess` \| `syspolicy_check` \| `simulate_download` | yes |  |
| `path` | string | yes | .app, .dmg, .pkg or .zip |
| `mode` | `distribution` \| `notary-submission` |  | syspolicy_check mode (default distribution). |
| `launch` | boolean |  | simulate_download: also launch the quarantined copy (requires confirmation). |

## quarantine

**Read / set / clear the com.apple.quarantine attribute** — mutating (preview → confirm_token)

action=get: show the quarantine attribute (flags, time, downloading agent) — present on downloaded files and what triggers Gatekeeper. action=set (confirm): add it to test first-launch behaviour. action=clear (confirm): remove it (recursive) — this only bypasses Gatekeeper on THIS Mac and is not a distribution fix. action=clear_all_xattrs (confirm): `xattr -cr`, the fix for codesign's 'resource fork, Finder information, or similar detritus not allowed'.

| Argument | Type | Required | Description |
|---|---|---|---|
| `action` | `get` \| `set` \| `clear` \| `clear_all_xattrs` | yes |  |
| `path` | string | yes |  |
| `recursive` | boolean |  | set/clear: apply to bundle contents too (default true for directories). |

## system_logs

**Query macOS unified logs for signing / sandbox / privacy problems** — read-only

Runs `log show` with a preset predicate: gatekeeper (syspolicyd, XProtect), amfi (code signature & entitlement enforcement), sandbox (deny lines → parsed into violations with the entitlement that would allow each), tcc (privacy permission decisions), launch (dyld/launchd), or a custom predicate. Optionally narrow to a process / app name. Reproduce the problem first, then call this with a short window (e.g. last=5m). Read-only.

| Argument | Type | Required | Description |
|---|---|---|---|
| `preset` | `gatekeeper` \| `amfi` \| `sandbox` \| `tcc` \| `launch` \| `custom` | yes |  |
| `predicate` | string |  | custom: NSPredicate for `log show --predicate`. |
| `process` | string |  | Only lines mentioning this process / app name. |
| `last` | string |  | Time window like 5m, 1h (default 10m). |
| `max_lines` | integer |  | Lines to return (default 200). |

## crash_reports

**Find and explain recent crash reports** — read-only

Lists recent .ips/.crash reports from ~/Library/Logs/DiagnosticReports (and /Library/Logs/DiagnosticReports) for a process or bundle ID and explains signing-related terminations: CODESIGNING kills (invalid signature, missing provisioning profile for restricted entitlements), dyld 'Library not loaded' and library-validation Team ID mismatches. Read-only.

| Argument | Type | Required | Description |
|---|---|---|---|
| `process` | string |  | Process / app name or bundle ID to match (omit for all). |
| `limit` | integer |  | Max reports (default 10). |

## privacy

**Audit privacy permissions (TCC) / reset prompts** — mutating (preview → confirm_token)

action=audit: for an .app, cross-checks linked frameworks (camera, microphone, location, contacts, photos, Bluetooth…) against Info.plist NS*UsageDescription strings and macOS hardened-runtime/sandbox entitlements, and scans for privacy-manifest required-reason APIs (UserDefaults, file timestamps, boot time, disk space) vs PrivacyInfo.xcprivacy — the causes of silent permission failures, crashes on first access, and ITMS-90683 / ITMS-91053 rejections. action=tcc_reset (confirm): `tccutil reset <Service> <bundle-id>` so the permission prompt appears again for testing.

| Argument | Type | Required | Description |
|---|---|---|---|
| `action` | `audit` \| `tcc_reset` | yes |  |
| `path` | string |  | audit: the .app bundle. |
| `service` | `All` \| `Accessibility` \| `AddressBook` \| `AppleEvents` \| `BluetoothAlways` \| `Calendar` \| `Camera` \| `ListenEvent` \| `MediaLibrary` \| `Microphone` \| `Motion` \| `Photos` \| `PostEvent` \| `Reminders` \| `ScreenCapture` \| `SpeechRecognition` \| `SystemPolicyAllFiles` \| `SystemPolicyDesktopFolder` \| `SystemPolicyDocumentsFolder` \| `SystemPolicyDownloadsFolder` \| `SystemPolicyNetworkVolumes` \| `SystemPolicyRemovableVolumes` \| `Willow` |  | tcc_reset: TCC service (All resets everything for the bundle). |
| `bundle_id` | string |  | tcc_reset: bundle ID (omit to reset the service for ALL apps). |

## devices

**List this Mac's UDID, connected devices and simulators** — read-only

Collects device identifiers needed for development / Ad Hoc provisioning: this Mac's provisioning UDID (system_profiler), known iPhones/iPads/Apple TVs/Vision Pros (`xcrun devicectl list devices`), and available simulators (`xcrun simctl`). Each phone includes device_id (CoreDevice UUID) for app_debugging, connectionState, and provisioning udid for asc_devices action=register. A paired device may be unavailable. Read-only.

| Argument | Type | Required | Description |
|---|---|---|---|
| `include_simulators` | boolean |  | Include simulators (default false). |

## app_debugging

**Collect target-aware app debugging evidence** — mutating (preview → confirm_token)

setup: inspect optional normal-user live device logging; install=true previews libimobiledevice installation through existing Homebrew. probe: check explicit macOS, iPhone/iPad or simulator capabilities without Apple credentials. start: preview bounded app-scoped logs/reports and persist a session. status: inspect readiness, artifacts and gaps. mark: preview a reproduction timestamp. cancel: preview stopping capture, retaining evidence. resume: preview a new segment after reprobe. import: preview local text evidence with provenance. relaunch: separately preview app launch/relaunch. Physical devices prefer installed libimobiledevice live logs; backend=apple uses stored-log snapshots requiring reproduction first and potentially administrator authorization. Console text import is a fallback. No resets, device registration, or automatic Developer Mode changes. Empty evidence is not proof of a healthy app.

| Argument | Type | Required | Description |
|---|---|---|---|
| `action` | `setup` \| `probe` \| `start` \| `status` \| `mark` \| `cancel` \| `resume` \| `import` \| `relaunch` | yes |  |
| `install` | boolean |  | setup only: preview installation of optional libimobiledevice using existing Homebrew. Default false; never installs silently. |
| `backend` | `auto` \| `apple` \| `libimobiledevice` |  | Physical-device logs: auto prefers a supported installed live backend, otherwise Apple snapshots. No automatic installation. Default auto. |
| `log_scope` | `app-related` \| `process` |  | Live device logs: app-related matches messages mentioning the bundle ID, including system lifecycle records; process captures the known app process only. Default app-related. |
| `target` | object |  | Explicit app/runtime target. Required for probe, start, relaunch and an import without session_id. Never infer an iPhone target from host logs. |
| `session_id` | string |  | Durable debugging session returned by start/import. |
| `collection` | `logs` \| `reports` \| `both` |  | start/resume: collection type, default both; unsupported components are disclosed. |
| `seconds` | integer |  | Capture duration limit, default 120 seconds. |
| `max_bytes` | integer |  | Evidence byte limit, default 10 MiB. |
| `lookback_seconds` | integer |  | Physical-device log snapshots: collect stored logs from this recent window, default 120 seconds. Reproduce before starting; execution duration is bounded separately by seconds. |
| `use_sudo` | boolean |  | Physical-device log snapshots only: opt in to sudo -n using administrator authorization already available to this MCP process. No password is accepted by MCP. Default false. |
| `max_lines` | integer |  | Log line limit, default 20000. |
| `installation_channel` | `TestFlight` \| `App Store` \| `development` \| `other` \| `unknown` |  | Installation channel when established; default unknown. |
| `version` | string |  | User-reported installed app version, never inferred from current source. |
| `build` | string |  | User-reported installed build number. |
| `label` | string |  | mark: description of the tap/failure. |
| `timestamp` | string |  | mark: reported event time; default time the marker is recorded. |
| `path` | string |  | import: absolute local UTF-8 .log/.txt/.ips/.crash file, at most 50 MiB. |
| `origin` | string |  | import: how and where evidence was obtained, including device/simulator identity. Stored as user-reported provenance. |

## jobs

**Status of long-running background jobs** — mutating (preview → confirm_token)

Long operations (xcodebuild archive/export, notarization waits, uploads, build processing) continue in the background when they exceed max_wait_seconds. action=list / status (optionally wait up to wait_seconds) / tail (recent output) / cancel (confirm).

| Argument | Type | Required | Description |
|---|---|---|---|
| `action` | `list` \| `status` \| `tail` \| `cancel` | yes |  |
| `job_id` | string |  |  |
| `wait_seconds` | integer |  | status: wait up to this long for completion. |
| `lines` | integer |  | tail: number of lines (default 80). |

## keychain

**Create CSRs and manage signing identities in the keychain** — mutating (preview → confirm_token)

action=create_csr (confirm): generate an RSA-2048 private key (stored 0600 in ~/.config/notarize-mcp/keys) and a Certificate Signing Request to upload to Apple (asc_certificates create, or the developer portal for Developer ID). action=import_certificate (confirm): pair a downloaded .cer with that private key and import the identity into the login keychain, pre-authorizing codesign/productsign. action=import_p12 (confirm): import an existing .p12 (password via password_env). action=install_intermediates (confirm): download and import Apple's WWDR G3 and Developer ID G2 intermediate certificates (fixes 'unable to build chain' / errSecInternalComponent). action=export_p12 (confirm): export a key generated here + its certificate as a .p12 (+ base64) for CI secrets.

| Argument | Type | Required | Description |
|---|---|---|---|
| `action` | `create_csr` \| `import_certificate` \| `import_p12` \| `install_intermediates` \| `export_p12` | yes |  |
| `key_name` | string |  | Name for the generated key/CSR (create_csr/import_certificate/export_p12). |
| `common_name` | string |  | create_csr: your name or company (Apple replaces it with your team name). |
| `email` | string |  | create_csr: your Apple Developer account email. |
| `country` | string |  | create_csr: 2-letter country code (default US). |
| `certificate_path` | string |  | import_certificate/export_p12: .cer (DER) or .pem certificate from Apple. |
| `p12_path` | string |  | import_p12: the .p12 file. |
| `password_env` | string |  | Name of an environment variable (in the MCP server's env) holding the .p12 password — keeps secrets out of the conversation. |
| `keychain` | string |  | Target keychain (default login keychain). |
| `output_path` | string |  | export_p12: where to write the .p12. |

## sign

**Code sign an app, bundle, binary or DMG (inside-out)** — mutating (preview → confirm_token)

Signs nested code deepest-first (frameworks, dylibs, helpers, XPC services, app extensions, extra Mach-Os, Node .node modules) and then the outer bundle — never relying on --deep. Defaults for distribution: hardened runtime (--options runtime) and secure timestamp. identity can be a keychain name, SHA-1, '-' (ad-hoc, local testing only) or 'auto' with a target (picks the newest valid Developer ID Application / Apple Distribution / Apple Development identity). Supports per-component entitlements (e.g. Electron helpers), preserving nested entitlements, clearing extended attributes first, and embedding a provisioning profile. Preview → confirm.

| Argument | Type | Required | Description |
|---|---|---|---|
| `path` | string | yes | .app / .framework / .appex / .xpc / Mach-O binary / .dmg |
| `identity` | string |  | Identity name, SHA-1, '-' for ad-hoc, or 'auto' (needs target). |
| `target` | `mac-developer-id` \| `mac-app-store` \| `testflight-mac` \| `ios-app-store` \| `testflight-ios` \| `ios-ad-hoc` \| `ios-development` \| `mac-development` \| `enterprise` |  | Distribution target (drives identity choice and readiness checks). |
| `team_id` | string |  | Restrict 'auto' identity selection to this team. |
| `entitlements` | string |  | Entitlements plist for the outer bundle/binary. |
| `nested_entitlements` | object |  | Map of nested relative path → entitlements plist. |
| `default_nested_entitlements` | string |  | Entitlements for nested executables/helper apps without an explicit entry (e.g. Electron's entitlementsInherit). |
| `preserve_nested_entitlements` | boolean |  | Keep existing entitlements on nested items without an explicit file (default true). |
| `hardened_runtime` | boolean |  | Default true (required for notarization). |
| `timestamp` | boolean |  | Default true unless ad-hoc. |
| `sign_nested` | boolean |  | Sign nested code inside-out first (default true). |
| `clear_xattrs` | boolean |  | Run xattr -cr before signing (default true). |
| `embed_profile` | string |  | Provisioning profile to embed before signing. |
| `keychain` | string |  | Keychain containing the identity. |
| `max_wait_seconds` | integer |  | Foreground wait before continuing as a background job (default 90). |

## resign

**Re-sign a prebuilt .app or .ipa for a new identity/profile** — mutating (preview → confirm_token)

Re-signs a prebuilt artifact you have rights to distribute (no source needed): copies it to output_path, optionally replaces the embedded provisioning profile, derives entitlements from the profile (keeping existing capability entitlements, swapping application/team identifiers, dropping get-task-allow for distribution), signs inside-out, and repackages .ipa files. App extensions inside an IPA need their own profiles via extension_profiles. Preview → confirm.

| Argument | Type | Required | Description |
|---|---|---|---|
| `path` | string | yes | .app or .ipa to re-sign (left untouched; a copy is written). |
| `output_path` | string |  | Where to write the re-signed artifact (default <name>-resigned.<ext> next to the input). |
| `identity` | string |  | Identity name / SHA-1 / 'auto' (with target). |
| `target` | `mac-developer-id` \| `mac-app-store` \| `testflight-mac` \| `ios-app-store` \| `testflight-ios` \| `ios-ad-hoc` \| `ios-development` \| `mac-development` \| `enterprise` |  |  |
| `profile` | string |  | New provisioning profile for the main app. |
| `extension_profiles` | object |  | Bundle-relative path of each .appex → profile. |
| `entitlements` | string |  | Explicit entitlements for the main app (otherwise derived). |
| `max_wait_seconds` | integer |  | Foreground wait before continuing as a background job (default 90). |

## package

**Package an app as .zip, .dmg or .pkg (optionally signed)** — mutating (preview → confirm_token)

action=zip: `ditto -c -k --sequesterRsrc --keepParent` (the zip format notarization accepts; plain `zip` breaks framework symlinks). action=dmg: compressed UDZO disk image with an /Applications shortcut, optionally codesigned with Developer ID (recommended before notarizing). With background / window_size / icon_size / icon_positions it builds a styled DMG with `dmgbuild` (pipx install dmgbuild), which writes the window layout directly instead of scripting Finder, so it needs no Automation permission and works headless/on CI. action=pkg: productbuild installer that installs into /Applications, signed with Developer ID Installer (direct distribution) or Mac Installer Distribution (Mac App Store upload, target=mac-app-store). action=sign_pkg: productsign an existing pkg. Writing a new file runs directly; overwriting or signing needs confirmation.

| Argument | Type | Required | Description |
|---|---|---|---|
| `action` | `zip` \| `dmg` \| `pkg` \| `sign_pkg` | yes |  |
| `path` | string | yes | The .app (or .pkg for sign_pkg). |
| `output_path` | string |  | Output file (default next to the input). |
| `target` | `mac-developer-id` \| `mac-app-store` \| `testflight-mac` \| `ios-app-store` \| `testflight-ios` \| `ios-ad-hoc` \| `ios-development` \| `mac-development` \| `enterprise` |  | pkg: mac-developer-id (default) or mac-app-store. |
| `identity` | string |  | dmg: Developer ID Application identity to sign the DMG ('auto' or omit to skip). pkg/sign_pkg: installer identity name, 'auto' (default) or 'none'. |
| `volume_name` | string |  | dmg: volume name (default app name). |
| `background` | string |  | dmg (styled): background image (.png; a name@2x.png next to it is used on Retina). |
| `window_size` | object |  | dmg (styled): Finder window size in points; match the background image (default 640x400). |
| `icon_size` | integer |  | dmg (styled): icon size (default 128). |
| `icon_positions` | object |  | dmg (styled): icon centres in window points, keyed by "<App>.app" and "Applications", e.g. {"MyApp.app":[160,180],"Applications":[480,180]}. Default: side by side. |
| `install_location` | string |  | pkg: default /Applications. |

## notary

**Apple notary service (notarytool)** — mutating (preview → confirm_token)

action=store_credentials (confirm): save notarytool credentials in the keychain (App Store Connect API key — preferred — or Apple ID + app-specific password from password_env) and remember the profile name. action=submit (confirm): upload a .app (zipped automatically with ditto), .zip, .dmg or .pkg after a signature preflight (refuses obvious rejects unless force=true), then wait for the result (continues as a background job after max_wait_seconds); on Invalid it fetches and explains the developer log. action=status / wait / log / history: inspect submissions; log groups issues and maps each to a fix.

| Argument | Type | Required | Description |
|---|---|---|---|
| `action` | `store_credentials` \| `submit` \| `status` \| `wait` \| `log` \| `history` | yes |  |
| `path` | string |  | submit: artifact to notarize. |
| `submission_id` | string |  | status/wait/log: submission UUID. |
| `keychain_profile` | string |  | notarytool keychain profile name (default from config / NOTARY_KEYCHAIN_PROFILE). |
| `profile` | string |  | Credential profile name from asc_auth configure (defaults to env vars / default profile). |
| `profile_name` | string |  | store_credentials: name to store under (default notarize-mcp). |
| `apple_id` | string |  | store_credentials (Apple ID method): Apple ID email. |
| `team_id` | string |  | store_credentials (Apple ID method): Team ID. |
| `password_env` | string |  | store_credentials (Apple ID method): env var holding an app-specific password. |
| `force` | boolean |  | submit: skip the preflight refusal. |
| `wait_minutes` | integer |  | submit/wait: how long to keep waiting overall (default 60). |
| `max_wait_seconds` | integer |  | Foreground wait before returning a job id + Monitor command (default 90). Notarization usually takes 2–15 min, sometimes much longer. |

## staple

**Staple / validate notarization tickets** — mutating (preview → confirm_token)

action=staple (confirm): attach the notarization ticket to a notarized .app, .dmg or .pkg (`xcrun stapler staple`) so Gatekeeper can verify it offline. Zips cannot be stapled — staple the .app and re-zip. action=validate: check whether a ticket is stapled. Errors such as 'Error 65 / Record not found' are explained (not notarized, modified after submission, or ticket still propagating).

| Argument | Type | Required | Description |
|---|---|---|---|
| `action` | `staple` \| `validate` | yes |  |
| `path` | string | yes |  |

## notarize_and_staple

**One-shot: preflight → notarize → staple → Gatekeeper check** — mutating (preview → confirm_token)

End-to-end Developer ID pipeline for an already-signed .app, .dmg or .pkg (or .zip, which is notarized but not stapled): verify the signature is notarizable, zip if needed, submit with notarytool, wait (continuing as a background job if slow), explain the log on rejection, staple the ticket, validate it, run a Gatekeeper assessment, and optionally produce a distribution zip of the stapled app. One preview covers the whole pipeline.

| Argument | Type | Required | Description |
|---|---|---|---|
| `path` | string | yes | Signed .app, .dmg, .pkg or .zip |
| `keychain_profile` | string |  |  |
| `profile` | string |  | Credential profile name from asc_auth configure (defaults to env vars / default profile). |
| `distribution_zip` | string |  | For a .app: also create this zip from the stapled app. |
| `force` | boolean |  | Submit even if the preflight finds problems. |
| `wait_minutes` | integer |  | Overall wait for Apple (default 60). |
| `max_wait_seconds` | integer |  | Foreground wait before returning a job id + Monitor command (default 90). Notarization usually takes 2–15 min, sometimes much longer. |

## asc_auth

**App Store Connect API key setup and validation** — mutating (preview → confirm_token)

action=status: show which API key is configured (env vars or saved profile) without network calls, plus .p8 files found in ~/.appstoreconnect/private_keys. action=test: make an authenticated call and report success, rate limit, and role/agreement problems. action=configure (confirm): validate a key (key_id, issuer_id, private_key_path) and save it as a named profile in ~/.config/notarize-mcp/config.json (0600; only the .p8 PATH is stored). One Team API key (Admin or App Manager role) powers portal automation, notarization and uploads. Creating the key itself is manual: App Store Connect → Users and Access → Integrations → App Store Connect API → Team Keys → Generate (the .p8 downloads only once).

| Argument | Type | Required | Description |
|---|---|---|---|
| `action` | `status` \| `test` \| `configure` | yes |  |
| `profile` | string |  | Credential profile name from asc_auth configure (defaults to env vars / default profile). |
| `profile_name` | string |  | configure: profile name to save (default 'default'). |
| `key_id` | string |  | configure: Key ID (10 characters). |
| `issuer_id` | string |  | configure: Issuer ID (UUID shown above the keys table). Omit for an individual key. |
| `private_key_path` | string |  | configure: path to AuthKey_<KEYID>.p8. |
| `team_id` | string |  | configure: your 10-character Team ID (developer.apple.com → Membership). |
| `make_default` | boolean |  | configure: make this the default profile (default true). |

## asc_bundle_ids

**Register bundle IDs (App IDs) and manage capabilities** — mutating (preview → confirm_token)

App IDs identify your app to Apple's services. action=list (filter by identifier/platform) / get / capabilities (enabled capabilities). action=create (confirm): register an explicit bundle ID (IOS, MAC_OS or UNIVERSAL). action=enable_capability / disable_capability (confirm): e.g. PUSH_NOTIFICATIONS, ICLOUD, APP_GROUPS, ASSOCIATED_DOMAINS, APPLE_ID_AUTH (Sign in with Apple), IN_APP_PURCHASE, NETWORK_EXTENSIONS — provisioning profiles must be regenerated afterwards. action=delete (confirm, destructive).

| Argument | Type | Required | Description |
|---|---|---|---|
| `action` | `list` \| `get` \| `create` \| `delete` \| `capabilities` \| `enable_capability` \| `disable_capability` | yes |  |
| `bundle_id` | string |  | Bundle identifier (com.example.app) or ASC resource id. |
| `name` | string |  | create: display name (letters, numbers, spaces). |
| `platform` | `IOS` \| `MAC_OS` \| `UNIVERSAL` |  | create/list: IOS, MAC_OS or UNIVERSAL. |
| `capability_type` | string |  | enable/disable_capability: capabilityType, e.g. PUSH_NOTIFICATIONS. |
| `capability_id` | string |  | disable_capability: bundleIdCapability id (from capabilities). |
| `settings` | object[] |  | enable_capability: capability settings array (e.g. iCloud version). |
| `profile` | string |  | Credential profile name from asc_auth configure (defaults to env vars / default profile). |

## asc_certificates

**Signing certificates in the Apple Developer portal** — mutating (preview → confirm_token)

action=list (filter by certificate_type) / get. action=create (confirm): submit a CSR (from keychain create_csr: pass key_name, or csr_path) for certificate_type DISTRIBUTION (Apple Distribution), DEVELOPMENT (Apple Development), MAC_INSTALLER_DISTRIBUTION, DEVELOPER_ID_APPLICATION_G2… and, if key_name is given, install the issued certificate + private key into the login keychain. Developer ID types usually require the Account Holder via the web portal — on refusal you get exact manual steps. action=download_install (confirm): fetch an existing certificate and pair it with a local key. action=revoke (confirm, destructive).

| Argument | Type | Required | Description |
|---|---|---|---|
| `action` | `list` \| `get` \| `create` \| `download_install` \| `revoke` | yes |  |
| `certificate_type` | `DEVELOPMENT` \| `DISTRIBUTION` \| `DEVELOPER_ID_APPLICATION` \| `DEVELOPER_ID_APPLICATION_G2` \| `DEVELOPER_ID_KEXT` \| `DEVELOPER_ID_KEXT_G2` \| `MAC_INSTALLER_DISTRIBUTION` \| `MAC_APP_DISTRIBUTION` \| `MAC_APP_DEVELOPMENT` \| `IOS_DEVELOPMENT` \| `IOS_DISTRIBUTION` \| `PASS_TYPE_ID` \| `PASS_TYPE_ID_WITH_NFC` |  |  |
| `certificate_id` | string |  |  |
| `key_name` | string |  | Key created by keychain create_csr (its .csr is used for create; its .key is paired on install). |
| `csr_path` | string |  | create: explicit CSR path. |
| `install` | boolean |  | create: install into the keychain afterwards (default true when key_name is given). |
| `profile` | string |  | Credential profile name from asc_auth configure (defaults to env vars / default profile). |

## asc_devices

**Registered test devices** — mutating (preview → confirm_token)

Devices (UDIDs) are needed for development and Ad Hoc profiles (limit: 100 per device family per membership year — disabling does not free a slot until renewal). action=list (filter platform/status). action=register (confirm): add a device (get UDIDs from the devices tool). action=disable (confirm).

| Argument | Type | Required | Description |
|---|---|---|---|
| `action` | `list` \| `register` \| `disable` | yes |  |
| `name` | string |  |  |
| `udid` | string |  |  |
| `platform` | `IOS` \| `MAC_OS` |  |  |
| `device_id` | string |  | disable: ASC device resource id. |
| `profile` | string |  | Credential profile name from asc_auth configure (defaults to env vars / default profile). |

## asc_profiles

**Provisioning profiles in the Apple Developer portal** — mutating (preview → confirm_token)

action=list (filter profile_type, bundle_id) / get. action=create (confirm): profile_type (IOS_APP_STORE, IOS_APP_ADHOC, IOS_APP_DEVELOPMENT, MAC_APP_STORE, MAC_APP_DIRECT = Developer ID, MAC_APP_DEVELOPMENT, …) for a bundle ID; certificates default to all valid certificates of the matching type and devices to all enabled devices of the platform (for development/ad hoc). Installs it for Xcode by default. action=download_install (confirm). action=regenerate (confirm): delete + recreate with the same name/type/bundle ID and current certificates/devices — needed after adding devices or capabilities. action=delete (confirm).

| Argument | Type | Required | Description |
|---|---|---|---|
| `action` | `list` \| `get` \| `create` \| `download_install` \| `regenerate` \| `delete` | yes |  |
| `profile_id` | string |  |  |
| `profile_type` | `IOS_APP_DEVELOPMENT` \| `IOS_APP_STORE` \| `IOS_APP_ADHOC` \| `IOS_APP_INHOUSE` \| `MAC_APP_DEVELOPMENT` \| `MAC_APP_STORE` \| `MAC_APP_DIRECT` \| `TVOS_APP_DEVELOPMENT` \| `TVOS_APP_STORE` \| `TVOS_APP_ADHOC` \| `TVOS_APP_INHOUSE` \| `MAC_CATALYST_APP_DEVELOPMENT` \| `MAC_CATALYST_APP_STORE` \| `MAC_CATALYST_APP_DIRECT` |  |  |
| `bundle_id` | string |  | Bundle identifier or ASC bundleId resource id. |
| `name` | string |  | create: profile name (default '<bundle id> <type>'). |
| `certificate_ids` | string[] |  | create: certificate ids (default: all valid of the right type). |
| `device_ids` | string[] |  | create: device ids (default: all enabled for the platform, dev/ad hoc only). |
| `install` | boolean |  | create/regenerate: install for Xcode (default true on macOS). |
| `profile` | string |  | Credential profile name from asc_auth configure (defaults to env vars / default profile). |

## asc_apps

**App Store Connect app records** — read-only

action=list / get / find_by_bundle_id: app records (name, bundle ID, SKU, primary locale, Apple ID). App records CANNOT be created through the API — action=create_instructions returns the exact web steps and values to enter (bundle ID must already be registered with asc_bundle_ids).

| Argument | Type | Required | Description |
|---|---|---|---|
| `action` | `list` \| `get` \| `find_by_bundle_id` \| `create_instructions` | yes |  |
| `app_id` | string |  |  |
| `bundle_id` | string |  |  |
| `name` | string |  | create_instructions: intended app name (must be unique on the App Store). |
| `platform` | `iOS` \| `macOS` \| `tvOS` \| `visionOS` |  |  |
| `profile` | string |  | Credential profile name from asc_auth configure (defaults to env vars / default profile). |

## asc_builds

**Uploaded builds and processing status** — mutating (preview → confirm_token)

action=list: recent builds for an app (version, build number, processing state, expiry). action=get. action=wait_processing: after an upload, poll until the build reaches VALID or FAILED/INVALID; before the build becomes visible, inspect its buildUploads record for upload progress and validation errors. Normally takes 5–30 min; continues as a background job with a Monitor command. action=set_encryption_compliance (confirm): answer the export-compliance question (usesNonExemptEncryption) so the build becomes testable — or add ITSAppUsesNonExemptEncryption to Info.plist to skip this forever. action=expire (confirm).

| Argument | Type | Required | Description |
|---|---|---|---|
| `action` | `list` \| `get` \| `wait_processing` \| `set_encryption_compliance` \| `expire` | yes |  |
| `app` | string |  | App id or bundle ID. |
| `build_id` | string |  |  |
| `build_number` | string |  | CFBundleVersion (wait_processing / list filter). |
| `version` | string |  | CFBundleShortVersionString (list / wait_processing filter). |
| `uses_non_exempt_encryption` | boolean |  | set_encryption_compliance: true only if you use non-exempt encryption (HTTPS/standard OS crypto is exempt). |
| `limit` | integer |  |  |
| `wait_minutes` | integer |  | wait_processing: overall wait (default 60). |
| `max_wait_seconds` | integer |  | wait_processing: foreground wait before handing off to a background job (default 90). |
| `profile` | string |  | Credential profile name from asc_auth configure (defaults to env vars / default profile). |

## asc_api

**Raw App Store Connect API request (escape hatch)** — mutating (preview → confirm_token)

Call any App Store Connect API endpoint not covered by other tools (pricing, screenshots, in-app purchases, Xcode Cloud, analytics, users…). path is relative to https://api.appstoreconnect.apple.com (e.g. /v1/apps/123/appInfos, /v2/inAppPurchases). GET runs directly (follows pagination when paginate=true); POST/PATCH/DELETE require confirmation. See https://developer.apple.com/documentation/appstoreconnectapi for payload shapes.

| Argument | Type | Required | Description |
|---|---|---|---|
| `method` | `GET` \| `POST` \| `PATCH` \| `DELETE` | yes |  |
| `path` | string | yes | e.g. /v1/apps or /v1/apps/{id}/appStoreVersions |
| `query` | object |  | Query params, e.g. {"filter[platform]": "IOS", "include": "build"} |
| `body` | object |  | JSON:API body for POST/PATCH/DELETE. |
| `paginate` | boolean |  | GET: follow links.next (up to max_items). |
| `max_items` | integer |  |  |
| `profile` | string |  | Credential profile name from asc_auth configure (defaults to env vars / default profile). |

## xcode

**Xcode: schemes, signing settings, archive, export / upload** — mutating (preview → confirm_token)

action=schemes: list schemes/targets/configurations. action=signing_settings: signing-related build settings per target (team, style, identity, profile, hardened runtime, entitlements, versions) with problems flagged. action=archive (confirm): `xcodebuild archive` for generic/platform=macOS|iOS with automatic signing + -allowProvisioningUpdates using the App Store Connect API key (Xcode then creates/fetches certificates and profiles itself — the easiest path), optional team/settings overrides; signing_style=manual checks that each app target already sets CODE_SIGN_IDENTITY / PROVISIONING_PROFILE_SPECIFIER in the project (they are never passed on the command line, which would also hit Pods targets); runs as a background job with a Monitor command if slow. action=export (confirm): writes ExportOptions.plist for the target (developer-id, app-store-connect, release-testing, debugging, enterprise) and runs -exportArchive; destination=upload sends it straight to App Store Connect.

| Argument | Type | Required | Description |
|---|---|---|---|
| `action` | `schemes` \| `signing_settings` \| `archive` \| `export` | yes |  |
| `path` | string |  | .xcworkspace / .xcodeproj or the folder containing it (schemes/signing_settings/archive). |
| `scheme` | string |  |  |
| `configuration` | string |  | Default Release. |
| `target` | `mac-developer-id` \| `mac-app-store` \| `testflight-mac` \| `ios-app-store` \| `testflight-ios` \| `ios-ad-hoc` \| `ios-development` \| `mac-development` \| `enterprise` |  | Distribution target (platform + export method). |
| `team_id` | string |  |  |
| `archive_path` | string |  | archive output / export input (.xcarchive). |
| `export_path` | string |  | export: output folder. |
| `destination` | `export` \| `upload` |  | export: 'upload' sends the build to App Store Connect. |
| `signing_style` | `automatic` \| `manual` |  | Default automatic. |
| `provisioning_profiles` | object |  | manual: bundle ID → profile name or UUID. |
| `signing_certificate` | string |  | manual: e.g. 'Apple Distribution' or 'Developer ID Application'. |
| `build_settings` | object |  | Extra KEY=VALUE overrides (e.g. CURRENT_PROJECT_VERSION). |
| `allow_provisioning_updates` | boolean |  | Let Xcode create/download certificates and profiles (default true). |
| `profile` | string |  | Credential profile name from asc_auth configure (defaults to env vars / default profile). |
| `max_wait_seconds` | integer |  | Foreground wait before handing off to a background job (default 90). |

## upload_build

**Upload an .ipa / .pkg to App Store Connect** — mutating (preview → confirm_token)

Uploads a distribution-signed .ipa (iOS/tvOS/visionOS) or Mac App Store .pkg to App Store Connect with `xcrun altool` using your API key (flags detected from the installed Xcode; the .p8 is placed in ~/.appstoreconnect/private_keys if altool needs it there). Reads the bundle ID / version / build from IPAs, looks up the app record, and continues as a background job with a Monitor command for large uploads. Afterwards use asc_builds wait_processing. For Xcode projects, `xcode action=export destination=upload` is an alternative.

| Argument | Type | Required | Description |
|---|---|---|---|
| `path` | string | yes | .ipa or .pkg |
| `platform` | `ios` \| `macos` \| `appletvos` \| `visionos` |  | Default: ios for .ipa, macos for .pkg. |
| `app_id` | string |  | Numeric App Store Connect app id (looked up from the bundle ID when possible). |
| `bundle_id` | string |  |  |
| `version` | string |  | CFBundleShortVersionString (for .pkg). |
| `build_number` | string |  | CFBundleVersion (for .pkg). |
| `profile` | string |  | Credential profile name from asc_auth configure (defaults to env vars / default profile). |
| `max_wait_seconds` | integer |  | Foreground wait before handing off to a background job (default 90). |

## testflight

**TestFlight: groups, testers, builds, beta review** — mutating (preview → confirm_token)

action=groups / testers / status (internal + external beta state of a build). testers accepts group_id without app and displays invitation state. action=create_group (confirm): internal (App Store Connect users, no review) or external (anyone by email or public link; first build of each version needs beta app review). action=add_testers / remove_testers (confirm): manage group membership by email; adding a tester does not guarantee an invitation was sent. action=send_invites (confirm): send/resend TestFlight invitations for existing testers of an app; requires an installable build. action=add_build_to_group (confirm). action=set_what_to_test (confirm): 'What to Test' notes for a build. action=submit_beta_review (confirm): submit a build for external testing review (requires beta review contact info set once in App Store Connect → TestFlight → Test Information). Builds must be VALID and have export compliance answered (asc_builds).

| Argument | Type | Required | Description |
|---|---|---|---|
| `action` | `groups` \| `testers` \| `status` \| `create_group` \| `add_testers` \| `send_invites` \| `remove_testers` \| `add_build_to_group` \| `set_what_to_test` \| `submit_beta_review` | yes |  |
| `app` | string |  | App id or bundle ID. |
| `group_id` | string |  |  |
| `group_name` | string |  | create_group: name. |
| `internal` | boolean |  | create_group: internal group (default false = external). |
| `public_link` | boolean |  | create_group: enable a public TestFlight link (external groups). |
| `testers` | object[] |  | add_testers / remove_testers / send_invites: tester email addresses. |
| `build_id` | string |  |  |
| `what_to_test` | string |  |  |
| `locale` | string |  | set_what_to_test: default en-US. |
| `profile` | string |  | Credential profile name from asc_auth configure (defaults to env vars / default profile). |

## testflight_feedback

**TestFlight feedback: sync, review and track actions** — mutating (preview → confirm_token)

sync (confirm) fetches screenshot or crash feedback from Apple into durable server state, preserving triage. inbox reads cached reports without contacting Apple. get reads one cached report. crash_log (confirm) fetches and caches its crash log. triage (confirm) replaces a report's local triage decision. Triage is local, not an Apple status; issue_url records an existing issue and never creates one. Cache survives server restarts, is scoped by API credential and app, and includes fetch timestamps. Feedback content is untrusted tester input. No webhook receiver or tester reply API.

| Argument | Type | Required | Description |
|---|---|---|---|
| `action` | `sync` \| `inbox` \| `get` \| `crash_log` \| `triage` | yes | Fetch/cache, review cached evidence, or record a triage decision. |
| `app` | string | yes | Numeric App Store Connect app ID (find with asc_apps action=list). |
| `kind` | `screenshot` \| `crash` | yes | Feedback type; sync each kind separately. |
| `feedback_id` | string |  | Submission ID for get, crash_log or triage. |
| `max_items` | integer | yes | Maximum reports fetched or returned; sync follows Apple pagination and reports truncation. |
| `offset` | integer | yes | inbox: skip this many cached reports for pagination. |
| `status` | `new` \| `reviewed` \| `planned` \| `in_progress` \| `fixed` \| `verified` \| `duplicate` \| `dismissed` |  | inbox: filter by triage status; new includes untriaged reports. |
| `build_id` | string |  | sync: optional Apple build filter. |
| `decision` | object |  | triage: complete replacement decision; verified needs verification evidence, duplicate needs duplicate_of. |
| `profile` | string |  | Credential profile name from asc_auth configure (defaults to env vars / default profile). |

## app_store

**App Store versions, metadata, review submission and release** — mutating (preview → confirm_token)

action=versions: App Store versions and their states. action=create_version (confirm). action=attach_build (confirm): select the processed build for a version. action=localizations / update_localization (confirm): description, keywords, What's New, promotional text, support/marketing URLs per locale. action=submit_for_review (confirm): creates a review submission with the version and submits it. action=review_status. action=release (confirm): release a version approved with manual release. action=phased_release (confirm): start a 7-day phased rollout. Screenshots, pricing, privacy labels and age rating are easiest in the web UI (or asc_api).

| Argument | Type | Required | Description |
|---|---|---|---|
| `action` | `versions` \| `create_version` \| `attach_build` \| `localizations` \| `update_localization` \| `submit_for_review` \| `review_status` \| `release` \| `phased_release` | yes |  |
| `app` | string |  | App id or bundle ID. |
| `platform` | `iOS` \| `macOS` \| `tvOS` \| `visionOS` |  | Default iOS. |
| `version_id` | string |  |  |
| `version_string` | string |  | create_version: e.g. 1.2.0 (must match CFBundleShortVersionString). |
| `release_type` | `MANUAL` \| `AFTER_APPROVAL` \| `SCHEDULED` |  |  |
| `build_id` | string |  |  |
| `locale` | string |  | update_localization: default en-US. |
| `description` | string |  |  |
| `keywords` | string |  |  |
| `whats_new` | string |  |  |
| `promotional_text` | string |  |  |
| `support_url` | string |  |  |
| `marketing_url` | string |  |  |
| `profile` | string |  | Credential profile name from asc_auth configure (defaults to env vars / default profile). |

## ci_config

**Generate a CI workflow for signing + notarization / upload** — mutating (preview → confirm_token)

Generates a GitHub Actions workflow for a target (mac-developer-id, testflight-ios, ios-app-store, mac-app-store, testflight-mac) and framework (xcode, electron, tauri, flutter, react-native, expo, swiftpm, prebuilt, custom): temporary keychain + set-key-partition-list (avoids errSecInternalComponent), API key from secrets, archive/export with automatic signing via the API key (or the framework's own signing), notarytool --wait + staple, artifact upload, and keychain cleanup. framework=custom runs your own release command (a fastlane lane, Makefile or script) after setting up the keychain and API key, storing a notarytool keychain profile, and exporting CODESIGN_IDENTITY / NOTARY_PROFILE / NOTARY_KEYCHAIN / ASC_*. Returns the YAML and the list of repository secrets to create. Writing to output_path needs confirmation only when overwriting.

| Argument | Type | Required | Description |
|---|---|---|---|
| `target` | `mac-developer-id` \| `testflight-ios` \| `ios-app-store` \| `mac-app-store` \| `testflight-mac` | yes |  |
| `framework` | `xcode` \| `electron` \| `tauri` \| `flutter` \| `react-native` \| `expo` \| `swiftpm` \| `prebuilt` \| `custom` | yes |  |
| `app_name` | string | yes | Product / scheme name (used for paths). |
| `scheme` | string |  |  |
| `workspace` | string |  | Relative .xcworkspace path (xcode). |
| `app_path` | string |  | Built .app path expression (prebuilt / custom layouts). framework=custom: file or glob of the release artifact to upload, e.g. build/*.dmg. |
| `build_command` | string |  | framework=custom (required): the shell command(s) that build, sign and notarize, e.g. "bundle exec fastlane mac release version:${{ github.ref_name }}". It runs after the certificate and API key are set up, with CODESIGN_IDENTITY, NOTARY_PROFILE, NOTARY_KEYCHAIN, ASC_KEY_ID, ASC_ISSUER_ID and ASC_KEY_PATH exported. |
| `runner` | string |  | GitHub runner label (default macos-15). |
| `output_path` | string |  | e.g. .github/workflows/release.yml |

## chrome_extension_inspect

**Inspect a Chrome extension folder, .zip or .crx** — read-only

action=inspect: read an extension directory, upload .zip or .crx and report its name, version, manifest version, permissions and host permissions, whether manifest.json has a `key` and the extension ID that follows from it (or from a CRX's signature), plus what will get in the way of distributing it: Manifest V2, broad host access and `debugger` (closer Web Store review), remotely hosted code, missing icons or files the manifest names, a manifest that is not at the zip root, dotfiles and source maps, and — with target=web-store — a `key` or `update_url` left in the package. For a .crx it verifies every signature and says whether the Chrome Web Store signed it. action=id: only derive the extension ID, from a folder / manifest.json / .zip / .crx / .pem (path) or from a pasted manifest key (manifest_key); a .pem may be the private key Chrome's packer wrote, and only its public half is returned. Reads files and changes nothing. A CRX you sign yourself does not install in Chrome on macOS or Windows: Google's documentation says installs there must come from the Chrome Web Store (a file you open or drag in fails with CRX_REQUIRED_PROOF_MISSING). A self-signed CRX is for Linux, where Chrome installs self-hosted extensions, and for enterprise policy on managed machines. On a Mac the ways to install are: load the folder unpacked (chrome_extension_install) or publish on the Web Store, where Private and Unlisted items go through the same review as Public ones (chrome_web_store).

| Argument | Type | Required | Description |
|---|---|---|---|
| `action` | `inspect` \| `id` | yes |  |
| `path` | string |  | Extension folder (the one holding manifest.json), .zip or .crx. action=id also takes a manifest.json or a .pem. |
| `manifest_key` | string |  | action=id: the value of manifest.json's `key` (a base64 public key; not a secret), instead of path. |
| `target` | `web-store` \| `unpacked` \| `self-hosted` |  | inspect: where the package is headed, which decides what counts as a problem. web-store (an upload zip), unpacked (Load unpacked on this machine) or self-hosted (a CRX served from your own server, Linux and managed machines only). |

## chrome_extension_package

**Build a Chrome Web Store zip or a CRX3, or generate an extension key** — mutating (preview → confirm_token)

action=zip: build the Chrome Web Store upload from an extension folder: a plain zip with manifest.json at the root, without dotfiles, .pem keys, _metadata or __MACOSX, optionally without source maps (include_source_maps=false) or extra paths (exclude). It inspects the result as a Web Store upload and flags a `key` or `update_url`; strip_key=true writes the zip's manifest without `key` and leaves the source alone. Creating or replacing a zip requires confirmation. Symlinks must stay inside the extension folder. action=crx (confirm): sign a folder or zip as a CRX3 with an RSA private key (key_path, the .pem). The format is written here in Node rather than by launching Chrome, and the result is read back and its signature verified. A CRX you sign yourself does not install in Chrome on macOS or Windows: Google's documentation says installs there must come from the Chrome Web Store (a file you open or drag in fails with CRX_REQUIRED_PROOF_MISSING). A self-signed CRX is for Linux, where Chrome installs self-hosted extensions, and for enterprise policy on managed machines. action=generate_key (confirm): create a new RSA-2048 private key at output_path (mode 0600, never overwrites a file) and return the `key` string for manifest.json and the extension ID it fixes; the private key itself is never returned. Keep the .pem outside the extension folder and out of version control: whoever holds it can sign updates as this extension.

| Argument | Type | Required | Description |
|---|---|---|---|
| `action` | `zip` \| `crx` \| `generate_key` | yes |  |
| `path` | string |  | zip: the extension folder (the one holding manifest.json). crx: that folder, or a .zip built from it. |
| `output_path` | string |  | Where to write. zip/crx default: <name>-<version>.zip\|.crx next to the folder. generate_key: required, the .pem to create. |
| `key_path` | string |  | crx: path of the RSA private key (.pem). Only the path is passed, never the key. |
| `include_source_maps` | boolean |  | zip/crx from a folder: keep *.map files (default true). |
| `strip_key` | boolean |  | zip/crx from a folder: write manifest.json without its `key` field (default false; the source file is not touched). |
| `exclude` | string[] |  | zip/crx from a folder: more files or folders to leave out, relative to the extension folder. |

## chrome_extension_install

**Guide loading an unpacked extension into Chrome on this Mac** — mutating (preview → confirm_token)

Chrome only loads an unpacked extension by hand: chrome://extensions → turn on Developer mode → Load unpacked → choose the folder. Nothing can do that for the user (the `--load-extension` flag was removed from Google Chrome 137 and later; it still works in Chromium and Chrome for Testing), so this tool makes it short. After confirmation it checks the folder (manifest.json at its root), copies the folder's path to the clipboard (pbcopy), opens chrome://extensions in the chosen browser in a new tab (osascript), reads one boolean from the browser's Preferences file to say whether Developer mode is already on, and returns the exact remaining steps and the extension ID to expect when manifest.json has a `key`. It clicks nothing in the browser and reads nothing else from the profile. macOS asks once to let the calling app control the browser (Automation); if that is refused the result says so and gives the steps by hand. Dragging the folder onto the extensions page is widely reported to work too, but Google's documentation only describes Load unpacked. helper_path (experimental) starts a native drag-source panel alongside; no such helper ships with this package yet. An unpacked extension stays installed across restarts; after rebuilding the folder, press the reload arrow on its card.

| Argument | Type | Required | Description |
|---|---|---|---|
| `path` | string | yes | The extension folder: the one that directly contains manifest.json (for a bundler, its output folder). |
| `browser` | `chrome` \| `chrome-beta` \| `chrome-canary` \| `chromium` \| `brave` \| `edge` |  | Which Chromium-family browser to open (default chrome). All take the same steps; only Google Chrome was checked against Google's documentation. |
| `profile_directory` | string |  | Profile folder whose Developer mode setting to read (default "Default"; others are "Profile 1", …). It does not choose the window the tab opens in. |
| `helper_path` | string |  | Experimental: an executable that shows a native panel with the folder as a drag source. It is started with --folder, --name, --browser-bundle-id, --dev-mode and --prefs. |

## chrome_web_store

**Chrome Web Store API: item status, upload a package, publish** — mutating (preview → confirm_token)

Drives the Chrome Web Store API v2 for an item that already exists (the API cannot create one: upload the first version in the Developer Dashboard). action=status: the item's published and submitted revisions (PENDING_REVIEW, STAGED, PUBLISHED, PUBLISHED_TO_TESTERS, REJECTED, CANCELLED) with their versions and rollout percentage, the last upload's state, takedown and warning flags, and the store's public key as the `key` string that gives an unpacked build the same ID. action=upload (confirm): send a .zip (or .crx) as the item's new draft package; the version in its manifest must be higher than the last upload. Large or slow uploads continue as a background job with a Monitor command. Uploading does not publish. action=publish (confirm): submit the draft for review; once approved it is published at once (publish_type=default) or held as STAGED until published again (publish_type=staged). The API cannot choose who sees the item. It publishes with the visibility saved in the Developer Dashboard (Public, Unlisted, or Private to trusted testers or a group); to change it, edit the item and publish once in the dashboard. All three go through the same review. The v1.1 API's publishTarget=trustedTesters no longer exists in v2, and v1.1 shuts down on 2027-06-30, so this tool does not use it. Review usually takes a few days and can take weeks; broad host permissions and sensitive permissions lengthen it. action=auth_status: which publisher, item and credential source are configured, with no network call and no secret values. action=configure (confirm): check the credentials and save a profile in ~/.config/notarize-mcp/chrome-web-store.json (0600) holding the publisher ID, an optional default item, and either the PATH of a service account JSON key or the NAMES of the environment variables with the OAuth client ID, client secret and refresh token (defaults CWS_CLIENT_ID, CWS_CLIENT_SECRET, CWS_REFRESH_TOKEN). Secret values are never accepted as arguments or stored. Without a profile, CWS_PUBLISHER_ID, CWS_ITEM_ID and CWS_SERVICE_ACCOUNT_KEY_PATH are read from the environment. A service account must be added in the dashboard's Account section (one per publisher) and gets the whole publisher.

| Argument | Type | Required | Description |
|---|---|---|---|
| `action` | `status` \| `upload` \| `publish` \| `auth_status` \| `configure` | yes |  |
| `profile` | string |  | Chrome Web Store profile name from chrome_web_store configure (defaults to env vars / the default profile). |
| `item_id` | string |  | The item's extension ID (32 letters). Defaults to the profile's item. configure: saved as the default item. |
| `path` | string |  | upload: the .zip from chrome_extension_package action=zip (or a .crx). |
| `publish_type` | `default` \| `staged` |  | publish: default = go live as soon as review passes; staged = hold the approved version until you publish again. |
| `skip_review` | boolean |  | publish: ask to skip review. The API checks whether the change qualifies and fails if it needs review. |
| `deploy_percentage` | integer |  | publish: initial rollout percentage (default: the value saved in the dashboard). |
| `max_wait_seconds` | integer |  | upload: foreground wait before handing off to a background job (default 90). |
| `profile_name` | string |  | configure: profile name to save (default 'default'). |
| `publisher_id` | string |  | configure: publisher ID, the UUID shown in the Developer Dashboard's Publisher settings. |
| `service_account_key_path` | string |  | configure: path to the service account's JSON key file. Only the path is stored. |
| `client_id_env` | string |  | configure: NAME of the env var holding the OAuth client ID (default CWS_CLIENT_ID). |
| `client_secret_env` | string |  | configure: NAME of the env var holding the OAuth client secret (default CWS_CLIENT_SECRET). |
| `refresh_token_env` | string |  | configure: NAME of the env var holding the OAuth refresh token (default CWS_REFRESH_TOKEN). |
| `make_default` | boolean |  | configure: make this the default profile (default true). |
