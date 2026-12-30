import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  buildHermesProfileConfig,
  createOnboardingFile,
  createDailyOperatorFile,
  DEFAULT_WELLNESS_PROFILE,
  doctorDelxWellnessHermesProfile,
  formatConnectorPresets,
  formatDailyOperatorPrompt,
  formatDoctorReport,
  formatOnboardingQuestions,
  hasModelKey,
  installDelxWellnessHermesProfile,
  liteConnectorIds,
  mergeHermesConfig,
  parseHermesConfig,
  renderDryRunConfig,
  runDelxWellnessE2E,
  setupDelxWellnessHermes,
  uninstallDelxWellnessHermesProfile
} from "../src/index.ts";

const packageRoot = process.cwd();

test("Hermes profile config includes Delx Wellness skills, onboarding, and default local connectors", () => {
  const config = buildHermesProfileConfig({
    profileName: "delx-wellness",
    skillsDir: "/opt/delx-wellness-hermes/skills"
  });

  const skills = config.skills as { external_dirs?: string[] };
  const servers = config.mcp_servers as Record<string, unknown>;
  const delx = config.delx_wellness as { profile_name?: string; generated_by?: string; onboarding?: { required?: boolean } };

  assert.deepEqual(skills.external_dirs, ["/opt/delx-wellness-hermes/skills"]);
  assert.ok(servers.whoop);
  assert.ok(servers.garmin);
  assert.ok(servers.oura);
  assert.equal(servers.strava, undefined);
  assert.equal(servers.fitbit, undefined);
  assert.equal(Object.keys(servers).length, 9);
  assert.ok(servers.google_health);
  assert.ok(servers.withings);
  assert.ok(servers.apple_health);
  assert.ok(servers.samsung_health);
  assert.ok(servers.polar);
  assert.ok(servers.nourish);
  assert.equal(servers.exercise_catalog, undefined);
  assert.equal(delx.profile_name, "delx-wellness");
  assert.equal(delx.generated_by, "delx-wellness-hermes");
  assert.equal(delx.onboarding?.required, true);
});

test("lite connector mode installs only the fast core connectors", () => {
  const config = buildHermesProfileConfig({
    profileName: "delx-wellness",
    skillsDir: "/opt/delx-wellness-hermes/skills",
    connectorMode: "lite"
  });

  const servers = config.mcp_servers as Record<string, unknown>;
  const delx = config.delx_wellness as {
    connector_mode?: string;
    connectors?: Array<{ id: string; enabled: boolean }>;
  };

  assert.deepEqual(Object.keys(servers), liteConnectorIds());
  assert.equal(delx.connector_mode, "lite");
  assert.equal(delx.connectors?.find((connector) => connector.id === "garmin")?.enabled, true);
  assert.equal(delx.connectors?.find((connector) => connector.id === "nourish")?.enabled, true);
  assert.equal(delx.connectors?.find((connector) => connector.id === "whoop")?.enabled, false);
});

test("explicit connector list overrides connector mode", () => {
  const config = buildHermesProfileConfig({
    skillsDir: "/opt/delx/skills",
    connectorMode: "lite",
    connectorIds: ["whoop", "oura", "nourish"]
  });
  const servers = config.mcp_servers as Record<string, unknown>;
  const delx = config.delx_wellness as { connector_mode?: string };

  assert.deepEqual(Object.keys(servers), ["whoop", "oura", "nourish"]);
  assert.equal(delx.connector_mode, "custom");
});

test("Hermes profile config merges idempotently and preserves unrelated settings", () => {
  const existing = parseHermesConfig(`
model: openai/gpt-5.2
skills:
  external_dirs:
    - /existing/skills
mcp_servers:
  github:
    command: gh-mcp
`);
  const generated = buildHermesProfileConfig({
    skillsDir: "/opt/delx/skills",
    connectorIds: ["whoop", "nourish"]
  });

  const merged = mergeHermesConfig(existing, generated);
  const mergedAgain = mergeHermesConfig(merged, generated);
  const skills = mergedAgain.skills as { external_dirs?: string[] };
  const servers = mergedAgain.mcp_servers as Record<string, unknown>;

  assert.equal(mergedAgain.model, "openai/gpt-5.2");
  assert.deepEqual(skills.external_dirs, ["/existing/skills", "/opt/delx/skills"]);
  assert.ok(servers.github);
  assert.ok(servers.whoop);
  assert.ok(servers.nourish);
});

