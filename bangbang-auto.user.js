// ==UserScript==
// @name         邦邦的乱炖锅
// @namespace    local.bangbang.auto
// @version      0.5.18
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

  const SCRIPT_NAME = '邦邦的乱炖锅';
  const SCRIPT_VER = '0.5.18';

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
  /* 多直播间并发：领取指令/结果/关闭信号均按房间号分键 */
  const claimCmdKey = (rid) => K.CLAIM_CMD + '_' + rid;
  const claimResKey = (rid) => K.CLAIM_RES + '_' + rid;
  const closeSigKey = (rid) => K.CLOSE_SIG + '_' + rid;
  const DEF_SETTINGS = {
    fishing: { autoStart: true, autoStartOnRoom: true, mode: 'all', pollMs: 1500,
               rodPref: 'best', baitPref: 'best',
               rodChoice: '', baitChoice: '', rodOptions: [], baitOptions: [],
               guideAuto: false, guideIntervalMs: 15 * 60 * 1000,
               autoBuyBait: false, buyDailyCap: 3, midBaitId: 2, hookGiftId: 25008 },
    star: { autoStart: false, probeLimit: 12, maxAttempts: 5, prewarmMs: 4000,
            idlePollMs: 45000, dailyAction: 'wait', notifyOnClaim: false,
            bagsPerRun: 0, dailyBagCap: 0, jitter: true, minCoins: 10000,
            roomGapMin: 3000, roomGapMax: 8000, adaptivePollMs: 15000, maxWorkers: 5 },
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
  function getCcnSync() {
    const c = readCookie('acf_ccn');
    if (c && c !== '1') return c;
    // 兜底：从页面内嵌脚本里提取真实 ccn（直播间页面常内嵌 ctn/acf_ccn/ccn 赋值）
    try {
      const src = Array.from(document.scripts || []).map((s) => s.textContent || '').join('\n');
      const m = src.match(/(?:ctn|acf_ccn|ccn)\s*[:=]\s*["']?([0-9a-fA-F]{16,64})["']?/);
      if (m) return m[1];
    } catch (e) {}
    return c || '1';
  }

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
  /* 仅直播间页面（https://www.douyu.com/<房间号> 及 /beta/、/topic/ 等房间页变体） */
  const isRoomPage = () => {
    const p = location.pathname;
    if (/^\/(\d{3,})(?:\/|$)/.test(p)) return true;
    if (p.indexOf('/beta/') === 0) return true;
    if (p.indexOf('/topic/') === 0 && p.indexOf('/topic/h5') !== 0) return true;
    return false;
  };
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
    console.log('[' + SCRIPT_NAME + ']', msg);
    renderLog();
    if (type === 'success' && state.settings.star.notifyOnClaim &&
        typeof GM_notification !== 'undefined') {
      try { GM_notification({ title: SCRIPT_NAME, text: String(msg), timeout: 5000 }); } catch (e) {}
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
  /* 钓鱼写操作带上当前房间的 Referer（与官方前端一致，减少被风控拒绝的概率） */
  const formHeadersFor = (rid) => Object.assign({}, FORM_H, { Referer: 'https://www.douyu.com/' + (rid || '') });

  function maskToken(t) {
    t = String(t || '');
    if (t.length > 8) return t.slice(0, 4) + '…' + t.slice(-4);
    return t || '空';
  }
  /* csrf 校验失败的判定：HTTP 403，或响应为 Forbidden/csrf 字样 */
  function isCsrfFail(r) {
    if (!r) return false;
    if (Number(r.status) === 403) return true;
    const j = r.json;
    if (j && (String(j.error) === 'Forbidden' || /csrf|forbidden/i.test(String(j.message || '')))) return true;
    return false;
  }
  /* 清除被其他插件写入的占位令牌 acf_ccn=1（它会挡住斗鱼下发真实令牌） */
  function clearCcnCookie() {
    try {
      document.cookie = 'acf_ccn=; path=/; expires=Thu, 01 Jan 1970 00:00:00 GMT';
      document.cookie = 'acf_ccn=; path=/; domain=.douyu.com; expires=Thu, 01 Jan 1970 00:00:00 GMT';
    } catch (e) {}
  }

  /* 启动钓鱼前确保 acf_ccn 有效（缺失/为占位值 1 时依次尝试补发） */
  async function ensureCcnFresh() {
    let cur = getCcnSync();
    if (cur && cur !== '1') return cur;
    // 占位值 1（多半是斗鱼助手/DouyuEx 的兜底写进去的）：先删掉，否则服务器不会再下发真令牌
    if (readCookie('acf_ccn') === '1' || !readCookie('acf_ccn')) {
      clearCcnCookie();
    }
    const rid = getRoomId() || '9999';
    // 1) 钓鱼场“进入”请求（homePage?opt=0，带钓鱼页 Referer），官方钓鱼页靠它下发 acf_ccn
    try {
      await pageFetch(CFG.HOMEPAGE + '?rid=' + rid + '&opt=0', { headers: { Referer: 'https://www.douyu.com/pages/fish-act/mine?rid=' + rid } });
    } catch (e) {}
    cur = getCcnSync();
    if (!cur || cur === '1') {
      // 2) 通用 CSRF 补发接口
      try { await pageFetch(CFG.CSRF_COOKIE); } catch (e) {}
      cur = getCcnSync();
    }
    if (!cur || cur === '1') {
      // 3) 最后手段：后台打开一次钓鱼页面，让页面自身完成令牌下发，随后轮询等令牌
      if (Date.now() - state.lastTokenTabAt >= 5 * 60 * 1000) {
        state.lastTokenTabAt = Date.now();
        log('[钓鱼] 已清除占位令牌，后台打开一次钓鱼页面补发真实令牌…', 'info');
        const url = 'https://www.douyu.com/pages/fish-act/mine?rid=' + rid + '&daf_worker=1';
        try {
          if (typeof GM_openInTab === 'function') GM_openInTab(url, { active: false, setParent: true });
          else window.open(url, '_blank');
        } catch (e) {}
        // 让工作页 40 秒后自关（关闭信号带未来时间戳）
        try { GM_setValue(closeSigKey(rid), { rid: rid, ts: Date.now() + 40000 }); } catch (e) {}
        // 每 3 秒轮询一次，最多 35 秒；期间若再出现占位值 1 则再次清除
        for (let i = 0; i < 12; i++) {
          await sleep(3000);
          if (readCookie('acf_ccn') === '1') clearCcnCookie();
          cur = getCcnSync();
          if (cur && cur !== '1') break;
        }
      }
    }
    if (cur && cur !== '1') {
      log('[钓鱼] 已获取有效登录令牌（ctn=' + maskToken(cur) + '）', 'success');
    } else {
      log('[钓鱼] 未获取到有效登录令牌（acf_ccn 缺失）。诊断：acf_uid=' + (readCookie('acf_uid') ? '有' : '无') +
          '，acf_ct=' + (readCookie('acf_ct') ? '有' : '无') + '，acf_ccn=' + (readCookie('acf_ccn') ? maskToken(readCookie('acf_ccn')) : '无') +
          '。请手动打开一次钓鱼页面或重新登录斗鱼', 'warn');
    }
    return cur || '1';
  }
  /* 带 csrf 自动刷新的 POST：令牌失效（403/csrf auth failed）时补发令牌并重试一次 */
  async function postWithCsrfRetry(url, makeBody, rid) {
    let body = makeBody();
    let r = await pageFetch(url, { method: 'POST', headers: formHeadersFor(rid), body });
    if (isCsrfFail(r)) {
      log('[钓鱼] 请求被拒（csrf auth failed，当前 ctn=' + maskToken(getCcnSync()) + '），尝试补发登录令牌后重试一次', 'warn');
      await ensureCcnFresh();
      body = makeBody(); // 重新读取补发后的令牌
      r = await pageFetch(url, { method: 'POST', headers: formHeadersFor(rid), body });
    }
    return r;
  }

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
   * 抓包学习模式（用于学习鱼竿/鱼饵/图鉴/购买接口）
   * ======================================================================== */
  let captureInstalled = false;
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
    starRunning: false,
    starOneShot: false,
    starSessionBags: 0,
    starDoneBags: new Set(),
    starRecentRooms: new Map(),
    riskHits: [],
    workers: new Map(),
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
    bootAt: 0,
    castBackoffUntil: 0,
    forbidWarned: false,
    itemOptsLogged: false,
    rodTryAt: 0,
    rodWarned: false,
    lastTokenTabAt: 0,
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
   * 跨窗口互斥锁：同一房间的钓鱼 / 星推荐只允许一个窗口运行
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
      return o.tab === myTabId;
    }
    try { GM_setValue(lockKeyOf(k), { t: now, tab: myTabId }); } catch (e) { return true; }
    const o2 = readLock(k);
    return !!(o2 && o2.tab === myTabId);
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
    const now = new Date();
    const h = now.getHours(), m = now.getMinutes();
    return (h >= 12 && m < 30) || (h === 0 && m < 30);
  }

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
    return list[list.length - 1];
  }

  /* 鱼饵 id → 名称映射（现网 baits 条目只有 id；来自活动配置：53=入门鱼饵 54=中级鱼饵 55=高级鱼饵） */
  const BAIT_NAMES = { 1: '入门鱼饵', 2: '中级鱼饵', 3: '高级鱼饵' };
  /* 鱼竿 id → 名称映射（活动配置 awardType 51） */
  const ROD_NAMES = { 1: '大葱鱼竿', 2: '咸鱼竿', 3: '青竹鱼竿', 4: '红木鱼竿', 5: '螺骨溪流竿', 6: '疾风路亚竿', 7: '怒涛海钓竿', 8: '龙纹台钓竿' };

  function itemName(it) { return (it && (it.name || it.title)) || (it && it.id) || ''; }
  function baitName(b) {
    if (!b) return '';
    const n = b.name || b.title || b.baitName || '';
    if (n) return String(n);
    const mapped = BAIT_NAMES[Number(b.id)];
    return mapped || String(b.id);
  }
  function rodName(r) {
    if (!r) return '';
    const n = r.name || r.title || r.rodName || '';
    if (n) return String(n);
    const mapped = ROD_NAMES[Number(r.id != null ? r.id : r.rodId)];
    return mapped || ('鱼竿' + (r.id != null ? r.id : r.rodId));
  }

  function getBaits(data) {
    if (!data) return null;
    const keys = ['baits', 'baitList', 'gears', 'gearList', 'tackle', 'fishGear', 'fishGearList'];
    for (const k of keys) {
      if (Array.isArray(data[k]) && data[k].length) return data[k];
    }
    return Array.isArray(data.baits) ? data.baits : null;
  }
  function getRods(data) {
    if (!data) return null;
    return Array.isArray(data.rods) ? data.rods : (Array.isArray(data.rodList) ? data.rodList : null);
  }

  /* 把首页数据里的鱼竿/鱼饵清单同步成设置里的具体选项（名称+ID），供下拉框选择 */
  function refreshItemOptions(data) {
    const rods = getRods(data) || [];
    const baits = getBaits(data) || [];
    const rodOpts = rods
      .map((r) => ({ id: String(r.id != null ? r.id : r.rodId), name: rodName(r) }))
      .filter((o) => o.id && o.id !== 'undefined');
    const baitOpts = baits
      .map((b) => ({ id: String(b.id != null ? b.id : b.baitId), name: baitName(b) }))
      .filter((o) => o.id && o.id !== 'undefined');
    let changed = false;
    if (rodOpts.length && JSON.stringify(rodOpts) !== JSON.stringify(state.settings.fishing.rodOptions)) {
      state.settings.fishing.rodOptions = rodOpts;
      changed = true;
    }
    if (baitOpts.length && JSON.stringify(baitOpts) !== JSON.stringify(state.settings.fishing.baitOptions)) {
      state.settings.fishing.baitOptions = baitOpts;
      changed = true;
    }
    if (changed) {
      saveSettings(state.settings);
      refreshChoiceSelects();
    }
  }
  function refreshChoiceSelects() {
    if (!panel) return;
    const fill = (selId, opts, choiceKey, extra) => {
      const sel = panel.querySelector('#' + selId);
      if (!sel) return;
      const current = String(state.settings.fishing[choiceKey] || '');
      let html = '<option value="">自动选择</option>';
      if (extra) html += extra;
      for (const o of opts) {
        html += '<option value="' + String(o.id).replace(/"/g, '') + '"' +
          (current === o.id ? ' selected' : '') + '>' + (o.name || o.id) + '（ID:' + o.id + '）</option>';
      }
      sel.innerHTML = html;
    };
    fill('dafRodChoice', state.settings.fishing.rodOptions, 'rodChoice',
      '<option value="__default__"' + (String(state.settings.fishing.rodChoice || '') === '__default__' ? ' selected' : '') + '>使用默认鱼竿（不切换）</option>');
    fill('dafBaitChoice', state.settings.fishing.baitOptions, 'baitChoice');
  }

  /* 主动拉取首页数据，填充鱼竿/鱼饵下拉（不依赖钓鱼是否运行） */
  async function loadItemOptions() {
    const rid = getRoomId();
    if (!rid) return;
    try {
      const r = await pageFetch(CFG.HOMEPAGE + '?rid=' + rid + '&opt=1');
      const d = r.json && Number(r.json.error) === 0 ? r.json.data : null;
      if (!d) return;
      refreshItemOptions(d);
      refreshChoiceSelects();
      if (!state.itemOptsLogged && (state.settings.fishing.rodOptions.length || state.settings.fishing.baitOptions.length)) {
        state.itemOptsLogged = true;
        log('[钓鱼] 鱼竿列表: ' + (state.settings.fishing.rodOptions.map((o) => o.name + '(' + o.id + ')').join('、') || '无'), 'info');
        log('[钓鱼] 鱼饵列表: ' + (state.settings.fishing.baitOptions.map((o) => o.name + '(' + o.id + ')').join('、') || '无'), 'info');
      }
    } catch (e) {}
  }
  function baitStockInfo(b) {
    for (const k of ['cnt', 'num', 'count', 'remain', 'stock', 'left', 'amount', 'baitNum', 'remainNum', 'total', 'quantity']) {
      if (!b || b[k] === undefined || b[k] === null || b[k] === '') continue;
      const v = Number(b[k]);
      if (Number.isFinite(v)) return { value: v, known: true };
    }
    return { value: 0, known: false };
  }
  function baitStock(b) { return baitStockInfo(b).value; }

  function findShopItem(data, nameRe) {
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
        try {
          log('[钓鱼] 鱼饵条目原始结构: ' + JSON.stringify(baits.slice(0, 3)).slice(0, 600), 'warn');
        } catch (e) {}
      } else {
        log('[钓鱼] 未在常见字段中找到鱼饵列表（baits/gears 等）', 'warn');
      }
    } catch (e) {}
  }

  async function useRod(rod) {
    let tpl = null;
    try { tpl = GM_getValue(K.LEARN_ROD, null); } catch (e) {}
    const rid = getRoomId();
    const r = await postWithCsrfRetry(CFG.USEROD, () => {
      if (tpl && tpl.body) return buildReplayBody(tpl, rid, rod.id != null ? rod.id : rod.rodId);
      return new URLSearchParams({ ctn: getCcnSync(), rid: rid, rodId: String(rod.id != null ? rod.id : rod.rodId) }).toString();
    }, rid);
    const j = r.json;
    if (j && Number(j.error) === 0) {
      log('[钓鱼] 已切换鱼竿: ' + rodName(rod));
      return true;
    }
    log('[钓鱼] 切换鱼竿失败: ' + (j ? JSON.stringify(j) : r.error || '无响应'), 'warn');
    return false;
  }

  async function useBait(bait) {
    const rid = getRoomId();
    let tpl = null;
    try { tpl = GM_getValue(K.LEARN_BAIT, null); } catch (e) {}
    let url = CFG.CHANGEBAIT;
    if (tpl && tpl.body) url = tpl.url || CFG.CHANGEBAIT;
    const r = await postWithCsrfRetry(url, () => {
      if (tpl && tpl.body) return buildReplayBody(tpl, rid, bait.id != null ? bait.id : bait.baitId);
      return new URLSearchParams({ ctn: getCcnSync(), rid: rid, baitId: String(bait.id != null ? bait.id : bait.baitId) }).toString();
    }, rid);
    if (r.json && Number(r.json.error) === 0) {
      log('[钓鱼] 已切换鱼饵: ' + baitName(bait));
      return true;
    }
    if (r.json) log('[钓鱼] 切换鱼饵失败: ' + JSON.stringify(r.json), 'warn');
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

  async function ensureBait(data) {
    const baits = getBaits(data);
    if (!baits || !baits.length) return null;
    // 用户指定了具体鱼饵类型：直接用该鱼饵（切换失败也返回目标，抛竿会带正确 baitId）
    const choice = String(state.settings.fishing.baitChoice || '');
    if (choice) {
      const want = baits.find((b) => String(b.id != null ? b.id : b.baitId) === choice);
      if (want) {
        if (!want.inUse) {
          log('[钓鱼] 使用指定鱼饵: ' + baitName(want));
          const ok = await useBait(want);
          if (!ok && !state.baitWarned) {
            state.baitWarned = true;
            log('[钓鱼] 指定鱼饵切换失败，仍将按该鱼饵抛竿（若报错请检查鱼饵库存）', 'warn');
          }
        }
        return want;
      }
      log('[钓鱼] 未找到指定鱼饵（ID:' + choice + '），改用自动选择', 'warn');
    }
    const inUse = baits.find((b) => b && b.inUse);
    if (inUse) return inUse;
    const want = pickItem(baits, state.settings.fishing.baitPref);
    if (!want) return null;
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
    const rid = getRoomId();
    const r2 = await pageFetch(CFG.HOMEPAGE + '?rid=' + rid + '&opt=1');
    const d2 = r2.json && Number(r2.json.error) === 0 ? r2.json.data : null;
    const baits2 = getBaits(d2);
    const nowInUse = baits2 && baits2.find((b) => b && b.inUse);
    if (nowInUse) { state.baitWarned = false; log('[钓鱼] 鱼饵已切换: ' + baitName(nowInUse), 'success'); return nowInUse; }
    log('[钓鱼] 服务端尚未回显鱼饵使用状态，按已切换处理并尝试抛竿', 'warn');
    return want;
  }

  async function ensureRod(data) {
    // 「使用默认鱼竿」：完全不管理鱼竿（不切换、不自动选择），保持当前装备不变
    if (String(state.settings.fishing.rodChoice || '') === '__default__') return;
    const rods = getRods(data);
    if (!rods || !rods.length) return;
    const f = data.fishing || {};
    const stat = Number(f.stat);
    const inUse = rods.find((r) => r && (r.inUse || r.using));
    const choice = String(state.settings.fishing.rodChoice || '');
    if (choice) {
      const want = rods.find((r) => String(r.id != null ? r.id : r.rodId) === choice);
      if (want) {
        const curId = inUse ? String(inUse.id != null ? inUse.id : inUse.rodId) : '';
        if (curId === choice) return; // 已是目标鱼竿
        // 装备使用中（钓鱼中/刚收杆/风控退避）不能切换：等安全窗口（stat=0 空闲时）再自动切换
        const canSwitch = stat === 0 && Date.now() >= state.castBackoffUntil && Date.now() - state.lastReelAt >= 3000;
        if (!canSwitch) {
          if (!state.rodWarned) {
            state.rodWarned = true;
            log('[钓鱼] 鱼竿将切换为「' + rodName(want) + '」，等本次钓鱼结束后自动切换', 'info');
          }
          return;
        }
        if (Date.now() - state.rodTryAt < 10000) return; // 限频：安全窗口内最多 10 秒尝试一次
        state.rodTryAt = Date.now();
        log('[钓鱼] 切换鱼竿: ' + rodName(want));
        const ok = await useRod(want);
        if (ok) state.rodWarned = false;
        return;
      }
      log('[钓鱼] 未找到指定鱼竿（ID:' + choice + '），改用自动选择', 'warn');
    }
    if (inUse) return;
    if (state.rodTried) return;
    const canSwitch = stat === 0 && Date.now() >= state.castBackoffUntil;
    if (!canSwitch) return;
    state.rodTried = true;
    const want = pickItem(rods, state.settings.fishing.rodPref);
    if (!want) return;
    log('[钓鱼] 当前无使用中的鱼竿，尝试自动选择: ' + rodName(want));
    const ok = await useRod(want);
    if (!ok) {
      log('[钓鱼] 自动选择鱼竿失败。建议开启「抓包学习」后手动切换一次鱼竿', 'warn');
    }
  }

  /* ==========================================================================
   * 鱼饵购买：赠送“好运鱼钩”礼物（1 个 = 中级鱼饵×100）
   * ======================================================================== */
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
    if (tpl && tpl.body) {
      const code = mid.code || mid.index || mid.id;
      const body = buildReplayBody(tpl, rid, code);
      const r = await pageFetch(tpl.url, { method: 'POST', headers: FORM_H, body });
      const res = handleBuyResponse(r);
      if (res.ok || res.fins) return res;
      log('[鱼饵购买] 学习模板购买失败，改走好运鱼钩赠送通道', 'warn');
    }
    const bizExt = JSON.stringify({ type: 'fishingBait', bizId: bizId });
    const giftBody = new URLSearchParams({
      giftId: String(giftId), giftCount: '1', roomId: rid, bizExt: bizExt, skinId: '0',
    }).toString();
    log('[鱼饵购买] 通过赠送好运鱼钩购买（giftId=' + giftId + '，1 个 = 中级鱼饵×100）');
    const gr = await pageFetch(CFG.GIFT_DONATE, { method: 'POST', headers: FORM_H, body: giftBody });
    const gres = handleBuyResponse(gr);
    if (gres.ok || gres.fins || gres.noJson) return gres;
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
      if (!mid.inUse) await useBait(mid);
      if (manual) log('[鱼饵购买] 当前中级鱼饵库存 ' + stockInfo.value + '，无需购买，已确保使用中');
      return;
    }
    if (!stockInfo.known && !demand && !manual) {
      if (!state.buyWarnedOnce) {
        state.buyWarnedOnce = true;
        log('[鱼饵购买] 库存字段未知，暂不预购；抛竿若返回“鱼饵不足”会自动触发购买', 'warn');
      }
      return;
    }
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

  async function manualBuyBait() {
    const rid = getRoomId();
    if (!rid) { log('[鱼饵购买] 未识别到房间号（rid）', 'warn'); return; }
    log('[鱼饵购买] 手动检查并购买中级鱼饵…');
    const r = await pageFetch(CFG.HOMEPAGE + '?rid=' + rid + '&opt=1');
    const d = r.json && Number(r.json.error) === 0 ? r.json.data : null;
    if (!d) { log('[鱼饵购买] 获取钓鱼首页失败: ' + (r.json ? (r.json.msg || r.json.error) : '无响应'), 'error'); return; }
    logHomePageShape(d);
    state.buyStopped = false;
    await ensureMidBait(d, true);
  }

  async function manualGuideCheck() {
    log('[图鉴] 手动检查图鉴奖励…');
    await guideCheck();
  }

  /* ==========================================================================
   * 收杆 / 抛竿
   * ======================================================================== */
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
    const r = await postWithCsrfRetry(CFG.REELIN, () => new URLSearchParams({ ctn: getCcnSync(), rid: rid }).toString(), rid);
    const j = r.json;
    if (!j) {
      if (r.status === 403 || /forbidden/i.test(String(r.error || ''))) {
        state.castBackoffUntil = Date.now() + 20000;
        try { await ensureCcnFresh(); } catch (e) {}
        log('[钓鱼] 收杆被拒绝(HTTP 403)，已尝试补发登录令牌，暂停 20 秒后自动重试', 'warn');
      } else {
        log('[钓鱼] 收杆接口无响应: ' + (r.error || ('HTTP ' + r.status)), 'error');
      }
      return false;
    }
    if (String(j.error) === 'Forbidden' || /forbidden/i.test(String(j.error))) {
      state.castBackoffUntil = Date.now() + 20000;
      if (!state.forbidWarned) {
        state.forbidWarned = true;
        log('[钓鱼] 收杆被风控拒绝（error=Forbidden）：已尝试补发登录令牌，20 秒后自动重试', 'warn');
      }
      try { await ensureCcnFresh(); } catch (e) {}
      return false;
    }
    if (Number(j.error) !== 0) {
      const r2 = await pageFetch(CFG.HOMEPAGE + '?rid=' + rid + '&opt=1');
      const d2 = r2.json && Number(r2.json.error) === 0 ? r2.json.data : null;
      if (d2 && d2.fishing && Number(d2.fishing.stat) === 0) {
        state.fishingNow.end = 0;
        state.lastReelAt = Date.now();
        log('[钓鱼] 收杆完成（服务端已复位）');
        return true;
      }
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

  async function castFish(data) {
    logHomePageShape(data);
    const bait = await ensureBait(data);
    if (!bait) return;
    const rid = getRoomId();
    const r = await postWithCsrfRetry(CFG.FISHING, () =>
      new URLSearchParams({ ctn: getCcnSync(), rid: rid, baitId: String(bait.id != null ? bait.id : bait.baitId), ver: '1.1' }).toString(), rid);
    const j = r.json;
    if (!j) {
      if (r.status === 403 || /forbidden/i.test(String(r.error || ''))) {
        state.castBackoffUntil = Date.now() + 20000;
        try { await ensureCcnFresh(); } catch (e) {}
        log('[钓鱼] 抛竿被拒绝(HTTP 403)，已尝试补发登录令牌，暂停 20 秒后自动重试', 'warn');
      } else {
        log('[钓鱼] 抛竿接口无响应: ' + (r.error || ('HTTP ' + r.status)), 'error');
      }
      return;
    }
    if (Number(j.error) === 0) {
      const f = (j.data && j.data.fishing) || {};
      state.fishingNow.end = Number(f.fishEtMs) || (Date.now() + 60 * 1000);
      stats.fish.casts += 1; saveStats(stats); updateButtons();
      log('[钓鱼] 已抛竿（鱼饵: ' + baitName(bait) + '），预计 ' + new Date(state.fishingNow.end).toLocaleTimeString('zh-CN', { hour12: false }) + ' 收杆');
      return;
    }
    if (String(j.error) === 'Forbidden' || /forbidden/i.test(String(j.error))) {
      state.castBackoffUntil = Date.now() + 20000;
      if (!state.forbidWarned) {
        state.forbidWarned = true;
        log('[钓鱼] 抛竿被风控拒绝（error=Forbidden）：已尝试补发登录令牌，20 秒后自动重试；若持续出现，请打开一次钓鱼页面或重新登录斗鱼', 'warn');
      }
      try { await ensureCcnFresh(); } catch (e) {}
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
    log('[钓鱼] 抛竿失败: error=' + j.error + ' msg=' + j.msg + ' 完整响应: ' + JSON.stringify(j).slice(0, 200), 'warn');
  }

  /* ==========================================================================
   * 图鉴自动领取：accList(我的) + roomAccList(本房) × type1/2 × 每周/永久
   * takeAcc 参数（现网抓包）：ctn&count=1&type&period&accType&fishId&rid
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
  const GUIDE_MAX_PER_RUN = 30; // 每轮最多领取个数（图鉴一次性/每周，风险低，放大到可一轮覆盖全部鱼种）
  const guideSampleLogged = new Set();

  function isGuideClaimable(it) {
    if (!it) return false;
    if (it.canTake === 1 || it.canTake === true || it.canGet === 1 || it.canGet === true ||
        it.claimable === 1 || it.claimable === true || it.redDot === 1 || it.hasReward === 1 ||
        it.takeFlag === 1 || it.claimFlag === 1 || it.rewardFlag === 1 || it.isCanTake === 1) return true;
    if (it.fishId && it.accType != null && Number(it.status) === 1) return true;
    return false;
  }

  async function claimGuide(it, combo) {
    const rid = getRoomId();
    const accType = it.accType != null ? it.accType : 8;
    const fishId = it.fishId != null ? it.fishId : it.id;
    const type = it.type != null ? it.type : combo.type;
    const period = it.period != null ? it.period : combo.period;
    const r = await postWithCsrfRetry(CFG.TAKEACC, () => new URLSearchParams({
      ctn: getCcnSync(), count: '1',
      type: String(type), period: String(period),
      accType: String(accType), fishId: String(fishId), rid: rid,
    }).toString(), rid);
    const j = r.json;
    if (j && Number(j.error) === 0) {
      log('[图鉴] ✅ 领取成功（' + combo.label + '，' + (it.name || ('fishId=' + fishId)) + '）', 'success');
      return true;
    }
    const msg = String((j && j.msg) || '无响应');
    if (!/已领|重复|不能|失败|不存在|无权|未点亮|条件/.test(msg)) {
      log('[图鉴] 领取未成功（' + combo.label + '，' + (it.name || ('fishId=' + fishId)) + '）: ' + msg, 'warn');
    }
    // 失败不再做会话级记忆：下一轮会重试（已领/未点亮的服务端会拒绝，无副作用）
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
        if (r.json && Number(r.json.error) === 1002) return;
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
        if (claimedThisRun.has(key)) continue;
        claimedThisRun.add(key);
        const ok = await claimGuide(it, combo);
        if (ok) claimed += 1;
        await sleep(2000 + Math.floor(Math.random() * 2000)); // 领取间隔 2~4 秒
      }
    }
    if (claimed > 0) {
      log('[图鉴] 本轮共领取 ' + claimed + ' 个图鉴奖励', 'success');
      log('[图鉴] 已触发完成弹窗', 'info');
      showToast('🎁 图鉴领取完成', '本轮共领取 ' + claimed + ' 个图鉴奖励', 'success', 5000);
    } else {
      log('[图鉴] 本轮没有可领取的图鉴奖励（若认为有可领的，请把上方「条目示例」日志发我核对）');
    }
  }

  /* ==========================================================================
   * 钓鱼主循环
   * ======================================================================== */
  let fishTimer = 0;
  async function fishingLoop() {
    if (!state.fishingRunning) return;
    try {
      if (!inFishingWindow()) { /* 不在钓鱼窗口，等待 */ }
      else {
        const rid = getRoomId();
        if (!rid) { log('[钓鱼] 未识别到房间号（rid），已暂停', 'warn'); stopFishing(); return; }
        if (!acquireLock('fish_' + rid)) {
          if (!state.lockWarnedFish) {
            state.lockWarnedFish = true;
            log('[钓鱼] 本房间已由另一个窗口在自动钓鱼，本窗口挂起（关闭其中一个窗口即可）', 'warn');
          }
          return;
        }
        state.lockWarnedFish = false;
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
          refreshItemOptions(data);
          await ensureRod(data);
          const f = data.fishing || {};
          const stat = Number(f.stat);
          const reelCooling = Date.now() - state.lastReelAt < 12000;
          // 风控退避期间暂停抛竿/收杆
          const inBackoff = Date.now() < state.castBackoffUntil;
          if (stat === 2) {
            if (!reelCooling && !inBackoff) { log('[钓鱼] 检测到未收杆，立即收杆'); await reelIn(); }
          } else if (stat === 1) {
            if (!reelCooling && !inBackoff && Date.now() >= Number(f.fishEtMs || 0) + 1500) await reelIn();
          } else if (stat === 0) {
            if (Date.now() < state.fishingNow.end) { /* 等待服务端状态同步 */ }
            else if (!inBackoff) await castFish(data);
          } else if (stat === 20) {
            // 该状态下抛竿/收杆都会被服务端拒绝（1001007），因此不做任何动作，只限频提示
            if (Date.now() - state.lastCast20At >= 60000) {
              state.lastCast20At = Date.now();
              log('[钓鱼] 当前状态 fishing.stat=20（钓鱼场未开启/特殊阶段），暂不动作；若持续超过 2 分钟，请在钓鱼界面点一次“开启钓鱼”', 'warn');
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
    state.forbidWarned = false;
    state.castBackoffUntil = 0;
    state.rodTryAt = 0;
    state.rodWarned = false;
    state.lastGuideCheck = Date.now();
    log('[钓鱼] 自动钓鱼已启动（模式: ' + state.settings.fishing.mode + '）');
    loadFishNames();
    loadItemOptions();
    ensureCcnFresh(); // 启动时确保登录令牌有效（acf_ccn 过期会导致 csrf auth failed）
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
  function jitterOffset(ms) {
    if (!state.settings.star.jitter) return ms;
    const k = 0.85 + Math.random() * 0.3;
    return Math.round(ms * k);
  }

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
    closeWorker(cand.rid);
  }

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
      closeWorker(cand.rid);
      return { kind: 'exhausted' };
    }
    if (err === -1 && /上限|次数/.test(msg)) {
      log('[星推荐] 已达每日领取上限');
      closeWorker(cand.rid);
      return { kind: 'limit' };
    }
    if (/登录|鉴权|csrf|token|凭证/i.test(msg)) {
      log('[星推荐] 领取鉴权失败: ' + msg, 'error');
      closeWorker(cand.rid);
      return { kind: 'auth' };
    }
    log('[星推荐] 未知响应 error=' + err + ' msg=' + msg, 'warn');
    return { kind: 'unknown' };
  }

  async function queryBagStatus(cand) {
    try {
      const rr = await pageFetch(CFG.ROOMLIST + '?rid=' + cand.rid);
      const list = (rr.json && Number(rr.json.error) === 0 && rr.json.data && Array.isArray(rr.json.data.redBagList)) ? rr.json.data.redBagList : [];
      const bag = list.find((b) => b && String(b.id) === String(cand.bag.id) && String(b.code) === String(cand.bag.code));
      if (!bag) return -1;
      return Number(bag.status);
    } catch (e) { return -1; }
  }

  function openWorker(rid) {
    const r = String(rid);
    // 清理上次残留的指令/关闭信号（注意：不能写 CLOSE_SIG，否则工作页会误以为被要求关闭）
    try { GM_setValue(closeSigKey(r), null); } catch (e) {}
    try { GM_setValue(claimCmdKey(r), null); } catch (e) {}
    try { GM_setValue(claimResKey(r), null); } catch (e) {}
    const url = 'https://www.douyu.com/' + r + '?daf_worker=1';
    let win = null;
    if (typeof GM_openInTab === 'function') {
      try {
        const tab = GM_openInTab(url, { active: false, setParent: true });
        if (tab) win = tab;
      } catch (e) {}
    }
    if (!win) {
      try { win = window.open(url, '_blank'); } catch (e) { win = null; }
    }
    state.workers.set(r, win);
    if (!win) log('[星推荐] 无法打开工作直播间 ' + r + '（弹窗被拦截）。工作页依赖关闭信号自关，不影响领取', 'warn');
    return true;
  }
  function closeWorker(rid) {
    const r = String(rid || '');
    if (r) {
      try { GM_setValue(closeSigKey(r), { rid: r, ts: Date.now() }); } catch (e) {}
      try { GM_setValue(claimCmdKey(r), null); } catch (e) {}
      try {
        const w = state.workers.get(r);
        if (w && typeof w.close === 'function') w.close();
      } catch (e) {}
      state.workers.delete(r);
    }
  }
  function closeAllWorkers() {
    for (const r of Array.from(state.workers.keys())) closeWorker(r);
  }

  async function readWorkerResult(cand) {
    try {
      const res = GM_getValue(claimResKey(cand.rid), null);
      if (res && String(res.rid) === String(cand.rid) && String(res.id) === String(cand.bag.id)) {
        try { GM_setValue(claimResKey(cand.rid), null); } catch (e) {}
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
      closeWorker(cand.rid);
      return 'exhausted';
    }
    if (wr.result === 'limit') {
      log('[星推荐] 已达每日领取上限（工作页确认）');
      closeWorker(cand.rid);
      return 'limit';
    }
    return null;
  }

  async function doSnatch(bag) {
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

  async function discoverRooms() {
    const controlRid = getRoomId() || '6657';
    const r = await pageFetch(CFG.SQUARE + '?rid=' + controlRid);
    const list = (r.json && Number(r.json.error) === 0 && r.json.data && Array.isArray(r.json.data.redBagList)) ? r.json.data.redBagList : [];
    if (!list.length) { log('[星推荐] 广场当前没有带红包的候选房间'); return []; }

    const limit = Math.min(list.length, Math.max(1, Number(state.settings.star.probeLimit) || 12));
    const minCoins = Math.max(0, Number(state.settings.star.minCoins) || 0);
    const ranked = [];
    const now = Date.now();
    let skippedByCoins = 0;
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
          // 金币门槛：只领取金币池 ≥ minCoins 的红包（0 = 不限）
          if (minCoins > 0 && s.coins < minCoins) { skippedByCoins++; continue; }
          ranked.push({ rid: crid, anchor: d.anchorName || ('房间' + crid), bag: Object.assign({}, b, { rid: crid }), coins: s.coins, starlight: s.starlight, total: s.total, waitSec: Number(b.waitSec) || 90 });
        }
      } catch (e) {}
      await sleep(200);
    }
    if (!ranked.length) {
      log('[星推荐] 探测 ' + limit + ' 个候选后没有可领取的新红包' +
          (skippedByCoins ? '（其中 ' + skippedByCoins + ' 个因金币低于 ' + minCoins + ' 被跳过）' : ''));
      return [];
    }
    ranked.sort((a, b) => (b.coins - a.coins) || (b.total - a.total) || (a.waitSec - b.waitSec));
    const best = ranked[0];
    log('[星推荐] 优选房间 ' + best.rid + '（' + best.anchor + '）：金币池 ' + best.coins + '，星光棒池 ' + best.starlight + '，等待 ' + best.waitSec + ' 秒；共 ' + ranked.length + ' 个可领红包' +
        (minCoins > 0 ? '（金币门槛 ' + minCoins + (skippedByCoins ? '，跳过 ' + skippedByCoins + ' 个低金币红包' : '') + '）' : ''));
    return ranked;
  }

  function msUntilNextBeijingMidnight() {
    const now = new Date();
    const bj = new Date(now.getTime() + 8 * 60 * 60 * 1000);
    const resetUtc = Date.UTC(bj.getUTCFullYear(), bj.getUTCMonth(), bj.getUTCDate() + 1, 0, 0, 30);
    return Math.max(0, resetUtc - 8 * 60 * 60 * 1000 - now.getTime());
  }

  async function processRoom(cand) {
    state.starRecentRooms.set(cand.rid, Date.now());
    log('[星推荐] 跳转直播间 ' + cand.rid + '（' + cand.anchor + '），等待红包开放领取（倒计时 ' + cand.waitSec + ' 秒）');
    const opened = openWorker(cand.rid);
    if (!opened) return 'fail';
    const openedAt = Date.now();
    try {
      GM_setValue(claimCmdKey(cand.rid), { rid: cand.rid, id: cand.bag.id, code: cand.bag.code, waitSec: cand.waitSec, openedAt: openedAt });
    } catch (e) {}
    await sleep(state.settings.star.prewarmMs || 4000);

    const offsets = snatchOffsets(cand.waitSec)
      .slice(0, Math.max(1, Number(state.settings.star.maxAttempts) || 5))
      .map(jitterOffset);
    let lastAt = 0;
    let firstAttempt = true;
    let notReady = 0;

    for (const off of offsets) {
      const target = Math.max(openedAt + off, lastAt + 10000);
      while (Date.now() < target) {
        if (!state.starRunning) { closeWorker(cand.rid); return 'stop'; }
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

    if (notReady >= 1) {
      log('[星推荐] 房间 ' + cand.rid + ' 倒计时较长，进入自适应等待（每 ' + Math.round((state.settings.star.adaptivePollMs || 15000) / 1000) + ' 秒检查一次，直到可领或结束）');
      const hardDeadline = openedAt + Math.max(cand.waitSec * 1000 + 10 * 60 * 1000, 40 * 60 * 1000);
      while (state.starRunning && Date.now() < hardDeadline) {
        await sleep(state.settings.star.adaptivePollMs || 15000);
        if (!state.starRunning) { closeWorker(cand.rid); return 'stop'; }
        const wr = await checkWorkerResult(cand);
        if (wr) return wr;
        const st = await queryBagStatus(cand);
        if (st === 3) {
          log('[星推荐] 房间 ' + cand.rid + ' 红包已结束（room/list 确认）');
          markBagDone(cand.rid, cand.bag.id);
          closeWorker(cand.rid);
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
    closeWorker(cand.rid);
    log('[星推荐] 房间 ' + cand.rid + ' 未领取成功，换下一个');
    return 'fail';
  }

  let starTimer = 0;
  async function starLoop() {
    if (!state.starRunning) return;
    try {
      if (!acquireLock('star')) {
        if (!state.lockWarnedStar) {
          state.lockWarnedStar = true;
          log('[星推荐] 另一窗口已在运行星推荐自动领取，本窗口退出', 'warn');
        }
        state.starRunning = false;
        return;
      }
      state.lockWarnedStar = false;

      const maxW = Math.max(1, Math.min(10, Number(state.settings.star.maxWorkers) || 1));
      const ranked = await discoverRooms();
      if (!ranked.length) {
        await sleep(state.settings.star.idlePollMs || 45000);
      } else {
        // 单次模式只跑 1 个；常规模式最多同时打开 maxWorkers 个直播间
        const count = state.starOneShot ? 1 : maxW;
        const cands = ranked.slice(0, count);
        log('[星推荐] 本轮并行处理 ' + cands.length + ' 个直播间（最多 ' + maxW + ' 个）');
        const results = await Promise.all(cands.map((c) => processRoom(c)));
        if (results.indexOf('limit') !== -1) {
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
        } else if (results.indexOf('auth') !== -1) {
          log('[星推荐] 鉴权失败，已停止。请确认登录状态后重新开启', 'error');
          state.starRunning = false;
        } else {
          const cfg = state.settings.star;
          const anySuccess = results.indexOf('success') !== -1;
          let stopNow = state.starOneShot && (anySuccess || results.indexOf('exhausted') !== -1 || results.indexOf('fail') !== -1);
          if (anySuccess && cfg.bagsPerRun > 0 && state.starSessionBags >= cfg.bagsPerRun) {
            log('[星推荐] 本批次已领满 ' + cfg.bagsPerRun + ' 个红包，自动停止');
            stopNow = true;
          }
          if (anySuccess && cfg.dailyBagCap > 0 && stats.star.bags >= cfg.dailyBagCap) {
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
    closeAllWorkers();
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

  function showToast(title, body, type, durationMs) {
    try {
      if (!document.body) return;
      durationMs = Math.min(Math.max(Number(durationMs) || 3000, 1500), 10000);
      let wrap = document.getElementById('daf-toast-wrap');
      if (!wrap) {
        wrap = document.createElement('div');
        wrap.id = 'daf-toast-wrap';
        wrap.className = 'daf-toast-wrap';
        document.body.appendChild(wrap);
        // 全屏切换时把弹窗容器挂到全屏元素上，保证始终可见（参考斗鱼助手）
        const fixFullscreen = () => {
          try {
            const host = document.fullscreenElement || document.webkitFullscreenElement || document.body;
            if (host && wrap && wrap.parentElement !== host) host.appendChild(wrap);
          } catch (e) {}
        };
        try {
          document.addEventListener('fullscreenchange', fixFullscreen);
          document.addEventListener('webkitfullscreenchange', fixFullscreen);
        } catch (e) {}
      }
      const box = document.createElement('div');
      box.className = 'daf-toast ' + (type || 'success');
      box.innerHTML = '<div class="daf-toast-head"><img class="daf-toast-logo" src="' + LOGO_URI + '" alt=""><span class="daf-toast-title"></span><span class="daf-toast-x">✕</span></div>' +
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
      if (bar) {
        bar.style.transform = 'scaleX(1)';
        requestAnimationFrame(() => {
          bar.style.transition = 'transform ' + durationMs + 'ms linear';
          bar.style.transform = 'scaleX(0)';
        });
      }
      setTimeout(close, durationMs);
    } catch (e) {}
  }

  /* ==========================================================================
   * 礼物栏入口图标（乱炖锅 logo）：背包上方、礼物栏右侧最右端
   * ======================================================================== */
  const LOGO_B64 = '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';
  const LOGO_URI = 'data:image/png;base64,' + LOGO_B64;

  const GIFT_NAMES = ['宠粉飞机', '雪夜列车', '弱鸡', '心动速递', '赞', '表白气球', '幸运星'];

  function isVisibleEl(el) {
    try {
      if (!el || typeof el.getBoundingClientRect !== 'function') return false;
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    } catch (e) { return false; }
  }

  /* 找礼物图标行：礼物名称文字可能和价格连在一起（如“宠粉飞机100 鱼翅”），
   * 因此用“包含”匹配，并向上找到同时包含≥2个礼物名的可见容器 */
  function findGiftRow() {
    try {
      const names = GIFT_NAMES;
      const nodes = document.querySelectorAll('div,span,li,a');
      for (const n of nodes) {
        const t = (n.textContent || '').trim();
        if (!t || t.length > 40) continue;
        let hit = false;
        for (const nm of names) { if (t.indexOf(nm) !== -1) { hit = true; break; } }
        if (!hit) continue;
        let p = n.parentElement;
        for (let i = 0; i < 5 && p; i++) {
          const txt = p.textContent || '';
          let hits = 0;
          for (const nm of names) if (txt.indexOf(nm) !== -1) hits++;
          if (hits >= 2 && isVisibleEl(p)) return p;
          p = p.parentElement;
        }
      }
    } catch (e) {}
    return null;
  }

  /* 候选容器（按 DouyuEx / 斗鱼助手 源码中的真实选择器）：
   * 与斗鱼助手一致：容器渲染完成（礼物容器已有子元素）后才注入，避免刷新时图标闪现到错误位置
   * 1) .ToolbarGiftArea-container —— 礼物栏容器（需已有礼物子元素），追加到末尾 = 礼物栏最右端、背包上方
   * 2) .PlayerToolbar-ContentCell .PlayerToolbar-Wealth —— 底部工具栏“角币/背包”所在单元格之前（DouyuEx 主图标位置）
   * 3) .ex-panel__wrap —— DouyuEx 工具条（若安装了 DouyuEx，图标与其并排）
   * 4) 礼物名称文字命中的行容器（兜底）
   */
  function findIconCandidates() {
    const list = [];
    try {
      const gift = document.querySelector('.ToolbarGiftArea-container');
      if (gift && isVisibleEl(gift) && typeof gift.querySelector === 'function' && gift.querySelector('*')) {
        list.push({ el: gift, mode: 'append' });
      }
    } catch (e) {}
    try {
      const wealth = document.querySelector('.PlayerToolbar-ContentCell .PlayerToolbar-Wealth');
      if (wealth && isVisibleEl(wealth)) list.push({ el: wealth, mode: 'before' });
    } catch (e) {}
    try {
      const dock = document.querySelector('.ex-panel__wrap');
      if (dock && isVisibleEl(dock)) list.push({ el: dock, mode: 'append' });
    } catch (e) {}
    try {
      const row = findGiftRow();
      if (row) list.push({ el: row, mode: 'append' });
    } catch (e) {}
    return list;
  }

  function buildEntryIcon() {
    const icon = document.createElement('div');
    icon.id = 'daf-entry-icon';
    icon.className = 'daf-entry-icon';
    icon.title = SCRIPT_NAME + ' v' + SCRIPT_VER;
    icon.innerHTML = '<img src="' + LOGO_URI + '" alt="' + SCRIPT_NAME + '">';
    const open = (ev) => {
      try { ev.preventDefault(); ev.stopPropagation(); } catch (e) {}
      try { log('[入口] 点击图标'); } catch (e) {}
      forceTogglePanel();
    };
    icon.addEventListener('click', open);
    icon.addEventListener('mousedown', (ev) => { try { ev.stopPropagation(); } catch (e) {} });
    return icon;
  }

  function ensureEntryIcon() {
    try {
      if (!isRoomPage()) {
        // 不在直播间：移除图标（SPA 从直播间跳转到其他页面时清理）
        const old = document.getElementById('daf-entry-icon');
        if (old) { try { old.remove(); } catch (e) {} }
        return;
      }
      if (!document.body) return;
      let icon = document.getElementById('daf-entry-icon');
      const cands = findIconCandidates();
      let placed = false;
      for (const c of cands) {
        if (!icon) icon = buildEntryIcon();
        if (c.mode === 'before') {
          if (icon.parentElement !== c.el.parentElement || icon.nextSibling !== c.el) {
            c.el.parentElement.insertBefore(icon, c.el);
          }
        } else {
          if (icon.parentElement !== c.el) {
            // 保持与上一版一致：直接追加到容器末尾
            c.el.appendChild(icon);
          }
        }
        icon.classList.remove('floating');
        if (isVisibleEl(icon)) { placed = true; break; }
      }
      if (!placed) {
        // 等礼物栏/工具栏渲染完成后再放（与斗鱼助手/DouyuEx 行为一致）；超过 20 秒仍未就绪才用右下角浮动兜底
        if (Date.now() - (state.bootAt || Date.now()) < 20000) return;
        if (!icon) icon = buildEntryIcon();
        if (!isVisibleEl(icon) || icon.parentElement !== document.body) {
          document.body.appendChild(icon);
          icon.classList.add('floating');
        }
      }
    } catch (e) {}
  }

  /* 诊断：把候选容器与图标的位置/尺寸打到日志，便于定位真实 DOM */
  function diagnoseEntryIcon() {
    log('[诊断] 图标位置检查…');
    const push = (label, el) => {
      if (!el) { log('[诊断] ' + label + '：不存在', 'warn'); return; }
      const r = el.getBoundingClientRect();
      const cls = String(el.className || '').slice(0, 70);
      log('[诊断] ' + label + '：' + Math.round(r.width) + 'x' + Math.round(r.height) +
          ' @' + Math.round(r.left) + ',' + Math.round(r.top) + ' class=' + cls);
    };
    try {
      push('礼物栏(.ToolbarGiftArea-container)', document.querySelector('.ToolbarGiftArea-container'));
      push('工具栏单元格(.PlayerToolbar-ContentCell)', document.querySelector('.PlayerToolbar-ContentCell'));
      push('财富区(.PlayerToolbar-Wealth)', document.querySelector('.PlayerToolbar-ContentCell .PlayerToolbar-Wealth'));
      push('背包(#js-backpack-enter)', document.querySelector('#js-backpack-enter, .BackpackButton'));
      push('DouyuEx工具条(.ex-panel__wrap)', document.querySelector('.ex-panel__wrap'));
      push('入口图标', document.getElementById('daf-entry-icon'));
      const names = GIFT_NAMES;
      let hits = 0;
      for (const n of document.querySelectorAll('div,span,li,a')) {
        const t = (n.textContent || '').trim();
        if (!t || t.length > 40) continue;
        if (!names.some((nm) => t.indexOf(nm) !== -1)) continue;
        hits += 1;
        const r = n.getBoundingClientRect();
        log('[诊断] 礼物命中: ' + t.slice(0, 14) + ' ' + Math.round(r.width) + 'x' + Math.round(r.height));
        if (hits >= 3) break;
      }
      if (!hits) log('[诊断] 没有匹配到任何礼物名称文字', 'warn');
    } catch (e) { log('[诊断] 异常: ' + (e && e.message), 'error'); }
  }

  function isPanelVisible() {
    try {
      return !!(panel && panel.style.display !== 'none');
    } catch (e) { return false; }
  }
  function forceTogglePanel() {
    if (!panel) buildPanel();
    const vis = isPanelVisible();
    state.settings.panelOpen = !vis;
    saveSettings(state.settings);
    applyPanelVisibility();
  }
  function applyPanelVisibility() {
    if (!panel) return;
    panel.style.display = state.settings.panelOpen ? '' : 'none';
  }

  let panel = null;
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
      '<div class="daf-head"><span class="daf-title"><img class="daf-logo" src="' + LOGO_URI + '" alt="">' + SCRIPT_NAME + ' v' + SCRIPT_VER + '</span>' +
      '<span class="daf-collapse" title="收起/展开">—</span></div>' +
      '<div class="daf-tabs">' +
      '<button data-tab="fish" class="daf-tab on">钓鱼</button>' +
      '<button data-tab="star" class="daf-tab">星推荐</button>' +
      '<button data-tab="set" class="daf-tab">设置</button>' +
      '<button data-tab="log" class="daf-tab">日志</button>' +
      '</div>' +
      '<div class="daf-body">' +
      '<div class="daf-view" data-view="fish">' +
        '<p class="daf-tip">直接在当前直播间窗口自动钓鱼（无需另开钓鱼页）：自动抛竿、到点收杆，并自动选择鱼竿/鱼饵。</p>' +
        '<div class="daf-row"><button id="dafFishBtn" class="daf-btn">启动自动钓鱼</button></div>' +
        '<div class="daf-row"><button id="dafGuideBtn" class="daf-btn ghost">立即检查图鉴并领取</button>' +
          '<button id="dafBuyBaitBtn" class="daf-btn ghost">立即购买中级鱼饵</button></div>' +
        '<div class="daf-tip">· 图鉴奖励每 15 分钟自动检查（需在设置开启「图鉴自动领取」）；本按钮立即手动检查。<br>' +
        '· 买鱼饵按钮会购买「好运鱼钩」（1 个 = 100 中级鱼饵）并自动切换使用。</div>' +
        '<div class="daf-row"><label>模式</label><select id="dafFishMode">' +
          '<option value="all">全天自动</option>' +
          '<option value="contest">仅钓鱼大赛时段</option>' +
        '</select></div>' +
        '<div class="daf-row"><label>鱼竿（具体类型）</label><select id="dafRodChoice"><option value="">自动选择</option></select></div>' +
        '<div class="daf-row"><label>鱼饵（具体类型）</label><select id="dafBaitChoice"><option value="">自动选择</option></select></div>' +
        '<div class="daf-row"><button id="dafRefreshItems" class="daf-btn ghost">刷新鱼竿/鱼饵列表</button></div>' +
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
        '<div class="daf-row"><label>图标位置诊断</label><button id="dafDiagBtn" class="daf-btn ghost">诊断图标位置</button>' +
          '<span class="daf-hint">点击后查看日志：会列出礼物行/Dock 容器与图标的位置尺寸</span></div>' +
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
        '<div class="daf-row"><label>星推荐金币门槛</label><input type="number" id="dafMinCoins" min="0" max="1000000" step="1000" value="10000">' +
          '<span class="daf-hint">只领取红包金币池 ≥ 该值的直播间；0=不限（默认 10000）</span></div>' +
        '<div class="daf-row"><label>每个红包最多尝试次数</label><input type="number" id="dafMaxAttempts" min="1" max="5" value="5"></div>' +
        '<div class="daf-row"><label>同时打开直播间数</label><input type="number" id="dafMaxWorkers" min="1" max="10" value="5">' +
          '<span class="daf-hint">星推荐并行挂机的房间数；越多效率越高但风控风险越大，建议 1-3</span></div>' +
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
        if (t.dataset.tab === 'fish') loadItemOptions();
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
    panel.querySelector('#dafDiagBtn').addEventListener('click', diagnoseEntryIcon);
    panel.querySelector('#dafFishMode').addEventListener('change', () => { state.settings.fishing.mode = panel.querySelector('#dafFishMode').value; saveSettings(state.settings); });
    panel.querySelector('#dafRodChoice').addEventListener('change', () => { state.settings.fishing.rodChoice = panel.querySelector('#dafRodChoice').value; saveSettings(state.settings); });
    panel.querySelector('#dafBaitChoice').addEventListener('change', () => { state.settings.fishing.baitChoice = panel.querySelector('#dafBaitChoice').value; saveSettings(state.settings); });
    panel.querySelector('#dafRefreshItems').addEventListener('click', () => { state.itemOptsLogged = false; loadItemOptions(); });
    panel.querySelector('#dafCapture').addEventListener('change', () => { state.settings.capture = panel.querySelector('#dafCapture').checked; saveSettings(state.settings); });
    panel.querySelector('#dafCaptureAll').addEventListener('change', () => { state.settings.captureAll = panel.querySelector('#dafCaptureAll').checked; saveSettings(state.settings); });

    syncUIFromSettings();
    applyPanelVisibility();
    // 面板首次打开时主动拉取鱼竿/鱼饵列表（不依赖钓鱼是否已启动）
    if (!state.settings.fishing.rodOptions.length && !state.settings.fishing.baitOptions.length) loadItemOptions();
  }

  function syncUIFromSettings() {
    if (!panel) return;
    const s = state.settings;
    setVal('dafFishMode', s.fishing.mode);
    refreshChoiceSelects(); // 鱼竿/鱼饵下拉（具体类型，来自首页数据）
    setVal('dafCapture', s.capture, true);
    setVal('dafCaptureAll', s.captureAll, true);
    setVal('dafProbeLimit', s.star.probeLimit);
    setVal('dafMinCoins', s.star.minCoins);
    setVal('dafMaxAttempts', s.star.maxAttempts);
    setVal('dafMaxWorkers', s.star.maxWorkers);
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
    s.star.minCoins = Math.min(1000000, Math.max(0, Math.floor(Number(panel.querySelector('#dafMinCoins').value) || 0)));
    s.star.maxAttempts = Math.min(5, Math.max(1, Number(panel.querySelector('#dafMaxAttempts').value) || 5));
    s.star.maxWorkers = Math.min(10, Math.max(1, Number(panel.querySelector('#dafMaxWorkers').value) || 5));
    s.star.dailyAction = panel.querySelector('#dafDailyAction').value;
    s.fishing.autoStartOnRoom = panel.querySelector('#dafAutoRoomFish').checked;
    s.fishing.guideAuto = panel.querySelector('#dafGuideAuto').checked;
    s.fishing.autoBuyBait = panel.querySelector('#dafAutoBuyBait').checked;
    s.fishing.hookGiftId = Math.min(9999999, Math.max(1, Number(panel.querySelector('#dafHookGiftId').value) || 25008));
    s.fishing.buyDailyCap = Math.min(50, Math.max(0, Number(panel.querySelector('#dafBuyCap').value) || 0));
    s.star.bagsPerRun = Math.min(500, Math.max(0, Number(panel.querySelector('#dafBagsPerRun').value) || 0));
    s.star.dailyBagCap = Math.min(500, Math.max(0, Number(panel.querySelector('#dafDailyBagCap').value) || 0));
    s.star.jitter = panel.querySelector('#dafJitter').checked;
    if (s.fishing.autoBuyBait) state.buyStopped = false;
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
    '.daf-title{font-weight:600;display:flex;align-items:center}' +
    '.daf-logo{width:20px;height:20px;margin-right:6px;display:block}' +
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
    '.daf-entry-icon{display:inline-flex;width:33px;height:33px;margin:0 4px;vertical-align:middle;cursor:pointer;align-items:center;justify-content:center;background:transparent;border:none;border-radius:0;padding:0;transition:transform .15s ease}' +
    '.daf-entry-icon.floating{position:fixed;right:150px;bottom:92px;z-index:2147483000;margin:0}' +
    '.daf-entry-icon:hover{transform:scale(1.12)}' +
    '.daf-entry-icon img{width:33px;height:33px;display:block;pointer-events:none;user-select:none;-webkit-user-drag:none}' +
    '.daf-toast-wrap{position:fixed;left:20px;bottom:20px;z-index:2147483001;display:flex;flex-direction:column;gap:8px;width:300px;pointer-events:none}' +
    '.daf-toast{pointer-events:auto;position:relative;overflow:hidden;background:rgba(255,255,255,.97);color:#333;border-left:3px solid #67c23a;border-radius:8px;box-shadow:0 6px 20px rgba(0,0,0,.15);padding:8px 10px 8px;font:12px/1.5 "Microsoft YaHei",sans-serif}' +
    '.daf-toast.error{border-left-color:#f56c6c}.daf-toast.warn{border-left-color:#e6a23c}' +
    '.daf-toast-head{display:flex;justify-content:space-between;align-items:center;gap:8px}' +
    '.daf-toast-logo{width:18px;height:18px;flex:none;display:block}' +
    '.daf-toast-title{font-weight:600;color:#ff7800;flex:1}' +
    '.daf-toast-x{cursor:pointer;color:#999;padding:0 4px;font-size:12px}' +
    '.daf-toast-x:hover{color:#333}' +
    '.daf-toast-body{margin-top:2px;color:#555;word-break:break-all}' +
    '.daf-toast-bar{position:absolute;left:0;bottom:0;height:2px;width:100%;background:#67c23a;transform-origin:left center}' +
    '.daf-toast.error .daf-toast-bar{background:#f56c6c}.daf-toast.warn .daf-toast-bar{background:#e6a23c}'
  );

  /* ==========================================================================
   * 工作标签页安全自关 + 视频暂停 + 双通道领取
   * ======================================================================== */
  function initWorkerSafety() {
    const myRid = getRoomId();
    const started = Date.now();
    const MAX_LIFE = 20 * 60 * 1000;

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

    let workerClaimBusy = false;
    const claimLoop = async () => {
      if (workerClaimBusy) return;
      let cmd = null;
      try { cmd = GM_getValue(claimCmdKey(myRid), null); } catch (e) {}
      if (!cmd || String(cmd.rid) !== myRid) return;
      workerClaimBusy = true;
      try {
        const offs = snatchOffsets(Number(cmd.waitSec) || 90).slice(0, 3).map((ms) => Math.round(ms * 0.8));
        const openedAt = Number(cmd.openedAt) || Date.now();
        let last = 0;
        for (const off of offs) {
          const target = Math.max(openedAt + off, last + 10000);
          while (Date.now() < target) {
            let sig = null;
            try { sig = GM_getValue(closeSigKey(myRid), null); } catch (e) {}
            if (sig && String(sig.rid) === myRid && Date.now() >= Number(sig.ts || 0)) return;
            await sleep(1000);
          }
          last = Date.now();
          try {
            const resp = await doSnatch({ rid: String(cmd.rid), id: cmd.id, code: cmd.code });
            const j = resp.json;
            const err = j ? Number(j.error) : -999;
            if (err === 0) {
              GM_setValue(claimResKey(myRid), { rid: String(cmd.rid), id: cmd.id, result: 'success', prizes: (j.data && j.data.prizeList) || [], ts: Date.now() });
              console.log('[' + SCRIPT_NAME + '][工作页] 领取成功，已通知控制页');
              return;
            }
            if (err === 12001 || err === -1) {
              GM_setValue(claimResKey(myRid), { rid: String(cmd.rid), id: cmd.id, result: err === 12001 ? '12001' : 'limit', ts: Date.now() });
              return;
            }
            if (err === 12006) continue;
          } catch (e) {
            console.log('[' + SCRIPT_NAME + '][工作页] 领取请求异常:', e && e.message);
          }
        }
      } finally {
        workerClaimBusy = false;
      }
    };
    setInterval(claimLoop, 3000);

    const tryClose = () => {
      try { window.close(); } catch (e) {}
      setTimeout(() => {
        try {
          if (!window.closed && document.visibilityState !== undefined) location.replace('about:blank');
        } catch (e) {}
      }, 800);
    };
    const iv = setInterval(() => {
      let sig = null;
      try { sig = GM_getValue(closeSigKey(myRid), null); } catch (e) {}
      if (sig && sig.rid && String(sig.rid) === myRid && Date.now() >= Number(sig.ts || 0)) {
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
      GM_registerMenuCommand(SCRIPT_NAME + '：打开面板', () => {
        state.settings.panelOpen = true; saveSettings(state.settings);
        buildPanel(); applyPanelVisibility();
      });
      GM_registerMenuCommand(SCRIPT_NAME + '：启动/停止 自动钓鱼', () => { state.fishingRunning ? stopFishing() : startFishing(); buildPanel(); });
      GM_registerMenuCommand(SCRIPT_NAME + '：立即检查图鉴并领取', () => manualGuideCheck());
      GM_registerMenuCommand(SCRIPT_NAME + '：立即购买中级鱼饵', () => manualBuyBait());
      GM_registerMenuCommand(SCRIPT_NAME + '：启动/停止 星推荐领取', () => { state.starRunning ? stopStar() : startStar(); buildPanel(); });
      GM_registerMenuCommand(SCRIPT_NAME + '：星推荐领取一次', () => { if (state.starRunning) stopStar(); else startStarOnce(); buildPanel(); });
      GM_registerMenuCommand(SCRIPT_NAME + '：验证数据抓取', runSelfTest);
      GM_registerMenuCommand(SCRIPT_NAME + '：诊断图标位置', diagnoseEntryIcon);
    } catch (e) {}
  }

  function boot() {
    if (isWorkerTab()) {
      initWorkerSafety();
      return;
    }
    state.bootAt = Date.now();
    if (isFishPage()) {
      installCaptureHook();
      scrapeShopItems();
      setInterval(scrapeShopItems, 3000);
      return;
    }
    // 仅在直播间顶层页面运行；其他页面（个人中心、关注列表等）不初始化
    if (!isTopWindow() || !isRoomPage()) return;
    installCaptureHook();
    registerMenus();
    buildPanel();
    updateButtons();
    log(SCRIPT_NAME + ' v' + SCRIPT_VER + ' 已加载。直播间自动钓鱼：' + (state.settings.fishing.autoStartOnRoom ? '是' : '否') +
        '；建议先用「验证数据抓取」按钮做一次自检');
    ensureEntryIcon();
    // SPA 跳转处理：离开直播间隐藏面板并移除图标，回到直播间再恢复
    setInterval(() => {
      if (!isRoomPage()) {
        const old = document.getElementById('daf-entry-icon');
        if (old) { try { old.remove(); } catch (e) {} }
        if (panel) panel.style.display = 'none';
        return;
      }
      ensureEntryIcon();
      if (panel) applyPanelVisibility();
    }, 2000);
    try { window.addEventListener('resize', ensureEntryIcon); } catch (e) {}
    if (state.settings.fishing.autoStartOnRoom) {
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
