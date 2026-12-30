import { MailvoidrError } from './errors';
import type {
  AddSubscriberOptions,
  Audience,
  Campaign,
  CreateAudienceOptions,
  CreateCampaignOptions,
  Email,
  ListSandboxMessagesOptions,
  RequestOptions,
  SandboxInbox,
  SandboxMessage,
  SandboxMessageList,
  SendBatchResponse,
  SendEmailOptions,
  SendEmailResponse,
  SendRequestOptions,
  Subscriber,
} from './types';

export const VERSION = '0.2.0';
const DEFAULT_BASE_URL = 'https://api.mailvoidr.com/api/v1';
const DEFAULT_TIMEOUT = 30_000;
/** A full batch takes longer than a single request. */
const DEFAULT_BATCH_TIMEOUT = 120_000;
const BATCH_PATH = '/mail/send/batch';
/** The only routes that honour an Idempotency-Key. Retrying other writes could create duplicates. */
const IDEMPOTENT_PATHS = ['/mail/send', BATCH_PATH];

export interface MailvoidrOptions {
  /** Defaults to the `MAILVOIDR_API_KEY` environment variable. */
  apiKey?: string;
  /** Defaults to `https://api.mailvoidr.com/api/v1`. */
  baseUrl?: string;
  /** Per-request timeout in milliseconds. Default 30000, or 120000 for `emails.sendBatch`. */
  timeout?: number;
  /**
   * Retries after a network error, 409, 429 or 5xx. Default 2.
   * Only reads and requests with an `idempotencyKey` are retried, so an email is never sent twice.
   */
  maxRetries?: number;
  /** Bring your own `fetch` (tests, proxies, old runtimes). */
  fetch?: typeof fetch;
}

interface CallOptions extends SendRequestOptions {
  query?: Record<string, string | boolean | undefined>;
  body?: unknown;
}