test("dry-run output redacts secret-like fields", () => {
  const rendered = renderDryRunConfig({
    mcp_servers: {
      delx_wellness_hub: {
        url: "https://example.test/mcp",
        headers: {
          Authorization: "Bearer secret-token-value"
        }
      }
    },
    api_key: "secret-api-key"
  });

  assert.match(rendered, /redacted/);
  assert.equal(rendered.includes("secret-token-value"), false);
  assert.equal(rendered.includes("secret-api-key"), false);
});

test("hosted mode requires an explicit hub URL", () => {
  assert.throws(
    () => buildHermesProfileConfig({
      skillsDir: "/opt/delx-wellness-hermes/skills",
      mode: "hosted"
    }),
    /requires --hub-url/i
  );

  const config = buildHermesProfileConfig({
    skillsDir: "/opt/delx-wellness-hermes/skills",
    mode: "hosted",
    hubUrl: "https://private.example.test/mcp"
  });
  const servers = config.mcp_servers as { delx_wellness_hub?: { url?: string } };
  assert.equal(servers.delx_wellness_hub?.url, "https://private.example.test/mcp");
});

test("installer write creates public-safe Hermes profile files", async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "delx-wellness-hermes-"));
  const hermesHome = path.join(tempDir, ".hermes", "profiles", "delx-wellness");

  await installDelxWellnessHermesProfile({ hermesHome, packageRoot, write: true });

  const config = await fs.readFile(path.join(hermesHome, "config.yaml"), "utf8");
  const soul = await fs.readFile(path.join(hermesHome, "SOUL.md"), "utf8");
  const agents = await fs.readFile(path.join(hermesHome, "AGENTS.md"), "utf8");
  const onboarding = await fs.readFile(path.join(hermesHome, "ONBOARDING.md"), "utf8");
  const dailyOperator = await fs.readFile(path.join(hermesHome, "DAILY_OPERATOR.md"), "utf8");
  const wellnessProfile = JSON.parse(await fs.readFile(path.join(hermesHome, "wellness-profile.json"), "utf8")) as typeof DEFAULT_WELLNESS_PROFILE;
  const copiedSkill = await fs.readFile(path.join(hermesHome, "skills", "delx-wellness", "delx-wellness-onboarding", "SKILL.md"), "utf8");
  const copiedOperatorSkill = await fs.readFile(path.join(hermesHome, "skills", "delx-wellness", "delx-wellness-daily-operator", "SKILL.md"), "utf8");

  assert.match(config, /delx-wellness-hermes/);
  assert.match(config, /skills\/delx-wellness/);
  assert.match(soul, /not a doctor/i);
  assert.match(soul, /freshness/i);
  assert.match(agents, /Never print/i);
  assert.match(onboarding, /Devices and Data Sources/i);
  assert.match(dailyOperator, /Daily Operator Prompt/i);
  assert.equal(wellnessProfile.schema, "delx-wellness-profile/v1");
  assert.deepEqual(wellnessProfile.preferences.language_priority, ["en", "pt-BR"]);
  assert.match(copiedSkill, /Delx Wellness Onboarding/i);
  assert.match(copiedOperatorSkill, /Daily Operator loop/i);

  const doctor = await doctorDelxWellnessHermesProfile({ hermesHome, packageRoot });
  assert.equal(doctor.ready, true);
});

test("doctor test-chat surfaces missing Hermes inference provider", async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "delx-wellness-hermes-doctor-"));
  const hermesHome = path.join(tempDir, ".hermes", "profiles", "delx-wellness");
  const hermesBinary = path.join(tempDir, "fake-hermes");

  await installDelxWellnessHermesProfile({ hermesHome, packageRoot, write: true });
  await fs.writeFile(hermesBinary, `#!/usr/bin/env bash
if [[ "$*" == "--version" ]]; then
  echo "Hermes Agent v0.12.0"
  exit 0
fi
if [[ "$*" == "-p delx-wellness mcp list" ]]; then
  echo "MCP Servers:"
  exit 0
fi
if [[ "$*" == *"-z"* ]]; then
  echo "No inference provider configured" >&2
  exit 1
fi
exit 2
`, "utf8");
  await fs.chmod(hermesBinary, 0o755);

  const doctor = await doctorDelxWellnessHermesProfile({
    hermesHome,
    packageRoot,
    runHermes: true,
    hermesBinary,
    testChat: true
  });

  assert.equal(doctor.ready, false);
  assert.equal(doctor.checks.find((check) => check.id === "hermes_chat_runtime")?.ok, false);
  assert.match(doctor.checks.find((check) => check.id === "hermes_chat_runtime")?.message ?? "", /No inference provider configured/i);
});

