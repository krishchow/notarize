---
name: chrome-extension
description: Install and distribute Chrome extensions — loading an unpacked extension on a Mac, why a self-signed .crx does not install on macOS or Windows (CRX_REQUIRED_PROOF_MISSING), extension IDs and the manifest key, building the Chrome Web Store upload zip, the Chrome Web Store API (status, upload, publish), Public / Unlisted / Private visibility and review. Use whenever someone wants to install, package, sign, publish or share a Chrome (or Chromium, Brave, Edge) extension, asks whether signing would make installing easier, or hits a "Load unpacked" or Web Store upload error.
---

# Chrome extension distribution

You have the **`notarize` MCP server**. Four of its tools are for Chrome extensions: `chrome_extension_inspect`, `chrome_extension_package`, `chrome_extension_install` and `chrome_web_store`. They need no Apple account, and all but `chrome_extension_install` work on any platform.

## The answer people are looking for

**Signing an extension yourself does not make it installable on a Mac.** Google's documentation is plain about it: "Windows and Mac installs must come from Chrome Web Store", and "As of Chrome 44, no external installs are allowed from a path to a local CRX file on Mac OS". A `.crx` you sign carries only your signature; Chrome wants a second proof from the Web Store's own key and rejects the file with `CRX_REQUIRED_PROOF_MISSING`. There is no certificate to buy and no notarization step that changes this.

So on macOS there are two ways to get an extension into Chrome, and one that only applies elsewhere:

| Route | Who can install | Review | Updates | Use it when |
|---|---|---|---|---|
| **Unpacked** (Load unpacked) | Whoever has the folder and does it by hand, per browser profile | None | Rebuild the folder, press the reload arrow on the card | Your own machines, development, a tool tied to something running locally |
| **Chrome Web Store, Private** | Trusted testers listed in your dashboard account, plus Google Groups you own | Same review as Public | Automatic | A few known people |
| **Chrome Web Store, Unlisted** | Anyone with the item's URL; not searchable | Same review as Public | Automatic | A wider audience you hand a link to |
| **Chrome Web Store, Public** | Everyone | Review | Automatic | A product |
| **Self-signed CRX** | Linux users (self-hosted over HTTPS with an update manifest), and managed machines through enterprise policy | None | Your `update_url` | Linux, or an IT-managed fleet. **Not** a Mac or Windows install route |

"All visibility settings have the same policy requirements and will go through the same review process" (Google). Private is not a way around review.

Say this to the user before building anything. Then ask which route they want.

## What review means

- Every upload you publish is reviewed, new item or update. "For most extensions, review is completed within a few days, but it can take up to a few weeks."
- What lengthens it, per Google's review-process page: new developers and new extensions, significant code changes, **broad host permissions** (`<all_urls>`, `*://*/*`, `https://*/*`), **sensitive execution permissions** (`tabs`, `downloads`; `cookies` and `webRequest` together with host access), and a lot of code or hard-to-read code. Obfuscated code is not allowed. `debugger` is not named on that page; treat it as at least as sensitive.
- Manifest V3 forbids **remotely hosted code**: everything that executes must be inside the package.
- A reviewer, and afterwards every user, can read every file in the package.

`chrome_extension_inspect action=inspect path=… target=web-store` reports each of these for a folder or zip before you upload.

## Secrets cannot be baked into a published build

A published extension is a zip anyone can download and unzip. A pairing secret, API key or token compiled into it is public the moment it ships, and it is the same value for every user. This is the usual reason a locally paired tool cannot simply "go on the store":

- An extension that talks to a service on the user's own machine with a per-install secret must obtain that secret **at run time** (the user pastes it, scans it, or the extension fetches it from localhost after a user gesture) and keep it in `chrome.storage`, not in its source.
- A build that reads a secret from a generated file (a `.env`, a `config.json` written by a setup script) is an unpacked-only build. `chrome_extension_package action=zip` leaves out dotfiles and `.pem` files, and `inspect` warns about dotfiles in a package, but neither can recognise a secret inside your JavaScript. Check the bundle yourself.
- The signing key (`.pem`) is a secret of a different kind: whoever holds it can sign as your extension. It never belongs inside the extension folder.

## Extension IDs and the `key`

An extension's ID is the first 32 hex characters of the SHA-256 of its DER public key, with the digits `0-f` written as `a-p`.

- **Web Store item**: the store holds the key and assigns the ID. `chrome_web_store action=status` returns that key as `manifest_key`.
- **Unpacked, with `"key"` in manifest.json**: the ID follows from the key, the same on every machine. This is how to keep a stable ID (for native messaging hosts, `externally_connectable`, OAuth redirect URLs, or anything else that names the extension).
- **Unpacked, without `key`**: Chrome assigns an ID you do not control; it can differ between machines and folders.
- **CRX**: the ID comes from the signing key, whatever the manifest says.

To pin an ID: `chrome_extension_package action=generate_key output_path=<a .pem outside the extension folder>` (confirm), then add the returned `manifest_key` to manifest.json as `"key"`. To use the store's ID in development, put the store's key in the development manifest. To read any ID: `chrome_extension_inspect action=id` with a folder, manifest.json, .zip, .crx, .pem, or a pasted key.

