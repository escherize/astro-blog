// node --test test/triangle-runs.test.mjs   (no install needed: @netlify/blobs is stubbed; handle() is given fake stores)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';

// the function imports getStore from @netlify/blobs; resolve that to an empty stand-in
register('data:text/javascript,' + encodeURIComponent(`
  export async function resolve(spec, ctx, next) {
    if (spec === '@netlify/blobs') return { url: 'data:text/javascript,export const getStore = () => null;', shortCircuit: true };
    return next(spec, ctx);
  }`));
const { invalid, handle, runDay } = await import('../netlify/functions/triangle-runs.mjs');

// a Netlify Blobs store as handle() uses it: get, getWithMetadata, setJSON with onlyIfNew / onlyIfMatch
function fakeStore() {
  const m = new Map();
  let n = 0;
  return {
    m,
    async get(k) { return m.has(k) ? structuredClone(m.get(k).data) : null; },
    async getWithMetadata(k) { return m.has(k) ? { data: structuredClone(m.get(k).data), etag: m.get(k).etag, metadata: {} } : null; },
    async setJSON(k, data, o = {}) {
      if (o.onlyIfNew && m.has(k)) return { modified: false };
      if (o.onlyIfMatch && m.get(k)?.etag !== o.onlyIfMatch) return { modified: false };
      const etag = `e${++n}`;
      m.set(k, { data: structuredClone(data), etag });
      return { modified: true, etag };
    },
  };
}

const NOW = new Date('2026-11-28T12:00:00Z');
const upload = ({ end = 'died', to = 50, at = '2026-11-28T11:00:00.000Z', v = 2, id = 'abc1' } = {}) => ({
  v: 1, install: 'a'.repeat(32), build: 'b1',
  run: { at, end, class: 'Knight', rooms: [], replay: id, from: 10, to },
  replay: { v, id, seed: 7, unlocked: [], class: 0, steps: to, log: [['i', 0, 1], ['i', 20, 0], ['i', 60, 1]] },
});
const post = (body, env) => handle(new Request('http://x/api/triangle-runs', { method: 'POST', body: JSON.stringify(body) }), env);
const env = () => ({ store: fakeStore(), counts: fakeStore(), now: NOW });
const stored = (e) => [...e.store.m.entries()].map(([k, v]) => [k, v.data.run.end, v.data.run.to]);
const countOf = (e) => e.counts.m.get(`2026-11-28/${'a'.repeat(32)}`)?.data;

test('replay v1 and v2 are accepted, v3 is not', () => {
  assert.equal(invalid(upload({ v: 1 })), null);
  assert.equal(invalid(upload({ v: 2 })), null);
  assert.equal(invalid(upload({ v: 3 })), 'replay header');
});

test('end ongoing is accepted, an unknown end is not', async () => {
  assert.equal(invalid(upload({ end: 'ongoing' })), null);
  assert.equal(invalid(upload({ end: 'paused' })), 'run fields');
  const e = env();
  assert.equal((await post(upload({ end: 'ongoing' }), e)).status, 201);
  assert.deepEqual(stored(e), [['b1/2026-11-28/' + 'a'.repeat(32) + '/abc1-10', 'ongoing', 50]]);
});

test('a final upload overwrites its checkpoint, and counts once', async () => {
  const e = env();
  assert.equal((await post(upload({ end: 'ongoing', to: 40 }), e)).status, 201);
  assert.equal((await post(upload({ end: 'ongoing', to: 45 }), e)).status, 201); // a later checkpoint
  assert.equal((await post(upload({ end: 'died', to: 50 }), e)).status, 201);
  assert.deepEqual(stored(e).map((r) => r.slice(1)), [['died', 50]]);
  assert.equal(countOf(e), 1);
  // the replay log is trimmed to the final run.to
  assert.deepEqual([...e.store.m.values()][0].data.replay.log, [['i', 0, 1], ['i', 20, 0]]);
});

test('a checkpoint never overwrites a final run, nor a later checkpoint', async () => {
  const e = env();
  await post(upload({ end: 'won', to: 50 }), e);
  assert.equal((await post(upload({ end: 'ongoing', to: 60 }), e)).status, 200);
  assert.equal((await post(upload({ end: 'left', to: 70 }), e)).status, 200); // nor does another final
  assert.deepEqual(stored(e).map((r) => r.slice(1)), [['won', 50]]);
  const f = env();
  await post(upload({ end: 'ongoing', to: 50 }), f);
  assert.equal((await post(upload({ end: 'ongoing', to: 40 }), f)).status, 200); // a beacon that came late
  assert.deepEqual(stored(f).map((r) => r.slice(1)), [['ongoing', 50]]);
  assert.equal(countOf(e), 1);
});

