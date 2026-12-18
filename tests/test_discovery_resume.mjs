import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import zlib from 'node:zlib';
import handleRequest from '../web/server.js';

let server;
let baseUrl;

test.before(async () => {
  server = http.createServer(handleRequest);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

test.after(async () => {
  await new Promise((resolve) => server.close(resolve));
});

test('GET /api/jobs/categories returns DevOps, QA, Cloud, SWE, and Data categories', async () => {
  const res = await fetch(`${baseUrl}/api/jobs/categories`);
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.success, true);
  const ids = data.categories.map(c => c.id);
  assert.ok(ids.includes('qa'));
  assert.ok(ids.includes('devops'));
  assert.ok(ids.includes('cloud'));
});

test('CORS restricts unknown third-party origins', async () => {
  const badRes = await fetch(`${baseUrl}/api/jobs/categories`, {
    headers: { Origin: 'https://evil-attacker.example.com' }
  });
  assert.equal(badRes.headers.get('access-control-allow-origin'), null);

  const localRes = await fetch(`${baseUrl}/api/jobs/categories`, {
    headers: { Origin: 'http://localhost:3000' }
  });
  assert.equal(localRes.headers.get('access-control-allow-origin'), 'http://localhost:3000');
});

test('OWASP resume upload rejects invalid extensions and spoofed PDF signatures', async () => {
  const exeRes = await fetch(`${baseUrl}/api/resumes/upload`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      filename: 'malware.exe',
      contentBase64: Buffer.from('MZ').toString('base64')
    })
  });
  assert.equal(exeRes.status, 400);

  const spoofRes = await fetch(`${baseUrl}/api/resumes/upload`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      filename: 'fake.pdf',
      contentBase64: Buffer.from('NOT_A_REAL_PDF').toString('base64')
    })
  });
  assert.equal(spoofRes.status, 400);
});

test('Resume upload, evidence-based matching, and tailoring work end-to-end', async () => {
  const devopsResumeText = 'Vijay DevOps Engineer. Skills: Docker, Kubernetes, Terraform, AWS, Jenkins, CI/CD, Linux. 5 years experience.';
  const upRes = await fetch(`${baseUrl}/api/resumes/upload`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      filename: 'vijay_devops.txt',
      trackLabel: 'devops',
      textContent: devopsResumeText
    })
  });
  assert.equal(upRes.status, 200);
  const upData = await upRes.json();
  assert.equal(upData.success, true);
  assert.ok(upData.resume.parsedProfile.skills.includes('docker'));
  assert.ok(upData.resume.parsedProfile.skills.includes('kubernetes'));

  const mockJob = {
    id: 'mock_devops_1',
    company: 'CloudScale',
    title: 'DevOps Engineer',
    description: 'Looking for Docker, Kubernetes, Terraform, AWS, and Prometheus experience.'
  };

  const matchRes = await fetch(`${baseUrl}/api/resumes/${upData.resume.resumeId}/match/${mockJob.id}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ job: mockJob })
  });
  assert.equal(matchRes.status, 200);
  const matchData = await matchRes.json();
  assert.equal(matchData.match.matchScore, 80); // 4 of 5 matched (missing prometheus)
  assert.ok(matchData.match.missingSkills.includes('prometheus'));

  const tailorRes = await fetch(`${baseUrl}/api/resumes/${upData.resume.resumeId}/tailor/${mockJob.id}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ job: mockJob })
  });
  assert.equal(tailorRes.status, 200);
  const tailorData = await tailorRes.json();
  assert.equal(tailorData.version.company, 'CloudScale');
  assert.ok(tailorData.version.tailoredMarkdown.includes('Skill Gaps Identified'));

  const verRes = await fetch(`${baseUrl}/api/resumes/versions/${tailorData.version.versionId}`);
  assert.equal(verRes.status, 200);
});

