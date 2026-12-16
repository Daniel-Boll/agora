import type { BoundRequest, ProviderErrorCode, ProviderEvent, TutorProvider } from './types.ts'

export type ProviderOutcome =
  | { ok: true; value: unknown; usage: { inputTokens: number; outputTokens: number } | null }
  | { ok: false; code: ProviderErrorCode; message: string }

/**
 * Runs one attempt to its end and reduces it to a value or a classified failure. The deadline is enforced here
 * as well as in the adapter, so a backend that ignores its signal still cannot hold up a turn. Never throws.
 */
export async function runProvider(
  provider: TutorProvider,
  request: BoundRequest,
  signal?: AbortSignal,
): Promise<ProviderOutcome> {
  const stop = new AbortController()
  let reason: 'timeout' | 'cancelled' = 'timeout'
  const cancel = () => {
    reason = 'cancelled'
    stop.abort()
  }
  if (signal?.aborted) return { ok: false, code: 'cancelled', message: 'the request was cancelled' }
  signal?.addEventListener('abort', cancel, { once: true })
  const timer = setTimeout(() => stop.abort(), Math.max(0, request.deadline - Date.now()))
  const stopped = new Promise<ProviderOutcome>((resolve) =>
    stop.signal.addEventListener('abort', () =>
      resolve({
        ok: false,
        code: reason,
        message: reason === 'timeout' ? `${provider.label} did not answer in time` : 'the request was cancelled',
      }),
    ),
  )
  try {
    return await Promise.race([consume(provider, request, stop.signal), stopped])
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', cancel)
  }
}

async function consume(provider: TutorProvider, request: BoundRequest, signal: AbortSignal): Promise<ProviderOutcome> {
  let value: { value: unknown } | null = null
  let usage: { inputTokens: number; outputTokens: number } | null = null
  let failure: Extract<ProviderOutcome, { ok: false }> | null = null
  try {
    const handle = await provider.open(request.policyHash)
    try {
      for await (const event of provider.run(handle, request, signal) as AsyncIterable<ProviderEvent>) {
        if (event.attemptId !== request.attemptId) continue
        if (event.type === 'result') value = { value: event.value }
        else if (event.type === 'usage') usage = { inputTokens: event.inputTokens, outputTokens: event.outputTokens }
        else if (event.type === 'error') failure ??= { ok: false, code: event.code, message: event.message }
        else if (event.type === 'deniedTool')
          failure ??= { ok: false, code: 'denied_tool', message: `the model tried to use ${event.tool}` }
        else if (event.type === 'terminal') break
      }
    } finally {
      await provider.close(handle)
    }
  } catch (error) {
    failure ??= { ok: false, code: 'crash', message: error instanceof Error ? error.message : String(error) }
  }
  if (failure) return failure
  if (!value) return { ok: false, code: 'malformed', message: `${provider.label} returned no result` }
  return { ok: true, value: value.value, usage }
}
