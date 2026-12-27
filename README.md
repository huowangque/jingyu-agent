# 灵核 · OmniCore Agent v2.0.0

![灵核 · OmniCore Agent v2.0](media/OmniCore-Cover-v3.png)

本地优先的多模型自主 Agent 个人工作台（React 19 + TypeScript + Vite 8 + Native Desktop Studio 前端，Python FastAPI + LangGraph + LangChain + `AsyncSqliteSaver` 后端），支持 Windows WebView2 桌面端与本地 Web 服务双形态运行。

## 下载安装（Windows x64 开箱即用）

无需预先安装 Python 或 Node.js，前往 **[GitHub Releases](https://github.com/huowangque/jingyu-agent/releases/latest)** 下载：

- **标准安装版（推荐）**：`OmniCore-Agent-v2.0.0-Windows-x64-Setup.exe` — 双击引导安装（默认装入当前用户目录，无需管理员权限），自动创建桌面/开始菜单快捷方式与卸载入口。
- **免安装便携版**：`OmniCore-Agent-v2.0.0-Windows-x64-Portable.zip` — 解压后直接运行 `OmniCore\OmniCore.exe`。

本地自行构建安装包：
```powershell
pip install -r requirements-bundle.txt pyinstaller
python build/build_windows.py
```

## 核心能力

1. **官方订阅（BYOS）与 API 双轨接入 + 同对话无损切模型**：既支持直接复用本机官方 CLI 订阅（Google Antigravity `agy`、Claude Code `claude`、OpenAI Codex `codex`、Google Gemini `gemini`、OpenCode `opencode`，免 API Key），也支持 OpenAI、Anthropic Claude、DeepSeek、Google Gemini、Ollama 本地与自定义兼容 API；同一对话内可自由互切模型并无损继承历史消息、附件与 `<prior_tool_activity>` 工具执行账本。
2. **LangGraph + SQLite 状态化 ReAct 引擎**：支持无上限多步 ReAct 工具循环、流式思考过程（流程图 / 思维导图 / 原文三视图）、分栏产出与 Diff 预览、原生 `interrupt()` 分级审批与暂停反馈控制、循环防卡死守卫与上下文自动微压缩。
3. **项目 / 助理 / 会话 / 群聊架构**：支持多项目空间、独立助理与跨项目/项目内多智能体协作群聊（讨论 → 自动分工 → 并行执行 → 回群汇报）；会话默认隔离，支持会话、助理与群聊的完整归档、恢复与彻底删除。
4. **多模态桌面操控与实时语音插件**：内置 Windows UIA + 截图多模态桌面操控（`desktop_observe` / `desktop`）、实时语音识别与对话控制（`voice_realtime_start` / `voice_realtime_stop`）、防截屏置顶状态浮层与前端顶部常驻操作 HUD，支持 `@` / `/` 显式触发。
5. **工程与写作内置插件**：内置 CodeGraph 代码结构图谱与影响分析插件、Humanizer 表达审计与润色插件；输入框支持 `auto` / `plan` / `yolo` / `ask` 四种执行模式及引导/排队发送策略。
6. **SSH、本地混合 RAG、MCP 与 Skills**：内置 SSH 连接池与远端工具执行、BLAS 加速本地 PDF/DOCX/代码混合检索知识库（[mcp_catalog.json](backend/tools/mcp_catalog.json) 内置 126 项 MCP 目录，解除互斥自由组合）以及自定义 `SKILL.md` 技能中心管理。
7. **提示词缓存优化与精准上下文统计**：三层前缀稳定化结构、Anthropic `cache_control` 断点与 OpenAI `prompt_cache_key` 路由；按模型真实/发现/覆盖上下文窗口动态计算预算，流式用量去重并持久化 `oc:thread-usage`，实时显示实测用量、分项占比与缓存命中率。

## 快速启动

```powershell
# Frontend build (if dist/ is missing or updated)
npm install
npm run build

# Desktop mode (WebView2, falls back to Edge --app)
.\start_desktop.bat

# Local web server mode (http://127.0.0.1:3981)
.\start_web.bat
```

## 测试与验证

```powershell
npm run typecheck
npm test
npm run build
C:\Users\MSI-NB\anaconda3\envs\gesture\python.exe -m pytest tests_py -q
```
