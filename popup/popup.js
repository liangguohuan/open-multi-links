/**
 * Open Multi Links — popup 逻辑
 *
 * 职责:
 * 1. 解析 textarea 中的文本为 URL 列表(支持完整 URL 与裸域名)
 * 2. 实时渲染预览列表与计数
 * 3. 从当前页面选区提取链接(注入内联 func 到页面)
 * 4. 调用 background 批量打开标签页
 * 5. 持久化用户偏好(focus / dedup)
 */

const browserPoly = (typeof browser !== "undefined") ? browser : chrome;

// ---------- 元素引用 ----------
const $input = document.getElementById("input");
const $btnOpen = document.getElementById("btn-open");
const $btnExtract = document.getElementById("btn-extract");
const $btnBox = document.getElementById("btn-box");
const $boxTip = document.getElementById("box-tip");
const $optFocus = document.getElementById("opt-focus");
const $optDedup = document.getElementById("opt-dedup");
const $count = document.getElementById("count");
const $status = document.getElementById("status");
const $previewCount = document.getElementById("preview-count");
const $previewList = document.getElementById("preview-list");

// 偏好的存储键
const PREF_KEYS = { focus: "open_multi_links_focus", dedup: "open_multi_links_dedup" };

// 标记用户是否手动改过预览列表的勾选状态。
// 只有手动改过,refresh 才会"保留勾选";否则每次都默认全选。
// 这避免了"边输入边触发 refresh 导致只有首个链接被勾选"的 bug。
let userToggled = false;

// ---------- URL 解析 ----------
/**
 * 从任意文本中提取 URL 列表。
 * 策略:
 *  1) 先匹配完整 http(s):// URL
 *  2) 在剩余文本中匹配裸域名(example.com / www.x / sub.domain.tld),补 https://
 *  3) 过滤掉 mailto:、javascript:、data: 等伪协议与邮箱
 * @param {string} text
 * @returns {string[]} 规范化后的 URL 数组(可能含重复)
 */
