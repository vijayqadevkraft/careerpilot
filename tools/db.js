import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import dns from 'node:dns';
import { MongoClient } from 'mongodb';

if (process.env.MONGODB_SRV_DNS_FALLBACK === '1') {
  try {
    dns.setServers(['8.8.8.8', '1.1.1.1']);
  } catch (e) {}
}

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');

const TRACKER_PATH = path.join(ROOT, 'job_search_tracker.csv');
const DB_NAME = process.env.MONGODB_DB || 'careerpilot';
const COLLECTION_NAME = 'jobs';

const CSV_HEADERS = [
  'date', 'company', 'sector', 'role', 'role_type', 'channel', 'status',
  'contact_person', 'fit_rating', 'notes', 'cv_file', 'cover_letter_file',
  'source', 'deadline', 'posted_date', 'submitted_at', 'confirmation_evidence', 'updatedAt'
];

let cachedClient = null;
let cachedPromise = null;
let indexesEnsured = false;

export class DatabaseUnavailableError extends Error {
  constructor(message = 'Database is unavailable. Please check MongoDB configuration.') {
    super(message);
    this.name = 'DatabaseUnavailableError';
    this.statusCode = 503;
  }
}

export function isProductionMode() {
  return process.env.VERCEL === '1' || process.env.NODE_ENV === 'production';
}

export function isMongoConfigured() {
  return Boolean(process.env.MONGODB_URI && process.env.MONGODB_URI.trim().length > 0);
}

function getLocalStateDir() {
  const dir = process.env.VERCEL
    ? path.join(os.tmpdir(), 'careerpilot_state')
    : path.join(ROOT, 'data', 'store');
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  return dir;
}

