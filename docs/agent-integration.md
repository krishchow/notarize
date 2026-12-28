# Agent integration guide

How to drive the `notarize` MCP server from an agent (Claude Code or any MCP client), interactively or unattended.

## Installing

| Mode | How | Notes |
|---|---|---|
| Claude Code plugin (recommended) | `/plugin marketplace add krishchow/notarize` → `/plugin install notarize@notarize` | Installs the skill and the MCP server. `.claude-plugin/plugin.json` runs `npx -y notarize-mcp@<plugin version>`. |
| Any MCP client | `{"command": "npx", "args": ["-y", "notarize-mcp"]}`, or `claude mcp add notarize -- npx -y notarize-mcp` | The npm package is the server alone. Skill content is also available as `notarize://guides/*` resources and MCP prompts. |
| Developing this repo | `pnpm build`, then `claude mcp add notarize -- node "$PWD/dist/notarize-mcp.js"` | `dist/` is build output and isn't committed. The repo deliberately has **no root `.mcp.json`**. |

Run the server **on the Mac that has the signing identities**. On Linux and cloud agents only App Store Connect and file-inspection tools work. For signing there, generate a CI workflow with `ci_config` and run it on a macOS runner.

## Where requests go
The server runs locally (stdio, started by the plugin with `npx`). App Store Connect calls go directly from it to `api.appstoreconnect.apple.com`, authenticated with a short-lived ES256 token signed locally with the `.p8`; no other server sits in between. Notarization uses `xcrun notarytool`, which talks to Apple itself.

## The confirm contract

Every tool that changes something — files, keychain, Apple account, uploads — works in two calls:

1. Call it normally. The result is a **preview**:
   ```json
   { "status": "preview", "title": "...", "destructive": false,
     "steps": [{ "description": "...", "command": "codesign --force ..." }],
     "warnings": [], "confirm_token": "lq3k…", "confirm_token_expires_in_seconds": 600 }
   ```
   Nothing has changed yet.
2. Once the user has authorized the action, repeat the call with **identical arguments** plus `confirm_token`. Explicit advance approval counts when the preview matches its scope. Present the preview as an update and proceed without another approval question. For example, “Upload this build to TestFlight; proceed without asking again” covers that build's upload to the agreed app/account; it does not cover adding testers, review submission or release. Ask again when scope expands, authorization is unclear, or a material new risk appears. Preparing an upload is not authorization to upload.
   - Any changed argument, another tool, or an expired token gives a new preview with `isError: true` and the reason.
   - `destructive: true` marks irreversible or account-affecting actions:
     - revoke, delete, expire;
     - uploads, review submissions, releases (including `chrome_web_store` upload and publish);
     - raw `asc_api` writes;
     - device registration (it uses a yearly slot);
     - profile regeneration;
     - resetting TCC permissions for all apps.

   These require explicit approval, which may be given in advance for the specific action. A fresh preview after token expiry or argument changes still needs a scope check, but an unchanged authorization need not be repeated.

Tokens are HMACs held in the server process's memory, so they die when the server restarts.

Prepare independent read-only checks and related previews before asking for approval, and present the concrete plans together where possible. Reuse metadata/testing preferences the user already supplied. Check completion from Apple rather than inferring it from a mutation's name: `add_testers` adds membership, a successful upload still needs processing, and `APP_GROUPS` enablement does not assign containers. No workflow shortcut should bypass `withConfirmation` or change the user's auto-confirm policy.

## Local app debugging

For installed runtime failures, use `app_debugging` and the [app debugging guide](app-debugging.md), also served as `notarize://guides/app-debugging`. Select an explicit Mac, physical iPhone/iPad, or simulator target before probing/capture. This workflow needs no Apple account. Physical devices prefer supported installed libimobiledevice live logging; `action=setup` inspects the optional dependency and `install=true` previews installation through existing Homebrew. Default `log_scope=app-related` includes system records mentioning the bundle ID; `process` scope captures only the known app process. Apple stored-log snapshots remain selectable with `backend=apple`: reproduce first, then collect the recent window; administrator authorization may be required. Console-import remains a manual fallback. Host `system_logs` and `crash_reports` results must never be attributed to a phone or simulator.

