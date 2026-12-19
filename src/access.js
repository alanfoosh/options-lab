// Who may use Options Lab: invite codes, as in Holdings Hub and Where2Park.
//
// The owner creates a code per person on /admin. The first
// phone or browser that enters the code gets a random device token (kept in its storage and
// sent with every request); once a code has as many devices as it allows, it stops working
// for new ones. Pausing, removing a device or cancelling a code applies
// on the device's next request.
//
// KV keys (namespace OL):
//   inv:<CODE>    { code, name, max, paused, created, devices: [{ id, token, added, label }] }
//   dev:<token>   { code, name, paused, added, seen, type }
//   data:<CODE>   the person's saved data, shared by the code's devices (see worker.js)
// type is the device and browser from its User-Agent ("iPhone · Safari"); label is the owner's own name for it.
// Secret ADMIN_KEY protects /api/admin/*.

export class UserError extends Error {}

const DAY = 86400e3;
const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; // no 0/O, 1/I/L

function randomCode() {
  const bytes = crypto.getRandomValues(new Uint8Array(8));
  const s = [...bytes].map((b) => ALPHABET[b % ALPHABET.length]).join('');
  return `${s.slice(0, 4)}-${s.slice(4)}`;
}

// Codes ignore case, spaces and dashes: "k7qm 3pxd" -> "K7QM-3PXD". 6 to 16 letters or digits.
export function normCode(c) {
  const s = String(c || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (s.length < 6 || s.length > 16) return null;
  return s.length === 8 ? `${s.slice(0, 4)}-${s.slice(4)}` : s;
}

const randomToken = () => [...crypto.getRandomValues(new Uint8Array(24))].map((b) => b.toString(16).padStart(2, '0')).join('');

// "iPhone · Safari", "Windows · Edge" from a User-Agent; null if it says nothing useful.
export function deviceType(ua) {
  ua = String(ua || '');
  if (!ua) return null;
  const os = /iPhone/.test(ua) ? 'iPhone' : /iPad/.test(ua) ? 'iPad' : /Android/.test(ua) ? (/Mobile/.test(ua) ? 'Android phone' : 'Android tablet')
    : /Windows/.test(ua) ? 'Windows' : /CrOS/.test(ua) ? 'Chromebook' : /Macintosh|Mac OS X/.test(ua) ? 'Mac' : /Linux/.test(ua) ? 'Linux' : null;
  const br = /Edg(e|A|iOS)?\//.test(ua) ? 'Edge' : /OPR\/|Opera/.test(ua) ? 'Opera' : /SamsungBrowser/.test(ua) ? 'Samsung Internet'
    : /Firefox|FxiOS/.test(ua) ? 'Firefox' : /Chrome|CriOS/.test(ua) ? 'Chrome' : /Safari/.test(ua) ? 'Safari' : null;
  return os && br ? `${os} · ${br}` : os || br;
}

// Checks a device token. Returns null (not ours), { paused: true }, or { name, code }.
// A device added before types were recorded gets its type on its next visit.
export async function checkDevice(env, ctx, token, ua) {
  if (!/^[a-f0-9]{48}$/.test(token || '')) return null;
  const d = await env.OL.get(`dev:${token}`, 'json');
  if (!d) return null;
  if (d.paused) return { paused: true };
  const type = !d.type && deviceType(ua);
  if (type || !d.seen || Date.now() - Date.parse(d.seen) > DAY) {
    d.seen = new Date().toISOString();
    if (type) d.type = type;
    ctx?.waitUntil?.(env.OL.put(`dev:${token}`, JSON.stringify(d)).catch((e) => console.error('device', e)));
  }
  return { name: d.name, code: d.code };
}

export async function redeem(env, rawCode, ua) {
  const code = normCode(rawCode);
  const inv = code && (await env.OL.get(`inv:${code}`, 'json'));
  if (!inv) throw new UserError("That invite code isn't valid. Check it, or ask for a new one.");
  if (inv.devices.length >= inv.max) throw new UserError('This invite code is already in use on another device. Ask for your own code.');
  const token = randomToken();
  const now = new Date().toISOString();
  await env.OL.put(`dev:${token}`, JSON.stringify({ code, name: inv.name, paused: !!inv.paused, added: now, seen: now, type: deviceType(ua) }));
  inv.devices.push({ id: token.slice(0, 8), token, added: now });
  await env.OL.put(`inv:${code}`, JSON.stringify(inv));
  return { token, name: inv.name };
}

// ---------- admin ----------

export async function sameText(a, b) {
  const enc = new TextEncoder();
  // Compare fixed-length digests, every byte, so the time taken says nothing about the key.
  const [x, y] = (await Promise.all([a, b].map((s) => crypto.subtle.digest('SHA-256', enc.encode(String(s)))))).map((d) => new Uint8Array(d));
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x[i] ^ y[i];
  return diff === 0;
}

export async function isAdmin(request, env) {
  const key = request.headers.get('x-admin');
  if (!key || !env.ADMIN_KEY || env.ADMIN_KEY.length < 12) return false;
  return sameText(key, env.ADMIN_KEY);
}

async function listInvites(env) {
  const out = [];
  let cursor;
  do {
    const page = await env.OL.list({ prefix: 'inv:', cursor });
    for (const k of page.keys) {
      const inv = await env.OL.get(k.name, 'json');
      if (!inv) continue;
      const devices = await Promise.all(inv.devices.map(async (d) => {
        const rec = await env.OL.get(`dev:${d.token}`, 'json');
        return { id: d.id, added: d.added, seen: rec?.seen || null, type: rec?.type || null, label: d.label || '' };
      }));
      const data = await env.OL.get(`data:${inv.code}`, 'json');
      out.push({ code: inv.code, name: inv.name, hasData: !!data, imported: data?.imported || null, updated: data?.updated || null, max: inv.max, paused: !!inv.paused, created: inv.created, devices });
    }
    cursor = page.list_complete ? null : page.cursor;
  } while (cursor);
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

export async function admin(env, action, b) {
  if (action === 'list') return { invites: await listInvites(env) };

  if (action === 'create') {
    const name = String(b.name || '').trim().slice(0, 60);
    const max = Math.min(3, Math.max(1, parseInt(b.max, 10) || 1));
    if (!name) throw new UserError('Add a name.');
    let code;
    if (String(b.code || '').trim()) {
      code = normCode(b.code);
      if (!code) throw new UserError('A code needs 6 to 16 letters or numbers.');
      if (await env.OL.get(`inv:${code}`)) throw new UserError(`The code ${code} is already taken.`);
    } else {
      do code = randomCode();
      while (await env.OL.get(`inv:${code}`));
    }
    await env.OL.put(`inv:${code}`, JSON.stringify({ code, name, max, paused: false, created: new Date().toISOString(), devices: [] }));
    return { code, name, max };
  }

  const code = normCode(b.code);
  const inv = code && (await env.OL.get(`inv:${code}`, 'json'));
  if (!inv) throw new UserError('No such code.');

  if (action === 'name-device') {
    const d = inv.devices.find((x) => x.id === b.id);
    if (!d) throw new UserError('No such device.');
    d.label = String(b.label || '').trim().slice(0, 40);
    await env.OL.put(`inv:${code}`, JSON.stringify(inv));
    return { ok: true, label: d.label };
  }

  if (action === 'remove-device') {
    const d = inv.devices.find((x) => x.id === b.id);
    if (!d) throw new UserError('No such device.');
    await env.OL.delete(`dev:${d.token}`);
    inv.devices = inv.devices.filter((x) => x !== d);
    await env.OL.put(`inv:${code}`, JSON.stringify(inv));
    return { ok: true };
  }

  // Copies a change onto the invite and each of its devices (a request reads only the device).
  const update = async (change) => {
    Object.assign(inv, change);
    await env.OL.put(`inv:${code}`, JSON.stringify(inv));
    await Promise.all(inv.devices.map(async (d) => {
      const rec = await env.OL.get(`dev:${d.token}`, 'json');
      if (rec) await env.OL.put(`dev:${d.token}`, JSON.stringify({ ...rec, ...change }));
    }));
    return { ok: true };
  };

  if (action === 'pause') return update({ paused: true });
  if (action === 'resume') return update({ paused: false });
  if (action === 'cancel') {
    await Promise.all(inv.devices.map((d) => env.OL.delete(`dev:${d.token}`)));
    await env.OL.delete(`inv:${code}`);
    await env.OL.delete(`data:${code}`);
    return { ok: true };
  }
  throw new UserError('Unknown action.');
}

// Signing out on a device frees its place on the code, so the code works again on the next device.
export async function signOut(env, token) {
  if (!/^[a-f0-9]{48}$/.test(token || '')) return;
  const d = await env.OL.get(`dev:${token}`, 'json');
  if (!d) return;
  await env.OL.delete(`dev:${token}`);
  const inv = await env.OL.get(`inv:${d.code}`, 'json');
  if (inv) {
    inv.devices = inv.devices.filter((x) => x.token !== token);
    await env.OL.put(`inv:${d.code}`, JSON.stringify(inv));
  }
}
