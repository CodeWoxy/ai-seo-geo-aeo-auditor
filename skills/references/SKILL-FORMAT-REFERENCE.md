# SKILL.md Authoring Format — Reference (downloaded)

> **Provenance:** Extracted from the official **skill-creator** skill in Anthropic's public
> skills repository: **https://github.com/anthropics/skills** (`skills/skill-creator/SKILL.md`,
> Apache-2.0). This is the canonical "actual skills" format the industry uses for Markdown
> rulebooks. The project's four agent rulebooks in `skills/` follow this anatomy.
> Downloaded: 2026-11-30.

---

## Anatomy of a Skill

```
skill-name/
├── SKILL.md (required)
│   ├── YAML frontmatter (name, description required)
│   └── Markdown instructions
└── Bundled Resources (optional)
    ├── scripts/    - Executable code for deterministic/repetitive tasks
    ├── references/ - Docs loaded into context as needed
    └── assets/     - Files used in output (templates, icons, fonts)
```

## Frontmatter

- **name**: Skill identifier.
- **description**: When to trigger, what it does. This is the primary triggering/selection
  mechanism — include both what the skill does AND the specific contexts when to use it. All
  "when to use" info goes here, not in the body.
- **compatibility** (optional, rarely needed): Required tools, dependencies.

## Progressive Disclosure (3-level loading)

1. **Metadata** (name + description) — always in context (~100 words)
2. **SKILL.md body** — in context whenever the skill triggers (<500 lines ideal)
3. **Bundled resources** — as needed (unlimited; scripts can execute without loading)

**Key patterns:**

- Keep `SKILL.md` under 500 lines; if approaching this limit, add a layer of hierarchy with clear
  pointers to where to follow up.
- Reference files clearly from `SKILL.md` with guidance on when to read them.
- For large reference files (>300 lines), include a table of contents.
- **Domain organization:** when a skill supports multiple domains/variants, organize by variant
  (`references/aws.md`, `references/gcp.md`, …) and have the model read only the relevant file.

## Writing patterns

Prefer the imperative form in instructions.

**Defining output formats** — do it like this:

```markdown
## Report structure
ALWAYS use this exact template:
# [Title]
## Executive summary
## Key findings
## Recommendations
```

**Examples pattern:**

```markdown
## Commit message format
**Example 1:**
Input: Added user authentication with JWT tokens
Output: feat(auth): implement JWT-based authentication
```

## Writing style

- Explain *why* things are important in lieu of heavy-handed musty MUSTs.
- Use theory of mind; keep the skill general, not super-narrow to specific examples.
- Draft, then re-read with fresh eyes and improve.

## Evaluation loop (for maintaining skills)

1. Decide what the skill should do and roughly how
2. Write a draft
3. Create 2–3 realistic test prompts; run them with and without the skill
4. Draft quantitative assertions; grade runs
5. Rewrite based on feedback; repeat; expand the test set

---

## How this project applies the format

The four rulebooks in `skills/*.md` are *runtime system prompts* loaded by
`src/skills/skillLoader.ts` (not editor-triggered skills), so this project maps the format as:

| Anthropic skill concept | This project's adaptation |
| --- | --- |
| `SKILL.md` per skill folder | One flat file per agent: `skills/01-…md` … `skills/04-…md` |
| YAML frontmatter `name`/`description` | Same, plus `agent`, `tools`, `output` metadata fields (loader strips or uses them) |
| Body = instructions | Body = audit rules, thresholds, tool-use policy, output JSON contract |
| `references/` subfolder | `skills/references/` holds downloaded norms (llms.txt spec, this file); the loader intentionally loads only `skills/[0-9][0-9]-*.md` |
| "Report structure" template | The exact output JSON schema each agent must return |
| Progressive disclosure | The orchestrator injects only that agent's rulebook + compact telemetry, never raw HTML |

*Source: https://github.com/anthropics/skills — skills/skill-creator/SKILL.md (Apache-2.0).*
