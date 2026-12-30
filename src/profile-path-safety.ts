import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { homedir } from "node:os";

/** Match Hermes CLI casefolding/trimming for the built-in default profile. */
export function isDefaultProfileName(value: string): boolean {
  return value.trim().toLowerCase() === "default";
}

/** Preserve ordinary Unicode/spaces: a profile is one segment, not a path. */
export function assertProfileName(value: string, platform: string = process.platform): void {
  if (typeof value !== "string" || value.trim().length === 0 || value === "." || value === ".." || /[/\\\u0000-\u001f\u007f-\u009f\u2028\u2029]/u.test(value)) {
    throw new Error("Invalid Hermes profile name: expected one non-empty path segment without controls.");
  }
  if (platform === "win32" && (/[<>:"|?*]/u.test(value) || /[. ]$/u.test(value) || /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/iu.test(value))) {
    throw new Error("Invalid Hermes profile name for Windows.");
  }
}

export async function assertNotSymlink(candidate: string): Promise<void> {
  try {
    const entry = await fs.lstat(candidate);
    if (entry.isFile() && entry.nlink !== 1) throw new Error("Refusing a hard-linked profile file.");
    if (!entry.isFile() && !entry.isDirectory() && !entry.isSymbolicLink()) throw new Error("Refusing a special profile file.");
    if (entry.isSymbolicLink()) throw new Error("Refusing a symlinked Hermes mutation target.");
  } catch (error) {
    if (!notFound(error)) throw error;
  }
}

function notFound(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT";
}

/** Resolve existing ancestors without requiring a new profile to exist. */
async function canonicalPath(input: string): Promise<string> {
  let current = path.resolve(input);
  const missing: string[] = [];
  while (true) {
    try { return path.join(await fs.realpath(current), ...missing); }
    catch (error) {
      if (!notFound(error)) throw error;
      const parent = path.dirname(current);
      if (parent === current) throw error;
      missing.unshift(path.basename(current));
      current = parent;
    }
  }
}

function contains(parent: string, candidate: string): boolean {
  const relative = path.relative(parent, candidate);
  return relative === "" || (!path.isAbsolute(relative) && relative !== ".." && !relative.startsWith(`..${path.sep}`));
}

/**
 * Default profiles stay below the canonical profiles directory. An explicit
 * hermesHome is trusted caller authority for a custom location (not a sandbox),
 * but may not alias/contain HOME or the default Hermes home. Existing leaf
 * symlinks are refused. Checks do not prevent concurrent same-UID path races.
 */
export async function assertSafeProfileMutation(profileName: string, target: string, explicitHome = false, homeDir = process.env.HOME || homedir()): Promise<void> {
  assertProfileName(profileName);
  if (isDefaultProfileName(profileName)) throw new Error("Refusing to modify the default Hermes profile.");
  if (!homeDir) throw new Error("HOME is required to validate Hermes profile paths");
  const absolute = path.resolve(target);
  const userHome = path.resolve(homeDir);
  const defaultHome = path.join(userHome, ".hermes");
  const profilesRoot = path.join(defaultHome, "profiles");
  if (!explicitHome && (path.relative(profilesRoot, absolute) !== profileName)) {
    throw new Error("Profile mutation escaped the named profiles directory.");
  }
  await assertNotSymlink(absolute);
  if (!explicitHome) await assertNotSymlink(profilesRoot);
  const [canonical, canonicalUser, canonicalDefault] = await Promise.all([canonicalPath(absolute), canonicalPath(userHome), canonicalPath(defaultHome)]);
  if (contains(absolute, userHome) || contains(absolute, defaultHome) || contains(canonical, canonicalUser) || contains(canonical, canonicalDefault)) {
    throw new Error("Refusing to modify HOME, the default Hermes home, or their ancestors.");
  }
  if (explicitHome) {
    if (contains(profilesRoot, absolute)) {
      await assertNotSymlink(profilesRoot);
      await assertNotSymlink(path.join(profilesRoot, profileName));
    }
    const named = path.join(profilesRoot, profileName);
    const canonicalNamed = path.join(canonicalDefault, "profiles", profileName);
    if ((contains(defaultHome, absolute) && !contains(named, absolute)) ||
        (contains(canonicalDefault, canonical) && !contains(canonicalNamed, canonical))) {
      throw new Error("Refusing a destination in the default Hermes home or another profile.");
    }
  }
  if (!explicitHome) {
    const canonicalProfiles = await canonicalPath(profilesRoot);
    if (path.relative(canonicalProfiles, canonical) !== profileName) throw new Error("Profile mutation escaped canonical containment.");
  }
}

/** Install only the files that belong to the package. Never delete the
 * destination tree, which may also contain personal files or other skills. */
export async function installBundledSkills(source: string, target: string): Promise<void> {
  const files: Array<[string, string]> = [];
  async function collect(from: string, to: string): Promise<void> {
    await assertNotSymlink(from);
    await assertNotSymlink(to);
    for (const item of await fs.readdir(from, { withFileTypes: true })) {
      const input = path.join(from, item.name);
      const output = path.join(to, item.name);
      await assertNotSymlink(output);
      if (item.isDirectory()) await collect(input, output);
      else if (item.isFile()) files.push([input, output]);
      else throw new Error("Expected packaged skill files and folders.");
    }
  }
  await collect(source, target);
  for (const [from, to] of files) {
    const info = await fs.lstat(from);
    await saveProfileFile(to, await fs.readFile(from), (info.mode & 0o100) ? 0o700 : 0o600);
  }
}


/** Keep one writer per file. An existing lock is never removed by a contender.
 * A caller that merged a prior snapshot must supply it, including null for a
 * missing file. This keeps a stale merge from undoing a concurrent edit. */
export async function saveProfileFile(
  file: string, data: Buffer | string, mode = 0o600, createOnly = false,
  expected?: Buffer | null
): Promise<void> {
  await assertNotSymlink(file);
  await fs.mkdir(path.dirname(file), {recursive: true, mode: 0o700});
  const lock = file + ".install-lock";
  const guard = await fs.open(lock, "wx", 0o600).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "EEXIST") throw new Error("Profile file is locked. Check for another installer before retrying.");
    throw error;
  });
  try {
    await writeLocked(file, data, mode, createOnly, expected);
  } finally {
    await guard.close();
    await fs.unlink(lock);
  }
}

