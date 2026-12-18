const state = {
  user: null,
  profile: null,
  completion: null,
  resumes: [],
  jobs: [],
  pagination: { page: 1, total: 0, totalPages: 1 },
  savedJobs: [],
  applications: [],
  documents: [],
  sources: [],
  logs: [],
  currentPage: 'dashboard',
  selectedJobForStudio: null,
  activeStudioDocs: { cv: null, cover_letter: null },
  authMode: 'login',
  obStep: 1,
  filters: { q: '', location: '', workMode: 'all', employmentType: 'all', provider: 'all', days: '', sort: 'recent', page: 1 }
};

const APPLICATION_STATUSES = ['Not Applied', 'Applied', 'Assessment', 'Interview', 'Offer', 'Rejected', 'Withdrawn'];

function esc(val) {
  return String(val ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function toast(message, type = 'info') {
  const container = document.getElementById('toast-container');
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.textContent = message;
  container.appendChild(el);
  setTimeout(() => el.remove(), 3500);
}

async function api(url, options = {}) {
  const res = await fetch(url, {
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
    ...options
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || `Request failed (${res.status})`);
  }
  return data;
}

function setTheme(theme) {
  const t = theme === 'dark' ? 'dark' : 'light';
  document.documentElement.setAttribute('data-theme', t);
  const btn = document.getElementById('btn-theme-toggle');
  if (btn) btn.textContent = t === 'dark' ? '🌙' : '☀️';
}

function openModal(title, bodyHtml, footerHtml = '') {
  document.getElementById('modal-title').textContent = title;
  document.getElementById('modal-body').innerHTML = bodyHtml;
  document.getElementById('modal-footer').innerHTML = footerHtml;
  document.getElementById('modal-backdrop').style.display = 'flex';
}

function closeModal() {
  document.getElementById('modal-backdrop').style.display = 'none';
}

function readFileAsBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || '').split(',')[1] || '');
    reader.onerror = () => reject(new Error('Failed to read file'));
    reader.readAsDataURL(file);
  });
}

// ==========================================
// INITIALIZATION & AUTHENTICATION
// ==========================================
async function init() {
  bindGlobalEvents();
  try {
    const me = await api('/api/auth/me');
    state.user = me.user;
    await loadUserWorkspace();
  } catch (err) {
    toast(err.message || 'Failed to initialize workspace.', 'error');
  }
}

async function loadUserWorkspace() {
  const [profRes, resRes] = await Promise.all([
    api('/api/v2/profile'),
    api('/api/v2/resumes')
  ]);
  state.profile = profRes.profile;
  state.completion = profRes.completion;
  state.resumes = resRes.resumes || [];
  setTheme(state.profile?.settings?.theme || 'light');

  const ob = state.profile?.onboarding || { step: 1, completed: false, skipped: false };
  if (!ob.completed && !ob.skipped) {
    state.obStep = ob.step || 1;
    showOnboarding();
  } else {
    showAppShell();
  }
}

function updateUserHeader() {
  const name = state.profile?.fullName || state.user?.name || 'User';
  const email = state.user?.email || '';
  const initials = name.split(/\s+/).map(p => p[0]).join('').slice(0, 2).toUpperCase() || 'U';
  document.getElementById('sidebar-avatar').textContent = initials;
  document.getElementById('topbar-avatar').textContent = initials;
  document.getElementById('sidebar-user-name').textContent = name;
  document.getElementById('sidebar-user-email').textContent = email;
  document.getElementById('topbar-user-name').textContent = name;
}

function showAppShell() {
  document.getElementById('onboarding-screen').style.display = 'none';
  document.getElementById('app-shell').style.display = 'flex';
  updateUserHeader();
  navigateTo(state.currentPage || 'dashboard');
}

// ==========================================
// GUIDED 5-SCREEN ONBOARDING
// ==========================================
function showOnboarding() {
  document.getElementById('app-shell').style.display = 'none';
  document.getElementById('onboarding-screen').style.display = 'flex';
  renderOnboardingStep();
}

