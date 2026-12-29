# Error catalog

<!-- Generated from src/knowledge/error-catalog.ts by `UPDATE_DOCS=1 pnpm exec vitest run test/docs.test.ts`. Do not edit by hand. -->

Tool results run every failure through this catalog automatically; this page is for reading ahead.

## packaging

### Check package distribution settings

Matches: `Package distribution:|invalid-publisher|EOTP\b`

A package, registry, authentication or release verification check failed.

- Inspect package metadata and registry routing locally before querying public services.
- Check auth_status and trusted publisher identity. Complete 2FA privately.
- Compare original digests with verify before retrying an interrupted upload.
- Tool: `package_inspect`

### DMG styling needs Automation permission for Finder

Matches: `Not authorized to send Apple events to Finder|errAEEventNotPermitted|execution error:.*\(-1743\)`

create-dmg, appdmg and similar tools lay out the DMG window by scripting Finder with AppleScript. macOS blocks that until the calling app (Terminal, iTerm, the IDE or the agent's host) is allowed to control Finder; on CI, over SSH or in a headless session nobody can grant it, so the step hangs or fails. The DMG itself is fine to notarize without the layout.

- Local: System Settings → Privacy & Security → Automation → allow the terminal to control Finder, then rerun
- Headless/CI: build the styled DMG without Finder: package action=dmg background=<png> icon_positions={...} (uses dmgbuild, which writes .DS_Store directly)
- Or ship a plain DMG: package action=dmg, or create-dmg --skip-jenkins
- Tool: `package dmg`


## upload

### TestFlight feedback request or cached state needs attention

Matches: `TestFlight feedback:`

The feedback action needs a cached submission, valid triage evidence, or readable server state.

- Read the specific error, sync the app and feedback kind if missing, and supply the required decision fields.
- For unreadable state, inspect or restore the named server state directory before retrying; do not silently overwrite triage.
- Tool: `testflight_feedback`

### TestFlight tester has no installable build

Matches: `STATE_ERROR\.TESTER_INVITE\.NO_INSTALLABLE_BUILDS|[Tt]ester has no installable build|this tester has no installable builds`

Group membership does not guarantee an invitation. Apple sends TestFlight invitations only when the tester can install a build.

- Upload a build and wait for VALID with asc_builds wait_processing
- Answer export compliance and attach the build with testflight add_build_to_group; external groups also need beta app review
- Check testflight testers invitation state before send_invites: attaching the build may invite automatically
- Tool: `testflight`

### Build number already used

Matches: `ITMS-90189|Redundant Binary Upload|bundle version .* has already been used`

CFBundleVersion must be unique (and increasing) per version train.

- Bump CURRENT_PROJECT_VERSION / CFBundleVersion (asc_builds list shows the latest)
- Tool: `asc_builds list`

### Version must be higher

Matches: `ITMS-90062|ITMS-90186|must contain a higher version than that of the previously approved version|train .* is closed`

CFBundleShortVersionString must be greater than the last approved/released version.

- Increase MARKETING_VERSION / CFBundleShortVersionString

### Missing privacy usage description

Matches: `ITMS-90683|Missing purpose string in Info\.plist`

The binary references a protected API but Info.plist lacks the matching NS*UsageDescription.

- Add the key named in the email/error with a user-facing explanation (privacy audit lists candidates)
- Tool: `privacy audit`

### Privacy manifest missing a required-reason API

Matches: `ITMS-91053|Missing API declaration`

The app (or an SDK) uses a required-reason API not declared in PrivacyInfo.xcprivacy.

- Add NSPrivacyAccessedAPITypes entries with the reason codes (privacy audit lists detected categories)
- Tool: `privacy audit`

### Third-party SDK missing its privacy manifest

Matches: `ITMS-91061|Missing privacy manifest`

A commonly-used SDK in the app lacks PrivacyInfo.xcprivacy or a valid signature.

- Update the SDK to a version that ships a privacy manifest

### Mac App Store build not sandboxed

Matches: `ITMS-90296|App sandbox not enabled`

Every executable in a Mac App Store app must have com.apple.security.app-sandbox.

- Add the sandbox entitlement to the app and all helpers (helpers: app-sandbox + inherit)
- Tool: `entitlements generate`

### Invalid provisioning profile

Matches: `ITMS-90161|Invalid Provisioning Profile`

The embedded profile is not an App Store distribution profile or doesn't match the bundle ID/team.

- Export with method app-store-connect; inspect the embedded profile (provisioning_profiles inspect)
- Tool: `provisioning_profiles inspect`

### Entitlements not allowed by the profile

Matches: `ITMS-90046|Invalid Code Signing Entitlements`

Signed entitlements contain keys/values the distribution profile does not grant.

- entitlements validate against the profile; enable the capability and regenerate the profile
- Tool: `entitlements validate`

### Not signed with a distribution certificate

Matches: `ITMS-90034|Missing or invalid signature`

App Store uploads must be signed with Apple Distribution (or legacy iOS/Mac distribution).

- Export with method app-store-connect, or re-sign with Apple Distribution

### Mac upload .pkg not signed correctly

Matches: `ITMS-90237|product archive package's signature is invalid`

The .pkg must be signed with the Mac Installer Distribution (3rd Party Mac Developer Installer) certificate.

- package action=pkg with the Mac Installer Distribution identity
- Tool: `package pkg`

### Mac TestFlight: helper missing profile / app identifier

Matches: `ITMS-90886|ITMS-90889|missing a provisioning profile|missing an application identifier`

For Mac TestFlight every executable bundle needs an embedded profile and the com.apple.application-identifier + team-identifier entitlements.

- Embed MAC_APP_STORE profiles in each helper/extension and include the identity entitlements
- Tool: `provisioning_profiles embed`

### Simulator architectures in the upload

Matches: `ITMS-90087|Unsupported Architectures`

An embedded framework contains simulator slices (x86_64/arm64-simulator).

- Use XCFrameworks, or strip simulator slices with lipo before signing
- Tool: `inspect_binary`

### Built with an SDK that is too old

Matches: `ITMS-90725|ITMS-90111|SDK version issue|built with .* SDK .* (older|unsupported)`

App Store Connect requires uploads to be built with a recent Xcode/SDK.

- Update Xcode (doctor shows the current minimum)
- Tool: `doctor`

### App icon has transparency

Matches: `ITMS-90717|Invalid App Store Icon`

The App Store icon must not have an alpha channel.

- Export the 1024×1024 icon without transparency

### Non-public API usage

Matches: `ITMS-90338|Non-public API usage`

The binary references private Apple APIs (often via a third-party SDK).

- Find the symbol named in the email; update/remove the SDK


## xcodebuild

### Xcode automatic-signing API authentication failed

Matches: `Authentication failed: Make sure a bearer token was provided`

Xcode could not authenticate its provisioning request. This can happen even when the same API key works with the App Store Connect API; missing profiles are a consequence, not a reason to repeat the same archive.

- Validate the key with asc_auth action=test
- If the API key works, create/install IOS_APP_STORE profiles with asc_profiles for every app and extension; validate their entitlements
- Configure each app/extension Release target's manual signing settings in the project (not on Pods), then xcode archive signing_style=manual allow_provisioning_updates=false
- Tool: `asc_auth / asc_profiles / xcode`

### Xcode cannot find a signing certificate

Matches: `No signing certificate "([^"]+)" found|No certificate for team .* matching`

No certificate of the required type with its private key is in the keychain.

- Let Xcode create it: xcode archive with allow_provisioning_updates=true and an API key
- Or create/import manually (keychain create_csr → asc_certificates create)
- Tool: `signing_identities`

### No matching provisioning profile

Matches: `No profiles for '([^']+)' were found|requires a provisioning profile|No provisioning profiles? (with|matching)`

Automatic signing could not fetch/create a profile, or manual signing points to one that isn't installed.

- Archive with -allowProvisioningUpdates and API key auth (xcode archive)
- Or create + install one: asc_profiles create / download_install
- Tool: `asc_profiles`

### Profile does not contain your certificate

Matches: `Provisioning profile "[^"]+" doesn't include signing certificate`

The profile was generated for a different/older certificate.

- asc_profiles regenerate including the current certificate
- Or sign with the certificate the profile lists
- Tool: `asc_profiles regenerate`

### Profile lacks a capability/entitlement

Matches: `Provisioning profile "[^"]+" doesn't (support|include) the .* (capability|entitlement)`

The app's entitlements request a capability not enabled on the App ID or not present in the profile.

- asc_bundle_ids enable_capability, then asc_profiles regenerate
- Or remove the entitlement
- Tool: `asc_bundle_ids`

### No development team set

Matches: `requires a development team`

DEVELOPMENT_TEAM is empty for the target.

- Pass DEVELOPMENT_TEAM=<TEAMID> (xcode archive team_id=…) or set it in the target's Signing & Capabilities
- Tool: `xcode signing_settings`

### Automatic vs manual signing conflict

Matches: `has conflicting provisioning settings|is automatically signed, but provisioning profile .* has been manually specified|is automatically signed for development, but a conflicting code signing identity`

The target uses automatic signing but a specific identity/profile is forced (or vice-versa).

- For automatic: clear PROVISIONING_PROFILE_SPECIFIER and set CODE_SIGN_IDENTITY to 'Apple Development'
- For manual: CODE_SIGN_STYLE=Manual with an explicit profile
- Tool: `xcode signing_settings`

### No registered devices

Matches: `Your team has no devices from which to generate a provisioning profile`

Development/Ad Hoc profiles need at least one registered device. An iOS archive with automatic signing builds with an Apple Development profile first (distribution signing happens at export), so even App Store/TestFlight archives hit this on a team with no devices. -allowProvisioningUpdates does not help.

- Register any one device you own: devices (UDIDs of connected iPhones/iPads) → asc_devices register, then archive again
- Or skip development signing: asc_profiles create profile_type=IOS_APP_STORE → download_install, set the app target's manual signing in the project (CODE_SIGN_STYLE/CODE_SIGN_IDENTITY/PROVISIONING_PROFILE_SPECIFIER), then xcode archive signing_style=manual signing_certificate='Apple Distribution' provisioning_profiles={<bundle id>: <profile name>}
- Tool: `asc_devices`

### xcodebuild has no account to manage signing

Matches: `authenticationKey|Failed to authenticate|No Accounts|There are no accounts registered with Xcode`

Automatic signing in CI needs either an Xcode-logged-in account or App Store Connect API key flags.

- xcode archive with an API key profile (adds -authenticationKeyPath/ID/IssuerID)
- Tool: `xcode archive`


## keychain

### Waiting on a keychain access prompt / locked keychain

Matches: `timed out waiting for keychain access|User interaction is not allowed`

codesign needs the private key but macOS is waiting for someone to approve access (a GUI dialog) or the keychain is locked. Unattended agent runs, SSH sessions and CI cannot answer the dialog.

- On the Mac's screen click 'Always Allow' for codesign
- Unlock: security unlock-keychain ~/Library/Keychains/login.keychain-db
- Pre-authorize codesign: security set-key-partition-list -S apple-tool:,apple:,codesign: -s -k <password> <keychain>
- Tool: `doctor`

### Keychain refused access to the signing key

Matches: `errSecInternalComponent`

codesign could not use the private key: the keychain is locked (common over SSH/CI), the key's access control does not allow codesign, or the certificate chain is incomplete.

- Unlock the keychain: security unlock-keychain ~/Library/Keychains/login.keychain-db
- CI/temporary keychains: security set-key-partition-list -S apple-tool:,apple:,codesign: -s -k <password> <keychain>
- Install the Apple intermediate certificates (keychain action=install_intermediates)
- Tool: `keychain install_intermediates / signing_identities`


## codesign

### Certificate chain is incomplete or untrusted

Matches: `unable to build chain to self-signed root|CSSMERR_TP_NOT_TRUSTED|errSecNoTrustSettings`

The Apple intermediate CA (WWDR G3 or Developer ID G2) is missing, or someone changed the certificate's trust settings to 'Always Trust' (which breaks codesign).

- Install intermediates: keychain action=install_intermediates
- In Keychain Access, set the certificate's Trust back to 'Use System Defaults'
- Tool: `keychain install_intermediates`

### More than one matching signing identity

Matches: `ambiguous \(matches`

Several certificates share the same name (e.g. an expired and a renewed one).

- Pass the identity's SHA-1 hash instead of its name (signing_identities lists them)
- Delete expired duplicates from the keychain
- Tool: `signing_identities`

### Signing identity not found

Matches: `no identity found|The specified item could not be found in the keychain|not a valid identity`

There is no certificate WITH its private key matching that name in the searched keychains. Certificates downloaded without the private key that created the CSR cannot sign.

- List usable identities: signing_identities
- Import a .p12 that contains the private key (keychain import_p12), or create a new certificate from a fresh CSR (keychain create_csr → asc_certificates create)
- Tool: `signing_identities`

### Extended attributes on files in the bundle

Matches: `resource fork, Finder information, or similar detritus not allowed`

Files carry extended attributes (Finder info, quarantine, resource forks). Often caused by building inside iCloud Drive/Dropbox folders or copying with Finder.

- xattr -cr /path/to/App.app, then sign again
- Build outside cloud-synced folders
- Tool: `quarantine clear`

### Nested code is unsigned

Matches: `code object is not signed at all|In subcomponent:`

A framework, dylib, helper, plug-in or executable inside the bundle is not signed. Bundles must be signed inside-out: nested code first, outer bundle last.

- Use the sign tool (it signs nested code deepest-first)
- Never rely on --deep for signing
- Tool: `sign`

### Bundle changed after it was signed

Matches: `a sealed resource is missing or invalid|file added:|file modified:|file missing:`

Files were added, removed or modified after signing (post-build scripts, copying resources, editing Info.plist, stripping).

- Make all modifications first and sign last
- inspect_code_signature shows which file changed
- Re-sign the bundle (sign tool)
- Tool: `inspect_code_signature`

### Code or signature has been modified

Matches: `invalid signature \(code or signature have been modified\)|invalid Info\.plist \(plist or signature have been modified\)`

A binary changed after signing (strip, install_name_tool, lipo, patching) or the signature is from a revoked/expired certificate.

- Re-sign after the last modification (sign tool)
- Check the certificate is valid (signing_identities)
- Tool: `sign`

### Malformed bundle

Matches: `bundle format unrecognized, invalid, or unsuitable|bundle format is ambiguous`

The bundle structure is invalid — commonly a framework whose Versions/Current symlinks were flattened by `cp -r`/zip, or an Info.plist in the wrong location.

- Copy bundles with ditto or cp -a (preserve symlinks)
- Check Framework.framework/Versions/Current is a symlink to A

### Files in an unsealed location

Matches: `unsealed contents present in the (root directory of an embedded framework|bundle root)`

Only specific locations are sealed. Extra files at the bundle/framework root are not allowed.

- Move resources into Contents/Resources (or Versions/A/Resources for frameworks)

### Apple timestamp server unreachable

Matches: `The timestamp service is not available|timestamp.*(timed out|unavailable)`

codesign --timestamp contacts timestamp.apple.com; the network or proxy blocked it.

- Retry; check network/proxy access to timestamp.apple.com

### Certificate revoked

Matches: `CSSMERR_TP_CERT_REVOKED|certificate (has been )?revoked`

The signing certificate was revoked in the developer portal.

- Create a new certificate (keychain create_csr → asc_certificates create) and re-sign
- Tool: `asc_certificates`

### Certificate expired

Matches: `CSSMERR_TP_CERT_EXPIRED|certificate (has )?expired`

The signing certificate has expired. Builds signed with a timestamp before expiry stay valid; new signing needs a new certificate.

- Create a replacement certificate and remove the expired one from the keychain
- Tool: `asc_certificates`


## notarization

### Not signed with Developer ID

Matches: `not signed with a valid Developer ID certificate`

Notarization requires a Developer ID Application certificate. Apple Development/Distribution or ad-hoc signatures are rejected.

- Sign with 'Developer ID Application: <Name> (<TEAMID>)' (sign tool with target=mac-developer-id)
- An identity of '-' means ad-hoc: check build scripts and fastlane lanes that default CODESIGN_IDENTITY to '-' and pass the Developer ID identity for releases
- Tool: `sign`

### Missing secure timestamp

Matches: `does not include a secure timestamp`

Every binary must be signed with --timestamp.

- Re-sign with --timestamp (the sign tool always adds it for distribution)
- Tool: `sign`

### Hardened runtime not enabled

Matches: `does not have the hardened runtime enabled`

Every executable must be signed with --options runtime.

- Xcode: ENABLE_HARDENED_RUNTIME = YES
- Electron: mac.hardenedRuntime=true; Tauri: bundle.macOS.hardenedRuntime=true
- Manual: codesign --options runtime
- Tool: `sign`

### Debug entitlement present

Matches: `requests the com\.apple\.security\.get-task-allow entitlement`

The build is debuggable (Debug configuration or development signing).

- Build the Release configuration
- Remove com.apple.security.get-task-allow from entitlements and re-sign
- Tool: `entitlements validate`

### Binary built with an ancient SDK

Matches: `uses an SDK older than the 10\.9 SDK`

A binary (often a bundled third-party tool) was linked against a macOS SDK older than 10.9.

- Rebuild that binary with a modern SDK, or remove it
- inspect_binary shows each binary's SDK
- Tool: `inspect_binary`

### Unsigned or invalid nested binary

Matches: `The binary is not signed|The signature of the binary is invalid`

A Mach-O inside the submission (possibly inside a nested zip/jar, node_modules *.node, Python .so) is unsigned or its signature is broken.

- Sign every Mach-O inside-out (sign tool discovers them)
- Sign binaries inside nested archives before archiving
- Tool: `sign`

### Installer package not signed

Matches: `(package|installer).*not signed|not signed with a Developer ID Installer`

A .pkg must be signed with a Developer ID Installer certificate.

- productsign --sign 'Developer ID Installer: …' in.pkg out.pkg (package action=pkg)
- Tool: `package`

### Upload archive invalid

Matches: `The archive is invalid|unable to (unzip|extract)|Invalid archive`

The zip was created in a way the notary service cannot read (e.g. Finder 'Compress' of an alias, zip without symlinks).

- Create with: ditto -c -k --sequesterRsrc --keepParent App.app App.zip (package action=zip)
- Tool: `package`

### Notary service authentication failed

Matches: `HTTP status code: 401|Unable to authenticate|invalid credentials|Error: (HTTP )?401`

The API key, Apple ID or app-specific password is wrong or revoked. Apple ID passwords must be app-specific passwords, not the account password.

- Re-store credentials with an App Store Connect API key (notary action=store_credentials)
- Tool: `notary store_credentials`

### Developer agreement not accepted

Matches: `required agreement|sign the relevant contracts|agreement.*(missing|expired|not.*accepted)`

Apple blocks notarization/uploads until the Account Holder accepts updated agreements.

- Account Holder: sign in at developer.apple.com/account and accept the pending agreement

### notarytool keychain profile missing

Matches: `No Keychain password item found for profile|keychain profile .* (not found|could not be found)`

The named --keychain-profile does not exist in this keychain.

- Create it: notary action=store_credentials
- Tool: `notary store_credentials`


## stapler

### No notarization ticket found

Matches: `Error 65|Record not found|Could not validate ticket|does not have a ticket stapled`

Apple has no ticket for this exact file: it was not notarized (or notarization was Invalid), it changed after submission (different cdhash), or the ticket is still propagating (wait a minute).

- Check status: notary action=history / status
- Staple the same .app/.dmg/.pkg you submitted (a .zip cannot be stapled — staple the app inside and re-zip)
- Retry after a minute if notarization just finished
- Tool: `notary status`

### File type cannot be stapled

Matches: `Error 73|is not a supported file type|Stapler is incapable of working with`

Only .app bundles, .dmg, and .pkg can be stapled; bare executables and .zip cannot.

- Staple the .app (then zip it), or ship a .dmg/.pkg
- Bare CLI tools rely on online ticket lookup instead


## gatekeeper

### Signed but not notarized

Matches: `source=Unnotarized Developer ID`

Gatekeeper sees a valid Developer ID signature but no notarization ticket.

- Notarize and staple (notarize_and_staple)
- Tool: `notarize_and_staple`

### No usable signature

Matches: `source=no usable signature|no usable signature`

The item is unsigned, ad-hoc signed, or the signature is broken.

- inspect_code_signature to see why
- Sign with Developer ID (sign). If a build script signed it, check that it wasn't given '-' (ad-hoc) as the identity
- Tool: `inspect_code_signature`

### Wrong spctl assessment type

Matches: `the code is valid but does not seem to be an app`

spctl --type execute only applies to app bundles. Use --type install for .pkg and --type open for .dmg.

- Use gatekeeper action=assess (it picks the right type)
- Tool: `gatekeeper assess`

### Not a Developer ID signature

Matches: `origin=Apple (Development|Distribution)|source=Apple (Development|Distribution)|source=Mac App Store`

Development/App Store signatures are not trusted by Gatekeeper for direct downloads. Only Developer ID + notarization works outside the App Store.

- Re-sign with Developer ID Application and notarize
- Tool: `sign`

### "App is damaged"

Matches: `is damaged and can.t be opened|is damaged and should be moved to the Trash`

Shown for quarantined apps whose signature is invalid (modified after signing, broken nested signatures, unsigned arm64 code), not for merely unnotarized apps.

- inspect_code_signature on the downloaded copy
- Re-sign inside-out, notarize, staple; distribute in a .dmg or ditto-made zip
- Tool: `gatekeeper simulate_download`

### Gatekeeper cannot verify the developer

Matches: `developer cannot be verified|Apple could not verify|cannot check it for malicious software|unidentified developer`

The app is not notarized (or the ticket is missing and the Mac is offline), or it isn't Developer ID signed.

- notarize_and_staple, then re-test with gatekeeper simulate_download
- Tool: `notarize_and_staple`

### App Translocation

Matches: `AppTranslocation|translocat`

A quarantined app launched from where it was downloaded runs from a randomized read-only path, which breaks relative paths and updaters.

- Ship in a .dmg with an /Applications link and ask users to move the app
- Notarize + staple


## runtime

### Apple platform evidence needs attention

Matches: `Apple platform context:`

Project inspection, official documentation retrieval or cached feature evidence could not be validated.

- Read the specific error; select an explicit project/scheme and check the Mac toolchain when inspecting build settings.
- Use an official Apple documentation URL, refresh missing sources and project snapshots, and restore unreadable state before retrying.
- Tool: `apple_platform_context / apple_docs / apple_feature_context`

### App debugging evidence backend is unavailable

Matches: `Debug evidence unavailable|Developer Mode is disabled|CoreDeviceError error 10005`

Missing tooling, device access, permissions or backend support prevented evidence collection. This is not a successful empty capture.

- Use app_debugging action=probe for the explicit target and follow its capability gaps.
- For an ordinary phone, use Console on the Mac and import an app-scoped UTF-8 export. Enable Developer Mode only if you choose an operation that actually needs it.
- Tool: `app_debugging`

### Debugging evidence does not match the selected target

Matches: `Debug target mismatch`

The supplied selector or report identity conflicts with the debugging session. Host logs must not be substituted for phone or simulator evidence.

- Select the exact device and app, then import evidence from that target or start a separate session.
- Tool: `app_debugging`

### Debugging session request is invalid

Matches: `Debug session invalid`

A required session argument is missing, state is unsupported, or a capture is already running.

- Use app_debugging action=status with the returned session_id. Preserve existing capture limits on resume, or start a new session.
- Tool: `app_debugging`

### Library validation blocked a library

Matches: `not valid for use in process|different Team IDs|mapping process and mapped file \(non-platform\) have different Team IDs`

Under the hardened runtime, a process may only load libraries signed by Apple or by the same Team ID.

- Re-sign the bundled library with your Developer ID (sign tool signs nested code)
- If you must load third-party plug-ins: add com.apple.security.cs.disable-library-validation
- Tool: `sign`

### dyld could not load a library

Matches: `Library not loaded:`

A linked library is missing from the bundle or its @rpath/install name is wrong.

- inspect_binary shows linked libraries and rpaths
- Embed the framework (Xcode: Embed & Sign)
- Tool: `inspect_binary`

### Restricted entitlement without a matching profile

Matches: `no eligible provisioning profiles found|Unsatisfied [Ee]ntitlements|Disallowing .* because no eligible provisioning profiles`

The app claims an entitlement (iCloud, push, associated domains, etc.) that must be granted by an embedded provisioning profile. AMFI kills it at launch.

- Create a profile for the target (MAC_APP_DIRECT for Developer ID) with the capability enabled (asc_bundle_ids enable_capability → asc_profiles create)
- Embed it at Contents/embedded.provisionprofile before signing (provisioning_profiles embed)
- Tool: `entitlements validate`

### Killed for an invalid code signature

Matches: `Namespace CODESIGNING|Code Signature Invalid|CODESIGNING, Code`

The kernel killed the process because a page failed signature validation or the signature is invalid.

- inspect_code_signature
- Re-sign after all modifications; check entitlements need a profile
- Tool: `inspect_code_signature`

### Process killed at launch (SIGKILL)

Matches: `[Kk]illed: 9`

On Apple silicon, arm64 code must be signed (at least ad-hoc); invalid signatures or unsatisfied entitlements cause an immediate SIGKILL.

- codesign -s - for local testing, or sign properly
- crash_reports and system_logs preset=amfi for details
- Tool: `crash_reports`

### App Sandbox denied an operation

Matches: `Sandbox: .*deny\(\d+\)`

The sandboxed process tried something its entitlements don't allow.

- system_logs preset=sandbox maps each denial to the entitlement that would allow it
- Tool: `system_logs`


## chrome-extension

### Chrome cannot find manifest.json in the folder

Matches: `Manifest file is missing or unreadable`

Load unpacked was given a folder that does not directly contain manifest.json: usually the project root instead of the build output, a folder one level above the extension, or an extension that has not been built yet. The same happens when a zip wraps the extension in a top-level folder.

- Select the folder that directly holds manifest.json (for a bundler, its output folder such as dist/)
- Build the extension first if that folder is generated
- For a zip, package the folder's contents: chrome_extension_package action=zip path=<that folder>
- Tool: `chrome_extension_inspect`

### manifest.json does not parse

Matches: `Manifest is not valid JSON`

Chrome read manifest.json and could not parse it; the message carries the line and column. A trailing comma, a missing quote or a file saved in an encoding other than UTF-8 are the usual causes.

- Fix the syntax at the reported line and column
- Save the file as UTF-8
- Tool: `chrome_extension_inspect`

### A required manifest key is missing or has the wrong type

Matches: `Required value '[a-z_]+' is missing or invalid|Could not load manifest\b`

The extensions platform requires manifest_version, name and version. Chrome names the key that is missing or malformed, then reports that it could not load the manifest.

- Add the key it names; version is one to four dot-separated integers such as "1.2.0"
- chrome_extension_inspect action=inspect path=<folder> lists every such problem at once
- Tool: `chrome_extension_inspect`

### Manifest V2 extension

Matches: `Manifest version 2 is deprecated|uses an unsupported manifest version|Manifest V2: Chrome 139`

Chrome 139 and later do not run Manifest V2 extensions, and the Chrome Web Store no longer accepts or lists them.

- Migrate to Manifest V3: developer.chrome.com/docs/extensions/develop/migrate
- Tool: `chrome_extension_inspect`

### A file or folder name starts with an underscore

Matches: `Filenames starting with "_" are reserved for use by the system|Cannot load extension with file or directory name`

Chrome reserves top-level names that begin with _ (it uses _locales and writes _metadata into installed copies). A folder holding _metadata was copied out of an installed extension; __MACOSX comes from unzipping an archive made with Finder's Compress.

- Delete or rename the item Chrome names, then press Retry or Load unpacked again
- Build archives with chrome_extension_package action=zip, which leaves these out
- Tool: `chrome_extension_inspect`

### The manifest names a file that is not in the extension

Matches: `Could not load (?:icon|javascript|css|background script|options page) '|which is not in the package`

A path in manifest.json (an icon, the service worker, a content script, the popup or options page) does not exist in the folder. Paths are relative to the folder that holds manifest.json, and a bundler may have renamed or not yet produced the file.

- Rebuild, then compare the path in manifest.json with the files in the output folder
- chrome_extension_inspect action=inspect path=<folder> lists every missing file
- Tool: `chrome_extension_inspect`

### default_locale and the _locales folder disagree

Matches: `default_locale wasn't specified in the manifest|Default locale was specified, but _locales subtree is missing`

An extension with a _locales folder must name its default_locale in the manifest, and a manifest with default_locale must ship _locales/<that locale>/messages.json.

- Add "default_locale": "en" (matching a folder under _locales), or remove the unused one
- Tool: `chrome_extension_inspect`

### Chrome refused a CRX that the Chrome Web Store did not sign

Matches: `CRX_REQUIRED_PROOF_MISSING`

The .crx carries only its developer's signature. Chrome on macOS and Windows installs extensions only from the Chrome Web Store, whose packages carry an extra proof from the store's key; a self-signed CRX that is opened, dragged in or downloaded is rejected with this code. Signing it yourself cannot add that proof.

- On your own Mac: load the folder unpacked (chrome_extension_install)
- For other people: publish on the Chrome Web Store as Private or Unlisted (chrome_web_store); both are reviewed like a Public item
- Self-hosted CRX files install on Linux, and through enterprise policy on managed machines
- Tool: `chrome_extension_install / chrome_web_store`

### Chrome could not read the CRX header

Matches: `CRX_HEADER_INVALID`

The file is not a CRX3 package: commonly a CRX2 file from an old packer, a zip renamed to .crx, or a truncated download.

- chrome_extension_inspect action=inspect path=<file> says what the file really is
- Repack with chrome_extension_package action=crx
- Tool: `chrome_extension_inspect`

### macOS blocked the request to control the browser

Matches: `Not authorized to send Apple events to (?:Google Chrome|Chromium|Brave Browser|Microsoft Edge)`

Opening chrome://extensions for the user scripts the browser with AppleScript, which macOS allows only after the calling app (the terminal, IDE or agent host) is permitted to control it. The prompt was declined, or cannot be shown in this session.

- System Settings → Privacy & Security → Automation → allow the calling app to control the browser, then run chrome_extension_install again
- Or follow the returned steps by hand, starting with typing chrome://extensions in the address bar
- Tool: `chrome_extension_install`

### The extension package could not be read or built

Matches: `Chrome extension package:`

The file is not the kind of archive the tool expected (a plain zip, or a CRX3), or the folder is not an extension build.

- Read the specific message: it names the file or entry
- Rebuild from the extension folder with chrome_extension_package action=zip (or action=crx)
- Tool: `chrome_extension_package`

### The extension key could not be used

Matches: `Chrome extension key:`

An extension's ID comes from its public key. The manifest key, .pem file or key path given is missing, malformed, of the wrong type, or would overwrite an existing key.

- For a new identity: chrome_extension_package action=generate_key output_path=<new .pem outside the extension folder>
- For a published item: chrome_web_store action=status returns the store's key string
- Tool: `chrome_extension_package / chrome_extension_inspect`


## chrome-web-store

### The publisher account is missing something the Web Store requires

Matches: `PUBLISHER_CONDITION_NOT_MET|NO_TWO_FACTOR_AUTH`

The Chrome Web Store refuses publishing actions until the publisher account meets its requirements. NO_TWO_FACTOR_AUTH means the Google Account has no 2-Step Verification.

- Turn on 2-Step Verification: https://myaccount.google.com/signinoptions/two-step-verification
- Open the Developer Dashboard's publisher settings and resolve anything else it lists (the error's help links point there)
- Tool: `chrome_web_store`

