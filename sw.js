/* ==========================================================================
   서비스 워커 — 네트워크 우선 + 캐시 대체
   --------------------------------------------------------------------------
   매일 새로 올라오는 큐티·성경 자료와 음성이 늘 최신이어야 하고,
   코드를 고쳐 올렸을 때도 새로고침 한 번에 새 화면이 떠야 합니다.
   그래서 인터넷이 있으면 항상 서버에 물어보고, 없을 때만 캐시로 대신합니다.
   ========================================================================== */

var VERSION = 'couple-qt-v11';
var SHELL = [
  './',
  './index.html',
  './manifest.json',
  './js/config.js',
  './js/chapters.js',
  './js/lock.js',
  './js/couple-db.js',
  './js/sync.js',
  './js/content.js',
  './icons/icon-192.png',
  './icons/apple-touch-icon-180.png',
  './icons/favicon.svg'
];

var NET_TIMEOUT = 4000;

self.addEventListener('install', function (event) {
  event.waitUntil(
    caches.open(VERSION).then(function (cache) {
      return Promise.all(SHELL.map(function (url) {
        return cache.add(new Request(url, { cache: 'reload' })).catch(function () {});
      }));
    }).then(function () { return self.skipWaiting(); })
  );
});

self.addEventListener('activate', function (event) {
  event.waitUntil(
    caches.keys().then(function (keys) {
      return Promise.all(keys.filter(function (k) { return k !== VERSION; }).map(function (k) {
        return caches.delete(k);
      }));
    }).then(function () { return self.clients.claim(); })
  );
});

function withTimeout(promise, ms) {
  return new Promise(function (resolve, reject) {
    var timer = setTimeout(function () { reject(new Error('timeout')); }, ms);
    promise.then(function (v) { clearTimeout(timer); resolve(v); },
                 function (e) { clearTimeout(timer); reject(e); });
  });
}

self.addEventListener('fetch', function (event) {
  var req = event.request;
  if (req.method !== 'GET') return;
  var url = new URL(req.url);
  if (url.origin !== self.location.origin) return;   // Supabase·CDN 은 건드리지 않는다
  if (url.pathname.indexOf('/rest/v1') >= 0) return;

  event.respondWith(
    withTimeout(fetch(new Request(req, { cache: 'no-cache' })), NET_TIMEOUT)
      .then(function (res) {
        if (res && res.ok) {
          var copy = res.clone();
          caches.open(VERSION).then(function (cache) { cache.put(req, copy); }).catch(function () {});
        }
        return res;
      })
      .catch(function () {
        return caches.match(req).then(function (hit) {
          return hit || caches.match('./index.html');
        });
      })
  );
});
