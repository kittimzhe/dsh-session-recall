import { describe, expect, it } from 'vitest'
import type { Context } from '@deepseek-ai/cordis'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'
import { apply } from '../src/index.ts'
import { RETROSPECTIVE_SKILL, registerRetrospectiveSkill, type SkillRegistrationInput } from '../src/skill.ts'

/**
 * The public skill-name grammar from @deepseek-ai/dsh-skill
 * (lib/index.js: `SKILL_NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/`), inlined so the
 * test does not depend on a package this plugin deliberately avoids.
 */
const SKILL_NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/

/** Provider label the registry reserves for runtime registrations. */
const RUNTIME_PROVIDER = 'runtime'

/**
 * Fake `ctx.skills` registry mirroring the real SkillRegistry.register
 * contract: validate → first-wins with a no-op disposer for duplicates →
 * return the disposer that removes the entry.
 */
function makeSkills() {
  const registered = new Map<string, SkillRegistrationInput>()
  const registerCalls: SkillRegistrationInput[] = []
  const warnCalls: string[] = []
  return {
    registered,
    registerCalls,
    warnCalls,
    register(input: SkillRegistrationInput): () => void {
      registerCalls.push(input)
      if (!SKILL_NAME.test(input.name)) throw new Error(`invalid skill name "${input.name}"`)
      if (input.description.length === 0) throw new Error(`skill "${input.name}" requires a description`)
      if (registered.has(input.name)) {
        warnCalls.push(`runtime skill "${input.name}" ignored because it is already registered`)
        return () => {}
      }
      registered.set(input.name, input)
      return () => {
        registered.delete(input.name)
      }
    },
  }
}

type Skills = ReturnType<typeof makeSkills>

/** Mock context exercising the `ctx.get('skills')` acquisition path. */
interface MockCtx extends Context {
  calls: string[]
  disposers: Array<() => void>
  __tools: { register(tool: ToolDefinition): () => void }
  __skills?: Skills
}

function makeCtx(skills?: Skills): MockCtx {
  const calls: string[] = []
  const disposers: Array<() => void> = []
  const ctx = {
    calls,
    disposers,
    tools: {
      register(tool: ToolDefinition): () => void {
        calls.push(`tools.register:${tool.name}`)
        return () => {
          calls.push(`tools.dispose:${tool.name}`)
        }
      },
    },
    sessionQuery: undefined,
    get: (name: string): unknown => (name === 'skills' ? skills : undefined),
    effect: (execute: () => unknown, label?: string): (() => void) => {
      calls.push(`effect:${label ?? 'anonymous'}`)
      const value = execute()
      const collect = (dispose: unknown): void => {
        if (typeof dispose !== 'function') throw new TypeError('Invalid effect')
        disposers.push(dispose as () => void)
      }
      if (typeof value === 'function') collect(value)
      else if (value != null && typeof (value as Iterable<unknown>)[Symbol.iterator] === 'function') {
        for (const dispose of value as Iterable<unknown>) collect(dispose)
      } else if (value != null) throw new TypeError('Invalid effect')
      return () => {
        for (const dispose of disposers.splice(0).reverse()) dispose()
      }
    },
  }
  return ctx as unknown as MockCtx
}

