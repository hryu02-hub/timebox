/* 타임박스 플래너 — Brain Dump → Top 3 → Time Box
 * 데이터는 항상 이 기기(localStorage)에 먼저 저장되고,
 * Supabase가 설정되어 있고 로그인했으면 서버와 동기화돼요.
 */
(() => {
  'use strict';

  const SUPABASE_SRC = 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.50.0/dist/umd/supabase.js';
  const TABLE = 'timebox_days';
  const CFG = window.TIMEBOX_CONFIG || {};
  const DEFAULTS = { start: 6, end: 24, step: 30 };
  const WEEKDAYS = ['일', '월', '화', '수', '목', '금', '토'];
  const TOP3_PLACEHOLDERS = ['가장 중요한 일', '두 번째로 중요한 일', '세 번째로 중요한 일'];

  // ---------- helpers ----------
  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

  const store = {
    get(key, fallback) {
      try { const raw = localStorage.getItem(key); return raw == null ? fallback : JSON.parse(raw); }
      catch { return fallback; }
    },
    set(key, value) { try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* storage full or blocked */ } },
    keys() { try { return Object.keys(localStorage); } catch { return []; } },
  };

  function el(tag, props = {}, ...children) {
    const node = document.createElement(tag);
    for (const [k, v] of Object.entries(props)) {
      if (v == null) continue;
      if (k === 'class') node.className = v;
      else if (k === 'dataset') Object.assign(node.dataset, v);
      else if (k.startsWith('on') && typeof v === 'function') node.addEventListener(k.slice(2), v);
      else if (k === 'list' || k.includes('-') || !(k in node)) node.setAttribute(k, v);
      else node[k] = v;
    }
    node.append(...children);
    return node;
  }

  const pad = (n) => String(n).padStart(2, '0');
  const toStr = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const todayStr = () => toStr(new Date());
  const parseDate = (s) => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
  const shiftDate = (s, n) => { const d = parseDate(s); d.setDate(d.getDate() + n); return toStr(d); };
  const minToKey = (m) => `${pad(Math.floor(m / 60))}:${pad(m % 60)}`;
  const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);

  let toastTimer = 0;
  function toast(msg) {
    const t = $('#toast');
    t.textContent = msg;
    t.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.remove('show'), 2200);
  }

  // ---------- data ----------
  function emptyDay() {
    return {
      top3: [0, 1, 2].map(() => ({ text: '', done: false })),
      brain: [],
      slots: {},
      review: '',
      rating: 0,
      updatedAt: 0,
    };
  }
  function normalize(d) {
    const e = emptyDay();
    if (!d || typeof d !== 'object') return e;
    const top3 = Array.isArray(d.top3) ? d.top3.slice(0, 3) : [];
    while (top3.length < 3) top3.push({ text: '', done: false });
    return {
      ...e,
      ...d,
      top3: top3.map((t) => ({ text: String(t?.text || ''), done: !!t?.done })),
      brain: Array.isArray(d.brain) ? d.brain.map((b) => ({ id: b.id || uid(), text: String(b.text || ''), done: !!b.done })) : [],
      slots: d.slots && typeof d.slots === 'object' ? d.slots : {},
      review: String(d.review || ''),
      rating: Number(d.rating) || 0,
      updatedAt: Number(d.updatedAt) || 0,
    };
  }
  const loadDay = (s) => normalize(store.get('tb:day:' + s, null));
  const saveDayLocal = (s, d) => store.set('tb:day:' + s, d);
  const isEmptyDay = (d) => !d.top3.some((t) => t.text.trim()) && !d.brain.length && !Object.keys(d.slots).length && !d.review;

  function markDirty(s) { const set = new Set(store.get('tb:dirty', [])); set.add(s); store.set('tb:dirty', [...set]); }
  function unmarkDirty(s) { store.set('tb:dirty', store.get('tb:dirty', []).filter((x) => x !== s)); }

  let settings = { ...DEFAULTS, ...store.get('tb:settings', {}) };
  const saveSettings = () => store.set('tb:settings', settings);

  let cur = todayStr();
  let day = loadDay(cur);

  let pushTimer = 0;
  function touch() {
    day.updatedAt = Date.now();
    saveDayLocal(cur, day);
    markDirty(cur);
    updateProgress();
    if (sb && user) setSync('pending');
    clearTimeout(pushTimer);
    pushTimer = setTimeout(flushDirty, 1200);
  }

  // ---------- rendering ----------
  function render() {
    const active = document.activeElement;
    const focusKey = active?.dataset?.k || null;
    let sel = null;
    try { if (focusKey && typeof active.selectionStart === 'number') sel = [active.selectionStart, active.selectionEnd]; } catch { /* not a text field */ }

    renderHeader();
    renderTop3();
    renderBrain();
    renderSlots();
    renderReview();
    refreshOptions();
    updateProgress();

    if (focusKey) {
      const n = document.querySelector(`[data-k="${CSS.escape(focusKey)}"]`);
      if (n) {
        n.focus({ preventScroll: true });
        if (sel) try { n.setSelectionRange(sel[0], sel[1]); } catch { /* ignore */ }
      }
    }
  }

  function renderHeader() {
    const today = todayStr();
    const d = parseDate(cur);
    const rel = cur === today ? '오늘' : cur === shiftDate(today, -1) ? '어제' : cur === shiftDate(today, 1) ? '내일' : '';
    const label = $('#dateLabel');
    label.replaceChildren(`${d.getMonth() + 1}월 ${d.getDate()}일 (${WEEKDAYS[d.getDay()]})`);
    if (rel) label.append(el('span', { class: 'rel' }, rel));
    if (d.getFullYear() !== new Date().getFullYear()) label.prepend(`${d.getFullYear()}년 `);
    $('#todayBtn').disabled = cur === today;
    document.title = `${d.getMonth() + 1}/${d.getDate()} · 타임박스 플래너`;
  }

  function check(checked, onChange, label) {
    const cb = el('input', { type: 'checkbox', class: 'check', checked, 'aria-label': label });
    cb.addEventListener('change', () => onChange(cb.checked));
    return cb;
  }

  function renderTop3() {
    const ol = $('#top3');
    ol.replaceChildren();
    day.top3.forEach((t, i) => {
      const li = el('li', { class: `top-item p${i + 1}${t.done ? ' done' : ''}` });
      const input = el('input', {
        type: 'text', class: 'bare', value: t.text, placeholder: TOP3_PLACEHOLDERS[i],
        'aria-label': `Top ${i + 1}`, enterkeyhint: 'next', dataset: { k: 'top' + i },
      });
      input.addEventListener('input', () => { t.text = input.value; touch(); refreshOptions(); retagSlots(); });
      input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') { e.preventDefault(); (ol.children[i + 1]?.querySelector('input[type=text]') || $('#brainInput')).focus(); }
      });
      const cb = check(t.done, (v) => { t.done = v; li.classList.toggle('done', v); touch(); }, `Top ${i + 1} 완료`);
      li.append(el('span', { class: 'badge' }, String(i + 1)), input, cb);
      ol.append(li);
    });
  }

  function renderBrain() {
    const ul = $('#brainList');
    ul.replaceChildren();
    if (!day.brain.length) {
      ul.append(el('li', { class: 'empty' }, '머릿속에 있는 걸 전부 적어보세요. 그중 중요한 걸 ★로 Top 3에 올리면 돼요.'));
      return;
    }
    day.brain.forEach((item) => {
      const li = el('li', { class: 'brain-item' + (item.done ? ' done' : '') });
      const cb = check(item.done, (v) => { item.done = v; li.classList.toggle('done', v); touch(); }, '완료');
      const input = el('input', { type: 'text', class: 'bare', value: item.text, 'aria-label': '메모', dataset: { k: 'brain' + item.id } });
      input.addEventListener('input', () => { item.text = input.value; touch(); refreshOptions(); });
      const up = el('button', { type: 'button', class: 'mini-btn', title: 'Top 3로 올리기', 'aria-label': 'Top 3로 올리기', onclick: () => promote(item) }, '★');
      const del = el('button', {
        type: 'button', class: 'mini-btn del', title: '삭제', 'aria-label': '삭제',
        onclick: () => { day.brain = day.brain.filter((x) => x !== item); touch(); renderBrain(); refreshOptions(); },
      }, '✕');
      li.append(cb, input, up, del);
      ul.append(li);
    });
  }

  function promote(item) {
    const i = day.top3.findIndex((t) => !t.text.trim());
    if (i < 0) { toast('Top 3가 이미 가득 찼어요'); return; }
    day.top3[i] = { text: item.text, done: item.done };
    day.brain = day.brain.filter((x) => x !== item);
    touch();
    renderTop3(); renderBrain(); refreshOptions(); retagSlots();
    toast(`Top ${i + 1}에 올렸어요`);
  }

  async function carryOver() {
    const prevDate = shiftDate(cur, -1);
    await pullDay(prevDate);
    const prev = loadDay(prevDate);
    const have = new Set([...day.brain.map((b) => b.text.trim()), ...day.top3.map((t) => t.text.trim())].filter(Boolean));
    const candidates = [
      ...prev.top3.filter((t) => t.text.trim() && !t.done).map((t) => t.text.trim()),
      ...prev.brain.filter((b) => b.text.trim() && !b.done).map((b) => b.text.trim()),
    ];
    let n = 0;
    for (const text of candidates) {
      if (have.has(text)) continue;
      have.add(text);
      day.brain.push({ id: uid(), text, done: false });
      n++;
    }
    if (!n) { toast('전날 못 끝낸 일이 없어요'); return; }
    touch(); renderBrain(); refreshOptions();
    toast(`${n}개를 Brain Dump에 가져왔어요`);
  }

  function slotKeys() {
    const keys = new Set();
    for (let m = settings.start * 60; m < settings.end * 60; m += settings.step) keys.add(minToKey(m));
    // 단위를 바꿔도 이미 적어둔 칸이 사라지지 않게 함께 보여줘요
    for (const [k, v] of Object.entries(day.slots)) if (v && (v.text || v.done)) keys.add(k);
    return [...keys].sort();
  }

  function renderSlots() {
    const box = $('#slots');
    box.replaceChildren();
    for (const key of slotKeys()) {
      const data = day.slots[key] || { text: '', done: false };
      const isHour = key.endsWith(':00');
      const row = el('div', { class: 'slot' + (isHour ? ' hour' : '') + (data.done ? ' done' : ''), dataset: { key } });
      const input = el('input', {
        type: 'text', class: 'slot-input', value: data.text || '', list: 'taskOptions',
        enterkeyhint: 'next', autocomplete: 'off', 'aria-label': `${key} 할 일`, dataset: { k: 'slot' + key },
      });
      input.addEventListener('input', () => { setSlot(key, { text: input.value }); tagSlot(row, input.value); });
      input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') { e.preventDefault(); row.nextElementSibling?.querySelector('.slot-input')?.focus(); }
      });
      const cb = check(!!data.done, (v) => { setSlot(key, { done: v }); row.classList.toggle('done', v); }, `${key} 완료`);
      row.append(el('span', { class: 'slot-time' }, isHour ? key : key.slice(2)), input, cb);
      tagSlot(row, data.text);
      box.append(row);
    }
    markNow();
  }

  function setSlot(key, patch) {
    const next = { text: '', done: false, ...(day.slots[key] || {}), ...patch };
    if (!next.text && !next.done) delete day.slots[key];
    else day.slots[key] = next;
    touch();
  }

  function priorityOf(text) {
    const t = (text || '').trim();
    if (!t) return 0;
    return day.top3.findIndex((x) => x.text.trim() === t) + 1;
  }
  function tagSlot(row, text) {
    row.classList.remove('p1', 'p2', 'p3');
    const p = priorityOf(text);
    if (p) row.classList.add('p' + p);
  }
  function retagSlots() { $$('#slots .slot').forEach((r) => tagSlot(r, r.querySelector('.slot-input').value)); }

  function markNow() {
    $$('#slots .slot.now').forEach((r) => r.classList.remove('now'));
    if (cur !== todayStr()) return null;
    const d = new Date();
    const m = d.getHours() * 60 + d.getMinutes();
    if (m < settings.start * 60 || m >= settings.end * 60) return null;
    const start = settings.start * 60;
    const key = minToKey(start + Math.floor((m - start) / settings.step) * settings.step);
    const row = document.querySelector(`#slots .slot[data-key="${key}"]`);
    row?.classList.add('now');
    return row;
  }

  function scrollToNow(smooth = true) {
    const row = markNow();
    if (!row) return false;
    const behavior = smooth ? 'smooth' : 'auto';
    const box = $('#slots');
    const r = row.getBoundingClientRect();
    if (getComputedStyle(box).overflowY !== 'visible' && box.scrollHeight > box.clientHeight + 1) {
      // PC: 시간표 영역 안에서만 스크롤
      const b = box.getBoundingClientRect();
      box.scrollTo({ top: box.scrollTop + r.top - b.top - box.clientHeight / 2 + r.height / 2, behavior });
    } else {
      window.scrollTo({ top: Math.max(0, window.scrollY + r.top - window.innerHeight / 2 + r.height / 2), behavior });
    }
    return true;
  }

  function renderReview() {
    const box = $('#rating');
    box.replaceChildren();
    for (let n = 1; n <= 5; n++) {
      const on = day.rating === n;
      box.append(el('button', {
        type: 'button', class: 'rate' + (on ? ' on' : ''), 'aria-pressed': String(on), 'aria-label': `만족도 ${n}점`,
        onclick: () => { day.rating = on ? 0 : n; touch(); renderReview(); },
      }, String(n)));
    }
    const ta = $('#reviewText');
    if (ta.value !== day.review) ta.value = day.review;
  }

  function refreshOptions() {
    const texts = new Set([...day.top3.map((t) => t.text.trim()), ...day.brain.map((b) => b.text.trim())].filter(Boolean));
    $('#taskOptions').replaceChildren(...[...texts].map((t) => el('option', { value: t })));
  }

  function stat(label, done, total) {
    const pct = total ? Math.round((done / total) * 100) : 0;
    return el('span', { class: 'stat' },
      el('b', {}, label), `${done}/${total}`,
      el('span', { class: 'stat-bar' }, el('i', { style: `width:${pct}%` })));
  }
  function updateProgress() {
    const top = day.top3.filter((t) => t.text.trim());
    const slots = Object.values(day.slots).filter((s) => s.text && s.text.trim());
    $('#progress').replaceChildren(
      stat('Top 3', top.filter((t) => t.done).length, top.length),
      stat('타임박스', slots.filter((s) => s.done).length, slots.length),
    );
  }

  function setTab(t) {
    document.body.dataset.tab = t;
    $$('.tabbar button').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.tab === t)));
    try { sessionStorage.setItem('tb:tab', t); } catch { /* ignore */ }
  }

  function goto(s) {
    if (!s || s === cur) return;
    cur = s;
    day = loadDay(cur);
    render();
    window.scrollTo({ top: 0 });
    $('#slots').scrollTop = 0;
    if (cur === todayStr()) setTimeout(() => scrollToNow(false), 0);
    pullDay(cur);
  }

  // ---------- sync (Supabase) ----------
  let sb = null;
  let user = null;
  let flushing = false;
  let flushAgain = false;

  const SYNC_LABELS = {
    off: '동기화 꺼짐 · 이 기기에만 저장돼요',
    login: '로그인하면 PC와 폰이 동기화돼요',
    ok: '동기화됨',
    syncing: '동기화 중…',
    pending: '저장 대기 중…',
    offline: '오프라인 · 연결되면 자동으로 동기화돼요',
    error: '동기화 오류',
  };
  let syncState = 'off';
  let syncMsg = '';

  function sbConfig() {
    return {
      url: (CFG.supabaseUrl || settings.supabaseUrl || '').trim(),
      key: (CFG.supabaseKey || settings.supabaseKey || '').trim(),
      fromFile: !!(CFG.supabaseUrl && CFG.supabaseKey),
    };
  }

  function setSync(state, msg = '') {
    syncState = state;
    syncMsg = msg;
    const dot = $('#syncDot');
    dot.dataset.state = state;
    const text = SYNC_LABELS[state] + (msg ? ` (${msg})` : '');
    $('#syncBtn').title = text;
    $('#syncBtn').setAttribute('aria-label', text);
    renderSyncInfo();
  }

  function renderSyncInfo() {
    const cfg = sbConfig();
    $('#syncInfo').textContent = SYNC_LABELS[syncState] + (syncMsg ? ` (${syncMsg})` : '');
    $('#sbConfig').hidden = cfg.fromFile || (!!sb && !!user);
    $('#authOut').hidden = !sb || !!user;
    $('#authIn').hidden = !sb || !user;
    $('#authWho').textContent = user?.email || '';
    if (!cfg.fromFile) { $('#sbUrl').value = settings.supabaseUrl || ''; $('#sbKey').value = settings.supabaseKey || ''; }
  }

  function loadScript(src) {
    return new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = src;
      s.onload = resolve;
      s.onerror = () => reject(new Error('동기화 라이브러리를 불러오지 못했어요'));
      document.head.append(s);
    });
  }

  async function initSync() {
    const { url, key } = sbConfig();
    if (!url || !key) { setSync('off'); return; }
    try {
      if (!window.supabase) await loadScript(SUPABASE_SRC);
      sb = window.supabase.createClient(url, key, { auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true } });
      sb.auth.onAuthStateChange((_event, session) => {
        const prevId = user?.id;
        user = session?.user || null;
        if (!user) setSync('login');
        else if (user.id !== prevId) setTimeout(syncNow, 0); // 콜백 안에서 바로 await하지 않기 (Supabase 권장)
        renderSyncInfo();
      });
    } catch (e) {
      console.warn(e);
      setSync('error', e.message);
    }
  }

  async function syncNow() {
    if (!sb || !user) return;
    if (!navigator.onLine) { setSync('offline'); return; }
    await flushDirty();
    await pullDay(cur);
  }

  async function flushDirty() {
    if (!sb || !user) return;
    if (!navigator.onLine) { setSync('offline'); return; }
    if (flushing) { flushAgain = true; return; }
    const dates = store.get('tb:dirty', []);
    if (!dates.length) { if (syncState !== 'error') setSync('ok'); return; }

    flushing = true;
    setSync('syncing');
    let failed = null;
    for (const s of dates) {
      const snap = loadDay(s);
      // 서버 함수가 updatedAt을 비교해서 더 최신일 때만 덮어써요 (다른 기기의 최신 내용 보호)
      const { error } = await sb.rpc('timebox_upsert', { p_day: s, p_data: snap });
      if (error) { failed = error; break; }
      if (loadDay(s).updatedAt === snap.updatedAt) unmarkDirty(s);
    }
    flushing = false;

    if (failed) { console.warn(failed); setSync('error', failed.message); return; }
    if (flushAgain || store.get('tb:dirty', []).length) {
      flushAgain = false;
      setSync('pending');
      clearTimeout(pushTimer);
      pushTimer = setTimeout(flushDirty, 800);
    } else {
      setSync('ok');
    }
  }

  async function pullDay(s) {
    if (!sb || !user || !navigator.onLine) return;
    const { data, error } = await sb.from(TABLE).select('data').eq('day', s).maybeSingle();
    if (error) { console.warn(error); setSync('error', error.message); return; }
    if (!data) return;
    const remote = normalize(data.data);
    const local = loadDay(s);
    if (remote.updatedAt > local.updatedAt) {
      saveDayLocal(s, remote);
      unmarkDirty(s);
      if (s === cur) { day = remote; render(); }
    }
  }

  function translateAuthError(msg = '') {
    if (/invalid login credentials/i.test(msg)) return '이메일 또는 비밀번호가 맞지 않아요.';
    if (/email not confirmed/i.test(msg)) return '아직 메일 인증 전이에요. 받은 메일의 링크를 먼저 눌러주세요.';
    if (/already registered/i.test(msg)) return '이미 가입된 이메일이에요. 로그인을 눌러주세요.';
    if (/password should be at least/i.test(msg)) return '비밀번호는 6자 이상이어야 해요.';
    if (/rate limit/i.test(msg)) return '요청이 너무 많아요. 잠시 후 다시 시도하세요.';
    return msg;
  }

  async function doAuth(kind) {
    if (!sb) return;
    const email = $('#authEmail').value.trim();
    const password = $('#authPass').value;
    const msg = $('#authMsg');
    if (!email || password.length < 6) { msg.textContent = '이메일과 6자 이상 비밀번호를 입력하세요.'; return; }
    msg.textContent = kind === 'signup' ? '가입하는 중…' : '로그인하는 중…';
    const { data, error } = kind === 'signup'
      ? await sb.auth.signUp({ email, password, options: { emailRedirectTo: location.origin + location.pathname } })
      : await sb.auth.signInWithPassword({ email, password });
    if (error) { msg.textContent = translateAuthError(error.message); return; }
    $('#authPass').value = '';
    if (kind === 'signup' && !data.session) { msg.textContent = '확인 메일을 보냈어요. 메일의 링크를 누른 뒤 여기서 로그인하세요.'; return; }
    msg.textContent = '';
    toast('로그인했어요. 동기화를 시작해요');
  }

  // ---------- backup ----------
  function exportData() {
    const days = {};
    for (const k of store.keys()) if (k.startsWith('tb:day:')) days[k.slice(7)] = store.get(k, null);
    const blob = new Blob([JSON.stringify({ app: 'timebox', version: 1, exportedAt: new Date().toISOString(), days }, null, 2)], { type: 'application/json' });
    const a = el('a', { href: URL.createObjectURL(blob), download: `timebox-backup-${todayStr()}.json` });
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
    toast(`${Object.keys(days).length}일치 기록을 내보냈어요`);
  }

  async function importData(file) {
    try {
      const json = JSON.parse(await file.text());
      const days = json && typeof json.days === 'object' ? json.days : {};
      let n = 0;
      for (const [s, d] of Object.entries(days)) {
        if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) continue;
        const incoming = normalize(d);
        if (incoming.updatedAt >= loadDay(s).updatedAt) {
          incoming.updatedAt = Math.max(incoming.updatedAt, 1);
          saveDayLocal(s, incoming);
          markDirty(s);
          n++;
        }
      }
      day = loadDay(cur);
      render();
      toast(`${n}일치 기록을 가져왔어요`);
      flushDirty();
    } catch (e) {
      console.warn(e);
      toast('백업 파일을 읽지 못했어요');
    }
  }

  // ---------- settings dialog ----------
  function fillSettings() {
    const startSel = $('#setStart');
    const endSel = $('#setEnd');
    startSel.replaceChildren(...Array.from({ length: 24 }, (_, h) => el('option', { value: String(h) }, `${pad(h)}:00`)));
    endSel.replaceChildren(...Array.from({ length: 24 }, (_, i) => el('option', { value: String(i + 1) }, `${pad(i + 1)}:00`)));
    startSel.value = String(settings.start);
    endSel.value = String(settings.end);
    $('#setStep').value = String(settings.step);
  }

  function onTimeSettingChange() {
    let start = Number($('#setStart').value);
    let end = Number($('#setEnd').value);
    if (end <= start) { end = Math.min(24, start + 1); $('#setEnd').value = String(end); }
    settings = { ...settings, start, end, step: Number($('#setStep').value) };
    saveSettings();
    renderSlots();
  }

  // ---------- init ----------
  function bind() {
    $('#prevDay').addEventListener('click', () => goto(shiftDate(cur, -1)));
    $('#nextDay').addEventListener('click', () => goto(shiftDate(cur, 1)));
    $('#todayBtn').addEventListener('click', () => goto(todayStr()));
    $('#dateLabel').addEventListener('click', () => {
      const p = $('#datePicker');
      p.value = cur;
      try { p.showPicker(); } catch { p.focus(); p.click(); }
    });
    $('#datePicker').addEventListener('change', (e) => goto(e.target.value));

    $('#brainForm').addEventListener('submit', (e) => {
      e.preventDefault();
      const input = $('#brainInput');
      const text = input.value.trim();
      if (!text) return;
      day.brain.push({ id: uid(), text, done: false });
      input.value = '';
      touch(); renderBrain(); refreshOptions();
    });
    $('#carryBtn').addEventListener('click', carryOver);

    $('#nowBtn').addEventListener('click', () => {
      if (cur !== todayStr()) goto(todayStr());
      setTab('time');
      setTimeout(() => { if (!scrollToNow()) toast('지금은 시간표 범위 밖이에요'); }, 0);
    });

    $('#reviewText').addEventListener('input', (e) => { day.review = e.target.value; touch(); });

    $$('.tabbar button').forEach((b) => b.addEventListener('click', () => {
      setTab(b.dataset.tab);
      window.scrollTo({ top: 0 });
      if (b.dataset.tab === 'time') setTimeout(() => scrollToNow(false), 0);
    }));

    const dlg = $('#settings');
    const openSettings = () => { fillSettings(); renderSyncInfo(); dlg.showModal(); };
    $('#settingsBtn').addEventListener('click', openSettings);
    $('#syncBtn').addEventListener('click', openSettings);
    dlg.addEventListener('click', (e) => { if (e.target === dlg) dlg.close(); });
    ['#setStart', '#setEnd', '#setStep'].forEach((s) => $(s).addEventListener('change', onTimeSettingChange));

    $('#sbSave').addEventListener('click', () => {
      settings.supabaseUrl = $('#sbUrl').value.trim();
      settings.supabaseKey = $('#sbKey').value.trim();
      saveSettings();
      location.reload();
    });
    $('#loginBtn').addEventListener('click', () => doAuth('login'));
    $('#signupBtn').addEventListener('click', () => doAuth('signup'));
    $('#authPass').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); doAuth('login'); } });
    $('#logoutBtn').addEventListener('click', async () => { await sb?.auth.signOut(); toast('로그아웃했어요. 기록은 이 기기에 남아 있어요'); });
    $('#syncNowBtn').addEventListener('click', async () => { await syncNow(); if (syncState === 'ok') toast('동기화했어요'); });

    $('#exportBtn').addEventListener('click', exportData);
    $('#importBtn').addEventListener('click', () => $('#importFile').click());
    $('#importFile').addEventListener('change', (e) => { const f = e.target.files?.[0]; if (f) importData(f); e.target.value = ''; });

    window.addEventListener('online', syncNow);
    window.addEventListener('offline', () => { if (sb && user) setSync('offline'); });
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState !== 'visible') { flushDirty(); return; }
      // 앱으로 돌아왔을 때 날짜가 바뀌었으면 오늘로 이동하지는 않고 '지금' 표시만 갱신
      markNow();
      syncNow();
    });
    window.addEventListener('pagehide', () => { flushDirty(); });

    // 다른 탭에서 바꾼 내용 반영
    window.addEventListener('storage', (e) => {
      if (e.key === 'tb:day:' + cur && !document.hasFocus()) { day = loadDay(cur); render(); }
    });
  }

  function init() {
    bind();
    let tab = null;
    try { tab = sessionStorage.getItem('tb:tab'); } catch { /* ignore */ }
    setTab(tab || (isEmptyDay(day) ? 'plan' : 'time'));
    render();
    setTimeout(() => scrollToNow(false), 0);
    setInterval(markNow, 30 * 1000);
    initSync();
    if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
      navigator.serviceWorker.register('sw.js').catch((e) => console.warn('SW', e));
    }
  }

  init();
})();
