import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { claudeSettingsExample, toolsMarkdown } from "../src/docs/tool-docs";
import { errorCatalogMarkdown, findSkillDir, guideTopics } from "../src/resources/index";
import { allTools } from "../src/tools/index";
import { connect, makeCtx } from "./helpers";

const skillDir = findSkillDir()!;

describe("skill + docs", () => {
  it("has a SKILL.md with frontmatter and working relative links", () => {
    const skill = readFileSync(join(skillDir, "SKILL.md"), "utf8");
    expect(skill).toMatch(/^---\nname: apple-distribution\ndescription: .{100,}\n---/);
    for (const [, link] of skill.matchAll(/\]\(((?:references)\/[^)#]+)\)/g)) {
      expect(existsSync(join(skillDir, link)), link).toBe(true);
    }
  });

  it("mentions every tool name that exists and no tool that doesn't", () => {
    const skill = readFileSync(join(skillDir, "SKILL.md"), "utf8");
    const names = new Set(allTools.map((t) => t.name));
    for (const core of [
      "doctor",
      "detect_project",
      "distribution_checklist",
      "notarize_and_staple",
      "jobs",
      "sign",
    ]) {
      expect(skill).toContain(core);
    }
    const referenced = [
      ...skill.matchAll(
        /`((?:asc_|notary|xcode|upload_|testflight|app_store|ci_|keychain|gatekeeper|privacy|system_logs|inspect_|entitlements|provisioning_|package|staple|resign|crash_reports|devices|quarantine|signing_)[a-z_]*)/g,
      ),
    ]
      .map((m) => m[1])
      .filter((r) => !r.endsWith("_") && !["notarytool", "xcodebuild", "xcodeproj"].includes(r));
    for (const r of referenced) expect(names.has(r), `SKILL.md references unknown tool ${r}`).toBe(true);
  });

  it("ships the setup skill and points apple-distribution at it", () => {
    const setup = readFileSync(join(skillDir, "..", "setup", "SKILL.md"), "utf8");
    expect(setup).toMatch(/^---\nname: setup\ndescription: .{100,}\n---/);
    expect(existsSync(join(skillDir, "..", "setup", "scripts", "setup.mjs"))).toBe(true);
    const names = new Set(allTools.map((t) => t.name));
    const checkIds = ["asc_key_id", "asc_issuer_id", "asc_online"];
    for (const [, tool] of setup.matchAll(/`((?:asc|detect|distribution)_[a-z_]+)/g)) {
      if (checkIds.includes(tool)) continue;
      expect(names.has(tool), `setup SKILL.md references unknown tool ${tool}`).toBe(true);
    }
    const skill = readFileSync(join(skillDir, "SKILL.md"), "utf8");
    expect(skill).toContain("/notarize:setup");
    expect(skill).toContain("setup.mjs check");
  });

  it("ships the debugging skill, routes before setup, and serves its guide", async () => {
    const distribution = readFileSync(join(skillDir, "SKILL.md"), "utf8");
    const debug = readFileSync(join(skillDir, "..", "app-debugging", "SKILL.md"), "utf8");
    expect(debug).toMatch(/^---\nname: app-debugging\ndescription: .{100,}\n---/);
    expect(distribution.indexOf("Runtime debugging comes first")).toBeLessThan(
      distribution.indexOf("**Prerequisite:"),
    );
    expect(debug).toContain("Local debugging requires no Apple account");
    const { ctx } = await makeCtx();
    const client = await connect(ctx);
    try {
      const resource = await client.readResource({ uri: "notarize://guides/app-debugging" });
      expect((resource.contents[0] as { text: string }).text).toBe(debug);
      const prompt = await client.getPrompt({ name: "debug-app", arguments: { symptom: "keeps loading" } });
      expect((prompt.messages[0].content as { text: string }).text).toMatch(
        /explicit target|explicit runtime|exact app\/runtime/,
      );
    } finally {
      await client.close();
    }
  });

  it("ships the Chrome extension skill, naming only tools that exist, and serves its guide", async () => {
    const chrome = readFileSync(join(skillDir, "..", "chrome-extension", "SKILL.md"), "utf8");
    expect(chrome).toMatch(/^---\nname: chrome-extension\ndescription: .{100,}\n---/);
    const names = new Set(allTools.map((t) => t.name));
    const referenced = [...chrome.matchAll(/`(chrome_[a-z_]+)/g)].map((m) => m[1]);
    expect(new Set(referenced)).toEqual(
      new Set([
        "chrome_extension_inspect",
        "chrome_extension_package",
        "chrome_extension_install",
        "chrome_web_store",
      ]),
    );
    for (const r of referenced)
      expect(names.has(r), `chrome-extension SKILL.md references unknown tool ${r}`).toBe(true);
    // The decision the skill exists to teach, in the words of Google's documentation.
    expect(chrome).toContain("Signing an extension yourself does not make it installable on a Mac");
    expect(chrome).toContain("Windows and Mac installs must come from Chrome Web Store");
    expect(chrome).toContain("go through the same review process");
    expect(chrome).toMatch(/Secrets cannot be baked into a published build/);
    // Every action the skill tells an agent to call exists on the tool it names.
    for (const [, tool, action] of chrome.matchAll(/`(chrome_[a-z_]+) action=([a-z_]+)/g)) {
      const def = allTools.find((t) => t.name === tool)!;
      expect(def.input.action.options, `${tool} action=${action}`).toContain(action);
    }
    // The apple-distribution skill routes Chrome questions to it instead of answering them.
    expect(readFileSync(join(skillDir, "SKILL.md"), "utf8")).toContain("../chrome-extension/SKILL.md");
    const { ctx } = await makeCtx();
    const client = await connect(ctx);
    try {
      const resource = await client.readResource({ uri: "notarize://guides/chrome-extension" });
      expect((resource.contents[0] as { text: string }).text).toBe(chrome);
    } finally {
      await client.close();
    }
  });

  it("documents the Monitor workflow for long notarizations", () => {
    const skill = readFileSync(join(skillDir, "SKILL.md"), "utf8");
    expect(skill).toMatch(/Long-running operations/);
    expect(skill).toMatch(/Monitor\(\{ command: <monitor\.command>/);
    expect(skill).toMatch(/watch-notarization/);
  });

  it("keeps docs/tools.md and docs/claude-settings.example.json in sync with the tools", () => {
    const root = join(__dirname, "..");
    for (const [file, content] of [
      ["docs/tools.md", toolsMarkdown(allTools)],
      ["docs/claude-settings.example.json", claudeSettingsExample(allTools)],
    ] as const) {
      const path = join(root, file);
      if (process.env.UPDATE_DOCS === "1") {
        mkdirSync(dirname(path), { recursive: true });
        writeFileSync(path, content);
      }
      expect(readFileSync(path, "utf8"), file).toBe(content);
    }
  });

  it("keeps references/error-catalog.md in sync with the catalog", () => {
    const path = join(skillDir, "references", "error-catalog.md");
    const md = errorCatalogMarkdown();
    if (process.env.UPDATE_DOCS === "1") writeFileSync(path, md);
    expect(readFileSync(path, "utf8")).toBe(md);
  });

  it("serves guides and catalogs as MCP resources, and prompts", async () => {
    const { ctx } = await makeCtx();
    const client = await connect(ctx);
    const { resources } = await client.listResources();
    const uris = resources.map((r) => r.uri);
    expect(uris).toContain("notarize://guides/overview");
    expect(uris).toContain("notarize://guides/app-debugging");
    expect(uris).toContain("notarize://guides/notarization");
    expect(uris).toContain("notarize://guides/frameworks-electron");
    expect(uris).toContain("notarize://catalog/errors");
    expect(uris).toContain("notarize://guides/testflight-feedback");
    expect(uris).toContain("notarize://guides/chrome-extension");
    expect(uris).toContain("notarize://guides/package-distribution");
    expect(uris).toContain("notarize://guides/apple-platform-context");
    expect(uris).toContain("notarize://guides/apple-platform-context-iphone-18-pro");
    expect(uris).toContain("notarize://catalog/apple-features");
    expect(uris.length).toBe(guideTopics(skillDir).length + 13);
    const r = await client.readResource({ uri: "notarize://catalog/targets" });
    expect(JSON.parse((r.contents[0] as { text: string }).text)["mac-developer-id"].exportMethod).toBe(
      "developer-id",
    );
    const { prompts } = await client.listPrompts();
    expect(prompts.map((p) => p.name).sort()).toEqual([
      "debug-app",
      "debug-gatekeeper",
      "debug-notarization",
      "debug-sandbox",
      "investigate-apple-feature",
      "setup-distribution",
    ]);
    const p = await client.getPrompt({ name: "setup-distribution", arguments: { path: "/tmp/app" } });
    expect((p.messages[0].content as { text: string }).text).toMatch(/Monitor/);
  });
});