### The Chrome Web Store rejected the uploaded package

Matches: `INVALID_PACKAGE|PKG_MANIFEST_PARSE_ERROR|Could not parse manifest\.json file from uploaded zip archive`

The upload failed the store's package checks. PKG_MANIFEST_PARSE_ERROR means it found no parsable manifest.json at the root of the zip, typically because the zip wraps the extension in a folder.

- chrome_extension_inspect action=inspect path=<zip> target=web-store
- Rebuild with chrome_extension_package action=zip path=<the folder that holds manifest.json>
- Raise the manifest version: an upload must be newer than the last one
- Tool: `chrome_extension_package`

### The Web Store item cannot be changed right now

Matches: `NOT_UPDATEABLE`

Google's documentation lists this reason without describing it. In practice an item is locked while a submission is in review, or after a takedown.

- chrome_web_store action=status: look for a submitted revision in PENDING_REVIEW, or takenDown
- Wait for the review, or cancel the submission in the Developer Dashboard, then retry
- Tool: `chrome_web_store`

### The upload's manifest has a key the store does not accept

Matches: `key field is not allowed in manifest`

The Web Store keeps one key per item and assigns the ID itself. Developers report this rejection on a first upload whose manifest carries a `key`, and on updates whose key is not the item's. Google's documentation does not state the rule.

