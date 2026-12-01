// 타임박스 플래너 MCP 서버 — Supabase Edge Function (Deno)
//
// 주소: https://<project>.supabase.co/functions/v1/timebox-mcp/<개인 토큰>
// - 토큰은 앱 ⚙ 설정 > "AI 연결"에서 만들어요. DB에는 토큰의 SHA-256 해시만 저장돼요.
// - MCP Streamable HTTP(JSON 응답) 방식이라 Claude·ChatGPT 커스텀 커넥터에 주소만 넣으면 돼요.
// - 배포 시 "Verify JWT"는 꺼야 해요 (인증은 주소의 토큰으로 해요).

// deno-lint-ignore-file no-explicit-any
type Json = any;

const SUPABASE_URL = Deno.env.get('SUPABASE_URL') ?? '';
// 서비스 키: 예전 형식(SUPABASE_SERVICE_ROLE_KEY) 또는 새 형식(SUPABASE_SECRET_KEYS, JSON)
const SERVICE_KEY = (() => {
  const legacy = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  if (legacy) return legacy;
  try {
    const keys = JSON.parse(Deno.env.get('SUPABASE_SECRET_KEYS') ?? '{}');
    return String(keys.default ?? Object.values(keys)[0] ?? '');
  } catch {
    return '';
  }
})();
const TZ = 'Asia/Seoul';
const PROTOCOLS = ['2025-06-18', '2025-03-26', '2024-11-05'];
const DAY_NAMES = ['월', '화', '수', '목', '금', '토', '일'];
const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': '*',
  'Access-Control-Allow-Methods': 'POST, GET, OPTIONS, DELETE',
};

const INSTRUCTIONS = [
  '타임박스 플래너 (Brain Dump → Top 3 → Time Box, 주간 플래너)를 읽고 고치는 도구예요.',
  '- 날짜: YYYY-MM-DD(Asia/Seoul) 또는 today / tomorrow / yesterday. 주간 태스크의 요일은 월~일 이름도 돼요.',
  '- 우선순위 목록: 1~3번이 Top 3(컬러), 4번부터는 추가 할 일이에요.',
  '- 주간 태스크를 요일에 배정하면 그 날 우선순위 목록에 자동으로 들어가요(weekly_task=true).',
  '- 타임박스: 시작 HH:MM + 길이(분). 사용자의 시간표 단위(step, 보통 30분)에 맞춰 저장돼요.',
  '- 시간표가 자정을 넘겨 끝나면(time_grid.end > 24, 예: 26 = 다음날 02:00) 00:00~그 시각은 같은 날 계획의 늦은 밤이에요.',
  '  그 시간대는 "00:30"처럼 그냥 주면 되고, 결과에는 "00:30 (+1)"로 표시돼요.',
  '- 바꾸기 전에 get_day / get_week로 현재 상태를 확인하고, 다른 일정과 겹치면 사용자에게 물어본 뒤 overwrite 하세요.',
].join('\n');

// ---------- 날짜 ----------
const pad = (n: number) => String(n).padStart(2, '0');
function todayStr(): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
}
function shiftDate(s: string, n: number): string {
  const [y, m, d] = s.split('-').map(Number);
  const t = new Date(Date.UTC(y, m - 1, d + n));
  return `${t.getUTCFullYear()}-${pad(t.getUTCMonth() + 1)}-${pad(t.getUTCDate())}`;
}
function weekdayIdx(s: string): number {
  const [y, m, d] = s.split('-').map(Number);
  return (new Date(Date.UTC(y, m - 1, d)).getUTCDay() + 6) % 7; // 월=0 … 일=6
}
const weekOf = (s: string) => shiftDate(s, -weekdayIdx(s));
const WEEKDAY: Record<string, number> = {};
['월', '화', '수', '목', '금', '토', '일'].forEach((k, i) => { WEEKDAY[k] = i; WEEKDAY[k + '요일'] = i; });
['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'].forEach((k, i) => { WEEKDAY[k] = i; });
['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'].forEach((k, i) => { WEEKDAY[k] = i; });

