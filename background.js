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
 * @param {{tabId?: number, tabUrl?: string}} payload
 * @returns {Promise<{ok:true, started:boolean} | {ok:false, error:string}>}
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

  // 注入覆盖层
  await browserPoly.scripting.executeScript({
    target: { tabId },
    files: ["content/box-select.js"],
  });

  // 写一个"待取"标记,popup 打开时会据此轮询读取结果
  await browserPoly.storage.local.set({
    oml_box_select_pending: { tabId, ts: Date.now() },
  });

  // 后台轮询:用户松开鼠标或按 Esc 后,页面会把结果写到 window.__OML_BOX_RESULT__,
  // 我们再注入一次脚本把它读出来,写进 storage 并清除 pending。
  pollBoxSelectResult(tabId).catch((err) => {
    console.warn("pollBoxSelectResult failed:", err);
  });

  return { ok: true, started: true };
}

/**
 * 轮询读取框选结果。最长等待 60s,每 300ms 检查一次。
 */
async function pollBoxSelectResult(tabId) {
  const MAX_WAIT_MS = 60_000;
  const INTERVAL_MS = 300;
  const start = Date.now();

  while (Date.now() - start < MAX_WAIT_MS) {
    try {
      const results = await browserPoly.scripting.executeScript({
        target: { tabId },
        func: () => {
          // 若覆盖层已拆除,说明用户已完成或取消
          const state = window.__OML_BOX_SELECT__;
          const result = window.__OML_BOX_RESULT__;
          if (result === undefined) return { done: false };
          return { done: true, links: result }; // links: string[] | null
        },
      });
      const data = results && results[0] && results[0].result;
      if (data && data.done) {
        await browserPoly.storage.local.set({
          oml_box_select_result: { links: data.links || [], ts: Date.now() },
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

  // 超时:再尝试拆除覆盖层并清除标记
  await browserPoly.storage.local.remove("oml_box_select_pending");
  try {
    await browserPoly.scripting.executeScript({
      target: { tabId },
      func: () => { if (window.__OML_BOX_SELECT__ && window.__OML_BOX_SELECT__.teardown) window.__OML_BOX_SELECT__.teardown(); },
    });
  } catch (_) { /* 忽略 */ }
}
