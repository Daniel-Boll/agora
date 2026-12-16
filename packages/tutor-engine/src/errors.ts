export type TutorErrorCode =
  /** The request does not fit the open question. Nothing was recorded. */
  | 'invalid_request'
  | 'not_found'
  /** The chosen model could not do the work. Nothing was recorded and nothing else was tried in its place. */
  | 'provider_failed'

export class TutorError extends Error {
  readonly code: TutorErrorCode
  readonly detail: unknown

  constructor(code: TutorErrorCode, message: string, detail: unknown = null) {
    super(message)
    this.name = 'TutorError'
    this.code = code
    this.detail = detail
  }
}
