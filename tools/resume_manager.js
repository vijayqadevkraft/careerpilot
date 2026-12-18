import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import {
  syncResumeRecordToDb,
  listResumesFromDb,
  syncResumeVersionToDb,
  getResumeVersionFromDb
} from './db.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');

const MAX_UPLOAD_BYTES = 5 * 1024 * 1024; // 5 MB OWASP limit
const ALLOWED_EXTENSIONS = new Set(['.pdf', '.docx', '.txt', '.md']);

const KNOWN_SKILLS = [
  'playwright', 'selenium', 'cypress', 'appium', 'webdriverio', 'postman', 'rest api', 'rest assured',
  'graphql', 'soapui', 'swagger', 'api testing', 'mobile testing', 'manual testing', 'functional testing',
  'regression', 'stlc', 'uat', 'jira', 'testng', 'junit', 'pytest', 'cucumber', 'bdd', 'robot framework',
  'jmeter', 'k6', 'gatling', 'maven', 'gradle', 'allure', 'browserstack', 'git', 'github', 'bitbucket',
  'typescript', 'javascript', 'python', 'java', 'go', 'c#', 'sql', 'nosql',
  'docker', 'kubernetes', 'k8s', 'terraform', 'ansible', 'helm', 'linux',
  'aws', 'azure', 'gcp', 'ci/cd', 'github actions', 'jenkins', 'gitlab', 'azure devops',
  'prometheus', 'grafana', 'argocd', 'react', 'node.js', 'spark', 'airflow'
];

function getStorageDir() {
  const base = process.env.VERCEL
    ? path.join(os.tmpdir(), 'careerpilot_resumes')
    : path.join(ROOT, 'data', 'resumes');
  if (!fs.existsSync(base)) {
    fs.mkdirSync(base, { recursive: true });
  }
  return base;
}

function getIndexPath() {
  return path.join(getStorageDir(), 'index.json');
}

function readIndex() {
  const idxPath = getIndexPath();
  if (!fs.existsSync(idxPath)) {
    return { resumes: [], versions: [] };
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(idxPath, 'utf8'));
    return {
      resumes: Array.isArray(parsed.resumes) ? parsed.resumes : [],
      versions: Array.isArray(parsed.versions) ? parsed.versions : []
    };
  } catch {
    return { resumes: [], versions: [] };
  }
}

function writeIndex(data) {
  fs.writeFileSync(getIndexPath(), JSON.stringify(data, null, 2), 'utf8');
}

/**
 * Validate magic-byte file signatures per OWASP File Upload Cheat Sheet.
 */
export function validateFileSignature(ext, buffer) {
  if (!buffer || buffer.length === 0) return false;
  if (ext === '.pdf') {
    return buffer.subarray(0, 5).toString('ascii') === '%PDF-';
  }
  if (ext === '.docx') {
    return buffer[0] === 0x50 && buffer[1] === 0x4b && buffer[2] === 0x03 && buffer[3] === 0x04;
  }
  if (ext === '.txt' || ext === '.md') {
    return !buffer.includes(0x00); // Reject binary null bytes in text files
  }
  return false;
}

/**
 * Extract readable text from a DOCX (ZIP + word/document.xml) buffer using built-in zlib.
 */
