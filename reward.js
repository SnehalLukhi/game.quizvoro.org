/**
 * auto-reward.js — UTM click-based (mobile only, no onload reward)
 *
 * FLOW:
 *   Koi bhi utm_* tag + mobile -> session flag -> no interstitial
 *     -> onload + pehle 4 button/card clicks pe rewarded ad
 *   (URL sirf utm_campign=allcountry pe strip hota hai)
 *   Desktop / non-UTM                     -> silent no-op
 */

(function () {
  'use strict';

  var rewardEnabled = true;
  if (!rewardEnabled) return;

  var UTM_KEY = 'utm_campign';
  var UTM_VAL = 'allcountry';

  // User ke pehle N clicks pe reward (page ke pehle N elements nahi)
  var MAX_REWARD_CLICKS = 4;
  var SESSION_FLAG_KEY = 'utmRewardActive';
  var CLICK_COUNT_KEY = 'utmRewardClickCount';
  var ONLOAD_FLAG_KEY = 'utmRewardOnloadShown';
var ONLOAD_DELAY_MS = 1200;

  var REWARD_AD_UNIT = '/23396527670/quizvoro.org_reward';
  var AD_LOAD_TIMEOUT_MS = 5000;

  var adShowing = false;
  var rewardEventsBound = false;
  var pendingOnClosed = null;
  var activeRewardedSlot = null;
  var loadTimer = null;
  var requestId = 0;

  function dbg(msg, data, color) {
    if (window._dbg) window._dbg('[auto-reward] ' + msg, data, color);
    else console.log('[auto-reward]', msg, data !== undefined ? data : '');
  }

  // Reward sirf mobile pe — desktop/system pe nahi
  function isMobileDevice() {
    try {
      var ua = navigator.userAgent || navigator.vendor || window.opera || '';
      var mobileUa = /Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini|Mobile/i.test(ua);
      var coarsePointer = false;
      try {
        coarsePointer = window.matchMedia && window.matchMedia('(pointer: coarse)').matches;
      } catch (e) {}
      var narrowScreen = Math.min(window.screen.width || 0, window.innerWidth || 0) <= 1024;
      return mobileUa || (coarsePointer && narrowScreen);
    } catch (e) {
      return false;
    }
  }

  // -- UTM check + URL clean + session flag -----------------------
  function getSessionType() {
    try {
      var url = new URL(window.location.href);
      var params = url.searchParams;
      var utmVal = params.get(UTM_KEY);
      var hasUtm = Array.from(params.keys()).some(function (k) {
        return k.toLowerCase().indexOf('utm_') === 0;
      });

      if (hasUtm) {
        try {
          sessionStorage.setItem(SESSION_FLAG_KEY, '1');
        } catch (e) {}

        // Baaki campaigns ke UTM URL me rehne do, warna analytics unhe track nahi karega
        if (utmVal !== UTM_VAL) return 'active';

        var utmKeys = [
          'utm_campign', 'utm_source', 'utm_medium',
          'utm_campaign', 'utm_term', 'utm_content', 'utm_id'
        ];
        utmKeys.forEach(function (k) { params.delete(k); });
        var cleanUrl =
          url.pathname +
          (params.toString() ? '?' + params.toString() : '') +
          url.hash;
        history.replaceState(null, document.title, cleanUrl);
        dbg('UTM stripped from URL -> ACTIVE user', utmVal, '#88ff88');
        return 'active';
      }

      try {
        if (sessionStorage.getItem(SESSION_FLAG_KEY) === '1') {
          dbg('Session flag -> ACTIVE user', null, '#88ff88');
          return 'active';
        }
      } catch (e) {}

      dbg('No UTM -> INACTIVE user (no-op)', null, '#ffaa00');
      return 'inactive';
    } catch (e) {
      dbg('URL parse error -> inactive fallback', e.message, '#ff4444');
      return 'inactive';
    }
  }

  function getClickCount() {
    try {
      var n = parseInt(sessionStorage.getItem(CLICK_COUNT_KEY), 10);
      return isNaN(n) || n < 0 ? 0 : n;
    } catch (e) {
      return 0;
    }
  }

  function bumpClickCount() {
    var count = getClickCount() + 1;
    try {
      sessionStorage.setItem(CLICK_COUNT_KEY, String(count));
    } catch (e) {
      dbg('sessionStorage write failed for click count', e.message, '#ff4444');
    }
    return count;
  }

  // Interactive btn / card (user click target), not fixed first N DOM items
  function findInteractiveTarget(el) {
    if (!el || !el.closest) return null;
    return el.closest(
      'button, a[href], .game_section2, .play-btn, .click_btn, .click_btn_option, .earn-coin-btn, #earnCoinBtn'
    );
  }

  function resolveNavUrl(target, eventTarget) {
    var link = (target && target.closest) ? target.closest('a[href]') : null;
    if (!link && eventTarget && eventTarget.closest) {
      link = eventTarget.closest('a[href]');
    }
    if (!link) return null;
    var href = link.getAttribute('href');
    if (!href || href === '#' || href.indexOf('javascript:') === 0) return null;
    return href;
  }

  function grantCoinsFallback(amount) {
    if (typeof window.addCoins === 'function') {
      window.addCoins(amount);
      return;
    }
    try {
      var total = parseInt(localStorage.getItem('coins') || '0', 10) + amount;
      localStorage.setItem('coins', String(total));
      var coinEl = document.getElementById('coin');
      if (coinEl) coinEl.textContent = total;
    } catch (e) {}
  }

  // Ad close ho, ya load hi na ho: slot hatao aur clicks unblock karo
  function finishReward() {
    clearTimeout(loadTimer);
    requestId++;
    if (activeRewardedSlot) {
      try {
        googletag.destroySlots([activeRewardedSlot]);
      } catch (e) {}
      activeRewardedSlot = null;
    }
    adShowing = false;
    var cb = pendingOnClosed;
    pendingOnClosed = null;
    if (cb) cb();
  }

  function bindRewardEventsOnce() {
    if (rewardEventsBound) return;
    rewardEventsBound = true;

    googletag.pubads().addEventListener('rewardedSlotReady', function (event) {
      if (event.slot !== activeRewardedSlot) return;
      dbg('rewardedSlotReady', null, '#88ff88');
      clearTimeout(loadTimer);
      event.makeRewardedVisible();
    });

    googletag.pubads().addEventListener('rewardedSlotGranted', function (event) {
      if (event.slot !== activeRewardedSlot) return;
      dbg('Reward GRANTED', null, '#ffff00');
      grantCoinsFallback(100);
    });

    googletag.pubads().addEventListener('rewardedSlotClosed', function (event) {
      if (event.slot !== activeRewardedSlot) return;
      dbg('Slot closed', null, '#888888');
      finishReward();
    });

    googletag.pubads().addEventListener('slotRenderEnded', function (event) {
      if (event.slot !== activeRewardedSlot || !event.isEmpty) return;
      dbg('No reward ad filled', null, '#ff4444');
      finishReward();
    });
  }

  function launchRewardedAd(onClosed) {
    window.googletag = window.googletag || { cmd: [] };
    adShowing = true;
    pendingOnClosed = onClosed || null;
    var myRequest = ++requestId;

    // GPT block ho (ad blocker) ya ad na aaye to user atke nahi
    clearTimeout(loadTimer);
    loadTimer = setTimeout(finishReward, AD_LOAD_TIMEOUT_MS);

    googletag.cmd.push(function () {
      if (myRequest !== requestId) return;

      if (
        !googletag.enums ||
        !googletag.enums.OutOfPageFormat ||
        !googletag.enums.OutOfPageFormat.REWARDED
      ) {
        dbg('Reward format not supported', null, '#ff4444');
        finishReward();
        return;
      }

      var rewardedSlot = googletag.defineOutOfPageSlot(
        REWARD_AD_UNIT,
        googletag.enums.OutOfPageFormat.REWARDED
      );

      if (!rewardedSlot) {
        dbg('defineOutOfPageSlot returned null', null, '#ff4444');
        finishReward();
        return;
      }

      activeRewardedSlot = rewardedSlot;
      rewardedSlot.addService(googletag.pubads());
      bindRewardEventsOnce();
      googletag.enableServices();
      googletag.display(rewardedSlot);
    });
  }

  function showOnloadReward() {
  try {
    if (sessionStorage.getItem(ONLOAD_FLAG_KEY) === '1') {
      dbg('Onload reward already shown this session', null, '#888888');
      return;
    }
    sessionStorage.setItem(ONLOAD_FLAG_KEY, '1');
  } catch (e) {}

  if (adShowing) return;
  dbg('UTM + mobile first page load -> REWARD', null, '#88ff88');
  launchRewardedAd(null);
}


  function onUserInteractiveClick(e) {
    if (adShowing) {
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();
      return;
    }

    var target = findInteractiveTarget(e.target);
    if (!target) return;

    var count = getClickCount();
    if (count >= MAX_REWARD_CLICKS) {
      dbg('Click #' + (count + 1) + ' past max (' + MAX_REWARD_CLICKS + ') -> no reward', null, '#888888');
      return;
    }

    count = bumpClickCount();
    dbg('UTM user click #' + count + '/' + MAX_REWARD_CLICKS + ' -> REWARD', null, '#88ff88');

    var navUrl = resolveNavUrl(target, e.target);

    e.preventDefault();
    e.stopPropagation();
    e.stopImmediatePropagation();

    launchRewardedAd(function () {
      if (navUrl) {
        window.location.href = navUrl;
      }
    });
  }

  // -- Main: mobile + UTM only; no onload; click-based ------------
  if (!isMobileDevice()) {
    dbg('Desktop/system -> UTM reward disabled. Exiting.', null, '#ffaa00');
    // UTM URL phir bhi clean karo agar present ho, bas reward mat dikhao
    getSessionType();
    return;
  }

  var sessionType = getSessionType();

  if (sessionType === 'inactive') {
    dbg('Inactive -> no popup, no dialog, no ad. Exiting.', null, '#ffaa00');
    return;
  }

  // Interstitial scripts yeh flag check karte hain
  window.__utmRewardActive = true;

   dbg('Active (UTM + mobile) -> onload + first ' + MAX_REWARD_CLICKS + ' clicks', null, '#88ff88');
  document.addEventListener('click', onUserInteractiveClick, true);
  setTimeout(showOnloadReward, ONLOAD_DELAY_MS);

})();