test("setup command writes the wellness profile and runs Hermes checks when available", async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "delx-wellness-hermes-setup-"));
  const hermesHome = path.join(tempDir, ".hermes", "profiles", "delx-wellness");
  const hermesBinary = path.join(tempDir, "fake-hermes");

  await fs.writeFile(hermesBinary, `#!/usr/bin/env bash
if [[ "$*" == "--version" ]]; then
  echo "Hermes Agent v0.12.0"
  exit 0
fi
if [[ "$*" == "-p delx-wellness mcp list" ]]; then
  echo "MCP Servers:"
  exit 0
fi
exit 2
`, "utf8");
  await fs.chmod(hermesBinary, 0o755);

  const setup = await setupDelxWellnessHermes({
    hermesHome,
    packageRoot,
    hermesBinary,
    skipSmoke: true
  });

  assert.equal(setup.dryRun, false);
  assert.equal(setup.hermesDetected, true);
  assert.equal(setup.doctor?.ready, true);
  assert.match(setup.nextSteps.join("\n"), /hermes -p delx-wellness model/);
  assert.match(setup.nextSteps.join("\n"), /delx-wellness-hermes operator --prompt-only/);
  assert.equal(await exists(path.join(hermesHome, "config.yaml")), true);
});

test("setup --dry-run does not write any files", async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "delx-wellness-hermes-dryrun-"));
  const hermesHome = path.join(tempDir, ".hermes", "profiles", "delx-wellness");

  const setup = await setupDelxWellnessHermes({
    hermesHome,
    packageRoot,
    dryRun: true
  });

  assert.equal(setup.dryRun, true);
  assert.equal(setup.install.dryRun, true);
  // The profile home must not exist — nothing was written.
  assert.equal(await exists(hermesHome), false);
  assert.equal(await exists(path.join(hermesHome, "config.yaml")), false);
  assert.equal(await exists(path.join(hermesHome, "SOUL.md")), false);
  assert.equal(await exists(path.join(hermesHome, "DAILY_OPERATOR.md")), false);
  assert.equal(await exists(path.join(hermesHome, "wellness-profile.json")), false);
  // Dry-run still produces a redacted config preview for the user to review.
  assert.match(setup.install.renderedConfig, /delx-wellness-hermes/);
  assert.match(setup.nextSteps.join("\n"), /dry-run/i);
});

test("onboarding command model covers profile, goals, devices, nutrition, exercise, and safety", async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "delx-wellness-onboarding-"));
  const hermesHome = path.join(tempDir, ".hermes", "profiles", "delx-wellness");

  const result = await createOnboardingFile({ hermesHome, packageRoot, write: true });
  const prompts = formatOnboardingQuestions(result.questions);

  assert.equal(result.written, true);
  assert.equal(await exists(result.onboardingPath), true);
  assert.match(prompts, /WHOOP, Garmin, Oura/i);
  assert.match(prompts, /nutrition/i);
  assert.match(prompts, /injuries/i);
});

test("onboarding supports global English default and pt-BR output", async () => {
  const english = formatOnboardingQuestions(undefined, { language: "en" });
  const portuguese = formatOnboardingQuestions(undefined, { language: "pt-BR" });

  assert.match(english, /What should the agent call you/i);
  assert.match(english, /WHOOP, Garmin, Oura/i);
  assert.match(portuguese, /Como o agente deve te chamar/i);
  assert.match(portuguese, /lesões/i);
});

test("daily operator helper writes the operator template and prints a safe prompt", async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "delx-wellness-hermes-operator-"));
  const hermesHome = path.join(tempDir, ".hermes", "profiles", "delx-wellness");

  const result = await createDailyOperatorFile({ hermesHome, packageRoot, write: true });
  const written = await fs.readFile(result.operatorPath, "utf8");
  const prompt = formatDailyOperatorPrompt();

  assert.equal(result.written, true);
  assert.equal(result.profileName, "delx-wellness");
  assert.match(result.hermesCommand, /delx-wellness-hermes operator --prompt-only/);
  assert.match(written, /Hermes Command/i);
  assert.match(prompt, /Prefer delx-living-body/i);
  assert.match(prompt, /Do not ask me to paste OAuth tokens/i);
  assert.equal(/refresh token|api key|password/i.test(prompt.replace(/Do not ask me to paste OAuth tokens, refresh tokens, cookies, passwords, API keys/i, "")), false);
});

