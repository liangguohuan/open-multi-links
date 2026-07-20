/**
 * content/box-select.js
 *
 * 在页面顶层注入一个全屏覆盖层,允许用户用鼠标拖拽一个矩形,
 * 实时高亮"中心点落在矩形内"的 <a>,松开后返回这些链接。
 *
 * 触发方式:由 background 通过 scripting.executeScript 注入,注入时
 *            通过 window.__OML_BOX_SELECT__() 暴露的入口启动。
 *
 * 注:覆盖层、样式、事件全部挂在一个根节点下,结束时整体移除,不污染页面。
 */
(() => {
  if (window.__OML_BOX_SELECT__ && window.__OML_BOX_SELECT__.active) {
    // 已在运行,忽略重复触发
    return;
  }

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
      // 跳过 display:none / 不可见元素
      const rects = a.getClientRects();
      if (!rects || rects.length === 0) continue;
      // 用首个可见 rect 的中心点作为命中点
      const r = rects[0];
      const cx = r.left + r.width / 2;
      const cy = r.top + r.height / 2;
      list.push({ a, abs, cx, cy, rect: r });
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
  function rectOverlap(ax, ay, x1, y1, x2, y2) {
    // 判断点 (ax,ay) 是否落在矩形 [x1,y1]-[x2,y2] 内(含边界)
    return ax >= x1 && ax <= x2 && ay >= y1 && ay <= y2;
  }

  function clearHighlights() {
    for (const h of highlights) h.el.remove();
    highlights.length = 0;
  }

  function updateHighlights(x1, y1, x2, y2) {
    clearHighlights();
    for (const item of state.anchors) {
      if (rectOverlap(item.cx, item.cy, x1, y1, x2, y2)) {
        const hl = document.createElement("div");
        hl.style.cssText = [
          "position:fixed",
          `left:${item.rect.left}px`, `top:${item.rect.top}px`,
          `width:${item.rect.width}px`, `height:${item.rect.height}px`,
          "background:rgba(22,163,74,0.28)", "outline:2px solid #16a34a",
          "border-radius:2px",
        ].join(";") + ";";
        highlightLayer.appendChild(hl);
        highlights.push({ el: hl, anchor: item });
      }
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
    window.__OML_BOX_SELECT__ = { active: false };
    document.removeEventListener("keydown", onKeyDown, true);
    if (root.parentNode) root.parentNode.removeChild(root);
  }

  function finish(links) {
    // 把结果写到 window,供 background 二次注入读取;
    // 也可通过自定义事件由 background 一次性读取(见 background 实现)。
    window.__OML_BOX_RESULT__ = links;
  }

  // 防止页面滚动影响框选
  overlay.addEventListener("contextmenu", (e) => e.preventDefault());
})();
