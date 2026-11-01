// TFT 사이트 서버 (Cloudflare Worker)
// - /api/player : Riot ID로 전적 조회
// - /api/stats  : 덱·챔피언·아이템 순위 (DB에 모아 둔 통계)
// - /api/deck   : 덱 하나의 등수 분포와 1~2등 예시 보드
// - /api/status : 서버 상태 확인
// - 1분마다(cron) 아이언~챌린저 랭크 게임을 모아 티어별 통계에 더함
// 그 밖의 주소는 public/ 폴더의 화면 파일을 그대로 보여 줌
// DB: Supabase Postgres (비밀값 DATABASE_URL, src/db.js)
import { openDb, bulkInsert } from './db.js';
import { PG_SCHEMA } from './schema-pg.js';

const ROUTES = {
  kr: { platform: 'kr', regional: 'asia' },
  jp: { platform: 'jp1', regional: 'asia' },
  na: { platform: 'na1', regional: 'americas' },
  euw: { platform: 'euw1', regional: 'europe' },
};
const QUEUE_RANKED = 1100;
const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, OPTIONS',
};

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (!url.pathname.startsWith('/api/')) return env.ASSETS.fetch(request);
    if (request.method === 'OPTIONS') return new Response(null, { headers: CORS });
    if (url.pathname === '/api/player') return handle(() => player(url, env)); // 전적검색은 DB를 쓰지 않음
    let db;
    try {
      db = await withDb(env);
    } catch (e) {
      return json({ error: e.code || 'db_unavailable', message: e.message }, 503);
    }
    try {
      if (url.pathname === '/api/stats') return await handle(() => stats(url, db.env));
      if (url.pathname === '/api/deck') return await handle(() => deck(url, db.env));
      if (url.pathname === '/api/status') return await handle(() => status(db.env));
      return json({ error: 'not_found' }, 404);
    } finally {
      ctx.waitUntil(db.close());
    }
  },

  async scheduled(event, env, ctx) {
    ctx.waitUntil((async () => {
      const db = await withDb(env);
      try { await collect(db.env); } finally { await db.close(); }
    })());
  },
};

async function handle(fn) {
  try {
    return await fn();
  } catch (e) {
    return json({ error: e.code || 'server', message: e.message }, e.status || 500);
  }
}

// 이번 요청에서 쓸 DB를 열어 env.DB 자리에 넣음. Postgres는 처음 연결할 때 표가 없으면 만듦
let pgReady = false;
async function withDb(env) {
  const db = openDb(env);
  if (!pgReady) {
    await db.exec(PG_SCHEMA);
    pgReady = true;
  }
  return { env: { ...env, DB: db }, close: () => db.close() };
}

/* ---------- 공통 ---------- */

function json(body, status = 200, maxAge = 0) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...CORS,
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': maxAge ? `public, max-age=${maxAge}` : 'no-store',
    },
  });
}

function httpError(status, code, message) {
  const e = new Error(message || code);
  e.status = status;
  e.code = code;
  return e;
}

async function riot(env, url) {
  if (!env.RIOT_API_KEY) throw httpError(500, 'no_key', 'RIOT_API_KEY가 설정되지 않았어요');
  const res = await fetch(url, { headers: { 'X-Riot-Token': env.RIOT_API_KEY } });
  if (res.ok) return res.json();
  const code = { 400: 'bad_query', 401: 'bad_key', 403: 'bad_key', 404: 'not_found', 429: 'rate_limited' }[res.status] || 'riot_error';
  throw httpError(res.status === 404 ? 404 : res.status === 429 ? 429 : 502, code, `Riot API ${res.status}`);
}

// 세트 18 패치·핫픽스 일정 (TFT 공식 패치 노트의 본 패치일과 "추가 패치 노트" 날짜 순서대로 b, c, d).
// 한국 시간 오전 6시에 바뀐다고 보고, 게임이 끝난 시각으로 어느 패치 게임인지 정함.
// 새 패치·핫픽스가 나오면 여기에 한 줄 추가. 목록에 없는 새 본 패치(18.6 등)는
// Data Dragon 버전이 바뀔 때 tftPatch()가 자동으로 번호를 올림.
const PATCHES = [
  ['18.1', '2026-08-26'], ['18.1b', '2026-08-27'], ['18.1c', '2026-08-28'], ['18.1d', '2026-09-01'],
  ['18.2', '2026-09-10'], ['18.2b', '2026-09-14'],
  ['18.3', '2026-09-23'], ['18.3b', '2026-09-28'], ['18.3c', '2026-09-29'],
  ['18.4', '2026-10-07'], ['18.4b', '2026-10-08'],
  ['18.5', '2026-10-21'], ['18.5b', '2026-10-23'], ['18.5c', '2026-10-28'],
].map(([patch, start]) => ({ patch, start, from: Date.parse(start + 'T06:00:00+09:00') }));
// 지난 패치마다 모을 게임 수: 기간 하루당 150판, 최대 1000판 (짧은 핫픽스 기간에서 멈추지 않게)
const backfillTarget = i => Math.min(1000, Math.ceil((PATCHES[i + 1].from - PATCHES[i].from) / 86400e3) * 150);

const basePatch = p => (/^\d+\.\d+/.exec(p) || [p])[0];

function patchForTime(ms, state) {
  const last = PATCHES[PATCHES.length - 1];
  if (ms >= last.from) {
    // 목록 이후 새 본 패치가 나왔으면(예: 18.6) 그 번호, 아니면 목록의 마지막 핫픽스
    return state.label !== 'unknown' && state.label !== basePatch(last.patch) ? state.label : last.patch;
  }
  for (let i = PATCHES.length - 1; i >= 0; i--) if (ms >= PATCHES[i].from) return PATCHES[i].patch;
  return null; // 세트 18 이전 게임은 집계하지 않음
}

