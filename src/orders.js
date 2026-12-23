const { cfg, fail, uid, db, save } = require('./core');
const geo = require('./geo');
const NEXT = { PLACED: ['ACCEPTED', 'CANCELLED'], ACCEPTED: ['READY', 'CANCELLED'], READY: ['PICKED_UP', 'CANCELLED'], PICKED_UP: ['DELIVERED'], DELIVERED: [], CANCELLED: [] };
const WHO = { ACCEPTED: ['restaurant'], READY: ['restaurant'], PICKED_UP: ['rider'], DELIVERED: ['rider'], CANCELLED: ['customer', 'restaurant'] };
const subs = new Map(), queue = new Set(), loads = new Map();
const load = r => { if (!loads.has(r)) loads.set(r, new Set()); return loads.get(r); };
for (const o of db.orders.values()) {
  if (o.rider_id && ['READY', 'PICKED_UP'].includes(o.status)) load(o.rider_id).add(o.id);
  if (o.status === 'READY' && !o.rider_id) queue.add(o.id);
}
const pending = f => [...db.offers.values()].filter(x => x.state === 'PENDING' && f(x));

function eta(o) {
  if (['DELIVERED', 'CANCELLED'].includes(o.status)) return null;
  const p = o.rider_id && geo.online(o.rider_id), speed = Math.max(2, p?.speed ?? 5);
  const secs = (a, b) => geo.km(a, b) * 1300 / speed; // 1.3 road factor
  const prep = ['PLACED', 'ACCEPTED'].includes(o.status) ? Math.max(120, 900 - (Date.now() - o.created_at) / 1000) : 0;
  let travel;
  if (o.status === 'PICKED_UP' && p) {
    // batched riders drop earlier orders first
    let at = p; travel = 0;
    const stops = [...load(o.rider_id)].map(id => db.orders.get(id)).filter(x => x.status === 'PICKED_UP').sort((a, b) => a.created_at - b.created_at);
    for (const s of stops) { travel += secs(at, s.drop); at = s.drop; if (s.id === o.id) break; }
  } else travel = (p ? secs(p, o.pickup) : 300) + secs(o.pickup, o.drop);
  return Math.round(prep + travel);
}
const view = o => ({ ...o, payment_status: o.payment_status, eta_seconds: eta(o), rider_location: o.rider_id && geo.online(o.rider_id) ? (({ lat, lng }) => ({ lat, lng }))(geo.online(o.rider_id)) : null });
function emit(o, event) {
  for (const res of subs.get(o.id) || []) {
    res.write(`event: ${event}\ndata: ${JSON.stringify(view(o))}\n\n`);
    if (['DELIVERED', 'CANCELLED'].includes(o.status)) res.end();
  }
}
function transition(o, to, user) {
  if (!NEXT[o.status].includes(to)) fail(409, 'ILLEGAL_TRANSITION', `Cannot move ${o.status} to ${to}`);
  if (user.role !== 'admin') {
    const owner = { customer: o.customer_id, restaurant: o.restaurant_id, rider: o.rider_id }[user.role];
    if (!WHO[to].includes(user.role) || owner !== user.sub) fail(403, 'FORBIDDEN', 'You cannot make this change');
    if (to === 'CANCELLED' && user.role === 'customer' && o.status !== 'PLACED') fail(409, 'ILLEGAL_TRANSITION', 'Customers can cancel only while PLACED');
    if (to === 'CANCELLED' && o.status === 'READY') fail(409, 'ILLEGAL_TRANSITION', 'Only admin can cancel a READY order');
  }
  if (to === 'ACCEPTED' && o.payment_status !== 'PAID') fail(409, 'PAYMENT_REQUIRED', 'Payment has not succeeded');
  if (to === 'PICKED_UP' && !o.rider_id) fail(409, 'NO_RIDER', 'No rider assigned');
  o.status = to;
  o.history.push({ status: to, at: Date.now() });
  if (to === 'CANCELLED' && o.payment_status === 'PAID') o.payment_status = 'REFUND_DUE';
  if (['DELIVERED', 'CANCELLED'].includes(to)) {
    if (o.rider_id) load(o.rider_id).delete(o.id);
    queue.delete(o.id);
    for (const x of pending(x => x.order_id === o.id)) save('offers', { ...x, state: 'WITHDRAWN' });
  }
  save('orders', o);
  if (to === 'READY') { queue.add(o.id); setImmediate(dispatch); }
  emit(o, 'status');
  return view(o);
}

// Every function below is synchronous: in one Node process each check-and-write is atomic.
function dispatch() {
  const now = Date.now();
  for (const x of pending(x => x.expires_at <= now)) save('offers', { ...x, state: 'EXPIRED' });
  const open = pending(() => true);
  const busy = new Set(open.map(x => x.order_id)), reserved = {};
  for (const x of open) reserved[x.rider_id] = (reserved[x.rider_id] || 0) + 1;
  for (const id of queue) {
    const o = db.orders.get(id);
    if (busy.has(id)) continue;
    const surge = queue.size > 20 ? 1.6 : 1; // surge: widen the radius when backlog builds
    const score = c => {
      const mates = [...load(c.id)].map(i => db.orders.get(i));
      const batch = mates.some(m => m.status === 'READY' && m.restaurant_id === o.restaurant_id && geo.km(m.drop, o.drop) < 2);
      return batch ? c.km - 1.5 : c.km + mates.length * 2;
    };
    const free = geo.nearby(o.pickup, cfg.radiusKm * surge)
      .filter(c => load(c.id).size + (reserved[c.id] || 0) < db.users.get(c.id).capacity);
    let fresh = free.filter(c => !o.tried.includes(c.id));
    if (!fresh.length && free.length) { o.tried = []; fresh = free; } // everyone passed: start a new round
    const best = fresh.sort((a, b) => score(a) - score(b))[0];
    if (!best) continue;
    o.tried.push(best.id);
    reserved[best.id] = (reserved[best.id] || 0) + 1;
    save('orders', o);
    save('offers', { id: uid('off'), order_id: id, rider_id: best.id, state: 'PENDING', expires_at: now + cfg.offerMs });
  }
}
function accept(riderId, offerId) {
  const x = db.offers.get(offerId);
  if (!x || x.rider_id !== riderId) fail(404, 'NOT_FOUND', 'Offer not found');
  const o = db.orders.get(x.order_id);
  if (x.state === 'ACCEPTED') return view(o); // safe retry
  if (x.state !== 'PENDING' || Date.now() >= x.expires_at) fail(409, 'OFFER_EXPIRED', 'Offer is no longer valid');
  if (o.status !== 'READY' || o.rider_id) fail(409, 'ORDER_UNAVAILABLE', 'Order already assigned or closed');
  if (load(riderId).size >= db.users.get(riderId).capacity) fail(409, 'CAPACITY_EXCEEDED', 'Rider is full');
  o.rider_id = riderId;
  load(riderId).add(o.id);
  queue.delete(o.id);
  save('offers', { ...x, state: 'ACCEPTED' });
  save('orders', o);
  emit(o, 'status');
  return view(o);
}
const offersFor = r => pending(x => x.rider_id === r && x.expires_at > Date.now()).map(x => ({ offer_id: x.id, order_id: x.order_id, expires_at: x.expires_at }));
const moved = r => { for (const id of load(r)) emit(db.orders.get(id), 'location'); };
module.exports = { transition, dispatch, accept, offersFor, view, subs, moved, queue };
