// node --test test/three-corners-answers.test.mjs   (no install needed: @netlify/blobs is stubbed; handle() is given a fake store)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';

register('data:text/javascript,' + encodeURIComponent(`
  export async function resolve(spec, ctx, next) {
    if (spec === '@netlify/blobs') return { url: 'data:text/javascript,export const getStore = () => null;', shortCircuit: true };
    return next(spec, ctx);
  }`));
const { invalid, handle } = await import('../netlify/functions/three-corners-answers.mjs');
const admin = await import('../netlify/functions/three-corners-answers-admin.mjs');

// a Netlify Blobs store as the two handlers use it: get, setJSON, list({paginate, prefix})
function fakeStore() {
  const m = new Map();
  return {
    m,
    async get(k) { return m.has(k) ? structuredClone(m.get(k)) : null; },
    async setJSON(k, data) { m.set(k, structuredClone(data)); return { modified: true }; },
    async *list({ prefix = '' } = {}) { yield { blobs: [...m.keys()].filter((k) => k.startsWith(prefix)).map((key) => ({ key })) }; },
  };
}

const NOW = new Date('2026-12-11T12:00:00Z');
let n = 0;
const env = (store = fakeStore()) => ({ store, now: NOW, id: () => `r${++n}` });
const post = (body, e, init = {}) => handle(new Request('http://x/api/three-corners-answers', { method: 'POST', body: typeof body === 'string' ? body : JSON.stringify(body), ...init }), e);
const ok = { form: 'decisions-dec11', answers: { 'trip-159': { choice: 'words', note: '' } } };

test('a good post is stored under its form, with the time it came', async () => {
  const e = env();
  const res = await post(ok, e);
  assert.equal(res.status, 201);
  const { key } = await res.json();
  assert.match(key, /^decisions-dec11\/2026-12-11T12:00:00\.000Z-r\d+$/);
  assert.deepEqual(e.store.m.get(key), { form: 'decisions-dec11', received: NOW.toISOString(), answers: ok.answers });
});

test('a second send does not overwrite the first', async () => {
  const e = env();
  await post(ok, e);
  await post(ok, e);
  assert.equal(e.store.m.size, 2);
});

test('bad bodies are refused', async () => {
  assert.equal(invalid(ok), null);
  assert.equal(invalid([]), 'body must be an object');
  assert.equal(invalid({ ...ok, form: 'Has Spaces' }), 'form');
  assert.equal(invalid({ ...ok, form: '../etc' }), 'form');
  assert.equal(invalid({ ...ok, form: 'x'.repeat(49) }), 'form');
  assert.equal(invalid({ ...ok, answers: 'yes' }), 'answers must be an object');
  assert.equal(invalid({ ...ok, answers: {} }), 'answers is empty');
  assert.equal(invalid({ ...ok, token: 'x' }), 'unknown field token');
  const e = env();
  assert.equal((await post('nope', e)).status, 400);
  assert.equal((await post({ form: 'x' }, e)).status, 400);
  assert.equal((await handle(new Request('http://x/', { method: 'GET' }), e)).status, 405);
  assert.equal(e.store.m.size, 0);
});

test('a body over 64 KB is refused', async () => {
  const e = env();
  const big = { form: 'gmtk', answers: { note: 'x'.repeat(70_000) } };
  assert.equal((await post(big, e)).status, 413);
  assert.equal((await post(ok, e, { headers: { 'content-length': '999999' } })).status, 413);
  assert.equal(e.store.m.size, 0);
});

test('admin: refused without the token, or with the token unset', async () => {
  const store = fakeStore();
  const get = (q, auth, token = 'secret') => admin.handle(new Request(`http://x/admin${q}`, { headers: auth ? { authorization: auth } : {} }), { store, token });
  assert.equal((await get('', null)).status, 401);
  assert.equal((await get('', 'Bearer wrong')).status, 401);
  assert.equal((await get('', 'Bearer secret', null)).status, 401);
  assert.equal((await get('', 'Bearer ', '')).status, 401);
});

test('admin: lists keys (all, or one form) and reads one back', async () => {
  const e = env();
  await post(ok, e);
  await post({ form: 'gmtk-smash', answers: { s1: 'accept' } }, e);
  const get = (q) => admin.handle(new Request(`http://x/admin${q}`, { headers: { authorization: 'Bearer secret' } }), { store: e.store, token: 'secret' });
  const all = await (await get('')).json();
  assert.equal(all.keys.length, 2);
  const only = await (await get('?form=gmtk-smash')).json();
  assert.equal(only.keys.length, 1);
  const one = await (await get(`?key=${encodeURIComponent(only.keys[0])}`)).json();
  assert.deepEqual(one.answers, { s1: 'accept' });
  assert.equal((await get('?key=nope')).status, 404);
  assert.equal((await admin.handle(new Request('http://x/admin', { method: 'POST' }), { store: e.store, token: 'secret' })).status, 405);
});
