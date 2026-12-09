const crypto = require('crypto');
const { db, getSetting } = require('./db');

const COOKIE_NAME = 'cs_oe2_token';
const TOKEN_TTL_MS = 1000 * 60 * 60 * 18; // 18 horas

function getAuthSecret() {
  return process.env.AUTH_SECRET || getSetting('auth_secret', 'fallback-oe2-secret');
}

function base64UrlEncode(input) {
  return Buffer.from(input).toString('base64url');
}

function base64UrlDecode(str) {
  return Buffer.from(str, 'base64url').toString('utf8');
}

function signToken(user) {
  const payload = {
    u: user.username,
    r: user.role,
    exp: Date.now() + TOKEN_TTL_MS,
  };
  const encoded = base64UrlEncode(JSON.stringify(payload));
  const sig = crypto.createHmac('sha256', getAuthSecret()).update(encoded).digest('base64url');
  return `${encoded}.${sig}`;
}

function verifyToken(token) {
  if (!token || typeof token !== 'string' || !token.includes('.')) return null;
  const [encoded, sig] = token.split('.');
  const expected = crypto.createHmac('sha256', getAuthSecret()).update(encoded).digest('base64url');
  const sigBuf = Buffer.from(sig);
  const expBuf = Buffer.from(expected);
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    return null;
  }
  try {
    const payload = JSON.parse(base64UrlDecode(encoded));
    if (!payload || !payload.u || payload.exp < Date.now()) return null;
    return payload;
  } catch {
    return null;
  }
}

function parseCookies(cookieHeader) {
  const cookies = {};
  if (!cookieHeader) return cookies;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    cookies[k] = decodeURIComponent(v);
  }
  return cookies;
}

function extractToken(req) {
  const authHeader = req.headers.authorization || '';
  if (authHeader.startsWith('Bearer ')) {
    return authHeader.slice(7).trim();
  }
  const cookies = parseCookies(req.headers.cookie);
  return cookies[COOKIE_NAME] || null;
}

function requireAuth(req, res, next) {
  const token = extractToken(req);
  const payload = verifyToken(token);
  if (!payload) {
    return res.status(401).json({ error: 'Sesión no válida o expirada' });
  }
  const user = db.prepare(`
    SELECT username, full_name, initials, role, kobo_code, active
    FROM users WHERE username = ?
  `).get(payload.u);

  if (!user || !user.active) {
    return res.status(401).json({ error: 'Usuario inactivo o no encontrado' });
  }

  db.prepare('UPDATE users SET last_seen_at = ? WHERE username = ?').run(
    new Date().toISOString(),
    user.username
  );

  req.user = user;
  next();
}

function requireSupervisor(req, res, next) {
  if (!req.user || req.user.role !== 'supervisor') {
    return res.status(403).json({ error: 'Acceso restringido al supervisor' });
  }
  next();
}

module.exports = {
  COOKIE_NAME,
  signToken,
  verifyToken,
  requireAuth,
  requireSupervisor,
};
