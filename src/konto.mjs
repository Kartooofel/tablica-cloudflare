// Konto korepetytora, sesje i lista tablic
import { DurableObject } from 'cloudflare:workers';
import crypto from 'node:crypto';
import { createAuth, Err, fail, json } from './auth.mjs';

const CODE = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // bez mylących się 0/O i 1/I
const cookie = req => /(?:^|;\s*)sesja=([\w-]+)/.exec(req.headers.get('cookie') || '')?.[1];
async function body(req) {
  // tylko JSON z tej samej strony: obca witryna nie wyśle nic w imieniu zalogowanego
  let o = req.headers.get('origin'); if (o) try { o = new URL(o).host; } catch { o = '-'; }
  if (!/^application\/json/.test(req.headers.get('content-type') || '')) throw new Err(415, 'Oczekiwano JSON.'); if (o && o !== new URL(req.url).host) throw new Err(403, 'Niedozwolone źródło.');
  if (+req.headers.get('content-length') > 1e4) throw new Err(413, 'Za dużo danych.'); const t = await req.text(); if (t.length > 1e4) throw new Err(413, 'Za dużo danych.');
  let v; try { v = JSON.parse(t); } catch {} if (!v || typeof v !== 'object') throw new Err(400, 'Błędne dane.'); return v;
}

export class Konto extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env); const q = this.q = (s, ...a) => ctx.storage.sql.exec(s, ...a).toArray(); this.miss = new Map();
    q('CREATE TABLE IF NOT EXISTS kv (k TEXT PRIMARY KEY, v TEXT, exp INTEGER) WITHOUT ROWID'); q('CREATE TABLE IF NOT EXISTS tablice (id TEXT PRIMARY KEY, title TEXT, edited INTEGER, online INTEGER DEFAULT 0, usunieta INTEGER) WITHOUT ROWID');
    const row = k => q('SELECT v, exp FROM kv WHERE k = ? AND (exp IS NULL OR exp > ?)', k, Date.now())[0], put = (k, v, ex) => { q('INSERT OR REPLACE INTO kv VALUES (?, ?, ?)', k, JSON.stringify(v), ex ? Date.now() + ex * 1000 : null); };
    this.auth = createAuth({
      get: k => { const r = row(k); return r ? JSON.parse(r.v) : null; },
      set(k, v, { ex, nx } = {}) { if (nx && row(k)) return false; if (k.startsWith('sesja:')) q('DELETE FROM kv WHERE exp < ?', Date.now()); put(k, v, ex); return true; },
      del: k => { q('DELETE FROM kv WHERE k = ?', k); },
      ttl: k => { const r = row(k); return r?.exp ? Math.ceil((r.exp - Date.now()) / 1000) : 0; },
      incr(k, ex) { const r = row(k), v = (r ? JSON.parse(r.v) : 0) + 1; put(k, v, ex); return v; },
    });
  }
  has(id) { return !!this.q('SELECT 1 FROM tablice WHERE id = ? AND usunieta IS NULL', id)[0]; }
  board(id) { return this.env.TABLICA.get(this.env.TABLICA.idFromName(id), { locationHint: 'eeur' }); }
  // krótki kod dałoby się zgadywać hurtem, więc po 30 nietrafionych w minutę adres IP czeka
  find(id, ip) {
    const now = Date.now(); let m = this.miss.get(ip); if (m && m.till < now) { this.miss.delete(ip); m = null; }
    if (m?.n >= 30) return [429, 'Za dużo nietrafionych kodów. Odczekaj minutę.']; if (this.has(id)) return null;
    if (this.miss.size > 5000) this.miss.clear(); this.miss.set(ip, { n: (m?.n || 0) + 1, till: now + 60e3 }); return [404, 'Nie ma takiej tablicy.'];
  }
  // wywołuje tablica, gdy zmieni się jej nazwa, treść albo liczba osób
  note(id, x) { for (const k of ['title', 'edited', 'online']) if (x[k] !== undefined) this.q(`UPDATE tablice SET ${k} = ? WHERE id = ?`, x[k], id); }
  async list() {
    const l = this.q('SELECT id, title, edited, online FROM tablice WHERE usunieta IS NULL ORDER BY edited DESC');
    await Promise.all(l.filter(b => b.online).map(async b => { b.online = await this.board(b.id).people().catch(() => 0); })); return l;
  }
  async create(title) {
    title = String(title ?? '').trim().slice(0, 120);
    for (;;) { const id = Array.from({ length: 6 }, () => CODE[crypto.randomInt(32)]).join(''); if (this.q('SELECT 1 FROM tablice WHERE id = ?', id)[0]) continue; await this.board(id).create(id, title); this.q('INSERT INTO tablice (id, title, edited) VALUES (?, ?, ?)', id, title, Date.now()); return { id }; }
  }
  async remove(id) { if (!this.has(id)) throw new Err(404, 'Nie ma takiej tablicy.'); this.q('UPDATE tablice SET usunieta = ?, online = 0 WHERE id = ?', Date.now(), id); await this.board(id).remove(); return {}; }

  async fetch(req) { try { return await this.route(req); } catch (e) { return fail(e); } }
  async route(req) {
    const p = new URL(req.url).pathname, post = req.method === 'POST', ip = req.headers.get('x-ip'), token = cookie(req), { auth } = this; let m;
    const setCookie = (v, age) => ({ 'Set-Cookie': `sesja=${v}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${age}${new URL(req.url).protocol === 'https:' ? '; Secure' : ''}` });
    const needPost = () => { if (!post) throw new Err(405, 'Niedozwolona metoda.'); };
    if (p === '/konto/stan') return json(200, { exists: await auth.exists(), logged: await auth.logged(token) });
    if (p === '/konto/nazwa') { needPost(); const b = await body(req); if (!await auth.logged(token)) throw new Err(401, 'Sesja wygasła. Zaloguj się ponownie.'); return json(200, { name: await auth.rename(b.name) }); }
    if (m = /^\/konto\/(setup|login|recover|logout)$/.exec(p)) {
      needPost(); const b = await body(req); if (m[1] === 'logout') { await auth.logout(token); return json(200, {}, setCookie('', 0)); }
      const r = await auth[m[1]](b, ip); return json(200, { code: r.code }, setCookie(r.token, 30 * 86400));
    }
    if (p === '/tablice' || p === '/tablice/usun') {
      const b = post && await body(req); if (!await auth.logged(token)) throw new Err(401, 'Zaloguj się ponownie.');
      return json(200, !post ? await this.list() : p === '/tablice' ? await this.create(b.title) : await this.remove(String(b.id)));
    }
    if (m = /^\/kod\/([\w-]{1,64})$/.exec(p)) { const s = this.find(m[1], ip); if (s) throw new Err(...s); const logged = await auth.logged(token); return json(200, { logged, name: logged ? await auth.name() : undefined }); }
    throw new Err(404, 'Nie ma takiego adresu.');
  }
}
