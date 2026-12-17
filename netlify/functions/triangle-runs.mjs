// Run logs from the Triangle game (public/triangle/), so its developer can play real runs back.
//   POST /api/triangle-runs  {v: 1, install, tester?, build, run, replay}  one run and its replay
// (the developer reads them back with triangle-runs-admin.mjs)
// Uploads go to the Netlify Blobs store "triangle-runs" under <build>/<day>/<install>/<replay>-<from>,
// <day> being the day the run began (run.at). A run in progress is sent as it goes (run.end
// 'ongoing', a checkpoint) and again when it ends, all under its one key: a checkpoint replaces an
// older checkpoint, a finished run (died, won, left) replaces a checkpoint, and nothing replaces a
// finished run. A playtest note is sent the moment it is written as a record of its own (run.end
// 'note', run.notes holding just it, the replay without inputs), under <build>/<day>/<install>/note-<note id>,
// and kept once. "triangle-runs-counts" holds how many runs (and, apart, notes) each install began storing each day.
// Nothing about the sender is stored: no IP, no headers. `install` is a random id the game made.
// Tester groups are unverified feedback hints only. They establish neither authorship nor permission.
// Abuse stays cheap: Netlify drops more than 10 posts a minute from one IP (that check is Netlify's,
// and we never see the IP), a body is at most 1 MB, an install gets 40 runs a day (a run's
// checkpoints and end count once), and a retry of a run already finished writes nothing.
import { getStore } from '@netlify/blobs';

const MAX_BYTES = 1_000_000;
const PER_INSTALL_PER_DAY = 40;
const ENDS = ['died', 'won', 'left', 'ongoing', 'note'];
const DAY_MS = 86_400_000;
// Match the game's testers.js, including the full range of numbered groups.
const GROUP = /^(?:owner|anon|t(?:[2-9]|[1-9][0-9]{1,22}))$/;
const group = (value) => typeof value === 'string' && GROUP.test(value) ? value : 'anon';

const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const isInt = (n) => Number.isInteger(n) && n >= 0;
const isObj = (o) => o !== null && typeof o === 'object' && !Array.isArray(o);

// The admin export returns the stored JSON verbatim. Visit even unknown fields
// in the record, without relying on the call stack for deeply nested JSON.
function normalizeTesters(body) {
  const pending = [body];
  while (pending.length) {
    const item = pending.pop();
    for (const [key, value] of Object.entries(item)) {
      if (key === 'tester') item[key] = group(value);
      else if (value !== null && typeof value === 'object') pending.push(value);
    }
  }
  // Older clients can omit labels. Never infer a note's group from the uploader.
  body.tester ??= 'anon';
  if (Array.isArray(body.run.notes)) {
    for (const note of body.run.notes) {
      if (isObj(note)) note.tester ??= 'anon';
    }
  }
}

// the reason an upload is refused, or null if it is fine
export function invalid(body) {
  if (!isObj(body) || body.v !== 1) return 'v must be 1';
  const { install, build, run, replay } = body;
  if (typeof install !== 'string' || !/^[a-f0-9]{16,64}$/.test(install)) return 'install';
  if (typeof build !== 'string' || !/^[\w.-]{1,40}$/.test(build)) return 'build';
  if (!isObj(run) || !isObj(replay)) return 'run and replay must be objects';
  if (typeof replay.id !== 'string' || !/^[a-z0-9]{1,16}$/.test(replay.id) || run.replay !== replay.id) return 'replay id';
  if (![1, 2].includes(replay.v) || !Number.isFinite(replay.seed) || !Array.isArray(replay.unlocked) || !isInt(replay.class) || !isInt(replay.steps)) return 'replay header';
  if (!Array.isArray(replay.log) || !replay.log.every((e) => Array.isArray(e) && typeof e[0] === 'string' && isInt(e[1]))) return 'replay log';
  if (!isInt(run.from) || !isInt(run.to) || run.from > run.to || run.to > replay.steps) return 'run steps';
  if (!ENDS.includes(run.end) || typeof run.class !== 'string' || !Array.isArray(run.rooms)) return 'run fields';
  if (run.end === 'note' && !(Array.isArray(run.notes) && run.notes.length === 1 && /^[a-f0-9]{8,32}$/.test(run.notes[0]?.id))) return 'note';
  return null;
}

// the UTC day a run began (run.at), if that is a sane time in the last 30 days; else today
export function runDay(at, now) {
  const t = typeof at === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(at) ? Date.parse(at) : NaN;
  const ok = Number.isFinite(t) && t <= now.getTime() + DAY_MS && t >= now.getTime() - 30 * DAY_MS;
  return (ok ? new Date(t) : now).toISOString().slice(0, 10);
}

export async function handle(req, { store, counts, now = new Date() }) {
  if (req.method === 'POST') {
    if (Number(req.headers.get('content-length') ?? 0) > MAX_BYTES) return json(413, { error: 'too big' });
    const text = await req.text();
    if (Buffer.byteLength(text) > MAX_BYTES) return json(413, { error: 'too big' });
    let body;
    try { body = JSON.parse(text); } catch { return json(400, { error: 'not json' }); }
    const why = invalid(body);
    if (why) return json(400, { error: why });
    const { install, tester, build, run, replay } = body;
    const key = `${build}/${runDay(run.at, now)}/${install}/${run.end === 'note' ? `note-${run.notes[0].id}` : `${replay.id}-${run.from}`}`;
    const prior = await store.getWithMetadata(key, { type: 'json' });
    if (prior) {
      // a finished run stays; a checkpoint gives way to its end, or to a later checkpoint
      const was = prior.data?.run;
      if (was?.end !== 'ongoing' || (run.end === 'ongoing' && run.to <= was.to)) return json(200, { ok: true });
    }
    // (a count per install and server day, not a list: it is not atomic, but only has to be about right)
    const countKey = `${now.toISOString().slice(0, 10)}/${install}${run.end === 'note' ? '/notes' : ''}`;
    const count = prior ? 0 : (await counts.get(countKey, { type: 'json' })) ?? 0;
    if (!prior && count >= PER_INSTALL_PER_DAY) return json(429, { error: 'enough runs from this install today' });
    // only the steps this run needs: a replay plays from step 0 up to run.to
    const kept = { ...replay, log: replay.log.filter((e) => e[1] < run.to) };
    const record = { install, tester, build, received: now.toISOString(), run, replay: kept };
    normalizeTesters(record);
    // (written only if the key is as read: two uploads of one run at once do not undo each other)
    const res = await store.setJSON(key, record, prior ? { onlyIfMatch: prior.etag } : { onlyIfNew: true });
    if (res.modified && !prior) await counts.setJSON(countKey, count + 1);
    return json(res.modified ? 201 : 200, { ok: true });
  }
  return json(405, { error: 'POST a run' });
}

export default (req) => handle(req, { store: getStore('triangle-runs'), counts: getStore('triangle-runs-counts') });

export const config = {
  path: '/api/triangle-runs',
  rateLimit: { windowLimit: 10, windowSize: 60, aggregateBy: ['ip', 'domain'] },
};
