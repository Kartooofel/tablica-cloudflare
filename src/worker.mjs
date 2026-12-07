// Wejście: rozdziela zapytania między konto (jedno) i tablice (każda osobno)
import { Err, fail } from './auth.mjs';
export { Konto } from './konto.mjs';
export { Tablica } from './tablica.mjs';

const HINT = { locationHint: 'eeur' };
// cały blok /64 w IPv6 należy zwykle do jednej osoby, więc liczy się jako jeden adres
const ipOf = req => { const ip = req.headers.get('cf-connecting-ip') || ''; if (!ip.includes(':')) return ip; const [a, b] = ip.split('::'), l = a.split(':').filter(Boolean), r = (b || '').split(':').filter(Boolean); return [...l, ...(b === undefined ? [] : Array(Math.max(0, 8 - l.length - r.length)).fill('0')), ...r].slice(0, 4).join(':'); };

export default {
  async fetch(req, env) {
    try {
      const url = new URL(req.url), p = url.pathname, konto = env.KONTO.get(env.KONTO.idFromName('konto'), HINT), m = /^\/(?:zywo\/([\w-]{1,64})|api\/([\w-]{1,64})\/obraz\/@a[\w-]{1,40})$/.exec(p);
      if (m) {
        if (m[1]) { if (req.headers.get('upgrade') !== 'websocket') throw new Err(426, 'Oczekiwano WebSocket.'); const o = req.headers.get('origin'); if (o && new URL(o).host !== url.host) throw new Err(403, 'Niedozwolone źródło.'); }
        const id = m[1] || m[2], s = await konto.find(id, ipOf(req)); if (s) throw new Err(...s);
        return await env.TABLICA.get(env.TABLICA.idFromName(id), HINT).fetch(req);
      }
      const h = new Headers(req.headers); h.set('x-ip', ipOf(req)); return await konto.fetch(new Request(req, { headers: h }));
    } catch (e) { return fail(e); }
  },
};