function patchDisplay(patch) {
  return patch;
}

function patchOf(version, fallback = 'unknown') {
  const m = /(\d+)\.(\d+)/.exec(version || '');
  return m ? `${m[1]}.${m[2]}` : fallback;
}

// TFT 패치 번호(예: 18.5) 구하기.
// Riot 게임 기록에는 패치 번호가 없어서("TFT Unreal Version ?.?.?.?"), Data Dragon 버전(롤 기준, 예: 16.21)이
// 바뀔 때마다 TFT 패치를 하나씩 올리고, 새 세트가 나오면 "세트.1"로 다시 시작함.
// 핫픽스(18.5b, 18.5c)는 Data Dragon 버전이 그대로라 같은 패치로 묶임.
async function tftPatch(env) {
  const [ddVersion, checked, label, set] = await Promise.all(
    ['dd_version', 'dd_checked', 'tft_patch', 'tft_set'].map(k => getMeta(env, k)));
  const state = { label: label || 'unknown', set: Number(set) || 0 };
  if (Date.now() - (Number(checked) || 0) < 3 * 3600e3) return state;
  try {
    const versions = await fetch('https://ddragon.leagueoflegends.com/api/versions.json').then(r => r.json());
    const latest = patchOf(versions[0]);
    const stmts = [setMeta(env, 'dd_checked', Date.now())];
    if (latest !== 'unknown' && !ddVersion) {
      // 새 DB라 기록이 없으면 지금 Data Dragon 버전 = 패치 일정의 마지막 패치로 보고 시작 (번호는 올리지 않음)
      const last = PATCHES[PATCHES.length - 1].patch;
      state.label = basePatch(last);
      state.set = setOf(last);
      stmts.push(setMeta(env, 'dd_version', latest), setMeta(env, 'tft_patch', state.label), setMeta(env, 'tft_set', state.set));
    } else if (latest !== 'unknown' && latest !== ddVersion) {
      const [s, n] = state.label.split('.').map(Number);
      if (s && n) state.label = `${s}.${n + 1}`;
      stmts.push(setMeta(env, 'dd_version', latest), setMeta(env, 'tft_patch', state.label));
    }
    await env.DB.batch(stmts);
  } catch (e) { /* Data Dragon이 안 되면 지난 값 사용 */ }
  return state;
}

// 최신 패치가 앞에 오게 정렬 (18.5c > 18.5b > 18.5 > 18.4b ...)
function cmpPatch(a, b) {
  const parse = p => { const m = /^(\d+)\.(\d+)([a-z]?)/.exec(p) || []; return [Number(m[1]) || 0, Number(m[2]) || 0, m[3] || '']; };
  const [a1, a2, a3] = parse(a.patch), [b1, b2, b3] = parse(b.patch);
  return (b1 - a1) || (b2 - a2) || (b3 > a3 ? 1 : b3 < a3 ? -1 : 0);
}

async function getMeta(env, k) {
  const row = await env.DB.prepare('SELECT v FROM meta WHERE k = ?').bind(k).first();
  return row ? row.v : null;
}

function setMeta(env, k, v) {
  return env.DB.prepare('INSERT INTO meta (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v').bind(k, String(v));
}

/* ---------- 전적 ---------- */

function trimMatch(m) {
  const i = m.info;
  return {
    id: m.metadata.match_id,
    datetime: i.game_datetime,
    length: Math.round(i.game_length || 0),
    queue: i.queue_id,
    set: i.tft_set_number,
    patch: patchOf(i.game_version),
    players: i.participants.map(p => ({
      puuid: p.puuid,
      name: p.riotIdGameName || '',
      tag: p.riotIdTagline || '',
      placement: p.placement,
      level: p.level,
      lastRound: p.last_round,
      damage: p.total_damage_to_players,
      augments: p.augments || [],
      traits: (p.traits || []).filter(t => t.tier_current > 0).map(t => ({ id: t.name, n: t.num_units, style: t.style })),
      units: (p.units || []).map(u => ({ id: u.character_id, star: u.tier, rarity: u.rarity, items: u.itemNames || [] })),
    })).sort((a, b) => a.placement - b.placement),
  };
}

async function getMatch(env, regional, id) {
  // 끝난 게임은 바뀌지 않으므로 캐시 (workers.dev 주소에서는 캐시가 동작하지 않을 수 있음)
  const cache = caches.default;
  const key = new Request(`https://tft-cache.internal/match/${id}`);
  const hit = await cache.match(key);
  if (hit) return hit.json();
  const m = trimMatch(await riot(env, `https://${regional}.api.riotgames.com/tft/match/v1/matches/${id}`));
  await cache.put(key, new Response(JSON.stringify(m), {
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'public, max-age=604800' },
  }));
  return m;
}