function readEnvKey(): string | undefined {
  const g = globalThis as { process?: { env?: Record<string, string | undefined> } };
  return g.process?.env?.MAILVOIDR_API_KEY;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export class Mailvoidr {
  readonly emails: Emails;
  readonly audiences: Audiences;
  readonly campaigns: Campaigns;
  readonly sandbox: Sandbox;

  private readonly apiKey: string;
  private readonly baseUrl: string;
  private readonly timeout: number | undefined;
  private readonly maxRetries: number;
  private readonly fetchImpl: typeof fetch;

  /**
   * @example
   * const mailvoidr = new Mailvoidr('mailvoidr_live_...');
   * const mailvoidr = new Mailvoidr(); // reads MAILVOIDR_API_KEY
   */
  constructor(apiKey?: string, options?: MailvoidrOptions);
  constructor(options?: MailvoidrOptions);
  constructor(apiKeyOrOptions?: string | MailvoidrOptions, maybeOptions: MailvoidrOptions = {}) {
    const options = typeof apiKeyOrOptions === 'object' ? apiKeyOrOptions : maybeOptions;
    const apiKey = (typeof apiKeyOrOptions === 'string' ? apiKeyOrOptions : options.apiKey) ?? readEnvKey();

    if (!apiKey) {
      throw new MailvoidrError(
        'Missing API key. Pass it to new Mailvoidr("mailvoidr_...") or set MAILVOIDR_API_KEY.',
      );
    }

    const fetchImpl = options.fetch ?? (globalThis.fetch as typeof fetch | undefined);
    if (!fetchImpl) {
      throw new MailvoidrError('No fetch found. Use Node 18+ or pass { fetch } in the options.');
    }

    this.apiKey = apiKey;
    this.baseUrl = (options.baseUrl ?? DEFAULT_BASE_URL).replace(/\/+$/, '');
    this.timeout = options.timeout;
    this.maxRetries = options.maxRetries ?? 2;
    this.fetchImpl = fetchImpl;

    this.emails = new Emails(this);
    this.audiences = new Audiences(this);
    this.campaigns = new Campaigns(this);
    this.sandbox = new Sandbox(this);
  }

  /** @internal */
  async request<T>(method: string, path: string, options: CallOptions = {}): Promise<T> {
    const url = new URL(this.baseUrl + path);
    for (const [key, value] of Object.entries(options.query ?? {})) {
      if (value !== undefined && value !== '') url.searchParams.set(key, String(value));
    }

    const headers: Record<string, string> = {
      Authorization: `Bearer ${this.apiKey}`,
      Accept: 'application/json',
    };
    if (options.body !== undefined) headers['Content-Type'] = 'application/json';
    // The API ignores a blank key, so retrying with one could send twice.
    const idempotencyKey =
      IDEMPOTENT_PATHS.includes(path) && options.idempotencyKey?.trim() ? options.idempotencyKey : undefined;
    if (idempotencyKey) headers['Idempotency-Key'] = idempotencyKey;

    const canRetry = method === 'GET' || Boolean(idempotencyKey);
    const timeout = this.timeout ?? (path === BATCH_PATH ? DEFAULT_BATCH_TIMEOUT : DEFAULT_TIMEOUT);
    const attempts = canRetry ? this.maxRetries + 1 : 1;

    for (let attempt = 1; ; attempt++) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeout);
      const onAbort = () => controller.abort();
      options.signal?.addEventListener('abort', onAbort, { once: true });

      let response: Response;
      try {
        response = await this.fetchImpl(url.toString(), {
          method,
          headers,
          body: options.body === undefined ? undefined : JSON.stringify(options.body),
          signal: controller.signal,
          redirect: 'manual',
        });
      } catch (cause) {
        clearTimeout(timer);
        options.signal?.removeEventListener('abort', onAbort);
        if (options.signal?.aborted) {
          throw new MailvoidrError('Request was aborted.', { cause });
        }
        if (attempt < attempts) {
          await sleep(this.backoff(attempt));
          continue;
        }
        const timedOut = controller.signal.aborted;
        throw new MailvoidrError(
          timedOut ? `Request timed out after ${timeout}ms.` : 'Could not reach Mailvoidr.',
          { cause },
        );
      }
      clearTimeout(timer);
      options.signal?.removeEventListener('abort', onAbort);

      // 409: an earlier attempt with the same idempotency key is still running.
      if (([409, 429].includes(response.status) || response.status >= 500) && attempt < attempts) {
        const retryAfter = Number(response.headers.get('Retry-After'));
        await sleep(retryAfter > 0 ? Math.min(retryAfter * 1000, 30_000) : this.backoff(attempt));
        continue;
      }

      const text = await response.text();

      let body: unknown = undefined;
      if (text) {
        try {
          body = JSON.parse(text);
        } catch {
          body = text;
        }
      }

      if (!response.ok) throw this.toError(response, body);

      return body as T;
    }
  }

  private backoff(attempt: number): number {
    return Math.min(500 * 2 ** (attempt - 1), 8_000) + Math.random() * 250;
  }

  private toError(response: Response, body: unknown): MailvoidrError {
    const data = (body && typeof body === 'object' ? body : {}) as {
      error?: unknown;
      message?: unknown;
      errors?: Record<string, string[]>;
      results?: { error?: string }[];
    };
    const firstFieldError = data.errors ? Object.values(data.errors).flat()[0] : undefined;

    let message =
      (typeof data.error === 'string' && data.error) ||
      (typeof data.message === 'string' && data.message) ||
      firstFieldError ||
      // A batch where every email was refused has its reasons in the results.
      data.results?.[0]?.error ||
      `Mailvoidr returned HTTP ${response.status}.`;

    if (response.status >= 300 && response.status < 400) {
      message = `Unexpected redirect (HTTP ${response.status}). Check that baseUrl points at the Mailvoidr API.`;
    }

    return new MailvoidrError(message, { status: response.status, errors: data.errors, body });
  }
}

const enc = encodeURIComponent;

/** Works without Node's Buffer, for edge runtimes. In pieces, because a call can't take millions of arguments. */
function toBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary);
}

function encodeAttachments(email: SendEmailOptions): SendEmailOptions {
  if (!Array.isArray(email?.attachments)) return email;

  return {
    ...email,
    attachments: email.attachments.map((file) =>
      file.content instanceof Uint8Array ? { ...file, content: toBase64(file.content) } : file,
    ),
  };
}

class Emails {
  constructor(private readonly client: Mailvoidr) {}