Captures, imports, reproduction markers, cancellation, and app relaunch use the existing preview/confirm contract. A bounded capture returns its session ID, job ID and Monitor command. `app_debugging action=status` exposes readiness and durable evidence; `resume` creates a newly authorized capture segment after capability checks. See the guide for limits, provenance, retention and backend verification status.

## Preflight: `skills/setup/scripts/setup.mjs`

A zero-dependency Node (≥22.13) script that skills and CI can run before any notarize work. `check`, the default, is read-only. It prints a single JSON object `{schema: 1, ready, resolved, checks[], next_steps[]}` and exits 0 when ready, 1 when not ready, or 2 on bad input. Each check has a stable `id` (`asc_key_id`, `asc_issuer_id`, `p8_path`, `p8_readable`, `p8_mode`, `team_id`, `persisted_shell`, `persisted_profile`, …), a `status` of `ok`/`warn`/`fail`, and a `fix`. `--online` adds one authenticated `GET /v1/apps`. `plan` / `apply` mirror the confirm contract: `plan` lists `actions[]` and changes nothing, and `apply` with the same arguments performs them. The actions install the `.p8` at mode 600, write a marked `~/.zshrc` block and save a profile. The script resolves credentials in exactly the server's order, and never reads key material from arguments or prints it.

## Unattended runs: `NOTARIZE_MCP_AUTO_CONFIRM`

| Value | Behaviour |
|---|---|
| unset / `0` / `false` | Always preview (default, interactive) |
| `1` / `true` / `safe` | Auto-run **non-destructive** actions: signing, packaging, notarization submit/staple, keychain imports, writing generated files. Destructive actions still return a preview. |
| `sign,package,notary:submit,staple` | Auto-run only the listed tools or `tool:action` pairs. Listing an action is an explicit opt-in, so it runs even if destructive (e.g. `upload_build`). |
| `all` | Auto-run everything. Only for throwaway accounts or test fixtures. |

Auto-confirmed results include `data.auto_confirmed: true` and a summary prefix.

Before `0.2`, `1` meant "everything". It now means `safe`.

## Long-running work: jobs and the Monitor

Several operations take minutes to hours: notarization, `xcodebuild` archive/export, uploads, App Store Connect build processing, and signing very large bundles. These tools wait for a while in the foreground (90s for notarization and build processing, `max_wait_seconds` to override), then return:

```json
{ "status": "running", "job_id": "job_1a2b3c4d", "submission_id": "…",
  "monitor": { "tool": "Monitor", "command": "node …/notarize-mcp.js watch-job job_1a2b3c4d --state-dir …",
               "description": "Notarize + staple Example.app", "timeout_ms": 1800000,
               "fallback_command": "node …/notarize-mcp.js watch-notarization <submission-id>" } }
```

**Claude Code:**
1. Start `Monitor({command, description, timeout_ms: 1800000})` and keep working. Each line it emits is one notification.
2. When it exits, call `jobs action=status job_id=…` for the full result.
3. Monitors expire after 30 minutes. If one expires without a final line, start it again; that is not a failure.

**Other clients:** call `jobs action=status job_id=… wait_seconds=600` repeatedly, or run the watcher in a background shell.

### Watcher CLI
| Command | Output | Exit codes |
|---|---|---|
| `notarize-mcp watch-job <id> [--state-dir DIR] [--interval S] [--max-minutes N]` | One line per status/progress change, then a final `SUCCEEDED` / `FAILED` / `LOST` line | 0 succeeded · 1 failed (incl. notarization Invalid) · 2 not found / usage · 3 lost (server stopped) · 4 max time reached |
| `notarize-mcp watch-notarization <submission-id> [--keychain-profile P] [--profile P]` | Polls Apple every 30s | 0 Accepted · 1 Invalid/Rejected (prints top issues) · 2 error · 4 max time |

