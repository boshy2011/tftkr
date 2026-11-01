// 증강 도감 데이터 만들기: Community Dragon의 한국어 TFT 데이터에서 현재 세트 증강만 뽑아
// public/augments.json 으로 저장. 새 세트가 나오면 SET 숫자를 바꿔서 다시 실행.
//   node tools/build-augments.mjs
import { writeFileSync } from 'node:fs';

const SET = 18;
const SRC = 'https://raw.communitydragon.org/latest/cdragon/tft/ko_kr.json';
const ICON_BASE = 'https://raw.communitydragon.org/latest/game/';
// Community Dragon 태그 값으로 증강 등급 구분 (세트 18 데이터로 확인함)
const TIER_TAGS = { '{d11fd6d5}': 1, '{ce1fd21c}': 2, '{cf1fd3af}': 3 };

const data = await fetch(SRC).then(r => r.json());
const set = data.setData.find(s => s.number === SET && s.mutator === `TFTSet${SET}`);
if (!set) throw new Error(`세트 ${SET} 데이터를 찾지 못했어요`);
const byId = Object.fromEntries(data.items.map(i => [i.apiName, i]));

// Community Dragon의 세트 증강 목록에는 예전 세트 증강(TFT6_, TFT_Augment_ 등)과 지금 세트용 사본(DA_)이 섞여 있음.
// 지금 세트에서 실제로 쓰는 건 DA_ 증강이고, 그중 Riot 공식 Data Dragon 목록에도 있는 것만 남김
const ddVersion = (await fetch('https://ddragon.leagueoflegends.com/api/versions.json').then(r => r.json()))[0];
const official = new Set(Object.values((await fetch(`https://ddragon.leagueoflegends.com/cdn/${ddVersion}/data/ko_KR/tft-augments.json`).then(r => r.json())).data).map(a => a.id));
const inThisSet = id => id.startsWith('DA_') && official.has(id);

// 일부 숫자는 이름 대신 {해시}로 들어 있음 (게임 파일의 FNV-1a 32비트 해시, 소문자 기준)
function fnv1a(s) {
  let h = 0x811c9dc5;
  for (const c of s.toLowerCase()) { h ^= c.charCodeAt(0); h = Math.imul(h, 0x01000193) >>> 0; }
  return h.toString(16).padStart(8, '0');
}

// 설명 속 @변수@ 를 실제 숫자로 바꾸고, 게임 전용 표시는 지움
function cleanDesc(desc, effects = {}) {
  const lower = Object.fromEntries(Object.entries(effects).map(([k, v]) => [k.toLowerCase(), v]));
  return String(desc || '')
    .replace(/@([A-Za-z0-9_]+)(\*100)?@/g, (_, name, pct) => {
      const v = name.toLowerCase() in lower ? lower[name.toLowerCase()] : lower['{' + fnv1a(name) + '}'];
      if (typeof v !== 'number') return '?';
      const n = pct ? v * 100 : v;
      return String(Math.round(n * 100) / 100);
    })
    .replace(/@TFTUnitProperty[^@\n]*@?/g, '')
    .replace(/%i:[^%]+%/g, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

const seen = new Set();
const augments = [];
for (const id of set.augments) {
  const a = byId[id];
  const tier = a && (a.tags || []).map(t => TIER_TAGS[t]).find(Boolean);
  if (!a || !tier || !a.name || !inThisSet(id) || seen.has(a.name + tier)) continue;
  seen.add(a.name + tier);
  augments.push({
    id,
    name: cleanDesc(a.name, a.effects),
    tier,
    desc: cleanDesc(a.desc, a.effects),
    icon: a.icon ? ICON_BASE + a.icon.toLowerCase().replace(/\.tex$/, '.png') : '',
  });
}
augments.sort((x, y) => x.tier - y.tier || x.name.localeCompare(y.name, 'ko'));

const out = new URL('../public/augments.json', import.meta.url);
writeFileSync(out, JSON.stringify({ set: SET, updated: new Date().toISOString().slice(0, 10), augments }));
const count = t => augments.filter(a => a.tier === t).length;
console.log(`세트 ${SET}: 실버 ${count(1)}, 골드 ${count(2)}, 프리즘 ${count(3)} (총 ${augments.length})`);