- Build the upload without it: chrome_extension_package action=zip strip_key=true (your source keeps the key for unpacked installs)
- To develop with the store's ID, copy the key from chrome_web_store action=status into the development manifest
- Tool: `chrome_extension_package`

### Google refused the Chrome Web Store credentials

Matches: `Google OAuth token request failed \(\d+\): invalid_(?:grant|client)`

invalid_grant means the refresh token is expired or revoked (or, for a service account, that the signed request was rejected: a deleted key or a wrong clock). Refresh tokens from a Google Cloud project whose OAuth consent screen is External and still in Testing expire after 7 days, which is exactly the setup the Web Store API guide walks through. invalid_client means the client ID or secret is wrong.

- Publish the OAuth consent screen (In production) and create a new refresh token, or
- Switch to a service account: add its email in the Developer Dashboard's Account section, then chrome_web_store action=configure service_account_key_path=<json>
- chrome_web_store action=auth_status shows which variables or key file are in use
- Tool: `chrome_web_store`

### Chrome Web Store API access is not set up

Matches: `Chrome Web Store credentials:|No Chrome Web Store (?:publisher|credentials|item)`

The tool needs a publisher ID, an item ID and either a service account JSON key or an OAuth client ID, client secret and refresh token. It reads secrets from a key file or from environment variables present when the MCP server started; it never takes them as arguments.

- chrome_web_store action=auth_status to see what is missing
- chrome_web_store action=configure publisher_id=<UUID> item_id=<32 letters> service_account_key_path=<json>, or export CWS_CLIENT_ID, CWS_CLIENT_SECRET and CWS_REFRESH_TOKEN and restart the server
- Tool: `chrome_web_store`