export async function readProfileSnapshot(file: string): Promise<Buffer | null> {
  await assertNotSymlink(file);
  try { return await fs.readFile(file); }
  catch (error) {
    if (notFound(error)) return null;
    throw error;
  }
}

async function writeLocked(
  file: string, data: Buffer | string, mode: number, createOnly: boolean,
  expected?: Buffer | null
): Promise<void> {
  const bytes = Buffer.from(data);
  const previous = await readProfileSnapshot(file);
  if (expected !== undefined && !(expected === null ? previous === null : previous?.equals(expected))) {
    throw new Error("Profile changed during setup. Retry with the updated configuration.");
  }
  if (previous && createOnly) {
    await fs.chmod(file, mode);
    return;
  }
  const id = randomUUID();
  if (previous?.equals(bytes)) {
    if (expected !== undefined) {
      await fs.writeFile(file + ".bak." + id, previous, {flag: "wx", mode: 0o600});
    }
    await fs.chmod(file, mode);
    return;
  }
  const tmp = file + ".new-" + id;
  const handle = await fs.open(tmp, "wx", mode);
  try {
    try {
      await handle.writeFile(bytes);
    } finally {
      await handle.close();
    }
    if (!previous) {
      await fs.link(tmp, file);
      return;
    }
    await fs.writeFile(file + ".bak." + id, previous, { flag: "wx", mode: 0o600 });
    await assertNotSymlink(file);
    if (!(await fs.readFile(file)).equals(previous)) throw new Error("Profile changed during setup. Retry with the updated configuration.");
    await fs.rename(tmp, file);
  } finally {
    await fs.unlink(tmp).catch(() => undefined);
  }
}

/** Serialize a complete install so metadata and the config describe the same selection. */
export async function withInstallLock<T>(home: string, action: () => Promise<T>): Promise<T> {
  const lock = path.join(home, ".wellness-install-lock");
  const guard = await fs.open(lock, "wx", 0o600).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "EEXIST") throw new Error("Another installation may be in progress. Check the profile lock before retrying.");
    throw error;
  });
  try { return await action(); }
  finally {
    await guard.close();
    await fs.unlink(lock);
  }
}
