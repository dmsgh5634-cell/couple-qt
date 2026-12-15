/* ==========================================================================
   당겨서 새로고침 (iOS 홈 화면 앱용)
   --------------------------------------------------------------------------
   화면 맨 위에서 아래로 당기면 상단에 작은 안내가 뜨고, 놓으면 새로고침합니다.
   ========================================================================== */
(function () {
  'use strict';

  // 갤럭시(안드로이드) 크롬·일반 사파리는 기본 당겨서 새로고침이 있어
  // 아이폰 홈 화면 앱(standalone PWA)에서만 동작시켜 중복을 막습니다.
  var isIOS = /iPhone|iPad|iPod/i.test(navigator.userAgent || '') ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  var isStandalone = window.navigator.standalone === true ||
    (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches);
  if (!isIOS || !isStandalone) return;

  var THRESHOLD = 58;
  var MAX_PULL = 86;
  var startY = 0;
  var startX = 0;
  var pulling = false;
  var ready = false;
  var busy = false;
  var pill = null;

  function ensurePill() {
    if (pill) return pill;
    pill = document.createElement('div');
    pill.setAttribute('aria-live', 'polite');
    pill.style.cssText = [
      'position:fixed',
      'left:50%',
      'top:calc(12px + env(safe-area-inset-top, 0px))',
      'transform:translate(-50%, -70px)',
      'z-index:90',
      'padding:7px 14px',
      'border-radius:999px',
      'font-size:12.5px',
      'font-weight:600',
      'letter-spacing:-0.01em',
      'background:var(--surface, #fff)',
      'color:var(--ink, #231f1a)',
      'border:1px solid var(--border, var(--line, rgba(0,0,0,0.12)))',
      'box-shadow:0 8px 22px rgba(0,0,0,0.14)',
      'opacity:0',
      'pointer-events:none',
      'transition:transform 0.16s ease, opacity 0.16s ease, color 0.16s ease'
    ].join(';');
    document.body.appendChild(pill);
    return pill;
  }

  function showPill(dist, isReady, text) {
    var el = ensurePill();
    el.textContent = text;
    el.style.transition = 'none';
    el.style.opacity = String(Math.min(1, dist / 28));
    el.style.transform = 'translate(-50%, ' + Math.round(Math.min(MAX_PULL, dist) - 42) + 'px)';
    el.style.color = isReady ? 'var(--accent, #7a5c3e)' : 'var(--ink, #231f1a)';
  }

  function hidePill() {
    if (!pill) return;
    pill.style.transition = 'transform 0.18s ease, opacity 0.18s ease';
    pill.style.opacity = '0';
    pill.style.transform = 'translate(-50%, -70px)';
  }

  function atTop() {
    return (window.scrollY || document.documentElement.scrollTop || 0) <= 0;
  }

  document.addEventListener('touchstart', function (e) {
    if (busy || !e.touches || e.touches.length !== 1) return;
    if (document.documentElement.classList.contains('is-locked')) return;
    if (!atTop()) return;
    var t = e.target;
    if (t && t.closest && t.closest('.sheet, .day-sheet, .sheet-backdrop:not(.hidden), .sheet-view, input, textarea, select')) return;
    startY = e.touches[0].clientY;
    startX = e.touches[0].clientX;
    pulling = true;
    ready = false;
  }, { passive: true });

  document.addEventListener('touchmove', function (e) {
    if (!pulling || busy || !e.touches || e.touches.length !== 1) return;
    if (!atTop()) {
      pulling = false;
      hidePill();
      return;
    }
    var dy = e.touches[0].clientY - startY;
    var dx = Math.abs(e.touches[0].clientX - startX);
    if (dy <= 6 || dx > dy) {
      if (dy < 0) {
        pulling = false;
        hidePill();
      }
      return;
    }
    var dist = Math.min(MAX_PULL, dy * 0.45);
    ready = dist >= THRESHOLD;
    showPill(dist, ready, ready ? '↻ 놓으면 새로고침' : '↓ 당겨서 새로고침');
  }, { passive: true });

  function endTouch() {
    if (!pulling) return;
    pulling = false;
    if (!ready || busy) {
      hidePill();
      return;
    }
    busy = true;
    var el = ensurePill();
    el.style.transition = 'transform 0.16s ease, opacity 0.16s ease';
    el.style.opacity = '1';
    el.style.transform = 'translate(-50%, 6px)';
    el.textContent = '새로고침 중…';
    var done = false;
    function go() {
      if (done) return;
      done = true;
      window.location.reload();
    }
    if ('serviceWorker' in navigator && navigator.serviceWorker.getRegistration) {
      navigator.serviceWorker.getRegistration().then(function (reg) {
        return reg ? reg.update().catch(function () {}) : null;
      }).then(go, go);
      setTimeout(go, 450);
    } else {
      setTimeout(go, 120);
    }
  }

  document.addEventListener('touchend', endTouch, { passive: true });
  document.addEventListener('touchcancel', endTouch, { passive: true });
})();
