// ==UserScript==
// @name         bangbang-auto
// @namespace    local.bangbang.auto
// @version      0.5.0
// @description  1) 斗鱼粉丝钓鱼：直播间窗口自动抛竿/收杆（收杆失败自动重试），自动选择鱼竿/鱼饵，可选自动购买中级鱼饵（鱼翅不足自动停止），可选自动领取本房图鉴/我的图鉴奖励（陪伴印章）；2) 全民星推荐：自动寻找有金币的直播间，跳转挂机（仅工作页自动暂停视频，不影响你正在看的直播间）并按服务端时机自适应领取红包，领完自动关闭直播间。保守节奏防封：单工作页、请求间隔≥10秒、随机抖动、可单次领取。
// @author       local
// @license      MIT
// @match        https://www.douyu.com/*
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_registerMenuCommand
// @grant        GM_addStyle
// @grant        GM_notification
// @grant        GM_openInTab
// @grant        unsafeWindow
// @run-at       document-idle
// ==/UserScript==
// 【在线更新方法】把本文件上传到自己的 GitHub 仓库（如 https://github.com/你的用户名/bangbang-auto），
// 然后在 Tampermonkey 里「实用工具 → 从 URL 安装」填入
// https://raw.githubusercontent.com/你的用户名/bangbang-auto/main/bangbang-auto.user.js
// 之后每次更新版本号，在 Tampermonkey 管理面板点「检查更新」即可一键在线更新。


