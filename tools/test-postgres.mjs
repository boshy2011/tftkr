// 서버(src/worker.js)의 DB 코드를 실제 Postgres 엔진(PGlite)에서 돌려 보는 시험.
//   node tools/test-postgres.mjs
// worker.js를 시험용으로 복사해서 안쪽 함수들을 꺼내 씀 (배포 코드는 건드리지 않음)
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { PGlite } from '@electric-sql/pglite';

const root = new URL('..', import.meta.url);
const dir = mkdtempSync(join(tmpdir(), 'tft-pgtest-'));
let src = readFileSync(new URL('src/worker.js', root), 'utf8')
  .replace(/^import .*$/gm, '')
  .replace('export default {', 'const __worker = {');
src = `import { bulkInsert } from ${JSON.stringify(new URL('src/db.js', root).href)};\n` +
  `import { PG_SCHEMA } from ${JSON.stringify(new URL('src/schema-pg.js', root).href)};\n` +
  `import { UNIT_FORMS, FORM_UNIT_TRAITS, FORM_EMBLEMS } from ${JSON.stringify(new URL('src/unit-forms.js', root).href)};\n` +
  src + '\nexport { NEXT_SET, save, stats, deck, status, addMatch, itemPairs, itemBuilds, refreshLadder, setMeta, getMeta, cleanup, collectRange, emblems, unitCosts, resetDecksIfRuleChanged, dropOldPatchesIfRuleChanged, PG_SCHEMA, TIER_ORDER, pickPlayer, hotfixDates, patchForTime, PATCHES, fixWrong192 };\n';
const file = join(dir, 'worker-test.mjs');
writeFileSync(file, src);
const w = await import(pathToFileURL(file).href);

// PGlite를 서버가 쓰는 DB 모양(prepare/bind/first/all/run/batch)으로 감쌈.
// 실제 서버처럼 값을 SQL 안에 적어서(inlineParams) 보냄 → 그 방식이 모든 쿼리에서 되는지도 함께 시험
const { inlineParams } = await import(new URL('src/db.js', root).href);
const pgl = new PGlite();
const num = rows => rows.map(r => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, typeof v === 'bigint' ? Number(v) : v])));
const run = async (sql, params) => num((await pgl.query(inlineParams(sql, params))).rows);
const stmt = (sql, params = []) => ({
  sql, params,
  bind: (...p) => stmt(sql, p),
  all: async () => ({ results: await run(sql, params) }),
  first: async () => (await run(sql, params))[0] || null,
  run: async () => { await run(sql, params); },
});
const db = {
  maxParams: 600,
  prepare: sql => stmt(sql),
  // 서버처럼 여러 문장을 ; 로 이어서 한 번에 실행
  batch: async list => { await pgl.transaction(async tx => { await tx.exec(list.map(s => inlineParams(s.sql, s.params)).join(';\n')); }); },
  exec: sql => pgl.exec(sql),
  close: async () => {},
};
const env = { DB: db, STATS_REGION: 'kr' };
// 시험은 18세트 기록으로 하므로, 날짜가 지나도 "19세트 시작"으로 숨겨지지 않게 다음 세트 시작을 아주 먼 뒤로 둠
w.NEXT_SET.from = Infinity;

await db.exec(w.PG_SCHEMA);
await db.exec(w.PG_SCHEMA); // 두 번 실행해도 괜찮은지

// 가짜 랭크 게임 2판 (18.5c 기간)
const unit = (id, star, rarity, items = []) => ({ character_id: id, tier: star, rarity, itemNames: items });
const player = (place, level, units) => ({
  placement: place, level, puuid: 'p' + place,
  traits: [{ name: 'TFT18_Brawler', num_units: 4, style: 2, tier_current: 2 }],
  units,
});
const match = t => ({ metadata: { match_id: 'KR_' + t }, info: {
  queue_id: 1100, tft_set_number: 18, game_datetime: Date.parse('2026-10-30T12:00:00+09:00') + t,
  participants: [1, 2, 3, 4, 5, 6, 7, 8].map(p => player(p, p < 3 ? 9 : 8, [
    unit('TFT18_Sett', 3, 1, ['TFT_Item_InfinityEdge', 'TFT_Item_GiantSlayer', 'TFT_Item_Bramble']),
    unit('TFT18_Ahri', 2, 4, ['TFT_Item_JeweledGauntlet', 'TFT_Item_Rabadon']),
  ])),
} });

const patchState = { label: '18.5', set: 18 };
for (const round of [1, 2]) {
  const agg = new Map();
  w.addMatch(agg, match(round), patchState);
  await w.save(env, agg, ['KR_' + round], Date.now(), patchState, 'DIAMOND');
}

const ok = (cond, msg) => { console.log((cond ? '✅ ' : '❌ ') + msg); if (!cond) process.exitCode = 1; };
const read = async res => res.json();

const s = await read(await w.stats(new URL('https://x/api/stats?type=decks&tiers=DIAMOND'), env));
ok(s.patch === '18.5c', `패치 이름: ${s.patch}`);
ok(s.matches === 2, `모은 게임 수: ${s.matches}`);
const d0 = s.rows[0];
ok(d0 && d0.games === 16 && d0.lv9 === 4 && d0.s2 === 16, `덱 통계 합산: games=${d0?.games} lv9=${d0?.lv9} s2=${d0?.s2}`);
ok(typeof d0.games === 'number', '숫자가 문자열이 아니라 숫자로 옴');
ok(d0.id.endsWith('|TFT18_Sett'), `메인 캐리는 딜템 든 2코스트 3성(리롤): ${d0.id}`);
ok(JSON.parse(d0.traits || '[]')[0]?.id === 'TFT18_Brawler', `덱 시너지 저장: ${d0.traits}`);


const dd = await read(await w.deck(new URL(`https://x/api/deck?patch=18.5c&tiers=DIAMOND&id=${encodeURIComponent(d0.id)}`), env));
ok(dd.hist.reduce((a, b) => a + b, 0) === 16 && dd.examples.length === 4, `덱 상세: 등수분포 ${dd.hist}, 예시 보드 ${dd.examples.length}개`);
const sett = dd.units.find(x => x.id === 'TFT18_Sett');
ok(dd.units.length === 2 && sett.games === 16 && sett.s3 === 16 && sett.items.length === 3 && sett.items[0].n === 16 && sett.items[0].place_sum === 72,
  `덱 챔피언·아이템: ${JSON.stringify(dd.units.map(x => [x.id, x.games, x.s3, x.items.length]))}`);