function parseDate(v: unknown, weekBase?: string): string {
  const s = String(v ?? '').trim().toLowerCase();
  const today = todayStr();
  if (!s || s === 'today' || s === '오늘') return today;
  if (s === 'tomorrow' || s === '내일') return shiftDate(today, 1);
  if (s === 'yesterday' || s === '어제') return shiftDate(today, -1);
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  if (s in WEEKDAY) return shiftDate(weekOf(weekBase ?? today), WEEKDAY[s]);
  throw new Error(`날짜를 알 수 없어요: "${v}" (YYYY-MM-DD, today/tomorrow, 또는 요일)`);
}
const minToKey = (m: number) => `${pad(Math.floor(m / 60))}:${pad(m % 60)}`;
// 보여줄 시각: 자정 이후(24:30 등)는 "00:30 (+1)"
const clock = (m: number) => `${pad(Math.floor(m / 60) % 24)}:${pad(m % 60)}${m >= 1440 ? ' (+1)' : ''}`;
function keyToMin(k: unknown): number {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(k ?? '').trim());
  if (!m) throw new Error(`시간은 HH:MM 형식이에요: "${k}"`);
  const h = Number(m[1]);
  const mm = Number(m[2]);
  if (h > 28 || mm > 59 || (h === 28 && mm > 0)) throw new Error(`잘못된 시간이에요: "${k}"`);
  return h * 60 + mm;
}
// 사용자가 준 시각을 시간표 기준 분으로: 자정을 넘기는 시간표에서 "00:30"은 같은 날 늦은 밤(24:30)
function gridMin(k: unknown, grid: { start: number; end: number }): number {
  const t = keyToMin(k);
  if (grid.end > 24 && t < 1440 && t < grid.start * 60 && t + 1440 < grid.end * 60) return t + 1440;
  return t;
}
const gridEnd = (grid: { end: number }) => Math.max(1440, grid.end * 60);

// ---------- 데이터 형태 (앱과 같은 규칙) ----------
const EMPTY = () => ({ text: '', done: false });
function normDay(d: Json) {
  const o: Json = d && typeof d === 'object' ? { ...d } : {};
  const top = Array.isArray(o.top3)
    ? o.top3.map((t: Json) => {
      const it: Json = { text: String(t?.text ?? ''), done: !!t?.done };
      if (t?.wid) it.wid = String(t.wid);
      return it;
    })
    : [];
  while (top.length < 3) top.push(EMPTY());
  const brainText = typeof o.brainText === 'string'
    ? o.brainText
    : (Array.isArray(o.brain) ? o.brain : [])
      .filter((b: Json) => b && String(b.text ?? '').trim())
      .map((b: Json) => `${b.done ? '✓' : '-'} ${String(b.text).trim()}`)
      .join('\n');
  delete o.brain;
  return {
    ...o,
    top3: top,
    brainText,
    slots: o.slots && typeof o.slots === 'object' ? o.slots : {},
    review: String(o.review ?? ''),
    rating: Number(o.rating) || 0,
    updatedAt: Number(o.updatedAt) || 0,
  };
}
function normWeek(w: Json) {
  const tasks = Array.isArray(w?.tasks) ? w.tasks : [];
  return {
    ...(w && typeof w === 'object' ? w : {}),
    tasks: tasks.map((t: Json, i: number) => ({
      id: String(t?.id || crypto.randomUUID().slice(0, 12)),
      text: String(t?.text ?? ''),
      day: /^\d{4}-\d{2}-\d{2}$/.test(t?.day ?? '') ? t.day : null,
      done: !!t?.done,
      c: Number.isInteger(t?.c) ? t.c : i,
    })),
    updatedAt: Number(w?.updatedAt) || 0,
  };
}

// 주간 태스크 → 그 날 우선순위 목록 반영 (앱의 reconcileDay와 같은 규칙)
function reconcile(day: Json, date: string, week: Json): boolean {
  const assigned = week.tasks.filter((t: Json) => t.day === date && t.text.trim());
  const ids = new Set(assigned.map((t: Json) => t.id));
  let changed = false;
  const kept: Json[] = [];
  day.top3.forEach((it: Json, i: number) => {
    if (it.wid && !ids.has(it.wid)) {
      changed = true;
      if (i < 3) kept.push(EMPTY());
      return;
    }
    kept.push(it);
  });
  day.top3 = kept;
  for (const t of assigned) {
    const linked = day.top3.find((x: Json) => x.wid === t.id);
    if (linked) {
      if (linked.text !== t.text || linked.done !== t.done) { linked.text = t.text; linked.done = t.done; changed = true; }
      continue;
    }
    const same = day.top3.find((x: Json) => !x.wid && x.text.trim() === t.text.trim());
    if (same) { same.wid = t.id; same.done = t.done; changed = true; continue; }
    const item = { text: t.text, done: t.done, wid: t.id };
    const empty = day.top3.findIndex((x: Json, i: number) => i < 3 && !x.text.trim() && !x.wid);
    if (empty >= 0) day.top3[empty] = item; else day.top3.push(item);
    changed = true;
  }
  while (day.top3.length < 3) day.top3.push(EMPTY());
  return changed;
}