function readLocalCollection(name) {
  const filePath = path.join(getLocalStateDir(), `${name}.json`);
  if (!fs.existsSync(filePath)) return [];
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function writeLocalCollection(name, items) {
  const filePath = path.join(getLocalStateDir(), `${name}.json`);
  fs.writeFileSync(filePath, JSON.stringify(items, null, 2), 'utf8');
}

async function ensureIndexes(db) {
  if (indexesEnsured) return;
  indexesEnsured = true;
  try {
    await Promise.all([
      db.collection('users').createIndex({ userId: 1 }, { unique: true }),
      db.collection('users').createIndex({ email: 1 }, { unique: true }),
      db.collection('profiles').createIndex({ userId: 1 }, { unique: true }),
      db.collection('resumes').createIndex({ resumeId: 1 }, { unique: true }),
      db.collection('resumes').createIndex({ userId: 1, uploadedAt: -1 }),
      db.collection('jobs').createIndex({ id: 1 }, { unique: true }),
      db.collection('jobs').createIndex({ postedDate: -1 }),
      db.collection('jobs').createIndex({ provider: 1, isExpired: 1 }),
      db.collection('saved_jobs').createIndex({ userId: 1, jobId: 1 }, { unique: true }),
      db.collection('saved_jobs').createIndex({ userId: 1, savedAt: -1 }),
      db.collection('generated_documents').createIndex({ docId: 1 }, { unique: true }),
      db.collection('generated_documents').createIndex({ userId: 1, jobId: 1, type: 1 }),
      db.collection('applications').createIndex({ applicationId: 1 }, { unique: true }),
      db.collection('applications').createIndex({ userId: 1, jobId: 1 }, { unique: true }),
      db.collection('applications').createIndex({ userId: 1, status: 1 }),
      db.collection('job_sources').createIndex({ sourceId: 1 }, { unique: true }),
      db.collection('discovery_logs').createIndex({ logId: 1 }, { unique: true }),
      db.collection('discovery_logs').createIndex({ createdAt: -1 })
    ]);
  } catch (err) {
    console.warn('[DB] Index initialization warning:', err.message);
  }
}

export async function getMongoClient() {
  if (!isMongoConfigured()) {
    if (isProductionMode()) {
      throw new DatabaseUnavailableError('MONGODB_URI is not configured in production.');
    }
    return null;
  }

  if (cachedClient) return cachedClient;

  if (!cachedPromise) {
    const uri = process.env.MONGODB_URI.trim();
    const client = new MongoClient(uri, {
      maxPoolSize: 10,
      serverSelectionTimeoutMS: 5000
    });
    cachedPromise = client.connect().then(async c => {
      cachedClient = c;
      await ensureIndexes(c.db(DB_NAME));
      return c;
    }).catch(err => {
      cachedPromise = null;
      console.error('[DB] MongoDB connection error:', err.message);
      throw new DatabaseUnavailableError(`MongoDB connection failed: ${err.message}`);
    });
  }

  return cachedPromise;
}

export async function getCollection(name = COLLECTION_NAME) {
  const client = await getMongoClient();
  if (!client) return null;
  return client.db(DB_NAME).collection(name);
}

export async function getJobsCollection() {
  return getCollection(COLLECTION_NAME);
}

function stripMongoId(doc) {
  if (!doc) return null;
  const { _id, ...rest } = doc;
  return rest;
}

// ==========================================
// USERS
// ==========================================
export async function findUserByEmail(email) {
  const norm = String(email || '').trim().toLowerCase();
  if (!norm) return null;
  const col = await getCollection('users');
  if (col) {
    return stripMongoId(await col.findOne({ email: norm }));
  }
  return readLocalCollection('users').find(u => u.email === norm) || null;
}

export async function findUserById(userId) {
  if (!userId) return null;
  const col = await getCollection('users');
  if (col) {
    return stripMongoId(await col.findOne({ userId }));
  }
  return readLocalCollection('users').find(u => u.userId === userId) || null;
}

export async function createUser(user) {
  const doc = {
    ...user,
    email: String(user.email || '').trim().toLowerCase(),
    createdAt: user.createdAt || new Date().toISOString(),
    updatedAt: new Date().toISOString()
  };
  const col = await getCollection('users');
  if (col) {
    await col.insertOne(doc);
    return stripMongoId(doc);
  }
  const list = readLocalCollection('users');
  if (list.some(u => u.email === doc.email)) {
    throw new Error('An account with this email already exists.');
  }
  list.push(doc);
  writeLocalCollection('users', list);
  return doc;
}

// ==========================================
// USER PROFILES & PREFERENCES
// ==========================================
export async function getUserProfile(userId) {
  if (!userId) return null;
  const col = await getCollection('profiles');
  if (col) {
    return stripMongoId(await col.findOne({ userId }));
  }
  return readLocalCollection('profiles').find(p => p.userId === userId) || null;
}

export async function saveUserProfile(userId, profileData = {}) {
  if (!userId) throw new Error('userId is required');
  const existing = await getUserProfile(userId);
  const payload = {
    ...(existing || {}),
    ...profileData,
    userId,
    updatedAt: new Date().toISOString()
  };
  const col = await getCollection('profiles');
  if (col) {
    await col.updateOne({ userId }, { $set: payload }, { upsert: true });
    return payload;
  }
  const list = readLocalCollection('profiles').filter(p => p.userId !== userId);
  list.push(payload);
  writeLocalCollection('profiles', list);
  return payload;
}

// ==========================================
// RESUMES (MASTER & VERSIONS)
// ==========================================
export async function saveResumeDoc(record) {
  if (!record?.resumeId || !record?.userId) throw new Error('resumeId and userId are required');
  const col = await getCollection('resumes');
  if (col) {
    await col.updateOne({ resumeId: record.resumeId }, { $set: record }, { upsert: true });
    return record;
  }
  const list = readLocalCollection('resumes').filter(r => r.resumeId !== record.resumeId);
  list.unshift(record);
  writeLocalCollection('resumes', list);
  return record;
}

export async function listUserResumes(userId) {
  if (!userId) return [];
  const col = await getCollection('resumes');
  if (col) {
    const docs = await col.find({ userId }).sort({ uploadedAt: -1 }).toArray();
    return docs.map(stripMongoId);
  }
  return readLocalCollection('resumes')
    .filter(r => r.userId === userId)
    .sort((a, b) => String(b.uploadedAt || '').localeCompare(String(a.uploadedAt || '')));
}

export async function getUserResumeById(userId, resumeId) {
  if (!userId || !resumeId) return null;
  const col = await getCollection('resumes');
  if (col) {
    return stripMongoId(await col.findOne({ userId, resumeId }));
  }
  return readLocalCollection('resumes').find(r => r.userId === userId && r.resumeId === resumeId) || null;
}

export async function deleteUserResume(userId, resumeId) {
  if (!userId || !resumeId) return false;
  const col = await getCollection('resumes');
  if (col) {
    const res = await col.deleteOne({ userId, resumeId });
    return res.deletedCount > 0;
  }
  const list = readLocalCollection('resumes');
  const next = list.filter(r => !(r.userId === userId && r.resumeId === resumeId));
  if (next.length === list.length) return false;
  writeLocalCollection('resumes', next);
  return true;
}

// ==========================================
// DISCOVERED JOBS
// ==========================================
export async function upsertDiscoveredJobs(jobsList = []) {
  if (!jobsList.length) return { upserted: 0, total: 0 };
  const now = new Date().toISOString();
  const col = await getCollection('jobs');
  if (col) {
    const ops = jobsList.map(j => ({
      updateOne: {
        filter: { id: j.id },
        update: { $set: { ...j, updatedAt: now } },
        upsert: true
      }
    }));
    const res = await col.bulkWrite(ops, { ordered: false });
    return { upserted: (res.upsertedCount || 0) + (res.modifiedCount || 0), total: jobsList.length };
  }
  const existing = readLocalCollection('jobs');
  const map = new Map(existing.map(j => [j.id, j]));
  for (const j of jobsList) {
    map.set(j.id, { ...(map.get(j.id) || {}), ...j, updatedAt: now });
  }
  writeLocalCollection('jobs', Array.from(map.values()));
  return { upserted: jobsList.length, total: jobsList.length };
}

export async function listDiscoveredJobs(filters = {}) {
  const col = await getCollection('jobs');
  let items;
  if (col) {
    items = (await col.find({}).sort({ postedDate: -1, updatedAt: -1 }).limit(500).toArray()).map(stripMongoId);
  } else {
    items = readLocalCollection('jobs').sort((a, b) => String(b.postedDate || '').localeCompare(String(a.postedDate || '')));
  }
  return items;
}

export async function getDiscoveredJobById(jobId) {
  if (!jobId) return null;
  const col = await getCollection('jobs');
  if (col) {
    return stripMongoId(await col.findOne({ id: jobId }));
  }
  return readLocalCollection('jobs').find(j => j.id === jobId) || null;
}

// ==========================================
// SAVED JOBS (BOOKMARKS)
// ==========================================
export async function listSavedJobs(userId) {
  if (!userId) return [];
  const col = await getCollection('saved_jobs');
  if (col) {
    const docs = await col.find({ userId }).sort({ savedAt: -1 }).toArray();
    return docs.map(stripMongoId);
  }
  return readLocalCollection('saved_jobs')
    .filter(s => s.userId === userId)
    .sort((a, b) => String(b.savedAt || '').localeCompare(String(a.savedAt || '')));
}

export async function saveJobForUser(userId, job) {
  if (!userId || !job?.id) throw new Error('userId and job.id are required');
  const record = {
    userId,
    jobId: job.id,
    job,
    savedAt: new Date().toISOString()
  };
  const col = await getCollection('saved_jobs');
  if (col) {
    await col.updateOne({ userId, jobId: job.id }, { $set: record }, { upsert: true });
    return record;
  }
  const list = readLocalCollection('saved_jobs').filter(s => !(s.userId === userId && s.jobId === job.id));
  list.unshift(record);
  writeLocalCollection('saved_jobs', list);
  return record;
}

export async function removeSavedJobForUser(userId, jobId) {
  if (!userId || !jobId) return false;
  const col = await getCollection('saved_jobs');
  if (col) {
    const res = await col.deleteOne({ userId, jobId });
    return res.deletedCount > 0;
  }
  const list = readLocalCollection('saved_jobs');
  const next = list.filter(s => !(s.userId === userId && s.jobId === jobId));
  if (next.length === list.length) return false;
  writeLocalCollection('saved_jobs', next);
  return true;
}

// ==========================================
// GENERATED DOCUMENTS (TAILORED CV & COVER LETTER)
// ==========================================
export async function saveGeneratedDocument(doc) {
  if (!doc?.docId || !doc?.userId) throw new Error('docId and userId are required');
  const payload = {
    ...doc,
    updatedAt: new Date().toISOString()
  };
  const col = await getCollection('generated_documents');
  if (col) {
    await col.updateOne({ docId: payload.docId }, { $set: payload }, { upsert: true });
    return payload;
  }
  const list = readLocalCollection('generated_documents').filter(d => d.docId !== payload.docId);
  list.unshift(payload);
  writeLocalCollection('generated_documents', list);
  return payload;
}

export async function getGeneratedDocumentById(userId, docId) {
  if (!userId || !docId) return null;
  const col = await getCollection('generated_documents');
  if (col) {
    return stripMongoId(await col.findOne({ userId, docId }));
  }
  return readLocalCollection('generated_documents').find(d => d.userId === userId && d.docId === docId) || null;
}

export async function listGeneratedDocuments(userId, jobId = null) {
  if (!userId) return [];
  const col = await getCollection('generated_documents');
  if (col) {
    const filter = jobId ? { userId, jobId } : { userId };
    const docs = await col.find(filter).sort({ updatedAt: -1 }).toArray();
    return docs.map(stripMongoId);
  }
  return readLocalCollection('generated_documents')
    .filter(d => d.userId === userId && (!jobId || d.jobId === jobId))
    .sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')));
}

// ==========================================
// APPLICATIONS (APPLIED JOBS)
// ==========================================
export async function listUserApplications(userId) {
  if (!userId) return [];
  const col = await getCollection('applications');
  if (col) {
    const docs = await col.find({ userId }).sort({ updatedAt: -1 }).toArray();
    return docs.map(stripMongoId);
  }
  return readLocalCollection('applications')
    .filter(a => a.userId === userId)
    .sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')));
}

export async function upsertUserApplication(userId, appData) {
  if (!userId || !appData?.jobId) throw new Error('userId and jobId are required');
  const existing = (await listUserApplications(userId)).find(a => a.jobId === appData.jobId);
  const now = new Date().toISOString();
  const record = {
    ...(existing || {}),
    ...appData,
    userId,
    applicationId: existing?.applicationId || appData.applicationId || `app_${crypto.randomBytes(6).toString('hex')}`,
    createdAt: existing?.createdAt || now,
    updatedAt: now
  };
  const col = await getCollection('applications');
  if (col) {
    await col.updateOne({ userId, jobId: record.jobId }, { $set: record }, { upsert: true });
    return record;
  }
  const list = readLocalCollection('applications').filter(a => !(a.userId === userId && a.jobId === record.jobId));
  list.unshift(record);
  writeLocalCollection('applications', list);
  return record;
}

export async function updateUserApplicationById(userId, applicationId, patch) {
  if (!userId || !applicationId) return null;
  const now = new Date().toISOString();
  const col = await getCollection('applications');
  if (col) {
    const res = await col.findOneAndUpdate(
      { userId, applicationId },
      { $set: { ...patch, updatedAt: now } },
      { returnDocument: 'after' }
    );
    return stripMongoId(res);
  }
  const list = readLocalCollection('applications');
  const idx = list.findIndex(a => a.userId === userId && a.applicationId === applicationId);
  if (idx === -1) return null;
  list[idx] = { ...list[idx], ...patch, updatedAt: now };
  writeLocalCollection('applications', list);
  return list[idx];
}

// ==========================================
// JOB SOURCES & DISCOVERY LOGS
// ==========================================
export async function listJobSources() {
  const col = await getCollection('job_sources');
  if (col) {
    return (await col.find({}).toArray()).map(stripMongoId);
  }
  return readLocalCollection('job_sources');
}

export async function upsertJobSource(source) {
  if (!source?.sourceId) return null;
  const col = await getCollection('job_sources');
  if (col) {
    await col.updateOne({ sourceId: source.sourceId }, { $set: source }, { upsert: true });
    return source;
  }
  const list = readLocalCollection('job_sources').filter(s => s.sourceId !== source.sourceId);
  list.push(source);
  writeLocalCollection('job_sources', list);
  return source;
}

export async function appendDiscoveryLog(logEntry) {
  const entry = {
    logId: `log_${crypto.randomBytes(6).toString('hex')}`,
    createdAt: new Date().toISOString(),
    ...logEntry
  };
  const col = await getCollection('discovery_logs');
  if (col) {
    await col.insertOne(entry);
    return stripMongoId(entry);
  }
  const list = readLocalCollection('discovery_logs');
  list.unshift(entry);
  writeLocalCollection('discovery_logs', list.slice(0, 100));
  return entry;
}

export async function listDiscoveryLogs(limit = 20) {
  const col = await getCollection('discovery_logs');
  if (col) {
    return (await col.find({}).sort({ createdAt: -1 }).limit(limit).toArray()).map(stripMongoId);
  }
  return readLocalCollection('discovery_logs').slice(0, limit);
}

// ==========================================
// LEGACY / COMPATIBILITY HELPERS (kept for existing tests & CLI scripts)
// ==========================================
export function parseCsvLine(line) {
  const cols = [];
  let current = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inQuotes) {
      if (ch === '"' && line[i + 1] === '"') {
        current += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        current += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      cols.push(current);
      current = '';
    } else {
      current += ch;
    }
  }
  cols.push(current);
  return cols;
}