export function extractTextFromDocxBuffer(buffer) {
  if (!buffer || buffer.length < 30) return '';
  const xmlChunks = [];
  // Scan ZIP local file headers (PK\x03\x04)
  let offset = 0;
  while (offset + 30 <= buffer.length) {
    if (buffer.readUInt32LE(offset) !== 0x04034b50) {
      const next = buffer.indexOf(Buffer.from([0x50, 0x4b, 0x03, 0x04]), offset + 1);
      if (next === -1) break;
      offset = next;
      continue;
    }
    const method = buffer.readUInt16LE(offset + 8);
    const compressedSize = buffer.readUInt32LE(offset + 18);
    const nameLen = buffer.readUInt16LE(offset + 26);
    const extraLen = buffer.readUInt16LE(offset + 28);
    const nameStart = offset + 30;
    const dataStart = nameStart + nameLen + extraLen;
    if (dataStart > buffer.length) break;
    const entryName = buffer.subarray(nameStart, nameStart + nameLen).toString('utf8');
    const dataEnd = compressedSize > 0 ? Math.min(dataStart + compressedSize, buffer.length) : buffer.length;
    if (/^word\/(document|header\d*|footer\d*)\.xml$/i.test(entryName)) {
      const slice = buffer.subarray(dataStart, dataEnd);
      try {
        const xmlBuf = method === 8 ? zlib.inflateRawSync(slice) : slice;
        xmlChunks.push(xmlBuf.toString('utf8'));
      } catch {
        // Fallback if data descriptor is used (compressedSize === 0)
        if (method === 8) {
          try {
            xmlChunks.push(zlib.inflateRawSync(buffer.subarray(dataStart)).toString('utf8'));
          } catch {}
        }
      }
    }
    offset = dataEnd > dataStart ? dataEnd : dataStart + 1;
  }

  if (xmlChunks.length === 0) return '';
  return xmlChunks
    .join('\n')
    .replace(/<\/w:p>/g, '\n')
    .replace(/<w:tab\/>/g, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * Extract readable text from a PDF buffer (supports FlateDecode compressed and uncompressed streams).
 * Skips image, font, and metadata/XMP/C2PA streams so binary data never leaks into extracted text.
 */
export function extractTextFromPdfBuffer(buffer) {
  if (!buffer || buffer.length === 0) return '';
  const raw = buffer.toString('latin1');
  const textParts = [];

  const isReadableText = (str) => {
    if (!str || !/[a-zA-Z0-9@.+_-]/.test(str)) return false;
    if (/c2pa\.|jumb[df]|xmp:iid|claim_generator/i.test(str)) return false;
    let printable = 0;
    for (let i = 0; i < str.length; i++) {
      const code = str.charCodeAt(i);
      if ((code >= 0x20 && code <= 0x7e) || code === 0x09 || code === 0x0a || code === 0x0d) {
        printable++;
      }
    }
    return printable / str.length >= 0.85;
  };

  const extractPdfOperators = (streamStr) => {
    if (!streamStr || !/\b(?:BT|Tj|TJ|Tf|Td|TD|Tm)\b/.test(streamStr)) return;
    // Match parenthesized PDF string literals inside Tj / TJ / ' / " operators
    const matches = streamStr.match(/\((?:\\.|[^\\()])*\)/g);
    if (!matches) return;
    for (const m of matches) {
      const inner = m
        .slice(1, -1)
        .replace(/\\n/g, '\n')
        .replace(/\\r/g, ' ')
        .replace(/\\t/g, ' ')
        .replace(/\\\(/g, '(')
        .replace(/\\\)/g, ')')
        .replace(/\\\\/g, '\\');
      if (isReadableText(inner)) {
        textParts.push(inner);
      }
    }
  };

  const NON_TEXT_STREAM_RE =
    /\/Subtype\s*\/(?:Image|XML|Type1C|CIDFontType0C)|\/(?:DCTDecode|JPXDecode|JBIG2Decode|CCITTFaxDecode)|\/Type\s*\/(?:Metadata|ObjStm|XRef)/i;

  // Find stream ... endstream blocks
  let pos = 0;
  while (pos < raw.length) {
    const streamIdx = raw.indexOf('stream', pos);
    if (streamIdx === -1) break;
    let start = streamIdx + 6;
    if (raw[start] === '\r' && raw[start + 1] === '\n') start += 2;
    else if (raw[start] === '\n' || raw[start] === '\r') start += 1;

    const endIdx = raw.indexOf('endstream', start);
    if (endIdx === -1) break;

    const dictHeader = raw.slice(Math.max(0, streamIdx - 300), streamIdx);
    const streamBuf = buffer.subarray(start, endIdx);

    if (!NON_TEXT_STREAM_RE.test(dictHeader)) {
      if (/\/FlateDecode/i.test(dictHeader)) {
        try {
          const inflated = zlib.inflateSync(streamBuf).toString('latin1');
          extractPdfOperators(inflated);
        } catch {
          try {
            const inflatedRaw = zlib.inflateRawSync(streamBuf).toString('latin1');
            extractPdfOperators(inflatedRaw);
          } catch {}
        }
      } else {
        extractPdfOperators(streamBuf.toString('latin1'));
      }
    }
    pos = endIdx + 9;
  }

  return textParts.length > 0 ? textParts.join(' ').replace(/\s+/g, ' ').trim() : '';
}

export function extractResumeText(ext, buffer, textContent = '') {
  if (textContent && String(textContent).trim().length > 0) {
    return String(textContent);
  }
  if (ext === '.txt' || ext === '.md') {
    return buffer.toString('utf8');
  }
  if (ext === '.docx') {
    return extractTextFromDocxBuffer(buffer);
  }
  if (ext === '.pdf') {
    return extractTextFromPdfBuffer(buffer);
  }
  return buffer.toString('utf8');
}

export function extractSkillsFromText(rawText = '') {
  const lower = String(rawText || '').toLowerCase();
  return KNOWN_SKILLS.filter(skill => {
    const escaped = skill.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp(`(^|[^a-z0-9])${escaped}([^a-z0-9]|$)`, 'i').test(lower);
  });
}

export function extractResumeProfile(rawText = '') {
  const text = String(rawText || '').slice(0, 50000);
  const skills = extractSkillsFromText(text);
  const emailMatch = text.match(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/);
  const phoneMatch = text.match(/(?:\+?\d{1,3}[\s-]?)?(?:\(?\d{3,5}\)?[\s-]?)?\d{3,5}[\s-]?\d{4,5}/);
  const expMatch = text.match(/(\d+)\s*\+?\s*years?/i);
  const track = skills.some(s => ['docker', 'kubernetes', 'terraform', 'ansible', 'helm', 'aws'].includes(s)) &&
    !skills.some(s => ['playwright', 'selenium', 'cypress', 'stlc', 'manual testing'].includes(s))
    ? 'devops'
    : 'qa';

  return {
    skills,
    email: emailMatch ? emailMatch[0] : '',
    phone: phoneMatch ? phoneMatch[0].trim() : '',
    experienceYears: expMatch ? parseInt(expMatch[1], 10) : null,
    detectedTrack: track,
    excerpt: text.replace(/\s+/g, ' ').trim().slice(0, 400)
  };
}

export function saveUploadedResume({ filename, contentBase64, trackLabel = 'general', textContent = '' }) {
  if (!filename || typeof filename !== 'string') {
    throw new Error('Filename is required.');
  }
  const cleanName = path.basename(filename).replace(/[^a-zA-Z0-9._-]/g, '_');
  const ext = path.extname(cleanName).toLowerCase();
  if (!ALLOWED_EXTENSIONS.has(ext)) {
    throw new Error('Unsupported file type. Allowed: PDF, DOCX, TXT, MD.');
  }

  let buffer;
  if (contentBase64) {
    const stripped = String(contentBase64).replace(/^data:[^;]+;base64,/, '');
    buffer = Buffer.from(stripped, 'base64');
  } else if (textContent && (ext === '.txt' || ext === '.md')) {
    buffer = Buffer.from(String(textContent), 'utf8');
  } else {
    throw new Error('Resume file content is required.');
  }

  if (buffer.length === 0) {
    throw new Error('Uploaded file is empty.');
  }
  if (buffer.length > MAX_UPLOAD_BYTES) {
    throw new Error('File exceeds 5 MB maximum upload size.');
  }
  if (!validateFileSignature(ext, buffer)) {
    throw new Error(`File signature does not match ${ext} format.`);
  }

  const resumeId = `res_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
  const storageKey = `${resumeId}${ext}`;
  const storagePath = path.join(getStorageDir(), storageKey);
  fs.writeFileSync(storagePath, buffer);

  const extractedText = extractResumeText(ext, buffer, textContent);

  const parsedProfile = extractResumeProfile(extractedText);
  const record = {
    resumeId,
    filename: cleanName,
    ext,
    sizeBytes: buffer.length,
    trackLabel: trackLabel || parsedProfile.detectedTrack,
    storageKey,
    rawText: extractedText.slice(0, 50000),
    parsedProfile,
    uploadedAt: new Date().toISOString()
  };

  const idx = readIndex();
  idx.resumes.unshift(record);
  writeIndex(idx);
  return record;
}

export function listResumes() {
  return readIndex().resumes;
}

export function getResumeById(resumeId) {
  return readIndex().resumes.find(r => r.resumeId === resumeId) || null;
}

/**
 * Evidence-based matching: compares JD skills strictly against documented resume skills.
 * Treats both JD and resume text as untrusted data (no prompt execution).
 */
export function matchResumeToJob(resume, job) {
  const jdText = `${job.title || job.role || ''} ${job.description || job.notes || ''}`.toLowerCase();
  const resumeSkills = new Set((resume?.parsedProfile?.skills || []).map(s => s.toLowerCase()));

  const requiredSkills = KNOWN_SKILLS.filter(skill => {
    const escaped = skill.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp(`(^|[^a-z0-9])${escaped}([^a-z0-9]|$)`, 'i').test(jdText);
  });

  const matchedSkills = requiredSkills.filter(s => resumeSkills.has(s));
  const missingSkills = requiredSkills.filter(s => !resumeSkills.has(s));
  const matchScore = requiredSkills.length > 0
    ? Math.round((matchedSkills.length / requiredSkills.length) * 100)
    : (resumeSkills.size > 0 ? 50 : 0);

  return {
    resumeId: resume.resumeId,
    jobId: job.id,
    matchScore,
    matchedSkills,
    missingSkills,
    recommendedTrack: /devops|sre|kubernetes|terraform/i.test(jdText) ? 'devops' : 'qa'
  };
}

/**
 * Generate an evidence-based tailored resume version without inventing unverified skills.
 */
export function tailorResumeToJob(resume, job, customSummary = '') {
  const match = matchResumeToJob(resume, job);
  const company = job.company || 'Target Employer';
  const role = job.title || job.role || 'Target Role';
  const documentedSkills = resume.parsedProfile?.skills || [];
  const prioritizedSkills = [
    ...match.matchedSkills,
    ...documentedSkills.filter(s => !match.matchedSkills.includes(s.toLowerCase()))
  ];

  const summary = (customSummary || '').trim() ||
    `Tailored for ${role} at ${company}. Highlighting documented experience in ${prioritizedSkills.slice(0, 6).join(', ') || 'core engineering workflows'}.` +
    (match.missingSkills.length > 0
      ? ` Note: JD also lists ${match.missingSkills.slice(0, 4).join(', ')} (review before claiming).`
      : '');

  const tailoredMarkdown = [
    `# Tailored Resume — ${role} at ${company}`,
    `Reference Resume: ${resume.filename} (${resume.resumeId})`,
    `Evidence Match Score: ${match.matchScore}%`,
    '',
    '## Targeted Professional Summary',
    summary,
    '',
    '## Verified & Prioritized Skills',
    prioritizedSkills.length > 0 ? prioritizedSkills.map(s => `- ${s}`).join('\n') : '- (No structured skills parsed; verify reference resume)',
    '',
    '## Skill Gaps Identified (Do Not Fabricate)',
    match.missingSkills.length > 0 ? match.missingSkills.map(s => `- ${s}`).join('\n') : '- None identified'
  ].join('\n');

  const versionId = `ver_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
  const versionRecord = {
    versionId,
    resumeId: resume.resumeId,
    jobId: job.id,
    company,
    role,
    matchScore: match.matchScore,
    matchedSkills: match.matchedSkills,
    missingSkills: match.missingSkills,
    summary,
    tailoredMarkdown,
    approved: false,
    createdAt: new Date().toISOString()
  };

  const idx = readIndex();
  idx.versions.unshift(versionRecord);
  writeIndex(idx);
  return versionRecord;
}

export function getResumeVersionById(versionId) {
  return readIndex().versions.find(v => v.versionId === versionId) || null;
}

export async function saveUploadedResumeAsync(payload) {
  const record = saveUploadedResume(payload);
  await syncResumeRecordToDb(record);
  return record;
}

export async function listResumesAsync() {
  const dbList = await listResumesFromDb();
  if (Array.isArray(dbList) && dbList.length > 0) return dbList;
  return listResumes();
}

export async function getResumeByIdAsync(resumeId) {
  const local = getResumeById(resumeId);
  if (local) return local;
  const dbList = await listResumesFromDb();
  return Array.isArray(dbList) ? (dbList.find(r => r.resumeId === resumeId) || null) : null;
}

export async function tailorResumeToJobAsync(resume, job, customSummary = '') {
  const version = tailorResumeToJob(resume, job, customSummary);
  await syncResumeVersionToDb(version);
  return version;
}

export async function getResumeVersionByIdAsync(versionId) {
  const local = getResumeVersionById(versionId);
  if (local) return local;
  return getResumeVersionFromDb(versionId);
}