const ahriAll = dd.unitItems.TFT18_Ahri;
ok(ahriAll && ahriAll.games === 16 && ahriAll.items.length === 2 && ahriAll.items[0].n === 16, `챔피언 전체 추천 아이템: ${JSON.stringify(ahriAll)}`);

const st = await read(await w.status(env));
ok(st.ok && st.players === 0, `상태 확인: ${JSON.stringify({ players: st.players })}`);

const seen = (await pgl.query('SELECT COUNT(*) AS n FROM seen')).rows[0].n;
ok(Number(seen) === 2, `처리한 게임 기록: ${seen}개`);

// 챔피언 특성 알아내기: 챔피언마다 나온 판 수('' 줄), 시너지별 판 수와 인원 합, 같이 나온 판 수가 쌓임 (30판 이하라 특성은 아직 안 돌려줌)
{
  const ut = (await pgl.query("SELECT trait, n, y FROM t_unit_trait_sums WHERE unit = 'TFT18_Sett' ORDER BY trait")).rows;
  const pr = (await pgl.query("SELECT a, b, n FROM t_unit_pairs")).rows;
  const few = await read(await w.unitCosts(env));
  ok(ut.length === 2 && Number(ut[0].n) === 16 && ut[1].trait === 'TFT18_Brawler' && Number(ut[1].n) === 16 && Number(ut[1].y) === 64 &&
    pr.length === 1 && pr[0].a === 'TFT18_Ahri' && Number(pr[0].n) === 16 && !few.traits.TFT18_Sett && few.costs.TFT18_Sett === 2,
    `챔피언 특성 기록: ${JSON.stringify(ut)} 같이 ${JSON.stringify(pr)}, 16판이라 특성 ${JSON.stringify(few.traits.TFT18_Sett)}, 코스트 ${few.costs.TFT18_Sett}`);
}

// 상징 추천: 덱에서 상징을 든 기록이 있으면 그 덱과 덱 성적을 같이 돌려줌
await pgl.query("INSERT INTO t_deck_unit_items (patch, tier, deck, unit, item, n, place_sum) VALUES ('18.5c', 'DIAMOND', $1, 'TFT18_Sett', 'TFT18_Item_BrawlerEmblem', 3, 9)", [d0.id]);
const em = await read(await w.emblems(new URL('https://x/api/emblems?tiers=DIAMOND'), env));
ok(em.emblems.length === 1 && em.emblems[0].uses === 3 && em.decks[d0.id] && em.decks[d0.id].games === 16, `상징 추천: ${JSON.stringify(em.emblems.map(e => [e.id, e.uses, e.decks.length]))}`);
const hi = em.holderItems[d0.id + '|TFT18_Sett'] || [];
ok(hi.length === 3 && hi.every(i => typeof i === 'string' && !/Emblem/.test(i)), `상징 든 챔피언의 덱 아이템 (상징 제외, ID만): ${hi.map(i => i.replace(/.*Item_/, '')).join(', ')}`);
// 덱 시너지 집계: 모든 판에서 시너지·인원별 판 수가 쌓이고, 20판 이상이면 덱 목록의 시너지가 집계 값으로
const tr = (await pgl.query("SELECT trait, n, style, games FROM t_deck_traits WHERE deck = $1 ORDER BY games DESC", [d0.id])).rows;
ok(tr.length === 1 && tr[0].trait === 'TFT18_Brawler' && Number(tr[0].n) === 4 && Number(tr[0].games) === 16, `덱 시너지 집계: ${JSON.stringify(tr)}`);
await pgl.query("INSERT INTO t_deck_traits (patch, tier, deck, trait, n, style, games) VALUES ('18.5c', 'DIAMOND', $1, 'TFT18_Sorcerer', 2, 1, 7)", [d0.id]);
const s2 = await read(await w.stats(new URL('https://x/api/stats?type=decks&tiers=CHALLENGER,DIAMOND'), env));
const t2 = JSON.parse(s2.rows[0].traits);
ok(t2.length === 2 && t2[0].id === 'TFT18_Brawler' && t2[0].n === 4 && t2[0].rate === 1 && t2[1].id === 'TFT18_Sorcerer' && t2[1].rate === 0.44, `덱 목록 시너지는 집계 값(40% 이상 켜진 것): ${s2.rows[0].traits}`);
// 덱 상세의 추천 아이템에는 상징이 들어가지 않음
const dd2 = await read(await w.deck(new URL(`https://x/api/deck?patch=18.5c&tiers=DIAMOND&id=${encodeURIComponent(d0.id)}&x=noemblem`), env));
const sett2 = dd2.units.find(x => x.id === 'TFT18_Sett');
ok(sett2.items.length === 3 && !sett2.items.some(i => /Emblem/.test(i.id)), `추천 아이템에 상징 없음: ${sett2.items.map(i => i.id.replace(/.*Item_/, '')).join(', ')}`);

// 덱 묶기: 핵심 챔피언이 같은 덱은 하나로(판수 많은 덱 이름), 다른 덱은 따로
// (서버 메모리에 60초 남는 묶음과 겹치지 않게 다른 티어 조합으로 봄)
const addDeck = async (id, games, units) => {
  await pgl.query("INSERT INTO t_decks (patch, tier, id, games, place_sum, top4, wins, lv8) VALUES ('18.5c', 'MASTER', $1, $2, $3, $2, 0, $2)", [id, games, games * 3]);
  for (const u of units) await pgl.query("INSERT INTO t_deck_units (patch, tier, deck, unit, games, place_sum, top4) VALUES ('18.5c', 'MASTER', $1, $2, $3, $4, $3)", [id, u, games, games * 3]);
};
await addDeck(d0.id, 4, ['TFT18_Sett', 'TFT18_Ahri']);
await addDeck('TFT18_Invoker|TFT18_Ahri', 10, ['TFT18_Sett', 'TFT18_Ahri']);
await addDeck('TFT18_Rogue|TFT18_Zed', 5, ['TFT18_Zed', 'TFT18_Kayn']);
await pgl.query("INSERT INTO t_deck_unit_items (patch, tier, deck, unit, item, n, place_sum) VALUES ('18.5c', 'MASTER', 'TFT18_Invoker|TFT18_Ahri', 'TFT18_Ahri', 'TFT18_Item_BrawlerEmblem', 8, 24)");
const g = await read(await w.stats(new URL('https://x/api/stats?type=decks&tiers=DIAMOND,MASTER'), env));
const merged = g.rows.find(r => r.id === d0.id);
ok(g.rows.length === 2 && merged && merged.games === 30 && merged.ids.length === 2 && merged.lv8 === 12 + 4 + 10 && merged.five === 1 && g.rows[1].five === 0 && merged.units.length === 2 && merged.units[0].rate === 1,
  `비슷한 덱 묶기 (핵심 5코 수 포함): ${JSON.stringify(g.rows.map(r => [r.id, r.games, r.ids, r.five]))}`);
