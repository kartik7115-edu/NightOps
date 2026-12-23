/** Error from the NightOps backend ({ error: { code, message } }) or from reaching it. */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
    this.name = "ApiError";
  }
  get isNotFound() { return this.status === 404; }
  /** 409: an invalid transition, a conflict with current state, or a refused phase. */
  get isConflict() { return this.status === 409; }
}

/** The backend could not be reached at all (connection refused, DNS, timeout). */
export class BackendUnavailableError extends ApiError {
  constructor(message: string) {
    super(0, "backend_unavailable", message);
    this.name = "BackendUnavailableError";
  }
}

/** A response arrived but did not have the documented shape. Nothing is guessed. */
export class ContractError extends ApiError {
  constructor(message: string) {
    super(0, "contract_mismatch", message);
    this.name = "ContractError";
  }
}
