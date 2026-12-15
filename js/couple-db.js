/* ==========================================================================
   부부 전용 기록 — 기도제목 · 감사·고백 · 묵상 메모
   --------------------------------------------------------------------------
   · 화면 코드는 미니앱 '오늘의 큐티'와 똑같이 localStorage 에 쓰고 읽습니다.
     이 파일이 그 쓰기/읽기를 가로채 Supabase 와 맞춰 줍니다.
       prayer_item_<id>   → couple_prayers
       journal_item_<id>  → couple_journals
       qt_memo_<날짜>_<사람>, qt_check_…, qt_quiz_…  → couple_qt_notes
   · 그래서 은호 님이 적은 기도제목·감사·묵상 메모를 소이 님이 자기 폰에서
     그대로 보고, 반대도 됩니다.
   · couple_* 표가 아직 없으면(스키마 실행 전) 앱은 죽지 않고 이 폰에만
     저장하며, 화면 위에 무엇을 하면 되는지 조용히 알려 줍니다.
   · 인터넷이 끊겨도 이 폰 기록으로 그대로 쓸 수 있고, 다음에 열 때 다시 맞춥니다.

   큐티 완료 · 성경 읽은 장 · 가정예배는 이 파일이 아니라 sync.js 가
   우리 구역(cell-qt)과 맞춥니다 (members · daily_checks 표).
   ========================================================================== */
