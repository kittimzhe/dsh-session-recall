/**
 * The bundled `session-retrospective` skill: the three-step session
 * retrospective chain (locate → evidence → measure) as model instructions.
 *
 * The `recall` tool already hands the model every field the other two
 * session plugins need (`sessionId`, `artifactPath`, `reportFreshness`), but
 * the chain itself — when to search, then export, then grade — had to be
 * assembled by the user by hand. This skill teaches the model to walk it
 * unprompted, and degrades step-by-step when a plugin in the chain is absent.
 *
 * Registration goes through the host's `ctx.skills` registry
 * (`@deepseek-ai/dsh-skill`, provided by dsh-base). That package is NOT a
 * dependency of this plugin: like `RecallQueryEngine` for the search seam, the
 * registration surface is self-declared below as a minimal structural type,
 * acquired defensively (`ctx.get('skills')` first, a plain context property
 * second) because hosts without a skill registry (DSH 0.1.5) must keep
 * loading this plugin unchanged.
 */
import type { Context } from '@deepseek-ai/cordis'

/**
 * Minimal structural type of `SkillRegistration` from `@deepseek-ai/dsh-skill`
 * (lib/types/index.d.ts:79 — `Omit<SkillDefinition, 'invocation' | 'provider'>`
 * plus optional `invocation`/`provider`): only the fields this plugin sets.
 * `path`, `source`, `provider`, `resourceBase`, and `rank` are registry-owned
 * and deliberately omitted.
 */
export interface SkillRegistrationInput {
  /** Kebab-case identifier (`^[a-z0-9]+(?:-[a-z0-9]+)*$`). */
  readonly name: string
  /** Short routing description shown by discovery consumers. */
  readonly description: string
  /** Optional extra routing guidance. */
  readonly whenToUse?: string
  /** Markdown instruction body loaded when the skill is invoked. */
  readonly content: string
  /** Invocation controls; omission permits both model and user surfaces. */
  readonly invocation?: { readonly modelInvocable: boolean; readonly userInvocable: boolean }
  /** Parsed optional metadata object. */
  readonly metadata?: Readonly<Record<string, unknown>>
}

/**
 * The slice of `ctx.skills` (`SkillRegistry`) this plugin consumes,
 * structural for wiring — `register` files a borrowed readonly runtime skill
 * into the calling context's layer and returns a teardown disposer.
 */
export interface SkillsSeam {
  register(input: SkillRegistrationInput): unknown
}

/**
 * The skill this plugin registers. Omitting `invocation` keeps the default
 * both-surfaces policy (model-facing catalog and user `/session-retrospective`
 * invocation); omitting `provider` lets the registry label it `runtime`.
 */