const em0 = merged.emblems[0];
ok(merged.emblems.length === 1 && em0.id === 'TFT18_Item_BrawlerEmblem' && em0.rate === 0.37 && em0.holder === 'TFT18_Ahri' && em0.holderRate === 0.73,
  `덱에서 자주 쓴 상징과 든 챔피언: ${JSON.stringify(merged.emblems)}`);
const gd = await read(await w.deck(new URL(`https://x/api/deck?patch=18.5c&tiers=DIAMOND,MASTER&id=${encodeURIComponent(d0.id)}`), env));
ok(merged.stars3.length === 1 && merged.stars3[0].id === 'TFT18_Sett' && gd.games === 30 && gd.units.find(u => u.id === 'TFT18_Sett').games === 30, `묶은 덱 상세는 합쳐서, 3성 챔피언: games=${gd.games} ${JSON.stringify(merged.stars3)}`);

// 상징 2개 이상 든 보드: 조합별 판 수·누가 들었는지가 기록되고, 상징 추천 API가 묶은 덱 기준으로 돌려줌
{
  const agg = new Map();
  const m2 = match(5);
  m2.info.participants.forEach(p => { p.units[0].itemNames = ['TFT18_Item_BrawlerEmblem', 'TFT_Item_InfinityEdge']; p.units[1].itemNames = ['TFT18_Item_InvokerEmblem']; });
  w.addMatch(agg, m2, patchState);
  const a = agg.get('18.5c');
  const set = [...a.emblemSets.values()][0], units = [...a.emblemSetUnits.values()];
  ok(a.emblemSets.size === 1 && set.combo === 'TFT18_Item_BrawlerEmblem|TFT18_Item_InvokerEmblem' && set.n === 8 && set.place_sum === 36 &&
    units.length === 2 && units.every(u => u.n === 8), `상징 조합 집계: ${JSON.stringify(set)} 든 챔피언 ${units.map(u => u.item.replace(/.*Item_/, '') + '→' + u.unit).join(', ')}`);
  await pgl.query("INSERT INTO t_deck_emblem_sets (patch, tier, deck, combo, n, place_sum) VALUES ('18.5c', 'DIAMOND', $1, 'TFT18_Item_BrawlerEmblem|TFT18_Item_InvokerEmblem', 4, 10)", [d0.id]);
  await pgl.query("INSERT INTO t_deck_emblem_set_units (patch, tier, deck, combo, item, unit, n, place_sum) VALUES ('18.5c', 'DIAMOND', $1, 'TFT18_Item_BrawlerEmblem|TFT18_Item_InvokerEmblem', 'TFT18_Item_InvokerEmblem', 'TFT18_Ahri', 4, 10)", [d0.id]);
  const em2 = await read(await w.emblems(new URL('https://x/api/emblems?tiers=DIAMOND&x=combo'), env));
  ok(em2.combos.length === 1 && em2.combos[0].deck === d0.id && em2.combos[0].n === 4 && em2.comboHolders.length === 1 && em2.comboHolders[0].unit === 'TFT18_Ahri',
    `상징 조합 API: ${JSON.stringify(em2.combos)} ${JSON.stringify(em2.comboHolders.map(h => [h.item, h.unit, h.n]))}`);
}

// 유물·찬템과 같이 든 아이템: 상징·물약은 빼고 짝마다 판 수·등수 합이 쌓이고, API로 챔피언별·아이템별로 꺼냄
{
  const agg = new Map();
  const m3 = match(7);
  m3.info.participants.forEach(p => { p.units[1].itemNames = ['DA_Artifact_Dawncore', 'TFT_Item_JeweledGauntlet', 'TFT18_Item_BrawlerEmblem', 'DA_HealthPotion18_Radiant']; });
  w.addMatch(agg, m3, patchState);
  const pairs = [...agg.get('18.5c').itemPairs.values()];
  ok(pairs.length === 1 && pairs[0].item === 'DA_Artifact_Dawncore' && pairs[0].other === 'TFT_Item_JeweledGauntlet' && pairs[0].n === 8 && pairs[0].place_sum === 36,
    `유물과 같이 든 아이템 집계 (상징·물약 제외): ${JSON.stringify(pairs)}`);
  await w.save(env, agg, ['KR_7'], Date.now(), patchState, 'DIAMOND');
  const byUnit = await read(await w.itemPairs(new URL('https://x/api/item-pairs?tiers=DIAMOND&unit=TFT18_Ahri'), env));
  const byItem = await read(await w.itemPairs(new URL('https://x/api/item-pairs?tiers=DIAMOND&item=DA_Artifact_Dawncore'), env));
  ok(byUnit.pairs.length === 1 && byUnit.pairs[0].n === 8 && byItem.pairs.length === 1 && byItem.pairs[0].unit === 'TFT18_Ahri',
    `같이 든 아이템 API: 챔피언별 ${JSON.stringify(byUnit.pairs)} / 아이템별 ${byItem.pairs.length}줄`);
}

