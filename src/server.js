const http = require('node:http');
const crypto = require('node:crypto');
const { cfg, ApiError, fail, uid, hmac, same, sign, verify, point, db, save } = require('./core');
const geo = require('./geo');
const orders = require('./orders');
const support = require('./support');
const openapi = require('./openapi');
const page = require('node:fs').readFileSync(require('node:path').join(__dirname, '../public/index.html'), 'utf8');

const ROLES = ['customer', 'restaurant', 'rider'];
function newUser(role, extra = {}) { return save('users', { id: uid(role.slice(0, 3)), role, ...extra }); }
const hash = (pw, salt) => crypto.scryptSync(pw, salt, 32).toString('hex');
const getOrder = id => db.orders.get(id) || fail(404, 'NOT_FOUND', 'Order not found');
function canSee(o, u) {
  if (u.role !== 'admin' && ![o.customer_id, o.restaurant_id, o.rider_id].includes(u.sub)) fail(403, 'FORBIDDEN', 'Not your order');
  return o;
}
const self = (u, id) => { if (u.role !== 'admin' && u.sub !== id) fail(403, 'FORBIDDEN', 'Not your rider account'); };

function createOrder({ user, body, req }) {
  const key = req.headers['idempotency-key'];
  if (!key || key.length > 200) fail(400, 'IDEMPOTENCY_KEY_REQUIRED', 'Send an Idempotency-Key header');
  const id = `${user.sub}:${key}`, fp = crypto.createHash('sha256').update(JSON.stringify(body)).digest('hex');
  const seen = db.idem.get(id);
  if (seen) {
    if (seen.fp !== fp) fail(409, 'IDEMPOTENCY_CONFLICT', 'Key reused with a different body');
    return [201, orders.view(db.orders.get(seen.order_id))];
  }
  const rest = db.users.get(body.restaurant_id);
  if (rest?.role !== 'restaurant') fail(400, 'VALIDATION_ERROR', 'Unknown restaurant_id');
  const items = body.items ?? [];
  if (!Array.isArray(items) || items.some(i => !i || (i.qty !== undefined && !(Number.isInteger(i.qty) && i.qty > 0)) || (i.price !== undefined && !(i.price >= 0))))
    fail(400, 'VALIDATION_ERROR', 'Invalid items');
  const total = body.total ?? items.reduce((s, i) => s + (i.price || 0) * (i.qty || 1), 0);
  if (!Number.isFinite(total) || total <= 0) fail(400, 'VALIDATION_ERROR', 'total (or priced items) must be positive');
  const drop = point(body.delivery_location ?? db.users.get(user.sub).location);
  const o = save('orders', { id: uid('ord'), customer_id: user.sub, restaurant_id: rest.id, rider_id: null, items, total, status: 'PLACED',
    payment_status: 'PENDING', pickup: rest.location, drop, tried: [], created_at: Date.now(), history: [{ status: 'PLACED', at: Date.now() }] });
  save('idem', { id, fp, order_id: o.id });
  return [201, orders.view(o)];
}

function webhook({ req, raw, body }) {
  const h = Object.fromEntries(String(req.headers['x-signature'] || '').split(',').map(p => p.split('=')));
  const t = Number(h.t);
  if (!t || !h.v1 || !same(h.v1, hmac(cfg.webhook, `${h.t}.${raw}`, 'hex'))) fail(401, 'BAD_SIGNATURE', 'Invalid signature');
  if (Math.abs(Date.now() / 1000 - t) > 300) fail(401, 'STALE_SIGNATURE', 'Timestamp outside 5 minute window');
  if (typeof body.id !== 'string' || body.type !== 'payment.succeeded') fail(400, 'VALIDATION_ERROR', 'Unsupported event');
  if (db.events.has(body.id)) return { received: true, duplicate: true };
  const o = getOrder(body.data?.order_id);
  if (body.data.amount !== o.total) fail(422, 'AMOUNT_MISMATCH', 'Amount does not match order total');
  if (o.payment_status === 'PENDING') { o.payment_status = o.status === 'CANCELLED' ? 'REFUND_DUE' : 'PAID'; save('orders', o); }
  save('events', { id: body.id, at: Date.now() });
  return { received: true, duplicate: false };
}