test("doctor honors lite profiles and reports wellness profile presence", async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "delx-wellness-hermes-lite-"));
  const hermesHome = path.join(tempDir, ".hermes", "profiles", "delx-wellness");

  await installDelxWellnessHermesProfile({
    hermesHome,
    packageRoot,
    connectorMode: "lite",
    write: true
  });

  const doctor = await doctorDelxWellnessHermesProfile({ hermesHome, packageRoot });

  assert.equal(doctor.ready, true);
  assert.deepEqual(doctor.configuredConnectors, ["garmin", "nourish"]);
  assert.deepEqual(doctor.missingDefaultConnectors, []);
  assert.equal(doctor.checks.find((check) => check.id === "wellness_profile")?.ok, true);
  assert.match(doctor.checks.find((check) => check.id === "mcp_connectors")?.message ?? "", /lite/i);
});

test("E2E runner uses safe onboarding prompt through Hermes", async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "delx-wellness-hermes-e2e-"));
  const hermesHome = path.join(tempDir, ".hermes", "profiles", "delx-wellness");
  const hermesBinary = path.join(tempDir, "fake-hermes");

  await installDelxWellnessHermesProfile({
    hermesHome,
    packageRoot,
    connectorMode: "lite",
    write: true
  });
  await fs.writeFile(hermesBinary, `#!/usr/bin/env bash
if [[ "$*" == "--version" ]]; then
  echo "Hermes Agent v0.12.0"
  exit 0
fi
if [[ "$*" == "-p delx-wellness mcp list" ]]; then
  echo "MCP Servers:"
  exit 0
fi
if [[ "$*" == "-p delx-wellness mcp test nourish" ]]; then
  echo "Tools discovered: 23"
  exit 0
fi
if [[ "$*" == *"-z"* ]]; then
  echo "E2E wellness answer: onboarding, connector status, training, nutrition, QA notes"
  exit 0
fi
exit 2
`, "utf8");
  await fs.chmod(hermesBinary, 0o755);

  const report = await runDelxWellnessE2E({
    hermesHome,
    packageRoot,
    hermesBinary,
    profileName: "delx-wellness",
    testConnectors: ["nourish"]
  });

  assert.equal(report.ready, true);
  assert.match(report.response, /E2E wellness answer/);
  assert.match(report.prompt, /Do not revoke/i);
  assert.match(report.prompt, /QA notes/i);
});

test("E2E runner keeps useful Hermes answers when the process exits non-zero", async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "delx-wellness-hermes-e2e-partial-"));
  const hermesHome = path.join(tempDir, ".hermes", "profiles", "delx-wellness");
  const hermesBinary = path.join(tempDir, "fake-hermes");

  await installDelxWellnessHermesProfile({
    hermesHome,
    packageRoot,
    connectorMode: "lite",
    write: true
  });
  await fs.writeFile(hermesBinary, `#!/usr/bin/env bash
if [[ "$*" == "--version" ]]; then
  echo "Hermes Agent v0.12.0"
  exit 0
fi
if [[ "$*" == "-p delx-wellness mcp list" ]]; then
  echo "MCP Servers:"
  exit 0
fi
if [[ "$*" == "-p delx-wellness mcp test nourish" ]]; then
  echo "Tools discovered: 23"
  exit 0
fi
if [[ "$*" == *"-z"* ]]; then
  echo "Connector status checked. Next safest setup step: fill wellness-profile.json."
  exit 1
fi
exit 2
`, "utf8");
  await fs.chmod(hermesBinary, 0o755);

  const report = await runDelxWellnessE2E({
    hermesHome,
    packageRoot,
    hermesBinary,
    profileName: "delx-wellness",
    testConnectors: ["nourish"]
  });

  assert.equal(report.ready, true);
  assert.match(report.response, /Next safest setup step/i);
  assert.match(report.error ?? "", /Next safest setup step/i);
});

test("uninstall dry-run reports the profile home without removing files", async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "delx-wellness-hermes-uninstall-dry-"));
  const hermesHome = path.join(tempDir, ".hermes", "profiles", "delx-wellness");
  await installDelxWellnessHermesProfile({ hermesHome, packageRoot, write: true });

  const result = await uninstallDelxWellnessHermesProfile({ hermesHome });

  assert.equal(result.dryRun, true);
  assert.equal(result.existed, true);
  assert.deepEqual(result.removedPaths, [hermesHome]);
  // Nothing removed in dry-run.
  assert.equal(await exists(path.join(hermesHome, "config.yaml")), true);
});

