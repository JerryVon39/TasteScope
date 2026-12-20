# TasteScope · 大调查 · GitHub 与 Vercel 部署手册

如果希望使用纯静态网站，请先阅读 [GitHub Pages 部署说明](PAGES.md)。以下内容仅适用于保留的 Flask 公网运行方式。

本手册适用于 [TasteScope](https://github.com/JerryVon39/TasteScope) 及其自托管副本。部署前先在本地完成验收。

![公网版 Steam 登录前的示例页面](report-previews/online-v3.png)

## 运行方式

| 用途 | 启动入口 | 账号和存储 |
| --- | --- | --- |
| 本机 | `start.bat` 或 `python -m datiaocha --open` | 只监听回环地址。可查询公开 SteamID，保留 output 保存。无需 Redis |
| 公网 | 根目录 `app.py` 的 `app`，Vercel Flask 预设 | Steam 支持可选公开查询及本人登录，Bangumi 可匿名查询，完全不注册写盘路由。需要共享 Redis |
| 自动验收 | `scripts/test.bat` | 本地临时 HTTPS、独立 Redis、模拟外部平台与身份验证，测试后关闭 |

静态资源统一放在 `public/`。在线页面与 API 使用同一 HTTPS 来源，所有静态文件均可被访客读取。不要将配置、报告或密钥放进该目录。后端入口从进程环境读取设置，不主动加载 .env。Vercel 不需要运行 start.bat、Gunicorn、npm build 或本地开发服务器。

## 一、首次发布前

1. 在仓库根目录完成本地测试。检查真实数据、截图、团队成员和提交作者信息。`python tools/check_release.py` 会检查当前 Git 候选文件路径、部分常见凭证格式、静态文件清单及生产入口。它不会扫描全部历史、识别截图内容或替代人工检查。不要把本机项目目录整体打包上传。
   如需单独的源码快照，运行 `python tools/check_release.py --bundle`。通过检查后写入 `.local/release/`，只收录项目文件，保留 .env.example 和 CI 配置，不带 .git 历史。快照不会自动同步，修改代码后需重新生成。
2. 仓库中的 `.github/workflows/ci.yml` 仅运行检查，默认权限为只读，不需要真实生产密钥。若自行部署，请使用自己有权限管理的仓库，并检查主分支保护和预览环境的权限。
3. 对外开放前提供私下联系渠道，避免用户在公开工单披露个人信息。

## 二、共享 Redis

准备独立、支持 TLS 和 Lua EVAL 的 Redis 兼容实例。可评估 Upstash Redis 的免费额度。使用带密码的 TCP TLS 连接串，格式为 `rediss://用户名:编码后的密码@主机:端口`，禁止附加查询参数。不要填写 REST URL 或 REST token。数据库需支持字符串、按分数排序的集合、过期时间、NX 条件写入和 Lua 脚本。

- 数据库和函数尽量在同一地区。启用连接数、容量、月度命令量预警，并核对服务商的备份、删除和日志策略。避免自动逐出仍有效的限流和登录记录。
- 连接故障时依赖该服务的接口返回 503，绝不回退到不受限制的单进程模式。使用独立的预发布数据库、密钥与命名空间，避免与线上共享会话或消耗同一 Steam 配额。
- 公开类型标签成功缓存 7 天，失败 20 秒。会话标记保留 1 小时，登录状态 10 分钟，防重放标记 11 分钟。Redis 中不保存原始 IP、SteamID、游戏库、收藏、Cookie 或 HTML 报告。来源和账号参与限流时使用密钥摘要。全站 Steam 请求记录保留 24 小时。
- 每次查询包含多次 Redis 操作。免费计划的函数调用量、Redis 命令数及第三方 API 配额各自独立。不能用其中一项上限直接推算可承载用户数。

## 三、Vercel 环境变量

生产、预发布环境分别配置。正式密钥只放在受信任的服务端环境中，不写在公开代码、静态 JS、工作流日志或 vercel.json 中。

| 名称 | 用途 |
| --- | --- |
| DATIAOCHA_MODE | 必填，固定为 `production` |
| DATIAOCHA_SITE_URL | 必填，选定的唯一 HTTPS 来源，如 `https://your-project.vercel.app`。不要带路径、查询参数、通配符。域名变更后同步更新 |
| DATIAOCHA_SECRET_KEY | 必填，使用独立高熵随机值，至少 32 字符，同一环境所有实例共用。可在自己的终端用 `python -c "import secrets; print(secrets.token_urlsafe(48))"` 生成。轮换后既有登录失效 |
| REDIS_URL | 必填，独立 Redis 实例的 rediss 连接串 |
| BANGUMI_DEVELOPER | 必填，维护者的公开开发者标识。用于官方 API 的 User-Agent，仅字母、数字、下划线和连字符 |
| DATIAOCHA_DATA_REGIONS | 必填，面向用户公开。根据 Vercel、Redis、备份和日志实际情况填写数据处理国家或地区，不要填写猜测值 |
| STEAM_KEY_OWNER_ID | 主密钥所属账号的真实 SteamID64。显式配置后，主密钥才能参与访客查询 |
| STEAM_GUEST_API_KEY、STEAM_GUEST_OWNER_ID | 可选，成对设置独立读取密钥及所属账号，优先于主密钥。详见 [公开游戏库查询](WORKERS.md#公开游戏库查询) |
| STEAM_GUEST_ENABLED | 可选。设为 `0` 暂停访客查询与访客补全，保留本人登录和文件导入 |
| STEAM_TOOL_ACCOUNT_ID | 可选。限定声明的访客读取身份并排除工具账号自身，见[配置说明](WORKERS.md#公开游戏库查询) |
| STEAM_API_KEY | 可选，留空会关闭线上 Steam 查询，保留示例及 Bangumi。上线前核对密钥对应的应用、域名和配额 |
| DATIAOCHA_REPOSITORY | 默认指向 JerryVon39/TasteScope。自托管时可改为自己的 GitHub 仓库地址，显式设为空字符串可隐藏公网版项目与反馈链接 |
| DATIAOCHA_NAMESPACE | 可选，默认 production。共享同一个 Steam Key 的实例必须共享同一个配额库和命名空间 |

Vercel 上启用平台提供的系统环境变量，使 `VERCEL=1`。应用在此模式只使用平台的 `X-Vercel-Forwarded-For` 识别来源，缺失时会拒绝受保护的请求。不要增加未经复核的中间代理，也不要向非 Vercel 服务器随意注入该标记。

## 四、部署与验收

1. 在 Vercel 导入获得授权的 GitHub 仓库。项目根目录选仓库根，Framework Preset 为 Flask，使用项目的 Python 依赖声明和默认构建设置。保留 `public/` 的静态分发能力。检查是否已选择合适的函数地区。
2. 先确定唯一的正式域名，再设置上方变量。不同域名的自动预览不会直接被正式 API 接受。如需预发布，专门设置固定预览域名及独立配置。不要让来自不可信分支的构建接触任何真实密钥。
3. 在生产域绑定完成前可先不配 Steam Key。第一次部署后核对 `/api/health`，应返回 `public=true`、`local=false`、`autosave=false`。此检查不证明 Redis 可用，再用浏览器实际查一次 Bangumi。
4. 检查首页、脚本、报告 CSS、移动端、缓存策略、匿名 HTML 下载与 PDF 打印。确认 API 与认证响应为 no-store，源码、.env、历史 output 和本地保存接口无法访问。
5. 对照 Steam 使用条款复核隐私声明、免责声明和数据处理地区，再启用 Steam Key。在正式域名上用本人账号测试登录、取消、回调、查询、切换平台、类型分析、退出和失效会话。回调固定为 `/api/auth/callback`，站点不接收 Steam 密码。登录后需要主动点“生成我的报告”，身份验证不会绕过资料可见性。
6. 检查实际 Vercel 请求日志是否收集 OpenID 回调参数，按需要缩短保留期、限制权限和配置脱敏。不在应用日志中记录 Cookie、完整 URL、用户查询或 API Key。试测目标网络访问速度、Steam 商店可用性及大型收藏。
7. 验收通过后再开放访问。GitHub 检查与 Vercel 自动部署分开运行。若希望测试通过才上线，应另外配置主分支保护、部署检查或手动提升。回滚时恢复上一已验证部署及兼容配置。Steam 异常时移除该环境的 Steam Key 并重新部署，可以保留 Bangumi 入口。

## 五、当前保护边界

- 公网接口只接受同源 JSON POST，Steam 身份回调与健康检查使用 GET。服务端核对 Steam 身份、返回地址、签名字段、时效、一次性状态和 nonce，随后直连 Steam 验证签名。安全 Cookie 使用 HttpOnly、Secure、SameSite=Lax，本人查询凭证绑定会话，30 分钟后过期。访客查询不使用 Cookie，补全凭证绑定访问来源，15 分钟后过期。未配置读取身份时不显示访客输入框。
- 默认同一来源每分钟 120 次受控请求、12 次认证相关请求、10 次 Steam 基础查询，同一账号每分钟最多 6 次基础查询。全站 Bangumi 每分钟 600 次，未缓存的商店补充请求每分钟 120 次。Steam Web API 滑动 24 小时最多 90,000 次，重试也计入。每个进程同时最多处理 8 个 POST。
- 单次公网 JSON 请求最多 8 KiB，普通响应超过 4,200,000 字节时提示转用本机版。相同账号的并发基础查询会被短暂拒绝，客户端收到 429 后遵守重试时间。若遇到持续滥用，应在平台入口配置额外的流量保护，减少请求进入函数和数据库。
- 本地自动化不会发布或连接真实 Vercel、GitHub、托管 Redis，也不会使用真实用户执行 Steam 登录。上线后还需在实际环境完成以上验收。

## 官方参考

[Vercel Flask 部署](https://vercel.com/docs/frameworks/backend/flask) · [函数限制](https://vercel.com/docs/functions/limitations) · [平台请求头](https://vercel.com/docs/headers/request-headers) · [Steam OpenID](https://partner.steamgames.com/doc/features/auth) · [Steam Web API 条款](https://steamcommunity.com/dev/apiterms) · [Bangumi User-Agent](https://github.com/bangumi/api/blob/master/docs-raw/user%20agent.md) · [Redis 兼容性](https://upstash.com/docs/redis/overall/compatibility)
