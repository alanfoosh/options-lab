// Options Lab on a Cloudflare Worker.
// - public/ holds the page (built from the artifact source by build_hosted.py --worker) and the admin page.
// - /api/* is handled here. Access is by invite code (src/access.js), as in Holdings Hub and Where2Park.
// - Each code's saved data (Alpha Vantage key, saved tickers, put watch list, cost basis and bought options)
//   is one KV entry, data:<CODE> = { favs, put_watch, cost_basis, av_key, updated, imported }, shared by the code's devices.
// - /api/admin/import copies a person's row from the old Supabase app (GitHub Pages version) into their code,
//   with a migration token made in Supabase (function options_lab_export). The old app keeps working unchanged.
import { checkDevice, redeem, isAdmin, admin, signOut, normCode, UserError } from './access.js';

const FIELDS = ['favs', 'put_watch', 'cost_basis', 'av_key'];
const MAX_BODY = 256 * 1024;

const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });

async function body(request) {
  const text = await request.text();
  if (text.length > MAX_BODY) throw new UserError('That is too much data to save.');
  try { return text ? JSON.parse(text) : {}; } catch { throw new UserError('Bad request.'); }
}

const getData = async (env, code) => (await env.OL.get(`data:${code}`, 'json')) || {};

async function importFromSupabase(env, code, token) {
  token = String(token || '').trim();
  if (!token) throw new UserError('Paste the migration token for this person.');
  if (!env.SUPABASE_URL || !env.SUPABASE_KEY) throw new UserError('The Supabase address is not set on the Worker.');
  const r = await fetch(`${env.SUPABASE_URL}/rest/v1/rpc/options_lab_export`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', apikey: env.SUPABASE_KEY, authorization: `Bearer ${env.SUPABASE_KEY}` },
    body: JSON.stringify({ p_token: token }),
  });
  if (!r.ok) throw new UserError(`Supabase answered HTTP ${r.status}.`);
  const row = await r.json();
  if (!row) throw new UserError("That migration token isn't valid, or has expired.");
  const old = await getData(env, code);
  const data = { ...old, updated: new Date().toISOString(), imported: { at: new Date().toISOString(), from: row.email || null, oldUpdated: row.updated_at || null } };
  for (const f of FIELDS) if (row[f] != null) data[f] = row[f];
  await env.OL.put(`data:${code}`, JSON.stringify(data));
  return { ok: true, email: row.email || null, fields: FIELDS.filter((f) => row[f] != null) };
}

async function handle(request, env, ctx) {
  const url = new URL(request.url);
  const path = url.pathname;

  if (path === '/api/redeem' && request.method === 'POST') {
    const b = await body(request);
    return json(await redeem(env, b.code, request.headers.get('user-agent')));
  }

  if (path.startsWith('/api/admin/')) {
    if (!(await isAdmin(request, env))) return json({ error: 'Wrong admin key.' }, 403);
    const action = path.slice('/api/admin/'.length);
    const b = request.method === 'POST' ? await body(request) : {};
    if (action === 'import') {
      const code = normCode(b.code), inv = code && (await env.OL.get(`inv:${code}`, 'json'));
      if (!inv) throw new UserError('No such code.');
      return json(await importFromSupabase(env, inv.code, b.token));
    }
    return json(await admin(env, action, b));
  }

  // Everything below needs a device that has entered a code.
  const token = request.headers.get('x-device');
  if (path === '/api/signout' && request.method === 'POST') { await signOut(env, token); return json({ ok: true }); }
  const dev = await checkDevice(env, ctx, token, request.headers.get('user-agent'));
  if (!dev) return json({ error: 'code' }, 401);
  if (dev.paused) return json({ error: 'Your access has been paused. Ask the person who invited you.', paused: true }, 403);

  if (path === '/api/me' && request.method === 'GET') {
    const d = await getData(env, dev.code);
    const data = {};
    for (const f of FIELDS) data[f] = d[f] ?? null;
    return json({ name: dev.name, data });
  }

  const m = path.match(/^\/api\/data\/([a-z_]+)$/);
  if (m && request.method === 'PUT') {
    const field = m[1];
    if (!FIELDS.includes(field)) return json({ error: 'Unknown field.' }, 404);
    const b = await body(request);
    let value = b.value ?? null;
    if (field === 'av_key' && value != null) value = String(value).trim().slice(0, 100) || null;
    const d = await getData(env, dev.code);
    d[field] = value;
    d.updated = new Date().toISOString();
    await env.OL.put(`data:${dev.code}`, JSON.stringify(d));
    return json({ ok: true });
  }

  return json({ error: 'Not found.' }, 404);
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (!url.pathname.startsWith('/api/')) return env.ASSETS.fetch(request);
    try {
      return await handle(request, env, ctx);
    } catch (e) {
      if (e instanceof UserError) return json({ error: e.message }, 400);
      console.error(e);
      return json({ error: 'Something went wrong. Try again.' }, 500);
    }
  },
};