test("uninstall --write backs up config and removes the profile home", async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "delx-wellness-hermes-uninstall-"));
  const hermesHome = path.join(tempDir, ".hermes", "profiles", "delx-wellness");
  await installDelxWellnessHermesProfile({ hermesHome, packageRoot, write: true });
  assert.equal(await exists(path.join(hermesHome, "config.yaml")), true);

  await fs.writeFile(path.join(hermesHome, "custom-note.txt"), "local fixture");
  const result = await uninstallDelxWellnessHermesProfile({ hermesHome, write: true });

  assert.equal(result.dryRun, false);
  assert.equal(result.existed, true);
  assert.ok(result.archivePath);
  assert.equal(await fs.readFile(path.join(result.archivePath, "custom-note.txt"), "utf8"), "local fixture");
  assert.equal(await exists(hermesHome), false);
  assert.ok(result.backupPath, "expected a config backup path");
  assert.equal(await exists(result.backupPath!), true);
  const backedUp = await fs.readFile(result.backupPath!, "utf8");
  assert.match(backedUp, /delx-wellness-hermes/);
});

test("uninstall on a missing profile is a no-op", async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "delx-wellness-hermes-uninstall-missing-"));
  const hermesHome = path.join(tempDir, ".hermes", "profiles", "delx-wellness");

  const result = await uninstallDelxWellnessHermesProfile({ hermesHome, write: true });

  assert.equal(result.existed, false);
  assert.deepEqual(result.removedPaths, []);
});

test("uninstall refuses the default Hermes profile", async () => {
  await assert.rejects(
    () => uninstallDelxWellnessHermesProfile({ profileName: "default", write: true }),
    /default Hermes profile/i
  );
});

test("connectors listing shows ids, default state, and OAuth need", () => {
  const text = formatConnectorPresets();
  assert.match(text, /whoop/);
  assert.match(text, /nourish/);
  assert.match(text, /oauth/i);
  // WHOOP is oauth + on by default; Nourish is local-first + on by default.
  const whoopLine = text.split("\n").find((line) => line.startsWith("whoop"));
  const nourishLine = text.split("\n").find((line) => line.startsWith("nourish"));
  assert.match(whoopLine ?? "", /on/);
  assert.match(whoopLine ?? "", /yes/);
  assert.match(nourishLine ?? "", /on/);
  assert.match(nourishLine ?? "", /no/);
});

test("doctor human report surfaces a To fix block for failing checks", async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "delx-wellness-hermes-doctorfmt-"));
  const hermesHome = path.join(tempDir, ".hermes", "profiles", "delx-wellness");

  // No install -> profile home missing -> failing checks.
  const report = await doctorDelxWellnessHermesProfile({ hermesHome, packageRoot });
  const text = formatDoctorReport(report);

  assert.equal(report.ready, false);
  assert.match(text, /needs attention/);
  assert.match(text, /To fix:/);
  assert.match(text, /delx-wellness-hermes setup/);
});

test("hasModelKey and setup recognize Hermes v0.12 object model config without probing model --status", async () => {
  assert.equal(hasModelKey({ model: { default: "anthropic/claude-sonnet-4-5", provider: "openrouter" } }), true);
  assert.equal(hasModelKey({ model: { provider: "nous" } }), true);
  assert.equal(hasModelKey({ model: { default: "", provider: "" } }), false);
  assert.equal(hasModelKey({ model: {} }), false);
  assert.equal(hasModelKey({ model: "openai/gpt-5.2" }), true);
  assert.equal(hasModelKey({ model: "" }), false);

  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "delx-wellness-hermes-model-obj-"));
  const hermesHome = path.join(tempDir, ".hermes", "profiles", "delx-wellness");
  const hermesBinary = path.join(tempDir, "fake-hermes");
  const invocationLog = path.join(tempDir, "hermes-invocations.log");

  await fs.mkdir(hermesHome, { recursive: true });
  await fs.writeFile(
    path.join(hermesHome, "config.yaml"),
    `model:\n  default: anthropic/claude-sonnet-4-5\n  provider: openrouter\n`,
    "utf8"
  );
  await fs.writeFile(hermesBinary, `#!/usr/bin/env bash
echo "$*" >> ${JSON.stringify(invocationLog)}
if [[ "$*" == "--version" ]]; then
  echo "Hermes Agent v0.12.0"
  exit 0
fi
if [[ "$*" == "-p "*" mcp list" ]]; then
  echo "MCP Servers:"
  exit 0
fi
exit 2
`, "utf8");
  await fs.chmod(hermesBinary, 0o755);

  const setup = await setupDelxWellnessHermes({
    hermesHome,
    packageRoot,
    hermesBinary,
    skipSmoke: true
  });

  assert.equal(setup.modelConfigured, true);
  const invocations = await fs.readFile(invocationLog, "utf8");
  assert.doesNotMatch(invocations, /model --status/);

  // Fresh profile with empty model mapping still reports false without calling model --status.
  const emptyHome = path.join(tempDir, ".hermes", "profiles", "empty-model");
  await fs.mkdir(emptyHome, { recursive: true });
  await fs.writeFile(path.join(emptyHome, "config.yaml"), `model: {}\n`, "utf8");
  const emptySetup = await setupDelxWellnessHermes({
    profileName: "empty-model",
    hermesHome: emptyHome,
    packageRoot,
    hermesBinary,
    skipSmoke: true
  });
  assert.equal(emptySetup.modelConfigured, false);
  const allInvocations = await fs.readFile(invocationLog, "utf8");
  assert.doesNotMatch(allInvocations, /model --status/);
});

