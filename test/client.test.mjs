import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { Mailvoidr, MailvoidrError } from '../dist/index.js';

function fakeFetch(responses) {
  const calls = [];
  const queue = [...responses];
  const fn = async (url, init) => {
    calls.push({ url, init, body: init.body ? JSON.parse(init.body) : undefined });
    const next = queue.shift() ?? { status: 200, body: {} };
    if (next.throw) throw next.throw;
    const text = typeof next.body === 'string' ? next.body : JSON.stringify(next.body);
    return new Response(text, { status: next.status, headers: next.headers ?? {} });
  };
  fn.calls = calls;
  return fn;
}

const msg = { from: 'a@b.com', to: 'c@d.com', subject: 's', text: 't' };

test('sends an email with auth and json headers', async () => {
  const fetch = fakeFetch([{ status: 202, body: { success: true, id: 'e1', message_id: 'm1', status: 'queued' } }]);
  const mv = new Mailvoidr('mailvoidr_live_abc', { fetch });
  const res = await mv.emails.send(
    { from: 'Acme <app@acme.com>', to: 'jane@example.com', subject: 'Hi', html: '<p>Hi</p>' },
    { idempotencyKey: 'order-1' },
  );
  assert.equal(res.id, 'e1');
  const [call] = fetch.calls;
  assert.equal(call.url, 'https://api.mailvoidr.com/api/v1/mail/send');
  assert.equal(call.init.method, 'POST');
  assert.equal(call.init.headers.Authorization, 'Bearer mailvoidr_live_abc');
  assert.equal(call.init.headers.Accept, 'application/json');
  assert.equal(call.init.headers['Idempotency-Key'], 'order-1');
  assert.equal(call.body.from, 'Acme <app@acme.com>');
});

test('throws MailvoidrError with field errors on 422', async () => {
  const m = 'The from field must be a valid email address.';
  const mv = new Mailvoidr('k', { fetch: fakeFetch([{ status: 422, body: { message: m, errors: { from: [m] } } }]) });
  await assert.rejects(mv.emails.send({ ...msg, from: 'bad' }), (err) => {
    assert.ok(err instanceof MailvoidrError);
    assert.equal(err.status, 422);
    assert.equal(err.message, m);
    assert.deepEqual(err.errors.from, [m]);
    return true;
  });
});

test('uses the api "error" field as the message', async () => {
  const mv = new Mailvoidr('k', { fetch: fakeFetch([{ status: 402, body: { success: false, error: 'You have reached your plan limit.' } }]) });
  await assert.rejects(mv.emails.send(msg), { status: 402, message: 'You have reached your plan limit.' });
});

test('never retries a send without an idempotency key', async () => {
  const fetch = fakeFetch([{ status: 503, body: {} }, { status: 202, body: { id: 'x' } }]);
  await assert.rejects(new Mailvoidr('k', { fetch }).emails.send(msg), { status: 503 });
  assert.equal(fetch.calls.length, 1);
});

test('retries a send that has an idempotency key', async () => {
  const fetch = fakeFetch([{ status: 429, body: {}, headers: { 'Retry-After': '0' } }, { status: 202, body: { id: 'x' } }]);
  const res = await new Mailvoidr('k', { fetch }).emails.send(msg, { idempotencyKey: 'k1' });
  assert.equal(res.id, 'x');
  assert.equal(fetch.calls.length, 2);
});

test('sends a batch and returns one result per email', async () => {
  const body = {
    success: false,
    accepted: 1,
    rejected: 1,
    results: [
      { index: 0, success: true, id: 'e1', message_id: 'm1', status: 'queued' },
      { index: 1, success: false, status_code: 422, error: 'Bad from.', errors: { from: ['Bad from.'] } },
    ],
  };
  const fetch = fakeFetch([{ status: 409, body: {} }, { status: 202, body }]);
  const res = await new Mailvoidr('k', { fetch }).emails.sendBatch([msg, { ...msg, from: 'bad' }], { idempotencyKey: 'b1' });
  assert.deepEqual(res, body);
  assert.equal(fetch.calls.length, 2);
  assert.equal(fetch.calls[1].url, 'https://api.mailvoidr.com/api/v1/mail/send/batch');
  assert.equal(fetch.calls[1].init.headers['Idempotency-Key'], 'b1');
  assert.deepEqual(fetch.calls[1].body, { emails: [msg, { ...msg, from: 'bad' }] });
});

test('never retries a batch without an idempotency key', async () => {
  for (const idempotencyKey of [undefined, '', ' ']) {
    const fetch = fakeFetch([{ status: 503, body: {} }]);
    await assert.rejects(new Mailvoidr('k', { fetch }).emails.sendBatch([msg], { idempotencyKey }), { status: 503 });
    assert.equal(fetch.calls.length, 1);
    assert.equal(fetch.calls[0].init.headers['Idempotency-Key'], undefined);
  }
});

test('explains why a batch was refused when no email was accepted', async () => {
  const body = { success: false, accepted: 0, rejected: 1, results: [{ index: 0, success: false, status_code: 402, error: 'Plan limit reached.' }] };
  const mv = new Mailvoidr('k', { fetch: fakeFetch([{ status: 402, body }]) });
  await assert.rejects(mv.emails.sendBatch([msg]), (err) => {
    assert.equal(err.status, 402);
    assert.equal(err.message, 'Plan limit reached.');
    assert.deepEqual(err.body, body);
    return true;
  });
});