function renderOnboardingStep() {
  const step = state.obStep;
  document.getElementById('ob-step-label').textContent = `Step ${step} of 5`;
  document.getElementById('ob-progress-fill').style.width = `${step * 20}%`;
  const body = document.getElementById('ob-body');

  if (step === 1) {
    body.innerHTML = `
      <h2 style="font-size:22px; margin-bottom:8px;">Welcome to CareerPilot</h2>
      <p style="color:var(--text-muted); margin-bottom:18px;">Find relevant jobs, create tailored applications and manage your job search in one place.</p>
      <div class="workflow-strip" style="margin-bottom:22px;">
        <div class="wf-step"><span>1</span> Discover Jobs</div>
        <div class="wf-arrow">→</div>
        <div class="wf-step"><span>2</span> Upload Master CV</div>
        <div class="wf-arrow">→</div>
        <div class="wf-step"><span>3</span> Tailor CV & Letter</div>
        <div class="wf-arrow">→</div>
        <div class="wf-step"><span>4</span> Apply & Track</div>
      </div>
      <div class="ob-actions">
        <button type="button" class="btn btn-outline" id="ob-demo-btn">Explore Demo</button>
        <button type="button" class="btn btn-primary" id="ob-next-btn">Get Started →</button>
      </div>
    `;
    document.getElementById('ob-next-btn').onclick = () => saveObProgress(2);
    document.getElementById('ob-demo-btn').onclick = handleDemoLogin;
  } else if (step === 2) {
    const p = state.profile || {};
    body.innerHTML = `
      <h2 style="font-size:19px; margin-bottom:6px;">Candidate Profile</h2>
      <p style="color:var(--text-muted); font-size:13.5px; margin-bottom:16px;">Tell us about your background so CareerPilot can match relevant roles. Optional fields can be completed later.</p>
      <div class="form-row">
        <div class="form-group"><label>Full Name</label><input id="ob-name" value="${esc(p.fullName || '')}" placeholder="e.g. Priya Verma"></div>
        <div class="form-group"><label>Email</label><input id="ob-email" value="${esc(p.email || '')}" placeholder="you@example.com"></div>
      </div>
      <div class="form-row">
        <div class="form-group"><label>Professional Headline</label><input id="ob-headline" value="${esc(p.headline || '')}" placeholder="e.g. Senior QA Automation Engineer"></div>
        <div class="form-group"><label>Total Experience (Years)</label><input type="number" id="ob-exp" min="0" max="50" value="${esc(p.experienceYears || '')}" placeholder="e.g. 5"></div>
      </div>
      <div class="form-group"><label>Current Professional Role</label><input id="ob-role" value="${esc(p.currentRole || '')}" placeholder="e.g. SDET / QA Engineer"></div>
      <div class="form-group"><label>Primary Skills (comma-separated)</label><input id="ob-skills" value="${esc((p.skills || []).join(', '))}" placeholder="Playwright, Selenium, TypeScript, REST API, CI/CD"></div>
      <div class="ob-actions">
        <button type="button" class="btn btn-ghost" id="ob-back-btn">← Back</button>
        <div style="display:flex; gap:8px;">
          <button type="button" class="btn btn-outline" id="ob-skip-step">Skip</button>
          <button type="button" class="btn btn-primary" id="ob-save-profile">Save & Continue →</button>
        </div>
      </div>
    `;
    document.getElementById('ob-back-btn').onclick = () => saveObProgress(1);
    document.getElementById('ob-skip-step').onclick = () => saveObProgress(3);
    document.getElementById('ob-save-profile').onclick = async () => {
      const skills = document.getElementById('ob-skills').value.split(',').map(s => s.trim()).filter(Boolean);
      await saveProfilePatch({
        fullName: document.getElementById('ob-name').value.trim(),
        email: document.getElementById('ob-email').value.trim(),
        headline: document.getElementById('ob-headline').value.trim(),
        experienceYears: document.getElementById('ob-exp').value ? Number(document.getElementById('ob-exp').value) : '',
        currentRole: document.getElementById('ob-role').value.trim(),
        skills,
        onboarding: { step: 3, completed: false, skipped: false }
      });
      state.obStep = 3;
      renderOnboardingStep();
    };
  } else if (step === 3) {
    const latest = state.resumes[0];
    body.innerHTML = `
      <h2 style="font-size:19px; margin-bottom:6px;">Upload Master Resume</h2>
      <p style="color:var(--text-muted); font-size:13.5px; margin-bottom:14px;">Upload your PDF, DOCX, or TXT resume. Your original master resume is never overwritten when generating tailored CVs.</p>
      <div class="form-row">
        <div class="form-group"><label>Resume Version Label</label><input id="ob-res-label" value="Master QA Resume" placeholder="e.g. QA Resume / DevOps Resume"></div>
        <div class="form-group"><label>Select File (PDF, DOCX, TXT)</label><input type="file" id="ob-res-file" accept=".pdf,.docx,.txt,.md"></div>
      </div>
      <button type="button" class="btn btn-outline btn-sm" id="ob-upload-btn">Upload & Extract Text</button>
      <div id="ob-res-preview" style="margin-top:14px;">
        ${latest ? renderResumePreviewBox(latest) : '<div class="popover-empty">No resume uploaded yet.</div>'}
      </div>
      <div class="ob-actions">
        <button type="button" class="btn btn-ghost" id="ob-back-btn">← Back</button>
        <div style="display:flex; gap:8px;">
          <button type="button" class="btn btn-outline" id="ob-skip-step">Skip</button>
          <button type="button" class="btn btn-primary" id="ob-next-btn">Continue →</button>
        </div>
      </div>
    `;
    document.getElementById('ob-back-btn').onclick = () => saveObProgress(2);
    document.getElementById('ob-skip-step').onclick = () => saveObProgress(4);
    document.getElementById('ob-next-btn').onclick = () => saveObProgress(4);
    document.getElementById('ob-upload-btn').onclick = async () => {
      const fileInput = document.getElementById('ob-res-file');
      if (!fileInput.files?.[0]) return toast('Please choose a resume file first.', 'error');
      const file = fileInput.files[0];
      try {
        const contentBase64 = await readFileAsBase64(file);
        const res = await api('/api/v2/resumes/upload', {
          method: 'POST',
          body: JSON.stringify({
            fileName: file.name,
            mimeType: file.type,
            label: document.getElementById('ob-res-label').value.trim() || file.name,
            contentBase64,
            isMaster: true
          })
        });
        state.resumes.unshift(res.resume);
        toast('Resume uploaded and extracted!', 'success');
        renderOnboardingStep();
      } catch (err) {
        toast(err.message, 'error');
      }
    };
  } else if (step === 4) {
    const prefs = state.profile?.preferences || {};
    body.innerHTML = `
      <h2 style="font-size:19px; margin-bottom:6px;">Job Preferences</h2>
      <p style="color:var(--text-muted); font-size:13.5px; margin-bottom:14px;">Configure your target roles, locations, and work modes. You can update these anytime in Settings.</p>
      <div class="form-group"><label>Target Job Titles (comma-separated)</label><input id="ob-titles" value="${esc((prefs.jobTitles || []).join(', '))}" placeholder="QA Engineer, Senior QA Engineer, SDET, DevOps Engineer"></div>
      <div class="form-group"><label>Preferred Locations (comma-separated)</label><input id="ob-locs" value="${esc((prefs.locations || []).join(', '))}" placeholder="Remote / Work From Home, India, Mohali, Chandigarh, Bangalore"></div>
      <div class="form-row">
        <div class="form-group"><label>Min Experience (Years)</label><input type="number" id="ob-exp-min" value="${esc(prefs.experienceMin ?? 1)}"></div>
        <div class="form-group"><label>Max Experience (Years)</label><input type="number" id="ob-exp-max" value="${esc(prefs.experienceMax ?? 8)}"></div>
      </div>
      <div class="form-row">
        <div class="form-group"><label>Work Modes (comma-separated)</label><input id="ob-modes" value="${esc((prefs.workModes || ['Remote', 'Hybrid']).join(', '))}"></div>
        <div class="form-group"><label>Salary Expectation (Optional)</label><input id="ob-salary" value="${esc(prefs.salaryExpectation || '')}" placeholder="e.g. 18-25 LPA"></div>
      </div>
      <div class="ob-actions">
        <button type="button" class="btn btn-ghost" id="ob-back-btn">← Back</button>
        <button type="button" class="btn btn-primary" id="ob-save-prefs">Save Preferences →</button>
      </div>
    `;
    document.getElementById('ob-back-btn').onclick = () => saveObProgress(3);
    document.getElementById('ob-save-prefs').onclick = async () => {
      await saveProfilePatch({
        preferences: {
          jobTitles: document.getElementById('ob-titles').value.split(',').map(s => s.trim()).filter(Boolean),
          locations: document.getElementById('ob-locs').value.split(',').map(s => s.trim()).filter(Boolean),
          experienceMin: Number(document.getElementById('ob-exp-min').value || 0),
          experienceMax: Number(document.getElementById('ob-exp-max').value || 15),
          workModes: document.getElementById('ob-modes').value.split(',').map(s => s.trim()).filter(Boolean),
          salaryExpectation: document.getElementById('ob-salary').value.trim()
        },
        onboarding: { step: 5, completed: false, skipped: false }
      });
      state.obStep = 5;
      renderOnboardingStep();
    };
  } else {
    body.innerHTML = `
      <div style="text-align:center; padding:16px 0;">
        <div class="badge badge-green" style="margin-bottom:10px;">Setup Complete</div>
        <h2 style="font-size:22px; margin-bottom:8px;">Your CareerPilot workspace is ready.</h2>
        <p style="color:var(--text-muted); margin-bottom:22px;">Start discovering matching roles, tailoring your CV and cover letter, and tracking every application in one place.</p>
        <button type="button" class="btn btn-primary" id="ob-finish-btn">Find Matching Jobs</button>
      </div>
    `;
    document.getElementById('ob-finish-btn').onclick = async () => {
      await saveProfilePatch({ onboarding: { step: 5, completed: true, skipped: false } });
      state.currentPage = 'find-jobs';
      showAppShell();
    };
  }
}

function renderResumePreviewBox(resume) {
  return `
    <div class="card" style="background:var(--bg-subtle);">
      <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:8px;">
        <strong>${esc(resume.label || resume.fileName)}</strong>
        <span class="badge badge-blue">Master Saved</span>
      </div>
      <div style="font-size:12px; color:var(--text-muted); margin-bottom:6px;">Extracted Skills: ${esc((resume.skills || []).join(', ') || 'None detected yet')}</div>
      <div style="font-size:12px; color:var(--text-dim); max-height:90px; overflow:auto; white-space:pre-wrap;">${esc((resume.extractedText || '').slice(0, 500))}</div>
    </div>
  `;
}

async function saveObProgress(nextStep) {
  state.obStep = nextStep;
  await saveProfilePatch({ onboarding: { step: nextStep, completed: false, skipped: false } });
  renderOnboardingStep();
}

async function saveProfilePatch(patch) {
  const res = await api('/api/v2/profile', { method: 'POST', body: JSON.stringify(patch) });
  state.profile = res.profile;
  state.completion = res.completion;
  return res;
}

// ==========================================
// NAVIGATION & PAGE RENDERING
// ==========================================
function navigateTo(page) {
  state.currentPage = page;
  document.querySelectorAll('.nav-btn').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.page === page);
  });
  document.getElementById('sidebar').classList.remove('open');
  document.getElementById('mobile-backdrop').classList.remove('open');

  const container = document.getElementById('page-content');
  container.innerHTML = `<div class="card">Loading ${esc(page.replace('-', ' '))}...</div>`;

  const handlers = {
    'dashboard': renderDashboard,
    'find-jobs': renderFindJobs,
    'saved-jobs': renderSavedJobs,
    'applied-jobs': renderAppliedJobs,
    'my-resume': renderMyResume,
    'studio': renderStudio,
    'my-profile': renderMyProfile,
    'job-sources': renderJobSources,
    'settings': renderSettings,
    'help': renderHelp
  };
  (handlers[page] || renderDashboard)();
}

function renderJobCard(job) {
  const expiredBadge = job.isExpired ? `<span class="badge badge-red">Expired</span>` : '';
  const matchBadge = job.matchScore ? `<span class="badge badge-blue">${job.matchScore}% Match</span>` : '';
  const savedLabel = job.isSaved ? 'Saved ✓' : 'Save Job';
  const appliedBadge = job.applicationStatus && job.applicationStatus !== 'Not Applied'
    ? `<span class="badge badge-green">${esc(job.applicationStatus)}</span>` : '';

  return `
    <article class="job-card" data-job-id="${esc(job.id)}">
      <div class="job-card-head">
        <div>
          <div class="job-title">${esc(job.title || job.role)}</div>
          <div class="job-company">${esc(job.company)}</div>
        </div>
        <div style="display:flex; gap:6px; flex-wrap:wrap;">
          ${matchBadge}
          ${appliedBadge}
          ${expiredBadge}
          <span class="badge">${esc(job.sourceName || job.provider || 'Source')}</span>
        </div>
      </div>
      <div class="job-meta">
        <span>📍 ${esc(job.location || 'Remote')}</span>
        <span>💼 ${esc(job.workMode || 'Unspecified')}</span>
        ${job.salary ? `<span>💰 ${esc(job.salary)}</span>` : ''}
        ${job.experienceRequired ? `<span>🕒 ${esc(job.experienceRequired)}</span>` : ''}
        <span>📅 ${esc((job.postedDate || '').slice(0, 10))}</span>
      </div>
      <p class="job-desc">${esc(job.description || 'Open job details to view full description.')}</p>
      <div class="job-actions">
        <button type="button" class="btn btn-outline btn-sm" data-action="details" data-id="${esc(job.id)}">View Details</button>
        <button type="button" class="btn btn-outline btn-sm" data-action="save" data-id="${esc(job.id)}">${savedLabel}</button>
        <button type="button" class="btn btn-outline btn-sm" data-action="gen-cv" data-id="${esc(job.id)}">Generate CV</button>
        <button type="button" class="btn btn-outline btn-sm" data-action="gen-cl" data-id="${esc(job.id)}">Generate Cover Letter</button>
        <button type="button" class="btn btn-primary btn-sm" data-action="apply" data-id="${esc(job.id)}">Apply Now ↗</button>
      </div>
    </article>
  `;
}