async function player(url, env) {
  const r = ROUTES[url.searchParams.get('region') || 'kr'];
  if (!r) throw httpError(400, 'bad_region');
  const name = (url.searchParams.get('name') || '').trim();
  const tag = (url.searchParams.get('tag') || '').trim();
  if (!name || !tag) throw httpError(400, 'bad_query');
  const start = Math.max(0, parseInt(url.searchParams.get('start'), 10) || 0);
  const count = Math.min(10, Math.max(1, parseInt(url.searchParams.get('count'), 10) || 10));

  const acc = await riot(env, `https://${r.regional}.api.riotgames.com/riot/account/v1/accounts/by-riot-id/${encodeURIComponent(name)}/${encodeURIComponent(tag)}`);
  const [summoner, league, ids] = await Promise.all([
    start ? null : riot(env, `https://${r.platform}.api.riotgames.com/tft/summoner/v1/summoners/by-puuid/${acc.puuid}`).catch(() => null),
    start ? [] : riot(env, `https://${r.platform}.api.riotgames.com/tft/league/v1/by-puuid/${acc.puuid}`).catch(() => []),
    riot(env, `https://${r.regional}.api.riotgames.com/tft/match/v1/matches/by-puuid/${acc.puuid}/ids?start=${start}&count=${count}`),
  ]);
  const matches = await Promise.all(ids.map(id => getMatch(env, r.regional, id).catch(() => null)));

  return json({
    account: { name: acc.gameName, tag: acc.tagLine, puuid: acc.puuid },
    summoner: summoner && { icon: summoner.profileIconId, level: summoner.summonerLevel },
    league: (league || []).map(l => ({
      queue: l.queueType, tier: l.tier, rank: l.rank, lp: l.leaguePoints,
      wins: l.wins, losses: l.losses, ratedTier: l.ratedTier, ratedRating: l.ratedRating,
    })),
    matches: matches.filter(Boolean),
    start,
    more: ids.length === count,
  }, 200, 60);
}

/* ---------- 통계 조회 ---------- */

// 랭크 티어 (높은 순). 게임은 그 게임을 가져온 플레이어의 티어로 나눠 저장하고,
// 화면에서 "다이아몬드 이상"을 고르면 챌린저~다이아몬드를 합쳐서 보여 줌
const TIERS = ['CHALLENGER', 'GRANDMASTER', 'MASTER', 'DIAMOND', 'EMERALD', 'PLATINUM', 'GOLD', 'SILVER', 'BRONZE', 'IRON'];

// ?tiers=CHALLENGER,MASTER 처럼 여러 티어를 골라서 합쳐 볼 수 있음.
// (예전 방식 ?tier=DIAMOND 는 "다이아몬드 이상"으로 처리)
function tiersFrom(url) {
  const picked = (url.searchParams.get('tiers') || '').split(',').filter(t => TIERS.includes(t));
  if (picked.length) return TIERS.filter(t => picked.includes(t));
  const i = TIERS.indexOf(url.searchParams.get('tier'));
  return TIERS.slice(0, i >= 0 ? i + 1 : TIERS.indexOf('DIAMOND') + 1);
}
const inList = arr => arr.map(() => '?').join(',');

const STAT_TABLES = {
  units: { table: 't_units', extra: ', SUM(three_star) AS three_star' },
  items: { table: 't_items', extra: '' },
  augments: { table: 't_augments', extra: '' },
  decks: { table: 't_decks', extra: ', MAX(sample) AS sample, MAX(traits) AS traits, ' + ['lv7', 'lv8', 'lv9', 'lv10', 's1', 's2', 's3'].map(c => `SUM(${c}) AS ${c}`).join(', ') },
};

async function stats(url, env) {
  const t = STAT_TABLES[url.searchParams.get('type')];
  if (!t) throw httpError(400, 'bad_type');
  const tiers = tiersFrom(url);
  const patches = (await env.DB
    .prepare(`SELECT patch, SUM(matches) AS matches, MAX(updated) AS updated FROM t_patches WHERE tier IN (${inList(tiers)}) GROUP BY patch`)
    .bind(...tiers).all()).results
    .sort(cmpPatch).slice(0, 30).map(p => ({ ...p, display: patchDisplay(p.patch) }));
  const tier = tiers[tiers.length - 1];
  const patch = url.searchParams.get('patch') || (patches[0] && patches[0].patch);
  if (!patch) return json({ patch: null, tier, patches: [], matches: 0, rows: [] });
  const rows = (await env.DB
    .prepare(`SELECT id, SUM(games) AS games, SUM(place_sum) AS place_sum, SUM(top4) AS top4, SUM(wins) AS wins${t.extra}
      FROM ${t.table} WHERE patch = ? AND tier IN (${inList(tiers)}) GROUP BY id HAVING SUM(games) >= 3 ORDER BY games DESC LIMIT 500`)
    .bind(patch, ...tiers).all()).results;
  if (t.table === 't_decks') await fillDeckTraits(env, patch, rows);
  const info = patches.find(p => p.patch === patch) || {};
  // 티어 고르는 목록에 보여 줄, 이 패치의 티어별 게임 수
  const tierCounts = Object.fromEntries((await env.DB
    .prepare('SELECT tier, SUM(matches) AS n FROM t_patches WHERE patch = ? GROUP BY tier')
    .bind(patch).all()).results.map(r => [r.tier, r.n]));
  return json({ patch, tier, tierCounts, patches, matches: info.matches || 0, updated: info.updated || null, region: env.STATS_REGION || 'kr', rows }, 200, 120);
}

// 시너지를 저장하기 전에 모인 덱은 비어 있어서, 그 덱의 1~2등 보드 예시에서 시너지를 가져와 채움
async function fillDeckTraits(env, patch, rows) {
  const missing = rows.filter(r => !r.traits).map(r => r.id);
  if (!missing.length) return;
  const boards = (await env.DB
    .prepare(`SELECT DISTINCT ON (deck) deck, board FROM deck_examples WHERE patch = ? AND deck IN (${inList(missing)}) ORDER BY deck, placement`)
    .bind(patch, ...missing).all()).results;
  const byDeck = new Map(boards.map(b => {
    let traits = [];
    try { traits = JSON.parse(b.board).traits || []; } catch (e) {}
    return [b.deck, JSON.stringify(traits.slice().sort((x, y) => (y.style - x.style) || (y.n - x.n)))];
  }));
  rows.forEach(r => { if (!r.traits && byDeck.has(r.id)) r.traits = byDeck.get(r.id); });
}