test("onboarding and operator reject default variants, traversal, and symlinked targets", async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "delx-wellness-onboarding-safety-"));
  const hermesHome = path.join(tempDir, ".hermes", "profiles", "safe");
  const sentinel = path.join(tempDir, "sentinel.txt");
  const danglingTarget = path.join(tempDir, "must-not-be-created.json");
  await fs.mkdir(hermesHome, { recursive: true });
  await fs.writeFile(sentinel, "untouched-sentinel", "utf8");

  for (const variant of ["default", "Default", "DEFAULT"]) {
    await assert.rejects(
      () => createOnboardingFile({ profileName: variant, hermesHome, packageRoot, write: true }),
      /default Hermes profile/i
    );
    await assert.rejects(
      () => createDailyOperatorFile({ profileName: variant, hermesHome, packageRoot, write: true }),
      /default Hermes profile/i
    );
    await assert.rejects(
      () => installDelxWellnessHermesProfile({ profileName: variant, hermesHome, packageRoot, write: true }),
      /default Hermes profile/i
    );
    await assert.rejects(
      () => uninstallDelxWellnessHermesProfile({ profileName: variant, hermesHome, write: true }),
      /default Hermes profile/i
    );
  }
  await assert.rejects(
    () => createOnboardingFile({ profileName: " default ", hermesHome, packageRoot, write: true }),
    /default Hermes profile|Invalid Hermes profile name/i
  );
  await assert.rejects(
    () => createDailyOperatorFile({ profileName: " default ", hermesHome, packageRoot, write: true }),
    /default Hermes profile|Invalid Hermes profile name/i
  );

  for (const badName of ["../outside", "a/b", ""]) {
    await assert.rejects(
      () => createOnboardingFile({ profileName: badName, packageRoot, write: true }),
      /Invalid Hermes profile name/i
    );
    await assert.rejects(
      () => createDailyOperatorFile({ profileName: badName, packageRoot, write: true }),
      /Invalid Hermes profile name/i
    );
  }

  await fs.symlink(sentinel, path.join(hermesHome, "ONBOARDING.md"));
  await assert.rejects(
    () => createOnboardingFile({ profileName: "safe", hermesHome, packageRoot, write: true }),
    /symlinked/i
  );
  await fs.unlink(path.join(hermesHome, "ONBOARDING.md"));

  await fs.symlink(danglingTarget, path.join(hermesHome, "wellness-profile.json"));
  await assert.rejects(
    () => createOnboardingFile({ profileName: "safe", hermesHome, packageRoot, write: true }),
    /symlinked/i
  );
  assert.equal(await exists(danglingTarget), false);
  await fs.unlink(path.join(hermesHome, "wellness-profile.json"));

  await fs.symlink(sentinel, path.join(hermesHome, "DAILY_OPERATOR.md"));
  await assert.rejects(
    () => createDailyOperatorFile({ profileName: "safe", hermesHome, packageRoot, write: true }),
    /symlinked/i
  );
  assert.equal(await fs.readFile(sentinel, "utf8"), "untouched-sentinel");
});

