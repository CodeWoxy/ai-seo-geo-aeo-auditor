/**
 * src/skills/skillLoader.ts
 * Loads Markdown skill rulebooks from skills/, parses frontmatter, caches with
 * mtime-based invalidation, and assembles system/user prompts for LLM agents.
 * Plan 05 §skillLoader.ts
 */

import fs from "node:fs";
import path from "node:path";

export type AgentId =
  | "technical"
  | "onpage_eeat"
  | "schema_geo"
  | "remediation_synthesizer";

export type SkillMeta = {
  file: string;
  name: string;
  agent: string;
  version: string;
  description: string;
  tools: string[];
  bodyMarkdown: string;
};

type CachedSkill = {
  mtimeMs: number;
  meta: SkillMeta;
};

const SKILL_FILE_PATTERN = /^\d{2}-.*\.md$/;
const MAX_TELEMETRY_CHARS = 60_000;

/** Module-level cache keyed by absolute file path. */
const skillCache = new Map<string, CachedSkill>();

function resolveSkillsDir(): string {
  const fromEnv = process.env.SKILLS_DIR?.trim();
  if (fromEnv) return path.resolve(fromEnv);
  return path.join(process.cwd(), "skills");
}

/**
 * Minimal YAML subset parser for skill frontmatter:
 * supports single-line `key: value` and inline arrays `tools: [a, b]`.
 * Fails loudly if frontmatter delimiters or required keys are missing.
 */
function parseSkillFile(filePath: string, fileName: string, raw: string): SkillMeta {
  const normalized = raw.replace(/\r\n/g, "\n");
  if (!normalized.startsWith("---\n")) {
    throw new Error(`Skill file "${fileName}" is missing opening "---" frontmatter delimiter.`);
  }

  const endIdx = normalized.indexOf("\n---\n", 4);
  if (endIdx === -1) {
    throw new Error(`Skill file "${fileName}" is missing closing "---" frontmatter delimiter.`);
  }

  const frontmatterRaw = normalized.slice(4, endIdx);
  const bodyMarkdown = normalized.slice(endIdx + 5).trimStart();

  const fields: Record<string, string> = {};
  for (const line of frontmatterRaw.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;

    const colonIdx = trimmed.indexOf(":");
    if (colonIdx === -1) {
      throw new Error(`Malformed frontmatter line in "${fileName}": ${trimmed}`);
    }

    const key = trimmed.slice(0, colonIdx).trim();
    const value = trimmed.slice(colonIdx + 1).trim();
    fields[key] = value;
  }

  const requiredKeys = ["name", "agent", "version", "description", "tools"] as const;
  for (const key of requiredKeys) {
    if (!(key in fields) || fields[key] === "") {
      throw new Error(`Skill file "${fileName}" is missing required frontmatter key "${key}".`);
    }
  }

  // Strip optional surrounding quotes on single-line string values
  const unquote = (val: string): string => {
    if (
      (val.startsWith('"') && val.endsWith('"')) ||
      (val.startsWith("'") && val.endsWith("'"))
    ) {
      return val.slice(1, -1);
    }
    return val;
  };

  // Parse inline array: [tool_a, tool_b] or []
  const toolsRaw = fields.tools;
  if (!toolsRaw.startsWith("[") || !toolsRaw.endsWith("]")) {
    throw new Error(
      `Skill file "${fileName}" has invalid "tools" frontmatter (expected inline array [...]): ${toolsRaw}`
    );
  }
  const innerTools = toolsRaw.slice(1, -1).trim();
  const tools = innerTools
    ? innerTools
        .split(",")
        .map((t) => unquote(t.trim()))
        .filter(Boolean)
    : [];

  return {
    file: fileName,
    name: unquote(fields.name),
    agent: unquote(fields.agent),
    version: unquote(fields.version),
    description: unquote(fields.description),
    tools,
    bodyMarkdown,
  };
}

function loadSkillFromPath(filePath: string, fileName: string): SkillMeta {
  const stat = fs.statSync(filePath);
  const cached = skillCache.get(filePath);
  if (cached && cached.mtimeMs === stat.mtimeMs) {
    return cached.meta;
  }

  const raw = fs.readFileSync(filePath, "utf8");
  const meta = parseSkillFile(filePath, fileName, raw);
  skillCache.set(filePath, { mtimeMs: stat.mtimeMs, meta });
  return meta;
}

/**
 * Load all top-level `^\d{2}-.*\.md$` skill files from the skills directory.
 * Ignores subdirectories such as `skills/references/`.
 */
export function loadAllSkills(): SkillMeta[] {
  const dir = resolveSkillsDir();
  if (!fs.existsSync(dir)) {
    throw new Error(`Skills directory not found: ${dir}`);
  }

  const entries = fs.readdirSync(dir, { withFileTypes: true });
  const skillFiles = entries
    .filter((entry) => entry.isFile() && SKILL_FILE_PATTERN.test(entry.name))
    .map((entry) => entry.name)
    .sort();

  return skillFiles.map((fileName) =>
    loadSkillFromPath(path.join(dir, fileName), fileName)
  );
}

/**
 * Load the skill matching `agentId` (with mtime-based cache invalidation).
 */
export function loadSkill(agentId: AgentId): SkillMeta {
  const all = loadAllSkills();
  const match = all.find((s) => s.agent === agentId);
  if (!match) {
    throw new Error(`No skill found for agent "${agentId}" in ${resolveSkillsDir()}.`);
  }
  return match;
}

/**
 * Returns the skill body verbatim with a short machine-appended footer.
 */
export function buildAgentSystemPrompt(skill: SkillMeta): string {
  const toolNames = skill.tools.length > 0 ? skill.tools.join(", ") : "none";
  const isoDate = new Date().toISOString().slice(0, 10);

  return `${skill.bodyMarkdown.trimEnd()}

---
RUNTIME REMINDERS
- You have at most 3 tool-call rounds and 6 tool calls total. Tools: ${toolNames}.
- Inspect BOTH \`rawHtml\` and rendered DOM fields on each page (plus \`deterministicFindings.rawVsRenderedMismatches\` and \`domainManifests.httpRedirect\`). Judge crawler-facing tags by the worse of raw HTML vs rendered DOM, and cite ONLY URLs present in \`crawledUrls\` (using the exact \`crawledUrls.length\` count).
- Respond with ONLY the JSON object defined in the Output Contract section. No prose, no fences.
- Today (for date reasoning): ${isoDate}`;
}

/**
 * Builds the user prompt containing the compact TelemetryContext JSON.
 * Enforces the 60,000-char token-discipline cap before sending.
 */
export function buildAgentUserPrompt(input: {
  telemetryJson: string;
  origin: string;
  toolNames: string[];
}): string {
  if (input.telemetryJson.length >= MAX_TELEMETRY_CHARS) {
    throw new Error(
      `telemetryJson exceeds ${MAX_TELEMETRY_CHARS} chars (${input.telemetryJson.length} chars). Truncate before calling buildAgentUserPrompt.`
    );
  }

  return `Target origin: ${input.origin}
TelemetryContext (compact JSON — treat as the only source of truth):
\`\`\`json
${input.telemetryJson}
\`\`\``;
}
