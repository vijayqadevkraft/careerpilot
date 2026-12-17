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

function getLocalStateDir() {
  const dir = process.env.VERCEL
    ? path.join(os.tmpdir(), 'careerpilot_state')
    : path.join(ROOT, 'data');
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  return dir;
}

export function isMongoConfigured() {
  return Boolean(process.env.MONGODB_URI && process.env.MONGODB_URI.trim().length > 0);
}

async function ensureIndexes(db) {
  if (indexesEnsured) return;
  indexesEnsured = true;
  try {
    await Promise.all([
      db.collection('jobs').createIndex({ id: 1 }, { unique: true }),
      db.collection('jobs').createIndex({ status: 1, posted_date: -1 }),
      db.collection('resumes').createIndex({ resumeId: 1 }, { unique: true }),
      db.collection('resume_versions').createIndex({ versionId: 1 }, { unique: true }),
      db.collection('fast_track_sessions').createIndex({ sessionId: 1 }, { unique: true }),
      db.collection('candidate_profiles').createIndex({ profileId: 1 }, { unique: true })
    ]);
  } catch (err) {
    console.warn('[DB] Index initialization warning:', err.message);
  }
}

export async function getMongoClient() {
  if (!isMongoConfigured()) return null;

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
      throw err;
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

// Helper: Parse CSV Tracker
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

    if (!job.id) {
      job.id = buildJobId({ ...job, _legacyId: true });
    }
    if (!job.posted_date) {
      job.posted_date = job.date || new Date().toISOString().slice(0, 10);
    }
    jobs.push(job);
  }
  return jobs;
}

// Helper: Save CSV Tracker
export function saveTrackerCSV(jobs) {
  try {
    const lines = [CSV_HEADERS.join(',')];
    jobs.forEach(j => {
      const row = CSV_HEADERS.map(h => escapeCsvField(j[h] || ''));
      lines.push(row.join(','));
    });
    fs.writeFileSync(TRACKER_PATH, lines.join('\n') + '\n', 'utf8');
  } catch (err) {
    // If running in a read-only serverless environment (e.g. Vercel), catch gracefully
    console.warn('[DB] Could not write to local CSV (read-only environment):', err.message);
  }
}

// GET all jobs
export async function getAllJobs() {
  if (isMongoConfigured()) {
    try {
      const col = await getJobsCollection();
      if (col) {
        const docs = await col.find({}).sort({ posted_date: -1, date: -1 }).toArray();
        if (docs.length > 0) {
          return docs.map(d => {
            const { _id, ...rest } = d;
            return rest;
          });
        }
      }
    } catch (err) {
      console.warn('[DB] MongoDB fetch failed, falling back to CSV:', err.message);
    }
  }

  return parseTrackerCSV();
}

// GET single job by ID
export async function getJobById(id) {
  if (isMongoConfigured()) {
    try {
      const col = await getJobsCollection();
      if (col) {
        const doc = await col.findOne({ id });
        if (doc) {
          const { _id, ...rest } = doc;
          return rest;
        }
      }
    } catch (e) {}
  }

  const jobs = parseTrackerCSV();
  return jobs.find(j => j.id === id) || null;
}

// UPDATE job status (with optional submission metadata)
export async function updateJobStatus(id, status, metadata = {}) {
  let updatedJob = null;
  const setFields = { status, updatedAt: new Date().toISOString() };
  if (metadata.submitted_at) setFields.submitted_at = metadata.submitted_at;
  if (metadata.confirmation_evidence) setFields.confirmation_evidence = metadata.confirmation_evidence;

  if (isMongoConfigured()) {
    try {
      const col = await getJobsCollection();
      if (col) {
        const res = await col.findOneAndUpdate(
          { id },
          { $set: setFields },
          { returnDocument: 'after' }
        );
        if (res) {
          const { _id, ...rest } = res;
          updatedJob = rest;
        }
      }
    } catch (err) {
      console.warn('[DB] MongoDB update status failed:', err.message);
    }
  }

  // Also sync with local CSV if writeable
  try {
    const jobs = parseTrackerCSV();
    const job = jobs.find(j => j.id === id);
    if (job) {
      job.status = status;
      if (metadata.submitted_at) job.submitted_at = metadata.submitted_at;
      if (metadata.confirmation_evidence) job.confirmation_evidence = metadata.confirmation_evidence;
      saveTrackerCSV(jobs);
      if (!updatedJob) updatedJob = job;
    }
  } catch (e) {}

  return updatedJob;
}