  /**
   * Send an email. With a test key (`mailvoidr_test_...`) it is captured in your
   * sandbox and never delivered; with a live key it goes to real inboxes.
   */
  send(email: SendEmailOptions, options: SendRequestOptions = {}): Promise<SendEmailResponse> {
    return this.client.request('POST', '/mail/send', { ...options, body: encodeAttachments(email) });
  }

  /**
   * Send up to 100 separate emails in one request. Each one is checked on its own, so
   * some can be accepted while others are refused: look at `results`, which is in the
   * same order as `emails`. If no email was accepted, it throws with the results in
   * `err.body`. After a timeout or lost connection some may have gone out: repeat the
   * batch with the same idempotency key.
   */
  sendBatch(emails: SendEmailOptions[], options: SendRequestOptions = {}): Promise<SendBatchResponse> {
    return this.client.request('POST', BATCH_PATH, { ...options, body: { emails: emails.map(encodeAttachments) } });
  }

  /** Delivery status of a live send. Needs a live key. */
  get(id: string, options: RequestOptions = {}): Promise<Email> {
    return this.client.request('GET', `/mail/sends/${enc(id)}`, options);
  }
}

class Audiences {
  constructor(private readonly client: Mailvoidr) {}

  async create(audience: CreateAudienceOptions, options: RequestOptions = {}): Promise<Audience> {
    const res = await this.client.request<{ audience: Audience }>('POST', '/mail/audiences', {
      ...options,
      body: audience,
    });
    return res.audience;
  }

  /**
   * Add someone to an audience. If the audience uses double opt-in they get a
   * confirmation email and stay `"pending"` until they confirm.
   */
  async addSubscriber(
    audienceId: string,
    subscriber: AddSubscriberOptions,
    options: RequestOptions = {},
  ): Promise<Subscriber> {
    const res = await this.client.request<{ subscriber: Subscriber }>(
      'POST',
      `/mail/audiences/${enc(audienceId)}/subscribers`,
      { ...options, body: subscriber },
    );
    return res.subscriber;
  }
}

class Campaigns {
  constructor(private readonly client: Mailvoidr) {}

  /** Saves a draft campaign. You send it from the Mailvoidr dashboard. */
  async create(campaign: CreateCampaignOptions, options: RequestOptions = {}): Promise<Campaign> {
    const res = await this.client.request<{ campaign: Campaign }>('POST', '/mail/campaigns', {
      ...options,
      body: campaign,
    });
    return res.campaign;
  }
}

class SandboxMessages {
  constructor(private readonly client: Mailvoidr) {}

  list(filters: ListSandboxMessagesOptions = {}, options: RequestOptions = {}): Promise<SandboxMessageList> {
    return this.client.request('GET', '/sandbox/messages', { ...options, query: { ...filters } });
  }

  async get(id: string, options: RequestOptions = {}): Promise<SandboxMessage> {
    const res = await this.client.request<{ message: SandboxMessage }>(
      'GET',
      `/sandbox/messages/${enc(id)}`,
      options,
    );
    return res.message;
  }

  /** The full raw MIME source of a captured message. */
  async raw(id: string, options: RequestOptions = {}): Promise<string> {
    const res = await this.client.request<{ raw: string }>(
      'GET',
      `/sandbox/messages/${enc(id)}/raw`,
      options,
    );
    return res.raw;
  }

  markAllRead(options: RequestOptions = {}): Promise<unknown> {
    return this.client.request('POST', '/sandbox/messages/mark-all-read', options);
  }

  /** Delete every captured message in the sandbox. */
  clear(options: RequestOptions = {}): Promise<unknown> {
    return this.client.request('DELETE', '/sandbox/messages', options);
  }
}

/** Sandbox tools. Need a test key (`mailvoidr_test_...`). */
class Sandbox {
  readonly messages: SandboxMessages;

  constructor(private readonly client: Mailvoidr) {
    this.messages = new SandboxMessages(client);
  }

  /** Your sandbox inbox details and SMTP credentials. */
  get(options: RequestOptions = {}): Promise<SandboxInbox> {
    return this.client.request('GET', '/sandbox', options);
  }

  /** Send a test email into the sandbox. It is captured, never delivered. */
  send(email: SendEmailOptions, options: RequestOptions = {}): Promise<SendEmailResponse> {
    return this.client.request('POST', '/sandbox/send', { ...options, body: encodeAttachments(email) });
  }
}
