import { appDebuggingTool } from "./app-debugging";
import { appleDocsTool } from "./apple-docs";
import { appleFeatureContextTool } from "./apple-features";
import { applePlatformContextTool } from "./apple-platform";
import { ascApiTool, ascAppsTool, ascBuildsTool } from "./asc-apps";
import {
  ascAuthTool,
  ascBundleIdsTool,
  ascCertificatesTool,
  ascDevicesTool,
  ascProfilesTool,
} from "./asc-signing";
import { distributionChecklistTool } from "./checklist";
import {
  chromeExtensionInspectTool,
  chromeExtensionInstallTool,
  chromeExtensionPackageTool,
} from "./chrome-extension";
import { chromeWebStoreTool } from "./chrome-web-store";
import { ciConfigTool } from "./ci";
import { detectProjectTool } from "./detect-project";
import { crashReportsTool, devicesTool, jobsTool, privacyTool, systemLogsTool } from "./diagnostics";
import { doctorTool } from "./doctor";
import { entitlementsTool } from "./entitlements";
import { gatekeeperTool, quarantineTool } from "./gatekeeper";
import { inspectBinaryTool, inspectCodeSignatureTool, signingIdentitiesTool } from "./inspect";
import { keychainTool } from "./keychain";
import { notarizeAndStapleTool, notaryTool, stapleTool } from "./notary";
import { npmRegistryTool } from "./npm-registry";
import { packageTool } from "./package";
import { packageBuildTool } from "./package-build";
import { packageCiTool } from "./package-ci";
import { packageInspectTool } from "./package-inspect";
import { packageVerifyTool } from "./package-verify";
import { provisioningProfilesTool } from "./provisioning";
import { pypiRegistryTool } from "./pypi-registry";
import { resignTool, signTool } from "./signing";
import { appStoreTool, testflightTool } from "./store";
import { testflightFeedbackTool } from "./testflight-feedback";
import type { ToolDef } from "./types";
import { uploadBuildTool } from "./upload";
import { xcodeTool } from "./xcode";

export const allTools: ToolDef<any>[] = [
  packageInspectTool,
  packageBuildTool,
  packageVerifyTool,
  npmRegistryTool,
  pypiRegistryTool,
  packageCiTool,
  // discovery & diagnostics
  doctorTool,
  applePlatformContextTool,
  appleDocsTool,
  appleFeatureContextTool,
  detectProjectTool,
  distributionChecklistTool,
  signingIdentitiesTool,
  inspectCodeSignatureTool,
  inspectBinaryTool,
  entitlementsTool,
  provisioningProfilesTool,
  gatekeeperTool,
  quarantineTool,
  systemLogsTool,
  crashReportsTool,
  privacyTool,
  devicesTool,
  appDebuggingTool,
  jobsTool,
  // keychain, signing, packaging, notarization
  keychainTool,
  signTool,
  resignTool,
  packageTool,
  notaryTool,
  stapleTool,
  notarizeAndStapleTool,
  // App Store Connect / developer portal
  ascAuthTool,
  ascBundleIdsTool,
  ascCertificatesTool,
  ascDevicesTool,
  ascProfilesTool,
  ascAppsTool,
  ascBuildsTool,
  ascApiTool,
  // build, upload, TestFlight, App Store, CI
  xcodeTool,
  uploadBuildTool,
  testflightTool,
  testflightFeedbackTool,
  appStoreTool,
  ciConfigTool,
  // Chrome extensions: inspect, package, install unpacked, Chrome Web Store
  chromeExtensionInspectTool,
  chromeExtensionPackageTool,
  chromeExtensionInstallTool,
  chromeWebStoreTool,
];
