// 전적검색 + 덱·챔피언·아이템 순위 화면
// 데이터: 우리 서버(/api/...)와 Riot 공개 게임 데이터(Data Dragon: 이름·아이콘)
(function () {
  const API = (window.TFT_API || '').replace(/\/$/, '');
  const DD = 'https://ddragon.leagueoflegends.com';
  const CDRAGON = 'https://raw.communitydragon.org/latest/game/assets/characters/';
  const FALLBACK = {};
  const $ = id => document.getElementById(id);
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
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
  const RARITY_COST = { 0: 1, 1: 2, 2: 3, 3: 3, 4: 4, 5: 4, 6: 5, 7: 5, 8: 6, 9: 6 };
  const COST_VAR = c => 'var(--t' + Math.min(5, Math.max(1, c || 1)) + ')';
  const STYLE_BG = { 1: '#b88a6a', 2: '#b9c4cc', 3: '#e3b955', 4: 'linear-gradient(135deg,#9be7e0,#c7a6f2,#f5c58c)', 5: '#e3b955', 6: 'linear-gradient(135deg,#9be7e0,#c7a6f2,#f5c58c)' };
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
  const champ = id => lookup(dd.champs, id);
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
  async function api(path) {
    let res;
    try { res = await fetch(API + path); } catch (e) { throw { code: 'offline' }; }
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
  const playerHash = (region, name, tag) => '#player/' + region + '/' + encodeURIComponent(name + '#' + tag);

  $('q-form').addEventListener('submit', e => {
    e.preventDefault();
    const region = $('q-region').value;
    const { name, tag } = parseId($('q-name').value, region);
    if (!name) { $('q-msg').textContent = '닉네임을 입력해 주세요. 예: 닉네임#KR1'; return; }
    save('tft.region', region);
    location.hash = playerHash(region, name, tag);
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
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = r.id + (r.region !== 'kr' ? ' (' + r.region.toUpperCase() + ')' : '');
      b.addEventListener('click', () => {
        const p = parseId(r.id, r.region);
        location.hash = playerHash(r.region, p.name, p.tag);
      });
      box.appendChild(b);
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
    playerState = { key, region, matches: [], start: 0 };
    try {
      const [data] = await Promise.all([
        api('/api/player?region=' + region + '&name=' + encodeURIComponent(name) + '&tag=' + encodeURIComponent(tag) + '&count=10'),
        loadDD()
      ]);
      if (!playerState || playerState.key !== key) return;
      playerState.data = data;
      playerState.matches = data.matches;
      playerState.more = data.more;
      remember(region, data.account.name, data.account.tag);
      renderPlayer();
    } catch (e) {
      if (!playerState || playerState.key !== key) return;
      body.innerHTML = errorBox(e.code);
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
    } catch (e) {
      btn.disabled = false; btn.textContent = '다시 시도';
    }
  }

  function renderPlayer() {
    const s = playerState, d = s.data, a = d.account;
    const icon = d.summoner && dd.v ? DD + '/cdn/' + dd.v + '/img/profileicon/' + d.summoner.icon + '.png' : '';
    const mine = s.matches.map(m => m.players.find(p => p.puuid === a.puuid)).filter(Boolean);
    const avg = mine.length ? (mine.reduce((x, p) => x + p.placement, 0) / mine.length) : 0;
    const top4 = mine.filter(p => p.placement <= 4).length, wins = mine.filter(p => p.placement === 1).length;

    let h = '<div class="profile">' +
      (icon ? '<img class="icon" src="' + icon + '" alt="">' : '') +
      '<div><h1>' + esc(a.name) + ' <small>#' + esc(a.tag) + '</small></h1>' +
      '<div class="sub2">' + s.region.toUpperCase() + (d.summoner ? ' · 레벨 ' + d.summoner.level : '') + '</div></div>' +
      '</div>';

    h += '<div class="ranks">';
    if (!d.league.length) h += '<div class="rank-chip"><div class="q">랭크</div><div class="t">배치 전 / 기록 없음</div></div>';
    d.league.forEach(l => {
      const q = QUEUE_TYPES[l.queue] || l.queue;
      if (l.tier) {
        const tierName = (TIERS_KO[l.tier] || l.tier) + (['MASTER', 'GRANDMASTER', 'CHALLENGER'].includes(l.tier) ? '' : ' ' + l.rank);
        const games = (l.wins || 0) + (l.losses || 0);
        h += '<div class="rank-chip" style="--rc:' + (TIER_COLOR[l.tier] || 'var(--ink)') + '"><div class="q">' + esc(q) + '</div>' +
          '<div class="t">' + esc(tierName) + ' · ' + l.lp + 'LP</div>' +
          '<div class="w">' + games + '게임 · 1등 ' + (l.wins || 0) + '회</div></div>';
      } else if (l.ratedTier) {
        h += '<div class="rank-chip"><div class="q">' + esc(q) + '</div><div class="t">' + esc(l.ratedTier) + '</div><div class="w">' + (l.ratedRating || 0) + '점</div></div>';
      }
    });
    h += '</div>';

    if (mine.length) {
      h += '<div class="panel summary"><div class="stats">' +
        '<div class="stat"><div class="k">최근 ' + mine.length + '게임 평균 등수</div><div class="v ' + (avg <= 4 ? 'good' : avg >= 5 ? 'bad' : '') + '">' + avg.toFixed(2) + '</div></div>' +
        '<div class="stat"><div class="k">순방 (4등 안)</div><div class="v">' + top4 + '회 · ' + Math.round(top4 / mine.length * 100) + '%</div></div>' +
        '<div class="stat"><div class="k">1등</div><div class="v">' + wins + '회</div></div>' +
        '<div class="stat"><div class="k">많이 쓴 특성</div><div class="v" style="font-size:15px">' + esc(topTraits(mine)) + '</div></div>' +
        '</div></div>';
    }

    h += '<div class="matches">';
    if (!s.matches.length) h += '<div class="state"><b>최근 게임이 없어요</b></div>';
    s.matches.forEach((m, i) => { h += matchCard(m, a.puuid, i, s.region); });
    h += '</div>';
    if (s.more) h += '<div style="text-align:center;margin-top:14px"><button class="btn ghost" type="button" id="p-more">더 보기</button></div>';

    $('p-body').innerHTML = h;
    if (s.more) $('p-more').addEventListener('click', e => loadMore(e.target));
    $('p-body').querySelectorAll('[data-lobby]').forEach(b => b.addEventListener('click', () => {
      const box = $('lobby-' + b.dataset.lobby);
      box.hidden = !box.hidden;
      b.textContent = box.hidden ? '로비 보기' : '로비 닫기';
    }));
  }

  function topTraits(players) {
    const count = {};
    players.forEach(p => {
      const t = p.traits.slice().sort((a, b) => b.n - a.n)[0];
      if (t) count[t.id] = (count[t.id] || 0) + 1;
    });
    const best = Object.keys(count).sort((a, b) => count[b] - count[a]).slice(0, 2);
    return best.length ? best.map(id => trait(id).name).join(', ') : '–';
  }

  const placeColor = p => p === 1 ? 'var(--t5)' : p <= 4 ? 'var(--cool)' : 'var(--t1)';
  function traitIcon(t) {
    const info = trait(t.id);
    return '<span class="trait" style="--tb:' + (STYLE_BG[t.style] || 'var(--line)') + '" title="' + esc(info.name + ' ' + t.n) + '">' +
      img(info.img, '', info.name + ' ' + t.n) + '</span>';
  }
  function unitCard(u) {
    const info = champ(u.id), cost = RARITY_COST[u.rarity] || info.cost || 1;
    return '<div class="unit"><span class="stars" style="--sc:' + (STAR_COLOR[u.star] || 'var(--muted)') + '">' + '★'.repeat(u.star || 1) + '</span>' +
      img(info.img, 'u', info.name, '--cc:' + COST_VAR(cost)) +
      '<div class="items">' + u.items.map(it => { const x = item(it); return img(x.img, '', x.name); }).join('') + '</div></div>';
  }
  function miniUnits(units) {
    return '<div class="mini">' + units.map(u => {
      const info = champ(u.id), cost = RARITY_COST[u.rarity] || info.cost || 1;
      return img(info.img, '', info.name + (u.star ? ' ' + u.star + '성' : ''), '--cc:' + COST_VAR(cost));
    }).join('') + '</div>';
  }
  function matchCard(m, puuid, i, region) {
    const me = m.players.find(p => p.puuid === puuid);
    if (!me) return '';
    const traits = me.traits.slice().sort((a, b) => (b.style - a.style) || (b.n - a.n));
    const units = me.units.slice().sort((a, b) => (b.rarity - a.rarity) || (b.star - a.star));
    let lobby = '';
    m.players.forEach(p => {
      const link = p.name ? '<a href="' + playerHash(region, p.name, p.tag) + '">' + esc(p.name) + '<span style="color:var(--muted)">#' + esc(p.tag) + '</span></a>' : '<span>(이름 없음)</span>';
      lobby += '<div class="lobby-row' + (p.puuid === puuid ? ' me' : '') + '"><b style="color:' + placeColor(p.placement) + '">#' + p.placement + '</b>' + link +
        miniUnits(p.units.slice().sort((a, b) => b.rarity - a.rarity)) + '</div>';
    });
    return '<article class="match" style="--pc:' + placeColor(me.placement) + '">' +
      '<div class="m-place"><b>#' + me.placement + '</b><span>' + esc(QUEUES[m.queue] || '기타') + '</span><span>' + ago(m.datetime) + '</span><span>' + mmss(m.length) + '</span></div>' +
      '<div><div class="m-traits">' + traits.map(traitIcon).join('') + '</div><div class="m-units">' + units.map(unitCard).join('') + '</div></div>' +
      '<div class="m-side">' +
      ((me.augments || []).length ? '<div class="m-augs">' + me.augments.map(id => { const x = augment(id); return img(x.img, '', x.name); }).join('') + '</div>' : '') +
      '<span>레벨 ' + me.level + '</span><span>피해 ' + (me.damage || 0) + '</span>' +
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
  const MIN_GAMES = [10, 50, 100];
  // 덱 운영 방식: 최종 보드에 1·2·3코스트 3성이 자주 있으면 리롤덱, 아니면 최종 레벨로 8렙·9렙 덱
  const DECK_STYLES = [['all', '전체'], ['r1', '1코 리롤'], ['r2', '2코 리롤'], ['r3', '3코 리롤'], ['l8', '8렙'], ['l9', '9렙']];
  const STYLE_LABEL = { r1: '1코 리롤', r2: '2코 리롤', r3: '3코 리롤', l7: '7렙', l8: '8렙', l9: '9렙' };
  function deckStyle(r) {
    const lv = [r.lv7, r.lv8, r.lv9, r.lv10].map(n => n || 0);
    const total = lv.reduce((a, b) => a + b, 0);
    if (total < 3) return null; // 운영 정보가 쌓이기 전
    const three = [r.s1, r.s2, r.s3].map(n => (n || 0) / total);
    let best = 0;
    three.forEach((x, i) => { if (x >= three[best]) best = i; });
    if (three[best] >= 0.35) return 'r' + (best + 1);
    if (lv[0] / total >= 0.5) return 'l7';
    return (lv[2] + lv[3]) / total >= 0.5 ? 'l9' : 'l8';
  }
  // 아이템 종류 (Riot 아이템 ID로 구분). 재료 아이템과 물약은 순위에서 뺌
  const ITEM_CATS = [['all', '전체'], ['normal', '일반'], ['artifact', '유물'], ['radiant', '찬란한 아이템'], ['emblem', '상징']];
  const itemCat = id => /Component_|Potion|Tutorial/i.test(id) ? null
    : /Radiant/i.test(id) ? 'radiant' : /Artifact|Ornn/i.test(id) ? 'artifact' : /Emblem/i.test(id) ? 'emblem' : 'normal';
  const view = {};
  Object.keys(VIEWS).forEach(k => {
    // 최소 판수 조건은 덱 순위에만 있음 (10/50/100판), 다른 순위는 판수로 거르지 않음
    const min = k === 'decks' ? load('tft.min.decks', 10) : 0;
    view[k] = { data: null, patch: '', sort: 'avg', min: MIN_GAMES.includes(min) || !min ? min : 10, q: '', cost: 0, cat: load('tft.itemcat', 'normal'), style: 'all', loading: false, open: new Set(), details: {} };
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

  async function showStats(k, patch) {
    const v = view[k], box = $('sv-' + k);
    if (v.loading) return;
    if (v.data && v.data.tierAsked === tiersKey() && (patch == null || patch === v.data.patch)) { renderStats(k); return; }
    v.loading = true;
    if (!v.data) box.innerHTML = '<div class="state"><span>' + VIEWS[k].noun + ' 통계를 불러오는 중…</span></div>';
    try {
      const asked = tiersKey();
      const [data] = await Promise.all([
        api('/api/stats?type=' + VIEWS[k].type + '&tiers=' + asked + (patch ? '&patch=' + encodeURIComponent(patch) : '')).then(d => Object.assign(d, { tierAsked: asked })),
        loadDD()
      ]);
      v.data = data;
      v.open = new Set();
      v.details = {};
      renderStats(k);
    } catch (e) {
      box.innerHTML = errorBox(e.code);
    } finally {
      v.loading = false;
    }
  }

  function rowsFor(k) {
    const v = view[k], d = v.data;
    let rows = d.rows.map(r => {
      const o = { id: r.id, games: r.games, avg: r.place_sum / r.games, top4: r.top4 / r.games, win: r.wins / r.games };
      if (k === 'champs') {
        const info = champ(r.id);
        Object.assign(o, { name: info.name, img: info.img, cost: info.cost || 0, three: (r.three_star || 0) / r.games });
      } else if (k === 'items' || k === 'augs') {
        const info = k === 'items' ? item(r.id) : augment(r.id);
        Object.assign(o, { name: info.name, img: info.img });
      } else {
        const [traitId, carryId] = r.id.split('|');
        const t = trait(traitId), c = carryId && carryId !== '-' ? champ(carryId) : null;
        let sample = [];
        try { sample = JSON.parse(r.sample || '[]'); } catch (e) {}
        Object.assign(o, { name: t.name + (c ? ' · ' + c.name : ''), trait: t, carry: c, sample, style: deckStyle(r) });
      }
      return o;
    });
    rows = rows.filter(r => r.games >= v.min);
    if (k === 'items') rows = rows.filter(r => { const c = itemCat(r.id); return c && (v.cat === 'all' || c === v.cat); });
    if (v.q) rows = rows.filter(r => r.name.toLowerCase().includes(v.q.toLowerCase()));
    if (k === 'champs' && v.cost) rows = rows.filter(r => r.cost === v.cost);
    if (k === 'decks' && v.style !== 'all') rows = rows.filter(r => r.style === v.style);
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
    const region = (d.region || 'kr').toUpperCase();
    box.innerHTML = '<div class="panel">' +
      '<div class="sv-bar">' +
        tierSelect(k) +
        '<select id="svp-' + k + '" aria-label="패치">' + d.patches.map(p => '<option value="' + esc(p.patch) + '"' + (p.patch === d.patch ? ' selected' : '') + '>패치 ' + esc(p.display || p.patch) + ' · ' + p.matches.toLocaleString() + '판</option>').join('') + '</select>' +
        (k === 'decks' ? '<select id="svm-' + k + '" aria-label="최소 판수">' + MIN_GAMES.map(n => '<option value="' + n + '"' + (n === v.min ? ' selected' : '') + '>' + n + '판 이상</option>').join('') + '</select>' : '') +
        '<input type="search" id="svq-' + k + '" placeholder="' + VIEWS[k].noun + ' 이름 검색" value="' + esc(v.q) + '">' +
        '<span class="sv-info">' + region + ' ' + tierLabel() + ' · ' + d.matches.toLocaleString() + '게임 분석' + (d.updated ? ' · ' + ago(d.updated) + ' 업데이트' : '') + '</span>' +
      '</div>' +
      // 코스트·아이템 종류 버튼은 선택 상자 아래 줄에 따로
      (k === 'champs' ? '<div class="cost-filter sv-filters">' + [0, 1, 2, 3, 4, 5].map(c =>
        '<button type="button" data-cost="' + c + '" aria-pressed="' + (v.cost === c) + '"' + (c ? ' style="--tc:' + COST_VAR(c) + '"' : '') + '>' + (c ? c + '코' : '전체') + '</button>').join('') + '</div>' : '') +
      (k === 'items' ? '<div class="cost-filter sv-filters">' + ITEM_CATS.map(c =>
        '<button type="button" data-cat="' + c[0] + '" aria-pressed="' + (v.cat === c[0]) + '">' + c[1] + '</button>').join('') + '</div>' : '') +
      (k === 'decks' ? '<div class="cost-filter sv-filters">' + DECK_STYLES.map(c =>
        '<button type="button" data-style="' + c[0] + '" aria-pressed="' + (v.style === c[0]) + '">' + c[1] + '</button>').join('') + '</div>' : '') +
      '<div class="scroll" id="svtbl-' + k + '"></div>' +
      '<div class="hint">평균 등수가 낮을수록 좋아요 (1~8등). 게임 수가 적으면 숫자가 크게 흔들려요.</div>' +
      '</div>';
    renderTable(k);

    bindTierSelect(k);
    $('svp-' + k).addEventListener('change', e => showStats(k, e.target.value));
    if (k === 'decks') $('svm-' + k).addEventListener('change', e => { v.min = Number(e.target.value); save('tft.min.' + k, v.min); renderTable(k); });
    // 검색창은 그대로 두고 표만 다시 그려야 한글 입력(조합 중인 글자)이 깨지지 않음
    $('svq-' + k).addEventListener('input', e => { v.q = e.target.value; renderTable(k); });
    const pick = (attr, set) => box.querySelectorAll('[' + attr + ']').forEach(b => b.addEventListener('click', () => {
      set(b.getAttribute(attr));
      box.querySelectorAll('[' + attr + ']').forEach(x => x.setAttribute('aria-pressed', x === b));
      renderTable(k);
    }));
    pick('data-cost', c => { v.cost = Number(c); });
    pick('data-cat', c => { v.cat = c; save('tft.itemcat', c); });
    pick('data-style', c => { v.style = c; });
  }

  // 순위 표만 다시 그림 (검색·정렬·필터를 바꿀 때)
  function renderTable(k) {
    const v = view[k], box = $('svtbl-' + k);
    const rows = rowsFor(k);
    const pct = x => (x * 100).toFixed(1) + '%';
    const th = (key, label) => '<th><button type="button" data-sort="' + key + '" aria-pressed="' + (v.sort === key) + '">' + label + (v.sort === key ? ' ▾' : '') + '</button></th>';

    let h = '<table class="stat-table"><thead><tr>' +
        '<th class="l" style="text-align:center">#</th>' + (k === 'decks' ? '<th class="l">유형</th>' : '') + '<th class="l">' + VIEWS[k].noun + '</th>' +
        (k === 'decks' ? '<th class="l">자주 나온 구성</th>' : '') +
        th('avg', '평균 등수') + th('top4', '순방률') + th('win', '1등률') + (k === 'champs' ? th('three', '3성률') : '') + th('games', '게임 수') +
      '</tr></thead><tbody>';

    if (!rows.length) h += '<tr><td colspan="8" style="text-align:center;color:var(--muted);font-family:var(--body);padding:24px">조건에 맞는 ' + VIEWS[k].noun + '이(가) 없어요.' + (k === 'decks' ? ' 최소 판수를 낮춰 보세요.' : '') + '</td></tr>';
    rows.slice(0, 200).forEach((r, i) => {
      let nameCell;
      if (k === 'decks') {
        nameCell = '<div class="nm">' + traitIcon({ id: r.id.split('|')[0], style: 3, n: '' }) +
          (r.carry ? img(r.carry.img, '', r.carry.name, '--cc:' + COST_VAR(r.carry.cost)) : '') +
          '<b>' + esc(r.trait.name) + (r.carry ? '<small>' + esc(r.carry.name) + ' 캐리</small>' : '') + '</b></div>';
      } else {
        nameCell = '<div class="nm">' + img(r.img, '', r.name, r.cost ? '--cc:' + COST_VAR(r.cost) : '') + '<b>' + esc(r.name) + '</b></div>';
      }
      const avgCls = r.avg <= 4.2 ? 'good' : r.avg >= 4.7 ? 'bad' : '';
      const open = k === 'decks' && v.open.has(r.id);
      h += '<tr' + (k === 'decks' ? ' class="deck-row' + (open ? ' open' : '') + '" data-deck="' + esc(r.id) + '" tabindex="0" title="눌러서 덱 상세 보기"' : '') + '>' +
        '<td class="l" style="text-align:center;font-family:var(--mono)">' + (i + 1) + '</td>' +
        // 덱 유형 (1코·2코·3코 리롤, 8렙, 9렙): 운영 정보가 쌓이기 전에는 "집계 중"
        (k === 'decks' ? '<td class="l">' + (r.style ? '<span class="style-tag ' + r.style + '">' + STYLE_LABEL[r.style] + '</span>' : '<span class="style-wait">집계 중</span>') + '</td>' : '') +
        '<td class="l">' + nameCell + '</td>' +
        (k === 'decks' ? '<td class="l">' + miniUnits(r.sample.slice(0, 10).map(id => ({ id, rarity: null }))) + '</td>' : '') +
        '<td class="' + avgCls + '"><b>' + r.avg.toFixed(2) + '</b></td><td>' + pct(r.top4) + '</td><td>' + pct(r.win) + '</td>' +
        (k === 'champs' ? '<td>' + pct(r.three) + '</td>' : '') +
        '<td>' + r.games.toLocaleString() + (k === 'decks' ? ' <span class="chev">' + (open ? '▴' : '▾') + '</span>' : '') + '</td></tr>';
      if (open) h += detailRowHtml(v, r.id, true);
    });
    box.innerHTML = h + '</tbody></table>';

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

  function detailRowHtml(v, id, open) {
    return '<tr class="deck-detail" data-for="' + esc(id) + '"><td colspan="8"><div class="dd-anim' + (open ? ' open' : '') + '"><div><div class="dd-inner">' +
      (v.details[id] ? deckDetail(v.details[id]) : detailLoading) + '</div></div></div></td></tr>';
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
      tr.classList.add('loading');
      try {
        v.details[id] = await api('/api/deck?patch=' + encodeURIComponent(v.data.patch) + '&tiers=' + v.data.tierAsked + '&id=' + encodeURIComponent(id));
      } catch (e) {
        v.details[id] = { error: true };
      }
      tr.classList.remove('loading');
      if (!v.open.has(id)) return;
      if (!tr.isConnected) {
        // 불러오는 동안 표가 다시 그려졌으면, 새로 그려진 상세 줄의 내용만 바꿈
        $('sv-' + k).querySelectorAll('tr.deck-detail').forEach(d => {
          if (d.dataset.for === id) d.querySelector('.dd-inner').innerHTML = deckDetail(v.details[id]);
        });
        return;
      }
    }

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

  function deckDetail(d) {
    if (d.error) return '<div class="hint">덱 상세를 불러오지 못했어요. 잠시 후 다시 눌러 주세요.</div>';
    const total = d.hist.reduce((a, b) => a + b, 0);
    const max = Math.max(1, ...d.hist);
    let h = '<div class="dd">';

    // 등수 분포
    h += '<div class="dd-block"><h3>등수 분포</h3>';
    if (total) {
      h += '<div class="hist">' + d.hist.map((n, i) =>
        '<div><span>' + Math.round(n / total * 100) + '%</span><i style="height:' + Math.max(2, Math.round(n / max * 64)) + 'px;--hc:' + placeColor(i + 1) + '"></i><b>' + (i + 1) + '등</b></div>').join('') + '</div>' +
        '<div class="hint">최근 ' + total.toLocaleString() + '판 기준 · 평균 레벨 ' + (d.level_sum / total).toFixed(1) + '</div>';
    } else {
      h += '<div class="hint">등수 분포는 지금부터 모으기 시작했어요. 조금 뒤에 다시 보세요.</div>';
    }

    // 운영: 최종 레벨 비율과 코스트별 3성 비율 (등수 분포 아래, 같은 칸)
    const lv = d.levels || [0, 0, 0, 0];
    const lvTotal = lv.reduce((a, b) => a + b, 0);
    const style = deckStyle({ lv7: lv[0], lv8: lv[1], lv9: lv[2], lv10: lv[3], s1: d.three[0], s2: d.three[1], s3: d.three[2] });
    h += '<h3 style="margin-top:22px">운영' + (style ? ' <span class="style-tag ' + style + '">' + STYLE_LABEL[style] + '</span>' : '') + '</h3>';
    if (lvTotal) {
      const pct = n => Math.round(n / lvTotal * 100) + '%';
      const bar = (label, n) => '<div class="ops-row"><span>' + label + '</span><i><b style="width:' + pct(n) + '"></b></i><em>' + pct(n) + '</em></div>';
      h += '<div class="ops"><div class="ops-col"><div class="ops-title">최종 레벨</div>' +
        bar('7 이하', lv[0]) + bar('8', lv[1]) + bar('9', lv[2]) + bar('10', lv[3]) + '</div>' +
        '<div class="ops-col"><div class="ops-title">3성이 있었던 판</div>' +
        bar('1코', d.three[0]) + bar('2코', d.three[1]) + bar('3코', d.three[2]) + '</div></div>' +
        '<div class="hint">최근 ' + lvTotal.toLocaleString() + '판 기준. 1~3코스트 3성이 자주 나오면 리롤덱, 아니면 끝난 레벨로 8렙·9렙 덱으로 나눠요.</div>';
    } else {
      h += '<div class="hint">레벨·3성 정보는 지금부터 모으기 시작했어요. 조금 뒤에 다시 보세요.</div>';
    }
    h += '</div>';

    // 배치 보드: 1~2등 보드에 자주 나온 챔피언 순서로 골라서 놓음
    const ex = d.examples || [];
    if (ex.length) {
      const count = {}, info = {};
      ex.forEach(b => b.units.forEach(u => { count[u.id] = (count[u.id] || 0) + 1; info[u.id] = u; }));
      const core = Object.keys(count).sort((a, b) => count[b] - count[a] || (info[b].rarity - info[a].rarity));
      h += boardBlock(ex, core, count);
    } else {
      h += '<div class="dd-block"><div class="hint">이 덱의 배치를 만들 게임을 모으는 중이에요.</div></div>';
    }
    return h + '</div>';
  }

  /* ---------- 추정 배치 보드 ---------- */
  // Riot 게임 기록에는 보드 위치가 없어서, 상위 보드에서 그 챔피언이 든 아이템으로 자리를 추정함:
  // 탱커 아이템 위주면 앞줄, 딜러 아이템이면 뒷줄 구석부터, 아이템이 없으면 가운데 줄
  const TANK_ITEMS = /Warmog|Bramble|Gargoyle|DragonsClaw|RedBuff|Redemption|FrozenHeart|SpectralGauntlet|NightHarvester|AdaptiveHelm|Crownguard|TitansResolve/i;
  const FRONT_COLS = [3, 2, 4, 1, 5, 0, 6];
  const BACK_COLS = [0, 6, 1, 5, 2, 4, 3];

  function estimateBoard(ex, core, count) {
    const avgLevel = ex.reduce((a, b) => a + b.level, 0) / ex.length;
    const picks = core.slice(0, Math.min(10, Math.max(7, Math.round(avgLevel))));
    const units = picks.map(id => {
      let tank = 0, carry = 0, star = 0, rarity = 0;
      const items = {};
      ex.forEach(b => b.units.filter(u => u.id === id).forEach(u => {
        star = Math.max(star, u.star || 1);
        rarity = u.rarity;
        u.items.forEach(it => { items[it] = (items[it] || 0) + 1; if (TANK_ITEMS.test(it)) tank++; else carry++; });
      }));
      const n = count[id];
      const role = tank / n >= 0.5 && tank >= carry ? 'front' : carry / n >= 1 ? 'back' : 'mid';
      const topItems = Object.keys(items).sort((a, b) => items[b] - items[a]).slice(0, 3);
      return { id, star, rarity, role, weight: role === 'front' ? tank : carry, items: topItems };
    });
    const board = [[], [], [], []].map(() => Array(7).fill(null));
    const put = (u, rows, cols) => {
      for (const r of rows) for (const c of cols) if (!board[r][c]) { board[r][c] = u; return; }
    };
    const by = role => units.filter(u => u.role === role).sort((a, b) => b.weight - a.weight || b.rarity - a.rarity);
    by('front').forEach(u => put(u, [0, 1], FRONT_COLS));
    by('back').forEach(u => put(u, [3, 2], BACK_COLS));
    by('mid').forEach(u => put(u, [1, 0, 2], FRONT_COLS));
    return board;
  }

  function boardBlock(ex, core, count) {
    const board = estimateBoard(ex, core, count);
    let h = '<div class="dd-block"><h3>배치 <span class="tag-est">추정</span></h3><div class="board-label">▲ 앞줄 (적 쪽)</div><div class="board">';
    board.forEach((row, r) => {
      h += '<div class="hrow' + (r % 2 ? ' odd' : '') + '">' + row.map(u => {
        if (!u) return '<div class="hex empty"></div>';
        const c = champ(u.id), cost = RARITY_COST[u.rarity] || c.cost || 1;
        return '<div class="hex-wrap"><div class="hex" style="--cc:' + COST_VAR(cost) + '" title="' + esc(c.name) + '">' +
          (c.img ? '<img src="' + esc(c.img) + '" alt="' + esc(c.name) + '" decoding="async"' + onErr(c.img) + '>' : '<span>' + esc(c.name.slice(0, 2)) + '</span>') + '</div>' +
          '<div class="hex-items">' + u.items.map(it => { const x = item(it); return img(x.img, '', x.name); }).join('') + '</div></div>';
      }).join('') + '</div>';
    });
    h += '</div><div class="board-label">▼ 뒷줄</div>' +
      '<div class="hint">Riot 게임 기록에는 보드 위치가 없어서, 1~2등 보드에서 든 아이템을 보고 탱커는 앞줄, 딜러는 뒷줄 구석에 놓은 추정 배치예요. 실제 배치와 다를 수 있어요.</div></div>';
    return h;
  }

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
    const q = augView.q.trim().toLowerCase();
    const list = augView.data.augments.filter(a =>
      (!augView.tier || a.tier === augView.tier) && (!q || (a.name + ' ' + a.desc).toLowerCase().includes(q)));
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
      } else if (VIEWS[name]) {
        showStats(name);
      }
    }
  };
  loadDD();
})();
