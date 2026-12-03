export class AppError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly retryable = false,
  ) {
    super(message);
  }
}
export function safeError(error: unknown) {
  return error instanceof AppError
    ? { code: error.code, message: error.message, retryable: error.retryable }
    : {
        code: 'INTERNAL_ERROR',
        message: 'Request failed; inspect server health and configuration.',
        retryable: false,
      };
}
