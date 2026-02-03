/** Base error for the Lead Factory */
export class LeadFactoryError extends Error {
  constructor(
    message: string,
    public readonly code: string,
    public readonly module: string,
    public readonly retryable: boolean = false,
  ) {
    super(message);
    this.name = "LeadFactoryError";
  }
}

/** API provider returned a rate limit error */
export class RateLimitError extends LeadFactoryError {
  constructor(
    provider: string,
    public readonly retryAfterMs: number,
  ) {
    super(
      `Rate limited by ${provider}. Retry after ${retryAfterMs}ms`,
      "RATE_LIMITED",
      provider,
      true,
    );
    this.name = "RateLimitError";
  }
}

/** API provider returned an auth error */
export class AuthError extends LeadFactoryError {
  constructor(provider: string) {
    super(
      `Authentication failed for ${provider}. Check API key.`,
      "AUTH_FAILED",
      provider,
      false,
    );
    this.name = "AuthError";
  }
}

/** API provider quota exhausted */
export class QuotaExhaustedError extends LeadFactoryError {
  constructor(provider: string) {
    super(
      `API quota exhausted for ${provider}`,
      "QUOTA_EXHAUSTED",
      provider,
      false,
    );
    this.name = "QuotaExhaustedError";
  }
}

/** Lead data validation failed */
export class ValidationError extends LeadFactoryError {
  constructor(
    message: string,
    public readonly field: string,
  ) {
    super(message, "VALIDATION_ERROR", "validation", false);
    this.name = "ValidationError";
  }
}
