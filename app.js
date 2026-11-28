/* 타임박스 플래너 — Brain Dump → Top 3 → Time Box
 * 데이터는 항상 이 기기(localStorage)에 먼저 저장되고,
 * Supabase가 설정되어 있고 로그인했으면 서버와 동기화돼요.
 */
(() => {
  'use strict';

  const SUPABASE_SRC = 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.50.0/dist/umd/supabase.js';
  const TABLE = 'timebox_days';
  const SETTINGS_TABLE = 'timebox_settings';
  const WEEK_TABLE = 'timebox_weeks';
  // 기기 간에 동기화되는 설정 (Supabase 접속 정보는 기기별이라 제외)
  const SYNC_KEYS = ['start', 'end', 'step', 'gcalUrl', 'gcalKey'];
  const GCAL_FRESH_MS = 5 * 60 * 1000;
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
  // sync=true: 다른 기기와 공유되는 설정이 바뀜 → 서버에도 올림
  function saveSettings(sync = true) {
    if (sync) { settings.updatedAt = Date.now(); store.set('tb:settingsDirty', true); }
    store.set('tb:settings', settings);
    if (sync) pushSettings();
  }

  // ---------- week data (월요일 시작) ----------
  const TASK_COLORS = ['#4f7cff', '#e0563a', '#2c9a6a', '#d4950f', '#9b5de5', '#0ea5b7', '#d6458a', '#7a8b2e'];
  const DAY_SHORT = ['월', '화', '수', '목', '금', '토', '일'];
  const weekOf = (s) => { const d = parseDate(s); d.setDate(d.getDate() - ((d.getDay() + 6) % 7)); return toStr(d); };
  const weekDays = (ws) => Array.from({ length: 7 }, (_, i) => shiftDate(ws, i));
  const taskColor = (t) => TASK_COLORS[(Number(t.c) || 0) % TASK_COLORS.length];

  function normalizeWeek(w) {
    const out = { tasks: [], updatedAt: 0 };
    if (!w || typeof w !== 'object') return out;
    out.tasks = Array.isArray(w.tasks) ? w.tasks.map((t, i) => ({
      id: t.id || uid(),
      text: String(t.text || ''),
      day: /^\d{4}-\d{2}-\d{2}$/.test(t.day || '') ? t.day : null,
      done: !!t.done,
      c: Number.isInteger(t.c) ? t.c : i,
    })) : [];
    out.updatedAt = Number(w.updatedAt) || 0;
    return out;
  }
  const loadWeek = (ws) => normalizeWeek(store.get('tb:week:' + ws, null));
  const saveWeekLocal = (ws, w) => store.set('tb:week:' + ws, w);
  function markWeekDirty(ws) { const set = new Set(store.get('tb:wdirty', [])); set.add(ws); store.set('tb:wdirty', [...set]); }
  function unmarkWeekDirty(ws) { store.set('tb:wdirty', store.get('tb:wdirty', []).filter((x) => x !== ws)); }

  let cur = todayStr();
  let day = loadDay(cur);
  let curWeek = weekOf(cur);
  let week = loadWeek(curWeek);
  const isWeekView = () => document.body.dataset.tab === 'week';

  let pushTimer = 0;
  function touchWeek() {
    week.updatedAt = Date.now();
    saveWeekLocal(curWeek, week);
    markWeekDirty(curWeek);
    updateProgress();
    if (sb && user) setSync('pending');
    clearTimeout(pushTimer);
    pushTimer = setTimeout(flushDirty, 1200);
  }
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
    renderWeekToday();
    renderBrain();
    renderSlots();
    renderReview();
    refreshOptions();
    updateProgress();
    if (isWeekView()) renderWeek();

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
    $$('.viewseg button').forEach((b) => b.setAttribute('aria-pressed', String((b.dataset.view === 'week') === isWeekView())));
    if (isWeekView()) {
      const a = parseDate(curWeek);
      const b = parseDate(shiftDate(curWeek, 6));
      const thisWeek = weekOf(today);
      const rel = curWeek === thisWeek ? '이번 주' : curWeek === shiftDate(thisWeek, -7) ? '지난주' : curWeek === shiftDate(thisWeek, 7) ? '다음 주' : '';
      const label = $('#dateLabel');
      label.replaceChildren(`${a.getMonth() + 1}월 ${a.getDate()}일 – ${a.getMonth() === b.getMonth() ? '' : `${b.getMonth() + 1}월 `}${b.getDate()}일`);
      if (rel) label.append(el('span', { class: 'rel' }, rel));
      if (a.getFullYear() !== new Date().getFullYear()) label.prepend(`${a.getFullYear()}년 `);
      $('#todayBtn').disabled = curWeek === thisWeek;
      document.title = `${a.getMonth() + 1}/${a.getDate()} 주간 · 타임박스 플래너`;
      return;
    }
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
      const cb = check(t.done, (v) => {
        t.done = v; li.classList.toggle('done', v); touch();
        // 같은 이름의 주간 태스크도 함께 완료 처리
        const wt = week.tasks.find((x) => x.text.trim() && x.text.trim() === t.text.trim());
        if (wt && wt.done !== v) { wt.done = v; touchWeek(); renderWeekToday(); }
      }, `Top ${i + 1} 완료`);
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
      const filled = !!(data.text || '').trim();
      const row = el('div', { class: 'slot' + (isHour ? ' hour' : '') + (data.done ? ' done' : '') + (filled ? ' filled' : ''), dataset: { key } });
      const input = el('input', {
        type: 'text', class: 'slot-input', value: data.text || '', list: 'taskOptions',
        enterkeyhint: 'next', autocomplete: 'off', 'aria-label': `${key} 할 일`, dataset: { k: 'slot' + key },
      });
      input.addEventListener('input', () => {
        setSlot(key, { text: input.value });
        tagSlot(row, input.value);
        row.classList.toggle('filled', !!input.value.trim());
        layoutBlocks();
      });
      input.addEventListener('keydown', (e) => {
        if (e.key !== 'Enter') return;
        e.preventDefault();
        let next = row.nextElementSibling;
        while (next && next.classList.contains('blk-cont')) next = next.nextElementSibling; // 늘린 블록 안쪽 칸은 건너뛰기
        next?.querySelector('.slot-input')?.focus();
      });
      const cb = check(!!data.done, (v) => { setSlot(key, { done: v }); row.classList.toggle('done', v); layoutBlocks(); }, `${key} 완료`);
      const main = el('div', { class: 'slot-main' }, el('div', { class: 'ev-list' }), input);
      const handle = el('span', { class: 'ext-handle', title: '끌어서 시간 늘리기/줄이기', 'aria-hidden': 'true' }, el('i'), el('b', { class: 'ext-tip' }));
      handle.addEventListener('pointerdown', (e) => startExtend(e, handle));
      row.append(el('span', { class: 'slot-time' }, isHour ? key : key.slice(2)), main, cb, handle);
      tagSlot(row, data.text);
      box.append(row);
    }
    layoutBlocks();
    markNow();
    paintEvents();
  }

  // ---------- 형광펜처럼 늘리는 블록 ----------
  // 블록은 시작 칸에만 저장돼요: slots['10:00'] = { text, done, dur: 90 } (분 단위)
  const blockDur = (s) => Math.max(settings.step, Number(s?.dur) || settings.step);
  function fmtDur(m) {
    const h = Math.floor(m / 60);
    const mm = m % 60;
    return [h ? `${h}시간` : '', mm ? `${mm}분` : ''].filter(Boolean).join(' ');
  }

  // 시작 칸(head) 뒤로 이어 붙일 수 있는 칸들: 비어 있거나 같은 이름이 적힌 연속된 칸
  function extendableRows(rows, hi) {
    const head = rows[hi];
    const text = (day.slots[head.dataset.key]?.text || '').trim();
    const out = [];
    for (let j = hi + 1; j < rows.length; j++) {
      const r = rows[j];
      if (keyToMin(r.dataset.key) !== keyToMin(rows[j - 1].dataset.key) + settings.step) break;
      const own = day.slots[r.dataset.key];
      const ownText = (own?.text || '').trim();
      if (ownText && ownText !== text) break;
      out.push(r);
    }
    return out;
  }

  function layoutBlocks() {
    const rows = $$('#slots .slot');
    rows.forEach((r) => {
      r.classList.remove('blk', 'blk-head', 'blk-cont', 'blk-end', 'blk-done');
      r.style.removeProperty('--hl');
      r.querySelector('.dur')?.remove();
      if (!r.classList.contains('filled')) r.classList.remove('p1', 'p2', 'p3');
    });
    for (let i = 0; i < rows.length; i++) {
      const head = rows[i];
      const s = day.slots[head.dataset.key];
      if (!s || !(s.text || '').trim()) continue;
      const end = keyToMin(head.dataset.key) + blockDur(s);
      const covered = extendableRows(rows, i).filter((r) => keyToMin(r.dataset.key) < end);
      if (!covered.length) continue;
      const p = priorityOf(s.text);
      const all = [head, ...covered];
      all.forEach((r) => {
        r.classList.add('blk');
        r.style.setProperty('--hl', p ? `var(--p${p})` : 'var(--marker)');
        if (s.done) r.classList.add('blk-done');
      });
      covered.forEach((r) => { r.classList.add('blk-cont'); r.classList.remove('p1', 'p2', 'p3'); if (p) r.classList.add('p' + p); });
      head.classList.add('blk-head');
      all[all.length - 1].classList.add('blk-end');
      head.append(el('span', { class: 'dur' }, fmtDur(covered.length * settings.step + settings.step)));
      i += covered.length;
    }
  }

  function scrollArea() {
    const box = $('#slots');
    if (getComputedStyle(box).overflowY !== 'visible' && box.scrollHeight > box.clientHeight + 1) {
      const r = box.getBoundingClientRect();
      return { by: (v) => { box.scrollTop += v; }, top: r.top, bottom: r.bottom };
    }
    const tabbar = $('.tabbar');
    const tb = tabbar && getComputedStyle(tabbar).display !== 'none' ? tabbar.getBoundingClientRect().height : 0;
    return { by: (v) => window.scrollBy(0, v), top: $('.topbar').getBoundingClientRect().bottom, bottom: window.innerHeight - tb };
  }

  function startExtend(e, handle) {
    if (e.button > 0) return;
    const endRow = handle.closest('.slot');
    let head = endRow;
    while (head && head.classList.contains('blk-cont')) head = head.previousElementSibling;
    const s = head && day.slots[head.dataset.key];
    if (!s || !(s.text || '').trim()) return;
    e.preventDefault();
    e.stopPropagation();
    try { handle.setPointerCapture(e.pointerId); } catch { /* ignore */ }
    document.activeElement?.blur?.();

    const rows = $$('#slots .slot');
    const cand = [head, ...extendableRows(rows, rows.indexOf(head))];
    const startMin = keyToMin(head.dataset.key);
    const step = settings.step;
    const origDur = blockDur(s);
    const hadDur = 'dur' in s;
    let curDur = origDur;
    let lastY = e.clientY;
    let raf = 0;
    const tip = handle.querySelector('.ext-tip');
    handle.classList.add('dragging');
    document.body.classList.add('extending');

    const update = () => {
      // 손가락/마우스가 있는 칸까지 늘리기 (칸의 위쪽 40%를 넘으면 그 칸 포함)
      let n = 0;
      for (let k = 0; k < cand.length; k++) {
        const r = cand[k].getBoundingClientRect();
        if (lastY >= r.top + r.height * 0.4) n = k;
      }
      const dur = (n + 1) * step;
      if (dur !== curDur) { curDur = dur; s.dur = dur; layoutBlocks(); }
      const target = cand[n].getBoundingClientRect();
      const origin = endRow.getBoundingClientRect();
      handle.style.transform = `translate(-50%, ${target.bottom - origin.bottom}px)`;
      tip.textContent = `${minToKey(startMin)}–${minToKey(startMin + curDur)} · ${fmtDur(curDur)}`;
    };
    const tick = () => {
      const area = scrollArea();
      const edge = 56;
      let v = 0;
      // 가장자리에 가까울수록 빨라지되, 원하는 칸에서 멈추기 쉽게 천천히
      if (lastY > area.bottom - edge) v = Math.min(9, (lastY - (area.bottom - edge)) / 6 + 1.5);
      else if (lastY < area.top + edge) v = -Math.min(9, ((area.top + edge) - lastY) / 6 + 1.5);
      if (v) { area.by(v); update(); }
      raf = requestAnimationFrame(tick);
    };
    const finish = (commit) => {
      cancelAnimationFrame(raf);
      handle.removeEventListener('pointermove', onMove);
      handle.removeEventListener('pointerup', onUp);
      handle.removeEventListener('pointercancel', onCancel);
      handle.classList.remove('dragging');
      handle.style.transform = '';
      document.body.classList.remove('extending');
      if (!commit || curDur === origDur) {
        if (hadDur) s.dur = origDur; else delete s.dur;
        layoutBlocks();
        return;
      }
      // 같은 이름으로 따로 적어둔 칸은 블록에 합치기
      const text = s.text.trim();
      for (const r of rows) {
        const m = keyToMin(r.dataset.key);
        if (m > startMin && m < startMin + curDur && (day.slots[r.dataset.key]?.text || '').trim() === text) delete day.slots[r.dataset.key];
      }
      if (curDur === step) delete s.dur; else s.dur = curDur;
      touch();
      renderSlots();
      toast(`${minToKey(startMin)}–${minToKey(startMin + curDur)} · ${fmtDur(curDur)}`);
    };
    const onMove = (ev) => { lastY = ev.clientY; update(); };
    const onUp = () => finish(true);
    const onCancel = () => finish(false);
    handle.addEventListener('pointermove', onMove);
    handle.addEventListener('pointerup', onUp);
    handle.addEventListener('pointercancel', onCancel);
    update();
    raf = requestAnimationFrame(tick);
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
  function retagSlots() {
    $$('#slots .slot').forEach((r) => tagSlot(r, r.querySelector('.slot-input').value));
    layoutBlocks();
  }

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
    if (isWeekView()) {
      const tasks = week.tasks.filter((t) => t.text.trim());
      $('#progress').replaceChildren(
        stat('주간 태스크', tasks.filter((t) => t.done).length, tasks.length),
        stat('요일 배치', tasks.filter((t) => t.day).length, tasks.length),
      );
      return;
    }
    const top = day.top3.filter((t) => t.text.trim());
    const slots = Object.values(day.slots).filter((s) => s.text && s.text.trim());
    $('#progress').replaceChildren(
      stat('Top 3', top.filter((t) => t.done).length, top.length),
      stat('타임박스', slots.filter((s) => s.done).length, slots.length),
    );
  }

  let lastDayTab = 'time';
  function setTab(t) {
    const wasWeek = isWeekView();
    document.body.dataset.tab = t;
    if (t !== 'week') lastDayTab = t;
    $$('.tabbar button').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.tab === t)));
    try { sessionStorage.setItem('tb:tab', t); } catch { /* ignore */ }
    renderHeader();
    updateProgress();
    if (t === 'week' && !wasWeek) openWeekView();
  }

  function goto(s) {
    if (!s || s === cur) return;
    cur = s;
    day = loadDay(cur);
    const weekChanged = weekOf(cur) !== curWeek;
    if (weekChanged) { curWeek = weekOf(cur); week = loadWeek(curWeek); }
    render();
    window.scrollTo({ top: 0 });
    $('#slots').scrollTop = 0;
    if (cur === todayStr() && !isWeekView()) setTimeout(() => scrollToNow(false), 0);
    pullDay(cur);
    loadEvents();
    if (weekChanged) { pullWeek(curWeek); if (isWeekView()) openWeekView(); }
  }

  // ---------- weekly planner ----------
  function openWeekView() {
    renderWeek();
    pullDays(weekDays(curWeek)).then(() => { if (isWeekView()) renderBoard(); });
    loadWeekEvents();
  }

  async function loadWeekEvents(force = false) {
    if (!gcalReady()) return;
    const ws = curWeek;
    await Promise.all(weekDays(ws).map((d) => fetchEvents(d, force)));
    if (ws === curWeek && isWeekView()) renderBoard();
  }

  function renderWeek() {
    renderWeekTasks();
    renderBoard();
  }

  function setTaskDay(task, date) {
    task.day = date;
    touchWeek();
    renderWeekTasks();
    renderBoard();
    renderWeekToday();
  }

  function dragTask(node, task) {
    node.draggable = true;
    node.addEventListener('dragstart', (e) => {
      e.dataTransfer.setData('text/plain', task.id);
      e.dataTransfer.effectAllowed = 'move';
      document.body.classList.add('dragging');
    });
    node.addEventListener('dragend', () => document.body.classList.remove('dragging'));
  }
  function dropZone(node, date) {
    node.addEventListener('dragover', (e) => { e.preventDefault(); node.classList.add('drop-over'); });
    node.addEventListener('dragleave', () => node.classList.remove('drop-over'));
    node.addEventListener('drop', (e) => {
      e.preventDefault();
      node.classList.remove('drop-over');
      const task = week.tasks.find((t) => t.id === e.dataTransfer.getData('text/plain'));
      if (task) setTaskDay(task, date);
    });
  }

  function renderWeekTasks() {
    const ul = $('#weekTasks');
    ul.replaceChildren();
    if (!week.tasks.length) {
      ul.append(el('li', { class: 'empty' }, '이번 주에 끝낼 큰 일을 적고, 아래 요일 버튼으로 언제 할지 정해보세요.'));
      return;
    }
    const days = weekDays(curWeek);
    const today = todayStr();
    week.tasks.forEach((task) => {
      const li = el('li', { class: 'wtask' + (task.done ? ' done' : ''), style: `--tc:${taskColor(task)}` });
      const handle = el('span', { class: 'wdot', title: '끌어서 요일에 놓기', 'aria-hidden': 'true' });
      dragTask(handle, task);
      const cb = check(task.done, (v) => { task.done = v; li.classList.toggle('done', v); touchWeek(); renderBoard(); renderWeekToday(); }, '완료');
      const input = el('input', { type: 'text', class: 'bare', value: task.text, 'aria-label': '주간 태스크', dataset: { k: 'wt' + task.id } });
      input.addEventListener('input', () => { task.text = input.value; touchWeek(); renderBoard(); renderWeekToday(); });
      const del = el('button', {
        type: 'button', class: 'mini-btn del', title: '삭제', 'aria-label': '삭제',
        onclick: () => { week.tasks = week.tasks.filter((x) => x !== task); touchWeek(); renderWeek(); renderWeekToday(); },
      }, '✕');
      const pick = el('div', { class: 'day-pick', role: 'group', 'aria-label': '요일 선택' },
        ...days.map((d, i) => el('button', {
          type: 'button',
          class: 'dp' + (task.day === d ? ' on' : '') + (d === today ? ' is-today' : '') + (i >= 5 ? ' weekend' : ''),
          'aria-pressed': String(task.day === d),
          title: `${parseDate(d).getMonth() + 1}/${parseDate(d).getDate()} (${DAY_SHORT[i]})`,
          onclick: () => setTaskDay(task, task.day === d ? null : d),
        }, DAY_SHORT[i])));
      li.append(handle, cb, input, del, pick);
      ul.append(li);
    });
  }

  function dayLoad(events) {
    // 시간이 정해진 일정의 총 길이(분)
    return events.filter((e) => !e.allDay).reduce((sum, e) => sum + Math.max(0, e.endMin - e.startMin), 0);
  }

  function renderBoard() {
    const board = $('#weekBoard');
    board.replaceChildren();
    const today = todayStr();
    const days = weekDays(curWeek);
    days.forEach((d, i) => {
      const dt = parseDate(d);
      const col = el('div', { class: 'wday' + (d === today ? ' today' : '') + (d < today ? ' past' : '') + (i >= 5 ? ' weekend' : ''), dataset: { date: d } });
      dropZone(col, d);

      const head = el('button', { type: 'button', class: 'wday-head', title: '이 날 계획 열기', onclick: () => { goto(d); setTab('plan'); window.scrollTo({ top: 0 }); } },
        el('span', { class: 'wd' }, DAY_SHORT[i]),
        el('span', { class: 'wdate' }, `${dt.getMonth() + 1}/${dt.getDate()}`));
      if (d === today) head.append(el('span', { class: 'rel' }, '오늘'));
      col.append(head);

      const events = gcalReady() ? (gcalCached(d)?.events || []) : [];
      if (gcalReady()) {
        const mins = dayLoad(events);
        const pct = Math.min(100, Math.round((mins / (8 * 60)) * 100));
        col.append(el('div', { class: 'load', title: '8시간 기준 일정 비율' },
          el('span', { class: 'load-bar' }, el('i', { style: `width:${pct}%` })),
          el('span', { class: 'load-text' }, mins ? `일정 ${Math.round((mins / 60) * 10) / 10}시간` : '일정 없음')));
      }

      const tasks = week.tasks.filter((t) => t.day === d && t.text.trim());
      const taskBox = el('div', { class: 'wtasks' });
      tasks.forEach((t) => {
        const chip = el('div', { class: 'wchip' + (t.done ? ' done' : ''), style: `--tc:${taskColor(t)}`, title: '눌러서 완료 표시 · 끌어서 다른 요일로' }, t.text);
        dragTask(chip, t);
        chip.addEventListener('click', () => { t.done = !t.done; touchWeek(); renderWeekTasks(); renderBoard(); renderWeekToday(); });
        taskBox.append(chip);
      });
      col.append(taskBox);

      const top3 = loadDay(d).top3.map((t, n) => ({ ...t, n })).filter((t) => t.text.trim());
      const onlyTop3 = top3.filter((t) => !tasks.some((w) => w.text.trim() === t.text.trim()));
      if (onlyTop3.length) {
        col.append(el('ul', { class: 'wtop3' }, ...onlyTop3.map((t) => el('li', { class: `p${t.n + 1}` + (t.done ? ' done' : '') }, el('span', { class: 'badge sm' }, String(t.n + 1)), el('span', {}, t.text)))));
      }

      if (events.length) {
        const MAX = 4;
        const list = el('ul', { class: 'wevents' });
        events.slice(0, MAX).forEach((e) => list.append(el('li', { style: `--ev:${/^#[0-9a-f]{3,8}$/i.test(e.color || '') ? e.color : 'var(--accent)'}` },
          el('span', { class: 'et' }, e.allDay ? '종일' : fmtMin(e.startMin)), el('span', { class: 'en' }, e.title))));
        if (events.length > MAX) list.append(el('li', { class: 'more' }, `+${events.length - MAX}개 더`));
        col.append(list);
      }

      if (!tasks.length && !onlyTop3.length && !events.length) col.append(el('p', { class: 'wempty' }, '비어 있음'));
      board.append(col);
    });
  }

  // 하루 화면: 오늘로 배치된 주간 태스크
  function renderWeekToday() {
    const card = $('#weekTodayCard');
    const tasks = week.tasks.filter((t) => t.day === cur && t.text.trim());
    const unassigned = week.tasks.filter((t) => !t.day && t.text.trim() && !t.done).length;
    card.hidden = !tasks.length && !unassigned;
    const ul = $('#weekToday');
    ul.replaceChildren();
    tasks.forEach((t) => {
      const inTop = day.top3.some((x) => x.text.trim() === t.text.trim());
      const li = el('li', { class: 'brain-item wt-today' + (t.done ? ' done' : ''), style: `--tc:${taskColor(t)}` });
      const cb = check(t.done, (v) => { t.done = v; li.classList.toggle('done', v); touchWeek(); }, '완료');
      li.append(cb, el('span', { class: 'wt-text' }, el('span', { class: 'wdot sm' }), t.text),
        el('button', {
          type: 'button', class: 'mini-btn' + (inTop ? ' on' : ''), title: inTop ? '이미 Top 3에 있어요' : 'Top 3로 올리기', 'aria-label': 'Top 3로 올리기',
          onclick: () => {
            if (inTop) { toast('이미 Top 3에 있어요'); return; }
            const i = day.top3.findIndex((x) => !x.text.trim());
            if (i < 0) { toast('Top 3가 이미 가득 찼어요'); return; }
            day.top3[i] = { text: t.text, done: t.done };
            touch(); renderTop3(); renderWeekToday(); refreshOptions(); retagSlots();
            toast(`Top ${i + 1}에 올렸어요`);
          },
        }, '★'));
      ul.append(li);
    });
    if (!tasks.length) ul.append(el('li', { class: 'empty' }, '오늘로 배치한 주간 태스크가 없어요.'));
    $('#weekUnassigned').textContent = unassigned ? `요일을 정하지 않은 태스크 ${unassigned}개` : '';
  }

  // ---------- google calendar (Apps Script, 읽기 전용) ----------
  const gcalInflight = new Map();
  let gcalStatus = { state: 'off', msg: '' };

  const gcalReady = () => !!(settings.gcalUrl && settings.gcalKey);
  const gcalCached = (s) => store.get('tb:gcal:' + s, null);
  const keyToMin = (k) => { const [h, m] = k.split(':').map(Number); return h * 60 + m; };
  const fmtMin = (m) => minToKey(Math.min(m, 1440));

  function newSecret() {
    const bytes = new Uint8Array(24);
    crypto.getRandomValues(bytes);
    return [...bytes].map((b) => 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789'[b % 62]).join('');
  }

  // 사용자가 script.google.com 에 붙여넣을 코드 (비밀 키가 들어가 있어요)
  function gcalScript(secret) {
    return [
      '/**',
      ' * 타임박스 플래너 ↔ 구글 캘린더 (읽기 전용)',
      ' * 배포 > 새 배포 > 유형: 웹 앱 / 실행: 나 / 액세스 권한: 모든 사용자',
      ' * 아래 SECRET은 타임박스 앱이 만든 비밀 키예요. 다른 사람에게 공유하지 마세요.',
      ' */',
      `const SECRET = '${secret}';`,
      '',
      'function doPost(e) {',
      '  let req = {};',
      '  try { req = JSON.parse((e && e.postData && e.postData.contents) || "{}"); } catch (err) {}',
      '  if (!SECRET || req.key !== SECRET) return json_({ ok: false, error: "unauthorized" });',
      '  const day = String(req.day || "");',
      '  if (!/^\\d{4}-\\d{2}-\\d{2}$/.test(day)) return json_({ ok: false, error: "bad day" });',
      '',
      '  const tz = Session.getScriptTimeZone();',
      '  const p = day.split("-").map(Number);',
      '  const next = Utilities.formatDate(new Date(Date.UTC(p[0], p[1] - 1, p[2] + 1)), "UTC", "yyyy-MM-dd");',
      '  const dayStart = Utilities.parseDate(day + " 00:00:00", tz, "yyyy-MM-dd HH:mm:ss");',
      '  const dayEnd = Utilities.parseDate(next + " 00:00:00", tz, "yyyy-MM-dd HH:mm:ss");',
      '',
      '  const events = [];',
      '  CalendarApp.getAllCalendars().forEach(function (cal) {',
      '    if (cal.isHidden() || !cal.isSelected()) return;',
      '    cal.getEvents(dayStart, dayEnd).forEach(function (ev) {',
      '      try { if (ev.getMyStatus() === CalendarApp.GuestStatus.NO) return; } catch (err) {}',
      '      const allDay = ev.isAllDayEvent();',
      '      const s = ev.getStartTime().getTime(), en = ev.getEndTime().getTime();',
      '      events.push({',
      '        title: ev.getTitle() || "(제목 없음)",',
      '        allDay: allDay,',
      '        startMin: allDay ? 0 : Math.max(0, Math.round((s - dayStart.getTime()) / 60000)),',
      '        endMin: allDay ? 1440 : Math.min(1440, Math.round((en - dayStart.getTime()) / 60000)),',
      '        cal: cal.getName(),',
      '        color: cal.getColor()',
      '      });',
      '    });',
      '  });',
      '  events.sort(function (a, b) { return (b.allDay - a.allDay) || (a.startMin - b.startMin); });',
      '  return json_({ ok: true, day: day, events: events });',
      '}',
      '',
      'function doGet() {',
      '  return json_({ ok: true, hello: "timebox" });',
      '}',
      '',
      'function json_(obj) {',
      '  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);',
      '}',
      '',
    ].join('\n');
  }

  function setGcalStatus(state, msg = '') {
    gcalStatus = { state, msg };
    renderGcalInfo();
  }

  async function requestEvents(url, key, s) {
    // text/plain POST → CORS 사전 요청 없이 Apps Script로 바로 전달돼요
    const res = await fetch(url, { method: 'POST', body: JSON.stringify({ key, day: s }), redirect: 'follow' });
    let json;
    try { json = await res.json(); } catch { throw new Error('응답을 읽지 못했어요. 배포 설정(액세스: 모든 사용자)을 확인하세요'); }
    if (!json.ok) throw new Error(json.error === 'unauthorized' ? '비밀 키가 맞지 않아요. 앱에서 복사한 코드를 그대로 붙여넣었는지 확인하세요' : (json.error || '응답 오류'));
    return Array.isArray(json.events) ? json.events : [];
  }

  function fetchEvents(s, force = false) {
    if (!gcalReady()) return Promise.resolve(null);
    const cached = gcalCached(s);
    if (!force && cached && Date.now() - cached.at < GCAL_FRESH_MS) return Promise.resolve(cached);
    if (!navigator.onLine) return Promise.resolve(cached);
    if (gcalInflight.has(s)) return gcalInflight.get(s);
    const p = requestEvents(settings.gcalUrl, settings.gcalKey, s)
      .then((events) => { const entry = { at: Date.now(), events }; store.set('tb:gcal:' + s, entry); setGcalStatus('ok'); return entry; })
      .catch((e) => { console.warn(e); setGcalStatus('error', e.message); return cached; })
      .finally(() => gcalInflight.delete(s));
    gcalInflight.set(s, p);
    return p;
  }

  async function loadEvents(force = false) {
    const s = cur;
    paintEvents();
    if (!gcalReady()) return;
    await fetchEvents(s, force);
    if (s === cur) paintEvents();
  }

  function evChip(ev, withTime = true) {
    const time = ev.allDay ? '종일' : `${fmtMin(ev.startMin)}–${fmtMin(ev.endMin)}`;
    const chip = el('button', {
      type: 'button', class: 'ev', title: `${ev.title} · ${time} · ${ev.cal || ''}`,
      style: `--ev:${/^#[0-9a-f]{3,8}$/i.test(ev.color || '') ? ev.color : 'var(--accent)'}`,
    }, el('span', { class: 'ev-title' }, ev.title));
    if (withTime) chip.append(el('span', { class: 'ev-time' }, time));
    return chip;
  }

  function paintEvents() {
    const rows = $$('#slots .slot');
    rows.forEach((r) => {
      r.classList.remove('busy');
      r.style.removeProperty('--ev');
      r.querySelector('.ev-list')?.replaceChildren();
    });
    const strip = $('#calStrip');
    strip.replaceChildren();
    strip.hidden = true;
    if (!gcalReady()) return;

    const events = gcalCached(cur)?.events || [];
    const outside = [];

    for (const ev of events) {
      if (ev.allDay) { outside.push(ev); continue; }
      const s = ev.startMin;
      const e = Math.max(ev.endMin, s + 1);
      let first = true;
      for (const row of rows) {
        const rs = keyToMin(row.dataset.key);
        const re = rs + settings.step;
        if (s < re && e > rs) {
          if (!row.classList.contains('busy')) { row.classList.add('busy'); row.style.setProperty('--ev', /^#[0-9a-f]{3,8}$/i.test(ev.color || '') ? ev.color : 'var(--accent)'); }
          if (first) {
            const chip = evChip(ev);
            const input = row.querySelector('.slot-input');
            chip.addEventListener('click', () => {
              if (input.value.trim() || row.classList.contains('blk-cont')) { toast(`${ev.title} · ${chip.querySelector('.ev-time').textContent}`); return; }
              input.value = ev.title;
              input.dispatchEvent(new Event('input'));
              toast('일정을 이 칸에 적었어요');
            });
            row.querySelector('.ev-list').append(chip);
            first = false;
          }
        }
      }
      // 시간표 범위 밖(예: 새벽 일정)은 위쪽 줄에 따로 보여줘요
      if (first) outside.push(ev);
    }

    if (outside.length) {
      strip.hidden = false;
      strip.append(el('span', { class: 'cal-label' }, '📅'), ...outside.map((ev) => evChip(ev)));
    }
  }

  function renderGcalInfo() {
    const ready = gcalReady();
    const info = $('#gcalInfo');
    if (!info) return;
    $('#gcalSetup').hidden = ready;
    $('#gcalOn').hidden = !ready;
    if (!ready) info.textContent = '연결 안 됨';
    else if (gcalStatus.state === 'error') info.textContent = `연결 오류: ${gcalStatus.msg}`;
    else info.textContent = '연결됨 · 타임박스에 일정이 함께 보여요';
  }

  async function gcalConnect() {
    const url = $('#gcalUrlInput').value.trim();
    const msg = $('#gcalMsg');
    if (!/^https:\/\/script\.google\.com\/macros\/s\/[\w-]+\/exec$/.test(url)) {
      msg.textContent = '웹 앱 URL은 https://script.google.com/macros/s/…/exec 형태예요.';
      return;
    }
    msg.textContent = '연결을 확인하는 중…';
    try {
      const events = await requestEvents(url, settings.gcalKey, todayStr());
      settings.gcalUrl = url;
      saveSettings();
      store.set('tb:gcal:' + todayStr(), { at: Date.now(), events });
      msg.textContent = '';
      setGcalStatus('ok');
      toast(`연결됐어요 · 오늘 일정 ${events.length}개`);
      loadEvents(true);
    } catch (e) {
      msg.textContent = e.message === 'Failed to fetch'
        ? '연결하지 못했어요. 배포할 때 액세스 권한을 "모든 사용자"로 했는지 확인하세요.'
        : e.message;
    }
  }

  function gcalDisconnect() {
    delete settings.gcalUrl;
    saveSettings();
    store.keys().filter((k) => k.startsWith('tb:gcal:')).forEach((k) => { try { localStorage.removeItem(k); } catch { /* ignore */ } });
    setGcalStatus('off');
    paintEvents();
    toast('구글 캘린더 연결을 해제했어요');
  }

  async function copyGcalCode() {
    if (!settings.gcalKey) { settings.gcalKey = newSecret(); saveSettings(); }
    const code = gcalScript(settings.gcalKey);
    const ta = $('#gcalCode');
    ta.value = code;
    try {
      await navigator.clipboard.writeText(code);
      ta.hidden = true;
      toast('코드를 복사했어요');
    } catch {
      ta.hidden = false;
      ta.focus();
      ta.select();
      toast('아래 코드를 전체 선택해서 복사하세요');
    }
  }

  function pruneGcalCache() {
    const limit = Date.now() - 14 * 24 * 3600 * 1000;
    for (const k of store.keys()) {
      if (!k.startsWith('tb:gcal:')) continue;
      const v = store.get(k, null);
      if (!v || v.at < limit) try { localStorage.removeItem(k); } catch { /* ignore */ }
    }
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
    await pullSettings();
    await flushDirty();
    await pullDay(cur);
    await pullWeek(curWeek);
    if (isWeekView()) { await pullDays(weekDays(curWeek)); renderBoard(); }
  }

  async function pullWeek(ws) {
    if (!sb || !user || !navigator.onLine) return;
    const { data, error } = await sb.from(WEEK_TABLE).select('data').eq('week_start', ws).maybeSingle();
    if (error) { console.warn(error); return; }
    if (!data) return;
    const remote = normalizeWeek(data.data);
    if (remote.updatedAt > loadWeek(ws).updatedAt) {
      saveWeekLocal(ws, remote);
      unmarkWeekDirty(ws);
      if (ws === curWeek) {
        week = remote;
        renderWeekToday();
        updateProgress();
        if (isWeekView()) renderWeek();
      }
    }
  }

  // 주간 보드에 각 날짜의 Top 3를 보여주려고 여러 날을 한 번에 받아와요
  async function pullDays(dates) {
    if (!sb || !user || !navigator.onLine || !dates.length) return;
    const { data, error } = await sb.from(TABLE).select('day, data').in('day', dates);
    if (error) { console.warn(error); return; }
    for (const row of data || []) {
      const remote = normalize(row.data);
      if (remote.updatedAt > loadDay(row.day).updatedAt) {
        saveDayLocal(row.day, remote);
        unmarkDirty(row.day);
        if (row.day === cur) { day = remote; render(); }
      }
    }
  }

  function syncedSettings() {
    const out = { updatedAt: settings.updatedAt || 0 };
    for (const k of SYNC_KEYS) if (settings[k] != null) out[k] = settings[k];
    return out;
  }

  async function pushSettings() {
    if (!sb || !user || !navigator.onLine) return;
    const { error } = await sb.from(SETTINGS_TABLE)
      .upsert({ user_id: user.id, data: syncedSettings(), updated_at: new Date().toISOString() }, { onConflict: 'user_id' });
    if (error) { console.warn(error); setSync('error', error.message); return; }
    store.set('tb:settingsDirty', false);
  }

  async function pullSettings() {
    if (!sb || !user || !navigator.onLine) return;
    const { data, error } = await sb.from(SETTINGS_TABLE).select('data').maybeSingle();
    if (error) { console.warn(error); return; }
    const remote = data?.data;
    if (remote && (remote.updatedAt || 0) > (settings.updatedAt || 0)) {
      const local = { ...settings };
      for (const k of SYNC_KEYS) delete local[k];
      settings = { ...DEFAULTS, ...local, ...remote };
      store.set('tb:settings', settings);
      store.set('tb:settingsDirty', false);
      renderSlots();
      renderGcalInfo();
      loadEvents();
    } else if (store.get('tb:settingsDirty', false) || (!remote && settings.updatedAt)) {
      await pushSettings();
    }
  }

  async function flushDirty() {
    if (!sb || !user) return;
    if (!navigator.onLine) { setSync('offline'); return; }
    if (flushing) { flushAgain = true; return; }
    const dates = store.get('tb:dirty', []);
    const weeks = store.get('tb:wdirty', []);
    if (!dates.length && !weeks.length) { if (syncState !== 'error') setSync('ok'); return; }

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
    for (const ws of failed ? [] : weeks) {
      const snap = loadWeek(ws);
      const { error } = await sb.rpc('timebox_week_upsert', { p_week: ws, p_data: snap });
      if (error) { failed = error; break; }
      if (loadWeek(ws).updatedAt === snap.updatedAt) unmarkWeekDirty(ws);
    }
    flushing = false;

    if (failed) { console.warn(failed); setSync('error', failed.message); return; }
    if (flushAgain || store.get('tb:dirty', []).length || store.get('tb:wdirty', []).length) {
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
    const weeks = {};
    for (const k of store.keys()) {
      if (k.startsWith('tb:day:')) days[k.slice(7)] = store.get(k, null);
      if (k.startsWith('tb:week:')) weeks[k.slice(8)] = store.get(k, null);
    }
    const blob = new Blob([JSON.stringify({ app: 'timebox', version: 2, exportedAt: new Date().toISOString(), days, weeks }, null, 2)], { type: 'application/json' });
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
      const weeks = json && typeof json.weeks === 'object' ? json.weeks : {};
      for (const [ws, w] of Object.entries(weeks)) {
        if (!/^\d{4}-\d{2}-\d{2}$/.test(ws)) continue;
        const incoming = normalizeWeek(w);
        if (incoming.updatedAt >= loadWeek(ws).updatedAt) {
          incoming.updatedAt = Math.max(incoming.updatedAt, 1);
          saveWeekLocal(ws, incoming);
          markWeekDirty(ws);
        }
      }
      day = loadDay(cur);
      week = loadWeek(curWeek);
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
    $('#prevDay').addEventListener('click', () => goto(shiftDate(cur, isWeekView() ? -7 : -1)));
    $('#nextDay').addEventListener('click', () => goto(shiftDate(cur, isWeekView() ? 7 : 1)));
    $('#todayBtn').addEventListener('click', () => goto(todayStr()));

    $$('.viewseg button').forEach((b) => b.addEventListener('click', () => {
      setTab(b.dataset.view === 'week' ? 'week' : lastDayTab);
      if (!isWeekView() && cur === todayStr()) setTimeout(() => scrollToNow(false), 0);
    }));
    $('#weekForm').addEventListener('submit', (e) => {
      e.preventDefault();
      const input = $('#weekInput');
      const text = input.value.trim();
      if (!text) return;
      const used = new Set(week.tasks.map((t) => t.c));
      let c = 0;
      while (used.has(c) && c < TASK_COLORS.length) c++;
      week.tasks.push({ id: uid(), text, day: null, done: false, c: c % TASK_COLORS.length });
      input.value = '';
      touchWeek(); renderWeek(); renderWeekToday();
    });
    dropZone($('#weekTasks'), null);
    $('#openWeekBtn').addEventListener('click', () => { setTab('week'); window.scrollTo({ top: 0 }); });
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
    const openSettings = () => { fillSettings(); renderSyncInfo(); renderGcalInfo(); $('#gcalUrlInput').value = settings.gcalUrl || ''; dlg.showModal(); };
    $('#gcalCopy').addEventListener('click', copyGcalCode);
    $('#gcalConnect').addEventListener('click', gcalConnect);
    $('#gcalUrlInput').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); gcalConnect(); } });
    $('#gcalRefresh').addEventListener('click', async () => {
      await Promise.all([loadEvents(true), isWeekView() ? loadWeekEvents(true) : null]);
      if (gcalStatus.state === 'ok') toast('일정을 새로 불러왔어요');
    });
    $('#gcalOff').addEventListener('click', gcalDisconnect);
    $('#settingsBtn').addEventListener('click', openSettings);
    $('#syncBtn').addEventListener('click', openSettings);
    dlg.addEventListener('click', (e) => { if (e.target === dlg) dlg.close(); });
    ['#setStart', '#setEnd', '#setStep'].forEach((s) => $(s).addEventListener('change', onTimeSettingChange));

    $('#sbSave').addEventListener('click', () => {
      settings.supabaseUrl = $('#sbUrl').value.trim();
      settings.supabaseKey = $('#sbKey').value.trim();
      saveSettings(false);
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
      loadEvents();
      if (isWeekView()) loadWeekEvents();
    });
    window.addEventListener('pagehide', () => { flushDirty(); });

    // 다른 탭에서 바꾼 내용 반영
    window.addEventListener('storage', (e) => {
      if (document.hasFocus()) return;
      if (e.key === 'tb:day:' + cur) { day = loadDay(cur); render(); }
      if (e.key === 'tb:week:' + curWeek) { week = loadWeek(curWeek); renderWeekToday(); updateProgress(); if (isWeekView()) renderWeek(); }
    });
  }

  function init() {
    bind();
    let tab = null;
    try { tab = sessionStorage.getItem('tb:tab'); } catch { /* ignore */ }
    setTab(tab || (isEmptyDay(day) ? 'plan' : 'time'));
    pruneGcalCache();
    render();
    setTimeout(() => scrollToNow(false), 0);
    setInterval(markNow, 30 * 1000);
    loadEvents();
    initSync();
    if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
      navigator.serviceWorker.register('sw.js').catch((e) => console.warn('SW', e));
    }
  }

  init();
})();
