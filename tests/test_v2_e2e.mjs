import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import handleRequest from '../web/server.js';

let server;
let baseUrl;

test.before(async () => {
  server = http.createServer(handleRequest);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  baseUrl = `http://127.0.0.1:${port}`;
});

test.after(async () => {
  await new Promise(resolve => server.close(resolve));
});

async function apiJson(path, options = {}) {
  const res = await fetch(`${baseUrl}${path}`, {
    headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
    ...options
  });
  const data = await res.json().catch(() => ({}));
  return { status: res.status, headers: res.headers, data };
}

test('Private /api/v2/* routes enforce 401 when unauthenticated even without CAREERPILOT_API_TOKEN', async () => {
  const prev = process.env.CAREERPILOT_API_TOKEN;
  delete process.env.CAREERPILOT_API_TOKEN;
  try {
    const res = await apiJson('/api/v2/profile');
    assert.equal(res.status, 401);
    const dash = await apiJson('/api/v2/dashboard');
    assert.equal(dash.status, 401);
  } finally {
    if (prev !== undefined) process.env.CAREERPILOT_API_TOKEN = prev;
  }
});

test('Full v2 journey: register, isolate users, upload resume, import job, generate CV/CL PDF, apply & track', async () => {
  const suffix = Date.now();
  const emailA = `usera_${suffix}@example.com`;
  const emailB = `userb_${suffix}@example.com`;

  // 1. Register User A
  const regA = await apiJson('/api/auth/register', {
    method: 'POST',
    body: JSON.stringify({ name: 'Alice QA', email: emailA, password: 'Password123!' })
  });
  assert.equal(regA.status, 201);
  assert.ok(regA.data.token);
  const authA = { Authorization: `Bearer ${regA.data.token}` };

  // 2. Register User B
  const regB = await apiJson('/api/auth/register', {
    method: 'POST',
    body: JSON.stringify({ name: 'Bob DevOps', email: emailB, password: 'Password123!' })
  });
  assert.equal(regB.status, 201);
  const authB = { Authorization: `Bearer ${regB.data.token}` };

  // 3. Update Profile & Preferences for User A
  const profRes = await apiJson('/api/v2/profile', {
    method: 'POST',
    headers: authA,
    body: JSON.stringify({
      headline: 'Senior QA Automation Engineer',
      experienceYears: 5,
      currentRole: 'SDET',
      skills: ['Playwright', 'TypeScript', 'REST API'],
      onboarding: { step: 5, completed: true, skipped: false }
    })
  });
  assert.equal(profRes.status, 200);
  assert.equal(profRes.data.profile.headline, 'Senior QA Automation Engineer');

  // 4. Upload Master Resume for User A
  const resumeText = 'Alice QA\nSenior QA Automation Engineer\nSkills: Playwright, TypeScript, REST API, CI/CD\nExperience: 5 years at Acme Corp';
  const upRes = await apiJson('/api/v2/resumes/upload', {
    method: 'POST',
    headers: authA,
    body: JSON.stringify({
      fileName: 'alice_qa_master.txt',
      label: 'QA Master',
      contentBase64: Buffer.from(resumeText, 'utf8').toString('base64')
    })
  });
  assert.equal(upRes.status, 201);
  const resumeId = upRes.data.resume.resumeId;
  assert.ok(upRes.data.resume.skills.includes('playwright'));

  // Verify User B cannot see User A's resume
  const listB = await apiJson('/api/v2/resumes', { headers: authB });
  assert.equal(listB.status, 200);
  assert.equal(listB.data.resumes.some(r => r.resumeId === resumeId), false);

  // 5. Add Manual Job & Save Job
  const jobRes = await apiJson('/api/v2/jobs/manual', {
    method: 'POST',
    headers: authA,
    body: JSON.stringify({
      title: 'Senior SDET',
      company: 'TestCorp',
      applyUrl: 'https://example.com/careers/sdet',
      location: 'Remote',
      workMode: 'remote',
      description: 'Looking for Playwright, TypeScript, and REST API automation experience.'
    })
  });
  assert.equal(jobRes.status, 201);
  const jobId = jobRes.data.job.id;

  const saveRes = await apiJson('/api/v2/saved-jobs', {
    method: 'POST',
    headers: authA,
    body: JSON.stringify({ jobId })
  });
  assert.equal(saveRes.status, 200);

  // 6. Generate Tailored CV & Cover Letter + Export PDF
  const genRes = await apiJson('/api/v2/documents/generate', {
    method: 'POST',
    headers: authA,
    body: JSON.stringify({ jobId, resumeId, type: 'both' })
  });
  assert.equal(genRes.status, 200);
  assert.equal(genRes.data.documents.length, 2);
  const cvDoc = genRes.data.documents.find(d => d.type === 'cv');
  const clDoc = genRes.data.documents.find(d => d.type === 'cover_letter');
  assert.ok(cvDoc && clDoc);

  // Download PDF & verify %PDF-1.4 header
  const pdfRes = await fetch(`${baseUrl}/api/v2/documents/${cvDoc.docId}/pdf`, { headers: authA });
  assert.equal(pdfRes.status, 200);
  assert.equal(pdfRes.headers.get('content-type'), 'application/pdf');
  const pdfBuf = Buffer.from(await pdfRes.arrayBuffer());
  assert.equal(pdfBuf.subarray(0, 8).toString('ascii'), '%PDF-1.4');

  // Verify User B cannot download User A's PDF
  const pdfB = await fetch(`${baseUrl}/api/v2/documents/${cvDoc.docId}/pdf`, { headers: authB });
  assert.equal(pdfB.status, 404);

  // 7. Mark as Applied & Update Status
  const applyRes = await apiJson('/api/v2/applications', {
    method: 'POST',
    headers: authA,
    body: JSON.stringify({
      jobId,
      status: 'Applied',
      cvDocId: cvDoc.docId,
      coverLetterDocId: clDoc.docId,
      notes: 'Submitted via company portal'
    })
  });
  assert.equal(applyRes.status, 200);
  const appId = applyRes.data.application.applicationId;

  const patchRes = await apiJson(`/api/v2/applications/${appId}`, {
    method: 'PATCH',
    headers: authA,
    body: JSON.stringify({ status: 'Interview' })
  });
  assert.equal(patchRes.status, 200);
  assert.equal(patchRes.data.application.status, 'Interview');

  // 8. Job Sources Status Honesty
  const srcRes = await apiJson('/api/v2/sources', { headers: authA });
  assert.equal(srcRes.status, 200);
  const linkedin = srcRes.data.sources.find(s => s.sourceId === 'linkedin');
  assert.equal(linkedin.status, 'restricted');
});

test('Production mode returns 503 when MONGODB_URI is missing instead of silent CSV fallback', async () => {
  const prevVercel = process.env.VERCEL;
  const prevMongo = process.env.MONGODB_URI;
  const prevSecret = process.env.SESSION_SECRET;
  process.env.VERCEL = '1';
  process.env.SESSION_SECRET = 'test-prod-secret';
  delete process.env.MONGODB_URI;
  try {
    const res = await apiJson('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email: 'a@b.com', password: 'password123' })
    });
    assert.equal(res.status, 503);
    assert.match(res.data.error, /MongoDB/i);
  } finally {
    if (prevVercel === undefined) delete process.env.VERCEL;
    else process.env.VERCEL = prevVercel;
    if (prevMongo !== undefined) process.env.MONGODB_URI = prevMongo;
    if (prevSecret === undefined) delete process.env.SESSION_SECRET;
    else process.env.SESSION_SECRET = prevSecret;
  }
});
