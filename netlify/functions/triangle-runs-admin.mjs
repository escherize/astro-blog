// The developer's side of triangle-runs.mjs: list and download the uploaded Triangle runs.
//   GET /api/triangle-runs/admin              -> {keys}      every stored upload
//   GET /api/triangle-runs/admin?key=<key>    -> one upload  {install, tester?, build, received, run, replay}
//   GET /api/triangle-runs/admin?note=<key>   -> a playtest note's picture or clip (triangle-notes.mjs),
//                                                as stored: <build>/<install>/<note id>-img|clip
//   GET /api/triangle-runs/admin?notes=<prefix> -> {keys}    the note files under a prefix, e.g. <build>/<install>/
// Both need `Authorization: Bearer $TRIANGLE_RUNS_TOKEN`; with that env var unset, everything is refused.
// The game repo's tools/fetch-runs.mjs calls this.
import { getStore } from '@netlify/blobs';
import { timingSafeEqual } from 'node:crypto';

const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

function authorized(req, token) {
  const got = Buffer.from(req.headers.get('authorization') ?? ''), want = Buffer.from(`Bearer ${token}`);
  return !!token && got.length === want.length && timingSafeEqual(got, want);
}

export async function handle(req, { store, notes, token }) {
  if (req.method !== 'GET') return json(405, { error: 'GET only' });
  if (!authorized(req, token)) return json(401, { error: 'token' });
  const prefix = new URL(req.url).searchParams.get('notes');
  if (prefix !== null) {
    const keys = [];
    for await (const page of notes.list({ prefix, paginate: true })) keys.push(...page.blobs.map((b) => b.key));
    return json(200, { keys });
  }
  const note = new URL(req.url).searchParams.get('note');
  if (note) {
    const v = await notes.getWithMetadata(note, { type: 'arrayBuffer' });
    return v ? new Response(v.data, { headers: { 'content-type': v.metadata?.type || 'application/octet-stream' } }) : json(404, { error: 'no such note file' });
  }
  const key = new URL(req.url).searchParams.get('key');
  if (key) {
    const v = await store.get(key, { type: 'json' });
    return v ? json(200, v) : json(404, { error: 'no such key' });
  }
  const keys = [];
  for await (const page of store.list({ paginate: true })) keys.push(...page.blobs.map((b) => b.key));
  return json(200, { keys });
}

export default (req) => handle(req, { store: getStore('triangle-runs'), notes: getStore('triangle-notes'), token: process.env.TRIANGLE_RUNS_TOKEN });

// (a wrong token costs a guesser a minute per 300 tries; fetch-runs needs one call per run)
export const config = { path: '/api/triangle-runs/admin', rateLimit: { windowLimit: 300, windowSize: 60, aggregateBy: ['ip', 'domain'] } };
