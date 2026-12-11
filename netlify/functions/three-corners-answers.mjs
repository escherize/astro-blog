// Answers from the Three Corners question pages (public/three-corners/*.html): a page's Send button
// posts what was picked, and the developer reads it back with three-corners-answers-admin.mjs.
//   POST /api/three-corners-answers  {form, answers}  -> 201 {ok, key}
// `form` names the page (lower-case letters, digits, dashes); `answers` is any JSON object the page
// built. Each post is kept under <form>/<received ISO time>-<random>, so a second Send never
// overwrites the first. Nothing about the sender is stored: no IP, no headers.
// Abuse stays cheap: Netlify drops more than 10 posts a minute from one IP, and a body is at most 64 KB.
// The pages are public, so this holds only what a visitor typed; there is nothing secret in it.
import { getStore } from '@netlify/blobs';
import { randomBytes } from 'node:crypto';

const MAX_BYTES = 64_000;

const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const isObj = (o) => o !== null && typeof o === 'object' && !Array.isArray(o);

// the reason a post is refused, or null if it is fine
export function invalid(body) {
  if (!isObj(body)) return 'body must be an object';
  if (typeof body.form !== 'string' || !/^[a-z0-9][a-z0-9-]{0,47}$/.test(body.form)) return 'form';
  if (!isObj(body.answers)) return 'answers must be an object';
  if (Object.keys(body.answers).length === 0) return 'answers is empty';
  const extra = Object.keys(body).filter((k) => k !== 'form' && k !== 'answers');
  if (extra.length) return `unknown field ${extra[0]}`;
  return null;
}

export async function handle(req, { store, now = new Date(), id = () => randomBytes(4).toString('hex') }) {
  if (req.method !== 'POST') return json(405, { error: 'POST {form, answers}' });
  if (Number(req.headers.get('content-length') ?? 0) > MAX_BYTES) return json(413, { error: 'too big' });
  const text = await req.text();
  if (Buffer.byteLength(text) > MAX_BYTES) return json(413, { error: 'too big' });
  let body;
  try { body = JSON.parse(text); } catch { return json(400, { error: 'not json' }); }
  const why = invalid(body);
  if (why) return json(400, { error: why });
  const received = now.toISOString();
  const key = `${body.form}/${received}-${id()}`;
  await store.setJSON(key, { form: body.form, received, answers: body.answers });
  return json(201, { ok: true, key });
}

export default (req) => handle(req, { store: getStore('three-corners-answers') });

export const config = {
  path: '/api/three-corners-answers',
  rateLimit: { windowLimit: 10, windowSize: 60, aggregateBy: ['ip', 'domain'] },
};