function actors({ body }) {
  if (!cfg.eval) fail(404, 'NOT_FOUND', 'Not found');
  const near = point(body.near), cap = body.rider_capacity ?? 2;
  if (!Number.isInteger(cap) || cap < 1) fail(400, 'VALIDATION_ERROR', 'Bad rider_capacity');
  const make = (role, n = 0) => {
    if (!Number.isInteger(n) || n < 0 || n > 1000) fail(400, 'VALIDATION_ERROR', 'Counts must be 0-1000');
    return Array.from({ length: n }, () => {
      const jitter = () => (Math.random() - 0.5) * 0.02;
      const u = newUser(role, role === 'rider' ? { capacity: cap } : { location: { lat: near.lat + jitter(), lng: near.lng + jitter() } });
      return { id: u.id, token: sign(u), ...(role === 'rider' && { capacity: cap }) };
    });
  };
  return { riders: make('rider', body.riders), restaurants: make('restaurant', body.restaurants), customers: make('customer', body.customers) };
}

// [method, path, roles (null = public), handler]
const routes = [
  ['POST', '/api/auth/register', null, ({ body }) => {
    const { email, password, role } = body;
    if (!ROLES.includes(role) || typeof email !== 'string' || !email.includes('@') || typeof password !== 'string' || password.length < 8)
      fail(400, 'VALIDATION_ERROR', 'email, password (8+) and role are required');
    if ([...db.users.values()].some(u => u.email === email)) fail(409, 'EMAIL_TAKEN', 'Email already registered');
    const salt = uid('s');
    const extra = role === 'rider' ? { capacity: 2 } : { location: point(body.location) };
    const u = newUser(role, { email, salt, password: hash(password, salt), ...extra });
    return [201, { id: u.id, role, token: sign(u) }];
  }],
  ['POST', '/api/auth/login', null, ({ body }) => {
    if (cfg.adminPassword && body.email === 'admin' && body.password === cfg.adminPassword) return { token: sign({ id: 'admin', role: 'admin' }) };
    const u = [...db.users.values()].find(u => u.email && u.email === body.email);
    if (!u || typeof body.password !== 'string' || !same(u.password, hash(body.password, u.salt))) fail(401, 'UNAUTHORIZED', 'Wrong credentials');
    return { id: u.id, role: u.role, token: sign(u) };
  }],
  ['POST', '/api/eval/actors', null, actors],
  ['POST', '/api/orders', ['customer'], createOrder],
  ['GET', '/api/orders/:id', ROLES, ({ user, p }) => orders.view(canSee(getOrder(p.id), user))],
  ['POST', '/api/orders/:id/status', ROLES, ({ user, p, body }) => orders.transition(getOrder(p.id), body.status, user)],
  ['GET', '/api/orders/:id/track', ROLES, ({ user, p, res }) => {
    const o = canSee(getOrder(p.id), user);
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', 'x-accel-buffering': 'no' });
    res.write(`event: snapshot\ndata: ${JSON.stringify(orders.view(o))}\n\n`);
    if (['DELIVERED', 'CANCELLED'].includes(o.status)) return void res.end();
    if (!orders.subs.has(o.id)) orders.subs.set(o.id, new Set());
    orders.subs.get(o.id).add(res);
    const beat = setInterval(() => res.write(': ping\n\n'), 15000);
    res.on('close', () => { clearInterval(beat); orders.subs.get(o.id)?.delete(res); });
  }],
  ['POST', '/api/riders/:id/location', ['rider'], ({ user, p, body }) => {
    self(user, p.id);
    if (db.users.get(p.id)?.role !== 'rider') fail(404, 'NOT_FOUND', 'Rider not found');
    geo.ping(p.id, point(body));
    orders.moved(p.id);
    return { ok: true };
  }],
  ['GET', '/api/riders/:id/offers', ['rider'], ({ user, p }) => { self(user, p.id); return { offers: orders.offersFor(p.id) }; }],
  ['POST', '/api/riders/:id/offers/:offerId/accept', ['rider'], ({ user, p }) => { self(user, p.id); return orders.accept(p.id, p.offerId); }],
  ['POST', '/api/payments/webhook', null, webhook],
  ['POST', '/api/support/ask', ['customer'], ({ user, body }) => support.ask(user, body)],
  ['GET', '/api/ops/delays', [], () => ({ delays: [...db.orders.values()].filter(o => !['DELIVERED', 'CANCELLED'].includes(o.status)).map(support.facts).filter(f => f.delay_reason !== 'ON_TIME') })],
].map(([method, path, roles, fn]) => ({ method, path, roles, fn, re: new RegExp('^' + path.replace(/:(\w+)/g, '(?<$1>[^/]+)') + '$') }));

