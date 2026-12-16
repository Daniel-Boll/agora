import { BrainError } from '@agora/brain-core'
import { TutorError } from '@agora/tutor-engine'
import type { ContentfulStatusCode } from 'hono/utils/http-status'

export class HttpError extends Error {
  readonly status: ContentfulStatusCode
  readonly code: string
  readonly details: unknown

  constructor(status: ContentfulStatusCode, code: string, message: string, details?: unknown) {
    super(message)
    this.name = 'HttpError'
    this.status = status
    this.code = code
    this.details = details
  }
}

const STATUS: Record<string, ContentfulStatusCode> = {
  not_found: 404,
  conflict: 409,
  stale_revision: 409,
  probe_closed: 409,
  ambiguous_term: 409,
  invalid_request: 400,
  invalid_submission: 400,
  invalid_assessment: 400,
  provider_failed: 503,
}

/** What a client may know about a failure. Anything unexpected stays in the daemon's log. */
export function toHttpError(error: unknown): HttpError | null {
  if (error instanceof HttpError) return error
  if (error instanceof BrainError || error instanceof TutorError) {
    const status = STATUS[error.code]
    if (status) return new HttpError(status, error.code, error.message, error.detail)
  }
  return null
}
