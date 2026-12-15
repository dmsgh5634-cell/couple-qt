/* ==========================================================================
   오늘의 큐티 ↔ 우리 구역(cell-qt) 동기화
   --------------------------------------------------------------------------
   · 화면에는 은호·소이 두 사람만 나옵니다. 구역 명단은 화면에 넣지 않습니다.
   · 주고받는 것은 딱 세 가지 — 큐티 완료 · 성경 읽은 장(읽음 비트 + 따로 읽은 장) · 가정예배.
     그래서 부부 앱에서 체크한 큐티·성경 장수가 구역 웹앱에도 그대로 보입니다.
   · 묵상·기도제목·감사·적용 체크 같은 개인 기록은 이 파일이 건드리지도, 보내지도 않습니다.
     (그 값들은 이 폰 + couple_* 표에만 남습니다 — couple-db.js)
   · Supabase 요청에는 우리 구역과 같은 번호(x-cell-code: 1004)를 싣습니다.
     cell-qt 에서 passcode_rls.sql 을 실행해 두어도 동기화가 끊기지 않게 하려는 것입니다.
   · 성경 장수(total)는 구역 DB의 read_mask 를 지우지 않고,
     popcount(read_mask) + extra_chapters == total 이 되도록 extra_chapters 만 맞춥니다.
   · 인터넷이 끊기면 조용히 이 폰 기록만 쓰고, 다음에 열 때 다시 맞춥니다.
   ========================================================================== */
