/**
 * Colin 三国杀 - 家长守卫与版本控制 (Parental Guard & Version Banner)
 * 继承 CleanYourTV / 能量晶石 离线 SHA-256 挑战-应答放行机制，并接入跨端每日共享额度池
 */
(function () {
  "use strict";

  const APP_VERSION = "v1.2.0";
  const SECRET = "ColinCleanTV2026";
  const CONFIG_API = "https://energy.colinyao.fun/api/tv-config";
  const POOL_API = "https://energy.colinyao.fun/api/quota-pool";
  const SHARED_POOL_PKG = "__shared_pool__";
  const SOURCE_KEY = "web:com.colin.sanguosha";
  const APP_DISPLAY_NAME = "三国杀 PWA";
  const DEFAULT_QUOTA_MINUTES = 30;
  const DEFAULT_POOL_MINUTES = 60;

  // 1. 获取北京时间自然日 YYYY-MM-DD（与云端账本严格一致）
  function getTodayKey() {
    const d = new Date(Date.now() + 8 * 3600 * 1000);
    return d.toISOString().slice(0, 10);
  }

  // 2. 本地时长状态读取与存储（兼做断网兜底与未上报缓冲）
  function ensureTodayStorage() {
    const today = getTodayKey();
    const storedDate = localStorage.getItem("colin_sgs_usage_date");
    if (storedDate !== today) {
      localStorage.setItem("colin_sgs_usage_date", today);
      localStorage.setItem("colin_sgs_usage_seconds", "0");
      localStorage.setItem("colin_sgs_extra_seconds", "0");
      localStorage.setItem("colin_sgs_pending_delta", "0");
      localStorage.removeItem("colin_sgs_pool_cache");
    }
  }

  function getTodayUsageSeconds() {
    ensureTodayStorage();
    return parseInt(localStorage.getItem("colin_sgs_usage_seconds") || "0", 10);
  }

  function addUsageSecond() {
    const current = getTodayUsageSeconds();
    localStorage.setItem("colin_sgs_usage_seconds", String(current + 1));
    return current + 1;
  }

  function getExtraSeconds() {
    ensureTodayStorage();
    return parseInt(localStorage.getItem("colin_sgs_extra_seconds") || "0", 10);
  }

  function addExtraSeconds(sec) {
    const current = getExtraSeconds();
    localStorage.setItem("colin_sgs_extra_seconds", String(current + sec));
  }

  function getPendingDelta() {
    ensureTodayStorage();
    return Math.max(0, parseInt(localStorage.getItem("colin_sgs_pending_delta") || "0", 10));
  }

  function setPendingDelta(sec) {
    ensureTodayStorage();
    localStorage.setItem("colin_sgs_pending_delta", String(Math.max(0, Math.floor(sec))));
  }

  // 3. 配额与共享池状态
  // is_locked 语义与 CleanYourTV 对齐：true=受控拦截，false=无限制放行
  let quotaMinutes = DEFAULT_QUOTA_MINUTES;
  let isControlEnabled = true;
  let poolEnabled = true;
  let poolQuotaMinutes = DEFAULT_POOL_MINUTES;

  // 云端共享池快照（断网时降级使用本地缓存）
  let poolSnapshot = {
    synced: false,
    totalUsedSeconds: 0,
    totalExtraSeconds: 0,
    totalAllowedSeconds: DEFAULT_POOL_MINUTES * 60,
    remainingSeconds: DEFAULT_POOL_MINUTES * 60
  };
  let isSyncingPool = false;

  function loadPoolCache() {
    ensureTodayStorage();
    try {
      const raw = localStorage.getItem("colin_sgs_pool_cache");
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && parsed.date === getTodayKey()) {
          poolSnapshot = {
            synced: true,
            totalUsedSeconds: parsed.totalUsedSeconds || 0,
            totalExtraSeconds: parsed.totalExtraSeconds || 0,
            totalAllowedSeconds: parsed.totalAllowedSeconds ?? poolQuotaMinutes * 60,
            remainingSeconds: parsed.remainingSeconds ?? poolQuotaMinutes * 60
          };
        }
      }
    } catch (_) {}
  }

  function savePoolCache() {
    ensureTodayStorage();
    try {
      localStorage.setItem(
        "colin_sgs_pool_cache",
        JSON.stringify({
          date: getTodayKey(),
          ...poolSnapshot
        })
      );
    } catch (_) {}
  }

  function applyPoolState(data) {
    if (!data || typeof data.remaining_seconds !== "number") return;
    if (typeof data.pool_enabled === "boolean") poolEnabled = data.pool_enabled;
    if (typeof data.pool_quota_minutes === "number") poolQuotaMinutes = data.pool_quota_minutes;
    poolSnapshot = {
      synced: !data.degraded,
      totalUsedSeconds: data.total_used_seconds || 0,
      totalExtraSeconds: data.total_extra_seconds || 0,
      totalAllowedSeconds: data.total_allowed_seconds ?? poolQuotaMinutes * 60,
      remainingSeconds: Math.max(0, data.remaining_seconds)
    };
    savePoolCache();
  }

  function isUsingSharedPool() {
    return isControlEnabled && poolEnabled && quotaMinutes > 0;
  }

  function getEffectiveRemainingSeconds() {
    if (!isControlEnabled) return Number.POSITIVE_INFINITY;
    if (isUsingSharedPool()) {
      const pending = getPendingDelta();
      if (poolSnapshot.synced) {
        return Math.max(0, poolSnapshot.remainingSeconds - pending);
      }
      // 尚未成功联网同步过共享池，按本地已用 + 总池基线兜底
      const fallbackAllowed = poolQuotaMinutes * 60 + getExtraSeconds();
      return Math.max(0, fallbackAllowed - getTodayUsageSeconds());
    }
    // 纯审批 (quotaMinutes === 0) 或独立配额模式
    const allowed = quotaMinutes * 60 + getExtraSeconds();
    return Math.max(0, allowed - getTodayUsageSeconds());
  }

  async function syncCloudConfig() {
    try {
      const resp = await fetch(`${CONFIG_API}?t=${Date.now()}`, { signal: AbortSignal.timeout(3500) });
      if (resp.ok) {
        const list = await resp.json();
        const sharedCfg = list.find((item) => item.package_name === SHARED_POOL_PKG);
        if (sharedCfg) {
          poolEnabled = sharedCfg.is_locked !== false;
          poolQuotaMinutes = sharedCfg.daily_quota_minutes ?? DEFAULT_POOL_MINUTES;
          localStorage.setItem("colin_sgs_pool_enabled", poolEnabled ? "1" : "0");
          localStorage.setItem("colin_sgs_pool_quota", String(poolQuotaMinutes));
        }
        const cfg = list.find((item) => item.package_name === "com.colin.sanguosha");
        if (cfg) {
          quotaMinutes = cfg.daily_quota_minutes ?? DEFAULT_QUOTA_MINUTES;
          isControlEnabled = cfg.is_locked !== false;
          localStorage.setItem("colin_sgs_cloud_quota", String(quotaMinutes));
          localStorage.setItem("colin_sgs_cloud_locked", isControlEnabled ? "1" : "0");
          return;
        }
      }
    } catch (_) {}
    // 降级使用本地存储或保底
    const localQ = localStorage.getItem("colin_sgs_cloud_quota");
    if (localQ !== null) quotaMinutes = parseInt(localQ, 10);
    const localL = localStorage.getItem("colin_sgs_cloud_locked");
    if (localL !== null) isControlEnabled = localL === "1";
    const localPE = localStorage.getItem("colin_sgs_pool_enabled");
    if (localPE !== null) poolEnabled = localPE === "1";
    const localPQ = localStorage.getItem("colin_sgs_pool_quota");
    if (localPQ !== null) poolQuotaMinutes = parseInt(localPQ, 10);
  }

  async function syncSharedPool(extraToReport = 0) {
    if (!isUsingSharedPool() && extraToReport <= 0) return;
    if (isSyncingPool && extraToReport <= 0) return;

    const deltaToSend = isUsingSharedPool() ? getPendingDelta() : 0;
    isSyncingPool = true;
    try {
      let resp;
      if (deltaToSend > 0 || extraToReport > 0) {
        resp = await fetch(POOL_API, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            source_key: SOURCE_KEY,
            app_name: APP_DISPLAY_NAME,
            delta_seconds: deltaToSend,
            extra_seconds: extraToReport
          }),
          signal: AbortSignal.timeout(4000)
        });
      } else {
        resp = await fetch(`${POOL_API}?t=${Date.now()}`, {
          signal: AbortSignal.timeout(4000)
        });
      }

      if (resp && resp.ok) {
        const data = await resp.json();
        if (deltaToSend > 0) {
          setPendingDelta(Math.max(0, getPendingDelta() - deltaToSend));
        }
        applyPoolState(data);
        checkLimit();
      }
    } catch (_) {
      // 断网保留 pendingDelta，下次自动补报
    } finally {
      isSyncingPool = false;
    }
  }

  // 页面切后台或关闭时尽量用 keepalive 推送尾段耗时
  function flushOnBackground() {
    if (!isUsingSharedPool()) return;
    const delta = getPendingDelta();
    if (delta <= 0) return;
    try {
      fetch(POOL_API, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          source_key: SOURCE_KEY,
          app_name: APP_DISPLAY_NAME,
          delta_seconds: delta
        }),
        keepalive: true
      }).then((resp) => {
        if (resp.ok) setPendingDelta(Math.max(0, getPendingDelta() - delta));
      }).catch(() => {});
    } catch (_) {}
  }

  // 4. SHA-256 挑战放行算法 (与 CleanYourTV / tv-helper.html 100% 对齐)
  async function verifyPasscode(challenge, inputCode) {
    const durations = [
      { opt: 0, minutes: 30, label: "30 分钟" },
      { opt: 1, minutes: 45, label: "45 分钟" },
      { opt: 2, minutes: 60, label: "60 分钟" },
      { opt: 3, minutes: 1440, label: "全天无限" },
      { opt: 4, minutes: 0.5, label: "30 秒测试" },
    ];
    for (const d of durations) {
      const payload = `${challenge}:${d.opt}:${SECRET}`;
      const data = new TextEncoder().encode(payload);
      const hashBuffer = await crypto.subtle.digest("SHA-256", data);
      const view = new DataView(hashBuffer);
      const val = view.getInt32(0, false);
      const expected = (Math.abs(val) % 10000).toString().padStart(4, "0");
      if (expected === inputCode) {
        return d;
      }
    }
    return null;
  }

  // 5. 生成当前挑战码
  let currentChallenge = Math.floor(1000 + Math.random() * 9000);

  // 6. UI: 注入样式与全屏锁屏遮罩
  function injectStylesAndUI() {
    const style = document.createElement("style");
    style.textContent = `
      #colin-version-badge {
        position: fixed;
        bottom: 8px;
        right: 8px;
        z-index: 99999;
        background: rgba(20, 20, 25, 0.75);
        color: #d4af37;
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
        font-size: 11px;
        padding: 4px 10px;
        border-radius: 12px;
        border: 1px solid rgba(212, 175, 55, 0.35);
        backdrop-filter: blur(8px);
        pointer-events: auto;
        cursor: pointer;
        user-select: none;
        letter-spacing: 0.5px;
        transition: all 0.2s ease;
      }
      #colin-version-badge:hover {
        background: rgba(35, 35, 45, 0.95);
        border-color: #d4af37;
      }
      #colin-lock-mask {
        display: none;
        position: fixed;
        inset: 0;
        z-index: 99999999;
        background: radial-gradient(circle at center, rgba(30, 25, 20, 0.98), rgba(10, 10, 12, 0.99));
        backdrop-filter: blur(25px);
        -webkit-backdrop-filter: blur(25px);
        flex-direction: column;
        align-items: center;
        justify-content: center;
        font-family: "PingFang SC", "Microsoft YaHei", sans-serif;
        color: #f5ecd5;
        padding: 20px;
        box-sizing: border-box;
      }
      #colin-lock-card {
        background: rgba(30, 26, 22, 0.9);
        border: 2px solid #b8860b;
        border-radius: 16px;
        box-shadow: 0 0 30px rgba(184, 134, 11, 0.35);
        width: 90%;
        max-width: 440px;
        padding: 24px;
        text-align: center;
      }
      .colin-lock-title {
        font-size: 24px;
        font-weight: bold;
        color: #d4af37;
        margin-bottom: 8px;
        letter-spacing: 2px;
      }
      .colin-lock-sub {
        font-size: 14px;
        color: #aaa;
        margin-bottom: 20px;
      }
      .colin-challenge-box {
        background: rgba(0, 0, 0, 0.5);
        border: 1px dashed #d4af37;
        border-radius: 10px;
        padding: 12px;
        margin-bottom: 20px;
      }
      .colin-challenge-label {
        font-size: 12px;
        color: #888;
        margin-bottom: 4px;
      }
      .colin-challenge-code {
        font-family: ui-monospace, Menlo, monospace;
        font-size: 32px;
        font-weight: 800;
        color: #ffcc00;
        letter-spacing: 6px;
      }
      .colin-input-group {
        display: flex;
        gap: 10px;
        justify-content: center;
        margin-bottom: 12px;
      }
      .colin-passcode-input {
        width: 140px;
        font-size: 22px;
        text-align: center;
        font-family: ui-monospace, Menlo, monospace;
        letter-spacing: 4px;
        border: 2px solid #555;
        background: #111;
        color: #fff;
        border-radius: 8px;
        padding: 8px;
        outline: none;
      }
      .colin-passcode-input:focus {
        border-color: #d4af37;
      }
      .colin-unlock-btn {
        background: linear-gradient(135deg, #b8860b, #d4af37);
        color: #111;
        font-weight: bold;
        border: none;
        border-radius: 8px;
        padding: 0 18px;
        cursor: pointer;
        font-size: 16px;
        transition: transform 0.1s;
      }
      .colin-unlock-btn:active {
        transform: scale(0.96);
      }
      .colin-lock-tip {
        font-size: 12px;
        color: #777;
        line-height: 1.5;
      }
    `;
    document.head.appendChild(style);

    // 版本角标
    const badge = document.createElement("div");
    badge.id = "colin-version-badge";
    badge.innerHTML = `🛡️ ${APP_VERSION}`;
    badge.title = "点击查看今日军务时长";
    badge.onclick = () => {
      const localMin = Math.floor(getTodayUsageSeconds() / 60);
      if (!isControlEnabled) {
        alert(`⚔️ Colin 的三国杀\n\n版本：${APP_VERSION}\n模式：无限制放行\n本机已战：${localMin} 分钟`);
        return;
      }
      if (isUsingSharedPool()) {
        const remMin = Math.ceil(getEffectiveRemainingSeconds() / 60);
        const totalMin = Math.floor((poolSnapshot.synced ? poolSnapshot.totalAllowedSeconds : poolQuotaMinutes * 60 + getExtraSeconds()) / 60);
        const familyUsedMin = Math.floor(((poolSnapshot.synced ? poolSnapshot.totalUsedSeconds : getTodayUsageSeconds()) + getPendingDelta()) / 60);
        alert(`⚔️ Colin 的三国杀\n\n版本：${APP_VERSION}\n模式：家庭共享总池\n全家庭已用：${familyUsedMin} / ${totalMin} 分钟\n今日剩余：${remMin} 分钟\n本机已战：${localMin} 分钟`);
        return;
      }
      const totalMin = quotaMinutes + Math.floor(getExtraSeconds() / 60);
      const modeName = quotaMinutes === 0 ? "纯审批管控" : "独立配额管控";
      alert(`⚔️ Colin 的三国杀\n\n版本：${APP_VERSION}\n模式：${modeName}\n今日已战：${localMin} 分钟\n今日限额：${totalMin} 分钟`);
    };
    document.body.appendChild(badge);

    // 锁屏遮罩
    const mask = document.createElement("div");
    mask.id = "colin-lock-mask";
    mask.innerHTML = `
      <div id="colin-lock-card">
        <div class="colin-lock-title">🏯 今日军务已毕</div>
        <div class="colin-lock-sub" id="colin-lock-sub-text">主公鞍马劳顿，请注意休息护眼！</div>
        
        <div class="colin-challenge-box">
          <div class="colin-challenge-label">向爸爸报出挑战码以获得放行：</div>
          <div class="colin-challenge-code" id="colin-challenge-text">${currentChallenge}</div>
        </div>

        <div class="colin-input-group">
          <input type="number" id="colin-input-code" class="colin-passcode-input" placeholder="0000" maxlength="4" pattern="[0-9]*" inputmode="numeric">
          <button id="colin-submit-btn" class="colin-unlock-btn">核销放行</button>
        </div>

        <div class="colin-lock-tip">
          爸爸可在手机【能量晶石 · 家长助手】中输入挑战码生成放行码。<br>
          适度游戏益脑，沉迷游戏伤身。
        </div>
      </div>
    `;
    document.body.appendChild(mask);

    // 绑定放行校验事件
    const input = mask.querySelector("#colin-input-code");
    const btn = mask.querySelector("#colin-submit-btn");

    async function handleUnlock() {
      const code = input.value.trim();
      if (!/^\d{4}$/.test(code)) {
        alert("请输入4位纯数字放行码！");
        return;
      }
      const verified = await verifyPasscode(currentChallenge, code);
      if (verified) {
        const addedSec = Math.floor(verified.minutes * 60);
        if (isUsingSharedPool()) {
          // 选项 1：共享池放行码直接加给全家庭共享总池并同步云端
          poolSnapshot.totalExtraSeconds += addedSec;
          poolSnapshot.totalAllowedSeconds += addedSec;
          poolSnapshot.remainingSeconds += addedSec;
          savePoolCache();
          addExtraSeconds(addedSec);
          syncSharedPool(addedSec);
          alert(`🎉 放行成功！家庭共享总池已增加：${verified.label}，主公请继续出战！`);
        } else {
          // 纯审批 / 独立模式仅放行当前应用，不占共享池
          addExtraSeconds(addedSec);
          alert(`🎉 放行成功！已增加时长：${verified.label}，主公请继续出战！`);
        }
        input.value = "";
        hideLock();
      } else {
        alert("❌ 放行码错误，请找爸爸重新确认！");
        input.value = "";
      }
    }

    btn.onclick = handleUnlock;
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter") handleUnlock();
    });
  }

  function showLock() {
    const mask = document.getElementById("colin-lock-mask");
    if (!mask) return;
    currentChallenge = Math.floor(1000 + Math.random() * 9000);
    const codeEl = document.getElementById("colin-challenge-text");
    if (codeEl) codeEl.textContent = String(currentChallenge);
    const subEl = document.getElementById("colin-lock-sub-text");
    if (subEl) {
      subEl.textContent = isUsingSharedPool()
        ? `今日家庭共享娱乐额度（${poolQuotaMinutes} 分钟）已用完，请注意休息护眼！`
        : "主公鞍马劳顿，请注意休息护眼！";
    }
    mask.style.display = "flex";
  }

  function hideLock() {
    const mask = document.getElementById("colin-lock-mask");
    if (mask) mask.style.display = "none";
  }

  // 7. 心跳监控与时间判定
  function isLockVisible() {
    const mask = document.getElementById("colin-lock-mask");
    return Boolean(mask && mask.style.display === "flex");
  }

  function checkLimit() {
    const isShowing = isLockVisible();

    if (!isControlEnabled) {
      if (isShowing) hideLock();
      return;
    }

    const remaining = getEffectiveRemainingSeconds();
    if (remaining <= 0) {
      if (!isShowing) showLock();
    } else {
      if (isShowing) hideLock();
    }
  }

  function startHeartbeat() {
    setInterval(() => {
      // 仅在页面可见且未锁屏时计入使用时间
      if (!document.hidden && !isLockVisible()) {
        addUsageSecond();
        if (isUsingSharedPool()) {
          setPendingDelta(getPendingDelta() + 1);
        }
      }
      checkLimit();
    }, 1000);

    // 每 30 秒与云端共享池双向同步一次（上报增量 + 拉取跨端余量）
    setInterval(() => {
      syncSharedPool(0);
    }, 30000);

    // 每 2 分钟从能量晶石同步一次云端策略配置并立即应用
    setInterval(async () => {
      await syncCloudConfig();
      await syncSharedPool(0);
      checkLimit();
    }, 120000);

    document.addEventListener("visibilitychange", () => {
      if (document.hidden) {
        flushOnBackground();
      } else {
        syncSharedPool(0);
      }
    });
    window.addEventListener("pagehide", flushOnBackground);
  }

  // 8. 启动
  document.addEventListener("DOMContentLoaded", async () => {
    injectStylesAndUI();
    loadPoolCache();
    await syncCloudConfig();
    await syncSharedPool(0);
    checkLimit();
    startHeartbeat();
  });
})();
