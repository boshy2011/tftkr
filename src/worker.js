// TFT 사이트 서버 (Cloudflare Worker)
// - /api/player : Riot ID로 전적 조회
// - /api/stats  : 덱·챔피언·아이템 순위 (DB에 모아 둔 통계)
// - /api/deck   : 덱 하나의 등수 분포와 1~2등 예시 보드
// - /api/status : 서버 상태 확인
// - 1분마다(cron) 아이언~챌린저 랭크 게임을 모아 티어별 통계에 더함
// 그 밖의 주소는 public/ 폴더의 화면 파일을 그대로 보여 줌
// DB: Supabase Postgres (비밀값 DATABASE_URL, src/db.js)
import { openDb, bulkInsert } from './db.js';
import { PG_SCHEMA, SCHEMA_VERSION } from './schema-pg.js';
import { UNIT_FORMS, FORM_UNIT_TRAITS, FORM_EMBLEMS } from './unit-forms.js';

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
    // 통계·덱 상세는 같은 주소면 잠시 서버 메모리에 둔 답을 바로 돌려줌 (DB 연결에 1초 넘게 걸려서)
    const cacheable = url.pathname === '/api/stats' || url.pathname === '/api/deck' || url.pathname === '/api/emblems' || url.pathname === '/api/artifacts' || url.pathname === '/api/item-pairs';
    const hit = cacheable && memGet(url.pathname + url.search);
    if (hit) return jsonText(hit, 120);
    // 첫 화면 순위는 수집이 10분마다 KV에 만들어 둔 것을 바로 돌려줌
    if (env.SNAP && SNAP_PATHS.includes(url.pathname + url.search)) {
      const snap = await env.SNAP.get(SNAP_KEY + url.pathname + url.search, { cacheTtl: 300 }); // 각 지역 서버에 5분간 보관
      // 새 세트가 시작됐는데 저장본이 아직 지난 세트 것이면 쓰지 않음 (다음 10분 저장까지 기다리지 않게)
      const snapSet = snap && Number((/"patch":"(\d+)\./.exec(snap) || [])[1]);
      if (snap && !(snapSet < liveSet())) { memPut(url.pathname + url.search, snap); return jsonText(snap, 120); }
    }
    let db;
    try {
      db = await withDb(env);
    } catch (e) {
      return json({ error: e.code || 'db_unavailable', message: e.message }, 503);
    }
    // ?timing=1: 이 요청에서 실행한 쿼리마다 걸린 시간·받은 줄 수를 X-Query-Timing 머리글로 (속도 점검용, 평소에는 꺼짐)
    const timings = url.searchParams.get('timing') === '1' ? [] : null;
    if (timings) {
      const real = db.env.DB, t0 = Date.now();
      const wrap = st => ({ ...st, bind: (...p) => wrap(st.bind(...p)),
        all: async () => { const s = Date.now(); const r = await st.all(); timings.push(`${s - t0}+${Date.now() - s}ms ${r.results.length}r ${st.sql.replace(/\s+/g, ' ').slice(0, 50)}`); return r; },
        first: async () => { const s = Date.now(); const r = await st.first(); timings.push(`${s - t0}+${Date.now() - s}ms 1r ${st.sql.replace(/\s+/g, ' ').slice(0, 50)}`); return r; } });
      db.env.DB = { ...real, prepare: sql => wrap(real.prepare(sql)) };
    }
    try {
      let res;
      if (url.pathname === '/api/stats') res = await handle(() => stats(url, db.env));
      else if (url.pathname === '/api/deck') res = await handle(() => deck(url, db.env));
      else if (url.pathname === '/api/emblems') res = await handle(() => emblems(url, db.env));
      else if (url.pathname === '/api/artifacts') res = await handle(() => artifacts(url, db.env));
      else if (url.pathname === '/api/item-pairs') res = await handle(() => itemPairs(url, db.env));
      else if (url.pathname === '/api/unit-costs') res = await handle(() => unitCosts(db.env));
      else if (url.pathname === '/api/item-builds') res = await handle(() => itemBuilds(url, db.env));
      else if (url.pathname === '/api/lobby-ranks') return await handle(() => lobbyRanks(request, db.env));
      else if (url.pathname === '/api/status' && url.searchParams.get('explain') === '1') return await handle(() => explainProbe(db.env));
      else if (url.pathname === '/api/status') return await handle(() => status({ ...db.env, PROBE: url.searchParams.get('probe') === '1' }));
      else return json({ error: 'not_found' }, 404);
      if (timings) { res = new Response(res.body, res); res.headers.set('X-Query-Timing', JSON.stringify(timings)); return res; }
      if (res.status === 200) memPut(url.pathname + url.search, await res.clone().text());
      return res;
    } finally {
      ctx.waitUntil(db.close());
    }
  },

  async scheduled(event, env, ctx) {
    ctx.waitUntil((async () => {
      const db = await withDb(env, true);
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
// 표 만들기(PG_SCHEMA)는 매분 도는 수집에서만 함. 화면 요청마다 하면 수집 중인 표를 기다리느라 느려짐
// 표 만들기에는 ALTER TABLE(표 전체 잠금)이 들어 있어서, 표 구조 번호(SCHEMA_VERSION)가 바뀌었을 때만 실행.
// (예전에는 수집 서버가 새로 뜰 때마다 실행해서, 그동안 화면 요청이 10~40초씩 멈추곤 했음)
async function withDb(env, schema = false) {
  const db = openDb(env);
  if (schema && !pgReady) {
    const v = await db.prepare("SELECT v FROM meta WHERE k = 'schema_version'").first().catch(() => null);
    if (!v || v.v !== SCHEMA_VERSION) {
      await db.exec(PG_SCHEMA);
      await db.prepare("INSERT INTO meta (k, v) VALUES ('schema_version', ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v").bind(SCHEMA_VERSION).run();
    }
    pgReady = true;
  }
  return { env: { ...env, DB: db }, close: () => db.close() };
}

/* ---------- 공통 ---------- */

// 서버 메모리 임시 저장 (같은 서버 인스턴스 안에서만, 1분). 수집이 매분이라 1분 지나면 새로 읽음
const MEM_TTL = 60e3;
// 메모리에 보관하는 응답 크기 합계 한도. 개수만 세면 큰 응답(상징 추천 1~3MB)이 쌓여
// 서버 메모리 한도(128MB)를 넘고 "Worker exceeded resource limits"(1102)로 요청이 끊겼음
const MEM_MAX_BYTES = 16e6, MEM_ITEM_MAX = 4e6;
const mem = new Map();
let memBytes = 0;
function memGet(key) {
  const e = mem.get(key);
  return e && Date.now() - e.at < MEM_TTL ? e.body : null;
}
// size: 글자 수 (덱 묶음처럼 글이 아닌 값은 대략 200KB로 셈)
function memPut(key, body, size = typeof body === 'string' ? body.length : 2e5) {
  if (size > MEM_ITEM_MAX) return;
  const old = mem.get(key);
  if (old) { memBytes -= old.size; mem.delete(key); }
  // 오래된 것(먼저 넣은 것)부터 버려서 합계를 한도 아래로
  for (const [k, e] of mem) {
    if (memBytes + size <= MEM_MAX_BYTES && Date.now() - e.at < MEM_TTL) break;
    memBytes -= e.size;
    mem.delete(k);
  }
  mem.set(key, { at: Date.now(), body, size });
  memBytes += size;
}
function jsonText(text, maxAge) {
  return new Response(text, { headers: { ...CORS, 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': `public, max-age=${maxAge}` } });
}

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

const RIOT_TIMEOUT = 15000;
async function riot(env, url) {
  if (!env.RIOT_API_KEY) throw httpError(500, 'no_key', 'RIOT_API_KEY가 설정되지 않았어요');
  // Riot이 답을 안 주면 전적검색이 "불러오는 중"에서 끝없이 멈춰 있어서 15초에 끊음 (riot_error로 처리)
  let res;
  try {
    res = await fetch(url, { headers: { 'X-Riot-Token': env.RIOT_API_KEY }, signal: AbortSignal.timeout(RIOT_TIMEOUT) });
  } catch (e) {
    throw httpError(504, 'riot_error', 'Riot API 응답 없음');
  }
  if (res.ok) return res.json();
  // 다른 앱의 키로 바뀌면 예전 키로 받은 puuid를 못 읽음 ("Exception decrypting")
  if (res.status === 400 && /decrypt/i.test(await res.text().catch(() => ''))) throw httpError(502, 'bad_puuid', 'Riot API 400 puuid');
  const code = { 400: 'bad_query', 401: 'bad_key', 403: 'bad_key', 404: 'not_found', 429: 'rate_limited' }[res.status] || 'riot_error';
  throw httpError(res.status === 404 ? 404 : res.status === 429 ? 429 : 502, code, `Riot API ${res.status}`);
}

// 세트 18 패치·핫픽스 일정 (TFT 공식 패치 노트의 본 패치일과 "추가 패치 노트" 날짜 순서대로 b, c, d).
// 한국 시간 오전 6시에 바뀐다고 보고, 게임이 끝난 시각으로 어느 패치 게임인지 정함.
// 목록에 없는 새 본 패치(18.6 등)는 Data Dragon 버전이 바뀔 때 tftPatch()가 자동으로 번호를 올리고,
// 그 핫픽스(18.6b 등)는 공식 패치 노트의 "추가 패치 노트" 날짜로 자동으로 찾음 (findNewPatches). 손으로 더하지 않아도 됨.
const PATCHES = [
  ['18.1', '2026-08-26'], ['18.1b', '2026-08-27'], ['18.1c', '2026-08-28'], ['18.1d', '2026-09-01'],
  ['18.2', '2026-09-10'], ['18.2b', '2026-09-14'],
  ['18.3', '2026-09-23'], ['18.3b', '2026-09-28'], ['18.3c', '2026-09-29'],
  ['18.4', '2026-10-07'], ['18.4b', '2026-10-08'],
  ['18.5', '2026-10-21'], ['18.5b', '2026-10-23'], ['18.5c', '2026-10-28'],
  // 19세트: 19.1b는 한국어 패치 노트의 "12월 4일". 19.1c는 영어 노트 12월 8일(미국) 밸런스 패치라 한국은 12월 9일 아침부터로 봄
  // (한국어 노트에 아직 없음. 12월 7일(미국) 노트는 버그 수정만이라 글자를 붙이지 않음)
  ['19.1', '2026-12-02'], ['19.1b', '2026-12-04'], ['19.1c', '2026-12-09'],
].map(([patch, start]) => ({ patch, start, from: Date.parse(start + 'T06:00:00+09:00') }));
// 다음 세트 시작 시각 (라이엇 일정: 19.1 패치, 한국 시간 오전 6시). 이 시각이 지나면 새 세트 첫 게임이 모이기 전이라도
// 지난 세트 통계는 화면에 보여 주지 않음 (지난 세트 기록은 새 세트 첫 게임이 들어올 때 지움). 일정이 바뀌면 여기만 고치면 됨
const NEXT_SET = { set: 19, from: Date.parse('2026-12-02T06:00:00+09:00') };
const liveSet = () => (Date.now() >= NEXT_SET.from ? NEXT_SET.set : 0);
// 화면에 보여 줄 수 있는 패치만 (새 세트가 시작됐으면 지난 세트 패치는 뺌)
const visiblePatches = list => list.filter(p => setOf(p.patch) >= liveSet());
// 주소로 고른 패치 (지난 세트 패치를 골랐으면 무시하고 기본 패치로)
const askedPatch = url => { const p = url.searchParams.get('patch'); return p && setOf(p) >= liveSet() ? p : null; };
// 지난 패치마다 모을 게임 수: 기간 하루당 150판, 최대 1000판 (짧은 핫픽스 기간에서 멈추지 않게)
const backfillTarget = i => Math.min(1000, Math.ceil((PATCHES[i + 1].from - PATCHES[i].from) / 86400e3) * 150);

const basePatch = p => (/^\d+\.\d+/.exec(p) || [p])[0];

// 일정표 + 자동으로 찾은 패치(meta patch_extra: 새 본 패치와 공식 패치 노트의 추가 패치 날짜), 시작 순서대로
// 자동으로 찾은 새 본 패치(18.6 등)는 처음 알아챈 시각이 아니라 그날 한국 시간 오전 6시부터 (일정표와 같은 규칙).
// 알아챈 시각부터로 하면 그 사이(오전 6시~알아챈 때) 게임이 지난 패치로 잘못 들어감
const patchDayStart = ms => { const d = Date.parse(new Date(ms + 9 * 3600e3).toISOString().slice(0, 10) + 'T06:00:00+09:00'); return d > ms ? d - 86400e3 : d; };
function patchList(state) {
  const extra = (state.extra || []).filter(e => !PATCHES.some(p => p.patch === e.patch))
    .map(e => e.patch === basePatch(e.patch) ? { ...e, from: patchDayStart(e.from) } : e);
  return [...PATCHES, ...extra].sort((a, b) => a.from - b.from);
}

// 지금 패치 (일정표 + 자동으로 찾은 패치 중 가장 늦게 시작한 것) { patch, from }
async function latestPatch(env) {
  let extra = [];
  try { extra = JSON.parse(await getMeta(env, 'patch_extra') || '[]'); } catch (e) { /* 깨진 값이면 일정표만 */ }
  const list = patchList({ extra });
  return list[list.length - 1];
}

function patchForTime(ms, state) {
  const list = patchList(state);
  const last = list[list.length - 1];
  if (ms >= last.from) {
    // 목록 이후 새 본 패치가 나왔으면(예: 18.6) 그 번호, 아니면 목록의 마지막 핫픽스
    return state.label !== 'unknown' && state.label !== basePatch(last.patch) ? state.label : last.patch;
  }
  for (let i = list.length - 1; i >= 0; i--) if (ms >= list[i].from) return list[i].patch;
  return null; // 세트 18 이전 게임은 집계하지 않음
}

// 공식 패치 노트(한국어)의 "추가 패치 노트" 날짜들 → 핫픽스 시작 시각 (오래된 순). 없거나 못 읽으면 []
// 예) 18.5 노트에 "10월 23일", "10월 28일" → 18.5b, 18.5c
// 19세트(2026-12)부터 페이지 모양이 바뀜: "추가 패치 노트" 칸(fragmentId "MID-PATCH UPDATES")의 날짜가
// <p class="character-ability-title">12월 4일</p> 또는 {"title":"12월 4일", ...}로 들어 있음. 예전 모양(<h4>10월 23일</h4>)도 읽음
function hotfixDates(html, baseFrom) {
  const s = html.replace(/\\u003c/g, '<').replace(/\\u003e/g, '>').replace(/\\"/g, '"');
  const at = [s.indexOf('patch-midpatch-updates'), s.indexOf('MID-PATCH UPDATES'), s.indexOf('추가 패치 노트')].filter(i => i >= 0);
  if (!at.length) return [];
  const year = new Date(baseFrom + 9 * 3600e3).getUTCFullYear();
  const out = new Set();
  const date = /(?:<h\d[^>]*>|<p[^>]*character-ability-title[^>]*>|"title":")\s*(\d{1,2})월\s*(\d{1,2})일\s*(?:<\/h\d>|<\/p>|")/g;
  for (const m of s.slice(Math.min(...at)).matchAll(date)) {
    const day = (y) => Date.parse(`${y}-${m[1].padStart(2, '0')}-${m[2].padStart(2, '0')}T06:00:00+09:00`);
    let from = day(year);
    if (from < baseFrom - 86400e3) from = day(year + 1); // 12월 패치의 1월 핫픽스
    if (from > baseFrom) out.add(from);
  }
  return [...out].sort((a, b) => a - b);
}

// 새 본 패치는 처음 알아챈 시각부터, 그 핫픽스는 패치 노트 날짜부터 패치로 기록 (meta patch_extra, patch_start:<패치>)
async function findNewPatches(env, state, now) {
  if (state.label === 'unknown') return [];
  const list = patchList(state);
  const stmts = [];
  const add = (patch, from) => {
    if (list.some(p => p.patch === patch)) return;
    const e = { patch, from };
    list.push(e);
    state.extra = [...(state.extra || []), e];
    stmts.push(setMeta(env, 'patch_start:' + patch, from));
  };
  add(state.label, now);
  const base = list.find(p => p.patch === state.label);
  try {
    const res = await fetch(notesUrl(state.label));
    // 일정표(PATCHES)에 이미 있는 핫픽스와 하루 안쪽으로 겹치는 날짜는 같은 핫픽스로 보고 건너뜀.
    // 새 날짜는 그 패치의 마지막 글자 다음 글자로 (19.1c 다음은 19.1d)
    if (res.ok) hotfixDates(await res.text(), base.from).forEach(from => {
      const same = list.filter(p => basePatch(p.patch) === state.label);
      if (same.some(p => p.patch !== state.label && Math.abs(p.from - from) <= 86400e3)) return;
      const last = same.map(p => p.patch.slice(state.label.length)).sort().pop() || '';
      add(state.label + String.fromCharCode(last ? last.charCodeAt(0) + 1 : 98), from);
    });
  } catch (e) { /* 패치 노트를 못 읽으면 핫픽스 없이 */ }
  if (stmts.length) stmts.push(setMeta(env, 'patch_extra', JSON.stringify(state.extra)));
  return stmts;
}

function patchOf(version, fallback = 'unknown') {
  const m = /(\d+)\.(\d+)/.exec(version || '');
  return m ? `${m[1]}.${m[2]}` : fallback;
}

// TFT 패치 번호(예: 19.2) 구하기.
// Riot 게임 기록에는 패치 번호가 없어서("TFT Unreal Version ?.?.?.?"), 공식 한국어 패치 노트에 다음 본 패치 노트
// (teamfight-tactics-patch-19-2)가 올라오면 그 패치로 올림. 시작 시각은 노트가 올라온 뒤 첫 한국 시간 오전 6시
// (19.1: 12/2 오전 4시 게시 → 12/2 오전 6시, 18.5: 10/21 오전 3시 게시 → 10/21 오전 6시).
// 예전에는 Data Dragon(롤) 버전이 바뀔 때 올렸는데, 19세트부터 롤과 패치 날짜가 달라서
// 2026-12-09 롤 16.24에 19.2로 잘못 올라감 (실제로는 19.1c). 새 세트가 나오면 "세트.1"로 다시 시작함 (addMatch)
const notesUrl = patch => `https://teamfighttactics.leagueoflegends.com/ko-kr/news/game-updates/teamfight-tactics-patch-${patch.replace('.', '-')}/`;
// 패치 노트가 있으면 그 패치 시작 시각, 없으면 null
async function patchNotesStart(patch) {
  const res = await fetch(notesUrl(patch));
  if (!res.ok) return null;
  const m = /"datePublished":"([^"]+)"/.exec(await res.text());
  const pub = m ? Date.parse(m[1]) : NaN;
  if (!pub) return null;
  const day = patchDayStart(pub);
  return day < pub ? day + 86400e3 : day;
}
async function tftPatch(env) {
  const [checked, label, set, extra] = await Promise.all(
    ['dd_checked', 'tft_patch', 'tft_set', 'patch_extra'].map(k => getMeta(env, k)));
  const state = { label: label || 'unknown', set: Number(set) || 0, extra: [] };
  try { state.extra = JSON.parse(extra || '[]'); } catch (e) { /* 깨진 값이면 비움 */ }
  if (Date.now() - (Number(checked) || 0) < 3 * 3600e3) return state;
  try {
    const stmts = [setMeta(env, 'dd_checked', Date.now())];
    let from = null;
    if (!label) {
      // 새 DB라 기록이 없으면 패치 일정의 마지막 패치로 시작
      const last = PATCHES[PATCHES.length - 1].patch;
      state.label = basePatch(last);
      state.set = setOf(last);
      stmts.push(setMeta(env, 'tft_patch', state.label), setMeta(env, 'tft_set', state.set));
    } else {
      const [s, n] = state.label.split('.').map(Number);
      const next = s && n ? `${s}.${n + 1}` : null;
      const at = next ? await patchNotesStart(next) : null;
      if (at && Date.now() >= at) {
        state.label = next;
        from = at;
        stmts.push(setMeta(env, 'tft_patch', state.label));
      }
    }
    stmts.push(...await findNewPatches(env, state, from || Date.now()));
    await env.DB.batch(stmts);
  } catch (e) { /* 패치 노트를 못 읽으면 지난 값 사용 */ }
  return state;
}

// 최신 패치가 앞에 오게 정렬 (18.5c > 18.5b > 18.5 > 18.4b ...)
function cmpPatch(a, b) {
  const parse = p => { const m = /^(\d+)\.(\d+)([a-z]?)/.exec(p) || []; return [Number(m[1]) || 0, Number(m[2]) || 0, m[3] || '']; };
  const [a1, a2, a3] = parse(a.patch), [b1, b2, b3] = parse(b.patch);
  return (b1 - a1) || (b2 - a2) || (b3 > a3 ? 1 : b3 < a3 ? -1 : 0);
}

// 화면에 기본으로 보여 줄 패치 (최신 순 목록에서): 가장 최근 패치가 시작된 지 하루가 안 됐으면
// 판 수가 너무 적어서 그 전 패치를 보여 줌. 새 패치는 하루가 지나면 자동으로 기본이 됨
const FRESH_PATCH_MS = 86400e3;
async function shownPatch(env, sorted) {
  sorted = visiblePatches(sorted);
  if (sorted.length < 2) return sorted[0] ? sorted[0].patch : null;
  let extra = [];
  try { extra = JSON.parse(await getMeta(env, 'patch_extra') || '[]'); } catch (e) { /* 깨진 값이면 일정표만 */ }
  // 새 세트 첫날에는 판 수가 적어도 지난 세트를 보여 주지 않음 (지난 세트 기록은 바로 지움)
  if (setOf(sorted[0].patch) !== setOf(sorted[1].patch)) return sorted[0].patch;
  const start = patchList({ extra }).find(p => p.patch === sorted[0].patch);
  return start && Date.now() - start.from < FRESH_PATCH_MS ? sorted[1].patch : sorted[0].patch;
}

async function defaultPatch(env, tiers) {
  const ps = (await env.DB.prepare(`SELECT DISTINCT patch FROM t_patches WHERE tier IN (${inList(tiers)})`).bind(...tiers).all()).results.sort(cmpPatch);
  return shownPatch(env, ps);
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
      traits: (p.traits || []).filter(t => t.tier_current > 0).map(t => ({ id: t.name, n: t.num_units, style: t.style })),
      units: (p.units || []).map(u => ({ id: u.character_id, star: u.tier, rarity: u.rarity, items: u.itemNames || [] })),
    })).sort((a, b) => a.placement - b.placement),
  };
}

// 게임 기록 여러 개: DB에 저장해 둔 것은 거기서, 없는 것만 Riot에서 받아 저장.
// Riot 키 한도(1초에 20번)를 넘지 않게 10개씩 나눠 받고, 한도에 걸리면 잠깐 쉬었다가 한 번 더 시도
async function getMatches(env, regional, ids, db) {
  const found = new Map();
  if (db && ids.length) {
    try {
      const rows = (await db.prepare(`SELECT id, body FROM match_cache WHERE id IN (${inList(ids)})`).bind(...ids).all()).results;
      rows.forEach(r => found.set(r.id, JSON.parse(r.body)));
    } catch (e) { /* DB가 안 되면 전부 Riot에서 받음 */ }
  }
  const missing = ids.filter(id => !found.has(id));
  const fetched = [];
  const one = async id => {
    const url = `https://${regional}.api.riotgames.com/tft/match/v1/matches/${id}`;
    try {
      return trimMatch(await riot(env, url));
    } catch (e) {
      if (e.code !== 'rate_limited') return null;
      await new Promise(r => setTimeout(r, 1500));
      try { return trimMatch(await riot(env, url)); } catch (e2) { return null; }
    }
  };
  for (let i = 0; i < missing.length; i += 10) {
    if (i) await new Promise(r => setTimeout(r, 1000));
    const part = await Promise.all(missing.slice(i, i + 10).map(id => one(id).catch(() => null)));
    part.forEach(m => { if (m) { found.set(m.id, m); fetched.push(m); } });
  }
  if (db && fetched.length) {
    try {
      await db.batch(bulkInsert(db, 'INSERT INTO match_cache (id, body, created)', 3,
        fetched.map(m => [m.id, JSON.stringify(m), Date.now()]), 'ON CONFLICT(id) DO NOTHING'));
    } catch (e) { /* 저장 못 해도 화면에는 보여 줌 */ }
  }
  return ids.map(id => found.get(id)).filter(Boolean);
}

// 랭크 → 더블 업 → 초고속 모드 순서
const LEAGUE_ORDER = ['RANKED_TFT', 'RANKED_TFT_DOUBLE_UP', 'RANKED_TFT_TURBO'];

async function player(url, env) {
  const r = ROUTES[url.searchParams.get('region') || 'kr'];
  if (!r) throw httpError(400, 'bad_region');
  const name = (url.searchParams.get('name') || '').trim();
  const tag = (url.searchParams.get('tag') || '').trim();
  if (!name || !tag) throw httpError(400, 'bad_query');
  const start = Math.max(0, parseInt(url.searchParams.get('start'), 10) || 0);
  const count = Math.min(20, Math.max(1, parseInt(url.searchParams.get('count'), 10) || 20));

  // 게임 기록 저장소(DB)는 Riot 계정 조회와 동시에 연결. 연결이 안 되면 저장소 없이 진행
  const dbOpen = withDb(env).catch(() => null);
  try {
    const acc = await riot(env, `https://${r.regional}.api.riotgames.com/riot/account/v1/accounts/by-riot-id/${encodeURIComponent(name)}/${encodeURIComponent(tag)}`);
    const [summoner, league, ids] = await Promise.all([
      start ? null : riot(env, `https://${r.platform}.api.riotgames.com/tft/summoner/v1/summoners/by-puuid/${acc.puuid}`).catch(() => null),
      start ? [] : riot(env, `https://${r.platform}.api.riotgames.com/tft/league/v1/by-puuid/${acc.puuid}`).catch(() => []),
      riot(env, `https://${r.regional}.api.riotgames.com/tft/match/v1/matches/by-puuid/${acc.puuid}/ids?start=${start}&count=${count}`),
    ]);
    const db = await dbOpen;
    const all = await getMatches(env, r.regional, ids, db && db.env.DB);
    // 지난 세트 게임은 보여 주지 않음. 게임 목록은 최신 순이라 지난 세트 게임이 나오면 그 뒤도 모두 지난 세트 → 더 보기 없음
    const set = Math.max(liveSet(), Number(db ? await getMeta(db.env, 'tft_set').catch(() => 0) : 0) || 0);
    const matches = all.filter(m => !(m.set < set));
    const oldSet = matches.length < all.length;
    const solo = (league || []).find(l => l.queueType === 'RANKED_TFT');
    const lpLog = db && !start ? await lpHistory(db.env.DB, acc.puuid, solo).catch(() => []) : [];

    const rank = q => { const i = LEAGUE_ORDER.indexOf(q); return i < 0 ? 99 : i; };
    return json({
      account: { name: acc.gameName, tag: acc.tagLine, puuid: acc.puuid },
      summoner: summoner && { icon: summoner.profileIconId, level: summoner.summonerLevel },
      league: (league || []).slice().sort((a, b) => rank(a.queueType) - rank(b.queueType)).map(l => ({
        queue: l.queueType, tier: l.tier, rank: l.rank, lp: l.leaguePoints,
        wins: l.wins, losses: l.losses, ratedTier: l.ratedTier, ratedRating: l.ratedRating,
      })),
      matches,
      lpLog,
      // Riot 요청 한도에 걸려 못 받은 게임 수 (화면에서 안내)
      missing: ids.length - all.length,
      start,
      more: ids.length === count && !oldSet,
    }, 200, 60);
  } finally {
    dbOpen.then(db => db && db.close()).catch(() => {});
  }
}

// 표는 수집이 표 구조 번호가 바뀔 때 만드는데, 그 전에 전적검색이 먼저 쓰면 여기서 만들고 한 번 더 시도
const LAZY_TABLES = {
  player_ranks: 'CREATE TABLE IF NOT EXISTS player_ranks (puuid TEXT PRIMARY KEY, tier TEXT, div TEXT, lp INTEGER, at BIGINT NOT NULL)',
  lp_snaps: 'CREATE TABLE IF NOT EXISTS lp_snaps (puuid TEXT NOT NULL, at BIGINT NOT NULL, games INTEGER NOT NULL, tier TEXT NOT NULL, div TEXT, lp INTEGER NOT NULL, PRIMARY KEY (puuid, at))',
};
async function withTable(db, table, fn) {
  try { return await fn(); } catch (e) {
    if (e.code !== '42P01') throw e;
    await db.prepare(LAZY_TABLES[table]).run();
    return fn();
  }
}

// LP 변화: Riot은 판마다 LP 변화를 주지 않아서, 검색·갱신할 때마다 솔로 랭크 LP와 게임 수를 기록해 두고
// 두 기록 사이 게임 수가 정확히 1 늘었으면 그 차이를 그 한 판의 LP 변화로 봄 (어느 판인지는 화면이 게임 시각으로 맞춤).
// 티어·단계는 100LP씩 이어 붙인 점수로 바꿔 빼서 승급·강등도 LP로 셈 (다이아 I 100LP = 마스터 0LP)
const LP_KEEP = 14 * 86400e3;
const LP_BASE = { IRON: 0, BRONZE: 400, SILVER: 800, GOLD: 1200, PLATINUM: 1600, EMERALD: 2000, DIAMOND: 2400 };
const lpScore = x => x.tier in LP_BASE ? LP_BASE[x.tier] + ({ IV: 0, III: 100, II: 200, I: 300 }[x.div] || 0) + x.lp : 2800 + x.lp;
const snapRow = (puuid, l, at) => [puuid, at, (l.wins || 0) + (l.losses || 0), l.tier, l.rank || null, l.leaguePoints || 0];
async function lpHistory(db, puuid, solo) {
  const now = Date.now();
  if (solo && solo.tier) {
    await withTable(db, 'lp_snaps', () => db.prepare('INSERT INTO lp_snaps (puuid, at, games, tier, div, lp) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING')
      .bind(...snapRow(puuid, solo, now)).run());
  }
  const rows = (await withTable(db, 'lp_snaps', () => db.prepare('SELECT at, games, tier, div, lp FROM lp_snaps WHERE puuid = ? AND at > ? ORDER BY at')
    .bind(puuid, now - LP_KEEP).all())).results;
  const log = [];
  for (let i = 1; i < rows.length; i++) {
    const a = rows[i - 1], b = rows[i];
    if (Number(b.games) - Number(a.games) !== 1) continue;
    const tierMove = a.tier !== b.tier || a.div !== b.div ? (lpScore(b) > lpScore(a) ? 'up' : 'down') : '';
    log.push({ from: Number(a.at), to: Number(b.at), delta: lpScore(b) - lpScore(a), move: tierMove });
  }
  return log;
}

// 로비 평균 티어: 화면이 게임에 같이 있던 사람들의 puuid를 보내면 그 사람들의 지금 솔로 랭크를 돌려줌.
// 받은 랭크는 24시간 보관. 처음 보는 사람은 한 번에 RANK_BUDGET명까지만 Riot에 물어봄 → 화면이 몇 초 뒤 남은 사람을 다시 요청해 채움.
// Riot 키 한도(지역마다 2분에 100번)를 전적검색·명단 갱신과 같이 써서, 로비 조회는 모든 사람 합쳐 2분에 RANK_WINDOW_MAX번까지만
// (넘으면 검색한 사람의 랭크·프로필이 비어 나왔음)
const RANK_FRESH = 24 * 3600e3;
const RANK_BUDGET = 15;
const RANK_WINDOW = 120e3, RANK_WINDOW_MAX = 40;
async function lobbyRanks(request, env) {
  if (request.method !== 'POST') throw httpError(405, 'bad_query');
  const body = await request.json().catch(() => ({}));
  const r = ROUTES[body.region || 'kr'];
  if (!r) throw httpError(400, 'bad_region');
  const ids = [...new Set((Array.isArray(body.puuids) ? body.puuids : []).filter(p => typeof p === 'string' && /^[\w-]{20,100}$/.test(p)))].slice(0, 200);
  const now = Date.now();
  const ranks = {};
  if (ids.length) {
    const read = () => env.DB.prepare(`SELECT puuid, tier, div, lp FROM player_ranks WHERE at > ? AND puuid IN (${inList(ids)})`)
      .bind(now - RANK_FRESH, ...ids).all();
    (await withTable(env.DB, 'player_ranks', read)).results.forEach(x => { ranks[x.puuid] = x.tier ? { tier: x.tier, div: x.div, lp: x.lp } : null; });
  }
  const want = ids.filter(id => !(id in ranks));
  // 2분 창마다 쓴 횟수를 meta에 "창 시작,횟수"로 둠 (동시에 들어오면 조금 넘칠 수 있지만 Riot이 막으면 그때 멈춤)
  let [winAt, used] = want.length ? String(await getMeta(env, 'rank_window') || '0,0').split(',').map(Number) : [0, 0];
  if (now - winAt > RANK_WINDOW) { winAt = now; used = 0; }
  const ask = want.slice(0, Math.max(0, Math.min(RANK_BUDGET, RANK_WINDOW_MAX - used)));
  if (ask.length) await setMeta(env, 'rank_window', winAt + ',' + (used + ask.length)).run();
  const got = [], snaps = [];
  // 이번 창을 다 썼으면 창이 끝날 때까지 기다리라고 알려 줌
  let limited = false, waitMs = want.length && !ask.length ? winAt + RANK_WINDOW - now : 0;
  // 4명씩 (Cloudflare 동시 연결 6개 제한 안에서 DB 연결을 남겨 둠), Riot 1초 20번 한도도 넘지 않게 조금씩 쉬면서
  for (let i = 0; i < ask.length && !limited; i += 4) {
    if (i) await new Promise(res => setTimeout(res, 250));
    await Promise.all(ask.slice(i, i + 4).map(async p => {
      try {
        const l = (await riot(env, `https://${r.platform}.api.riotgames.com/tft/league/v1/by-puuid/${p}`) || []).find(x => x.queueType === 'RANKED_TFT');
        const v = l && l.tier ? { tier: l.tier, div: l.rank, lp: l.leaguePoints } : null;
        ranks[p] = v;
        got.push([p, v && v.tier, v && v.div, v && v.lp, now]);
        // 같이 한 사람의 LP도 기록해 두면 그 사람을 나중에 검색했을 때 LP 변화를 더 많이 맞출 수 있음
        if (v) snaps.push(snapRow(p, l, now));
      } catch (e) {
        if (e.code === 'rate_limited' || e.code === 'bad_key') limited = true;
      }
    }));
  }
  if (got.length) {
    await env.DB.batch(bulkInsert(env.DB, 'INSERT INTO player_ranks (puuid, tier, div, lp, at)', 5, got,
      'ON CONFLICT(puuid) DO UPDATE SET tier = excluded.tier, div = excluded.div, lp = excluded.lp, at = excluded.at'));
  }
  if (snaps.length) {
    await withTable(env.DB, 'lp_snaps', () => env.DB.batch(bulkInsert(env.DB, 'INSERT INTO lp_snaps (puuid, at, games, tier, div, lp)', 6, snaps, 'ON CONFLICT DO NOTHING')))
      .catch(() => {});
  }
  // Riot이 한도에 걸렸다고 하면 30초 쉬었다가
  if (limited) waitMs = Math.max(waitMs, 30e3);
  return json({ ranks, pending: ids.filter(id => !(id in ranks)).length, waitMs });
}

/* ---------- 통계 조회 ---------- */

// 랭크 티어 (높은 순). 게임은 그 게임을 가져온 플레이어의 티어로 나눠 저장하고,
// 화면에서 "다이아몬드 이상"을 고르면 챌린저~다이아몬드를 합쳐서 보여 줌
// 아이언~챌린저 모든 티어를 모음 (한때 다이아몬드 이상만 모으고 에메랄드 이하 기록을 지웠던 적이 있어서,
// 에메랄드 이하는 2026-11-02 오후부터 다시 쌓임)
const TIERS = ['CHALLENGER', 'GRANDMASTER', 'MASTER', 'DIAMOND', 'EMERALD', 'PLATINUM', 'GOLD', 'SILVER', 'BRONZE', 'IRON'];
// 티어 묶음 번호 (SQL): 챌린저·그마·마스터는 한 묶음(0), 다이아몬드 1, 에메랄드 2 … 아이언 7
const TIER_ORDER = 'CASE tier ' + TIERS.map((t, i) => `WHEN '${t}' THEN ${Math.max(0, i - 2)}`).join(' ') + ' ELSE 9 END';
// 수집 차례: 회차(1분)마다 돌아가며 티어 묶음을 고름. 모든 티어가 같이 쌓이게 하되,
// 상징·아이템 추천 기본 화면(다이아몬드 이상)이 빨리 차도록 마스터 이상·다이아몬드가 절반, 에메랄드~아이언이 나머지 절반
const TIER_TURNS = [0, 1, 2, 3, 0, 1, 4, 5, 0, 1, 6, 7];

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
  decks: { table: 't_decks', extra: ', MAX(sample) AS sample, MAX(traits) AS traits, ' + ['lv7', 'lv8', 'lv9', 'lv10', 's1', 's2', 's3'].map(c => `SUM(${c}) AS ${c}`).join(', ') },
};

async function stats(url, env) {
  const t = STAT_TABLES[url.searchParams.get('type')];
  if (!t) throw httpError(400, 'bad_type');
  const tiers = tiersFrom(url);
  const all = (await env.DB
    .prepare(`SELECT patch, SUM(matches) AS matches, MAX(updated) AS updated FROM t_patches WHERE tier IN (${inList(tiers)}) GROUP BY patch`)
    .bind(...tiers).all()).results
    .sort(cmpPatch).slice(0, 30);
  const patches = visiblePatches(all);
  const tier = tiers[tiers.length - 1];
  const patch = askedPatch(url) || await shownPatch(env, patches);
  // newSet: 새 세트가 시작됐는데 아직 그 세트 게임이 없을 때 화면에 "새 세트 게임을 모으는 중"으로 알림
  if (!patch) return json({ patch: null, tier, patches: [], matches: 0, rows: [], newSet: liveSet() || null });
  const info = patches.find(p => p.patch === patch) || {};
  const rows = t.table === 't_decks'
    ? (await deckGroups(env, patch, tiers, info.matches || 0)).rows
    : (await statRows(env, t, patch, tiers));
  // 티어 고르는 목록에 보여 줄, 이 패치의 티어별 게임 수
  const tierCounts = Object.fromEntries((await env.DB
    .prepare('SELECT tier, SUM(matches) AS n FROM t_patches WHERE patch = ? GROUP BY tier')
    .bind(patch).all()).results.map(r => [r.tier, r.n]));
  return json({ patch, tier, tierCounts, patches, matches: info.matches || 0, updated: info.updated || null, region: env.STATS_REGION || 'kr', rows }, 200, 120);
}

async function statRows(env, t, patch, tiers) {
  return (await env.DB
    .prepare(`SELECT id, SUM(games) AS games, SUM(place_sum) AS place_sum, SUM(top4) AS top4, SUM(wins) AS wins${t.extra}
      FROM ${t.table} WHERE patch = ? AND tier IN (${inList(tiers)}) GROUP BY id HAVING SUM(games) >= 3 ORDER BY games DESC LIMIT 500`)
    .bind(patch, ...tiers).all()).results;
}

/* ---------- 덱 묶기 ---------- */

// 덱은 "가장 많이 쌓은 시너지 + 메인 캐리"로 모으는데, 같은 덱도 시너지 수나 아이템 든 챔피언이
// 조금만 달라지면 따로 세어져서 500개 넘게 갈림. 화면에는 핵심 챔피언이 비슷한 덱끼리 하나로 묶고
// (이름은 판수가 가장 많은 덱 것), 아주 적게 나온 덱은 뺌 → 롤체지지·메타TFT처럼 25개 안팎
const GROUP_TOP = 150;   // 판수 상위 150개 덱만 묶음 (그 아래는 덱마다 전체의 0.1%도 안 됨)
const CORE_RATE = 0.5;   // 핵심 챔피언: 그 덱 판의 절반 이상에 들어간 챔피언
const SAME_DECK = 0.65;  // 두 덱의 핵심 챔피언이 65% 이상 겹치면 같은 덱
const MIN_SHARE = 0.007; // 전체 보드(게임 수 × 8)의 0.7%보다 적게 나온 덱은 목록에서 뺌 (25개 안팎)
// "3성 챔피언": 1~3코스트이고, 덱 판의 40% 이상에 들어가고, 들어간 판의 30% 이상에서 3성인 챔피언 (화면은 리롤덱에만 ★★★)
// - 덱 전체 판 기준이면 렝가처럼 덱 판의 66%에 들어가 그중 70%가 3성이어도 46%로 빠졌음
// - 50% 기준이면 3코 리롤(트리스타나 약 50%)이나 여러 야수를 나눠 3성 만드는 덱(32~35%)이 별이 하나도 없었음.
//   리롤덱 판정(3성 캐리 35% 이상)과 맞춰 30%로
const STAR3_RATE = 0.3, STAR3_SEEN = 0.4, STAR3_MAX_RARITY = 2;
const EMBLEM_RATE = 0.25; // 덱 판의 25% 이상에서 쓴 상징이면 "상징 덱"으로 표시
const TRAIT_RATE = 0.2;   // 덱 판의 20% 이상에서 켜진 시너지까지 보냄 (화면은 40% 이상만 보여 주고, 상징 추천은 20% 이상을 계산에 씀)
const TRAIT_MIN_GAMES = 10; // 시너지 집계가 이만큼 쌓이기 전에는 처음 본 보드의 시너지를 씀
const DECK_SUM_COLS = ['games', 'place_sum', 'top4', 'wins', ...['lv7', 'lv8', 'lv9', 'lv10', 's1', 's2', 's3']];

// 원래 덱 → 묶은 덱 짝(Map 또는 객체)을 SQL 안에서 쓰는 작은 표로: "(VALUES (원래, 묶은), …) AS g(raw, grp)".
// 쿼리에서 JOIN 해서 DB 안에서 묶은 덱 단위로 합치면, 화면에 보낼 줄 수가 크게 줄어듦 (짝이 없으면 아무 줄도 안 나오는 표)
function groupMapSql(pairs) {
  const list = [...(pairs instanceof Map ? pairs : Object.entries(pairs))];
  if (!list.length) return { sql: '(SELECT NULL::text AS raw, NULL::text AS grp WHERE false) AS g', args: [] };
  return { sql: `(VALUES ${list.map(() => '(?, ?)').join(', ')}) AS g(raw, grp)`, args: list.flat() };
}

// 결과: rows = 묶은 덱 (판수 많은 순, 각 줄의 ids = 묶인 원래 덱들), of = 원래 덱 → 묶은 덱 이름
async function deckGroups(env, patch, tiers, matches) {
  const key = `groups:${patch}:${tiers.join(',')}`;
  const hit = memGet(key);
  if (hit) return hit;
  const all = await statRows(env, STAT_TABLES.decks, patch, tiers);
  await fillDeckTraits(env, patch, all);
  const top = all.slice(0, GROUP_TOP);
  const core = new Map(top.map(r => [r.id, new Set()]));
  // 덱마다 핵심 챔피언(그 덱 판의 CORE_RATE 이상에 나온 챔피언)만 DB에서 골라 받음 (덱 판수는 VALUES 표로 넘김)
  const totals = groupMapSql(new Map(top.map(r => [r.id, String(r.games)])));
  const coreRows = top.length ? (await env.DB
    .prepare(`SELECT u.deck, u.unit FROM t_deck_units u JOIN ${totals.sql} ON g.raw = u.deck
      WHERE u.patch = ? AND u.tier IN (${inList(tiers)}) GROUP BY u.deck, u.unit, g.grp HAVING SUM(u.games) >= CAST(g.grp AS numeric) * ${CORE_RATE}`)
    .bind(...totals.args, patch, ...tiers).all()).results : [];
  coreRows.forEach(u => core.get(u.deck).add(u.unit));
  // 판수 많은 덱부터: 앞서 만든 묶음 중 핵심 챔피언이 가장 많이 겹치는 곳에 넣고, 없으면 새 묶음
  const groups = [], groupOf = new Map();
  for (const r of top) {
    const c = core.get(r.id);
    let best = null, bestSim = 0;
    for (const g of groups) {
      const inter = [...c].filter(u => g.core.has(u)).length;
      const sim = inter / (c.size + g.core.size - inter || 1);
      if (sim > bestSim) { bestSim = sim; best = g; }
    }
    if (best && bestSim >= SAME_DECK) {
      DECK_SUM_COLS.forEach(k => { best.row[k] = (best.row[k] || 0) + (r[k] || 0); });
      best.row.ids.push(r.id);
      groupOf.set(r.id, best);
    } else {
      const g = { core: c, row: { ...r, ids: [r.id] }, s3: new Map(), ug: new Map(), rarity: new Map() };
      groups.push(g);
      groupOf.set(r.id, g);
    }
  }
  // 아래 쿼리들은 원래 덱을 DB 안에서 묶은 덱으로 바꿔 합친 뒤 받음 (받는 줄 수가 줄어 빨라짐)
  const map = groupMapSql(new Map([...groupOf].map(([raw, g]) => [raw, g.row.id])));
  const groupById = new Map(groups.map(g => [g.row.id, g]));
  // 묶은 덱마다 시너지별: 켜진 판 수와 인원 수별 판 수 → 보통 시너지(20% 이상 켜짐, 가장 흔한 인원 수, rate = 켜진 비율)
  const traitRows = top.length ? (await env.DB
    .prepare(`SELECT g.grp AS deck, t.trait, t.n, MAX(t.style) AS style, SUM(t.games) AS games FROM t_deck_traits t JOIN ${map.sql} ON g.raw = t.deck
      WHERE t.patch = ? AND t.tier IN (${inList(tiers)}) GROUP BY g.grp, t.trait, t.n`)
    .bind(...map.args, patch, ...tiers).all()).results : [];
  const traitAgg = new Map(); // group → trait → { total, byN: Map(n → { games, style }) }
  traitRows.forEach(r => {
    const g = groupById.get(r.deck);
    const m = traitAgg.get(g) || traitAgg.set(g, new Map()).get(g);
    const t = m.get(r.trait) || m.set(r.trait, { total: 0, byN: new Map() }).get(r.trait);
    t.total += r.games;
    const b = t.byN.get(r.n) || { games: 0, style: 0 };
    b.games += r.games; b.style = Math.max(b.style, r.style || 0);
    t.byN.set(r.n, b);
  });
  groups.forEach(g => {
    const m = traitAgg.get(g);
    if (!m) return;
    // 시너지 기록이 있는 판 수 (한 판에 한 시너지는 한 번만 세므로 가장 큰 total이 그 수)
    const counted = Math.max(...[...m.values()].map(t => t.total));
    if (counted < TRAIT_MIN_GAMES) return;
    const typical = [...m].filter(([, t]) => t.total >= counted * TRAIT_RATE).map(([id, t]) => {
      const [n, b] = [...t.byN].sort((x, y) => y[1].games - x[1].games)[0];
      return { id, n, style: b.style, rate: Math.round(t.total / counted * 100) / 100 };
    }).sort((a, b) => (b.style - a.style) || (b.n - a.n));
    if (typical.length) g.row.traits = JSON.stringify(typical);
  });
  // 묶은 덱마다 챔피언별 판 수·3성 판 수·단계 (덱 판의 절반 이상에서 3성이었던 챔피언은 리롤덱이면 화면에 ★★★로 표시)
  (top.length ? (await env.DB
    .prepare(`SELECT g.grp AS deck, u.unit, MAX(u.rarity) AS rarity, SUM(u.games) AS games, SUM(u.s3) AS s3 FROM t_deck_units u JOIN ${map.sql} ON g.raw = u.deck
      WHERE u.patch = ? AND u.tier IN (${inList(tiers)}) GROUP BY g.grp, u.unit`)
    .bind(...map.args, patch, ...tiers).all()).results : []).forEach(u => {
    const g = groupById.get(u.deck);
    g.s3.set(u.unit, u.s3 || 0);
    g.ug.set(u.unit, u.games || 0);
    g.rarity.set(u.unit, u.rarity || 0);
  });
  // 덱에서 쓴 상징: 상징마다 든 판 수와, 가장 많이 든 챔피언 (DB에서 묶은 덱·상징마다 한 줄만)
  const emblemRows = top.length ? (await env.DB
    .prepare(`SELECT deck, item, unit, n, tot FROM (
        SELECT x.*, (SUM(n) OVER (PARTITION BY deck, item))::bigint AS tot, ROW_NUMBER() OVER (PARTITION BY deck, item ORDER BY n DESC) AS rk
        FROM (SELECT g.grp AS deck, u.unit, u.item, SUM(u.n) AS n FROM t_deck_unit_items u JOIN ${map.sql} ON g.raw = u.deck
          WHERE u.patch = ? AND u.tier IN (${inList(tiers)}) AND u.item LIKE '%Emblem%' GROUP BY g.grp, u.unit, u.item) x) t WHERE rk = 1`)
    .bind(...map.args, patch, ...tiers).all()).results : [];
  emblemRows.forEach(e => {
    const g = groupById.get(e.deck);
    (g.em || (g.em = new Map())).set(e.item, { n: e.tot, by: new Map([[e.unit, e.n]]) });
  });
  const rate = (n, of) => Math.round(n / of * 100) / 100;
  groups.forEach(g => {
    // 자주 나온 챔피언 순 (목록에서 덱 레벨만큼만 보여 줌)
    g.row.units = [...g.ug].sort((a, b) => b[1] - a[1]).slice(0, 12).map(([id, n]) => ({ id, rate: rate(n, g.row.games) }));
    // 핵심 챔피언(덱 판의 절반 이상 등장) 중 5코스트 수 → 화면에서 8렙/9렙 덱을 가르는 데 씀
    g.row.five = [...g.ug].filter(([id, n]) => n >= g.row.games * CORE_RATE && RARITY_COST[g.rarity.get(id)] === 5).length;
    // rate = 그 챔피언이 들어간 판 중 3성 비율
    g.row.stars3 = [...g.s3].map(([id, n]) => [id, n, g.ug.get(id) || 0])
      .filter(([id, n, seen]) => (g.rarity.get(id) || 0) <= STAR3_MAX_RARITY && seen >= g.row.games * STAR3_SEEN && n >= seen * STAR3_RATE).sort((a, b) => b[1] - a[1])
      .map(([id, n, seen]) => ({ id, rate: rate(n, seen) }));
    // 덱 판의 25% 이상에서 쓴 상징 (많이 쓴 순 2개): 상징, 쓴 비율, 가장 많이 든 챔피언과 그 비율
    g.row.emblems = [...(g.em || [])].filter(([, x]) => x.n >= g.row.games * EMBLEM_RATE).sort((a, b) => b[1].n - a[1].n).slice(0, 2)
      .map(([id, x]) => {
        const [unit, n] = [...x.by].sort((a, b) => b[1] - a[1])[0];
        return { id, rate: rate(x.n, g.row.games), holder: unit, holderRate: rate(n, x.n) };
      });
  });
  const min = Math.max(3, matches * 8 * MIN_SHARE);
  const rows = groups.map(g => g.row).filter(r => r.games >= min).sort((a, b) => b.games - a.games);
  const of = {};
  rows.forEach(r => r.ids.forEach(id => { of[id] = r.id; }));
  const out = { rows, of };
  memPut(key, out);
  return out;
}

// 이 패치·티어의 전체 게임 수 (덱 묶기에서 "아주 적게 나온 덱" 기준)
async function patchMatches(env, patch, tiers) {
  const r = await env.DB.prepare(`SELECT SUM(matches) AS n FROM t_patches WHERE patch = ? AND tier IN (${inList(tiers)})`).bind(patch, ...tiers).first();
  return (r && r.n) || 0;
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

/* ---------- 상징 추천 ---------- */

// 상징마다: 그 상징을 실제로 든 덱(덱별 든 판 수·그때 등수 합)과, 그 덱들의 전체 성적
async function emblems(url, env) {
  const tiers = tiersFrom(url);
  const patch = askedPatch(url) || await defaultPatch(env, tiers);
  if (!patch) return json({ patch: null, emblems: [], decks: {} });
  // 덱 순위와 같은 묶음으로 셈 (목록에 없는 아주 적게 나온 덱은 뺌).
  // 아래 쿼리들은 원래 덱을 DB 안에서 묶은 덱으로 바꿔 합친 뒤, 화면에 쓰는 줄만 받음 (예전엔 수만 줄을 받아 서버에서 합쳤음)
  const matches = await patchMatches(env, patch, tiers);
  const groups = await deckGroups(env, patch, tiers, matches);
  const map = groupMapSql(groups.of);
  // 상징 → 덱 → 그 상징을 든 챔피언(holders: 든 판 수·그때 등수 합, 많이 든 순 3명).
  // 상징마다 많이 든 덱 40개까지 (여러 상징을 같이 고르면 겹치는 덱을 찾으므로 넉넉히). uses = 그 상징을 든 판 수 (모든 묶은 덱)
  const rows = (await env.DB
    .prepare(`WITH x AS (
        SELECT u.item, g.grp, u.unit, SUM(u.n)::bigint AS n, SUM(u.place_sum)::bigint AS place_sum
        FROM t_deck_unit_items u JOIN ${map.sql} ON g.raw = u.deck
        WHERE u.patch = ? AND u.tier IN (${inList(tiers)}) AND u.item LIKE '%Emblem%' GROUP BY u.item, g.grp, u.unit),
      d AS (
        SELECT item, grp, SUM(n)::bigint AS dn, SUM(place_sum)::bigint AS dps,
          ROW_NUMBER() OVER (PARTITION BY item ORDER BY SUM(n) DESC) AS dr, (SUM(SUM(n)) OVER (PARTITION BY item))::bigint AS uses
        FROM x GROUP BY item, grp),
      h AS (SELECT *, ROW_NUMBER() OVER (PARTITION BY item, grp ORDER BY n DESC) AS hr FROM x)
      SELECT h.item, h.grp AS deck, h.unit, h.n, h.place_sum, d.dn, d.dps, d.dr, d.uses
      FROM h JOIN d ON d.item = h.item AND d.grp = h.grp WHERE d.dr <= 40 AND h.hr <= 3`)
    .bind(...map.args, patch, ...tiers).all()).results;
  const byItem = new Map();
  for (const r of rows) {
    const e = byItem.get(r.item) || { id: r.item, uses: r.uses, decks: [], byDeck: new Map() };
    let d = e.byDeck.get(r.deck);
    if (!d) { d = { deck: r.deck, n: r.dn, place_sum: r.dps, holders: [] }; e.byDeck.set(r.deck, d); e.decks.push(d); }
    d.holders.push({ unit: r.unit, n: r.n, place_sum: r.place_sum });
    byItem.set(r.item, e);
  }
  for (const e of byItem.values()) {
    delete e.byDeck;
    e.decks.forEach(d => { d.holders.sort((a, b) => b.n - a.n); });
    e.decks.sort((a, b) => b.n - a.n);
  }
  const list = [...byItem.values()].sort((a, b) => b.uses - a.uses);
  // 상징을 2개 이상 고를 때 쓸, 한 보드에 함께 든 상징 조합별 기록 (묶은 덱 기준으로 합침)
  const combos = (await env.DB
    .prepare(`SELECT g.grp AS deck, s.combo, SUM(s.n)::bigint AS n, SUM(s.place_sum)::bigint AS place_sum
      FROM t_deck_emblem_sets s JOIN ${map.sql} ON g.raw = s.deck
      WHERE s.patch = ? AND s.tier IN (${inList(tiers)}) GROUP BY g.grp, s.combo`)
    .bind(...map.args, patch, ...tiers).all()).results;
  // 1판짜리 줄이 대부분이라 원래 덱마다 2판 이상인 것만 모아서 합침 (다 읽으면 수만 줄이 되어 서버 처리 한도를 넘김)
  const comboHolderList = (await env.DB
    .prepare(`SELECT g.grp AS deck, r.combo, r.item, r.unit, SUM(r.n)::bigint AS n, SUM(r.place_sum)::bigint AS place_sum
      FROM (SELECT deck, combo, item, unit, SUM(n) AS n, SUM(place_sum) AS place_sum FROM t_deck_emblem_set_units
        WHERE patch = ? AND tier IN (${inList(tiers)}) GROUP BY deck, combo, item, unit HAVING SUM(n) >= 2) r
      JOIN ${map.sql} ON g.raw = r.deck GROUP BY g.grp, r.combo, r.item, r.unit`)
    .bind(patch, ...tiers, ...map.args).all()).results;
  const used = new Set([...list.flatMap(e => e.decks.map(d => d.deck)), ...combos.map(c => c.deck)]);
  const decks = {};
  groups.rows.forEach(r => { if (used.has(r.id)) decks[r.id] = r; });
  // 상징을 가장 많이 든 챔피언이 그 덱에서 많이 든 아이템 ID (상징 제외, 많이 든 순 3개):
  // 화면에서 "상징 포함 3템"을 바로 보여 주는 데 씀. 키 = 묶은 덱 + '|' + 챔피언. 필요한 짝만 보냄
  const want = new Set([...list.flatMap(e => e.decks.filter(d => d.holders[0]).map(d => d.deck + '|' + d.holders[0].unit)),
    ...comboHolderList.map(h => h.deck + '|' + h.unit)]);
  const holderUnits = [...new Set([...want].map(k => k.split('|').pop()))];
  const rawDecks = groups.rows.filter(r => used.has(r.id)).flatMap(r => r.ids || [r.id]);
  const holderItems = {};
  if (holderUnits.length && rawDecks.length) {
    // 필요한 묶은 덱 + 챔피언 짝(want)마다 많이 든 아이템 3개만 DB에서 골라 받음
    // 키가 "묶은 덱|챔피언"이고 덱 이름에도 |가 있어서 마지막 | 로 나눔
    const wantPairs = [...want].flatMap(k => { const i = k.lastIndexOf('|'); return [k.slice(0, i), k.slice(i + 1)]; });
    const wantSql = `(VALUES ${[...want].map(() => '(?, ?)').join(', ')}) AS w(grp, unit)`;
    (await env.DB
      .prepare(`SELECT deck, unit, item FROM (
          SELECT g.grp AS deck, u.unit, u.item, ROW_NUMBER() OVER (PARTITION BY g.grp, u.unit ORDER BY SUM(u.n) DESC) AS rk
          FROM t_deck_unit_items u JOIN ${map.sql} ON g.raw = u.deck JOIN ${wantSql} ON w.grp = g.grp AND w.unit = u.unit
          WHERE u.patch = ? AND u.tier IN (${inList(tiers)}) AND u.deck IN (${inList(rawDecks)}) AND u.unit IN (${inList(holderUnits)}) AND u.item NOT LIKE '%Emblem%'
          GROUP BY g.grp, u.unit, u.item) t WHERE rk <= 3 ORDER BY deck, unit, rk`)
      .bind(...map.args, ...wantPairs, patch, ...tiers, ...rawDecks, ...holderUnits).all()).results.forEach(r => {
        const k = r.deck + '|' + r.unit;
        if (want.has(k)) (holderItems[k] = holderItems[k] || []).push(r.item);
      });
  }
  return json({ patch, matches, emblems: list, decks, combos, comboHolders: comboHolderList, holderItems }, 200, 120);
}

/* ---------- 유물 추천 ---------- */

// 챔피언마다: 아이템 기록을 모은 뒤 나온 판 수·그때 등수 합(아이템 '' 줄)과, 든 유물별 판 수·등수 합.
// 화면에서 "챔피언 → 어울리는 유물", "유물 → 어울리는 챔피언" 양쪽으로 뒤집어 봄
async function artifacts(url, env) {
  const tiers = tiersFrom(url);
  const patch = askedPatch(url) || await defaultPatch(env, tiers);
  if (!patch) return json({ patch: null, units: {} });
  // kind=radiant 이면 찬란한 아이템(찬란한 물약은 뺌), kind=normal 이면 일반 완성 아이템(재료·상징·유물·찬템·물약·전략가 아이템 빼고), 아니면 유물
  const kind = url.searchParams.get('kind');
  const match = kind === 'radiant'
    ? `(item LIKE '%Radiant%' AND item NOT LIKE '%Potion%')`
    : kind === 'normal'
      ? `(item NOT LIKE '%Artifact%' AND item NOT LIKE '%Ornn%' AND item NOT LIKE '%Radiant%' AND item NOT LIKE '%Emblem%' AND item NOT LIKE '%Component%' AND item NOT LIKE '%Potion%' AND item NOT LIKE '%Tutorial%' AND item NOT LIKE '%Tactician%')`
      : `((item LIKE '%Artifact%' OR item LIKE '%Ornn%') AND item NOT LIKE '%Radiant%')`;
  const rows = (await env.DB
    .prepare(`SELECT unit, item, SUM(n) AS n, SUM(place_sum) AS place_sum FROM t_unit_items
      WHERE patch = ? AND tier IN (${inList(tiers)}) AND (item = '' OR ${match}) GROUP BY unit, item`)
    .bind(patch, ...tiers).all()).results;
  const units = {};
  for (const r of rows) {
    const u = units[r.unit] || (units[r.unit] = { games: 0, place_sum: 0, items: [] });
    if (r.item === '') { u.games = r.n; u.place_sum = r.place_sum; }
    else u.items.push({ id: r.item, n: r.n, place_sum: r.place_sum });
  }
  // 아이템 기록이 없는 챔피언(판 수 0)은 뺌
  for (const id of Object.keys(units)) if (!units[id].games) delete units[id];
  return json({ patch, matches: await patchMatches(env, patch, tiers), units }, 200, 120);
}

// 유물·찬란한 아이템(찬란한 물약 제외): 같이 든 아이템을 모으는 대상
const isSpecialItem = id => /Artifact|Ornn|Radiant/i.test(id) && !/Potion/i.test(id);
// 일반 완성 아이템 (재료·상징·유물·찬템·물약·전략가 아이템 빼고): 아이템 추천의 일반 아이템 탭, 3신기 기록
const isNormalItem = id => !/Artifact|Ornn|Radiant|Emblem|Component|Potion|Tutorial|Tactician/i.test(id);

// 챔피언 하나로 찾을 때: 형태가 여러 개인 챔피언(럭스)이면 기본 형태로 찾았을 때 형태별 기록도 모두 합침
const unitAndForms = unit => [unit, ...Object.values(UNIT_FORMS[unit] || {})];

// 유물·찬템을 든 챔피언이 같이 든 아이템: ?unit=챔피언 (그 챔피언의 모든 유물·찬템) 또는 ?item=아이템 (그 아이템을 든 모든 챔피언)
// 줄마다 { unit, item, other, n, place_sum }. 2판 미만 조합은 보내지 않음
async function itemPairs(url, env) {
  const tiers = tiersFrom(url);
  const unit = url.searchParams.get('unit'), item = url.searchParams.get('item');
  if (!unit && !item) throw httpError(400, 'bad_query');
  const patch = askedPatch(url) || await defaultPatch(env, tiers);
  if (!patch) return json({ patch: null, pairs: [] });
  const ids = unit ? unitAndForms(unit) : [item];
  const pairs = (await env.DB
    .prepare(`SELECT ${unit ? 'CAST(? AS TEXT) AS unit' : 'unit'}, item, other, SUM(n) AS n, SUM(place_sum) AS place_sum FROM t_unit_item_pairs
      WHERE patch = ? AND tier IN (${inList(tiers)}) AND ${unit ? 'unit' : 'item'} IN (${inList(ids)}) GROUP BY ${unit ? '' : 'unit, '}item, other HAVING SUM(n) >= 2`)
    .bind(...(unit ? [unit] : []), patch, ...tiers, ...ids).all()).results;
  return json({ patch, pairs }, 200, 120);
}

// 챔피언 코스트·특성: 지금 패치 게임 기록으로 셈. 새 세트가 나오고 챔피언 자료(Community Dragon)가 아직 없을 때 씀
// costs: { 챔피언 id: 코스트 } (rarity로), traits: { 챔피언 id: [시너지 id] } (30판 넘게 나온 챔피언만, unitTraitsFrom)
const UNIT_TRAIT_MIN = 30;
// 게임 기록으로는 잘못 나오는 19세트 챔피언 특성 (2026-12-10, 19.1c 공개 통계 사이트 목록과 맞춰 봄).
// 모데카이저·라칸: 그 시너지가 빠진 판이 있어서 못 찾음. 잔나·비에고: 늘 같이 쓰는 덱의 시너지가 붙음.
// 세라핀: 별 수에 따라 인디(1성) → 떠오르는 별(2성) → 슈퍼스타(3성)로 바뀌어서 "모든 판에 있는 시너지"가 없음.
// Community Dragon에 19세트 챔피언 자료가 나오면 지우기
const UNIT_TRAIT_FIX = {
  DA_Mordekaiser19: ['DA_Pentakill19', 'DA_Arcanist19'],
  DA_Rakan19: ['DA_Choreographer19', 'DA_Virtuosos19', 'DA_Rakan19_UniqueTrait'],
  DA_Janna19: ['DA_Heavenscale19', 'DA_Janna19_UniqueTrait'],
  DA_Viego19: ['DA_Pentakill19', 'DA_Choreographer19'],
  DA_Seraphine19_Indie: ['DA_Seraphine19_IndieTrait', 'DA_Seraphine19_RisingStarTrait', 'DA_Seraphine19_SuperstarTrait'],
};
async function unitCosts(env) {
  const patch = await defaultPatch(env, TIERS);
  if (!patch) return json({ patch: null, costs: {}, traits: {} });
  const [costRows, sums, pairs] = await Promise.all([
    env.DB.prepare('SELECT unit, MAX(rarity) AS rarity FROM t_deck_units WHERE patch = ? GROUP BY unit').bind(patch).all(),
    // 후보: 그 챔피언이 나온 모든 판에 있던 시너지 (특성이면 늘 1명 이상이라 반드시 들어감)와 '' 줄(나온 판 수)
    env.DB.prepare(`SELECT t.unit, t.trait, t.n, t.y FROM t_unit_trait_sums t JOIN t_unit_trait_sums g ON g.patch = t.patch AND g.unit = t.unit AND g.trait = ''
      WHERE t.patch = ? AND t.n = g.n`).bind(patch).all(),
    env.DB.prepare('SELECT a, b, n FROM t_unit_pairs WHERE patch = ?').bind(patch).all(),
  ]);
  const costs = Object.fromEntries(costRows.results.map(r => [r.unit, RARITY_COST[r.rarity] || 1]));
  const traits = unitTraitsFrom(sums.results, pairs.results);
  for (const [unit, list] of Object.entries(UNIT_TRAIT_FIX)) if (costs[unit]) traits[unit] = list;
  return json({ patch, costs, traits });
}

// 후보 시너지 중 진짜 특성 고르기. "늘 같이 있던 시너지"만으로는 늘 같이 쓰는 챔피언의 시너지까지 붙음 (예: 아리 + 경호대 챔피언)
// 그래서 시너지마다: 보드의 그 시너지 인원(상징 뺌) = 그 보드에 있는 특성 챔피언 수 를 모든 판에서 합친 식
//   (챔피언 X가 나온 판의 인원 합) = Σ_Y (X·Y가 같이 나온 판 수) × (Y가 그 특성이면 1, 아니면 0)
// 을 후보 챔피언끼리 풀어서 0.5 넘는 챔피언만 그 특성으로 봄. 상징 없이 인원을 늘리는 증강이 있어 딱 0·1로 나오지는 않음
function unitTraitsFrom(sums, pairs) {
  const total = {}, cand = {};
  for (const r of sums) if (r.trait === '') total[r.unit] = Number(r.n);
  for (const r of sums) if (r.trait !== '') (cand[r.trait] = cand[r.trait] || []).push({ unit: r.unit, y: Number(r.y) });
  const pair = new Map(pairs.map(p => [p.a + '\n' + p.b, Number(p.n)]));
  const together = (x, y) => x === y ? total[x] : pair.get(x < y ? x + '\n' + y : y + '\n' + x) || 0;
  const out = {};
  for (const [trait, list] of Object.entries(cand)) {
    const m = solveLinear(list.map(r => list.map(s => together(r.unit, s.unit))), list.map(r => r.y));
    list.forEach((r, i) => { if (m[i] > 0.5 && total[r.unit] > UNIT_TRAIT_MIN) (out[r.unit] = out[r.unit] || []).push(trait); });
  }
  return out;
}
// A·x = b 풀기 (가우스 소거). 늘 같이 나와서 구분이 안 되는 챔피언은 1(특성)로 둠
function solveLinear(A, b) {
  const n = b.length, M = A.map((row, i) => [...row, b[i]]), x = Array(n).fill(1), pivots = [];
  const tiny = 1e-9 * Math.max(1, ...A.flat().map(Math.abs));
  for (let c = 0, r = 0; c < n && r < n; c++) {
    let best = r;
    for (let i = r + 1; i < n; i++) if (Math.abs(M[i][c]) > Math.abs(M[best][c])) best = i;
    if (Math.abs(M[best][c]) < tiny) continue;
    [M[r], M[best]] = [M[best], M[r]];
    for (let i = 0; i < n; i++) if (i !== r) {
      const f = M[i][c] / M[r][c];
      if (f) for (let j = c; j <= n; j++) M[i][j] -= f * M[r][j];
    }
    pivots.push([r, c]);
    r++;
  }
  // 구분이 안 되는 칸(pivot 없음)은 1로 두고 나머지를 풂
  const free = new Set([...Array(n).keys()].filter(c => !pivots.some(p => p[1] === c)));
  for (const [r, c] of pivots) {
    let v = M[r][n];
    for (const f of free) v -= M[r][f] * 1;
    x[c] = v / M[r][c];
  }
  return x;
}

// 3신기(일반 완성 아이템 3개 조합): ?unit=챔피언 (그 챔피언의 3신기) 또는 ?item=아이템 (그 아이템이 들어간 모든 챔피언의 3신기)
// 줄마다 { unit, build: [아이템 3개], n, place_sum }. 3판 미만 조합은 보내지 않음
async function itemBuilds(url, env) {
  const tiers = tiersFrom(url);
  const unit = url.searchParams.get('unit'), item = url.searchParams.get('item');
  if (!unit && !item) throw httpError(400, 'bad_query');
  const patch = askedPatch(url) || await defaultPatch(env, tiers);
  if (!patch) return json({ patch: null, builds: [] });
  // build 는 'a|b|c' (이름 순) → 아이템 하나로 찾을 때는 앞뒤에 | 를 붙여 통째로 맞춤
  const ids = unit ? unitAndForms(unit) : [];
  const rows = (await env.DB
    .prepare(`SELECT ${unit ? 'CAST(? AS TEXT) AS unit' : 'unit'}, build, SUM(n) AS n, SUM(place_sum) AS place_sum FROM t_unit_builds
      WHERE patch = ? AND tier IN (${inList(tiers)}) AND ${unit ? `unit IN (${inList(ids)})` : "('|' || build || '|') LIKE ?"} GROUP BY ${unit ? '' : 'unit, '}build HAVING SUM(n) >= 3`)
    .bind(...(unit ? [unit] : []), patch, ...tiers, ...(unit ? ids : ['%|' + item + '|%'])).all()).results;
  return json({ patch, builds: rows.map(r => ({ unit: r.unit, build: r.build.split('|'), n: r.n, place_sum: r.place_sum })) }, 200, 120);
}

async function status(env) {
  // 속도 확인용: DB 연결+첫 쿼리 시간, 그다음 아주 가벼운 쿼리 한 번 시간 (ms)
  const t0 = Date.now();
  await env.DB.prepare('SELECT 1').first();
  const t1 = Date.now();
  await env.DB.prepare('SELECT 1').first();
  const t2 = Date.now();
  const players = await env.DB.prepare('SELECT COUNT(*) AS n FROM players').first();
  // ?probe=1: 무거운 쿼리마다 걸린 시간 (ms) — 속도 점검용
  let probe;
  if (env.PROBE) {
    const tiers = TIERS, patch = await getMeta(env, 'tft_patch') && (await env.DB.prepare('SELECT patch FROM t_patches ORDER BY updated DESC LIMIT 1').first()).patch;
    const time = async (name, sql, args) => { const t = Date.now(); const r = (await env.DB.prepare(sql).bind(...args).all()).results.length; probe[name] = (Date.now() - t) + 'ms/' + r; };
    probe = { patch };
    await time('select1', 'SELECT 1', []);
    await time('selectParam', 'SELECT CAST(? AS INTEGER) AS x', [1]);
    await time('selectParam2', 'SELECT CAST(? AS INTEGER) AS x', [2]);
    await time('patches', `SELECT patch, SUM(matches) AS matches FROM t_patches WHERE tier IN (${inList(tiers)}) GROUP BY patch`, tiers);
    await time('decks', `SELECT id, SUM(games) AS games FROM t_decks WHERE patch = ? AND tier IN (${inList(tiers)}) GROUP BY id HAVING SUM(games) >= 3`, [patch, ...tiers]);
    await time('emblemItems', `SELECT item, deck, unit, SUM(n) AS n FROM t_deck_unit_items WHERE patch = ? AND tier IN (${inList(tiers)}) AND item LIKE '%Emblem%' GROUP BY item, deck, unit`, [patch, ...tiers]);
    await time('deckUnitItems', `SELECT COUNT(*) FROM t_deck_unit_items WHERE patch = ?`, [patch]);
    await time('deckExamples', `SELECT deck FROM deck_examples WHERE patch = ? LIMIT 50`, [patch]);
  }
  return json({
    probe,
    ok: true,
    db: 'postgres',
    dbMs: { connect: t1 - t0, roundTrip: t2 - t1 },
    hasKey: !!env.RIOT_API_KEY,
    players: players ? players.n : 0,
    lastRun: await getMeta(env, 'last_run'),
    lastError: await getMeta(env, 'last_error'),
    ladder: await getMeta(env, 'ladder_count'),
    patch: await getMeta(env, 'tft_patch'),
    matchFields: await getMeta(env, 'match_fields'),
    // DB 용량 (Supabase 무료 한도 500MB): 전체와 큰 표 순서 (MB)
    dbSize: await dbSize(env).catch(e => ({ error: e.message })),
  });
}

// ?explain=1: 화면이 쓰는 무거운 쿼리마다 실행 계획(EXPLAIN ANALYZE)과 지금 있는 색인 — 색인을 고를 때 보는 점검용 (읽기만 함)
async function explainProbe(env) {
  const tiers = SNAP_TIERS.split(',');
  const patch = (await env.DB.prepare('SELECT patch FROM t_patches ORDER BY updated DESC LIMIT 1').first()).patch;
  const decks = (await env.DB.prepare(`SELECT id FROM t_decks WHERE patch = ? AND tier IN (${inList(tiers)}) GROUP BY id ORDER BY SUM(games) DESC LIMIT 150`).bind(patch, ...tiers).all()).results.map(r => r.id);
  const one = decks.slice(0, 3);
  const units = (await env.DB.prepare('SELECT unit FROM t_deck_units WHERE patch = ? GROUP BY unit ORDER BY SUM(games) DESC LIMIT 3').bind(patch).all()).results.map(r => r.unit);
  const T = inList(tiers), P = [patch, ...tiers];
  const qs = {
    decks: [`SELECT id, SUM(games) AS games FROM t_decks WHERE patch = ? AND tier IN (${T}) GROUP BY id HAVING SUM(games) >= 3 ORDER BY games DESC LIMIT 500`, P],
    deckUnitsTop: [`SELECT deck, unit, SUM(games) FROM t_deck_units WHERE patch = ? AND tier IN (${T}) AND deck IN (${inList(decks)}) GROUP BY deck, unit`, [...P, ...decks]],
    deckTraitsTop: [`SELECT deck, trait, n, SUM(games) FROM t_deck_traits WHERE patch = ? AND tier IN (${T}) AND deck IN (${inList(decks)}) GROUP BY deck, trait, n`, [...P, ...decks]],
    emblemTop: [`SELECT deck, unit, item, SUM(n) FROM t_deck_unit_items WHERE patch = ? AND tier IN (${T}) AND item LIKE '%Emblem%' AND deck IN (${inList(decks)}) GROUP BY deck, unit, item`, [...P, ...decks]],
    emblemItems: [`SELECT item, deck, unit, SUM(n), SUM(place_sum) FROM t_deck_unit_items WHERE patch = ? AND tier IN (${T}) AND item LIKE '%Emblem%' GROUP BY item, deck, unit`, P],
    emblemSets: [`SELECT deck, combo, SUM(n) FROM t_deck_emblem_sets WHERE patch = ? AND tier IN (${T}) GROUP BY deck, combo`, P],
    emblemSetUnits: [`SELECT deck, combo, item, unit, SUM(n) FROM t_deck_emblem_set_units WHERE patch = ? AND tier IN (${T}) GROUP BY deck, combo, item, unit HAVING SUM(n) >= 2`, P],
    deckItems: [`SELECT unit, item, SUM(n) FROM t_deck_unit_items WHERE patch = ? AND deck IN (${inList(one)}) AND tier IN (${T}) AND item NOT LIKE '%Emblem%' GROUP BY unit, item ORDER BY 3 DESC`, [patch, ...one, ...tiers]],
    deckUnits: [`SELECT unit, SUM(games) FROM t_deck_units WHERE patch = ? AND deck IN (${inList(one)}) AND tier IN (${T}) GROUP BY unit`, [patch, ...one, ...tiers]],
    unitItems: [`SELECT unit, item, SUM(n) FROM t_unit_items WHERE patch = ? AND tier IN (${T}) AND unit IN (${inList(units)}) AND item NOT LIKE '%Emblem%' GROUP BY unit, item`, [...P, ...units]],
    examples: [`SELECT placement, level, board FROM deck_examples WHERE patch = ? AND deck IN (${inList(one)}) ORDER BY placement ASC, created DESC LIMIT 6`, [patch, ...one]],
    artifacts: [`SELECT unit, item, SUM(n) FROM t_unit_items WHERE patch = ? AND tier IN (${T}) AND (item = '' OR item LIKE '%Artifact%') GROUP BY unit, item`, P],
  };
  const plans = {};
  for (const [name, [sql, args]] of Object.entries(qs)) {
    const rows = (await env.DB.prepare('EXPLAIN (ANALYZE, BUFFERS) ' + sql).bind(...args).all()).results;
    plans[name] = rows.map(r => r['QUERY PLAN']).filter(l => !/^\s*(Planning|Buffers: shared hit=\d+$)/.test(l)).slice(0, 14);
  }
  const indexes = (await env.DB.prepare(`SELECT tablename, indexname, indexdef FROM pg_indexes WHERE schemaname = 'public' ORDER BY tablename`).all()).results;
  return json({ patch, plans, indexes: indexes.map(i => i.indexdef) });
}

async function dbSize(env) {
  const mb = b => Math.round(Number(b) / 1048576 * 10) / 10;
  const total = await env.DB.prepare('SELECT pg_database_size(current_database()) AS b').first();
  const tables = (await env.DB.prepare(`SELECT relname AS t, pg_total_relation_size(relid) AS b, n_live_tup AS rows
    FROM pg_stat_user_tables ORDER BY pg_total_relation_size(relid) DESC LIMIT 12`).all()).results;
  return { totalMB: mb(total.b), tables: tables.map(r => ({ t: r.t, mb: mb(r.b), rows: Number(r.rows) })) };
}

/* ---------- 덱 상세 ---------- */

async function deck(url, env) {
  const patch = url.searchParams.get('patch');
  const id = url.searchParams.get('id');
  if (!patch || !id) throw httpError(400, 'bad_query');
  const tiers = tiersFrom(url);
  // 덱 순위에서 하나로 묶은 덱이면 묶인 덱들을 모두 합쳐서 보여 줌
  const group = (await deckGroups(env, patch, tiers, await patchMatches(env, patch, tiers))).rows.find(r => r.id === id);
  const deckIds = group ? group.ids : [id];
  const row = await env.DB
    .prepare(`SELECT SUM(games) AS games, SUM(place_sum) AS place_sum, SUM(top4) AS top4, SUM(wins) AS wins, MAX(sample) AS sample, MAX(traits) AS traits, SUM(level_sum) AS level_sum,
      SUM(p1) AS p1, SUM(p2) AS p2, SUM(p3) AS p3, SUM(p4) AS p4, SUM(p5) AS p5, SUM(p6) AS p6, SUM(p7) AS p7, SUM(p8) AS p8, ${OPS_SUM}
      FROM t_decks WHERE patch = ? AND id IN (${inList(deckIds)}) AND tier IN (${inList(tiers)})`)
    .bind(patch, ...deckIds, ...tiers).first();
  if (!row || !row.games) throw httpError(404, 'not_found');
  // 이름·시너지는 묶음 대표 덱 것으로
  if (group) { row.sample = group.sample; row.traits = group.traits; }
  const examples = (await env.DB
    .prepare(`SELECT placement, level, board FROM deck_examples WHERE patch = ? AND deck IN (${inList(deckIds)}) ORDER BY placement ASC, created DESC LIMIT 6`)
    .bind(patch, ...deckIds).all()).results.map(e => ({ placement: e.placement, level: e.level, ...JSON.parse(e.board) }));
  // 이 덱에 들어간 챔피언 (5% 이상 들어간 것만)과 챔피언마다 이 덱에서 많이 든 아이템 5개 (그때 등수 합 포함).
  // 상징은 추천 아이템에서 뺌: 덱마다 온갖 상징 조합이 섞여 나와서 헷갈림 (상징은 덱 목록·상징 추천에서 따로 보여 줌)
  const units = (await env.DB
    .prepare(`SELECT unit AS id, MAX(rarity) AS rarity, SUM(games) AS games, SUM(place_sum) AS place_sum, SUM(top4) AS top4, SUM(s2) AS s2, SUM(s3) AS s3
      FROM t_deck_units WHERE patch = ? AND deck IN (${inList(deckIds)}) AND tier IN (${inList(tiers)}) GROUP BY unit HAVING SUM(games) * 20 >= ? ORDER BY games DESC LIMIT 20`)
    .bind(patch, ...deckIds, ...tiers, row.games).all()).results;
  if (units.length) {
    const items = (await env.DB
      // 챔피언마다 많이 든 5개만 DB에서 골라 받음
      .prepare(`SELECT unit, item, n, place_sum FROM (SELECT unit, item, SUM(n) AS n, SUM(place_sum) AS place_sum, ROW_NUMBER() OVER (PARTITION BY unit ORDER BY SUM(n) DESC) AS rk
        FROM t_deck_unit_items WHERE patch = ? AND deck IN (${inList(deckIds)}) AND tier IN (${inList(tiers)}) AND unit IN (${inList(units.map(u => u.id))}) AND item NOT LIKE '%Emblem%' GROUP BY unit, item) t
        WHERE rk <= 5 ORDER BY n DESC`)
      .bind(patch, ...deckIds, ...tiers, ...units.map(u => u.id)).all()).results;
    units.forEach(u => { u.items = items.filter(i => i.unit === u.id).slice(0, 5).map(i => ({ id: i.item, n: i.n, place_sum: i.place_sum })); });
  }
  // 덱 판수가 적을 때 쓸, 덱과 상관없는 챔피언별 많이 든 아이템 5개 (이 덱에 나온 챔피언만)
  const ids = [...new Set([...units.map(u => u.id), ...examples.flatMap(e => e.units.map(u => u.id))])];
  const unitItems = {};
  if (ids.length) {
    const rows = (await env.DB
      // 챔피언마다 많이 든 5개와 판 수 줄('')만 DB에서 골라 받음
      .prepare(`SELECT unit, item, n, place_sum FROM (SELECT unit, item, SUM(n) AS n, SUM(place_sum) AS place_sum, ROW_NUMBER() OVER (PARTITION BY unit, item = '' ORDER BY SUM(n) DESC) AS rk
        FROM t_unit_items WHERE patch = ? AND tier IN (${inList(tiers)}) AND unit IN (${inList(ids)}) AND item NOT LIKE '%Emblem%' GROUP BY unit, item) t
        WHERE rk <= 5 ORDER BY n DESC`)
      .bind(patch, ...tiers, ...ids).all()).results;
    // 아이템 이름 '' 줄 = 아이템 기록을 모은 뒤 그 챔피언이 나온 판 수 (사용률의 분모)
    for (const r of rows) {
      const u = unitItems[r.unit] || (unitItems[r.unit] = { games: 0, items: [] });
      if (r.item === '') u.games = r.n;
      else if (u.items.length < 5) u.items.push({ id: r.item, n: r.n, place_sum: r.place_sum });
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

/* ---------- 첫 화면용 미리 만든 순위 (KV) ---------- */

// 사이트가 처음 여는 주소(지금 패치, 다이아몬드 이상)와 똑같은 주소를 열쇠로 저장
const SNAP_TIERS = TIERS.slice(0, TIERS.indexOf('DIAMOND') + 1).join(',');
// 순위 모양이 바뀌면 이 앞머리를 바꿈 → 예전 모양으로 저장된 순위를 쓰지 않음 (덱 묶기부터 v2)
const SNAP_KEY = 'v2:';
const SNAP_PATHS = ['decks'].map(type => `/api/stats?type=${type}&tiers=${SNAP_TIERS}`);

async function saveSnapshots(env) {
  for (const path of SNAP_PATHS) {
    const res = await stats(new URL('https://x' + path), env);
    if (res.status === 200) await env.SNAP.put(SNAP_KEY + path, await res.text());
  }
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
  // 10분마다 첫 화면 순위를 미리 만들어 KV에 저장 (KV 무료 쓰기 한도: 하루 1000번 → 하루 432번).
  // 수집이 실패해도 만듦: 안 그러면 새 패치가 되어도 첫 화면만 지난 패치 순위에 머묾
  if (env.SNAP && Math.floor(now / 60e3) % 10 === 0) {
    try { await saveSnapshots(env); } catch (e) { /* 다음 10분에 다시 */ }
  }
  await setMeta(env, 'last_run', now).run();
}

const setOf = patch => parseInt(patch, 10) || 0;
const SEEN_KEEP_DAYS = 30;

// 오래된 기록 정리 (6시간마다 한 번). 정리를 했으면 true
// - 이미 본 게임 목록: 30일 지난 것 (중복 확인에는 최근 게임만 필요)
// - 지금 세트보다 이전 세트의 통계와 덱 보드 예시 (세트가 바뀌면 챔피언·특성이 달라져서 필요 없음)
// 패치별로 쌓는 통계 표 (패치를 지울 때 함께 지움)
const PATCH_TABLES = ['t_patches', 't_decks', 't_deck_units', 't_deck_unit_items', 't_unit_items', 't_unit_item_pairs', 't_unit_builds', 't_deck_emblem_sets', 't_deck_emblem_set_units', 't_deck_traits', 'deck_examples', 't_unit_trait_sums', 't_unit_pairs'];
const PATCH_KEEP_AFTER_NEXT = 1 * 86400e3;
// 1판짜리 줄 정리: 하루에 한 번(정리가 6시간마다라 23시간으로), 시작한 지 하루 지난 패치만. [표, 티어를 뺀 묶는 칸]
const PRUNE_EVERY = 23 * 3600e3, PRUNE_AFTER = 1 * 86400e3;
const PRUNE_TABLES = [['t_deck_unit_items', 'deck, unit, item'], ['t_unit_builds', 'unit, build'], ['t_deck_emblem_set_units', 'deck, combo, item, unit'],
  ['t_unit_item_pairs', 'unit, item, other'], ['t_deck_emblem_sets', 'deck, combo']];
// 빈자리 정리(VACUUM FULL): 일주일에 한 번. 줄을 지워도 DB 크기는 그대로라 5일 만에 100MB 넘게 불어났음
// (2026-11-23 정리로 569MB → 213MB). 가장 큰 표가 20초쯤 걸리고, 그동안 수집은 잠깐 기다림
const VACUUM_EVERY = 7 * 86400e3;
const VACUUM_TABLES = [...PATCH_TABLES, 'seen', 'players'];

// 패치 시작 시각: 일정표(PATCHES)에 있으면 그 날짜, 없으면(18.6처럼 자동으로 붙은 번호) 처음 본 시각을 meta에 적어 두고 씀
async function patchStart(env, patch, now) {
  const known = PATCHES.find(p => p.patch === patch);
  if (known) return known.from;
  const saved = Number(await getMeta(env, 'patch_start:' + patch));
  if (saved) return saved;
  await setMeta(env, 'patch_start:' + patch, now).run();
  return now;
}

// 지울 패치: 바로 다음 패치가 시작된 지 하루가 지난 패치들 (가장 최신 패치는 항상 남김)
async function expiredPatches(env, now) {
  const list = (await env.DB.prepare('SELECT DISTINCT patch FROM t_patches UNION SELECT DISTINCT patch FROM deck_examples').all()).results
    .map(r => r.patch).filter(p => /^\d+\./.test(p))
    .map(patch => ({ patch })).sort(cmpPatch).reverse().map(p => p.patch); // 오래된 → 최신
  const out = [];
  for (let i = 0; i < list.length - 1; i++) {
    if (now - await patchStart(env, list[i + 1], now) >= PATCH_KEEP_AFTER_NEXT) out.push(list[i]);
  }
  return out;
}

async function cleanup(env, now) {
  const at = Number(await getMeta(env, 'cleanup_at')) || 0;
  if (now - at < 6 * 3600e3) return false;
  const set = Number(await getMeta(env, 'tft_set')) || 0;
  const stmts = [env.DB.prepare('DELETE FROM seen WHERE created < ?').bind(now - SEEN_KEEP_DAYS * 86400e3)];
  // 전적검색용 게임 기록은 14일 보관
  stmts.push(env.DB.prepare('DELETE FROM match_cache WHERE created < ?').bind(now - 14 * 86400e3));
  // 로비 평균 티어용 랭크는 3일 지나면 지움 (12시간 지나면 어차피 다시 물음)
  stmts.push(env.DB.prepare('DELETE FROM player_ranks WHERE at < ?').bind(now - 3 * 86400e3));
  stmts.push(env.DB.prepare('DELETE FROM lp_snaps WHERE at < ?').bind(now - LP_KEEP));
  if (set) {
    // 패치 이름이 "18.5c"처럼 세트 번호로 시작하므로, 세트 번호가 지금보다 작은 패치를 골라 지움
    const patches = (await env.DB.prepare('SELECT DISTINCT patch FROM t_patches UNION SELECT DISTINCT patch FROM deck_examples').all()).results
      .map(r => r.patch).filter(p => /^\d+\./.test(p) && setOf(p) < set);
    if (patches.length) {
      for (const t of PATCH_TABLES) {
        stmts.push(env.DB.prepare(`DELETE FROM ${t} WHERE patch IN (${inList(patches)})`).bind(...patches));
      }
    }
  }
  // 지난 패치 정리: 새 패치(핫픽스 포함)가 나오고 하루가 지나면 그 바로 앞 패치 기록을 지움.
  // 예) 18.5b가 나오고 하루 뒤 18.5 삭제, 18.6이 나오고 하루 뒤 18.5c 삭제. 화면은 지금 패치만 보여 줘서 용량만 아낌
  const old = await expiredPatches(env, now);
  if (old.length) for (const t of PATCH_TABLES) stmts.push(env.DB.prepare(`DELETE FROM ${t} WHERE patch IN (${inList(old)})`).bind(...old));
  // 하루에 한 번: 시작한 지 하루 지난 패치에서, 모든 티어를 합쳐 딱 1판만 나온 줄을 지움 (DB가 커지고 느려져서, 2026-11-18).
  // 화면은 적어도 3판은 돼야 보여 주므로 1판짜리는 거의 쓰이지 않음. 패치 첫날은 다 모이기 전이라 지우지 않음
  if (now - (Number(await getMeta(env, 'prune_at')) || 0) >= PRUNE_EVERY) {
    const live = (await env.DB.prepare('SELECT DISTINCT patch FROM t_patches').all()).results.map(r => r.patch).filter(p => !old.includes(p));
    const ripe = [];
    for (const p of live) if (now - await patchStart(env, p, now) >= PRUNE_AFTER) ripe.push(p);
    if (ripe.length) for (const [t, cols] of PRUNE_TABLES) {
      stmts.push(env.DB.prepare(`DELETE FROM ${t} WHERE patch IN (${inList(ripe)}) AND (patch, ${cols}) IN (
        SELECT patch, ${cols} FROM ${t} WHERE patch IN (${inList(ripe)}) GROUP BY patch, ${cols} HAVING SUM(n) = 1)`).bind(...ripe, ...ripe));
    }
    stmts.push(setMeta(env, 'prune_at', now));
  }
  stmts.push(setMeta(env, 'cleanup_at', now));
  await env.DB.batch(stmts);
  // 일주일에 한 번, 지운 줄이 남긴 빈자리를 되돌려받음. VACUUM은 묶음(트랜잭션) 안에서 못 돌려서 표마다 따로.
  // 먼저 시각을 적어 두어, 도중에 실패해도 6시간마다 다시 돌지 않게 함
  if (now - (Number(await getMeta(env, 'vacuum_at')) || 0) >= VACUUM_EVERY) {
    await setMeta(env, 'vacuum_at', now).run();
    for (const t of VACUUM_TABLES) await env.DB.prepare(`VACUUM FULL ${t}`).run().catch(e => console.log('vacuum', t, e.message));
  }
  return true;
}

// 어느 기간의 게임을 가져올지 (Riot 게임 목록 요청에 붙일 startTime/endTime):
// 1) 지금 패치 게임이 CURRENT_GOAL판이 될 때까지는 지금 패치만
// 2) 그다음 지난 패치를 최신부터 낮은 순서로 (18.5b → 18.5 → 18.4b …) 하나씩 backfillTarget까지
// 3) 다 채웠으면 다시 지금 패치
// 목표가 Infinity면 지난 패치로 넘어가지 않고 지금 패치 게임을 계속 모음 (지금 설정)
const CURRENT_GOAL = Infinity;
async function collectRange(env) {
  const curSet = Number(await getMeta(env, 'tft_set')) || 0;
  const have = Object.fromEntries((await env.DB.prepare('SELECT patch, SUM(matches) AS matches FROM t_patches GROUP BY patch').all()).results.map(p => [p.patch, Number(p.matches)]));
  const current = `&startTime=${Math.floor((await latestPatch(env)).from / 1000)}`;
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

// 덱 규칙 번호: 메인 캐리·리롤 판단 방식을 바꾸면 올림 → 다음 수집 때 덱 통계를 지우고 다시 쌓음
// 2: 캐리 = 딜러 아이템 수 + 저코스트 3성 보너스, 리롤 = 메인 캐리가 1~3코스트 3성일 때
const DECK_RULE = 2;
async function resetDecksIfRuleChanged(env) {
  if (Number(await getMeta(env, 'deck_rule')) === DECK_RULE) return false;
  await env.DB.batch([
    ...['t_decks', 't_deck_units', 't_deck_unit_items', 't_deck_emblem_sets', 't_deck_emblem_set_units', 't_deck_traits', 'deck_examples'].map(t => env.DB.prepare(`DELETE FROM ${t}`)),
    setMeta(env, 'deck_rule', DECK_RULE),
  ]);
  // 첫 화면용으로 미리 만들어 둔 순위도 지움 (예전 덱 이름이 남지 않게)
  if (env.SNAP) for (const path of SNAP_PATHS) await env.SNAP.delete(SNAP_KEY + path);
  return true;
}

// 지금 패치 말고 다른 패치 기록을 한 번 지움 (규칙 번호를 올리면 다시 한 번)
// 2: 18.6이 나온 뒤 남은 18.5 기록 지움 (2026-11-05)
// 3: 사용자 요청으로 19.1c만 남기고 19.1(19.1b 기간 포함) 기록 지움 (2026-12-09)
const PATCHES_RULE = 3;
// 2026-12-09 롤 Data Dragon 16.24에 19.2로 잘못 올라간 것 바로잡기 (한 번만): 19.2로 들어간 게임은 19.1c(12/9 오전 6시부터)로,
// 패치 번호는 19.1로 되돌리고 자동으로 찾은 19.2는 지움. 19.2 패치 노트가 실제로 나왔으면 하지 않음
async function fixWrong192(env) {
  if (await getMeta(env, 'fix_19_2')) return false;
  const stmts = [setMeta(env, 'fix_19_2', 1)];
  if (await getMeta(env, 'tft_patch') === '19.2' && !(await patchNotesStart('19.2'))) {
    let extra = [];
    try { extra = JSON.parse(await getMeta(env, 'patch_extra') || '[]'); } catch (e) { /* 깨진 값이면 비움 */ }
    stmts.push(
      ...PATCH_TABLES.map(t => env.DB.prepare(`UPDATE ${t} SET patch = '19.1c' WHERE patch = '19.2'`)),
      setMeta(env, 'tft_patch', '19.1'),
      setMeta(env, 'patch_extra', JSON.stringify(extra.filter(e => e.patch !== '19.2'))),
      env.DB.prepare("DELETE FROM meta WHERE k = 'patch_start:19.2'"));
  }
  await env.DB.batch(stmts);
  if (env.SNAP) for (const path of SNAP_PATHS) await env.SNAP.delete(SNAP_KEY + path);
  return true;
}

async function dropOldPatchesIfRuleChanged(env) {
  if (Number(await getMeta(env, 'patches_rule')) === PATCHES_RULE) return false;
  const keep = (await latestPatch(env)).patch;
  const tables = PATCH_TABLES;
  await env.DB.batch([
    ...tables.map(t => env.DB.prepare(`DELETE FROM ${t} WHERE patch <> ?`).bind(keep)),
    setMeta(env, 'patches_rule', PATCHES_RULE),
    // 지운 자리를 바로 돌려받게 다음 회차에 정리(VACUUM FULL)를 함
    setMeta(env, 'cleanup_at', 0), setMeta(env, 'vacuum_at', 0),
  ]);
  // 첫 화면용으로 미리 만들어 둔 순위도 지움 (지운 패치가 남아 보이지 않게)
  if (env.SNAP) for (const path of SNAP_PATHS) await env.SNAP.delete(SNAP_KEY + path);
  return true;
}

// 이번 회차 차례인 티어 묶음에서 가장 오래전에 본 사람. 그 묶음에 아무도 없으면 전체에서 위 티어 먼저
async function pickPlayer(env, now) {
  const turn = TIER_TURNS[Math.floor(now / 60e3) % TIER_TURNS.length];
  return await env.DB.prepare(`SELECT puuid, tier FROM players WHERE ${TIER_ORDER} = ? ORDER BY checked ASC LIMIT 1`).bind(turn).first()
    || await env.DB.prepare(`SELECT puuid, tier FROM players ORDER BY ${TIER_ORDER}, checked ASC LIMIT 1`).first();
}

async function collectOnce(env, now) {
  const r = ROUTES[env.STATS_REGION || 'kr'];
  const perRun = parseInt(env.MATCHES_PER_RUN || '12', 10);

  // 덱을 나누는 규칙이 바뀌었으면 덱 통계를 한 번 지우고 새 규칙으로 다시 쌓음 (그 회차는 지우기만)
  if (await resetDecksIfRuleChanged(env)) return;
  // 지금 패치 말고 다른 패치 기록을 한 번 지움 (그 회차는 지우기만)
  if (await dropOldPatchesIfRuleChanged(env)) return;
  if (await fixWrong192(env)) return;

  // 6시간마다 오래된 기록 정리 (그 회차는 정리만)
  if (await cleanup(env, now)) return;

  // 12시간마다 아이언~챌린저 플레이어 명단을 갱신 (그 회차는 명단만).
  // 모으는 티어 수가 바뀌었으면(예: 다이아몬드 이상 → 전체) 기다리지 않고 바로 갱신
  const ladderAt = await getMeta(env, 'ladder_at');
  if (!ladderAt || now - Number(ladderAt) > 12 * 3600e3 || Number(await getMeta(env, 'ladder_tiers')) !== TIERS.length) {
    env.step = 'ladder';
    const count = await refreshLadder(env, r);
    env.step = 'ladder-done';
    const stmts = [setMeta(env, 'ladder_count', count)];
    // 명단을 하나도 못 받았으면 다음 회차에 다시 시도
    if (count) stmts.push(setMeta(env, 'ladder_at', now), setMeta(env, 'ladder_tiers', TIERS.length));
    await env.DB.batch(stmts);
    return;
  }

  const first = await pickPlayer(env, now);
  if (!first) return;
  const tier = first.tier;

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
    let ids;
    try {
      ids = await riot(env, `https://${r.regional}.api.riotgames.com/tft/match/v1/matches/by-puuid/${next.puuid}/ids?count=30${range}`);
    } catch (e) {
      if (e.code !== 'bad_puuid') throw e;
      // Riot 키가 다른 앱 키로 바뀜 (2026-12-09 21시쯤 실제로 있었음: 모든 회차가 400으로 멈춤).
      // 저장된 puuid는 모두 예전 키 것이라 명단을 비우고, 다음 회차에 새 키로 랭커 명단을 다시 받음
      await env.DB.batch([env.DB.prepare('DELETE FROM players'), setMeta(env, 'ladder_at', 0)]);
      throw e;
    }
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

// 이름이 "시너지_Emblem" 꼴이 아닌 상징 → 시너지 (Riot이 19세트 신동 상징 id를 TFT_Emblem_CHANGEME로 둠. Data Dragon 이름은 "신동 상징")
const EMBLEM_TRAIT = { TFT_Emblem_CHANGEME: 'DA_Prodigy19' };
function addMatch(agg, m, patchState) {
  const i = m.info;
  if (i.queue_id !== QUEUE_RANKED) return;
  // 새 세트 게임이 처음 보이면 패치 번호를 "세트.1"로 다시 시작
  if (i.tft_set_number > patchState.set) {
    if (patchState.set) patchState.label = `${i.tft_set_number}.1`;
    patchState.set = i.tft_set_number;
    patchState.changed = true;
  }
  // 세트가 바뀐 뒤에 늦게 받은 지난 세트 게임은 버림 (안 그러면 새 세트 패치로 잘못 들어감)
  if (i.tft_set_number < patchState.set) return;
  const patch = patchForTime(i.game_datetime, patchState);
  if (!patch) return;
  if (!agg.has(patch)) agg.set(patch, { matches: 0, decks: new Map(), deckUnits: new Map(), deckItems: new Map(), unitItems: new Map(), itemPairs: new Map(), unitBuilds: new Map(), emblemSets: new Map(), emblemSetUnits: new Map(), deckTraits: new Map(), unitTraits: new Map(), unitPairs: new Map(), examples: [] });
  const a = agg.get(patch);
  a.matches++;
  // 게임 데이터에 어떤 항목이 오는지 상태 확인용으로 기록 (증강 포함 여부 등)
  agg.fields = Object.keys(i.participants[0] || {}).join(',');
  for (const p of i.participants) {
    const place = p.placement;
    const units = p.units || [];
    const counted = new Set();
    for (const u of units) {
      // 럭스는 형태별(DA_18_Lux_Inferno …)로: 챔피언별 아이템·유물 짝·3신기 모두 같은 id
      const uid = unitForm(u.character_id, p);
      const first = !counted.has(u.character_id);
      if (first) counted.add(u.character_id);
      // 챔피언별 아이템: 같은 아이템을 두 개 들어도 한 번만 셈 (사용률이 100%를 넘지 않게).
      // 아이템 이름 '' 줄은 그 챔피언이 나온 판 수 (사용률의 분모. 아이템 기록을 모은 뒤부터만 세어야 맞음)
      const itemKeys = new Set(u.itemNames || []);
      if (first) itemKeys.add('');
      for (const item of itemKeys) {
        const k = uid + '\n' + item;
        let ui = a.unitItems.get(k);
        if (!ui) a.unitItems.set(k, ui = { unit: uid, item, n: 0, place_sum: 0 });
        ui.n++;
        ui.place_sum += place;
      }
      // 유물·찬란한 아이템을 들었으면, 같이 든 다른 아이템마다 판 수·등수 합 (상징·물약은 뺌)
      const held = [...new Set(u.itemNames || [])];
      for (const item of held.filter(isSpecialItem)) {
        for (const other of held) {
          if (other === item || /Emblem|Potion/i.test(other)) continue;
          const k = uid + '\n' + item + '\n' + other;
          let pr = a.itemPairs.get(k);
          if (!pr) a.itemPairs.set(k, pr = { unit: uid, item, other, n: 0, place_sum: 0 });
          pr.n++;
          pr.place_sum += place;
        }
      }
      // 완성 아이템(일반·유물·찬템·상징) 3개를 든 챔피언: 그 3개 조합(3신기)별 판 수·등수 합 (같은 아이템 2개도 그대로, 이름 순으로 정렬해 | 로 이음).
      // 재료·물약·전략가 아이템이 하나라도 섞이면 세지 않음. 화면에서 기본은 그 탭 종류의 3신기, 유물·찬템·상징 버튼으로 섞인 3신기를 고름
      const full = (u.itemNames || []).filter(id => isNormalItem(id) || isSpecialItem(id) || /Emblem/i.test(id));
      if (full.length === 3 && (u.itemNames || []).length === 3) {
        const build = full.slice().sort().join('|');
        const k = uid + '\n' + build;
        let b = a.unitBuilds.get(k);
        if (!b) a.unitBuilds.set(k, b = { unit: uid, build, n: 0, place_sum: 0 });
        b.n++;
        b.place_sum += place;
      }
    }
    // 챔피언 특성 알아내기 (unitTraitsFrom): 챔피언마다 나온 판 수('' 줄), 그 판에 있던 시너지별 판 수와
    // 그 시너지 인원 합(상징 수는 뺌 → 특성을 가진 챔피언 수), 두 챔피언이 같이 나온 판 수
    const emblems = {};
    for (const u of units) for (const it of u.itemNames || []) {
      const t = EMBLEM_TRAIT[it] || (/^(.+)_Emblem$/i.exec(it) || [])[1];
      if (t) emblems[t.toLowerCase()] = (emblems[t.toLowerCase()] || 0) + 1;
    }
    const present = [['', 0], ...(p.traits || []).filter(t => t.num_units > 0).map(t => [t.name, Math.max(0, t.num_units - (emblems[t.name.toLowerCase()] || 0))])];
    const onBoard = [...counted].sort();
    onBoard.forEach((id, i) => {
      for (const [t, y] of present) {
        const k = id + '\n' + t;
        let ut = a.unitTraits.get(k);
        if (!ut) a.unitTraits.set(k, ut = { n: 0, y: 0 });
        ut.n++;
        ut.y += y;
      }
      for (const other of onBoard.slice(i + 1)) {
        const k = id + '\n' + other;
        a.unitPairs.set(k, (a.unitPairs.get(k) || 0) + 1);
      }
    });
    const d = deckOf(p);
    if (!d) continue;
    const s = bump(a.decks, d.id, place, 0, d.sample);
    if (!s.traits) s.traits = d.traits;
    s.hist[place - 1]++;
    s.level += p.level || 0;
    // 몇 렙 덱인지: 최종 레벨 (7 이하 / 8 / 9 / 10)
    s.lv[Math.min(10, Math.max(7, p.level || 7)) - 7]++;
    // 리롤덱인지: 메인 캐리가 1·2·3코스트 3성이면 그 코스트의 리롤 (다른 챔피언의 3성은 세지 않음)
    if (d.carry && d.carry.tier === 3) {
      const c = RARITY_COST[d.carry.rarity];
      if (c && c <= 3) s.three[c - 1]++;
    }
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
    // 이 덱에서 켜진 시너지 (시너지·인원 수별 판 수) → 덱의 보통 시너지를 모든 판에서 셈
    for (const t of p.traits || []) {
      if (!(t.tier_current > 0)) continue;
      const tk = d.id + '\n' + t.name + '\n' + t.num_units;
      let dt = a.deckTraits.get(tk);
      if (!dt) a.deckTraits.set(tk, dt = { deck: d.id, trait: t.name, n: t.num_units, style: t.style || 0, games: 0 });
      dt.games++;
    }
    // 상징이 2개 이상 든 보드: 상징 조합별 판 수·등수와, 그때 상징마다 누가 들었는지
    const held = [];
    for (const u of units) for (const item of u.itemNames || []) if (/Emblem/i.test(item)) held.push({ item, unit: u.character_id });
    const combo = [...new Set(held.map(h => h.item))].sort().join('|');
    if (held.length >= 2 && combo.includes('|')) {
      const ck = d.id + '\n' + combo;
      let es = a.emblemSets.get(ck);
      if (!es) a.emblemSets.set(ck, es = { deck: d.id, combo, n: 0, place_sum: 0 });
      es.n++;
      es.place_sum += place;
      const seen = new Set();
      for (const h of held) {
        const hk = ck + '\n' + h.item + '\n' + h.unit;
        if (seen.has(hk)) continue; // 같은 챔피언이 같은 상징을 2개 들어도 한 번만
        seen.add(hk);
        let eu = a.emblemSetUnits.get(hk);
        if (!eu) a.emblemSetUnits.set(hk, eu = { deck: d.id, combo, item: h.item, unit: h.unit, n: 0, place_sum: 0 });
        eu.n++;
        eu.place_sum += place;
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

// 럭스처럼 형태가 여러 개인 챔피언: 게임 기록에는 기본 형태(DA_Lux18_Base)로만 와서 켜진 시너지로 형태를 정함.
// 형태 특성은 럭스가 +2를 더하므로, 그 특성 인원에서 다른 챔피언(+1씩)과 상징(+1씩)을 빼고 2가 남는 특성이
// 딱 하나일 때만 그 형태로 봄. 확실하지 않으면 그냥 기본 형태(럭스)
function unitForm(id, p) {
  const forms = UNIT_FORMS[id];
  if (!forms) return id;
  const own = new Map();
  for (const u of p.units || []) {
    if (UNIT_FORMS[u.character_id]) continue;
    const ts = new Set(FORM_UNIT_TRAITS[u.character_id] || []);
    for (const t of ts) own.set(t, (own.get(t) || 0) + 1);
    // 상징은 그 특성이 없는 챔피언이 들었을 때만 +1 (같은 상징 두 개도 한 번만)
    const got = new Set();
    for (const it of u.itemNames || []) {
      const t = FORM_EMBLEMS[it];
      if (t && !ts.has(t) && !got.has(t)) { got.add(t); own.set(t, (own.get(t) || 0) + 1); }
    }
  }
  const hits = (p.traits || []).filter(t => forms[t.name] && t.num_units - (own.get(t.name) || 0) >= 2);
  return hits.length === 1 ? forms[hits[0].name] : id;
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

// 메인 캐리 점수: 딜러 아이템 수 + 저코스트 3성 보너스.
// 탱커 아이템·상징·재료·도적의 장갑은 딜러 아이템으로 세지 않음 (상징을 든 리롤 캐리가
// 딜템 3개를 든 4코스트 2성에게 밀리던 문제). 1~3코스트 3성은 리롤덱의 캐리일 가능성이 커서 +1.5
const TANK_ITEM = /Warmog|Bramble|Gargoyle|DragonsClaw|Redemption|FrozenHeart|SpectralGauntlet|NightHarvester|AdaptiveHelm|Crownguard|TitansResolve|Evenshroud|SteadfastHeart|SunfireCape|SpiritVisage|ProtectorsVow|IonicSpark|Moonstone|Zephyr|ZekesHerald|Chalice|Locket|Shroud/i;
const NOT_CARRY_ITEM = /Emblem|Component_|ThiefsGloves|Spatula|FryingPan/i;
function carryScore(u) {
  const items = u.itemNames || [];
  const dmg = items.filter(i => !TANK_ITEM.test(i) && !NOT_CARRY_ITEM.test(i)).length;
  const cost = RARITY_COST[u.rarity] || 5;
  return dmg + (u.tier === 3 && cost <= 3 && items.length >= 2 ? 1.5 : 0);
}

// 덱 = 가장 많이 쌓은 특성 + 메인 캐리 (carryScore가 가장 높은 챔피언, 2점 이상일 때)
function deckOf(p) {
  const traits = (p.traits || []).filter(t => t.tier_current > 0 && t.num_units > 1);
  if (!traits.length) return null;
  traits.sort((a, b) => (b.num_units - a.num_units) || (b.style - a.style));
  const units = p.units || [];
  const ranked = units.map(u => ({ u, score: carryScore(u) })).sort((a, b) =>
    (b.score - a.score) || (b.u.tier - a.u.tier) || ((b.u.rarity || 0) - (a.u.rarity || 0)));
  const carry = ranked[0] && ranked[0].score >= 2 ? ranked[0].u : null;
  const carryId = carry ? carry.character_id : '-';
  // 켜진 시너지: 단계가 높은 순, 같으면 인원이 많은 순 (화면에 아이콘과 숫자로 보여 줌)
  const active = (p.traits || []).filter(t => t.tier_current > 0)
    .sort((a, b) => (b.style - a.style) || (b.num_units - a.num_units))
    .map(t => ({ id: t.name, n: t.num_units, style: t.style }));
  return {
    id: `${traits[0].name}|${carryId}`,
    carry,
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
    stmts.push(...bulkInsert(db, 'INSERT INTO t_deck_emblem_sets (patch, tier, deck, combo, n, place_sum)', 6,
      [...a.emblemSets.values()].map(e => [patch, tier, e.deck, e.combo, e.n, e.place_sum]),
      'ON CONFLICT(patch, tier, deck, combo) DO UPDATE SET n = t_deck_emblem_sets.n + excluded.n, place_sum = t_deck_emblem_sets.place_sum + excluded.place_sum'));
    stmts.push(...bulkInsert(db, 'INSERT INTO t_deck_emblem_set_units (patch, tier, deck, combo, item, unit, n, place_sum)', 8,
      [...a.emblemSetUnits.values()].map(e => [patch, tier, e.deck, e.combo, e.item, e.unit, e.n, e.place_sum]),
      'ON CONFLICT(patch, tier, deck, combo, item, unit) DO UPDATE SET n = t_deck_emblem_set_units.n + excluded.n, place_sum = t_deck_emblem_set_units.place_sum + excluded.place_sum'));
    stmts.push(...bulkInsert(db, 'INSERT INTO t_deck_traits (patch, tier, deck, trait, n, style, games)', 7,
      [...a.deckTraits.values()].map(t => [patch, tier, t.deck, t.trait, t.n, t.style, t.games]),
      'ON CONFLICT(patch, tier, deck, trait, n) DO UPDATE SET games = t_deck_traits.games + excluded.games, style = excluded.style'));
    stmts.push(...bulkInsert(db, 'INSERT INTO t_unit_item_pairs (patch, tier, unit, item, other, n, place_sum)', 7,
      [...a.itemPairs.values()].map(p => [patch, tier, p.unit, p.item, p.other, p.n, p.place_sum]),
      'ON CONFLICT(patch, tier, unit, item, other) DO UPDATE SET n = t_unit_item_pairs.n + excluded.n, place_sum = t_unit_item_pairs.place_sum + excluded.place_sum'));
    stmts.push(...bulkInsert(db, 'INSERT INTO t_unit_builds (patch, tier, unit, build, n, place_sum)', 6,
      [...a.unitBuilds.values()].map(b => [patch, tier, b.unit, b.build, b.n, b.place_sum]),
      'ON CONFLICT(patch, tier, unit, build) DO UPDATE SET n = t_unit_builds.n + excluded.n, place_sum = t_unit_builds.place_sum + excluded.place_sum'));
    stmts.push(...bulkInsert(db, 'INSERT INTO t_unit_items (patch, tier, unit, item, n, place_sum)', 6,
      [...a.unitItems.values()].map(i => [patch, tier, i.unit, i.item, i.n, i.place_sum]),
      'ON CONFLICT(patch, tier, unit, item) DO UPDATE SET n = t_unit_items.n + excluded.n, place_sum = t_unit_items.place_sum + excluded.place_sum'));
    stmts.push(...bulkInsert(db, 'INSERT INTO t_unit_trait_sums (patch, unit, trait, n, y)', 5,
      [...a.unitTraits].map(([k, t]) => [patch, ...k.split('\n'), t.n, t.y]),
      'ON CONFLICT(patch, unit, trait) DO UPDATE SET n = t_unit_trait_sums.n + excluded.n, y = t_unit_trait_sums.y + excluded.y'));
    stmts.push(...bulkInsert(db, 'INSERT INTO t_unit_pairs (patch, a, b, n)', 4,
      [...a.unitPairs].map(([k, n]) => [patch, ...k.split('\n'), n]),
      'ON CONFLICT(patch, a, b) DO UPDATE SET n = t_unit_pairs.n + excluded.n'));
    // 덱마다 예시 보드는 6개까지만 (이미 6개면 아무것도 쓰지 않음). 한 회차에 최대 20개만 시도
    for (const e of a.examples.slice(0, 20)) {
      stmts.push(db.prepare('INSERT INTO deck_examples (patch, deck, placement, level, board, created) SELECT CAST(? AS TEXT), CAST(? AS TEXT), CAST(? AS INTEGER), CAST(? AS INTEGER), CAST(? AS TEXT), CAST(? AS BIGINT) WHERE (SELECT COUNT(*) FROM deck_examples WHERE patch = ? AND deck = ?) < 6')
        .bind(patch, e.deck, e.placement, e.level, e.board, now, patch, e.deck));
    }
  }
  stmts.push(...bulkInsert(db, 'INSERT INTO seen (id, created)', 2, done.map(id => [id, now]), 'ON CONFLICT(id) DO NOTHING'));
  if (agg.fields) stmts.push(setMeta(env, 'match_fields', agg.fields));
  if (patchState.changed) {
    stmts.push(setMeta(env, 'tft_patch', patchState.label), setMeta(env, 'tft_set', patchState.set));
    // 새 세트가 시작되면 지난 세트 통계와 덱 보드 예시를 바로 지움 (6시간마다 하는 정리를 기다리지 않음).
    // 이번 회차에 함께 들어간 지난 세트 게임도 같이 지워지게 맨 뒤에 둠
    for (const t of PATCH_TABLES) stmts.push(db.prepare(`DELETE FROM ${t} WHERE patch NOT LIKE ?`).bind(patchState.set + '.%'));
  }
  await db.batch(stmts);
}

