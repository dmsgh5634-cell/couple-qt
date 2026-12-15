/* ==========================================================================
   큐티·성경 자료 불러오기
   --------------------------------------------------------------------------
   미니앱 '오늘의 큐티'는 자료를 앱 저장소(localStorage)에 들고 있었지만,
   이 웹앱은 자료를 data/qt · data/bible 의 JSON 파일에서 받아 옵니다.
   (그래서 소이 님 폰처럼 처음 여는 기기에서도 같은 날짜가 그대로 보입니다.)

   받아 온 자료는 미니앱과 똑같은 이름(localStorage 'qt_entry_<날짜>',
   'bible_daily_<날짜>')으로 담아 두어, 화면 코드는 한 줄도 고치지 않았습니다.

   · 인터넷이 없거나 파일이 없으면 그 날짜는 조용히 건너뜁니다.
   · 이미 이 폰에 있는 날짜는 인터넷이 없을 때 그 값을 그대로 씁니다.
   ========================================================================== */
(function () {
  'use strict';

  var cfg = window.COUPLE_CONFIG || {};
  var BASE = String(cfg.DATA_BASE || 'data').replace(/\/+$/, '');
  var promise = null;

  function put(key, obj) {
    try { localStorage.setItem(key, JSON.stringify(obj)); } catch (err) {}
  }

  function getJson(url) {
    return fetch(url, { cache: 'no-store', headers: { Accept: 'application/json' } })
      .then(function (res) { return res.ok ? res.json() : null; })
      .catch(function () { return null; });
  }

  function loadQt() {
    return getJson(BASE + '/qt/index.json').then(function (idx) {
      var dates = (idx && Array.isArray(idx.dates)) ? idx.dates : [];
      return Promise.all(dates.map(function (day) {
        return getJson(BASE + '/qt/' + day + '.json').then(function (entry) {
          if (entry && typeof entry === 'object') {
            if (!entry.date) entry.date = day;
            put('qt_entry_' + day, entry);
          }
        });
      }));
    });
  }

  function loadBible() {
    return getJson(BASE + '/bible/index.json').then(function (idx) {
      var dates = (idx && Array.isArray(idx.dates)) ? idx.dates : [];
      return Promise.all(dates.map(function (day) {
        return getJson(BASE + '/bible/' + day + '.json').then(function (data) {
          if (data && typeof data === 'object') put('bible_daily_' + day, data);
        });
      }));
    });
  }

  window.QTContent = {
    /* 한 번만 받아 온다 (여러 번 불러도 같은 약속을 돌려준다) */
    load: function () {
      if (promise) return promise;
      promise = Promise.all([loadQt(), loadBible()]).catch(function () {});
      return promise;
    },
    reload: function () { promise = null; return window.QTContent.load(); }
  };
})();
