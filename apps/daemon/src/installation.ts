import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { z } from 'zod'
import { writePrivateJson } from './private-file.ts'

const Saved = z.object({
  v: z.literal(1),
  /** Signs session cookies and saved states, and keys the digests of answers. Never leaves this computer. */
  key: z.string().min(32),
  /** The model the learner chose. Remembered, so a restart does not quietly go back to the offline grader. */
  provider: z.string().nullable(),
})

/** The few settings that belong to this computer rather than to the learner's record. */
export interface Installation {
  key: string
  provider: string | null
  saveProvider(id: string): void
}

/** Kept in one private file beside the database. An in-memory database keeps nothing. */
export function openInstallation(dbPath: string): Installation {
  if (dbPath === ':memory:') return { key: newKey(), provider: null, saveProvider: () => {} }
  const path = `${dbPath}.local.json`
  mkdirSync(dirname(dbPath), { recursive: true, mode: 0o700 })
  let saved: z.infer<typeof Saved>
  if (existsSync(path)) saved = Saved.parse(JSON.parse(readFileSync(path, 'utf8')))
  else writePrivateJson(path, (saved = { v: 1, key: newKey(), provider: null }))
  return {
    key: saved.key,
    provider: saved.provider,
    saveProvider: (provider) => writePrivateJson(path, (saved = { ...saved, provider })),
  }
}

const newKey = () => randomBytes(32).toString('base64url')
