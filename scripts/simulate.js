// BASE=http://localhost:3000 node scripts/simulate.js   (server needs EVAL_ENABLED=true)
const crypto = require('node:crypto');
const BASE = process.env.BASE || 'http://localhost:3000';
const N = +process.env.ORDERS || 200, R = +process.env.RIDERS || 100, LIMIT = 180000;
const secret = process.env.WEBHOOK_SECRET || 'whsec_aiopen_r2_test';
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function call(path, token, body, headers = {}) {
  const r = await fetch(BASE + path, { method: body === undefined ? 'GET' : 'POST', body: typeof body === 'string' ? body : JSON.stringify(body),
    headers: { 'content-type': 'application/json', ...(token && { authorization: 'Bearer ' + token }), ...headers } });
  const j = await r.json();
  if (!r.ok) throw Object.assign(new Error(`${path} ${j.error?.code}`), { code: j.error?.code });
  return j;
}
(async () => {
  const near = { lat: 12.9716, lng: 77.5946 };
  const a = await call('/api/eval/actors', null, { riders: R, restaurants: 10, customers: N, near, rider_capacity: 2 });
  const pos = a.riders.map(() => ({ lat: near.lat + (Math.random() - .5) / 50, lng: near.lng + (Math.random() - .5) / 50 }));
  const ping = () => Promise.all(a.riders.map((r, i) => { pos[i].lat += (Math.random() - .5) / 3000; pos[i].lng += (Math.random() - .5) / 3000; return call(`/api/riders/${r.id}/location`, r.token, pos[i]); }));
  await ping();
  const beat = setInterval(() => ping().catch(console.error), 5000);
  const start = Date.now(), owner = new Map(), peak = {}, carrying = a.riders.map(() => new Set());
  let delivered = 0, doubles = 0, over = 0;
  for (const [i, c] of a.customers.entries()) {
    const rest = a.restaurants[i % 10];
    const o = await call('/api/orders', c.token, { restaurant_id: rest.id, total: 200 }, { 'idempotency-key': crypto.randomUUID() });
    const body = JSON.stringify({ id: 'evt_' + o.id, type: 'payment.succeeded', data: { order_id: o.id, amount: 200 } });
    const t = Math.floor(Date.now() / 1000);
    await call('/api/payments/webhook', null, body, { 'x-signature': `t=${t},v1=${crypto.createHmac('sha256', secret).update(`${t}.${body}`).digest('hex')}` });
    await call(`/api/orders/${o.id}/status`, rest.token, { status: 'ACCEPTED' });
    await call(`/api/orders/${o.id}/status`, rest.token, { status: 'READY' });
  }
  while (delivered < N && Date.now() - start < LIMIT) {
    await Promise.all(a.riders.map(async (r, i) => {
      // deliver what was picked up in the previous round, so capacity is really exercised
      for (const id of [...carrying[i]]) {
        for (const status of ['PICKED_UP', 'DELIVERED']) await call(`/api/orders/${id}/status`, r.token, { status });
        carrying[i].delete(id); delivered++;
      }
      const { offers } = await call(`/api/riders/${r.id}/offers`, r.token);
      for (const x of offers) {
        try { await call(`/api/riders/${r.id}/offers/${x.offer_id}/accept`, r.token, {}); }
        catch (e) { if (!['OFFER_EXPIRED', 'ORDER_UNAVAILABLE', 'CAPACITY_EXCEEDED'].includes(e.code)) throw e; continue; }
        if (owner.has(x.order_id)) doubles++;
        owner.set(x.order_id, r.id); carrying[i].add(x.order_id);
        if (carrying[i].size > r.capacity) over++;
      }
    }));
    await sleep(1000);
  }
  clearInterval(beat);
  console.log({ orders: N, delivered, double_assignments: doubles, capacity_violations: over, seconds: (Date.now() - start) / 1000 });
  process.exit(delivered === N && !doubles && !over ? 0 : 1);
})().catch(e => { console.error(e); process.exit(1); });
