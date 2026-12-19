// node --test test/triangle-notes.test.mjs   (no install needed: @netlify/blobs is stubbed; handle() is given fake stores)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';

register('data:text/javascript,' + encodeURIComponent(`
  export async function resolve(spec, ctx, next) {
    if (spec === '@netlify/blobs') return { url: 'data:text/javascript,export const getStore = () => null;', shortCircuit: true };
    return next(spec, ctx);
  }`));
const { handle } = await import('../netlify/functions/triangle-notes.mjs');
const admin = await import('../netlify/functions/triangle-runs-admin.mjs');

// a Netlify Blobs store as the functions use it: get, getWithMetadata, set and setJSON (onlyIfNew)
function fakeStore() {
  const m = new Map();
  return {
    m,
    async get(k) { return m.has(k) ? m.get(k).data : null; },
    async getWithMetadata(k) { return m.has(k) ? { data: m.get(k).data, metadata: m.get(k).metadata } : null; },
    async set(k, data, o = {}) { if (o.onlyIfNew && m.has(k)) return { modified: false }; m.set(k, { data, metadata: o.metadata }); return { modified: true }; },
    async setJSON(k, data) { m.set(k, { data }); return { modified: true }; },
    async *list({ prefix = '' }) { yield { blobs: [...m.keys()].filter((k) => k.startsWith(prefix)).map((key) => ({ key })) }; },
  };
}
const NOW = new Date('2026-12-11T12:00:00Z'), INSTALL = 'a'.repeat(32);
const env = () => ({ store: fakeStore(), counts: fakeStore(), now: NOW });
const q = (o = {}) => new URLSearchParams({ install: INSTALL, build: 'b1', id: 'c0ffee123456', kind: 'img', ...o });
const post = (e, { query = q(), type = 'image/jpeg', body = new Uint8Array([255, 216, 1, 2]) } = {}) =>
  handle(new Request(`http://x/api/triangle-notes?${query}`, { method: 'POST', headers: { 'content-type': type }, body }), e);

test('a picture and a clip are stored beside the run, keyed by the note id', async () => {
  const e = env();
  assert.equal((await post(e)).status, 201);
  assert.equal((await post(e, { query: q({ kind: 'clip' }), type: 'audio/webm;codecs=opus', body: new Uint8Array(900) })).status, 201);
  assert.deepEqual([...e.store.m.keys()], [`b1/${INSTALL}/c0ffee123456-img`, `b1/${INSTALL}/c0ffee123456-clip`]);
  assert.equal(e.store.m.get(`b1/${INSTALL}/c0ffee123456-clip`).metadata.type, 'audio/webm;codecs=opus');
  assert.equal(e.counts.m.get(`notes/2026-12-11/${INSTALL}`).data, 2);
  assert.equal((await post(e)).status, 200); // sent again: written once
  assert.equal(e.counts.m.get(`notes/2026-12-11/${INSTALL}`).data, 2);
});

test('bad uploads are refused', async () => {
  const e = env(), err = async (r) => [(await r).status, (await (await r).json()).error];
  assert.deepEqual(await err(post(e, { query: q({ install: 'XYZ' }) })), [400, 'install']);
  assert.deepEqual(await err(post(e, { query: q({ id: '../x' }) })), [400, 'id']);
  assert.deepEqual(await err(post(e, { query: q({ kind: 'movie' }) })), [400, 'kind']);
  assert.deepEqual(await err(post(e, { type: 'text/html' })), [400, 'content type']);
  assert.deepEqual(await err(post(e, { body: new Uint8Array(0) })), [400, 'empty']);
  assert.deepEqual(await err(post(e, { body: new Uint8Array(600_000) })), [413, 'too big']);
  e.counts.m.set(`notes/2026-12-11/${INSTALL}`, { data: 60 });
  assert.deepEqual(await err(post(e)), [429, 'enough notes from this install today']);
  assert.equal((await handle(new Request('http://x/', { method: 'GET' }), e)).status, 405);
  assert.equal(e.store.m.size, 0);
});

test('the admin reads a note file back with its type, behind the token', async () => {
  const notes = fakeStore();
  await notes.set('b1/x/c0ffee123456-img', new Uint8Array([1, 2, 3]).buffer, { metadata: { type: 'image/jpeg' } });
  const get = (key, auth = 'Bearer t') => admin.handle(new Request(`http://x/api/triangle-runs/admin?note=${encodeURIComponent(key)}`, { headers: { authorization: auth } }), { store: fakeStore(), notes, token: 't' });
  const res = await get('b1/x/c0ffee123456-img');
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('content-type'), 'image/jpeg');
  assert.deepEqual([...new Uint8Array(await res.arrayBuffer())], [1, 2, 3]);
  assert.equal((await get('b1/x/nope-img')).status, 404);
  assert.equal((await get('b1/x/c0ffee123456-img', 'Bearer wrong')).status, 401);
});
test('the admin lists the note files under a prefix, behind the token (TRIP-336)', async () => {
  const notes = fakeStore();
  for (const k of ['b1/x/c0ffee123456-img', 'b1/x/c0ffee123456-clip', 'b1/y/beef00000000-img']) await notes.set(k, new Uint8Array([1]).buffer);
  const get = (q, auth = 'Bearer t') => admin.handle(new Request(`http://x/api/triangle-runs/admin?notes=${encodeURIComponent(q)}`, { headers: { authorization: auth } }), { store: fakeStore(), notes, token: 't' });
  assert.deepEqual((await (await get('b1/x/')).json()).keys, ['b1/x/c0ffee123456-img', 'b1/x/c0ffee123456-clip']);
  assert.equal((await get('b1/x/', 'Bearer wrong')).status, 401);
});

test('WebM video has a separate size limit and shares the daily quota', async () => {
  const e = env(), query = q({ kind: 'video' }), type = 'video/webm';
  assert.equal((await post(e, { query })).status, 400);
  assert.equal((await post(e, { type })).status, 400);
  assert.equal((await post(e, { query: q({ kind: 'clip' }), type: 'audio/webm', body: new Uint8Array(512001) })).status, 413);
  assert.equal((await post(e, { query, type, body: new Uint8Array(4000001) })).status, 413);
  assert.equal((await handle(new Request('http://x/?' + query, { method: 'POST', headers: {
    'content-type': type, 'content-length': '4000001' }, body: 'x' }), e)).status, 413);
  assert.equal((await post(e, { query, type, body: new Uint8Array(4000000) })).status, 201);
  assert.equal(e.store.m.get(`b1/${INSTALL}/c0ffee123456-video`).metadata.type, type);
  e.counts.m.set(`notes/2026-12-11/${INSTALL}`, { data: 60 });
  assert.equal((await post(e, { query, type })).status, 429);
});
