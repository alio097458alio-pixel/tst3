// مزامنة ذكية: تعمل كل دقيقة، وتطلب الـ API فقط عند الحاجة
const HOST = 'football-live-streaming-api.p.rapidapi.com';
const MIN = 60000;
const CONFIG = {
  RAPIDAPI_KEY: 'f21513f461mshbb73f8a3498b762p1c3613jsnf7e9a449c881',
  DB_URL: 'https://ali1-2ac52-default-rtdb.firebaseio.com',
  LIVE_MINUTES: 8, IDLE_MINUTES: 60, DAILY_LIMIT: 90, KEEP_HOURS: 24
};
export default {
  async scheduled(e, env, ctx) { ctx.waitUntil(sync({ ...CONFIG, ...env })); },
  // فتح رابط الـ Worker يشغّل نفس المزامنة (بنفس الحدود) ويعرض النتيجة
  async fetch(req, env) {
    let msg;
    try { msg = await sync({ ...CONFIG, ...env }); } catch (e) { msg = 'خطأ: ' + e.message; }
    return new Response(msg, { headers: { 'content-type': 'text/plain; charset=utf-8' } });
  }
};

async function db(env, path, method = 'GET', body) {
  const r = await fetch(`${env.DB_URL}/koora${path}.json${env.DB_SECRET ? '?auth=' + env.DB_SECRET : ''}`,
    { method, body: body && JSON.stringify(body) });
  if (!r.ok) throw new Error('Firebase ' + r.status);
  return r.json();
}

const pick = (...v) => v.find(x => x !== undefined && x !== null && x !== '');
const time = v => { const n = Number(v); return n ? (n < 1e12 ? n * 1000 : n) : (Date.parse(v) || 0); };

// لا نأخذ روابط البث من الـ API، البيانات الرياضية فقط
function normalize(m) {
  const s = String(m.match_status || '').toLowerCase();
  return {
    // مفيش id في الرد، فبنعمله من الميعاد وأسماء الفريقين
    id: m.match_time && m.home_team_name
      ? `${m.match_time}_${m.home_team_name}_${m.away_team_name}`.replace(/[.#$\[\]\/]/g, '_') : '',
    home: m.home_team_name || '—', away: m.away_team_name || '—',
    homeLogo: m.home_team_logo || '', awayLogo: m.away_team_logo || '',
    league: m.league_name || 'مباريات أخرى',
    score: pick(m.homeTeamScore) !== undefined ? `${m.homeTeamScore} - ${pick(m.awayTeamScore, 0)}` : '',
    start: time(m.match_time),
    status: s === 'live' ? 'live' : /finish|ended|^ft$/.test(s) ? 'finished' : 'upcoming'
  };
}

async function sync(env) {
  const now = Date.now(), day = new Date(now).toISOString().slice(0, 10);
  const [matches = {}, finished = {}, meta = {}] = (await Promise.all(
    ['/matches', '/finished', '/meta'].map(p => db(env, p)))).map(x => x || undefined);
  const up = {};

  const active = Object.values(matches).some(m =>
    m.status === 'live' || (m.start && m.start - now < 10 * MIN && now - m.start < 210 * MIN));
  const every = Number(active ? env.LIVE_MINUTES : env.IDLE_MINUTES) * MIN;
  const used = meta.day === day ? meta.used : 0;
  let fresh = {}, note = 'لسه ميعاد الطلب الجاي مجاش';

  if (now - (meta.last || 0) >= every && used < Number(env.DAILY_LIMIT)) {
    await db(env, '/meta', 'PATCH', { last: now, day, used: used + 1 });
    const r = await fetch(`https://${HOST}/matches?popular=true&page=1`,
      { headers: { 'x-rapidapi-key': env.RAPIDAPI_KEY, 'x-rapidapi-host': HOST } });
    if (r.ok) {
      const j = await r.json();
      note = `الـ API رجّع ${(j.matches || []).length} مباراة`;
      for (const raw of j.matches || j.data || []) {
        const m = normalize(raw);
        const stale = m.status === 'finished' && !matches[m.id] && now - m.start > env.KEEP_HOURS * 60 * MIN;
        if (m.id && !finished[m.id] && !stale) fresh[m.id] = m;
      }
    } else note = 'خطأ من الـ API: ' + r.status;
  }

  for (const id of new Set([...Object.keys(matches), ...Object.keys(fresh)])) {
    const old = matches[id];
    const m = old?.locked ? old : { ...old, ...fresh[id] };
    const over = m.status === 'finished' || (m.start && now - m.start > 210 * MIN && !fresh[id]);
    if (over) {
      up[`finished/${id}`] = { ...m, status: 'finished', finishedAt: now };
      up[`matches/${id}`] = null;
    } else if (JSON.stringify(m) !== JSON.stringify(old)) up[`matches/${id}`] = m;
  }
  for (const [id, m] of Object.entries(finished))
    if (now - m.finishedAt > Number(env.KEEP_HOURS) * 60 * MIN) up[`finished/${id}`] = null;

  if (Object.keys(up).length) await db(env, '', 'PATCH', up);
  return `${note} | تغييرات اتحفظت: ${Object.keys(up).length}`;
}
