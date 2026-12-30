import { homedir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { assertProfileName, isDefaultProfileName } from "./profile-path-safety.js";

export const DEFAULT_PROFILE_NAME = "delx-wellness";

function defaultHomeDir(): string {
  if (process.env.HOME) return process.env.HOME;
  try {
    return homedir();
  } catch {
    return "";
  }
}

export function resolveHermesHome(profileName = DEFAULT_PROFILE_NAME, homeDir = defaultHomeDir()): string {
  assertProfileName(profileName);
  if (!homeDir) throw new Error("HOME is required to resolve Hermes profile paths");
  if (isDefaultProfileName(profileName)) return path.join(homeDir, ".hermes");
  return path.join(homeDir, ".hermes", "profiles", profileName);
}

export function resolvePackageRoot(): string {
  const srcDir = path.dirname(fileURLToPath(import.meta.url));
  return path.resolve(srcDir, "..");
}

export function resolvePackageSkillsDir(packageRoot = resolvePackageRoot()): string {
  return path.join(packageRoot, "skills");
}

export function resolveProfileSkillsDir(hermesHome: string): string {
  return path.join(hermesHome, "skills", "delx-wellness");
}

export type PackageTemplateName = "SOUL.md" | "AGENTS.md" | "ONBOARDING.md" | "DAILY_OPERATOR.md";

export function resolvePackageTemplatePath(name: PackageTemplateName, packageRoot = resolvePackageRoot()): string {
  return path.join(packageRoot, "templates", name);
}

export function shellWord(value: string): string {
  if (/^[A-Za-z0-9._-]+$/.test(value)) return value;
  return `'${value.replace(/'/g, "'\\''")}'`;
}