test("dry-run install lists DAILY_OPERATOR.md and config onboarding next_step uses dynamic profileName", async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "delx-wellness-dryrun-files-"));
  const hermesHome = path.join(tempDir, ".hermes", "profiles", "custom-wellness");

  const dryInstall = await installDelxWellnessHermesProfile({
    profileName: "custom-wellness",
    hermesHome,
    packageRoot,
    write: false
  });
  assert.ok(
    dryInstall.changedFiles.includes(path.join(hermesHome, "DAILY_OPERATOR.md")),
    "dry-run changedFiles must include DAILY_OPERATOR.md"
  );

  const customConfig = buildHermesProfileConfig({
    profileName: "custom-wellness",
    skillsDir: "/opt/delx/skills"
  });
  const customDelx = customConfig.delx_wellness as { onboarding?: { next_step?: string } };
  assert.match(customDelx.onboarding?.next_step ?? "", /onboarding --profile custom-wellness`/);

  const spacedConfig = buildHermesProfileConfig({
    profileName: "Meu perfil",
    skillsDir: "/opt/delx/skills"
  });
  const spacedDelx = spacedConfig.delx_wellness as { onboarding?: { next_step?: string } };
  assert.match(spacedDelx.onboarding?.next_step ?? "", /onboarding --profile 'Meu perfil'`/);
});

test("CLI operator --prompt-only stays boolean even when followed by a trailing argument", async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "delx-wellness-cli-prompt-only-"));
  const run = spawnSync(
    process.execPath,
    ["--import", "tsx", path.join(packageRoot, "src", "cli.ts"), "operator", "--prompt-only", "ignored-positional"],
    {
      cwd: packageRoot,
      encoding: "utf8",
      env: { ...process.env, HOME: tempDir }
    }
  );
  assert.equal(run.status, 0, run.stderr);
  assert.equal(run.stdout.trim(), formatDailyOperatorPrompt().trim());
  assert.doesNotMatch(run.stdout, /^Delx Wellness Daily Operator$/m);
  assert.doesNotMatch(run.stdout, /^--- prompt ---$/m);
});

async function exists(filePath: string): Promise<boolean> {
  try {
    await fs.access(filePath);
    return true;
  } catch {
    return false;
  }
}

import { parseArgs, resolveWriteFlag, resolveSetupDryRun } from "../src/cli-args.js";

test("a preview never includes unrelated user data or a local parser excerpt", async () => {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), "wellness-preview-"));
  const config = path.join(folder, "config.yaml");
  const local = JSON.stringify({ note: "private-fixture-text" });
  await fs.writeFile(config, local);
  const options = { hermesHome: folder, packageRoot };
  const preview = await installDelxWellnessHermesProfile(options);
  assert.doesNotMatch(preview.renderedConfig, /private-fixture-text/);
  assert.equal(await fs.readFile(config, "utf8"), local);
  const result = await installDelxWellnessHermesProfile({ ...options, write: true });
  assert.doesNotMatch(result.renderedConfig, /private-fixture-text/);
  assert.equal(parseHermesConfig(await fs.readFile(config, "utf8")).note, "private-fixture-text");
  await fs.writeFile(config, '{ "private-fixture-text": [');
  await assert.rejects(installDelxWellnessHermesProfile({ ...options, write: true }), (error: Error) => {
    assert.match(error.message, /Invalid Hermes configuration/);
    assert.doesNotMatch(error.message, /private-fixture-text/);
    return true;
  });
});

test("explicit preview never writes and missing profile values fail closed", () => {
  assert.equal(resolveWriteFlag(parseArgs(["install", "--write", "--dry-run"]).options), false);
  assert.equal(resolveWriteFlag(parseArgs(["install", "--write", "false"]).options), false);
  assert.equal(resolveSetupDryRun(parseArgs(["setup", "--no-write", "--dry-run=false"]).options), true);
  assert.throws(() => parseArgs(["setup", "--profile", "--write"]), /non-empty/);
});

