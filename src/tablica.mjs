// Jedna tablica: jej treść, obrazy, czat i osoby połączone przez WebSocket
import { DurableObject } from 'cloudflare:workers';
import { Err, fail } from './auth.mjs';

const RATE = 33; // co ile ms przeglądarka wysyła zmiany i kursor
const PART = 1e6, MAXOBJ = 1.9e6, MONTH = 30 * 86400e3;
const isAsset = k => k.startsWith('@a'), okAsset = k => /^@a[\w-]{1,40}$/.test(k); // obrazy są niezmienne i duże, więc przeglądarka pobiera je osobno
const enc = new TextEncoder();

export class Tablica extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env); this.q = (s, ...a) => ctx.storage.sql.exec(s, ...a).toArray(); this.wait = new Map(); this.timer = null; this.since = 0; this.noted = 0;
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong')); // nie budzi uśpionej tablicy
  }
  create(id, title) {
    this.q('CREATE TABLE IF NOT EXISTS ob (k TEXT PRIMARY KEY, v TEXT) WITHOUT ROWID'); this.q('CREATE TABLE IF NOT EXISTS obraz (k TEXT, n INTEGER, v BLOB, PRIMARY KEY (k, n)) WITHOUT ROWID'); this.q('CREATE TABLE IF NOT EXISTS czat (n INTEGER PRIMARY KEY, v TEXT)');
    this.q('INSERT OR REPLACE INTO ob VALUES (?, ?)', '@id', JSON.stringify(id)); this.q('INSERT OR REPLACE INTO ob VALUES (?, ?)', '@meta', JSON.stringify({ id: '@meta', title, bg: { grid: 'adaptive', mode: 'light', tex: null, color: null }, pages: 0 }));
  }
  // usunięta tablica leży jeszcze 30 dni, potem alarm kasuje ją na dobre
  async remove() { this.save(); this.cast({ t: 'koniec' }); for (const w of this.ctx.getWebSockets()) w.close(4004, 'koniec'); await this.ctx.storage.setAlarm(Date.now() + MONTH); }
  async alarm() { await this.ctx.storage.deleteAll(); }
  live(but) { return this.ctx.getWebSockets().filter(w => w !== but && w.readyState === 1); }
  people() { return this.live().length; }
  cast(m, but) { const s = JSON.stringify(m); for (const w of this.live(but)) try { w.send(s); } catch {} }
  note(x) { this.id ||= JSON.parse(this.q("SELECT v FROM ob WHERE k = '@id'")[0].v); this.ctx.waitUntil(this.env.KONTO.get(this.env.KONTO.idFromName('konto')).note(this.id, x).catch(() => {})); }

  // rysowanie zmienia ten sam obiekt wiele razy na sekundę, a limit zapisów jest dzienny: zapis po sekundzie spokoju, najpóźniej co 5 s
  later() { const now = Date.now(); this.since ||= now; clearTimeout(this.timer); this.timer = setTimeout(() => this.trySave(), Math.max(0, Math.min(1000, this.since + 5000 - now))); }
  trySave() { try { this.save(); } catch (e) { console.error(e); this.cast({ t: 'blad', text: 'Serwer nie może teraz zapisać zmian (pewnie skończył się dzienny limit). Nie zamykaj tablicy.' }); clearTimeout(this.timer); this.timer = setTimeout(() => this.trySave(), 30e3); } }
  save() {
    clearTimeout(this.timer); this.timer = null; if (!this.wait.size) { this.since = 0; return; }
    this.ctx.storage.transactionSync(() => { for (const [k, v] of this.wait) v === null ? this.q('DELETE FROM ob WHERE k = ?', k) : this.q('INSERT OR REPLACE INTO ob VALUES (?, ?)', k, v); });
    const meta = this.wait.get('@meta'), now = Date.now(); this.wait.clear(); this.since = 0;
    if (meta || now - this.noted > 60e3) { this.noted = now; this.note({ edited: now, ...(meta && { title: String(JSON.parse(meta).title || '').slice(0, 120) }) }); }
  }

  async fetch(req) {
    try {
      const url = new URL(req.url), k = /\/obraz\/(@a[\w-]+)$/.exec(url.pathname)?.[1];
      if (k) { const r = this.q('SELECT v FROM obraz WHERE k = ? ORDER BY n', k); if (!r.length) throw new Err(404, 'Nie ma takiego obrazu.'); return new Response(new Blob(r.map(x => x.v)), { headers: { 'Content-Type': 'application/json; charset=utf-8', 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'private, max-age=2592000, immutable' } }); }
      const cid = (url.searchParams.get('c') || '').slice(0, 40); if (!cid) throw new Err(400, 'Brak identyfikatora.');
      for (const w of this.ctx.getWebSockets(cid)) w.close(4000, 'nowe połączenie');
      const [out, ws] = Object.values(new WebSocketPair()); this.ctx.acceptWebSocket(ws, [cid]);
      const objs = {}; for (const r of this.q('SELECT k, v FROM ob')) if (r.k !== '@id') objs[r.k] = r.v; for (const [a, v] of this.wait) v === null ? delete objs[a] : objs[a] = v;
      // wartości są już JSON-em, więc składamy tekst bez rozpakowywania
      ws.send(`{"t":"init","rate":${RATE},"objs":{${Object.entries(objs).map(([a, v]) => JSON.stringify(a) + ':' + v).join(',')}},"assets":${JSON.stringify(this.q('SELECT DISTINCT k FROM obraz').map(x => x.k))},"chat":[${this.q('SELECT v FROM czat ORDER BY n').map(x => x.v).join(',')}]}`);
      this.cast({ t: 'join', from: cid }, ws); this.note({ online: this.people() }); return new Response(null, { status: 101, webSocket: out });
    } catch (e) { return fail(e); }
  }

  webSocketMessage(ws, raw) {
    let l; try { l = JSON.parse(raw); } catch { return; } const [from] = this.ctx.getTags(ws);
    for (const m of Array.isArray(l) ? l : [l]) try { if (m && typeof m === 'object') this.take(ws, from, m); } catch (e) { console.error(e); ws.send(JSON.stringify({ t: 'nie', n: m.n })); }
  }
  take(ws, from, m) {
    if (m.t === 'pres') return this.cast({ ...m, from }, ws); const ok = () => ws.send(JSON.stringify({ t: 'ok', n: m.n }));
    if (m.t === 'ops') {
      const ops = {}, assets = []; let big = false;
      for (const [k, o] of Object.entries(m.ops || {})) {
        if (k === '@id' || k.length > 100 || isAsset(k) && !okAsset(k)) continue; const v = o ? JSON.stringify(o) : null;
        if (!isAsset(k)) { if (v && enc.encode(v).length > MAXOBJ) { big = true; continue; } this.wait.set(k, v); ops[k] = o || null; continue; }
        const b = v && enc.encode(v); this.ctx.storage.transactionSync(() => { this.q('DELETE FROM obraz WHERE k = ?', k); for (let i = 0; b && i < b.length; i += PART) this.q('INSERT INTO obraz VALUES (?, ?, ?)', k, i / PART, b.slice(i, i + PART)); });
        b ? assets.push(k) : ops[k] = null;
      }
      if (this.wait.size) this.later(); this.cast({ t: 'ops', from, ops, assets }, ws); ok(); if (big) ws.send(JSON.stringify({ t: 'blad', text: 'Jeden z elementów jest za duży i się nie zapisał.' }));
    } else if (m.t === 'chat') {
      const x = { name: String(m.name).slice(0, 60), text: String(m.text).slice(0, 4000), at: Date.now(), k: String(m.k || '').slice(0, 40) };
      // po zerwaniu połączenia przeglądarka wysyła niepotwierdzoną wiadomość drugi raz
      if (!x.k || !this.q("SELECT 1 FROM czat WHERE json_extract(v, '$.k') = ?", x.k)[0]) { this.q('INSERT INTO czat (v) VALUES (?)', JSON.stringify(x)); this.q('DELETE FROM czat WHERE n <= (SELECT MAX(n) FROM czat) - 500'); this.cast({ t: 'chat', from, ...x }, ws); } ok();
    }
  }
  left(ws) {
    const [cid] = this.ctx.getTags(ws), l = this.live(ws); if (!l.some(w => this.ctx.getTags(w)[0] === cid)) this.cast({ t: 'leave', from: cid }, ws);
    if (!l.length && this.wait.size) this.trySave(); this.note({ online: l.length });
  }
  webSocketClose(ws, code) { try { ws.close(code === 1005 || code === 1006 ? 1000 : code); } catch {} this.left(ws); }
  webSocketError(ws) { this.left(ws); }
}
