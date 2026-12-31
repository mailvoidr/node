# Mailvoidr for Node.js

The official Mailvoidr SDK for Node.js and TypeScript. It works in Node.js 18+, Bun, Deno, Cloudflare Workers, Vercel and other edge runtimes. It has no dependencies.

```bash
npm install @mailvoidr/node
```

## Send an email

```ts
import { Mailvoidr } from '@mailvoidr/node';

const mailvoidr = new Mailvoidr('mailvoidr_live_...'); // or set MAILVOIDR_API_KEY and call new Mailvoidr()

const email = await mailvoidr.emails.send({
  from: 'Acme <hello@yourdomain.com>',
  to: 'jane@example.com',
  subject: 'Welcome to Acme',
  html: '<p>Thanks for signing up!</p>',
});

console.log(email.id, email.status); // "queued"
```

CommonJS works too: `const { Mailvoidr } = require('@mailvoidr/node');`

### Fields

| Field | Notes |
| --- | --- |
| `from` | Required. `"hello@yourdomain.com"` or `"Acme <hello@yourdomain.com>"`. The domain must be verified in your workspace. |
| `to` | Required. One address, a list, or a comma-separated string. Up to 50. |
| `cc`, `bcc`, `reply_to` | Optional. |
| `subject` | Required unless you send a template. |
| `html`, `text` | Send one or both. |
| `template_id`, `variables` | Send a saved template instead of `html`/`text`. |
| `from_name` | Sender name. If you also write a name inside `from`, this one is used. |
| `track_opens`, `track_clicks` | Optional booleans. |
| `attachments` | Optional list of files. See below. |
| `headers` | Optional extra headers. See below. |

### Attachments

```ts
import { readFile } from 'node:fs/promises';

await mailvoidr.emails.send({
  from: 'hello@yourdomain.com',
  to: 'jane@example.com',
  subject: 'Your invoice',
  html: '<p>Your invoice is attached.</p>',
  attachments: [{ filename: 'invoice.pdf', content: await readFile('invoice.pdf') }],
});
```

`content` takes the file's bytes, or a string that is already base64. Files can be up to 10 MB in total per email, or per batch. To show a picture inside the HTML, give it a `content_id` and use it as the image source: `<img src="cid:logo">`.

### Headers

Add headers of your own, such as `List-Unsubscribe`, or `References` and `In-Reply-To` to keep a reply in its thread:

```ts
await mailvoidr.emails.send({
  from: 'hello@yourdomain.com',
  to: 'jane@example.com',
  subject: 'Our news',
  html: '<p>Hello</p>',
  headers: { 'List-Unsubscribe': '<https://yourdomain.com/unsubscribe/42>' },
});
```

Up to 50 per email. Headers Mailvoidr sets itself, such as `From`, `Subject` and `Message-ID`, are refused.

### Check delivery

```ts
const status = await mailvoidr.emails.get(email.id);
console.log(status.status, status.recipients);
```

### Avoid double sends

When you pass an `idempotencyKey`, a retry with the same key returns the first result and doesn't send again:

```ts
await mailvoidr.emails.send({ ... }, { idempotencyKey: `welcome-${user.id}` });
```

### Send many emails at once

`sendBatch` sends up to 100 separate emails in one request. Each email is checked on its own, so one bad email doesn't stop the rest:

```ts
const batch = await mailvoidr.emails.sendBatch(
  [
    { from: 'hello@yourdomain.com', to: 'jane@example.com', subject: 'Hi Jane', text: 'Hello' },
    { from: 'hello@yourdomain.com', to: 'sam@example.com', subject: 'Hi Sam', text: 'Hello' },
  ],
  { idempotencyKey: 'welcome-batch-1' }, // optional
);

for (const result of batch.results) {
  if (result.success) console.log(result.index, result.id);
  else console.log(result.index, result.error);
}
```

Results come back in the order you sent the emails. If no email was accepted, it throws a `MailvoidrError` with the results in `err.body`.

A timeout or a lost connection also throws a `MailvoidrError`, and then some emails may already be on their way. Use an idempotency key, and send the same batch again with the same key: emails that went out are not sent twice.

## Test in the sandbox

Use a test key (`mailvoidr_test_...`). Every email is caught in your sandbox and never reaches a real inbox:

```ts
const mailvoidr = new Mailvoidr('mailvoidr_test_...');

await mailvoidr.emails.send({ from: 'app@example.com', to: 'user@example.com', subject: 'Hi', text: 'Hello' });

const { data } = await mailvoidr.sandbox.messages.list({ search: 'Hi' });
const message = await mailvoidr.sandbox.messages.get(data[0].id);
const source = await mailvoidr.sandbox.messages.raw(data[0].id);
```

You can also list unread messages with `list({ unread: true })`, mark them all as read with `markAllRead()`, and delete them all with `clear()`.

## Audiences and campaigns

These need a live key with the right scopes.

```ts
const audience = await mailvoidr.audiences.create({ name: 'Newsletter', double_opt_in: true });

await mailvoidr.audiences.addSubscriber(audience.id, {
  email: 'jane@example.com',
  first_name: 'Jane',
  tags: ['beta'],
});

// Saved as a draft. You send it from the Mailvoidr dashboard.
await mailvoidr.campaigns.create({
  name: 'March update',
  audience_id: audience.id,
  from: 'news@yourdomain.com',
  subject: 'What we shipped in March',
  html: '<p>...</p>',
});
```

## Errors

A failed request throws a `MailvoidrError`:

```ts
import { MailvoidrError } from '@mailvoidr/node';

try {
  await mailvoidr.emails.send({ ... });
} catch (err) {
  if (err instanceof MailvoidrError) {
    console.log(err.status);  // 401, 402 (plan limit), 403, 422, 429 ...
    console.log(err.message); // a plain explanation from the API
    console.log(err.errors);  // { from: ['The from field must be a valid email address.'] }
  }
}
```

## Options

```ts
new Mailvoidr('mailvoidr_live_...', {
  baseUrl: 'https://api.mailvoidr.com/api/v1', // default
  timeout: 30_000,                              // ms per request (sendBatch waits 120_000 unless you set this)
  maxRetries: 2,                                // for network errors, 429 and 5xx
  fetch: customFetch,                           // optional
});
```

Retries only happen for reads and for sends that have an `idempotencyKey`, so an email is never sent twice by accident.
