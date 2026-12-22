/**
 * Thrown when Mailvoidr rejects a request or cannot be reached.
 *
 * `status` is the HTTP status (0 when the request never got a response),
 * `errors` holds per-field validation messages when the API sent them.
 */
export class MailvoidrError extends Error {
  readonly status: number;
  readonly errors: Record<string, string[]>;
  readonly body: unknown;

  constructor(
    message: string,
    options: { status?: number; errors?: Record<string, string[]>; body?: unknown; cause?: unknown } = {},
  ) {
    super(message);
    this.name = 'MailvoidrError';
    this.status = options.status ?? 0;
    this.errors = options.errors ?? {};
    this.body = options.body;
    if (options.cause !== undefined) {
      (this as { cause?: unknown }).cause = options.cause;
    }
  }
}
