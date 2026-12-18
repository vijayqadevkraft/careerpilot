import { callLlm, isLlmConfigured } from './llm_client.js';
import { extractSkillsFromText } from './resume_manager.js';

function computeMatchDetails(resumeSkills = [], profileSkills = [], jobText = '') {
  const candidateSkills = Array.from(new Set([...(resumeSkills || []), ...(profileSkills || [])].filter(Boolean)));
  const jobLower = String(jobText || '').toLowerCase();
  const jobSkills = extractSkillsFromText(jobText);

  const matchedSkills = candidateSkills.filter(s => jobLower.includes(s.toLowerCase()));
  const missingSkills = jobSkills.filter(
    js => !candidateSkills.some(cs => cs.toLowerCase() === js.toLowerCase())
  );

  const denominator = Math.max(jobSkills.length, matchedSkills.length, 1);
  const fitScore = jobSkills.length > 0
    ? Math.min(100, Math.max(25, Math.round((matchedSkills.length / denominator) * 100)))
    : (matchedSkills.length > 0 ? 75 : 50);

  return { candidateSkills, matchedSkills, missingSkills, jobSkills, fitScore };
}

function buildDeterministicCv({ profile, masterResume, job, match }) {
  const name = profile?.fullName || profile?.name || 'Candidate';
  const headline = profile?.headline || profile?.currentRole || 'Software Professional';
  const contactParts = [
    profile?.email,
    profile?.phone,
    profile?.location,
    profile?.linkedin,
    profile?.github
  ].filter(Boolean);

  const expYears = profile?.experienceYears ? `${profile.experienceYears}+ years` : '';
  const summarySkills = (match.matchedSkills.length > 0 ? match.matchedSkills : match.candidateSkills).slice(0, 6);

  const lines = [];
  lines.push('PROFESSIONAL SUMMARY');
  lines.push(
    `${headline}${expYears ? ` with ${expYears} of experience` : ''}${summarySkills.length ? ` specializing in ${summarySkills.join(', ')}` : ''}. Applying for ${job.title || job.role} at ${job.company}.`
  );
  lines.push('');

  lines.push('RELEVANT SKILLS');
  const prioritizedSkills = [
    ...match.matchedSkills,
    ...match.candidateSkills.filter(s => !match.matchedSkills.includes(s))
  ].slice(0, 18);
  lines.push(prioritizedSkills.length > 0 ? prioritizedSkills.join(' | ') : 'Add skills in My Profile or upload a master resume.');
  lines.push('');

  if (Array.isArray(profile?.employmentHistory) && profile.employmentHistory.length > 0) {
    lines.push('PROFESSIONAL EXPERIENCE');
    for (const exp of profile.employmentHistory) {
      const roleLine = [exp.role, exp.company, exp.duration || exp.dates].filter(Boolean).join(' - ');
      if (roleLine) lines.push(roleLine);
      if (exp.highlights) {
        for (const h of String(exp.highlights).split(/\r?\n/).filter(Boolean)) {
          lines.push(`- ${h.replace(/^[-*]\s*/, '')}`);
        }
      }
      lines.push('');
    }
  } else if (masterResume?.extractedText) {
    lines.push('MASTER RESUME EXPERIENCE & DETAILS');
    const cleanBody = masterResume.extractedText
      .split(/\r?\n/)
      .map(l => l.trim())
      .filter(Boolean)
      .slice(0, 45);
    lines.push(...cleanBody);
    lines.push('');
  }

  if (Array.isArray(profile?.education) && profile.education.length > 0) {
    lines.push('EDUCATION');
    for (const edu of profile.education) {
      const eduLine = [edu.degree, edu.institution, edu.year].filter(Boolean).join(' - ');
      if (eduLine) lines.push(`- ${eduLine}`);
    }
    lines.push('');
  }

  return {
    title: name,
    subtitle: contactParts.join('  |  '),
    content: lines.join('\n').trim()
  };
}

