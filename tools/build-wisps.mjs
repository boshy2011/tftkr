// 수호령 도감 데이터 만들기: Community Dragon의 한국어 TFT 데이터에서 세트 18 수호령만 뽑아
// public/wisps.json 으로 저장. 수호령은 Riot 게임 기록에 남지 않아서 성적 대신 목록과 설명만 보여 줌.
//   node tools/build-wisps.mjs
import { writeFileSync } from 'node:fs';

const SET = 18;
const SRC = 'https://raw.communitydragon.org/latest/cdragon/tft/ko_kr.json';
const ICON_BASE = 'https://raw.communitydragon.org/latest/game/';
// 수호령은 세트 18 기계장치 아이콘(zaps/wands)을 쓰는 아이템으로 들어 있음 (세트 18 데이터로 확인함)
const IS_WISP_ICON = /zaps\/wands\//i;

const data = await fetch(SRC).then(r => r.json());
const set = data.setData.find(s => s.number === SET && s.mutator === `TFTSet${SET}`);
if (!set) throw new Error(`세트 ${SET} 데이터를 찾지 못했어요`);
const inSet = new Set(set.items || []);

// 설명 속 @변수@ 를 실제 숫자로 바꾸고, 게임 전용 표시는 지움 (build-augments.mjs 와 같은 방식)
function fnv1a(s) {
  let h = 0x811c9dc5;
  for (const c of s.toLowerCase()) { h ^= c.charCodeAt(0); h = Math.imul(h, 0x01000193) >>> 0; }
  return h.toString(16).padStart(8, '0');
}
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

// 같은 이름의 수호령은 일반 / 강화(…Upgrade) / 프리즘(…Prismatic) 판으로 묶음
const kindOf = id => /Prismatic/i.test(id) ? 'prismatic' : /Upgrade/i.test(id) ? 'upgrade' : 'base';
const byName = new Map();
for (const it of data.items) {
  if (!it.apiName.startsWith('DA_') || !inSet.has(it.apiName) || !IS_WISP_ICON.test(it.icon || '') || !it.name) continue;
  const name = cleanDesc(it.name, it.effects);
  const w = byName.get(name) || { name, icon: ICON_BASE + it.icon.toLowerCase().replace(/\.tex$/, '.png') };
  w[kindOf(it.apiName)] = { id: it.apiName, desc: cleanDesc(it.desc, it.effects) };
  byName.set(name, w);
}
const wisps = [...byName.values()].filter(w => w.base || w.upgrade || w.prismatic)
  .sort((x, y) => x.name.localeCompare(y.name, 'ko'));

const out = new URL('../public/wisps.json', import.meta.url);
writeFileSync(out, JSON.stringify({ set: SET, updated: new Date().toISOString().slice(0, 10), wisps }));
const n = k => wisps.filter(w => w[k]).length;
console.log(`세트 ${SET} 수호령 ${wisps.length}종: 일반 ${n('base')}, 강화 ${n('upgrade')}, 프리즘 ${n('prismatic')}`);