export const RETROSPECTIVE_SKILL: SkillRegistrationInput = {
  name: 'session-retrospective',
  description: 'Walk the session retrospective chain: locate past work with recall, export evidence with /transcript, grade it with /eval.',
  whenToUse:
    'The user refers to earlier work, asks for a retrospective or evidence about past sessions, or wants to compare agent performance over time — "how did we fix that bug last time", "give me evidence for last week\'s session", "has the agent gotten better lately".',
  content: `# Session retrospective: recall → /transcript → /eval

Walk this chain whenever the user points at past sessions — "how did we fix that bug last time?", "give me an evidence report for last week's session", "has the agent gotten better recently?" One chain answers all three: which session it was, what exactly happened, and how well it went.

## Step 1 — Locate: the \`recall\` tool (this plugin)

- Extract search terms from the user's own wording and call \`recall({ query })\`. English and code identifiers match whole words; a zero-hit Chinese (CJK) query automatically falls back to a substring scan, so try the user's phrasing first.
- The default scope is the current project directory. Only when the user clearly wants history beyond this project, pass \`all_projects: true\` — the deployment may ignore it or ask the user for approval.
- Narrow the corpus to the question: \`since_days\` (only sessions newer than N days), \`tools\` (e.g. \`["bash"]\`), or \`errors_only: true\` when the question is about failures.
- From each hit read \`sessionId\`, \`artifactPath\`, and \`reportFreshness\`. \`artifactPath\` is the newest report dsh-session-export already wrote for that session (null when none exists). \`reportFreshness.stale: true\` means the session demonstrably has events newer than the report — plan to refresh it in step 2 before citing it.

## Step 2 — Evidence: \`/transcript\` (dsh-session-export)

- Run \`/transcript --id <sessionId>\`. The model-facing equivalent is the \`transcript_export\` tool (\`transcript_export({ session_id })\`) — prefer it when the tool registry has it; the command carries the full flag surface.
- To narrow a long session, add \`--query <phrase>\`: the export keeps only the entries the session-query full-text search matches. Put \`--query\` last on the line — the phrase takes the rest of the command line, no quoting needed.
- Sensitive content: add \`--mask\` to redact likely secrets from the report (or \`--mask-hash\` for deterministic \`#xxxxxxxx\` markers).
- Machine consumption: add \`--jsonl\` for a one-JSON-object-per-entry evidence slice.
- When the hit's report is not stale and the user only wants a citation, use the hit's \`artifactPath\` directly — no re-export needed.

## Step 3 — Measure: \`/eval\` (dsh-session-eval)

- Run \`/eval --id <sessionId>\` for a deterministic grade card (reliability, re-ask, tool load, evidence order). These commands are user-facing: give the user the exact command, or call a model-facing eval tool when the deployment exposes one.
- Add \`--attach\` to write the grade card next to the evidence report (\`<artifact>.grade.json\` beside the newest export in \`dsh-transcripts/\`), so evidence and grade live together.
- Regression against a pinned baseline: \`/eval-baseline compare\` (accepts \`--id <sessionId>\` to grade another session).
- Trend across sessions: \`/eval-history\`.

## Degrade rules

- A missing command means its plugin is not installed: no \`/transcript\` → dsh-session-export is absent; no \`/eval\` / \`/eval-baseline\` / \`/eval-history\` → dsh-session-eval is absent. Tell the user exactly what is missing, then continue with the steps that remain — recall alone still locates the session and its artifact path.
- Whenever you cite session content, give the report path (\`artifactPath\`) and the \`sessionId\` alongside the claim. Never paraphrase session history without a source: quote from a fresh export or point at the report.
`,
}

/**
 * Acquire the skills seam defensively. `ctx.get(name)` reads the service
 * store without the `inject` requirement (the same optional-service pattern
 * this plugin uses for 'approval'); hosts or test doubles that expose the
 * registry as a plain property are covered by the direct read, wrapped in
 * try/catch because Cordis throws on undeclared service property reads.
 */
function skillsSeamOf(ctx: Context): SkillsSeam | undefined {
  try {
    const viaGet = typeof ctx.get === 'function' ? ctx.get('skills') : undefined
    if (viaGet != null && typeof viaGet === 'object') return viaGet as SkillsSeam
  } catch {
    // no reflect service or a hostile host: fall through to the direct read
  }
  try {
    const direct = (ctx as { skills?: unknown }).skills
    if (direct != null && typeof direct === 'object') return direct as SkillsSeam
  } catch {
    // 'skills' is not in this plugin's inject, so the property read may throw
  }
  return undefined
}

/**
 * Register the bundled skill and return its teardown disposer for the caller
 * to yield as a Cordis effect (preserving composite teardown order), or null
 * when no usable seam exists. Never throws: a registry rejection (same-name
 * first-wins is already a warning inside the registry; reserved names throw)
 * must not fail plugin loading on hosts that do have the seam.
 */
export function mountRetrospectiveSkill(ctx: Context): (() => void) | null {
  const seam = skillsSeamOf(ctx)
  if (seam == null || typeof seam.register !== 'function') return null
  try {
    const dispose = seam.register(RETROSPECTIVE_SKILL)
    // `unknown` narrows to `Function`, not `() => void`; the cast is the seam contract.
    if (typeof dispose === 'function') return dispose as () => void
    return () => {} // a seam that returns no disposer: nothing to tear down
  } catch {
    return null
  }
}

/**
 * Defensive registration of the bundled `session-retrospective` skill.
 * Returns true when the host accepted it, false when the host has no skills
 * registry (DSH 0.1.5) or the registration was refused — either way plugin
 * loading is unaffected. The disposer is threaded through
 * {@link mountRetrospectiveSkill} by the plugin entry.
 */
export function registerRetrospectiveSkill(ctx: Context): boolean {
  return mountRetrospectiveSkill(ctx) != null
}
