/**
 * Multi-Provider Job Discovery Service for CareerPilot
 * Permitted integrations: FreeHire, Remotive, Arbeitnow, Adzuna (optional), Greenhouse public boards.
 * Restricted platforms (LinkedIn, Indeed, Wellfound, Cutshort, Instahyre, Hireest) are reported honestly.
 */

export const JOB_CATEGORIES = [
  { id: 'qa', label: 'QA / SDET', keywords: ['qa', 'sdet', 'playwright', 'selenium', 'cypress', 'testing', 'postman'], freehireCategory: 'qa' },
  { id: 'devops', label: 'DevOps Engineer', keywords: ['devops', 'sre', 'docker', 'kubernetes', 'terraform', 'ci/cd', 'jenkins'], freehireCategory: 'devops' },
  { id: 'cloud', label: 'Cloud Engineer', keywords: ['aws', 'azure', 'gcp', 'cloud', 'infrastructure', 'linux'], freehireCategory: 'devops' },
  { id: 'backend', label: 'Backend Developer', keywords: ['backend', 'node', 'python', 'java', 'go', 'api', 'sql'], freehireCategory: 'backend' },
  { id: 'frontend', label: 'Frontend Developer', keywords: ['frontend', 'react', 'typescript', 'javascript', 'css', 'next'], freehireCategory: 'frontend' },
  { id: 'fullstack', label: 'Software / Fullstack', keywords: ['fullstack', 'software engineer', 'web developer'], freehireCategory: 'fullstack' },
  { id: 'data', label: 'Data Engineer', keywords: ['data engineer', 'etl', 'spark', 'airflow', 'sql', 'python'], freehireCategory: 'data' }
];

export const RESTRICTED_SOURCES = [
  {
    sourceId: 'linkedin',
    name: 'LinkedIn',
    type: 'restricted',
    status: 'restricted',
    enabled: false,
    requiresAuth: true,
    limitationNote: 'LinkedIn Jobs API is restricted to approved Talent Solutions partners and prohibits automated scraping. Paste a job URL manually or use public ATS feeds.'
  },
  {
    sourceId: 'indeed',
    name: 'Indeed',
    type: 'restricted',
    status: 'restricted',
    enabled: false,
    requiresAuth: true,
    limitationNote: 'Indeed Publisher API requires partner approval and enforces anti-bot protection. Use manual job import or permitted feeds.'
  },
  {
    sourceId: 'wellfound',
    name: 'Wellfound',
    type: 'restricted',
    status: 'restricted',
    enabled: false,
    requiresAuth: true,
    limitationNote: 'Wellfound does not provide a public unauthenticated job search API. Import specific roles manually.'
  },
  {
    sourceId: 'cutshort',
    name: 'Cutshort',
    type: 'restricted',
    status: 'restricted',
    enabled: false,
    requiresAuth: true,
    limitationNote: 'Cutshort requires authenticated recruiter/candidate access and does not expose a public feed.'
  },
  {
    sourceId: 'instahyre',
    name: 'Instahyre',
    type: 'restricted',
    status: 'restricted',
    enabled: false,
    requiresAuth: true,
    limitationNote: 'Instahyre does not offer a public API; listings are gated behind account login.'
  },
  {
    sourceId: 'hireest',
    name: 'Hireest',
    type: 'restricted',
    status: 'restricted',
    enabled: false,
    requiresAuth: true,
    limitationNote: 'No public API or authorized RSS feed is available for Hireest.'
  }
];

// In-memory cache of discovered jobs for fast detail lookup
const discoveredCache = new Map();

export function getCachedDiscoveredJob(id) {
  return discoveredCache.get(id) || null;
}

export function cacheDiscoveredJob(job) {
  if (job && job.id) {
    discoveredCache.set(job.id, job);
    if (discoveredCache.size > 500) {
      const oldestKey = discoveredCache.keys().next().value;
      discoveredCache.delete(oldestKey);
    }
  }
}

function makeJobId(provider, externalId, company, title) {
  const base = externalId
    ? `${provider}_${externalId}`
    : `${provider}_${company || ''}_${title || ''}`;
  return base.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 80);
}

function isSafeHttpUrl(rawUrl) {
  try {
    const u = new URL(rawUrl);
    return u.protocol === 'http:' || u.protocol === 'https:';
  } catch {
    return false;
  }
}

function stripHtml(html = '') {
  return String(html).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
}