describe('RETROSPECTIVE_SKILL literal', () => {
  it('uses a kebab-case name that clears the public grammar and reserved words', () => {
    expect(RETROSPECTIVE_SKILL.name).toBe('session-retrospective')
    expect(SKILL_NAME.test(RETROSPECTIVE_SKILL.name)).toBe(true)
    // 'runtime' is the registry's reserved provider label and a reserved
    // SkillSource bucket — the name must not collide with it in any segment.
    expect(RETROSPECTIVE_SKILL.name).not.toBe(RUNTIME_PROVIDER)
    expect(RETROSPECTIVE_SKILL.name.split('-')).not.toContain(RUNTIME_PROVIDER)
  })

  it('carries a one-line routing description and a whenToUse trigger', () => {
    expect(RETROSPECTIVE_SKILL.description).toMatch(/^Walk the session retrospective chain[^.]+\.$/)
    expect(RETROSPECTIVE_SKILL.description).not.toContain('\n')
    expect(typeof RETROSPECTIVE_SKILL.whenToUse).toBe('string')
    expect(RETROSPECTIVE_SKILL.whenToUse).toContain('past sessions')
  })

  it('keeps the model-facing body in English (repo copy convention)', () => {
    expect(RETROSPECTIVE_SKILL.content).not.toMatch(/[\u3400-\u9fff\uf900-\ufaff]/)
  })

  it('structures the body as the three steps plus degrade rules', () => {
    const content = RETROSPECTIVE_SKILL.content
    expect(content).toContain('# Session retrospective: recall → /transcript → /eval')
    expect(content).toContain('## Step 1 — Locate: the `recall` tool (this plugin)')
    expect(content).toContain('## Step 2 — Evidence: `/transcript` (dsh-session-export)')
    expect(content).toContain('## Step 3 — Measure: `/eval` (dsh-session-eval)')
    expect(content).toContain('## Degrade rules')
    // (a) when to walk the chain, with trigger phrasings
    expect(content).toContain('how did we fix that bug last time')
    expect(content).toContain("give me an evidence report for last week's session")
    expect(content).toContain('has the agent gotten better recently')
  })

  it('teaches the recall step: query extraction, scope, narrowing, hit fields', () => {
    const content = RETROSPECTIVE_SKILL.content
    expect(content).toContain('recall({ query })')
    expect(content).toContain('all_projects: true')
    expect(content).toContain('since_days')
    expect(content).toContain('errors_only: true')
    expect(content).toContain('sessionId')
    expect(content).toContain('artifactPath')
    expect(content).toContain('reportFreshness')
    expect(content).toContain('stale: true')
  })

  it('teaches the evidence step with the exact /transcript command surface', () => {
    const content = RETROSPECTIVE_SKILL.content
    expect(content).toContain('/transcript --id <sessionId>')
    expect(content).toContain('transcript_export({ session_id })')
    expect(content).toContain('--query <phrase>')
    expect(content).toContain('--mask')
    expect(content).toContain('--jsonl')
  })

  it('teaches the measurement step with the exact /eval command surface', () => {
    const content = RETROSPECTIVE_SKILL.content
    expect(content).toContain('/eval --id <sessionId>')
    expect(content).toContain('--attach')
    expect(content).toContain('/eval-baseline compare')
    expect(content).toContain('/eval-history')
  })

  it('teaches the degrade rules: missing plugin, sourced citations', () => {
    const content = RETROSPECTIVE_SKILL.content
    expect(content).toContain('dsh-session-export is absent')
    expect(content).toContain('dsh-session-eval is absent')
    expect(content).toContain('Never paraphrase session history without a source')
  })
})