const buckets = new Map(); // rate limit: 50 requests/second per token or IP
function limit(k) {
  const now = Math.floor(Date.now() / 1000), b = buckets.get(k);
  if (!b || b.now !== now) return void buckets.set(k, { now, n: 1 });
  if (++b.n > (+process.env.RATE_LIMIT || 50)) fail(429, 'RATE_LIMITED', 'Too many requests');
}
const send = (res, status, data, type = 'application/json') => { res.writeHead(status, { 'content-type': type }); res.end(typeof data === 'string' ? data : JSON.stringify(data)); };

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://x');
    if (url.pathname === '/') return send(res, 200, openapi.html, 'text/html');
    if (url.pathname === '/demo') return send(res, 200, page, 'text/html; charset=utf-8');
    if (url.pathname === '/docs') return send(res, 200, openapi.html, 'text/html');
    if (url.pathname === '/openapi.json') return send(res, 200, openapi.spec(routes));
    if (url.pathname === '/health') return send(res, 200, { ok: true, queued: orders.queue.size });
    let match;
    const route = routes.find(r => r.method === req.method && (match = url.pathname.match(r.re)));
    if (!route) fail(404, 'NOT_FOUND', 'No such route');
    const token = req.headers.authorization?.replace(/^Bearer /, '') || (route.path.endsWith('/track') ? url.searchParams.get('token') : '');
    let user;
    if (route.roles) {
      user = verify(token || '');
      if (user.role !== 'admin' && !route.roles.includes(user.role)) fail(403, 'FORBIDDEN', 'Role not allowed');
    }
    if (route.path !== '/api/payments/webhook' && route.path !== '/api/eval/actors') limit(user?.sub || req.socket.remoteAddress);
    const chunks = []; let size = 0;
    for await (const c of req) { if ((size += c.length) > 65536) fail(413, 'TOO_LARGE', 'Body too large'); chunks.push(c); }
    const raw = Buffer.concat(chunks).toString();
    let body = {};
    if (raw) try { body = JSON.parse(raw); } catch { fail(400, 'INVALID_JSON', 'Body is not valid JSON'); }
    if (!body || typeof body !== 'object') fail(400, 'VALIDATION_ERROR', 'Body must be an object');
    const out = await route.fn({ req, res, user, body, raw, p: match.groups || {} });
    if (out === undefined) return;
    Array.isArray(out) ? send(res, ...out) : send(res, 200, out);
  } catch (e) {
    const known = e instanceof ApiError;
    if (!known) console.error(e);
    if (!res.headersSent) send(res, known ? e.status : 500, { error: { code: known ? e.code : 'INTERNAL', message: known ? e.message : 'Internal error' } });
  }
});
// async dispatch worker: drains the queue and expires offers, never inside a request
const worker = setInterval(() => { orders.dispatch(); geo.sweep(); }, 500);
server.on('close', () => clearInterval(worker));
if (require.main === module) server.listen(process.env.PORT || 3000, () => console.log('Tomato API on', server.address().port));
module.exports = server;