test('ignores an idempotency key where the api does not support it', async () => {
  const options = { idempotencyKey: 'k1' };
  for (const write of [
    (mv) => mv.audiences.create({ name: 'News' }, options),
    (mv) => mv.audiences.addSubscriber('a1', { email: 'j@x.com' }, options),
    (mv) => mv.campaigns.create({ name: 'Launch' }, options),
    (mv) => mv.sandbox.send(msg, options),
  ]) {
    const fetch = fakeFetch([{ status: 503, body: {} }]);
    await assert.rejects(write(new Mailvoidr('k', { fetch })), { status: 503 });
    assert.equal(fetch.calls.length, 1);
    assert.equal(fetch.calls[0].init.headers['Idempotency-Key'], undefined);
  }
});

test('retries reads after a network error', async () => {
  const fetch = fakeFetch([{ throw: new TypeError('fetch failed') }, { status: 200, body: { id: 'e1', status: 'sent' } }]);
  const res = await new Mailvoidr('k', { fetch }).emails.get('e1');
  assert.equal(res.status, 'sent');
  assert.equal(fetch.calls[1].url, 'https://api.mailvoidr.com/api/v1/mail/sends/e1');
});

test('unwraps audiences, subscribers and campaigns', async () => {
  const fetch = fakeFetch([
    { status: 201, body: { audience: { id: 'a1' }, message: 'Audience created.' } },
    { status: 201, body: { subscriber: { id: 's1', status: 'pending' }, message: '...' } },
    { status: 201, body: { campaign: { id: 'c1' }, message: 'Campaign created.' } },
  ]);
  const mv = new Mailvoidr('k', { fetch });
  assert.equal((await mv.audiences.create({ name: 'News' })).id, 'a1');
  assert.equal((await mv.audiences.addSubscriber('a1', { email: 'j@x.com' })).status, 'pending');
  assert.equal((await mv.campaigns.create({ name: 'Launch' })).id, 'c1');
  assert.equal(fetch.calls[1].url, 'https://api.mailvoidr.com/api/v1/mail/audiences/a1/subscribers');
});

test('lists sandbox messages with filters and reads raw source', async () => {
  const fetch = fakeFetch([
    { status: 200, body: { data: [{ id: 'm1' }], meta: { per_page: 20, next_cursor: null, prev_cursor: null } } },
    { status: 200, body: { raw: 'From: a@b.com\r\n\r\nhello' } },
  ]);
  const mv = new Mailvoidr('k', { fetch, baseUrl: 'http://localhost:8000/api/v1/' });
  const list = await mv.sandbox.messages.list({ unread: true, search: 'welcome' });
  assert.equal(list.data[0].id, 'm1');
  assert.equal(fetch.calls[0].url, 'http://localhost:8000/api/v1/sandbox/messages?unread=true&search=welcome');
  assert.equal(await mv.sandbox.messages.raw('m1'), 'From: a@b.com\r\n\r\nhello');
});

test('reports a redirect clearly instead of failing silently', async () => {
  const mv = new Mailvoidr('k', { fetch: fakeFetch([{ status: 302, body: '' }]) });
  await assert.rejects(mv.emails.send(msg), (err) => {
    assert.equal(err.status, 302);
    assert.match(err.message, /redirect/i);
    return true;
  });
});

test('needs an api key', () => {
  const saved = process.env.MAILVOIDR_API_KEY;
  delete process.env.MAILVOIDR_API_KEY;
  assert.throws(() => new Mailvoidr(), /Missing API key/);
  process.env.MAILVOIDR_API_KEY = 'from_env';
  assert.doesNotThrow(() => new Mailvoidr({ fetch: fakeFetch([]) }));
  if (saved === undefined) delete process.env.MAILVOIDR_API_KEY;
  else process.env.MAILVOIDR_API_KEY = saved;
});

test('works from CommonJS require', () => {
  const cjs = createRequire(import.meta.url)('../dist/index.cjs');
  assert.equal(typeof cjs.Mailvoidr, 'function');
  assert.equal(typeof cjs.MailvoidrError, 'function');
});

test('encodes attachments as base64, alone and in a batch', async () => {
  const fetch = fakeFetch([{ status: 202, body: { id: 'x' } }, { status: 202, body: { results: [] } }]);
  const mv = new Mailvoidr('k', { fetch });
  const big = Buffer.alloc(200_000, 0xff);
  const email = {
    ...msg,
    attachments: [
      { filename: 'a.pdf', content: big },
      { filename: 'b.png', content: 'aGk=', content_type: 'image/png', content_id: 'logo' },
    ],
  };

  await mv.emails.send(email);
  await mv.emails.sendBatch([email, msg]);

  const sent = [
    { filename: 'a.pdf', content: big.toString('base64') },
    { filename: 'b.png', content: 'aGk=', content_type: 'image/png', content_id: 'logo' },
  ];
  assert.deepEqual(fetch.calls[0].body.attachments, sent);
  assert.deepEqual(fetch.calls[1].body.emails[0].attachments, sent);
  assert.equal(fetch.calls[1].body.emails[1].attachments, undefined);
  assert.equal(email.attachments[0].content, big);

  await mv.sandbox.send(email);
  assert.deepEqual(fetch.calls[2].body.attachments, sent);
});

test('sends custom headers, alone and in a batch', async () => {
  const fetch = fakeFetch([{ status: 202, body: { id: 'x' } }, { status: 202, body: { results: [] } }]);
  const mv = new Mailvoidr('k', { fetch });
  const headers = { 'List-Unsubscribe': '<https://b.com/u>' };

  await mv.emails.send({ ...msg, headers });
  await mv.emails.sendBatch([{ ...msg, headers }]);

  assert.deepEqual(fetch.calls[0].body.headers, headers);
  assert.deepEqual(fetch.calls[1].body.emails[0].headers, headers);
});
