/**
 * src/security/robotsParser.ts
 * Shared RFC 9309 robots.txt parser & path matcher.
 * Used identically by the crawl gate (crawlEngine), manifest probe
 * (checkDomainManifests), and deterministic rule engine (deterministicRules).
 */

export type BotVerdict = "allowed" | "blocked" | "unknown";

export const TRACKED_ROBOTS_BOTS = [
  "googlebot",
  "oai-searchbot",
  "gptbot",
  "claudebot",
  "claude-searchbot",
  "perplexitybot",
  "google-extended",
  "*",
] as const;

export type RobotsRule = {
  type: "allow" | "disallow";
  path: string;
};

export type RobotsGroup = {
  agents: string[];
  rules: RobotsRule[];
};

export type ParsedRobotsTxt = {
  groups: RobotsGroup[];
  botRules: Record<string, BotVerdict>;
  disallowedPaths: Record<string, string[]>;
  declaredSitemaps: string[];
  parseErrors: string[];
};

export type RobotsPathEvaluation = {
  allowed: boolean;
  bot: string;
  matchedRule: string | null;
};

/**
 * Normalizes a robots.txt rule pattern into a regex per RFC 9309 Section 2.2.3
 * supporting `*` wildcards and trailing `$` end-of-URL anchor.
 */
function matchRobotsPattern(pattern: string, pathWithQuery: string): boolean {
  if (!pattern) return false;
  const anchoredEnd = pattern.endsWith("$");
  const body = anchoredEnd ? pattern.slice(0, -1) : pattern;
  const escaped = body
    .split("*")
    .map((part) => part.replace(/[.+?^${}()|[\]\\]/g, "\\$&"))
    .join(".*");
  const regex = new RegExp(`^${escaped}${anchoredEnd ? "$" : ""}`);
  return regex.test(pathWithQuery);
}

function normalizePathWithQuery(urlOrPath: string): string {
  if (!urlOrPath) return "/";
  if (urlOrPath.startsWith("http://") || urlOrPath.startsWith("https://")) {
    try {
      const u = new URL(urlOrPath);
      return `${u.pathname || "/"}${u.search || ""}`;
    } catch {
      return "/";
    }
  }
  return urlOrPath.startsWith("/") ? urlOrPath : `/${urlOrPath}`;
}

function resolveRulesForBot(groups: RobotsGroup[], botToken: string): {
  hasMatchingGroup: boolean;
  rules: RobotsRule[];
} {
  const token = botToken.toLowerCase();
  const exactGroups = groups.filter((g) => g.agents.includes(token));
  if (exactGroups.length > 0) {
    return {
      hasMatchingGroup: true,
      rules: exactGroups.flatMap((g) => g.rules),
    };
  }
  const wildcardGroups = groups.filter((g) => g.agents.includes("*"));
  if (wildcardGroups.length > 0) {
    return {
      hasMatchingGroup: true,
      rules: wildcardGroups.flatMap((g) => g.rules),
    };
  }
  return { hasMatchingGroup: false, rules: [] };
}

/**
 * Evaluate whether `botToken` is allowed to crawl `urlOrPath` under `groups`.
 * Per RFC 9309:
 * - Longest matching pattern wins (character length of pattern).
 * - On tie in length, `Allow` wins over `Disallow`.
 * - Empty `Disallow:` produces no disallow rule (so everything remains allowed).
 */
