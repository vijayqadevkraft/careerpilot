import crypto from 'node:crypto';
import path from 'node:path';
import {
  authenticateRequest,
  buildSessionCookie,
  clearSessionCookie,
  getOrCreateOpenWorkspace,
  hashPassword,
  signSessionToken,
  verifyPassword
} from '../tools/auth.js';
import {
  DatabaseUnavailableError,
  appendDiscoveryLog,
  createUser,
  deleteUserResume,
  findUserByEmail,
  findUserById,
  getDiscoveredJobById,
  getGeneratedDocumentById,
  getUserProfile,
  getUserResumeById,
  isMongoConfigured,
  listDiscoveryLogs,
  listDiscoveredJobs,
  listGeneratedDocuments,
  listJobSources,
  listSavedJobs,
  listUserApplications,
  listUserResumes,
  removeSavedJobForUser,
  saveGeneratedDocument,
  saveJobForUser,
  saveResumeDoc,
  saveUserProfile,
  updateUserApplicationById,
  upsertDiscoveredJobs,
  upsertJobSource,
  upsertUserApplication
} from '../tools/db.js';
import {
  extractResumeProfile,
  extractResumeText,
  validateFileSignature
} from '../tools/resume_manager.js';
import {
  getAllJobSourceStatuses,
  getCachedDiscoveredJob,
  searchJobsAcrossProviders
} from '../tools/job_discovery.js';
import { generateTailoredCoverLetter, generateTailoredCv } from '../tools/document_studio.js';
import { buildPdfBuffer } from '../tools/pdf_builder.js';

const MAX_UPLOAD_BYTES = 5 * 1024 * 1024;
const ALLOWED_EXTS = new Set(['.pdf', '.docx', '.txt', '.md']);
const ALLOWED_STATUSES = new Set([
  'Not Applied',
  'Applied',
  'Assessment',
  'Interview',
  'Offer',
  'Rejected',
  'Withdrawn'
]);

function sendJson(res, status, data, extraHeaders = {}) {
  res.writeHead(status, { 'Content-Type': 'application/json', ...extraHeaders });
  res.end(JSON.stringify(data));
}

function defaultPreferences() {
  return {
    jobTitles: ['QA Engineer', 'Senior QA Engineer', 'Automation Test Engineer', 'SDET'],
    locations: ['Remote / Work From Home', 'India', 'Mohali', 'Chandigarh', 'Bangalore'],
    experienceMin: 2,
    experienceMax: 8,
    workModes: ['Remote', 'Hybrid'],
    employmentTypes: ['Full-time'],
    salaryExpectation: '',
    industries: []
  };
}

function defaultProfile(user) {
  return {
    userId: user.userId,
    fullName: user.name || '',
    email: user.email || '',
    phone: '',
    headline: '',
    experienceYears: '',
    currentRole: '',
    skills: [],
    education: [],
    employmentHistory: [],
    linkedin: '',
    github: '',
    portfolio: '',
    preferences: defaultPreferences(),
    onboarding: {
      step: 1,
      completed: false,
      skipped: false
    },
    settings: {
      theme: 'light',
      emailNotifications: true,
      weeklyDigest: true
    }
  };
}

function computeProfileCompletion(profile, resumes) {
  const checks = [
    Boolean(profile?.fullName),
    Boolean(profile?.headline || profile?.currentRole),
    Array.isArray(profile?.skills) && profile.skills.length > 0,
    Array.isArray(resumes) && resumes.length > 0,
    Array.isArray(profile?.preferences?.jobTitles) && profile.preferences.jobTitles.length > 0
  ];
  const done = checks.filter(Boolean).length;
  return {
    percent: Math.round((done / checks.length) * 100),
    completedSteps: done,
    totalSteps: checks.length,
    hasResume: Array.isArray(resumes) && resumes.length > 0,
    hasProfile: Boolean(profile?.fullName && (profile?.headline || profile?.currentRole)),
    hasPreferences: Array.isArray(profile?.preferences?.jobTitles) && profile.preferences.jobTitles.length > 0
  };
}

function computeJobRelevance(job, profile) {
  const prefs = profile?.preferences || {};
  const userSkills = new Set((profile?.skills || []).map(s => String(s).toLowerCase()));
  const text = `${job.title || ''} ${job.description || ''} ${job.location || ''} ${job.workMode || ''}`.toLowerCase();

  let score = 0;
  const matchedSkills = [];
  for (const s of userSkills) {
    if (s.length > 1 && text.includes(s)) {
      matchedSkills.push(s);
      score += 12;
    }
  }
  const titleMatch = (prefs.jobTitles || []).some(t => text.includes(String(t).toLowerCase()));
  if (titleMatch) score += 30;
  const locMatch = (prefs.locations || []).some(l => {
    const clean = String(l).toLowerCase().replace(/\s*\/.*$/, '');
    return clean && text.includes(clean);
  });
  if (locMatch) score += 15;
  return {
    matchScore: Math.min(99, score),
    matchedSkills: matchedSkills.slice(0, 6)
  };
}