function computeIsExpired(postedDate, expiresAt) {
  const now = Date.now();
  if (expiresAt) {
    const expMs = Date.parse(expiresAt);
    if (!Number.isNaN(expMs) && expMs < now) return true;
  }
  if (postedDate) {
    const postMs = Date.parse(postedDate);
    if (!Number.isNaN(postMs) && (now - postMs) > 45 * 24 * 60 * 60 * 1000) return true;
  }
  return false;
}

async function fetchJsonWithRetry(url, options = {}, retries = 1, timeoutMs = 8000) {
  let lastErr = null;
  for (let attempt = 0; attempt <= retries; attempt++) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const res = await fetch(url, {
        ...options,
        signal: ctrl.signal,
        headers: { 'User-Agent': 'CareerPilot/2.0', ...(options.headers || {}) }
      });
      if (!res.ok) {
        lastErr = new Error(`HTTP ${res.status}`);
      } else {
        return await res.json();
      }
    } catch (err) {
      lastErr = err;
    } finally {
      clearTimeout(timer);
    }
    if (attempt < retries) {
      await new Promise(r => setTimeout(r, 400));
    }
  }
  throw lastErr || new Error('Fetch failed');
}

/**
 * FreeHire Provider Adapter (Permitted public API)
 */
export const freehireAdapter = {
  name: 'freehire',
  label: 'FreeHire',
  getProviderStatus() {
    return {
      sourceId: 'freehire',
      provider: 'freehire',
      name: 'FreeHire',
      type: 'public_api',
      enabled: true,
      requiresAuth: false,
      status: 'connected',
      limitationNote: 'Public tech & engineering job aggregator API.'
    };
  },
  normalizeJob(raw, category = 'qa') {
    const applyUrl = raw.apply_url || raw.url || '';
    const company = raw.company_name || raw.company || 'Unknown';
    const title = raw.title || 'Untitled Role';
    const externalId = String(raw.id || raw.slug || '');
    const postedDate = (raw.posted_at || raw.created_at || new Date().toISOString()).slice(0, 10);
    const expiresAt = raw.expires_at || null;
    return {
      id: makeJobId('freehire', externalId, company, title),
      externalId,
      provider: 'freehire',
      sourceName: 'FreeHire',
      category,
      title,
      company,
      companyLogo: raw.company_logo || '',
      location: raw.location || raw.country || 'Remote',
      workMode: raw.work_mode || (raw.remote ? 'remote' : 'unspecified'),
      employmentType: raw.employment_type || 'Full-time',
      experienceRequired: raw.experience || raw.seniority || '',
      salary: raw.salary || '',
      postedDate,
      expiresAt,
      isExpired: computeIsExpired(postedDate, expiresAt),
      description: stripHtml(raw.description || ''),
      applyUrl: isSafeHttpUrl(applyUrl) ? applyUrl : ''
    };
  },
  async searchJobs(filters = {}) {
    const cat = JOB_CATEGORIES.find(c => c.id === filters.category) || JOB_CATEGORIES[0];
    const queryText = (filters.q || '').trim() || cat.keywords.slice(0, 3).join(' OR ');
    const params = new URLSearchParams();
    params.set('q', queryText);
    if (cat.freehireCategory && !filters.q) params.set('category', cat.freehireCategory);
    if (filters.country) params.set('country', filters.country.toUpperCase());
    if (filters.workMode && ['remote', 'hybrid', 'onsite'].includes(filters.workMode)) {
      params.set('work_mode', filters.workMode);
    }
    if (filters.seniority) params.set('seniority', filters.seniority);
    if (filters.days) params.set('posted_within_days', String(filters.days));
    params.set('limit', String(Math.min(Math.max(parseInt(filters.limit, 10) || 20, 1), 50)));
    params.set('description_format', 'text');

    const url = `https://freehire.me/api/v1/agent/jobs/search?${params.toString()}`;
    const data = await fetchJsonWithRetry(url, {}, 1, 8000);
    const list = data.data || data.jobs || [];
    return list.map(raw => this.normalizeJob(raw, cat.id)).filter(j => j.applyUrl);
  }
};

/**
 * Remotive Provider Adapter (Permitted public remote jobs API)
 */
