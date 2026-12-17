import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import handleRequest from '../web/server.js';
import { validateScrapedJob } from '../tools/autopilot.js';
import { parseCsvLine, escapeCsvField } from '../tools/db.js';

let server;
let baseUrl;

test.before(async () => {
  server = http.createServer(handleRequest);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  baseUrl = `http://127.0.0.1:${port}`;
});

test.after(async () => {
  await new Promise((resolve) => server.close(resolve));
});

test('Static file serving blocks path traversal outside public/', async () => {
  const res = await fetch(`${baseUrl}/%2e%2e/%2e%2e/package.json`);
  const body = await res.text();
  assert.ok(res.status === 403 || res.status === 404 || !body.includes('"careerpilot-ai"'));
});

test('PDF endpoint blocks path traversal outside workspace', async () => {
  const res = await fetch(`${baseUrl}/api/pdf?file=../../Windows/System32/drivers/etc/hosts`);
  assert.ok(res.status === 403 || res.status === 404);
});

test('Vercel serverless guard prevents EROFS crash on /api/jobs/autofill', async () => {
  const prev = process.env.VERCEL;
  process.env.VERCEL = '1';
  try {
    const res = await fetch(`${baseUrl}/api/jobs/autofill`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: 'https://jobs.lever.co/Sprinto' })
    });
    assert.equal(res.status, 501);
    const data = await res.json();
    assert.equal(data.success, false);
    assert.match(data.error, /Vercel serverless/i);
  } finally {
    if (prev === undefined) delete process.env.VERCEL;
    else process.env.VERCEL = prev;
  }
});

test('validateScrapedJob rejects non-HTTP URLs and excluded aggregator domains', () => {
  assert.equal(validateScrapedJob({ company: 'Acme', role: 'QA', source: 'javascript:alert(1)' }), false);
  assert.equal(validateScrapedJob({ company: 'Acme', role: 'QA', source: 'https://www.linkedin.com/jobs/view/123' }), false);
  assert.equal(validateScrapedJob({ company: 'Sprinto', role: 'SDET', source: 'https://jobs.lever.co/Sprinto' }), true);
});

test('CORS allows Authorization and X-CareerPilot-Token headers', async () => {
  const res = await fetch(`${baseUrl}/api/health`, { method: 'OPTIONS' });
  assert.equal(res.status, 204);
  const allowHeaders = res.headers.get('access-control-allow-headers') || '';
  assert.match(allowHeaders, /Authorization/i);
  assert.match(allowHeaders, /X-CareerPilot-Token/i);
});

test('/api/document blocks non-document workspace files such as .env.local and package.json', async () => {
  const envRes = await fetch(`${baseUrl}/api/document?file=.env.local`);
  assert.equal(envRes.status, 403);
  const pkgRes = await fetch(`${baseUrl}/api/document?file=package.json`);
  assert.equal(pkgRes.status, 403);
});

test('API token auth protects sensitive endpoints when CAREERPILOT_API_TOKEN is set', async () => {
  const prev = process.env.CAREERPILOT_API_TOKEN;
  process.env.CAREERPILOT_API_TOKEN = 'test-secret-token';
  try {
    const healthRes = await fetch(`${baseUrl}/api/health`);
    assert.equal(healthRes.status, 200);

    const unauthJobs = await fetch(`${baseUrl}/api/jobs`);
    assert.equal(unauthJobs.status, 401);

    const unauthSession = await fetch(`${baseUrl}/api/fast-track/session`);
    assert.equal(unauthSession.status, 401);

    const authJobs = await fetch(`${baseUrl}/api/jobs`, {
      headers: { Authorization: 'Bearer test-secret-token' }
    });
    assert.equal(authJobs.status, 200);
  } finally {
    if (prev === undefined) delete process.env.CAREERPILOT_API_TOKEN;
    else process.env.CAREERPILOT_API_TOKEN = prev;
  }
});

test('Fast-Track session persistence endpoint saves and retrieves queue state', async () => {
  const postRes = await fetch(`${baseUrl}/api/fast-track/session`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ sessionId: 'test_session', index: 4, jobId: 'acme_qa', source: 'https://acme.example/apply' })
  });
  assert.equal(postRes.status, 200);
  const getRes = await fetch(`${baseUrl}/api/fast-track/session?sessionId=test_session`);
  assert.equal(getRes.status, 200);
  const data = await getRes.json();
  assert.equal(data.session.index, 4);
  assert.equal(data.session.jobId, 'acme_qa');
});

test('CSV helpers preserve commas and quotes safely', () => {
  const fields = ['2026-12-03', 'Acme, Inc.', 'Submitted, "Confirmed"'];
  const line = fields.map(escapeCsvField).join(',');
  assert.deepEqual(parseCsvLine(line), fields);
});