function wireJobCardActions(container, jobList) {
  const jobMap = new Map(jobList.map(j => [j.id, j]));
  container.querySelectorAll('[data-action]').forEach(btn => {
    btn.addEventListener('click', async () => {
      const id = btn.dataset.id;
      const action = btn.dataset.action;
      const job = jobMap.get(id);
      if (!job) return;

      if (action === 'details') {
        openJobDetailsModal(id);
      } else if (action === 'save') {
        try {
          if (job.isSaved) {
            await api(`/api/v2/saved-jobs/${encodeURIComponent(id)}`, { method: 'DELETE' });
            job.isSaved = false;
            btn.textContent = 'Save Job';
            toast('Removed from Saved Jobs.');
          } else {
            await api('/api/v2/saved-jobs', { method: 'POST', body: JSON.stringify({ job }) });
            job.isSaved = true;
            btn.textContent = 'Saved ✓';
            toast('Job saved!', 'success');
          }
        } catch (err) {
          toast(err.message, 'error');
        }
      } else if (action === 'gen-cv' || action === 'gen-cl') {
        state.selectedJobForStudio = job;
        navigateTo('studio');
        setTimeout(() => triggerStudioGeneration(action === 'gen-cv' ? 'cv' : 'cover_letter'), 150);
      } else if (action === 'apply') {
        handleApplyNow(job);
      }
    });
  });
}

function handleApplyNow(job) {
  if (!job.applyUrl) {
    return toast('No external application URL available for this listing.', 'error');
  }
  window.open(job.applyUrl, '_blank', 'noopener,noreferrer');
  openModal(
    'Complete Your Application',
    `<p style="margin-bottom:12px;">We opened <strong>${esc(job.title || job.role)}</strong> at <strong>${esc(job.company)}</strong> in a new tab.</p>
     <p style="font-size:13px; color:var(--text-muted); margin-bottom:14px;">After submitting your application on the employer's website, click <strong>Mark as Applied</strong> below to save it in Applied Jobs.</p>
     <div class="form-group"><label>Application Notes (Optional)</label><textarea id="apply-notes" rows="3" placeholder="e.g. Submitted via company portal with tailored QA CV"></textarea></div>`,
    `<button type="button" class="btn btn-outline" id="modal-cancel-apply">Not Applied Yet</button>
     <button type="button" class="btn btn-success" id="modal-confirm-apply">Mark as Applied</button>`
  );
  document.getElementById('modal-cancel-apply').onclick = closeModal;
  document.getElementById('modal-confirm-apply').onclick = async () => {
    try {
      const notes = document.getElementById('apply-notes').value.trim();
      await api('/api/v2/applications', {
        method: 'POST',
        body: JSON.stringify({
          jobId: job.id,
          job,
          status: 'Applied',
          notes,
          cvDocId: state.activeStudioDocs.cv?.jobId === job.id ? state.activeStudioDocs.cv.docId : '',
          coverLetterDocId: state.activeStudioDocs.cover_letter?.jobId === job.id ? state.activeStudioDocs.cover_letter.docId : ''
        })
      });
      closeModal();
      toast('Marked as Applied!', 'success');
      if (state.currentPage === 'find-jobs') renderFindJobs();
      if (state.currentPage === 'dashboard') renderDashboard();
    } catch (err) {
      toast(err.message, 'error');
    }
  };
}

async function openJobDetailsModal(jobId) {
  openModal('Job Details', '<p>Loading job details...</p>');
  try {
    const data = await api(`/api/v2/jobs/${encodeURIComponent(jobId)}`);
    const job = data.job;
    openModal(
      `${job.title || job.role} — ${job.company}`,
      `
        <div class="job-meta" style="margin-bottom:14px;">
          <span class="badge">${esc(job.sourceName || job.provider)}</span>
          <span>📍 ${esc(job.location || 'Remote')}</span>
          <span>💼 ${esc(job.workMode || 'Unspecified')}</span>
          ${job.salary ? `<span>💰 ${esc(job.salary)}</span>` : ''}
          ${job.employmentType ? `<span>📄 ${esc(job.employmentType)}</span>` : ''}
          <span>📅 Posted: ${esc((job.postedDate || '').slice(0, 10))}</span>
        </div>
        <div style="margin-bottom:14px; font-size:13px;">
          <strong>Original URL:</strong> <a href="${esc(job.applyUrl)}" target="_blank" rel="noopener noreferrer">${esc(job.applyUrl)}</a>
        </div>
        <h4 style="font-size:14px; margin-bottom:6px;">Full Job Description</h4>
        <div style="white-space:pre-wrap; font-size:13.5px; color:var(--text-muted); background:var(--bg-subtle); padding:14px; border-radius:8px; max-height:320px; overflow-y:auto;">${esc(job.description || 'No full description provided by source.')}</div>
      `,
      `
        <button type="button" class="btn btn-outline" id="jd-save">${job.isSaved ? 'Saved ✓' : 'Save Job'}</button>
        <button type="button" class="btn btn-outline" id="jd-cv">Generate Tailored CV</button>
        <button type="button" class="btn btn-outline" id="jd-cl">Generate Cover Letter</button>
        <button type="button" class="btn btn-primary" id="jd-apply">Apply on Original Website ↗</button>
      `
    );
    document.getElementById('jd-save').onclick = async () => {
      await api('/api/v2/saved-jobs', { method: 'POST', body: JSON.stringify({ job }) });
      toast('Job saved!', 'success');
      closeModal();
    };
    document.getElementById('jd-cv').onclick = () => {
      closeModal();
      state.selectedJobForStudio = job;
      navigateTo('studio');
      setTimeout(() => triggerStudioGeneration('cv'), 150);
    };
    document.getElementById('jd-cl').onclick = () => {
      closeModal();
      state.selectedJobForStudio = job;
      navigateTo('studio');
      setTimeout(() => triggerStudioGeneration('cover_letter'), 150);
    };
    document.getElementById('jd-apply').onclick = () => {
      closeModal();
      handleApplyNow(job);
    };
  } catch (err) {
    openModal('Error', `<div class="inline-error">${esc(err.message)}</div>`);
  }
}

