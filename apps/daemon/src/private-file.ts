import { chmodSync, renameSync, writeFileSync } from 'node:fs'

/** Replaces a JSON file in one step. Only this user can read it. */
export function writePrivateJson(path: string, value: unknown): void {
  const draft = `${path}.tmp`
  writeFileSync(draft, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 })
  chmodSync(draft, 0o600)
  renameSync(draft, path)
}