async function status(env) {
  const players = await env.DB.prepare('SELECT COUNT(*) AS n FROM players').first();
  return json({
    ok: true,
    db: 'postgres',
    hasKey: !!env.RIOT_API_KEY,
    players: players ? players.n : 0,
    lastRun: await getMeta(env, 'last_run'),
    lastError: await getMeta(env, 'last_error'),
    ladder: await getMeta(env, 'ladder_count'),
    patch: await getMeta(env, 'tft_patch'),
    matchFields: await getMeta(env, 'match_fields'),
  });
}

/* ---------- 덱 상세 ---------- */

async function deck(url, env) {
  const patch = url.searchParams.get('patch');
  const id = url.searchParams.get('id');
  if (!patch || !id) throw httpError(400, 'bad_query');
  const tiers = tiersFrom(url);
  const row = await env.DB
    .prepare(`SELECT SUM(games) AS games, SUM(place_sum) AS place_sum, SUM(top4) AS top4, SUM(wins) AS wins, MAX(sample) AS sample, MAX(traits) AS traits, SUM(level_sum) AS level_sum,
      SUM(p1) AS p1, SUM(p2) AS p2, SUM(p3) AS p3, SUM(p4) AS p4, SUM(p5) AS p5, SUM(p6) AS p6, SUM(p7) AS p7, SUM(p8) AS p8, ${OPS_SUM}
      FROM t_decks WHERE patch = ? AND id = ? AND tier IN (${inList(tiers)})`)
    .bind(patch, id, ...tiers).first();
  if (!row || !row.games) throw httpError(404, 'not_found');
  const examples = (await env.DB
    .prepare('SELECT placement, level, board FROM deck_examples WHERE patch = ? AND deck = ? ORDER BY placement ASC, created DESC LIMIT 6')
    .bind(patch, id).all()).results.map(e => ({ placement: e.placement, level: e.level, ...JSON.parse(e.board) }));
  // 이 덱에 들어간 챔피언 (5% 이상 들어간 것만)과 챔피언마다 이 덱에서 많이 든 아이템 5개 (그때 등수 합 포함)
  const units = (await env.DB
    .prepare(`SELECT unit AS id, MAX(rarity) AS rarity, SUM(games) AS games, SUM(place_sum) AS place_sum, SUM(top4) AS top4, SUM(s2) AS s2, SUM(s3) AS s3
      FROM t_deck_units WHERE patch = ? AND deck = ? AND tier IN (${inList(tiers)}) GROUP BY unit HAVING SUM(games) * 20 >= ? ORDER BY games DESC LIMIT 20`)
    .bind(patch, id, ...tiers, row.games).all()).results;
  if (units.length) {
    const items = (await env.DB
      .prepare(`SELECT unit, item, SUM(n) AS n, SUM(place_sum) AS place_sum FROM t_deck_unit_items WHERE patch = ? AND deck = ? AND tier IN (${inList(tiers)}) GROUP BY unit, item ORDER BY n DESC`)
      .bind(patch, id, ...tiers).all()).results;
    units.forEach(u => { u.items = items.filter(i => i.unit === u.id).slice(0, 5).map(i => ({ id: i.item, n: i.n, place_sum: i.place_sum })); });
  }
  // 덱 판수가 적을 때 쓸, 덱과 상관없는 챔피언별 많이 든 아이템 5개 (이 덱에 나온 챔피언만)
  const ids = [...new Set([...units.map(u => u.id), ...examples.flatMap(e => e.units.map(u => u.id))])];
  const unitItems = {};
  if (ids.length) {
    const rows = (await env.DB
      .prepare(`SELECT unit, item, SUM(n) AS n, SUM(place_sum) AS place_sum FROM t_unit_items
        WHERE patch = ? AND tier IN (${inList(tiers)}) AND unit IN (${inList(ids)}) GROUP BY unit, item ORDER BY n DESC`)
      .bind(patch, ...tiers, ...ids).all()).results;
    // 사용률을 계산할 챔피언 전체 판 수
    const games = Object.fromEntries((await env.DB
      .prepare(`SELECT id, SUM(games) AS games FROM t_units WHERE patch = ? AND tier IN (${inList(tiers)}) AND id IN (${inList(ids)}) GROUP BY id`)
      .bind(patch, ...tiers, ...ids).all()).results.map(r => [r.id, r.games]));
    for (const r of rows) {
      const u = unitItems[r.unit] || (unitItems[r.unit] = { games: games[r.unit] || 0, items: [] });
      if (u.items.length < 5) u.items.push({ id: r.item, n: r.n, place_sum: r.place_sum });
    }
  }
  return json({
    patch, id,
    games: row.games, place_sum: row.place_sum, top4: row.top4, wins: row.wins,
    level_sum: row.level_sum || 0,
    hist: [row.p1, row.p2, row.p3, row.p4, row.p5, row.p6, row.p7, row.p8].map(n => n || 0),
    levels: [row.lv7, row.lv8, row.lv9, row.lv10].map(n => n || 0),
    three: [row.s1, row.s2, row.s3].map(n => n || 0),
    sample: row.sample,
    traits: row.traits,
    units,
    unitItems,
    examples,
  }, 200, 120);
}

/* ---------- 통계 수집 (cron) ---------- */