// ==========================================
// 1. DASHBOARD
// ==========================================
async function renderDashboard() {
  const container = document.getElementById('page-content');
  try {
    const data = await api('/api/v2/dashboard');
    const stats = data.stats;
    const comp = data.completion || { percent: 0 };
    const activeSources = (data.sources || []).filter(s => s.status === 'connected').length;

    container.innerHTML = `
      <div class="page-header">
        <div>
          <h1>Welcome back, ${esc(state.profile?.fullName || state.user?.name || 'there')}!</h1>
          <p>Your next career opportunity starts here.</p>
        </div>
        <button type="button" class="btn btn-primary" id="dash-find-jobs">Find Matching Jobs</button>
      </div>

      <div class="stats-grid">
        <div class="stat-card"><div class="stat-label">Total Jobs Found</div><div class="stat-value">${stats.totalJobsFound}</div></div>
        <div class="stat-card"><div class="stat-label">New Jobs Today</div><div class="stat-value">${stats.newJobs}</div></div>
        <div class="stat-card"><div class="stat-label">Saved Jobs</div><div class="stat-value">${stats.savedJobs}</div></div>
        <div class="stat-card"><div class="stat-label">Applied Jobs</div><div class="stat-value">${stats.appliedJobs}</div></div>
      </div>

      <div class="dashboard-grid">
        <div class="stack">
          <div style="display:flex; justify-content:space-between; align-items:center;">
            <h2 style="font-size:17px;">Recommended Jobs</h2>
            <button type="button" class="btn btn-ghost btn-sm" id="dash-view-all">View all →</button>
          </div>
          <div id="dash-jobs-list" class="stack">
            ${data.recommendedJobs.length > 0
              ? data.recommendedJobs.map(renderJobCard).join('')
              : `<div class="empty-state"><h3>No jobs discovered yet</h3><p>Click "Find Matching Jobs" or refresh job sources to load live opportunities.</p><button type="button" class="btn btn-primary btn-sm" id="dash-refresh-btn">Discover Jobs Now</button></div>`}
          </div>
        </div>

        <div class="stack">
          <div class="card">
            <h3 style="font-size:15px; margin-bottom:8px;">Profile Setup Progress</h3>
            <div style="display:flex; justify-content:space-between; font-size:12.5px; color:var(--text-muted); margin-bottom:6px;">
              <span>${comp.percent}% complete</span>
              <span>${comp.completedSteps || 0}/${comp.totalSteps || 5} steps</span>
            </div>
            <div class="progress-bar" style="margin-bottom:12px;"><div class="progress-fill" style="width:${comp.percent}%;"></div></div>
            ${comp.percent < 100 ? `<button type="button" class="btn btn-outline btn-sm btn-full" id="dash-complete-setup">Complete Profile Setup</button>` : `<span class="badge badge-green">Profile Ready</span>`}
          </div>

          <div class="card">
            <h3 style="font-size:15px; margin-bottom:8px;">Connected Job Sources</h3>
            <p style="font-size:13px; color:var(--text-muted); margin-bottom:10px;">${activeSources} permitted public sources active.</p>
            <div class="stack" style="gap:6px;">
              ${(data.sources || []).slice(0, 5).map(s => `
                <div style="display:flex; justify-content:space-between; font-size:12.5px;">
                  <span>${esc(s.name)}</span>
                  <span class="badge ${s.status === 'connected' ? 'badge-green' : s.status === 'restricted' ? 'badge-amber' : ''}">${esc(s.status)}</span>
                </div>
              `).join('')}
            </div>
            <button type="button" class="btn btn-ghost btn-sm btn-full" style="margin-top:10px;" id="dash-manage-sources">Manage Sources →</button>
          </div>

          <div class="card">
            <h3 style="font-size:15px; margin-bottom:8px;">Recent Activity</h3>
            ${(data.recentActivity || []).length > 0
              ? data.recentActivity.map(l => `<div style="font-size:12.5px; color:var(--text-muted); padding:6px 0; border-bottom:1px solid var(--border);">Scanned (${esc(l.trigger)}): <strong>${l.totalFetched}</strong> jobs • ${esc((l.createdAt || '').slice(0, 10))}</div>`).join('')
              : `<div style="font-size:12.5px; color:var(--text-dim);">No discovery scans logged yet.</div>`}
          </div>
        </div>
      </div>
    `;

    document.getElementById('dash-find-jobs').onclick = () => navigateTo('find-jobs');
    document.getElementById('dash-view-all').onclick = () => navigateTo('find-jobs');
    document.getElementById('dash-manage-sources').onclick = () => navigateTo('job-sources');
    const setupBtn = document.getElementById('dash-complete-setup');
    if (setupBtn) setupBtn.onclick = () => { state.obStep = 2; showOnboarding(); };
    const refBtn = document.getElementById('dash-refresh-btn');
    if (refBtn) refBtn.onclick = async () => {
      await api('/api/v2/sources/refresh', { method: 'POST', body: '{}' });
      renderDashboard();
    };
    wireJobCardActions(document.getElementById('dash-jobs-list'), data.recommendedJobs);
  } catch (err) {
    container.innerHTML = `<div class="inline-error">${esc(err.message)}</div>`;
  }
}

// ==========================================
// 2. FIND JOBS
// ==========================================
async function renderFindJobs(refresh = false) {
  const container = document.getElementById('page-content');
  const f = state.filters;
  container.innerHTML = `
    <div class="page-header">
      <div>
        <h1>Find Jobs</h1>
        <p>Discover opportunities from permitted job sources in one place.</p>
      </div>
      <div style="display:flex; gap:8px; flex-wrap:wrap;">
        <button type="button" class="btn btn-outline" id="btn-add-manual-job">+ Add Job URL</button>
        <button type="button" class="btn btn-primary" id="btn-refresh-jobs">Refresh Sources</button>
      </div>
    </div>

    <div class="filter-bar">
      <div><label>Keywords / Title</label><input id="fj-q" value="${esc(f.q)}" placeholder="QA Engineer, Selenium, DevOps..."></div>
      <div><label>Location</label><input id="fj-loc" value="${esc(f.location)}" placeholder="Remote, India, Mohali..."></div>
      <div><label>Work Mode</label>
        <select id="fj-mode">
          <option value="all" ${f.workMode === 'all' ? 'selected' : ''}>All Modes</option>
          <option value="remote" ${f.workMode === 'remote' ? 'selected' : ''}>Remote</option>
          <option value="hybrid" ${f.workMode === 'hybrid' ? 'selected' : ''}>Hybrid</option>
          <option value="onsite" ${f.workMode === 'onsite' ? 'selected' : ''}>On-site</option>
        </select>
      </div>
      <div><label>Date Posted</label>
        <select id="fj-days">
          <option value="" ${!f.days ? 'selected' : ''}>Any time</option>
          <option value="1" ${f.days === '1' ? 'selected' : ''}>Last 24h</option>
          <option value="7" ${f.days === '7' ? 'selected' : ''}>Last 7 days</option>
          <option value="30" ${f.days === '30' ? 'selected' : ''}>Last 30 days</option>
        </select>
      </div>
      <div><label>Source</label>
        <select id="fj-provider">
          <option value="all" ${f.provider === 'all' ? 'selected' : ''}>All Sources</option>
          <option value="freehire" ${f.provider === 'freehire' ? 'selected' : ''}>FreeHire</option>
          <option value="remotive" ${f.provider === 'remotive' ? 'selected' : ''}>Remotive</option>
          <option value="arbeitnow" ${f.provider === 'arbeitnow' ? 'selected' : ''}>Arbeitnow</option>
          <option value="manual" ${f.provider === 'manual' ? 'selected' : ''}>Manual Import</option>
        </select>
      </div>
      <div><label>Sort By</label>
        <select id="fj-sort">
          <option value="recent" ${f.sort === 'recent' ? 'selected' : ''}>Most Recent</option>
          <option value="relevant" ${f.sort === 'relevant' ? 'selected' : ''}>Most Relevant</option>
          <option value="company" ${f.sort === 'company' ? 'selected' : ''}>Company Name</option>
        </select>
      </div>
      <div style="display:flex; align-items:flex-end;">
        <button type="button" class="btn btn-primary btn-full" id="fj-apply-filters">Search</button>
      </div>
    </div>

    <div id="fj-results" class="stack"><div class="card">Searching jobs...</div></div>
    <div id="fj-pagination" style="display:flex; justify-content:space-between; align-items:center; margin-top:16px;"></div>
  `;

  const applyFilters = (doRefresh = false, pageNum = 1) => {
    state.filters = {
      q: document.getElementById('fj-q').value.trim(),
      location: document.getElementById('fj-loc').value.trim(),
      workMode: document.getElementById('fj-mode').value,
      days: document.getElementById('fj-days').value,
      provider: document.getElementById('fj-provider').value,
      sort: document.getElementById('fj-sort').value,
      page: pageNum
    };
    renderFindJobs(doRefresh);
  };

  document.getElementById('fj-apply-filters').onclick = () => applyFilters(false, 1);
  document.getElementById('btn-refresh-jobs').onclick = () => applyFilters(true, 1);
  document.getElementById('btn-add-manual-job').onclick = openAddManualJobModal;

  try {
    const params = new URLSearchParams({
      q: f.q,
      location: f.location,
      workMode: f.workMode,
      days: f.days,
      provider: f.provider,
      sort: f.sort,
      page: String(f.page || 1),
      limit: '15',
      refresh: refresh ? '1' : '0'
    });
    const data = await api(`/api/v2/jobs/search?${params.toString()}`);
    state.jobs = data.jobs || [];
    state.pagination = data.pagination || { page: 1, total: 0, totalPages: 1 };

    const resultsEl = document.getElementById('fj-results');
    if (state.jobs.length === 0) {
      resultsEl.innerHTML = `
        <div class="empty-state">
          <h3>No jobs found yet</h3>
          <p>No jobs found yet. Try changing your filters or refreshing job sources.</p>
          <button type="button" class="btn btn-primary btn-sm" id="fj-empty-refresh">Refresh Job Sources</button>
        </div>
      `;
      document.getElementById('fj-empty-refresh').onclick = () => applyFilters(true, 1);
    } else {
      resultsEl.innerHTML = state.jobs.map(renderJobCard).join('');
      wireJobCardActions(resultsEl, state.jobs);
    }

    const pg = state.pagination;
    document.getElementById('fj-pagination').innerHTML = `
      <span style="font-size:13px; color:var(--text-muted);">Showing page ${pg.page} of ${pg.totalPages} (${pg.total} jobs)</span>
      <div style="display:flex; gap:8px;">
        <button type="button" class="btn btn-outline btn-sm" id="pg-prev" ${pg.page <= 1 ? 'disabled' : ''}>← Previous</button>
        <button type="button" class="btn btn-outline btn-sm" id="pg-next" ${pg.page >= pg.totalPages ? 'disabled' : ''}>Next →</button>
      </div>
    `;
    document.getElementById('pg-prev').onclick = () => applyFilters(false, pg.page - 1);
    document.getElementById('pg-next').onclick = () => applyFilters(false, pg.page + 1);
  } catch (err) {
    document.getElementById('fj-results').innerHTML = `<div class="inline-error">${esc(err.message)}</div>`;
  }
}

