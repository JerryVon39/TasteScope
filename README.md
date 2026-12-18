# TasteScope · 大调查

**Discover your taste through data.** 从数据中发现你的游戏与动画偏好。

[在线使用 TasteScope](https://jerryvon39.github.io/TasteScope/) · [下载源码](https://github.com/JerryVon39/TasteScope/archive/refs/heads/main.zip) · [使用说明](#本地使用) · [问题反馈](https://github.com/JerryVon39/TasteScope/issues) · [Workers 部署手册](docs/WORKERS.md)

TasteScope 将 Steam 游戏库和 Bangumi 动画收藏整理成可交互的个人报告。你可以比较游戏时长、发现自己评分高于平台的作品，或导出匿名的 HTML、PNG 和 PDF。Windows 可一键启动，也支持 Python 3.11+。前端无需构建。

![Steam 示例报告](docs/report-previews/steam-v3.png)

[GitHub Pages 静态版](docs/PAGES.md) · [Bangumi 深色示例](docs/report-previews/bangumi-v3.png) · [手机布局](docs/report-previews/mobile-v3.png) · [开发与测试](docs/CONTRACTS.md) · [GitHub 与 Vercel 部署](docs/DEPLOYMENT.md)

## 选择运行方式

| 入口 | Bangumi | Steam | 适合场景 |
| --- | --- | --- | --- |
| [在线版](https://jerryvon39.github.io/TasteScope/) | [直接查询](https://jerryvon39.github.io/TasteScope/#bangumi) | [官方登录或导入 JSON](https://jerryvon39.github.io/TasteScope/#steam) | 免安装，报告在浏览器生成 |
| `start-pages.bat` | 浏览器直连 | 导入 JSON | 预览 GitHub Pages 静态站，无需 Flask 或 Redis |
| `start.bat` | Python 查询 | 在线查询、类型分析、导出 JSON | 本地完整分析和分平台保存 |

在线版默认打开 Bangumi。在 Steam 页通过官方登录确认身份，返回后点“生成我的报告”。也可以导入本地版的游戏库。参见 [构建、导入与发布说明](docs/PAGES.md)。

## 本地使用

1. 下载并解压源码，在项目根目录双击 `start.bat`。第一次运行时会检查依赖。命令行也可执行 `py -3.14 -m pip install -r requirements.txt` 和 `py -3.14 -m datiaocha --open`。
2. 打开 [本地页面](http://127.0.0.1:3456/)。两个平台均提供维护者授权的公开账号快照。查询时粘贴个人主页链接或输入账号。
3. Steam 需要在项目根目录的 `.env` 中填写 `STEAM_API_KEY`，可在 [Steam 开发者页面](https://steamcommunity.com/dev/apikey)申请。仅在文件不存在时复制 `.env.example`。Bangumi 无需密钥。修改配置后停止并重新启动服务。
4. 选择“导出报告”预览。可保存 HTML 到本机目录、下载 HTML、生成 PNG 长图，或使用系统打印另存为 PDF。按 Ctrl+C 停止本地服务。

`start.bat --check` 在随机回环端口检查服务、静态文件和健康接口，然后退出。普通启动只监听 127.0.0.1。重复运行启动脚本会尝试打开已运行的同版本服务。

macOS 与 Linux 用户可在项目根目录使用 Python 3.11+ 创建虚拟环境。

```sh
python3 -m venv .venv
. .venv/bin/activate
python -m pip install -r requirements.txt
python -m datiaocha --open
```

## 查询与统计

### Steam

本地完整版支持 SteamID64、自定义名称和 Steam 个人主页链接。查询完成后可点“导出 JSON”，将不含账号标识的游戏库带到静态版。账户资料公开时，游戏详情仍有可能不可见。游戏时长以接口返回的分钟数为准，游戏启动率以时长可见的游戏为分母，按时长大于零的比例估算。缺失时长单列为“时长未知”，不计入未启动数量。全库时长作为占比的分母，条形长度相对本组最大值缩放。近两周统计覆盖返回的完整记录，排行榜只展示前十。

基础查询不会请求商店。点击“分析游戏类型”按时长前 30 款已玩游戏补充标签。类型可能重叠，同一款游戏可计入多个类别。结果标明覆盖数量。商店不可用时仍可导出基础统计。游戏类型申请凭证有效期 30 分钟，过期后重新查询。

### Bangumi

支持唯一用户名、数字 ID 和个人主页链接。默认读取公开动画收藏，按每页 50 条依次加载，重复条目按编号去重。中断时可以保留部分结果并继续读取。检测到跨页重复或收藏总数变化时会停止合并，重试将从第一页重新查询。选择分析范围后，评分、首播年份和标签随范围变化，收藏概览仍展示全部已读取数据。列表筛选独立于统计范围。

个人评分与平台分开计算，未评分不计入平均分。首播年份指作品首播时间。偏好标签优先使用收藏摘要，按“补全更多标签”可在当前分析范围内分批加载，每次最多 30 部。不可访问的条目保留摘要，继续处理其余作品。列表和统计使用同一批数据，翻页不会重新抓取。

切换平台时，本页保留上次查询、分析范围、搜索条件及页码，在途查询会暂停或取消。点击“查看示例”可清除当前平台的结果，刷新页面会清空两边的查询。

## 保存与隐私

- `output/steam/` 和 `output/bangumi/` 分平台存储。文件名保留昵称、账号和时间，同秒同名追加序号。旧报告仍可以直接双击打开，应用不提供 HTTP 报告读取接口。
- “统计摘要”不含完整列表。“摘要和筛选列表”涵盖当前条件的所有分页。“摘要和全部列表”只在完整查询后提供。PNG 高度限制为 16,000 像素，超长列表请用 HTML 或 PDF。
- 默认不自动写盘。网页仅持久保存主题偏好，查询标识会发往对应平台，浏览器可能从平台 CDN 加载头像和封面。离线报告不嵌入外部资源，不保存签名、短评或密钥。匿名选项可去除昵称和账号，报告中的作品清单仍可能体现个人偏好。
- 历史版本若保存过登录信息，可在浏览器的站点数据设置中清除旧的 `127.0.0.1:3456` 站点数据。此操作也会清除主题偏好。
- 仅用于个人数据分析。数据按平台实际返回展示，可能存在遗漏或延迟。本工具与 Valve、Steam 和 Bangumi 无隶属或背书关系。

## 配置

| 变量 | 默认值 | 用途 |
| --- | --- | --- |
| STEAM_API_KEY | 空 | 仅用于后端访问 Steam |
| STEAM_PROXY | 空 | 可选 HTTP 或 SOCKS 代理，未指定时读取系统环境 |
| STEAM_TIMEOUT | 10 秒有效上限 | Steam Web 单次连接或读取超时 |
| BANGUMI_MIRROR | 0 | 设为 1 时由服务端使用第三方 api.bangumi.lol 镜像，该镜像会收到查询标识 |
| DATIAOCHA_PORT | 3456 | 回环端口 |
| DATIAOCHA_OUTPUT_DIR | output | 本地保存目录 |
| DATIAOCHA_AUTOSAVE | 0 | 设为 1 时浏览器在 Steam 主查询后自动保存含昵称的摘要 |

## 可选的 Flask 公网版

根目录 `app.py` 是独立的 Vercel 入口。前端源码位于 `public/`。公网版使用 Steam 官方身份验证，登录后只允许为本人生成报告。Bangumi 的公开收藏可直接查询。报告仅在浏览器中生成，不提供文件上传或服务器保存。

公网部署需要配置签名密钥、正式来源、数据处理地区、Bangumi 开发者标识及共享 Redis。未设置 Steam API Key 时关闭在线 Steam 登录。保留本地版不依赖 Redis 的启动方式。完整说明见 [Workers 部署手册](docs/WORKERS.md)。当前 [GitHub Pages 站点](https://jerryvon39.github.io/TasteScope/) 由 GitHub Pages 和 Cloudflare Workers 提供，不需要这套服务端配置。
