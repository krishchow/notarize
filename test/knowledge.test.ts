import { describe, expect, it } from "vitest";
import {
  CERTIFICATE_TYPES,
  classifyAscCertificateType,
  classifyCertificateName,
  teamIdFromCertName,
} from "../src/knowledge/certificate-types";
import {
  CAPABILITY_SHORTHANDS,
  ENTITLEMENT_PRESETS,
  ENTITLEMENTS,
  entitlementInfo,
} from "../src/knowledge/entitlements";
import { ERROR_CATALOG, matchKnownErrors } from "../src/knowledge/error-catalog";
import { PRIVACY_RESOURCES } from "../src/knowledge/privacy-keys";
import { currentSdkRequirement } from "../src/knowledge/sdk-requirements";
import { certTypesForProfile, TARGET_IDS, TARGETS } from "../src/knowledge/targets";

describe("knowledge base consistency", () => {
  it("explains a missing Apple documentation cache entry", () => {
    expect(
      matchKnownErrors(
        "Apple platform context: document is not cached; run apple_docs action=fetch with the same URL first.",
      ).map((e) => e.id),
    ).toContain("apple-platform-context");
  });
  it("explains missing feedback cache state", () => {
    expect(
      matchKnownErrors(
        "TestFlight feedback: report is not cached; sync this app and feedback kind first.",
      ).map((e) => e.id),
    ).toContain("tf-feedback-state");
  });
  it("has unique ids/keys", () => {
    const uniq = (xs: string[]) => new Set(xs).size === xs.length;
    expect(uniq(ERROR_CATALOG.map((e) => e.id))).toBe(true);
    expect(uniq(ENTITLEMENTS.map((e) => e.key))).toBe(true);
    expect(uniq(CERTIFICATE_TYPES.map((c) => c.id))).toBe(true);
    expect(uniq(PRIVACY_RESOURCES.map((p) => p.id))).toBe(true);
  });

  it("targets reference known certificate types", () => {
    const ids = new Set(CERTIFICATE_TYPES.map((c) => c.id));
    for (const id of TARGET_IDS) {
      const t = TARGETS[id];
      expect(t.id).toBe(id);
      for (const c of t.certificates) for (const alt of c.alternatives) expect(ids.has(alt)).toBe(true);
    }
  });

  it("presets and shorthands only use catalogued or well-formed keys", () => {
    for (const p of ENTITLEMENT_PRESETS)
      for (const k of Object.keys(p.entitlements)) expect(entitlementInfo(k), k).toBeDefined();
    for (const v of Object.values(CAPABILITY_SHORTHANDS))
      for (const k of Object.keys(v)) expect(k.startsWith("com.apple.")).toBe(true);
  });

  it("classifies certificate names and ASC types", () => {
    expect(classifyCertificateName("Developer ID Installer: X (ABCDE12345)")?.id).toBe(
      "developer-id-installer",
    );
    expect(classifyCertificateName("3rd Party Mac Developer Installer: X (ABCDE12345)")?.id).toBe(
      "mac-installer-distribution",
    );
    expect(classifyCertificateName("iPhone Distribution: X (ABCDE12345)")?.id).toBe(
      "ios-distribution-legacy",
    );
    expect(classifyAscCertificateType("DISTRIBUTION")?.id).toBe("apple-distribution");
    expect(teamIdFromCertName("Apple Development: a@b.c (QWERTY1234)")).toBe("QWERTY1234");
    expect(certTypesForProfile("MAC_APP_DIRECT")).toContain("DEVELOPER_ID_APPLICATION_G2");
    expect(certTypesForProfile("IOS_APP_STORE")).toContain("DISTRIBUTION");
  });

  it("explains a no-devices archive failure instead of repeating -allowProvisioningUpdates", () => {
    const log = [
      "error: No profiles for 'com.absurdism.radarrconnect' were found: Xcode couldn't find any iOS App Development provisioning profiles matching 'com.absurdism.radarrconnect'.",
      "error: Your team has no devices from which to generate a provisioning profile. Connect a device to use or manually add device IDs in Certificates, Identifiers & Profiles.",
    ].join("\n");
    const ids = matchKnownErrors(log).map((m) => m.id);
    expect(ids).toContain("xc-no-devices");
    expect(ids).not.toContain("xc-no-profile");
    expect(matchKnownErrors(log)[0].fix.join("\n")).toMatch(/signing_style=manual/);
  });

  it("matches representative real-world error messages", () => {
    const cases: [string, string][] = [
      [
        "The operation failed because Developer Mode is disabled. (com.apple.dt.CoreDeviceError error 10005)",
        "debug-evidence-unavailable",
      ],
      [
        "Debug target mismatch: crash report app identity does not match the selected target.",
        "debug-target-mismatch",
      ],
      [
        "Debug session invalid: capture is already running; use status/cancel first.",
        "debug-session-invalid",
      ],
      ["/x/App.app: errSecInternalComponent", "errSecInternalComponent"],
      [
        "The request cannot be completed because this tester has no installable builds.: Tester has no installable build.",
        "tf-no-installable-build",
      ],
      [
        "Authentication failed: Make sure a bearer token was provided, it is properly configured and signed, and it has not expired.",
        "xc-api-auth",
      ],
      [
        'App.app: ambiguous (matches "Developer ID Application: X" and "Developer ID Application: X")',
        "ambiguous-identity",
      ],
      ["App.app: resource fork, Finder information, or similar detritus not allowed", "detritus"],
      ["The binary is not signed with a valid Developer ID certificate.", "notary-not-developer-id"],
      ["execution error: Not authorized to send Apple events to Finder. (-1743)", "dmg-finder-automation"],
      [
        'CloudKit query for App.app (2/abc) failed due to "Record not found".\nThe staple and validate action failed! Error 65.',
        "staple-error-65",
      ],
      [
        'error: No signing certificate "Mac Development" found: No "Mac Development" signing certificate matching team ID',
        "xc-no-certificate",
      ],
      [
        "ITMS-90189: Redundant Binary Upload. You've already uploaded a build with build number '7'",
        "itms-90189",
      ],
      ["ITMS-91053: Missing API declaration - Your app's code references one or more APIs", "itms-91053"],
      ["“Example” is damaged and can’t be opened. You should move it to the Trash.", "gk-damaged"],
      ["Apple could not verify “Example” is free of malware that may harm your Mac", "gk-unverified"],
    ];
    for (const [text, id] of cases)
      expect(
        matchKnownErrors(text).map((m) => m.id),
        text,
      ).toContain(id);
  });

  it("matches Chrome extension and Chrome Web Store failures", () => {
    const cases: [string, string][] = [
      ["invalid-publisher: valid token, but no corresponding publisher", "package-distribution"],
      ["Failed to load extension\nError: Manifest file is missing or unreadable", "chrome-manifest-missing"],
      [
        "Manifest is not valid JSON. Line: 12, column: 3, Trailing comma not allowed.",
        "chrome-manifest-invalid-json",
      ],
      [
        "Required value 'version' is missing or invalid.\nCould not load manifest.",
        "chrome-manifest-required-value",
      ],
      ["Cannot install extension because it uses an unsupported manifest version.", "chrome-manifest-v2"],
      [
        'Cannot load extension with file or directory name _metadata. Filenames starting with "_" are reserved for use by the system.',
        "chrome-reserved-filename",
      ],
      ["Could not load icon 'icons/icon16.png' specified in 'icons'.", "chrome-file-not-loaded"],
      ["Could not load javascript 'content.js' for script.", "chrome-file-not-loaded"],
      ["Localization used, but default_locale wasn't specified in the manifest.", "chrome-locale"],
      ["Package is invalid: 'CRX_REQUIRED_PROOF_MISSING'.", "crx-required-proof-missing"],
      ["Package is invalid: 'CRX_HEADER_INVALID'.", "crx-header-invalid"],
      [
        "execution error: Not authorized to send Apple events to Google Chrome. (-1743)",
        "chrome-automation-denied",
      ],
      [
        "Chrome extension package: not a readable zip archive (no end-of-central-directory record).",
        "chrome-extension-package",
      ],
      ["Chrome extension key: manifest.json has no key, so nothing fixes its ID.", "chrome-extension-key"],
      [
        '"reason": "PUBLISHER_CONDITION_NOT_MET", "violations": [{ "type": "NO_TWO_FACTOR_AUTH" }]',
        "cws-publisher-condition",
      ],
      [
        "Chrome Web Store API POST /upload/v2/publishers/p/items/i:upload failed (400 INVALID_PACKAGE): The uploaded package was invalid. [PKG_MANIFEST_PARSE_ERROR: Could not parse manifest.json file from uploaded zip archive.]",
        "cws-invalid-package",
      ],
      [
        "Chrome Web Store API POST /v2/publishers/p/items/i:publish failed (400 NOT_UPDATEABLE): …",
        "cws-not-updateable",
      ],
      [
        "An error occurred: Failed to process your item. key field is not allowed in manifest.",
        "cws-key-not-allowed",
      ],
      [
        "Google OAuth token request failed (400): invalid_grant: Token has been expired or revoked.",
        "cws-oauth-invalid-grant",
      ],
      ["No Chrome Web Store publisher configured.", "cws-credentials"],
      [
        "Chrome Web Store credentials: CWS_REFRESH_TOKEN is not set in the server's environment.",
        "cws-credentials",
      ],
    ];
    for (const [text, id] of cases)
      expect(
        matchKnownErrors(text).map((m) => m.id),
        text,
      ).toContain(id);
    // The Chrome entry, not the DMG one, answers an Automation refusal when the tool asks for its own source.
    expect(
      matchKnownErrors("Not authorized to send Apple events to Google Chrome. (-1743)", [
        "chrome-extension",
      ]).map((m) => m.id),
    ).toEqual(["chrome-automation-denied"]);
    // None of them fires on ordinary Apple tool output.
    for (const apple of [
      "App.app: errSecInternalComponent",
      "ITMS-90189: Redundant Binary Upload.",
      "The binary is not signed with a valid Developer ID certificate.",
    ])
      expect(matchKnownErrors(apple).filter((m) => m.source.startsWith("chrome"))).toEqual([]);
  });

  it("finds the SDK requirement in force on a date", () => {
    expect(currentSdkRequirement(new Date("2025-06-01"))?.minXcode).toBe("16.0");
    expect(currentSdkRequirement(new Date("2026-10-01"))?.minXcode).toBe("26.0");
    expect(currentSdkRequirement(new Date("2020-01-01"))).toBeUndefined();
  });
});
