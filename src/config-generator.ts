import { shellWord } from "./paths.js";
import { parse, stringify } from "yaml";
import {
  CONNECTOR_PRESETS,
  ConnectorId,
  HermesMcpServerConfig,
  buildLocalMcpServerConfig,
  defaultConnectorIds,
  liteConnectorIds
} from "./connector-presets.js";
import { DEFAULT_PROFILE_NAME } from "./paths.js";

export type PlainConfig = Record<string, unknown>;

export type ConnectorMode = "local" | "hosted";
export type ConnectorLoadMode = "full" | "lite";

export type BuildHermesProfileConfigOptions = {
  profileName?: string;
  skillsDir: string;
  mode?: ConnectorMode;
  connectorMode?: ConnectorLoadMode;
  connectorIds?: ConnectorId[];
  hubUrl?: string | undefined;
};

function resolveConnectorIds(options: BuildHermesProfileConfigOptions): ConnectorId[] {
  if (options.connectorIds === undefined) {
    return options.connectorMode === "lite" ? liteConnectorIds() : defaultConnectorIds();
  }
  if (!Array.isArray(options.connectorIds) || options.connectorIds.length === 0) {
    throw new Error("Choose at least one active connector.");
  }
  return options.connectorIds;
}

export function buildHermesProfileConfig(options: BuildHermesProfileConfigOptions): PlainConfig {
  const profileName = options.profileName ?? DEFAULT_PROFILE_NAME;
  const mode = options.mode ?? "local";
  const connectorIds = resolveConnectorIds(options);
  const connectorMode = options.connectorIds ? "custom" : options.connectorMode ?? "full";
  const mcpServers: Record<string, HermesMcpServerConfig> = {};

  if (mode === "hosted") {
    if (!options.hubUrl) {
      throw new Error("Hosted mode requires --hub-url. Do not point hosted mode at the public marketing site by default.");
    }
    mcpServers.delx_wellness_hub = {
      url: validateHubUrl(options.hubUrl),
      headers: {
        Authorization: "Bearer ${WELLNESS_MCP_API_KEY}"
      }
    };
  } else {
    for (const connectorId of connectorIds) {
      const preset = CONNECTOR_PRESETS.find((candidate) => candidate.id === connectorId);
      if (!preset) throw new Error(`Unknown connector id: ${connectorId}`);
      const serverConfig = buildLocalMcpServerConfig(preset);
      if (serverConfig) mcpServers[connectorId] = serverConfig;
    }
  }

  return {
    skills: {
      external_dirs: [options.skillsDir]
    },
    mcp_servers: mcpServers,
    delx_wellness: {
      profile_name: profileName,
      mode,
      connector_mode: connectorMode,
      generated_by: "delx-wellness-hermes",
      onboarding: {
        required: true,
        template: "ONBOARDING.md",
        profile_path: "wellness-profile.json",
        next_step: `Run \`delx-wellness-hermes onboarding --profile ${shellWord(profileName)}\` or ask Hermes to use the delx-wellness-onboarding skill.`
      },
      connectors: CONNECTOR_PRESETS.map((preset) => ({
        id: preset.id,
        display_name: preset.displayName,
        enabled: mode === "hosted" ? preset.enabledByDefault : Object.hasOwn(mcpServers, preset.id),
        category: preset.category,
        privacy: preset.privacy,
        notes: preset.notes
      }))
    }
  };
}

export function parseHermesConfig(source: string): PlainConfig {
  if (!source.trim()) return {};
  let parsed: unknown;
  try {
    parsed = parse(source);
  } catch {
    throw new Error("Invalid Hermes configuration. Check your local config.yaml syntax.");
  }
  if (!isPlainObject(parsed)) throw new Error("Hermes config must be a YAML mapping");
  return parsed as PlainConfig;
}

export function stringifyHermesConfig(config: PlainConfig): string {
  return stringify(config, {
    lineWidth: 0,
    singleQuote: false
  });
}

export function validateHubUrl(hubUrl: string): string {
  const trimmed = hubUrl.trim();
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error("Hosted mode --hub-url must be a valid https:// URL.");
  }
  if (parsed.protocol !== "https:") {
    throw new Error("Hosted mode --hub-url must use https://.");
  }
  if (parsed.username || parsed.password) {
    throw new Error("Hosted mode --hub-url must not embed credentials.");
  }
  if (parsed.hostname.toLowerCase().replace(/\.+$/, "") === "wellness.delx.ai") {
    throw new Error("Do not point hosted mode at the public marketing site (wellness.delx.ai).");
  }
  if (parsed.search || parsed.hash) throw new Error("Use a hub endpoint without query parameters or fragments.");
  return trimmed;
}