// ---------- DB (PostgREST, 서비스 키) ----------
function hdrs(extra: Record<string, string> = {}) {
  const h: Record<string, string> = { apikey: SERVICE_KEY, 'Content-Type': 'application/json', ...extra };
  if (SERVICE_KEY.split('.').length === 3) h.Authorization = `Bearer ${SERVICE_KEY}`; // 예전 JWT 형식 키
  return h;
}
async function rest(path: string, init: { method?: string; body?: string; headers?: Record<string, string> } = {}) {
  const res = await fetch(`${SUPABASE_URL}/rest/v1/${path}`, { method: init.method ?? 'GET', body: init.body, headers: hdrs(init.headers) });
  const text = await res.text();
  if (!res.ok) throw new Error(`DB ${res.status}: ${text.slice(0, 200)}`);
  return text ? JSON.parse(text) : null;
}
const UPSERT = { Prefer: 'resolution=merge-duplicates,return=minimal' };
const bump = (o: Json) => { o.updatedAt = Math.max(Date.now(), (Number(o.updatedAt) || 0) + 1); return o; };

async function getDay(uid: string, date: string) {
  const r = await rest(`timebox_days?select=data&user_id=eq.${uid}&day=eq.${date}`);
  return normDay(r?.[0]?.data);
}
async function putDay(uid: string, date: string, d: Json) {
  await rest('timebox_days?on_conflict=user_id,day', {
    method: 'POST', headers: UPSERT,
    body: JSON.stringify({ user_id: uid, day: date, data: bump(d), updated_at: new Date().toISOString() }),
  });
}
async function getWeek(uid: string, ws: string) {
  const r = await rest(`timebox_weeks?select=data&user_id=eq.${uid}&week_start=eq.${ws}`);
  return normWeek(r?.[0]?.data);
}
async function putWeek(uid: string, ws: string, w: Json) {
  await rest('timebox_weeks?on_conflict=user_id,week_start', {
    method: 'POST', headers: UPSERT,
    body: JSON.stringify({ user_id: uid, week_start: ws, data: bump(w), updated_at: new Date().toISOString() }),
  });
}
async function getGrid(uid: string) {
  const r = await rest(`timebox_settings?select=data&user_id=eq.${uid}`);
  const s = r?.[0]?.data ?? {};
  const step = [15, 30, 60].includes(Number(s.step)) ? Number(s.step) : 30;
  return { start: Number(s.start ?? 6), end: Number(s.end ?? 24), step };
}
async function reconcileDays(uid: string, week: Json, dates: (string | null)[]) {
  for (const date of new Set(dates.filter(Boolean) as string[])) {
    const d = await getDay(uid, date);
    if (reconcile(d, date, week)) await putDay(uid, date, d);
  }
}

async function sha256Hex(s: string) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}
async function userFromToken(token: string): Promise<string | null> {
  if (!/^[0-9a-f]{32,128}$/i.test(token)) return null;
  const r = await rest(`timebox_mcp_tokens?select=user_id&token_hash=eq.${await sha256Hex(token)}`);
  return r?.[0]?.user_id ?? null;
}