describe('registerRetrospectiveSkill', () => {
  it('registers the literal through ctx.get("skills") and returns true', () => {
    const skills = makeSkills()
    const ctx = makeCtx(skills)
    expect(registerRetrospectiveSkill(ctx)).toBe(true)
    expect(skills.registerCalls).toHaveLength(1)
    const sent = skills.registerCalls[0]!
    expect(sent).toBe(RETROSPECTIVE_SKILL)
    expect(sent.name).toBe('session-retrospective')
    expect(sent.description).toBe(RETROSPECTIVE_SKILL.description)
    expect(sent.whenToUse).toBe(RETROSPECTIVE_SKILL.whenToUse)
    expect(sent.content).toBe(RETROSPECTIVE_SKILL.content)
    // invocation omitted → the registry defaults to model+user surfaces
    expect(sent.invocation).toBeUndefined()
    expect(skills.registered.get('session-retrospective')).toBe(RETROSPECTIVE_SKILL)
  })

  it('falls back to a plain skills property when ctx.get misses or throws', () => {
    const skills = makeSkills()
    const viaProperty = makeCtx(undefined)
    Object.assign(viaProperty, { skills })
    expect(registerRetrospectiveSkill(viaProperty)).toBe(true)
    expect(skills.registerCalls).toHaveLength(1)

    const hostileGet = makeCtx(undefined)
    Object.assign(hostileGet, { skills })
    hostileGet.get = (): unknown => {
      throw new Error('reflect store exploded')
    }
    expect(registerRetrospectiveSkill(hostileGet)).toBe(true)
    expect(skills.registerCalls).toHaveLength(2)
  })

  it('returns false without throwing when the host has no skills registry', () => {
    const ctx = makeCtx(undefined)
    expect(registerRetrospectiveSkill(ctx)).toBe(false)
    expect(ctx.calls).toEqual([])
  })

  it('returns false without throwing when ctx is a proxy that throws on undeclared reads', () => {
    const ctx = makeCtx(undefined)
    const proxy = new Proxy(ctx, {
      get(target, prop, receiver) {
        if (prop === 'skills') throw new Error('cannot get property "skills" without inject')
        return Reflect.get(target, prop, receiver)
      },
    })
    expect(registerRetrospectiveSkill(proxy as unknown as Context)).toBe(false)
  })

  it('returns false when the seam lacks a register function', () => {
    const ctx = makeCtx(undefined)
    Object.assign(ctx, { skills: {} })
    expect(registerRetrospectiveSkill(ctx)).toBe(false)
  })

  it('returns false and swallows a hostile registry rejection', () => {
    const ctx = makeCtx(undefined)
    Object.assign(ctx, {
      skills: {
        register: (): never => {
          throw new Error('reserved name')
        },
      },
    })
    expect(registerRetrospectiveSkill(ctx)).toBe(false)
  })

  it('stays true on a same-name duplicate (registry is first-wins)', () => {
    const skills = makeSkills()
    skills.register(RETROSPECTIVE_SKILL)
    const ctx = makeCtx(skills)
    expect(registerRetrospectiveSkill(ctx)).toBe(true)
    expect(skills.warnCalls).toEqual(['runtime skill "session-retrospective" ignored because it is already registered'])
  })
})

describe('apply', () => {
  it('registers the recall tool first, then the skill, and tears both down in reverse', () => {
    const skills = makeSkills()
    const ctx = makeCtx(skills)
    apply(ctx)
    expect(ctx.calls).toEqual([
      'effect:session-recall lifecycle',
      'tools.register:recall',
    ])
    expect(skills.registered.get('session-retrospective')).toBe(RETROSPECTIVE_SKILL)
    const teardown = ctx.disposers.splice(0).reverse()
    expect(teardown).toHaveLength(2)
    for (const dispose of teardown) dispose()
    expect(skills.registered.has('session-retrospective')).toBe(false)
    expect(ctx.calls).toEqual([
      'effect:session-recall lifecycle',
      'tools.register:recall',
      'tools.dispose:recall',
    ])
  })

  it('loads unchanged on hosts without a skills seam (DSH 0.1.5): no throw, tool only', () => {
    const ctx = makeCtx(undefined)
    expect(() => apply(ctx)).not.toThrow()
    expect(ctx.calls).toEqual(['effect:session-recall lifecycle', 'tools.register:recall'])
    expect(registerRetrospectiveSkill(ctx)).toBe(false)
  })

  it('loads unchanged when the registry rejects the skill', () => {
    const ctx = makeCtx(undefined)
    Object.assign(ctx, {
      skills: {
        register: (): never => {
          throw new Error('reserved name')
        },
      },
    })
    expect(() => apply(ctx)).not.toThrow()
    expect(ctx.calls).toEqual(['effect:session-recall lifecycle', 'tools.register:recall'])
  })
})
