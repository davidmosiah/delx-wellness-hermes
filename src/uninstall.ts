import { parseHermesConfig } from "./config-generator.js";
import fs from "node:fs/promises";
import path from "node:path";
import { DEFAULT_PROFILE_NAME, resolveHermesHome } from "./paths.js";
import { assertSafeProfileMutation, assertNotSymlink, isDefaultProfileName } from "./profile-path-safety.js";

export type UninstallOptions = {
  profileName?: string;
  hermesHome?: string;
  write?: boolean;
};

export type UninstallResult = {
  profileName: string;
  hermesHome: string;
  existed: boolean;
  dryRun: boolean;
  backupPath?: string;
  archivePath?: string;
  removedPaths: string[];
};

/**
 * Archive a matching Delx Wellness profile in a private sibling directory.
 * This preserves personal files and settings. Without write this is a preview.
 */
export async function uninstallDelxWellnessHermesProfile(options: UninstallOptions = {}): Promise<UninstallResult> {
  const profileName = options.profileName ?? DEFAULT_PROFILE_NAME;
  if (isDefaultProfileName(profileName)) {
    throw new Error("Refusing to uninstall the default Hermes profile. Pass --profile delx-wellness.");
  }

  const hermesHome = options.hermesHome ?? resolveHermesHome(profileName);
  await assertSafeProfileMutation(profileName, hermesHome, options.hermesHome !== undefined);
  const configPath = path.join(hermesHome, "config.yaml");
  await assertNotSymlink(configPath);
  const existed = await exists(hermesHome);
  const dryRun = !options.write;

  if (!existed) {
    return { profileName, hermesHome, existed, dryRun, removedPaths: [] };
  }

  if (dryRun) {
    return { profileName, hermesHome, existed, dryRun, removedPaths: [hermesHome] };
  }

  const result: UninstallResult = {
    profileName,
    hermesHome,
    existed,
    dryRun,
    removedPaths: [hermesHome]
  };

  const config = parseHermesConfig(await fs.readFile(configPath, "utf8"));
  const metadata = config.delx_wellness as Record<string, unknown> | undefined;
  if (metadata?.generated_by !== "delx-wellness-hermes" || metadata.profile_name !== profileName) {
    throw new Error("Refusing to archive a profile without matching Delx Wellness metadata.");
  }
  await assertSafeProfileMutation(profileName, hermesHome, options.hermesHome !== undefined);
  // Keep the complete profile recoverable, including custom files. The
  // archive is private and outside the active profile, on the same volume.
  const container = await fs.mkdtemp(path.join(path.dirname(hermesHome), ".wellness-backup-"));
  const archive = path.join(container, "profile");
  await fs.rename(hermesHome, archive);
  result.archivePath = archive;
  result.backupPath = path.join(archive, "config.yaml");
  return result;
}

async function exists(filePath: string): Promise<boolean> {
  try {
    await fs.access(filePath);
    return true;
  } catch (error) {
    if (typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT") return false;
    throw error;
  }
}

