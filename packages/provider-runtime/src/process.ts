import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { accessSync, constants, mkdtempSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, isAbsolute, join } from 'node:path'

const MAX_LINE_BYTES = 4 * 1024 * 1024
const MAX_STDERR_CHARS = 8 * 1024
const KILL_GRACE_MS = 1500

/** First executable file with this name on the path, or null. */
export function findExecutable(name: string, path = process.env.PATH ?? ''): string | null {
  const candidates = isAbsolute(name) ? [name] : path.split(delimiter).filter(isAbsolute).map((dir) => join(dir, name))
  for (const file of candidates)
    try {
      accessSync(file, constants.X_OK)
      if (statSync(file).isFile()) return file
    } catch {
      // Keep looking.
    }
  return null
}

const ENV_ALLOWLIST = ['HOME', 'PATH', 'USER', 'LOGNAME', 'SHELL', 'TMPDIR', 'LANG', 'LC_ALL', 'SSL_CERT_FILE', 'NODE_EXTRA_CA_CERTS', 'HTTPS_PROXY', 'HTTP_PROXY', 'NO_PROXY']

/**
 * The environment a provider binary sees. API keys are left out on purpose: passing one could switch the
 * learner from a subscription to metered billing without telling them.
 */
export function providerEnv(extra: readonly string[] = [], env: NodeJS.ProcessEnv = process.env): Record<string, string> {
  return Object.fromEntries(
    [...ENV_ALLOWLIST, ...extra].flatMap((name) => (env[name] === undefined ? [] : [[name, env[name]]])),
  )
}

export interface ChildOptions {
  command: readonly [string, ...string[]]
  env: Record<string, string>
  onLine: (line: string) => void
  onExit: (reason: string, code: number | null) => void
}

/**
 * A provider process in its own group and its own empty directory outside any repository. Output is split into
 * lines with a hard size limit. Closing kills the whole group and removes the directory.
 */
export class ProviderChild {
  readonly cwd: string
  readonly #child: ChildProcessWithoutNullStreams
  readonly #exited: Promise<void>
  #stderr = ''
  #chunks: Buffer[] = []
  #pending = 0
  #closed = false

  constructor(o: ChildOptions) {
    this.cwd = mkdtempSync(join(tmpdir(), 'agora-provider-'))
    const [file, ...args] = o.command
    this.#child = spawn(file, args, { cwd: this.cwd, env: o.env, stdio: 'pipe', detached: true })
    this.#exited = new Promise((resolve) => {
      let done = false
      const finish = (reason: string, code: number | null = null) => {
        if (done) return
        done = true
        this.#closed = true
        rmSync(this.cwd, { recursive: true, force: true })
        resolve()
        o.onExit(reason, code)
      }
      this.#child.on('error', (e) => finish(e.message))
      // `close` follows `exit` once stdout has drained, so no trailing line is lost.
      this.#child.on('close', (code, signal) => finish(this.#stderr.trim() || `exited with ${signal ?? code}`, code))
    })
    this.#child.stdin.on('error', () => {})
    this.#child.stderr.setEncoding('utf8')
    this.#child.stderr.on('data', (text: string) => {
      this.#stderr = (this.#stderr + text).slice(-MAX_STDERR_CHARS)
    })
    this.#child.stdout.on('data', (chunk: Buffer) => {
      let rest = chunk
      for (let at = rest.indexOf(10); at >= 0; at = rest.indexOf(10)) {
        const line = Buffer.concat([...this.#chunks, rest.subarray(0, at)]).toString('utf8')
        this.#chunks = []
        this.#pending = 0
        rest = rest.subarray(at + 1)
        if (line.trim()) o.onLine(line)
      }
      if (rest.length === 0) return
      this.#chunks.push(rest)
      this.#pending += rest.length
      if (this.#pending > MAX_LINE_BYTES) {
        this.#stderr = 'output line exceeded the size limit'
        this.#kill('SIGKILL')
      }
    })
  }

  get closed(): boolean {
    return this.#closed
  }

  get pid(): number | undefined {
    return this.#child.pid
  }

  write(text: string): void {
    if (!this.#closed) this.#child.stdin.write(text)
  }

  end(text = ''): void {
    if (!this.#closed) this.#child.stdin.end(text)
  }

  /** Asks the group to stop, then forces it. Resolves once the process is reaped. */
  async close(): Promise<void> {
    if (!this.#closed) {
      this.#kill('SIGTERM')
      const force = setTimeout(() => this.#kill('SIGKILL'), KILL_GRACE_MS)
      await this.#exited
      clearTimeout(force)
    }
  }

  #kill(signal: NodeJS.Signals): void {
    const { pid } = this.#child
    if (pid === undefined || this.#closed) return
    try {
      process.kill(-pid, signal)
    } catch {
      this.#child.kill(signal)
    }
  }
}

/** Runs a short command to completion. Never rejects. */
export async function capture(
  command: readonly [string, ...string[]],
  env: Record<string, string>,
  timeoutMs = 5000,
): Promise<{ ok: boolean; output: string }> {
  return new Promise((resolve) => {
    const lines: string[] = []
    let timedOut = false
    const child = new ProviderChild({
      command,
      env,
      onLine: (line) => lines.push(line),
      onExit: (reason, code) => {
        clearTimeout(timer)
        resolve({ ok: !timedOut && code === 0, output: lines.join('\n') || reason })
      },
    })
    const timer = setTimeout(() => {
      timedOut = true
      void child.close()
    }, timeoutMs)
    child.end()
  })
}

/** Single-consumer async queue that turns callbacks into an event stream. */
export class EventQueue<T> {
  readonly #items: T[] = []
  #wake: (() => void) | null = null
  #done = false

  push(item: T): void {
    if (this.#done) return
    this.#items.push(item)
    this.#wake?.()
  }

  end(): void {
    this.#done = true
    this.#wake?.()
  }

  async *[Symbol.asyncIterator](): AsyncGenerator<T> {
    for (;;) {
      while (this.#items.length > 0) yield this.#items.shift()!
      if (this.#done) return
      await new Promise<void>((resolve) => (this.#wake = resolve))
      this.#wake = null
    }
  }
}
