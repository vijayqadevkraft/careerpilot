/**
 * Multi-Provider Job Discovery Service for CareerPilot
 * Adapter architecture: FreeHire (primary), Adzuna (optional), Greenhouse & Lever (optional).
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

// In-memory cache of discovered jobs for GET /api/jobs/:id lookup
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

/**
 * FreeHire Provider Adapter
 */
export const freehireAdapter = {
  name: 'freehire',
  getProviderStatus() {
    return { provider: 'freehire', enabled: true, requiresAuth: false };
  },
  normalizeJob(raw, category = 'qa') {
    const applyUrl = raw.apply_url || raw.url || '';
    const company = raw.company_name || raw.company || 'Unknown';
    const title = raw.title || 'Untitled Role';
    const externalId = String(raw.id || raw.slug || '');
    const job = {
      id: makeJobId('freehire', externalId, company, title),
      externalId,
      provider: 'freehire',
      category,
      title,
      company,
      location: raw.location || raw.country || 'Remote',
      workMode: raw.work_mode || (raw.remote ? 'remote' : 'unspecified'),
      salary: raw.salary || '',
      postedDate: raw.posted_at || raw.created_at || new Date().toISOString().slice(0, 10),
      description: (raw.description || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim(),
      applyUrl: isSafeHttpUrl(applyUrl) ? applyUrl : ''
    };
    return job;
  },
  async searchJobs(filters = {}) {
    const cat = JOB_CATEGORIES.find(c => c.id === filters.category) || JOB_CATEGORIES[0];
    const queryText = (filters.q || '').trim() || cat.keywords.slice(0, 3).join(' OR ');
    const params = new URLSearchParams();
    params.set('q', queryText);
    if (cat.freehireCategory) params.set('category', cat.freehireCategory);
    if (filters.country) params.set('country', filters.country.toUpperCase());
    if (filters.workMode && ['remote', 'hybrid', 'onsite'].includes(filters.workMode)) {
      params.set('work_mode', filters.workMode);
    }
    if (filters.seniority) params.set('seniority', filters.seniority);
    if (filters.days) params.set('posted_within_days', String(filters.days));
    params.set('limit', String(Math.min(Math.max(parseInt(filters.limit, 10) || 20, 1), 50)));
    params.set('description_format', 'text');

    const url = `https://freehire.me/api/v1/agent/jobs/search?${params.toString()}`;
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 9000);
    try {
      const res = await fetch(url, { signal: ctrl.signal, headers: { 'User-Agent': 'CareerPilot/1.0' } });
      if (!res.ok) return [];
      const data = await res.json();
      const list = data.data || data.jobs || [];
      return list.map(raw => this.normalizeJob(raw, cat.id)).filter(j => j.applyUrl);
    } catch {
      return [];
    } finally {
      clearTimeout(timer);
    }
  }
};

/**
 * Adzuna Provider Adapter (optional — active when ADZUNA_APP_ID & ADZUNA_APP_KEY are configured)
 */
export const adzunaAdapter = {
  name: 'adzuna',
  getProviderStatus() {
    const configured = Boolean(process.env.ADZUNA_APP_ID && process.env.ADZUNA_APP_KEY);
    return { provider: 'adzuna', enabled: configured, requiresAuth: true };
  },
  normalizeJob(raw, category = 'qa') {
    const company = raw.company?.display_name || 'Unknown';
    const title = raw.title || 'Untitled Role';
    const applyUrl = raw.redirect_url || '';
    return {
      id: makeJobId('adzuna', raw.id, company, title),
      externalId: String(raw.id || ''),
      provider: 'adzuna',
      category,
      title,
      company,
      location: raw.location?.display_name || 'India',
      workMode: /remote/i.test(`${title} ${raw.description || ''}`) ? 'remote' : 'unspecified',
      salary: raw.salary_min ? `${raw.salary_min}${raw.salary_max ? ' - ' + raw.salary_max : ''}` : '',
      postedDate: raw.created ? raw.created.slice(0, 10) : new Date().toISOString().slice(0, 10),
      description: (raw.description || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim(),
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
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 8000);
    try {
      const res = await fetch(url, { signal: ctrl.signal });
      if (!res.ok) return [];
      const data = await res.json();
      return (data.results || []).map(r => this.normalizeJob(r, cat.id)).filter(j => j.applyUrl);
    } catch {
      return [];
    } finally {
      clearTimeout(timer);
    }
  }
};

/**
 * Deduplicate and search across enabled adapters
 */
export async function searchJobsAcrossProviders(filters = {}) {
  const providers = [freehireAdapter];
  if (adzunaAdapter.getProviderStatus().enabled) {
    providers.push(adzunaAdapter);
  }

  const requestedProvider = (filters.provider || '').toLowerCase();
  const activeAdapters = requestedProvider && requestedProvider !== 'all'
    ? providers.filter(p => p.name === requestedProvider)
    : providers;

  const batches = await Promise.all(activeAdapters.map(a => a.searchJobs(filters)));
  const seen = new Set();
  const jobs = [];

  for (const list of batches) {
    for (const job of list) {
      const dedupeKey = `${job.company.toLowerCase().trim()}|${job.title.toLowerCase().trim()}`;
      const urlKey = job.applyUrl.toLowerCase().trim();
      if (seen.has(dedupeKey) || seen.has(urlKey)) continue;
      if (filters.location && !job.location.toLowerCase().includes(filters.location.toLowerCase())) {
        continue;
      }
      seen.add(dedupeKey);
      seen.add(urlKey);
      cacheDiscoveredJob(job);
      jobs.push(job);
    }
  }

  return {
    jobs,
    providers: providers.map(p => p.getProviderStatus())
  };
}