test('the key has the day the run began, the count the server day', async () => {
  const e = env();
  await post(upload({ end: 'ongoing', at: '2026-11-27T23:59:00.000Z' }), e);
  await post(upload({ end: 'died', at: '2026-11-27T23:59:00.000Z' }), e); // sent after midnight: same key
  assert.deepEqual(stored(e).map((r) => r.slice(0, 2)), [['b1/2026-11-27/' + 'a'.repeat(32) + '/abc1-10', 'died']]);
  assert.equal(countOf(e), 1);
  assert.equal(runDay('2026-11-27T23:59:00Z', NOW), '2026-11-27');
  assert.equal(runDay('2020-01-01T00:00:00Z', NOW), '2026-11-28'); // too old
  assert.equal(runDay('2027-06-01T00:00:00Z', NOW), '2026-11-28'); // in the future
  assert.equal(runDay('yesterday', NOW), '2026-11-28');
  assert.equal(runDay(12345, NOW), '2026-11-28');
});

test('the 40 a day limit counts runs, not uploads', async () => {
  const e = env();
  e.counts.m.set(`2026-11-28/${'a'.repeat(32)}`, { data: 39, etag: 'x' });
  assert.equal((await post(upload({ end: 'ongoing', id: 'r1' }), e)).status, 201); // the 40th run
  assert.equal((await post(upload({ end: 'died', id: 'r1' }), e)).status, 201); // its end still lands
  assert.equal(countOf(e), 40);
  assert.equal((await post(upload({ end: 'ongoing', id: 'r2' }), e)).status, 429); // a 41st run does not
});

test('the other checks still hold', async () => {
  assert.equal(invalid({ ...upload(), v: 2 }), 'v must be 1');
  assert.equal(invalid({ ...upload(), install: 'XYZ' }), 'install');
  assert.equal(invalid({ ...upload(), run: { ...upload().run, to: 999 } }), 'run steps');
  const e = env();
  assert.equal((await post('nope', e)).status, 400);
  assert.equal((await handle(new Request('http://x/', { method: 'GET' }), e)).status, 405);
});

test('a note uploads on its own, keyed by its id, kept once, counted apart from runs (TRIP-336)', async () => {
  const note = (id = 'a1b2c3d4e5f6') => { const u = upload({ end: 'note', to: 10 }); u.run.notes = [{ id, tags: [], text: 'funny' }]; u.replay.log = []; return u; };
  assert.equal(invalid(note()), null);
  assert.equal(invalid({ ...note(), run: { ...note().run, notes: [] } }), 'note');
  assert.equal(invalid({ ...note(), run: { ...note().run, notes: [{ id: 'NOT HEX' }] } }), 'note');
  const e = env();
  assert.equal((await post(note(), e)).status, 201);
  assert.equal((await post(note(), e)).status, 200); // a retry from the next load writes nothing
  assert.equal((await post(upload({ end: 'ongoing' }), e)).status, 201); // a run at the same step is its own key
  assert.deepEqual(stored(e).map((r) => r[0]), ['b1/2026-11-28/' + 'a'.repeat(32) + '/note-a1b2c3d4e5f6', 'b1/2026-11-28/' + 'a'.repeat(32) + '/abc1-10']);
  assert.equal(countOf(e), 1);
  assert.equal(e.counts.m.get(`2026-11-28/${'a'.repeat(32)}/notes`)?.data, 1);
});

async function saved(body) {
  const e = env();
  const response = await post(body, e);
  assert.equal(response.status, 201);
  assert.deepEqual(await response.json(), { ok: true });
  return [...e.store.m.values()][0].data;
}

test('all game group formats survive on uploads and standalone notes', async () => {
  for (const tester of ['owner', 'anon', 't2', 't9', 't10', 't' + '9'.repeat(23)]) {
    const body = upload({ end: 'note' });
    body.run.testerCodes = 1;
    body.run.notes = [{ id: 'abcdef12', tester }];
    const data = await saved({ ...body, tester });
    assert.equal(data.tester, tester);
    assert.deepEqual(data.run, body.run);
  }
});

test('legacy, missing and malformed labels become anon without dropping the upload', async () => {
  for (const tester of [undefined, null, '', 'legacy_tag', 'OWNER', ' owner', 't0', 't1',
    't02', 't' + '1'.repeat(24), 2, ['owner'], { tester: 't2' }]) {
    const body = upload({ v: 1 });
    body.run.notes = [{ tester, text: 'synthetic' }];
    const data = await saved({ ...body, tester });
    assert.equal(data.tester, 'anon');
    assert.deepEqual(data.run.notes, [{ tester: 'anon', text: 'synthetic' }]);
    assert.equal('testerCodes' in data.run, false);
  }
});

test('mixed checkpoint labels are independent throughout the stored record', async () => {
  const body = upload({ end: 'ongoing' });
  body.tester = 'owner';
  body.run.tester = 'legacy_tag';
  body.run.notes = [{ tester: 't3' }, {}, null, { tester: 'legacy_tag' }];
  body.replay.extra = [{ nested: { tester: 'legacy_tag', keep: true } }];
  const data = await saved(body);
  assert.equal(data.tester, 'owner');
  assert.equal(data.run.tester, 'anon');
  assert.deepEqual(data.run.notes, [{ tester: 't3' }, { tester: 'anon' }, null, { tester: 'anon' }]);
  assert.deepEqual(data.replay.extra, [{ nested: { tester: 'anon', keep: true } }]);
  assert.ok(!JSON.stringify(data).includes('legacy_tag'));
});