export const remotiveAdapter = {
  name: 'remotive',
  label: 'Remotive',
  getProviderStatus() {
    return {
      sourceId: 'remotive',
      provider: 'remotive',
      name: 'Remotive',
      type: 'public_api',
      enabled: true,
      requiresAuth: false,
      status: 'connected',
      limitationNote: 'Public remote jobs API (remote positions only).'
    };
  },
  normalizeJob(raw, category = 'qa') {
    const applyUrl = raw.url || '';
    const company = raw.company_name || 'Unknown';
    const title = raw.title || 'Untitled Role';
    const postedDate = (raw.publication_date || new Date().toISOString()).slice(0, 10);
    return {
      id: makeJobId('remotive', raw.id, company, title),
      externalId: String(raw.id || ''),
      provider: 'remotive',
      sourceName: 'Remotive',
      category,
      title,
      company,
      companyLogo: raw.company_logo || '',
      location: raw.candidate_required_location || 'Remote',
      workMode: 'remote',
      employmentType: raw.job_type || 'Full-time',
      experienceRequired: '',
      salary: raw.salary || '',
      postedDate,
      expiresAt: null,
      isExpired: computeIsExpired(postedDate, null),
      description: stripHtml(raw.description || ''),
      applyUrl: isSafeHttpUrl(applyUrl) ? applyUrl : ''
    };
  },
  async searchJobs(filters = {}) {
    if (filters.workMode && filters.workMode !== 'remote' && filters.workMode !== 'all') {
      return [];
    }
    const q = (filters.q || '').trim() || 'QA';
    const params = new URLSearchParams({ search: q, limit: String(Math.min(parseInt(filters.limit, 10) || 15, 25)) });
    const data = await fetchJsonWithRetry(`https://remotive.com/api/remote-jobs?${params.toString()}`, {}, 1, 7000);
    const list = data.jobs || [];
    return list.map(r => this.normalizeJob(r, filters.category || 'qa')).filter(j => j.applyUrl);
  }
};

/**
 * Arbeitnow Provider Adapter (Permitted public job board API)
 */
export const arbeitnowAdapter = {
  name: 'arbeitnow',
  label: 'Arbeitnow',
  getProviderStatus() {
    return {
      sourceId: 'arbeitnow',
      provider: 'arbeitnow',
      name: 'Arbeitnow',
      type: 'public_api',
      enabled: true,
      requiresAuth: false,
      status: 'connected',
      limitationNote: 'Public job board API (strongest for Europe & Remote tech roles).'
    };
  },
  normalizeJob(raw, category = 'qa') {
    const applyUrl = raw.url || '';
    const company = raw.company_name || 'Unknown';
    const title = raw.title || 'Untitled Role';
    const postedDate = raw.created_at
      ? new Date(Number(raw.created_at) * 1000).toISOString().slice(0, 10)
      : new Date().toISOString().slice(0, 10);
    return {
      id: makeJobId('arbeitnow', raw.slug, company, title),
      externalId: String(raw.slug || ''),
      provider: 'arbeitnow',
      sourceName: 'Arbeitnow',
      category,
      title,
      company,
      companyLogo: '',
      location: raw.location || (raw.remote ? 'Remote' : 'Unspecified'),
      workMode: raw.remote ? 'remote' : 'onsite',
      employmentType: Array.isArray(raw.job_types) && raw.job_types.length ? raw.job_types.join(', ') : 'Full-time',
      experienceRequired: '',
      salary: '',
      postedDate,
      expiresAt: null,
      isExpired: computeIsExpired(postedDate, null),
      description: stripHtml(raw.description || ''),
      applyUrl: isSafeHttpUrl(applyUrl) ? applyUrl : ''
    };
  },
  async searchJobs(filters = {}) {
    const data = await fetchJsonWithRetry('https://www.arbeitnow.com/api/job-board-api', {}, 1, 7000);
    const q = (filters.q || '').trim().toLowerCase();
    const list = (data.data || []).filter(item => {
      if (!q) return true;
      const hay = `${item.title || ''} ${item.company_name || ''} ${item.description || ''} ${(item.tags || []).join(' ')}`.toLowerCase();
      return q.split(/\s+/).some(tok => tok.length > 1 && hay.includes(tok));
    });
    const limit = Math.min(parseInt(filters.limit, 10) || 15, 25);
    return list.slice(0, limit).map(r => this.normalizeJob(r, filters.category || 'qa')).filter(j => j.applyUrl);
  }
};

/**
 * Adzuna Provider Adapter (optional — active when ADZUNA_APP_ID & ADZUNA_APP_KEY are configured)
 */