export function escapeCsvField(val) {
  const str = String(val ?? '').replace(/\r?\n/g, ' ');
  if (str.includes(',') || str.includes('"')) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export function buildJobId(jobData = {}) {
  if (jobData.id) return String(jobData.id);
  const comp = (jobData.company || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  const role = (jobData.role || jobData.title || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  const base = `${comp}_${role}`;
  if (jobData.source && !jobData._legacyId) {
    const hash = crypto.createHash('sha1').update(String(jobData.source).trim().toLowerCase()).digest('hex').slice(0, 6);
    return `${base}_${hash}`;
  }
  return base;
}

export function parseTrackerCSV() {
  if (!fs.existsSync(TRACKER_PATH)) return [];
  const text = fs.readFileSync(TRACKER_PATH, 'utf8').trim();
  if (!text) return [];
  const lines = text.split(/\r?\n/);
  if (lines.length <= 1) return [];

  const headers = parseCsvLine(lines[0]).map(h => h.trim());
  const jobs = [];

  for (let i = 1; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line) continue;
    const cols = parseCsvLine(line);
    const job = {};
    headers.forEach((h, idx) => {
      job[h] = (cols[idx] || '').trim();
    });
    if (!job.id) job.id = buildJobId({ ...job, _legacyId: true });
    if (!job.posted_date) job.posted_date = job.date || new Date().toISOString().slice(0, 10);
    jobs.push(job);
  }
  return jobs;
}

export function saveTrackerCSV(jobs) {
  if (isProductionMode()) {
    throw new DatabaseUnavailableError('CSV persistence is disabled in production.');
  }
  const lines = [CSV_HEADERS.join(',')];
  jobs.forEach(j => {
    const row = CSV_HEADERS.map(h => escapeCsvField(j[h] || ''));
    lines.push(row.join(','));
  });
  fs.writeFileSync(TRACKER_PATH, lines.join('\n') + '\n', 'utf8');
}

export async function getAllJobs() {
  const col = await getJobsCollection();
  if (col) {
    const docs = await col.find({}).sort({ posted_date: -1, postedDate: -1, date: -1 }).toArray();
    return docs.map(stripMongoId);
  }
  if (isProductionMode()) {
    throw new DatabaseUnavailableError('MongoDB is required in production.');
  }
  const stored = readLocalCollection('jobs');
  return stored.length > 0 ? stored : parseTrackerCSV();
}

export async function getJobById(id) {
  const col = await getJobsCollection();
  if (col) {
    return stripMongoId(await col.findOne({ id }));
  }
  const stored = readLocalCollection('jobs').find(j => j.id === id);
  if (stored) return stored;
  return parseTrackerCSV().find(j => j.id === id) || null;
}

export async function updateJobStatus(id, status, metadata = {}) {
  const setFields = { status, updatedAt: new Date().toISOString() };
  if (metadata.submitted_at) setFields.submitted_at = metadata.submitted_at;
  if (metadata.confirmation_evidence) setFields.confirmation_evidence = metadata.confirmation_evidence;

  const col = await getJobsCollection();
  if (col) {
    const res = await col.findOneAndUpdate({ id }, { $set: setFields }, { returnDocument: 'after' });
    return stripMongoId(res);
  }
  const jobs = parseTrackerCSV();
  const job = jobs.find(j => j.id === id);
  if (!job) return null;
  Object.assign(job, setFields);
  saveTrackerCSV(jobs);
  return job;
}

export async function updateJobUrl(id, source) {
  const col = await getJobsCollection();
  if (col) {
    const res = await col.findOneAndUpdate(
      { id },
      { $set: { source: source.trim(), updatedAt: new Date().toISOString() } },
      { returnDocument: 'after' }
    );
    return stripMongoId(res);
  }
  const jobs = parseTrackerCSV();
  const job = jobs.find(j => j.id === id);
  if (!job) return null;
  job.source = source.trim();
  saveTrackerCSV(jobs);
  return job;
}

export async function addJob(jobData) {
  const today = new Date().toISOString().slice(0, 10);
  const newJob = {
    date: jobData.date || today,
    company: jobData.company || 'Unknown',
    sector: jobData.sector || 'Tech',
    role: jobData.role || 'Senior QA Engineer',
    role_type: jobData.role_type || 'Full-time',
    channel: jobData.channel || 'Direct',
    status: jobData.status || 'discovered',
    contact_person: jobData.contact_person || '',
    fit_rating: jobData.fit_rating || '85',
    notes: jobData.notes || '',
    cv_file: jobData.cv_file || '',
    cover_letter_file: jobData.cover_letter_file || '',
    source: jobData.source || '',
    deadline: jobData.deadline || '',
    posted_date: jobData.posted_date || today
  };
  newJob.id = buildJobId(jobData.id ? jobData : newJob);

  const col = await getJobsCollection();
  if (col) {
    await col.updateOne({ id: newJob.id }, { $set: newJob }, { upsert: true });
    return newJob;
  }
  const jobs = parseTrackerCSV();
  jobs.unshift(newJob);
  saveTrackerCSV(jobs);
  return newJob;
}

export async function upsertJobs(jobsList) {
  if (!jobsList || jobsList.length === 0) return { count: 0 };
  const col = await getJobsCollection();
  if (col) {
    const operations = jobsList.map(j => ({
      updateOne: {
        filter: { id: j.id },
        update: { $set: { ...j, updatedAt: new Date().toISOString() } },
        upsert: true
      }
    }));
    const res = await col.bulkWrite(operations, { ordered: false });
    return { count: (res.upsertedCount || 0) + (res.modifiedCount || 0) };
  }
  return upsertDiscoveredJobs(jobsList);
}

export async function getDailyAnalytics() {
  const jobs = await getAllJobs();
  const dailyMap = {};
  jobs.forEach(j => {
    const d = j.date || 'Unknown';
    if (!dailyMap[d]) dailyMap[d] = { date: d, count: 0, drafted: 0, applied: 0, highFit: 0 };
    dailyMap[d].count++;
    if (j.status === 'drafted') dailyMap[d].drafted++;
    if (j.status === 'applied') dailyMap[d].applied++;
    if (parseInt(j.fit_rating || '0', 10) >= 90) dailyMap[d].highFit++;
  });
  return { total: jobs.length, dailyScrapes: Object.values(dailyMap).sort((a, b) => b.date.localeCompare(a.date)) };
}

export async function migrateCsvToMongo() {
  if (!isMongoConfigured()) throw new Error('MONGODB_URI environment variable is not defined.');
  const col = await getJobsCollection();
  if (!col) throw new Error('Could not connect to MongoDB Atlas collection.');
  const csvJobs = parseTrackerCSV();
  if (csvJobs.length === 0) return { migrated: 0, total: 0 };
  const operations = csvJobs.map(j => ({
    updateOne: {
      filter: { id: j.id },
      update: { $set: { ...j, migratedAt: new Date().toISOString() } },
      upsert: true
    }
  }));
  const res = await col.bulkWrite(operations, { ordered: false });
  return { total: csvJobs.length, upserted: res.upsertedCount, matched: res.matchedCount, modified: res.modifiedCount };
}

export async function getFastTrackSession(sessionId = 'default') {
  const col = await getCollection('fast_track_sessions');
  if (col) {
    const doc = stripMongoId(await col.findOne({ sessionId }));
    if (doc) return doc;
  }
  const list = readLocalCollection('fast_track_sessions');
  return list.find(s => s.sessionId === sessionId) || { sessionId, index: 0, jobId: null, source: null, updatedAt: null };
}

export async function saveFastTrackSession(sessionData = {}) {
  const session = {
    sessionId: sessionData.sessionId || 'default',
    index: Number.isFinite(Number(sessionData.index)) ? Number(sessionData.index) : 0,
    jobId: sessionData.jobId || null,
    source: sessionData.source || null,
    updatedAt: new Date().toISOString()
  };
  const col = await getCollection('fast_track_sessions');
  if (col) {
    await col.updateOne({ sessionId: session.sessionId }, { $set: session }, { upsert: true });
    return session;
  }
  const list = readLocalCollection('fast_track_sessions').filter(s => s.sessionId !== session.sessionId);
  list.push(session);
  writeLocalCollection('fast_track_sessions', list);
  return session;
}

export async function getStoredProfile(profileId = 'default') {
  return getUserProfile(profileId);
}

export async function saveStoredProfile(profileData = {}, profileId = 'default') {
  return saveUserProfile(profileId, profileData);
}

export async function syncResumeRecordToDb(record) {
  if (!isMongoConfigured() || !record?.resumeId) return false;
  await saveResumeDoc({ ...record, userId: record.userId || 'default' });
  return true;
}

export async function listResumesFromDb() {
  if (!isMongoConfigured()) return null;
  return listUserResumes('default');
}

export async function syncResumeVersionToDb(version) {
  if (!isMongoConfigured() || !version?.versionId) return false;
  const col = await getCollection('resume_versions');
  if (col) {
    await col.updateOne({ versionId: version.versionId }, { $set: version }, { upsert: true });
    return true;
  }
  return false;
}

export async function getResumeVersionFromDb(versionId) {
  if (!isMongoConfigured() || !versionId) return null;
  const col = await getCollection('resume_versions');
  if (col) {
    return stripMongoId(await col.findOne({ versionId }));
  }
  return null;
}
