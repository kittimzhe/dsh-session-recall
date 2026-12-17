import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { SESSION_LOG_NAMES, sessionLogCandidates } from '../src/resilient.ts'

let root: string

/** A session dir holding the given file names (content is irrelevant here). */
function dirWith(files: string[]): string {
  const dir = mkdtempSync(join(root, 'case-'))
  for (const name of files) writeFileSync(join(dir, name), 'x')
  return dir
}

describe('sessionLogCandidates', () => {
  beforeAll(() => {
    mkdirSync(tmpdir(), { recursive: true })
    root = mkdtempSync(join(tmpdir(), 'recall-log-names-'))
  })

  afterAll(() => {
    rmSync(root, { recursive: true, force: true })
  })

  it('keeps the 0.3.x v4 log as the preferred candidate', () => {
    expect(sessionLogCandidates(dirWith(['session.v4.jsonl.zstd']))).toEqual(['session.v4.jsonl.zstd'])
  })

  it('prefers v4 over a leftover legacy log in the same dir', () => {
    const dir = dirWith(['session.jsonl.zstd', 'session.v4.jsonl.zstd'])
    expect(sessionLogCandidates(dir)).toEqual(['session.v4.jsonl.zstd', 'session.jsonl.zstd'])
  })

  it('still reads legacy logs', () => {
    expect(sessionLogCandidates(dirWith(['session.jsonl.zstd']))).toEqual(['session.jsonl.zstd'])
    expect(sessionLogCandidates(dirWith(['session.jsonl']))).toEqual(['session.jsonl'])
    expect(sessionLogCandidates(dirWith(['session.v4.jsonl']))).toEqual(['session.v4.jsonl'])
  })

  it('picks up an unknown future writer instead of dropping the session', () => {
    expect(sessionLogCandidates(dirWith(['session.v5.jsonl.zstd']))).toEqual(['session.v5.jsonl.zstd'])
  })

  it('ignores non-log files', () => {
    const dir = dirWith(['notes.txt', 'session.jsonl'])
    expect(sessionLogCandidates(dir)).toEqual(['session.jsonl'])
  })

  it('falls back to the known list when nothing matches or the dir is unreadable', () => {
    const empty = sessionLogCandidates(dirWith([]))
    expect(empty).toEqual([...SESSION_LOG_NAMES])
    const missing = sessionLogCandidates(join(root, 'does-not-exist'))
    expect(missing).toEqual([...SESSION_LOG_NAMES])
  })
})