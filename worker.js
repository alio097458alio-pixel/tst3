// مزامنة ذكية: تعمل كل دقيقة، وتطلب الـ API فقط عند الحاجة
const HOST = 'football-live-streaming-api.p.rapidapi.com';
const MIN = 60000;
const CONFIG = {
  RAPIDAPI_KEY: 'f21513f461mshbb73f8a3498b762p1c3613jsnf7e9a449c881',
  DB_URL: 'https://ali1-2ac52-default-rtdb.firebaseio.com',
  LIVE_MINUTES: 8,
  IDLE_MINUTES: 60,
  DAILY_LIMIT: 90,
  KEEP_HOURS: 24
};
export default {
  async scheduled(e, env, ctx) { ctx.waitUntil(sync({ ...CONFIG, ...env })); }
};

async function db(env, path, method = 'GET', body) {
  const r = await fetch(`${env.DB_URL}/koora${path}.json?auth=${env.DB_SECRET}`,
    { method, body: body && JSON.stringify(body) });
  if (!r.ok) throw new Error('Firebase ' + r.status);
  return r.json();
}

const pick = (...v) => v.find(x => x !== undefined && x !== null && x !== '');
const time = v => { const n = Number(v); return n ? (n < 1e12 ? n * 1000 : n) : (Date.parse(v) || 0); };

// لا نأخذ روابط البث من الـ API، البيانات الرياضية فقط
function normalize(m) {
  const h = m.home_team || m.homeTeam || m.home || {}, a = m.away_team || m.awayTeam || m.away || {};
  const s = String(pick(m.status, m.match_status, '')).toLowerCase();
  return {
    id: String(pick(m.id, m.match_id, m.matchId, '')).replace(/[.#$\[\]\/]/g, '_'),
    home: pick(h.name, typeof h === 'string' ? h : null, m.home_team_name, '—'),
    away: pick(a.name, typeof a === 'string' ? a : null, m.away_team_name, '—'),
    homeLogo: pick(h.logo, m.home_team_logo, ''), awayLogo: pick(a.logo, m.away_team_logo, ''),
    league: pick(m.league?.name, m.league_name, typeof m.league === 'string' ? m.league : null, 'مباريات أخرى'),
    score: String(pick(m.score?.current, typeof m.score === 'string' ? m.score : null,
      m.home_score != null ? `${m.home_score} - ${m.away_score}` : null, '')),
    start: time(pick(m.start_time, m.startTime, m.kickoff, m.timestamp, m.date)),
    status: /finish|ended|full|^ft$/.test(s) ? 'finished' : /live|1h|2h|half|^ht$/.test(s) ? 'live' : 'upcoming'
  };
}

async function sync(env) {
  const now = Date.now(), day = new Date(now).toISOString().slice(0, 10);
  const [matches = {}, finished = {}, meta = {}] = (await Promise.all(
    ['/matches', '/finished', '/meta'].map(p => db(env, p)))).map(x => x || undefined);
  const up = {};

  const active = Object.values(matches).some(m =>
    m.status === 'live' || (m.start && m.start - now < 10 * MIN && now - m.start < 150 * MIN));
  const every = Number(active ? env.LIVE_MINUTES : env.IDLE_MINUTES) * MIN;
  const used = meta.day === day ? meta.used : 0;
  let fresh = {};

  if (now - (meta.last || 0) >= every && used < Number(env.DAILY_LIMIT)) {
    await db(env, '/meta', 'PATCH', { last: now, day, used: used + 1 });
    const r = await fetch(`https://${HOST}/matches?page=1`,
      { headers: { 'x-rapidapi-key': env.RAPIDAPI_KEY, 'x-rapidapi-host': HOST } });
    if (r.ok) {
      const j = await r.json();
      for (const raw of j.matches || j.data || []) {
        const m = normalize(raw);
        if (m.id && !finished[m.id]) fresh[m.id] = m;
      }
    } else console.log('API', r.status);
  }

  for (const id of new Set([...Object.keys(matches), ...Object.keys(fresh)])) {
    const old = matches[id];
    const m = old?.locked ? old : { ...old, ...fresh[id] };
    const over = m.status === 'finished' || (m.start && now - m.start > 150 * MIN && !fresh[id]);
    if (over) {
      up[`finished/${id}`] = { ...m, status: 'finished', finishedAt: now };
      up[`matches/${id}`] = null;
      up[`links/${id}`] = null;
    } else if (JSON.stringify(m) !== JSON.stringify(old)) up[`matches/${id}`] = m;
  }
  for (const [id, m] of Object.entries(finished))
    if (now - m.finishedAt > Number(env.KEEP_HOURS) * 60 * MIN) up[`finished/${id}`] = null;

  if (Object.keys(up).length) await db(env, '', 'PATCH', up);
}