export const adzunaAdapter = {
  name: 'adzuna',
  label: 'Adzuna',
  getProviderStatus() {
    const configured = Boolean(process.env.ADZUNA_APP_ID && process.env.ADZUNA_APP_KEY);
    return {
      sourceId: 'adzuna',
      provider: 'adzuna',
      name: 'Adzuna',
      type: 'api_key',
      enabled: configured,
      requiresAuth: true,
      status: configured ? 'connected' : 'needs_credentials',
      limitationNote: configured
        ? 'Connected via Adzuna API credentials.'
        : 'Requires ADZUNA_APP_ID and ADZUNA_APP_KEY environment variables.'
    };
  },
  normalizeJob(raw, category = 'qa') {
    const company = raw.company?.display_name || 'Unknown';
    const title = raw.title || 'Untitled Role';
    const applyUrl = raw.redirect_url || '';
    const postedDate = raw.created ? raw.created.slice(0, 10) : new Date().toISOString().slice(0, 10);
    return {
      id: makeJobId('adzuna', raw.id, company, title),
      externalId: String(raw.id || ''),
      provider: 'adzuna',
      sourceName: 'Adzuna',
      category,
      title,
      company,
      companyLogo: '',
      location: raw.location?.display_name || 'India',
      workMode: /remote/i.test(`${title} ${raw.description || ''}`) ? 'remote' : 'unspecified',
      employmentType: raw.contract_time || 'Full-time',
      experienceRequired: '',
      salary: raw.salary_min ? `${raw.salary_min}${raw.salary_max ? ' - ' + raw.salary_max : ''}` : '',
      postedDate,
      expiresAt: null,
      isExpired: computeIsExpired(postedDate, null),
      description: stripHtml(raw.description || ''),
      applyUrl: isSafeHttpUrl(applyUrl) ? applyUrl : ''
    };
  },
  async searchJobs(filters = {}) {
    if (!this.getProviderStatus().enabled) return [];
    const country = (filters.country || 'in').toLowerCase();
    const cat = JOB_CATEGORIES.find(c => c.id === filters.category) || JOB_CATEGORIES[0];
    const what = (filters.q || cat.label).trim();
    const params = new URLSearchParams({
      app_id: process.env.ADZUNA_APP_ID,
      app_key: process.env.ADZUNA_APP_KEY,
      results_per_page: String(Math.min(parseInt(filters.limit, 10) || 15, 30)),
      what
    });
    if (filters.location) params.set('where', filters.location);

    const url = `https://api.adzuna.com/v1/api/jobs/${country}/search/1?${params.toString()}`;
    const data = await fetchJsonWithRetry(url, {}, 1, 8000);
    return (data.results || []).map(r => this.normalizeJob(r, cat.id)).filter(j => j.applyUrl);
  }
};

export function getAllJobSourceStatuses() {
  const active = [
    freehireAdapter.getProviderStatus(),
    remotiveAdapter.getProviderStatus(),
    arbeitnowAdapter.getProviderStatus(),
    adzunaAdapter.getProviderStatus()
  ];
  return [...active, ...RESTRICTED_SOURCES];
}

/**
 * Deduplicate and search across enabled adapters with per-source error tracking.
 */
export async function searchJobsAcrossProviders(filters = {}) {
  const adapters = [freehireAdapter, remotiveAdapter, arbeitnowAdapter];
  if (adzunaAdapter.getProviderStatus().enabled) {
    adapters.push(adzunaAdapter);
  }

  const requestedProvider = (filters.provider || '').toLowerCase();
  const activeAdapters = requestedProvider && requestedProvider !== 'all'
    ? adapters.filter(a => a.name === requestedProvider)
    : adapters;

  const settled = await Promise.all(
    activeAdapters.map(async adapter => {
      try {
        const items = await adapter.searchJobs(filters);
        return { provider: adapter.name, ok: true, items, error: null };
      } catch (err) {
        return { provider: adapter.name, ok: false, items: [], error: err.message };
      }
    })
  );

  const seen = new Set();
  const jobs = [];
  const scanSummary = [];

  for (const res of settled) {
    scanSummary.push({
      provider: res.provider,
      ok: res.ok,
      fetchedCount: res.items.length,
      error: res.error
    });
    for (const job of res.items) {
      const dedupeKey = `${job.company.toLowerCase().trim()}|${job.title.toLowerCase().trim()}`;
      const urlKey = job.applyUrl.toLowerCase().trim();
      if (seen.has(dedupeKey) || seen.has(urlKey)) continue;
      if (filters.location && !job.location.toLowerCase().includes(filters.location.toLowerCase())) {
        continue;
      }
      if (filters.workMode && filters.workMode !== 'all') {
        const wm = (job.workMode || '').toLowerCase();
        if (wm !== filters.workMode.toLowerCase()) continue;
      }
      seen.add(dedupeKey);
      seen.add(urlKey);
      cacheDiscoveredJob(job);
      jobs.push(job);
    }
  }

  return {
    jobs,
    providers: getAllJobSourceStatuses(),
    scanSummary
  };
}