### State files
Each job is mirrored to `<state dir>/<job_id>.json`. The state dir is `NOTARIZE_MCP_STATE_DIR`, default `~/Library/Logs/notarize-mcp/jobs`. The file is written atomically, mode 0600, with a heartbeat every 30s.

```ts
{ id, name, description, status: "running"|"succeeded"|"failed"|"cancelled",
  resultIsError?: boolean,   // finished but failed (e.g. notarization Invalid)
  startedAt, endedAt?, updatedAt, pid, progress?, error?, summary?,
  meta: { submissionId?, path?, buildId?, … } }
```

### After a server restart
- `jobs action=list` shows jobs from previous sessions. A job that was still running when its server died, or whose heartbeat is older than 2 minutes, is reported as **LOST**.
- `jobs action=status job_id=…` on a lost notarization gives the recovery steps. Apple keeps processing the submission, so use `notary action=status submission_id=…` or the `watch-notarization` Monitor, then `staple`.
- `notary submit` and `notarize_and_staple` refuse to re-submit an artifact that a live job is already notarizing. The refusal returns that job's Monitor command; pass `force=true` only if the artifact really changed.
- State files older than 30 days are pruned.

## Things that block unattended runs (and how the server handles them)
| Problem | Handling |
|---|---|
| Keychain "codesign wants to use the key" dialog | `sign`/`resign` give the first `codesign` 45s (`NOTARIZE_MCP_CODESIGN_PROMPT_TIMEOUT` seconds), then abort with the fix: Always Allow, `security unlock-keychain`, or `security set-key-partition-list -S apple-tool:,apple:,codesign: …` |
| Locked login keychain / SSH session | `doctor` reports it |
| Xcode license not accepted / first-launch components missing | `doctor` reports `sudo xcodebuild -license accept` / `sudo xcodebuild -runFirstLaunch` |
| Human-only steps (enrolment, agreements, API key, app record, Developer ID certificate) | `distribution_checklist` lists them as `manual` items with click paths; re-run it after the human is done |

## Claude Code permissions
Allow the read-only tools so only real changes prompt. [`claude-settings.example.json`](claude-settings.example.json) is generated from the tool list. Merge it into `.claude/settings.json`.

Tools such as `entitlements`, `gatekeeper` or `jobs` are marked mutating because one of their actions can change things. Their read actions still run without a token; leave them prompting, or allow them if the preview step is enough for you.

## Network access
Sandboxed or proxied environments must allow:

| Host | Used by |
|---|---|
| `api.appstoreconnect.apple.com` | App Store Connect API (all `asc_*`, `testflight`, `app_store`) |
| `appstoreconnect.apple.com` | notarytool (notary service) |
| `timestamp.apple.com` | `codesign --timestamp` |
| `ocsp.apple.com`, `crl.apple.com` | certificate revocation checks |
| `api.apple-cloudkit.com` | stapler / Gatekeeper ticket lookup |
| `contentdelivery.itunes.apple.com` | altool uploads |
| `www.apple.com/certificateauthority` | `keychain install_intermediates` |
| `oauth2.googleapis.com`, `chromewebstore.googleapis.com` | `chrome_web_store` only: Google's token endpoint and the Chrome Web Store API v2. The other Chrome extension tools make no network calls |
| the host in `NOTARIZE_MCP_FEEDBACK_ENDPOINT` (or `MCP_FEEDBACK_ENDPOINT`), if set | `submit_feedback`, after the user approves a report; at startup only on a machine that has filed one |

## Context budget
Tool definitions have a substantial context cost. Prefer clients that defer tool schemas (Claude Code tool search). Results are sent as a short summary plus structured JSON; the summary always comes first.