// ---------- 공통 도우미 ----------
const str = (v: unknown) => String(v ?? '').trim();
function needText(v: unknown, what = 'text') {
  const s = str(v);
  if (!s) throw new Error(`${what}가 비어 있어요`);
  return s;
}
function blocksOf(d: Json, step: number) {
  const out: Json[] = [];
  for (const [k, v] of Object.entries(d.slots as Record<string, Json>)) {
    if (!v || !str(v.text)) continue;
    let s: number;
    try { s = keyToMin(k); } catch { continue; }
    const dur = Math.max(step, Number(v.dur) || step);
    out.push({ key: k, startMin: s, endMin: Math.min(28 * 60, s + dur), text: str(v.text), done: !!v.done });
  }
  return out.sort((a, b) => a.startMin - b.startMin);
}
function findOne<T>(list: T[], label: (x: T) => string, match: unknown, what: string): number {
  const q = str(match);
  if (!q) throw new Error(`어떤 ${what}인지 match에 적어주세요`);
  const exact = list.findIndex((x) => label(x).trim().toLowerCase() === q.toLowerCase());
  if (exact >= 0) return exact;
  const hits = list.map((x, i) => [x, i] as const).filter(([x]) => label(x).toLowerCase().includes(q.toLowerCase()));
  if (hits.length === 1) return hits[0][1];
  if (!hits.length) throw new Error(`"${q}"에 해당하는 ${what}가 없어요`);
  throw new Error(`"${q}"에 해당하는 ${what}가 여러 개예요: ${hits.map(([x]) => label(x)).join(' / ')}`);
}
function findPriority(top: Json[], match: unknown) {
  const q = str(match);
  if (/^\d+$/.test(q)) {
    const i = Number(q) - 1;
    if (!top[i] || !str(top[i].text)) throw new Error(`${q}번 항목이 비어 있어요`);
    return i;
  }
  const filled = top.map((t, i) => ({ t, i })).filter((x) => str(x.t.text));
  return filled[findOne(filled, (x) => x.t.text, q, '우선순위 항목')].i;
}
function dayView(date: string, d: Json, step: number, week: Json) {
  return {
    date,
    weekday: DAY_NAMES[weekdayIdx(date)],
    priorities: d.top3
      .map((t: Json, i: number) => ({ n: i + 1, text: t.text, done: t.done, top3: i < 3, weekly_task: !!t.wid }))
      .filter((t: Json) => str(t.text)),
    brain_dump: d.brainText,
    timebox: blocksOf(d, step).map((b) => ({ start: clock(b.startMin), end: clock(b.endMin), minutes: b.endMin - b.startMin, text: b.text, done: b.done })),
    weekly_tasks_for_day: week.tasks.filter((t: Json) => t.day === date).map((t: Json) => ({ id: t.id, text: t.text, done: t.done })),
    review: d.review || undefined,
    rating: d.rating || undefined,
  };
}

// ---------- 도구 ----------
type Tool = { name: string; title: string; description: string; inputSchema: Json; annotations?: Json; run: (uid: string, a: Json) => Promise<Json> };
const DATE = { type: 'string', description: 'YYYY-MM-DD 또는 today/tomorrow/yesterday (기본: today, Asia/Seoul)' };

