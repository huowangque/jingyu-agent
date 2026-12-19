# 鲸屿

![鲸屿 · 一个人的周末市集](docs/media/Jingyu-Cover.png)

由 DeepSeek 驱动的中文个人助理。可以创建多位助理，每位只有一条持续的对话。可在 Windows 10/11 本机运行，也能将任务交给自己的 Linux 服务端。两端共用 Go 执行引擎和 React 界面。

[三页图解](docs/Quickstart.pdf)　·　[助理团队与工作空间](docs/Company.md)　·　[服务接入说明](docs/Integrations.md)　·　[Windows 安装](docs/Windows.md)　·　[Linux 常驻部署](docs/Linux.md)

## 界面预览

| 小鲸工作状态与记忆卡片 | 表格计算与日程待办创建 |
| :---: | :---: |
| ![小鲸工作状态实机截图](docs/media/Jingyu-Status.png) | ![日程与待办实机截图](docs/media/Jingyu-Schedule.png) |

更多宣传视觉见 [Jingyu-Weekend.png](docs/media/Jingyu-Weekend.png)。预编译安装包请前往 [Releases](https://github.com/huowangque/jingyu-agent/releases) 获取。

### 宣传片 · 《一个人的周末市集》

| 版本 | 规格 | 文件 |
| --- | --- | --- |
| 横版正片 | 42 秒 · 1920 × 1080 | [Jingyu-Film.mp4](docs/media/Jingyu-Film.mp4) |
| 竖版正片 | 42 秒 · 1080 × 1920 | [Jingyu-Film-Vertical.mp4](docs/media/Jingyu-Film-Vertical.mp4) |
| 竖版短片 | 15 秒 · 1080 × 1920 | [Jingyu-Teaser.mp4](docs/media/Jingyu-Teaser.mp4) |

## 助理团队与升级

鲸屿是应用名称，小鲸是默认助理。你已经起好的团队名会保留。1.1.3 使用同步协议 2。升级前导出备份，Linux 和 Windows 都更新后再同步。原有记录保留给小鲸，原数据目录、令牌和可执行文件名不变。浏览器请刷新一次。旧版本不能同步多位助理的记录。

点击侧栏的「我的团队」或顶部的助理名字，添加助理、修改分工，或选择 2 至 8 位成员创建讨论群。每位助理有自己的私聊、记忆、灵魂、任务中心、工作空间和浏览器标签。群讨论只使用群内信息、公开分工、共享规则和你主动引用的内容。未连接模型时只生成本地提纲。

- 工作时，助理名字下方会显示「正在搜索资料」「正在读取网页」等进度。点任务状态可以查看详情、补充信息或返回接管中的浏览器。任务结束后自动收起。讨论群显示当前发言人和讨论阶段。
- 在「工作空间」切换当前助理、团队共享和其他助理。查看另一位助理的空间时，确认「允许本次读取」才把这次只读任务交给当前助理。也可以勾选一小段材料，作为一次引用。结果可能复述原文，请留意保存的位置。
- 「我的团队」→「共享记忆与灵魂」可以设置共同偏好。试说“大家都记住，我喜欢无糖饮料”或“你们以后回答先给结论”。所有助理由同一个人管理，使用同一份数据库与设备接入配置。隔离限制模型和工具看见的资料，不能用来给不同用户分配账户权限。
- 「设置」→「接入」可查找滴滴和美团等 Agent MCP 服务。滴滴优先使用沙盒，需自行申请凭据。美团入口面向商家。目录中还包含需自行部署、申请或手动配置的工具。不会仅凭目录条目自动取得账号权限。

## 开始使用

- **Windows**　在 [Releases](https://github.com/huowangque/jingyu-agent/releases) 下载适合电脑架构的发布包，解压后双击 `XiaoJing.exe`。详见 [客户端说明](docs/Windows.md)。当前为未签名的便携版，使用 Microsoft Edge WebView2。
- **Linux**　程序内嵌前端。普通用户启动 `./xiaojing -addr 127.0.0.1:3981 -data ./data`，在本机浏览器访问 http://127.0.0.1:3981 ，从 `data/access.token` 获取个人令牌。长期运行和 HTTPS 反代见 [部署指南](docs/Linux.md)。独立发布版默认要求令牌认证。

从输入框旁的「＋」打开「整理资料」，选择「示例材料」并开始执行，就可以试用内置的资料摘录、归档、安排跟进和撤销。

需要自由对话、检索资料、生成分析报告或通过模型调用工具时，前往「设置 → 连接模型」填写自己的 DeepSeek API Key。也可在 Linux 主机配置 `DEEPSEEK_API_KEY_FILE`。不要把凭据放进消息、任务目标、日志或代码仓库。

## 日常操作

| 入口 | 功能 |
| --- | --- |
| 我的团队 | 添加助理、分工、建群讨论、维护共享记忆和灵魂 |
| 工作空间 | 管理个人与共享资料、待办和本机目录。按需临时读取其他助理选定的内容 |
| 对话 | 记录偏好、查询日程、添加提醒、上传文件、发起跨工具任务。Ctrl+K 搜索旧消息 |
| 小鲸图标 | 打开独立浏览器。点击「交给小鲸」设定目标，执行中可点「接管」，处理后原页交还 |
| 任务中心 | 查看计划、执行步骤、来源、报告和待确认项。可停止、重试、调整目标、继续跟进 |
| 日程与待办 | 查看、编辑、完成、恢复和筛选事项。在「数据管理」导出 ICS |
| 应用接管 | 添加邮箱，整理来信并准备回复。Windows 本机可选择微信、QQ 等窗口读取、识字和填入草稿 |
| 设置 → 连接模型 | 默认启用智能执行，思考等级为 High。可选模型、调整思考等级，或关闭智能执行 |
| 设置 → 接入 | 从 Agent MCP 目录查找服务，验证连接，设置对话和只读查询权限 |
| 设置 → 用量 | 查看按日和按模型汇总的请求与 Token，分开显示内置任务、搜索与网页读取次数 |
| 设置 → 记忆与资料 | 编辑、停用、删除记忆，导入资料并管理报告 |
| 设置 → 记忆与灵魂 | 编辑交流方式、管理自动更新、恢复上一版、检查长对话压缩状态 |
| 设置 → 设备同步 | 合并 Windows 与 Linux 的个人记录。执行记录和定时任务归创建它们的主机所有 |

### 可以试的目标

- 明天下午三点提醒我核对方案。
- 每个工作日早上八点生成今日简报。
- 每次有新资料就整理成报告，提取行动项，归档并安排跟进。
- 阅读附件，对照官网和公开报道，生成一份带来源的对比报告。新增待办前等我确认。
- 在浏览器打开 https://api-docs.deepseek.com/zh-cn/ ，阅读当前页面，整理带来源的摘录。
- 整理未读邮件，把需要回复的内容写成草稿。

## 工作方式与限制

- 长对话自动压缩较早内容，按需求召回相关原句，保留可检索的历史原文。自动学习使用本地规则，只处理直接表达的个人偏好和交流要求。聊天记录、资料、用量统计和记忆各自存储，删除其中一项不会自动删除其他项。
- 默认主动性较高，明确的简报、附件整理和公开网址阅读可直接开始。需要补充信息时会展示可选范围。内置工具可生成简报、摘录和待办。更复杂的任务使用 DeepSeek 逐步选择工具并检查执行结果。模型模式有单次步骤预算，授权后相关材料将发给模型服务商。费用以服务商账单为准。用量仅包含当前执行主机上经小鲸发起的请求。
- 能够自主新增待办、归档生成的报告和安排跟进。修改已有事项、移动文件或对外发信需要明确确认。资料有多个期限时可在确认页选定日期。自动生成的资料默认不会反过来触发新资料监听。
- 公开网页通过独立 Chromium 会话访问，Windows 使用已安装的 Edge 或 Chrome。只允许公开 HTTP/HTTPS 读取和受限的站内查找、搜索、导航。不会复用日常浏览器的登录状态。暂不支持登录、支付、下载或提交业务表单。空闲 20 分钟后会话关闭。任务中保留的最后一屏可随任务记录一起删除。
- QQ 邮箱、Foxmail、网易 163、126、yeah.net 需要开启 IMAP 并提供客户端授权码。默认只读。Windows 本机软件依赖其开放的辅助功能控件和系统识字语言包。应用版本可能限制读取、识别或草稿填入，任何发送操作都需本人逐次核对。
- v2 JSON 明文备份包含助理、对话、偏好、群记录、资料与共享空间，可导入旧版单助理备份。执行记录、定时任务、本机目录和凭据不在 JSON 内。聊天、档案和任务正文存储于本地数据库。API 密钥和授权码在 Windows 使用 DPAPI，在 Linux 使用本机密钥加密，设备间不同步。主机管理员仍可能读到数据。完整备份和恢复请参阅部署说明。

## 从源码构建

推荐 Linux 构建主机，使用 Go 1.26.12、Node.js 22.13 或更高版本、npm 和 Python 3。先构建前端，再构建内嵌资源的 Go 程序。首次构建需要下载锁定版本的依赖。

```sh
npm ci
npm run build
go mod download
go run . -addr 127.0.0.1:3981 -data ./.local/dev
```

构建 Windows 和 Linux 两种架构的发布包、源码与校验文件。脚本在需要时安装指定版本的 go-winres。

```sh
bash scripts/build.sh
python3 scripts/verify.py deliverables
cd deliverables
sha256sum -c SHA256SUMS.txt
```

### 验证

```sh
npm run typecheck
npm test
npm run build
go vet ./...
go test -race ./...
XJ_CHROME_TEST=1 go test -race -count=1 ./...
XJ_ACTIVITY_UI=1 go test -count=1 -timeout=220s -run '^TestActivityUI$' ./internal/assistant
mkdir -p release
go build -o release/xiaojing .
npm run test:e2e
E2E_COMPANY=1 npm run test:e2e
E2E_CN=1 npm run test:e2e
E2E_CONTACT=1 npm run test:e2e
```

工作状态测试使用临时数据库与本机模拟的模型、检索和网页读取接口。它会在两种尺寸的 Chromium 中逐步核对私聊、跨助理切换、待确认任务和群讨论，不读取你的密钥或消耗模型额度。

Office 测试另需 Python 的 python-docx、XlsxWriter、python-pptx。在临时目录中运行 `python3 tests/make-office.py /tmp/xj-docs`，再运行 `E2E_OFFICE=/tmp/xj-docs npm run test:e2e`。

浏览器测试需要可用的 Chromium。Playwright 默认尝试 `/usr/bin/chromium`，可通过 `CHROMIUM_BIN` 指定路径。`E2E_WEB=1 npm run test:e2e` 额外测试公开的 DeepSeek 文档页。端到端测试使用临时数据库，模型和邮件协议测试使用模拟服务，不要求个人凭据或对外发信。

### 主要目录

- `src/` 包含我的团队、群讨论、各助理私聊和工作空间、上下文与记忆、资料提取、显示用量、任务和应用管理。
- `internal/assistant/` 包含持久队列、任务权限、工具调用、交付与撤销、用量、同步和安全存储。
- `internal/whalebrowser/` 管理独立浏览器、网络限制和网页操作。
- `internal/agentmcp/` 包含服务目录、协议客户端和参数校验。`internal/domestic/` 提供国内公开数据和出行查询。
- `internal/mailbox/` 处理 IMAP、MIME 与 SMTP。
- `build/desktop.ps1` 通过 Windows 辅助功能和本机 OCR 操作已选窗口。
- `deploy/` 包含 Linux 服务、Caddy 和安装示例。`scripts/` 负责构建、打包与依赖声明。

## 许可证

本项目基于 [MIT License](LICENSE) 开源。第三方依赖与内置目录的许可声明见 [THIRD-PARTY-NOTICES.txt](THIRD-PARTY-NOTICES.txt) 与 [internal/agentmcp/NOTICE.txt](internal/agentmcp/NOTICE.txt)。
