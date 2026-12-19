// A playtest note's picture and voice clip from the Triangle game (Three Corners, TRIP-253). The note
// itself (tags, text, box, game state) rides the run upload in triangle-runs.mjs, as run.notes; this
// stores what is too big for that JSON, beside it:
//   POST /api/triangle-notes?install=<id>&build=<id>&id=<note id>&kind=img|clip|video   body: the bytes
// An img is a JPEG of the box the player drew; a clip is up to 30 s of audio from MediaRecorder.
// Stored in the Netlify Blobs store "triangle-notes" under <build>/<install>/<note id>-<kind>, with its
// content type, once (a second upload of the same key writes nothing). triangle-runs-admin.mjs reads
// them back (?note=<key>). As with runs, nothing about the sender is stored. Abuse stays cheap: Netlify
// drops more than 20 posts a minute from one IP, a body is at most 512 KB (4 MB for video), and an install gets 60
// files a day ("triangle-runs-counts" under notes/<day>/<install>).
import { getStore } from '@netlify/blobs';

const MAX_BYTES = 512_000;
const PER_INSTALL_PER_DAY = 60;
const TYPES = { img: ['image/jpeg'], clip: ['audio/webm', 'audio/ogg', 'audio/mp4'], video: ['video/webm'] };

const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

// the reason an upload is refused, or null if it is fine
export function invalid(q, type) {
  if (!/^[a-f0-9]{16,64}$/.test(q.get('install') ?? '')) return 'install';
  if (!/^[\w.-]{1,40}$/.test(q.get('build') ?? '')) return 'build';
  if (!/^[a-f0-9]{8,32}$/.test(q.get('id') ?? '')) return 'id';
  const kind = q.get('kind');
  if (!TYPES[kind]) return 'kind';
  if (!TYPES[kind].includes(type.split(';')[0].trim())) return 'content type';
  return null;
}

export async function handle(req, { store, counts, now = new Date() }) {
  if (req.method !== 'POST') return json(405, { error: 'POST a note picture or clip' });
  const q = new URL(req.url).searchParams, type = req.headers.get('content-type') ?? '';
  const limit = q.get('kind') === 'video' ? 4_000_000 : MAX_BYTES;
  if (Number(req.headers.get('content-length') ?? 0) > limit) return json(413, { error: 'too big' });
  const why = invalid(q, type);
  if (why) return json(400, { error: why });
  const body = await req.arrayBuffer();
  if (body.byteLength > limit) return json(413, { error: 'too big' });
  if (!body.byteLength) return json(400, { error: 'empty' });
  const install = q.get('install');
  const countKey = `notes/${now.toISOString().slice(0, 10)}/${install}`;
  const count = (await counts.get(countKey, { type: 'json' })) ?? 0;
  if (count >= PER_INSTALL_PER_DAY) return json(429, { error: 'enough notes from this install today' });
  const key = `${q.get('build')}/${install}/${q.get('id')}-${q.get('kind')}`;
  const res = await store.set(key, body, { metadata: { type, received: now.toISOString() }, onlyIfNew: true });
  if (res.modified) await counts.setJSON(countKey, count + 1);
  return json(res.modified ? 201 : 200, { ok: true });
}

export default (req) => handle(req, { store: getStore('triangle-notes'), counts: getStore('triangle-runs-counts') });

export const config = {
  path: '/api/triangle-notes',
  rateLimit: { windowLimit: 20, windowSize: 60, aggregateBy: ['ip', 'domain'] },
};
