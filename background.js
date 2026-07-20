/**
 * background.js — event page / service worker
 *
 * 职责:接收 popup 的 openUrls 消息,批量创建标签页。
 * 放在 background 里执行是为了避免 popup 关闭后任务被中断。
 *
 * 消息格式:
 *   { type: "openUrls", payload: { urls: string[], focusFirst: boolean } }
 * 返回:
 *   { ok: true, opened, skipped }  或  { ok: false, error }
 */

const browserPoly = (typeof browser !== "undefined") ? browser : chrome;

/**
 * 判断 URL 是否可被浏览器作为标签页直接打开。
 * Firefox 会拒绝某些非法 URL(抛错),这里提前过滤。
 */
function isValidTabUrl(url) {
  try {
    const u = new URL(url);
    // 允许 http/https/ftp/file 等;伪协议已由上游过滤,这里只兜底
    return ["http:", "https:", "ftp:", "file:"].includes(u.protocol);
  } catch (_) {
    return false;
  }
}

/**
 * 批量打开 URL。
 * @param {string[]} urls
 * @param {boolean} focusFirst 是否在全部打开后激活第一个标签
 * @returns {Promise<{opened:number, skipped:number}>}
 */
async function openUrls(urls, focusFirst) {
  let opened = 0;
  let skipped = 0;
  let firstTabId = null;

  for (const url of urls) {
    if (!isValidTabUrl(url)) {
      skipped++;
      continue;
    }
    try {
      const tab = await browserPoly.tabs.create({ url, active: false });
      if (tab && tab.id != null) {
        if (firstTabId === null) firstTabId = tab.id;
        opened++;
      } else {
        skipped++;
      }
    } catch (err) {
      console.warn("tabs.create failed for", url, err);
      skipped++;
    }
  }

  if (focusFirst && firstTabId !== null) {
    try {
      await browserPoly.tabs.update(firstTabId, { active: true });
      // 同时把所属窗口提到前台
      const tab = await browserPoly.tabs.get(firstTabId);
      if (tab && tab.windowId != null) {
        await browserPoly.windows.update(tab.windowId, { focused: true });
      }
    } catch (err) {
      console.warn("focus tab failed:", err);
    }
  }

  return { opened, skipped };
}

browserPoly.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (!message) return false;

  if (message.type === "openUrls") {
    const { urls = [], focusFirst = false } = message.payload || {};
    if (!Array.isArray(urls) || urls.length === 0) {
      sendResponse({ ok: false, error: "没有可打开的链接" });
      return false;
    }
    openUrls(urls, focusFirst)
      .then(({ opened, skipped }) => sendResponse({ ok: true, opened, skipped }))
      .catch((err) => sendResponse({ ok: false, error: (err && err.message) || String(err) }));
    return true; // 异步 sendResponse
  }

  if (message.type === "boxSelect") {
    // 在活动标签页注入框选覆盖层。由于 popup 会关闭,
    // 结果通过 storage.local 回传给下一次打开的 popup。
    startBoxSelect(message.payload || {})
      .then((r) => sendResponse(r))
      .catch((err) => sendResponse({ ok: false, error: (err && err.message) || String(err) }));
    return true;
  }

  return false;
});

// ---------- 框选提取 ----------
/**
 * 在指定(或当前活动)标签页注入 box-select 覆盖层,等待用户拖拽框选,
 * 完成后把结果写入 storage.local 供 popup 读取。
 *
 * 为避免"读到上次历史结果",采用 sessionId 握手:
 *  - 本函数生成唯一 sessionId,先注入 window.__OML_BOX_CONFIG__,再注入覆盖层
 *  - 覆盖层把结果连同同一个 sessionId 写回 window.__OML_BOX_RESULT__
 *  - 轮询时只接受 sessionId 匹配的结果,写入 storage 时也带上 sessionId
 *  - popup 打开时只认 sessionId 匹配且时间戳新鲜的结果
 *
 * @param {{tabId?: number, tabUrl?: string}} payload
 * @returns {Promise<{ok:true, started:boolean, sessionId:string} | {ok:false, error:string}>}
 */
async function startBoxSelect(payload = {}) {
  let tabId = payload.tabId;
  let tabUrl = payload.tabUrl;
  if (tabId == null) {
    const [tab] = await browserPoly.tabs.query({ active: true, currentWindow: true });
    if (!tab || tab.id == null) return { ok: false, error: "未找到活动标签页" };
    tabId = tab.id;
    tabUrl = tab.url;
  }
  if (!/^https?:/i.test(tabUrl || "")) {
    return { ok: false, error: "当前页面不支持框选(about / 内部页面)" };
  }

  // 生成本次会话唯一标识
  const sessionId = "oml_" + Date.now() + "_" + Math.random().toString(36).slice(2, 8);

  // 1) 先写入 config(供覆盖层读取 sessionId)
  await browserPoly.scripting.executeScript({
    target: { tabId },
    func: (cfg) => { window.__OML_BOX_CONFIG__ = cfg; window.__OML_BOX_RESULT__ = undefined; },
    args: [{ sessionId, ts: Date.now() }],
  });

  // 2) 注入覆盖层(若已存在会先拆除旧的再启动新的)
  await browserPoly.scripting.executeScript({
    target: { tabId },
    files: ["content/box-select.js"],
  });

  // 3) 写"待取"标记(带 sessionId),并清除任何旧的结果
  await browserPoly.storage.local.set({
    oml_box_select_pending: { tabId, sessionId, ts: Date.now() },
  });
  await browserPoly.storage.local.remove("oml_box_select_result");

  // 4) 后台轮询:用户松开/取消后,把"本次 sessionId"的结果写进 storage
  pollBoxSelectResult(tabId, sessionId).catch((err) => {
    console.warn("pollBoxSelectResult failed:", err);
  });

  return { ok: true, started: true, sessionId };
}

/**
 * 轮询读取框选结果。最长等待 60s,每 300ms 检查一次。
 * 只接受 sessionId 匹配的结果。
 */
async function pollBoxSelectResult(tabId, sessionId) {
  const MAX_WAIT_MS = 60_000;
  const INTERVAL_MS = 300;
  const start = Date.now();

  while (Date.now() - start < MAX_WAIT_MS) {
    try {
      const results = await browserPoly.scripting.executeScript({
        target: { tabId },
        func: (expectedSid) => {
          const result = window.__OML_BOX_RESULT__;
          if (!result || result.sessionId !== expectedSid) {
            return { done: false };
          }
          return { done: true, links: result.links }; // links: string[] | null
        },
        args: [sessionId],
      });
      const data = results && results[0] && results[0].result;
      if (data && data.done) {
        // 写入结果时带上 sessionId,popup 据此确认是本次结果
        await browserPoly.storage.local.set({
          oml_box_select_result: { sessionId, links: data.links || [], ts: Date.now() },
        });
        await browserPoly.storage.local.remove("oml_box_select_pending");
        return;
      }
    } catch (err) {
      // 标签页关闭或导航离开会抛错,清除 pending
      console.warn("poll error:", err);
      await browserPoly.storage.local.remove("oml_box_select_pending");
      return;
    }
    await new Promise((r) => setTimeout(r, INTERVAL_MS));
  }

  // 超时:清除标记并尝试拆除覆盖层
  await browserPoly.storage.local.remove("oml_box_select_pending");
  try {
    await browserPoly.scripting.executeScript({
      target: { tabId },
      func: () => { if (window.__OML_BOX_SELECT__ && window.__OML_BOX_SELECT__.teardown) window.__OML_BOX_SELECT__.teardown(); },
    });
  } catch (_) { /* 忽略 */ }
}