function openAddManualJobModal() {
  openModal(
    'Add Job Manually',
    `
      <p style="font-size:13px; color:var(--text-muted); margin-bottom:12px;">Import a job from LinkedIn, Indeed, Wellfound, or a company career page so you can tailor your CV and track the application.</p>
      <div class="form-row">
        <div class="form-group"><label>Job Title *</label><input id="mj-title" placeholder="e.g. Senior QA Engineer"></div>
        <div class="form-group"><label>Company *</label><input id="mj-company" placeholder="e.g. Razorpay"></div>
      </div>
      <div class="form-group"><label>Application URL *</label><input id="mj-url" placeholder="https://..."></div>
      <div class="form-row">
        <div class="form-group"><label>Location</label><input id="mj-loc" value="Remote"></div>
        <div class="form-group"><label>Work Mode</label><select id="mj-mode"><option value="remote">Remote</option><option value="hybrid">Hybrid</option><option value="onsite">On-site</option></select></div>
      </div>
      <div class="form-group"><label>Job Description</label><textarea id="mj-desc" rows="4" placeholder="Paste the job description here for accurate CV tailoring..."></textarea></div>
    `,
    `<button type="button" class="btn btn-outline" id="mj-cancel">Cancel</button><button type="button" class="btn btn-primary" id="mj-save">Save Job</button>`
  );
  document.getElementById('mj-cancel').onclick = closeModal;
  document.getElementById('mj-save').onclick = async () => {
    try {
      await api('/api/v2/jobs/manual', {
        method: 'POST',
        body: JSON.stringify({
          title: document.getElementById('mj-title').value.trim(),
          company: document.getElementById('mj-company').value.trim(),
          applyUrl: document.getElementById('mj-url').value.trim(),
          location: document.getElementById('mj-loc').value.trim(),
          workMode: document.getElementById('mj-mode').value,
          description: document.getElementById('mj-desc').value.trim()
        })
      });
      closeModal();
      toast('Job added!', 'success');
      renderFindJobs();
    } catch (err) {
      toast(err.message, 'error');
    }
  };
}

// ==========================================
// 3. SAVED JOBS
// ==========================================
async function renderSavedJobs() {
  const container = document.getElementById('page-content');
  try {
    const data = await api('/api/v2/saved-jobs');
    state.savedJobs = data.savedJobs || [];
    const jobs = state.savedJobs.map(s => ({ ...s.job, isSaved: true }));

    container.innerHTML = `
      <div class="page-header">
        <div><h1>Saved Jobs</h1><p>Your bookmarked opportunities ready for CV tailoring and applying.</p></div>
      </div>
      <div class="form-group" style="max-width:360px;">
        <input id="sj-search" placeholder="Filter saved jobs by title or company...">
      </div>
      <div id="sj-list" class="stack">
        ${jobs.length > 0 ? jobs.map(renderJobCard).join('') : `<div class="empty-state"><h3>No saved jobs yet</h3><p>Bookmark interesting roles from Find Jobs to review them here.</p><button type="button" class="btn btn-primary btn-sm" id="sj-go-find">Browse Jobs</button></div>`}
      </div>
    `;
    const goBtn = document.getElementById('sj-go-find');
    if (goBtn) goBtn.onclick = () => navigateTo('find-jobs');
    wireJobCardActions(document.getElementById('sj-list'), jobs);

    document.getElementById('sj-search').addEventListener('input', e => {
      const q = e.target.value.trim().toLowerCase();
      const filtered = jobs.filter(j => `${j.title} ${j.company} ${j.location}`.toLowerCase().includes(q));
      const listEl = document.getElementById('sj-list');
      listEl.innerHTML = filtered.length ? filtered.map(renderJobCard).join('') : '<div class="empty-state"><p>No saved jobs match your search.</p></div>';
      wireJobCardActions(listEl, filtered);
    });
  } catch (err) {
    container.innerHTML = `<div class="inline-error">${esc(err.message)}</div>`;
  }
}

// ==========================================
// 4. APPLIED JOBS
// ==========================================
async function renderAppliedJobs(statusFilter = 'all') {
  const container = document.getElementById('page-content');
  try {
    const data = await api(`/api/v2/applications?status=${encodeURIComponent(statusFilter)}`);
    state.applications = data.applications || [];

    container.innerHTML = `
      <div class="page-header">
        <div>
          <h1>Applied Jobs</h1>
          <p>After submitting an application on the employer's website, return here and mark it as applied.</p>
        </div>
        <select id="aj-status-filter" style="width:auto; min-width:180px;">
          <option value="all" ${statusFilter === 'all' ? 'selected' : ''}>All Statuses</option>
          ${APPLICATION_STATUSES.map(s => `<option value="${esc(s)}" ${statusFilter === s ? 'selected' : ''}>${esc(s)}</option>`).join('')}
        </select>
      </div>
      ${state.applications.length === 0 ? `
        <div class="empty-state">
          <h3>No applications recorded yet</h3>
          <p>After submitting an application on the employer's website, return here and mark it as applied.</p>
          <button type="button" class="btn btn-primary btn-sm" id="aj-find">Find Jobs to Apply</button>
        </div>
      ` : `
        <div class="table-wrap">
          <table>
            <thead>
              <tr><th>Job Title</th><th>Company</th><th>Applied Date</th><th>Status</th><th>Documents</th><th>Original URL</th></tr>
            </thead>
            <tbody>
              ${state.applications.map(app => `
                <tr>
                  <td><strong>${esc(app.jobTitle)}</strong>${app.notes ? `<div style="font-size:11.5px; color:var(--text-dim);">${esc(app.notes)}</div>` : ''}</td>
                  <td>${esc(app.company)}</td>
                  <td>${esc((app.appliedAt || '').slice(0, 10))}</td>
                  <td>
                    <select class="app-status-select" data-app-id="${esc(app.applicationId)}" style="width:auto; padding:5px 8px;">
                      ${APPLICATION_STATUSES.map(s => `<option value="${esc(s)}" ${app.status === s ? 'selected' : ''}>${esc(s)}</option>`).join('')}
                    </select>
                  </td>
                  <td>
                    ${app.cvDocId ? `<a href="/api/v2/documents/${encodeURIComponent(app.cvDocId)}/pdf" class="btn btn-outline btn-sm">CV PDF</a>` : '<span class="badge">—</span>'}
                    ${app.coverLetterDocId ? `<a href="/api/v2/documents/${encodeURIComponent(app.coverLetterDocId)}/pdf" class="btn btn-outline btn-sm">CL PDF</a>` : ''}
                  </td>
                  <td>${app.applicationUrl ? `<a href="${esc(app.applicationUrl)}" target="_blank" rel="noopener noreferrer" class="btn btn-ghost btn-sm">Open ↗</a>` : '—'}</td>
                </tr>
              `).join('')}
            </tbody>
          </table>
        </div>
      `}
    `;

    document.getElementById('aj-status-filter').onchange = e => renderAppliedJobs(e.target.value);
    const findBtn = document.getElementById('aj-find');
    if (findBtn) findBtn.onclick = () => navigateTo('find-jobs');
    container.querySelectorAll('.app-status-select').forEach(sel => {
      sel.addEventListener('change', async () => {
        try {
          await api(`/api/v2/applications/${encodeURIComponent(sel.dataset.appId)}`, {
            method: 'PATCH',
            body: JSON.stringify({ status: sel.value })
          });
          toast('Application status updated.', 'success');
        } catch (err) {
          toast(err.message, 'error');
        }
      });
    });
  } catch (err) {
    container.innerHTML = `<div class="inline-error">${esc(err.message)}</div>`;
  }
}