const TOOLS: Tool[] = [
  {
    name: 'get_day',
    title: '하루 계획 보기',
    description: '그 날의 우선순위(Top 3 + 추가 할 일), Brain Dump 메모, 타임박스 블록, 배정된 주간 태스크, 회고를 가져와요.',
    inputSchema: { type: 'object', properties: { date: DATE } },
    annotations: { readOnlyHint: true },
    run: async (uid, a) => {
      const date = parseDate(a.date);
      const [d, grid, week] = await Promise.all([getDay(uid, date), getGrid(uid), getWeek(uid, weekOf(date))]);
      return { today: todayStr(), time_grid: grid, ...dayView(date, d, grid.step, week) };
    },
  },
  {
    name: 'get_week',
    title: '주간 계획 보기',
    description: '그 날짜가 속한 주(월~일)의 주간 태스크(배정 요일·완료 여부)와 요일별 우선순위·타임박스 요약을 가져와요.',
    inputSchema: { type: 'object', properties: { date: { ...DATE, description: '그 주에 속한 아무 날짜 (기본: 이번 주)' } } },
    annotations: { readOnlyHint: true },
    run: async (uid, a) => {
      const ws = weekOf(parseDate(a.date));
      const dates = Array.from({ length: 7 }, (_, i) => shiftDate(ws, i));
      const [week, grid, rows] = await Promise.all([
        getWeek(uid, ws), getGrid(uid),
        rest(`timebox_days?select=day,data&user_id=eq.${uid}&day=gte.${dates[0]}&day=lte.${dates[6]}`),
      ]);
      return {
        today: todayStr(),
        week_start: ws,
        tasks: week.tasks.map((t: Json) => ({ id: t.id, text: t.text, day: t.day, weekday: t.day ? DAY_NAMES[weekdayIdx(t.day)] : null, done: t.done })),
        days: dates.map((dt) => {
          const d = normDay((rows ?? []).find((r: Json) => r.day === dt)?.data);
          return {
            date: dt,
            weekday: DAY_NAMES[weekdayIdx(dt)],
            priorities: d.top3.map((t: Json, i: number) => ({ n: i + 1, text: t.text, done: t.done })).filter((t: Json) => str(t.text)),
            timebox: blocksOf(d, grid.step).map((b) => `${clock(b.startMin)}–${clock(b.endMin)} ${b.text}${b.done ? ' ✓' : ''}`),
          };
        }),
      };
    },
  },
  {
    name: 'add_priority',
    title: '우선순위 추가',
    description: '그 날 우선순위 목록에 할 일을 추가해요. Top 3(1~3번)에 빈자리가 있으면 거기에, 없으면 4번부터 이어서 들어가요. position으로 자리를 지정할 수도 있어요.',
    inputSchema: {
      type: 'object', required: ['text'],
      properties: { text: { type: 'string' }, date: DATE, position: { type: 'integer', minimum: 1, description: '1부터. 지정하면 그 자리에 끼워 넣어요' } },
    },
    run: async (uid, a) => {
      const date = parseDate(a.date);
      const text = needText(a.text);
      const d = await getDay(uid, date);
      if (d.top3.some((t: Json) => str(t.text) === text)) return { date, result: '이미 목록에 있어요', text };
      const item = { text, done: false };
      const pos = Number(a.position);
      if (pos >= 1 && pos <= d.top3.length) {
        const at = d.top3[pos - 1];
        if (!str(at.text) && !at.wid) d.top3[pos - 1] = item;
        else {
          d.top3.splice(pos - 1, 0, item);
          const e = d.top3.findIndex((t: Json, i: number) => i >= pos && !str(t.text) && !t.wid);
          if (e >= 0) d.top3.splice(e, 1);
        }
      } else {
        const e = d.top3.findIndex((t: Json, i: number) => i < 3 && !str(t.text) && !t.wid);
        if (e >= 0) d.top3[e] = item; else d.top3.push(item);
      }
      await putDay(uid, date, d);
      return { date, added: text, position: d.top3.indexOf(item) + 1 };
    },
  },
  {
    name: 'update_priority',
    title: '우선순위 수정',
    description: '우선순위 항목의 이름 변경·완료 체크·삭제. match는 번호("2") 또는 이름(일부도 가능). 주간 태스크와 연결된 항목이면 주간 쪽도 함께 바뀌고, 삭제하면 그 날 배정만 빠져요.',
    inputSchema: {
      type: 'object', required: ['match'],
      properties: { match: { type: 'string' }, date: DATE, text: { type: 'string' }, done: { type: 'boolean' }, remove: { type: 'boolean' } },
    },
    run: async (uid, a) => {
      const date = parseDate(a.date);
      const d = await getDay(uid, date);
      const i = findPriority(d.top3, a.match);
      const it = d.top3[i];
      let week: Json = null;
      let task: Json = null;
      if (it.wid) {
        week = await getWeek(uid, weekOf(date));
        task = week.tasks.find((t: Json) => t.id === it.wid) ?? null;
      }
      const before = it.text;
      if (a.remove) {
        if (task) task.day = null;
        if (i < 3) d.top3[i] = EMPTY(); else d.top3.splice(i, 1);
      } else {
        if (str(a.text)) { it.text = str(a.text); if (task) task.text = it.text; }
        if (typeof a.done === 'boolean') { it.done = a.done; if (task) task.done = a.done; }
      }
      await putDay(uid, date, d);
      if (task) await putWeek(uid, weekOf(date), week);
      return { date, item: before, result: a.remove ? (task ? '그 날 배정에서 뺐어요 (주간 태스크는 남아 있어요)' : '삭제했어요') : '수정했어요', now: a.remove ? undefined : it };
    },
  },
  {
    name: 'add_brain_note',
    title: 'Brain Dump 메모 추가',
    description: '그 날 Brain Dump(자유 메모) 끝에 줄을 추가해요. 기본으로 각 줄 앞에 "- " 머리표를 붙여요.',
    inputSchema: {
      type: 'object', required: ['text'],
      properties: { text: { type: 'string', description: '여러 줄 가능' }, date: DATE, bullet: { type: 'boolean', description: '기본 true' } },
    },
    run: async (uid, a) => {
      const date = parseDate(a.date);
      const lines = String(a.text ?? '').split('\n').map((l) => l.trimEnd()).filter((l) => l.trim());
      if (!lines.length) throw new Error('text가 비어 있어요');
      const add = a.bullet === false ? lines : lines.map((l) => (/^\s*(?:[-•*✓]|\d+[.)])\s/.test(l) ? l : `- ${l.trim()}`));
      const d = await getDay(uid, date);
      const base = d.brainText.replace(/\s+$/, '');
      d.brainText = (base ? base + '\n' : '') + add.join('\n');
      await putDay(uid, date, d);
      return { date, added_lines: add };
    },
  },
  {
    name: 'add_timebox',
    title: '타임박스 블록 추가',
    description: '그 날 시간표에 할 일 블록을 넣어요. start(HH:MM)와 duration_minutes 또는 end를 주세요. 사용자의 시간표 단위(보통 30분)에 맞춰 저장돼요. 다른 일과 겹치면 오류가 나요 — 사용자에게 확인한 뒤 overwrite=true로 덮어쓰세요.',
    inputSchema: {
      type: 'object', required: ['start', 'text'],
      properties: {
        start: { type: 'string', description: 'HH:MM' }, text: { type: 'string' }, date: DATE,
        duration_minutes: { type: 'integer', minimum: 1 }, end: { type: 'string', description: 'HH:MM (duration 대신)' },
        overwrite: { type: 'boolean' },
      },
    },
    run: async (uid, a) => {
      const date = parseDate(a.date);
      const text = needText(a.text);
      const grid = await getGrid(uid);
      const { step } = grid;
      let s = gridMin(a.start, grid);
      const snapped = s % step !== 0;
      s -= s % step;
      let e0 = a.end ? gridMin(a.end, grid) : s + (Number(a.duration_minutes) || step);
      if (a.end && e0 <= s && e0 + 1440 <= gridEnd(grid)) e0 += 1440; // 23:00~01:00처럼 자정을 넘는 경우
      if (e0 <= s) throw new Error('끝 시간이 시작보다 늦어야 해요');
      let e = s + Math.ceil((e0 - s) / step) * step;
      e = Math.min(e, gridEnd(grid));
      const d = await getDay(uid, date);
      const conflicts: string[] = [];
      for (const b of blocksOf(d, step)) {
        if (!(b.startMin < e && b.endMin > s)) continue;
        if (b.text === text) { s = Math.min(s, b.startMin); e = Math.max(e, b.endMin); delete d.slots[b.key]; continue; } // 같은 일은 합치기
        if (a.overwrite) { delete d.slots[b.key]; continue; }
        conflicts.push(`${clock(b.startMin)}–${clock(b.endMin)} ${b.text}`);
      }
      if (conflicts.length) throw new Error(`겹치는 일정이 있어요: ${conflicts.join(', ')}. 사용자에게 확인한 뒤 overwrite: true로 다시 호출하세요.`);
      const key = minToKey(s);
      d.slots[key] = { text, done: false, ...(e - s > step ? { dur: e - s } : {}) };
      await putDay(uid, date, d);
      return { date, start: clock(s), end: clock(e), minutes: e - s, text, note: snapped ? `시작 시간을 ${step}분 단위에 맞춰 ${clock(s)}로 조정했어요` : undefined };
    },
  },
  {
    name: 'update_timebox',
    title: '타임박스 블록 수정',
    description: 'start 시각에 걸쳐 있는 블록의 이름·완료·길이를 바꾸거나 삭제해요.',
    inputSchema: {
      type: 'object', required: ['start'],
      properties: {
        start: { type: 'string', description: '블록 안의 아무 시각 (HH:MM)' }, date: DATE,
        text: { type: 'string' }, done: { type: 'boolean' }, duration_minutes: { type: 'integer', minimum: 1 }, remove: { type: 'boolean' },
      },
    },
    run: async (uid, a) => {
      const date = parseDate(a.date);
      const grid = await getGrid(uid);
      const { step } = grid;
      const t = gridMin(a.start, grid);
      const d = await getDay(uid, date);
      const blocks = blocksOf(d, step);
      const b = blocks.find((x) => x.startMin <= t && t < x.endMin);
      if (!b) throw new Error(`${clock(t)}에 블록이 없어요`);
      const slot = d.slots[b.key];
      if (a.remove) {
        delete d.slots[b.key];
      } else {
        if (str(a.text)) slot.text = str(a.text);
        if (typeof a.done === 'boolean') slot.done = a.done;
        if (a.duration_minutes) {
          const dur = Math.min(gridEnd(grid) - b.startMin, Math.max(step, Math.ceil(Number(a.duration_minutes) / step) * step));
          const clash = blocks.find((x) => x.key !== b.key && x.startMin < b.startMin + dur && x.endMin > b.startMin);
          if (clash) throw new Error(`늘리면 ${clock(clash.startMin)} "${clash.text}"와 겹쳐요`);
          if (dur > step) slot.dur = dur; else delete slot.dur;
        }
      }
      await putDay(uid, date, d);
      return { date, block: `${clock(b.startMin)}–${clock(b.endMin)} ${b.text}`, result: a.remove ? '삭제했어요' : '수정했어요', now: a.remove ? undefined : slot };
    },
  },
  {
    name: 'add_week_task',
    title: '주간 태스크 추가',
    description: '주간 플래너에 이번 주(또는 week_of가 속한 주)의 큰 태스크를 추가해요. day를 주면 그 요일에 배정되고, 그 날 우선순위 목록에도 자동으로 들어가요.',
    inputSchema: {
      type: 'object', required: ['text'],
      properties: {
        text: { type: 'string' },
        day: { type: 'string', description: 'YYYY-MM-DD 또는 요일(월~일/mon~sun). 생략하면 미배정' },
        week_of: { type: 'string', description: '그 주에 속한 아무 날짜 (기본: 이번 주 또는 day가 속한 주)' },
      },
    },
    run: async (uid, a) => {
      const text = needText(a.text);
      const base = a.week_of ? parseDate(a.week_of) : undefined;
      const day = str(a.day) ? parseDate(a.day, base) : null;
      const ws = weekOf(day ?? base ?? todayStr());
      const week = await getWeek(uid, ws);
      const dup = week.tasks.find((t: Json) => str(t.text) === text);
      if (dup) return { week_start: ws, result: '이미 있는 태스크예요', task: dup };
      const used = new Set(week.tasks.map((t: Json) => t.c));
      let c = 0;
      while (used.has(c) && c < 8) c++;
      const task = { id: crypto.randomUUID().replace(/-/g, '').slice(0, 12), text, day, done: false, c: c % 8 };
      week.tasks.push(task);
      await putWeek(uid, ws, week);
      if (day) await reconcileDays(uid, week, [day]);
      return { week_start: ws, added: { ...task, weekday: day ? DAY_NAMES[weekdayIdx(day)] : null } };
    },
  },
  {
    name: 'update_week_task',
    title: '주간 태스크 수정',
    description: '주간 태스크의 요일 배정 변경(day, 미배정은 "none")·이름 변경·완료·삭제. match는 id 또는 이름(일부도 가능). 요일을 바꾸면 그 날 우선순위 목록도 함께 바뀌어요.',
    inputSchema: {
      type: 'object', required: ['match'],
      properties: {
        match: { type: 'string' }, week_of: { type: 'string', description: '그 주에 속한 아무 날짜 (기본: 이번 주)' },
        day: { type: 'string', description: 'YYYY-MM-DD, 요일, 또는 "none"' }, text: { type: 'string' }, done: { type: 'boolean' }, remove: { type: 'boolean' },
      },
    },
    run: async (uid, a) => {
      const ws = weekOf(parseDate(a.week_of));
      const week = await getWeek(uid, ws);
      const byId = week.tasks.findIndex((t: Json) => t.id === str(a.match));
      const i = byId >= 0 ? byId : findOne(week.tasks, (t: Json) => t.text, a.match, '주간 태스크');
      const task = week.tasks[i];
      const oldDay = task.day;
      if (a.remove) {
        week.tasks.splice(i, 1);
      } else {
        if (str(a.text)) task.text = str(a.text);
        if (typeof a.done === 'boolean') task.done = a.done;
        if (a.day !== undefined) {
          const v = str(a.day).toLowerCase();
          task.day = !v || v === 'none' || v === 'null' ? null : parseDate(a.day, ws);
          if (task.day && weekOf(task.day) !== ws) throw new Error(`${task.day}는 다른 주예요. 주간 태스크는 같은 주(${ws}~) 안에서만 배정돼요`);
        }
      }
      await putWeek(uid, ws, week);
      await reconcileDays(uid, week, [oldDay, a.remove ? null : task.day]);
      return { week_start: ws, result: a.remove ? '삭제했어요' : '수정했어요', task: a.remove ? { text: task.text } : { ...task, weekday: task.day ? DAY_NAMES[weekdayIdx(task.day)] : null } };
    },
  },
];