function buildMinimalZipDocx(xmlText) {
  const nameBuf = Buffer.from('word/document.xml', 'utf8');
  const compressed = zlib.deflateRawSync(Buffer.from(xmlText, 'utf8'));
  const header = Buffer.alloc(30 + nameBuf.length);
  header.writeUInt32LE(0x04034b50, 0);
  header.writeUInt16LE(20, 4);
  header.writeUInt16LE(0, 6);
  header.writeUInt16LE(8, 8);
  header.writeUInt32LE(compressed.length, 18);
  header.writeUInt32LE(Buffer.byteLength(xmlText, 'utf8'), 22);
  header.writeUInt16LE(nameBuf.length, 26);
  header.writeUInt16LE(0, 28);
  nameBuf.copy(header, 30);
  return Buffer.concat([header, compressed]);
}

test('FlateDecode PDF and ZIP DOCX uploads extract skills without textContent', async () => {
  const pdfStream = zlib.deflateSync(Buffer.from('BT (Senior QA Engineer with Playwright TypeScript and Docker skills 6 years experience) Tj ET', 'latin1'));
  const pdfBuf = Buffer.concat([
    Buffer.from('%PDF-1.4\n1 0 obj\n<< /Length ' + pdfStream.length + ' /Filter /FlateDecode >>\nstream\n', 'latin1'),
    pdfStream,
    Buffer.from('\nendstream\nendobj\n%%EOF', 'latin1')
  ]);
  const pdfRes = await fetch(`${baseUrl}/api/resumes/upload`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ filename: 'compressed_resume.pdf', contentBase64: pdfBuf.toString('base64') })
  });
  assert.equal(pdfRes.status, 200);
  const pdfData = await pdfRes.json();
  assert.ok(pdfData.resume.parsedProfile.skills.includes('playwright'));
  assert.ok(pdfData.resume.parsedProfile.skills.includes('typescript'));
  assert.equal(pdfData.resume.parsedProfile.experienceYears, 6);

  const docxBuf = buildMinimalZipDocx('<w:document><w:body><w:p><w:t>QA Lead experienced in Selenium, Postman, and Jenkins CI/CD</w:t></w:p></w:body></w:document>');
  const docxRes = await fetch(`${baseUrl}/api/resumes/upload`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ filename: 'resume.docx', contentBase64: docxBuf.toString('base64') })
  });
  assert.equal(docxRes.status, 200);
  const docxData = await docxRes.json();
  assert.ok(docxData.resume.parsedProfile.skills.includes('selenium'));
  assert.ok(docxData.resume.parsedProfile.skills.includes('postman'));
  assert.ok(docxData.resume.parsedProfile.skills.includes('jenkins'));
});

test('POST /api/ai/screening-answers answers verified questions and flags unknown fields', async () => {
  const res = await fetch(`${baseUrl}/api/ai/screening-answers`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      questions: [
        'What is your notice period?',
        'Do you have experience with Playwright?',
        'What is your expected CTC?'
      ],
      job: { company: 'TestCorp', role: 'Senior QA Engineer' }
    })
  });
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.success, true);
  assert.equal(data.answers.length, 3);
  assert.equal(data.answers[0].needsReview, false);
  assert.match(data.answers[1].answer, /playwright/i);
  assert.equal(data.answers[2].needsReview, true);
});

test('Image-only PDF with C2PA/XMP binary streams returns empty text instead of binary garbage', async () => {
  const imagePdf = `%PDF-1.4\n1 0 obj\n<< /Type /XObject /Subtype /Image /Filter /DCTDecode /Length 48 >>\nstream\njumdcbor\x00\x01c2pa.hash.data(xmp:iid:claim_generator)\nendstream\nendobj\n%%EOF`;
  const res = await fetch(`${baseUrl}/api/resumes/upload`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      filename: 'scanned_sdet.pdf',
      contentBase64: Buffer.from(imagePdf, 'latin1').toString('base64')
    })
  });
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.resume.rawText, '');
});
