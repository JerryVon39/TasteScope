# TasteScope · GitHub Pages 静态版

[打开 TasteScope](https://jerryvon39.github.io/TasteScope/) · [Steam 文件分析](https://jerryvon39.github.io/TasteScope/#steam)

正式站提供浏览器直连 Bangumi、Steam 免登录查询、官方身份验证和游戏库文件分析。Steam 登录查询、Bangumi 备用线路及导出时的 Bangumi 封面转发使用 Cloudflare Workers。静态资源与 JSON 导入不依赖 Flask、Redis 或 Vercel。Python 本地完整版保留直接查询两个平台的能力。

![本地模拟的托管版 Steam 入口](report-previews/steam-pages-dev.png)

## Steam 连接检测与可选线路

v5.0 在受支持的托管来源显示「检测连接」。先读取服务状态，再提交不含账号的空对象，检查浏览器能否读到 POST 响应。连接检测通过后仍需实际查询才能确认游戏库可读。诊断面板可展开预览再复制。只有本人登录查询携带会话，访客查询与检测均不携带会话。

默认只有主线路。如有已验证的自有域名，先将它绑定到同一个 Worker 和限流对象，再在 `pages/config.json` 同时填写 `steamAlternate` 和 `approvedSteamHost`。例如前者为 `https://steam.example.org`，后者为 `steam.example.org`。两者要严格对应，不允许路径、端口或查询参数。构建器据此生成固定的连接来源列表。配置文件本身无法证明域名所有权和后端一致性，实际启用前需单独核对。

- 默认选择主线路。备用入口只用于访客和对应的商店补全。登录、授权码交换、本人请求和退出始终使用主线路。
- 选用自动检测时，仅在尚未提交账号且探测发生网络错误、超时或正文中断时尝试备用线路。HTTP 错误、取消及已经提交的账号请求均不会自动重发。
- 诊断 429 只限制检测和需要检测的自动选线。手动选线仍遵守同一访客配额。切换线路不会清除查询倒计时，已打开报告继续沿原线路补全。
- 未配置备用域名时隐藏线路选择。移除这两个可选字段并重新构建即可恢复单入口。预览服务器不连接正式 Worker。

## 在本机试用

- Windows 用户双击根目录 `start-pages.bat`，需要 Python 3.11 或更新版本。预览器使用固定地址 `http://127.0.0.1:3457/TasteScope/`，按 Ctrl+C 停止。端口被占用时，可复用已打开的预览，或关闭占用该端口的程序后重试。
- 命令行也可以在根目录执行 `python tools/build_pages.py --preview --open`，默认地址为 `http://127.0.0.1:3457/TasteScope/`。
- 静态站使用 ES Modules，需要 HTTP 服务。不要直接双击 index.html。预览器只提供构建时选定的文件，不读取 .env、输出报告或项目中的其他目录。
- `start.bat` 仍启动 Python 完整版，默认地址为 `http://127.0.0.1:3456/`。两个版本可同时运行。
- 浏览器按地址和端口分别保存历史快照与主题设置。从旧的随机端口迁移时，可按浏览器历史记录里的端口重新启动预览并导出历史 JSON，再导入固定地址。

## Bangumi

首页默认显示 Bangumi。可输入用户名、数字 ID 或个人主页链接。自动线路先直连 api.bgm.tv，连接失败、超时或收到 HTTP 5xx 响应后尝试 Cloudflare Workers。切换成功后一分钟内优先使用备用线路。页面可手动选择线路和检测连接，显示最近成功的线路。Workers 转发仅适用于配置后的正式站。

两条线路都查询公开用户资料、每页 50 条的动画收藏及按需补全的条目详情。浏览器与 Worker 均不转发登录 Cookie。Cloudflare 在走备用线路时会处理查询参数。官方 API 和图片服务器可收到对应请求。浏览器能够读取的权限和限流响应会原样反映在页面上，等待时间按可用的 `Retry-After` 计算。浏览器隐藏跨域响应时，只能看到连接失败。

收藏按条目 ID 检查重复和总数变化，读取中断后可先检测连接，再点击“重试”继续读取。自动线路的超时覆盖响应头和正文传输。主动取消、权限错误和限流不会触发换线。评分与标签默认以看过的作品为分析范围，可切换为全部收藏。网络、跨域策略或官方限流可能影响直连。若无法访问，可使用 Python 本地版。静态版不自动向第三方镜像转发数据。

## Steam

启用 Worker 的站点提供“查询游戏库”输入框。即使已经登录，公开查询也不发送登录令牌。访客配额耗尽后仍可登录或导入文件。未配置访客读取身份时，Worker 会提示使用其他入口。详见 [公开游戏库查询](WORKERS.md#公开游戏库查询)。

正式站点击“通过 Steam 登录”，确认地址为 steamcommunity.com。登录后返回 TasteScope，点击“生成我的报告”读取本人公开资料。需要更多分类时点“补全分类与类型”。本地预览可通过 JSON 导入使用相同的统计与报告。参见 [Worker 配置](WORKERS.md)。

### 不登录时使用 JSON

1. 如果只想试用，打开 Steam → 如何获取？→ 下载示例 JSON，然后选择下载的文件或拖到导入区域。
2. 如需分析自己的游戏库，用本地完整版按 [README](../README.md) 配置 Steam Web API 密钥，查询自己的公开游戏详情。需要更多分类时点“补全分类与类型”。
3. 点击“导出 JSON”。文件包含当前统计范围内的应用和近期记录。列表搜索、列表筛选及翻页不改变该范围。选“全部应用”可导出完整库。它与 HTML 统计报告是两种不同的文件。
4. 在静态版选择 JSON 文件。读取和统计发生在浏览器内，不上传文件。页面加载完成后可以断网导入、筛选、导出 HTML、生成 PNG 或打印为 PDF。

支持 UTF-8 编码、最多 20 MiB、每份列表最多 50,000 条的单个 .json 文件。可使用以下两种格式。

- TasteScope 游戏库快照，格式标识为 `tastescope-steam`，版本为 1。游戏 ID、时长和已获取的类型标签会保留。导出不含账号、昵称、头像、请求凭证或 API Key。列表仍可能反映个人偏好，请谨慎分享。
- Steam Web API 的 GetOwnedGames 原始 JSON 响应，顶层含 `response.games`。缺少名称时显示 App 编号，缺少独立近期记录时显示“不可用”。不会把缺失时长算作零，也不会根据游戏名称猜测类型。

示例快照中的时长单位为分钟，`recent` 为 null 表示无法取得近期记录，空数组表示确实没有近期记录。

```json
{
  "format": "tastescope-steam",
  "version": 1,
  "demo": true,
  "exportedAt": "2026-01-01T00:00:00Z",
  "games": [
    {"id": 1, "title": "示例游戏", "minutes": 120, "recent": 30, "genres": ["冒险"]}
  ],
  "recent": [
    {"id": 1, "title": "示例游戏", "minutes": 120, "recent": 30}
  ]
}
```

不要选择 .env、密钥、Cookie 或 HTML 报告。不需要为在线版输入 Steam API Key。

## 构建与发布

`python tools/build_pages.py --zip` 生成 `dist/pages/` 和 `.local/release/TasteScope-pages.zip`。仅发布 dist/pages 的内容。public 目录仍使用 Python 服务端接口，不能直接作为本阶段的发布目录。构建器以 pages/runtime.js 替换服务端通信模块，将报告样式打入静态资源。检查到额外文件时会停止构建，避免误发布。

本地构建不会更改 GitHub 设置。首次配置时，先把通过检查的源码合入 main，在 GitHub 的 Settings → Pages → Build and deployment 选择 GitHub Actions。然后从 Actions 手动运行 Publish static TasteScope，选择 main。工作流检查统计和浏览器行为，只上传生成的站点目录。普通 push 不会触发该发布工作流。参考 [GitHub Pages 官方自定义工作流文档](https://docs.github.com/en/pages/getting-started-with-github-pages/using-custom-workflows-with-github-pages)。

默认项目页路径为 `/TasteScope/`。部署后验证根路径、`#steam`、`#bangumi`、首次加载、真实 Bangumi 查询、断网 JSON 导入和报告下载。本地模拟子路径不等于已在 GitHub 上线。

## 回归测试

在安装 [开发依赖](CONTRACTS.md) 和 Chromium 后运行以下命令。

```sh
node --test tests/stats.test.mjs tests/pages.test.mjs tests/worker.test.mjs
python -m pytest tests/test_pages.py tests/e2e/test_ui.py::test_python_export_to_static_site -W error
```

完整回归仍包括 Python 本地版、原 Flask 公网入口和临时 Redis 测试。仅构建或运行静态站无需安装这些开发依赖。
