// Grid index (~1.1 km cells), the in-process equivalent of Redis GEO.
const { cfg } = require('./core');
const CELL = 0.01;
const riders = new Map(), grid = new Map();
const key = (a, b) => `${Math.floor(a / CELL)}:${Math.floor(b / CELL)}`;
function km(a, b) {
  const r = x => x * Math.PI / 180;
  const h = Math.sin(r(b.lat - a.lat) / 2) ** 2 + Math.cos(r(a.lat)) * Math.cos(r(b.lat)) * Math.sin(r(b.lng - a.lng) / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(h));
}
function remove(id) {
  const p = riders.get(id);
  if (p) grid.get(p.cell)?.delete(id);
  riders.delete(id);
}
function ping(id, { lat, lng }) {
  const old = riders.get(id), at = Date.now();
  let speed = old?.speed ?? 5;
  if (old && at - old.at > 1000) speed = 0.7 * speed + 0.3 * Math.min(12, km(old, { lat, lng }) * 1e6 / (at - old.at));
  remove(id);
  const cell = key(lat, lng);
  riders.set(id, { lat, lng, at, cell, speed });
  if (!grid.has(cell)) grid.set(cell, new Set());
  grid.get(cell).add(id);
}
const online = id => { const p = riders.get(id); return p && Date.now() - p.at < cfg.offlineMs ? p : null; };
function nearby(at, radius) {
  const dLat = Math.ceil(radius / 1.1), dLng = Math.ceil(radius / (1.1 * Math.max(0.2, Math.cos(at.lat * Math.PI / 180))));
  const x = Math.floor(at.lat / CELL), y = Math.floor(at.lng / CELL), out = [];
  for (let i = -dLat; i <= dLat; i++) for (let j = -dLng; j <= dLng; j++)
    for (const id of grid.get(`${x + i}:${y + j}`) || []) {
      const p = online(id);
      if (p && km(at, p) <= radius) out.push({ id, km: km(at, p) });
    }
  return out.sort((a, b) => a.km - b.km);
}
const sweep = () => { for (const id of riders.keys()) if (!online(id)) remove(id); };
module.exports = { km, ping, online, nearby, sweep };