// 3신기: 일반 완성 아이템 3개를 든 챔피언만, 이름 순 조합으로 쌓이고 API로 챔피언별·아이템별로 꺼냄 (상징이 섞이면 세지 않음)
{
  const agg = new Map();
  const m4 = match(8);
  m4.info.participants.forEach((p, i) => { p.units[1].itemNames = i % 4 === 1 ? ['TFT_Item_JeweledGauntlet', 'TFT_Item_BlueBuff', 'TFT_Item_JeweledGauntlet'] : i % 4 === 3 ? ['DA_BlueBuff_Radiant', 'TFT_Item_JeweledGauntlet', 'TFT_Item_JeweledGauntlet'] : ['TFT_Item_BlueBuff', 'TFT_Item_JeweledGauntlet', 'TFT18_Item_BrawlerEmblem']; });
  w.addMatch(agg, m4, patchState);
  const builds = [...agg.get('18.5c').unitBuilds.values()];
  const ahri = builds.find(b => b.unit === 'TFT18_Ahri' && b.build === 'TFT_Item_BlueBuff|TFT_Item_JeweledGauntlet|TFT_Item_JeweledGauntlet');
  const radiant = builds.find(b => b.unit === 'TFT18_Ahri' && b.build.includes('Radiant'));
  const emblem = builds.find(b => b.unit === 'TFT18_Ahri' && b.build.includes('Emblem'));
  ok(builds.length === 4 && ahri && ahri.n === 2 && radiant && radiant.build === 'DA_BlueBuff_Radiant|TFT_Item_JeweledGauntlet|TFT_Item_JeweledGauntlet' && radiant.n === 2 && emblem && emblem.n === 4,
    `3신기 집계 (같은 아이템 2개 그대로, 찬템·상징 포함): ${JSON.stringify(builds)}`);
  await w.save(env, agg, ['KR_8'], Date.now(), patchState, 'DIAMOND');
  // 아리 3신기 중 2판짜리 둘은 API에서 빠지고(3판 이상만) 4판짜리 하나만 남음. 세트 3신기는 앞 테스트 게임까지 쌓여 3판 넘음
  const byUnit = await read(await w.itemBuilds(new URL('https://x/api/item-builds?tiers=DIAMOND&unit=TFT18_Sett'), env));
  const byItem = await read(await w.itemBuilds(new URL('https://x/api/item-builds?tiers=DIAMOND&item=TFT_Item_GiantSlayer'), env));
  const few = await read(await w.itemBuilds(new URL('https://x/api/item-builds?tiers=DIAMOND&unit=TFT18_Ahri'), env));
  const none = await read(await w.itemBuilds(new URL('https://x/api/item-builds?tiers=DIAMOND&item=TFT_Item_Giant'), env));
  await pgl.query("DELETE FROM seen WHERE id = 'KR_8'");
  ok(byUnit.builds.length === 1 && byUnit.builds[0].build.length === 3 && byItem.builds.length === 1 && few.builds.length === 1 && few.builds[0].n === 4 && none.builds.length === 0,
    `3신기 API: 챔피언별 ${JSON.stringify(byUnit.builds)} / 아이템별 ${byItem.builds.length}줄 / 2판짜리 ${few.builds.length}줄 / 이름 일부만 맞으면 ${none.builds.length}줄`);
}

// 럭스 형태: 기록에는 기본 럭스로만 와서, 럭스의 +2가 있어야 맞는 시너지가 딱 하나일 때만 그 형태로 셈
{
  const agg = new Map();
  const m5 = match(9);
  const lux = (items = ['DA_Artifact_Dawncore', 'TFT_Item_BlueBuff', 'TFT_Item_JeweledGauntlet']) => unit('DA_Lux18_Base', 1, 6, items);
  const boards = [
    // 1 지옥불 4 = 아칼리·바루스 2 + 럭스 2 → 지옥불 럭스
    // (원시 2는 시비르·바이로 이미 켜져 있어서 원시 럭스로 보지 않음)
    { units: [lux(), unit('DA_18_Akali_AD', 2, 1), unit('DA_18_Varus', 2, 1), unit('DA_18_Sivir', 2, 1), unit('DA_Vi18', 2, 1)], traits: [['DA_18_Inferno', 4], ['DA_Primal18', 2]] },
    // 2 지옥불 5 = 다른 챔피언 2 + 지옥불 상징 1 + 럭스 2 → 지옥불 럭스 (상징 빼고도 2 남음)
    { units: [lux(), unit('DA_18_Akali_AD', 2, 1), unit('DA_18_Varus', 2, 1), unit('DA_18_Sett', 2, 1, ['DA_18_EmblemInferno'])], traits: [['DA_18_Inferno', 5]] },
    // 3 지옥불 3 = 다른 챔피언 2 + 상징 1 → 럭스 몫이 없어서 그냥 럭스
    { units: [lux(), unit('DA_18_Sett', 2, 1, ['DA_18_EmblemInferno']), unit('DA_18_Akali_AD', 2, 1), unit('DA_18_Varus', 2, 1)], traits: [['DA_18_Inferno', 3]] },
    // 4 개화 5 = 다른 챔피언 3 + 럭스 2 → 개화 럭스
    { units: [lux(), unit('DA_18_Yorick', 2, 1), unit('DA_18_Sett', 2, 1), unit('DA_18_Ahri', 2, 1)], traits: [['DA_18_Blossom', 5]] },
    // 5 기록에 형태가 찍혀 온 럭스는 그대로
    { units: [unit('DA_18_Lux_Moonbeam', 1, 6)], traits: [['DA_18_Lunar', 2]] },
  ];
  m5.info.participants.forEach((p, i) => {
    const b = boards[i % boards.length];
    p.units = b.units;
    p.traits = b.traits.map(([name, n]) => ({ name, num_units: n, style: 1, tier_current: 1 }));
  });
  w.addMatch(agg, m5, patchState);
  const games = id => (agg.get('18.5c').unitItems.get(id + '\n') || {}).n || 0;
  ok(games('DA_18_Lux_Inferno') === 4 && games('DA_Lux18_Base') === 2 && games('DA_Lux18_Blossom') === 1 && games('DA_18_Lux_Moonbeam') === 1,
    `럭스 형태: 지옥불 ${games('DA_18_Lux_Inferno')} / 그냥 럭스 ${games('DA_Lux18_Base')} / 개화 ${games('DA_Lux18_Blossom')} / 달빛 ${games('DA_18_Lux_Moonbeam')}`);
  // 아이템 기록도 형태별로 쌓이고, 기본 럭스로 찾으면(챔피언으로 보기) 형태별 기록을 합쳐서 럭스 한 줄로
  const ui = agg.get('18.5c').unitItems;
  ok((ui.get('DA_18_Lux_Inferno\n') || {}).n === 4 && (ui.get('DA_18_Lux_Inferno\nDA_Artifact_Dawncore') || {}).n === 4 && (ui.get('DA_Lux18_Base\nDA_Artifact_Dawncore') || {}).n === 2,
    `럭스 형태별 아이템 기록: ${JSON.stringify([...ui.values()].filter(x => /Lux/.test(x.unit) && x.item))}`);
  await w.save(env, agg, ['KR_9'], Date.now(), patchState, 'DIAMOND');
  await pgl.query("DELETE FROM seen WHERE id = 'KR_9'");
  const lb = await read(await w.itemBuilds(new URL('https://x/api/item-builds?tiers=DIAMOND&unit=DA_Lux18_Base'), env));
  const lp = await read(await w.itemPairs(new URL('https://x/api/item-pairs?tiers=DIAMOND&unit=DA_Lux18_Base'), env));
  const byArt = await read(await w.itemPairs(new URL('https://x/api/item-pairs?tiers=DIAMOND&item=DA_Artifact_Dawncore'), env));
  const artUnits = [...new Set(byArt.pairs.filter(x => /Lux/.test(x.unit)).map(x => x.unit))].sort();
  ok(lb.builds.length === 1 && lb.builds[0].unit === 'DA_Lux18_Base' && lb.builds[0].n === 7 &&
    lp.pairs.every(x => x.unit === 'DA_Lux18_Base') && (lp.pairs.find(x => x.other === 'TFT_Item_BlueBuff') || {}).n === 7 &&
    artUnits.join() === 'DA_18_Lux_Inferno,DA_Lux18_Base',
    `럭스로 찾으면 합침: 3신기 ${JSON.stringify(lb.builds)} / 유물 짝 ${JSON.stringify(lp.pairs)} / 유물로 찾으면 형태별 ${artUnits}`);
}

