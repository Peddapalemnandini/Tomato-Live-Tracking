const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');
const env = process.env;
const cfg = {
  jwt: env.JWT_SECRET || crypto.randomBytes(32).toString('hex'),
  webhook: env.WEBHOOK_SECRET || 'whsec_aiopen_r2_test',
  eval: env.EVAL_ENABLED === 'true',
  offerMs: +env.OFFER_TTL_MS || 30000,
  offlineMs: +env.OFFLINE_MS || 60000,
  radiusKm: +env.RADIUS_KM || 5,
  adminPassword: env.ADMIN_PASSWORD,
};
class ApiError extends Error { constructor(status, code, msg) { super(msg); this.status = status; this.code = code; } }
const fail = (s, c, m) => { throw new ApiError(s, c, m); };
const uid = p => p + '_' + crypto.randomBytes(8).toString('hex');
const hmac = (k, d, enc) => crypto.createHmac('sha256', k).update(d).digest(enc);
const same = (a, b) => a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));
const b64 = o => Buffer.from(JSON.stringify(o)).toString('base64url');
function sign(user) {
  const head = b64({ alg: 'HS256', typ: 'JWT' }) + '.' + b64({ sub: user.id, role: user.role, exp: Math.floor(Date.now() / 1000) + 86400 });
  return head + '.' + hmac(cfg.jwt, head, 'base64url');
}
function verify(token = '') {
  const [h, p, s] = token.split('.');
  if (!s || !same(s, hmac(cfg.jwt, `${h}.${p}`, 'base64url'))) fail(401, 'UNAUTHORIZED', 'Missing or invalid token');
  const c = JSON.parse(Buffer.from(p, 'base64url'));
  if (c.exp * 1000 < Date.now()) fail(401, 'TOKEN_EXPIRED', 'Token expired');
  return c;
}
const point = o => {
  if (!o || typeof o.lat !== 'number' || typeof o.lng !== 'number' || Math.abs(o.lat) > 90 || Math.abs(o.lng) > 180)
    fail(400, 'VALIDATION_ERROR', 'lat and lng must be valid numbers');
  return { lat: o.lat, lng: o.lng };
};

// State lives in memory; durable records are written through to SQLite.
const sql = new DatabaseSync(env.DB_PATH || 'tomato.db');
sql.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; CREATE TABLE IF NOT EXISTS kv(kind TEXT, id TEXT, json TEXT, PRIMARY KEY(kind,id))');
const upsert = sql.prepare('INSERT OR REPLACE INTO kv VALUES(?,?,?)');
const db = { users: new Map(), orders: new Map(), offers: new Map(), idem: new Map(), events: new Map() };
for (const r of sql.prepare('SELECT * FROM kv').all()) db[r.kind].set(r.id, JSON.parse(r.json));
const save = (kind, obj) => { db[kind].set(obj.id, obj); upsert.run(kind, obj.id, JSON.stringify(obj)); return obj; };

module.exports = { cfg, ApiError, fail, uid, hmac, same, sign, verify, point, db, save };