async function collect(env) {
  const now = Date.now();
  try {
    await collectOnce(env, now);
    await setMeta(env, 'last_error', '').run();
  } catch (e) {
    // 어디서 났는지 알 수 있게 단계와 호출 위치 일부도 남김
    const where = String(e.stack || '').split('\n').slice(1, 4).map(s => s.trim()).join(' < ');
    await setMeta(env, 'last_error', `${new Date(now).toISOString()} [${env.step || ''}] ${e.code || ''} ${e.message} @ ${where}`.slice(0, 600)).run();
  }
  await setMeta(env, 'last_run', now).run();
}

const setOf = patch => parseInt(patch, 10) || 0;
const SEEN_KEEP_DAYS = 30;

// 오래된 기록 정리 (6시간마다 한 번). 정리를 했으면 true
// - 이미 본 게임 목록: 30일 지난 것 (중복 확인에는 최근 게임만 필요)
// - 지금 세트보다 이전 세트의 통계와 덱 보드 예시 (세트가 바뀌면 챔피언·특성이 달라져서 필요 없음)
async function cleanup(env, now) {
  const at = Number(await getMeta(env, 'cleanup_at')) || 0;
  if (now - at < 6 * 3600e3) return false;
  const set = Number(await getMeta(env, 'tft_set')) || 0;
  const stmts = [env.DB.prepare('DELETE FROM seen WHERE created < ?').bind(now - SEEN_KEEP_DAYS * 86400e3)];
  if (set) {
    // 패치 이름이 "18.5c"처럼 세트 번호로 시작하므로, 세트 번호가 지금보다 작은 패치를 골라 지움
    const patches = (await env.DB.prepare('SELECT DISTINCT patch FROM t_patches UNION SELECT DISTINCT patch FROM deck_examples').all()).results
      .map(r => r.patch).filter(p => /^\d+\./.test(p) && setOf(p) < set);
    if (patches.length) {
      for (const t of ['t_patches', 't_units', 't_items', 't_augments', 't_decks', 't_deck_units', 't_deck_unit_items', 't_unit_items', 'deck_examples']) {
        stmts.push(env.DB.prepare(`DELETE FROM ${t} WHERE patch IN (${inList(patches)})`).bind(...patches));
      }
    }
  }
  stmts.push(setMeta(env, 'cleanup_at', now));
  await env.DB.batch(stmts);
  return true;
}

// 어느 기간의 게임을 가져올지 (Riot 게임 목록 요청에 붙일 startTime/endTime):
// 1) 지금 패치 게임이 CURRENT_GOAL판이 될 때까지는 지금 패치만
// 2) 그다음 지난 패치를 최신부터 낮은 순서로 (18.5b → 18.5 → 18.4b …) 하나씩 backfillTarget까지
// 3) 다 채웠으면 다시 지금 패치
const CURRENT_GOAL = 10000;
async function collectRange(env) {
  const curSet = Number(await getMeta(env, 'tft_set')) || 0;
  const have = Object.fromEntries((await env.DB.prepare('SELECT patch, SUM(matches) AS matches FROM t_patches GROUP BY patch').all()).results.map(p => [p.patch, Number(p.matches)]));
  const last = PATCHES[PATCHES.length - 1];
  const current = `&startTime=${Math.floor(last.from / 1000)}`;
  // 지금 패치: 목록의 마지막 패치와, 목록 이후 자동으로 번호가 붙은 새 패치(18.6 등)
  const older = new Set(PATCHES.slice(0, -1).map(p => p.patch));
  const curHave = Object.entries(have).filter(([p]) => !older.has(p) && setOf(p) >= curSet).reduce((s, [, n]) => s + n, 0);
  if (curHave < CURRENT_GOAL) return current;
  // 지난 세트 패치는 다시 모으지 않음 (세트가 바뀌면 지난 세트 기록은 지움)
  for (let i = PATCHES.length - 2; i >= 0; i--) {
    if (setOf(PATCHES[i].patch) >= curSet && (have[PATCHES[i].patch] || 0) < backfillTarget(i)) {
      return `&startTime=${Math.floor(PATCHES[i].from / 1000)}&endTime=${Math.floor(PATCHES[i + 1].from / 1000)}`;
    }
  }
  return current;
}

