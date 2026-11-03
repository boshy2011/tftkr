// 형태가 여러 개인 챔피언(럭스) 수집용 데이터 만들기: Community Dragon 데이터에서
// 형태별 id와 그 형태의 특성, 그 특성을 가진 다른 챔피언, 그 특성 상징을 뽑아 src/unit-forms.js 로 저장.
// 게임 기록에는 럭스가 형태 없이(DA_Lux18_Base) 와서, 수집할 때 켜진 시너지로 형태를 정함.
// 새 세트가 나오면 SET 숫자를 바꿔서 다시 실행.
//   node tools/build-unit-forms.mjs
import { writeFileSync } from 'node:fs';

const SET = 18;
const SRC = 'https://raw.communitydragon.org/latest/cdragon/tft/ko_kr.json';

const data = await fetch(SRC).then(r => r.json());
const set = data.setData.find(s => s.number === SET && s.mutator === `TFTSet${SET}`);
if (!set) throw new Error(`세트 ${SET} 데이터를 찾지 못했어요`);

const traitId = Object.fromEntries(set.traits.map(t => [t.name, t.apiName]));
const champs = set.champions.filter(c => c.traits && c.traits.length && c.cost && c.cost <= 7);

// 기본 형태(이름 "럭스")와 형태들(이름 "럭스 (지옥불)"): 형태에만 있는 특성 → 형태 id
const forms = {};
for (const base of champs) {
  const list = champs.filter(c => c !== base && c.name.startsWith(base.name + ' ('));
  if (!list.length) continue;
  forms[base.apiName] = {};
  for (const f of list) {
    const extra = f.traits.filter(t => !base.traits.includes(t));
    if (extra.length === 1 && traitId[extra[0]]) forms[base.apiName][traitId[extra[0]]] = f.apiName;
  }
}
const formTraits = new Set(Object.values(forms).flatMap(f => Object.keys(f)));
const formIds = new Set(Object.values(forms).flatMap(f => Object.values(f)));

// 다른 챔피언이 원래 가진 형태 특성 (형태 챔피언 자신은 빼고)
const unitTraits = {};
for (const c of champs) {
  if (forms[c.apiName] || formIds.has(c.apiName)) continue;
  const ts = c.traits.map(t => traitId[t]).filter(t => formTraits.has(t));
  if (ts.length) unitTraits[c.apiName] = ts;
}

// 형태 특성 상징 (이름 "지옥불 상징" → 지옥불)
const emblems = {};
for (const it of data.items || []) {
  const m = /^(.+) 상징$/.exec(it.name || '');
  if (m && /Emblem/.test(it.apiName || '') && formTraits.has(traitId[m[1]])) emblems[it.apiName] = traitId[m[1]];
}

const out = new URL('../src/unit-forms.js', import.meta.url);
writeFileSync(out, `// tools/build-unit-forms.mjs 로 만든 파일 (세트 ${SET}). 직접 고치지 말고 다시 실행.
export const UNIT_FORMS = ${JSON.stringify(forms)};
export const FORM_UNIT_TRAITS = ${JSON.stringify(unitTraits)};
export const FORM_EMBLEMS = ${JSON.stringify(emblems)};
`);
console.log(`세트 ${SET}: 형태 챔피언 ${Object.keys(forms).length}명, 형태 ${formIds.size}개, 상징 ${Object.keys(emblems).length}개`);
