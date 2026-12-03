/**
 * dsh-session-recall — model-facing cross-session full-text recall for
 * DeepSeek Harness.
 *
 * Registers the `recall` tool through `ctx.tools` and searches every session
 * the trusted `ctx.sessionQuery` seam can see — past and current, any
 * persistence backend. The bundle patch also turns the shipped opt-in FTS
 * index on and points it at a persistent on-disk database.
 *
 * Hosts with a skill registry (`ctx.skills`, provided by dsh-base through
 * `@deepseek-ai/dsh-skill`) additionally get the embedded
 * `session-retrospective` skill, which teaches the model to walk the
 * recall → /transcript → /eval chain unprompted. Registration is optional and
 * defensive: hosts without the seam (DSH 0.1.5) load the plugin unchanged.
 */
import type { Context } from '@deepseek-ai/cordis'
import type { ToolRunContext } from '@deepseek-ai/dsh-tools'
import type { RecallConfig } from './config.ts'
import { createRecallTool, type RecallApprovalVerdict, type RecallApprover } from './tool.ts'
import { mountRetrospectiveSkill } from './skill.ts'

export const name = 'session-recall'
export const inject = ['tools', 'sessionQuery']

export type { RecallArgs, RecallBestMatch, RecallDiagnostics, RecallItem, RecallReportFreshness, RecallResult, RecallScope } from './types.ts'
export { rankItems, rankingActive } from './rank.ts'
export type { RankingOptions, RankableItem } from './rank.ts'
export type { RecallConfig, NormalizedRecallConfig, AllProjectsPolicy, LineageFailurePolicy } from './config.ts'
export { normalizeRecallConfig, cwdAllowed, normalizeCwdPath, ALL_PROJECTS_POLICIES, LINEAGE_FAILURE_POLICIES } from './config.ts'
export { createRecallTool, RECALL_TOOL_DESCRIPTION } from './tool.ts'
export type { RecallQueryEngine, RecallApprovalVerdict, RecallApprover } from './tool.ts'
export { renderRecallText, recallContentBlocks, recallPresentationMeta, cjkZeroHitHint, cjkFallbackHint } from './render.ts'
export { isIndexOutage, rawScanSessions, discoverSessionsRoot, RAW_SCAN_DEFAULT_MAX_SESSIONS, RAW_SCAN_MAX_SESSIONS_MAX } from './resilient.ts'
export type { RawScanOptions, RawScanResult } from './resilient.ts'
export { clamp, id8, formatDate, hasCJK, normalizeQuery, firstLineClipped, snippetAround } from './util.ts'
export { redactText, normalizeRedactionMode, REDACTION_MODES } from './redact.ts'
export type { RedactionMode } from './redact.ts'
export { RETROSPECTIVE_SKILL, registerRetrospectiveSkill, mountRetrospectiveSkill } from './skill.ts'
export type { SkillRegistrationInput, SkillsSeam } from './skill.ts'

/** The slice of `@deepseek-ai/dsh-user-approval` the plugin consumes, structural for wiring. */
interface ApprovalLike {
  request(req: { agent: unknown; toolName: string; reason?: string }): Promise<RecallApprovalVerdict>
}

/**
 * Build the optional approval seam for `allProjectsPolicy: 'confirm'`: ask
 * `ctx.get('approval')` when the service is composed and the call carries an agent;
 * fail closed (`'unavailable'`) otherwise. Direct `ctx.approval` throws unless
 * the service is declared in `inject`, and this seam is optional. Never throws.
 */
function makeApprover(ctx: Context): RecallApprover | undefined {
  const approval = ctx.get('approval') as ApprovalLike | undefined
  if (approval == null || typeof approval.request !== 'function') return undefined
  return async (exec: ToolRunContext, reason: string): Promise<RecallApprovalVerdict> => {
    const agent = exec.agent
    if (agent == null) return 'unavailable'
    try {
      return await approval.request({ agent, toolName: 'recall', reason })
    } catch {
      return 'unavailable'
    }
  }
}

/**
 * Plugin entry: mount the `recall` tool on the global tool registry, then
 * register the embedded `session-retrospective` skill when the host exposes
 * the optional skills seam. The skill registration never fails plugin
 * loading; its disposer is yielded after the tool's so teardown unwinds in
 * reverse registration order.
 */
export function apply(ctx: Context, config?: RecallConfig): void {
  ctx.effect(
    function* () {
      yield ctx.tools.register(createRecallTool(config, ctx.sessionQuery, makeApprover(ctx)))
      const disposeSkill = mountRetrospectiveSkill(ctx)
      if (disposeSkill != null) yield disposeSkill
    },
    'session-recall lifecycle',
  )
}
