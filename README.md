# TFT

전략적 팀 전투(TFT) 전적검색과 메타 통계 사이트 — https://www.tftkr.workers.dev

- **전적검색**: Riot ID로 최근 게임, 랭크, 보드 보기
- **덱 · 챔피언 · 아이템 순위**: 아이언~챌린저 랭크 게임을 1분마다 모아 패치(핫픽스)별·티어별로 집계
- **덱 상세**: 등수 분포, 운영(최종 레벨, 1~3코 3성 비율로 리롤·8렙·9렙 구분), 추정 배치
- **상징 · 유물 · 아이템 추천**: 랭커들이 실제로 쓴 상징·유물·아이템을 성적 순으로

## 구성

| 경로 | 내용 |
| --- | --- |
| `public/` | 화면 (index.html, app.js, 챔피언 정보, 랭크 문장) |
| `src/worker.js` | Cloudflare Worker 서버: API와 1분마다 도는 수집 |
| `src/db.js`, `src/schema-pg.js` | DB 연결 (Supabase Postgres) |
| `tools/` | 챔피언 정보 만들기, Postgres 시험 |
| `시작하기.md` | 배포와 설정 순서 |

## 명령

```bash
npm install
npm run preview   # 미리보기 주소에만 올리기
npm run deploy    # 실제 사이트에 반영
node tools/test-postgres.mjs    # DB 코드 시험
```

Riot API 키(`RIOT_API_KEY`)와 Supabase 연결 주소(`DATABASE_URL`)는 저장소에 넣지 않고 Cloudflare 비밀값으로 넣어요.

TFT isn't endorsed by Riot Games and doesn't reflect the views or opinions of Riot Games or anyone officially involved in producing or managing Riot Games properties.

## 라이선스

MIT (LICENSE 파일). Riot Games 데이터는 Riot Games의 것이에요.