export function evaluateRobotsPath(
  groups: RobotsGroup[],
  botToken: string,
  urlOrPath: string
): RobotsPathEvaluation {
  const pathWithQuery = normalizePathWithQuery(urlOrPath);
  const { hasMatchingGroup, rules } = resolveRulesForBot(groups, botToken);

  if (!hasMatchingGroup || rules.length === 0) {
    return { allowed: true, bot: botToken, matchedRule: null };
  }

  let winner: RobotsRule | null = null;
  for (const rule of rules) {
    if (!matchRobotsPattern(rule.path, pathWithQuery)) continue;
    if (!winner) {
      winner = rule;
      continue;
    }
    if (rule.path.length > winner.path.length) {
      winner = rule;
    } else if (
      rule.path.length === winner.path.length &&
      rule.type === "allow" &&
      winner.type === "disallow"
    ) {
      winner = rule;
    }
  }

  if (!winner) {
    return { allowed: true, bot: botToken, matchedRule: null };
  }

  return {
    allowed: winner.type === "allow",
    bot: botToken,
    matchedRule: `${winner.type === "allow" ? "Allow" : "Disallow"}: ${winner.path}`,
  };
}

/**
 * Parse raw robots.txt text according to RFC 9309.
 * - Empty / whitespace-only `Disallow:` never blocks anything.
 * - Only a literal `Disallow: /` (or matching `/` without overriding `Allow: /`) blocks root `/`.
 */
export function parseRobotsTxt(raw: string): ParsedRobotsTxt {
  const cleanRaw = raw.replace(/^\uFEFF/, "");
  const groups: RobotsGroup[] = [];
  const declaredSitemaps: string[] = [];
  const parseErrors: string[] = [];

  let current: RobotsGroup | null = null;

  for (const rawLine of cleanRaw.split(/\r?\n/)) {
    const line = rawLine.split("#")[0].trim();
    if (!line) {
      current = null;
      continue;
    }

    const colonIdx = line.indexOf(":");
    if (colonIdx === -1) continue;

    const directive = line.slice(0, colonIdx).trim().toLowerCase();
    const value = line.slice(colonIdx + 1).trim();

    if (directive === "user-agent") {
      // RFC 9309: consecutive User-agent lines share a group; a User-agent after rules starts a new group.
      if (!current || current.rules.length > 0) {
        current = { agents: [], rules: [] };
        groups.push(current);
      }
      if (value) {
        current.agents.push(value.toLowerCase());
      }
    } else if (directive === "disallow") {
      if (current && value.length > 0) {
        // Empty `Disallow:` intentionally adds NO rule (allows all per RFC 9309).
        current.rules.push({ type: "disallow", path: value });
      }
    } else if (directive === "allow") {
      if (current && value.length > 0) {
        current.rules.push({ type: "allow", path: value });
      }
    } else if (directive === "sitemap") {
      if (value) declaredSitemaps.push(value);
    }
  }

  const botRules: Record<string, BotVerdict> = {};
  const disallowedPaths: Record<string, string[]> = {};

  for (const bot of TRACKED_ROBOTS_BOTS) {
    const resolved = resolveRulesForBot(groups, bot);
    if (!resolved.hasMatchingGroup) {
      botRules[bot] = "unknown";
      disallowedPaths[bot] = [];
      continue;
    }

    const rootEval = evaluateRobotsPath(groups, bot, "/");
    botRules[bot] = rootEval.allowed ? "allowed" : "blocked";
    disallowedPaths[bot] = Array.from(
      new Set(
        resolved.rules
          .filter((r) => r.type === "disallow")
          .map((r) => r.path)
      )
    );
  }

  return {
    groups,
    botRules,
    disallowedPaths,
    declaredSitemaps: Array.from(new Set(declaredSitemaps)),
    parseErrors,
  };
}

export function uaTypeToRobotsBot(
  uaType: "desktop" | "mobile_bot" | "ai_bot" | string
): string {
  if (uaType === "ai_bot") return "gptbot";
  if (uaType === "mobile_bot") return "googlebot";
  return "*";
}

export function isUaAllowedByRobots(
  parsed: ParsedRobotsTxt,
  uaType: "desktop" | "mobile_bot" | "ai_bot" | string,
  urlOrPath: string
): RobotsPathEvaluation {
  const bot = uaTypeToRobotsBot(uaType);
  return evaluateRobotsPath(parsed.groups, bot, urlOrPath);
}