A `key` in a package you upload to the store is a known source of rejections ("key field is not allowed in manifest", reported by developers on first uploads and on key mismatches; Google's documentation does not state the rule). Build the upload with `strip_key=true` unless the key is the item's own.

## Workflows

### Install on this Mac (unpacked)

1. `chrome_extension_inspect action=inspect path=<folder> target=unpacked`. The folder is the one that directly holds manifest.json; for a bundler that is its output folder. Fix every ✗.
2. `chrome_extension_install path=<folder>` (confirm). It copies the folder path to the clipboard, opens `chrome://extensions` in a new tab, reads whether Developer mode is already on, and returns the remaining steps.
3. Give the user those steps exactly. They are: turn on **Developer mode** if it is off; click **Load unpacked**; press Cmd+Shift+G, paste, Return, Select. Nothing can click these for them, and you should not try to script the browser UI.

Things to know and say:
- The `--load-extension` command-line flag was removed from Google Chrome 137 and later. It still works in Chromium and Chrome for Testing, which is what automated tests should use.
- Dragging the folder onto the extensions page is widely reported to work, but Google documents only Load unpacked. Offer it as a shortcut, not as the instruction.
- The first run makes macOS ask whether the calling app may control the browser. If the user declines, the tool says so and the steps start with typing `chrome://extensions`.
- An unpacked extension survives restarts. After rebuilding, the user presses the reload arrow on its card.
- `browser=` picks Chrome Beta, Canary, Chromium, Brave or Edge. The steps are the same; only Google Chrome was checked against Google's documentation.

### Publish through the Chrome Web Store

Things only the human can do, with the values to bring back:
- **Register** as a Chrome Web Store developer (one-time fee) and turn on 2-Step Verification on the Google Account; publishing is refused without it.
- **Create the item**: upload the first zip in the Developer Dashboard. The API cannot create items. Bring back the item's 32-letter ID.
- **Choose visibility** (Public, Unlisted, Private) and fill in the listing and privacy tabs in the dashboard. **The API cannot choose the audience**: it publishes with whatever visibility the dashboard holds. For Private, list trusted testers in the dashboard's account settings.
- **Publisher ID**: the UUID in the dashboard's Publisher settings.
- **Credentials**, one of:
  - a **service account** (preferred for automation): create it in Google Cloud, enable the Chrome Web Store API in that project, add its email in the dashboard's Account section (one service account per publisher; it gets the whole publisher), and download a JSON key. Bring back the key file's path.
  - an **OAuth client + refresh token**, following Google's "Use the Chrome Web Store API" guide. Export `CWS_CLIENT_ID`, `CWS_CLIENT_SECRET` and `CWS_REFRESH_TOKEN` where the MCP server starts. A consent screen left in *Testing* issues refresh tokens that die after 7 days.

Never ask for, paste or pass the secret values. `chrome_web_store action=configure` takes the key file's **path** or the **names** of environment variables.

Then:
1. `chrome_web_store action=configure publisher_id=… item_id=… service_account_key_path=…` (confirm). `action=auth_status` shows what is configured without a network call.
2. `chrome_extension_package action=zip path=<folder>` (add `strip_key=true` if the manifest has a development key). Read its findings.
3. `chrome_web_store action=upload path=<zip>` (confirm, destructive). The manifest version must be higher than the last upload. A slow upload returns a background job and a Monitor command; start the Monitor rather than waiting.
4. `chrome_web_store action=publish` (confirm, destructive): submits the draft for review. `publish_type=staged` holds the approved version until you publish again.
5. `chrome_web_store action=status` to follow it: `PENDING_REVIEW`, then `PUBLISHED` or `PUBLISHED_TO_TESTERS`, or `REJECTED`.

The tool uses the v2 API (`chromewebstore.googleapis.com`). The older v1.1 API let a publish call choose `trustedTesters`; v2 removed that, and v1.1 shuts down on 2027-06-30.

### Build a CRX (Linux or managed machines only)

`chrome_extension_package action=crx path=<folder or zip> key_path=<.pem>` (confirm) writes a CRX3 and verifies it. `chrome_extension_inspect` on any `.crx` shows who signed it and whether the Web Store did. Do not offer this as an answer to "how do I install it on my Mac".

## Plan + confirm

As everywhere in this server: a tool that changes something returns a PREVIEW and a `confirm_token` first. Show the preview, then repeat the identical call with the token once the user has agreed. Here that covers creating or replacing a file, generating a key, signing a CRX, opening the browser and writing the clipboard, saving a profile, uploading and publishing. Uploads, publishes and launching a supplied helper are marked destructive and are never auto-confirmed under the `safe` policy. Keep symlink targets inside the extension folder.

## When something fails

Chrome's load errors ("Manifest file is missing or unreadable", "Filenames starting with "_" are reserved", "Could not load …"), `CRX_REQUIRED_PROOF_MISSING`, and the Web Store API's reasons (`PUBLISHER_CONDITION_NOT_MET`, `INVALID_PACKAGE`, `NOT_UPDATEABLE`, OAuth `invalid_grant`) are in the error catalog (`notarize://catalog/errors`) with fixes. Tool results quote the matching entry.

## What was checked, and what was not

Checked against Google's documentation on 2026-12-26: the Web Store-only rule for macOS and Windows, the Load unpacked steps, visibility and review, the v2 API's endpoints, request and response fields and error format, the service-account and OAuth setup, the Manifest V2 timeline, and the removal of `--load-extension` (announced on the chromium-extensions list). The CRX3 format was checked by verifying the signatures of a package downloaded from the Web Store.

Not confirmed by Google's documentation, and worded as such in tool output: the `CRX_REQUIRED_PROOF_MISSING` text itself (it comes from developer reports; the documentation states the rule, not the error); drag-and-drop of a folder onto `chrome://extensions`; the exact rule for a `key` in an uploaded manifest; what `NOT_UPDATEABLE` covers; how much longer `debugger` makes review; and the conditions under which enterprise policy installs a self-hosted CRX on macOS. No call was made to the Web Store API with real credentials while building these tools.