(function () {
  'use strict';

  var cfg = window.COUPLE_CONFIG || {};
  var REST = String(cfg.SUPABASE_URL || '').replace(/\/+$/, '');
  REST = REST ? REST + '/rest/v1' : '';
  var KEY = String(cfg.SUPABASE_ANON_KEY || '');
  var DB_CODE = String(cfg.CELL_CODE || '1004');
  var ONLINE = Boolean(REST && KEY);
  var POLL_MS = (Number(cfg.POLL_SECONDS) || 60) * 1000;
  var PUSH_WAIT = 700;
  var TIMEOUT = 9000;

  var PRAYER = 'prayer_item_';
  var JOURNAL = 'journal_item_';
  var SEEN_P = 'cq_seen_prayers';
  var SEEN_J = 'cq_seen_journals';

  var RE_MEMO = /^qt_memo_(\d{4}-\d{2}-\d{2})_(eunho|soi)$/;
  var RE_CHECK = /^qt_check_(\d{4}-\d{2}-\d{2})_(eunho|soi)_(\d+)$/;
  var RE_QUIZ = /^qt_quiz_(\d{4}-\d{2}-\d{2})_(eunho|soi)(?:_(\d+))?$/;

  var mode = ONLINE ? 'unknown' : 'local';   // remote · missing · blocked · offline · local
  var started = false;
  var pulling = false;
  var applying = false;      // 서버 값을 이 폰에 쓰는 중 (다시 서버로 보내지 않게)
  var timers = {};
  var pendingNotes = {};     // '날짜|사람' → 지금 이 폰에서 고친 중
  var noticeShown = false;
  var missingAt = 0;         // 표가 없다고 확인한 시각 (5분에 한 번만 다시 확인)

  /* ------------------------------------------------------------------ 도구 */
  function pad(n) { return String(n).padStart(2, '0'); }
  function ymd(d) { return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); }
  function todayStr() { return ymd(new Date(Date.now() - 4 * 60 * 60 * 1000)); }
  function addDays(day, n) {
    var p = String(day).split('-').map(Number);
    var d = new Date(p[0], p[1] - 1, p[2]);
    d.setDate(d.getDate() + n);
    return ymd(d);
  }
  function lsGet(k) { try { return localStorage.getItem(k); } catch (e) { return null; } }
  function lsSet(k, v) {
    try {
      if (v === null || v === undefined) localStorage.removeItem(k);
      else localStorage.setItem(k, v);
    } catch (e) { /* 저장 공간이 없어도 화면은 계속 돈다 */ }
  }
  function lsJson(k, fallback) {
    try { var raw = lsGet(k); return raw ? JSON.parse(raw) : fallback; } catch (e) { return fallback; }
  }
  function nowIso() { return new Date().toISOString(); }

  /* ------------------------------------------------------------- 서버 통신 */
  function headers(extra) {
    var base = {
      apikey: KEY,
      'Content-Type': 'application/json',
      // 우리 구역(cell-qt)과 같은 번호 — passcode_rls.sql 을 켜 두어도 통과한다
      'x-cell-code': DB_CODE
    };
    if (extra) Object.keys(extra).forEach(function (k) { base[k] = extra[k]; });
    return base;
  }

  async function rq(path, opts) {
    var options = opts || {};
    var ctrl = (typeof AbortController !== 'undefined') ? new AbortController() : null;
    var timer = ctrl ? setTimeout(function () { try { ctrl.abort(); } catch (e) {} }, TIMEOUT) : null;
    var res;
    try {
      res = await fetch(REST + path, {
        method: options.method || 'GET',
        headers: headers(options.headers),
        body: options.body ? JSON.stringify(options.body) : undefined,
        signal: ctrl ? ctrl.signal : undefined,
        cache: 'no-store'
      });
    } catch (e) {
      if (timer) clearTimeout(timer);
      var netErr = new Error('연결이 안 됩니다');
      netErr.net = true;
      throw netErr;
    }
    if (timer) clearTimeout(timer);
    if (!res.ok) {
      var text = '';
      var info = null;
      try { text = await res.text(); info = JSON.parse(text); } catch (e) {}
      var err = new Error('HTTP ' + res.status);
      err.status = res.status;
      err.code = info && info.code;
      err.text = text;
      throw err;
    }
    if (res.status === 204) return null;
    var body = await res.text();
    if (!body) return null;
    try { return JSON.parse(body); } catch (e) { return null; }
  }

  function isMissingTable(err) {
    return Boolean(err) && (err.status === 404 || err.code === 'PGRST205' || err.code === '42P01');
  }
  function isBlocked(err) {
    return Boolean(err) && (err.status === 401 || err.status === 403 || err.code === '42501');
  }

  /* ------------------------------------------------------------ 알림 띠 */
  function showNotice(html) {
    var el = document.getElementById('cqNotice');
    if (!el) {
      el = document.createElement('div');
      el.id = 'cqNotice';
      el.className = 'cq-notice';
      el.setAttribute('role', 'status');
      document.body.appendChild(el);
    }
    el.innerHTML = '<button class="cq-notice-x" type="button" aria-label="안내 닫기">×</button><div class="cq-notice-body">' + html + '</div>';
    var x = el.querySelector('.cq-notice-x');
    if (x) x.addEventListener('click', hideNotice);
    el.classList.remove('hidden');
    noticeShown = true;
  }
  function hideNotice() {
    var el = document.getElementById('cqNotice');
    if (el) el.classList.add('hidden');
    noticeShown = false;
  }

  function missingNotice() {
    showNotice('이 폰에만 저장하고 있어요 — Supabase SQL Editor에서 <b>schema.sql</b>을 한 번 실행하면 소이 님과 함께 씁니다.');
  }
  function blockedNotice() {
    showNotice('Supabase가 기록 접근을 막았어요 — schema_and_migrate.sql의 권한(GRANT)·정책 부분을 한 번 더 실행해 주세요.');
  }

  /* ------------------------------------------------------- 줄 ↔ 화면 값 */
  function prayerItem(row) {
    return {
      id: String(row.id),
      author: row.author || '은호',
      category: row.category || '가족·아린이',
      title: row.title || '',
      note: row.note || '',
      verse: row.verse || null,
      createdAt: row.created_at || '',
      prayerDates: Array.isArray(row.prayer_dates) ? row.prayer_dates : [],
      answered: Boolean(row.answered),
      answeredAt: row.answered_at || '',
      answerNote: row.answer_note || ''
    };
  }
  function prayerRow(item) {
    return {
      id: String(item.id),
      author: item.author || '은호',
      category: item.category || '',
      title: item.title || '',
      note: item.note || '',
      verse: item.verse || null,
      created_at: item.createdAt || nowIso(),
      prayer_dates: Array.isArray(item.prayerDates) ? item.prayerDates : [],
      answered: Boolean(item.answered),
      answered_at: item.answeredAt || '',
      answer_note: item.answerNote || ''
    };
  }
  function journalItem(row) {
    return {
      id: String(row.id),
      author: row.author || '은호',
      kind: row.kind || 'thanks',
      date: row.day || '',
      text: row.body || '',
      createdAt: row.created_at || ''
    };
  }
  function journalRow(item) {
    return {
      id: String(item.id),
      author: item.author || '은호',
      kind: item.kind || 'thanks',
      day: item.date || todayStr(),
      body: item.text || '',
      created_at: item.createdAt || nowIso()
    };
  }

  /* ---------------------------------------------- 묵상 메모·적용·퀴즈 묶기 */
  // 화면이 쓰는 이름에서 그대로 다시 모아 한 줄(couple_qt_notes)을 만든다.
  function noteRow(day, who) {
    var checks = {};
    for (var i = 0; i < 20; i++) {
      var v = lsGet('qt_check_' + day + '_' + who + '_' + i);
      if (v !== null) checks[i] = v === 'true';
    }
    var quiz = {};
    var single = lsGet('qt_quiz_' + day + '_' + who);
    if (single !== null) quiz['0'] = single;
    for (var q = 0; q < 10; q++) {
      var qv = lsGet('qt_quiz_' + day + '_' + who + '_' + q);
      if (qv !== null) quiz[String(q)] = qv;
    }
    return {
      day: day,
      who: who,
      memo: lsGet('qt_memo_' + day + '_' + who) || '',
      apply_checks: checks,
      quiz_answers: quiz,
      updated_at: nowIso()
    };
  }

  function quizIsArray(day) {
    var entry = lsJson('qt_entry_' + day, null);
    return Boolean(entry && Array.isArray(entry.quiz));
  }

  function applyNoteRow(row) {
    if (!row || !row.day || (row.who !== 'eunho' && row.who !== 'soi')) return false;
    var day = String(row.day);
    var who = row.who;
    if (pendingNotes[day + '|' + who]) return false;      // 이 폰에서 지금 고치는 중
    var changed = false;

    var memo = row.memo || '';
    if ((lsGet('qt_memo_' + day + '_' + who) || '') !== memo) {
      lsSet('qt_memo_' + day + '_' + who, memo);
      changed = true;
    }

    var checks = row.apply_checks || {};
    Object.keys(checks).forEach(function (i) {
      var key = 'qt_check_' + day + '_' + who + '_' + i;
      var val = checks[i] ? 'true' : 'false';
      if (lsGet(key) !== val) { lsSet(key, val); changed = true; }
    });

    var quiz = row.quiz_answers || {};
    var multi = quizIsArray(day);
    Object.keys(quiz).forEach(function (qi) {
      var key = (multi || qi !== '0')
        ? 'qt_quiz_' + day + '_' + who + '_' + qi
        : 'qt_quiz_' + day + '_' + who;
      if (lsGet(key) !== String(quiz[qi])) { lsSet(key, String(quiz[qi])); changed = true; }
    });
    return changed;
  }

  /* ------------------------------------------------------------------ 밀어 넣기 */
  /* 표가 없다고 확인된 뒤에는 보내지 않는다 — 실패한 요청을 되풀이하지 않게 */
  function canPush() {
    if (!ONLINE) return false;
    if (mode === 'missing' || mode === 'blocked' || mode === 'local') return false;
    return true;
  }

  function pushKey(key) {
    if (!canPush()) return Promise.resolve();

    var m;
    if (key.indexOf(PRAYER) === 0) return pushPrayer(key);
    if (key.indexOf(JOURNAL) === 0) return pushJournal(key);
    if ((m = RE_MEMO.exec(key))) return pushNote(m[1], m[2]);
    if ((m = RE_CHECK.exec(key))) return pushNote(m[1], m[2]);
    if ((m = RE_QUIZ.exec(key))) return pushNote(m[1], m[2]);
    return Promise.resolve();
  }

  async function pushPrayer(key) {
    if (!canPush()) return;
    var id = key.slice(PRAYER.length);
    try {
      var raw = lsGet(key);
      if (raw === null) {
        await rq('/couple_prayers?id=eq.' + encodeURIComponent(id), { method: 'DELETE' });
        return;
      }
      var item = JSON.parse(raw);
      if (!item || !item.id) return;
      await rq('/couple_prayers?on_conflict=id', {
        method: 'POST',
        body: [prayerRow(item)],
        headers: { Prefer: 'resolution=merge-duplicates,return=minimal' }
      });
      markSeen(SEEN_P, String(item.id));
    } catch (err) {
      handlePushError(err);
    }
  }

  async function pushJournal(key) {
    if (!canPush()) return;
    var id = key.slice(JOURNAL.length);
    try {
      var raw = lsGet(key);
      if (raw === null) {
        await rq('/couple_journals?id=eq.' + encodeURIComponent(id), { method: 'DELETE' });
        return;
      }
      var item = JSON.parse(raw);
      if (!item || !item.id) return;
      await rq('/couple_journals?on_conflict=id', {
        method: 'POST',
        body: [journalRow(item)],
        headers: { Prefer: 'resolution=merge-duplicates,return=minimal' }
      });
      markSeen(SEEN_J, String(item.id));
    } catch (err) {
      handlePushError(err);
    }
  }

  async function pushNote(day, who) {
    var tag = day + '|' + who;
    if (!canPush()) { delete pendingNotes[tag]; return; }
    try {
      await rq('/couple_qt_notes?on_conflict=day,who', {
        method: 'POST',
        body: [noteRow(day, who)],
        headers: { Prefer: 'resolution=merge-duplicates,return=minimal' }
      });
    } catch (err) {
      handlePushError(err);
    } finally {
      if (timers['note:' + tag]) { clearTimeout(timers['note:' + tag]); timers['note:' + tag] = null; }
      // 방금 올린 값은 이제 서버에도 있으니, 다음 받아오기부터는 서버 값을 따른다
      delete pendingNotes[tag];
    }
  }

  function handlePushError(err) {
    if (isMissingTable(err)) { mode = 'missing'; missingNotice(); }
    else if (isBlocked(err)) { mode = 'blocked'; blockedNotice(); }
    /* 그 밖의 오류(오프라인 등)는 조용히 넘기고 다음에 다시 시도한다 */
  }

  function markSeen(storeKey, id) {
    var seen = lsJson(storeKey, []);
    if (!Array.isArray(seen)) seen = [];
    if (seen.indexOf(id) < 0) {
      seen.push(id);
      lsSet(storeKey, JSON.stringify(seen.slice(-400)));
    }
  }

  /* ---------------------------------------------------------------- 가로채기 */
  function schedule(key) {
    if (timers[key]) clearTimeout(timers[key]);
    timers[key] = setTimeout(function () { timers[key] = null; pushKey(key); }, PUSH_WAIT);
  }

  function scheduleNote(tag) {
    var key = 'note:' + tag;
    if (timers[key]) clearTimeout(timers[key]);
    timers[key] = setTimeout(function () {
      timers[key] = null;
      var cut = tag.indexOf('|');
      pushNote(tag.slice(0, cut), tag.slice(cut + 1));
    }, PUSH_WAIT);
  }

  function noteTagOf(key) {
    var m = RE_MEMO.exec(key) || RE_CHECK.exec(key) || RE_QUIZ.exec(key);
    return m ? (m[1] + '|' + m[2]) : null;
  }

  function onWrite(key, value) {
    if (applying) return;
    if (!key) return;
    var tag = noteTagOf(key);
    if (tag) {
      pendingNotes[tag] = true;
      scheduleNote(tag);
      return;
    }
    if (key.indexOf(PRAYER) === 0 || key.indexOf(JOURNAL) === 0) schedule(key);
  }

  function onRemove(key) {
    if (applying) return;
    if (!key) return;
    var tag = noteTagOf(key);
    if (tag) {
      pendingNotes[tag] = true;
      scheduleNote(tag);
      return;
    }
    if (key.indexOf(PRAYER) === 0 || key.indexOf(JOURNAL) === 0) schedule(key);
  }

  function hookStorage() {
    var proto = window.Storage && window.Storage.prototype;
    if (!proto || proto.__coupleHooked) return;
    var origSet = proto.setItem;
    var origRemove = proto.removeItem;
    proto.setItem = function (k, v) {
      origSet.call(this, k, v);
      if (this === window.localStorage) { try { onWrite(String(k), v); } catch (e) {} }
    };
    proto.removeItem = function (k) {
      origRemove.call(this, k);
      if (this === window.localStorage) { try { onRemove(String(k)); } catch (e) {} }
    };
    proto.__coupleHooked = true;
  }

  /* ------------------------------------------------------------------ 받아 오기 */
  function repaint() {
    var fn = (window.QTSync && typeof window.QTSync.onUpdate === 'function')
      ? window.QTSync.onUpdate
      : (typeof window.CoupleDB.onUpdate === 'function' ? window.CoupleDB.onUpdate : null);
    if (typeof fn !== 'function') return;
    try { fn(); } catch (e) {}
  }

  function applyPrayers(rows) {
    var seenBefore = lsJson(SEEN_P, []);
    if (!Array.isArray(seenBefore)) seenBefore = [];
    var remoteIds = [];
    var changed = false;
    (rows || []).forEach(function (row) {
      if (!row || !row.id) return;
      var item = prayerItem(row);
      remoteIds.push(item.id);
      var key = PRAYER + item.id;
      var local = lsGet(key);
      if (local === null) { lsSet(key, JSON.stringify(item)); changed = true; return; }
      try {
        if (JSON.stringify(JSON.parse(local)) !== JSON.stringify(item)) {
          lsSet(key, JSON.stringify(item));
          changed = true;
        }
      } catch (e) { lsSet(key, JSON.stringify(item)); changed = true; }
    });
    // 다른 폰에서 지운 기록은 이 폰에서도 지운다
    seenBefore.forEach(function (id) {
      if (remoteIds.indexOf(id) >= 0) return;
      var key = PRAYER + id;
      if (lsGet(key) !== null && !timers[key]) { lsSet(key, null); changed = true; }
    });
    lsSet(SEEN_P, JSON.stringify(remoteIds.slice(0, 400)));
    return changed;
  }

  function applyJournals(rows) {
    var seenBefore = lsJson(SEEN_J, []);
    if (!Array.isArray(seenBefore)) seenBefore = [];
    var remoteIds = [];
    var changed = false;
    (rows || []).forEach(function (row) {
      if (!row || !row.id) return;
      var item = journalItem(row);
      remoteIds.push(item.id);
      var key = JOURNAL + item.id;
      var local = lsGet(key);
      if (local === null) { lsSet(key, JSON.stringify(item)); changed = true; return; }
      try {
        if (JSON.stringify(JSON.parse(local)) !== JSON.stringify(item)) {
          lsSet(key, JSON.stringify(item));
          changed = true;
        }
      } catch (e) { lsSet(key, JSON.stringify(item)); changed = true; }
    });
    seenBefore.forEach(function (id) {
      if (remoteIds.indexOf(id) >= 0) return;
      var key = JOURNAL + id;
      if (lsGet(key) !== null && !timers[key]) { lsSet(key, null); changed = true; }
    });
    lsSet(SEEN_J, JSON.stringify(remoteIds.slice(0, 400)));
    return changed;
  }

  function applyNotes(rows) {
    var changed = false;
    (rows || []).forEach(function (row) {
      if (applyNoteRow(row)) changed = true;
    });
    return changed;
  }

  async function pull() {
    if (!ONLINE) { mode = 'local'; return false; }
    if (pulling) return false;
    // 표가 아직 없다고 확인된 뒤에는 5분에 한 번만 다시 물어본다
    // (Supabase SQL Editor에서 schema_and_migrate.sql을 실행하면 저절로 다시 붙는다)
    if (mode === 'missing' && missingAt && (Date.now() - missingAt) < 5 * 60 * 1000) return false;
    if (mode === 'blocked' && missingAt && (Date.now() - missingAt) < 5 * 60 * 1000) return false;
    pulling = true;
    var changed = false;
    try {
      var from = addDays(todayStr(), -400);
      // 먼저 기도제목 표 하나로 '표가 있는지'를 확인한다 —
      // 없으면 나머지 요청을 보내지 않아 조용히 이 폰에만 저장한다.
      var prayersRows;
      try {
        prayersRows = await rq('/couple_prayers?select=*&order=created_at.desc&limit=300');
      } catch (err) {
        if (isMissingTable(err)) { mode = 'missing'; missingAt = Date.now(); missingNotice(); }
        else if (isBlocked(err)) { mode = 'blocked'; missingAt = Date.now(); blockedNotice(); }
        else if (mode !== 'offline') mode = 'offline';
        return false;
      }
      var answers = await Promise.all([
        rq('/couple_qt_notes?select=*&day=gte.' + from + '&order=day.asc&limit=2000'),
        rq('/couple_journals?select=*&order=created_at.desc&limit=300')
      ]);
      mode = 'remote';
      applying = true;
      try {
        if (applyNotes(answers[0] || [])) changed = true;
        if (applyPrayers(prayersRows || [])) changed = true;
        if (applyJournals(answers[1] || [])) changed = true;
      } finally { applying = false; }
      hideNotice();
    } catch (err) {
      if (isMissingTable(err)) { mode = 'missing'; missingAt = Date.now(); missingNotice(); }
      else if (isBlocked(err)) { mode = 'blocked'; missingAt = Date.now(); blockedNotice(); }
      else if (mode === 'unknown') mode = 'offline';
    } finally {
      pulling = false;
    }
    if (changed) repaint();
    return changed;
  }

  /* ------------------------------------------------------------------ 시작 */
  function start() {
    if (started) return Promise.resolve(false);
    started = true;
    hookStorage();
    var first = pull();
    setInterval(function () {
      if (document.visibilityState === 'visible') pull();
    }, POLL_MS);
    document.addEventListener('visibilitychange', function () {
      if (document.visibilityState === 'visible') pull();
    });
    window.addEventListener('online', function () { pull(); if (mode === 'offline') mode = 'remote'; });
    return first;
  }

  window.CoupleDB = {
    start: start,
    pull: pull,
    onUpdate: null,
    status: function () { return { mode: mode, online: ONLINE, pulling: pulling }; },
    /* 이 폰에만 있는 기록을 서버로 한 번 올려 본다 (처음 연결할 때) */
    pushAllLocal: async function () {
      var keys = [];
      try {
        for (var i = 0; i < localStorage.length; i++) {
          var k = localStorage.key(i);
          if (!k) continue;
          if (k.indexOf(PRAYER) === 0 || k.indexOf(JOURNAL) === 0) keys.push(k);
        }
      } catch (e) {}
      for (var j = 0; j < keys.length; j++) await pushKey(keys[j]);
      return keys.length;
    }
  };

  // 잠금이 풀린 뒤에만 저장소 가로채기를 건다
  window.addEventListener('qt-db-hook', function () { hookStorage(); });
})();