(function () {
  'use strict';

  /* ==========================================================================
   * 常量
   * ======================================================================== */
  const CFG = {
    SQUARE:   'https://www.douyu.com/japi/livebiznc/web/anchorstardiscover/redbag/square/list',
    ROOMLIST: 'https://www.douyu.com/japi/livebiznc/web/anchorstardiscover/redbag/room/list',
    SNATCH:   'https://www.douyu.com/japi/livebiznc/web/anchorstardiscover/redbag/snatch',
    HOMEPAGE: 'https://www.douyu.com/japi/revenuenc/web/actfans/fishing/homePage',
    FISHING:  'https://www.douyu.com/japi/revenuenc/web/actfans/fishing/fishing',
    REELIN:   'https://www.douyu.com/japi/revenuenc/web/actfans/fishing/reelIn',
    USEROD:   'https://www.douyu.com/japi/revenuenc/web/actfans/fishing/useRod',
    ACCLIST:  'https://www.douyu.com/japi/revenuenc/web/actfans/achieve/accList',
    ROOMACCLIST: 'https://www.douyu.com/japi/revenuenc/web/actfans/achieve/roomAccList',
    TAKEACC:  'https://www.douyu.com/japi/revenuenc/web/actfans/achieve/takeAcc',
    CHANGEBAIT: 'https://www.douyu.com/japi/revenuenc/web/actfans/fishing/changeBait',
    GIFT_DONATE: 'https://www.douyu.com/japi/gift/donate/mainsite/v3',
    CONVERTOPT: 'https://www.douyu.com/japi/revenuenc/web/actfans/convert/convertOpt',
    CSRF_COOKIE: 'https://www.douyu.com/wgapi/livenc/liveweb/csrfApi/getCsrfCookie',
  };
  const K = {
    SETTINGS: 'daf_settings',
    CAPTURE:  'daf_capture_list',
    LEARN_ROD:  'daf_learn_rod',
    LEARN_BAIT: 'daf_learn_bait',
    LEARN_GUIDE: 'daf_learn_guide',
    LEARN_BUY:   'daf_learn_buy',
    CSRF_CFG: 'daf_csrf_cfg',
    CLOSE_SIG: 'daf_close_signal',
    BUY_CNT:  'daf_buy_count',
    CLAIM_CMD: 'daf_claim_cmd',
    CLAIM_RES: 'daf_claim_res',
    PANEL_POS: 'daf_panel_pos',
    SHOP_ITEMS: 'daf_shop_items',
  };
  const DEF_SETTINGS = {
    fishing: { autoStart: true, autoStartOnRoom: true, mode: 'all', pollMs: 1500, rodPref: 'best', baitPref: 'best',
               guideAuto: false, guideIntervalMs: 15 * 60 * 1000,
               autoBuyBait: false, buyDailyCap: 3, midBaitId: 2, hookGiftId: 25008 },
    star: { autoStart: false, probeLimit: 12, maxAttempts: 5, prewarmMs: 4000,
            idlePollMs: 45000, dailyAction: 'wait', notifyOnClaim: false,
            bagsPerRun: 0, dailyBagCap: 0, jitter: true,
            roomGapMin: 3000, roomGapMax: 8000, adaptivePollMs: 15000 },
    capture: false,
    captureAll: false,
    panelOpen: false,
  };

  /* ==========================================================================
   * 基础工具
   * ======================================================================== */
  const pageWindow = () => {
    try { if (typeof unsafeWindow !== 'undefined' && unsafeWindow && unsafeWindow.fetch) return unsafeWindow; } catch (e) {}
    return window;
  };
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  function readCookie(name) {
    const m = document.cookie.match(new RegExp('(?:^|;\\s*)' + name + '=([^;]*)'));
    if (!m) return '';
    try { return decodeURIComponent(m[1]); } catch (e) { return m[1]; }
  }
  function getCcnSync() { return readCookie('acf_ccn') || '1'; }

  function getRoomId() {
    const q = new URLSearchParams(location.search);
    const rq = q.get('rid');
    if (rq && /^\d+$/.test(rq)) return rq;
    const m = location.pathname.match(/\/(\d{3,})(?:\/|$)/);
    if (m) return m[1];
    try {
      const w = pageWindow();
      if (w.$ROOM && /^\d+$/.test(String(w.$ROOM.room_id))) return String(w.$ROOM.room_id);
      if (/^\d+$/.test(String(w.room_id))) return String(w.room_id);
    } catch (e) {}
    return '';
  }
  const isFishPage = () => location.pathname.indexOf('/pages/fish-act') === 0;
  const isWorkerTab = () => location.search.indexOf('daf_worker=1') !== -1;
  const isTopWindow = () => {
    try { return window.top === window.self; } catch (e) { return true; }
  };

  function todayKey() {
    const d = new Date();
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  }

  function loadSettings() {
    let s = null;
    try { s = GM_getValue(K.SETTINGS, null); } catch (e) {}
    const out = JSON.parse(JSON.stringify(DEF_SETTINGS));
    if (s && typeof s === 'object') {
      for (const sec of Object.keys(out)) {
        if (s[sec] && typeof s[sec] === 'object') Object.assign(out[sec], s[sec]);
        else if (s[sec] !== undefined) out[sec] = s[sec];
      }
    }
    return out;
  }
  const saveSettings = (s) => { try { GM_setValue(K.SETTINGS, s); } catch (e) {} };

  /* ==========================================================================
   * 日志 / 通知
   * ======================================================================== */
  const logBuf = [];
  function log(msg, type) {
    type = type || 'info';
    const line = { t: new Date().toLocaleTimeString('zh-CN', { hour12: false }), m: String(msg), type };
    logBuf.push(line);
    if (logBuf.length > 200) logBuf.shift();
    console.log('[bangbang-auto]', msg);
    renderLog();
    if (type === 'success' && state.settings.star.notifyOnClaim &&
        typeof GM_notification !== 'undefined') {
      try { GM_notification({ title: 'bangbang-auto', text: String(msg), timeout: 5000 }); } catch (e) {}
    }
  }

  /* ==========================================================================
   * 页面 fetch（继承登录 Cookie）
   * ======================================================================== */
  async function pageFetch(url, opts) {
    opts = opts || {};
    const pw = pageWindow();
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), opts.timeout || 12000);
    try {
      const res = await pw.fetch.call(pw, url, Object.assign({ credentials: 'include' }, opts, { signal: ctrl.signal }));
      const text = await res.text();
      let json = null;
      try { json = JSON.parse(text); } catch (e) {}
      return { ok: res.ok, status: res.status, json, text };
    } catch (e) {
      return { ok: false, status: 0, json: null, text: '', error: String(e && e.message || e) };
    } finally {
      clearTimeout(timer);
    }
  }
  const FORM_H = { 'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8', 'Accept': 'application/json, text/plain, */*' };

  /* ==========================================================================
   * 动态 CSRF（星推荐领取用）
   * ======================================================================== */
  function extractCsrfFromScripts() {
    let src = '';
    try {
      src = Array.from(document.scripts || [])
        .map((s) => s.textContent || '')
        .filter((t) => /(?:cookie_pre|["']?tvk["']?\s*:|["']?tn["']?\s*:)/.test(t))
        .join('\n');
    } catch (e) {}
    if (!src) return null;
    const text = src.replaceAll('\\"', '"').replaceAll("\\'", "'");
    const fieldName = (text.match(/(?:["']?tn["']?)\s*:\s*["']([^"']+)["']/) || [])[1] || '';
    const cookieKey = (text.match(/(?:["']?tvk["']?)\s*:\s*["']([^"']+)["']/) || [])[1] || '';
    const prefix = (text.match(/(?:["']?cookie_pre["']?)\s*:\s*["']([^"']*)["']/) || [])[1] || '';
    let cookieName = cookieKey;
    if (cookieKey && prefix && cookieKey.indexOf(prefix) !== 0) cookieName = prefix + cookieKey;
    if (!fieldName || !cookieName) return null;
    return { fieldName, cookieName };
  }

  async function getCsrf() {
    let cfg = extractCsrfFromScripts();
    if (cfg) { try { GM_setValue(K.CSRF_CFG, cfg); } catch (e) {} }
    else { try { cfg = GM_getValue(K.CSRF_CFG, null); } catch (e) {} }
    if (!cfg || !cfg.fieldName || !cfg.cookieName) {
      throw new Error('未解析到动态CSRF配置($SYS.tn/tvk)。请在直播间页面刷新后重试');
    }
    let token = readCookie(cfg.cookieName);
    if (!token) {
      await pageFetch(CFG.CSRF_COOKIE, { method: 'GET' });
      token = readCookie(cfg.cookieName);
    }
    if (!token) throw new Error('动态CSRF Cookie不可用，请确认已登录斗鱼');
    return { cfg, token };
  }

  /* ==========================================================================
   * 抓包学习模式（用于学习鱼竿/鱼饵切换接口）
   * ======================================================================== */
  let captureInstalled = false;
  /* 请求体序列化：兼容 FormData / URLSearchParams / 对象 / 字符串 */
  function bodyToString(b) {
    if (typeof b === 'string') return b;
    if (b == null) return '';
    try {
      if (typeof b.entries === 'function') {
        const parts = [];
        b.forEach((v, k) => { parts.push(k + '=' + v); });
        return parts.join('&');
      }
    } catch (e) {}
    try { return JSON.stringify(b); } catch (e) { return ''; }
  }
  function recordCapture(entry) {
    if (!state.settings.capture && !state.settings.captureAll) return;
    // 全量调试模式：跳过静态资源，其余全部记录（用于寻找未知接口）
    if (state.settings.captureAll && !state.settings.capture) {
      const u = String(entry.url || '');
      if (/\.(png|jpe?g|gif|webp|svg|ico|css|mjs?|woff2?|ttf|mp4|m3u8|ts|flv)(\?|$)/i.test(u)) return;
    }
    let list = [];
    try { list = GM_getValue(K.CAPTURE, []); } catch (e) {}
    if (!Array.isArray(list)) list = [];
    list.push(entry);
    if (list.length > 100) list = list.slice(-100);
    try { GM_setValue(K.CAPTURE, list); } catch (e) {}
    classifyCaptures();
  }
  function shouldCapture(url) {
    const u = String(url || '');
    if (state.settings.captureAll) return true;
    if (state.settings.capture) return /actfans|anchorstardiscover|wgapi/.test(u);
    return false;
  }
  function classifyCaptures() {
    let list = [];
    try { list = GM_getValue(K.CAPTURE, []); } catch (e) {}
    if (!Array.isArray(list)) return;
    let rod = null, bait = null, guide = null, buy = null;
    for (let i = list.length - 1; i >= 0; i--) {
      const c = list[i];
      const method = String(c.method || 'GET').toUpperCase();
      if (!rod && /useRod/.test(c.url)) rod = c;
      if (!guide && method === 'POST' && /takeAcc/.test(c.url)) guide = c;
      if (!buy && method === 'POST' && /convertOpt|buy/i.test(c.url)) buy = c;
      if (!bait && method === 'POST' && /actfans/.test(c.url) &&
          !/fishing\/fishing|reelIn|useRod|snatch|takeAcc|convertOpt|buy/i.test(c.url) &&
          (/bait/i.test(c.body) || /bait/i.test(c.url))) bait = c;
    }
    const learn = (key, tpl, label) => {
      if (!tpl) return;
      try {
        const old = GM_getValue(key, null);
        if (!old || old.url !== tpl.url || old.body !== tpl.body) {
          GM_setValue(key, tpl);
          log('[抓包学习] 已学习' + label + '接口: ' + tpl.method + ' ' + tpl.url, 'success');
        }
      } catch (e) {}
    };
    learn(K.LEARN_ROD, rod, '鱼竿切换');
    learn(K.LEARN_BAIT, bait, '鱼饵切换');
    learn(K.LEARN_GUIDE, guide, '图鉴领取');
    learn(K.LEARN_BUY, buy, '鱼饵购买');
  }

  /* 查看已学习的接口模板与抓包记录（用于排查“有没有抓到”） */
  function showLearnedStatus() {
    const names = {};
    names[K.LEARN_ROD] = '鱼竿切换';
    names[K.LEARN_BAIT] = '鱼饵切换';
    names[K.LEARN_GUIDE] = '图鉴领取';
    names[K.LEARN_BUY] = '鱼饵购买';
    for (const key of [K.LEARN_ROD, K.LEARN_BAIT, K.LEARN_GUIDE, K.LEARN_BUY]) {
      let tpl = null;
      try { tpl = GM_getValue(key, null); } catch (e) {}
      if (tpl && tpl.url) {
        log('[抓包] 已学习·' + names[key] + '：' + tpl.method + ' ' + tpl.url + '  参数: ' + (tpl.body || ''));
      } else {
        log('[抓包] 未学习·' + names[key], 'warn');
      }
    }
  }
  function viewCaptures() {
    showLearnedStatus();
    let list = [];
    try { list = GM_getValue(K.CAPTURE, []); } catch (e) {}
    if (!Array.isArray(list) || !list.length) {
      log('[抓包] 抓包记录为空。请先在设置开启「抓包学习模式」，再到钓鱼/图鉴/商城页面手动操作一次', 'warn');
    } else {
      log('[抓包] 共 ' + list.length + ' 条记录，最近 30 条如下（★=疑似购买/商城请求）：');
      for (const c of list.slice(-30)) {
        const t = new Date(c.ts).toLocaleTimeString('zh-CN', { hour12: false });
        const star = /buy|shop|convert|order|pay|prop|goods/i.test(c.url) ? '★ ' : '';
        log('[抓包] ' + star + t + ' ' + c.method + ' ' + c.url + (c.body ? '  参数: ' + String(c.body).slice(0, 200) : ''));
      }
    }
    try {
      const shop = GM_getValue(K.SHOP_ITEMS, null);
      if (Array.isArray(shop) && shop.length) {
        log('[商城] 已采集商品列表: ' + shop.map((x) => x.text + '(' + x.code + ')').join('；'));
      } else {
        log('[商城] 尚未采集商品列表：打开一次钓鱼商城页面（/pages/fish-act/shop）即可自动采集', 'warn');
      }
    } catch (e) {}
  }
  function clearCaptures() {
    try { GM_setValue(K.CAPTURE, []); } catch (e) {}
    log('[抓包] 抓包记录已清空（已学习的接口模板保留）');
  }
  /* 商城商品采集：访问钓鱼商城页时自动抓取“商品编码↔名称”（购买好运鱼钩需要） */
  function scrapeShopItems() {
    try {
      const items = [];
      const push = (code, text) => {
        if (!code) return;
        items.push({ code: String(code), text: String(text || '').slice(0, 40) });
      };
      for (const o of Array.from(document.querySelectorAll('option') || [])) {
        const v = String(o.value || '');
        const t = String(o.textContent || '');
        if (/^(PROP_|FREE_PROP_|YC_|BAIT_|HOOK_)/i.test(v) || /鱼钩|鱼饵|印章|水手|心动卡/.test(t)) push(v, t);
      }
      for (const n of Array.from(document.querySelectorAll('[data-value],[data-code],[data-index]') || [])) {
        const v = String(n.getAttribute('data-value') || n.getAttribute('data-code') || n.getAttribute('data-index') || '');
        if (/^(PROP_|FREE_PROP_|YC_|BAIT_|HOOK_)/i.test(v)) push(v, n.textContent);
      }
      if (!items.length) return;
      const uniq = [];
      const seen = new Set();
      for (const it of items) {
        const key = it.code + '|' + it.text;
        if (seen.has(key)) continue;
        seen.add(key);
        uniq.push(it);
      }
      let old = [];
      try { old = GM_getValue(K.SHOP_ITEMS, []); } catch (e) {}
      if (JSON.stringify(old) !== JSON.stringify(uniq)) {
        try { GM_setValue(K.SHOP_ITEMS, uniq.slice(0, 60)); } catch (e) {}
        log('[商城] 已采集商品列表 ' + uniq.length + ' 项（含编码），购买鱼饵将使用其中的“好运鱼钩”', 'success');
      }
    } catch (e) {}
  }

  function installCaptureHook() {
    if (captureInstalled) return;
    captureInstalled = true;
    const w = pageWindow();
    try {
      const origFetch = w.fetch;
      w.fetch = function (input, init) {
        try {
          const url = typeof input === 'string' ? input : (input && input.url) || '';
          if (shouldCapture(url)) {
            recordCapture({ ts: Date.now(), method: (init && init.method) || 'GET', url: String(url), body: bodyToString(init && init.body) });
          }
        } catch (e) {}
        return origFetch.apply(this, arguments);
      };
    } catch (e) {}
    try {
      if (w.XMLHttpRequest && w.XMLHttpRequest.prototype) {
        const XHR = w.XMLHttpRequest;
        const origOpen = XHR.prototype.open;
        const origSend = XHR.prototype.send;
        XHR.prototype.open = function (m, u) {
          try { this.__dafM = m; this.__dafU = u; } catch (e) {}
          return origOpen.apply(this, arguments);
        };
        XHR.prototype.send = function (b) {
          try {
            if (this.__dafU && shouldCapture(this.__dafU)) {
              recordCapture({ ts: Date.now(), method: this.__dafM || 'GET', url: String(this.__dafU), body: bodyToString(b) });
            }
          } catch (e) {}
          return origSend.apply(this, arguments);
        };
      }
    } catch (e) {}
    // sendBeacon 兜底（部分活动页用 beacon 提交写操作）
    try {
      if (w.navigator && typeof w.navigator.sendBeacon === 'function') {
        const origBeacon = w.navigator.sendBeacon.bind(w.navigator);
        w.navigator.sendBeacon = function (url, data) {
          try {
            if (shouldCapture(url)) {
              recordCapture({ ts: Date.now(), method: 'BEACON', url: String(url), body: bodyToString(data) });
            }
          } catch (e) {}
          return origBeacon(url, data);
        };
      }
    } catch (e) {}
  }

  /* 按模板重放已学习的接口：自动替换 rid/ctn/物品ID（accType/index 也会被替换为物品ID） */
  function buildReplayBody(tpl, rid, itemId) {
    if (!tpl || !tpl.body) return null;
    let params;
    try { params = new URLSearchParams(tpl.body); } catch (e) { return null; }
    const out = {};
    params.forEach((v, k) => {
      if (/rid/i.test(k)) out[k] = rid;
      else if (/ctn|ccn|csrf|token/i.test(k)) out[k] = getCcnSync();
      else if (/rod|bait|fishrod|fishbait|item|accType|acc_type|index/i.test(k)) out[k] = String(itemId);
      else out[k] = v;
    });
    return new URLSearchParams(out).toString();
  }

  /* ==========================================================================
   * 全局状态
   * ======================================================================== */
  const state = {
    settings: loadSettings(),
    fishingRunning: false,
    fishingNow: { end: 0 },
    fishStats: { casts: 0, count: 0, weight: 0 },
    starRunning: false,
    starOneShot: false,
    starSessionBags: 0,
    starDoneBags: new Set(),
    starRecentRooms: new Map(),
    riskHits: [],
    workerWin: null,
    workerRid: null,
    baitWarned: false,
    baitLastTry: 0,
    rodTried: false,
    lockWarnedFish: false,
    lockWarnedStar: false,
    lastGuideCheck: 0,
    buyStopped: false,
    buyToday: 0,
    buyWarnedOnce: false,
    homeLogged: false,
    guideLogged: false,
    fishNames: {},
    lastReelAt: 0,
    lastCast20At: 0,
  };

  /* 今日已购买鱼饵次数（按天持久化） */
  (function loadBuyCount() {
    try {
      const o = GM_getValue(K.BUY_CNT, null);
      if (o && o.day === todayKey()) state.buyToday = Number(o.n) || 0;
    } catch (e) {}
  })();
  function saveBuyCount() {
    try { GM_setValue(K.BUY_CNT, { day: todayKey(), n: state.buyToday }); } catch (e) {}
  }

  /* ==========================================================================
   * 跨窗口互斥锁：同一房间的钓鱼 / 星推荐只允许一个窗口运行，防止两个窗口重复操作
   * ======================================================================== */
  const myTabId = Math.random().toString(36).slice(2) + Date.now().toString(36);
  function lockKeyOf(k) { return 'daf_lock_' + k; }
  function readLock(k) {
    try { return GM_getValue(lockKeyOf(k), null); } catch (e) { return null; }
  }
  function acquireLock(k) {
    const o = readLock(k);
    const now = Date.now();
    if (o && now - Number(o.t || 0) < 15000) {
      return o.tab === myTabId; // 锁被他人持有且未过期
    }
    // 锁过期/不存在：尝试接管（写后读回校验）
    try { GM_setValue(lockKeyOf(k), { t: now, tab: myTabId }); } catch (e) { return true; }
    const o2 = readLock(k);
    return !!(o2 && o2.tab === myTabId);
  }
  function refreshLock(k) {
    try { GM_setValue(lockKeyOf(k), { t: Date.now(), tab: myTabId }); } catch (e) {}
  }

  /* ==========================================================================
   * 统计
   * ======================================================================== */
  function loadStats() {
    const key = 'daf_stats_' + todayKey();
    let s = { star: { bags: 0, coins: 0, starlight: 0 }, fish: { casts: 0, count: 0, weight: 0 } };
    try {
      const got = GM_getValue(key, null);
      if (got && typeof got === 'object') { Object.assign(s.star, got.star || {}); Object.assign(s.fish, got.fish || {}); }
    } catch (e) {}
    return s;
  }
  function saveStats(s) {
    try { GM_setValue('daf_stats_' + todayKey(), s); } catch (e) {}
  }
  const stats = loadStats();

  function doneBagKey() { return 'daf_done_' + todayKey(); }
  function loadDoneBags() {
    try {
      const arr = GM_getValue(doneBagKey(), []);
      if (Array.isArray(arr)) return new Set(arr);
    } catch (e) {}
    return new Set();
  }
  function markBagDone(rid, id) {
    state.starDoneBags.add(rid + ':' + id);
    const all = Array.from(state.starDoneBags);
    try { GM_setValue(doneBagKey(), all.slice(-500)); } catch (e) {}
  }
  state.starDoneBags = loadDoneBags();

  /* ==========================================================================
   * 第 1 部分：自动钓鱼
   * ======================================================================== */
  function inFishingWindow() {
    const mode = state.settings.fishing.mode;
    if (mode === 'all') return true;
    if (mode === 'manual') return false;
    const now = new Date();
    const h = now.getHours(), m = now.getMinutes();
    return (h >= 12 && m < 30) || (h === 0 && m < 30);
  }

  /* 按偏好挑选鱼饵/鱼竿：inUse 优先，否则按数值属性取最高，兜底取最后一个 */
  function pickItem(list, pref) {
    if (!Array.isArray(list) || !list.length) return null;
    const inUse = list.find((it) => it && it.inUse);
    if (inUse) return inUse;
    if (pref === 'none') return null;
    const score = (it) => {
      if (!it) return -1;
      for (const k of ['level', 'lv', 'star', 'grade', 'quality', 'prob', 'weight', 'buff']) {
        const v = Number(it[k]);
        if (Number.isFinite(v)) return v;
      }
      return -1;
    };
    if (pref === 'best') {
      let best = null, bestScore = -1;
      for (const it of list) {
        const s = score(it);
        if (s > bestScore) { bestScore = s; best = it; }
      }
      return best || list[list.length - 1];
    }
    if (pref === 'first') return list[0];
    return list[list.length - 1]; // 'last'
  }

  /* 鱼饵 id → 名称映射（现网 baits 条目只有 id，没有 name 字段） */
  const BAIT_NAMES = { 1: '普通鱼饵', 2: '中级鱼饵' };

  function itemName(it) { return (it && (it.name || it.title)) || (it && it.id) || ''; }
  function baitName(b) {
    if (!b) return '';
    const n = b.name || b.title || b.baitName || '';
    if (n) return String(n);
    const mapped = BAIT_NAMES[Number(b.id)];
    return mapped || String(b.id);
  }

  async function useRod(rod) {
    let tpl = null;
    try { tpl = GM_getValue(K.LEARN_ROD, null); } catch (e) {}
    const rid = getRoomId();
    let body;
    if (tpl && tpl.body) body = buildReplayBody(tpl, rid, rod.id != null ? rod.id : rod.rodId);
    else body = new URLSearchParams({ ctn: getCcnSync(), rid: rid, rodId: String(rod.id != null ? rod.id : rod.rodId) }).toString();
    const r = await pageFetch(CFG.USEROD, { method: 'POST', headers: FORM_H, body });
    const j = r.json;
    if (j && Number(j.error) === 0) {
      log('[钓鱼] 已切换鱼竿: ' + (itemName(rod) || rod.id));
      return true;
    }
    log('[钓鱼] 切换鱼竿失败: ' + (j ? JSON.stringify(j) : r.error || '无响应'), 'warn');
    return false;
  }

  async function useBait(bait) {
    const rid = getRoomId();
    let tpl = null;
    try { tpl = GM_getValue(K.LEARN_BAIT, null); } catch (e) {}
    let url = CFG.CHANGEBAIT, body;
    if (tpl && tpl.body) {
      url = tpl.url || CFG.CHANGEBAIT;
      body = buildReplayBody(tpl, rid, bait.id != null ? bait.id : bait.baitId);
    } else {
      // 默认通道：fishing/changeBait（现网抓包确认：ctn&rid&baitId）
      body = new URLSearchParams({ ctn: getCcnSync(), rid: rid, baitId: String(bait.id != null ? bait.id : bait.baitId) }).toString();
    }
    const r = await pageFetch(url, { method: 'POST', headers: FORM_H, body });
    if (r.json && Number(r.json.error) === 0) {
      log('[钓鱼] 已切换鱼饵: ' + baitName(bait));
      return true;
    }
    if (r.json) log('[钓鱼] 切换鱼饵失败: ' + JSON.stringify(r.json), 'warn');
    // 兜底：钓鱼页面上按“使用”按钮文本模拟点击
    const clicked = tryClickUseButton(itemName(bait));
    if (clicked) { await sleep(800); return true; }
    return false;
  }

  function tryClickUseButton(name) {
    if (!isFishPage() || !name) return false;
    let hit = false;
    try {
      const nodes = document.querySelectorAll('div,span,button,li,a');
      for (const n of Array.from(nodes)) {
        const t = (n.textContent || '').trim();
        if (!/^(使用|装备|穿戴|佩戴|选择)$/.test(t)) continue;
        const box = n.closest('li, [class*="bait"], [class*="rod"], [class*="item"]') || n.parentElement;
        if (box && box.textContent && box.textContent.indexOf(String(name)) !== -1) {
          n.click();
          hit = true;
          break;
        }
      }
    } catch (e) {}
    return hit;
  }

  function getBaits(data) {
    if (!data) return null;
    // 鱼饵可能位于 baits/baitList，也可能在“渔具”字段下（gears/tackle 等）
    const keys = ['baits', 'baitList', 'gears', 'gearList', 'tackle', 'fishGear', 'fishGearList'];
    for (const k of keys) {
      if (Array.isArray(data[k]) && data[k].length) return data[k];
    }
    return Array.isArray(data.baits) ? data.baits : null;
  }

  /* 在首页数据中找商城/兑换商品列表里的指定商品（如“好运鱼钩”，1 个 = 100 中级鱼饵） */
  function findShopItem(data, nameRe) {
    // 优先使用商城里采集到的商品编码（PROP_/FREE_PROP_/YC_ 等）
    try {
      const saved = GM_getValue(K.SHOP_ITEMS, null);
      if (Array.isArray(saved)) {
        const hit = saved.find((x) => x && nameRe.test(String(x.text || '')));
        if (hit && hit.code) return { value: hit.code, name: hit.text };
      }
    } catch (e) {}
    if (!data) return null;
    const keys = ['shopList', 'shopGoods', 'convertList', 'exchangeList', 'goodsList', 'goods', 'mallList', 'exchangeGoods', 'shopItems'];
    for (const k of keys) {
      if (!Array.isArray(data[k])) continue;
      const it = data[k].find((x) => x && nameRe.test(String(x.name || x.title || x.text || '')));
      if (it) return it;
    }
    // 也检查嵌套在 shop/convert 对象里的列表
    for (const k of ['shop', 'convert', 'exchange', 'mall']) {
      const sub = data[k];
      if (!sub || typeof sub !== 'object') continue;
      for (const k2 of ['list', 'items', 'goods', 'goodsList']) {
        const arr = sub[k2];
        if (!Array.isArray(arr)) continue;
        const it = arr.find((x) => x && nameRe.test(String(x.name || x.title || x.text || '')));
        if (it) return it;
      }
    }
    return null;
  }

  /* 首页数据结构自发现：启动后记录一次数据字段与鱼饵清单，便于排查适配问题 */
  function logHomePageShape(data) {
    if (state.homeLogged) return;
    state.homeLogged = true;
    try {
      const keys = Object.keys(data || {}).join(', ');
      log('[钓鱼] 首页数据结构（字段: ' + keys + '）', 'warn');
      const baits = getBaits(data);
      if (Array.isArray(baits) && baits.length) {
        const desc = baits.map((b) => baitName(b) + '×' + baitStockInfo(b).value + (b && b.inUse ? '(使用中)' : '')).join('，');
        log('[钓鱼] 鱼饵/渔具清单: ' + desc, 'warn');
        // 输出前 3 条原始结构，便于确认库存字段名
        try {
          log('[钓鱼] 鱼饵条目原始结构: ' + JSON.stringify(baits.slice(0, 3)).slice(0, 600), 'warn');
        } catch (e) {}
      } else {
        log('[钓鱼] 未在常见字段中找到鱼饵列表（baits/gears 等）', 'warn');
      }
    } catch (e) {}
  }

  /* 库存解析：返回 {value, known}。known=false 表示该字段不存在（不能盲目判定为 0） */
  function baitStockInfo(b) {
    for (const k of ['num', 'count', 'remain', 'stock', 'left', 'amount', 'baitNum', 'remainNum', 'total', 'quantity']) {
      if (!b || b[k] === undefined || b[k] === null || b[k] === '') continue;
      const v = Number(b[k]);
      if (Number.isFinite(v)) return { value: v, known: true };
    }
    return { value: 0, known: false };
  }
  function baitStock(b) { return baitStockInfo(b).value; }

  async function ensureBait(data) {
    const baits = getBaits(data);
    if (!baits || !baits.length) return null;
    const inUse = baits.find((b) => b && b.inUse);
    if (inUse) return inUse;
    const want = pickItem(baits, state.settings.fishing.baitPref);
    if (!want) return null;
    // 节流：鱼饵自动选择失败时每 30 秒最多尝试一次，避免刷请求
    const now = Date.now();
    if (now - state.baitLastTry < 30000) return null;
    state.baitLastTry = now;
    log('[钓鱼] 当前无使用中的鱼饵，尝试自动选择: ' + baitName(want));
    const ok = await useBait(want);
    if (!ok) {
      if (!state.baitWarned) {
        state.baitWarned = true;
        log('[钓鱼] 自动选择鱼饵失败。请手动切换一次鱼饵（建议开启「抓包学习」后切换，脚本将自动记住接口参数）', 'warn');
      }
      return null;
    }
    // 重新拉取首页确认 inUse
    const rid = getRoomId();
    const r2 = await pageFetch(CFG.HOMEPAGE + '?rid=' + rid + '&opt=1');
    const d2 = r2.json && Number(r2.json.error) === 0 ? r2.json.data : null;
    const baits2 = getBaits(d2);
    const nowInUse = baits2 && baits2.find((b) => b && b.inUse);
    if (nowInUse) { state.baitWarned = false; log('[钓鱼] 鱼饵已切换: ' + baitName(nowInUse), 'success'); return nowInUse; }
    // 服务端没有回显 inUse：按“已切换”处理并继续抛竿，避免每轮反复切换
    log('[钓鱼] 服务端尚未回显鱼饵使用状态，按已切换处理并尝试抛竿', 'warn');
    return want;
  }

  /* ==========================================================================
   * 自动购买中级鱼饵（鱼翅不足时自动停止；购买接口参数由抓包学习）
   * ======================================================================== */
  /* 统一处理购买响应 */
  function handleBuyResponse(r) {
    const j = r.json;
    if (j && Number(j.error) === 0) {
      state.buyToday += 1; saveBuyCount();
      log('[鱼饵购买] ✅ 购买成功（好运鱼钩×1 = 中级鱼饵×100，今日第 ' + state.buyToday + ' 次）', 'success');
      return { ok: true };
    }
    const msg = String((j && j.msg) || '');
    if (/鱼翅|余额|不足|不够|支付|上限|次数|失败/.test(msg)) return { ok: false, fins: true, msg };
    log('[鱼饵购买] 购买失败: ' + (j ? JSON.stringify(j) : r.error || '无响应'), 'warn');
    return { ok: false, fins: false, msg, noJson: !j };
  }

  async function buyBait(mid, data, manual) {
    const rid = getRoomId();
    const giftId = Number(state.settings.fishing.hookGiftId) || 25008;
    const bizId = Number(state.settings.fishing.midBaitId) || 2;
    let tpl = null;
    try { tpl = GM_getValue(K.LEARN_BUY, null); } catch (e) {}
    // 1) 抓包学习到的模板优先
    if (tpl && tpl.body) {
      const code = mid.code || mid.index || mid.id;
      const body = buildReplayBody(tpl, rid, code);
      const r = await pageFetch(tpl.url, { method: 'POST', headers: FORM_H, body });
      const res = handleBuyResponse(r);
      if (res.ok || res.fins) return res;
      log('[鱼饵购买] 学习模板购买失败，改走好运鱼钩赠送通道', 'warn');
    }
    // 2) 现网确认通道：给直播间赠送“好运鱼钩”礼物（1 个 = 中级鱼饵×100）
    //    现网抓包样本：giftId=25008&giftCount=1&roomId=X&bizExt={"type":"fishingBait","bizId":2}&skinId=0
    const bizExt = JSON.stringify({ type: 'fishingBait', bizId: bizId });
    const giftBody = new URLSearchParams({
      giftId: String(giftId), giftCount: '1', roomId: rid, bizExt: bizExt, skinId: '0',
    }).toString();
    log('[鱼饵购买] 通过赠送好运鱼钩购买（giftId=' + giftId + '，1 个 = 中级鱼饵×100）');
    const gr = await pageFetch(CFG.GIFT_DONATE, { method: 'POST', headers: FORM_H, body: giftBody });
    const gres = handleBuyResponse(gr);
    if (gres.ok || gres.fins || gres.noJson) return gres; // noJson 时避免重复购买
    // 3) 兜底：商城兑换 convert/convertOpt
    const hook = findShopItem(data, /好运鱼钩/);
    if (hook) {
      const code = hook.value || hook.index || hook.code || hook.id;
      if (code) {
        log('[鱼饵购买] 赠送通道失败，改走商城兑换（index=' + code + '）', 'warn');
        const body = new URLSearchParams({ ctn: getCcnSync(), rid: rid, index: String(code) }).toString();
        const r = await pageFetch(CFG.CONVERTOPT, { method: 'POST', headers: FORM_H, body });
        return handleBuyResponse(r);
      }
    }
    // 4) 都拿不到：手动点击时打开商城页面引导
    if (manual) {
      log('[鱼饵购买] 所有购买通道均未成功。已打开商城页面，请开启「抓包学习」后手动购买一次好运鱼钩，脚本将记住参数', 'warn');
      try { window.open('https://www.douyu.com/pages/fish-act/shop?rid=' + rid, '_blank'); } catch (e) {}
    } else {
      if (!state.buyWarnedOnce) {
        state.buyWarnedOnce = true;
        log('[鱼饵购买] 所有购买通道均未成功。请到钓鱼界面手动兑换一次鱼饵（开启抓包学习），脚本会自动记住参数', 'warn');
      }
    }
    return { ok: false, fins: false, msg: '未找到可用购买通道', unknown: true };
  }

  async function ensureMidBait(data, manual, demand) {
    const baits = getBaits(data);
    if (!baits || !baits.length) {
      log('[鱼饵购买] 首页数据中未找到鱼饵/渔具列表（数据结构见上方日志）', 'warn');
      return;
    }
    const wantId = Number(state.settings.fishing.midBaitId) || 2;
    const mid = baits.find((b) => /中级/.test(String(baitName(b))) || Number(b && b.id) === wantId);
    if (!mid) {
      log('[鱼饵购买] 鱼饵列表中没有“中级鱼饵”（清单见上方日志；可在设置里改 midBaitId=' + wantId + '）', 'warn');
      state.buyStopped = true;
      return;
    }
    const stockInfo = baitStockInfo(mid);
    if (stockInfo.known && stockInfo.value > 0) {
      if (!mid.inUse) await useBait(mid); // 有库存且未使用 → 切换使用
      if (manual) log('[鱼饵购买] 当前中级鱼饵库存 ' + stockInfo.value + '，无需购买，已确保使用中');
      return;
    }
    if (!stockInfo.known && !demand && !manual) {
      // 库存字段未知：不盲目购买（避免误烧鱼翅），等抛竿返回 1005003 再触发购买
      if (!state.buyWarnedOnce) {
        state.buyWarnedOnce = true;
        log('[鱼饵购买] 库存字段未知，暂不预购；抛竿若返回“鱼饵不足”会自动触发购买', 'warn');
      }
      return;
    }
    // 库存为 0（或未知但确认不足）→ 购买好运鱼钩（1 个 = 100 中级鱼饵）
    if (!manual && !demand) {
      const cap = Math.max(0, Number(state.settings.fishing.buyDailyCap) || 0);
      if (cap > 0 && state.buyToday >= cap) {
        state.buyStopped = true;
        log('[鱼饵购买] 今日已购买 ' + state.buyToday + ' 次，达到上限（' + cap + '），自动购买已停止', 'warn');
        return;
      }
    }
    log('[鱼饵购买] 中级鱼饵库存不足，尝试购买好运鱼钩');
    const res = await buyBait(mid, data, manual);
    if (res.ok) {
      await sleep(1500);
      await useBait(mid);
    } else if (res.fins) {
      state.buyStopped = true;
      log('[鱼饵购买] 鱼翅不足或达到限制（' + (res.msg || '未知') + '），自动购买已停止；将使用现有鱼饵继续钓鱼', 'warn');
    } else if (res.unknown) {
      state.buyStopped = true;
    }
  }

  /* 手动按钮：立即购买中级鱼饵 */
  async function manualBuyBait() {
    const rid = getRoomId();
    if (!rid) { log('[鱼饵购买] 未识别到房间号（rid）', 'warn'); return; }
    log('[鱼饵购买] 手动检查并购买中级鱼饵…');
    const r = await pageFetch(CFG.HOMEPAGE + '?rid=' + rid + '&opt=1');
    const d = r.json && Number(r.json.error) === 0 ? r.json.data : null;
    if (!d) { log('[鱼饵购买] 获取钓鱼首页失败: ' + (r.json ? (r.json.msg || r.json.error) : '无响应'), 'error'); return; }
    logHomePageShape(d);
    state.buyStopped = false; // 手动按钮重置“已停止”状态
    await ensureMidBait(d, true);
  }

  /* 手动按钮：立即检查图鉴并领取 */
  async function manualGuideCheck() {
    log('[图鉴] 手动检查图鉴奖励…');
    await guideCheck();
  }

  async function ensureRod(data) {
    if (state.rodTried) return; // 每次启动只尝试一次自动选竿，失败不刷请求
    state.rodTried = true;
    const rods = data && (Array.isArray(data.rods) ? data.rods : (Array.isArray(data.rodList) ? data.rodList : null));
    if (!rods || !rods.length) return;
    const inUse = rods.find((r) => r && (r.inUse || r.using));
    if (inUse) return;
    const want = pickItem(rods, state.settings.fishing.rodPref);
    if (!want) return;
    log('[钓鱼] 当前无使用中的鱼竿，尝试自动选择: ' + (itemName(want) || want.id));
    const ok = await useRod(want);
    if (!ok) {
      log('[钓鱼] 自动选择鱼竿失败。建议开启「抓包学习」后手动切换一次鱼竿', 'warn');
    }
  }

  async function castFish(data) {
    logHomePageShape(data);
    const bait = await ensureBait(data);
    if (!bait) return;
    const rid = getRoomId();
    const body = new URLSearchParams({ ctn: getCcnSync(), rid: rid, baitId: String(bait.id != null ? bait.id : bait.baitId), ver: '1.1' }).toString();
    const r = await pageFetch(CFG.FISHING, { method: 'POST', headers: FORM_H, body });
    const j = r.json;
    if (!j) { log('[钓鱼] 抛竿接口无响应', 'error'); return; }
    if (Number(j.error) === 0) {
      const f = (j.data && j.data.fishing) || {};
      state.fishingNow.end = Number(f.fishEtMs) || (Date.now() + 60 * 1000);
      stats.fish.casts += 1; saveStats(stats); updateButtons();
      log('[钓鱼] 已抛竿（鱼饵: ' + baitName(bait) + '），预计 ' + new Date(state.fishingNow.end).toLocaleTimeString('zh-CN', { hour12: false }) + ' 收杆');
      return;
    }
    if (Number(j.error) === 1005003) {
      if (state.settings.fishing.autoBuyBait && !state.buyStopped) {
        log('[钓鱼] 鱼饵不足(1005003)，触发自动购买，购买后下一轮重新抛竿', 'warn');
        try { await ensureMidBait(data, false, true); } catch (e) {
          log('[鱼饵购买] 触发购买异常: ' + (e && e.message), 'error');
        }
        return;
      }
      log('[钓鱼] 鱼饵不足，已停止自动钓鱼', 'error');
      showToast('⚠️ 鱼饵不足', '自动钓鱼已停止，请补充鱼饵后重新开启', 'error');
      stopFishing();
      return;
    }
    if (Number(j.error) === 1001007) { log('[钓鱼] 操作失败(1001007)，尝试收杆复位'); await reelIn(); return; }
    if (Number(j.error) === 1002) {
      log('[钓鱼] 接口返回未登录，请先登录斗鱼账号', 'error');
      showToast('⚠️ 未登录', '请登录斗鱼后重新开启自动钓鱼', 'error');
      return;
    }
    log('[钓鱼] 抛竿失败: error=' + j.error + ' msg=' + j.msg, 'warn');
  }

  /* 钓到的鱼名映射：从图鉴列表取 fishId → 名称（收杆接口只返回 fish.id 和斤数） */
  async function loadFishNames() {
    const rid = getRoomId();
    if (!rid) return;
    try {
      const r = await pageFetch(CFG.ROOMACCLIST + '?rid=' + rid + '&type=1&period=1');
      const d = r.json && Number(r.json.error) === 0 ? r.json.data : null;
      const list = d && (Array.isArray(d.accList) ? d.accList : []);
      if (!Array.isArray(list) || !list.length) return;
      for (const it of list) {
        if (it && it.fishId != null && it.name) state.fishNames[String(it.fishId)] = String(it.name);
      }
      if (Object.keys(state.fishNames).length) {
        log('[钓鱼] 已加载鱼种名称 ' + Object.keys(state.fishNames).length + ' 种');
      }
    } catch (e) {}
  }

  function fishDisplayName(fish) {
    if (!fish) return '鱼';
    const id = fish.id != null ? fish.id : (fish.fishId != null ? fish.fishId : '');
    return state.fishNames[String(id)] || fish.name || '鱼';
  }

  async function reelIn(retriesLeft) {
    retriesLeft = (retriesLeft === undefined) ? 2 : retriesLeft;
    const rid = getRoomId();
    const body = new URLSearchParams({ ctn: getCcnSync(), rid: rid }).toString();
    const r = await pageFetch(CFG.REELIN, { method: 'POST', headers: FORM_H, body });
    const j = r.json;
    if (!j) { log('[钓鱼] 收杆接口无响应', 'error'); return false; }
    if (Number(j.error) !== 0) {
      // 先查首页状态：可能已收杆成功，只是状态同步延迟
      const r2 = await pageFetch(CFG.HOMEPAGE + '?rid=' + rid + '&opt=1');
      const d2 = r2.json && Number(r2.json.error) === 0 ? r2.json.data : null;
      if (d2 && d2.fishing && Number(d2.fishing.stat) === 0) {
        state.fishingNow.end = 0;
        state.lastReelAt = Date.now();
        log('[钓鱼] 收杆完成（服务端已复位）');
        return true;
      }
      // 1001007 操作失败：服务端状态未就绪，稍等后重试
      if (Number(j.error) === 1001007 && retriesLeft > 0) {
        log('[钓鱼] 收杆返回 1001007（状态未就绪），3 秒后重试（剩余 ' + retriesLeft + ' 次）', 'warn');
        await sleep(3000);
        return reelIn(retriesLeft - 1);
      }
      log('[钓鱼] 收杆失败: error=' + j.error + ' msg=' + j.msg + '（下一轮继续尝试）', 'warn');
      showToast('⚠️ 收杆失败', 'error=' + j.error + ' ' + (j.msg || ''), 'error');
      return false;
    }
    state.fishingNow.end = 0;
    state.lastReelAt = Date.now();
    const fish = (j.data && j.data.fish) || null;
    const fishNm = fishDisplayName(fish);
    const wei = fish ? Number(fish.wei) || 0 : 0;
    let msg = '[钓鱼] 收杆成功';
    let toastBody = '';
    if (fish) {
      stats.fish.count += 1;
      stats.fish.weight += wei;
      msg += '：获得' + fishNm + (wei ? (' ' + wei + '斤') : '');
      toastBody = '获得 ' + fishNm + (wei ? (' ' + wei + '斤') : '');
    }
    const awards = (j.data && Array.isArray(j.data.awards)) ? j.data.awards : [];
    const awardTexts = [];
    for (const a of awards) {
      if (a && a.awardName) {
        msg += '，' + a.awardName + '×' + a.awardNum;
        awardTexts.push(a.awardName + '×' + a.awardNum);
      }
    }
    if (awardTexts.length) toastBody += (toastBody ? '，' : '') + awardTexts.join('，');
    saveStats(stats); updateButtons();
    log(msg, 'success');
    if (toastBody) showToast('🎣 收杆成功', toastBody, 'success');
    return true;
  }

  /* ==========================================================================
   * 图鉴自动领取：我的图鉴(accList) + 本房图鉴(roomAccList) × type1/2 × 每周/永久
   * 现网抓包确认 takeAcc 参数：ctn&count=1&type&period&accType&fishId&rid
   * 防封节奏：15 分钟一轮，每轮最多 5 个，间隔 3~6 秒，失败类型本轮记忆跳过
   * ======================================================================== */
  const GUIDE_COMBOS = [
    { url: 'acc', type: 1, period: 1, label: '我的图鉴·类型1·每周' },
    { url: 'acc', type: 1, period: 0, label: '我的图鉴·类型1·永久' },
    { url: 'acc', type: 2, period: 1, label: '我的图鉴·类型2·每周' },
    { url: 'acc', type: 2, period: 0, label: '我的图鉴·类型2·永久' },
    { url: 'room', type: 1, period: 1, label: '本房图鉴·类型1·每周' },
    { url: 'room', type: 1, period: 0, label: '本房图鉴·类型1·永久' },
    { url: 'room', type: 2, period: 1, label: '本房图鉴·类型2·每周' },
    { url: 'room', type: 2, period: 0, label: '本房图鉴·类型2·永久' },
  ];
  const GUIDE_MAX_PER_RUN = 5;
  const guideFailedKeys = new Set(); // 本会话领取失败的类型（避免反复无效请求）
  const guideSampleLogged = new Set(); // 已输出过条目示例的列表

  function isGuideClaimable(it) {
    if (!it) return false;
    if (it.canTake === 1 || it.canTake === true || it.canGet === 1 || it.canGet === true ||
        it.claimable === 1 || it.claimable === true || it.redDot === 1 || it.hasReward === 1 ||
        it.takeFlag === 1 || it.claimFlag === 1 || it.rewardFlag === 1 || it.isCanTake === 1) return true;
    // 常见点亮结构：status=1 且带 fishId/accType（现网 roomAccList 样本即如此）。
    // 领取条件不符时服务端会拒绝，脚本会记入失败集合并跳过，无副作用。
    if (it.fishId && it.accType != null && Number(it.status) === 1) return true;
    return false;
  }

  async function claimGuide(it, combo) {
    const rid = getRoomId();
    const accType = it.accType != null ? it.accType : 8;
    const fishId = it.fishId != null ? it.fishId : it.id;
    const type = it.type != null ? it.type : combo.type;
    const period = it.period != null ? it.period : combo.period;
    // 现网抓包参数：ctn&count=1&type&period&accType&fishId&rid
    const body = new URLSearchParams({
      ctn: getCcnSync(), count: '1',
      type: String(type), period: String(period),
      accType: String(accType), fishId: String(fishId), rid: rid,
    }).toString();
    const r = await pageFetch(CFG.TAKEACC, { method: 'POST', headers: FORM_H, body });
    const j = r.json;
    if (j && Number(j.error) === 0) {
      log('[图鉴] ✅ 领取成功（' + combo.label + '，' + (it.name || ('fishId=' + fishId)) + '）', 'success');
      return true;
    }
    const msg = String((j && j.msg) || '无响应');
    if (/已领|重复|不能|失败|不存在|无权|未点亮|条件/.test(msg)) {
      // 已领过/不满足条件：静默记入失败集合，本轮不再重试该类型
      guideFailedKeys.add(String(accType) + ':' + String(fishId));
    } else {
      log('[图鉴] 领取未成功（' + combo.label + '，' + (it.name || ('fishId=' + fishId)) + '）: ' + msg, 'warn');
      guideFailedKeys.add(String(accType) + ':' + String(fishId));
    }
    return false;
  }

  async function guideCheck() {
    const rid = getRoomId();
    if (!rid) return;
    let claimed = 0;
    const claimedThisRun = new Set();
    for (const combo of GUIDE_COMBOS) {
      if (claimed >= GUIDE_MAX_PER_RUN) break;
      const listUrl = combo.url === 'room' ? CFG.ROOMACCLIST : CFG.ACCLIST;
      const r = await pageFetch(listUrl + '?rid=' + rid + '&type=' + combo.type + '&period=' + combo.period);
      const d = r.json && Number(r.json.error) === 0 ? r.json.data : null;
      if (!d) {
        if (r.json && Number(r.json.error) === 1002) return; // 未登录，直接结束本轮
        continue;
      }
      const list = Array.isArray(d.accList) ? d.accList : (Array.isArray(d.list) ? d.list : []);
      if (!list.length) continue;
      if (!guideSampleLogged.has(combo.url + combo.type + combo.period)) {
        guideSampleLogged.add(combo.url + combo.type + combo.period);
        try {
          log('[图鉴] 条目示例(' + combo.label + '，共 ' + list.length + ' 条): ' + JSON.stringify(list[0]).slice(0, 400), 'warn');
        } catch (e) {}
      }
      for (const it of list) {
        if (claimed >= GUIDE_MAX_PER_RUN) break;
        if (!isGuideClaimable(it)) continue;
        const key = String(it.accType != null ? it.accType : it.id) + ':' + String(it.fishId != null ? it.fishId : '');
        if (claimedThisRun.has(key) || guideFailedKeys.has(key)) continue;
        claimedThisRun.add(key);
        const ok = await claimGuide(it, combo);
        if (ok) claimed += 1;
        else guideFailedKeys.add(key);
        await sleep(3000 + Math.floor(Math.random() * 3000)); // 防封：领取间隔 3~6 秒
      }
    }
    if (claimed > 0) log('[图鉴] 本轮共领取 ' + claimed + ' 个图鉴奖励');
    else log('[图鉴] 本轮没有可领取的图鉴奖励（若认为有可领的，请把上方「条目示例」日志发我核对）');
  }

  let fishTimer = 0;
  async function fishingLoop() {
    if (!state.fishingRunning) return;
    try {
      if (!inFishingWindow()) { /* 不在钓鱼窗口，等待 */ }
      else {
        const rid = getRoomId();
        if (!rid) { log('[钓鱼] 未识别到房间号（rid），已暂停', 'warn'); stopFishing(); return; }
        // 跨窗口互斥：同一房间只允许一个窗口实际执行钓鱼动作
        if (!acquireLock('fish_' + rid)) {
          if (!state.lockWarnedFish) {
            state.lockWarnedFish = true;
            log('[钓鱼] 本房间已由另一个窗口在自动钓鱼，本窗口挂起（关闭其中一个窗口即可）', 'warn');
          }
          return;
        }
        state.lockWarnedFish = false;
        // 图鉴自动领取：按固定间隔检查（默认 15 分钟一轮）
        if (state.settings.fishing.guideAuto &&
            Date.now() - state.lastGuideCheck >= (Number(state.settings.fishing.guideIntervalMs) || 15 * 60 * 1000)) {
          state.lastGuideCheck = Date.now();
          try { await guideCheck(); } catch (e) { log('[图鉴] 检查异常: ' + (e && e.message), 'error'); }
        }
        const r = await pageFetch(CFG.HOMEPAGE + '?rid=' + rid + '&opt=1');
        const j = r.json;
        if (!j) { log('[钓鱼] 钓鱼首页无响应，稍后重试', 'warn'); }
        else if (Number(j.error) === 1002) {
          log('[钓鱼] 未登录（error 1002），请登录斗鱼后重新开启', 'error');
          showToast('⚠️ 未登录', '请登录斗鱼后重新开启自动钓鱼', 'error');
          stopFishing();
          return;
        }
        else if (Number(j.error) !== 0) { log('[钓鱼] 首页接口异常: ' + JSON.stringify(j), 'warn'); }
        else {
          const data = j.data || {};
          await ensureRod(data);
          const f = data.fishing || {};
          const stat = Number(f.stat);
          // 收杆成功后服务端状态有延迟：12 秒内不再触发收杆，避免重复请求报 1001007
          const reelCooling = Date.now() - state.lastReelAt < 12000;
          if (stat === 2) {
            if (!reelCooling) { log('[钓鱼] 检测到未收杆，立即收杆'); await reelIn(); }
          } else if (stat === 1) {
            // 到点后略等 1.5 秒再收，避免边界时刻服务端未就绪导致 1001007
            if (!reelCooling && Date.now() >= Number(f.fishEtMs || 0) + 1500) await reelIn();
          } else if (stat === 0) {
            // 刚抛竿后服务端状态同步需要一点时间：在预计收杆时间前不再重复抛竿
            if (Date.now() < state.fishingNow.end) { /* 等待服务端状态同步 */ }
            else await castFish(data);
          } else if (stat === 20) {
            // 首次进入/特殊阶段：按“待抛竿”处理，10 秒限一次，失败会输出错误码
            if (Date.now() < state.fishingNow.end) { /* 等待状态同步 */ }
            else if (Date.now() - state.lastCast20At >= 10000) {
              state.lastCast20At = Date.now();
              log('[钓鱼] 特殊状态 fishing.stat=20，尝试抛竿（若失败请看返回错误码）', 'warn');
              await castFish(data);
            }
          } else {
            log('[钓鱼] 未知状态 fishing.stat=' + stat, 'warn');
          }
        }
      }
    } catch (e) {
      log('[钓鱼] 轮询异常: ' + (e && e.message), 'error');
    } finally {
      if (state.fishingRunning) fishTimer = setTimeout(fishingLoop, state.settings.fishing.pollMs || 1500);
    }
  }

  function startFishing() {
    if (state.fishingRunning) return;
    state.fishingRunning = true;
    state.baitWarned = false;
    state.baitLastTry = 0;
    state.rodTried = false;
    state.buyStopped = false;
    state.buyWarnedOnce = false;
    state.lastGuideCheck = Date.now(); // 启动后先等一个周期再做首次图鉴检查
    log('[钓鱼] 自动钓鱼已启动（模式: ' + state.settings.fishing.mode + '）');
    loadFishNames(); // 异步加载鱼种名称（收杆日志/弹窗显示鱼名用）
    clearTimeout(fishTimer);
    fishingLoop();
    updateButtons();
  }
  function stopFishing() {
    state.fishingRunning = false;
    clearTimeout(fishTimer);
    log('[钓鱼] 自动钓鱼已停止');
    updateButtons();
  }

  /* ==========================================================================
   * 第 2 部分：全民星推荐自动领取
   * ======================================================================== */
  function summarizePrizes(prizeList) {
    const s = { coins: 0, starlight: 0, total: 0 };
    for (const p of Array.isArray(prizeList) ? prizeList : []) {
      const n = Math.max(0, Number(p && p.num) || 0);
      const t = Number(p && (p.ptype != null ? p.ptype : p.prizeType));
      if (t === 9) s.coins += n;
      if (t === 2) s.starlight += n;
    }
    s.total = s.coins + s.starlight;
    return s;
  }

  function snatchOffsets(waitSec) {
    const w = Math.max(30, Math.round(Number(waitSec) || 0));
    const first = Math.round(w * (w >= 300 ? 2 / 3 : 1 / 2));
    const near = Math.max(first + 10, w - 20);
    return [first, near, w, w + 20, w + 50].map((s) => s * 1000);
  }

  function openWorker(rid) {
    try { closeWorker(); } catch (e) {}
    state.workerRid = String(rid);
    const url = 'https://www.douyu.com/' + rid + '?daf_worker=1';
    // 优先使用 GM_openInTab（不受弹窗拦截限制），失败再退回 window.open
    if (typeof GM_openInTab === 'function') {
      try {
        const tab = GM_openInTab(url, { active: false, setParent: true });
        if (tab) {
          if (tab && typeof tab.close === 'function') state.workerWin = tab;
          return true; // 即使拿不到句柄，工作页也会按 CLOSE_SIG 自关
        }
      } catch (e) {}
    }
    try {
      state.workerWin = window.open(url, '_blank');
    } catch (e) { state.workerWin = null; }
    if (!state.workerWin) log('[星推荐] 无法打开工作直播间（弹窗被拦截）。工作页依赖关闭信号自关，不影响领取', 'warn');
    return true; // 关闭依赖 CLOSE_SIG 信号兜底
  }
  function closeWorker() {
    try {
      if (state.workerRid) GM_setValue(K.CLOSE_SIG, { rid: state.workerRid, ts: Date.now() });
    } catch (e) {}
    try { GM_setValue(K.CLAIM_CMD, null); } catch (e) {}
    try { if (state.workerWin) state.workerWin.close(); } catch (e) {}
    state.workerWin = null;
    state.workerRid = null;
  }

  /* 读取工作页的领取结果（双通道：控制页 + 工作页同时尝试，谁先成功算谁） */
  async function readWorkerResult(cand) {
    try {
      const res = GM_getValue(K.CLAIM_RES, null);
      if (res && String(res.rid) === String(cand.rid) && String(res.id) === String(cand.bag.id)) {
        try { GM_setValue(K.CLAIM_RES, null); } catch (e) {}
        return res;
      }
    } catch (e) {}
    return null;
  }
  async function checkWorkerResult(cand) {
    const wr = await readWorkerResult(cand);
    if (!wr) return null;
    if (wr.result === 'success') {
      recordStarSuccess(cand, wr.prizes || [], '工作页领取');
      return 'success';
    }
    if (wr.result === '12001') {
      log('[星推荐] 房间 ' + cand.rid + ' 红包已派完（工作页确认 12001）');
      markBagDone(cand.rid, cand.bag.id);
      closeWorker();
      return 'exhausted';
    }
    if (wr.result === 'limit') {
      log('[星推荐] 已达每日领取上限（工作页确认）');
      closeWorker();
      return 'limit';
    }
    return null;
  }

  async function doSnatch(bag) {
    // room/list 返回的红包条目本身不含 rid（rid 在响应外层 data.rid），此处必须有防御性兜底
    const rrid = String(bag && (bag.rid != null ? bag.rid : (bag.roomId != null ? bag.roomId : '')) || '');
    if (!rrid || rrid === 'undefined' || !/^\d+$/.test(rrid)) {
      throw new Error('红包缺少有效房间号 rid（rid=' + rrid + '），已跳过本次领取');
    }
    const { cfg, token } = await getCsrf();
    const body = new URLSearchParams({ code: String(bag.code), id: String(bag.id), rid: rrid, [cfg.fieldName]: token });
    return pageFetch(CFG.SNATCH, { method: 'POST', headers: FORM_H, body: body.toString() });
  }

  function recordRiskFirst12001(rid, bagId) {
    const now = Date.now();
    state.riskHits = state.riskHits.filter((h) => now - h.ts < 30 * 60 * 1000);
    state.riskHits.push({ ts: now, key: rid + ':' + bagId });
    const uniq = new Set(state.riskHits.map((h) => h.key));
    if (uniq.size >= 3) {
      log('[星推荐] ⚠️ 30 分钟内连续 3 个不同红包首次请求即返回 12001，疑似账户风控，请注意（脚本不会自动停止，请自行判断是否停用）', 'warn');
    }
  }

  async function pickNextRoom() {
    const controlRid = getRoomId() || '6657';
    const r = await pageFetch(CFG.SQUARE + '?rid=' + controlRid);
    const list = (r.json && Number(r.json.error) === 0 && r.json.data && Array.isArray(r.json.data.redBagList)) ? r.json.data.redBagList : [];
    if (!list.length) { log('[星推荐] 广场当前没有带红包的候选房间'); return null; }

    const limit = Math.min(list.length, Math.max(1, Number(state.settings.star.probeLimit) || 12));
    const ranked = [];
    const now = Date.now();
    for (let i = 0; i < limit; i++) {
      const c = list[i];
      const crid = String(c && c.rid || '');
      if (!/^\d+$/.test(crid)) continue;
      if (state.starRecentRooms.get(crid) && now - state.starRecentRooms.get(crid) < 60 * 1000) continue;
      try {
        const rr = await pageFetch(CFG.ROOMLIST + '?rid=' + crid);
        const d = rr.json && Number(rr.json.error) === 0 ? rr.json.data : null;
        if (!d) continue;
        const bags = (Array.isArray(d.redBagList) ? d.redBagList : [])
          .filter((b) => b && b.id && b.code && Number(b.status) === 0)
          .filter((b) => !state.starDoneBags.has(crid + ':' + b.id));
        for (const b of bags) {
          const s = summarizePrizes(b.prizeList);
          // 关键：把房间号补进红包对象（room/list 的条目本身不带 rid，领取接口必须传）
          ranked.push({ rid: crid, anchor: d.anchorName || ('房间' + crid), bag: Object.assign({}, b, { rid: crid }), coins: s.coins, starlight: s.starlight, total: s.total, waitSec: Number(b.waitSec) || 90 });
        }
      } catch (e) { /* 单个候选查询失败不影响整体 */ }
      await sleep(200);
    }
    if (!ranked.length) { log('[星推荐] 探测 ' + limit + ' 个候选后没有可领取的新红包'); return null; }
    ranked.sort((a, b) => (b.coins - a.coins) || (b.total - a.total) || (a.waitSec - b.waitSec));
    const best = ranked[0];
    log('[星推荐] 优选房间 ' + best.rid + '（' + best.anchor + '）：金币池 ' + best.coins + '，星光棒池 ' + best.starlight + '，等待 ' + best.waitSec + ' 秒');
    return best;
  }

  function msUntilNextBeijingMidnight() {
    const now = new Date();
    const bj = new Date(now.getTime() + 8 * 60 * 60 * 1000);
    const resetUtc = Date.UTC(bj.getUTCFullYear(), bj.getUTCMonth(), bj.getUTCDate() + 1, 0, 0, 30);
    return Math.max(0, resetUtc - 8 * 60 * 60 * 1000 - now.getTime());
  }

  function jitterOffset(ms) {
    if (!state.settings.star.jitter) return ms;
    const k = 0.85 + Math.random() * 0.3; // ±15% 随机抖动，避免每次都在固定秒数请求
    return Math.round(ms * k);
  }

  /* 记录一次成功领取（控制页或工作页通道共用） */
  function recordStarSuccess(cand, prizes, source) {
    const s = summarizePrizes(prizes);
    stats.star.bags += 1;
    stats.star.coins += s.coins;
    stats.star.starlight += s.starlight;
    state.starSessionBags += 1;
    saveStats(stats); updateButtons();
    log('[星推荐] ✅ 房间 ' + cand.rid + ' 领取成功' + (source ? '（' + source + '）' : '') +
        '：金币 ' + s.coins + '，星光棒 ' + s.starlight + (s.total === 0 ? '（空包）' : ''), 'success');
    markBagDone(cand.rid, cand.bag.id);
    closeWorker();
  }

  /* 处理一次 snatch 响应：返回 {kind}。kind: success/notready/exhausted/limit/auth/unknown */
  function handleSnatchResult(resp, cand, firstAttempt) {
    const j = resp.json;
    const err = j ? Number(j.error) : -999;
    const msg = j ? String(j.msg || '') : (resp.error || '网络错误');
    if (err === 0) {
      const prizes = (j.data && Array.isArray(j.data.prizeList)) ? j.data.prizeList : [];
      recordStarSuccess(cand, prizes, '控制页领取');
      return { kind: 'success' };
    }
    if (err === 12006) return { kind: 'notready' };
    if (err === 12001 || /已派完|已抢完|已结束|已过期/.test(msg)) {
      if (firstAttempt) recordRiskFirst12001(cand.rid, cand.bag.id);
      log('[星推荐] 房间 ' + cand.rid + ' 红包已派完(12001)');
      markBagDone(cand.rid, cand.bag.id);
      closeWorker();
      return { kind: 'exhausted' };
    }
    if (err === -1 && /上限|次数/.test(msg)) {
      log('[星推荐] 已达每日领取上限');
      closeWorker();
      return { kind: 'limit' };
    }
    if (/登录|鉴权|csrf|token|凭证/i.test(msg)) {
      log('[星推荐] 领取鉴权失败: ' + msg, 'error');
      closeWorker();
      return { kind: 'auth' };
    }
    log('[星推荐] 未知响应 error=' + err + ' msg=' + msg, 'warn');
    return { kind: 'unknown' };
  }

  /* 查询目标红包当前状态（自适应阶段用）：0=进行中 3=已结束 -1=查不到 */
  async function queryBagStatus(cand) {
    try {
      const rr = await pageFetch(CFG.ROOMLIST + '?rid=' + cand.rid);
      const list = (rr.json && Number(rr.json.error) === 0 && rr.json.data && Array.isArray(rr.json.data.redBagList)) ? rr.json.data.redBagList : [];
      const bag = list.find((b) => b && String(b.id) === String(cand.bag.id) && String(b.code) === String(cand.bag.code));
      if (!bag) return -1;
      return Number(bag.status);
    } catch (e) { return -1; }
  }

  async function processRoom(cand) {
    state.starRecentRooms.set(cand.rid, Date.now());
    log('[星推荐] 跳转直播间 ' + cand.rid + '（' + cand.anchor + '），等待红包开放领取（倒计时 ' + cand.waitSec + ' 秒）');
    const opened = openWorker(cand.rid);
    if (!opened) return 'fail';
    const openedAt = Date.now();
    // 把领取指令下发给工作页，工作页将按自己的时间表同步尝试（双通道提高成功率）
    try {
      GM_setValue(K.CLAIM_CMD, { rid: cand.rid, id: cand.bag.id, code: cand.bag.code, waitSec: cand.waitSec, openedAt: openedAt });
    } catch (e) {}
    await sleep(state.settings.star.prewarmMs || 4000);

    // 1) 按 waitSec 时间表做首批尝试（带随机抖动）
    const offsets = snatchOffsets(cand.waitSec)
      .slice(0, Math.max(1, Number(state.settings.star.maxAttempts) || 5))
      .map(jitterOffset);
    let lastAt = 0;
    let firstAttempt = true;
    let notReady = 0;

    for (const off of offsets) {
      const target = Math.max(openedAt + off, lastAt + 10000);
      while (Date.now() < target) {
        if (!state.starRunning) { closeWorker(); return 'stop'; }
        const wr = await checkWorkerResult(cand);
        if (wr) return wr;
        await sleep(500);
      }
      lastAt = Date.now();
      try {
        const out = handleSnatchResult(await doSnatch(cand.bag), cand, firstAttempt);
        if (out.kind === 'notready') {
          log('[星推荐] 房间 ' + cand.rid + ' 尚未到领取时间(12006)，继续等待');
          notReady += 1;
          firstAttempt = false;
          continue;
        }
        return out.kind;
      } catch (e) {
        log('[星推荐] 领取请求异常: ' + (e && e.message), 'error');
      }
      firstAttempt = false;
    }

    // 2) 自适应阶段：倒计时不固定（可能好几分钟）。若前面全是 12006，
    //    周期性先查 room/list 状态再尝试领取，直到成功 / 派完 / 上限 / 超时
    if (notReady >= 1) {
      log('[星推荐] 房间 ' + cand.rid + ' 倒计时较长，进入自适应等待（每 ' + Math.round((state.settings.star.adaptivePollMs || 15000) / 1000) + ' 秒检查一次，直到可领或结束）');
      const hardDeadline = openedAt + Math.max(cand.waitSec * 1000 + 10 * 60 * 1000, 40 * 60 * 1000);
      while (state.starRunning && Date.now() < hardDeadline) {
        await sleep(state.settings.star.adaptivePollMs || 15000);
        if (!state.starRunning) { closeWorker(); return 'stop'; }
        const wr = await checkWorkerResult(cand);
        if (wr) return wr;
        const st = await queryBagStatus(cand);
        if (st === 3) {
          log('[星推荐] 房间 ' + cand.rid + ' 红包已结束（room/list 确认）');
          markBagDone(cand.rid, cand.bag.id);
          closeWorker();
          return 'exhausted';
        }
        try {
          const out = handleSnatchResult(await doSnatch(cand.bag), cand, false);
          if (out.kind === 'notready') continue;
          return out.kind;
        } catch (e) {
          log('[星推荐] 领取请求异常: ' + (e && e.message), 'error');
        }
      }
      log('[星推荐] 房间 ' + cand.rid + ' 等待超时，换下一个');
    }
    markBagDone(cand.rid, cand.bag.id);
    closeWorker();
    log('[星推荐] 房间 ' + cand.rid + ' 未领取成功，换下一个');
    return 'fail';
  }

  let starTimer = 0;
  async function starLoop() {
    if (!state.starRunning) return;
    try {
      // 跨窗口互斥：星推荐只允许一个窗口运行
      if (!acquireLock('star')) {
        if (!state.lockWarnedStar) {
          state.lockWarnedStar = true;
          log('[星推荐] 另一窗口已在运行星推荐自动领取，本窗口退出', 'warn');
        }
        state.starRunning = false;
        return;
      }
      state.lockWarnedStar = false;

      const cand = await pickNextRoom();
      if (!cand) {
        await sleep(state.settings.star.idlePollMs || 45000);
      } else {
        const res = await processRoom(cand);
        if (res === 'limit') {
          if (state.settings.star.dailyAction === 'wait' && !state.starOneShot) {
            let waitMs = msUntilNextBeijingMidnight();
            log('[星推荐] 已达每日上限，休眠至次日 00:00:30 后自动恢复（约 ' + Math.round(waitMs / 60000) + ' 分钟）');
            while (waitMs > 0 && state.starRunning) {
              await sleep(Math.min(waitMs, 10 * 60 * 1000));
              waitMs = msUntilNextBeijingMidnight();
            }
          } else {
            log('[星推荐] 已达每日上限，已停止（可在设置中改为“休眠等待次日恢复”）');
            state.starRunning = false;
          }
        } else if (res === 'auth') {
          log('[星推荐] 鉴权失败，已停止。请确认登录状态后重新开启', 'error');
          state.starRunning = false;
        } else {
          // 单次模式 / 批次上限 / 每日上限检查
          const cfg = state.settings.star;
          let stopNow = state.starOneShot && (res === 'success' || res === 'exhausted' || res === 'fail');
          if (res === 'success' && cfg.bagsPerRun > 0 && state.starSessionBags >= cfg.bagsPerRun) {
            log('[星推荐] 本批次已领满 ' + cfg.bagsPerRun + ' 个红包，自动停止');
            stopNow = true;
          }
          if (res === 'success' && cfg.dailyBagCap > 0 && stats.star.bags >= cfg.dailyBagCap) {
            log('[星推荐] 今日红包数已达上限（' + cfg.dailyBagCap + ' 个），自动停止');
            stopNow = true;
          }
          if (stopNow) {
            if (state.starOneShot) log('[星推荐] 单次领取结束，已自动停止');
            state.starRunning = false;
          } else {
            const gap = Math.max(500, (Number(cfg.roomGapMin) || 3000) + Math.floor(Math.random() * Math.max(0, (Number(cfg.roomGapMax) || 8000) - (Number(cfg.roomGapMin) || 3000))));
            await sleep(gap);
          }
        }
      }
    } catch (e) {
      log('[星推荐] 循环异常: ' + (e && e.message), 'error');
      await sleep(5000);
    } finally {
      if (state.starRunning) starTimer = setTimeout(starLoop, 1200);
      updateButtons();
    }
  }

  function startStar() {
    if (state.starRunning) return;
    if (!isTopWindow()) { log('[星推荐] 星推荐控制需在直播间顶层页面运行（不要在钓鱼页/内嵌页启动）', 'warn'); return; }
    if (!acquireLock('star')) { log('[星推荐] 另一窗口已在运行星推荐自动领取，请先在该窗口停止', 'warn'); return; }
    state.starRunning = true;
    state.starOneShot = false;
    state.starSessionBags = 0;
    log('[星推荐] 自动领取已启动：自动寻找有金币的直播间 → 跳转挂机 → 领取红包 → 自动关闭直播间');
    clearTimeout(starTimer);
    starLoop();
    updateButtons();
  }

  /* 单次模式：只跑当前/下一个红包，领完或确认结束后自动停止（偶尔开一下更安全） */
  function startStarOnce() {
    if (state.starRunning) { log('[星推荐] 任务运行中，先点“停止”再试', 'warn'); return; }
    if (!isTopWindow()) { log('[星推荐] 星推荐控制需在直播间顶层页面运行', 'warn'); return; }
    if (!acquireLock('star')) { log('[星推荐] 另一窗口已在运行星推荐自动领取', 'warn'); return; }
    state.starRunning = true;
    state.starOneShot = true;
    state.starSessionBags = 0;
    log('[星推荐] 单次领取模式已启动：领取 1 个红包后自动停止');
    clearTimeout(starTimer);
    starLoop();
    updateButtons();
  }
  function stopStar() {
    state.starRunning = false;
    clearTimeout(starTimer);
    closeWorker();
    log('[星推荐] 自动领取已停止');
    updateButtons();
  }

  /* ==========================================================================
   * 抓取自检（验证数据抓取是否正常）
   * ======================================================================== */
  async function runSelfTest() {
    log('[自检] 开始验证数据抓取…');
    const rid = getRoomId() || '6657';
    try {
      const r1 = await pageFetch(CFG.SQUARE + '?rid=' + rid);
      if (r1.json && Number(r1.json.error) === 0 && Array.isArray(r1.json.data.redBagList)) {
        const n = r1.json.data.redBagList.length;
        log('[自检] ✅ 星推荐广场接口正常，当前 ' + n + ' 个候选红包房间');
        const first = r1.json.data.redBagList[0];
        if (first && /^\d+$/.test(String(first.rid))) {
          const r2 = await pageFetch(CFG.ROOMLIST + '?rid=' + first.rid);
          if (r2.json && Number(r2.json.error) === 0) {
            const bags = (r2.json.data && Array.isArray(r2.json.data.redBagList)) ? r2.json.data.redBagList : [];
            const active = bags.filter((b) => Number(b.status) === 0);
            log('[自检] ✅ 红包明细接口正常（房间 ' + first.rid + '：' + active.length + ' 个进行中红包）');
          } else {
            log('[自检] ❌ 红包明细接口异常: ' + JSON.stringify(r2.json || r2.error), 'error');
          }
        }
      } else {
        log('[自检] ❌ 广场接口异常: ' + JSON.stringify(r1.json || r1.error), 'error');
      }
    } catch (e) { log('[自检] 异常: ' + e.message, 'error'); }

    const frid = getRoomId() || '9999';
    try {
      const r3 = await pageFetch(CFG.HOMEPAGE + '?rid=' + frid + '&opt=1');
      if (r3.json && Number(r3.json.error) === 0) {
        const d = r3.json.data || {};
        const keys = Object.keys(d).join(', ');
        log('[自检] ✅ 钓鱼首页接口正常（data 字段: ' + keys + '）');
      } else if (r3.json && Number(r3.json.error) === 1002) {
        log('[自检] ⚠️ 钓鱼接口存活，但当前未登录（error 1002）。登录后即可使用');
      } else {
        log('[自检] ⚠️ 钓鱼首页接口响应: ' + JSON.stringify(r3.json || r3.error), 'warn');
      }
    } catch (e) { log('[自检] 钓鱼自检异常: ' + e.message, 'error'); }
    log('[自检] 完成');
  }

  /* ==========================================================================
   * 面板 UI
   * ======================================================================== */
  function el(tag, cls, text) {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined) n.textContent = text;
    return n;
  }

  /* ==========================================================================
   * 左下角关键信息弹窗（参考 DouyuEx）：右上 X 关闭，底部 3 秒进度条，自动关闭
   * 仅用于关键事件：收杆成功（鱼名/斤数/奖励）、重要报错
   * ======================================================================== */
  function showToast(title, body, type) {
    try {
      if (!document.body) return;
      let wrap = document.getElementById('daf-toast-wrap');
      if (!wrap) {
        wrap = document.createElement('div');
        wrap.id = 'daf-toast-wrap';
        wrap.className = 'daf-toast-wrap';
        document.body.appendChild(wrap);
      }
      const box = document.createElement('div');
      box.className = 'daf-toast ' + (type || 'success');
      box.innerHTML = '<div class="daf-toast-head"><span class="daf-toast-title"></span><span class="daf-toast-x">✕</span></div>' +
        '<div class="daf-toast-body"></div><div class="daf-toast-bar"></div>';
      const tEl = box.querySelector('.daf-toast-title');
      const bEl = box.querySelector('.daf-toast-body');
      if (tEl) tEl.textContent = String(title || '');
      if (bEl) bEl.textContent = String(body || '');
      const bar = box.querySelector('.daf-toast-bar');
      const close = () => { try { if (box.parentNode) box.parentNode.removeChild(box); } catch (e) { box.style.display = 'none'; } };
      const x = box.querySelector('.daf-toast-x');
      if (x) x.addEventListener('click', close);
      wrap.appendChild(box);
      while (wrap.children.length > 4) wrap.removeChild(wrap.firstChild);
      // 3 秒进度条：从满到 0
      if (bar) {
        bar.style.transform = 'scaleX(1)';
        requestAnimationFrame(() => {
          bar.style.transition = 'transform 3s linear';
          bar.style.transform = 'scaleX(0)';
        });
      }
      setTimeout(close, 3000);
    } catch (e) {}
  }

  /* ==========================================================================
   * 直播间礼物栏入口图标（乱炖锅造型）：点击打开/收起插件面板
   * ======================================================================== */
  function potSvg() {
    return '<svg viewBox="0 0 48 48" width="30" height="30" xmlns="http://www.w3.org/2000/svg">' +
      '<ellipse cx="24" cy="19.5" rx="15" ry="3.4" fill="#4b5563"></ellipse>' +
      '<path d="M9.5 20.5h29l-3 14.6c-.5 2.4-2.6 4.1-5.1 4.1H17.6c-2.5 0-4.6-1.7-5.1-4.1l-3-14.6z" fill="#6b7280"></path>' +
      '<path d="M12.2 25h23.6l-.9 4.4H13.1L12.2 25z" fill="#9ca3af" opacity=".55"></path>' +
      '<rect x="3" y="18.2" width="6.4" height="4.2" rx="2.1" fill="#4b5563"></rect>' +
      '<rect x="38.6" y="18.2" width="6.4" height="4.2" rx="2.1" fill="#4b5563"></rect>' +
      '<path d="M16 14.6c1.7-1.9.4-3.8 0-5.2" stroke="#e5e7eb" stroke-width="1.6" fill="none" stroke-linecap="round" opacity=".85"></path>' +
      '<path d="M24 13.4c1.7-1.9.4-3.8 0-5.2" stroke="#e5e7eb" stroke-width="1.6" fill="none" stroke-linecap="round" opacity=".85"></path>' +
      '<path d="M32 14.6c1.7-1.9.4-3.8 0-5.2" stroke="#e5e7eb" stroke-width="1.6" fill="none" stroke-linecap="round" opacity=".85"></path>' +
      '<circle cx="18.6" cy="30.5" r="1.5" fill="#111827"></circle>' +
      '<circle cx="29.4" cy="30.5" r="1.5" fill="#111827"></circle>' +
      '<path d="M20.4 34c1.9 1.9 5.3 1.9 7.2 0" stroke="#111827" stroke-width="1.5" fill="none" stroke-linecap="round"></path>' +
      '</svg>';
  }

  function injectEntryIcon() {
    try {
      if (!document.body) return;
      if (document.getElementById('daf-entry-icon')) return;
      let anchor = null;
      const nodes = document.querySelectorAll('div,span,button,a,li');
      for (const n of nodes) {
        const t = (n.textContent || '').trim();
        if (t === '背包') { anchor = n; break; }
      }
      const icon = document.createElement('div');
      icon.id = 'daf-entry-icon';
      icon.className = 'daf-entry-icon';
      icon.title = 'bangbang-auto（乱炖锅）';
      icon.innerHTML = potSvg();
      icon.addEventListener('click', (ev) => {
        try { ev.stopPropagation(); ev.preventDefault(); } catch (e) {}
        togglePanelVisible();
      });
      if (anchor && anchor.parentElement) {
        anchor.parentElement.insertBefore(icon, anchor.nextSibling);
      } else {
        icon.classList.add('fixed');
        document.body.appendChild(icon);
      }
    } catch (e) {}
  }

  function togglePanelVisible() {
    state.settings.panelOpen = !state.settings.panelOpen;
    saveSettings(state.settings);
    applyPanelVisibility();
  }
  function applyPanelVisibility() {
    if (!panel) return;
    panel.style.display = state.settings.panelOpen ? '' : 'none';
  }

  let panel = null;
  /* 面板拖动：按住标题栏拖动，位置保存到本地，下次打开恢复 */
  function makePanelDraggable() {
    if (!panel) return;
    const head = panel.querySelector('.daf-head');
    if (!head || typeof head.addEventListener !== 'function') return;
    head.style.cursor = 'move';
    try {
      const pos = GM_getValue(K.PANEL_POS, null);
      if (pos && pos.left) {
        panel.style.right = 'auto';
        panel.style.bottom = 'auto';
        panel.style.left = pos.left;
        panel.style.top = pos.top;
      }
    } catch (e) {}
    let drag = null;
    head.addEventListener('mousedown', (e) => {
      if (e.button !== 0) return;
      const rect = panel.getBoundingClientRect();
      drag = { dx: e.clientX - rect.left, dy: e.clientY - rect.top };
      try { e.preventDefault(); } catch (err) {}
    });
    const onMove = (e) => {
      if (!drag) return;
      const x = Math.min(Math.max(0, e.clientX - drag.dx), Math.max(60, window.innerWidth - 100));
      const y = Math.min(Math.max(0, e.clientY - drag.dy), Math.max(40, window.innerHeight - 60));
      panel.style.right = 'auto';
      panel.style.bottom = 'auto';
      panel.style.left = x + 'px';
      panel.style.top = y + 'px';
    };
    const onUp = () => {
      if (!drag) return;
      drag = null;
      try { GM_setValue(K.PANEL_POS, { left: panel.style.left, top: panel.style.top }); } catch (e) {}
    };
    if (document.addEventListener) {
      document.addEventListener('mousemove', onMove);
      document.addEventListener('mouseup', onUp);
    }
  }

  function buildPanel() {
    if (panel) { document.body.appendChild(panel); applyPanelVisibility(); return; }
    panel = el('div', 'daf-panel');
    panel.innerHTML =
      '<div class="daf-head"><span class="daf-title">🎣 bangbang-auto</span>' +
      '<span class="daf-collapse" title="收起/展开">—</span></div>' +
      '<div class="daf-tabs">' +
      '<button data-tab="fish" class="daf-tab on">钓鱼</button>' +
      '<button data-tab="star" class="daf-tab">星推荐</button>' +
      '<button data-tab="set" class="daf-tab">设置</button>' +
      '<button data-tab="log" class="daf-tab">日志</button>' +
      '</div>' +
      '<div class="daf-body">' +
      '<div class="daf-view" data-view="fish">' +
        '<p class="daf-tip">直接在当前直播间窗口自动钓鱼（无需另开钓鱼页）：自动抛竿、到点收杆，并自动选择鱼竿/鱼饵。首次使用请到钓鱼页手动设置一次鱼饵/鱼竿（建议开启抓包学习）。</p>' +
        '<div class="daf-row"><button id="dafFishBtn" class="daf-btn">启动自动钓鱼</button></div>' +
        '<div class="daf-row"><button id="dafGuideBtn" class="daf-btn ghost">立即检查图鉴并领取</button>' +
          '<button id="dafBuyBaitBtn" class="daf-btn ghost">立即购买中级鱼饵</button></div>' +
        '<div class="daf-tip">· 图鉴奖励每 15 分钟自动检查（需在设置开启「图鉴自动领取」）；本按钮立即手动检查。<br>' +
        '· 买鱼饵按钮会购买「好运鱼钩」（1 个 = 100 中级鱼饵）并自动切换使用，无需先启动钓鱼。</div>' +
        '<div class="daf-row"><label>模式</label><select id="dafFishMode">' +
          '<option value="all">全天自动</option>' +
          '<option value="contest">仅钓鱼大赛时段</option>' +
        '</select></div>' +
        '<div class="daf-row"><label>鱼竿偏好</label><select id="dafRodPref">' +
          '<option value="best">最高级</option><option value="last">最后一把</option><option value="first">第一把</option>' +
        '</select></div>' +
        '<div class="daf-row"><label>鱼饵偏好</label><select id="dafBaitPref">' +
          '<option value="best">最高级</option><option value="last">最后一种</option><option value="first">第一种</option>' +
        '</select></div>' +
        '<div class="daf-stats">今日：抛竿 <b id="dafFishCasts">0</b> 次 · 钓得 <b id="dafFishCount">0</b> 条 · <b id="dafFishWeight">0</b> 斤</div>' +
      '</div>' +
      '<div class="daf-view" data-view="star" style="display:none">' +
        '<p class="daf-tip">自动寻找有金币的直播间 → 跳转挂机（自动暂停视频）→ 按服务端时机自适应领取（倒计时几分钟的包会自动持续等待）→ 领完自动关闭直播间。同一时刻只开 1 个工作页。</p>' +
        '<div class="daf-row"><button id="dafStarBtn" class="daf-btn">启动星推荐自动领取</button></div>' +
        '<div class="daf-row"><button id="dafStarOnceBtn" class="daf-btn ghost">领取一次（偶尔开，更安全）</button></div>' +
        '<div class="daf-row"><button id="dafSelftest" class="daf-btn ghost">验证数据抓取</button></div>' +
        '<div class="daf-stats">今日：红包 <b id="dafStarBags">0</b> 个 · 金币 <b id="dafStarCoins">0</b> · 星光棒 <b id="dafStarLight">0</b></div>' +
        '<p class="daf-tip warn">⚠️ 自动领取存在风控风险（已有账号被斗鱼活动封控的案例），请小号测试、低频使用、自行评估。</p>' +
      '</div>' +
      '<div class="daf-view" data-view="set" style="display:none">' +
        '<div class="daf-row"><label>抓包学习模式</label><input type="checkbox" id="dafCapture">' +
          '<span class="daf-hint">开启后手动切换鱼竿/鱼饵、领取图鉴、购买鱼饵各一次，脚本自动记住接口参数</span></div>' +
        '<div class="daf-row"><label>全量抓包（调试）</label><input type="checkbox" id="dafCaptureAll">' +
          '<span class="daf-hint">记录所有请求（跳过图片/样式/脚本）。找未知购买接口时：清空记录 → 操作一次 → 查看抓包记录</span></div>' +
        '<div class="daf-row"><label>抓包记录</label><button id="dafCaptureView" class="daf-btn ghost">查看抓包记录</button>' +
          '<button id="dafCaptureClear" class="daf-btn ghost">清空</button>' +
          '<span class="daf-hint">查看手动操作是否被记录、以及已学习到的接口模板</span></div>' +
        '<div class="daf-row"><label>直播间自动钓鱼</label><input type="checkbox" id="dafAutoRoomFish">' +
          '<span class="daf-hint">进入直播间即自动钓鱼（面板只在直播间显示）</span></div>' +
        '<div class="daf-row"><label>图鉴自动领取</label><input type="checkbox" id="dafGuideAuto">' +
          '<span class="daf-hint">每 15 分钟检查本房/我的图鉴（每周+永久），自动领取可领奖励（含陪伴印章）；每轮最多 5 个、间隔 3~6 秒防封</span></div>' +
        '<div class="daf-row"><label>自动购买中级鱼饵</label><input type="checkbox" id="dafAutoBuyBait">' +
          '<span class="daf-hint">库存不足时自动购买（赠送好运鱼钩礼物，1 个 = 中级鱼饵×100）并切换使用；鱼翅不足自动停止</span></div>' +
        '<div class="daf-row"><label>好运鱼钩礼物ID</label><input type="number" id="dafHookGiftId" min="1" max="9999999" value="25008">' +
          '<span class="daf-hint">现网抓包确认 giftId=25008（若斗鱼改版导致购买失败，改这里或开抓包学习手动买一次）</span></div>' +
        '<div class="daf-row"><label>每日购买鱼饵上限</label><input type="number" id="dafBuyCap" min="0" max="50" value="3">' +
          '<span class="daf-hint">0=不限；建议 1~5，防止误烧鱼翅</span></div>' +
        '<div class="daf-row"><label>星推荐每次探测房间数</label><input type="number" id="dafProbeLimit" min="1" max="30" value="12"></div>' +
        '<div class="daf-row"><label>每个红包最多尝试次数</label><input type="number" id="dafMaxAttempts" min="1" max="5" value="5"></div>' +
        '<div class="daf-row"><label>单次运行红包上限</label><input type="number" id="dafBagsPerRun" min="0" max="500" value="0">' +
          '<span class="daf-hint">0=不限；设 5 表示每次启动领 5 个就自动停（降低风控）</span></div>' +
        '<div class="daf-row"><label>今日红包数上限</label><input type="number" id="dafDailyBagCap" min="0" max="500" value="0">' +
          '<span class="daf-hint">0=不限；建议设 20-30 个</span></div>' +
        '<div class="daf-row"><label>领取时间随机抖动</label><input type="checkbox" id="dafJitter">' +
          '<span class="daf-hint">±15% 随机偏移，避免固定秒数请求（推荐开启）</span></div>' +
        '<div class="daf-row"><label>达到每日上限后</label><select id="dafDailyAction">' +
          '<option value="wait">休眠等待次日恢复</option><option value="stop">停止</option></select></div>' +
        '<div class="daf-row"><button id="dafSave" class="daf-btn">保存设置</button></div>' +
      '</div>' +
      '<div class="daf-view" data-view="log" style="display:none"><div class="daf-log" id="dafLog"></div></div>' +
      '</div>';
    document.body.appendChild(panel);
    makePanelDraggable();

    panel.querySelector('.daf-collapse').addEventListener('click', () => {
      const body = panel.querySelector('.daf-body');
      body.style.display = body.style.display === 'none' ? '' : 'none';
    });
    panel.querySelectorAll('.daf-tab').forEach((t) => {
      t.addEventListener('click', () => {
        panel.querySelectorAll('.daf-tab').forEach((x) => x.classList.remove('on'));
        t.classList.add('on');
        panel.querySelectorAll('.daf-view').forEach((v) => { v.style.display = 'none'; });
        const view = panel.querySelector('.daf-view[data-view="' + t.dataset.tab + '"]');
        if (view) view.style.display = '';
      });
    });

    panel.querySelector('#dafFishBtn').addEventListener('click', () => {
      if (state.fishingRunning) stopFishing(); else startFishing();
    });
    panel.querySelector('#dafGuideBtn').addEventListener('click', manualGuideCheck);
    panel.querySelector('#dafBuyBaitBtn').addEventListener('click', manualBuyBait);
    panel.querySelector('#dafStarBtn').addEventListener('click', () => {
      if (state.starRunning) stopStar(); else startStar();
    });
    panel.querySelector('#dafStarOnceBtn').addEventListener('click', startStarOnce);
    panel.querySelector('#dafSelftest').addEventListener('click', runSelfTest);
    panel.querySelector('#dafSave').addEventListener('click', saveSettingsFromUI);
    panel.querySelector('#dafCaptureView').addEventListener('click', viewCaptures);
    panel.querySelector('#dafCaptureClear').addEventListener('click', clearCaptures);
    panel.querySelector('#dafFishMode').addEventListener('change', () => { state.settings.fishing.mode = panel.querySelector('#dafFishMode').value; saveSettings(state.settings); });
    panel.querySelector('#dafRodPref').addEventListener('change', () => { state.settings.fishing.rodPref = panel.querySelector('#dafRodPref').value; saveSettings(state.settings); });
    panel.querySelector('#dafBaitPref').addEventListener('change', () => { state.settings.fishing.baitPref = panel.querySelector('#dafBaitPref').value; saveSettings(state.settings); });
    panel.querySelector('#dafCapture').addEventListener('change', () => { state.settings.capture = panel.querySelector('#dafCapture').checked; saveSettings(state.settings); });
    panel.querySelector('#dafCaptureAll').addEventListener('change', () => { state.settings.captureAll = panel.querySelector('#dafCaptureAll').checked; saveSettings(state.settings); });

    syncUIFromSettings();
    applyPanelVisibility();
  }

  function syncUIFromSettings() {
    if (!panel) return;
    const s = state.settings;
    setVal('dafFishMode', s.fishing.mode);
    setVal('dafRodPref', s.fishing.rodPref);
    setVal('dafBaitPref', s.fishing.baitPref);
    setVal('dafCapture', s.capture, true);
    setVal('dafCaptureAll', s.captureAll, true);
    setVal('dafProbeLimit', s.star.probeLimit);
    setVal('dafMaxAttempts', s.star.maxAttempts);
    setVal('dafDailyAction', s.star.dailyAction);
    setVal('dafAutoRoomFish', s.fishing.autoStartOnRoom, true);
    setVal('dafGuideAuto', s.fishing.guideAuto, true);
    setVal('dafAutoBuyBait', s.fishing.autoBuyBait, true);
    setVal('dafHookGiftId', s.fishing.hookGiftId);
    setVal('dafBuyCap', s.fishing.buyDailyCap);
    setVal('dafBagsPerRun', s.star.bagsPerRun);
    setVal('dafDailyBagCap', s.star.dailyBagCap);
    setVal('dafJitter', s.star.jitter, true);
  }
  function setVal(id, v, isCheck) {
    const n = panel && panel.querySelector('#' + id);
    if (!n) return;
    if (isCheck) n.checked = !!v;
    else n.value = v;
  }
  function saveSettingsFromUI() {
    const s = state.settings;
    s.capture = panel.querySelector('#dafCapture').checked;
    s.captureAll = panel.querySelector('#dafCaptureAll').checked;
    s.star.probeLimit = Math.min(30, Math.max(1, Number(panel.querySelector('#dafProbeLimit').value) || 12));
    s.star.maxAttempts = Math.min(5, Math.max(1, Number(panel.querySelector('#dafMaxAttempts').value) || 5));
    s.star.dailyAction = panel.querySelector('#dafDailyAction').value;
    s.fishing.autoStartOnRoom = panel.querySelector('#dafAutoRoomFish').checked;
    s.fishing.guideAuto = panel.querySelector('#dafGuideAuto').checked;
    s.fishing.autoBuyBait = panel.querySelector('#dafAutoBuyBait').checked;
    s.fishing.hookGiftId = Math.min(9999999, Math.max(1, Number(panel.querySelector('#dafHookGiftId').value) || 25008));
    s.fishing.buyDailyCap = Math.min(50, Math.max(0, Number(panel.querySelector('#dafBuyCap').value) || 0));
    s.star.bagsPerRun = Math.min(500, Math.max(0, Number(panel.querySelector('#dafBagsPerRun').value) || 0));
    s.star.dailyBagCap = Math.min(500, Math.max(0, Number(panel.querySelector('#dafDailyBagCap').value) || 0));
    s.star.jitter = panel.querySelector('#dafJitter').checked;
    if (s.fishing.autoBuyBait) state.buyStopped = false; // 重新开启时重置“已停止购买”状态
    saveSettings(s);
    log('[设置] 已保存');
  }
  function updateButtons() {
    if (!panel) return;
    const fb = panel.querySelector('#dafFishBtn');
    const sb = panel.querySelector('#dafStarBtn');
    if (fb) fb.textContent = state.fishingRunning ? '停止自动钓鱼' : '启动自动钓鱼';
    if (sb) sb.textContent = state.starRunning ? '停止星推荐自动领取' : '启动星推荐自动领取';
    const fs = panel.querySelector('#dafFishCasts'); if (fs) fs.textContent = stats.fish.casts;
    const fc = panel.querySelector('#dafFishCount'); if (fc) fc.textContent = stats.fish.count;
    const fw = panel.querySelector('#dafFishWeight'); if (fw) fw.textContent = stats.fish.weight;
    const sbg = panel.querySelector('#dafStarBags'); if (sbg) sbg.textContent = stats.star.bags;
    const sc = panel.querySelector('#dafStarCoins'); if (sc) sc.textContent = stats.star.coins;
    const sl = panel.querySelector('#dafStarLight'); if (sl) sl.textContent = stats.star.starlight;
  }
  function renderLog() {
    if (!panel) return;
    const box = panel.querySelector('#dafLog');
    if (!box) return;
    box.innerHTML = '';
    for (const l of logBuf.slice(-100).reverse()) {
      const d = el('div', 'daf-logline ' + l.type, l.t + ' ' + l.m);
      box.appendChild(d);
    }
  }

  GM_addStyle(
    '.daf-panel{position:fixed;right:16px;bottom:16px;width:340px;max-height:70vh;background:#171a21;color:#e8e8e8;border-radius:10px;box-shadow:0 8px 30px rgba(0,0,0,.5);z-index:2147483000;font:13px/1.5 "Microsoft YaHei",sans-serif;overflow:hidden;display:flex;flex-direction:column}' +
    '.daf-head{display:flex;justify-content:space-between;align-items:center;padding:10px 12px;background:#20242e;cursor:default}' +
    '.daf-title{font-weight:600}' +
    '.daf-collapse{cursor:pointer;padding:0 6px;color:#9aa0aa}' +
    '.daf-tabs{display:flex;background:#20242e;border-bottom:1px solid #2c313c}' +
    '.daf-tab{flex:1;background:transparent;border:none;color:#9aa0aa;padding:8px 0;cursor:pointer;font-size:13px}' +
    '.daf-tab.on{color:#ff7800;border-bottom:2px solid #ff7800}' +
    '.daf-body{overflow:auto;padding:10px 12px;max-height:52vh}' +
    '.daf-row{margin:8px 0;display:flex;align-items:center;gap:8px;flex-wrap:wrap}' +
    '.daf-row label{min-width:110px;color:#9aa0aa}' +
    '.daf-btn{background:#ff7800;border:none;color:#fff;padding:8px 14px;border-radius:6px;cursor:pointer;font-size:13px}' +
    '.daf-btn:hover{background:#ff9233}' +
    '.daf-btn.ghost{background:#2c313c;color:#cfd3da}' +
    'select,input[type=number]{background:#20242e;color:#e8e8e8;border:1px solid #3a4050;border-radius:4px;padding:4px 6px;font-size:12px}' +
    '.daf-tip{color:#9aa0aa;font-size:12px;margin:6px 0}' +
    '.daf-tip.warn{color:#e6a23c}' +
    '.daf-hint{color:#6f7683;font-size:11px;flex-basis:100%}' +
    '.daf-stats{margin:8px 0;font-size:12px;color:#cfd3da}' +
    '.daf-stats b{color:#ff7800}' +
    '.daf-log{font-size:11px;max-height:40vh;overflow:auto}' +
    '.daf-logline{padding:3px 0;border-bottom:1px dashed #2c313c;word-break:break-all}' +
    '.daf-logline.success{color:#67c23a}.daf-logline.error{color:#f56c6c}.daf-logline.warn{color:#e6a23c}' +
    '.daf-entry-icon{width:34px;height:34px;box-sizing:border-box;display:inline-flex;align-items:center;justify-content:center;border-radius:50%;background:rgba(255,120,0,.14);border:1px solid rgba(255,120,0,.55);cursor:pointer;transition:transform .15s ease,background .15s ease;vertical-align:middle;margin-left:6px}' +
    '.daf-entry-icon:hover{transform:scale(1.12);background:rgba(255,120,0,.3)}' +
    '.daf-entry-icon.fixed{position:fixed;right:150px;bottom:34px;z-index:2147482999;background:#20242e;border-color:#ff7800;box-shadow:0 4px 16px rgba(0,0,0,.5)}' +
    '.daf-toast-wrap{position:fixed;left:16px;bottom:150px;z-index:2147483001;display:flex;flex-direction:column;gap:8px;width:300px;pointer-events:none}' +
    '.daf-toast{pointer-events:auto;position:relative;overflow:hidden;background:rgba(23,26,33,.95);color:#e8e8e8;border-left:3px solid #67c23a;border-radius:8px;box-shadow:0 6px 20px rgba(0,0,0,.45);padding:8px 10px 8px;font:12px/1.5 "Microsoft YaHei",sans-serif}' +
    '.daf-toast.error{border-left-color:#f56c6c}.daf-toast.warn{border-left-color:#e6a23c}' +
    '.daf-toast-head{display:flex;justify-content:space-between;align-items:center;gap:8px}' +
    '.daf-toast-title{font-weight:600;color:#ffb347}' +
    '.daf-toast-x{cursor:pointer;color:#9aa0aa;padding:0 4px;font-size:12px}' +
    '.daf-toast-x:hover{color:#fff}' +
    '.daf-toast-body{margin-top:2px;color:#cfd3da;word-break:break-all}' +
    '.daf-toast-bar{position:absolute;left:0;bottom:0;height:2px;width:100%;background:#67c23a;transform-origin:left center}' +
    '.daf-toast.error .daf-toast-bar{background:#f56c6c}.daf-toast.warn .daf-toast-bar{background:#e6a23c}'
  );

  /* ==========================================================================
   * 工作标签页安全自关（防止控制页关闭后残留）
   * ======================================================================== */
  function initWorkerSafety() {
    const myRid = getRoomId();
    const started = Date.now();
    const MAX_LIFE = 20 * 60 * 1000;

    // 工作直播间：自动暂停视频播放（省资源，不影响服务端领取上下文）
    const pauseAll = () => {
      try {
        const vids = document.querySelectorAll('video');
        for (const v of Array.from(vids)) {
          try { v.pause(); v.muted = true; } catch (e) {}
        }
      } catch (e) {}
    };
    try {
      document.addEventListener('play', (ev) => {
        const v = ev && ev.target;
        if (v && String(v.tagName) === 'VIDEO') {
          try { v.pause(); v.muted = true; } catch (e) {}
        }
      }, true);
    } catch (e) {}
    const pv = setInterval(pauseAll, 1500);
    setTimeout(() => { try { clearInterval(pv); } catch (e) {} }, 10 * 60 * 1000);
    pauseAll();

    // 工作页领取通道：执行控制页下发的领取指令（与控制页双通道，谁先成功算谁，提高领取成功率）
    let workerClaimBusy = false;
    const claimLoop = async () => {
      if (workerClaimBusy) return;
      let cmd = null;
      try { cmd = GM_getValue(K.CLAIM_CMD, null); } catch (e) {}
      if (!cmd || String(cmd.rid) !== myRid) return;
      workerClaimBusy = true;
      try {
        // 工作页比控制页稍早尝试（×0.8），最多 3 次、间隔 ≥10 秒
        const offs = snatchOffsets(Number(cmd.waitSec) || 90).slice(0, 3).map((ms) => Math.round(ms * 0.8));
        const openedAt = Number(cmd.openedAt) || Date.now();
        let last = 0;
        for (const off of offs) {
          const target = Math.max(openedAt + off, last + 10000);
          while (Date.now() < target) {
            let sig = null;
            try { sig = GM_getValue(K.CLOSE_SIG, null); } catch (e) {}
            if (sig && String(sig.rid) === myRid) return; // 已被控制页关闭
            await sleep(1000);
          }
          last = Date.now();
          try {
            const resp = await doSnatch({ rid: String(cmd.rid), id: cmd.id, code: cmd.code });
            const j = resp.json;
            const err = j ? Number(j.error) : -999;
            if (err === 0) {
              GM_setValue(K.CLAIM_RES, { rid: String(cmd.rid), id: cmd.id, result: 'success', prizes: (j.data && j.data.prizeList) || [], ts: Date.now() });
              console.log('[bangbang-auto][工作页] 领取成功，已通知控制页');
              return;
            }
            if (err === 12001 || err === -1) {
              GM_setValue(K.CLAIM_RES, { rid: String(cmd.rid), id: cmd.id, result: err === 12001 ? '12001' : 'limit', ts: Date.now() });
              return;
            }
            if (err === 12006) continue;
          } catch (e) {
            console.log('[bangbang-auto][工作页] 领取请求异常:', e && e.message);
          }
        }
      } finally {
        workerClaimBusy = false;
      }
    };
    setInterval(claimLoop, 3000);

    const tryClose = () => {
      try { window.close(); } catch (e) {}
      // 浏览器可能拒绝 window.close()（扩展打开的后台页），兜底跳空白页释放直播间资源
      setTimeout(() => {
        try {
          if (!window.closed && document.visibilityState !== undefined) location.replace('about:blank');
        } catch (e) {}
      }, 800);
    };
    const iv = setInterval(() => {
      let sig = null;
      try { sig = GM_getValue(K.CLOSE_SIG, null); } catch (e) {}
      if (sig && sig.rid && String(sig.rid) === myRid) {
        tryClose();
        clearInterval(iv);
      }
      if (Date.now() - started > MAX_LIFE) {
        tryClose();
        clearInterval(iv);
      }
    }, 5000);
  }

  /* ==========================================================================
   * 初始化
   * ======================================================================== */
  function registerMenus() {
    if (typeof GM_registerMenuCommand !== 'function') return;
    try {
      GM_registerMenuCommand('bangbang-auto：打开面板', () => {
        state.settings.panelOpen = true; saveSettings(state.settings);
        buildPanel(); applyPanelVisibility();
      });
      GM_registerMenuCommand('bangbang-auto：启动/停止 自动钓鱼', () => { state.fishingRunning ? stopFishing() : startFishing(); buildPanel(); });
      GM_registerMenuCommand('bangbang-auto：立即检查图鉴并领取', () => manualGuideCheck());
      GM_registerMenuCommand('bangbang-auto：立即购买中级鱼饵', () => manualBuyBait());
      GM_registerMenuCommand('bangbang-auto：启动/停止 星推荐领取', () => { state.starRunning ? stopStar() : startStar(); buildPanel(); });
      GM_registerMenuCommand('bangbang-auto：星推荐领取一次', () => { if (state.starRunning) stopStar(); else startStarOnce(); buildPanel(); });
      GM_registerMenuCommand('bangbang-auto：验证数据抓取', runSelfTest);
    } catch (e) {}
  }

  function boot() {
    if (isWorkerTab()) {
      initWorkerSafety();
      return;
    }
    // 钓鱼页：只保留抓包学习与商城商品采集（不显示面板、不自动钓鱼），所有操作都在直播间窗口完成
    if (isFishPage()) {
      installCaptureHook();
      scrapeShopItems();
      setInterval(scrapeShopItems, 3000);
      return;
    }
    // 仅在直播间顶层页面运行；其他页面（个人中心等）不初始化
    if (!isTopWindow()) return;
    installCaptureHook();
    registerMenus();
    buildPanel();
    updateButtons();
    log('bangbang-auto 已加载。直播间自动钓鱼：' + (state.settings.fishing.autoStartOnRoom ? '是' : '否') +
        '；建议先用「验证数据抓取」按钮做一次自检');
    injectEntryIcon();
    // 页面重绘可能清掉入口图标：低频补回（getElementById 开销极小）
    setInterval(injectEntryIcon, 5000);
    if (state.settings.fishing.autoStartOnRoom) {
      // 等真实房间号解析出来再启动（靓号房间可能延迟几秒）
      let tries = 0;
      const t = setInterval(() => {
        tries += 1;
        if (getRoomId() || tries >= 6) {
          clearInterval(t);
          if (getRoomId() && !state.fishingRunning) startFishing();
        }
      }, 2000);
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();
