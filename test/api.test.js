process.env.DB_PATH = ':memory:';
process.env.EVAL_ENABLED = 'true';
process.env.OFFER_TTL_MS = '2000';
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('node:crypto');
const server = require('../src/server');
let base;
const call = async (path, token, body, headers = {}) => {
  const r = await fetch(base + path, { method: body === undefined ? 'GET' : 'POST', body: typeof body === 'string' ? body : JSON.stringify(body),
    headers: { ...(token && { authorization: 'Bearer ' + token }), ...headers } });
  return { status: r.status, body: await r.json() };
};
const sleep = ms => new Promise(r => setTimeout(r, ms));
const signed = (body, t = Math.floor(Date.now() / 1000), key = 'whsec_aiopen_r2_test') =>
  ({ 'x-signature': `t=${t},v1=${crypto.createHmac('sha256', key).update(`${t}.${body}`).digest('hex')}` });
test.before(() => new Promise(done => server.listen(0, () => { base = `http://localhost:${server.address().port}`; done(); })));
test.after(() => { server.closeAllConnections(); server.close(); });

test('root serves API docs and live tracking remains available at /demo', async () => {
  const root = await fetch(base + '/');
  assert.equal(root.status, 200);
  assert.match(root.headers.get('content-type'), /text\/html/);
  assert.match(await root.text(), /Tomato API/);

  const demo = await fetch(base + '/demo');
  assert.equal(demo.status, 200);
  assert.match(await demo.text(), /Tomato live tracking/);
});

test('idempotency, payments, state machine and dispatch races', async () => {
  const near = { lat: 12.97, lng: 77.59 };
  const { body: a } = await call('/api/eval/actors', null, { riders: 2, restaurants: 1, customers: 1, near, rider_capacity: 1 });
  const [c] = a.customers, [res] = a.restaurants;
  const make = key => call('/api/orders', c.token, { restaurant_id: res.id, total: 100 }, { 'idempotency-key': key });
  const [x, y] = await Promise.all([make('k1'), make('k1')]);
  assert.equal(x.body.id, y.body.id);
  const second = (await make('k2')).body.id;
  const ids = [x.body.id, second];
  const set = (id, status, who = res) => call(`/api/orders/${id}/status`, who.token, { status });
  assert.equal((await set(ids[0], 'ACCEPTED')).body.error.code, 'PAYMENT_REQUIRED');
  assert.equal((await set(ids[0], 'DELIVERED')).body.error.code, 'ILLEGAL_TRANSITION');
  for (const [i, id] of ids.entries()) {
    const ev = JSON.stringify({ id: 'evt' + i, type: 'payment.succeeded', data: { order_id: id, amount: 100 } });
    assert.equal((await call('/api/payments/webhook', null, ev, signed(ev, undefined, 'wrong'))).status, 401);
    assert.equal((await call('/api/payments/webhook', null, ev, signed(ev, 1000))).status, 401);
    assert.equal((await call('/api/payments/webhook', null, ev, signed(ev))).body.duplicate, false);
    assert.equal((await call('/api/payments/webhook', null, ev, signed(ev))).body.duplicate, true);
  }
  const [r] = a.riders;
  await call(`/api/riders/${r.id}/location`, r.token, near);
  for (const id of ids) { await set(id, 'ACCEPTED'); await set(id, 'READY'); }
  await sleep(700);
  const offers = async () => (await call(`/api/riders/${r.id}/offers`, r.token)).body.offers;
  const first = await offers();
  assert.equal(first.length, 1, 'capacity 1 means one live offer');
  const accept = o => call(`/api/riders/${r.id}/offers/${o}/accept`, r.token, {});
  await sleep(1600);
  assert.equal((await accept(first[0].offer_id)).body.error.code, 'OFFER_EXPIRED');
  await sleep(600);
  const next = (await offers())[0];
  const both = await Promise.all([accept(next.offer_id), accept(next.offer_id)]);
  assert.ok(both.every(z => z.status === 200 && z.body.rider_id === r.id));
  await sleep(700);
  assert.equal((await offers()).length, 0, 'full rider gets no more offers');
  const help = await call('/api/support/ask', c.token, { question: 'where is my order?', order_id: next.order_id });
  assert.equal(help.body.facts.status, 'READY');
});