function buildDeterministicCoverLetter({ profile, masterResume, job, match }) {
  const name = profile?.fullName || profile?.name || 'Candidate';
  const contactParts = [profile?.email, profile?.phone, profile?.location].filter(Boolean);
  const role = job.title || job.role || 'the open position';
  const company = job.company || 'your organization';
  const expText = profile?.experienceYears ? `${profile.experienceYears}+ years of experience` : 'relevant hands-on experience';
  const currentRole = profile?.currentRole || profile?.headline || 'my recent roles';
  const matched = match.matchedSkills.slice(0, 6);

  const paragraphs = [
    `Date: ${new Date().toISOString().slice(0, 10)}`,
    `To: Hiring Team, ${company}`,
    `Subject: Application for ${role}`,
    '',
    `Dear ${company} Hiring Team,`,
    '',
    `I am writing to express my interest in the ${role} position at ${company}. With ${expText} in ${currentRole}, I have worked extensively on projects that align with the core requirements of this role.`,
    '',
    matched.length > 0
      ? `In my background, I have direct experience with ${matched.join(', ')}. My master resume (${masterResume?.label || masterResume?.fileName || 'on file'}) details how I have applied these capabilities to deliver reliable, high-quality engineering outcomes.`
      : `My master resume (${masterResume?.label || masterResume?.fileName || 'on file'}) outlines my technical background, project delivery, and problem-solving experience relevant to ${role}.`,
    '',
    `I would welcome the opportunity to discuss how my verified experience can contribute to ${company}'s goals. Thank you for your time and consideration.`,
    '',
    'Sincerely,',
    name
  ];

  return {
    title: `${name} - Cover Letter`,
    subtitle: contactParts.join('  |  '),
    content: paragraphs.join('\n')
  };
}

export async function generateTailoredCv({ profile, masterResume, job }) {
  const jobText = `${job.title || job.role || ''} ${job.description || job.notes || ''}`;
  const match = computeMatchDetails(masterResume?.skills, profile?.skills, jobText);
  const base = buildDeterministicCv({ profile, masterResume, job, match });

  if (isLlmConfigured()) {
    const prompt = [
      'Tailor the presentation of this candidate CV for the target job description.',
      'STRICT RULES: Never invent employers, job titles, employment dates, certifications, skills, or achievements.',
      'Only reorganize and highlight facts present in the Master Resume and Candidate Profile.',
      `Target Role: ${job.title || job.role} at ${job.company}`,
      `Job Description: ${(job.description || job.notes || '').slice(0, 2500)}`,
      `Candidate Profile: ${JSON.stringify({
        fullName: profile?.fullName || profile?.name,
        headline: profile?.headline,
        experienceYears: profile?.experienceYears,
        currentRole: profile?.currentRole,
        skills: profile?.skills || []
      })}`,
      `Master Resume Text:\n${(masterResume?.extractedText || '').slice(0, 4000)}`,
      'Return plain text with ALL CAPS section headings (PROFESSIONAL SUMMARY, RELEVANT SKILLS, PROFESSIONAL EXPERIENCE, EDUCATION) and "- " bullets.'
    ].join('\n\n');

    const llmText = await callLlm({ prompt, expectJson: false, timeoutMs: 12000 });
    if (llmText && llmText.length > 150) {
      return {
        ...base,
        content: llmText.trim(),
        matchedSkills: match.matchedSkills,
        missingSkills: match.missingSkills,
        fitScore: match.fitScore,
        generatedBy: 'llm'
      };
    }
  }

  return {
    ...base,
    matchedSkills: match.matchedSkills,
    missingSkills: match.missingSkills,
    fitScore: match.fitScore,
    generatedBy: 'evidence-based'
  };
}

export async function generateTailoredCoverLetter({ profile, masterResume, job }) {
  const jobText = `${job.title || job.role || ''} ${job.description || job.notes || ''}`;
  const match = computeMatchDetails(masterResume?.skills, profile?.skills, jobText);
  const base = buildDeterministicCoverLetter({ profile, masterResume, job, match });

  if (isLlmConfigured()) {
    const prompt = [
      'Write a concise, professional, job-specific cover letter.',
      'STRICT RULES: Never invent experience, employers, dates, skills, or achievements not present in the Candidate Profile or Master Resume.',
      'Avoid generic filler.',
      `Company: ${job.company}`,
      `Role: ${job.title || job.role}`,
      `Job Description: ${(job.description || job.notes || '').slice(0, 2500)}`,
      `Candidate Profile: ${JSON.stringify({
        fullName: profile?.fullName || profile?.name,
        headline: profile?.headline,
        experienceYears: profile?.experienceYears,
        currentRole: profile?.currentRole,
        matchedSkills: match.matchedSkills
      })}`,
      `Master Resume Excerpt:\n${(masterResume?.extractedText || '').slice(0, 2500)}`,
      'Return plain text cover letter.'
    ].join('\n\n');

    const llmText = await callLlm({ prompt, expectJson: false, timeoutMs: 12000 });
    if (llmText && llmText.length > 120) {
      return {
        ...base,
        content: llmText.trim(),
        matchedSkills: match.matchedSkills,
        missingSkills: match.missingSkills,
        fitScore: match.fitScore,
        generatedBy: 'llm'
      };
    }
  }

  return {
    ...base,
    matchedSkills: match.matchedSkills,
    missingSkills: match.missingSkills,
    fitScore: match.fitScore,
    generatedBy: 'evidence-based'
  };
}