async function seedDemoWorkspace(user) {
  const existingProfile = await getUserProfile(user.userId);
  if (!existingProfile) {
    await saveUserProfile(user.userId, {
      ...defaultProfile(user),
      fullName: 'Demo Candidate',
      headline: 'Senior QA Automation Engineer & SDET',
      experienceYears: 5,
      currentRole: 'Senior QA Engineer',
      skills: ['Playwright', 'TypeScript', 'Selenium', 'REST API', 'Postman', 'CI/CD', 'Docker', 'GitHub Actions'],
      employmentHistory: [
        {
          role: 'Senior QA Automation Engineer',
          company: 'CloudScale Technologies',
          duration: '2022 - Present',
          highlights: 'Built Playwright + TypeScript E2E regression suite covering 180+ critical flows.\nIntegrated automated quality gates into GitHub Actions CI/CD pipelines.'
        },
        {
          role: 'QA Engineer',
          company: 'FinEdge Solutions',
          duration: '2020 - 2022',
          highlights: 'Automated REST API test suites with Postman and Java Selenium.\nReduced production regression defects through structured STLC and UAT.'
        }
      ],
      education: [{ degree: 'B.Tech in Computer Science', institution: 'Punjab Technical University', year: '2020' }],
      onboarding: { step: 5, completed: true, skipped: false }
    });
  }

  const resumes = await listUserResumes(user.userId);
  if (resumes.length === 0) {
    const demoText = [
      'Demo Candidate',
      'Senior QA Automation Engineer & SDET | 5+ Years Experience',
      'Skills: Playwright, TypeScript, Selenium, REST API, Postman, CI/CD, Docker, GitHub Actions, JIRA',
      'Experience: Built Playwright E2E frameworks, API automation suites, and CI/CD quality gates.'
    ].join('\n');
    await saveResumeDoc({
      resumeId: `res_demo_${user.userId.slice(-6)}`,
      userId: user.userId,
      label: 'QA Automation Master CV',
      fileName: 'Demo_QA_Master_Resume.txt',
      mimeType: 'text/plain',
      sizeBytes: Buffer.byteLength(demoText, 'utf8'),
      isMaster: true,
      extractedText: demoText,
      skills: ['Playwright', 'TypeScript', 'Selenium', 'REST API', 'Postman', 'CI/CD', 'Docker', 'GitHub Actions'],
      uploadedAt: new Date().toISOString()
    });
  }
}

async function runJobDiscoveryAndPersist(filters = {}) {
  const result = await searchJobsAcrossProviders(filters);
  if (result.jobs.length > 0) {
    await upsertDiscoveredJobs(result.jobs);
  }
  const now = new Date().toISOString();
  for (const summary of result.scanSummary || []) {
    await upsertJobSource({
      sourceId: summary.provider,
      name: summary.provider,
      status: summary.ok ? 'connected' : 'error',
      lastScanAt: now,
      lastSuccessAt: summary.ok ? now : undefined,
      lastError: summary.error || null,
      lastFetchedCount: summary.fetchedCount
    });
  }
  await appendDiscoveryLog({
    trigger: filters._trigger || 'manual',
    query: filters.q || filters.category || 'default',
    totalFetched: result.jobs.length,
    sources: result.scanSummary || []
  });
  return result;
}

