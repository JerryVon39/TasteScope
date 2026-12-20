# TasteScope 开发与验收

## 运行检查

常规运行支持 Python 3.11+。完整测试使用 Python 3.14、Node 22.7+ 与 PATH 中的 redis-server。公网用例会在随机回环端口启动独立测试 Redis，使用临时密码，关闭持久化，不会使用现有数据库。项目根目录可按下列步骤验收。若已有可用的 .venv，无需重新创建。

```powershell
py -3.14 -m venv .venv
.venv\Scripts\python -m pip install -r requirements-dev.txt
.venv\Scripts\python -m playwright install chromium
.venv\Scripts\python -m ruff check .
.venv\Scripts\python -m ruff format --check .
.venv\Scripts\python tools/check_release.py
.\scripts\test.bat
.\start.bat --check
```

`scripts/test.bat` 优先使用本地虚拟环境，依次执行严格模式 pytest 与 Node 统计测试。浏览器用例可用 `scripts/e2e.bat` 单独执行。两套浏览器测试共享 Chromium 进程，隔离上下文。公网测试使用临时 HTTPS 和模拟 OpenID 响应，不会发送真实账号或调用外部平台。

安装 WebKit 后可分别运行 `python tools/check_browser.py chromium` 和 `python tools/check_browser.py webkit`。脚本在回环地址启动测试服务，模拟正式站子路径，拦截外部请求，并将预览保存到 `.local/preview/`。验收覆盖示例、检测、好友对比、共同题材、海报和匿名 HTML 导出。Workerd 回归还需按 CI 安装 Miniflare，然后执行 `node --test tests/workerd.test.cjs`。

## 静态版

[Pages 构建说明](PAGES.md)介绍独立静态站。静态版从 `pages/runtime.js` 直接访问 Bangumi，通过 Cloudflare Worker 查询公开游戏库或本人 Steam 资料，也可直接导入 JSON，不使用下列 Flask 路由。

## 模块与接口

`datiaocha.web.create_app(settings, local=False)` 默认不注册保存路由。本地启动器显式传入 local=True。前端调用同源接口，除健康检查和认证回调外均为 POST JSON，错误结构为 `{ok:false,error:string}`。服务不会接受客户端传入的上游地址。

| 路由 | 输入 | 输出 |
| --- | --- | --- |
| GET /api/health | 无 | 版本、写盘模式、自动保存、配置及镜像状态 |
| POST /api/steam-probe | 无凭证空对象，禁止查询参数 | ok、probe、configured、guest，均为布尔值。独立预算，无上游请求 |
| POST /api/auth/login | 空 JSON | 仅公网，返回 Steam 官方登录地址 |
| GET /api/auth/callback | OpenID 参数 | 仅公网，校验登录结果后重定向 |
| POST /api/auth/logout | 空 JSON | 仅公网，撤销会话 |
| /api/v3/steam/guest-summary | 仅托管模式，单个 q | 访客报告、guest 标记及独立补全凭证。要求个人资料公开且密钥可读取游戏库 |
| /api/v3/steam/guest-genres | 仅托管模式，ticket、id | 访问来源及应用编号须匹配访客凭证 |
| /api/v3/steam/summary | 本机填 q，公网使用空 JSON | 字符串账号、资料、全库及近期分钟数、警告、类型查询凭证 |
| /api/v3/steam/genres | ticket、id | 仅对签名范围内的单个游戏返回类型 |
| /api/v3/bangumi/profile | q | 资料、规范用户名和数据来源 |
| /api/v3/bangumi/collections | q、offset | total 与 items，按规范用户名读取 |
| /api/v3/bangumi/cover | q 为公开封面的相对路径标识 | 成功返回 JPEG、PNG 或 WebP 图片，最大 1 MiB |
| /api/v3/bangumi/subject | q | 单个条目摘要与标签 |
| /api/v3/local/save | platform、id、report | 本地生成的文件名及相对路径 |

- 连接探测与游戏库分别计数。Python 本机检测每分钟 10 次，托管模式在 Redis 按每来源 10 次、全站 240 次限制。检测不读取 Steam。网页端仅允许诊断记录保存时间、阶段、线路别名、状态、耗时及类别。Worker 协议见[托管说明](WORKERS.md#公开游戏库查询)。
- 好友对比按平台作品 ID 匹配。完整、口径一致且并集非空时显示交集占并集的比例。同一账号、部分数据或未知口径不计算比例。Steam 的时长、Bangumi 的评分分别处理缺失值。文件中允许保留 `libraryScope`、`incompleteClassification` 以及每项的 `manualKind`。旧文件不强行补齐统计范围。
- 平台取数位于 clients 和 services。不可用与空列表分开处理。上游异常不会将完整请求、密钥或堆栈原样返回。
- 前端 stats.js 生成指标和图表，view.js 只渲染页面，report.js 将同一数据模型整理为可打印文档、HTML 及 PNG。浏览器不会上传 HTML。本地保存由自动转义的 Jinja 模板处理，模板与前端复用 report.css。条形宽度限定为 0 到 100 的整数。
- 本机查询体上限 8 KiB，保存上限 12 MiB，每分钟 180 个 POST、6 次 Steam 主查询、15 次保存，最多 8 个同时在途请求。Steam Web API 预算按进程滑动 24 小时 90,000 次计算，含重试。类型缓存成功七天，失败 20 秒。以上状态在进程重启时重置。
- 单次全量读取最多 50,000 条收藏。每页最多 50 条，末页仅保留上限内的条目，保留平台报告的总数。取消在浏览器中停止后续调度，已发往平台的请求可能持续到返回或超时。限流时重试按钮按 Retry-After 倒计时，缺失时默认 60 秒。Steam 主查询按 55 秒预算控制新增尝试和单次连接、读取超时。多进程部署还需要共享签名和预算。
- v2 的文件上传、报告下载地址和旧桌面入口已停用。现有 .env、output 及历史 Git 记录都可保留。

公网专用配置、跨实例限流与验收要求见 [部署手册](DEPLOYMENT.md)。
