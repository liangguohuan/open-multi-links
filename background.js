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
  if (!message || message.type !== "openUrls") return false;

  const { urls = [], focusFirst = false } = message.payload || {};
  if (!Array.isArray(urls) || urls.length === 0) {
    sendResponse({ ok: false, error: "没有可打开的链接" });
    return false;
  }

  openUrls(urls, focusFirst)
    .then(({ opened, skipped }) => sendResponse({ ok: true, opened, skipped }))
    .catch((err) => sendResponse({ ok: false, error: (err && err.message) || String(err) }));

  // 表示将异步调用 sendResponse
  return true;
});