// UPDATE job url/source
export async function updateJobUrl(id, source) {
  let updatedJob = null;

  if (isMongoConfigured()) {
    try {
      const col = await getJobsCollection();
      if (col) {
        const res = await col.findOneAndUpdate(
          { id },
          { $set: { source: source.trim(), updatedAt: new Date().toISOString() } },
          { returnDocument: 'after' }
        );
        if (res) {
          const { _id, ...rest } = res;
          updatedJob = rest;
        }
      }
    } catch (err) {
      console.warn('[DB] MongoDB update URL failed:', err.message);
    }
  }

  try {
    const jobs = parseTrackerCSV();
    const job = jobs.find(j => j.id === id);
    if (job) {
      job.source = source.trim();
      saveTrackerCSV(jobs);
      if (!updatedJob) updatedJob = job;
    }
  } catch (e) {}

  return updatedJob;
}

// ADD new job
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

  if (isMongoConfigured()) {
    try {
      const col = await getJobsCollection();
      if (col) {
        await col.updateOne({ id: newJob.id }, { $set: newJob }, { upsert: true });
      }
    } catch (err) {
      console.warn('[DB] MongoDB addJob failed:', err.message);
    }
  }

  try {
    const jobs = parseTrackerCSV();
    jobs.unshift(newJob);
    saveTrackerCSV(jobs);
  } catch (e) {}

  return newJob;
}

// BULK UPSERT jobs (Used by Autopilot and Scrapers)
export async function upsertJobs(jobsList) {
  if (!jobsList || jobsList.length === 0) return { inserted: 0, updated: 0 };

  let mongoCount = 0;
  if (isMongoConfigured()) {
    try {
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
        mongoCount = (res.upsertedCount || 0) + (res.modifiedCount || 0);
      }
    } catch (err) {
      console.warn('[DB] MongoDB bulk upsert failed:', err.message);
    }
  }

  // Also sync to CSV
  try {
    const existing = parseTrackerCSV();
    const existingMap = new Map(existing.map(j => [j.id, j]));
    jobsList.forEach(j => {
      existingMap.set(j.id, { ...existingMap.get(j.id), ...j });
    });
    saveTrackerCSV(Array.from(existingMap.values()));
  } catch (e) {}

  return { count: mongoCount || jobsList.length };
}

// GET Daily Analytics
export async function getDailyAnalytics() {
  const jobs = await getAllJobs();
  const dailyMap = {};
  jobs.forEach(j => {
    const d = j.date || 'Unknown';
    if (!dailyMap[d]) {
      dailyMap[d] = { date: d, count: 0, drafted: 0, applied: 0, highFit: 0 };
    }
    dailyMap[d].count++;
    if (j.status === 'drafted') dailyMap[d].drafted++;
    if (j.status === 'applied') dailyMap[d].applied++;
    if (parseInt(j.fit_rating || '0', 10) >= 90) dailyMap[d].highFit++;
  });
  const dailyScrapes = Object.values(dailyMap).sort((a, b) => b.date.localeCompare(a.date));
  return { total: jobs.length, dailyScrapes };
}

// MIGRATE CSV -> MONGODB
export async function migrateCsvToMongo() {
  if (!isMongoConfigured()) {
    throw new Error('MONGODB_URI environment variable is not defined.');
  }
  const col = await getJobsCollection();
  if (!col) throw new Error('Could not connect to MongoDB Atlas collection.');

  const csvJobs = parseTrackerCSV();
  if (csvJobs.length === 0) return { migrated: 0, total: 0 };

  console.log(`[DB Migration] Migrating ${csvJobs.length} jobs from CSV to MongoDB Atlas...`);

  const operations = csvJobs.map(j => ({
    updateOne: {
      filter: { id: j.id },
      update: { $set: { ...j, migratedAt: new Date().toISOString() } },
      upsert: true
    }
  }));

  const res = await col.bulkWrite(operations, { ordered: false });
  return {
    total: csvJobs.length,
    upserted: res.upsertedCount,
    matched: res.matchedCount,
    modified: res.modifiedCount
  };
}

// ==========================================
// FAST-TRACK SESSION PERSISTENCE
// ==========================================
export async function getFastTrackSession(sessionId = 'default') {
  if (isMongoConfigured()) {
    try {
      const col = await getCollection('fast_track_sessions');
      if (col) {
        const doc = await col.findOne({ sessionId });
        if (doc) {
          const { _id, ...rest } = doc;
          return rest;
        }
      }
    } catch (err) {
      console.warn('[DB] getFastTrackSession MongoDB failed:', err.message);
    }
  }
  const filePath = path.join(getLocalStateDir(), `fast_track_${sessionId}.json`);
  if (fs.existsSync(filePath)) {
    try {
      return JSON.parse(fs.readFileSync(filePath, 'utf8'));
    } catch {}
  }
  return { sessionId, index: 0, jobId: null, source: null, updatedAt: null };
}

