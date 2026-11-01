// DB 연결: DATABASE_URL(Supabase Postgres)이 있으면 Postgres, 없으면 Cloudflare D1을 씀.
// 서버 코드는 D1과 같은 모양(prepare/bind/first/all/run/batch)으로 두 DB를 똑같이 다룸.
import pg from 'pg';

// Postgres의 SUM·COUNT 결과(bigint)는 문자열로 오므로 숫자로 바꿈
pg.types.setTypeParser(20, v => parseInt(v, 10));

export function openDb(env) {
  if (!env.DATABASE_URL) return { kind: 'd1', maxParams: 100, raw: env.DB, ...d1(env.DB) };
  // 한 문장이 너무 크면 연결이 끊겨서(1000줄짜리에서 확인), 문장당 자리표시를 600개로 나눔
  return { kind: 'pg', maxParams: 600, ...postgres(env.DATABASE_URL) };
}

function d1(db) {
  return {
    prepare: sql => db.prepare(sql),
    batch: list => (list.length ? db.batch(list) : Promise.resolve([])),
    exec: () => Promise.resolve(),
    close: () => Promise.resolve(),
  };
}

// 연결이 끊겨서 난 오류인지 (이럴 때는 다시 연결해서 한 번 더 시도)
const isConnectionError = e => /connection|not queryable|terminat|ECONNRESET|closed|socket/i.test(String(e && e.message));

function postgres(url) {
  let client = null;
  const connect = async () => {
    if (!client) {
      const c = new pg.Client({ connectionString: url });
      // 연결이 도중에 끊기면 버리고, 다음 쿼리에서 새로 연결함
      c.on('error', () => { if (client === c) client = null; });
      await c.connect();
      client = c;
    }
    return client;
  };
  const drop = () => { const c = client; client = null; if (c) c.end().catch(() => {}); };
  // D1의 ? 자리표시를 Postgres의 $1, $2 … 로 바꿈 (서버 SQL에는 문자열 안 ? 가 없음)
  const toPg = sql => { let i = 0; return sql.replace(/\?/g, () => '$' + (++i)); };
  const query = async (sql, params) => {
    try {
      return await (await connect()).query(toPg(sql), params);
    } catch (e) {
      if (!isConnectionError(e)) throw e;
      drop();
      return (await connect()).query(toPg(sql), params);
    }
  };
  const stmt = (sql, params = []) => ({
    sql, params,
    bind: (...p) => stmt(sql, p),
    all: async () => ({ results: (await query(sql, params)).rows }),
    first: async () => (await query(sql, params)).rows[0] || null,
    run: async () => { await query(sql, params); },
  });
  return {
    prepare: sql => stmt(sql),
    async batch(list) {
      if (!list.length) return;
      const run = async () => {
        const c = await connect();
        await c.query('BEGIN');
        try {
          for (const s of list) await c.query(toPg(s.sql), s.params);
          await c.query('COMMIT');
        } catch (e) {
          await c.query('ROLLBACK').catch(() => {});
          throw e;
        }
      };
      try {
        await run();
      } catch (e) {
        // 연결이 끊겨서 실패했으면 (거래 전체가 취소됐으므로) 새로 연결해서 한 번 더
        if (!isConnectionError(e)) throw e;
        drop();
        await run();
      }
    },
    // 여러 문장을 한 번에 실행 (표 만들기용, 자리표시 없음)
    exec: async sql => { await (await connect()).query(sql); },
    close: async () => { if (client) { const c = client; client = null; await c.end().catch(() => {}); } },
  };
}

// 여러 줄을 한 번에 넣는 INSERT … VALUES (…),(…) ON CONFLICT … 문장들.
// D1은 문장당 자리표시 100개까지라 나눠서 만듦
export function bulkInsert(db, head, cols, rows, tail = '') {
  if (!rows.length) return [];
  const per = Math.max(1, Math.floor(db.maxParams / cols));
  const out = [];
  for (let i = 0; i < rows.length; i += per) {
    const chunk = rows.slice(i, i + per);
    const values = chunk.map(() => '(' + Array(cols).fill('?').join(', ') + ')').join(', ');
    out.push(db.prepare(`${head} VALUES ${values} ${tail}`).bind(...chunk.flat()));
  }
  return out;
}