async function collectOnce(env, now) {
  const r = ROUTES[env.STATS_REGION || 'kr'];
  const perRun = parseInt(env.MATCHES_PER_RUN || '12', 10);

  // 6시간마다 오래된 기록 정리 (그 회차는 정리만)
  if (await cleanup(env, now)) return;

  // 12시간마다 아이언~챌린저 플레이어 명단을 갱신 (그 회차는 명단만)
  const ladderAt = await getMeta(env, 'ladder_at');
  if (!ladderAt || now - Number(ladderAt) > 12 * 3600e3) {
    env.step = 'ladder';
    const count = await refreshLadder(env, r);
    env.step = 'ladder-done';
    const stmts = [setMeta(env, 'ladder_count', count)];
    // 명단을 하나도 못 받았으면 다음 회차에 다시 시도
    if (count) stmts.push(setMeta(env, 'ladder_at', now));
    await env.DB.batch(stmts);
    return;
  }

  // 2분마다 티어를 돌아가며 그 티어 플레이어들의 게임을 가져옴
  const tier = TIERS[Math.floor(now / 120000) % TIERS.length];

  const range = await collectRange(env);
  // 한 회차에 Riot 요청을 perRun번까지 씀 (키 한도: 2분에 100번, 나머지는 전적검색용).
  // 한 사람에게서 새 게임이 적으면 같은 티어의 다음 사람으로 넘어가서 채움
  const patch = await tftPatch(env);
  const agg = new Map();
  const done = [];
  let budget = perRun;
  for (let people = 0; budget > 1 && people < 6; people++) {
    const next = await env.DB.prepare('SELECT puuid FROM players WHERE tier = ? ORDER BY checked ASC LIMIT 1').bind(tier).first();
    if (!next) break;
    await env.DB.prepare('UPDATE players SET checked = ? WHERE puuid = ?').bind(now, next.puuid).run();
    budget--;
    const ids = await riot(env, `https://${r.regional}.api.riotgames.com/tft/match/v1/matches/by-puuid/${next.puuid}/ids?count=30${range}`);
    if (!ids.length) continue;
    const seen = new Set((await env.DB
      .prepare(`SELECT id FROM seen WHERE id IN (${ids.map(() => '?').join(',')})`)
      .bind(...ids).all()).results.map(x => x.id));
    // 같은 회차에 앞사람과 같은 게임이면 건너뜀 (한 판에 두 번 세지 않게)
    const fresh = ids.filter(id => !seen.has(id) && !done.includes(id)).slice(0, budget);
    for (const id of fresh) {
      budget--;
      try {
        addMatch(agg, await riot(env, `https://${r.regional}.api.riotgames.com/tft/match/v1/matches/${id}`), patch);
        done.push(id);
      } catch (e) {
        if (e.code === 'rate_limited' || e.code === 'bad_key') { budget = 0; break; }
      }
    }
  }
  env.step = 'save ' + done.length;
  await save(env, agg, done, now, patch, tier);
}

// 챌린저·그랜드마스터·마스터는 전체 명단(티어마다 최대 1000명), 다이아몬드~아이언은
// 단계(I~IV)마다 첫 페이지(약 200명)를 받아 티어와 함께 저장 (Riot 요청 31번)
async function refreshLadder(env, r) {
  const base = `https://${r.platform}.api.riotgames.com/tft/league/v1`;
  const apex = await Promise.all(['challenger', 'grandmaster', 'master'].map(t =>
    riot(env, `${base}/${t}?queue=RANKED_TFT`).then(l => (l.entries || []).slice(0, 1000).map(e => ({ puuid: e.puuid, tier: l.tier || t.toUpperCase() })))
      // 마스터 명단은 커서 Riot이 가끔 504(시간 초과)를 줌 → 그 티어만 빼고 나머지는 저장, 12시간 뒤 다시 시도
      .catch(() => [])));
  const divisions = TIERS.slice(3).flatMap(t => ['I', 'II', 'III', 'IV'].map(d => [t, d]));
  // 4개씩 나눠 요청: Cloudflare는 동시에 연결을 6개까지만 열 수 있어서, 더 많이 열면 기다리던 DB 연결이 끊김.
  // Riot 키 한도(1초에 20번)도 넘지 않게 1초 간격
  const lower = [];
  for (let i = 0; i < divisions.length; i += 4) {
    if (i) await new Promise(res => setTimeout(res, 1000));
    lower.push(...await Promise.all(divisions.slice(i, i + 4).map(([t, d]) =>
      riot(env, `${base}/entries/${t}/${d}?queue=RANKED_TFT&page=1`).then(list => list.map(e => ({ puuid: e.puuid, tier: t }))).catch(() => []))));
  }
  const players = apex.concat(lower).flat().filter(p => p.puuid && TIERS.includes(p.tier));
  if (!players.length) throw httpError(502, 'no_puuid', '랭커 명단에 puuid가 없음');
  // 티어가 바뀐 사람만 다시 씀 (바뀌지 않은 줄은 쓰기 한도에 안 잡힘). 같은 사람이 두 번 나오면 한 번만
  const unique = [...new Map(players.map(p => [p.puuid, p])).values()];
  env.step = 'ladder-save ' + unique.length;
  const stmts = bulkInsert(env.DB, 'INSERT INTO players (puuid, checked, tier)', 3, unique.map(p => [p.puuid, 0, p.tier]),
    'ON CONFLICT(puuid) DO UPDATE SET tier = excluded.tier WHERE players.tier IS DISTINCT FROM excluded.tier');
  for (let i = 0; i < stmts.length; i += 50) await env.DB.batch(stmts.slice(i, i + 50));
  return unique.length;
}