export function mergeHermesConfig(existing: PlainConfig, generated: PlainConfig): PlainConfig {
  return {
    ...existing,
    skills: mergeSkillsConfig(asPlainObject(existing.skills), asPlainObject(generated.skills)),
    mcp_servers: mergeServers(asPlainObject(existing.mcp_servers), asPlainObject(generated.mcp_servers)),
    delx_wellness: generated.delx_wellness
  };
}

export function renderDryRunConfig(config: PlainConfig): string {
  return stringifyHermesConfig(redactSecrets(config));
}

export function redactSecrets<T>(value: T): T {
  if (typeof value === "string") {
    return value.replace(/((?:Bearer|Basic)\s+)\S+/gi, "$1[redacted]")
      .replace(/(https?:\/\/)[^\s/?#@]+@/gi, "$1[redacted]@")
      .replace(/([?&](?:key|api[_-]?key|access[_-]?token|token|password|signature)=)[^&#\s]*/gi, "$1[redacted]") as T;
  }
  if (Array.isArray(value)) return value.map((item) => redactSecrets(item)) as T;
  if (!isPlainObject(value)) return value;

  const redacted: PlainConfig = {};
  for (const [key, child] of Object.entries(value)) {
    if (isSecretLikeKey(key)) {
      redacted[key] = "[redacted]";
    } else {
      redacted[key] = redactSecrets(child);
    }
  }
  return redacted as T;
}

function mergeSkillsConfig(existing: PlainConfig, generated: PlainConfig): PlainConfig {
  const existingDirs = asStringArray(existing.external_dirs);
  const generatedDirs = asStringArray(generated.external_dirs);
  return {
    ...existing,
    ...generated,
    external_dirs: unique([...existingDirs, ...generatedDirs])
  };
}

function asPlainObject(value: unknown): PlainConfig {
  return isPlainObject(value) ? value as PlainConfig : {};
}

function asStringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isSecretLikeKey(key: string): boolean {
  return /authorization|token|secret|password|passphrase|api[_-]?key|private[_-]?key|cookie|bearer|credential/i.test(key);
}

function unique(values: string[]): string[] {
  return Array.from(new Set(values));
}


/** A smaller selection removes only entries with this installer's launch
 * signature. Keep unrelated servers and any custom fields on selected ones. */
function mergeServers(current: PlainConfig, selected: PlainConfig): PlainConfig {
  // An empty generated map must never turn a selection into a bulk removal.
  if (Object.keys(selected).length === 0) throw new Error("Choose at least one active connector.");
  // Archived entries may include local credentials or custom fields. Never
  // delete them, silently repoint them, or start them during a reinstall.
  for (const value of Object.values(current)) {
    const entry = asPlainObject(value);
    if (typeof entry.command !== "string" || !/(?:^|[\\/])npx(?:\.cmd)?$/i.test(entry.command)) continue;
    if (!Array.isArray(entry.args)) continue;
    const [first, second] = entry.args;
    const spec = first === "-y" || first === "--yes" ? second : first;
    const archived = typeof spec === "string" && /^(?:strava|fitbit)-mcp-unofficial(?:@|$)/.test(spec);
    if (archived) {
      throw new Error("Archived Fitbit or Strava package in this profile. Back up the profile and remove the old launch entries before retrying. No files were changed.");
    }
  }

  const result = { ...current };
  for (const preset of CONNECTOR_PRESETS) {
    if (!("packageName" in preset) || !preset.packageName) continue;
    const { id, packageName } = preset;
    const entry = asPlainObject(current[id]);
    const args = entry.args;
    const ours = entry.command === "npx" && Array.isArray(args) && args.length === 2 &&
      args[0] === "-y" && typeof args[1] === "string" &&
      (args[1] === packageName || args[1].startsWith(packageName + "@"));
    if (ours && !Object.hasOwn(selected, id)) delete result[id];
  }
  const hub = asPlainObject(current.delx_wellness_hub);
  const hubHeaders = asPlainObject(hub.headers);
  if (!Object.hasOwn(selected, "delx_wellness_hub") && hubHeaders.Authorization === "Bearer ${WELLNESS_MCP_API_KEY}") {
    delete result.delx_wellness_hub;
  }
  for (const [id, value] of Object.entries(selected)) {
    const old = asPlainObject(current[id]);
    const next = asPlainObject(value);
    if (id === "delx_wellness_hub") {
      // Do not forward existing headers or credentials to a new host.
      result[id] = old.url === next.url
        ? { ...old, ...next, headers: { ...asPlainObject(old.headers), ...asPlainObject(next.headers) } }
        : next;
    } else {
      if (old.url || (old.command && old.command !== next.command)) {
        throw new Error("An existing connector uses a different transport. Rename it before applying this selection.");
      }
      result[id] = { ...old, ...next };
    }
  }
  return result;
}
