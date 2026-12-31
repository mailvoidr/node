/** One address, a list of addresses, or a comma-separated string. `"Name <email>"` is accepted. */
export type Recipients = string | string[];

export interface EmailAttachment {
  /** Name the recipient sees, e.g. `"invoice.pdf"`. */
  filename: string;
  /** The file: raw bytes (a `Buffer` or `Uint8Array`), or a string that is already base64. */
  content: string | Uint8Array;
  /** Worked out from the filename when left out. */
  content_type?: string;
  /** Shows the file inside the HTML instead, as `<img src="cid:your-id">`. */
  content_id?: string;
}

export interface SendEmailOptions {
  /** Sender address, e.g. `"hello@yourdomain.com"` or `"Acme <hello@yourdomain.com>"`. */
  from: string;
  /** Sender display name. Wins over a name written inside `from`. */
  from_name?: string;
  /** Up to 50 recipients. */
  to: Recipients;
  cc?: Recipients;
  bcc?: Recipients;
  reply_to?: string | string[];
  /** Required unless you send a template. */
  subject?: string;
  /** Provide `html`, `text`, or both — or use `template_id` instead. */
  html?: string;
  text?: string;
  /** Send a saved template instead of `html`/`text`. */
  template_id?: string;
  template_version_id?: string;
  /** Values for the template's `{{ variables }}`. */
  variables?: Record<string, unknown>;
  track_opens?: boolean;
  track_clicks?: boolean;
  /** Extra headers, e.g. `{ 'List-Unsubscribe': '<https://...>' }`. Up to 50. */
  headers?: Record<string, string>;
  /** Up to 10 MB in total. */
  attachments?: EmailAttachment[];
}

export interface RequestOptions {
  /** Abort the request from outside. */
  signal?: AbortSignal;
}

/** Options for `emails.send` and `emails.sendBatch`. */
export interface SendRequestOptions extends RequestOptions {
  /** Retrying with the same key returns the first result instead of sending twice. */
  idempotencyKey?: string;
}

export interface EmailUsage {
  used: number;
  /** `null` means unlimited. */
  limit: number | null;
  remaining: number | null;
}

export interface SendEmailResponse {
  success: true;
  id: string;
  message_id: string | null;
  /** `"captured"` with a test key (sandbox), otherwise the live status, e.g. `"queued"`. */
  status: string;
  /** Live keys only. */
  email_usage?: EmailUsage | null;
}

export interface BatchEmailAccepted {
  success: true;
  /** Position of the email in the list you sent, from 0. */
  index: number;
  id: string;
  message_id: string | null;
  status: string;
}

export interface BatchEmailRefused {
  success: false;
  /** Position of the email in the list you sent, from 0. */
  index: number;
  /** The status this email would have had if sent alone, e.g. 402 or 422. */
  status_code: number;
  error: string;
  errors?: Record<string, string[]>;
  id?: string;
}

export type BatchEmailResult = BatchEmailAccepted | BatchEmailRefused;

export interface SendBatchResponse {
  /** `true` only when every email was accepted. */
  success: boolean;
  accepted: number;
  rejected: number;
  results: BatchEmailResult[];
  /** Live keys only. */
  email_usage?: EmailUsage | null;
}

export interface EmailRecipient {
  address: string;
  /** `"to"`, `"cc"` or `"bcc"`. */
  type: string;
  status: string;
  attempts: number;
  smtp_code: number | null;
  response: string | null;
  delivered_at: string | null;
  failed_at: string | null;
  bounced_at: string | null;
}

export interface Email {
  success: true;
  id: string;
  message_id: string | null;
  status: string;
  from: string;
  to: string[];
  subject: string | null;
  error: string | null;
  queued_at: string | null;
  sent_at: string | null;
  bounced_at: string | null;
  recipients: EmailRecipient[];
}

export interface CreateAudienceOptions {
  name: string;
  description?: string | null;
  double_opt_in?: boolean;
  from_name?: string | null;
  from_email?: string | null;
}

export interface Audience {
  id: string;
  workspace_id: string;
  name: string;
  description: string | null;
  public_slug: string | null;
  double_opt_in: boolean;
  from_name: string | null;
  from_email: string | null;
  pending_count: number;
  subscribed_count: number;
  unsubscribed_count: number;
  bounced_count: number;
  complained_count: number;
  confirmation_rate: number | null;
  created_at: string;
  updated_at: string;
  [key: string]: unknown;
}

export interface AddSubscriberOptions {
  email: string;
  first_name?: string | null;
  last_name?: string | null;
  /** Your own custom fields. */
  fields?: Record<string, unknown>;
  tags?: string[];
  /** Set true when you already have the person's consent, to skip the confirmation email. */
  consent_attested?: boolean;
  consent_text?: string | null;
}

export interface Subscriber {
  id: string;
  workspace_id: string;
  email: string;
  /** `"pending"` until a double opt-in is confirmed, then `"subscribed"`. */
  status: string;
  first_name: string | null;
  last_name: string | null;
  fields: Record<string, unknown> | null;
  source: string | null;
  tags: string[];
  confirmed_at: string | null;
  subscribed_at: string | null;
  unsubscribed_at: string | null;
  created_at: string;
  [key: string]: unknown;
}

export interface CreateCampaignOptions {
  name: string;
  /** Leave out to save an empty draft with just a name. */
  audience_id?: string;
  /** Required when `audience_id` is given. */
  from?: string;
  from_name?: string | null;
  reply_to?: string | null;
  subject?: string | null;
  preview_text?: string | null;
  html?: string | null;
  text?: string | null;
  template_id?: string | null;
  variables?: Record<string, unknown> | null;
  timezone?: string | null;
  targets_us?: boolean;
  ab_enabled?: boolean;
  ab_subject_a?: string | null;
  ab_subject_b?: string | null;
  ab_test_share?: number | null;
  ab_wait_minutes?: number | null;
}

export interface Campaign {
  id: string;
  workspace_id: string;
  audience_id: string | null;
  name: string;
  status: string;
  subject: string | null;
  from_address: string | null;
  from_name: string | null;
  created_at: string;
  updated_at: string;
  [key: string]: unknown;
}

export interface SandboxInbox {
  inbox: Record<string, unknown> | null;
  stats: { messages_last_24h: number } | null;
}

export interface ListSandboxMessagesOptions {
  search?: string;
  unread?: boolean;
  read?: boolean;
  /** `meta.next_cursor` from the previous page. */
  cursor?: string;
}

export interface SandboxMessageSummary {
  id: string;
  subject: string | null;
  from: unknown;
  to: unknown;
  [key: string]: unknown;
}

export interface SandboxMessageList {
  data: SandboxMessageSummary[];
  meta: { per_page: number; next_cursor: string | null; prev_cursor: string | null };
}

export interface SandboxMessage {
  id: string;
  subject: string | null;
  html_body: string | null;
  text_body: string | null;
  [key: string]: unknown;
}