// 값을 SQL에 적어 넣을 때 따옴표·역슬래시·SQL 같은 글자가 그대로 값으로만 들어가는지
const tricky = "it's \\ '); DROP TABLE meta; --";
const back = await db.prepare('SELECT CAST(? AS TEXT) AS v, CAST(? AS INTEGER) AS n').bind(tricky, 42).first();
ok(back.v === tricky && back.n === 42 && Number((await pgl.query('SELECT COUNT(*) AS n FROM meta')).rows[0].n) > 0, `값 넣기 안전: ${JSON.stringify(back)}`);

// 덱 규칙이 바뀌면 덱 통계만 한 번 지움 (챔피언 통계는 그대로), 두 번째는 지우지 않음
const unitsBefore = Number((await pgl.query('SELECT COUNT(*) AS n FROM t_unit_items')).rows[0].n);
const firstReset = await w.resetDecksIfRuleChanged(env);
const decksLeft = Number((await pgl.query('SELECT COUNT(*) AS n FROM t_decks')).rows[0].n) + Number((await pgl.query('SELECT COUNT(*) AS n FROM deck_examples')).rows[0].n);
const unitsAfter = Number((await pgl.query('SELECT COUNT(*) AS n FROM t_unit_items')).rows[0].n);
ok(firstReset && decksLeft === 0 && unitsAfter === unitsBefore && !(await w.resetDecksIfRuleChanged(env)), `덱 규칙 변경 시 덱 통계 초기화: 남은 덱 ${decksLeft}, 챔피언 ${unitsBefore}→${unitsAfter}`);


// 지금 패치(일정표의 마지막 패치, 지금은 19.1c) 말고 다른 패치 기록만 한 번 지움
const LAST = w.PATCHES[w.PATCHES.length - 1];
await pgl.query("INSERT INTO t_unit_items (patch, tier, unit, item, n, place_sum) VALUES ('18.5b', 'MASTER', 'TFT18_Sett', '', 1, 1)");
for (const t of ['t_unit_items', 't_patches']) await pgl.query(`UPDATE ${t} SET patch = '${LAST.patch}' WHERE patch = '18.5c'`);
await pgl.query("INSERT INTO t_patches (patch, tier, matches, updated) VALUES ('18.5b', 'MASTER', 1, 0)");
const droppedOld = await w.dropOldPatchesIfRuleChanged(env);
const oldLeft = Number((await pgl.query("SELECT COUNT(*) AS n FROM t_unit_items WHERE patch <> $1", [LAST.patch])).rows[0].n) + Number((await pgl.query("SELECT COUNT(*) AS n FROM t_patches WHERE patch <> $1", [LAST.patch])).rows[0].n);
const curLeft = Number((await pgl.query("SELECT COUNT(*) AS n FROM t_unit_items WHERE patch = $1", [LAST.patch])).rows[0].n);
ok(droppedOld && oldLeft === 0 && curLeft === unitsAfter && !(await w.dropOldPatchesIfRuleChanged(env)), `지난 패치 기록 삭제: 남은 지난 패치 ${oldLeft}개, ${LAST.patch} 챔피언 ${curLeft}개`);
for (const t of ['t_unit_items', 't_patches']) await pgl.query(`UPDATE ${t} SET patch = '18.5c' WHERE patch = '${LAST.patch}'`); // 아래 시험들은 18세트 기록으로 함

// 수집 차례: 회차(분)마다 티어 묶음을 돌아가며 고르고, 그 묶음에서 오래전에 본 사람 먼저. 차례 묶음에 아무도 없으면 위 티어 먼저
{
  const now = Date.now(), base = Math.floor(now / 60e3 / 12) * 12 * 60e3; // 차례 0번 회차
  await pgl.query("INSERT INTO players (puuid, checked, tier) VALUES ('d', 5, 'DIAMOND'), ('e', 5, 'EMERALD'), ('m', 9, 'MASTER'), ('c', 1, 'CHALLENGER'), ('p', 5, 'PLATINUM')");
  const pick = async n => (await w.pickPlayer(env, base + n * 60e3)).puuid;
  const got = [await pick(0), await pick(1), await pick(2), await pick(3), await pick(6)];
  ok(got.join() === 'c,d,e,p,c', `수집 차례: 마스터 이상→다이아→에메랄드→플래티넘, 골드 차례인데 골드가 없으면 위 티어(${got})`);
  await pgl.query("DELETE FROM players");
}