// ==========================================
// 5. MY RESUME
// ==========================================
async function renderMyResume() {
  const container = document.getElementById('page-content');
  try {
    const data = await api('/api/v2/resumes');
    state.resumes = data.resumes || [];

    container.innerHTML = `
      <div class="page-header">
        <div>
          <h1>My Resume</h1>
          <p>Manage your master resume and role-specific versions (e.g. QA, DevOps). Originals are never overwritten.</p>
        </div>
      </div>

      <div class="card" style="margin-bottom:20px;">
        <h3 style="font-size:15px; margin-bottom:12px;">Upload New Resume (PDF, DOCX, TXT)</h3>
        <div class="form-row">
          <div class="form-group"><label>Version Label</label><input id="mr-label" placeholder="e.g. Senior QA Master CV"></div>
          <div class="form-group"><label>Resume File</label><input type="file" id="mr-file" accept=".pdf,.docx,.txt,.md"></div>
        </div>
        <button type="button" class="btn btn-primary btn-sm" id="mr-upload-btn">Upload Master Resume</button>
      </div>

      <div class="stack">
        ${state.resumes.length === 0 ? `<div class="empty-state"><h3>No master resumes uploaded</h3><p>Upload your resume above to unlock tailored CV and Cover Letter generation.</p></div>` : state.resumes.map(r => `
          <div class="card">
            <div style="display:flex; justify-content:space-between; align-items:center; gap:10px; flex-wrap:wrap; margin-bottom:10px;">
              <div>
                <strong>${esc(r.label || r.fileName)}</strong>
                <div style="font-size:12px; color:var(--text-dim);">${esc(r.fileName)} • Uploaded ${esc((r.uploadedAt || '').slice(0, 10))}</div>
              </div>
              <div style="display:flex; gap:8px; align-items:center;">
                ${r.isMaster ? '<span class="badge badge-blue">Primary Master</span>' : `<button type="button" class="btn btn-outline btn-sm" data-set-master="${esc(r.resumeId)}">Set as Primary</button>`}
                <button type="button" class="btn btn-outline btn-sm" data-edit-res="${esc(r.resumeId)}">Edit Extracted Info</button>
                <button type="button" class="btn btn-danger btn-sm" data-del-res="${esc(r.resumeId)}">Delete</button>
              </div>
            </div>
            <div style="font-size:12.5px; color:var(--text-muted); margin-bottom:8px; display:flex; flex-wrap:wrap; gap:6px; align-items:center;">
              <strong>Skills:</strong>
              ${(r.skills || []).length
                ? (r.skills || []).map(s => `<span class="badge badge-slate">${esc(s)}</span>`).join('')
                : '<span style="color:var(--text-dim);">None detected yet</span>'}
            </div>
            ${r.extractedText
              ? `<div style="font-size:12.5px; color:var(--text-dim); background:var(--bg-subtle); padding:10px; border-radius:8px; max-height:140px; overflow-y:auto; white-space:pre-wrap;">${esc(r.extractedText)}</div>`
              : `<div style="font-size:12.5px; color:#92400e; background:#fffbeb; border:1px solid #fde68a; padding:10px 12px; border-radius:8px;">No selectable text was found in this file (image or scanned PDF). Click <strong>Edit Extracted Info</strong> to paste your resume text, or upload a text-based PDF, DOCX, or TXT.</div>`}
          </div>
        `).join('')}
      </div>
    `;

    async function extractPdfTextClientSide(file) {
      try {
        const pdfjs = await import('https://cdnjs.cloudflare.com/ajax/libs/pdf.js/4.4.168/pdf.min.mjs');
        pdfjs.GlobalWorkerOptions.workerSrc = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/4.4.168/pdf.worker.min.mjs';
        const data = new Uint8Array(await file.arrayBuffer());
        const doc = await pdfjs.getDocument({ data }).promise;
        const pages = [];
        for (let i = 1; i <= doc.numPages; i++) {
          const page = await doc.getPage(i);
          const content = await page.getTextContent();
          const line = content.items.map(it => it.str || '').join(' ').replace(/\s+/g, ' ').trim();
          if (line) pages.push(line);
        }
        return pages.join('\n\n').trim();
      } catch {
        return '';
      }
    }

    document.getElementById('mr-upload-btn').onclick = async () => {
      const btn = document.getElementById('mr-upload-btn');
      const file = document.getElementById('mr-file').files?.[0];
      if (!file) return toast('Select a file first.', 'error');
      const origLabel = btn.textContent;
      btn.disabled = true;
      btn.textContent = 'Extracting & Uploading...';
      try {
        const contentBase64 = await readFileAsBase64(file);
        const textContent = file.name.toLowerCase().endsWith('.pdf') ? await extractPdfTextClientSide(file) : '';
        const upRes = await api('/api/v2/resumes/upload', {
          method: 'POST',
          body: JSON.stringify({
            fileName: file.name,
            mimeType: file.type,
            label: document.getElementById('mr-label').value.trim() || file.name,
            contentBase64,
            textContent
          })
        });
        if (!upRes.resume?.extractedText) {
          toast("Uploaded, but no selectable text was found (scanned/image PDF). Click 'Edit Extracted Info' to paste your resume text.", 'error');
        } else {
          toast('Resume uploaded!', 'success');
        }
        renderMyResume();
      } catch (err) {
        toast(err.message, 'error');
      } finally {
        btn.disabled = false;
        btn.textContent = origLabel;
      }
    };

    container.querySelectorAll('[data-set-master]').forEach(btn => {
      btn.onclick = async () => {
        await api(`/api/v2/resumes/${encodeURIComponent(btn.dataset.setMaster)}`, {
          method: 'PATCH',
          body: JSON.stringify({ isMaster: true })
        });
        toast('Updated primary master resume.', 'success');
        renderMyResume();
      };
    });

    container.querySelectorAll('[data-edit-res]').forEach(btn => {
      btn.onclick = () => {
        const res = state.resumes.find(x => x.resumeId === btn.dataset.editRes);
        if (!res) return;
        openModal(
          `Edit Extracted Resume — ${res.label}`,
          `<div class="form-group"><label>Version Label</label><input id="er-label" value="${esc(res.label || '')}"></div>
           <div class="form-group"><label>Extracted Skills (comma-separated)</label><input id="er-skills" value="${esc((res.skills || []).join(', '))}"></div>
           <div class="form-group"><label>Extracted Text</label><textarea id="er-text" rows="10" placeholder="Paste your resume text here if the uploaded PDF was scanned or image-based...">${esc(res.extractedText || '')}</textarea></div>`,
          `<button type="button" class="btn btn-outline" id="er-cancel">Cancel</button><button type="button" class="btn btn-primary" id="er-save">Save Changes</button>`
        );
        document.getElementById('er-cancel').onclick = closeModal;
        document.getElementById('er-save').onclick = async () => {
          await api(`/api/v2/resumes/${encodeURIComponent(res.resumeId)}`, {
            method: 'PATCH',
            body: JSON.stringify({
              label: document.getElementById('er-label').value.trim(),
              skills: document.getElementById('er-skills').value.split(',').map(s => s.trim()).filter(Boolean),
              extractedText: document.getElementById('er-text').value
            })
          });
          closeModal();
          toast('Resume updated!', 'success');
          renderMyResume();
        };
      };
    });

    container.querySelectorAll('[data-del-res]').forEach(btn => {
      btn.onclick = () => {
        openModal(
          'Delete Resume',
          '<p>Are you sure you want to delete this resume version? This cannot be undone.</p>',
          `<button type="button" class="btn btn-outline" id="dr-cancel">Cancel</button><button type="button" class="btn btn-danger" id="dr-confirm">Delete Resume</button>`
        );
        document.getElementById('dr-cancel').onclick = closeModal;
        document.getElementById('dr-confirm').onclick = async () => {
          await api(`/api/v2/resumes/${encodeURIComponent(btn.dataset.delRes)}`, { method: 'DELETE' });
          closeModal();
          toast('Resume deleted.');
          renderMyResume();
        };
      };
    });
  } catch (err) {
    container.innerHTML = `<div class="inline-error">${esc(err.message)}</div>`;
  }
}