## Current platform feature guidance

Use the `apple-platform-context` skill or `notarize://guides/apple-platform-context` for new OS and hardware integrations. `apple_platform_context inspect` reads toolchain/project facts; `snapshot`, `apple_docs fetch`, and `apple_feature_context record` use the normal confirmation contract to save evidence. Documentation requests go directly to `developer.apple.com` without Apple account credentials; allow this host in restricted networks. Fetch is exact-page retrieval with bounded DocC JSON/Markdown parsing, not an exhaustive search service. Other connected MCP servers remain tools of the host agent.

Private state lives in `<jobs state directory>/apple-platform-context/`, honoring `NOTARIZE_MCP_STATE_DIR`. It holds project snapshots, source documents/revisions, and investigations; it persists until manually removed. Offline reads expose timestamps and hashes. Refresh failure preserves cached evidence. Re-inspect project context after toolchain or build-setting changes; cached fingerprints do not monitor project files. Comparison against documentation availability never certifies compilation, physical-device behavior, or beta release status.

## Package distribution

Read notarize://guides/package-distribution first. Pass absolute paths. Source inspection reads manifests, configuration and filenames without invoking the project. The exact file list comes from inspecting a built archive. Use the package directory as path on registry calls even when artifacts are outside the repository. Keep the full artifact list for reconciliation.

| Tool | Typical inputs |
|---|---|
| package_inspect | path to a tree or a single archive |
| package_build | path, manager, optional build_script |
| package_verify | path, artifacts, destination, optional imports, published=true after release |
| npm_registry | action, path, name, artifacts, tag, optional stage_id |
| pypi_registry | action, path, name, destination, artifacts, account and uploader for local publication |
| package_ci | action, path, workflow, targets, repository and tag for dispatch |

For GitHub Packages (npm) or AWS CodeArtifact (npm and Python), pass a named [profile](../skills/package-distribution/references/private-registries.md) instead of destination, account or token arguments. The server contacts api.github.com and npm.pkg.github.com for GitHub or uses AWS CLI for STS, CodeArtifact endpoint discovery and asset checksums. Each publish preview binds the profile revision and identities. The AWS upload token is minted at execution. Private profiles reject staging and trusted publisher setup. package_ci generates public workflows only.

For public packages the server checks routing before lookup. Supply all relevant environment overrides to your MCP host. A host that filters out index settings can hide conflicts. The server uses registry.npmjs.org, pypi.org or test.pypi.org for metadata, the corresponding upload endpoints, and only the selected npm or Python file origin for verification. Registry fetches reject redirects, except the single hop GitHub Packages makes from a tarball download to its file store, which is requested without credentials. GitHub dispatch uses authenticated gh. Dependency installers can contact additional sources declared by the project.

For public packages use token_env for a variable name or demurely_ref for a keyring://service/account reference. Keep raw secrets and challenge URLs out of chat. Builds and smoke tests run with a replacement environment and temporary HOME. They are not sandboxes. Only run trusted code. Certificate bundle variables such as NODE_EXTRA_CA_CERTS and SSL_CERT_FILE pass through to subprocesses; proxy variables do not. Successful builds leave temporary artifacts for review. Archive inspection is bounded to 128 MiB per archive and 20,000 files. Keep a copy of the reviewed bytes outside temporary storage for later recovery.

Preview stage, approve, publish, workflow creation and dispatch independently. The safe policy requires confirmation for each. Changing artifacts, account, public credential, tag or destination invalidates publication approval. A Python account label must be verified by the operator. Granting the all policy or explicitly listing these actions permits unattended publication. Background jobs use the existing Monitor protocol. Sanitized release records in the jobs directory's releases subdirectory retain stage IDs and digests. After restart query status and verify before a retry. Existing workflows are never overwritten. Validation is a static review and cannot attest to GitHub environment protections or registry trust settings.