// 수집 기간: 지금 패치(일정표의 마지막 패치)만 계속 (목표 없음)
await w.setMeta(env, 'tft_set', 18).run();
const r1 = await w.collectRange(env);
ok(r1.includes('startTime=' + LAST.from / 1000) && !r1.includes('endTime'), `지금 패치만 모음: ${r1}`);
await pgl.query("INSERT INTO t_patches (patch, tier, matches, updated) VALUES ('" + LAST.patch + "', 'GOLD', 20000, 0)");
const r2 = await w.collectRange(env);
ok(r2 === r1, `많이 모여도 지난 패치로 넘어가지 않고 지금 패치만: ${r2}`);
await pgl.query("DELETE FROM t_patches WHERE tier = 'GOLD'");
// 자동으로 찾은 새 패치(19.2, 오전 7:40에 알아챔)가 있으면 그 패치 시작(그날 오전 6시)부터만 모음
await w.setMeta(env, 'patch_extra', JSON.stringify([{ patch: '19.2', from: Date.parse('2026-12-16T07:40:00+09:00') }])).run();
const r3 = await w.collectRange(env);
await w.setMeta(env, 'patch_extra', '[]').run();
ok(r3 === '&startTime=' + Date.parse('2026-12-16T06:00:00+09:00') / 1000, `새 패치가 나오면 그 패치 시작(오전 6시)부터만 모음: ${r3}`);

// 정리: 세트 19가 시작됐다고 치고, 오래된 게임 목록과 세트 18 통계가 지워지는지
await pgl.query("INSERT INTO seen (id, created) VALUES ('KR_old', $1)", [Date.now() - 40 * 86400e3]);
await pgl.query("INSERT INTO t_unit_items (patch, tier, unit, item, n, place_sum) VALUES ('19.1', 'DIAMOND', 'TFT19_X', '', 1, 1)");
await w.setMeta(env, 'tft_set', 19).run();
const cleaned = await w.cleanup(env, Date.now());
const left = async t => Number((await pgl.query(`SELECT COUNT(*) AS n FROM ${t}`)).rows[0].n);
ok(cleaned && await left('t_decks') === 0 && await left('deck_examples') === 0 && await left('t_deck_units') === 0 && await left('t_deck_unit_items') === 0 && await left('t_unit_item_pairs') === 0 && await left('t_unit_items') === 1,
  `세트 바뀌면 지난 세트 정리: 덱 ${await left('t_decks')}, 보드 예시 ${await left('deck_examples')}, 챔피언 아이템(19.1만 남음) ${await left('t_unit_items')}`);
ok(await left('seen') === 3, `30일 지난 게임 기록 삭제: 남은 ${await left('seen')}개`);
ok(!(await w.cleanup(env, Date.now())), '6시간 안에는 다시 정리하지 않음');

// 지난 패치 정리: 새 패치가 나오고 하루 지나면 바로 앞 패치를 지움 (최신 패치는 항상 남김)
{
  await w.setMeta(env, 'tft_set', 18).run();
  await pgl.query("DELETE FROM t_patches"); await pgl.query("DELETE FROM t_unit_items");
  for (const p of ['18.5', '18.5b', '18.5c']) await pgl.query("INSERT INTO t_unit_items (patch, tier, unit, item, n, place_sum) VALUES ($1, 'DIAMOND', 'TFT18_X', '', 1, 1)", [p]);
  for (const p of ['18.5', '18.5b', '18.5c']) await pgl.query("INSERT INTO t_patches (patch, tier, matches, updated) VALUES ($1, 'DIAMOND', 1, 0)", [p]);
  const patchesLeft = async () => (await pgl.query('SELECT DISTINCT patch FROM t_unit_items ORDER BY patch')).rows.map(r => r.patch).join(',');
  const kst = d => Date.parse(d + 'T06:00:00+09:00');
  const run = async now => { await w.setMeta(env, 'cleanup_at', 0).run(); await w.cleanup(env, now); return patchesLeft(); };
  // 18.5c 시작(10/28) 12시간 뒤: 18.5c가 하루 안 됐으니 18.5b는 남고, 18.5(다음 18.5b가 10/23)는 지움
  const a = await run(kst('2026-10-28') + 12 * 3600e3);
  // 18.5c 시작 하루 뒤: 18.5b도 지움
  const b = await run(kst('2026-10-29'));
  // 18.6 처음 등장(일정표에 없음): 처음 본 시각 기준 하루 뒤에 18.5c 지움
  await pgl.query("INSERT INTO t_unit_items (patch, tier, unit, item, n, place_sum) VALUES ('18.6', 'DIAMOND', 'TFT18_X', '', 1, 1)");
  await pgl.query("INSERT INTO t_patches (patch, tier, matches, updated) VALUES ('18.6', 'DIAMOND', 1, 0)");
  const c = await run(kst('2026-11-11'));
  const d = await run(kst('2026-11-12'));
  ok(a === '18.5b,18.5c' && b === '18.5c' && c === '18.5c,18.6' && d === '18.6',
    `지난 패치 정리: 12시간 뒤 ${a} / 하루 뒤 ${b} / 18.6 첫날 ${c} / 18.6 하루 뒤 ${d}`);
}

