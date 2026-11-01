// DB 연결: Supabase Postgres (Cloudflare 비밀값 DATABASE_URL).
// 서버 코드는 prepare(sql).bind(...).first()/all()/run(), batch([...]) 모양으로 씀.
import pg from 'pg';

// Postgres의 SUM·COUNT 결과(bigint)는 문자열로 오므로 숫자로 바꿈
pg.types.setTypeParser(20, v => parseInt(v, 10));

export function openDb(env) {
  if (!env.DATABASE_URL) {
    const e = new Error('DATABASE_URL이 설정되지 않았어요');
    e.status = 500;
    e.code = 'no_db';
    throw e;
  }
  // 한 문장이 너무 크면 연결이 끊겨서(1000줄짜리에서 확인), 문장당 자리표시를 600개로 나눔
  return { maxParams: 600, ...postgres(env.DATABASE_URL) };
}

// 연결이 끊겨서 난 오류인지 (이럴 때는 다시 연결해서 한 번 더 시도)
const isConnectionError = e => /connection|not queryable|terminat|ECONNRESET|closed|socket/i.test(String(e && e.message));

function postgres(url) {
  let client = null;
  // 가끔 첫 연결이 20초 동안 붙지 않다가 실패해서("cannot connect"), 8초에 끊고 한 번 더 시도
  const open = async () => {
    const c = new pg.Client({ connectionString: url, connectionTimeoutMillis: 8000 });
    // 연결이 도중에 끊기면 버리고, 다음 쿼리에서 새로 연결함
    c.on('error', () => { if (client === c) client = null; });
    await c.connect();
    return c;
  };
  const connect = async () => {
    if (!client) {
      try {
        client = await open();
      } catch (e) {
        await new Promise(r => setTimeout(r, 300));
        client = await open();
      }
    }
    return client;
  };
  const drop = () => { const c = client; client = null; if (c) c.end().catch(() => {}); };
  // 값을 SQL 안에 안전하게 적어서 한 번에 보냄 (inlineParams). 값을 따로 보내는 방식은 Supabase까지
  // 왕복이 3번 생겨서 쿼리마다 약 3배 느렸음
  const query = async (sql, params) => {
    const text = inlineParams(sql, params);
    try {
      return await (await connect()).query(text);
    } catch (e) {
      if (!isConnectionError(e)) throw e;
      drop();
      return (await connect()).query(text);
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
          // 여러 문장을 ; 로 이어서 약 30KB씩 한 번에 보냄 (문장마다 왕복하지 않게).
          // 한 번에 너무 많이 보내면 Supabase 연결이 끊김 (200KB에서 확인)
          let chunk = '';
          for (const s of list) {
            const text = inlineParams(s.sql, s.params);
            if (chunk && chunk.length + text.length > 30000) { await c.query(chunk); chunk = ''; }
            chunk += (chunk ? ';\n' : '') + text;
          }
          if (chunk) await c.query(chunk);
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

// SQL의 ? 자리에 값을 문자열 상수로 넣음 (작은따옴표·역슬래시는 Postgres 규칙대로 이스케이프).
// 값은 모두 따옴표로 감싸서 Postgres가 칸의 타입에 맞게 읽게 함 (자리표시로 보낼 때와 같은 동작).
// 서버 SQL에는 문자열 안에 ? 가 없음
export function inlineParams(sql, params = []) {
  let i = 0;
  const text = sql.replace(/\?/g, () => {
    if (i >= params.length) throw new Error('SQL 자리표시보다 값이 적어요');
    const v = params[i++];
    if (v === null || v === undefined) return 'NULL';
    const str = typeof v === 'boolean' ? (v ? 'true' : 'false') : String(v);
    let out = "'", backslash = false;
    for (const ch of str) {
      if (ch === "'") out += "''";
      else if (ch === '\\') { out += '\\\\'; backslash = true; }
      else if (ch === '\0') continue; // Postgres 문자열에 넣을 수 없는 글자
      else out += ch;
    }
    out += "'";
    return backslash ? ' E' + out : out;
  });
  if (i !== params.length) throw new Error('SQL 자리표시와 값 개수가 달라요');
  return text;
}

// 여러 줄을 한 번에 넣는 INSERT … VALUES (…),(…) ON CONFLICT … 문장들.
// 문장 하나가 너무 커지지 않게 maxParams 기준으로 나눠서 만듦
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
