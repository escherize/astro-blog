// The developer's side of three-corners-answers.mjs: list and read the answers the question pages sent.
//   GET /api/three-corners-answers/admin               -> {keys}   every stored answer, oldest first
//   GET /api/three-corners-answers/admin?form=<form>   -> {keys}   only that page's
//   GET /api/three-corners-answers/admin?key=<key>     -> one answer  {form, received, answers}
// All need `Authorization: Bearer $TRIANGLE_RUNS_TOKEN` (the run uploads' token); with it unset, everything is refused.
// The game repo's tools/fetch-answers.mjs calls this.
import { getStore } from '@netlify/blobs';
import { timingSafeEqual } from 'node:crypto';

const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

function authorized(req, token) {
  const got = Buffer.from(req.headers.get('authorization') ?? ''), want = Buffer.from(`Bearer ${token}`);
  return !!token && got.length === want.length && timingSafeEqual(got, want);
}

export async function handle(req, { store, token }) {
  if (req.method !== 'GET') return json(405, { error: 'GET only' });
  if (!authorized(req, token)) return json(401, { error: 'token' });
  const params = new URL(req.url).searchParams, key = params.get('key'), form = params.get('form');
  if (key) {
    const v = await store.get(key, { type: 'json' });
    return v ? json(200, v) : json(404, { error: 'no such key' });
  }
  const keys = [];
  for await (const page of store.list({ paginate: true, ...(form && { prefix: `${form}/` }) })) keys.push(...page.blobs.map((b) => b.key));
  return json(200, { keys: keys.sort() });
}

export default (req) => handle(req, { store: getStore('three-corners-answers'), token: process.env.TRIANGLE_RUNS_TOKEN });

export const config = { path: '/api/three-corners-answers/admin', rateLimit: { windowLimit: 300, windowSize: 60, aggregateBy: ['ip', 'domain'] } };