// 1판짜리 줄 정리: 하루 지난 패치에서 모든 티어 합이 1판인 줄만 지움 (티어 둘에 1판씩 = 2판은 남김), 첫날 패치는 그대로
{
  await pgl.query('DELETE FROM t_deck_unit_items'); await pgl.query('DELETE FROM t_patches');
  await pgl.query("INSERT INTO t_patches (patch, tier, matches, updated) VALUES ('18.6', 'DIAMOND', 1, 0), ('18.6b', 'DIAMOND', 1, 0)");
  const kst = d => Date.parse(d + 'T06:00:00+09:00');
  await w.setMeta(env, 'patch_start:18.6', kst('2026-11-04')).run();
  await w.setMeta(env, 'patch_start:18.6b', kst('2026-11-20')).run();
  const add = (patch, tier, item, n) => pgl.query("INSERT INTO t_deck_unit_items (patch, tier, deck, unit, item, n, place_sum) VALUES ($1, $2, 'D', 'U', $3, $4, 1)", [patch, tier, item, n]);
  await add('18.6', 'DIAMOND', 'one', 1);
  await add('18.6', 'DIAMOND', 'split', 1); await add('18.6', 'MASTER', 'split', 1);
  await add('18.6', 'DIAMOND', 'two', 2);
  await add('18.6b', 'DIAMOND', 'fresh', 1);
  const items = async () => (await pgl.query('SELECT patch, item FROM t_deck_unit_items ORDER BY patch, item, tier')).rows.map(r => r.patch + ':' + r.item).join(',');
  await w.setMeta(env, 'cleanup_at', 0).run(); await w.setMeta(env, 'prune_at', 0).run();
  await w.cleanup(env, kst('2026-11-20') + 3600e3);
  const a = await items();
  await add('18.6', 'DIAMOND', 'one', 1);
  await w.setMeta(env, 'cleanup_at', 0).run();
  await w.cleanup(env, kst('2026-11-20') + 7 * 3600e3);
  const b = await items();
  ok(a === '18.6:split,18.6:split,18.6:two,18.6b:fresh' && b.includes('18.6:one'),
    `1판짜리 줄 정리: ${a} / 하루 안 지나 다시 안 지움: ${b}`);
}

// 빈자리 정리: 일주일에 한 번 VACUUM FULL로 지운 줄 자리를 되돌려받음, 일주일 안에는 다시 안 함
{
  await pgl.query("INSERT INTO t_deck_unit_items (patch, tier, deck, unit, item, n, place_sum) SELECT '18.6', 'DIAMOND', 'V', 'U', 'i' || g, 5, 5 FROM generate_series(1, 20000) g");
  await pgl.query("DELETE FROM t_deck_unit_items WHERE deck = 'V'");
  const size = async () => Number((await pgl.query("SELECT pg_total_relation_size('t_deck_unit_items') AS b")).rows[0].b);
  const before = await size(), t1 = Date.now();
  await w.setMeta(env, 'cleanup_at', 0).run(); await w.setMeta(env, 'vacuum_at', 0).run();
  await w.cleanup(env, t1);
  const after = await size(), at1 = Number(await w.getMeta(env, 'vacuum_at'));
  await w.setMeta(env, 'cleanup_at', 0).run();
  await w.cleanup(env, t1 + 6 * 3600e3);
  const at2 = Number(await w.getMeta(env, 'vacuum_at'));
  ok(after < before / 2 && at1 === t1 && at2 === t1, `빈자리 정리: ${before} → ${after}바이트, 일주일 안에 다시 안 함 (${at1 === t1}, ${at2 === t1})`);
}

// 새 세트(19)가 시작되면: 지난 세트 기록을 바로 지우고, 늦게 받은 18세트 게임은 버리고, 19세트를 보여 줌
{
  for (const t of ['t_patches', 't_decks', 't_deck_units', 't_deck_unit_items', 't_unit_items', 'deck_examples']) await pgl.query(`DELETE FROM ${t}`);
  await w.setMeta(env, 'patch_extra', '[]').run();
  const st = { label: '18.7', set: 18 };
  let agg = new Map();
  w.addMatch(agg, match(101), st);
  await w.save(env, agg, ['KR_101'], Date.now(), st, 'DIAMOND');
  const before = (await pgl.query('SELECT DISTINCT patch FROM t_patches')).rows.map(r => r.patch).join(',');
  agg = new Map();
  const m19 = match(102); m19.info.tft_set_number = 19; m19.info.game_datetime = Date.now();
  w.addMatch(agg, match(103), st); // 바뀌기 전에 같은 회차로 받은 18세트 게임
  w.addMatch(agg, m19, st);
  w.addMatch(agg, match(104), st); // 바뀐 뒤 늦게 받은 18세트 게임 → 버림
  await w.save(env, agg, ['KR_102', 'KR_103', 'KR_104'], Date.now(), st, 'DIAMOND');
  const after = (await pgl.query('SELECT patch, SUM(matches) AS m FROM t_patches GROUP BY patch')).rows.map(r => r.patch + ':' + r.m).join(',');
  const decks = (await pgl.query('SELECT DISTINCT patch FROM t_decks')).rows.map(r => r.patch).join(',');
  const s19 = await read(await w.stats(new URL('https://x/api/stats?type=decks&tiers=DIAMOND&set=19'), env));
  ok(before.startsWith('18.') && after === LAST.patch + ':1' && decks === LAST.patch && s19.patch === LAST.patch && await w.getMeta(env, 'tft_set') === '19',
    `새 세트 시작: 전 ${before} → 후 ${after}, 덱 ${decks}, 화면 패치 ${s19.patch}`);
}

// 19세트 시작 시각이 지나면, 19세트 게임이 아직 없어도 18세트 통계는 안 보여 줌 (주소로 18세트 패치를 골라도)
{
  await pgl.query("DELETE FROM t_patches"); await pgl.query("DELETE FROM t_decks");
  await pgl.query("INSERT INTO t_patches (patch, tier, matches, updated) VALUES ('18.7', 'DIAMOND', 50, 0)");
  const ask = async q => read(await w.stats(new URL('https://x/api/stats?type=decks&tiers=DIAMOND' + q), env));
  const before = await ask('&k=a');
  w.NEXT_SET.from = Date.now() - 1000;
  const after = await ask('&k=b'), picked = await ask('&patch=18.7');
  const em = await read(await w.emblems(new URL('https://x/api/emblems?tiers=DIAMOND&k=c'), env));
  w.NEXT_SET.from = Infinity;
  ok(before.patch === '18.7' && after.patch === null && after.newSet === 19 && picked.patch === null && em.patch === null,
    `19세트 시작 뒤 18세트 숨김: 전 ${before.patch} → 후 ${after.patch} (newSet ${after.newSet}), 주소로 고름 ${picked.patch}, 상징 ${em.patch}`);
}