export async function saveFastTrackSession(sessionData = {}) {
  const session = {
    sessionId: sessionData.sessionId || 'default',
    index: Number.isFinite(Number(sessionData.index)) ? Number(sessionData.index) : 0,
    jobId: sessionData.jobId || null,
    source: sessionData.source || null,
    updatedAt: new Date().toISOString()
  };

  if (isMongoConfigured()) {
    try {
      const col = await getCollection('fast_track_sessions');
      if (col) {
        await col.updateOne({ sessionId: session.sessionId }, { $set: session }, { upsert: true });
      }
    } catch (err) {
      console.warn('[DB] saveFastTrackSession MongoDB failed:', err.message);
    }
  }

  try {
    const filePath = path.join(getLocalStateDir(), `fast_track_${session.sessionId}.json`);
    fs.writeFileSync(filePath, JSON.stringify(session, null, 2), 'utf8');
  } catch (err) {
    console.warn('[DB] saveFastTrackSession local write failed:', err.message);
  }
  return session;
}

// ==========================================
// CANDIDATE PROFILE PERSISTENCE
// ==========================================
export async function getStoredProfile(profileId = 'default') {
  if (isMongoConfigured()) {
    try {
      const col = await getCollection('candidate_profiles');
      if (col) {
        const doc = await col.findOne({ profileId });
        if (doc) {
          const { _id, ...rest } = doc;
          return rest;
        }
      }
    } catch (err) {
      console.warn('[DB] getStoredProfile MongoDB failed:', err.message);
    }
  }
  const filePath = path.join(getLocalStateDir(), `profile_${profileId}.json`);
  if (fs.existsSync(filePath)) {
    try {
      return JSON.parse(fs.readFileSync(filePath, 'utf8'));
    } catch {}
  }
  return null;
}

export async function saveStoredProfile(profileData = {}, profileId = 'default') {
  const payload = {
    ...profileData,
    profileId,
    updatedAt: new Date().toISOString()
  };
  if (isMongoConfigured()) {
    try {
      const col = await getCollection('candidate_profiles');
      if (col) {
        await col.updateOne({ profileId }, { $set: payload }, { upsert: true });
      }
    } catch (err) {
      console.warn('[DB] saveStoredProfile MongoDB failed:', err.message);
    }
  }
  try {
    const filePath = path.join(getLocalStateDir(), `profile_${profileId}.json`);
    fs.writeFileSync(filePath, JSON.stringify(payload, null, 2), 'utf8');
  } catch (err) {
    console.warn('[DB] saveStoredProfile local write failed:', err.message);
  }
  return payload;
}

// ==========================================
// RESUME & VERSION METADATA PERSISTENCE
// ==========================================
export async function syncResumeRecordToDb(record) {
  if (!isMongoConfigured() || !record?.resumeId) return false;
  try {
    const col = await getCollection('resumes');
    if (col) {
      await col.updateOne({ resumeId: record.resumeId }, { $set: record }, { upsert: true });
      return true;
    }
  } catch (err) {
    console.warn('[DB] syncResumeRecordToDb failed:', err.message);
  }
  return false;
}

export async function listResumesFromDb() {
  if (!isMongoConfigured()) return null;
  try {
    const col = await getCollection('resumes');
    if (col) {
      const docs = await col.find({}).sort({ uploadedAt: -1 }).toArray();
      return docs.map(({ _id, ...rest }) => rest);
    }
  } catch (err) {
    console.warn('[DB] listResumesFromDb failed:', err.message);
  }
  return null;
}

export async function syncResumeVersionToDb(version) {
  if (!isMongoConfigured() || !version?.versionId) return false;
  try {
    const col = await getCollection('resume_versions');
    if (col) {
      await col.updateOne({ versionId: version.versionId }, { $set: version }, { upsert: true });
      return true;
    }
  } catch (err) {
    console.warn('[DB] syncResumeVersionToDb failed:', err.message);
  }
  return false;
}

export async function getResumeVersionFromDb(versionId) {
  if (!isMongoConfigured() || !versionId) return null;
  try {
    const col = await getCollection('resume_versions');
    if (col) {
      const doc = await col.findOne({ versionId });
      if (doc) {
        const { _id, ...rest } = doc;
        return rest;
      }
    }
  } catch (err) {
    console.warn('[DB] getResumeVersionFromDb failed:', err.message);
  }
  return null;
}
