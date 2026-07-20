/**
 * content/extract.js
 *
 * 由 popup 通过 browser.scripting.executeScript({ files: ["content/extract.js"] }) 注入。
 * 必须返回一个值(executeScript 的 result 即函数返回值)。
 *
 * 返回结构: { links: string[], text: string }
 *   - links: 从当前选区中提取到的、规范化后的 URL 数组(可能含重复,由 popup 去重)
 *   - text : 选区的纯文本(便于调试)
 *
 * 注:作为注入文件执行时,函数体直接在页面顶层运行,
 *     最后一行表达式的值即为 executeScript 返回的 result。
 */
(() => {
  const result = { links: [], text: "" };

  const sel = window.getSelection();
  if (!sel || sel.isCollapsed || sel.rangeCount === 0) {
    return result;
  }

  // 1) 选区纯文本
  const text = sel.toString();
  result.text = text;

  /** @type {Set<string>} 收集到的原始链接(可能含协议或裸域名) */
  const found = new Set();

  // 2) 从选区纯文本中提取 URL / 裸域名
  const fullRe = /https?:\/\/[^\s<>"')\]]+/gi;
  let m;
  while ((m = fullRe.exec(text)) !== null) {
    found.add(m[0].replace(/[.,;:!?>]+$/, ""));
  }
  const bareRe = /(?<![@\w./-])(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,24}(?::\d+)?(?:\/[^\s<>"')\]]*)?/gi;
  while ((m = bareRe.exec(text)) !== null) {
    found.add("https://" + m[0].replace(/[.,;:!?>]+$/, ""));
  }

  // 3) 从选中范围内的 <a> 元素提取 href
  try {
    const fragment = sel.getRangeAt(0).cloneContents();
    const anchors = fragment.querySelectorAll ? fragment.querySelectorAll("a[href]") : [];
    for (const a of anchors) {
      const href = (a.getAttribute("href") || "").trim();
      if (!href) continue;
      // 相对链接用页面 base 解析为绝对
      try {
        const abs = new URL(href, document.baseURI).href;
        found.add(abs);
      } catch (_) {
        // 解析失败的忽略
      }
    }
  } catch (_) {
    // cloneContents 在某些页面可能抛错,忽略,仅用文本结果
  }

  // 4) 规范化与过滤
  const out = [];
  for (const raw of found) {
    const lower = raw.toLowerCase();
    if (lower.startsWith("javascript:")) continue;
    if (lower.startsWith("mailto:")) continue;
    if (lower.startsWith("data:")) continue;
    if (lower.startsWith("chrome:")) continue;
    if (lower.startsWith("about:")) continue;
    out.push(raw);
  }

  result.links = out;
  return result;
})();
