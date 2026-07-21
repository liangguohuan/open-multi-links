# Open Multi Links

一个浏览器扩展(Firefox / Chrome / Edge 通用),用于**快速打开多个网页**。

支持两种输入方式:

1. **粘贴文本框** —— 直接把多行文本粘贴进来,插件自动识别其中的网址。
2. **从页面选区提取** —— 在任意网页选中一段内容,一键提取其中的链接。

然后点「打开全部」,所有链接会在**新标签页**中打开。

---

## 功能特性

- ✅ 智能识别 `https://github.com` 这类完整 URL
- ✅ 自动补全裸域名:`example.com` → `https://example.com`
- ✅ 从网页选区提取 `<a href>` 与文本中的链接
- ✅ 新标签页后台打开,可选「聚焦首个标签页」
- ✅ 可选「去除重复」(忽略末尾斜杠差异)
- ✅ 实时预览列表,可手动勾选/取消要打开的链接
- ✅ 偏好设置自动保存,重启后保留
- ✅ 适配浏览器浅色 / 深色主题

---

## 安装(临时加载,用于开发/试用)

1. 打开 Firefox,地址栏输入 `about:debugging#/runtime/this-firefox`
2. 点击 **「临时加载附加组件…」**(Load Temporary Add-on…)
3. 选择本目录下的 `manifest.json` 文件
4. 工具栏会出现 Open Multi Links 图标,点击即可使用

> 临时加载的扩展在 Firefox 关闭后会移除。如需永久安装,需要将扩展签名后上传到 [addons.mozilla.org](https://addons.mozilla.org/)。

---

## 使用方法

### 方式一:粘贴文本

1. 点工具栏图标打开弹窗
2. 把含网址的文本粘贴进文本框,例如:

   ```
   https://github.com
   www.mozilla.org
   example.com
   ```

3. 弹窗底部实时显示「检测到 N 个链接」
4. (可选)展开「链接预览」,取消不需要的项
5. 点 **「打开全部」**

### 方式二:从选区提取

1. 在任意普通网页(`http://`/`https://`)选中一段含链接的内容
2. 点工具栏图标打开弹窗
3. 点 **「从选区提取」**
4. 链接会自动填入文本框,再点「打开全部」

---

## 选项说明

| 选项 | 默认 | 说明 |
|------|------|------|
| 聚焦首个标签页 | ✅ 开 | 打开后激活第一个标签页并提窗到前台;关闭则全部后台打开 |
| 去除重复 | ✅ 开 | 自动去重(忽略 URL 末尾斜杠差异) |

---

## 权限说明

| 权限 | 用途 |
|------|------|
| `tabs` | 创建新标签页打开链接 |
| `scripting` + `activeTab` | 在当前活动标签页注入脚本,提取选区链接 |
| `storage` | 保存「聚焦/去重」等用户偏好 |
| `host_permissions: <all_urls>` | 允许在任意网页执行选区提取 |

所有数据均在本地处理,**不收集、不上传**任何用户信息。

---

## 目录结构

```
open-multi-links/
├── manifest.json      # MV3 清单
├── background.js      # 接收消息,批量创建标签
├── popup/
│   ├── popup.html     # 弹窗 UI
│   ├── popup.css      # 样式(浅/深色)
│   └── popup.js       # 解析、提取、打开逻辑
├── content/
│   └── box-select.js  # 框选覆盖层:拖拽框选链接
├── icons/
│   ├── icon.svg       # 矢量图标源
│   └── icon-*.png     # PNG 图标(16/32/48/128)
└── README.md
```

---

## 兼容性

- **Firefox 109+**(Manifest V3,使用 `background.scripts` event page)
- **Chrome / Edge / 其他 Chromium 浏览器**(使用 `background.service_worker`)
- 同时兼容 `browser.*` 与 `chrome.*` 命名空间(已做 `browserPoly` 适配)
- 框选功能采用「覆盖层主动 sendMessage 回传」架构,不依赖后台长轮询,
  在 Chrome service worker(空闲会被回收)下同样可靠

### 在 Chrome 中加载

1. 打开 `chrome://extensions/`
2. 右上角开启 **「开发者模式」**
3. 点 **「加载已解压的扩展程序」**,选择本目录
4. 工具栏出现图标即可使用

> Chrome 永久安装需上传 [Chrome Web Store](https://chrome.google.com/webstore/devconsole) 审核。
