# TasteScope · Steam 在线查询

[进入 Steam 页](https://jerryvon39.github.io/TasteScope/#steam) 后，点击“通过 Steam 登录”。只在 steamcommunity.com 输入凭证。确认后会回到 TasteScope，点击“生成我的报告”主动读取自己的公开数据。游戏详情或时长未公开时只能显示可见的部分。

## 公开游戏库查询

v4.1.1 的 `POST /guest-summary` 仅接收 `{"q":"Hoshinagi_Shijima"}` 这样的单账号请求。支持 SteamID64、自定义名称和官方主页链接。访客查询不携带 Cookie 或登录令牌，不接受批量请求。个人资料必须公开，游戏详情必须对服务端密钥可见。无法读取游戏库时停止，不另行返回近期活动。空库和时长缺失分别处理。只保留本次游戏库内的近期记录，不返回国家或注册时间。

**读取身份**　沿用已有的服务端 `STEAM_API_KEY` 和 `TOKEN_KEY`。如要让主密钥处理访客请求，将其实际所属账号的 17 位 SteamID64 配为 `STEAM_KEY_OWNER_ID`。另可成对配置 `STEAM_GUEST_API_KEY` 与 `STEAM_GUEST_OWNER_ID`，优先使用独立密钥。仅设置独立密钥对时，主密钥仍用于本人登录。不要把任何密钥或密钥所属账号配置打入静态资源。未配置读取身份时访客接口返回 503，原有登录和文件分析可用。

[GetOwnedGames](https://partner.steamgames.com/doc/webapi/IPlayerService) 按调用方可见性返回结果。v4.1.1 保留已有的访客配置启用条件，配置完整时优先使用独立访客密钥。查询不再比较目标与密钥所属账号，也不再调用好友列表接口。个人资料公开不代表游戏详情对所有人公开。使用个人密钥时，访客可能看到仅密钥持有者本人或好友可见的数据。部署前请确认授权范围。

**v5.0 访客开关**　设 `STEAM_GUEST_ENABLED=0` 将停用访客查询和访客分类补全。独立的 Steam 登录及文件导入仍可用。默认沿用现有配置。只配置独立密钥或所属账号中的一个，或使用无效的独立密钥，都不会自动改用个人密钥。

**可选工具账号**　设置 `STEAM_TOOL_ACCOUNT_ID` 后，启用访客读取的账号必须与该值一致，并拒绝访客查询该工具账号本身。配置值只用于核对声明的账号，无法验证密钥实际归属或好友状态。更换密钥时仍需使用获授权的公开、好友可见、时长隐藏样本核对结果。未设置工具账号时继续沿用 v4.1.1 的授权范围。

**连接检测**　`GET /health` 只报告基本配置。`POST /probe` 只接收指定来源的 JSON 空对象 `{}`，拒绝查询参数、Cookie 和授权头，返回 `ok`、`probe`、`configured`、`guest` 四个布尔值。不调用 Steam。探测的来源限制为每分钟 10 次，全站每分钟 240 次，两者均独立于 Steam 访客查询预算。启用[备用域名](PAGES.md#steam-连接检测与可选线路)时共用同一个限流对象。

| 访客限制 | 额度 |
| --- | --- |
| 同一来源的主查询 | 每分钟 4 次、24 小时 40 次，IPv6 按 /64 合并 |
| 同一目标 | 解析到 SteamID64 后合并计数，10 秒 1 次、每分钟 4 次 |
| 所有访客主查询 | 每分钟 60 次 |
| Steam Web API | 访客 45,000 次，含本人查询总计 90,000 次，按最近 24 小时及起始小时计算 |
| `POST /guest-genres` | 每来源每分钟 36 次、全站访客每分钟 75 次，受商店总额度限制。仅限本次已玩前 30 款，凭证绑定来源，15 分钟过期 |

Worker 在发起上游请求前按最大可能调用数预留预算，数字 ID 最多预留 3 次，自定义名称最多预留 4 次。Flask 托管版用 Redis 按每次实际外呼计数。两种实现各自计费和限流，不跨部署共享预算。来源和目标以带密钥的摘要计数。达到限制时返回 429 和 Retry-After。限流可降低批量抓取风险，不能保证阻止分布式滥用。

**上线前**　复核 [Steam Web API 使用条款第 2 条](https://steamcommunity.com/dev/apiterms)，其中涉及按终端用户请求获取数据。公开可见性本身不能证明第三方查询已获授权。请仅在获得相应授权的情况下使用。

## 登录查询数据路径

1. 页面生成一次性随机验证串，将摘要传给 Worker。Worker 生成带时效的加密登录 Cookie，引导浏览器访问 Steam 官方 OpenID 页面。
2. 回调检查固定提供方、声明身份、签名字段、回调地址、时间和一次性标记。Worker 向 Steam 直接验证签名。成功时仅将有效期 90 秒、绑定验证串的加密授权码放入回跳片段。前端先清除地址栏片段，再交换短期凭证。
3. 短期凭证只在页面内存中保存，最长一小时。刷新后需重新登录。退出时页面会请求撤销服务端会话，并清空本页凭证和个人游戏报告。若请求失败，页面会提示未能确认撤销，原会话最迟在登录后一小时过期。不要分享登录链接、回调 URL 或请求头。
4. 本人查询接口只查询已验证 SteamID，返回资料、游戏库和近期记录。类型查询限该会话最近报告中按时长排名前 30 的已玩游戏，凭证有效期 30 分钟。游戏详情无法读取时仍可生成基础报告。
5. 公开示例来自维护者授权发布的固定快照，保留游戏和动画清单、游玩时长、评分与标签，不含短评、签名或凭证。示例不代表登录状态。普通访客的查询不会更新示例。
6. JSON 导入、统计、HTML、PNG 和打印仍在浏览器内完成。Bangumi 默认直连官方 API，连接失败时可经 Worker 备用线路读取。Python 本地完整版及 Flask 自托管入口独立运行。

## Bangumi 备用线路

正式网页可通过 Worker 查询 `/bangumi/users/<用户名>`、动画收藏分页和 `/bangumi/subjects/<编号>`。查询接口只收 GET 请求，校验站点来源、路径和分页参数，上游地址固定为 api.bgm.tv。转发不携带 Cookie、Steam 凭证或访问者提供的请求头，不跟随跳转。限流在现有 Durable Object 中单独计数，每来源每分钟 90 次，全站每分钟 300 次。官方接口的 429 会保留等待提示。Cloudflare 或官方接口不可达时，页面会显示失败并允许稍后重试。

启用图片导出后，浏览器通过 `/bangumi/cover/{分片}/{分片}/{文件名}` 获取公开封面。Worker 只从 `https://lain.bgm.tv/pic/cover/c/` 读取标准尺寸图片，沿用上述来源检查和限流。拒绝重定向、非图片响应和超过 1 MiB 的图片。请求不含账号、登录信息或海报内容。

## 服务端配置

- Worker 入口在 `worker/index.mjs`，使用 SQLite Durable Object 管理跨请求配额、过期和一次性验证。同一来源每分钟 90 次请求，其中登录相关操作每分钟 15 次。同一账号每分钟最多 5 次基础查询。全站类型查询每分钟 120 次。每次主查询预留 3 次 Steam Web API 调用，在覆盖最近 24 小时的小时桶内预留上限为 90,000 次。不要用同一个 Key 在其他应用大量调用。
- 持久状态只包含摘要、短期会话标记和计数。过期项定时清理。公开游戏类型允许缓存 7 天。个人资料与游戏库不进入 Durable Object 或共享缓存。Cloudflare、GitHub 和 Steam 仍可能处理基础设施日志。
- `STEAM_API_KEY` 与 `TOKEN_KEY` 必须作为 Worker Secret 存放。后者使用独立随机值，至少 40 个字符，轮换后所有旧凭证失效。不要把它们写入 Pages 构建、GitHub 仓库或 wrangler.jsonc。
- `pages/config.json` 仅保存公开的 Worker HTTPS 来源。自托管需要同时调整 `worker/wrangler.jsonc` 的 SITE_URL、`pages/runtime.js` 的正式站来源和路径、构建器的域名校验及对应测试。自托管前应换成自己的示例或移除示例快照。不要让其他项目在同一站点来源运行不受信任的脚本。
- 默认只在 TasteScope 的正式地址启用登录。预览服务器和其他站点不接入此服务。若服务不可达，可直接导入 JSON，或通过 Python 本地版完成查询。

## 开发及发布

使用 Node 24+ 和 Wrangler 4。先运行 `node --test tests/worker.test.mjs` 及完整项目测试，再执行 `wrangler deploy --dry-run -c worker/wrangler.jsonc` 检查构建。部署时先确认目标 Cloudflare 账号、脚本名和授权范围。使用 `wrangler deploy -c worker/wrangler.jsonc` 发布 Worker。首次部署后通过 Wrangler 的 secret put 命令分别设置上述两个 Secret。验证 /health、登录跳转、未登录拒绝和跨域预检后，再按 [Pages 说明](PAGES.md)发布前端。

GitHub Actions 仅发布静态内容，不持有 Cloudflare 管理令牌。若需暂停登录，可清空 pages/config.json 的 worker 值并重新构建 Pages，服务端应单独停用或移除 Steam API Key。免费套餐额度由平台管理，超额可能导致暂时无法查询。

[Steam 官方身份验证说明](https://partner.steamgames.com/doc/features/auth) · [Steam 数据条款](https://steamcommunity.com/dev/apiterms) · [Workers 限制](https://developers.cloudflare.com/workers/platform/limits/) · [Durable Objects 计费](https://developers.cloudflare.com/durable-objects/platform/pricing/)

## 登录回归与排查

在临时依赖目录安装与 CI 一致的 Miniflare，设置 NODE_PATH 后执行 `node --test tests/workerd.test.cjs`。测试读取 wrangler.jsonc 的兼容日期，在 workerd 中执行真实 Worker 代码及 SQLite Durable Object，只有 Steam 网络响应由本机模拟。普通 Node 的 fetch 和 Cloudflare Workers 的选项支持可能不同。验证、查询和商店请求均以手动模式拒绝重定向。

验证错误只返回预定义的原因代码。排查时只提供页面提示，不发送完整回调网址、Cookie、Steam 签名或授权码。重新登录必须从站点重新发起，不能重放上一次回调。
