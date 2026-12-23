const loc = { lat: 12.9716, lng: 77.5946 };
const examples = {
  '/api/auth/register': { email: 'a@b.com', password: 'password123', role: 'customer', location: loc },
  '/api/auth/login': { email: 'a@b.com', password: 'password123' },
  '/api/eval/actors': { riders: 2, restaurants: 1, customers: 1, near: loc, rider_capacity: 2 },
  '/api/orders': { restaurant_id: 'res_x', items: [{ name: 'Dosa', qty: 2, price: 80 }], delivery_location: loc },
  '/api/orders/:id/status': { status: 'ACCEPTED' },
  '/api/riders/:id/location': loc,
  '/api/payments/webhook': { id: 'evt_1', type: 'payment.succeeded', data: { order_id: 'ord_x', amount: 160 } },
  '/api/support/ask': { question: 'Where is my order?', order_id: 'ord_x' },
};
exports.spec = routes => {
  const paths = {};
  for (const r of routes) {
    const path = r.path.replace(/:(\w+)/g, '{$1}');
    const params = [...r.path.matchAll(/:(\w+)/g)].map(m => ({ name: m[1], in: 'path', required: true, schema: { type: 'string' } }));
    const header = name => ({ name, in: 'header', required: true, schema: { type: 'string' } });
    if (r.path === '/api/orders') params.push(header('Idempotency-Key'));
    if (r.path.endsWith('webhook')) params.push(header('X-Signature'));
    (paths[path] ||= {})[r.method.toLowerCase()] = {
      summary: r.roles ? `Roles: ${[...r.roles, 'admin'].join(', ')}` : 'Public',
      security: r.roles ? [{ bearer: [] }] : [],
      parameters: params,
      ...(examples[r.path] && { requestBody: { content: { 'application/json': { schema: { type: 'object' }, example: examples[r.path] } } } }),
      responses: { 200: { description: 'OK' }, default: { description: 'Error: {"error":{"code","message"}}' } },
    };
  }
  return { openapi: '3.0.3', info: { title: 'Tomato API', version: '1.0.0' }, components: { securitySchemes: { bearer: { type: 'http', scheme: 'bearer' } } }, paths };
};
exports.html = `<!doctype html><meta charset="utf-8"><title>Tomato API</title><link rel="stylesheet" href="https://cdn.jsdelivr.net/npm/swagger-ui-dist@5.17.14/swagger-ui.css"><div id="d"></div><script src="https://cdn.jsdelivr.net/npm/swagger-ui-dist@5.17.14/swagger-ui-bundle.js"></script><script>SwaggerUIBundle({url:'/openapi.json',dom_id:'#d'})</script>`;
