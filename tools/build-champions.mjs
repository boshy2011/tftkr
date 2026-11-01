// 챔피언 설명 데이터 만들기: Community Dragon의 한국어 TFT 데이터에서 현재 세트 챔피언의
// 스킬 이름·설명, 특성, 기본 능력치를 뽑아 public/champions.json 으로 저장.
// 새 세트가 나오면 SET 숫자를 바꿔서 다시 실행.
//   node tools/build-champions.mjs
import { writeFileSync } from 'node:fs';

const SET = 18;
const SRC = 'https://raw.communitydragon.org/latest/cdragon/tft/ko_kr.json';
const ICON_BASE = 'https://raw.communitydragon.org/latest/game/';

const data = await fetch(SRC).then(r => r.json());
const set = data.setData.find(s => s.number === SET && s.mutator === `TFTSet${SET}`);
if (!set) throw new Error(`세트 ${SET} 데이터를 찾지 못했어요`);

// 게임 기록의 챔피언 id(TFT18_Amumu)와 이 데이터의 id(DA_Amumu18, DA_18_Akali_AD)를 같은 열쇠로 맞춤 → "amumu", "akali"
const key = id => id.replace(/^(DA|TFT\d*)_/, '').replace(new RegExp(SET, 'g'), '').replace(/_(AD|AP|Base)$/, '').replace(/_/g, '').toLowerCase();

// 스킬 설명: 수치는 데이터에 대부분 빠져 있어서 @변수@ 자리는 {?} 로 남겨 화면에서 작게 표시
function cleanDesc(desc, vars = []) {
  const byName = Object.fromEntries(vars.map(v => [v.name.toLowerCase(), v.value]));
  return String(desc || '')
    .replace(/@([A-Za-z0-9_.]+)(\*100)?@/g, (_, name, pct) => {
      const v = byName[name.toLowerCase()];
      if (!Array.isArray(v)) return '{?}';
      // 별 1·2·3성 값 (배열 1~3번째)
      const nums = v.slice(1, 4).map(n => Math.round((pct ? n * 100 : n) * 100) / 100);
      return new Set(nums).size === 1 ? String(nums[0]) : nums.join('/');
    })
    .replace(/%i:[^%]+%/g, '')
    .replace(/\r?\\n|\r?\n/g, '\n')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<Rules>/gi, '\n※ ')
    .replace(/<[^>]+>/g, '')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

const champions = {};
for (const c of set.champions) {
  if (!c.traits || !c.traits.length || !c.cost || c.cost > 7) continue;
  const k = key(c.apiName);
  if (champions[k]) continue;
  const s = c.stats || {};
  const ab = c.ability || {};
  champions[k] = {
    name: c.name,
    cost: c.cost,
    traits: c.traits,
    ability: {
      name: ab.name || '',
      desc: cleanDesc(ab.desc, ab.variables),
      icon: ab.icon && ab.icon !== 'None' ? ICON_BASE + ab.icon.toLowerCase().replace(/\.(tex|dds)$/, '.png') : '',
    },
    stats: {
      hp: s.hp, ad: s.damage, armor: s.armor, mr: s.magicResist,
      as: s.attackSpeed && Math.round(s.attackSpeed * 100) / 100, range: s.range,
      mana: s.mana, startMana: s.initialMana,
    },
  };
}

const out = new URL('../public/champions.json', import.meta.url);
writeFileSync(out, JSON.stringify({ set: SET, updated: new Date().toISOString().slice(0, 10), champions }));
console.log(`세트 ${SET}: 챔피언 ${Object.keys(champions).length}명`);
