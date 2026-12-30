export type ParsedArgs = {
  command: string;
  options: Record<string, string | boolean>;
};

const BOOLEAN_OPTION_KEYS = new Set([
  "write",
  "dry-run",
  "skip-smoke",
  "test-chat",
  "run-hermes",
  "json",
  "prompt-only"
]);

export function parseArgs(argv: string[]): ParsedArgs {
  const [command = "help", ...rest] = argv;
  const options: Record<string, string | boolean> = {};

  for (let index = 0; index < rest.length; index += 1) {
    const arg = rest[index];
    if (!arg || !arg.startsWith("--")) continue;
    const raw = arg.slice(2);

    const eqIndex = raw.indexOf("=");
    if (eqIndex !== -1) {
      const key = raw.slice(0, eqIndex);
      const rawValue = raw.slice(eqIndex + 1);
      if (BOOLEAN_OPTION_KEYS.has(key)) {
        options[key] = parseBooleanToken(rawValue, key);
      } else {
        options[key] = rawValue;
      }
      continue;
    }

    if (raw.startsWith("no-")) {
      const positiveKey = raw.slice(3);
      if (BOOLEAN_OPTION_KEYS.has(positiveKey)) {
        options[positiveKey] = false;
        continue;
      }
    }

    if (BOOLEAN_OPTION_KEYS.has(raw)) {
      const next = rest[index + 1];
      if (next === "true" || next === "false") {
        options[raw] = next === "true";
        index += 1;
      } else {
        options[raw] = true;
      }
      continue;
    }

    const value = rest[index + 1];
    if (!value || value.startsWith("--")) {
      options[raw] = true;
      continue;
    }
    options[raw] = value;
    index += 1;
  }

  if (options.profile === true || (typeof options.profile === "string" && !options.profile.trim())) {
    throw new Error("--profile requires a non-empty name.");
  }
  return { command, options };
}

/** Resolve write mode for commands that default to dry-run (`install`, `uninstall`, `onboarding`, `operator`). `--dry-run` always wins. */
export function resolveWriteFlag(options: Record<string, string | boolean>): boolean {
  if (options["dry-run"] === true) return false;
  return options.write === true;
}

/** Resolve dry-run mode for `setup` (writes by default). `--dry-run` always wins over `--write`. */
export function resolveSetupDryRun(options: Record<string, string | boolean>): boolean {
  if (options["dry-run"] === true) return true;
  if (options.write === false) return true;
  return false;
}

function parseBooleanToken(rawValue: string, key: string): boolean {
  if (rawValue === "true") return true;
  if (rawValue === "false") return false;
  throw new Error(`--${key} must be true or false`);
}