export async function handleV2Routes(req, res, parsedUrl, parseJsonBody) {
  const pathname = parsedUrl.pathname;

  try {
    // ------------------------------------------
    // AUTHENTICATION ROUTES
    // ------------------------------------------
    if (req.method === 'POST' && pathname === '/api/auth/register') {
      const body = await parseJsonBody(req);
      const name = String(body.name || '').trim();
      const email = String(body.email || '').trim().toLowerCase();
      const password = String(body.password || '');

      if (!name || !email || !email.includes('@')) {
        return sendJson(res, 400, { success: false, error: 'Valid name and email are required.' });
      }
      if (password.length < 6) {
        return sendJson(res, 400, { success: false, error: 'Password must be at least 6 characters.' });
      }
      const existing = await findUserByEmail(email);
      if (existing) {
        return sendJson(res, 409, { success: false, error: 'An account with this email already exists.' });
      }

      const userId = `usr_${crypto.randomBytes(8).toString('hex')}`;
      const user = await createUser({
        userId,
        name,
        email,
        passwordHash: hashPassword(password),
        isDemo: false
      });
      await saveUserProfile(userId, defaultProfile(user));

      const token = signSessionToken(user);
      return sendJson(
        res,
        201,
        {
          success: true,
          token,
          user: { userId: user.userId, name: user.name, email: user.email, isDemo: false }
        },
        { 'Set-Cookie': buildSessionCookie(token) }
      );
    }

    if (req.method === 'POST' && pathname === '/api/auth/login') {
      const body = await parseJsonBody(req);
      const email = String(body.email || '').trim().toLowerCase();
      const password = String(body.password || '');
      if (!email || !password) {
        return sendJson(res, 400, { success: false, error: 'Email and password are required.' });
      }
      const user = await findUserByEmail(email);
      if (!user || !verifyPassword(password, user.passwordHash)) {
        return sendJson(res, 401, { success: false, error: 'Invalid email or password.' });
      }
      const token = signSessionToken(user);
      return sendJson(
        res,
        200,
        {
          success: true,
          token,
          user: { userId: user.userId, name: user.name, email: user.email, isDemo: Boolean(user.isDemo) }
        },
        { 'Set-Cookie': buildSessionCookie(token) }
      );
    }

    if (req.method === 'POST' && pathname === '/api/auth/demo') {
      const demoEmail = 'demo@careerpilot.app';
      let user = await findUserByEmail(demoEmail);
      if (!user) {
        user = await createUser({
          userId: 'usr_demo_careerpilot',
          name: 'Demo Candidate',
          email: demoEmail,
          passwordHash: hashPassword(crypto.randomBytes(16).toString('hex')),
          isDemo: true
        });
      }
      await seedDemoWorkspace(user);
      const token = signSessionToken(user);
      return sendJson(
        res,
        200,
        {
          success: true,
          token,
          user: { userId: user.userId, name: user.name, email: user.email, isDemo: true }
        },
        { 'Set-Cookie': buildSessionCookie(token) }
      );
    }

    if (req.method === 'POST' && pathname === '/api/auth/logout') {
      return sendJson(res, 200, { success: true }, { 'Set-Cookie': clearSessionCookie() });
    }

    if (req.method === 'GET' && pathname === '/api/auth/me') {
      const { user, setCookie } = getOrCreateOpenWorkspace(req);
      const dbUser = await findUserById(user.userId);
      const profile = await getUserProfile(user.userId);
      return sendJson(
        res,
        200,
        {
          success: true,
          authenticated: true,
          user: {
            userId: user.userId,
            name: dbUser?.name || profile?.fullName || user.name || 'Guest',
            email: dbUser?.email || profile?.email || user.email || '',
            isDemo: Boolean(dbUser?.isDemo || user.isDemo)
          },
          onboarding: profile?.onboarding || { step: 1, completed: false, skipped: false }
        },
        setCookie ? { 'Set-Cookie': setCookie } : {}
      );
    }

    // ------------------------------------------
    // VERCEL CRON JOB DISCOVERY
    // ------------------------------------------
    if (req.method === 'GET' && pathname === '/api/cron/discover') {
      const cronSecret = (process.env.CRON_SECRET || '').trim();
      const authHeader = req.headers.authorization || '';
      const session = authenticateRequest(req);
      if (cronSecret) {
        if (authHeader !== `Bearer ${cronSecret}` && !session) {
          return sendJson(res, 401, { success: false, error: 'Unauthorized cron trigger' });
        }
      } else if (!session && process.env.VERCEL === '1') {
        return sendJson(res, 401, { success: false, error: 'CRON_SECRET is required in production.' });
      }
      const result = await runJobDiscoveryAndPersist({ q: 'QA Engineer OR DevOps Engineer', limit: '25', _trigger: 'cron' });
      return sendJson(res, 200, { success: true, discoveredCount: result.jobs.length, scanSummary: result.scanSummary });
    }

    // ------------------------------------------
    // OPEN WORKSPACE /api/v2/* ROUTES (NO SIGN-UP REQUIRED)
    // ------------------------------------------
    if (!pathname.startsWith('/api/v2/')) {
      return false; // Not a v2 route
    }

    const { user, setCookie } = getOrCreateOpenWorkspace(req);
    if (setCookie) {
      res.setHeader('Set-Cookie', setCookie);
    }
    const userId = user.userId;

    // 1. PROFILE & PREFERENCES & ONBOARDING
    if (req.method === 'GET' && pathname === '/api/v2/profile') {
      let profile = await getUserProfile(userId);
      if (!profile) {
        profile = await saveUserProfile(userId, defaultProfile(user));
      }
      const resumes = await listUserResumes(userId);
      return sendJson(res, 200, {
        success: true,
        profile,
        completion: computeProfileCompletion(profile, resumes)
      });
    }

    if (req.method === 'POST' && pathname === '/api/v2/profile') {
      const body = await parseJsonBody(req);
      const current = (await getUserProfile(userId)) || defaultProfile(user);
      const updated = {
        ...current,
        ...body,
        userId,
        preferences: body.preferences ? { ...(current.preferences || defaultPreferences()), ...body.preferences } : current.preferences,
        onboarding: body.onboarding ? { ...(current.onboarding || {}), ...body.onboarding } : current.onboarding,
        settings: body.settings ? { ...(current.settings || {}), ...body.settings } : current.settings
      };
      const saved = await saveUserProfile(userId, updated);
      const resumes = await listUserResumes(userId);
      return sendJson(res, 200, {
        success: true,
        profile: saved,
        completion: computeProfileCompletion(saved, resumes)
      });
    }

    // 2. DASHBOARD SUMMARY
    if (req.method === 'GET' && pathname === '/api/v2/dashboard') {
      const [profile, resumes, savedJobs, applications, jobs, sources, logs] = await Promise.all([
        getUserProfile(userId),
        listUserResumes(userId),
        listSavedJobs(userId),
        listUserApplications(userId),
        listDiscoveredJobs(),
        listJobSources(),
        listDiscoveryLogs(5)
      ]);

      const activeProfile = profile || defaultProfile(user);
      const savedSet = new Set(savedJobs.map(s => s.jobId));
      const appliedSet = new Set(applications.filter(a => a.status && a.status !== 'Not Applied').map(a => a.jobId));
      const today = new Date().toISOString().slice(0, 10);
      const newJobsCount = jobs.filter(j => (j.postedDate || '').slice(0, 10) === today).length;

      const recommended = jobs
        .filter(j => !j.isExpired)
        .map(j => ({
          ...j,
          ...computeJobRelevance(j, activeProfile),
          isSaved: savedSet.has(j.id),
          isApplied: appliedSet.has(j.id)
        }))
        .sort((a, b) => b.matchScore - a.matchScore || String(b.postedDate || '').localeCompare(String(a.postedDate || '')))
        .slice(0, 8);

      const sourceMap = new Map(sources.map(s => [s.sourceId, s]));
      const mergedSources = getAllJobSourceStatuses().map(s => ({
        ...s,
        ...(sourceMap.get(s.sourceId) || {}),
        status: s.status === 'restricted' ? 'restricted' : (sourceMap.get(s.sourceId)?.status || s.status)
      }));

      return sendJson(res, 200, {
        success: true,
        stats: {
          totalJobsFound: jobs.length,
          newJobs: newJobsCount,
          savedJobs: savedJobs.length,
          appliedJobs: appliedSet.size
        },
        recommendedJobs: recommended,
        completion: computeProfileCompletion(activeProfile, resumes),
        sources: mergedSources,
        recentActivity: logs
      });
    }

    // 3. RESUMES (MASTER & VERSIONS)
    if (req.method === 'GET' && pathname === '/api/v2/resumes') {
      const resumes = await listUserResumes(userId);
      return sendJson(res, 200, { success: true, resumes });
    }

    if (req.method === 'POST' && pathname === '/api/v2/resumes/upload') {
      const body = await parseJsonBody(req);
      const fileName = path.basename(String(body.fileName || body.filename || '')).replace(/[^a-zA-Z0-9._-]/g, '_');
      const ext = path.extname(fileName).toLowerCase();
      if (!fileName || !ALLOWED_EXTS.has(ext)) {
        return sendJson(res, 400, { success: false, error: 'Unsupported file type. Allowed: PDF, DOCX, TXT, MD.' });
      }
      let buffer;
      if (body.contentBase64) {
        const stripped = String(body.contentBase64).replace(/^data:[^;]+;base64,/, '');
        buffer = Buffer.from(stripped, 'base64');
      } else if (body.textContent) {
        buffer = Buffer.from(String(body.textContent), 'utf8');
      } else {
        return sendJson(res, 400, { success: false, error: 'Resume file content is required.' });
      }
      if (buffer.length === 0 || buffer.length > MAX_UPLOAD_BYTES) {
        return sendJson(res, 400, { success: false, error: 'File must be between 1 byte and 5 MB.' });
      }
      if (!validateFileSignature(ext, buffer)) {
        return sendJson(res, 400, { success: false, error: `File signature does not match ${ext} format.` });
      }

      const extractedText = extractResumeText(ext, buffer, body.textContent || '');
      const parsed = extractResumeProfile(extractedText);
      const existingResumes = await listUserResumes(userId);

      const record = {
        resumeId: `res_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`,
        userId,
        label: String(body.label || fileName.replace(/\.[^.]+$/, '')).slice(0, 80),
        fileName,
        mimeType: body.mimeType || 'application/octet-stream',
        sizeBytes: buffer.length,
        isMaster: body.isMaster !== undefined ? Boolean(body.isMaster) : existingResumes.length === 0,
        extractedText: extractedText.slice(0, 60000),
        skills: Array.isArray(body.skills) && body.skills.length ? body.skills : parsed.skills,
        detectedTrack: parsed.detectedTrack,
        experienceYears: parsed.experienceYears,
        uploadedAt: new Date().toISOString()
      };
      await saveResumeDoc(record);
      return sendJson(res, 201, { success: true, resume: record });
    }

    const resumeIdMatch = pathname.match(/^\/api\/v2\/resumes\/([^/]+)$/);
    if (resumeIdMatch) {
      const resumeId = decodeURIComponent(resumeIdMatch[1]);
      if (req.method === 'PATCH') {
        const existing = await getUserResumeById(userId, resumeId);
        if (!existing) return sendJson(res, 404, { success: false, error: 'Resume not found.' });
        const body = await parseJsonBody(req);
        const nextExtractedText = body.extractedText !== undefined
          ? String(body.extractedText).slice(0, 60000)
          : existing.extractedText;
        const parsedFromText = body.extractedText !== undefined ? extractResumeProfile(nextExtractedText) : null;
        const hasExplicitSkills = Array.isArray(body.skills) && body.skills.length > 0;
        const updated = {
          ...existing,
          label: body.label !== undefined ? String(body.label).slice(0, 80) : existing.label,
          extractedText: nextExtractedText,
          skills: hasExplicitSkills
            ? body.skills
            : (parsedFromText && parsedFromText.skills.length > 0 ? parsedFromText.skills : (Array.isArray(body.skills) ? body.skills : existing.skills)),
          detectedTrack: parsedFromText ? parsedFromText.detectedTrack : existing.detectedTrack,
          experienceYears: parsedFromText && parsedFromText.experienceYears !== null ? parsedFromText.experienceYears : existing.experienceYears,
          isMaster: body.isMaster !== undefined ? Boolean(body.isMaster) : existing.isMaster,
          updatedAt: new Date().toISOString()
        };
        await saveResumeDoc(updated);
        return sendJson(res, 200, { success: true, resume: updated });
      }
      if (req.method === 'DELETE') {
        const deleted = await deleteUserResume(userId, resumeId);
        if (!deleted) return sendJson(res, 404, { success: false, error: 'Resume not found.' });
        return sendJson(res, 200, { success: true });
      }
    }

    // 4. FIND JOBS & JOB DETAILS
    if (req.method === 'GET' && pathname === '/api/v2/jobs/search') {
      const q = (parsedUrl.searchParams.get('q') || '').trim();
      const location = (parsedUrl.searchParams.get('location') || '').trim();
      const workMode = (parsedUrl.searchParams.get('workMode') || '').trim().toLowerCase();
      const employmentType = (parsedUrl.searchParams.get('employmentType') || '').trim().toLowerCase();
      const experience = (parsedUrl.searchParams.get('experience') || '').trim().toLowerCase();
      const provider = (parsedUrl.searchParams.get('provider') || 'all').trim().toLowerCase();
      const days = parseInt(parsedUrl.searchParams.get('days') || '0', 10);
      const sort = (parsedUrl.searchParams.get('sort') || 'recent').trim().toLowerCase();
      const refresh = parsedUrl.searchParams.get('refresh') === '1';
      const page = Math.max(1, parseInt(parsedUrl.searchParams.get('page') || '1', 10));
      const limit = Math.min(50, Math.max(5, parseInt(parsedUrl.searchParams.get('limit') || '20', 10)));

      if (refresh) {
        await runJobDiscoveryAndPersist({
          q: q || 'QA Engineer OR DevOps',
          location,
          workMode: workMode === 'all' ? '' : workMode,
          provider,
          days: days || '',
          limit: '30',
          _trigger: 'search_refresh'
        });
      }

      const [allJobs, profile, savedJobs, applications] = await Promise.all([
        listDiscoveredJobs(),
        getUserProfile(userId),
        listSavedJobs(userId),
        listUserApplications(userId)
      ]);

      // If DB has 0 jobs yet and user didn't explicitly disable refresh, do an initial live fetch
      let workingJobs = allJobs;
      if (workingJobs.length === 0 && !refresh) {
        try {
          const live = await runJobDiscoveryAndPersist({ q: q || 'QA Engineer', limit: '25', _trigger: 'initial_seed' });
          workingJobs = live.jobs;
        } catch {}
      }

      const activeProfile = profile || defaultProfile(user);
      const savedSet = new Set(savedJobs.map(s => s.jobId));
      const appMap = new Map(applications.map(a => [a.jobId, a]));

      let filtered = workingJobs.filter(j => {
        if (q) {
          const hay = `${j.title || ''} ${j.company || ''} ${j.description || ''} ${j.location || ''}`.toLowerCase();
          const tokens = q.toLowerCase().split(/\s+/).filter(Boolean);
          if (!tokens.every(t => hay.includes(t))) return false;
        }
        if (location && !String(j.location || '').toLowerCase().includes(location.toLowerCase())) return false;
        if (workMode && workMode !== 'all' && String(j.workMode || '').toLowerCase() !== workMode) return false;
        if (employmentType && employmentType !== 'all' && !String(j.employmentType || '').toLowerCase().includes(employmentType)) return false;
        if (experience && !String(j.experienceRequired || j.title || '').toLowerCase().includes(experience)) return false;
        if (provider && provider !== 'all' && String(j.provider || '').toLowerCase() !== provider) return false;
        if (days > 0 && j.postedDate) {
          const ageDays = (Date.now() - Date.parse(j.postedDate)) / (1000 * 60 * 60 * 24);
          if (!Number.isNaN(ageDays) && ageDays > days) return false;
        }
        return true;
      });

      filtered = filtered.map(j => {
        const rel = computeJobRelevance(j, activeProfile);
        const app = appMap.get(j.id);
        return {
          ...j,
          ...rel,
          isSaved: savedSet.has(j.id),
          applicationStatus: app?.status || 'Not Applied',
          applicationId: app?.applicationId || null
        };
      });

      if (sort === 'relevant') {
        filtered.sort((a, b) => b.matchScore - a.matchScore);
      } else if (sort === 'company') {
        filtered.sort((a, b) => String(a.company || '').localeCompare(String(b.company || '')));
      } else {
        filtered.sort((a, b) => String(b.postedDate || '').localeCompare(String(a.postedDate || '')));
      }

      const total = filtered.length;
      const start = (page - 1) * limit;
      const items = filtered.slice(start, start + limit);

      return sendJson(res, 200, {
        success: true,
        jobs: items,
        pagination: { page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)) }
      });
    }

    if (req.method === 'POST' && pathname === '/api/v2/jobs/manual') {
      const body = await parseJsonBody(req);
      const title = String(body.title || '').trim();
      const company = String(body.company || '').trim();
      const applyUrl = String(body.applyUrl || '').trim();
      if (!title || !company || !applyUrl) {
        return sendJson(res, 400, { success: false, error: 'Title, company, and application URL are required.' });
      }
      try {
        const u = new URL(applyUrl);
        if (!['http:', 'https:'].includes(u.protocol)) throw new Error('Invalid protocol');
      } catch {
        return sendJson(res, 400, { success: false, error: 'Valid http/https application URL is required.' });
      }
      const job = {
        id: `manual_${crypto.randomBytes(6).toString('hex')}`,
        provider: 'manual',
        sourceName: 'Manual Import',
        title,
        company,
        location: String(body.location || 'Remote').trim(),
        workMode: String(body.workMode || 'remote').toLowerCase(),
        employmentType: String(body.employmentType || 'Full-time'),
        salary: String(body.salary || ''),
        postedDate: new Date().toISOString().slice(0, 10),
        isExpired: false,
        description: String(body.description || '').trim(),
        applyUrl
      };
      await upsertDiscoveredJobs([job]);
      return sendJson(res, 201, { success: true, job });
    }

    const jobDetailMatch = pathname.match(/^\/api\/v2\/jobs\/([^/]+)$/);
    if (req.method === 'GET' && jobDetailMatch) {
      const jobId = decodeURIComponent(jobDetailMatch[1]);
      const job = (await getDiscoveredJobById(jobId)) || getCachedDiscoveredJob(jobId);
      if (!job) return sendJson(res, 404, { success: false, error: 'Job not found.' });
      const [saved, apps, docs] = await Promise.all([
        listSavedJobs(userId),
        listUserApplications(userId),
        listGeneratedDocuments(userId, jobId)
      ]);
      return sendJson(res, 200, {
        success: true,
        job: {
          ...job,
          isSaved: saved.some(s => s.jobId === jobId),
          application: apps.find(a => a.jobId === jobId) || null
        },
        documents: docs
      });
    }

    // 5. SAVED JOBS
    if (req.method === 'GET' && pathname === '/api/v2/saved-jobs') {
      const items = await listSavedJobs(userId);
      return sendJson(res, 200, { success: true, savedJobs: items });
    }

    if (req.method === 'POST' && pathname === '/api/v2/saved-jobs') {
      const body = await parseJsonBody(req);
      const job = body.job || (body.jobId ? ((await getDiscoveredJobById(body.jobId)) || getCachedDiscoveredJob(body.jobId)) : null);
      if (!job || !job.id) {
        return sendJson(res, 400, { success: false, error: 'Valid job or jobId is required.' });
      }
      const saved = await saveJobForUser(userId, job);
      return sendJson(res, 200, { success: true, saved });
    }

    const savedDeleteMatch = pathname.match(/^\/api\/v2\/saved-jobs\/([^/]+)$/);
    if (req.method === 'DELETE' && savedDeleteMatch) {
      const jobId = decodeURIComponent(savedDeleteMatch[1]);
      await removeSavedJobForUser(userId, jobId);
      return sendJson(res, 200, { success: true });
    }

    // 6. CV & COVER LETTER STUDIO + PDF EXPORT
    if (req.method === 'GET' && pathname === '/api/v2/documents') {
      const jobId = parsedUrl.searchParams.get('jobId') || null;
      const docs = await listGeneratedDocuments(userId, jobId);
      return sendJson(res, 200, { success: true, documents: docs });
    }

    if (req.method === 'POST' && pathname === '/api/v2/documents/generate') {
      const body = await parseJsonBody(req);
      const jobId = String(body.jobId || '');
      const type = String(body.type || 'cv');
      const job = body.job || (await getDiscoveredJobById(jobId)) || getCachedDiscoveredJob(jobId);
      if (!job) {
        return sendJson(res, 404, { success: false, error: 'Selected job not found.' });
      }
      const resumes = await listUserResumes(userId);
      const masterResume = body.resumeId
        ? await getUserResumeById(userId, body.resumeId)
        : (resumes.find(r => r.isMaster) || resumes[0] || null);
      if (!masterResume) {
        return sendJson(res, 400, { success: false, error: 'Please upload a master resume in My Resume before generating documents.' });
      }
      const profile = (await getUserProfile(userId)) || defaultProfile(user);

      const generated = [];
      if (type === 'cv' || type === 'both') {
        const cv = await generateTailoredCv({ profile, masterResume, job });
        const doc = await saveGeneratedDocument({
          docId: `doc_cv_${crypto.randomBytes(6).toString('hex')}`,
          userId,
          jobId: job.id,
          jobTitle: job.title || job.role,
          company: job.company,
          masterResumeId: masterResume.resumeId,
          type: 'cv',
          ...cv
        });
        generated.push(doc);
      }
      if (type === 'cover_letter' || type === 'both') {
        const cl = await generateTailoredCoverLetter({ profile, masterResume, job });
        const doc = await saveGeneratedDocument({
          docId: `doc_cl_${crypto.randomBytes(6).toString('hex')}`,
          userId,
          jobId: job.id,
          jobTitle: job.title || job.role,
          company: job.company,
          masterResumeId: masterResume.resumeId,
          type: 'cover_letter',
          ...cl
        });
        generated.push(doc);
      }
      return sendJson(res, 200, { success: true, documents: generated });
    }

    const docPdfMatch = pathname.match(/^\/api\/v2\/documents\/([^/]+)\/pdf$/);
    if (req.method === 'GET' && docPdfMatch) {
      const docId = decodeURIComponent(docPdfMatch[1]);
      const doc = await getGeneratedDocumentById(userId, docId);
      if (!doc) return sendJson(res, 404, { success: false, error: 'Document not found.' });
      const pdfBuf = buildPdfBuffer({
        title: doc.title || doc.jobTitle || 'CareerPilot Document',
        subtitle: doc.subtitle || `${doc.company || ''} - ${doc.jobTitle || ''}`.trim(),
        body: doc.content || ''
      });
      const safeName = `${doc.type}_${doc.company || 'document'}`.toLowerCase().replace(/[^a-z0-9]+/g, '_') + '.pdf';
      res.writeHead(200, {
        'Content-Type': 'application/pdf',
        'Content-Disposition': `attachment; filename="${safeName}"`,
        'Content-Length': pdfBuf.length
      });
      return res.end(pdfBuf);
    }

    const docEditMatch = pathname.match(/^\/api\/v2\/documents\/([^/]+)$/);
    if (req.method === 'PUT' && docEditMatch) {
      const docId = decodeURIComponent(docEditMatch[1]);
      const existing = await getGeneratedDocumentById(userId, docId);
      if (!existing) return sendJson(res, 404, { success: false, error: 'Document not found.' });
      const body = await parseJsonBody(req);
      const updated = await saveGeneratedDocument({
        ...existing,
        title: body.title !== undefined ? String(body.title) : existing.title,
        subtitle: body.subtitle !== undefined ? String(body.subtitle) : existing.subtitle,
        content: body.content !== undefined ? String(body.content) : existing.content
      });
      return sendJson(res, 200, { success: true, document: updated });
    }

    // 7. APPLICATIONS (APPLIED JOBS WORKFLOW)
    if (req.method === 'GET' && pathname === '/api/v2/applications') {
      const statusFilter = (parsedUrl.searchParams.get('status') || '').trim();
      let apps = await listUserApplications(userId);
      if (statusFilter && statusFilter !== 'all') {
        apps = apps.filter(a => a.status === statusFilter);
      }
      return sendJson(res, 200, { success: true, applications: apps });
    }

    if (req.method === 'POST' && pathname === '/api/v2/applications') {
      const body = await parseJsonBody(req);
      const jobId = String(body.jobId || '');
      const job = body.job || (await getDiscoveredJobById(jobId)) || getCachedDiscoveredJob(jobId);
      const status = ALLOWED_STATUSES.has(body.status) ? body.status : 'Applied';
      if (!jobId || (!job && !body.jobTitle)) {
        return sendJson(res, 400, { success: false, error: 'jobId and job details are required.' });
      }
      const record = await upsertUserApplication(userId, {
        jobId,
        jobTitle: body.jobTitle || job?.title || job?.role || 'Untitled Role',
        company: body.company || job?.company || 'Unknown',
        applicationUrl: body.applicationUrl || job?.applyUrl || '',
        appliedAt: body.appliedAt || new Date().toISOString(),
        cvDocId: body.cvDocId || '',
        coverLetterDocId: body.coverLetterDocId || '',
        status,
        notes: String(body.notes || '').slice(0, 1000)
      });
      return sendJson(res, 200, { success: true, application: record });
    }

    const appPatchMatch = pathname.match(/^\/api\/v2\/applications\/([^/]+)$/);
    if (req.method === 'PATCH' && appPatchMatch) {
      const applicationId = decodeURIComponent(appPatchMatch[1]);
      const body = await parseJsonBody(req);
      const patch = {};
      if (body.status !== undefined) {
        if (!ALLOWED_STATUSES.has(body.status)) {
          return sendJson(res, 400, { success: false, error: 'Invalid application status.' });
        }
        patch.status = body.status;
      }
      if (body.notes !== undefined) patch.notes = String(body.notes).slice(0, 1000);
      const updated = await updateUserApplicationById(userId, applicationId, patch);
      if (!updated) return sendJson(res, 404, { success: false, error: 'Application not found.' });
      return sendJson(res, 200, { success: true, application: updated });
    }

    // 8. JOB SOURCES & MANUAL REFRESH
    if (req.method === 'GET' && pathname === '/api/v2/sources') {
      const [dbSources, logs] = await Promise.all([listJobSources(), listDiscoveryLogs(15)]);
      const dbMap = new Map(dbSources.map(s => [s.sourceId, s]));
      const sources = getAllJobSourceStatuses().map(s => ({
        ...s,
        ...(dbMap.get(s.sourceId) || {}),
        status: s.status === 'restricted' ? 'restricted' : (dbMap.get(s.sourceId)?.status || s.status),
        limitationNote: s.limitationNote
      }));
      return sendJson(res, 200, { success: true, sources, logs, database: isMongoConfigured() ? 'mongodb' : 'local-dev' });
    }

    if (req.method === 'POST' && pathname === '/api/v2/sources/refresh') {
      const body = await parseJsonBody(req);
      const result = await runJobDiscoveryAndPersist({
        q: body.q || 'QA Engineer OR Automation OR DevOps',
        provider: body.provider || 'all',
        limit: '30',
        _trigger: 'manual'
      });
      return sendJson(res, 200, {
        success: true,
        fetchedCount: result.jobs.length,
        scanSummary: result.scanSummary
      });
    }

    return sendJson(res, 404, { success: false, error: 'API endpoint not found.' });
  } catch (err) {
    if (err instanceof DatabaseUnavailableError || err.statusCode === 503) {
      return sendJson(res, 503, { success: false, error: err.message });
    }
    return sendJson(res, 500, { success: false, error: err.message || 'Internal server error' });
  }
}