// 챔피언 특성: 늘 같이 쓰는 챔피언의 시너지는 붙이지 않음.
// 가렌·카이사가 기사(Knight), 오공은 늘 가렌이나 카이사와 같이 나와서 기사가 늘 있지만 오공 특성은 원숭이(Monkey)만.
// 가렌은 기사 상징을 든 판도 있음 (상징은 인원에서 뺌)
{
  await pgl.query('DELETE FROM t_unit_trait_sums'); await pgl.query('DELETE FROM t_unit_pairs');
  // 앞의 새 세트 시험이 세트를 19로 바꿔 둠 → 18세트로 되돌림
  await pgl.query('DELETE FROM t_patches'); await w.setMeta(env, 'tft_set', 18).run();
  const boards = [['G', 'W'], ['K', 'W'], ['G', 'K', 'W'], ['G', 'K']];
  const pick = (b, i) => b.map(c => unit({ G: 'TFT18_Garen', K: 'TFT18_Kaisa', W: 'TFT18_Wukong' }[c], 1, 0, c === 'G' && i % 3 === 0 ? ['TFT18_Knight_Emblem'] : []));
  const ps = { label: '18.5', set: 18 };
  for (let g = 0; g < 6; g++) {
    const agg = new Map();
    w.addMatch(agg, { metadata: { match_id: 'KR_T' + g }, info: {
      queue_id: 1100, tft_set_number: 18, game_datetime: Date.parse('2026-10-30T12:00:00+09:00') + g,
      participants: [1, 2, 3, 4, 5, 6, 7, 8].map(p => {
        const b = boards[p % 4], units = pick(b, p);
        const knights = b.filter(c => c !== 'W').length + (units.some(u => u.itemNames.length) ? 1 : 0);
        const traits = [{ name: 'TFT18_Knight', num_units: knights, style: 1, tier_current: knights >= 2 ? 1 : 0 }];
        if (b.includes('W')) traits.push({ name: 'TFT18_Monkey', num_units: 1, style: 3, tier_current: 1 });
        return { placement: p, level: 8, puuid: 'q' + p, traits, units };
      }),
    } }, ps);
    await w.save(env, agg, ['KR_T' + g], Date.now(), ps, 'DIAMOND');
  }
  const t = (await read(await w.unitCosts(env))).traits;
  ok(JSON.stringify(t.TFT18_Garen) === '["TFT18_Knight"]' && JSON.stringify(t.TFT18_Kaisa) === '["TFT18_Knight"]' && JSON.stringify(t.TFT18_Wukong) === '["TFT18_Monkey"]',
    `늘 같이 쓰는 챔피언 시너지는 안 붙임: 가렌 ${t.TFT18_Garen}, 카이사 ${t.TFT18_Kaisa}, 오공 ${t.TFT18_Wukong}`);
}

// 핫픽스 날짜: 19세트부터 바뀐 패치 노트 모양(<p class="character-ability-title">, JSON "title")과 예전 모양(<h4>) 모두 읽음.
// 19.1c는 일정표에 넣어 둠: 12월 9일 오전 6시부터 끝난 게임은 19.1c
{
  const base = Date.parse('2026-12-02T06:00:00+09:00');
  const kst = ms => new Date(ms + 9 * 3600e3).toISOString().slice(5, 10);
  const newPage = '<div>추가 패치 노트</div><div data-test><p id="character-ability-title" class="character-ability-title">12월 4일</p></div>' +
    '{"fragmentId":"MID-PATCH UPDATES","title":"추가 패치 노트","characters":[{"changes":[{"title":"12월 4일","description":{}},{"title":"12월 9일","description":{}}]}]}';
  const oldPage = '<section id="patch-midpatch-updates"><h4>10월 23일</h4><p>…</p><h4>10월 28일</h4></section>';
  const a = w.hotfixDates(newPage, base).map(kst), b = w.hotfixDates(oldPage, Date.parse('2026-10-21T06:00:00+09:00')).map(kst);
  const at = s => w.patchForTime(Date.parse(s), { label: '19.1', extra: [] });
  ok(a.join() === '12-04,12-09' && b.join() === '10-23,10-28' && w.hotfixDates('<p>없음</p>', base).length === 0 &&
    at('2026-12-03T12:00:00+09:00') === '19.1' && at('2026-12-05T12:00:00+09:00') === '19.1b' && at('2026-12-09T05:59:00+09:00') === '19.1b' && at('2026-12-09T06:00:00+09:00') === '19.1c',
    `핫픽스 날짜: 새 모양 ${a}, 예전 모양 ${b}, 12/3 ${at('2026-12-03T12:00:00+09:00')}, 12/5 ${at('2026-12-05T12:00:00+09:00')}, 12/9 06시 ${at('2026-12-09T06:00:00+09:00')}`);
}

// 19.2로 잘못 올라간 것 바로잡기: 19.2 게임은 19.1c로, 패치 번호는 19.1로, 자동으로 찾은 19.2는 지움 (한 번만)
{
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response('', { status: 404 }); // 19.2 패치 노트 아직 없음
  await pgl.query("INSERT INTO t_patches (patch, tier, matches, updated) VALUES ('19.2', 'DIAMOND', 815, 0)");
  await pgl.query("INSERT INTO t_unit_items (patch, tier, unit, item, n, place_sum) VALUES ('19.2', 'DIAMOND', 'DA_Jinx19', '', 3, 9)");
  await w.setMeta(env, 'tft_patch', '19.2').run();
  await w.setMeta(env, 'patch_extra', JSON.stringify([{ patch: '19.1', from: 1 }, { patch: '19.2', from: 2 }])).run();
  await w.setMeta(env, 'patch_start:19.2', 2).run();
  const fixed = await w.fixWrong192(env), again = await w.fixWrong192(env);
  globalThis.fetch = realFetch;
  const pats = (await pgl.query("SELECT DISTINCT patch FROM t_patches WHERE patch LIKE '19.%' UNION SELECT DISTINCT patch FROM t_unit_items WHERE patch LIKE '19.%'")).rows.map(r => r.patch).sort().join();
  const extra = JSON.parse(await w.getMeta(env, 'patch_extra')).map(e => e.patch).join();
  ok(fixed && !again && pats === '19.1c' && await w.getMeta(env, 'tft_patch') === '19.1' && extra === '19.1' && !(await w.getMeta(env, 'patch_start:19.2')),
    `19.2 바로잡기: 기록 패치 ${pats}, 패치 번호 ${await w.getMeta(env, 'tft_patch')}, 자동 패치 ${extra}, 두 번째는 안 함 ${!again}`);
}