test("switching a named profile to lite preserves local fields and protects existing health data", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "wellness-legacy-"));
  const folder = path.join(dir, "delx-wellness");
  await fs.mkdir(folder, {mode: 0o755});
  const options = { hermesHome: folder, packageRoot, write: true };
  const {configPath} = await installDelxWellnessHermesProfile(options);
  const config = parseHermesConfig(await fs.readFile(configPath, "utf8"));
  const servers = config.mcp_servers as Record<string, Record<string, unknown>>;
  assert.ok(servers.garmin);
  assert.ok(Object.keys(servers).length > 2);
  servers.garmin.env = { MY_SETTING: "custom" };
  servers.personal = { command: "personal-tool" };
  await fs.writeFile(configPath, JSON.stringify(config));
  const data = path.join(folder, "wellness-profile.json");
  await fs.writeFile(data, "private fixture");
  await fs.chmod(data, 0o644);
  await fs.chmod(folder, 0o755);
  await installDelxWellnessHermesProfile({ ...options, connectorMode: "lite" });
  const updated = parseHermesConfig(await fs.readFile(configPath, "utf8"));
  const active = updated.mcp_servers as Record<string, Record<string, unknown>>;
  assert.deepEqual(Object.keys(active).sort(), ["garmin", "nourish", "personal"]);
  assert.deepEqual(active.garmin?.env, { MY_SETTING: "custom" });
  assert.equal(await fs.readFile(data, "utf8"), "private fixture");
  if (process.platform !== "win32") {
    assert.equal((await fs.stat(folder)).mode & 0o777, 0o700);
    assert.equal((await fs.stat(data)).mode & 0o777, 0o600);
  }
});

test("confirmation commands preserve multi-word profiles and selections", async () => {
  const result = await setupDelxWellnessHermes({ profileName: "Meu perfil", connectorMode: "lite", dryRun: true });
  assert.match(result.nextSteps.join(" "), /--profile 'Meu perfil' --connector-mode lite/);
  const custom = await setupDelxWellnessHermes({ profileName: "Meu perfil", connectorIds: ["whoop"], dryRun: true });
  assert.match(custom.nextSteps.join(" "), /--connectors whoop/);
});

test("archived packages require manual migration before any profile write", async (t) => {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), "profile-archive-"));
  t.after(() => fs.rm(home, { recursive: true, force: true }));
  const configPath = path.join(home, "config.yaml");
  const options = { hermesHome: home, packageRoot, write: true };
  for (const spec of ["fitbit-mcp-unofficial", "strava-mcp-unofficial@0.7.0"]) {
    const executable = spec.startsWith("fitbit") ? "npx" : "npx.cmd";
    const servers = { oldDevice: { command: executable, args: ["-y", spec], env: { NOTE: "example-only" } } };
    const original = JSON.stringify({ mcp_servers: servers });
    await fs.writeFile(configPath, original, { mode: 0o600 });
    await assert.rejects(installDelxWellnessHermesProfile(options), (error: Error) => {
      assert.match(error.message, /Archived Fitbit or Strava/);
      assert.doesNotMatch(error.message, /example-only/);
      return true;
    });
    assert.equal(await fs.readFile(configPath, "utf8"), original);
    assert.deepEqual(await fs.readdir(home), [path.basename(configPath)]);
  }
});

test("a custom server with a historical name remains user-managed", () => {
  const servers = {
    fitbit: { command: "personal-export", args: ["--local"] },
    strava: { command: "npx", args: ["-y", "my-wrapper", "strava-mcp-unofficial"] }
  };
  const generated = buildHermesProfileConfig({ skillsDir: "/example/skills", connectorIds: ["nourish"] });
  const merged = mergeHermesConfig({ mcp_servers: servers }, generated);
  assert.deepEqual((merged.mcp_servers as Record<string, unknown>).fitbit, servers.fitbit);
  assert.deepEqual((merged.mcp_servers as Record<string, unknown>).strava, servers.strava);
});

test("an empty API selection cannot remove a saved server or its settings", async (t) => {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), "selection-empty-"));
  t.after(() => fs.rm(home, { recursive: true, force: true }));
  const configPath = path.join(home, "config.yaml");
  const servers = {
    nourish: { command: "npx", args: ["-y", "wellness-nourish@0.9.0"], env: { PREF: "keep" } }
  };
  const current = { mcp_servers: servers };
  const original = JSON.stringify(current);
  await fs.writeFile(configPath, original, { mode: 0o600 });

  for (const connectorIds of [[], ["exercise_catalog"]] as Array<[] | ["exercise_catalog"]>) {
    const request = { hermesHome: home, packageRoot, connectorIds, write: true };
    await assert.rejects(installDelxWellnessHermesProfile(request), /at least one active connector/);
    assert.equal(await fs.readFile(configPath, "utf8"), original);
    assert.deepEqual(await fs.readdir(home), [path.basename(configPath)]);
  }
  assert.throws(() => mergeHermesConfig(current, { mcp_servers: {} }), /at least one active connector/);
  assert.equal(JSON.stringify(current), original);
});
