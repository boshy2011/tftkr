// 전적검색 + 덱·챔피언·아이템 순위 화면
// 데이터: 우리 서버(/api/...)와 Riot 공개 게임 데이터(Data Dragon: 이름·아이콘)
(function () {
  const API = (window.TFT_API || '').replace(/\/$/, '');
  const DD = 'https://ddragon.leagueoflegends.com';
  const CDRAGON = 'https://raw.communitydragon.org/latest/game/assets/characters/';
  const FALLBACK = {};
  const $ = id => document.getElementById(id);
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  // 한글 자판으로 칠 것을 영어 자판으로 친 검색어 → 한글 (qpdlrk → 베이가). 두벌식 자판 기준
  const KEY_JAMO = { q: 'ㅂ', w: 'ㅈ', e: 'ㄷ', r: 'ㄱ', t: 'ㅅ', y: 'ㅛ', u: 'ㅕ', i: 'ㅑ', o: 'ㅐ', p: 'ㅔ', a: 'ㅁ', s: 'ㄴ', d: 'ㅇ', f: 'ㄹ', g: 'ㅎ',
    h: 'ㅗ', j: 'ㅓ', k: 'ㅏ', l: 'ㅣ', z: 'ㅋ', x: 'ㅌ', c: 'ㅊ', v: 'ㅍ', b: 'ㅠ', n: 'ㅜ', m: 'ㅡ', Q: 'ㅃ', W: 'ㅉ', E: 'ㄸ', R: 'ㄲ', T: 'ㅆ', O: 'ㅒ', P: 'ㅖ' };
  const CHO = 'ㄱㄲㄴㄷㄸㄹㅁㅂㅃㅅㅆㅇㅈㅉㅊㅋㅌㅍㅎ', JUNG = 'ㅏㅐㅑㅒㅓㅔㅕㅖㅗㅘㅙㅚㅛㅜㅝㅞㅟㅠㅡㅢㅣ';
  const JONG = ['', 'ㄱ', 'ㄲ', 'ㄳ', 'ㄴ', 'ㄵ', 'ㄶ', 'ㄷ', 'ㄹ', 'ㄺ', 'ㄻ', 'ㄼ', 'ㄽ', 'ㄾ', 'ㄿ', 'ㅀ', 'ㅁ', 'ㅂ', 'ㅄ', 'ㅅ', 'ㅆ', 'ㅇ', 'ㅈ', 'ㅊ', 'ㅋ', 'ㅌ', 'ㅍ', 'ㅎ'];
  const VOWEL2 = { 'ㅗㅏ': 'ㅘ', 'ㅗㅐ': 'ㅙ', 'ㅗㅣ': 'ㅚ', 'ㅜㅓ': 'ㅝ', 'ㅜㅔ': 'ㅞ', 'ㅜㅣ': 'ㅟ', 'ㅡㅣ': 'ㅢ' };
  const FINAL2 = { 'ㄱㅅ': 'ㄳ', 'ㄴㅈ': 'ㄵ', 'ㄴㅎ': 'ㄶ', 'ㄹㄱ': 'ㄺ', 'ㄹㅁ': 'ㄻ', 'ㄹㅂ': 'ㄼ', 'ㄹㅅ': 'ㄽ', 'ㄹㅌ': 'ㄾ', 'ㄹㅍ': 'ㄿ', 'ㄹㅎ': 'ㅀ', 'ㅂㅅ': 'ㅄ' };
  function engToKor(s) {
    let out = '', cho = '', jung = '', jong = '';
    const flush = () => {
      out += cho && jung ? String.fromCharCode(0xAC00 + (CHO.indexOf(cho) * 21 + JUNG.indexOf(jung)) * 28 + JONG.indexOf(jong)) : cho + jung + jong;
      cho = jung = jong = '';
    };
    for (const ch of s) {
      const c = KEY_JAMO[ch] || KEY_JAMO[ch.toLowerCase()];
      if (!c) { flush(); out += ch; continue; }
      if (JUNG.includes(c)) {
        if (cho && !jung) jung = c;
        else if (jung && !jong && VOWEL2[jung + c]) jung = VOWEL2[jung + c];
        else if (jong) {
          // 받침이 다음 글자의 첫소리로 넘어감 (겹받침이면 뒤 자음만)
          const pair = Object.keys(FINAL2).find(k => FINAL2[k] === jong);
          const next = pair ? pair[1] : jong;
          jong = pair ? pair[0] : '';
          flush();
          cho = next; jung = c;
        } else { flush(); jung = c; }
      } else if (cho && jung && !jong && JONG.includes(c)) jong = c;
      else if (jong && FINAL2[jong + c]) jong = FINAL2[jong + c];
      else { flush(); cho = c; }
    }
    flush();
    return out;
  }
  // 아이템 줄임말 (검색에 같이 씀). 찬란한 아이템은 앞에 '찬'을 붙여도 찾음: 찬블루, 찬구인수
  const ITEM_ALIASES = {
    '거인 학살자': '거학',
    '거인의 결의': '거결',
    '공허의 지팡이': '공지 보이드 마깍 마깎 스태틱',
    '굳건한 심장': '굳심',
    '덤불 조끼': '덤조',
    '도적의 장갑': '도장',
    '라바돈의 죽음모자': '라죽모 데켑 대캡 데캡 대켑 데스켑 대스캡 데스캡 대스켑',
    '마법공학 총검': '총검',
    '모렐로노미콘': '모렐 모렐로',
    '무한의 대검': '인피 무대',
    '밤의 끝자락': '밤끝',
    '보석 건틀릿': '보건',
    '붉은 덩굴정령': '레드',
    '쇼진의 창': '쇼진',
    '수호자의 맹세': '수맹 수멩',
    '스테락의 도전': '스테락 스태락',
    '용의 발톱': '용발',
    '이온 충격기': '마깍 마깎',
    '저녁갑주': '저갑 갑주 방깍 방깎',
    '적응형 투구': '적투',
    '정령의 형상': '형상 구원',
    '정의의 손길': '정손',
    '죽음의 검': '죽검',
    '최후의 속삭임': '라위 방깍 방깎',
    '크라운가드': '크가',
    '크라켄의 분노': '크라켄',
    '타격대의 철퇴': '타격대 방파',
    '태양불꽃 망토': '태불망 치감',
    '푸른 파수꾼': '블루',
    '피바라기': '피바',
    // 유물
    '새벽심장': '새심',
    '라이트실드 문장': '라실문',
    '역병의 보석': '역보',
    '고속 연사포': '고연포',
    '생선대가리': '생대',
    '방한장갑': '방장',
    '마법사의 최후': '마최',
    '추적자의 팔목 보호대': '추팔보',
    '거물의 갑옷': '거갑',
    '황금 징수의 총': '징총',
    '황혼의 방패': '황방',
    '새벽의 방패': '새방',
    '무한한 삼위일체': '트포',
    '도박꾼의 칼날': '도칼',
    '거대한 히드라': '거드라',
  };
  function itemSearchText(name) {
    const base = String(name || '').replace(/^찬란한\s*/, '');
    // 줄임말 표는 띄어쓰기와 상관없이 찾음 (방한 장갑 = 방한장갑)
    const key = Object.keys(ITEM_ALIASES).find(k => k.replace(/\s+/g, '') === base.replace(/\s+/g, ''));
    const words = (key ? ITEM_ALIASES[key] : '').split(' ').filter(Boolean);
    return base === name ? [name, ...words].join(' ') : [name, '찬' + base, ...words, ...words.map(w => '찬' + w)].join(' ');
  }
  // 챔피언 줄임말 (검색에 같이 씀). 키는 띄어쓰기 없이
  const CHAMP_ALIASES = {
    '파수꾼': '감시자', '심술두꺼비': '심두', '어스름늑대': '늑구', '워윅': '늑구', '케이틀린': '케틀', '마스터이': '마이',
    '트리스타나': '트타 트리', '덩굴정령': '덩정 덩구리', '드레이븐': '드븐', '마오카이': '마카오이',
  };
  const champSearchText = name => [name, CHAMP_ALIASES[String(name || '').replace(/\s+/g, '')] || ''].join(' ');
  // ㅔ·ㅐ(ㅖ·ㅒ, ㅞ·ㅙ)는 헷갈려 쓰는 경우가 많아 같은 글자로 봄: 엘리스 = 앨리스
  const VOWEL_SAME = { 1: 5, 3: 7, 10: 15 };
  const sameVowel = s => s.replace(/[가-힣ㅐㅒㅙ]/g, ch => {
    if (ch === 'ㅐ') return 'ㅔ';
    if (ch === 'ㅒ') return 'ㅖ';
    if (ch === 'ㅙ') return 'ㅞ';
    const i = ch.charCodeAt(0) - 0xAC00, jung = Math.floor(i % 588 / 28);
    return VOWEL_SAME[jung] ? String.fromCharCode(ch.charCodeAt(0) + (VOWEL_SAME[jung] - jung) * 28) : ch;
  });
  // 검색: 띄어쓰기는 무시하고, 영어 자판으로 친 한글(qpdlrk)도 찾음. 마지막 받침은 다음 글자 첫소리일 수 있어서(qpdlr → 베익/베이) 빼고도 찾음
  function searchHit(text, q) {
    const norm = x => sameVowel(String(x || '').toLowerCase().replace(/\s+/g, ''));
    const query = String(q || '').trim();
    if (!query) return true;
    const t = norm(text), tries = [norm(query)];
    if (/[a-z]/i.test(query)) {
      const kor = sameVowel(engToKor(query.replace(/\s+/g, '')));
      tries.push(kor);
      const last = kor.charCodeAt(kor.length - 1) - 0xAC00;
      if (last >= 0 && last < 11172 && last % 28) tries.push(kor.slice(0, -1) + String.fromCharCode(0xAC00 + last - last % 28));
    }
    // 마지막 글자에 받침이 아직 없으면(치는 중) 받침이 있는 같은 글자도 맞음: 타리 → 타릭
    const hit = x => {
      if (t.includes(x)) return true;
      const last = x.charCodeAt(x.length - 1) - 0xAC00;
      if (!(last >= 0 && last < 11172 && last % 28 === 0)) return false;
      const head = x.slice(0, -1);
      for (let p = t.indexOf(head); p >= 0 && p + head.length < t.length; p = t.indexOf(head, p + 1)) {
        const c = t.charCodeAt(p + head.length) - 0xAC00;
        if (c >= 0 && c < 11172 && c - c % 28 === last) return true;
      }
      return false;
    };
    return tries.some(x => x && hit(x));
  }
  function load(key, fallback) {
    try { const v = localStorage.getItem(key); return v ? JSON.parse(v) : fallback; } catch (e) { return fallback; }
  }
  function save(key, value) {
    try { localStorage.setItem(key, JSON.stringify(value)); } catch (e) {}
  }

  const DEFAULT_TAG = { kr: 'KR1', jp: 'JP1', na: 'NA1', euw: 'EUW' };
  const QUEUES = { 1100: '랭크', 1090: '일반', 1130: '초고속 모드', 1160: '더블 업', 1110: '튜토리얼', 1210: '초고속 모드' };
  const TIERS_KO = {
    IRON: '아이언', BRONZE: '브론즈', SILVER: '실버', GOLD: '골드', PLATINUM: '플래티넘', EMERALD: '에메랄드',
    DIAMOND: '다이아몬드', MASTER: '마스터', GRANDMASTER: '그랜드마스터', CHALLENGER: '챌린저'
  };
  const TIER_COLOR = {
    IRON: '#7a6e69', BRONZE: '#a0715e', SILVER: '#8d9aa5', GOLD: '#c99a3a', PLATINUM: '#3fa39a', EMERALD: '#2e9d5f',
    DIAMOND: '#5a7fe0', MASTER: '#a35bd6', GRANDMASTER: '#d0463c', CHALLENGER: '#e0aa3e'
  };
  const QUEUE_TYPES = { RANKED_TFT: '랭크', RANKED_TFT_DOUBLE_UP: '더블 업', RANKED_TFT_TURBO: '초고속 모드' };
  // Riot 게임 기록의 rarity → 코스트 (세트 18 기준: 0~4가 1~5코스트). 챔피언 데이터의 코스트를 먼저 씀 (costOf)
  const RARITY_COST = { 0: 1, 1: 2, 2: 3, 3: 4, 4: 5, 6: 5 };
  const COST_VAR = c => 'var(--t' + Math.min(5, Math.max(1, c || 1)) + ')';
  // 시너지 단계 색 (Riot 게임 기록의 style 값): 1 브론즈, 2 실버, 3 고유(챔피언 1명 시너지), 4 골드, 5 프리즘
  const PRISM = 'linear-gradient(135deg,#9be7e0,#c7a6f2,#f5c58c)';
  const STYLE_BG = { 1: '#b88a6a', 2: '#b9c4cc', 3: '#e8894a', 4: '#e3b955', 5: PRISM, 6: PRISM };
  const STAR_COLOR = { 1: '#b88a6a', 2: '#b9c4cc', 3: '#e3b955', 4: '#5bd0c4' };

  /* ---------- Riot 공개 데이터: 이름·아이콘 ---------- */
  let ddPromise = null;
  let dd = { v: '', champs: null, items: null, traits: null, augs: null };
  const norm = s => String(s || '').toLowerCase()
    .replace(/\.tft_set\d+.*$/, '').replace(/\.png$/, '').replace(/_splash.*$/, '').replace(/_square.*$/, '')
    .replace(/^(tft\d+|tftevent\w*?|da)_(\d+_)?/, '').replace(/([a-z])\d+(_|$)/, '$1$2');
  const pretty = id => String(id || '').replace(/^(TFT\d*|DA)_(\d+_)?(Item_)?/i, '').replace(/([a-z])([A-Z])/g, '$1 $2').replace(/_/g, ' ');

  function buildIndex(data, kind) {
    const exact = {}, loose = {};
    const entries = Object.keys(data || {}).map(path => {
      const e = data[path];
      const m = /TFTSet(\d+)/i.exec(path) || /(\d+)/.exec(e.id || '');
      return { e, set: m ? Number(m[1]) : 0 };
    });
    entries.forEach(({ e, set }) => {
      const entry = { name: e.name, img: DD + '/cdn/' + dd.v + '/img/' + kind + '/' + e.image.full, cost: e.cost || e.tier, set };
      // 챔피언 그림: Data Dragon 그림은 1024px 원화(약 450KB)라 화면이 버벅여서,
      // Community Dragon의 128px 아이콘을 먼저 쓰고 없으면 원화로 대신함
      const base = /^(TFT\d+_[A-Za-z0-9]+)/.exec(String(e.image.full).replace(/_splash.*$/i, ''));
      if (kind === 'tft-champion' && base) {
        const small = CDRAGON + base[1].toLowerCase() + '/' + base[1].toLowerCase() + '_square.png';
        FALLBACK[small] = entry.img;
        entry.img = small;
      }
      exact[e.id] = entry;
      exact[String(e.id).toLowerCase()] = entry;
      const k = norm(e.image.full);
      if (k && (!loose[k] || loose[k].set < set)) loose[k] = entry;
    });
    entries.forEach(({ e, set }) => {
      const k = norm(e.id);
      if (k && (!loose[k] || loose[k].set <= set)) loose[k] = exact[e.id];
    });
    return { exact, loose };
  }
  function lookup(index, id) {
    const hit = index && (index.exact[id] || index.exact[String(id).toLowerCase()] || index.loose[norm(id)]);
    return hit || { name: pretty(id), img: '', cost: 0 };
  }
  function loadDD() {
    if (ddPromise) return ddPromise;
    ddPromise = (async () => {
      try {
        dd.v = (await fetch(DD + '/api/versions.json').then(r => r.json()))[0];
        const get = f => fetch(DD + '/cdn/' + dd.v + '/data/ko_KR/' + f).then(r => r.json()).then(j => j.data).catch(() => ({}));
        const [c, i, t, a] = await Promise.all([get('tft-champion.json'), get('tft-item.json'), get('tft-trait.json'), get('tft-augments.json')]);
        dd.champs = buildIndex(c, 'tft-champion');
        dd.items = buildIndex(i, 'tft-item');
        dd.traits = buildIndex(t, 'tft-trait');
        dd.augs = buildIndex(a, 'tft-augment');
      } catch (e) { /* 이름 데이터가 없으면 영어 ID로 표시 */ }
    })();
    return ddPromise;
  }
  // 챔피언 스킬·능력치 (tools/build-champions.mjs 로 만든 champions.json). 열쇠는 "TFT18_Amumu" → "amumu"
  let champInfo = {}, champInfoPromise = null;
  function loadChampInfo() {
    if (!champInfoPromise) {
      champInfoPromise = fetch((API || '') + '/champions.json').then(r => r.json())
        .then(j => {
          champInfo = j.champions || {};
          // 형태 이름은 붙여서 "럭스(지옥불)"
          Object.values(champInfo).forEach(c => { if (c.name) c.name = c.name.replace(' (', '('); });
        }).catch(() => {});
    }
    return champInfoPromise;
  }
  const champKey = id => String(id).replace(/^(DA|TFT\d*)_/, '').replace(/\d+/g, '').replace(/_(AD|AP|Base)$/, '').replace(/_/g, '').toLowerCase();
  const champ = id => lookup(dd.champs, id);
  // 코스트: 챔피언 데이터 → 게임 기록의 rarity → Data Dragon 순서
  const costOf = (id, rarity) => (champInfo[champKey(id)] || {}).cost || RARITY_COST[rarity] || champ(id).cost || 1;
  const item = id => lookup(dd.items, id);
  const trait = id => lookup(dd.traits, id);
  const augment = id => lookup(dd.augs, id);
  // 그림이 안 열리면 대신할 그림이 있으면 그걸로, 없으면 숨김
  const onErr = src => FALLBACK[src]
    ? ' data-fb="' + esc(FALLBACK[src]) + '" onerror="if(this.dataset.fb){this.src=this.dataset.fb;this.dataset.fb=\'\'}else{this.style.visibility=\'hidden\'}"'
    : ' onerror="this.style.visibility=\'hidden\'"';
  const img = (src, cls, alt, style) => src
    ? '<img class="' + (cls || '') + '" src="' + esc(src) + '" alt="' + esc(alt) + '" title="' + esc(alt) + '" loading="lazy" decoding="async"' + (style ? ' style="' + style + '"' : '') + onErr(src) + '>'
    : '<span class="' + (cls || '') + '" title="' + esc(alt) + '" style="display:inline-grid;place-items:center;font-size:10px;' + (style || '') + '">' + esc(String(alt).slice(0, 2)) + '</span>';

  /* ---------- 서버 호출 ---------- */
  async function api(path, init) {
    let res;
    try { res = await fetch(API + path, init); } catch (e) { throw { code: 'offline' }; }
    let body = null;
    try { body = await res.json(); } catch (e) { throw { code: 'offline' }; }
    if (!res.ok || body.error) throw { code: body.error || 'server' };
    return body;
  }
  const ERR = {
    offline: ['서버에 연결되지 않았어요', '이 화면 파일만 열었거나 서버가 아직 배포되지 않았어요. 배포한 사이트 주소로 접속해 주세요.'],
    not_found: ['그 Riot ID를 찾지 못했어요', '닉네임과 #태그, 서버(KR/JP/NA/EUW)를 다시 확인해 주세요.'],
    rate_limited: ['요청이 너무 많아요', '잠시 후 다시 검색해 주세요.'],
    bad_key: ['서버의 Riot API 키가 만료됐거나 잘못됐어요', '개발용 키는 24시간마다 새로 받아 넣어야 해요.'],
    no_key: ['서버에 Riot API 키가 없어요', '설정 안내의 키 넣기 단계를 진행해 주세요.'],
    bad_query: ['검색어가 올바르지 않아요', '닉네임#태그 형식으로 입력해 주세요.'],
  };
  function errorBox(code, extraHtml) {
    const e = ERR[code] || ['문제가 생겼어요', '잠시 후 다시 시도해 주세요.'];
    return '<div class="state"><b>' + e[0] + '</b><span>' + e[1] + '</span>' + (extraHtml || '') + '</div>';
  }
  function ago(ms) {
    const m = Math.round((Date.now() - ms) / 60000);
    if (m < 1) return '방금';
    if (m < 60) return m + '분 전';
    const h = Math.round(m / 60);
    if (h < 24) return h + '시간 전';
    return Math.round(h / 24) + '일 전';
  }
  const mmss = s => Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
  // 정확한 시각: "11월 2일 (월) 오후 3:24" (올해가 아니면 연도도)
  function whenExact(t) {
    const d = new Date(t), now = new Date();
    const o = { month: 'long', day: 'numeric', weekday: 'short', hour: 'numeric', minute: '2-digit' };
    if (d.getFullYear() !== now.getFullYear()) o.year = 'numeric';
    return d.toLocaleString('ko-KR', o);
  }
  // 게임 카드의 "N시간 전"에 마우스를 올리면(휴대폰은 누르면) 정확한 시각이 말풍선으로 뜸 (CSS .m-when)

  /* ---------- 전적검색 ---------- */
  let recent = load('tft.recent', []);
  $('q-region').value = load('tft.region', 'kr');

  function parseId(text, region) {
    const t = (text || '').trim();
    const cut = t.lastIndexOf('#');
    const name = (cut >= 0 ? t.slice(0, cut) : t).trim();
    const tag = (cut >= 0 ? t.slice(cut + 1).trim() : '') || DEFAULT_TAG[region] || 'KR1';
    return { name, tag };
  }
  // 전적 주소 (/player/kr/닉네임%23태그). 메뉴처럼 페이지를 새로 불러오며 이동함
  const playerPath = (region, name, tag) => '/player/' + region + '/' + encodeURIComponent(name + '#' + tag);

  $('q-form').addEventListener('submit', e => {
    e.preventDefault();
    const region = $('q-region').value;
    const { name, tag } = parseId($('q-name').value, region);
    if (!name) { $('q-msg').textContent = '닉네임을 입력해 주세요. 예: 닉네임#KR1'; return; }
    save('tft.region', region);
    location.href = playerPath(region, name, tag);
  });

  function remember(region, name, tag) {
    const id = name + '#' + tag;
    recent = [{ id, region }].concat(recent.filter(x => !(x.id === id && x.region === region))).slice(0, 8);
    save('tft.recent', recent);
    renderRecent();
  }
  function renderRecent() {
    const box = $('q-recent');
    box.innerHTML = '';
    if (!recent.length) return;
    box.append('최근 검색');
    recent.forEach(r => {
      const wrap = document.createElement('span');
      wrap.className = 'chip';
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = r.id + (r.region !== 'kr' ? ' (' + r.region.toUpperCase() + ')' : '');
      b.addEventListener('click', () => {
        const p = parseId(r.id, r.region);
        location.href = playerPath(r.region, p.name, p.tag);
      });
      // 이 기록만 지우기
      const x = document.createElement('button');
      x.type = 'button'; x.className = 'del'; x.textContent = '×';
      x.title = '이 기록 지우기'; x.setAttribute('aria-label', r.id + ' 기록 지우기');
      x.addEventListener('click', () => {
        recent = recent.filter(o => !(o.id === r.id && o.region === r.region));
        save('tft.recent', recent); renderRecent();
      });
      wrap.append(b, x);
      box.appendChild(wrap);
    });
    const c = document.createElement('button');
    c.type = 'button'; c.className = 'clear'; c.textContent = '기록 지우기';
    c.addEventListener('click', () => { recent = []; save('tft.recent', recent); renderRecent(); });
    box.appendChild(c);
  }
  renderRecent();

  let playerState = null;
  async function showPlayer(region, idText) {
    const { name, tag } = parseId(idText, region);
    const body = $('p-body');
    $('q-name').value = name + '#' + tag;
    $('q-region').value = region;
    if (!name) { body.innerHTML = errorBox('bad_query'); return; }
    body.innerHTML = '<div class="state"><b>' + esc(name) + '#' + esc(tag) + '</b><span>전적을 불러오는 중…</span></div>';
    const key = region + '/' + name + '#' + tag;
    playerState = { key, region, matches: [], start: 0, queue: 'all' };
    try {
      const [data] = await Promise.all([
        api('/api/player?region=' + region + '&name=' + encodeURIComponent(name) + '&tag=' + encodeURIComponent(tag) + '&count=20'),
        loadDD(),
        loadChampInfo()
      ]);
      if (!playerState || playerState.key !== key) return;
      playerState.data = data;
      playerState.matches = data.matches;
      playerState.more = data.more;
      playerState.missing = data.missing || 0;
      playerState.at = Date.now();
      remember(region, data.account.name, data.account.tag);
      renderPlayer();
      loadLobbyRanks();
    } catch (e) {
      if (!playerState || playerState.key !== key) return;
      body.innerHTML = errorBox(e.code);
    }
  }

  // 전적 갱신: Riot에서 최근 20게임과 랭크를 다시 받아 옴 (브라우저가 1분 동안 같은 답을 쓰지 않게 주소에 시각을 붙임).
  // 수집과 같은 Riot 키를 써서, 한 번 갱신하면 20초 동안은 다시 누를 수 없음
  const REFRESH_GAP = 20e3;
  async function refreshPlayer(btn) {
    const s = playerState;
    if (!s || !s.data || Date.now() - (s.at || 0) < REFRESH_GAP) return;
    btn.disabled = true; btn.textContent = '갱신 중…';
    const a = s.data.account, key = s.key;
    try {
      const data = await api('/api/player?region=' + s.region + '&name=' + encodeURIComponent(a.name) + '&tag=' + encodeURIComponent(a.tag) +
        '&count=20&_=' + Date.now());
      if (!playerState || playerState.key !== key) return;
      Object.assign(s, { data, matches: data.matches, more: data.more, missing: data.missing || 0, at: Date.now() });
      renderPlayer();
      loadLobbyRanks();
    } catch (e) {
      if (!playerState || playerState.key !== key) return;
      btn.disabled = false;
      btn.textContent = e.code === 'rate_limited' ? '요청이 많아요 · 잠시 뒤 다시' : '갱신 실패 · 다시 시도';
    }
  }

  async function loadMore(btn) {
    const s = playerState;
    btn.disabled = true; btn.textContent = '불러오는 중…';
    try {
      const a = s.data.account;
      const data = await api('/api/player?region=' + s.region + '&name=' + encodeURIComponent(a.name) + '&tag=' + encodeURIComponent(a.tag) +
        '&start=' + s.matches.length + '&count=10');
      s.matches = s.matches.concat(data.matches);
      s.more = data.more;
      renderPlayer();
      loadLobbyRanks();
    } catch (e) {
      btn.disabled = false; btn.textContent = '다시 시도';
    }
  }

  // 로비 평균 티어: 같이 한 사람들의 지금 솔로 랭크를 서버에 물어 채움 (Riot은 게임 당시 티어나 MMR을 주지 않음).
  // 서버는 한 번에 20명까지만 새로 조회해서, 남은 사람이 있으면 몇 초 뒤 다시 요청 (최근 게임부터)
  const RANK_SCORE = { IRON: 0, BRONZE: 400, SILVER: 800, GOLD: 1200, PLATINUM: 1600, EMERALD: 2000, DIAMOND: 2400 };
  const DIV_SCORE = { IV: 0, III: 100, II: 200, I: 300 };
  const APEX = 2800;
  const rankScore = r => r.tier in RANK_SCORE ? RANK_SCORE[r.tier] + (DIV_SCORE[r.div] || 0) + Math.min(99, r.lp || 0) : APEX + (r.lp || 0);
  const TIER_SHORT = { IRON: '아이언', BRONZE: '브론즈', SILVER: '실버', GOLD: '골드', PLATINUM: '플래티넘', EMERALD: '에메랄드', DIAMOND: '다이아' };
  // 점수 → "다이아 II" / 마스터 이상은 "마스터+ 350LP" (그마·챌린저 기준 LP는 시즌마다 달라서 하나로 묶음)
  function scoreLabel(x) {
    if (x >= APEX) return { text: '마스터+ ' + Math.round(x - APEX) + 'LP', color: TIER_COLOR.MASTER };
    const t = Object.keys(RANK_SCORE)[Math.min(6, Math.floor(x / 400))];
    const d = Math.min(3, Math.floor((x - RANK_SCORE[t]) / 100));
    return { text: TIER_SHORT[t] + ' ' + ['IV', 'III', 'II', 'I'][d] + ' ' + Math.round(x - RANK_SCORE[t] - d * 100) + 'LP', color: TIER_COLOR[t] };
  }
  const rankText = r => (r.tier in RANK_SCORE ? TIER_SHORT[r.tier] + ' ' + r.div : TIERS_KO[r.tier] || r.tier) + ' ' + r.lp + 'LP';
  // 한 판의 로비 평균 (랭크 있는 사람이 절반 이상 확인됐을 때만)
  function lobbyAvg(m) {
    const ranks = playerState.ranks || {};
    const known = m.players.filter(p => p.puuid in ranks);
    const sc = known.map(p => ranks[p.puuid]).filter(Boolean).map(rankScore);
    if (known.length < m.players.length || sc.length * 2 < m.players.length) return null;
    return sc.reduce((a, b) => a + b, 0) / sc.length;
  }
  // 서버가 모든 사람 합쳐 2분에 40명까지만 새로 조회해서, 기다리라고 하면(waitMs) 그만큼 쉬었다가 이어서 채움 (최대 10분).
  // 갱신·더 보기로 다시 부르면 앞의 반복은 멈추고 새로 시작
  async function loadLobbyRanks() {
    const s = playerState, run = s.rankRun = (s.rankRun || 0) + 1;
    const live = () => playerState === s && s.rankRun === run;
    s.ranks = s.ranks || {};
    s.ranksDone = false;
    const until = Date.now() + 600e3;
    while (Date.now() < until) {
      const want = [...new Set(s.matches.filter(m => m.players.length > 1).flatMap(m => m.players.map(p => p.puuid)))]
        .filter(p => p && !(p in s.ranks)).slice(0, 200);
      if (!want.length) break;
      let res;
      try {
        res = await api('/api/lobby-ranks', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ region: s.region, puuids: want }) });
      } catch (e) { break; }
      if (!live()) return;
      Object.assign(s.ranks, res.ranks);
      paintLobbyRanks();
      if (!res.pending) break;
      await new Promise(r => setTimeout(r, Math.max(3000, Math.min(120e3, res.waitMs || 0))));
      if (!live()) return;
    }
    s.ranksDone = true;
    paintLobbyRanks();
  }
  // 화면을 다시 그리지 않고 로비 평균·로비 목록 티어 칸만 채움 (열어 둔 로비가 닫히지 않게)
  function paintLobbyRanks() {
    const s = playerState, ranks = s.ranks || {}, body = $('p-body');
    if (!body) return;
    body.querySelectorAll('[data-avg]').forEach(el => {
      const m = s.matches.find(x => x.id === el.dataset.avg);
      const x = m && lobbyAvg(m);
      if (x == null) { el.textContent = s.ranksDone ? '' : '로비 확인 중…'; el.style.color = ''; return; }
      const l = scoreLabel(x);
      el.innerHTML = '로비 평균 <b>' + esc(l.text) + '</b>';
      el.style.setProperty('--rc', l.color);
    });
    body.querySelectorAll('[data-rk]').forEach(el => {
      const p = el.dataset.rk;
      if (!(p in ranks)) return;
      const r = ranks[p];
      el.textContent = r ? rankText(r) : '랭크 없음';
      el.style.setProperty('--rc', r ? TIER_COLOR[r.tier] || 'var(--muted)' : 'var(--muted)');
    });
    const sum = $('p-lobby-avg');
    if (sum) {
      const shown = s.matches.filter(m => m.players.length > 1 && (s.queue === 'all' || queueGroup(m.queue) === s.queue));
      const avgs = shown.map(lobbyAvg).filter(x => x != null);
      // 몇 게임 기준인지는 칸 제목 쪽에 붙여서 티어 글자가 한 줄로 보이게
      const n = $('p-lobby-n');
      if (!avgs.length) { sum.textContent = s.ranksDone ? '—' : '확인 중…'; sum.style.color = ''; if (n) n.textContent = ''; return; }
      const l = scoreLabel(avgs.reduce((a, b) => a + b, 0) / avgs.length);
      sum.textContent = l.text;
      sum.style.color = l.color;
      if (n) n.textContent = '· ' + avgs.length + '게임';
    }
  }

  function renderPlayer() {
    const s = playerState, d = s.data, a = d.account;
    const icon = d.summoner && dd.v ? DD + '/cdn/' + dd.v + '/img/profileicon/' + d.summoner.icon + '.png' : '';

    let h = '<div class="profile">' +
      (icon ? '<img class="icon" src="' + icon + '" alt="">' : '') +
      '<div><h1>' + esc(a.name) + ' <small>#' + esc(a.tag) + '</small></h1>' +
      '<div class="sub2">' + s.region.toUpperCase() + (d.summoner ? ' · 레벨 ' + d.summoner.level : '') + '</div></div>' +
      '<div class="p-refresh"><button class="btn" type="button" id="p-refresh"><span aria-hidden="true">↻</span> 전적 갱신</button>' +
        '<small id="p-refresh-at">' + (s.at ? ago(s.at) + ' 갱신' : '') + '</small></div>' +
      '</div>';

    h += '<div class="ranks">';
    if (!d.league.length) h += '<div class="rank-chip"><div class="q">랭크</div><div class="t">배치 전 / 기록 없음</div></div>';
    d.league.forEach(l => {
      const q = QUEUE_TYPES[l.queue] || l.queue;
      if (l.tier) {
        const tierName = (TIERS_KO[l.tier] || l.tier) + (['MASTER', 'GRANDMASTER', 'CHALLENGER'].includes(l.tier) ? '' : ' ' + l.rank);
        // Riot 리그 기록의 wins·losses는 TFT에서 순방(4등 안)·비순방 횟수 (비순방은 보여 주지 않음). 랭크만 자세히, 더블 업은 티어·점수만
        const games = (l.wins || 0) + (l.losses || 0), ranked = l.queue === 'RANKED_TFT';
        h += '<div class="rank-chip" style="--rc:' + (TIER_COLOR[l.tier] || 'var(--ink)') + '"><div class="q">' + esc(q) + '</div>' +
          '<div class="t">' + esc(tierName) + ' · ' + l.lp + 'LP</div>' +
          (ranked ? '<div class="w" title="Riot 랭크 기록은 순방(1~4등)·비순방 횟수만 줘요. 1등 횟수는 아래 최근 게임 정리에 있어요">' + games + '게임 · 순방 ' + (l.wins || 0) + '회' +
            (games ? ' · 순방률 ' + Math.round((l.wins || 0) / games * 100) + '%' : '') + '</div>' : '') + '</div>';
      } else if (l.ratedTier) {
        h += '<div class="rank-chip"><div class="q">' + esc(q) + '</div><div class="t">' + esc(l.ratedTier) + '</div><div class="w">' + (l.ratedRating || 0) + '점</div></div>';
      }
    });
    h += '</div>';

    // 게임 종류 탭 (전체 / 랭크 / 더블 업 / 일반 / 초고속): 받은 게임 중 그 종류만 정리해서 보여 줌
    const shown = s.matches.filter(m => s.queue === 'all' || queueGroup(m.queue) === s.queue);
    h += '<div class="q-tabs">' + QUEUE_TABS.filter(([g]) => g === 'all' || s.matches.some(m => queueGroup(m.queue) === g)).map(([g, label]) => {
      const n = g === 'all' ? s.matches.length : s.matches.filter(m => queueGroup(m.queue) === g).length;
      return '<button type="button" data-queue="' + g + '" aria-pressed="' + (s.queue === g) + '">' + label + ' <b>' + n + '</b></button>';
    }).join('') + '</div>';
    if (s.missing) h += '<div class="hint" style="margin-bottom:10px">Riot 요청 한도 때문에 게임 ' + s.missing + '개를 못 불러왔어요. 잠시 뒤 다시 검색하면 채워져요.</div>';
    h += playerSummary(shown, a.puuid);

    h += '<div class="matches">';
    if (!shown.length) h += '<div class="state"><b>' + (s.matches.length ? '이 종류의 게임이 없어요' : '최근 게임이 없어요') + '</b></div>';
    shown.forEach(m => { h += matchCard(m, a.puuid, s.matches.indexOf(m), s.region); });
    h += '</div>';
    if (s.more) h += '<div style="text-align:center;margin-top:14px"><button class="btn ghost" type="button" id="p-more">더 보기</button></div>';

    $('p-body').innerHTML = h;
    if (s.more) $('p-more').addEventListener('click', e => loadMore(e.target));
    // 갱신 버튼: 방금 갱신했으면 20초 동안 잠가 두고, 풀리면 다시 누를 수 있게
    const rb = $('p-refresh');
    rb.addEventListener('click', () => refreshPlayer(rb));
    const wait = REFRESH_GAP - (Date.now() - (s.at || 0));
    if (wait > 0) {
      rb.disabled = true;
      const atKey = s.key, at = s.at;
      setTimeout(() => { if (rb.isConnected && playerState && playerState.key === atKey && playerState.at === at) rb.disabled = false; }, wait);
    }
    $('p-body').querySelectorAll('[data-queue]').forEach(b => b.addEventListener('click', () => { s.queue = b.dataset.queue; renderPlayer(); }));
    paintLobbyRanks();
    $('p-body').querySelectorAll('[data-lobby]').forEach(b => b.addEventListener('click', () => {
      const box = $('lobby-' + b.dataset.lobby);
      box.hidden = !box.hidden;
      // 숨겨 둔 칸 안의 그림은 "보일 때 불러오기"가 열어도 안 불리는 경우가 있어서, 열 때 바로 불러옴
      if (!box.hidden) box.querySelectorAll('img[loading="lazy"]').forEach(im => { im.loading = 'eager'; });
      b.textContent = box.hidden ? '로비 보기' : '로비 닫기';
    }));
  }

  const QUEUE_TABS = [['all', '전체'], ['ranked', '랭크'], ['doubleup', '더블 업'], ['normal', '일반'], ['turbo', '초고속'], ['etc', '기타']];
  const queueGroup = q => ({ 1100: 'ranked', 1160: 'doubleup', 1090: 'normal', 1130: 'turbo', 1210: 'turbo' })[q] || 'etc';

  // 최근 게임 정리: 평균 등수·순방·1등, 등수 흐름, 많이 쓴 시너지·챔피언
  function playerSummary(matches, puuid) {
    // 혼자 하는 모드(참가자 1명)는 등수가 의미 없어서 정리에서 뺌
    const mine = matches.filter(m => m.players.length > 1).map(m => m.players.find(p => p.puuid === puuid)).filter(Boolean);
    if (!mine.length) return '';
    const n = mine.length;
    const avg = mine.reduce((x, p) => x + p.placement, 0) / n;
    const top4 = mine.filter(p => p.placement <= 4).length, wins = mine.filter(p => p.placement === 1).length;
    // 그 판의 대표 시너지 = 2명 이상 시너지 중 단계가 가장 높은 것 (같으면 인원 많은 것)
    const tc = {};
    mine.forEach(p => {
      const t = sortTraits(p.traits).filter(x => x.n > 1)[0];
      if (!t) return;
      const c = tc[t.id] || (tc[t.id] = { t, games: 0, place: 0 });
      c.games++; c.place += p.placement;
      if (t.style > c.t.style) c.t = t;
    });
    const traitsTop = Object.values(tc).sort((a, b) => b.games - a.games || a.place / a.games - b.place / b.games).slice(0, 4);
    const uc = {};
    mine.forEach(p => new Set(p.units.map(u => u.id)).forEach(id => {
      const c = uc[id] || (uc[id] = { id, rarity: (p.units.find(u => u.id === id) || {}).rarity, games: 0, place: 0 });
      c.games++; c.place += p.placement;
    }));
    const unitsTop = Object.values(uc).sort((a, b) => b.games - a.games || a.place / a.games - b.place / b.games).slice(0, 6);
    // 등수별 횟수 (1~8등)
    const hist = [0, 0, 0, 0, 0, 0, 0, 0];
    mine.forEach(p => { if (p.placement >= 1 && p.placement <= 8) hist[p.placement - 1]++; });
    return '<div class="panel summary">' +
      '<div class="sum-head">최근 ' + n + '게임 정리</div>' +
      placeStats(hist, [['<span title="같이 한 사람들의 지금 솔로 랭크 평균이에요. Riot은 게임 당시 티어나 MMR을 알려 주지 않아요">로비 평균 티어 ⓘ</span> <span id="p-lobby-n"></span>',
        '<span id="p-lobby-avg" style="white-space:nowrap">확인 중…</span>']]) +
      '<div class="sum-sec">등수 흐름 <small>(왼쪽이 최근)</small></div>' +
      '<div class="place-run">' + mine.map(p => '<span style="--pc:' + placeColor(p.placement) + '">' + p.placement + '</span>').join('') + '</div>' +
      (traitsTop.length ? '<div class="sum-sec">많이 쓴 시너지</div><div class="sum-list">' + traitsTop.map(c =>
        '<span class="sum-item">' + traitIcon(c.t) + '<span>' + esc(trait(c.t.id).name) + '</span><small>' + c.games + '판 · ' + (c.place / c.games).toFixed(1) + '등</small></span>').join('') + '</div>' : '') +
      '<div class="sum-sec">많이 쓴 챔피언</div><div class="sum-list">' + unitsTop.map(c => {
        const info = champ(c.id);
        return '<span class="sum-item" data-unit="' + esc(c.id) + '">' + img(info.img, 'sum-champ', info.name, '--cc:' + COST_VAR(costOf(c.id, c.rarity))) +
          '<span>' + esc(info.name) + '</span><small>' + c.games + '판 · ' + (c.place / c.games).toFixed(1) + '등</small></span>';
      }).join('') + '</div>' +
      '</div>';
  }

  // 등수별 횟수(1~8등) → 평균 등수 · 1등 횟수 · 승률 · 순방 횟수 · 순방률 칸과 등수별 횟수 그래프
  // extra: 뒤에 더 붙일 칸 [[이름, 값]]
  function placeStats(hist, extra) {
    const n = hist.reduce((a, b) => a + b, 0) || 1;
    const wins = hist[0], top4 = hist[0] + hist[1] + hist[2] + hist[3];
    const avg = hist.reduce((a, c, i) => a + c * (i + 1), 0) / n;
    const maxH = Math.max(1, ...hist);
    const stat = (k, v, cls) => '<div class="stat"><div class="k">' + k + '</div><div class="v ' + (cls || '') + '">' + v + '</div></div>';
    const pct = x => Math.round(x / n * 100) + '%';
    return '<div class="stats">' +
        stat('평균 등수', avg.toFixed(2), avg <= 4 ? 'good' : avg >= 5 ? 'bad' : '') +
        stat('1등 횟수', '<span style="color:var(--t5)">' + wins + '회</span> <small>' + n + '게임 중</small>') +
        stat('승률 (1등률)', '<span style="color:var(--t5)">' + pct(wins) + '</span>') +
        stat('순방 횟수 (1~4등)', top4 + '회 <small>' + n + '게임 중</small>') +
        stat('순방률 (1~4등)', pct(top4), top4 / n >= 0.5 ? 'good' : top4 / n < 0.4 ? 'bad' : '') +
        (extra || []).map(([k, v]) => stat(k, v)).join('') +
      '</div>' +
      '<div class="sum-sec">등수별 횟수</div>' +
      '<div class="hist">' + hist.map((c, i) =>
        '<div><span>' + c + '회</span><i style="height:' + Math.max(2, Math.round(c / maxH * 56)) + 'px;--hc:' + placeColor(i + 1) + '"></i><b>' + (i + 1) + '등</b></div>').join('') + '</div>';
  }
  const placeColor = p => p === 1 ? 'var(--t5)' : p <= 4 ? 'var(--cool)' : 'var(--t1)';
  function traitIcon(t) {
    const info = trait(t.id);
    return '<span class="trait" style="--tb:' + (STYLE_BG[t.style] || 'var(--line)') + '" title="' + esc(info.name + ' ' + t.n) + '">' +
      img(info.img, '', info.name + ' ' + t.n) + '</span>';
  }
  // 덱 목록용: 켜진 시너지 아이콘 + 인원 수 (단계 높은 순으로 max개)
  // 시너지 정렬: 덱 통계처럼 켜진 비율(rate)이 있으면 챔피언 1명짜리 단독·고유 시너지를 맨 앞에,
  // 그다음 덱 이름이 된 시너지(main), 나머지는 많이 켜진 순 (단독 시너지끼리도 많이 켜진 순).
  // 비율이 없으면(한 판 기록) 2명 이상 시너지가 먼저(단계 높은 순, 인원 많은 순), 단독 시너지는 뒤로
  // 고유 시너지: 게임 기록의 단계(style)가 3인 챔피언 전용 시너지. 치명적인 꽃처럼 1명부터 켜지지만
  // 2명·3명으로 올라가는 일반 시너지(단계 1~)는 고유가 아님
  const isUnique = t => t.n === 1 && t.from == null && t.style === 3;
  const sortTraits = traits => traits.slice().sort((a, b) => {
    if (a.rate != null && b.rate != null) {
      const solo = t => isUnique(t) ? 1 : 0;
      // 덱 이름 시너지 → 많이 켜진 순(인원 수) → 같으면 단계 색 → 자주 켜진 비율
      return (solo(b) - solo(a)) || ((b.main ? 1 : 0) - (a.main ? 1 : 0)) || (b.n - a.n) || (b.style - a.style) || (b.rate - a.rate);
    }
    return ((b.main ? 1 : 0) - (a.main ? 1 : 0)) || ((b.n > 1) - (a.n > 1)) || (b.style - a.style) || (b.n - a.n);
  });
  // bumps: 상징 추천에서 고른 상징으로 1명씩 올라가는 시너지 [{ name, id }] (올라간 시너지는 강조, 원래 인원 → 새 인원).
  // 덱의 시너지와는 이름으로 맞춤 (게임 기록의 시너지 ID와 데이터 사전의 ID 표기가 다를 수 있어서)
  const traitName = t => trait(t.id).name;
  // 집계된 시너지(rate 있음)는 40% 이상 켜진 것만 보여 줌 (상징으로 올라간 것은 항상)
  const TRAIT_SHOW = 0.4;
  const shownTrait = t => t.from != null || t.rate == null || t.rate >= TRAIT_SHOW;
  // unique: 챔피언 1명짜리 고유 시너지도 맨 뒤에 보여 줌 (덱 목록: 펼친 상세의 시너지와 같게)
  function traitChips(traits, max, bumps, lead, unique) {
    // 게임 기록에는 일월식이 인원 0명짜리 시너지로 들어 있음 → 숫자 0 칩 대신 아래 일월식 칩 하나로만
    const recEclipse = (traits || []).some(t => !(t.n > 0) && trait(t.id).name === '일월식');
    const list = bumpedTraits(traits, bumps, unique);
    if (!list.length) return lead ? '<div class="tchips">' + lead + '</div>' : '';
    // 아이콘 + 이름 + 인원 수를 단계 색 테두리의 알약 모양으로
    let h = list.slice(0, max).map(t =>
      '<span class="tchip' + (t.from != null ? ' bumped' : t.n === 1 ? ' u1' : '') + (t.main ? ' main' : '') + '" style="--tb:' + (STYLE_BG[t.style] || 'var(--line)') + '"' +
      ' title="' + esc(trait(t.id).name) + ' ' + t.n + (t.from != null ? ' (상징을 넣으면 ' + t.from + ' → ' + t.n + ')' : '') + '">' + traitIcon(t) +
      '<span>' + esc(trait(t.id).name) + '</span><b>' + (t.from != null ? '<span class="from">' + t.from + '</span>' : '') + t.n + '</b></span>').join('');
    // 햇빛 3 + 달빛 3 이상이면 일월식
    const n = name => (list.find(t => traitName(t) === name) || {}).n || 0;
    if (recEclipse || (n('햇빛') >= 3 && n('달빛') >= 3)) h += '<span class="tchip eclipse" title="햇빛 3 · 달빛 3 이상">일월식</span>';
    return '<div class="tchips">' + (lead || '') + h + '</div>';
  }
  // 시너지 줄에 보일 시너지: 상징으로 올라가는 시너지(bumps)를 반영하고 정렬 (덱 칸 칩·펼친 상세 시너지 공통)
  function bumpedTraits(traits, bumps, unique) {
    let list = sortTraits((traits || []).filter(t => t.n > 0 || t.from != null)).map(t => ({ ...t }));
    // base: 덱에 그 시너지 챔피언이 몇 명 있는지 (시너지가 켜지기 전 1명도 셈) → 거기서 +1
    (bumps || []).forEach(b => {
      const t = list.find(x => traitName(x) === b.name);
      // exact: 화면에 보이는 챔피언으로 센 수를 그대로 씀 (상징 추천)
      const from = b.exact ? (b.base || 0) : Math.max(t ? t.n : 0, b.base || 0);
      if (t) { t.from = from; t.n = from + 1; t.style = styleFor(t.id, t.n, t.style); }
      else if (b.id) list.push({ id: b.id, n: from + 1, from, style: styleFor(b.id, from + 1, 0) });
    });
    // 고유 시너지(1명)는 unique일 때만 보여 줌 (상징으로 생긴 1명은 항상).
    // 상징으로 1명 올라가도 시너지가 켜지지 않으면(예: 기원자 0→1) 빼 줌 — 켜진 단계 색을 다른 덱 기록에서 못 찾으면 안 켜진 것으로 봄
    return sortTraits(list).filter(t => (unique || t.n > 1 || t.from != null) && shownTrait(t) && !(t.from != null && !(t.style > 0)));
  }

  // 덱 칸 시너지 줄: 스크롤 없이 한 줄로. 칸 폭을 넘는 덱만 시너지 이름을 빼고 아이콘+숫자로 줄임
  // (이름은 마우스를 올리면 보임). 그래도 넘치면 그 덱만 두 줄로
  function fitTraitChips(root) {
    (root || document).querySelectorAll('.deck-comp .tchips').forEach(box => {
      fitOne(box);
      if (chipRO && !box.dataset.watched) { box.dataset.watched = 1; chipRO.observe(box.parentElement); }
    });
  }
  function fitOne(box) {
      // 이전에 접어 둔 시너지("+N")는 먼저 되돌림 (폭이 바뀌어 휴대폰 배치가 되면 전부 보여야 해서)
      box.querySelectorAll('.tchip').forEach(c => { c.hidden = false; });
      const oldMore = box.querySelector('.tchip.more');
      if (oldMore) oldMore.remove();
      // 덱 순위: 시너지는 항상 한 줄. 칸을 넘으면 오른쪽 통계 숫자 아래 빈 공간까지 이어서 보여 줌 (CSS overflow: visible).
      // 줄 오른쪽 끝까지도 넘칠 때만 칩 사이 간격을 줄임 (글자 크기는 그대로)
      // 상징 추천 덱 줄도 같은 방식 (그쪽은 오른쪽 통계 칸 앞까지)
      if (box.closest('#sv-decks, #sv-emblems') && window.matchMedia('(min-width: 641px)').matches) {
        box.classList.remove('tight', 'xtight', 'compact', 'wrap2');
        box.querySelectorAll('.tchip').forEach(c => { c.hidden = false; });
        const more = box.querySelector('.tchip.more');
        if (more) more.remove();
        // 덱 줄 오른쪽 끝까지 (숫자는 줄 위쪽에 있어서 보통은 시너지 줄이 그 아래로 지나가도 겹치지 않음).
        // 상징 추천에서 그림 아래 3템 줄이 없는 덱은 시너지 줄이 숫자와 같은 높이라 숫자 칸 앞까지만
        const row = box.closest('.em-deck') || box.closest('tr');
        const stats = row && row.querySelector(':scope > .em-stats');
        const limit = () => {
          if (stats) { const s = stats.getBoundingClientRect(), b = box.getBoundingClientRect(); if (s.bottom > b.top + 2) return s.left - 10; }
          return row.getBoundingClientRect().right - 8;
        };
        const over = () => { const last = [...box.children].filter(c => !c.hidden).pop(); return row && last && last.getBoundingClientRect().right > limit(); };
        if (!over()) return;
        box.classList.add('tight');
        // 그래도 줄 끝을 넘으면 맨 뒤(덜 켜지는 시너지)부터 "+N" 칩 하나로 접음 (마우스를 올리면 이름이 보임).
        // 덱 이름 시너지와 상징으로 올라간 시너지는 접지 않음
        const hid = [];
        const u1 = [...box.querySelectorAll('.tchip:not(.main):not(.bumped):not(.more)')];
        const tag = document.createElement('span');
        tag.className = 'tchip more';
        while (over() && u1.length) {
          const c = u1.pop();
          c.hidden = true;
          hid.unshift(c.title);
          tag.textContent = '+' + hid.length;
          tag.title = hid.join(', ');
          if (!tag.isConnected) box.appendChild(tag);
        }
        return;
      }
      box.classList.remove('tight', 'xtight', 'compact', 'wrap2');
      box.querySelectorAll('.tchip.ico').forEach(c => c.classList.remove('ico'));
      const fits = () => box.scrollWidth <= box.clientWidth + 1;
      if (fits()) return;
      // 살짝 넘치면 칩 사이 간격·여백만 줄임 (글자 크기는 그대로)
      box.classList.add('tight');
      if (fits()) return;
      // 그래도 넘치면 이름은 그대로 두고 그 덱만 두 줄로 (아이콘+숫자로 줄이지 않음)
      box.classList.remove('tight', 'xtight');
      box.classList.add('wrap2');
  }
  let fitTimer = null;
  const refit = () => { clearTimeout(fitTimer); fitTimer = setTimeout(() => fitTraitChips(), 120); };
  window.addEventListener('resize', refit);
  // 글꼴이 다 불러와지기 전에 재면 글자가 넓게 잡혀서, 공간이 있는데도 아이콘+숫자로 줄어들었음 → 글꼴을 불러온 뒤 다시
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(refit);
  // 표 폭이 바뀌면(옆 칸 내용이 늦게 그려지는 등) 다시
  if (window.ResizeObserver) {
    const ro = new ResizeObserver(refit);
    ['sv-decks', 'sv-emblems'].forEach(id => { const el = document.getElementById(id); if (el) ro.observe(el); });
  }
  // 덱 칸마다 폭이 바뀌면(표의 다른 칸이 늦게 그려져 폭이 달라지는 등) 그 덱만 다시 맞춤
  const chipRO = window.ResizeObserver ? new ResizeObserver(entries => entries.forEach(e => { const b = e.target.querySelector(':scope > .tchips'); if (b) fitOne(b); })) : null;

  // 시너지 인원 수에 맞는 단계 색: 다른 덱에서 같은 시너지·인원이 나온 기록에서 찾고, 없으면 원래 색
  const styleSeen = new Map();
  function noteStyles(rows) {
    rows.forEach(r => { let ts = []; try { ts = JSON.parse(r.traits || '[]'); } catch (e) {} ts.forEach(t => styleSeen.set(t.id + '|' + t.n, t.style)); });
  }
  const styleFor = (id, n, fallback) => styleSeen.has(id + '|' + n) ? styleSeen.get(id + '|' + n) : fallback;
  // 상징 아이템 → 그 시너지 { name, id } (이름이 "X 상징"인 아이템은 이름이 X인 시너지. id는 아이콘용)
  // 상징 이름: "치명적인 꽃". 증강으로 받는 상징(…Augment)은 일반 상징과 다른 상징이라 "(증강)"을 붙여 구분
  const isAugEmblem = id => /EmblemAugment$|Augment$/.test(String(id));
  const emblemName = id => item(id).name.replace(/ ?상징$/, '') + (isAugEmblem(id) ? ' (증강)' : '');
  function emblemTrait(itemId) {
    const name = item(itemId).name.replace(/ ?상징$/, '');
    const ids = Object.keys((dd.traits || {}).exact || {});
    let id = ids.find(x => trait(x).name === name);
    if (!id) { const suffix = (/Emblem(.+)$/.exec(itemId) || [])[1]; id = suffix ? ids.find(x => x.toLowerCase().endsWith(suffix.toLowerCase())) : null; }
    return { name, id: id || null };
  }
  // 덱 상세용: 시너지 이름까지 보여 주는 목록
  // sorted: 이미 정한 순서 그대로 쓸 때 true
  function traitList(traits, sorted) {
    return '<div class="tlist">' + (sorted ? traits : sortTraits(traits)).filter(shownTrait).map(t => {
      const info = trait(t.id);
      return '<div class="tl-row' + (t.from != null ? ' bumped' : '') + '">' + traitIcon(t) + '<span>' + esc(info.name) + '</span><b>' + (t.from != null ? '<span class="from">' + t.from + '</span>' : '') + t.n + '</b></div>';
    }).join('') + '</div>';
  }
  // solos: 이 챔피언으로 켜지는 고유 시너지 id들 (그림 구석에 아이콘)
  // others: 같은 보드의 챔피언 id들 (럭스 형태 추측에 씀)
  function unitCard(u, traits, solos, others) {
    const info = champ(u.id), cost = costOf(u.id, u.rarity), variant = traits ? unitVariant(u.id, traits, others) : null;
    return '<div class="unit" data-unit="' + esc(u.id) + '" data-rarity="' + (u.rarity == null ? '' : u.rarity) + '"' + (variant ? ' data-variant="' + esc(variant) + '"' : '') + '><span class="stars" style="--sc:' + (STAR_COLOR[u.star] || 'var(--muted)') + '">' + '★'.repeat(u.star || 1) + '</span>' +
      '<span class="u-pic">' + img(info.img, 'u', info.name, '--cc:' + COST_VAR(cost)) + soloBadge(solos, traits) + '</span>' +
      '<div class="items">' + u.items.map(it => { const x = item(it); return img(x.img, '', x.name); }).join('') + '</div></div>';
  }
  function miniUnits(units) {
    return '<div class="mini">' + units.map(u => {
      const info = champ(u.id), cost = costOf(u.id, u.rarity);
      return img(info.img, '', info.name + (u.star ? ' ' + u.star + '성' : ''), '--cc:' + COST_VAR(cost));
    }).join('') + '</div>';
  }
  // 덱 순위 목록의 챔피언 그림: 마우스를 올리면 설명 카드, 럭스는 형태(요정 등)를 글자로 표시.
  // 리롤덱이면 3성으로 완성하는 챔피언 위에 ★★★ (stars3: 서버가 준 3성 챔피언과 3성 비율)
  // 덱 그림에 실제로 보이는 챔피언 (덱 레벨만큼). 3성 챔피언과 상징 든 챔피언(must)은 밀리지 않게 먼저 자리를 잡음
  // 보드에서 차지하는 자리 수: 장로 드래곤은 2자리 (9렙 덱에 장로 드래곤이 있으면 8명만)
  const unitSize = id => /ElderDragon/i.test(id) ? 2 : 1;
  // 앞에서부터 자리 수(slots)를 넘지 않게 담음
  function fillSlots(list, slots, idOf = x => x) {
    let used = 0;
    return list.filter(x => { const s = unitSize(idOf(x)); if (used + s > slots) return false; used += s; return true; });
  }
  function pickShown(sample, must, slots) {
    const all = sample.concat([...must].filter(id => !sample.includes(id)));
    const chosen = new Set(fillSlots(all.filter(id => must.has(id)).concat(all.filter(id => !must.has(id))), slots || 10));
    return all.filter(id => chosen.has(id));
  }
  // 상징 추천 덱 줄(r)에서 그림에 보이는 챔피언 — 시너지 칸의 "5 → 6"을 그림과 같게 세는 데 씀
  function shownUnitIds(r) {
    const must = new Set([...(/^r/.test(r.style || '') ? (r.stars3 || []).map(s => s.id) : []),
      ...r.per.filter(p => p.x.holders && p.x.holders[0]).map(p => p.x.holders[0].unit)]);
    return pickShown(r.sample, must, r.slots);
  }
  // 덱 순위 줄 그림에 보이는 챔피언 (deckUnits와 같은 규칙) — 챔피언 이름 검색은 보이는 챔피언으로만
  function deckShownIds(r) {
    const em = (r.emblems || []).filter(e => e.always || (e.rate >= EMBLEM_CORE && e.holderRate >= 0.4)).map(e => e.holder);
    const star = /^r/.test(r.style || '') ? (r.stars3 || []).map(s => s.id) : [];
    return pickShown(r.sample, new Set([...star, ...em]), r.slots);
  }
  // 챔피언 1명짜리 단독·고유 시너지 → 덱 그림에 보이는 챔피언 중 그 시너지를 가진 챔피언 (시너지 id → 챔피언 id).
  // 이 시너지들은 시너지 줄 대신 그 챔피언 그림 구석에 붙임.
  // 그 챔피언이 그림에 없으면(가끔만 넣는 아이번·드레이븐 등) 시너지 줄에도 띄우지 않음 (withoutSolo)
  function soloOwners(traits, ids) {
    const own = new Map();
    (traits || []).filter(t => isUnique(t) && shownTrait(t)).forEach(t => {
      const name = trait(t.id).name;
      const who = ids.find(id => {
        const v = unitVariant(id, traits, ids);
        return ((champInfo[champKey(id)] || {}).traits || []).concat(v ? (champInfo[v] || {}).traits || [] : []).includes(name);
      });
      if (who) own.set(t.id, who);
    });
    return own;
  }
  const withoutSolo = (traits, own) => (traits || []).filter(t => !own.has(t.id) && !(isUnique(t) && shownTrait(t)));
  // 챔피언 그림 오른쪽 아래 구석의 단독·고유 시너지 아이콘 (덱 순위·상징 추천·전적 공통).
  // 아이콘에 마우스를 올리면(휴대폰은 누르면) 시너지 이름 말풍선 (챔피언 카드 대신)
  function soloBadge(tids, traits) {
    if (!tids || !tids.length) return '';
    return '<b class="solo">' + tids.map(t => { const x = trait(t), st = ((traits || []).find(y => y.id === t) || {}).style;
      return '<span tabindex="0" style="--tb:' + (STYLE_BG[st] || STYLE_BG[3]) + '" data-tip="' + esc(x.name) + ' 1 · 이 챔피언으로 켜짐">' + (x.img ? '<img src="' + esc(x.img) + '" alt="' + esc(x.name) + '"' + onErr(x.img) + '>' : esc(x.name.slice(0, 1))) + '</span>'; }).join('') + '</b>';
  }
  // 전적 카드·로비: 고유 시너지를 챔피언 그림에 붙이고 (같은 챔피언이 둘이면 첫 번째에만), 시너지 줄에서는 뺌
  function unitsWithSolos(units, traits) {
    const own = soloOwners(traits, units.map(u => u.id)), done = new Set();
    const html = units.map(u => {
      const tids = done.has(u.id) ? [] : [...own].filter(([, who]) => who === u.id).map(([tid]) => tid);
      done.add(u.id);
      return unitCard(u, traits, tids, units.map(x => x.id));
    }).join('');
    return { chips: withoutSolo(traits, own), html };
  }
  function deckUnits(sample, traits, style, stars3, emblems, slots) {
    // 덱 판의 절반 이상에서 쓴 "핵심 상징"만, 주로 드는 챔피언(그 상징의 40% 이상, 또는 always) 그림 구석에 표시.
    // 절반 아래로 쓴 상징은 없어도 가는 덱이라 그림에는 붙이지 않음 (이름 아래 "(선택)" 표시만)
    const emOf = new Map((emblems || []).filter(e => e.always || (e.rate >= EMBLEM_CORE && e.holderRate >= 0.4)).map(e => [e.holder, e]));
    const star = /^r/.test(style || '') ? new Map((stars3 || []).map(s => [s.id, s.rate])) : new Map();
    // 덱 레벨만큼만 (8렙 덱 8명, 9렙 덱 9명). 보여 주는 순서는 코스트 낮은 순 (같으면 자주 나온 순)
    const picked = pickShown(sample, new Set([...star.keys(), ...emOf.keys()]), slots);
    const ids = picked.map((id, i) => ({ id, i, cost: costOf(id) })).sort((a, b) => a.cost - b.cost || a.i - b.i).map(x => x.id);
    const soloOf = new Map();
    soloOwners(traits, ids).forEach((who, tid) => soloOf.set(who, (soloOf.get(who) || []).concat(tid)));
    // 3템 줄은 그림보다 넓게 그려서, 바로 옆 챔피언도 3템이 있으면 서로 가림 → 그때만 그림 폭 안으로 작게
    const hasBuild = i => i >= 0 && i < ids.length && emOf.has(ids[i]) && !!emOf.get(ids[i]).build;
    return '<div class="mini">' + ids.map((id, i) => {
      const info = champ(id), variant = unitVariant(id, traits, ids);
      const form = variant ? (champInfo[variant].traits || [])[0] : '';
      const rate = star.get(id);
      return '<span class="mu' + (rate ? ' s3' : '') + (emOf.has(id) && !emOf.get(id).build ? ' has-emb' : '') + (hasBuild(i) && (hasBuild(i - 1) || hasBuild(i + 1)) ? ' build-tight' : '') + '" data-unit="' + esc(id) + '"' + (variant ? ' data-variant="' + esc(variant) + '"' : '') + '>' +
        (rate ? '<i title="' + Math.round(rate * 100) + '% 판에서 3성 (이 챔피언이 나온 판 기준)">★★★</i>' : '') +
        // 그림 위에 붙는 표시(상징·고유 시너지·럭스 형태)는 그림 칸(mu-pic) 기준으로 놓음 (그림 아래 3템 줄이 있어도 그림 구석에)
        '<span class="mu-pic">' +
        (info.img ? '<img src="' + esc(info.img) + '" alt="' + esc(info.name + (rate ? ' 3성' : '')) + '" loading="lazy" decoding="async" style="--cc:' + COST_VAR(costOf(id)) + '"' + onErr(info.img) + '>' : '') +
        (emOf.has(id) && !emOf.get(id).build ? (() => { const e = emOf.get(id), x = item(e.id); return '<b class="emb" title="' + esc(x.name) + ' · 이 챔피언이 ' + Math.round(e.holderRate * 100) + '%">' + (x.img ? '<img src="' + esc(x.img) + '" alt="' + esc(x.name) + '"' + onErr(x.img) + '>' : '') + '</b>'; })() : '') +
        // 이 챔피언으로 켜지는 단독·고유 시너지: 그림 오른쪽 아래 구석 (2개 이상이면 겹쳐서)
        soloBadge(soloOf.get(id), traits) +
        (form ? '<em>' + esc(form) + '</em>' : '') + '</span>' +
        (emOf.has(id) && emOf.get(id).build ? (() => { const b = emOf.get(id).build;
          // 상징 추천: 상징 포함 3템을 그림 바로 아래에 (첫 칸 상징)
          return '<b class="mu-build" title="추천 3템: ' + esc(b.map(x => item(x).name).join(' + ')) + '">' +
            b.map(x => { const t = item(x); return t.img ? '<img class="' + (/Emblem/i.test(x) ? 'emb-i' : '') + '" src="' + esc(t.img) + '" alt="' + esc(t.name) + '"' + onErr(t.img) + '>' : ''; }).join('') + '</b>'; })() : '') +
        '</span>';
    }).join('') + '</div>';
  }
  // 덱 이름 아래: 이 덱에서 자주 쓴 상징 (상징 · 쓴 판 비율 · 주로 든 챔피언)
  // 절반 이상 쓴 상징은 "핵심", 그 아래(25~50%)는 "선택": 없어도 가는 덱이라 흐리게 표시
  const EMBLEM_CORE = 0.5;
  // 덱 칸에서는 시너지 줄 맨 앞에 붙임 (한 줄로 고정해도 상징은 항상 먼저 보이게, 이름 아래 빈 자리 없이)
  function emblemTags(emblems) {
    if (!emblems || !emblems.length) return '';
    return emblems.map(e => {
      const x = item(e.id), who = e.holderRate >= 0.4 ? champ(e.holder).name : '';
      const label = emblemName(e.id) + ' 상징', core = e.always || e.rate >= EMBLEM_CORE, p = Math.round(e.rate * 100);
      const tip = core ? '이 덱 판의 ' + p + '%에서 ' + esc(label) + '을(를) 썼어요' + (who ? ' · 주로 ' + esc(who) : '')
        : esc(label) + '은(는) 있으면 넣는 선택 상징이에요 (이 덱 판의 ' + p + '%) · 없어도 가는 덱';
      return '<span class="em-tag' + (core ? '' : ' opt') + '" title="' + tip + '">' +
        // 꼬리(· 누구 / · 선택)는 휴대폰에서 숨김 (시너지 줄 한 줄에 시너지가 더 보이게)
        // 칸이 좁아서 글자는 "기원자 63% · 아리"처럼 (상징 아이콘이 앞에 있어서 "상징"은 뺌, 마우스를 올리면 전체 설명)
        img(x.img, '', label) + '<span>' + esc(emblemName(e.id)) + ' ' + p + '%<i class="em-who">' + (core ? (who ? ' · ' + esc(who) : '') : ' · 선택') + '</i></span></span>';
    }).join('');
  }
  // 이 판의 LP 변화: 서버가 준 "두 기록 사이 게임 수가 1 늘었다" 구간마다, 그 사이에 한 랭크 게임이
  // 정확히 한 판일 때만 그 판에 붙임 (게임 시작이 뒤 기록보다 앞이고, 끝이 앞 기록보다 뒤)
  function lpFor(m) {
    const s = playerState, log = (s.data && s.data.lpLog) || [];
    if (m.queue !== 1100) return null;
    for (const x of log) {
      const hit = s.matches.filter(g => g.queue === 1100 && g.datetime - g.length * 1000 < x.to && g.datetime > x.from);
      if (hit.length === 1 && hit[0] === m) return x;
    }
    return null;
  }
  function lpBadge(m) {
    const x = lpFor(m);
    if (!x) return '';
    const sign = x.delta > 0 ? '+' : x.delta < 0 ? '−' : '±';
    return '<span class="m-lp ' + (x.delta > 0 ? 'up' : x.delta < 0 ? 'down' : '') + '">' + sign + Math.abs(x.delta) + ' LP' +
      (x.move ? ' <small>' + (x.move === 'up' ? '승급' : '강등') + '</small>' : '') + '</span>';
  }

  function matchCard(m, puuid, i, region) {
    const me = m.players.find(p => p.puuid === puuid);
    if (!me) return '';
    const traits = me.traits.slice().sort((a, b) => (b.style - a.style) || (b.n - a.n));
    const units = me.units.slice().sort((a, b) => (b.rarity - a.rarity) || (b.star - a.star));
    let lobby = '';
    m.players.forEach(p => {
      const link = p.name ? '<a href="' + playerPath(region, p.name, p.tag) + '">' + esc(p.name) + '<span style="color:var(--muted)">#' + esc(p.tag) + '</span></a>' : '<span>(이름 없음)</span>';
      // 로비의 다른 사람 조합도 내 게임처럼: 시너지 + 챔피언(별·아이템), 이름 아래 티어·레벨
      const pt = p.traits.slice().sort((a, b) => (b.style - a.style) || (b.n - a.n));
      const pu = p.units.slice().sort((a, b) => (b.rarity - a.rarity) || (b.star - a.star));
      lobby += '<div class="lobby-row' + (p.puuid === puuid ? ' me' : '') + '"><b style="color:' + placeColor(p.placement) + '">#' + p.placement + '</b>' +
        '<span class="lb-who"><span class="lb-name">' + link + '</span>' +
          '<span class="lb-sub"><small class="lb-tier" data-rk="' + esc(p.puuid) + '"></small><small>레벨 ' + p.level + '</small></span></span>' +
        (() => { const b = unitsWithSolos(pu, pt); return '<div class="lb-comp">' + traitChips(b.chips, 30, null, '', true) + '<div class="m-units">' + b.html + '</div></div></div>'; })();
    });
    return '<article class="match" style="--pc:' + placeColor(me.placement) + '">' +
      '<div class="m-place"><b>#' + me.placement + '</b><span>' + esc(QUEUES[m.queue] || '기타') + '</span><span class="m-when" tabindex="0" data-tip="' + esc(whenExact(m.datetime)) + '" aria-label="' + esc(ago(m.datetime) + ' · ' + whenExact(m.datetime)) + '">' + ago(m.datetime) + '</span><span>' + mmss(m.length) + '</span>' +
        lpBadge(m) +
        (m.players.length > 1 ? '<span class="m-lobby" data-avg="' + esc(m.id) + '" title="같이 한 사람들의 지금 솔로 랭크 평균"></span>' : '') + '</div>' +
      (() => { const b = unitsWithSolos(units, traits); return '<div>' + traitChips(b.chips, 30, null, '', true) + '<div class="m-units">' + b.html + '</div></div>'; })() +
      '<div class="m-side">' +
      ((me.augments || []).length ? '<div class="m-augs">' + me.augments.map(id => { const x = augment(id); return img(x.img, '', x.name); }).join('') + '</div>' : '') +
      '<span>레벨 ' + me.level + '</span>' +
      '<button class="btn ghost" type="button" data-lobby="' + i + '" style="padding:5px 10px;font-size:13px">로비 보기</button></div>' +
      '<div class="lobby" id="lobby-' + i + '" hidden>' + lobby + '</div>' +
      '</article>';
  }

  /* ---------- 순위 (서버 통계) ---------- */
  const VIEWS = {
    decks: { type: 'decks', noun: '덱' },
    champs: { type: 'units', noun: '챔피언' },
    items: { type: 'items', noun: '아이템' },
  };
  // 덱 운영 방식: 최종 보드에 1·2·3코스트 3성이 자주 있으면 리롤덱.
  // 아니면 9렙 덱 = 핵심 챔피언에 5코스트가 2명 이상이거나(5코스트를 여럿 찾으려면 9렙이 필요)
  // 최종 레벨이 9 이상인 판이 70% 이상. 그 밖에는 8렙 덱 (4코스트 캐리 덱은 이기면 9렙까지 가서
  // 최종 레벨만 보면 9렙으로 잘못 잡혔음). 7렙에서 끝나는 판이 절반 이상이면 7렙
  const STYLE_LABEL = { r1: '1코 리롤', r2: '2코 리롤', r3: '3코 리롤', l7: '7렙', l8: '8렙 운영', l9: '9렙 밸류' };
  // 화면에 보여 줄 기물 수: 7렙 7명, 8렙 8명, 9렙 9명. 리롤덱은 가장 많이 끝난 레벨(7~9)만큼
  function deckSlots(style, r) {
    if (style === 'l7') return 7;
    if (style === 'l8') return 8;
    if (style === 'l9') return 9;
    const lv = [r.lv7, r.lv8, r.lv9, r.lv10].map(n => n || 0);
    let best = 1;
    lv.forEach((n, i) => { if (n > lv[best]) best = i; });
    return Math.min(9, Math.max(7, 7 + best));
  }
  function deckStyle(r) {
    const lv = [r.lv7, r.lv8, r.lv9, r.lv10].map(n => n || 0);
    const total = lv.reduce((a, b) => a + b, 0);
    if (total < 3) return null; // 운영 정보가 쌓이기 전
    const three = [r.s1, r.s2, r.s3].map(n => (n || 0) / total);
    let best = 0;
    three.forEach((x, i) => { if (x >= three[best]) best = i; });
    if (three[best] >= 0.35) return 'r' + (best + 1);
    if (lv[0] / total >= 0.5) return 'l7';
    if ((r.five || 0) >= 2) return 'l9';
    return (lv[2] + lv[3]) / total >= 0.7 ? 'l9' : 'l8';
  }
  // 아이템 종류 (Riot 아이템 ID로 구분). 재료 아이템과 물약은 순위에서 뺌
  const ITEM_CATS = [['all', '전체'], ['normal', '일반'], ['artifact', '유물'], ['radiant', '찬란한 아이템'], ['emblem', '상징']];
  const itemCat = id => /Component_|Potion|Tutorial/i.test(id) ? null
    : /Radiant/i.test(id) ? 'radiant' : /Artifact|Ornn/i.test(id) ? 'artifact' : /Emblem/i.test(id) ? 'emblem' : 'normal';
  const view = {};
  Object.keys(VIEWS).forEach(k => {
    view[k] = { data: null, patch: '', sort: 'avg', q: '', cost: 0, cat: load('tft.itemcat', 'normal'), loading: false, open: new Set(), details: {} };
  });

  // 랭크 티어 필터 (모든 순위 페이지가 같은 값을 씀). 체크한 티어들의 게임을 합쳐서 보여 줌
  const TIER_OPTIONS = [
    ['CHALLENGER', '챌린저'], ['GRANDMASTER', '그랜드마스터'], ['MASTER', '마스터'], ['DIAMOND', '다이아몬드'],
    ['EMERALD', '에메랄드'], ['PLATINUM', '플래티넘'], ['GOLD', '골드'], ['SILVER', '실버'], ['BRONZE', '브론즈'], ['IRON', '아이언'],
  ];
  const ALL_TIERS = TIER_OPTIONS.map(o => o[0]);
  const DEFAULT_TIERS = ['CHALLENGER', 'GRANDMASTER', 'MASTER', 'DIAMOND'];
  // 사이트를 열 때마다 다이아몬드 이상(챌린저~다이아몬드)이 체크된 상태로 시작
  let statTiers = DEFAULT_TIERS.slice();
  const tiersKey = () => statTiers.join(',');
  const tierLabel = () => statTiers.length === ALL_TIERS.length ? '전체 티어'
    : statTiers.map(t => TIER_OPTIONS.find(o => o[0] === t)[1]).join('·');
  // 티어 고르기: 버튼을 누르면 아래로 목록이 열림 (낮은 티어부터, 티어 문장·이름·게임 수·체크 표시)
  // 랭크 문장: Community Dragon에서 가끔 안 불러와져서(에메랄드 등) 사이트 안 tiers 폴더에 넣어 둔 svg를 씀
  const TIER_CREST = t => (API || '') + '/tiers/' + t.toLowerCase() + '.svg';
  let tierPanelOpen = false;
  const tierName = t => TIER_OPTIONS.find(o => o[0] === t)[1];
  const tierButtonLabel = () => {
    const n = statTiers.length, last = statTiers[n - 1];
    if (n === ALL_TIERS.length) return '전체 티어';
    if (n === 1) return tierName(last);
    // 챌린저부터 빈틈없이 골랐으면 "다이아몬드 이상"처럼 표시
    if (statTiers.every((t, i) => t === ALL_TIERS[i])) return tierName(last) + ' 이상';
    return tierName(statTiers[0]) + ' 외 ' + (n - 1) + '개';
  };
  const tierSelect = k => {
    const counts = (view[k].data && view[k].data.tierCounts) || {};
    return '<div class="tier-dd">' +
      '<button type="button" class="tier-btn" aria-haspopup="true" aria-expanded="' + tierPanelOpen + '">' +
        '<img src="' + TIER_CREST(statTiers[statTiers.length - 1]) + '" alt="">' + esc(tierButtonLabel()) + ' <span class="caret">▾</span></button>' +
      '<div class="tier-panel" role="group" aria-label="랭크 티어"' + (tierPanelOpen ? '' : ' hidden') + '>' +
        TIER_OPTIONS.slice().reverse().map(o => {
          const on = statTiers.includes(o[0]);
          return '<div class="tier-item' + (on ? ' on' : '') + '" role="checkbox" aria-checked="' + on + '" tabindex="0" data-tier="' + o[0] + '">' +
            '<img src="' + TIER_CREST(o[0]) + '" alt="" loading="lazy">' +
            '<span class="tier-name">' + o[1] + '</span>' +
            '<span class="tier-n">' + (counts[o[0]] || 0).toLocaleString() + '</span>' +
            '<span class="tier-box" aria-hidden="true">' + (on ? '✓' : '') + '</span></div>';
        }).join('') +
        '<div class="tier-foot"><button type="button" class="tier-all">전체 선택</button><button type="button" class="tier-close">닫기</button></div>' +
      '</div></div>';
  };
  function bindTierSelect(k) {
    const dd = $('sv-' + k).querySelector('.tier-dd');
    if (!dd) return;
    const panel = dd.querySelector('.tier-panel');
    const setOpen = open => { tierPanelOpen = open; panel.hidden = !open; dd.querySelector('.tier-btn').setAttribute('aria-expanded', open); };
    const apply = tiers => { statTiers = tiers; showStats(k); };
    dd.querySelector('.tier-btn').addEventListener('click', () => setOpen(panel.hidden));
    dd.querySelector('.tier-close').addEventListener('click', () => setOpen(false));
    dd.querySelector('.tier-all').addEventListener('click', () => apply(ALL_TIERS.slice()));
    dd.querySelectorAll('.tier-item').forEach(it => {
      const toggle = () => {
        const t = it.dataset.tier;
        const next = statTiers.includes(t) ? statTiers.filter(x => x !== t) : ALL_TIERS.filter(x => x === t || statTiers.includes(x));
        if (!next.length) return; // 티어는 최소 하나는 골라야 함
        dd.querySelectorAll('.tier-item').forEach(x => {
          const on = next.includes(x.dataset.tier);
          x.classList.toggle('on', on);
          x.setAttribute('aria-checked', on);
          x.querySelector('.tier-box').textContent = on ? '✓' : '';
        });
        apply(next);
      };
      it.addEventListener('click', toggle);
      it.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggle(); } });
    });
  }
  // 목록 바깥을 누르면 닫음
  document.addEventListener('click', e => {
    if (!tierPanelOpen || e.target.closest('.tier-dd')) return;
    tierPanelOpen = false;
    document.querySelectorAll('.tier-panel').forEach(p => { p.hidden = true; });
    document.querySelectorAll('.tier-btn').forEach(b => b.setAttribute('aria-expanded', 'false'));
  });

  // 마지막으로 받은 순위를 브라우저에 저장 (다시 왔을 때 바로 보여 주는 용도, 하루 지나면 안 씀)
  function readSaved(path) {
    try {
      const s = JSON.parse(localStorage.getItem('tft.saved:' + path) || 'null');
      return s && Date.now() - s.at < 86400e3 ? s.data : null;
    } catch (e) { return null; }
  }
  function writeSaved(path, data) {
    try { localStorage.setItem('tft.saved:' + path, JSON.stringify({ at: Date.now(), data })); } catch (e) { /* 저장 공간이 없으면 그냥 넘어감 */ }
  }

  // 티어를 체크하거나 빼면 바로 다시 불러옴:
  // - 연달아 눌러도 기다리지 않고, 마지막으로 고른 조합의 결과만 화면에 씀 (앞선 요청의 늦은 답은 버림)
  // - 받는 동안 화면을 비우지 않고 지금 표를 흐리게만 해 둠 (새로고침처럼 깜빡이지 않게)
  // - 한 번 받은 티어 조합은 이 페이지에 기억해 두고 다시 고르면 바로 보여 줌
  async function showStats(k, patch) {
    const v = view[k], box = $('sv-' + k);
    const asked = tiersKey();
    if (v.data && v.data.tierAsked === asked && (patch == null || patch === v.data.patch)) { renderStats(k); return; }
    const path = '/api/stats?type=' + VIEWS[k].type + '&tiers=' + asked + (patch ? '&patch=' + encodeURIComponent(patch) : '');
    v.cache = v.cache || {};
    const seq = v.seq = (v.seq || 0) + 1;
    const keepOpen = data => { if (!v.data || v.data.patch !== data.patch) { v.open = new Set(); v.details = {}; } };
    if (v.cache[path]) {
      keepOpen(v.cache[path]);
      v.data = v.cache[path];
      box.classList.remove('sv-busy');
      renderStats(k);
      return;
    }
    if (!v.data) box.innerHTML = '<div class="state"><span>' + VIEWS[k].noun + ' 통계를 불러오는 중…</span></div>';
    else box.classList.add('sv-busy');
    try {
      const fresh = api(path).then(d => Object.assign(d, { tierAsked: asked }));
      // 처음 열 때 전에 본 순위가 이 브라우저에 있으면 먼저 그걸 보여 주고, 새 순위가 오면 바꿈
      const saved = !v.data && readSaved(path);
      if (saved) {
        await Promise.all([loadDD(), loadChampInfo()]);
        if (seq !== v.seq) return;
        v.data = Object.assign(saved, { tierAsked: asked });
        v.open = new Set();
        v.details = {};
        renderStats(k);
      }
      const [data] = await Promise.all([
        fresh,
        loadDD(),
        loadChampInfo() // 코스트·럭스 형태 표시에 필요
      ]);
      writeSaved(path, data);
      v.cache[path] = data;
      if (seq !== v.seq) return; // 그 사이 다른 티어를 골랐으면 이 결과는 쓰지 않음
      keepOpen(data);
      v.data = data;
      renderStats(k);
    } catch (e) {
      if (seq === v.seq) box.innerHTML = errorBox(e.code);
    } finally {
      if (seq === v.seq) box.classList.remove('sv-busy');
    }
  }

  // 목록(/api/stats)과 상세(/api/deck)는 받은 시점이 달라서, 그 사이 새로 모인 게임만큼 판수가 어긋날 수 있음.
  // 상세를 받으면 목록 줄의 숫자도 상세(더 최신) 값으로 맞춰 줌
  function syncRowFromDetail(v, id, tr) {
    const d = v.details[id];
    if (!d || d.error || !d.games) return;
    const src = (v.data.rows || []).find(r => r.id === id);
    if (!src || src.games === d.games) return;
    Object.assign(src, { games: d.games, place_sum: d.place_sum, top4: d.top4, wins: d.wins });
    if (!tr || !tr.isConnected) return;
    const cells = tr.querySelectorAll('.c-stat');
    const set = (label, html) => { const c = [...cells].find(x => x.dataset.label === label); if (c) c.innerHTML = html; };
    const pct = x => (x / d.games * 100).toFixed(1) + '%';
    set('평균 등수', '<b>' + (d.place_sum / d.games).toFixed(2) + '</b>');
    set('순방률', pct(d.top4));
    set('1등률', pct(d.wins));
    set('게임 수', d.games.toLocaleString());
  }

  const CHAMP_MIN_GAMES = 50;
  // 판 수 기준을 패치 게임 수에 맞춤: 패치 초반(게임이 FULL_GAMES판보다 적을 때)은 게임 수에 비례해 낮추고(최소 low판),
  // FULL_GAMES판이 넘으면 원래 기준(full판)
  const FULL_GAMES = 5000;
  const minFor = (full, low, games) => games >= FULL_GAMES ? full : Math.max(low, Math.round(full * (games || 0) / FULL_GAMES));
  const hasForms = id => {
    const key = champKey(id), c = champInfo[key];
    return !!c && Object.keys(champInfo).some(k => k !== key && k.startsWith(key) && champInfo[k].name.startsWith(c.name + '('));
  };
  function rowsFor(k) {
    const v = view[k], d = v.data;
    if (k === 'decks') noteStyles(d.rows);
    let rows = d.rows.map(r => {
      const o = { id: r.id, games: r.games, avg: r.place_sum / r.games, top4: r.top4 / r.games, win: r.wins / r.games };
      if (k === 'champs') {
        // 럭스 형태 줄(DA_18_Lux_Inferno …)은 "럭스(지옥불)"처럼 형태 이름으로, 그림은 기본 럭스 그림
        const info = champ(r.id), form = champInfo[champKey(r.id)];
        Object.assign(o, { name: form && form.name.includes('(') ? form.name : info.name, img: info.img, cost: info.cost || 0, three: (r.three_star || 0) / r.games });
      } else if (k === 'items' || k === 'augs') {
        const info = k === 'items' ? item(r.id) : augment(r.id);
        // 증강으로 받는 상징(…Augment)은 일반 상징과 이름이 같아서 "(증강)"을 붙여 구분
        Object.assign(o, { name: info.name + (k === 'items' && isAugEmblem(r.id) ? ' (증강)' : ''), img: info.img });
      } else {
        const [traitId, carryId] = r.id.split('|');
        const t = trait(traitId), c = carryId && carryId !== '-' ? champ(carryId) : null;
        let sample = [];
        try { sample = JSON.parse(r.sample || '[]'); } catch (e) {}
        let traits = [];
        try { traits = JSON.parse(r.traits || '[]'); } catch (e) {}
        traits.forEach(x => { if (x.id === traitId) x.main = true; });
        const style = deckStyle(r);
        // 자주 나온 챔피언 순(서버 units)이 있으면 그걸로, 없으면 첫 보드 샘플
        if (r.units && r.units.length) sample = r.units.map(u => u.id);
        Object.assign(o, { name: t.name + (c ? ' · ' + c.name : ''), trait: t, carry: c, sample, traits, style, slots: deckSlots(style, r), stars3: r.stars3, emblems: r.emblems });
      }
      return o;
    });
    if (k === 'items') rows = rows.filter(r => { const c = itemCat(r.id); return c && (v.cat === 'all' || c === v.cat); });
    // 덱은 챔피언 이름으로 찾음: 그 챔피언이 덱 그림에 들어 있는 덱을 모두 보여 줌
    const q = (v.q || '').trim();
    if (q && k === 'decks') rows = rows.filter(r => deckShownIds(r).some(id => searchHit(champSearchText(champ(id).name), q)));
    else if (q) rows = rows.filter(r => searchHit(k === 'items' ? itemSearchText(r.name) : k === 'champs' ? champSearchText(r.name) : r.name, q));
    // 판 수가 너무 적은 줄(막 모이기 시작한 럭스 형태 등)은 등수가 들쭉날쭉해서 빼고 보여 줌
    if (k === 'champs') rows = rows.filter(r => r.games >= CHAMP_MIN_GAMES);
    // 형태가 여러 개인 챔피언(럭스)은 형태를 모르는 "그냥 럭스" 줄은 빼고 형태별 줄만
    if (k === 'champs') rows = rows.filter(r => !hasForms(r.id));
    if (k === 'champs' && v.cost) rows = rows.filter(r => r.cost === v.cost);
    const dir = { avg: 1, top4: -1, win: -1, games: -1, three: -1 }[v.sort] || 1;
    rows.sort((a, b) => dir * (a[v.sort] - b[v.sort]) || (b.games - a.games));
    return rows;
  }

  function renderStats(k) {
    const v = view[k], d = v.data, box = $('sv-' + k);
    if (!d.patch || !d.rows.length) {
      box.innerHTML = '<div class="state"><b>' + tierLabel() + ' 게임을 아직 모으는 중이에요</b><span>서버가 1분마다 아이언~챌린저 랭크 게임을 모아요. 조금 뒤에 다시 보거나 다른 티어를 골라 보세요.</span>' +
        tierSelect(k) + '</div>';
      bindTierSelect(k);
      return;
    }
    box.innerHTML = '<div class="panel">' +
      '<div class="sv-bar">' +
        tierSelect(k) +
        '<input type="search" id="svq-' + k + '" placeholder="' + (k === 'decks' ? '챔피언 이름으로 덱 찾기' : VIEWS[k].noun + ' 이름 검색') + '" value="' + esc(v.q) + '">' +
        // 패치는 고르지 않고 지금 패치만 검색 칸 옆에 글자로 보여 줌
        '<span class="sv-patch">패치 ' + esc(((d.patches || []).find(p => p.patch === d.patch) || {}).display || d.patch) + '</span>' +
        (d.updated ? '<span class="sv-info">' + ago(d.updated) + ' 업데이트</span>' : '') +
      '</div>' +
      // 코스트·아이템 종류 버튼은 선택 상자 아래 줄에 따로
      (k === 'champs' ? '<div class="cost-filter sv-filters">' + [0, 1, 2, 3, 4, 5].map(c =>
        '<button type="button" data-cost="' + c + '" aria-pressed="' + (v.cost === c) + '"' + (c ? ' style="--tc:' + COST_VAR(c) + '"' : '') + '>' + (c ? c + '코' : '전체') + '</button>').join('') + '</div>' : '') +
      (k === 'items' ? '<div class="cost-filter sv-filters">' + ITEM_CATS.map(c =>
        '<button type="button" data-cat="' + c[0] + '" aria-pressed="' + (v.cat === c[0]) + '">' + c[1] + '</button>').join('') + '</div>' : '') +
      '<div class="scroll" id="svtbl-' + k + '"></div>' +
      '<div class="hint">평균 등수가 낮을수록 좋아요 (1~8등). 게임 수가 적으면 숫자가 크게 흔들려요.</div>' +
      '</div>';
    renderTable(k);

    bindTierSelect(k);
    // 검색창은 그대로 두고 표만 다시 그려야 한글 입력(조합 중인 글자)이 깨지지 않음
    $('svq-' + k).addEventListener('input', e => { v.q = e.target.value; renderTable(k); });
    const pick = (attr, set) => box.querySelectorAll('[' + attr + ']').forEach(b => b.addEventListener('click', () => {
      set(b.getAttribute(attr));
      box.querySelectorAll('[' + attr + ']').forEach(x => x.setAttribute('aria-pressed', x === b));
      renderTable(k);
    }));
    pick('data-cost', c => { v.cost = Number(c); });
    pick('data-cat', c => { v.cat = c; save('tft.itemcat', c); });
  }

  // 순위 표만 다시 그림 (검색·정렬·필터를 바꿀 때)
  function renderTable(k) {
    const v = view[k], box = $('svtbl-' + k);
    const rows = rowsFor(k);
    const pct = x => (x * 100).toFixed(1) + '%';
    const th = (key, label) => '<th><button type="button" data-sort="' + key + '" aria-pressed="' + (v.sort === key) + '">' + label + (v.sort === key ? ' ▾' : '') + '</button></th>';

    let h = '<table class="stat-table st-' + k + '"><thead><tr>' +
        '<th class="l" style="text-align:center">#</th>' + (k === 'decks' ? '<th class="l">유형</th>' : '') + '<th class="l">' + VIEWS[k].noun + '</th>' +
        (k === 'decks' ? '<th class="l">자주 나온 구성 · 시너지</th>' : '') +
        th('avg', '평균 등수') + th('top4', '순방률') + th('win', '1등률') + (k === 'champs' ? th('three', '3성률') : '') + th('games', '게임 수') +
      '</tr></thead><tbody>';

    if (!rows.length) h += '<tr><td colspan="8" style="text-align:center;color:var(--muted);font-family:var(--body);padding:24px">조건에 맞는 ' + VIEWS[k].noun + '이(가) 없어요.' + (k === 'decks' ? ' 최소 판수를 낮춰 보세요.' : '') + '</td></tr>';
    rows.slice(0, 200).forEach((r, i) => {
      let nameCell;
      if (k === 'decks') {
        nameCell = '<div class="nm">' + traitIcon({ id: r.id.split('|')[0], style: 4, n: '' }) +
          (r.carry ? img(r.carry.img, '', r.carry.name, '--cc:' + COST_VAR(r.carry.cost)) : '') +
          '<b>' + esc(r.trait.name) + (r.carry ? '<small>' + esc(r.carry.name) + ' 캐리</small>' : '') + '</b></div>' +
          '<div class="em-tags">' + emblemTags((r.emblems || []).slice(0, 1)) + '</div>'; // 칸이 좁아서 가장 많이 쓴 상징 하나만
      } else {
        nameCell = '<div class="nm">' + img(r.img, '', r.name, r.cost ? '--cc:' + COST_VAR(r.cost) : '') + '<b>' + esc(r.name) + '</b></div>';
      }
      const avgCls = r.avg <= 4.2 ? 'good' : r.avg >= 4.7 ? 'bad' : '';
      const open = k === 'decks' && v.open.has(r.id);
      h += '<tr' + (k === 'decks' ? ' class="deck-row' + (open ? ' open' : '') + '" data-deck="' + esc(r.id) + '" tabindex="0" title="눌러서 덱 상세 보기"' : '') + '>' +
        '<td class="l c-rank" style="text-align:center;font-family:var(--mono)">' + (i + 1) + '</td>' +
        // 덱 유형 (1코·2코·3코 리롤, 8렙, 9렙): 운영 정보가 쌓이기 전에는 "집계 중"
        (k === 'decks' ? '<td class="l c-type">' + (r.style ? '<span class="style-tag ' + r.style + '">' + STYLE_LABEL[r.style] + '</span>' : '<span class="style-wait">집계 중</span>') + '</td>' : '') +
        '<td class="l c-name">' + nameCell + '</td>' +
        // 구성(챔피언) 아래 줄에 켜진 시너지
        (k === 'decks' ? '<td class="l c-comp"><div class="deck-comp">' + deckUnits(r.sample, r.traits, r.style, r.stars3, r.emblems, r.slots) + traitChips(withoutSolo(r.traits, soloOwners(r.traits, deckShownIds(r))), 30, null, '', true) + '</div></td>' : '') +
        // 휴대폰에서는 표 대신 카드로 보여서, 숫자 칸마다 이름(data-label)을 붙여 둠
        '<td class="c-stat ' + avgCls + '" data-label="평균 등수"><b>' + r.avg.toFixed(2) + '</b></td><td class="c-stat" data-label="순방률">' + pct(r.top4) + '</td><td class="c-stat" data-label="1등률">' + pct(r.win) + '</td>' +
        (k === 'champs' ? '<td class="c-stat" data-label="3성률">' + pct(r.three) + '</td>' : '') +
        '<td class="c-stat" data-label="게임 수">' + r.games.toLocaleString() + '</td></tr>'; // 펼치기 화살표는 뺌 (덱 줄을 누르면 펼쳐짐)
      if (open) h += detailRowHtml(v, r.id, true);
    });
    box.innerHTML = h + '</tbody></table>';
    fitTraitChips(box);

    box.querySelectorAll('[data-sort]').forEach(b => b.addEventListener('click', () => { v.sort = b.dataset.sort; renderTable(k); }));
    box.querySelectorAll('[data-deck]').forEach(tr => {
      const toggle = () => toggleDeck(k, tr.dataset.deck, tr);
      tr.addEventListener('click', toggle);
      tr.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggle(); } });
    });
  }

  /* ---------- 덱 상세 ---------- */
  // 펼치기·접기는 표 전체를 다시 그리지 않고 상세 줄만 넣고 빼서, 높이가 부드럽게 바뀌게 함
  const DETAIL_MS = 350;
  const detailLoading = '<div class="hint" style="text-align:center">덱 상세를 불러오는 중…</div>';

  // 덱 순위 줄의 유형 (상세 보드에 놓을 기물 수를 정할 때)
  function rowStyle(v, id) {
    const r = v.data && v.data.rows.find(x => x.id === id);
    return r ? deckStyle(r) : null;
  }
  function detailRowHtml(v, id, open) {
    return '<tr class="deck-detail" data-for="' + esc(id) + '"><td colspan="8"><div class="dd-anim' + (open ? ' open' : '') + '"><div><div class="dd-inner">' +
      (v.details[id] ? deckDetail(v.details[id], null, rowStyle(v, id)) : detailLoading) + '</div></div></div></td></tr>';
  }

  function setRowOpen(tr, open) {
    tr.classList.toggle('open', open);
    const c = tr.querySelector('.chev');
    if (c) c.textContent = open ? '▴' : '▾';
  }

  function collapseDetail(row) {
    row.querySelector('.dd-anim').classList.remove('open');
    setTimeout(() => row.remove(), DETAIL_MS);
  }

  async function toggleDeck(k, id, tr) {
    const v = view[k];
    // 여러 덱을 같이 펼쳐 둘 수 있음: 누른 덱만 열고 닫고, 다른 덱은 그대로 둠
    if (v.open.has(id)) {
      v.open.delete(id);
      setRowOpen(tr, false);
      const d = tr.nextElementSibling;
      if (d && d.classList.contains('deck-detail')) collapseDetail(d);
      return;
    }

    v.open.add(id);
    setRowOpen(tr, true);

    // 내용을 먼저 받아 두고 펼쳐야, 펼치는 움직임과 화면 내리기가 한 번에 끝남 (중간에 한 번 더 움직이지 않음)
    if (!v.details[id]) {
      // 받는 중에 닫았다 다시 열면 요청을 또 하지 않음 (예전엔 두 요청이 끝날 때마다 상세가 하나씩, 2개가 생겼음)
      v.pending = v.pending || new Set();
      if (v.pending.has(id)) return;
      v.pending.add(id);
      tr.classList.add('loading');
      try {
        // 배치 추정에 챔피언 사거리가 필요해서 챔피언 데이터도 같이 기다림
        [v.details[id]] = await Promise.all([
          api('/api/deck?patch=' + encodeURIComponent(v.data.patch) + '&tiers=' + v.data.tierAsked + '&id=' + encodeURIComponent(id)),
          loadChampInfo(),
        ]);
      } catch (e) {
        v.details[id] = { error: true };
      }
      v.pending.delete(id);
      tr.classList.remove('loading');
      syncRowFromDetail(v, id, tr);
      if (!v.open.has(id)) return;
      if (!tr.isConnected) {
        // 불러오는 동안 표가 다시 그려졌으면, 새로 그려진 상세 줄의 내용만 바꿈
        $('sv-' + k).querySelectorAll('tr.deck-detail').forEach(d => {
          if (d.dataset.for === id) d.querySelector('.dd-inner').innerHTML = deckDetail(v.details[id], null, rowStyle(v, id));
        });
        return;
      }
    }

    // 같은 덱의 상세 줄이 이미 있으면(닫히는 중인 것 포함) 지우고 하나만
    $('sv-' + k).querySelectorAll('tr.deck-detail').forEach(d => { if (d.dataset.for === id) d.remove(); });
    const holder = document.createElement('tbody');
    holder.innerHTML = detailRowHtml(v, id, false);
    const row = holder.firstElementChild;
    tr.after(row);
    const anim = row.querySelector('.dd-anim');
    const finalHeight = row.querySelector('.dd-inner').offsetHeight;
    anim.getBoundingClientRect(); // 닫힌 상태를 한 번 그리게 한 뒤 열어야 펼쳐지는 움직임이 보임
    anim.classList.add('open');
    fitOnScreen(tr, finalHeight);
  }

  // 펼쳐질 상세의 끝이 화면 밖이면, 펼쳐지는 것과 동시에 같은 속도로 화면을 내려서
  // 누른 줄부터 상세 끝까지 한 화면에 들어오게 함 (누른 줄이 상단 메뉴 밑으로 숨을 만큼은 내리지 않음)
  function fitOnScreen(tr, detailHeight) {
    const header = document.querySelector('.topbar');
    const rect = tr.getBoundingClientRect();
    const top = rect.top - (header ? header.offsetHeight : 0) - 8;
    const overflow = rect.bottom + detailHeight - window.innerHeight + 12;
    if (overflow > 0 && top > 0) smoothScrollBy(Math.min(overflow, top), DETAIL_MS);
  }

  // 브라우저나 Windows 설정에 따라 기본 부드러운 스크롤이 꺼져 있어도 항상 부드럽게 움직이도록 직접 움직임
  // (펼치기 CSS의 ease와 비슷한 곡선)
  let scrollAnim = 0;
  function smoothScrollBy(dy, ms) {
    const start = window.scrollY, t0 = performance.now(), my = ++scrollAnim;
    const ease = t => 1 - Math.pow(1 - t, 3);
    const step = now => {
      if (my !== scrollAnim) return;
      const t = Math.min(1, (now - t0) / ms);
      window.scrollTo(0, start + dy * ease(t));
      if (t < 1) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  }

  // pins: 상징 추천에서 고른 상징을 누구에게 줄지 ({ unit: [{ id, n, place_sum }] }) — 그 챔피언의 아이템 맨 앞에 넣음
  // style: 덱 유형(r1·l8·l9 …) → 보드에 놓을 기물 수
  // bumps: 상징 추천에서 고른 상징으로 올라가는 시너지 (덱 칸 시너지 줄과 같은 숫자로)
  function deckDetail(d, pins, style, bumps) {
    if (d.error) return '<div class="hint">덱 상세를 불러오지 못했어요. 잠시 후 다시 눌러 주세요.</div>';
    const total = d.hist.reduce((a, b) => a + b, 0);
    const max = Math.max(1, ...d.hist);
    let h = '<div class="dd">';

    // 시너지 (등수 분포 위, 같은 칸). 저장된 게 없으면 1~2등 보드 예시의 시너지로 보여 줌
    let traits = [];
    try { traits = JSON.parse(d.traits || '[]'); } catch (e) {}
    if (!traits.length && d.examples && d.examples[0]) {
      traits = d.examples[0].traits.slice().sort((a, b) => (b.style - a.style) || (b.n - a.n));
    }
    // 배치 보드 (덱 레벨만큼만 놓음: 8렙 덱 8명, 9렙 덱 9명. 유형을 모르면 평균 레벨로)
    const ds = deckUnitStats(d, pins);
    loadChampInfo();
    let picks = [];
    if (ds) {
      ds.units = ds.units.map(u => ({ ...u, variant: unitVariant(u.id, traits, ds.units.map(x => x.id)) }));
      const lvRow = { lv7: d.levels[0], lv8: d.levels[1], lv9: d.levels[2], lv10: d.levels[3] };
      const slots = style ? deckSlots(style, lvRow) : Math.min(10, Math.max(7, Math.round(ds.level)));
      picks = fillSlots(ds.units, slots, u => u.id);
    }
    // 고유 시너지는 그 챔피언이 보드에 있을 때만 (가끔만 넣는 아이번·드레이븐의 시너지는 빼기)
    const kept = picks.length ? traits.filter(t => !(isUnique(t) && shownTrait(t)) || soloOwners([t], picks.map(u => u.id)).size) : traits;
    // 순서는 덱 목록의 시너지 줄과 같게: 덱 이름 시너지 → 많이 켜진 순, 고유 시너지는 맨 뒤
    const mainId = (d.id || '').split('|')[0];
    kept.forEach(t => { if (t.id === mainId) t.main = true; });
    const withEm = bumps && bumps.length ? bumpedTraits(kept, bumps, true) : kept;
    const shown = [...sortTraits(withEm.filter(t => !isUnique(t))), ...sortTraits(withEm.filter(isUnique))];
    h += '<div class="dd-block">';
    if (shown.length) h += '<h3>시너지</h3>' + traitList(shown, true);

    // 등수 분포
    h += '<h3' + (shown.length ? ' style="margin-top:22px"' : '') + '>등수 분포</h3>';
    if (total) {
      h += '<div class="hist">' + d.hist.map((n, i) =>
        '<div><span>' + Math.round(n / total * 100) + '%</span><i style="height:' + Math.max(2, Math.round(n / max * 64)) + 'px;--hc:' + placeColor(i + 1) + '"></i><b>' + (i + 1) + '등</b></div>').join('') + '</div>' +
        '<div class="hint">최근 ' + total.toLocaleString() + '판 기준 · 평균 레벨 ' + (d.level_sum / total).toFixed(1) + '</div>';
    } else {
      h += '<div class="hint">등수 분포는 지금부터 모으기 시작했어요. 조금 뒤에 다시 보세요.</div>';
    }
    h += '</div>';

    // 배치 보드 + 챔피언별 자세히: 이 덱의 모든 게임 통계가 있으면 그걸로, 아직 적으면 1~2등 보드 예시로
    if (ds) {
      h += boardBlock(picks, ds);
      h += altList(ds, picks, d.examples || []);
    } else {
      h += '<div class="dd-block"><div class="hint">이 덱의 배치를 만들 게임을 모으는 중이에요.</div></div>';
    }
    return h + '</div>';
  }

  // 챔피언마다 { id, rarity, games, place_sum, s2, s3, items: [{id, n, place_sum}] (이 덱에서 많이 든 5개) } 와 기준 판 수
  function deckUnitStats(d, pins) {
    const total = d.hist.reduce((a, b) => a + b, 0);
    const level = total ? d.level_sum / total : 8;
    const units = d.units || [];
    if (units.length && units[0].games >= 5) {
      const games = Math.max(units[0].games, total);
      return { units: withItemSource(units, d, pins), games, level, from: '최근 ' + games.toLocaleString() + '판' };
    }
    const ex = d.examples || [];
    if (!ex.length) return null;
    const map = new Map();
    ex.forEach(b => {
      const seen = new Set();
      b.units.forEach(u => {
        if (seen.has(u.id)) return;
        seen.add(u.id);
        let s = map.get(u.id);
        if (!s) map.set(u.id, s = { id: u.id, rarity: u.rarity, games: 0, place_sum: 0, s2: 0, s3: 0, itemCount: {} });
        s.games++;
        s.place_sum += b.placement;
        if (u.star === 2) s.s2++;
        if (u.star === 3) s.s3++;
        // 1~2등 보드만 있어서 아이템별 평균 등수는 의미가 없으므로 횟수만 셈 (화면에는 "집계 중")
        // 같은 아이템을 두 개 들어도 한 번만 셈 (사용률이 100%를 넘지 않게)
        [...new Set(u.items)].forEach(it => {
          const c = s.itemCount[it] || (s.itemCount[it] = { id: it, n: 0, place_sum: 0 });
          c.n++;
        });
      });
    });
    const list = [...map.values()].map(s => ({ ...s,
      items: Object.values(s.itemCount).sort((a, b) => b.n - a.n).slice(0, 5) }));
    list.sort((a, b) => b.games - a.games || b.rarity - a.rarity);
    return { units: withItemSource(list, d, pins), games: ex.length, level: ex.reduce((a, b) => a + b.level, 0) / ex.length, from: '1~2등 보드 ' + ex.length + '개' };
  }

  // 추천 아이템: 이 덱에서 그 챔피언이 10판 이상 나왔으면 이 덱 기준,
  // 아니면 (덱 판수가 적어 들쭉날쭉하므로) 챔피언 전체 게임 기준. itemGames = 사용률의 분모
  // 상징은 추천 아이템에 넣지 않음 (상징을 든 챔피언은 덱 목록과 상징 추천에서 따로 표시)
  const DECK_ITEM_MIN = 10;
  const noEmblem = items => (items || []).filter(it => !/Emblem/i.test(it.id));
  function withItemSource(units, d, pins) {
    // 상징 추천에서 고른 상징: 그 상징을 가장 많이 든 챔피언의 아이템 맨 앞에 (일반 아이템은 그 뒤로 4개까지)
    const pin = u => (pins && pins[u.id]) || [];
    return units.map(u => {
      const all = (d.unitItems || {})[u.id];
      if (u.games < DECK_ITEM_MIN && all && all.games >= DECK_ITEM_MIN && all.items.length) {
        return { ...u, items: pin(u).concat(noEmblem(all.items)).slice(0, 5), itemGames: all.games, itemsFrom: 'all' };
      }
      return { ...u, items: pin(u).concat(noEmblem(u.items)).slice(0, 5), itemGames: u.games, itemsFrom: 'deck' };
    });
  }

  // 가장 많이 나온 별 (2성·3성이 절반 넘게 나오면 그 별)
  const starOf = u => u.s3 * 2 >= u.games ? 3 : (u.s2 + u.s3) * 2 >= u.games ? 2 : 1;
  const stars = n => '<span class="stars s' + n + '">' + '★'.repeat(n) + '</span>';
  const rate = (n, total) => Math.round(n / Math.max(1, total) * 100) + '%';
  // 그 아이템을 들었을 때 평균 등수 (등수 기록이 없으면 -)
  const itemAvg = it => it.place_sum ? (it.place_sum / it.n).toFixed(2) : '-';

  // 형태가 여러 개인 챔피언(럭스): 게임 기록에는 기본 럭스로만 나와서, 이 덱 시너지 중
  // 럭스 형태의 특성(지옥불·나무정령·요정 …)과 이름이 같은 것 가운데 인원이 가장 많은 것으로 추정
  // 럭스처럼 형태가 여럿인 챔피언: 게임 기록에는 형태가 없어서(DA_Lux18_Base) 켜진 시너지로 추측.
  // others(같은 보드의 다른 챔피언)를 주면, 그 챔피언들만으로는 모자라 럭스의 +2가 있어야 켜지는 시너지일 때만 그 형태로 봄
  // (예: 지옥불 2가 다른 챔피언으로 이미 켜져 있으면 지옥불 럭스라고 단정하지 않음 → 그냥 럭스)
  function unitVariant(id, traits, others) {
    const base = champKey(id), bi = champInfo[base];
    if (!bi) return null;
    const forms = Object.keys(champInfo).filter(k => k !== base && k.startsWith(base) && champInfo[k].name.startsWith(bi.name));
    if (!forms.length) return null;
    const active = (traits || []).map(t => ({ name: trait(t.id).name, n: t.n }));
    const has = (o, name) => ((champInfo[champKey(o)] || {}).traits || []).includes(name);
    const best = forms.map(k => ({ k, name: champInfo[k].traits[0], t: active.find(a => a.name === champInfo[k].traits[0]) }))
      .filter(x => x.t && (!others || x.t.n - others.filter(o => champKey(o) !== base && has(o, x.name)).length >= 2))
      .sort((a, b) => b.t.n - a.t.n)[0];
    return best ? best.k : null;
  }
  const unitName = u => (u.variant && champInfo[u.variant] ? champInfo[u.variant].name : champ(u.id).name);
  // 형태 챔피언 id(DA_18_Lux_Inferno)의 이름은 "럭스(지옥불)", 아니면 보통 이름
  const champLabel = id => { const c = champInfo[champKey(id)]; return c && c.name.includes('(') ? c.name : champ(id).name; };
  // 형태 챔피언 id → 기본 형태의 champInfo 열쇠 ("luxinferno" → "lux"), 형태가 아니면 null
  const formBase = id => {
    const key = champKey(id), c = champInfo[key];
    if (!c || !c.name.includes('(')) return null;
    return Object.keys(champInfo).find(k => k !== key && key.startsWith(k) && c.name.startsWith(champInfo[k].name + '(')) || null;
  };
  // 유물·아이템 추천 기록 { 챔피언 id: { games, place_sum, items } } 에서 형태별 줄을 기본 챔피언 줄에 합침
  function mergeUnitForms(units) {
    const ids = Object.keys(units), baseId = {};
    ids.forEach(id => { if (!formBase(id)) baseId[champKey(id)] = id; });
    const out = {};
    ids.forEach(id => {
      const b = formBase(id), to = (b && baseId[b]) || id, u = units[id];
      const m = out[to] || (out[to] = { games: 0, place_sum: 0, items: [] });
      m.games += u.games; m.place_sum += u.place_sum;
      u.items.forEach(it => {
        const x = m.items.find(y => y.id === it.id);
        if (x) { x.n += it.n; x.place_sum += it.place_sum; } else m.items.push({ ...it });
      });
    });
    return out;
  }

  // 대체 챔피언: 이 덱 판의 15% 이상에 나왔지만 배치에는 없는 챔피언, 많이 나온 순 5명까지
  // (5%짜리까지 다 넣으면 10명 넘게 나와서 무엇을 바꿔 넣는지 알 수 없음)
  const ALT_RATE = 0.15, ALT_MAX = 5;
  // 누구 자리에 들어가는지: 배치 챔피언 중 "늘 들어가지는 않는"(90% 미만) 자리부터,
  // 특성이 겹치고 같은 줄(근접/원거리)이고 코스트가 가까운 챔피언. 한 자리는 한 번만 짝지음.
  // 차지하는 자리 수가 같은 챔피언끼리만 바꿈 (장로 드래곤 2자리 ↔ 럭스 1자리는 안 됨) → 맞는 자리가 없으면 out: null (추가로 넣는 챔피언)
  function pairAlts(alts, picks, examples, total) {
    const info = id => champInfo[champKey(id)] || {};
    const melee = x => (((x.stats || {}).range) || 1) <= 1;
    const rateOf = p => p.games / Math.max(1, total);
    const flex = picks.filter(p => rateOf(p) < 0.9);
    const pool = flex.length >= alts.length ? flex : picks;
    const used = new Set();
    return alts.map(a => {
      const ai = info(a.id), aCost = costOf(a.id, a.rarity);
      // 1~2등 보드 예시에서 이 챔피언이 있을 때 빠져 있던 배치 챔피언 (예시가 적어서 약하게만 반영)
      const missing = {};
      examples.filter(b => b.units.some(u => u.id === a.id)).forEach(b => {
        picks.forEach(p => { if (!b.units.some(u => u.id === p.id)) missing[p.id] = (missing[p.id] || 0) + 1; });
      });
      const score = p => {
        const pi = info(p.id);
        const shared = (ai.traits || []).filter(t => (pi.traits || []).includes(t)).length;
        return shared * 3 + (melee(ai) === melee(pi) ? 2 : 0) - Math.abs(aCost - costOf(p.id, p.rarity))
          + (1 - rateOf(p)) * 6 + (missing[p.id] || 0) * 2;
      };
      const fit = pool.filter(p => unitSize(p.id) === unitSize(a.id));
      const free = fit.filter(p => !used.has(p.id));
      const best = (free.length ? free : fit).slice().sort((x, y) => score(y) - score(x))[0];
      if (!best) return { a, out: null };
      used.add(best.id);
      return { a, out: best };
    });
  }

  function altList(ds, picks, examples) {
    const onBoard = new Set(picks.map(u => u.id));
    const total = Math.max(1, ds.games);
    const alts = ds.units.filter(u => !onBoard.has(u.id) && u.games / total >= ALT_RATE)
      .sort((a, b) => b.games - a.games).slice(0, ALT_MAX);
    if (!alts.length || !picks.length) return '';
    const pct = u => Math.round(u.games / total * 100) + '%';
    const chip = u => {
      const c = champ(u.id), cost = costOf(u.id, u.rarity);
      return '<span class="ut-champ alt-chip"' + tipAttrs(u, ds) + '>' + img(c.img, 'ut-img', c.name, 'border-color:' + COST_VAR(cost)) +
        '<span>' + esc(unitName(u)) + '<small>' + cost + '코스트 · ' + pct(u) + ' 판</small></span></span>';
    };
    return '<div class="dd-block dd-wide"><h3>대체 챔피언</h3><div class="alt-list">' + pairAlts(alts, picks, examples, total).map(x =>
      '<div class="alt-row">' + (x.out ? chip(x.out) + '<span class="alt-arrow">→</span>' : '<span class="alt-add">추가</span>') + chip(x.a) + '</div>'
    ).join('') + '</div><div class="hint">이 덱 판의 ' + Math.round(ALT_RATE * 100) + '% 이상에 나온 챔피언만 보여 줘요. 왼쪽 배치 챔피언 대신 오른쪽 챔피언을 넣기도 해요. 「추가」는 바꾸지 않고 레벨을 올려 하나 더 넣는 챔피언이에요. 숫자는 이 덱에서 그 챔피언이 나온 판 비율이에요 (' + ds.from + ' 기준).</div></div>';
  }

  /* ---------- 추정 배치 보드 ---------- */
  // Riot 게임 기록에는 보드 위치가 없어서, 챔피언 사거리(champions.json)로 줄을 정하고 든 아이템으로 순서를 정함:
  // 근접(사거리 1)은 앞줄 (탱커 아이템을 많이 들수록 가운데 앞), 사거리 2~3은 가운데 줄,
  // 원거리(4 이상)는 뒷줄 (딜러 아이템을 많이 들수록 구석). 사거리를 모르면 아이템으로만 판단
  const TANK_ITEMS = /Warmog|Bramble|Gargoyle|DragonsClaw|Redemption|FrozenHeart|SpectralGauntlet|NightHarvester|AdaptiveHelm|Crownguard|TitansResolve|Evenshroud|SteadfastHeart/i;
  const FRONT_COLS = [3, 2, 4, 1, 5, 0, 6];
  const BACK_COLS = [0, 6, 1, 5, 2, 4, 3];

  function estimateBoard(picks) {
    const units = picks.map(u => {
      // 판마다 든 탱커·딜러 아이템 수
      let tank = 0, carry = 0;
      u.items.forEach(it => { if (TANK_ITEMS.test(it.id)) tank += it.n; else carry += it.n; });
      tank /= u.itemGames || u.games; carry /= u.itemGames || u.games;
      const range = ((champInfo[champKey(u.id)] || {}).stats || {}).range;
      const role = range ? (range <= 1 ? 'front' : range <= 3 ? 'mid' : 'back')
        : tank >= 0.5 && tank >= carry ? 'front' : carry >= 1 ? 'back' : 'mid';
      return { ...u, role, weight: role === 'back' ? carry : tank - carry / 2 };
    });
    const board = [[], [], [], []].map(() => Array(7).fill(null));
    const put = (u, rows, cols) => {
      for (const r of rows) for (const c of cols) if (!board[r][c]) { board[r][c] = u; return; }
    };
    const by = role => units.filter(u => u.role === role).sort((a, b) => b.weight - a.weight || b.rarity - a.rarity);
    by('front').forEach(u => put(u, [0, 1], FRONT_COLS));
    by('back').forEach(u => put(u, [3, 2], BACK_COLS));
    by('mid').forEach(u => put(u, [1, 2, 0], FRONT_COLS));
    return board;
  }

  function boardBlock(picks, ds) {
    const board = estimateBoard(picks);
    let h = '<div class="dd-block"><h3>배치 <span class="tag-est">추정</span></h3><div class="board-label">▲ 앞줄 (적 쪽)</div><div class="board">';
    board.forEach((row, r) => {
      h += '<div class="hrow' + (r % 2 ? ' odd' : '') + '">' + row.map(u => {
        if (!u) return '<div class="hex-wrap"><div class="hex empty"></div></div>';
        const c = champ(u.id), cost = costOf(u.id, u.rarity);
        // 칸 위: 별, 오른쪽 위: 등장률, 칸 아래: 아이템과 이름
        return '<div class="hex-wrap"' + tipAttrs(u, ds) + '>' + stars(starOf(u)) +
          '<div class="hex" style="--cc:' + COST_VAR(cost) + '">' +
          (c.img ? '<img src="' + esc(c.img) + '" alt="' + esc(c.name) + '" decoding="async"' + onErr(c.img) + '>' : '<span>' + esc(c.name.slice(0, 2)) + '</span>') + '</div>' +
          '<div class="hex-items">' + u.items.slice(0, 3).map(it => { const x = item(it.id); return img(x.img, '', x.name); }).join('') + '</div>' +
          '<div class="hex-name">' + esc(unitName(u).replace(/^(.+) \((.+)\)$/, '$2 $1')) + '</div></div>';
      }).join('') + '</div>';
    });
    h += '</div><div class="board-label">▼ 뒷줄</div>' +
      '<div class="hint">Riot 게임 기록에는 보드 위치가 없어서, 근접 챔피언은 앞줄, 원거리 챔피언은 뒷줄에 놓고 아이템을 보고 탱커는 가운데 앞, 딜러는 구석에 놓은 추정 배치예요. 별은 가장 많이 나온 별 수예요.</div></div>';
    return h;
  }

  /* ---------- 챔피언 설명 카드 (마우스를 올리면) ---------- */
  // 칸에 챔피언 id와 이 덱 통계(등장률, 별, 아이템 사용률)를 적어 두고, 카드에서 꺼내 씀
  function tipAttrs(u, ds) {
    return ' data-unit="' + esc(u.id) + '" data-rarity="' + u.rarity + '" data-rate="' + rate(u.games, ds.games) +
      '" data-star="' + [u.games - u.s2 - u.s3, u.s2, u.s3].map(n => rate(n, u.games)).join(',') +
      '" data-items="' + esc(u.items.map(it => it.id + ':' + rate(it.n, u.itemGames) + ':' + itemAvg(it)).join(',')) +
      '" data-from="' + u.itemsFrom + '"' + (u.variant ? ' data-variant="' + esc(u.variant) + '"' : '') + ' tabindex="0"';
  }

  function champCard(el) {
    const id = el.dataset.unit, c = champ(id), info = champInfo[el.dataset.variant || champKey(id)] || {};
    const cost = costOf(id, el.dataset.rarity);
    const s = info.stats || {}, ab = info.ability || {};
    const desc = esc(ab.desc || '').replace(/\{\?\}/g, '<i class="q">?</i>').replace(/\n/g, '<br>');
    const [s1, s2, s3] = (el.dataset.star || '').split(',');
    const items = (el.dataset.items || '').split(',').filter(Boolean).map(x => {
      const [iid, pct, avg] = x.split(':'), it = item(iid);
      return '<span class="ct-item">' + img(it.img, '', it.name) + '<span>' + esc(it.name) + '</span><b>' + pct + '</b><i' + (avg === '-' ? ' class="wait">집계 중' : '>평균 ' + avg + '등') + '</i></span>';
    }).join('');
    const stat = (label, v) => v == null ? '' : '<span><em>' + label + '</em>' + v + '</span>';
    return '<div class="ct-head">' + img(c.img, 'ct-img', c.name, 'border-color:' + COST_VAR(cost)) +
        '<div><div class="ct-name">' + esc(info.name || c.name) + ' <span class="ct-cost" style="background:' + COST_VAR(cost) + '">' + cost + '코스트</span></div>' +
        '<div class="ct-traits">' + (info.traits || []).map(esc).join(' · ') + '</div></div></div>' +
      (info.stats ? '<div class="ct-stats">' + stat('체력', s.hp) + stat('공격력', s.ad) + stat('방어력', s.armor) + stat('마법 저항', s.mr) +
        stat('공격 속도', s.as) + stat('사거리', s.range) + stat('마나', (s.startMana || 0) + '/' + s.mana) + '</div>' : '') +
      (ab.name ? '<div class="ct-skill">' + (ab.icon ? img(ab.icon, 'ct-skill-img', ab.name) : '') + '<b>' + esc(ab.name) + '</b></div><div class="ct-desc">' + desc + '</div>' : '') +
      // 덱 목록의 그림에는 덱 통계가 없어서 챔피언 정보만 보여 줌
      (el.dataset.rate == null ? (el.closest('.deck-comp') ? '<div class="ct-note">덱을 누르면 이 덱에서의 등장률과 추천 아이템을 볼 수 있어요.</div>' : '') :
        '<div class="ct-sec">이 덱에서 <span>등장률 ' + esc(el.dataset.rate) + ' · 1성 ' + s1 + ' · 2성 ' + s2 + ' · 3성 ' + s3 + '</span></div>' +
        '<div class="ct-sec">추천 아이템 <span>(' + (el.dataset.from === 'all' ? '챔피언 전체 게임' : '이 덱') + ' 기준 사용률 · 들었을 때 평균 등수)</span></div>' +
        (items ? '<div class="ct-items">' + items + '</div>' : '<div class="ct-note">아직 이 챔피언의 아이템 기록이 모이지 않았어요.</div>')) +
      (/\{\?\}/.test(ab.desc || '') ? '<div class="ct-note">? 표시는 Riot 공개 데이터에 수치가 없어서 비워 둔 곳이에요.</div>' : '');
  }

  let tipEl = null, tipFor = null;
  function showTip(el) {
    if (tipFor === el) return;
    tipFor = el;
    if (!tipEl) { tipEl = document.createElement('div'); tipEl.className = 'champ-tip'; document.body.appendChild(tipEl); }
    const draw = () => {
      if (tipFor !== el) return;
      tipEl.innerHTML = champCard(el) + (isPhone() ? '<button type="button" class="ct-close">닫기</button>' : '');
      tipEl.style.display = 'block';
      // 휴대폰: 화면 아래쪽에 붙는 카드 (CSS .sheet)
      tipEl.classList.toggle('sheet', isPhone());
      if (isPhone()) { tipEl.style.left = tipEl.style.top = ''; return; }
      // 칸 오른쪽에 띄우고, 화면 밖으로 나가면 왼쪽이나 위로 옮김
      const r = el.getBoundingClientRect(), w = tipEl.offsetWidth, h = tipEl.offsetHeight;
      let x = r.right + 10, y = r.top + r.height / 2 - h / 2;
      if (x + w > window.innerWidth - 8) x = r.left - w - 10;
      if (x < 8) x = Math.max(8, Math.min(window.innerWidth - w - 8, r.left));
      y = Math.max(8, Math.min(window.innerHeight - h - 8, y));
      tipEl.style.left = x + 'px';
      tipEl.style.top = y + 'px';
    };
    draw();
    loadChampInfo().then(draw);
  }
  function hideTip() { tipFor = null; if (tipEl) tipEl.style.display = 'none'; }
  // 휴대폰(마우스 없음·좁은 화면): 챔피언을 누르면 카드, 카드 밖이나 닫기를 누르면 닫힘
  const isPhone = () => window.matchMedia('(hover: none), (max-width: 640px)').matches;
  document.addEventListener('mouseover', e => {
    if (isPhone()) return;
    // 챔피언 그림 구석의 고유 시너지 아이콘 위에서는 챔피언 카드 대신 시너지 이름 말풍선만
    if (e.target.closest && e.target.closest('.solo')) { if (tipFor) hideTip(); return; }
    const el = e.target.closest && e.target.closest('[data-unit]');
    if (el) showTip(el); else if (tipFor) hideTip();
  });
  document.addEventListener('click', e => {
    // 고유 시너지 아이콘을 누르면 시너지 이름만 (덱이 펼쳐지거나 챔피언 카드가 뜨지 않게)
    const solo = e.target.closest && e.target.closest('.solo [data-tip]');
    if (solo) { e.preventDefault(); e.stopPropagation(); hideTip(); solo.focus(); return; }
    if (!isPhone()) return;
    if (tipEl && tipEl.contains(e.target)) { if (e.target.closest('.ct-close')) hideTip(); return; }
    const el = e.target.closest && e.target.closest('[data-unit]');
    if (el) {
      // 덱 줄 안의 챔피언을 눌러도 덱이 펼쳐지지 않게
      e.preventDefault();
      e.stopPropagation();
      tipFor = null;
      showTip(el);
    } else if (tipFor) hideTip();
  }, true);
  document.addEventListener('focusin', e => { if (isPhone() || e.target.closest('.solo')) return; const el = e.target.closest && e.target.closest('[data-unit]'); if (el) showTip(el); });
  document.addEventListener('focusout', () => { if (!isPhone()) hideTip(); });
  window.addEventListener('scroll', () => { if (!isPhone()) hideTip(); }, { passive: true });

  /* ---------- 증강 도감 ---------- */
  // Riot 게임 기록에는 증강이 없어서 순위 대신 현재 세트 증강 목록을 실버 → 골드 → 프리즘 순서로 보여 줌.
  // 목록은 tools/build-augments.mjs 로 만든 augments.json
  const AUG_TIERS = [[1, '실버'], [2, '골드'], [3, '프리즘']];
  const augView = { data: null, tier: 0, q: '' };

  async function showAugments() {
    const box = $('sv-augs');
    if (!augView.data) {
      box.innerHTML = '<div class="state"><span>증강 목록을 불러오는 중…</span></div>';
      try {
        augView.data = await fetch((API || '') + '/augments.json').then(r => r.json());
      } catch (e) {
        box.innerHTML = errorBox('offline');
        return;
      }
    }
    box.innerHTML = '<div class="panel">' +
      '<div class="sv-bar">' +
        '<input type="search" id="aug-q" placeholder="증강 이름이나 설명 검색" value="' + esc(augView.q) + '">' +
        '<span class="sv-info">세트 ' + augView.data.set + ' 증강 ' + augView.data.augments.length + '개</span>' +
      '</div>' +
      '<div class="cost-filter sv-filters">' + [[0, '전체']].concat(AUG_TIERS).map(t =>
        '<button type="button" data-augtier="' + t[0] + '" aria-pressed="' + (augView.tier === t[0]) + '" class="aug-tier-btn t' + t[0] + '">' + t[1] + '</button>').join('') + '</div>' +
      '<div id="aug-list"></div>' +
      '<div class="hint">Riot 게임 기록에는 고른 증강이 들어 있지 않아서 증강별 평균 등수는 알 수 없어요. 증강 설명의 숫자는 게임 데이터 기준이에요.</div>' +
      '</div>';
    renderAugList();
    $('aug-q').addEventListener('input', e => { augView.q = e.target.value; renderAugList(); });
    box.querySelectorAll('[data-augtier]').forEach(b => b.addEventListener('click', () => {
      augView.tier = Number(b.dataset.augtier);
      box.querySelectorAll('[data-augtier]').forEach(x => x.setAttribute('aria-pressed', x === b));
      renderAugList();
    }));
  }

  function renderAugList() {
    const q = augView.q.trim();
    const list = augView.data.augments.filter(a =>
      (!augView.tier || a.tier === augView.tier) && (!q || searchHit(a.name + ' ' + a.desc, q)));
    let h = '';
    AUG_TIERS.forEach(([t, label]) => {
      const items = list.filter(a => a.tier === t);
      if (!items.length) return;
      h += '<h2 class="aug-head t' + t + '">' + label + ' 증강 <small>' + items.length + '개</small></h2><div class="aug-grid">' +
        items.map(a => '<div class="aug t' + t + '">' + img(a.icon, 'aug-ico', a.name) +
          '<div><b>' + esc(a.name) + '</b><p>' + esc(a.desc).replace(/\n/g, '<br>') + '</p></div></div>').join('') +
        '</div>';
    });
    $('aug-list').innerHTML = h || '<div class="hint" style="text-align:center;padding:24px">조건에 맞는 증강이 없어요.</div>';
  }

  /* ---------- 수호령 도감 (세트 18) ---------- */
  // 수호령도 Riot 게임 기록에 남지 않아서 성적 대신 목록과 설명만. 같은 이름은 일반 / 강화 / 프리즘 판을 한 칸에 모음.
  // 목록은 tools/build-wisps.mjs 로 만든 wisps.json
  const wispView = { data: null, q: '', only: 'all' };
  async function showWisps() {
    const box = $('sv-wisps');
    if (!wispView.data) {
      box.innerHTML = '<div class="state"><span>수호령 목록을 불러오는 중…</span></div>';
      try {
        wispView.data = await fetch((API || '') + '/wisps.json').then(r => r.json());
      } catch (e) {
        box.innerHTML = errorBox('offline');
        return;
      }
    }
    const d = wispView.data;
    box.innerHTML = '<div class="panel">' +
      '<div class="sv-bar">' +
        '<input type="search" id="wisp-q" placeholder="수호령 이름이나 설명 검색" value="' + esc(wispView.q) + '">' +
        '<span class="sv-info">세트 ' + d.set + ' 수호령 ' + d.wisps.length + '종</span>' +
      '</div>' +
      '<div class="cost-filter sv-filters">' + [['all', '전체'], ['prismatic', '프리즘판 있는 것']].map(t =>
        '<button type="button" data-wonly="' + t[0] + '" aria-pressed="' + (wispView.only === t[0]) + '">' + t[1] + '</button>').join('') + '</div>' +
      '<div id="wisp-list"></div>' +
      '<div class="hint">수호령은 Riot 게임 기록에 남지 않아서 수호령별 평균 등수는 알 수 없어요. 설명의 숫자는 게임 데이터 기준이에요.</div>' +
      '</div>';
    renderWispList();
    $('wisp-q').addEventListener('input', e => { wispView.q = e.target.value; renderWispList(); });
    box.querySelectorAll('[data-wonly]').forEach(b => b.addEventListener('click', () => {
      wispView.only = b.dataset.wonly;
      box.querySelectorAll('[data-wonly]').forEach(x => x.setAttribute('aria-pressed', x === b));
      renderWispList();
    }));
  }
  function renderWispList() {
    const q = wispView.q.trim();
    const text = w => [w.name, (w.base || {}).desc, (w.upgrade || {}).desc, (w.prismatic || {}).desc].join(' ').toLowerCase();
    const list = wispView.data.wisps.filter(w => (wispView.only === 'all' || w.prismatic) && (!q || searchHit(text(w), q)));
    // 강화판 설명이 일반판과 같으면 따로 적지 않음
    const line = (label, cls, v, prev) => v && v.desc && v.desc !== (prev || {}).desc
      ? '<p class="wisp-v ' + cls + '"><span>' + label + '</span>' + esc(v.desc).replace(/\n/g, '<br>') + '</p>' : '';
    $('wisp-list').innerHTML = list.length ? '<div class="aug-grid">' + list.map(w =>
      '<div class="aug wisp' + (w.prismatic ? ' has-p' : '') + '">' + img(w.icon, 'aug-ico', w.name) +
        '<div><b>' + esc(w.name) + '</b>' +
        (w.base ? '<p>' + esc(w.base.desc).replace(/\n/g, '<br>') + '</p>' : '') +
        line('강화', 'up', w.upgrade, w.base) + line('프리즘', 'pr', w.prismatic, w.upgrade || w.base) +
        '</div></div>').join('') + '</div>'
      : '<div class="hint" style="text-align:center;padding:24px">조건에 맞는 수호령이 없어요.</div>';
  }

  /* ---------- 상징 추천 ---------- */
  // 상징을 고르면 그 상징을 실제로 든 덱을 "상징을 넣은 판수"가 많은 순으로 보여 줌.
  // 상징을 든 판이 이보다 적은 덱은 숫자가 흔들려서 목록에서 뺌
  // 패치 초반에는 게임이 적어서 기준을 낮춤 (minFor: 이 패치 게임 수가 FULL_GAMES판이 되면 원래 기준)
  let EMBLEM_MIN = 20;
  // 상징 2개 이상 조합은 함께 넣은 판이 드물어서 기준을 낮춤
  let COMBO_MIN = 10;
  // picks: 고른 상징들 (여러 개 고를 수 있음, 고른 순서대로)
  // kind: 상징을 고른 뒤 보여 줄 덱 종류 (all 전체, reroll 리롤, l8 8렙, l9 9렙)
  // open/details: 펼쳐 둔 덱과 받아 둔 덱 상세 (덱 순위와 같은 /api/deck)
  // pins: 덱마다 고른 상징을 누구에게 주는지 (상세에서 그 챔피언 아이템 맨 앞에 상징을 넣음)
  // aug: 증강으로 받는 상징(…Augment)이 따로 있는 상징을 골랐을 때, 증강 쪽 기록을 볼지 (버튼은 하나, 목록 위에서 바꿈)
  const emView = { data: null, tiers: '', picks: [], loading: false, kind: 'all', open: new Set(), details: {}, pins: {}, aug: false, bumps: {} };
  const EM_KINDS = [['all', '전체'], ['reroll', '리롤'], ['l8', '8렙 운영'], ['l9', '9렙 밸류']];
  const kindOf = style => !style ? '' : style[0] === 'r' ? 'reroll' : style === 'l9' ? 'l9' : 'l8';

  async function showEmblems() {
    const box = $('sv-emblems');
    const asked = tiersKey();
    if (emView.data && emView.tiers === asked) { renderEmblems(); return; }
    if (emView.loading) return;
    emView.loading = true;
    box.innerHTML = '<div class="state"><span>상징 기록을 불러오는 중…</span></div>';
    try {
      const [data] = await Promise.all([api('/api/emblems?tiers=' + asked), loadDD(), loadChampInfo()]);
      emView.data = data;
      emView.tiers = asked;
      emView.open = new Set();
      emView.details = {};
      // 처음에는 아무 상징도 고르지 않은 상태로 시작
      emView.picks = emView.picks.filter(id => data.emblems.some(e => e.id === id));
      renderEmblems();
    } catch (e) {
      box.innerHTML = errorBox(e.code);
    } finally {
      emView.loading = false;
    }
  }

  // "○○ 상징 → [챔피언] 62% · 2.40등" : 이 덱에서 그 상징을 든 챔피언과 비율, 그때 평균 등수
  // 상징을 가장 많이 든 챔피언의 3템 구성: 고른 상징 중 이 챔피언이 주로 드는 것 + 그 덱에서 이 챔피언이 많이 든 아이템으로 3칸을 채움
  function emblemBuild(deck, unit, allPer) {
    const d = emView.data || {};
    const emblems = allPer.filter(q => q.x.holders && q.x.holders[0] && q.x.holders[0].unit === unit).map(q => q.e.id);
    const items = ((d.holderItems || {})[deck.id + '|' + unit] || []).filter(id => !emblems.includes(id));
    const build = emblems.concat(items).slice(0, 3);
    return build.length >= 2 ? build : null;
  }

  function emblemHolders(p, deck, showEmblemStats, allPer) {
    const it = item(p.e.id), label = emblemName(p.e.id);
    const holders = (p.x.holders || []).map((h, hi) => {
      const c = champ(h.unit), variant = unitVariant(h.unit, deck.traits, shownUnitIds(deck));
      return '<span class="em-holder' + (hi === 0 ? ' main' : '') + '" data-unit="' + esc(h.unit) + '"' + (variant ? ' data-variant="' + esc(variant) + '"' : '') + '>' +
        img(c.img, 'em-hold-img', c.name, '--cc:' + COST_VAR(costOf(h.unit))) +
        '<span>' + esc(unitName({ id: h.unit, variant })) + '</span><small>' + Math.round(h.n / (p.x.hn || p.x.n) * 100) + '% · ' + (h.place_sum / h.n).toFixed(1) + '등</small>' +
'</span>';
    }).join('');
    return '<div class="em-line"><span class="em-line-head">' + img(it.img, 'em-ico', it.name) + esc(label) +
      (showEmblemStats ? ' <b>' + (p.x.place_sum / p.x.n).toFixed(2) + '등</b> · ' + p.x.n + '판' : '') + '</span>' +
      (holders || '<small>기록 없음</small>') + '</div>';
  }

  function renderEmblems() {
    const box = $('sv-emblems'), d = emView.data;
    if (!d.emblems.length) { box.innerHTML = '<div class="state"><b>아직 상징 기록이 없어요</b><span>게임이 더 모이면 보여 드릴게요.</span></div>'; return; }
    const name = emblemName;
    // 증강으로 받는 같은 이름 상징: "X" ↔ "XAugment". 버튼은 X 하나만 두고, 증강 쪽은 목록 위에서 골라 봄
    const has = id => d.emblems.some(e => e.id === id);
    const baseOf = id => String(id).replace(/Augment$/, '');
    const augOf = id => d.emblems.find(e => e.id === id + 'Augment') || null;
    const effId = id => (emView.aug && augOf(id) ? id + 'Augment' : id);
    let h = '<div class="panel"><div class="sv-info" style="margin:0">패치 ' + esc(d.patch) + ' · 상징을 여러 개 골라도 돼요</div>' +
      '<div class="em-grid">' + d.emblems.filter(e => !(isAugEmblem(e.id) && has(baseOf(e.id)))).map(e => {
        const it = item(e.id), on = emView.picks.includes(e.id), aug = augOf(e.id);
        return '<button type="button" class="em-btn" data-emblem="' + esc(e.id) + '" aria-pressed="' + on + '">' +
          img(it.img, 'em-ico', it.name) + '<span>' + esc(name(e.id)) + '</span><small>' + (on ? '✓' : e.uses + (aug ? aug.uses : 0) + '회') + '</small></button>';
      }).join('') + '</div>' +
      (emView.picks.length > 1 ? '<button type="button" class="em-clear"><span aria-hidden="true">↺</span> 초기화</button>' : '') + '</div>';

    const picked = emView.picks.map(id => d.emblems.find(e => e.id === effId(id))).filter(Boolean);
    // 고른 상징 중 증강 상징이 따로 있는 것 → 목록 위 "증강 없음 / 증강 있음" 버튼
    const augPick = emView.picks.map(id => d.emblems.find(e => e.id === id)).find(e => e && augOf(e.id));
    const augBar = !augPick ? '' : '<div class="em-kinds em-aug" role="group" aria-label="증강 유무">' +
      [[false, '증강 없음', augPick.uses], [true, '증강 있음', augOf(augPick.id).uses]].map(([on, label, uses]) =>
        '<button type="button" class="em-kind" data-aug="' + (on ? 1 : 0) + '" aria-pressed="' + (emView.aug === on) + '">' + label + '<small>' + uses + '회</small></button>').join('') +
      '<span class="em-aug-note">' + esc(name(augPick.id)) + ' 상징은 증강으로 받은 것과 아닌 것의 기록이 달라요</span></div>';
    if (picked.length) {
      // 상징 1개: 그 상징을 든 판 기준. 2개 이상: 고른 상징을 한 보드에 "모두 함께" 넣은 판만 셈
      // (상징마다 따로 센 기록을 더하지 않음 → 등수·판수가 실제로 같이 넣었을 때 성적)
      let perOf;
      if (picked.length === 1) {
        const m = new Map(picked[0].decks.map(x => [x.deck, x]));
        perOf = id => (m.has(id) ? [{ e: picked[0], x: m.get(id) }] : []);
      } else {
        const want = picked.map(e => e.id);
        const fits = combo => { const set = combo.split('|'); return want.every(id => set.includes(id)); };
        const byDeck = new Map();
        (d.combos || []).filter(c => fits(c.combo)).forEach(c => {
          const t = byDeck.get(c.deck) || { n: 0, place_sum: 0, holders: new Map() };
          t.n += c.n; t.place_sum += c.place_sum;
          byDeck.set(c.deck, t);
        });
        (d.comboHolders || []).filter(h => fits(h.combo) && byDeck.has(h.deck) && want.includes(h.item)).forEach(h => {
          const t = byDeck.get(h.deck);
          const key = h.item + '\n' + h.unit;
          const x = t.holders.get(key) || { item: h.item, unit: h.unit, n: 0, place_sum: 0 };
          x.n += h.n; x.place_sum += h.place_sum;
          t.holders.set(key, x);
        });
        perOf = id => {
          const t = byDeck.get(id);
          if (!t) return [];
          return picked.map(e => {
            const together = [...t.holders.values()].filter(x => x.item === e.id).sort((a, b) => b.n - a.n).slice(0, 3);
            // 함께 넣은 판에서 누가 들었는지 기록이 아직 적으면(챔피언마다 2판 미만), 그 덱에서 이 상징만 따로 넣은 판 기준으로 보여 줌
            const solo = !together.length ? (e.decks || []).find(x => x.deck === id) : null;
            return { e, x: { n: t.n, place_sum: t.place_sum, holders: together.length ? together : (solo && solo.holders || []).slice(0, 3),
              hn: solo ? solo.n : 0, solo: !!(solo && (solo.holders || []).length) } };
          });
        };
      }
      const ids = picked.length === 1 ? picked[0].decks.map(x => x.deck) : Object.keys(d.decks).filter(id => perOf(id).length);
      noteStyles(Object.values(d.decks));
      const bumps = picked.map(e => emblemTrait(e.id));
      emView.pins = {};
      ids.forEach(id => {
        const pins = {};
        perOf(id).forEach(p => {
          const h = p.x.holders && p.x.holders[0];
          if (h) (pins[h.unit] = pins[h.unit] || []).push({ id: p.e.id, n: h.n, place_sum: h.place_sum });
        });
        emView.pins[id] = pins;
      });
      const together = true;
      const allRows = ids.map(id => {
        const deckRow = d.decks[id] || {};
        const [traitId, carryId] = id.split('|');
        let sample = [], traits = [];
        try { sample = JSON.parse(deckRow.sample || '[]'); } catch (err) {}
        try { traits = JSON.parse(deckRow.traits || '[]'); } catch (err) {}
        traits.forEach(x => { if (x.id === traitId) x.main = true; });
        if (deckRow.units && deckRow.units.length) sample = deckRow.units.map(u => u.id);
        const per = perOf(id);
        // 2개 이상이면 per마다 같은 판(함께 넣은 판)이라 첫 것만 셈
        const n = picked.length === 1 ? per[0].x.n : per[0].x.n, ps = picked.length === 1 ? per[0].x.place_sum : per[0].x.place_sum;
        const minN = n;
        return { id, per, n, minN, avgWith: ps / n, traitId, carryId, sample, traits,
          style: deckStyle(deckRow), slots: deckSlots(deckStyle(deckRow), deckRow), stars3: deckRow.stars3,
          games: deckRow.games || 0, avg: deckRow.games ? deckRow.place_sum / deckRow.games : 0, top4: deckRow.games ? deckRow.top4 / deckRow.games : 0 };
      });
      // 상징을 든 판이 적은 덱은 빼고, 그 상징을 많이 넣은 덱부터 (같으면 상징 넣었을 때 평균 등수 순)
      // 상징 1개: 그 시너지가 이 덱에 보통 켜져 있거나(2명 이상), 이 덱 플레이어의 6% 이상이 실제로 그 상징을 쓸 때만 추천
      // — 인기 덱은 떨어진 상징을 아무 데나 끼운 판이 많아서 "달빛 상징 → 나무정령 덱"처럼 엉뚱하게 올라옴
      // 덱마다 bumps: 고른 상징의 시너지가 덱에 몇 명 있는지(base) → 시너지 칸에 "2 → 3"으로 표시
      allRows.forEach(r => {
        r.bumps = bumps.map(b => {
          const t = r.traits.find(x => trait(x.id).name === b.name);
          return { ...b,
            // 이 덱에 그 시너지가 보통 켜져 있는지 (40% 이상, 2명 이상)
            usual: !!(t && shownTrait(t) && t.n >= 2),
            // 화면 그림에 보이는 챔피언 중 그 시너지 챔피언 수 (여기에 상징 +1).
            // 게임 기록의 보통 인원 수(t.n)는 이미 상징을 든 판이 섞여 있어서 쓰면 상징을 두 번 세게 됨 (엄호대 6→7 문제)
            base: shownUnitIds(r).filter(id => ((champInfo[champKey(id)] || {}).traits || []).includes(b.name)).length,
            exact: true };
        });
        emView.bumps[r.id] = r.bumps;
      });
      const fits = r => picked.length > 1 || r.bumps.every(b => b.usual || r.n / Math.max(1, r.games) >= 0.06);
      EMBLEM_MIN = minFor(20, 5, emView.data.matches);
      COMBO_MIN = minFor(10, 3, emView.data.matches);
      const minGames = picked.length > 1 ? COMBO_MIN : EMBLEM_MIN;
      const rows = allRows.filter(r => r.minN >= minGames && fits(r)).sort((a, b) => (b.n - a.n) || (a.avgWith - b.avgWith));
      // 덱 종류 필터 (리롤·8렙·9렙): 종류마다 몇 개인지 같이 보여 줌
      const kindCount = Object.fromEntries(EM_KINDS.map(([k]) => [k, k === 'all' ? rows.length : rows.filter(r => kindOf(r.style) === k).length]));
      if (emView.kind !== 'all' && !kindCount[emView.kind]) emView.kind = 'all';
      const shown = emView.kind === 'all' ? rows : rows.filter(r => kindOf(r.style) === emView.kind);
      const kindBar = '<div class="em-kinds" role="group" aria-label="덱 종류">' + EM_KINDS.map(([k, label]) =>
        '<button type="button" class="em-kind' + (k === 'all' ? '' : ' ' + k) + '" data-kind="' + k + '" aria-pressed="' + (emView.kind === k) + '"' + (kindCount[k] ? '' : ' disabled') + '>' +
          label + '<small>' + kindCount[k] + '</small></button>').join('') + '</div>';
      const title = picked.map(e => name(e.id)).join(' + ') + ' 상징과 어울리는 덱';
      const hint = picked.length === 1
        ? '이 상징을 많이 넣은 덱부터 보여 줘요.'
        : '고른 상징을 한 보드에 모두 함께 넣은 판만 센 성적이에요. 상징마다 따로 센 기록은 더하지 않았어요.';
      h += '<div class="panel" style="margin-top:14px"><div class="em-head"><span class="em-icons">' +
        picked.map(e => { const it = item(e.id); return img(it.img, 'em-ico big', it.name); }).join('') + '</span>' +
        '<div><h2>' + esc(title) + '</h2><div class="hint">' + hint + ' 덱마다 상징을 누구에게 줬는지(비율 · 그때 평균 등수)도 나와요.</div></div></div>' +
        augBar + (rows.length ? kindBar : '') +
        (shown.length ? '<div class="em-decks">' + shown.slice(0, 20).map((r, i) => {
          const t = trait(r.traitId), c = r.carryId && r.carryId !== '-' ? champ(r.carryId) : null;
          const cls = r.avgWith <= 4 ? 'good' : r.avgWith >= 4.7 ? 'bad' : '';
          const open = emView.open.has(r.id);
          return '<div class="em-deck' + (open ? ' open' : '') + '" data-deck="' + esc(r.id) + '" tabindex="0" title="눌러서 덱 상세 보기">' +
            // 덱 순위와 같은 칸 순서: 순위 · 유형 · 덱 이름 · 구성과 시너지 · 숫자
            '<div class="em-rank">' + (i + 1) + '</div>' +
            '<div class="em-head">' +
              '<div class="em-type">' + (r.style ? '<span class="style-tag ' + r.style + '">' + STYLE_LABEL[r.style] + '</span>' : '<span class="style-wait">집계 중</span>') + '</div>' +
              '<div class="nm">' + traitIcon({ id: r.traitId, style: 4, n: '' }) +
              (c ? img(c.img, '', c.name, '--cc:' + COST_VAR(costOf(r.carryId))) : '') +
              '<b>' + esc(t.name) + (c ? '<small>' + esc(c.name) + ' 캐리</small>' : '') + '</b></div>' +
            '</div>' +
            '<div class="em-main">' +
              // 고른 상징마다 가장 많이 든 챔피언 그림에 상징을 붙여서, 누구에게 주는지 한눈에 보이게
              (r.sample.length ? '<div class="deck-comp">' + deckUnits(r.sample, r.traits, r.style, r.stars3,
                r.per.filter(p => p.x.holders && p.x.holders[0]).map(p => ({ id: p.e.id, holder: p.x.holders[0].unit, holderRate: p.x.holders[0].n / p.x.n, always: true, build: emblemBuild(r, p.x.holders[0].unit, r.per) })), r.slots) +
                traitChips(withoutSolo(r.traits, soloOwners(r.traits, shownUnitIds(r))), 30, r.bumps, '', true) + '</div>' : '') +
            '</div>' +
            // 숫자: "상징 넣었을 때"와 "덱 전체"로 묶고, 숫자마다 위에 이름 (덱 순위 표처럼)
            '<div class="em-stats">' +
              '<div class="es-g"><div class="es-h">상징 넣었을 때</div>' +
                '<div class="es-c"><small>평균 등수</small><b class="' + cls + '">' + r.avgWith.toFixed(2) + '</b></div>' +
                '<div class="es-c"><small>게임 수</small><b>' + r.n.toLocaleString() + '</b></div></div>' +
              (r.games ? '<div class="es-g"><div class="es-h">덱 전체</div>' +
                '<div class="es-c"><small>평균 등수</small><b>' + r.avg.toFixed(2) + '</b></div>' +
                '<div class="es-c"><small>순방률</small><b>' + Math.round(r.top4 * 100) + '%</b></div>' +
                '<div class="es-c"><small>게임 수</small><b>' + r.games.toLocaleString() + '</b></div></div>' : '') +
            '</div>' +
            // 상징마다 누구에게 줬는지 (그 덱에서 그 상징을 든 챔피언, 많이 든 순)
            // 상징마다 든 챔피언: 제목 한 번 + 상징별 한 묶음 (같이 넣은 판 등수·판수는 오른쪽 숫자와 같아서 줄마다 되풀이하지 않음)
            '<div class="em-per"><div class="em-per-h">상징을 든 챔피언 <small>비율 · 그때 평균 등수</small></div>' +
              r.per.map(p => emblemHolders(p, r, false, r.per)).join('') + '</div>' +
            '</div>' + (open ? emDetailHtml(r.id, true) : '');
        }).join('') + '</div>' : '<div class="hint">' + (picked.length > 1 ? '고른 상징을 모두 함께 넣은 판이 ' + COMBO_MIN + '판 이상인 덱이 아직 없어요. 함께 넣은 판은 이제부터 모아서, 게임이 쌓이면 보여 드릴게요.'
            : allRows.length ? '이 상징을 ' + EMBLEM_MIN + '판 이상 쓴 덱이 아직 없어요. 게임이 더 모이면 보여 드릴게요.' : '아직 기록이 없어요.') + '</div>') + '</div>';
    } else {
      h += '<div class="state" style="margin-top:14px"><span>위에서 상징을 골라 주세요.</span></div>';
    }
    box.innerHTML = h;
    fitTraitChips(box);
    // 누르면 고르기/빼기 (여러 개 가능). 상징이 바뀌면 덱 종류 필터는 전체로 되돌림
    box.querySelectorAll('[data-emblem]').forEach(b => b.addEventListener('click', () => {
      const id = b.dataset.emblem;
      emView.picks = emView.picks.includes(id) ? emView.picks.filter(x => x !== id) : emView.picks.concat(id);
      emView.kind = 'all';
      // "증강 있음"을 골랐으면 다른 상징을 더하거나 빼도 유지. 증강 상징이 따로 있는 상징을 모두 빼면 원래대로
      // (메뉴를 옮기면 페이지를 새로 불러와서 처음 상태로 돌아감)
      if (!emView.picks.some(p => d.emblems.some(e => e.id === p + 'Augment'))) emView.aug = false;
      emView.open = new Set();
      const y = window.scrollY;
      renderEmblems();
      window.scrollTo(0, y);
    }));
    // 덱을 누르면 상세 펼치기/접기 (챔피언 그림·링크·버튼을 누른 건 제외)
    box.querySelectorAll('[data-deck]').forEach(el => {
      const toggle = () => toggleEmDeck(el.dataset.deck, el);
      el.addEventListener('click', e => { if (e.target.closest('[data-unit], a, button')) return; toggle(); });
      el.addEventListener('keydown', e => { if (e.target === el && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); toggle(); } });
    });
    // 덱 종류 필터: 누를 때 화면 위치가 움직이지 않게
    box.querySelectorAll('[data-kind]').forEach(b => b.addEventListener('click', () => {
      emView.kind = b.dataset.kind;
      const y = window.scrollY;
      renderEmblems();
      window.scrollTo(0, y);
    }));
    // 증강 없음/있음: 바꾸면 덱 종류 필터는 전체로
    box.querySelectorAll('[data-aug]').forEach(b => b.addEventListener('click', () => {
      emView.aug = b.dataset.aug === '1';
      emView.kind = 'all';
      emView.open = new Set();
      const y = window.scrollY;
      renderEmblems();
      window.scrollTo(0, y);
    }));
    const clear = box.querySelector('.em-clear');
    if (clear) clear.addEventListener('click', () => { emView.picks = []; emView.kind = 'all'; emView.aug = false; emView.open = new Set(); const y = window.scrollY; renderEmblems(); window.scrollTo(0, y); });
  }

  // 상징 추천의 덱 상세 (덱 순위의 상세 줄과 같은 내용·같은 펼침 움직임)
  function emDetailHtml(id, open) {
    return '<div class="em-detail" data-for="' + esc(id) + '"><div class="dd-anim' + (open ? ' open' : '') + '"><div><div class="dd-inner">' +
      (emView.details[id] ? deckDetail(emView.details[id], emView.pins[id], deckStyle(emView.data.decks[id] || {}), emView.bumps[id]) : detailLoading) + '</div></div></div></div>';
  }
  async function toggleEmDeck(id, el) {
    const v = emView;
    const setOpen = on => { el.classList.toggle('open', on); const c = el.querySelector('.chev'); if (c) c.textContent = on ? '▴' : '▾'; };
    if (v.open.has(id)) {
      v.open.delete(id);
      setOpen(false);
      const d = el.nextElementSibling;
      if (d && d.classList.contains('em-detail')) { d.querySelector('.dd-anim').classList.remove('open'); setTimeout(() => d.remove(), DETAIL_MS); }
      return;
    }
    v.open.add(id);
    setOpen(true);
    if (!v.details[id]) {
      // 받는 중에 닫았다 다시 열면 요청을 또 하지 않음 (상세가 2개 생기지 않게)
      v.pending = v.pending || new Set();
      if (v.pending.has(id)) return;
      v.pending.add(id);
      el.classList.add('loading');
      try {
        [v.details[id]] = await Promise.all([
          api('/api/deck?patch=' + encodeURIComponent(v.data.patch) + '&tiers=' + v.tiers + '&id=' + encodeURIComponent(id)),
          loadChampInfo(),
        ]);
      } catch (e) {
        v.details[id] = { error: true };
      }
      v.pending.delete(id);
      el.classList.remove('loading');
      if (!v.open.has(id)) return;
      if (!el.isConnected) {
        $('sv-emblems').querySelectorAll('.em-detail').forEach(d => {
          if (d.dataset.for === id) d.querySelector('.dd-inner').innerHTML = deckDetail(v.details[id], v.pins[id], deckStyle(v.data.decks[id] || {}), v.bumps[id]);
        });
        return;
      }
    }
    // 같은 덱의 상세가 이미 있으면(닫히는 중인 것 포함) 지우고 하나만
    $('sv-emblems').querySelectorAll('.em-detail').forEach(d => { if (d.dataset.for === id) d.remove(); });
    const holder = document.createElement('div');
    holder.innerHTML = emDetailHtml(id, false);
    const row = holder.firstElementChild;
    el.after(row);
    const anim = row.querySelector('.dd-anim');
    const finalHeight = row.querySelector('.dd-inner').offsetHeight;
    anim.getBoundingClientRect();
    anim.classList.add('open');
    fitOnScreen(el, finalHeight);
  }

  /* ---------- 유물 추천 · 찬란한 아이템 추천 · 아이템 추천 ---------- */
  // 세 메뉴가 같은 화면을 씀. 종류마다 서버에 요청하는 값, 아이템을 고르는 규칙, 화면 글자만 다름
  // mode: 'champ' 챔피언을 골라 어울리는 아이템 보기 / 'item' 아이템을 골라 어울리는 챔피언 보기
  // pick: 고른 챔피언 또는 아이템 ID. q: 목록 검색어
  // 도적의 장갑(도장)은 아무 아이템이나 무작위로 주는 아이템이라 추천에서 뺌 (찬란한 도적의 장갑 포함, 3신기에도 안 나옴)
  const NO_REC = id => /ThiefsGloves/i.test(id);
  const AR_KINDS = {
    artifacts: { box: 'sv-artifacts', query: '', name: '유물', obj: '유물을', by: '유물로', noPairs: true, builds: true, isIt: id => /Artifact|Ornn/i.test(id) && !/Radiant/i.test(id) },
    radiant: { box: 'sv-radiant', query: '&kind=radiant', name: '찬란한 아이템', obj: '찬란한 아이템을', by: '찬란한 아이템으로', byName: true, noPairs: true, builds: true, short: n => n.replace(/^찬란한\s*/, ''), isIt: id => /Radiant/i.test(id) && !/Potion/i.test(id) && !NO_REC(id) }, // 찬란한 물약은 뺌. 탭 이름이 이미 찬란한 아이템이라 버튼에선 '찬란한 ' 뺌 (short)
    // 유물·찬란한 아이템·일반 완성 아이템 모두: 같이 든 아이템(item-pairs) 대신 3신기 기록(builds: item-builds)을 보여 줌 (noPairs).
    // 기본은 고른 아이템 + 일반 아이템 2개로 된 3신기, 결과 칸의 유물·찬란한 아이템·상징 버튼으로 나머지 두 칸의 종류를 고름 (buildFits)
    itemrec: { box: 'sv-itemrec', query: '&kind=normal', name: '아이템', obj: '아이템을', by: '아이템으로', noPairs: true, builds: true, byName: true, isIt: id => !/Artifact|Ornn|Radiant|Emblem|Component|Potion|Tutorial|Tactician/i.test(id) && !NO_REC(id) }, // 전략가의 망토·방패·왕관은 뺌
  };
  // 아이템 추천 페이지의 탭: 일반 아이템(itemrec) / 찬란한 아이템(radiant). 고른 탭은 이 페이지에 기억
  let irTab = 'itemrec';
  function showItemRec(tab) {
    if (tab) irTab = tab;
    document.querySelectorAll('[data-irtab]').forEach(b => {
      b.setAttribute('aria-pressed', b.dataset.irtab === irTab);
      if (!b.dataset.bound) { b.dataset.bound = 1; b.addEventListener('click', () => showItemRec(b.dataset.irtab)); }
    });
    Object.keys(AR_KINDS).filter(k => k !== 'artifacts').forEach(k => { $(AR_KINDS[k].box).hidden = k !== irTab; });
    showArtifacts(irTab);
  }
  // 3신기 아이템 종류와 버튼 (모든 탭에 세 버튼 다)
  const BUILD_KINDS = [['artifact', '유물'], ['radiant', '찬란한 아이템'], ['emblem', '상징']];
  const buildCat = id => /Radiant/i.test(id) ? 'radiant' : /Artifact|Ornn/i.test(id) ? 'artifact' : /Emblem/i.test(id) ? 'emblem' : 'normal';
  // 고른 아이템(itemId)이 한 칸, 나머지 두 칸을 버튼(sel)으로 정함:
  // 아무것도 안 고르면 일반 아이템 2개, 1개 고르면 그 종류 1개 + 일반 아이템, 2개 고르면 두 종류 하나씩,
  // 3개 고르면 세 종류 중 서로 다른 2종류 (그중 평균 등수가 좋은 조합이 위로). 고르지 않은 종류가 섞이면 뺌
  function buildFits(build, itemId, sel) {
    const rest = build.slice();
    rest.splice(rest.indexOf(itemId), 1);
    const cats = rest.map(buildCat);
    if (cats.some(c => c !== 'normal' && !sel.has(c))) return false;
    return new Set(cats.filter(c => c !== 'normal')).size >= Math.min(sel.size, 2);
  }
  const arViews = {};
  Object.keys(AR_KINDS).forEach(k => { arViews[k] = { data: null, tiers: '', mode: 'item', pick: null, q: '', loading: false }; }); // 처음엔 앞 버튼(유물·찬템으로 보기)
  // 아래 판 수 기준은 패치 초반에 minFor로 낮춤 (renderArtifacts에서 정함)
  let ART_MIN = 50; // 그 챔피언이 그 아이템을 든 판이 50판보다 적으면 숫자가 흔들려서 뺌
  let PAIR_MIN = 10; // 같이 든 아이템: 그 조합이 10판 이상일 때만 (2026-11-02부터 모으기 시작)
  const BUILD_SHOW = 4; // 줄마다 3신기는 4개까지 (PC는 한 줄, 좁은 화면은 두 줄까지. 스크롤 없음)
  let BUILD_MIN = 10; // 3신기: 그 3개 조합이 10판 이상일 때만 (2026-11-03부터 모으기 시작)

  async function showArtifacts(k) {
    const cfg = AR_KINDS[k], v = arViews[k], box = $(cfg.box);
    const asked = tiersKey();
    if (v.data && v.tiers === asked) { renderArtifacts(k); return; }
    if (v.loading) return;
    v.loading = true;
    box.innerHTML = '<div class="state"><span>' + cfg.name + ' 기록을 불러오는 중…</span></div>';
    try {
      const [data] = await Promise.all([api('/api/artifacts?tiers=' + asked + cfg.query), loadDD(), loadChampInfo()]);
      v.data = data;
      v.tiers = asked;
      renderArtifacts(k);
    } catch (e) {
      box.innerHTML = errorBox(e.code);
    } finally {
      v.loading = false;
    }
  }

  function renderArtifacts(k) {
    const cfg = AR_KINDS[k], v = arViews[k], isIt = cfg.isIt;
    const box = $(cfg.box), d = v.data;
    ART_MIN = minFor(50, 10, d.matches);
    PAIR_MIN = minFor(10, 3, d.matches);
    BUILD_MIN = minFor(10, 3, d.matches);
    // 다시 그릴 때(3신기 기록이 늦게 도착 등) 치던 검색창에 커서를 그대로 둠
    const act = document.activeElement;
    const refocus = act && box.contains(act) && act.matches('.ar-search') ? (act.classList.contains('ar-rsearch') ? '.ar-rsearch' : '.ar-search:not(.ar-rsearch)') : null;
    const units = d.units || {};
    const unitIds = Object.keys(units);
    // 챔피언으로 보기는 럭스 형태별 기록을 "럭스" 하나로 합침 (아이템으로 보기는 "럭스(지옥불)"처럼 형태별 그대로)
    const cunits = mergeUnitForms(units);
    if (!unitIds.length) { box.innerHTML = '<div class="state"><b>아직 ' + cfg.name + ' 기록이 없어요</b><span>게임이 더 모이면 보여 드릴게요.</span></div>'; return; }
    // 아이템마다: 전체 든 판 수와, 챔피언별 기록
    const arts = new Map();
    // 아이템으로 보기는 럭스를 형태별로만: 형태를 모르는 "그냥 럭스" 기록은 뺌 (아이템 전체 든 판 수에서도)
    unitIds.filter(uid => !hasForms(uid)).forEach(uid => units[uid].items.forEach(it => {
      if (!isIt(it.id)) return;
      const a = arts.get(it.id) || { id: it.id, uses: 0, by: [] };
      a.uses += it.n;
      a.by.push({ unit: uid, n: it.n, place_sum: it.place_sum, games: units[uid].games, base: units[uid].place_sum / units[uid].games });
      arts.set(it.id, a);
    }));
    const avgOf = x => x.place_sum / x.n;
    const cls = x => x <= 4 ? 'good' : x >= 4.7 ? 'bad' : '';
    // 50판 이상만, 평균 등수가 좋은 순 (같으면 많이 든 순)
    const byAvg = (x, y) => x.avg - y.avg || y.n - x.n;
    function tiered(rows, rowHtml, limit, emptyMsg) {
      const list = rows.filter(r => r.n >= ART_MIN).sort(byAvg).slice(0, limit);
      if (!list.length) return '<div class="hint ar-note">' + emptyMsg + '</div>';
      return '<div class="ar-list" style="margin-top:12px">' + list.map(rowHtml).join('') + '</div>';
    }
    const q = v.q.trim();
    const champMode = v.mode === 'champ';

    // 위 칸: 보기 방식 + 검색 + 고를 목록
    let h = '<div class="panel"><div class="ar-top"><div class="em-kinds" role="group" aria-label="보기 방식">' +
      [['item', cfg.by + ' 보기'], ['champ', '챔피언으로 보기']].map(([m, label]) =>
        '<button type="button" class="em-kind" data-mode="' + m + '" aria-pressed="' + (v.mode === m) + '">' + label + '</button>').join('') + '</div>' +
      '<input class="ar-search" type="search" placeholder="' + (champMode ? '챔피언' : cfg.name) + ' 이름 검색" value="' + esc(v.q) + '" aria-label="검색">' +
      '<span class="sv-info" style="margin:0">패치 ' + esc(d.patch) + '</span></div>';
    // 결과 칸 제목 아래: 결과 목록 검색 (아이템으로 볼 때는 챔피언 이름, 챔피언으로 볼 때는 아이템 이름)
    const rsearchHtml = '<input class="ar-search ar-rsearch" type="search" placeholder="' + (champMode ? cfg.name : '챔피언') + ' 이름 검색" value="' + esc(v.rq || '') + '" aria-label="결과 검색">';
    // 결과 칸 제목 아래: 3신기에 넣을 종류 버튼 (여러 개 고를 수 있음, 다시 누르면 뺌)
    v.bsel = v.bsel || new Set();
    const bmodeHtml = cfg.builds ? '<div class="em-kinds ar-bmode" role="group" aria-label="3신기에 넣을 종류"><span>추천 3신기</span>' +
      BUILD_KINDS.map(([c, label]) =>
        '<button type="button" class="em-kind" data-bkind="' + c + '" aria-pressed="' + v.bsel.has(c) + '">' + label + '</button>').join('') + '</div>' : '';
    if (champMode) {
      // 모든 챔피언을 코스트 → 이름 순으로. 아직 50판 넘는 기록이 없는 챔피언은 흐리게 (누르면 "아직 기록이 없어요")
      // 20판 미만인 챔피언은 뺌
      const list = Object.keys(cunits).filter(uid => cunits[uid].games >= 20)
        .map(uid => ({ id: uid, info: champ(uid), cost: costOf(uid), games: cunits[uid].games,
          ready: cunits[uid].items.some(it => isIt(it.id) && it.n >= ART_MIN) }))
        .filter(c => !q || searchHit(champSearchText(c.info.name), q))
        .sort((a, b) => a.cost - b.cost || a.info.name.localeCompare(b.info.name, 'ko'));
      h += '<div class="em-grid ar-grid">' + list.map(c =>
        '<button type="button" class="em-btn' + (c.ready ? '' : ' thin') + '" data-pick="' + esc(c.id) + '" data-s="' + esc(champSearchText(c.info.name)) + '" aria-pressed="' + (v.pick === c.id) + '"' +
          (c.ready ? '' : ' title="아직 ' + ART_MIN + '판 넘게 모인 ' + cfg.name + ' 기록이 없어요"') + '>' +
          img(c.info.img, 'ar-champ', c.info.name, '--cc:' + COST_VAR(c.cost)) + '<span>' + esc(c.info.name) + '</span><small>' + c.cost + '코</small></button>').join('') + '</div>';
      if (!list.length) h += '<div class="hint">맞는 챔피언이 없어요.</div>';
    } else {
      // 횟수는 짧게: 1만 이상은 "16만" (일반 아이템은 6자리라 이름이 두 줄로 밀렸음 → 찬템처럼 한 줄로). 정확한 수는 마우스를 올리면
      const shortCount = n => n >= 10000 ? Math.round(n / 10000) + '만' : n.toLocaleString();
      // byName: 아이템 추천(일반·찬템)은 가나다순, 유물은 많이 쓴 순
      const label = n => cfg.short ? cfg.short(n) : n;
      const list = [...arts.values()].map(a => ({ ...a, info: item(a.id) }))
        .filter(a => !q || searchHit(itemSearchText(a.info.name), q))
        .sort(cfg.byName ? (a, b) => label(a.info.name).localeCompare(label(b.info.name), 'ko') : (a, b) => b.uses - a.uses);
      h += '<div class="em-grid ar-grid">' + list.map(a =>
        '<button type="button" class="em-btn" data-pick="' + esc(a.id) + '" data-s="' + esc(itemSearchText(a.info.name)) + '" aria-pressed="' + (v.pick === a.id) + '">' +
          img(a.info.img, 'em-ico', a.info.name) + '<span title="' + esc(a.info.name) + '">' + esc(label(a.info.name)) + '</span><small title="' + a.uses.toLocaleString() + '회">' + shortCount(a.uses) + '회</small></button>').join('') + '</div>';
      if (!list.length) h += '<div class="hint">맞는 ' + cfg.name + '이 없어요.</div>';
    }
    h += '</div>';

    // 아래 칸: 고른 것의 결과
    const pick = v.pick;
    // 같이 들면 좋은 아이템: 고른 챔피언(또는 아이템)의 조합 기록을 처음 한 번 받아 두고, 오면 다시 그림
    v.pairs = v.pairs || {};
    const pairKey = pick ? (champMode ? 'unit=' : 'item=') + pick + '|' + v.tiers : '';
    if (pick && !cfg.noPairs && !v.pairs[pairKey]) {
      v.pairs[pairKey] = { loading: true, list: [] };
      api('/api/item-pairs?tiers=' + v.tiers + '&' + (champMode ? 'unit=' : 'item=') + encodeURIComponent(pick))
        .then(r => { v.pairs[pairKey] = { list: r.pairs || [] }; })
        .catch(() => { v.pairs[pairKey] = { list: [], failed: true }; })
        .then(() => { if (v.pick === pick && $(cfg.box).isConnected) { const y = window.scrollY; renderArtifacts(k); window.scrollTo(0, y); } });
    }
    const pairInfo = v.pairs[pairKey] || { list: [] };
    // 일반 아이템: 3신기(완성 아이템 3개 조합) 기록도 고른 챔피언(또는 아이템)마다 처음 한 번 받아 두고, 오면 다시 그림
    v.builds = v.builds || {};
    if (pick && cfg.builds && !v.builds[pairKey]) {
      v.builds[pairKey] = { loading: true, list: [] };
      api('/api/item-builds?tiers=' + v.tiers + '&' + (champMode ? 'unit=' : 'item=') + encodeURIComponent(pick))
        .then(r => { v.builds[pairKey] = { list: r.builds || [] }; })
        .catch(() => { v.builds[pairKey] = { list: [], failed: true }; })
        .then(() => { if (v.pick === pick && $(cfg.box).isConnected) { const y = window.scrollY; renderArtifacts(k); window.scrollTo(0, y); } });
    }
    const buildInfo = v.builds[pairKey] || { list: [] };
    // 그 챔피언이 그 아이템을 넣은 3신기 중 BUILD_MIN판 이상, 평균 등수가 좋은 순 BUILD_SHOW개 (아이템 3개 아이콘 + 평균 등수 + 판수)
    const buildLine = (unitId, itemId) => {
      if (!cfg.builds) return '';
      if (buildInfo.loading) return '<div class="ar-pairs"><small>3신기 불러오는 중…</small></div>';
      const best = buildInfo.list.filter(b => b.unit === unitId && b.build.includes(itemId) && !b.build.some(NO_REC) && b.n >= BUILD_MIN && buildFits(b.build, itemId, v.bsel))
        .map(b => ({ ...b, avg: b.place_sum / b.n })).sort(byAvg).slice(0, BUILD_SHOW);
      if (!best.length) return '<div class="ar-pairs"><span class="ar-pairs-h">추천 3신기</span><small>' + (v.bsel.size ? '이 조합은 아직 기록이 적어요' : '기록을 모으는 중이에요') + '</small></div>';
      return '<div class="ar-pairs"><span class="ar-pairs-h">추천 3신기</span><div class="ar-pair-list">' + best.map(b =>
        '<span class="ar-pair ar-build">' + b.build.map(id => { const o = item(id); return img(o.img, 'ar-pair-ico', o.name); }).join('') +
        '<small class="' + cls(b.avg) + '">' + b.avg.toFixed(2) + '등</small><small>' + b.n + '판</small></span>').join('') + '</div></div>';
    };
    // 그 챔피언이 그 유물·찬템과 같이 든 아이템 중 PAIR_MIN판 이상, 평균 등수가 좋은 순 3개
    const pairLine = (unitId, itemId) => {
      if (cfg.noPairs) return '';
      if (pairInfo.loading) return '<div class="ar-pairs"><small>같이 든 아이템 불러오는 중…</small></div>';
      const best = pairInfo.list.filter(p => p.unit === unitId && p.item === itemId && p.n >= PAIR_MIN)
        .map(p => ({ ...p, avg: p.place_sum / p.n })).sort(byAvg).slice(0, 3);
      if (!best.length) return '<div class="ar-pairs"><span class="ar-pairs-h">같이 들면 좋은 아이템</span><small>기록을 모으는 중이에요</small></div>';
      // 제목은 위에 작게, 아이템 3개는 아래 한 줄로 나란히
      return '<div class="ar-pairs"><span class="ar-pairs-h">같이 들면 좋은 아이템</span><div class="ar-pair-list">' + best.map(p => {
        const o = item(p.other);
        return '<span class="ar-pair">' + img(o.img, 'ar-pair-ico', o.name) + '<span>' + esc(o.name) + '</span><small class="' + cls(p.avg) + '">' + p.avg.toFixed(2) + '등</small><small>' + p.n + '판</small></span>';
      }).join('') + '</div></div>';
    };
    if (champMode && pick && cunits[pick]) {
      const u = cunits[pick], info = champ(pick), base = u.place_sum / u.games;
      const rows = u.items.filter(it => isIt(it.id)).map(it => ({ ...it, avg: avgOf(it), rate: it.n / u.games }));
      h += '<div class="panel" style="margin-top:14px"><div class="em-head">' + img(info.img, 'ar-champ big', info.name, '--cc:' + COST_VAR(costOf(pick))) +
        '<div><h2>' + esc(info.name) + '에게 어울리는 ' + cfg.name + '</h2><div class="hint">' + cfg.obj + ' 들었을 때 평균 등수가 좋은 순이에요.</div></div></div>' + rsearchHtml + bmodeHtml +
        tiered(rows, (r, i) => {
          const it = item(r.id);
          return '<div class="ar-row" data-s="' + esc(itemSearchText(it.name)) + '"><div class="em-rank">' + (i + 1) + '</div>' +
            '<div class="ar-main">' + img(it.img, 'em-ico', it.name) + '<div><b>' + esc(it.name) + '</b><small>' + esc((it.desc || '').replace(/<[^>]+>/g, '').slice(0, 80)) + '</small></div></div>' +
            pairLine(pick, r.id) + buildLine(pick, r.id) + '<div class="ar-stats"><div><small>평균 등수</small><b class="' + cls(r.avg) + '">' + r.avg.toFixed(2) + '등</b></div>' +
              '<div><small>판수</small><b>' + r.n.toLocaleString() + '판</b></div></div></div>';
        }, 50, '이 챔피언이 ' + cfg.obj + ' ' + ART_MIN + '판 이상 든 기록이 아직 없어요. 게임이 더 모이면 보여 드릴게요.') +
        '</div>';
    } else if (!champMode && pick && arts.has(pick)) {
      const a = arts.get(pick), info = item(a.id);
      const rows = a.by.map(b => ({ ...b, avg: avgOf(b), rate: b.n / b.games }));
      h += '<div class="panel" style="margin-top:14px"><div class="em-head">' + img(info.img, 'em-ico big', info.name) +
        '<div><h2>' + esc(info.name) + '이(가) 어울리는 챔피언</h2><div class="hint">' + esc((info.desc || '').replace(/<[^>]+>/g, '').slice(0, 120)) + (info.desc ? ' · ' : '') + '이 아이템을 들었을 때 평균 등수가 좋은 챔피언 순이에요.</div></div></div>' + rsearchHtml + bmodeHtml +
        tiered(rows, (b, i) => {
          const c = { ...champ(b.unit), name: champLabel(b.unit) };
          return '<div class="ar-row" data-s="' + esc(champSearchText(c.name)) + '"><div class="em-rank">' + (i + 1) + '</div>' +
            '<div class="ar-main" data-unit="' + esc(b.unit) + '">' + img(c.img, 'ar-champ', c.name, '--cc:' + COST_VAR(costOf(b.unit))) + '<div><b>' + esc(c.name) + '</b><small>' + costOf(b.unit) + '코스트 · 평소 평균 ' + b.base.toFixed(2) + '등</small></div></div>' +
            pairLine(b.unit, pick) + buildLine(b.unit, pick) + '<div class="ar-stats"><div><small>평균 등수</small><b class="' + cls(b.avg) + '">' + b.avg.toFixed(2) + '등</b></div>' +
              '<div><small>판수</small><b>' + b.n.toLocaleString() + '판</b></div></div></div>';
        }, 30, '이 아이템을 ' + ART_MIN + '판 이상 든 챔피언이 아직 없어요.') +
        '</div>';
    } else {
      h += '<div class="state" style="margin-top:14px"><span>위에서 ' + (champMode ? '챔피언' : cfg.name) + '을 골라 주세요.</span></div>';
    }
    box.innerHTML = h;

    const rerender = () => { const y = window.scrollY; renderArtifacts(k); window.scrollTo(0, y); };
    box.querySelectorAll('[data-mode]').forEach(b => b.addEventListener('click', () => { v.mode = b.dataset.mode; v.pick = null; v.q = ''; v.rq = ''; rerender(); }));
    box.querySelectorAll('[data-bkind]').forEach(b => b.addEventListener('click', () => { const c = b.dataset.bkind; if (v.bsel.has(c)) v.bsel.delete(c); else v.bsel.add(c); rerender(); }));
    box.querySelectorAll('[data-pick]').forEach(b => b.addEventListener('click', () => { v.pick = v.pick === b.dataset.pick ? null : b.dataset.pick; rerender(); }));
    const s = box.querySelector('.ar-search');
    s.addEventListener('input', () => {
      v.q = s.value;
      // 검색어를 칠 때마다 전체를 다시 그리면 입력 칸이 새로 만들어져 커서가 사라지므로, 목록 버튼만 숨김/표시
      box.querySelectorAll('[data-pick]').forEach(b => { b.hidden = !searchHit(b.dataset.s || b.querySelector('span').textContent, s.value); });
    });
    // 결과 목록 검색: 위와 같은 방식으로 줄만 숨김/표시 (순위 번호는 그대로)
    const rs = box.querySelector('.ar-rsearch');
    // 검색하는 동안 목록 높이는 그대로 둠 (줄이 숨겨지며 페이지가 짧아져 화면이 위로 튀지 않게)
    const list = rs && rs.closest('.panel').querySelector('.ar-list');
    const filterRows = () => {
      let shown = 0;
      const rows = box.querySelectorAll('.ar-row');
      if (list) { rows.forEach(row => { row.hidden = false; }); list.style.minHeight = ''; const nm = list.querySelector('.ar-rnone'); if (nm) nm.hidden = true; }
      const full = list ? list.offsetHeight : 0;
      rows.forEach(row => { const hit = searchHit(row.dataset.s || row.querySelector('.ar-main b').textContent, v.rq); row.hidden = !hit; if (hit) shown++; });
      if (list && (v.rq || '').trim()) list.style.minHeight = full + 'px';
      const none = box.querySelector('.ar-rnone');
      if (none) none.hidden = shown > 0;
    };
    if (rs) {
      // "없어요" 문구는 높이를 잡아 둔 목록 안에 넣어서 화면을 밀지 않게
      const noneHtml = '<div class="hint ar-rnone" hidden style="margin-top:10px">검색과 맞는 ' + (v.mode === 'champ' ? cfg.name : '챔피언') + '이 없어요.</div>';
      if (list) list.insertAdjacentHTML('afterbegin', noneHtml); else rs.insertAdjacentHTML('afterend', noneHtml);
      rs.addEventListener('input', () => { v.rq = rs.value; filterRows(); });
      filterRows();
    }
    if (refocus) {
      const el = box.querySelector(refocus);
      if (el) { el.focus({ preventScroll: true }); el.setSelectionRange(el.value.length, el.value.length); }
    }
  }

  /* ---------- 페이지 이동 시 호출 ---------- */
  window.TFTApp = {
    route(name, raw) {
      if (name === 'player') {
        const parts = raw.split('/');
        const region = DEFAULT_TAG[parts[1]] ? parts[1] : 'kr';
        let idText = '';
        try { idText = decodeURIComponent(parts.slice(2).join('/')); } catch (e) {}
        showPlayer(region, idText);
      } else if (name === 'augs') {
        showAugments();
      } else if (name === 'wisps') {
        showWisps();
      } else if (name === 'emblems') {
        showEmblems();
      } else if (name === 'itemrec') {
        showItemRec(/^radiant/.test(raw) ? 'radiant' : null);
      } else if (AR_KINDS[name]) {
        showArtifacts(name);
      } else if (VIEWS[name]) {
        showStats(name);
      }
    }
  };
  loadDD();
  loadChampInfo();
})();
