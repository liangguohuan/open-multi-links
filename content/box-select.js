/**
 * content/box-select.js
 *
 * 在页面顶层注入一个全屏覆盖层,允许用户用鼠标拖拽一个矩形,
 * 实时高亮"与矩形相交"的 <a>,松开后返回这些链接。
 *
 * 触发方式:由 background 通过 scripting.executeScript({ files }) 注入。
 *   注入前 background 会先注入 window.__OML_BOX_CONFIG__ = { sessionId, ts }。
 *   本脚本读取该 config,把结果连同 sessionId 一起写回 window.__OML_BOX_RESULT__,
 *   以便 background 轮询时能区分"本次"与"历史"结果。
 *
 * 重复注入时,会先拆除上一次的覆盖层再启动新的(支持连续多次框选)。
 */
(() => {
  // 若已有覆盖层在运行,先拆除,再启动新的(允许连续多次框选)
  if (window.__OML_BOX_SELECT__ && typeof window.__OML_BOX_SELECT__.teardown === "function") {
    try { window.__OML_BOX_SELECT__.teardown(); } catch (_) { /* 忽略 */ }
  }

  // 读取本次会话标识(由 background 注入)
  const sessionId =
    (window.__OML_BOX_CONFIG__ && window.__OML_BOX_CONFIG__.sessionId) ||
    ("oml_" + Date.now() + "_" + Math.random().toString(36).slice(2, 8));

  // ------------- 工具 -------------
  const ABS_URL = (href, base) => {
    try { return new URL(href, base).href; } catch (_) { return null; }
  };
  const isRealLink = (url) => {
    if (!url) return false;
    const l = url.toLowerCase();
    return !l.startsWith("javascript:") && !l.startsWith("mailto:") &&
           !l.startsWith("data:") && !l.startsWith("chrome:") &&
           !l.startsWith("about:") && !l.startsWith("tel:");
  };

  /** 缓存页面中所有有效 <a>,带其矩形信息 */
  function collectAnchors() {
    const list = [];
    const anchors = document.querySelectorAll("a[href]");
    for (const a of anchors) {
      const href = a.getAttribute("href") || "";
      const abs = ABS_URL(href, document.baseURI);
      if (!isRealLink(abs)) continue;
      // getClientRects 返回该元素在每一行的矩形(跨行链接会有多个)
      const rects = a.getClientRects();
      if (!rects || rects.length === 0) continue;
      // 把所有 rect 都收下,任一行与框选矩形相交即视为命中
      const rectList = [];
      for (const r of rects) {
        // 过滤零尺寸/不可见的行
        if (r.width <= 0 || r.height <= 0) continue;
        rectList.push({ left: r.left, top: r.top, right: r.right, bottom: r.bottom });
      }
      if (rectList.length === 0) continue;
      list.push({ a, abs, rects: rectList });
    }
    return list;
  }

  // ------------- UI 构建 -------------
  const overlay = document.createElement("div");
  overlay.id = "__oml_box_overlay__";
  overlay.style.cssText = [
    "position:fixed", "inset:0", "z-index:2147483647",
    "cursor:crosshair", "background:rgba(31,111,235,0.06)",
    "user-select:none", "-webkit-user-select:none",
  ].join(";") + ";";

  const hint = document.createElement("div");
  hint.style.cssText = [
    "position:fixed", "top:12px", "left:50%", "transform:translateX(-50%)",
    "padding:8px 14px", "background:rgba(31,111,235,0.95)", "color:#fff",
    "border-radius:6px", "font:13px/1.4 -apple-system,Segoe UI,sans-serif",
    "box-shadow:0 2px 12px rgba(0,0,0,0.25)", "z-index:2147483647",
    "pointer-events:none", "white-space:nowrap",
  ].join(";") + ";";
  hint.textContent = "拖拽框选要打开的链接  ·  Esc 取消";

  const box = document.createElement("div");
  box.style.cssText = [
    "position:fixed", "border:2px solid #1f6feb",
    "background:rgba(31,111,235,0.12)", "pointer-events:none",
    "display:none",
  ].join(";") + ";";

  // 每个被命中链接的高亮框
  const highlightLayer = document.createElement("div");
  highlightLayer.style.cssText = "position:fixed;inset:0;pointer-events:none;z-index:2147483646;";
  const highlights = []; // {el, anchor}

  const root = document.createElement("div");
  root.style.cssText = "position:fixed;inset:0;z-index:2147483645;";
  root.appendChild(highlightLayer);
  root.appendChild(overlay);
  root.appendChild(box);
  root.appendChild(hint);
  document.documentElement.appendChild(root);

  // ------------- 状态 -------------
  const state = {
    active: true,
    startX: 0, startY: 0,
    dragging: false,
    anchors: collectAnchors(),
    result: null, // 选中后填充
  };
  window.__OML_BOX_SELECT__ = { active: true, state, teardown };

  // ------------- 命中检测 -------------
  /**
   * 两个轴对齐矩形是否相交(含边界相切)。
   * box:[bx1,by1]-[bx2,by2],r:[r.left,r.top]-[r.right,r.bottom]
   */
  function rectsIntersect(bx1, by1, bx2, by2, r) {
    return r.right >= bx1 && r.left <= bx2 && r.bottom >= by1 && r.top <= by2;
  }

  function clearHighlights() {
    for (const h of highlights) h.el.remove();
    highlights.length = 0;
  }

  /**
   * 更新高亮:任一行的 rect 与框选矩形相交,则该链接命中。
   * 为避免同一链接跨多行时画多个高亮框,每个命中的链接用其 getBoundingClientRect
   * 的外包框画一个高亮。
   */
  function updateHighlights(x1, y1, x2, y2) {
    clearHighlights();
    for (const item of state.anchors) {
      const hit = item.rects.some((r) => rectsIntersect(x1, y1, x2, y2, r));
      if (!hit) continue;
      // 用元素整体外包框画高亮,视觉更整齐
      const br = item.a.getBoundingClientRect();
      const hl = document.createElement("div");
      hl.style.cssText = [
        "position:fixed",
        `left:${br.left}px`, `top:${br.top}px`,
        `width:${br.width}px`, `height:${br.height}px`,
        "background:rgba(22,163,74,0.28)", "outline:2px solid #16a34a",
        "border-radius:2px",
      ].join(";") + ";";
      highlightLayer.appendChild(hl);
      highlights.push({ el: hl, anchor: item });
    }
  }

  // ------------- 事件 -------------
  overlay.addEventListener("mousedown", (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    state.dragging = true;
    state.startX = e.clientX;
    state.startY = e.clientY;
    box.style.display = "block";
    box.style.left = state.startX + "px";
    box.style.top = state.startY + "px";
    box.style.width = "0px";
    box.style.height = "0px";
  });

  overlay.addEventListener("mousemove", (e) => {
    if (!state.dragging) return;
    const x1 = Math.min(state.startX, e.clientX);
    const y1 = Math.min(state.startY, e.clientY);
    const x2 = Math.max(state.startX, e.clientX);
    const y2 = Math.max(state.startY, e.clientY);
    box.style.left = x1 + "px";
    box.style.top = y1 + "px";
    box.style.width = (x2 - x1) + "px";
    box.style.height = (y2 - y1) + "px";
    updateHighlights(x1, y1, x2, y2);
  });

  overlay.addEventListener("mouseup", (e) => {
    if (!state.dragging) return;
    state.dragging = false;
    const x1 = Math.min(state.startX, e.clientX);
    const y1 = Math.min(state.startY, e.clientY);
    const x2 = Math.max(state.startX, e.clientX);
    const y2 = Math.max(state.startY, e.clientY);

    // 太小的框视为误触
    if ((x2 - x1) < 5 && (y2 - y1) < 5) {
      teardown();
      finish([]);
      return;
    }

    const chosen = highlights.map((h) => h.anchor.abs);
    const unique = Array.from(new Set(chosen));
    teardown();
    finish(unique);
  });

  document.addEventListener("keydown", onKeyDown, true);
  function onKeyDown(e) {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      teardown();
      finish(null);
    }
  }

  // ------------- 清理 -------------
  function teardown() {
    state.active = false;
    // 保留 teardown 引用以便重复注入时能再次清理
    window.__OML_BOX_SELECT__ = { active: false, teardown };
    document.removeEventListener("keydown", onKeyDown, true);
    if (root.parentNode) root.parentNode.removeChild(root);
  }

  /**
   * 把框选结果主动回传给 background。
   *
   * 不再依赖 background 轮询读取 window 变量(那种方式在 Chrome 的
   * service worker 里不可靠——SW 会在 ~30s 后被回收,长轮询会丢失)。
   * 改为覆盖层在用户操作完成时主动 sendMessage,background 收到后
   * 立即写入 storage,Popup 重开时读取。Firefox / Chrome 都可靠。
   */
  function finish(links) {
    const api = (typeof chrome !== "undefined") ? chrome : browser;
    try {
      api.runtime.sendMessage({
        type: "boxSelectResult",
        payload: { sessionId, links, ts: Date.now() },
      }).catch(() => {
        // popup 可能已关闭导致无监听者,属正常;background 仍会收到
      });
    } catch (_) {
      // 连接异常时退化为写 window(尽力而为)
      window.__OML_BOX_RESULT__ = { sessionId, links, ts: Date.now() };
    }
  }

  // 防止页面滚动影响框选
  overlay.addEventListener("contextmenu", (e) => e.preventDefault());
})();
