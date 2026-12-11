// ==UserScript==
// @name         bangbang-auto
// @namespace    local.bangbang.auto
// @version      0.2.1
// @description  1) 斗鱼粉丝钓鱼：直接在直播间窗口自动抛竿/收杆，自动选择鱼竿和鱼饵（含抓包学习模式，跨窗口互斥防重复）；2) 全民星推荐：自动寻找有金币的直播间，跳转挂机（自动暂停视频）并按服务端时机自适应领取红包，领完自动关闭直播间。仅在同屏最多 1 个工作直播间、每次请求间隔≥10秒的保守节奏下运行。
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
    CSRF_COOKIE: 'https://www.douyu.com/wgapi/livenc/liveweb/csrfApi/getCsrfCookie',
  };
  const K = {
    SETTINGS: 'daf_settings',
    CAPTURE:  'daf_capture_list',
    LEARN_ROD:  'daf_learn_rod',
    LEARN_BAIT: 'daf_learn_bait',
    CSRF_CFG: 'daf_csrf_cfg',
    CLOSE_SIG: 'daf_close_signal',
  };
  const DEF_SETTINGS = {
    fishing: { autoStart: true, autoStartOnRoom: true, mode: 'all', pollMs: 1500, rodPref: 'best', baitPref: 'best' },
    star: { autoStart: false, probeLimit: 12, maxAttempts: 5, prewarmMs: 4000,
            idlePollMs: 45000, dailyAction: 'wait', notifyOnClaim: false,
            bagsPerRun: 0, dailyBagCap: 0, jitter: true,
            roomGapMin: 3000, roomGapMax: 8000, adaptivePollMs: 25000 },
    capture: false,
    panelOpen: true,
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
  function recordCapture(entry) {
    if (!state.settings.capture) return;
    let list = [];
    try { list = GM_getValue(K.CAPTURE, []); } catch (e) {}
    if (!Array.isArray(list)) list = [];
    list.push(entry);
    if (list.length > 50) list = list.slice(-50);
    try { GM_setValue(K.CAPTURE, list); } catch (e) {}
    classifyCaptures();
  }
  function classifyCaptures() {
    let list = [];
    try { list = GM_getValue(K.CAPTURE, []); } catch (e) {}
    if (!Array.isArray(list)) return;
    let rod = null, bait = null;
    for (let i = list.length - 1; i >= 0; i--) {
      const c = list[i];
      const method = String(c.method || 'GET').toUpperCase();
      if (!rod && /useRod/.test(c.url)) rod = c;
      if (!bait && method === 'POST' && /actfans/.test(c.url) &&
          !/fishing\/fishing|reelIn|useRod|snatch/.test(c.url) &&
          (/bait/i.test(c.body) || /bait/i.test(c.url))) bait = c;
    }
    try {
      if (rod) {
        const old = GM_getValue(K.LEARN_ROD, null);
        if (!old || old.url !== rod.url || old.body !== rod.body) {
          GM_setValue(K.LEARN_ROD, rod);
          log('[抓包学习] 已学习鱼竿切换接口: ' + rod.method + ' ' + rod.url, 'success');
        }
      }
      if (bait) {
        const old = GM_getValue(K.LEARN_BAIT, null);
        if (!old || old.url !== bait.url || old.body !== bait.body) {
          GM_setValue(K.LEARN_BAIT, bait);
          log('[抓包学习] 已学习鱼饵切换接口: ' + bait.method + ' ' + bait.url, 'success');
        }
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
          if (/actfans|anchorstardiscover|wgapi/.test(url)) {
            recordCapture({ ts: Date.now(), method: (init && init.method) || 'GET', url: String(url), body: init && init.body ? String(init.body) : '' });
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
            if (this.__dafU && /actfans|anchorstardiscover|wgapi/.test(String(this.__dafU))) {
              recordCapture({ ts: Date.now(), method: this.__dafM || 'GET', url: String(this.__dafU), body: b ? String(b) : '' });
            }
          } catch (e) {}
          return origSend.apply(this, arguments);
        };
      }
    } catch (e) {}
  }

  /* 按模板重放已学习的接口：自动替换 rid/ctn/物品ID */
  function buildReplayBody(tpl, rid, itemId) {
    if (!tpl || !tpl.body) return null;
    let params;
    try { params = new URLSearchParams(tpl.body); } catch (e) { return null; }
    const out = {};
    params.forEach((v, k) => {
      if (/rid/i.test(k)) out[k] = rid;
      else if (/ctn|ccn|csrf|token/i.test(k)) out[k] = getCcnSync();
      else if (/rod|bait|fishrod|fishbait|item/i.test(k)) out[k] = String(itemId);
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
  };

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

  function itemName(it) { return (it && (it.name || it.title)) || (it && it.id) || ''; }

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
    if (tpl && tpl.body) {
      const body = buildReplayBody(tpl, rid, bait.id != null ? bait.id : bait.baitId);
      const r = await pageFetch(tpl.url, { method: 'POST', headers: FORM_H, body });
      if (r.json && Number(r.json.error) === 0) return true;
    }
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

  async function ensureBait(data) {
    const baits = data && (Array.isArray(data.baits) ? data.baits : (Array.isArray(data.baitList) ? data.baitList : null));
    if (!baits || !baits.length) return null;
    const inUse = baits.find((b) => b && b.inUse);
    if (inUse) return inUse;
    const want = pickItem(baits, state.settings.fishing.baitPref);
    if (!want) return null;
    // 节流：鱼饵自动选择失败时每 30 秒最多尝试一次，避免刷请求
    const now = Date.now();
    if (now - state.baitLastTry < 30000) return null;
    state.baitLastTry = now;
    log('[钓鱼] 当前无使用中的鱼饵，尝试自动选择: ' + (itemName(want) || want.id));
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
    const baits2 = d2 && (Array.isArray(d2.baits) ? d2.baits : (Array.isArray(d2.baitList) ? d2.baitList : null));
    const nowInUse = baits2 && baits2.find((b) => b && b.inUse);
    if (nowInUse) { state.baitWarned = false; log('[钓鱼] 鱼饵已切换: ' + (itemName(nowInUse) || nowInUse.id), 'success'); }
    return nowInUse;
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
      log('[钓鱼] 已抛竿（鱼饵: ' + (itemName(bait) || bait.id) + '），预计 ' + new Date(state.fishingNow.end).toLocaleTimeString('zh-CN', { hour12: false }) + ' 收杆');
      return;
    }
    if (Number(j.error) === 1005003) { log('[钓鱼] 鱼饵不足，已停止自动钓鱼', 'error'); stopFishing(); return; }
    if (Number(j.error) === 1001007) { log('[钓鱼] 操作失败(1001007)，尝试收杆复位'); await reelIn(); return; }
    if (Number(j.error) === 1002) { log('[钓鱼] 接口返回未登录，请先登录斗鱼账号', 'error'); return; }
    log('[钓鱼] 抛竿失败: error=' + j.error + ' msg=' + j.msg, 'warn');
  }

  async function reelIn() {
    const rid = getRoomId();
    const body = new URLSearchParams({ ctn: getCcnSync(), rid: rid }).toString();
    const r = await pageFetch(CFG.REELIN, { method: 'POST', headers: FORM_H, body });
    const j = r.json;
    if (!j) { log('[钓鱼] 收杆接口无响应', 'error'); return false; }
    if (Number(j.error) !== 0) {
      // 再次查询首页确认状态
      const r2 = await pageFetch(CFG.HOMEPAGE + '?rid=' + rid + '&opt=1');
      const d2 = r2.json && Number(r2.json.error) === 0 ? r2.json.data : null;
      if (d2 && d2.fishing && Number(d2.fishing.stat) === 0) {
        state.fishingNow.end = 0;
        log('[钓鱼] 收杆完成（服务端已复位）');
        return true;
      }
      log('[钓鱼] 收杆失败: error=' + j.error + ' msg=' + j.msg, 'warn');
      return false;
    }
    state.fishingNow.end = 0;
    const fish = (j.data && j.data.fish) || null;
    let msg = '[钓鱼] 收杆成功';
    if (fish) {
      stats.fish.count += 1;
      stats.fish.weight += Number(fish.wei) || 0;
      msg += '：获得' + (fish.name || '鱼') + (fish.wei ? (' ' + fish.wei + '斤') : '');
    }
    const awards = (j.data && Array.isArray(j.data.awards)) ? j.data.awards : [];
    for (const a of awards) {
      if (a && a.awardName) msg += '，' + a.awardName + '×' + a.awardNum;
    }
    saveStats(stats); updateButtons();
    log(msg, 'success');
    return true;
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
        const r = await pageFetch(CFG.HOMEPAGE + '?rid=' + rid + '&opt=1');
        const j = r.json;
        if (!j) { log('[钓鱼] 钓鱼首页无响应，稍后重试', 'warn'); }
        else if (Number(j.error) === 1002) { log('[钓鱼] 未登录（error 1002），请登录斗鱼后重新开启', 'error'); stopFishing(); return; }
        else if (Number(j.error) !== 0) { log('[钓鱼] 首页接口异常: ' + JSON.stringify(j), 'warn'); }
        else {
          const data = j.data || {};
          await ensureRod(data);
          const f = data.fishing || {};
          const stat = Number(f.stat);
          if (stat === 2) {
            log('[钓鱼] 检测到未收杆，立即收杆');
            await reelIn();
          } else if (stat === 1) {
            if (Date.now() >= Number(f.fishEtMs || 0)) await reelIn();
          } else if (stat === 0) {
            // 刚抛竿后服务端状态同步需要一点时间：在预计收杆时间前不再重复抛竿
            if (Date.now() < state.fishingNow.end) { /* 等待服务端状态同步 */ }
            else await castFish(data);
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
    log('[钓鱼] 自动钓鱼已启动（模式: ' + state.settings.fishing.mode + '）');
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
    try { if (state.workerWin) state.workerWin.close(); } catch (e) {}
    state.workerWin = null;
    state.workerRid = null;
  }

  async function doSnatch(bag) {
    const { cfg, token } = await getCsrf();
    const body = new URLSearchParams({ code: String(bag.code), id: String(bag.id), rid: String(bag.rid), [cfg.fieldName]: token });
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
          ranked.push({ rid: crid, anchor: d.anchorName || ('房间' + crid), bag: b, coins: s.coins, starlight: s.starlight, total: s.total, waitSec: Number(b.waitSec) || 90 });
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

  /* 处理一次 snatch 响应：返回 {kind}。kind: success/notready/exhausted/limit/auth/unknown */
  function handleSnatchResult(resp, cand, firstAttempt) {
    const j = resp.json;
    const err = j ? Number(j.error) : -999;
    const msg = j ? String(j.msg || '') : (resp.error || '网络错误');
    if (err === 0) {
      const prizes = (j.data && Array.isArray(j.data.prizeList)) ? j.data.prizeList : [];
      const s = summarizePrizes(prizes);
      stats.star.bags += 1;
      stats.star.coins += s.coins;
      stats.star.starlight += s.starlight;
      state.starSessionBags += 1;
      saveStats(stats); updateButtons();
      log('[星推荐] ✅ 房间 ' + cand.rid + ' 领取成功：金币 ' + s.coins + '，星光棒 ' + s.starlight + (s.total === 0 ? '（空包）' : ''), 'success');
      markBagDone(cand.rid, cand.bag.id);
      closeWorker();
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
      log('[星推荐] 房间 ' + cand.rid + ' 倒计时较长，进入自适应等待（每 ' + Math.round((state.settings.star.adaptivePollMs || 25000) / 1000) + ' 秒检查一次，直到可领或结束）');
      const hardDeadline = openedAt + Math.max(cand.waitSec * 1000 + 10 * 60 * 1000, 40 * 60 * 1000);
      while (state.starRunning && Date.now() < hardDeadline) {
        await sleep(state.settings.star.adaptivePollMs || 25000);
        if (!state.starRunning) { closeWorker(); return 'stop'; }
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

  let panel = null;
  function buildPanel() {
    if (panel) { document.body.appendChild(panel); return; }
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
          '<span class="daf-hint">开启后手动切换一次鱼竿/鱼饵，脚本自动记住接口参数</span></div>' +
        '<div class="daf-row"><label>钓鱼页自动开启</label><input type="checkbox" id="dafFishAuto"></div>' +
        '<div class="daf-row"><label>直播间自动钓鱼</label><input type="checkbox" id="dafAutoRoomFish">' +
          '<span class="daf-hint">进入直播间即自动钓鱼，无需再开钓鱼页</span></div>' +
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
    panel.querySelector('#dafStarBtn').addEventListener('click', () => {
      if (state.starRunning) stopStar(); else startStar();
    });
    panel.querySelector('#dafStarOnceBtn').addEventListener('click', startStarOnce);
    panel.querySelector('#dafSelftest').addEventListener('click', runSelfTest);
    panel.querySelector('#dafSave').addEventListener('click', saveSettingsFromUI);
    panel.querySelector('#dafFishMode').addEventListener('change', () => { state.settings.fishing.mode = panel.querySelector('#dafFishMode').value; saveSettings(state.settings); });
    panel.querySelector('#dafRodPref').addEventListener('change', () => { state.settings.fishing.rodPref = panel.querySelector('#dafRodPref').value; saveSettings(state.settings); });
    panel.querySelector('#dafBaitPref').addEventListener('change', () => { state.settings.fishing.baitPref = panel.querySelector('#dafBaitPref').value; saveSettings(state.settings); });
    panel.querySelector('#dafCapture').addEventListener('change', () => { state.settings.capture = panel.querySelector('#dafCapture').checked; saveSettings(state.settings); });

    syncUIFromSettings();
  }

  function syncUIFromSettings() {
    if (!panel) return;
    const s = state.settings;
    setVal('dafFishMode', s.fishing.mode);
    setVal('dafRodPref', s.fishing.rodPref);
    setVal('dafBaitPref', s.fishing.baitPref);
    setVal('dafCapture', s.capture, true);
    setVal('dafProbeLimit', s.star.probeLimit);
    setVal('dafMaxAttempts', s.star.maxAttempts);
    setVal('dafDailyAction', s.star.dailyAction);
    setVal('dafFishAuto', s.fishing.autoStart, true);
    setVal('dafAutoRoomFish', s.fishing.autoStartOnRoom, true);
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
    s.star.probeLimit = Math.min(30, Math.max(1, Number(panel.querySelector('#dafProbeLimit').value) || 12));
    s.star.maxAttempts = Math.min(5, Math.max(1, Number(panel.querySelector('#dafMaxAttempts').value) || 5));
    s.star.dailyAction = panel.querySelector('#dafDailyAction').value;
    s.fishing.autoStart = panel.querySelector('#dafFishAuto').checked;
    s.fishing.autoStartOnRoom = panel.querySelector('#dafAutoRoomFish').checked;
    s.star.bagsPerRun = Math.min(500, Math.max(0, Number(panel.querySelector('#dafBagsPerRun').value) || 0));
    s.star.dailyBagCap = Math.min(500, Math.max(0, Number(panel.querySelector('#dafDailyBagCap').value) || 0));
    s.star.jitter = panel.querySelector('#dafJitter').checked;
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
    '.daf-logline.success{color:#67c23a}.daf-logline.error{color:#f56c6c}.daf-logline.warn{color:#e6a23c}'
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
      GM_registerMenuCommand('bangbang-auto：打开面板', () => buildPanel());
      GM_registerMenuCommand('bangbang-auto：启动/停止 自动钓鱼', () => { state.fishingRunning ? stopFishing() : startFishing(); buildPanel(); });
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
    // 仅在直播间顶层页面或钓鱼页面运行；其他页面（个人中心等）不初始化
    if (!isTopWindow() && !isFishPage()) return;
    installCaptureHook();
    registerMenus();
    buildPanel();
    updateButtons();
    log('bangbang-auto 已加载。钓鱼页自动开启：' + (state.settings.fishing.autoStart ? '是' : '否') +
        '；直播间自动钓鱼：' + (state.settings.fishing.autoStartOnRoom ? '是' : '否') +
        '；建议先用「验证数据抓取」按钮做一次自检');
    if (isFishPage() && state.settings.fishing.autoStart) {
      setTimeout(startFishing, 2000);
    } else if (isTopWindow() && state.settings.fishing.autoStartOnRoom) {
      // 直播间顶层页面：等真实房间号解析出来再启动（靓号房间可能延迟几秒）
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
