import { saveProfileFile, installBundledSkills } from "./profile-path-safety.js";
import fs from "node:fs/promises";
import path from "node:path";
import {
  BuildHermesProfileConfigOptions,
  buildHermesProfileConfig,
  mergeHermesConfig,
  parseHermesConfig,
  renderDryRunConfig,
  stringifyHermesConfig
} from "./config-generator.js";
import {
  DEFAULT_PROFILE_NAME,
  resolveHermesHome,
  resolvePackageSkillsDir,
  resolveProfileSkillsDir,
  resolvePackageTemplatePath
} from "./paths.js";
import { stringifyWellnessProfile } from "./wellness-profile.js";
import { assertProfileName, assertSafeProfileMutation, assertNotSymlink, isDefaultProfileName } from "./profile-path-safety.js";

export type InstallOptions = Omit<BuildHermesProfileConfigOptions, "skillsDir"> & {
  profileName?: string;
  hermesHome?: string;
  skillsDir?: string;
  packageRoot?: string;
  write?: boolean;
};

export type InstallResult = {
  profileName: string;
  hermesHome: string;
  configPath: string;
  dryRun: boolean;
  changedFiles: string[];
  renderedConfig: string;
};

export async function installDelxWellnessHermesProfile(options: InstallOptions = {}): Promise<InstallResult> {
  const profileName = options.profileName ?? DEFAULT_PROFILE_NAME;
  assertProfileName(profileName);
  if (isDefaultProfileName(profileName) && options.write) {
    throw new Error("Refusing to write into the default Hermes profile. Use --profile delx-wellness.");
  }

  const hermesHome = options.hermesHome ?? resolveHermesHome(profileName);
  if (options.write) await assertSafeProfileMutation(profileName, hermesHome, options.hermesHome !== undefined);
  const configPath = path.join(hermesHome, "config.yaml");
  const wellnessProfilePath = path.join(hermesHome, "wellness-profile.json");
  const packageSkillsDir = resolvePackageSkillsDir(options.packageRoot);
  const skillsDir = options.skillsDir ?? resolveProfileSkillsDir(hermesHome);
  if (options.write) {
    await assertSafeProfileMutation(profileName, skillsDir, true);
    for (const candidate of [configPath, wellnessProfilePath, path.join(hermesHome, "skills"), skillsDir, ...["SOUL.md", "AGENTS.md", "ONBOARDING.md", "DAILY_OPERATOR.md"].map((name) => path.join(hermesHome, name))]) {
      await assertNotSymlink(candidate);
    }
  }
  const generated = buildHermesProfileConfig({
    ...options,
    profileName,
    skillsDir
  });

  // A preview must not include arbitrary local profile data or credentials.
  const existing = options.write ? await readExistingConfig(configPath) : {};
  const merged = mergeHermesConfig(existing, generated);
  const renderedConfig = options.write ? stringifyHermesConfig(merged) : renderDryRunConfig(generated);

  if (!options.write) {
    return {
      profileName,
      hermesHome,
      configPath,
      dryRun: true,
      changedFiles: [
        configPath,
        path.join(hermesHome, "SOUL.md"),
        path.join(hermesHome, "AGENTS.md"),
        path.join(hermesHome, "ONBOARDING.md"),
        path.join(hermesHome, "DAILY_OPERATOR.md"),
        wellnessProfilePath,
        skillsDir
      ],
      renderedConfig
    };
  }

  await fs.mkdir(hermesHome, { recursive: true, mode: 0o700 });
  await saveProfileFile(configPath, renderedConfig);

  const changedFiles = [configPath];
  if (!(await exists(wellnessProfilePath))) {
    await saveProfileFile(wellnessProfilePath, stringifyWellnessProfile(), 0o600, true);
    changedFiles.push(wellnessProfilePath);
  }

  await assertSafeProfileMutation(profileName, hermesHome, options.hermesHome !== undefined);
  await assertSafeProfileMutation(profileName, skillsDir, true);
  await assertNotSymlink(path.join(hermesHome, "skills"));
  await installBundledSkills(packageSkillsDir, skillsDir);
  changedFiles.push(skillsDir);

  for (const templateName of ["SOUL.md", "AGENTS.md", "ONBOARDING.md", "DAILY_OPERATOR.md"] as const) {
    const destination = path.join(hermesHome, templateName);
    await saveProfileFile(destination, await fs.readFile(resolvePackageTemplatePath(templateName, options.packageRoot)));
    changedFiles.push(destination);
  }

  return {
    profileName,
    hermesHome,
    configPath,
    dryRun: false,
    changedFiles,
    renderedConfig: renderDryRunConfig(generated)
  };
}

async function readExistingConfig(configPath: string): Promise<Record<string, unknown>> {
  try {
    return parseHermesConfig(await fs.readFile(configPath, "utf8"));
  } catch (error) {
    if (isNotFound(error)) return {};
    throw error;
  }
}

async function exists(filePath: string): Promise<boolean> {
  try {
    await fs.access(filePath);
    return true;
  } catch (error) {
    if (isNotFound(error)) return false;
    throw error;
  }
}

function isNotFound(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT";
}