// ==========================================
// 6. CV & COVER LETTER STUDIO
// ==========================================
async function renderStudio() {
  const container = document.getElementById('page-content');
  const [resData, jobsData, docsData] = await Promise.all([
    api('/api/v2/resumes'),
    api('/api/v2/jobs/search?limit=30'),
    api('/api/v2/documents')
  ]);
  state.resumes = resData.resumes || [];
  const availableJobs = jobsData.jobs || [];
  state.documents = docsData.documents || [];

  if (!state.selectedJobForStudio && availableJobs.length > 0) {
    state.selectedJobForStudio = availableJobs[0];
  }
  const job = state.selectedJobForStudio;
  const cvDoc = state.activeStudioDocs.cv || state.documents.find(d => d.type === 'cv' && (!job || d.jobId === job.id));
  const clDoc = state.activeStudioDocs.cover_letter || state.documents.find(d => d.type === 'cover_letter' && (!job || d.jobId === job.id));
  state.activeStudioDocs = { cv: cvDoc || null, cover_letter: clDoc || null };

  container.innerHTML = `
    <div class="page-header">
      <div>
        <h1>CV &amp; Cover Letter Studio</h1>
        <p>Your master CV will be customized using the selected job description. Your original CV will remain unchanged.</p>
      </div>
    </div>

    <div class="studio-grid">
      <div class="card stack">
        <div class="form-group">
          <label>Selected Job</label>
          <select id="st-job-select">
            ${availableJobs.length ? availableJobs.map(j => `<option value="${esc(j.id)}" ${job?.id === j.id ? 'selected' : ''}>${esc(j.title || j.role)} — ${esc(j.company)}</option>`).join('') : '<option value="">No jobs available yet</option>'}
          </select>
        </div>
        <div class="form-group">
          <label>Selected Master Resume</label>
          <select id="st-resume-select">
            ${state.resumes.length ? state.resumes.map(r => `<option value="${esc(r.resumeId)}" ${r.isMaster ? 'selected' : ''}>${esc(r.label || r.fileName)}</option>`).join('') : '<option value="">Upload a resume in My Resume first</option>'}
          </select>
        </div>
        <div>
          <label>Job Description Summary</label>
          <div style="font-size:12.5px; color:var(--text-muted); background:var(--bg-subtle); padding:10px; border-radius:8px; max-height:170px; overflow-y:auto;">
            ${esc(job?.description || 'Select a job from Find Jobs to tailor your documents.')}
          </div>
        </div>
        <div class="stack" style="gap:8px;">
          <button type="button" class="btn btn-primary" id="st-gen-cv">Generate Tailored CV</button>
          <button type="button" class="btn btn-outline" id="st-gen-cl">Generate Cover Letter</button>
        </div>
        <div id="st-status" style="font-size:12.5px; color:var(--text-muted);"></div>
      </div>

      <div class="stack">
        <div class="card">
          <div style="display:flex; justify-content:space-between; align-items:center; gap:8px; flex-wrap:wrap; margin-bottom:10px;">
            <strong>Tailored CV Preview &amp; Editor</strong>
            <div style="display:flex; gap:6px; flex-wrap:wrap;">
              <button type="button" class="btn btn-outline btn-sm" id="st-save-cv" ${!cvDoc ? 'disabled' : ''}>Save Edits</button>
              <a class="btn btn-primary btn-sm ${!cvDoc ? 'disabled' : ''}" id="st-dl-cv" ${cvDoc ? `href="/api/v2/documents/${encodeURIComponent(cvDoc.docId)}/pdf"` : 'href="#" onclick="return false;"'}>Download PDF</a>
            </div>
          </div>
          <textarea id="st-cv-editor" class="doc-preview-area" placeholder="Click 'Generate Tailored CV' to create a job-specific ATS CV from your master resume...">${esc(cvDoc?.content || '')}</textarea>
        </div>

        <div class="card">
          <div style="display:flex; justify-content:space-between; align-items:center; gap:8px; flex-wrap:wrap; margin-bottom:10px;">
            <strong>Cover Letter Preview &amp; Editor</strong>
            <div style="display:flex; gap:6px; flex-wrap:wrap;">
              <button type="button" class="btn btn-outline btn-sm" id="st-save-cl" ${!clDoc ? 'disabled' : ''}>Save Edits</button>
              <a class="btn btn-primary btn-sm ${!clDoc ? 'disabled' : ''}" id="st-dl-cl" ${clDoc ? `href="/api/v2/documents/${encodeURIComponent(clDoc.docId)}/pdf"` : 'href="#" onclick="return false;"'}>Download PDF</a>
            </div>
          </div>
          <textarea id="st-cl-editor" class="doc-preview-area" style="min-height:280px;" placeholder="Click 'Generate Cover Letter' to draft a position-specific cover letter...">${esc(clDoc?.content || '')}</textarea>
        </div>
      </div>
    </div>
  `;

  document.getElementById('st-job-select').onchange = e => {
    state.selectedJobForStudio = availableJobs.find(j => j.id === e.target.value) || null;
    state.activeStudioDocs = { cv: null, cover_letter: null };
    renderStudio();
  };
  document.getElementById('st-gen-cv').onclick = () => triggerStudioGeneration('cv');
  document.getElementById('st-gen-cl').onclick = () => triggerStudioGeneration('cover_letter');
  document.getElementById('st-save-cv').onclick = () => saveStudioDoc('cv');
  document.getElementById('st-save-cl').onclick = () => saveStudioDoc('cover_letter');
}

async function triggerStudioGeneration(type) {
  const statusEl = document.getElementById('st-status');
  const job = state.selectedJobForStudio;
  const resumeId = document.getElementById('st-resume-select')?.value;
  if (!job) return toast('Please select a job first.', 'error');
  if (!resumeId) return toast('Please upload a master resume in My Resume first.', 'error');

  if (statusEl) statusEl.textContent = `Generating ${type === 'cv' ? 'tailored CV' : 'cover letter'}...`;
  try {
    const res = await api('/api/v2/documents/generate', {
      method: 'POST',
      body: JSON.stringify({ jobId: job.id, job, resumeId, type })
    });
    for (const doc of res.documents || []) {
      state.activeStudioDocs[doc.type] = doc;
    }
    toast(`${type === 'cv' ? 'Tailored CV' : 'Cover Letter'} generated!`, 'success');
    renderStudio();
  } catch (err) {
    if (statusEl) statusEl.textContent = `Error: ${err.message}`;
    toast(err.message, 'error');
  }
}

async function saveStudioDoc(type) {
  const doc = state.activeStudioDocs[type];
  if (!doc) return;
  const content = document.getElementById(type === 'cv' ? 'st-cv-editor' : 'st-cl-editor').value;
  try {
    const res = await api(`/api/v2/documents/${encodeURIComponent(doc.docId)}`, {
      method: 'PUT',
      body: JSON.stringify({ content })
    });
    state.activeStudioDocs[type] = res.document;
    toast('Document edits saved.', 'success');
  } catch (err) {
    toast(err.message, 'error');
  }
}

// ==========================================
// 7. MY PROFILE
// ==========================================
async function renderMyProfile() {
  const container = document.getElementById('page-content');
  const p = state.profile || {};
  container.innerHTML = `
    <div class="page-header">
      <div><h1>My Profile</h1><p>Your candidate profile is the single source of truth for job matching and document generation.</p></div>
    </div>
    <div class="card">
      <div class="form-row">
        <div class="form-group"><label>Full Name</label><input id="mp-name" value="${esc(p.fullName || '')}"></div>
        <div class="form-group"><label>Email</label><input id="mp-email" value="${esc(p.email || '')}"></div>
      </div>
      <div class="form-row">
        <div class="form-group"><label>Phone</label><input id="mp-phone" value="${esc(p.phone || '')}"></div>
        <div class="form-group"><label>Total Experience (Years)</label><input type="number" id="mp-exp" value="${esc(p.experienceYears || '')}"></div>
      </div>
      <div class="form-row">
        <div class="form-group"><label>Professional Headline</label><input id="mp-headline" value="${esc(p.headline || '')}"></div>
        <div class="form-group"><label>Current Role</label><input id="mp-role" value="${esc(p.currentRole || '')}"></div>
      </div>
      <div class="form-group"><label>Skills (comma-separated)</label><input id="mp-skills" value="${esc((p.skills || []).join(', '))}"></div>
      <div class="form-row">
        <div class="form-group"><label>LinkedIn URL</label><input id="mp-linkedin" value="${esc(p.linkedin || '')}"></div>
        <div class="form-group"><label>GitHub URL</label><input id="mp-github" value="${esc(p.github || '')}"></div>
      </div>
      <div class="form-group"><label>Portfolio URL</label><input id="mp-portfolio" value="${esc(p.portfolio || '')}"></div>
      <button type="button" class="btn btn-primary" id="mp-save">Save Profile</button>
    </div>
  `;
  document.getElementById('mp-save').onclick = async () => {
    try {
      await saveProfilePatch({
        fullName: document.getElementById('mp-name').value.trim(),
        email: document.getElementById('mp-email').value.trim(),
        phone: document.getElementById('mp-phone').value.trim(),
        experienceYears: document.getElementById('mp-exp').value ? Number(document.getElementById('mp-exp').value) : '',
        headline: document.getElementById('mp-headline').value.trim(),
        currentRole: document.getElementById('mp-role').value.trim(),
        skills: document.getElementById('mp-skills').value.split(',').map(s => s.trim()).filter(Boolean),
        linkedin: document.getElementById('mp-linkedin').value.trim(),
        github: document.getElementById('mp-github').value.trim(),
        portfolio: document.getElementById('mp-portfolio').value.trim()
      });
      updateUserHeader();
      toast('Profile saved!', 'success');
    } catch (err) {
      toast(err.message, 'error');
    }
  };
}

