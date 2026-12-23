const { db, fail } = require('./core');
const geo = require('./geo');
const { view } = require('./orders');

function delayReason(o) {
  const age = s => (Date.now() - (o.history.findLast(h => h.status === s)?.at ?? Date.now())) / 60000;
  if (o.status === 'CANCELLED') return 'CANCELLED';
  if (o.status === 'DELIVERED') return 'DELIVERED';
  if (o.status === 'PLACED') return o.payment_status !== 'PAID' ? 'AWAITING_PAYMENT' : age('PLACED') > 5 ? 'RESTAURANT_SLOW_TO_ACCEPT' : 'ON_TIME';
  if (o.status === 'ACCEPTED') return age('ACCEPTED') > 20 ? 'KITCHEN_DELAY' : 'ON_TIME';
  if (o.status === 'READY' && !o.rider_id) return age('READY') > 2 ? 'NO_RIDER_ACCEPTED' : 'ON_TIME';
  if (!geo.online(o.rider_id)) return 'RIDER_OFFLINE';
  return age(o.status) > 30 ? 'SLOW_TRANSIT' : 'ON_TIME';
}
const facts = o => ({ order_id: o.id, status: o.status, payment_status: o.payment_status, rider_assigned: !!o.rider_id, eta_seconds: view(o).eta_seconds, delay_reason: delayReason(o) });
const template = f => `Order ${f.order_id} is ${f.status} (payment ${f.payment_status}, ${f.rider_assigned ? 'rider assigned' : 'no rider assigned'}).`
  + (f.eta_seconds == null ? '' : ` Estimated arrival in about ${Math.ceil(f.eta_seconds / 60)} min.`)
  + ` Delay check: ${f.delay_reason.replaceAll('_', ' ').toLowerCase()}.`;

async function llm(question, f) {
  const messages = [{ role: 'user', content: `${question}\n(order_id: ${f.order_id})` }];
  let used = false;
  for (let i = 0; i < 3; i++) {
    const r = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST', signal: AbortSignal.timeout(8000),
      headers: { 'content-type': 'application/json', 'x-api-key': process.env.ANTHROPIC_API_KEY, 'anthropic-version': '2023-06-01' },
      body: JSON.stringify({
        model: process.env.SUPPORT_MODEL || 'claude-haiku-5-5', max_tokens: 1024, messages,
        system: 'You are food delivery support. Always call get_order first. State only facts from the tool result. Never guess.',
        tools: [{ name: 'get_order', description: 'Live facts for the order in question', input_schema: { type: 'object', properties: {} } }],
      }),
    });
    if (!r.ok) throw new Error('llm ' + r.status);
    const m = await r.json();
    if (m.stop_reason !== 'tool_use') {
      const text = m.content.filter(c => c.type === 'text').map(c => c.text).join(' ');
      const wrong = ['PLACED', 'ACCEPTED', 'READY', 'PICKED_UP', 'DELIVERED', 'CANCELLED'].some(s => s !== f.status && text.includes(s));
      return used && text && !wrong ? text : null;
    }
    used = true;
    messages.push({ role: 'assistant', content: m.content }, { role: 'user', content: m.content.filter(c => c.type === 'tool_use').map(c => ({ type: 'tool_result', tool_use_id: c.id, content: JSON.stringify(f) })) });
  }
  return null;
}
async function ask(user, { question, order_id }) {
  if (typeof question !== 'string' || !question.trim() || question.length > 500) fail(400, 'VALIDATION_ERROR', 'question is required (max 500 chars)');
  const mine = [...db.orders.values()].filter(o => user.role === 'admin' || o.customer_id === user.sub);
  const o = order_id ? mine.find(x => x.id === order_id) : mine.sort((a, b) => b.created_at - a.created_at)[0];
  if (!o) fail(404, 'NOT_FOUND', 'No matching order');
  const f = facts(o);
  let answer = null;
  if (process.env.ANTHROPIC_API_KEY) answer = await llm(question, f).catch(() => null);
  return { answer: answer || template(f), source: answer ? 'llm' : 'template', facts: f };
}
module.exports = { ask, delayReason, facts };
