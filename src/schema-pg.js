// Supabase(Postgres) 표. 서버가 처음 연결할 때 없으면 만듦
// 시각(ms)은 32비트를 넘으므로 BIGINT
// 표 구조를 바꾸면 이 번호를 올림 → 다음 수집 때 한 번만 아래 SQL을 실행
export const SCHEMA_VERSION = '10';

export const PG_SCHEMA = `
CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT);

CREATE TABLE IF NOT EXISTS players (puuid TEXT PRIMARY KEY, checked BIGINT NOT NULL DEFAULT 0, tier TEXT);
CREATE INDEX IF NOT EXISTS players_by_tier ON players (tier, checked);

CREATE TABLE IF NOT EXISTS seen (id TEXT PRIMARY KEY, created BIGINT NOT NULL);

CREATE TABLE IF NOT EXISTS t_patches (
  patch TEXT NOT NULL, tier TEXT NOT NULL, matches INTEGER NOT NULL, updated BIGINT NOT NULL,
  PRIMARY KEY (patch, tier)
);

CREATE TABLE IF NOT EXISTS t_units (
  patch TEXT NOT NULL, tier TEXT NOT NULL, id TEXT NOT NULL,
  games INTEGER NOT NULL, place_sum INTEGER NOT NULL, top4 INTEGER NOT NULL, wins INTEGER NOT NULL,
  three_star INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (patch, tier, id)
);

CREATE TABLE IF NOT EXISTS t_items (
  patch TEXT NOT NULL, tier TEXT NOT NULL, id TEXT NOT NULL,
  games INTEGER NOT NULL, place_sum INTEGER NOT NULL, top4 INTEGER NOT NULL, wins INTEGER NOT NULL,
  PRIMARY KEY (patch, tier, id)
);

CREATE TABLE IF NOT EXISTS t_augments (
  patch TEXT NOT NULL, tier TEXT NOT NULL, id TEXT NOT NULL,
  games INTEGER NOT NULL, place_sum INTEGER NOT NULL, top4 INTEGER NOT NULL, wins INTEGER NOT NULL,
  PRIMARY KEY (patch, tier, id)
);

CREATE TABLE IF NOT EXISTS t_decks (
  patch TEXT NOT NULL, tier TEXT NOT NULL, id TEXT NOT NULL,
  games INTEGER NOT NULL, place_sum INTEGER NOT NULL, top4 INTEGER NOT NULL, wins INTEGER NOT NULL,
  sample TEXT,
  level_sum INTEGER NOT NULL DEFAULT 0,
  p1 INTEGER NOT NULL DEFAULT 0, p2 INTEGER NOT NULL DEFAULT 0, p3 INTEGER NOT NULL DEFAULT 0, p4 INTEGER NOT NULL DEFAULT 0,
  p5 INTEGER NOT NULL DEFAULT 0, p6 INTEGER NOT NULL DEFAULT 0, p7 INTEGER NOT NULL DEFAULT 0, p8 INTEGER NOT NULL DEFAULT 0,
  lv7 INTEGER NOT NULL DEFAULT 0, lv8 INTEGER NOT NULL DEFAULT 0, lv9 INTEGER NOT NULL DEFAULT 0, lv10 INTEGER NOT NULL DEFAULT 0,
  s1 INTEGER NOT NULL DEFAULT 0, s2 INTEGER NOT NULL DEFAULT 0, s3 INTEGER NOT NULL DEFAULT 0,
  traits TEXT,
  PRIMARY KEY (patch, tier, id)
);
-- 나중에 더한 칸 (이미 만들어진 표에도 추가)
ALTER TABLE t_decks ADD COLUMN IF NOT EXISTS traits TEXT;

-- 덱 안에서 챔피언별: 몇 판에 들어갔는지, 그때 등수, 2·3성 판 수
CREATE TABLE IF NOT EXISTS t_deck_units (
  patch TEXT NOT NULL, tier TEXT NOT NULL, deck TEXT NOT NULL, unit TEXT NOT NULL,
  rarity INTEGER NOT NULL DEFAULT 0,
  games INTEGER NOT NULL, place_sum INTEGER NOT NULL, top4 INTEGER NOT NULL,
  s2 INTEGER NOT NULL DEFAULT 0, s3 INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (patch, tier, deck, unit)
);

-- 덱 안에서 그 챔피언이 든 아이템 횟수와 그때 등수 합
CREATE TABLE IF NOT EXISTS t_deck_unit_items (
  patch TEXT NOT NULL, tier TEXT NOT NULL, deck TEXT NOT NULL, unit TEXT NOT NULL, item TEXT NOT NULL,
  n INTEGER NOT NULL, place_sum INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (patch, tier, deck, unit, item)
);
ALTER TABLE t_deck_unit_items ADD COLUMN IF NOT EXISTS place_sum INTEGER NOT NULL DEFAULT 0;

-- 덱과 상관없이 챔피언이 든 아이템 횟수와 그때 등수 합 (덱 판수가 적을 때 추천 아이템으로 씀)
CREATE TABLE IF NOT EXISTS t_unit_items (
  patch TEXT NOT NULL, tier TEXT NOT NULL, unit TEXT NOT NULL, item TEXT NOT NULL,
  n INTEGER NOT NULL, place_sum INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (patch, tier, unit, item)
);

-- 유물·찬란한 아이템을 든 챔피언이 같이 든 다른 아이템: 판 수와 그때 등수 합
-- (유물·찬템 추천에서 "이 아이템과 같이 들면 좋은 아이템"에 씀)
CREATE TABLE IF NOT EXISTS t_unit_item_pairs (
  patch TEXT NOT NULL, tier TEXT NOT NULL, unit TEXT NOT NULL, item TEXT NOT NULL, other TEXT NOT NULL,
  n INTEGER NOT NULL, place_sum INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (patch, tier, unit, item, other)
);

-- 완성 아이템(일반·유물·찬템·상징) 3개를 든 챔피언의 3개 조합(3신기, 이름 순으로 | 로 이음)별 판 수·등수 합 (아이템 추천의 추천 3신기)
CREATE TABLE IF NOT EXISTS t_unit_builds (
  patch TEXT NOT NULL, tier TEXT NOT NULL, unit TEXT NOT NULL, build TEXT NOT NULL,
  n INTEGER NOT NULL, place_sum INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (patch, tier, unit, build)
);

-- 한 보드에 상징이 2개 이상 있었을 때: 그 조합(상징 ID를 정렬해 | 로 이음)별 판 수·등수 합,
-- 그리고 그때 상징마다 누가 들었는지. 상징 추천에서 여러 개를 고르면 "모두 함께 넣은 판"만 세는 데 씀
CREATE TABLE IF NOT EXISTS t_deck_emblem_sets (
  patch TEXT NOT NULL, tier TEXT NOT NULL, deck TEXT NOT NULL, combo TEXT NOT NULL,
  n INTEGER NOT NULL, place_sum INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (patch, tier, deck, combo)
);
CREATE TABLE IF NOT EXISTS t_deck_emblem_set_units (
  patch TEXT NOT NULL, tier TEXT NOT NULL, deck TEXT NOT NULL, combo TEXT NOT NULL, item TEXT NOT NULL, unit TEXT NOT NULL,
  n INTEGER NOT NULL, place_sum INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (patch, tier, deck, combo, item, unit)
);

-- 덱마다 켜진 시너지: 시너지·인원 수(n)별로 몇 판이었는지 (덱의 "보통 시너지"를 모든 판에서 집계)
CREATE TABLE IF NOT EXISTS t_deck_traits (
  patch TEXT NOT NULL, tier TEXT NOT NULL, deck TEXT NOT NULL, trait TEXT NOT NULL, n INTEGER NOT NULL,
  style INTEGER NOT NULL DEFAULT 0, games INTEGER NOT NULL,
  PRIMARY KEY (patch, tier, deck, trait, n)
);

-- 전적검색에서 받은 게임 기록 (정리한 JSON). 같은 게임을 Riot에 다시 요청하지 않게 14일 보관
CREATE TABLE IF NOT EXISTS match_cache (id TEXT PRIMARY KEY, body TEXT NOT NULL, created BIGINT NOT NULL);

-- 전적검색 로비 평균 티어: 같이 한 사람들의 지금 랭크(솔로 랭크). tier가 NULL이면 랭크 없음. 12시간 동안 다시 묻지 않음
CREATE TABLE IF NOT EXISTS player_ranks (puuid TEXT PRIMARY KEY, tier TEXT, div TEXT, lp INTEGER, at BIGINT NOT NULL);

-- LP 변화: 검색할 때마다 솔로 랭크 LP와 게임 수(순방+비순방)를 기록. 게임 수가 1 늘어난 두 기록의 차이 = 그 판 LP 변화. 14일 보관
CREATE TABLE IF NOT EXISTS lp_snaps (puuid TEXT NOT NULL, at BIGINT NOT NULL, games INTEGER NOT NULL, tier TEXT NOT NULL, div TEXT, lp INTEGER NOT NULL, PRIMARY KEY (puuid, at));

-- (지금은 쓰지 않음) 플레이어마다 게임 등수. 전체 성적 화면을 잠깐 만들었다가 뺐음
CREATE TABLE IF NOT EXISTS player_places (
  puuid TEXT NOT NULL, match_id TEXT NOT NULL, queue INTEGER NOT NULL, set_no INTEGER NOT NULL,
  placement INTEGER NOT NULL, played BIGINT NOT NULL,
  PRIMARY KEY (puuid, match_id)
);
CREATE INDEX IF NOT EXISTS player_places_by_puuid ON player_places (puuid, queue, set_no);

CREATE TABLE IF NOT EXISTS deck_examples (
  patch TEXT NOT NULL, deck TEXT NOT NULL,
  placement INTEGER NOT NULL, level INTEGER NOT NULL,
  board TEXT NOT NULL, created BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS deck_examples_by_deck ON deck_examples (patch, deck);

-- 상징 추천: 덱별 아이템 중 상징만 빠르게 찾기 (상징 줄만 담는 작은 색인).
-- 덱·챔피언·상징과 판 수까지 담아서, 덱을 골라 찾을 때도 상징 줄만 읽음 (예전 (patch, tier) 색인은 덱으로 거르지 못해 버리는 줄이 많았음)
DROP INDEX IF EXISTS deck_unit_items_emblems;
CREATE INDEX IF NOT EXISTS deck_unit_items_emblems2 ON t_deck_unit_items (patch, tier, deck, unit, item) INCLUDE (n, place_sum) WHERE item LIKE '%Emblem%';
`;