// ==========================================
// 8. JOB SOURCES
// ==========================================
async function renderJobSources() {
  const container = document.getElementById('page-content');
  try {
    const data = await api('/api/v2/sources');
    state.sources = data.sources || [];
    state.logs = data.logs || [];

    container.innerHTML = `
      <div class="page-header">
        <div>
          <h1>Job Sources</h1>
          <p>Permitted integrations and honest connection status. Restricted platforms are never faked as connected.</p>
        </div>
        <button type="button" class="btn btn-primary" id="js-refresh-all">Refresh All Sources</button>
      </div>

      <div class="table-wrap" style="margin-bottom:20px;">
        <table>
          <thead><tr><th>Source</th><th>Status</th><th>Last Scan</th><th>Details & Limitations</th></tr></thead>
          <tbody>
            ${state.sources.map(s => `
              <tr>
                <td><strong>${esc(s.name)}</strong></td>
                <td><span class="badge ${s.status === 'connected' ? 'badge-green' : s.status === 'restricted' ? 'badge-amber' : 'badge-red'}">${esc(s.status)}</span></td>
                <td>${s.lastScanAt ? esc(s.lastScanAt.slice(0, 16).replace('T', ' ')) : 'Not scanned yet'}</td>
                <td style="font-size:12.5px; color:var(--text-muted);">${esc(s.lastError || s.limitationNote || '')}</td>
              </tr>
            `).join('')}
          </tbody>
        </table>
      </div>

      <div class="card">
        <h3 style="font-size:15px; margin-bottom:10px;">Discovery Scan Logs</h3>
        ${state.logs.length ? state.logs.map(l => `
          <div style="font-size:12.5px; padding:8px 0; border-bottom:1px solid var(--border); color:var(--text-muted);">
            <strong>${esc(l.createdAt?.slice(0, 19).replace('T', ' '))}</strong> • Trigger: ${esc(l.trigger)} • Query: ${esc(l.query)} • Fetched: <strong>${l.totalFetched}</strong>
          </div>
        `).join('') : '<div class="popover-empty">No discovery scans recorded yet.</div>'}
      </div>
    `;

    document.getElementById('js-refresh-all').onclick = async () => {
      toast('Refreshing permitted job sources...');
      const res = await api('/api/v2/sources/refresh', { method: 'POST', body: '{}' });
      toast(`Discovered ${res.fetchedCount} jobs!`, 'success');
      renderJobSources();
    };
  } catch (err) {
    container.innerHTML = `<div class="inline-error">${esc(err.message)}</div>`;
  }
}

// ==========================================
// 9. SETTINGS
// ==========================================
async function renderSettings() {
  const container = document.getElementById('page-content');
  const prefs = state.profile?.preferences || {};
  const settings = state.profile?.settings || {};

  container.innerHTML = `
    <div class="page-header">
      <div><h1>Settings</h1><p>Configure job preferences, locations, notifications, and workspace theme.</p></div>
    </div>
    <div class="card stack">
      <div class="form-group"><label>Preferred Job Titles (comma-separated)</label><input id="set-titles" value="${esc((prefs.jobTitles || []).join(', '))}"></div>
      <div class="form-group"><label>Preferred Locations (comma-separated)</label><input id="set-locs" value="${esc((prefs.locations || []).join(', '))}"></div>
      <div class="form-row">
        <div class="form-group"><label>Work Modes (Remote, Hybrid, On-site)</label><input id="set-modes" value="${esc((prefs.workModes || []).join(', '))}"></div>
        <div class="form-group"><label>Theme</label>
          <select id="set-theme">
            <option value="light" ${settings.theme !== 'dark' ? 'selected' : ''}>Light (Default)</option>
            <option value="dark" ${settings.theme === 'dark' ? 'selected' : ''}>Dark</option>
          </select>
        </div>
      </div>
      <div class="form-row">
        <div class="form-group"><label>Min Experience (Years)</label><input type="number" id="set-exp-min" value="${esc(prefs.experienceMin ?? 0)}"></div>
        <div class="form-group"><label>Max Experience (Years)</label><input type="number" id="set-exp-max" value="${esc(prefs.experienceMax ?? 10)}"></div>
      </div>
      <div style="display:flex; gap:10px; flex-wrap:wrap;">
        <button type="button" class="btn btn-primary" id="set-save">Save Settings</button>
        <button type="button" class="btn btn-outline" id="set-reopen-ob">Resume Guided Onboarding</button>
      </div>
    </div>
  `;
  document.getElementById('set-save').onclick = async () => {
    const theme = document.getElementById('set-theme').value;
    await saveProfilePatch({
      preferences: {
        jobTitles: document.getElementById('set-titles').value.split(',').map(s => s.trim()).filter(Boolean),
        locations: document.getElementById('set-locs').value.split(',').map(s => s.trim()).filter(Boolean),
        workModes: document.getElementById('set-modes').value.split(',').map(s => s.trim()).filter(Boolean),
        experienceMin: Number(document.getElementById('set-exp-min').value || 0),
        experienceMax: Number(document.getElementById('set-exp-max').value || 10)
      },
      settings: { theme }
    });
    setTheme(theme);
    toast('Settings saved!', 'success');
  };
  document.getElementById('set-reopen-ob').onclick = () => { state.obStep = 1; showOnboarding(); };
}

// ==========================================
// 10. HELP & SUPPORT
// ==========================================
function renderHelp() {
  const container = document.getElementById('page-content');
  container.innerHTML = `
    <div class="page-header">
      <div><h1>Help &amp; Support</h1><p>Everything you need to know to run your job search smoothly in CareerPilot.</p></div>
      <button type="button" class="btn btn-outline" id="help-ob-btn">Restart Guided Onboarding</button>
    </div>
    <div class="stack">
      <div class="card">
        <h3 style="font-size:15px; margin-bottom:8px;">Core CareerPilot Workflow</h3>
        <p style="font-size:13.5px; color:var(--text-muted);">1. <strong>Find Jobs:</strong> Search permitted sources or import a job URL manually.<br>
        2. <strong>My Resume:</strong> Upload your master resume (never overwritten).<br>
        3. <strong>CV &amp; Cover Letter Studio:</strong> Generate, edit, and download ATS-friendly PDFs tailored to the selected job.<br>
        4. <strong>Apply &amp; Track:</strong> Click Apply Now to open the employer website, then return and click <em>Mark as Applied</em>.</p>
      </div>
      <div class="card">
        <h3 style="font-size:15px; margin-bottom:8px;">Why are some job boards marked Restricted?</h3>
        <p style="font-size:13.5px; color:var(--text-muted);">Platforms like LinkedIn, Indeed, and Wellfound prohibit automated scraping. Use <strong>+ Add Job URL</strong> on the Find Jobs page to import any external posting into CareerPilot for CV tailoring and tracking.</p>
      </div>
    </div>
  `;
  document.getElementById('help-ob-btn').onclick = () => { state.obStep = 1; showOnboarding(); };
}

// ==========================================
// GLOBAL EVENT LISTENERS
// ==========================================
async function handleDemoLogin() {
  try {
    const res = await api('/api/auth/demo', { method: 'POST', body: '{}' });
    state.user = res.user;
    await loadUserWorkspace();
    toast('Loaded Demo Workspace!', 'success');
  } catch (err) {
    toast(err.message, 'error');
  }
}

function bindGlobalEvents() {
  document.getElementById('btn-ob-skip-all').onclick = async () => {
    await saveProfilePatch({ onboarding: { step: state.obStep, completed: false, skipped: true } });
    showAppShell();
  };

  document.querySelectorAll('.nav-btn[data-page]').forEach(btn => {
    btn.addEventListener('click', () => navigateTo(btn.dataset.page));
  });

  document.getElementById('btn-open-sidebar').onclick = () => {
    document.getElementById('sidebar').classList.add('open');
    document.getElementById('mobile-backdrop').classList.add('open');
  };
  document.getElementById('btn-close-sidebar').onclick = () => {
    document.getElementById('sidebar').classList.remove('open');
    document.getElementById('mobile-backdrop').classList.remove('open');
  };
  document.getElementById('mobile-backdrop').onclick = () => {
    document.getElementById('sidebar').classList.remove('open');
    document.getElementById('mobile-backdrop').classList.remove('open');
  };

  document.getElementById('global-job-search').addEventListener('keydown', e => {
    if (e.key === 'Enter') {
      state.filters.q = e.target.value.trim();
      state.filters.page = 1;
      navigateTo('find-jobs');
    }
  });

  document.getElementById('btn-theme-toggle').onclick = async () => {
    const next = document.documentElement.getAttribute('data-theme') === 'dark' ? 'light' : 'dark';
    setTheme(next);
    if (state.user) {
      await saveProfilePatch({ settings: { ...(state.profile?.settings || {}), theme: next } }).catch(() => {});
    }
  };

  document.getElementById('btn-notifications').onclick = () => {
    const m = document.getElementById('notif-menu');
    m.style.display = m.style.display === 'none' ? 'block' : 'none';
  };
  document.getElementById('btn-user-menu').onclick = () => {
    const m = document.getElementById('user-menu');
    m.style.display = m.style.display === 'none' ? 'block' : 'none';
  };
  document.querySelectorAll('.menu-item[data-nav]').forEach(btn => {
    btn.onclick = () => {
      document.getElementById('user-menu').style.display = 'none';
      navigateTo(btn.dataset.nav);
    };
  });
  document.getElementById('btn-resume-onboarding').onclick = () => {
    document.getElementById('user-menu').style.display = 'none';
    state.obStep = 1;
    showOnboarding();
  };

  document.getElementById('btn-modal-close').onclick = closeModal;
  document.getElementById('modal-backdrop').addEventListener('click', e => {
    if (e.target.id === 'modal-backdrop') closeModal();
  });
}

document.addEventListener('DOMContentLoaded', init);
