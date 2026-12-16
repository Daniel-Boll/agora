export type BrainErrorCode =
  | 'conflict'
  | 'stale_revision'
  | 'probe_closed'
  | 'invalid_submission'
  | 'invalid_assessment'
  | 'invalid_event'
  | 'not_found'
  | 'invalid_graph'
  | 'ambiguous_term'
  | 'invalid_migration'

/** A rejected operation the caller can act on. The surrounding transaction has been rolled back. */
export class BrainError extends Error {
  readonly code: BrainErrorCode
  readonly detail: unknown

  constructor(code: BrainErrorCode, message: string, detail: unknown = null) {
    super(message)
    this.name = 'BrainError'
    this.code = code
    this.detail = detail
  }
}

/** A hard edge would make a concept its own prerequisite. Often a sign of co-requisites worth splitting. */
export class CycleError extends BrainError {
  /** Concept ids along the cycle, with the first repeated at the end. */
  readonly witness: string[]

  constructor(witness: string[]) {
    super('invalid_graph', `hard prerequisites would form a cycle: ${witness.join(' → ')}`, { witness })
    this.name = 'CycleError'
    this.witness = witness
  }
}
