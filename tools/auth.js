import crypto from 'node:crypto';

const SESSION_COOKIE_NAME = 'cp_session';
const SESSION_TTL_SECONDS = 7 * 24 * 60 * 60; // 7 days

function getSessionSecret() {
  const configured = (process.env.SESSION_SECRET || process.env.CAREERPILOT_API_TOKEN || '').trim();
  if (configured) return configured;
  if (process.env.VERCEL === '1' || process.env.NODE_ENV === 'production') {
    throw new Error('SESSION_SECRET environment variable is required in production.');
  }
  return 'careerpilot-local-dev-secret-do-not-use-in-prod';
}

export function hashPassword(password) {
  if (!password || typeof password !== 'string' || password.length < 6) {
    throw new Error('Password must be at least 6 characters.');
  }
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

export function verifyPassword(password, stored) {
  if (!password || !stored || !stored.includes(':')) return false;
  const [salt, keyHex] = stored.split(':');
  if (!salt || !keyHex) return false;
  try {
    const keyBuf = Buffer.from(keyHex, 'hex');
    const derived = crypto.scryptSync(password, salt, 64);
    if (keyBuf.length !== derived.length) return false;
    return crypto.timingSafeEqual(keyBuf, derived);
  } catch {
    return false;
  }
}

export function signSessionToken(user) {
  const secret = getSessionSecret();
  const payload = {
    userId: user.userId,
    email: user.email,
    name: user.name || '',
    isDemo: Boolean(user.isDemo),
    exp: Math.floor(Date.now() / 1000) + SESSION_TTL_SECONDS
  };
  const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = crypto.createHmac('sha256', secret).update(encoded).digest('base64url');
  return `${encoded}.${sig}`;
}

export function verifySessionToken(token) {
  if (!token || typeof token !== 'string' || !token.includes('.')) return null;
  try {
    const secret = getSessionSecret();
    const [encoded, sig] = token.split('.');
    if (!encoded || !sig) return null;
    const expectedSig = crypto.createHmac('sha256', secret).update(encoded).digest('base64url');
    const sigBuf = Buffer.from(sig, 'utf8');
    const expBuf = Buffer.from(expectedSig, 'utf8');
    if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
      return null;
    }
    const payload = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8'));
    if (!payload?.userId || !payload?.exp || payload.exp < Math.floor(Date.now() / 1000)) {
      return null;
    }
    return payload;
  } catch {
    return null;
  }
}

export function parseCookies(req) {
  const header = req.headers?.cookie || '';
  const out = {};
  if (!header) return out;
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    if (k) {
      try {
        out[k] = decodeURIComponent(v);
      } catch {
        out[k] = v;
      }
    }
  }
  return out;
}

export function buildSessionCookie(token, maxAgeSec = SESSION_TTL_SECONDS) {
  const parts = [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${maxAgeSec}`
  ];
  if (process.env.VERCEL === '1' || process.env.NODE_ENV === 'production') {
    parts.push('Secure');
  }
  return parts.join('; ');
}

export function clearSessionCookie() {
  return buildSessionCookie('', 0);
}

export function extractAuthToken(req) {
  const authHeader = req.headers?.authorization || '';
  if (authHeader.startsWith('Bearer ')) {
    const bearer = authHeader.slice(7).trim();
    if (bearer) return bearer;
  }
  const cookies = parseCookies(req);
  return cookies[SESSION_COOKIE_NAME] || null;
}

export function getOrCreateOpenWorkspace(req) {
  const existing = authenticateRequest(req);
  if (existing) {
    return { user: existing, setCookie: null };
  }
  const guestUser = {
    userId: `usr_open_${crypto.randomBytes(8).toString('hex')}`,
    email: '',
    name: 'Guest',
    isDemo: false
  };
  const token = signSessionToken(guestUser);
  return { user: guestUser, setCookie: buildSessionCookie(token) };
}

export function authenticateRequest(req) {
  const token = extractAuthToken(req);
  if (token) {
    const user = verifySessionToken(token);
    if (user) return user;
  }

  // Optional machine-to-machine API token (only when explicitly configured AND provided)
  const apiToken = (process.env.CAREERPILOT_API_TOKEN || '').trim();
  if (apiToken) {
    const headerToken = (req.headers?.['x-careerpilot-token'] || '').trim();
    const bearer = (req.headers?.authorization || '').startsWith('Bearer ')
      ? req.headers.authorization.slice(7).trim()
      : '';
    if (headerToken === apiToken || bearer === apiToken) {
      return { userId: 'api-service', email: 'service@careerpilot.local', name: 'API Service', isService: true };
    }
  }

  return null;
}