function addMatch(agg, m, patchState) {
  const i = m.info;
  if (i.queue_id !== QUEUE_RANKED) return;
  // 새 세트 게임이 처음 보이면 패치 번호를 "세트.1"로 다시 시작
  if (i.tft_set_number > patchState.set) {
    if (patchState.set) patchState.label = `${i.tft_set_number}.1`;
    patchState.set = i.tft_set_number;
    patchState.changed = true;
  }
  const patch = patchForTime(i.game_datetime, patchState);
  if (!patch) return;
  if (!agg.has(patch)) agg.set(patch, { matches: 0, units: new Map(), items: new Map(), decks: new Map(), augments: new Map(), deckUnits: new Map(), deckItems: new Map(), unitItems: new Map(), examples: [] });
  const a = agg.get(patch);
  a.matches++;
  // 게임 데이터에 어떤 항목이 오는지 상태 확인용으로 기록 (증강 포함 여부 등)
  agg.fields = Object.keys(i.participants[0] || {}).join(',');
  for (const p of i.participants) {
    for (const aug of p.augments || []) bump(a.augments, aug, p.placement, 0);
    const place = p.placement;
    const units = p.units || [];
    const counted = new Set();
    for (const u of units) {
      if (!counted.has(u.character_id)) {
        counted.add(u.character_id);
        bump(a.units, u.character_id, place, u.tier === 3 ? 1 : 0);
      }
      for (const item of u.itemNames || []) bump(a.items, item, place, 0);
      // 챔피언별 아이템: 같은 아이템을 두 개 들어도 한 번만 셈 (사용률이 100%를 넘지 않게)
      for (const item of new Set(u.itemNames || [])) {
        const k = u.character_id + '\n' + item;
        let ui = a.unitItems.get(k);
        if (!ui) a.unitItems.set(k, ui = { unit: u.character_id, item, n: 0, place_sum: 0 });
        ui.n++;
        ui.place_sum += place;
      }
    }
    const d = deckOf(p);
    if (!d) continue;
    const s = bump(a.decks, d.id, place, 0, d.sample);
    if (!s.traits) s.traits = d.traits;
    s.hist[place - 1]++;
    s.level += p.level || 0;
    // 몇 렙 덱인지: 최종 레벨 (7 이하 / 8 / 9 / 10)
    s.lv[Math.min(10, Math.max(7, p.level || 7)) - 7]++;
    // 리롤덱인지: 1·2·3코스트 챔피언 중 3성이 있었는지 (보드마다 코스트별 1번만 셈)
    const threeCosts = new Set(units.filter(u => u.tier === 3).map(u => RARITY_COST[u.rarity]).filter(c => c && c <= 3));
    threeCosts.forEach(c => { s.three[c - 1]++; });
    // 덱 상세용: 이 덱에서 챔피언마다 들어간 판 수·등수·별, 든 아이템 (같은 챔피언 여러 개면 한 번만 셈)
    const inDeck = new Set();
    for (const u of units) {
      if (inDeck.has(u.character_id)) continue;
      inDeck.add(u.character_id);
      const key = d.id + '\n' + u.character_id;
      let du = a.deckUnits.get(key);
      if (!du) a.deckUnits.set(key, du = { deck: d.id, unit: u.character_id, rarity: u.rarity || 0, games: 0, place_sum: 0, top4: 0, s2: 0, s3: 0 });
      du.games++;
      du.place_sum += place;
      if (place <= 4) du.top4++;
      if (u.tier === 2) du.s2++;
      if (u.tier === 3) du.s3++;
      for (const item of new Set(u.itemNames || [])) {
        const ik = key + '\n' + item;
        let di = a.deckItems.get(ik);
        if (!di) a.deckItems.set(ik, di = { deck: d.id, unit: u.character_id, item, n: 0, place_sum: 0 });
        di.n++;
        di.place_sum += place;
      }
    }
    // 1~2등 보드는 덱 상세의 예시로 저장
    if (place <= 2) {
      a.examples.push({
        deck: d.id, placement: place, level: p.level || 0,
        board: JSON.stringify({
          units: units.map(u => ({ id: u.character_id, star: u.tier, rarity: u.rarity, items: u.itemNames || [] })),
          traits: (p.traits || []).filter(t => t.tier_current > 0).map(t => ({ id: t.name, n: t.num_units, style: t.style })),
        }),
      });
    }
  }
}

function bump(map, id, place, extra, sample) {
  let s = map.get(id);
  if (!s) map.set(id, s = { games: 0, place_sum: 0, top4: 0, wins: 0, extra: 0, sample, hist: [0, 0, 0, 0, 0, 0, 0, 0], level: 0, lv: [0, 0, 0, 0], three: [0, 0, 0] });
  s.games++;
  s.place_sum += place;
  if (place <= 4) s.top4++;
  if (place === 1) s.wins++;
  s.extra += extra;
  return s;
}

// 덱 = 가장 많이 쌓은 특성 + 아이템을 가장 많이 든 캐리
function deckOf(p) {
  const traits = (p.traits || []).filter(t => t.tier_current > 0 && t.num_units > 1);
  if (!traits.length) return null;
  traits.sort((a, b) => (b.num_units - a.num_units) || (b.style - a.style));
  const units = p.units || [];
  const carry = units.slice().sort((a, b) =>
    ((b.itemNames || []).length - (a.itemNames || []).length) || (b.rarity - a.rarity) || (b.tier - a.tier))[0];
  const carryId = carry && (carry.itemNames || []).length >= 2 ? carry.character_id : '-';
  // 켜진 시너지: 단계가 높은 순, 같으면 인원이 많은 순 (화면에 아이콘과 숫자로 보여 줌)
  const active = (p.traits || []).filter(t => t.tier_current > 0)
    .sort((a, b) => (b.style - a.style) || (b.num_units - a.num_units))
    .map(t => ({ id: t.name, n: t.num_units, style: t.style }));
  return {
    id: `${traits[0].name}|${carryId}`,
    sample: JSON.stringify(units.slice().sort((a, b) => b.rarity - a.rarity).map(u => u.character_id)),
    traits: JSON.stringify(active),
  };
}

// 기존 값에 이번 회차 값을 더함 (Postgres는 기존 값을 표 이름으로 적어야 해서 표 이름을 붙임)
const addTo = t => ['games', 'place_sum', 'top4', 'wins'].map(c => `${c} = ${t}.${c} + excluded.${c}`).join(', ');
// 덱 운영 정보: 최종 레벨 7이하/8/9/10, 1·2·3코스트 3성이 있었던 보드 수
const OPS_COLS = ['lv7', 'lv8', 'lv9', 'lv10', 's1', 's2', 's3'];
const OPS_SUM = OPS_COLS.map(c => `SUM(${c}) AS ${c}`).join(', ');
// Riot 기록의 rarity 값 → 챔피언 코스트
// (세트 18 기준: 0~4가 1~5코스트. 예전 세트의 6은 5코스트)
const RARITY_COST = { 0: 1, 1: 2, 2: 3, 3: 4, 4: 5, 6: 5 };