(function () {
  'use strict';

  var cfg = window.COUPLE_CONFIG || {};
  var REST = String(cfg.SUPABASE_URL || '').replace(/\/+$/, '');
  REST = REST ? REST + '/rest/v1' : '';
  var KEY = String(cfg.SUPABASE_ANON_KEY || '');
  var DB_CODE = String(cfg.CELL_CODE || '1004');
  var ONLINE = Boolean(REST && KEY);

  var PULL_DAYS = 21;       // 앱을 열 때 되돌아가며 맞춰 보는 날짜 수
  var MIGRATE_DAYS = 8;     // 처음 연결할 때 이 폰 기록을 구역 DB로 올려 보는 날짜 수
  var POLL_MS = (Number(cfg.POLL_SECONDS) || 60) * 1000;
  var PUSH_WAIT = 700;
  var TIMEOUT = 9000;

  var WHO_KEY = { eunho: 'e', soi: 's' };
  var WHO_ALL = ['eunho', 'soi'];
  var WHO_NAMES = cfg.WHO_NAMES || { eunho: '이은호', soi: '이소이' };

  var members = { eunho: null, soi: null };   // { id, name } — 구역 명단에 있을 때만
  var membersReady = false;
  var extraOk = true;                        // extra_chapters 칸이 아직 없으면 false
  var dirty = {};                            // 'who|day' → { qt, mask, total, flips }
  var timers = {};
  var running = null;
  var pullAgain = false;

  /* --------------------------------------------------------------- 작은 도구 */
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
  function popcount(m) {
    var n = 0;
    for (var i = 0; i < 5; i++) if ((m >> i) & 1) n++;
    return n;
  }

  /* ------------------------------------------------------- 이 폰의 현재 상태 */
  // 셋 다 앱(index.html)이 쓰는 칸과 같은 이름을 그대로 읽는다.
  // 이 폰에 그 칸이 아예 없으면 null(모름) — 0(직접 0으로 바꿈)과 구분한다.
  function localDone(who, day) {
    var v = lsGet('qt_done_' + day + '_' + who);
    if (v !== null) return v === 'true';
    if (who === 'eunho') {                                            // 옛 기록 호환
      var old = lsGet('qt_done_' + day);
      if (old !== null) return old === 'true';
    }
    return null;
  }
  function localTotal(who, day) {
    var raw = lsGet('qt_bible_chapters_' + day + '_' + who);
    if (raw === null) return null;
    var n = parseInt(raw, 10);
    return Number.isFinite(n) && n > 0 ? n : 0;
  }
  function localWorship(day) {
    return lsGet('qt_family_worship_' + day) === 'true';
  }
  function readList(who, day) {
    try {
      var arr = JSON.parse(lsGet('bible_read_' + day + '_' + who) || '[]');
      return Array.isArray(arr) ? arr : [];
    } catch (e) { return []; }
  }
  function planChapters(day) {
    try {
      var raw = lsGet('bible_daily_' + day);
      var data = raw ? JSON.parse(raw) : null;
      return (data && Array.isArray(data.chapters)) ? data.chapters : null;
    } catch (e) { return null; }
  }
  // 오늘 성경 5장 중 몇 장을 읽음 체크했는지 → read_mask (읽을 장이 이 폰에 없으면 null)
  function maskLocal(who, day) {
    var chapters = planChapters(day);
    if (!chapters || !chapters.length) return null;
    var list = readList(who, day);
    var mask = 0;
    for (var i = 0; i < Math.min(5, chapters.length); i++) {
      var ch = chapters[i];
      if (ch && list.indexOf(ch.book + '_' + ch.chapter) >= 0) mask |= (1 << i);
    }
    return mask;
  }
  function localState(who, day) {
    return { qt: localDone(who, day), total: localTotal(who, day), mask: maskLocal(who, day) };
  }

  /* ------------------------------------------------------- 마지막으로 맞춘 값 */
  // qt_sync_<날짜> = { e:{qt,mask,total}, s:{qt,mask,total}, w:0|1 }
  function readBase(day) {
    try {
      var raw = lsGet('qt_sync_' + day);
      var obj = raw ? JSON.parse(raw) : null;
      return (obj && typeof obj === 'object') ? obj : {};
    } catch (e) { return {}; }
  }
  function writeBase(day, base) { lsSet('qt_sync_' + day, JSON.stringify(base)); }
  function baseFor(day, who) {
    var m = readBase(day)[WHO_KEY[who]];
    return (m && typeof m === 'object') ? m : null;
  }
  function setBaseMember(day, who, v) {
    var b = readBase(day);
    b[WHO_KEY[who]] = {
      qt: !!v.qt,
      mask: (v.mask === null || v.mask === undefined) ? null : (v.mask | 0),
      total: v.total | 0
    };
    writeBase(day, b);
  }
  function setBaseWorship(day, value) {
    var b = readBase(day);
    b.w = value ? 1 : 0;
    writeBase(day, b);
  }
  function baseFromRow(row) {
    var mask = Number(row.read_mask) || 0;
    var extra = Number(row.extra_chapters) || 0;
    return { qt: !!row.qt_done, mask: mask, total: popcount(mask) + extra };
  }
  function dbState(row) {
    return row ? baseFromRow(row) : { qt: false, mask: 0, total: 0 };
  }

  /* --------------------------------------------------- 서버 값 → 이 폰 화면 값 */
  function applyLocalWorship(day, value) {
    var key = 'qt_family_worship_' + day;
    if (localWorship(day) === !!value) return false;
    lsSet(key, value ? 'true' : null);
    return true;
  }

  function applyLocal(who, day, v) {
    var changed = false;

    var doneKey = 'qt_done_' + day + '_' + who;
    var doneVal = v.qt ? 'true' : 'false';
    if (lsGet(doneKey) !== doneVal) { lsSet(doneKey, doneVal); changed = true; }

    var totalKey = 'qt_bible_chapters_' + day + '_' + who;
    var curTotal = lsGet(totalKey);
    if ((v.total | 0) > 0) {
      if (curTotal !== String(v.total | 0)) { lsSet(totalKey, String(v.total | 0)); changed = true; }
    } else if (curTotal !== null && !(parseInt(curTotal, 10) > 0)) {
      // 이미 0(또는 없음)이면 건드리지 않는다
    } else if (curTotal !== null) {
      lsSet(totalKey, null);
      changed = true;
    }

    if (v.mask !== null && v.mask !== undefined) {
      var chapters = planChapters(day);
      if (chapters) {
        var ids = [];
        for (var i = 0; i < Math.min(5, chapters.length); i++) {
          if ((v.mask >> i) & 1) {
            var ch = chapters[i];
            if (ch) ids.push(ch.book + '_' + ch.chapter);
          }
        }
        var now = readList(who, day);
        // 서버의 읽음 비트는 "이 장을 읽었다"만 알려 준다 — 이 폰이 이미 가진 읽음 기록은
        // 지우지 않고, 빠진 장만 더한다 (이 폰에서 끈 장은 flush가 따로 올린다).
        var add = ids.filter(function (id) { return now.indexOf(id) < 0; });
        if (add.length) {
          lsSet('bible_read_' + day + '_' + who, JSON.stringify(now.concat(add)));
          changed = true;
        }
      }
    }
    return changed;
  }

  /* ------------------------------------------------------------------ 서버 통신 */
  function headers(extra) {
    var base = {
      apikey: KEY,
      Accept: 'application/json',
      'Content-Type': 'application/json',
      // 우리 구역(cell-qt)과 같은 번호 — 요청마다 싣는다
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
      throw new Error('offline');
    }
    if (timer) clearTimeout(timer);
    if (!res.ok) {
      var text = '';
      var info = null;
      try { text = await res.text(); info = JSON.parse(text); } catch (e) {}
      var err = new Error('http ' + res.status);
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

  async function membersMap() {
    if (membersReady) return members;
    var rows = await rq('/members?select=id,name&order=created_at.asc');
    rows = rows || [];
    WHO_ALL.forEach(function (who) {
      var want = WHO_NAMES[who] || '';
      var hit = rows.filter(function (r) { return String(r.name || '').trim() === want; })[0] || null;
      if (!hit && who === 'soi') {
        // '소이'처럼 조금 다르게 적힌 줄도 받아 준다
        hit = rows.filter(function (r) { return String(r.name || '').indexOf('소이') >= 0; })[0] || null;
      }
      members[who] = hit ? { id: hit.id, name: hit.name } : null;
    });
    membersReady = true;
    return members;
  }

  /* 서버의 이 기간 줄 → 페이지가 쓰는 모양 */
  function shape(row, who) {
    return {
      who: who,
      day: row.day,
      qt_done: Boolean(row.qt_done),
      read_mask: Number(row.read_mask) || 0,
      extra_chapters: Number(row.extra_chapters) || 0,
      worship_done: Boolean(row.worship_done),
      updated_at: row.updated_at
    };
  }

  async function fetchChecks(from, to) {
    await membersMap();
    var ids = WHO_ALL.map(function (w) { return members[w] && members[w].id; }).filter(Boolean);
    if (!ids.length) return [];
    var cols = 'member_id,day,qt_done,read_mask,worship_done,updated_at' + (extraOk ? ',extra_chapters' : '');
    var path = '/daily_checks?select=' + cols
      + '&member_id=in.(' + ids.join(',') + ')'
      + '&day=gte.' + from + '&day=lte.' + to + '&order=day.asc';
    var rows;
    try {
      rows = await rq(path);
    } catch (err) {
      // extra_chapters 칸이 아직 없는 프로젝트면 그 칸만 빼고 다시
      if (extraOk && (String(err.code) === '42703' || (err.text && err.text.indexOf('extra_chapters') >= 0))) {
        extraOk = false;
        return fetchChecks(from, to);
      }
      throw err;
    }
    var byId = {};
    WHO_ALL.forEach(function (w) { if (members[w]) byId[members[w].id] = w; });
    return (rows || []).map(function (r) {
      return shape(r, byId[r.member_id]);
    }).filter(function (r) { return Boolean(r.who); });
  }

  async function pushCheck(who, day, patch) {
    var member = members[who];
    if (!member || !patch) return null;
    if (!Object.keys(patch).length) return null;
    var row = Object.assign({}, patch, {
      member_id: member.id,
      day: day,
      updated_at: new Date().toISOString()
    });
    if (!extraOk) delete row.extra_chapters;
    var cols = 'member_id,day,qt_done,read_mask,worship_done,updated_at' + (extraOk ? ',extra_chapters' : '');
    var saved = await rq('/daily_checks?on_conflict=member_id,day&select=' + cols, {
      method: 'POST',
      body: [row],
      headers: { Prefer: 'resolution=merge-duplicates,return=representation' }
    });
    return (saved && saved[0]) ? saved[0] : null;
  }

  /* --------------------------------------------- 서버와 이 폰을 맞추는 핵심 로직 */
  // patchFor(이 폰이 원하는 값, 서버가 갖고 있던 값) → 서버에 보낼 칸만 골라 낸다
  function patchFor(desired, base) {
    var patch = {};
    if (!!desired.qt !== !!base.qt) patch.qt_done = !!desired.qt;

    var mask = desired.mask;
    if (mask !== null && mask !== undefined && mask !== (base.mask | 0)) patch.read_mask = mask;

    var maskForExtra = (mask === null || mask === undefined) ? (base.mask | 0) : mask;
    var wantExtra = Math.max(0, (desired.total | 0) - popcount(maskForExtra));
    var baseExtra = Math.max(0, (base.total | 0) - popcount(base.mask | 0));
    if (wantExtra !== baseExtra) patch.extra_chapters = wantExtra;
    return patch;
  }

  function reconcileMember(day, who, row, actions) {
    if (!members[who]) return;                      // 구역 명단에 없는 사람은 이 폰에만
    var db = dbState(row);
    var l = localState(who, day);
    var base = baseFor(day, who);

    if (!base) {
      // 이 날을 처음 맞춘다 — 양쪽 기록을 합친다 (체크는 잃지 않게)
      var merged = {
        qt: (l.qt === null) ? db.qt : (l.qt || db.qt),
        total: (l.total === null) ? db.total : Math.max(l.total, db.total),
        mask: (l.mask === null) ? db.mask : (db.mask | l.mask)
      };
      if (applyLocal(who, day, merged)) actions.changed = true;
      setBaseMember(day, who, merged);
      var patch = patchFor(merged, db);
      if (Object.keys(patch).length) actions.pushes.push({ who: who, day: day, patch: patch });
      return;
    }

    // 이 폰이 실제로 값을 갖고 있는 칸만 '이 폰에서 바뀐 것'으로 본다.
    var qtMoved = (l.qt !== null) && (l.qt !== !!base.qt);
    var totalMoved = (l.total !== null) && (l.total !== (base.total | 0));
    var maskMoved = (l.mask !== null) && (l.mask !== (base.mask === null ? -1 : (base.mask | 0)));
    if (!qtMoved && !totalMoved && !maskMoved) {
      if (applyLocal(who, day, db)) actions.changed = true;
      setBaseMember(day, who, db);
      return;
    }
    // 이 폰에서 바뀐 게 있다 → 그대로 올린다
    // (읽음 비트는 여기서 보내지 않는다. 다른 기기·웹앱이 가진 비트를 지우지 않게,
    //  비트는 사용자가 그 장을 직접 켜고 끈 flush 에서만 한 칸씩 바꿔 보낸다.)
    var up = {};
    if (qtMoved) up.qt_done = l.qt;
    if (l.total !== null) {
      var maskForExtra = (l.mask !== null) ? l.mask : (base.mask | 0);
      var wantExtra = Math.max(0, l.total - popcount(maskForExtra));
      var baseExtra = Math.max(0, (base.total | 0) - popcount(base.mask | 0));
      if (wantExtra !== baseExtra) up.extra_chapters = wantExtra;
    }
    if (Object.keys(up).length) actions.pushes.push({ who: who, day: day, patch: up });
  }

  function reconcileWorship(day, dbWorship, actions) {
    if (!membersReady) return;
    if (!members.eunho && !members.soi) return;
    var l = localWorship(day);
    var base = readBase(day);
    var b = (typeof base.w === 'undefined') ? null : !!base.w;

    if (b === null) {
      var merged = l || dbWorship;
      if (applyLocalWorship(day, merged)) actions.changed = true;
      setBaseWorship(day, merged);
      if (merged !== dbWorship) actions.worship.push({ day: day, value: merged });
      return;
    }
    if (l !== b) { actions.worship.push({ day: day, value: l }); return; }
    if (dbWorship !== b) {
      if (applyLocalWorship(day, dbWorship)) actions.changed = true;
      setBaseWorship(day, dbWorship);
    }
  }

  // 이 폰에 기록이 있는 날짜 모으기 (서버에 줄이 아직 없는 날 올려 보내기 위해)
  function localDays(from, to) {
    var days = {};
    try {
      for (var i = 0; i < localStorage.length; i++) {
        var k = localStorage.key(i);
        if (!k) continue;
        var day = null;
        if (k.indexOf('qt_done_') === 0) day = k.slice(8).replace(/_(eunho|soi)$/, '');
        else if (k.indexOf('qt_bible_chapters_') === 0) day = k.slice(18).replace(/_(eunho|soi)$/, '');
        else if (k.indexOf('bible_read_') === 0) day = k.slice(11).replace(/_(eunho|soi)$/, '');
        else if (k.indexOf('qt_family_worship_') === 0) day = k.slice(18);
        if (!day || !/^\d{4}-\d{2}-\d{2}$/.test(day)) continue;
        if (day >= from && day <= to) days[day] = true;
      }
    } catch (e) { /* 무시 */ }
    return Object.keys(days).sort();
  }

  function repaint() {
    var fn = (window.QTSync && typeof window.QTSync.onUpdate === 'function') ? window.QTSync.onUpdate : null;
    if (typeof fn !== 'function') return;
    try { fn(); } catch (e) { /* 화면 갱신 실패가 동기화를 막지 않게 */ }
  }

  /* ------------------------------------------------------------------ 올리기 */
  async function pushMember(who, day, patch) {
    if (!members[who] || !patch) return;
    if (!Object.keys(patch).length) return;
    try {
      var row = await pushCheck(who, day, patch);
      if (row) setBaseMember(day, who, baseFromRow(row));
    } catch (e) { /* 오프라인 — 다음 동기화 때 다시 시도한다 */ }
  }

  async function pushWorship(day, value) {
    var targets = WHO_ALL.filter(function (who) { return !!members[who]; });
    if (!targets.length) return;
    var saved = false;
    for (var i = 0; i < targets.length; i++) {
      try {
        await pushCheck(targets[i], day, { worship_done: !!value });
        saved = true;
      } catch (e) { /* 다음에 다시 */ }
    }
    if (saved) setBaseWorship(day, !!value);
  }

  async function runActions(actions) {
    for (var i = 0; i < actions.worship.length; i++) {
      await pushWorship(actions.worship[i].day, actions.worship[i].value);
    }
    for (var j = 0; j < actions.pushes.length; j++) {
      var p = actions.pushes[j];
      await pushMember(p.who, p.day, p.patch);
    }
  }

  /* ------------------------------------------------------------------ 맞추기 */
  function pullRange(from, to, allowPush) {
    if (running) { pullAgain = true; return running; }
    running = doPull(from, to, allowPush).then(function (v) {
      running = null;
      if (pullAgain) { pullAgain = false; setTimeout(startPull, 1200); }
      return v;
    }, function () {
      running = null;
      if (pullAgain) { pullAgain = false; setTimeout(startPull, 1200); }
    });
    return running;
  }

  async function doPull(from, to, allowPush) {
    if (!ONLINE) return;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
    try {
      var rows;
      try {
        rows = await fetchChecks(from, to);
      } catch (e) {
        return;                       // 서버에 못 닿아도 이 폰 기록으로 그대로 쓴다
      }
      if (!membersReady) return;

      var actions = { changed: false, pushes: [], worship: [] };
      var byDay = {};
      (rows || []).forEach(function (r) {
        if (!r || !r.day || WHO_ALL.indexOf(r.who) < 0) return;
        (byDay[r.day] = byDay[r.day] || []).push(r);
      });

      Object.keys(byDay).sort().forEach(function (day) {
        var list = byDay[day];
        var e = list.filter(function (r) { return r.who === 'eunho'; })[0] || null;
        var s = list.filter(function (r) { return r.who === 'soi'; })[0] || null;
        var dbWorship = list.some(function (r) { return !!r.worship_done; });
        reconcileMember(day, 'eunho', e, actions);
        reconcileMember(day, 'soi', s, actions);
        reconcileWorship(day, dbWorship, actions);
      });

      // 서버에 아직 줄이 없는데 이 폰에만 기록이 있는 날 (처음 연결할 때 한 번)
      if (allowPush) {
        var today = todayStr();
        var migFrom = addDays(today, -MIGRATE_DAYS);
        localDays(migFrom > from ? migFrom : from, to).forEach(function (day) {
          if (byDay[day]) return;
          if (baseFor(day, 'eunho') || baseFor(day, 'soi') || typeof readBase(day).w !== 'undefined') return;
          reconcileMember(day, 'eunho', null, actions);
          reconcileMember(day, 'soi', null, actions);
          reconcileWorship(day, false, actions);
        });
      }

      if (actions.changed) repaint();
      if (allowPush) await runActions(actions);
    } catch (e) { /* 어떤 오류에도 화면은 이 폰 기록으로 계속 돈다 */ }
  }

  function startPull() {
    if (document.visibilityState && document.visibilityState !== 'visible') return;
    var to = todayStr();
    return pullRange(addDays(to, -PULL_DAYS), to, true);
  }

  async function pullDay(day, withPush) {
    if (!day) return;
    await pullRange(day, day, withPush === true);
  }

  /* --------------------------------------------- 이 폰에서 체크를 바꿨을 때 */
  async function flush(key) {
    timers[key] = null;

    var cut = key.indexOf('|');
    var who = key.slice(0, cut);
    var day = key.slice(cut + 1);
    var flags = dirty[key] || {};
    delete dirty[key];

    if (who === 'worship') {
      if (!membersReady) await ensureMembers();
      if (running) await running;
      await pushWorship(day, localWorship(day));
      return;
    }
    if (!membersReady) await ensureMembers();
    if (running) await running;                // 다른 맞추기가 도는 중이면 끝날 때까지 기다린다
    if (!members[who]) return;                 // 명단에 없는 사람은 이 폰에만 둔다

    var base = baseFor(day, who);
    if (!base) {
      await pullDay(day, false);               // 모르는 칸을 덮어쓰지 않게 서버 값을 먼저 본다
      base = baseFor(day, who);
    }
    if (!base) base = { qt: false, mask: 0, total: 0 };

    var l = localState(who, day);
    var patch = {};
    if (flags.qt || (l.qt !== null && l.qt !== !!base.qt)) patch.qt_done = l.qt;

    // 읽음 비트: 지금 서버가 가진 비트(base.mask)에 이번에 켜고 끈 장만 더하고 뺐다
    var maskToSend = null;
    if (flags.flips || flags.maskAny) {
      if (base && typeof base.mask === 'number') {
        var mask = base.mask;
        (flags.flips || []).forEach(function (f) {
          if (f.value) mask |= (1 << f.bit);
          else mask &= ~(1 << f.bit);
        });
        maskToSend = mask & 31;
      } else if (l.mask !== null) {
        maskToSend = l.mask;
      }
    }
    if (maskToSend !== null && maskToSend !== (base.mask | 0)) patch.read_mask = maskToSend;

    if (l.total !== null) {
      var maskForExtra = (maskToSend !== null) ? maskToSend : (base.mask | 0);
      var wantExtra = Math.max(0, l.total - popcount(maskForExtra));
      var baseExtra = Math.max(0, (base.total | 0) - popcount(base.mask | 0));
      if (flags.total || flags.flips || flags.maskAny || wantExtra !== baseExtra) patch.extra_chapters = wantExtra;
    }

    if (!Object.keys(patch).length) return;
    await pushMember(who, day, patch);
  }

  function schedule(key) {
    if (timers[key]) clearTimeout(timers[key]);
    timers[key] = setTimeout(function () { flush(key); }, PUSH_WAIT);
  }

  // 앱이 체크를 바꿀 때마다 부른다: 필드 이름('qt' | 'mask' | 'total' | 'worship'), 날짜, 사람
  // mask 는 어느 장(bit 0~4)을 켰는지/껐는지(meta)까지 받는다
  function note(field, day, who, meta) {
    if (!day || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return;
    if (field === 'worship') {
      schedule('worship|' + day);
      return;
    }
    if (WHO_ALL.indexOf(who) < 0) return;
    var key = who + '|' + day;
    dirty[key] = dirty[key] || {};
    dirty[key][field] = true;
    if (field === 'mask') {
      dirty[key].total = true;                 // 읽음 체크는 장수도 같이 움직인다
      if (meta && typeof meta.bit === 'number' && meta.bit >= 0 && meta.bit < 5) {
        dirty[key].flips = dirty[key].flips || [];
        dirty[key].flips.push({ bit: meta.bit, value: !!meta.value });
      } else {
        dirty[key].maskAny = true;
      }
    }
    schedule(key);
  }

  async function ensureMembers() {
    if (membersReady) return;
    if (!ONLINE) return;
    try { await membersMap(); } catch (e) { /* 다음에 */ }
  }

  /* ------------------------------------------------------------------ 시작 */
  var started = false;
  function start() {
    if (started) return null;
    started = true;
    var first = startPull();
    setInterval(function () {
      if (document.visibilityState === 'visible') startPull();
    }, POLL_MS);
    document.addEventListener('visibilitychange', function () {
      if (document.visibilityState === 'visible') startPull();
    });
    window.addEventListener('online', function () { startPull(); });
    return first;
  }

  window.QTSync = {
    start: start,
    note: note,
    pull: startPull,
    pullDay: pullDay,
    onUpdate: null,
    status: function () { return { members: members, ready: membersReady, extra: extraOk }; }
  };
})();