function parseUrls(text) {
  if (!text) return [];
  const urls = [];
  const consumed = []; // 记录已被完整 URL 占用的字符区间,避免裸域名二次命中

  // 1) 完整 URL
  const fullRe = /https?:\/\/[^\s<>"')\]]+/gi;
  let m;
  while ((m = fullRe.exec(text)) !== null) {
    const raw = m[0].replace(/[.,;:!?>]+$/, ""); // 去掉行尾标点
    urls.push(raw);
    consumed.push([m.index, m.index + m[0].length]);
  }

  // 判断某位置是否落在已消费区间内
  const inConsumed = (idx) => consumed.some(([a, b]) => idx >= a && idx < b);

  // 2) 裸域名:至少一个点,常见 TLD 2~24 字母;前面不能紧跟 @ (邮箱)
  const bareRe = /(?<![@\w./-])(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,24}(?::\d+)?(?:\/[^\s<>"')\]]*)?/gi;
  while ((m = bareRe.exec(text)) !== null) {
    if (inConsumed(m.index)) continue;
    const raw = m[0].replace(/[.,;:!?>]+$/, "");
    // 排除明显是文件名/版本号之类(如 a.txt)——这里放行常见网络 TLD 即可,不做强约束
    urls.push("https://" + raw);
  }

  // 3) 过滤伪协议(理论上前面两步不会捕获,但保险)
  return urls.filter((u) => {
    const lower = u.toLowerCase();
    if (lower.startsWith("javascript:")) return false;
    if (lower.startsWith("mailto:")) return false;
    if (lower.startsWith("data:")) return false;
    if (lower.startsWith("chrome:")) return false;
    if (lower.startsWith("about:")) return false;
    return true;
  });
}

/**
 * 去重,保留首次出现的顺序。
 * @param {string[]} urls
 * @returns {string[]}
 */
function dedupe(urls) {
  const seen = new Set();
  const out = [];
  for (const u of urls) {
    const k = u.replace(/\/+$/, ""); // 末尾斜杠不参与去重判断
    if (seen.has(k) || seen.has(u)) continue;
    seen.add(k);
    seen.add(u);
    out.push(u);
  }
  return out;
}

// ---------- 预览渲染 ----------
/**
 * 根据 textarea 内容解析、去重(按选项)、渲染预览与计数。
 */
function refresh() {
  const dedupOn = $optDedup.checked;
  let urls = parseUrls($input.value);
  if (dedupOn) urls = dedupe(urls);

  $count.textContent = String(urls.length);
  $previewCount.textContent = String(urls.length);

  // 勾选状态保留策略:
  //  - 若用户从未手动改过勾选(userToggled=false):所有链接默认勾选
  //  - 若用户改过勾选(userToggled=true):只保留之前勾过的 URL;
  //    新出现的 URL 默认不勾(让用户显式决定),这是"保留用户选择"的语义
  const prevChecked = new Set(
    Array.from($previewList.querySelectorAll("input:checked")).map((el) => el.dataset.url)
  );
  $previewList.innerHTML = "";
  for (const url of urls) {
    const li = document.createElement("li");
    const cb = document.createElement("input");
    cb.type = "checkbox";
    cb.checked = userToggled ? prevChecked.has(url) : true;
    cb.dataset.url = url;
    const span = document.createElement("span");
    span.className = "url";
    span.textContent = url;
    span.title = url;
    li.appendChild(cb);
    li.appendChild(span);
    $previewList.appendChild(li);
  }

  $btnOpen.disabled = urls.length === 0;
  setStatus(`检测到 ${urls.length} 个链接`, "");
}

function setStatus(text, kind) {
  $status.textContent = text;
  $status.className = "status" + (kind ? " " + kind : "");
}

// ---------- 偏好持久化 ----------
async function loadPrefs() {
  try {
    const items = await browserPoly.storage.local.get([PREF_KEYS.focus, PREF_KEYS.dedup]);
    if (typeof items[PREF_KEYS.focus] === "boolean") $optFocus.checked = items[PREF_KEYS.focus];
    if (typeof items[PREF_KEYS.dedup] === "boolean") $optDedup.checked = items[PREF_KEYS.dedup];
  } catch (e) {
    // 读取失败保持默认值
    console.warn("load prefs failed:", e);
  }
}

function bindPrefs() {
  $optFocus.addEventListener("change", () => {
    browserPoly.storage.local.set({ [PREF_KEYS.focus]: $optFocus.checked });
  });
  $optDedup.addEventListener("change", () => {
    browserPoly.storage.local.set({ [PREF_KEYS.dedup]: $optDedup.checked });
    refresh();
  });
}

// ---------- 从选区提取 ----------
async function extractFromSelection() {
  $btnExtract.disabled = true;
  setStatus("正在从选区提取…", "");
  try {
    // 找到当前活动标签
    const [tab] = await browserPoly.tabs.query({ active: true, currentWindow: true });
    if (!tab || tab.id == null) {
      setStatus("未找到活动标签页", "error");
      return;
    }
    // 受限页面(about:*, 浏览器内部页面)无法注入
    if (!/^https?:/i.test(tab.url || "")) {
      setStatus("当前页面不支持提取(about / 内部页面)", "error");
      return;
    }
    // 用 func 方式注入(而非 files),保证返回值能可靠回传到 popup。
    // 注意:函数及其闭包会被序列化注入页面,因此不能引用外部变量,只能用纯内联实现。
    const results = await browserPoly.scripting.executeScript({
      target: { tabId: tab.id },
      func: () => {
        const result = { links: [], text: "" };
        const sel = window.getSelection();
        if (!sel || sel.isCollapsed || sel.rangeCount === 0) return result;

        const text = sel.toString();
        result.text = text;
        const found = new Set();

        // 选区纯文本中的完整 URL
        const fullRe = /https?:\/\/[^\s<>"')\]]+/gi;
        let m;
        while ((m = fullRe.exec(text)) !== null) {
          found.add(m[0].replace(/[.,;:!?>]+$/, ""));
        }
        // 裸域名(排除邮箱 @ 前缀)
        const bareRe = /(?<![@\w./-])(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,24}(?::\d+)?(?:\/[^\s<>"')\]]*)?/gi;
        while ((m = bareRe.exec(text)) !== null) {
          found.add("https://" + m[0].replace(/[.,;:!?>]+$/, ""));
        }
        // 选中范围内的 <a href>
        try {
          const fragment = sel.getRangeAt(0).cloneContents();
          const anchors = fragment.querySelectorAll ? fragment.querySelectorAll("a[href]") : [];
          for (const a of anchors) {
            const href = (a.getAttribute("href") || "").trim();
            if (!href) continue;
            try {
              found.add(new URL(href, document.baseURI).href);
            } catch (_) { /* 忽略非法 href */ }
          }
        } catch (_) { /* cloneContents 可能抛错,忽略 */ }

        // 过滤伪协议
        const out = [];
        for (const raw of found) {
          const l = raw.toLowerCase();
          if (l.startsWith("javascript:") || l.startsWith("mailto:") ||
              l.startsWith("data:") || l.startsWith("chrome:") || l.startsWith("about:")) continue;
          out.push(raw);
        }
        result.links = out;
        return result;
      },
    });
    const data = results && results[0] && results[0].result;
    if (!data) {
      setStatus("提取失败(未获取到页面选区数据)", "error");
      return;
    }
    /** @type {{links:string[], text:string}} */
    const { links = [], text = "" } = data;
    if (!links.length) {
      setStatus("选区中未发现链接", "error");
      return;
    }
    // 合并到 textarea:已有内容 + 新行,再做一次解析
    const existing = $input.value.trim();
    const incoming = links.join("\n");
    $input.value = existing ? existing + "\n" + incoming : incoming;
    userToggled = false; // 程序填入新链接,重置为默认全选
    refresh();
    setStatus(`已从选区提取 ${links.length} 个链接`, "success");
  } catch (err) {
    console.error(err);
    setStatus("提取出错:" + (err && err.message ? err.message : err), "error");
  } finally {
    $btnExtract.disabled = false;
  }
}

// ---------- 框选提取 ----------
// 注意:框选需要在页面上操作,popup 会关闭。流程:
//  1) 点「框选提取」→ 发消息给 background 注入覆盖层(带 sessionId)→ popup 关闭
//  2) 用户拖拽框选 → 覆盖层主动 sendMessage 回传结果 → background 写入 storage
//  3) 用户重新点开 popup → init 时 checkPendingBoxResult() 读 storage,填入 textarea
//
// 为避免"读到上次历史结果",全程用 sessionId 握手:
//  - 发起时把 sessionId 存入 storage(oml_box_last_session),供下次打开校验
//  - 只接受 result.sessionId === 本次发起 sessionId 的结果,否则视为过期残留并清除
async function pickFromBoxSelect() {
  $btnBox.disabled = true;
  setStatus("准备框选…", "");
  try {
    const [tab] = await browserPoly.tabs.query({ active: true, currentWindow: true });
    if (!tab || tab.id == null) {
      setStatus("未找到活动标签页", "error");
      return;
    }
    if (!/^https?:/i.test(tab.url || "")) {
      setStatus("当前页面不支持框选(about / 内部页面)", "error");
      return;
    }
    const res = await browserPoly.runtime.sendMessage({
      type: "boxSelect",
      payload: { tabId: tab.id, tabUrl: tab.url },
    });
    if (!res || !res.ok) {
      setStatus("框选启动失败:" + (res && res.error ? res.error : "未知错误"), "error");
      return;
    }
    // 记下本次发起的 sessionId,下次打开 popup 时据此校验结果归属
    if (res.sessionId) {
      await browserPoly.storage.local.set({
        oml_box_last_session: { sessionId: res.sessionId, ts: Date.now() },
      });
    }
    // 留一个提示并关闭 popup,让用户回到页面框选
    $boxTip.hidden = false;
    setStatus("请在页面上拖拽框选,完成后重新打开面板", "");
    setTimeout(() => window.close(), 600);
  } catch (err) {
    console.error(err);
    setStatus("框选出错:" + (err && err.message ? err.message : err), "error");
  } finally {
    $btnBox.disabled = false;
  }
}

const BOX_RESULT_MAX_AGE_MS = 5 * 60 * 1000; // 结果最多认 5 分钟内

/**
 * popup 打开时检查框选状态。严格按 sessionId 校验,清除一切过期残留。
 *  - result 存在且 sessionId 匹配 & 新鲜 → 填入,然后清除 result/last_session
 *  - result 存在但 sessionId 不匹配或过期 → 视为历史残留,清除
 *  - 仅有 pending(本次发起但还没框选完)→ 显示提示
 */
async function checkPendingBoxResult() {
  try {
    const items = await browserPoly.storage.local.get([
      "oml_box_select_pending", "oml_box_select_result", "oml_box_last_session",
    ]);
    const now = Date.now();
    const result = items.oml_box_select_result;
    const lastSession = items.oml_box_last_session;
    const pending = items.oml_box_select_pending;

    // 1) 有结果:严格校验归属与新鲜度
    if (result) {
      const fresh = now - (result.ts || 0) < BOX_RESULT_MAX_AGE_MS;
      const mine = lastSession && result.sessionId && lastSession.sessionId === result.sessionId;
      // 无论是否采纳,结果是一次性的,读后即焚
      await browserPoly.storage.local.remove("oml_box_select_result");

      if (mine && fresh) {
        // 匹配且新鲜:采纳,并清掉 last_session(本次流程结束)
        await browserPoly.storage.local.remove(["oml_box_last_session", "oml_box_select_pending"]);
        const links = result.links || [];
        if (links.length) {
          const existing = $input.value.trim();
          const incoming = links.join("\n");
          $input.value = existing ? existing + "\n" + incoming : incoming;
          userToggled = false; // 程序填入新链接,重置为默认全选
          refresh();
          setStatus(`已从框选提取 ${links.length} 个链接`, "success");
        } else {
          setStatus("框选区域未命中链接(可能按了取消)", "error");
        }
        return;
      }
      // 不匹配或过期:这是历史残留,已清除,继续往下走看是否有 pending
      console.warn("box result ignored (stale/session mismatch):", { result, lastSession });
    }

    // 2) 没有(有效)结果,看是否正在框选中
    if (pending) {
      const age = now - (pending.ts || 0);
      if (age > 90_000) {
        // 太老的 pending,清掉
        await browserPoly.storage.local.remove(["oml_box_select_pending", "oml_box_last_session"]);
      } else {
        $boxTip.hidden = false;
        setStatus("上次框选尚未完成,请在页面继续或按 Esc 后重试", "");
      }
      return;
    }

    // 3) 啥也没有:清掉可能残留的 last_session,保持干净
    if (lastSession) {
      await browserPoly.storage.local.remove("oml_box_last_session");
    }
  } catch (e) {
    console.warn("checkPendingBoxResult failed:", e);
  }
}

// ---------- 打开全部 ----------
async function openAll() {
  // 以预览列表中实际勾选的为准;若列表为空则回退到全量解析
  const checked = Array.from($previewList.querySelectorAll("input:checked")).map((el) => el.dataset.url);
  let urls = checked;
  if (!urls.length) {
    urls = $optDedup.checked ? dedupe(parseUrls($input.value)) : parseUrls($input.value);
  }
  if (!urls.length) {
    setStatus("没有可打开的链接", "error");
    return;
  }

  $btnOpen.disabled = true;
  setStatus(`正在打开 ${urls.length} 个标签…`, "");
  try {
    const res = await browserPoly.runtime.sendMessage({
      type: "openUrls",
      payload: { urls, focusFirst: $optFocus.checked },
    });
    if (res && res.ok) {
      const { opened, skipped } = res;
      const msg =
        skipped > 0 ? `已打开 ${opened} 个 / 跳过 ${skipped} 个` : `已打开 ${opened} 个标签页`;
      setStatus(msg, "success");
    } else {
      setStatus("打开失败:" + (res && res.error ? res.error : "未知错误"), "error");
    }
  } catch (err) {
    console.error(err);
    setStatus("打开出错:" + (err && err.message ? err.message : err), "error");
  } finally {
    $btnOpen.disabled = false;
  }
}

// ---------- 初始化 ----------
function init() {
  $input.addEventListener("input", refresh);
  $btnOpen.addEventListener("click", openAll);
  $btnExtract.addEventListener("click", extractFromSelection);
  $btnBox.addEventListener("click", pickFromBoxSelect);
  // 用户手动改勾选时打标记,之后 refresh 才会"保留勾选状态"
  $previewList.addEventListener("change", (e) => {
    if (e.target && e.target.type === "checkbox") userToggled = true;
  });
  bindPrefs();
  loadPrefs().then(refresh);
  checkPendingBoxResult();
}

init();