// ---------- MCP (JSON-RPC over Streamable HTTP) ----------
const ok = (id: Json, result: Json) => ({ jsonrpc: '2.0', id, result });
const fail = (id: Json, code: number, message: string) => ({ jsonrpc: '2.0', id, error: { code, message } });
function reply(body: Json, status = 200) {
  return new Response(body === null ? null : JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...CORS } });
}

async function handle(m: Json, uid: string) {
  if (!m || m.jsonrpc !== '2.0' || typeof m.method !== 'string') return fail(m?.id ?? null, -32600, 'Invalid Request');
  const { id, method, params } = m;
  if (id === undefined || id === null) return null; // 알림(notifications/*)은 응답 없음
  switch (method) {
    case 'initialize': {
      const v = PROTOCOLS.includes(params?.protocolVersion) ? params.protocolVersion : PROTOCOLS[0];
      return ok(id, {
        protocolVersion: v,
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: 'timebox-planner', title: '타임박스 플래너', version: '1.0.0' },
        instructions: INSTRUCTIONS,
      });
    }
    case 'ping':
      return ok(id, {});
    case 'tools/list':
      return ok(id, { tools: TOOLS.map(({ run: _run, ...t }) => t) });
    case 'tools/call': {
      const tool = TOOLS.find((t) => t.name === params?.name);
      if (!tool) return fail(id, -32602, `Unknown tool: ${params?.name}`);
      try {
        const result = await tool.run(uid, params?.arguments ?? {});
        return ok(id, { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] });
      } catch (e) {
        return ok(id, { content: [{ type: 'text', text: `오류: ${(e as Error).message}` }], isError: true });
      }
    }
    case 'resources/list':
      return ok(id, { resources: [] });
    case 'resources/templates/list':
      return ok(id, { resourceTemplates: [] });
    case 'prompts/list':
      return ok(id, { prompts: [] });
    default:
      return fail(id, -32601, `Method not found: ${method}`);
  }
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { headers: CORS });
  if (req.method === 'DELETE') return new Response(null, { status: 204, headers: CORS });
  if (req.method !== 'POST') return new Response('timebox-planner MCP: POST JSON-RPC to this URL', { status: 405, headers: { Allow: 'POST', ...CORS } });

  const token = new URL(req.url).pathname.split('/').filter(Boolean).pop() ?? '';
  let uid: string | null = null;
  try { uid = await userFromToken(token); } catch (e) { return reply(fail(null, -32603, (e as Error).message), 500); }
  // 401은 클라이언트가 OAuth를 시도하게 만들어서 403을 써요
  if (!uid) return reply(fail(null, -32001, '연결 주소의 토큰이 올바르지 않아요. 앱 설정 > AI 연결에서 주소를 다시 만들어 주세요.'), 403);

  let body: Json;
  try { body = await req.json(); } catch { return reply(fail(null, -32700, 'Parse error'), 400); }
  const batch = Array.isArray(body);
  const out: Json[] = [];
  for (const m of batch ? body : [body]) {
    const r = await handle(m, uid);
    if (r) out.push(r);
  }
  if (!out.length) return reply(null, 202);
  return reply(batch ? out : out[0]);
});