// 한 회차에 모은 통계를 표마다 여러 줄씩 한 번에 넣음
async function save(env, agg, done, now, patchState, tier) {
  const db = env.DB;
  const stmts = [];
  const STAT = 'games, place_sum, top4, wins';
  for (const [patch, a] of agg) {
    stmts.push(...bulkInsert(db, 'INSERT INTO t_patches (patch, tier, matches, updated)', 4, [[patch, tier, a.matches, now]],
      'ON CONFLICT(patch, tier) DO UPDATE SET matches = t_patches.matches + excluded.matches, updated = excluded.updated'));
    stmts.push(...bulkInsert(db, `INSERT INTO t_units (patch, tier, id, ${STAT}, three_star)`, 8,
      [...a.units].map(([id, s]) => [patch, tier, id, s.games, s.place_sum, s.top4, s.wins, s.extra]),
      `ON CONFLICT(patch, tier, id) DO UPDATE SET ${addTo('t_units')}, three_star = t_units.three_star + excluded.three_star`));
    stmts.push(...bulkInsert(db, `INSERT INTO t_items (patch, tier, id, ${STAT})`, 7,
      [...a.items].map(([id, s]) => [patch, tier, id, s.games, s.place_sum, s.top4, s.wins]),
      `ON CONFLICT(patch, tier, id) DO UPDATE SET ${addTo('t_items')}`));
    stmts.push(...bulkInsert(db, `INSERT INTO t_augments (patch, tier, id, ${STAT})`, 7,
      [...a.augments].map(([id, s]) => [patch, tier, id, s.games, s.place_sum, s.top4, s.wins]),
      `ON CONFLICT(patch, tier, id) DO UPDATE SET ${addTo('t_augments')}`));
    const deckCols = ['level_sum', 'p1', 'p2', 'p3', 'p4', 'p5', 'p6', 'p7', 'p8', ...OPS_COLS];
    // 시너지는 처음 본 보드 것을 저장 (예전 줄은 비어 있으면 채움)
    stmts.push(...bulkInsert(db, `INSERT INTO t_decks (patch, tier, id, ${STAT}, sample, traits, ${deckCols.join(', ')})`, 9 + deckCols.length,
      [...a.decks].map(([id, s]) => [patch, tier, id, s.games, s.place_sum, s.top4, s.wins, s.sample, s.traits, s.level, ...s.hist, ...s.lv, ...s.three]),
      `ON CONFLICT(patch, tier, id) DO UPDATE SET ${addTo('t_decks')}, traits = COALESCE(t_decks.traits, excluded.traits), ${deckCols.map(c => `${c} = t_decks.${c} + excluded.${c}`).join(', ')}`));
    stmts.push(...bulkInsert(db, 'INSERT INTO t_deck_units (patch, tier, deck, unit, rarity, games, place_sum, top4, s2, s3)', 10,
      [...a.deckUnits.values()].map(u => [patch, tier, u.deck, u.unit, u.rarity, u.games, u.place_sum, u.top4, u.s2, u.s3]),
      'ON CONFLICT(patch, tier, deck, unit) DO UPDATE SET ' + ['games', 'place_sum', 'top4', 's2', 's3'].map(c => `${c} = t_deck_units.${c} + excluded.${c}`).join(', ')));
    stmts.push(...bulkInsert(db, 'INSERT INTO t_deck_unit_items (patch, tier, deck, unit, item, n, place_sum)', 7,
      [...a.deckItems.values()].map(i => [patch, tier, i.deck, i.unit, i.item, i.n, i.place_sum]),
      'ON CONFLICT(patch, tier, deck, unit, item) DO UPDATE SET n = t_deck_unit_items.n + excluded.n, place_sum = t_deck_unit_items.place_sum + excluded.place_sum'));
    stmts.push(...bulkInsert(db, 'INSERT INTO t_unit_items (patch, tier, unit, item, n, place_sum)', 6,
      [...a.unitItems.values()].map(i => [patch, tier, i.unit, i.item, i.n, i.place_sum]),
      'ON CONFLICT(patch, tier, unit, item) DO UPDATE SET n = t_unit_items.n + excluded.n, place_sum = t_unit_items.place_sum + excluded.place_sum'));
    // 덱마다 예시 보드는 6개까지만 (이미 6개면 아무것도 쓰지 않음). 한 회차에 최대 20개만 시도
    for (const e of a.examples.slice(0, 20)) {
      stmts.push(db.prepare('INSERT INTO deck_examples (patch, deck, placement, level, board, created) SELECT CAST(? AS TEXT), CAST(? AS TEXT), CAST(? AS INTEGER), CAST(? AS INTEGER), CAST(? AS TEXT), CAST(? AS BIGINT) WHERE (SELECT COUNT(*) FROM deck_examples WHERE patch = ? AND deck = ?) < 6')
        .bind(patch, e.deck, e.placement, e.level, e.board, now, patch, e.deck));
    }
  }
  stmts.push(...bulkInsert(db, 'INSERT INTO seen (id, created)', 2, done.map(id => [id, now]), 'ON CONFLICT(id) DO NOTHING'));
  if (agg.fields) stmts.push(setMeta(env, 'match_fields', agg.fields));
  if (patchState.changed) stmts.push(setMeta(env, 'tft_patch', patchState.label), setMeta(env, 'tft_set', patchState.set));
  await db.batch(stmts);
}

