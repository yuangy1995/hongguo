# 红果短剧项目规则

- 本项目独立版本从 1.0.0 开始。四个桌面平台、界面、下载文件和发布标签均使用完整三段版本号，延续本项目自己的版本顺序。

## 本项目的 macOS 签名（2026-11-20 起）

- 用户要求后续 macOS 发行使用临时签名。核验两个架构的包与临时签名，按实际结果记录启动和播放。自 1.0.3 起，Mac 和 Windows 安装版检测到新版后自动下载，并在播放和任务空闲时安装、重启。Mac 安装位置无法自动替换时打开安装包，由用户手动替换。保留系统权限和安全检查。

## 对外回复方式（2026-11-07 起）

- 本项目后续对外回复、GitHub Issue／PR 评论不得携带“使用 ChatGPT Codex 连接器”等连接器提示或署名。
- 发布回复时选择不会附加该标记的可用方式；无法确认时先保留草稿并说明限制，不使用会自动附加标记的连接器提交。
- 此规则不授权新增对外回复，也不要求修改或删除历史评论；对外写入仍须已有明确授权。

## 后续四平台发行与 Android／TV 下载推荐（2026-11-17 起）

- 用户明确要求本项目以后发布四平台附件：macOS Apple Silicon arm64、macOS Intel x64、Windows x64、Linux x64 AppImage。Docker、TV APK 和手机 APK 不再列入后续 Release 附件或发布门槛。
- 四平台共用公开版本、GitHub 标签与一次 Release；先在 Draft 汇总应用包、必要更新清单、精确源码、对应媒体源码与 SHA256，完成必要验收后一次公开并更新 Latest。
- 每次 GitHub Release 正文的附件推荐区必须放置以下内容，放在附件列表前的醒目位置：
  > **Android手机APK／Android TV版：** 请前往 [N3urda/hongguoTV](https://github.com/N3urda/hongguoTV) 下载。该项目独立维护。
- 历史 Docker、TV 和手机发行包及记录保留，不补发、不改写；平台门槛与 1.0.x 发行记录见 `docs/RELEASING.md`。

## 视频测试素材与声音

- 用户于 2026-10-29 明确要求：测试视频须在红果短剧中随机选择并真实下载；禁止使用彩条视频测试。
- 播放、画中画、连播和自动删除验收必须使用上述真实下载素材，不得用彩条或测试图替代。
- 测试全程静音，不得让测试视频发出声音；开始播放前先确认静音状态。
- 使用独立测试资料和下载目录。自动删除只针对本轮测试下载，不影响正式应用的视频、账号或记录。
- 在项目内记录测试素材来源、步骤、结果和限制；不得记录登录凭据或带签名的媒体地址。

## 来源边界

- 用户明确禁止接入黄果或其他色情内容来源；#106 不采纳，不进入后续接入计划。

## 项目首页（README.md）规范（2026-12-06 起）

- 项目首页 `README.md` 仅展示项目简介、核心功能、应用界面截图、下载与平台说明、致谢与许可证，不再写入各版本更新日志（如 `1.0.x 更新内容` 等流水记录）。
- 后续版本发布时，更新说明统一写在 GitHub Release 正文中，不再往 `README.md` 追加更新日志，也不再保留仓库内流水日志文档。

## 上游合并与裁剪规则（2026-12-07 起）

- **合并原则（精选桌面核心改动）**：只合入上游 `jackotom/hongguo-drama` 的桌面端有效改动——包括播放取源/防风控修复、代理/Fake-IP 兼容、转码与播放稳定性修复、跨平台 UI/系统适配、多语言补齐及对应单元测试与验收脚本；合并后须在 Node `>=22.12` 下通过 `scripts/check-code-hygiene.cjs`、`npm run build:react` 及相关回归测试。
- **禁止合入项（同步时直接剔除）**：
  - 上游版本号（如 `8.x`）、各文件顶部上游版本注释、上游发行流水文档（`docs/release-*.md`、`.github/release-*-target.json`、`PRODUCT.md`）、上游 `README*.md` 改写、暂停维护公告及上游 Apple 公证/一次性上传工作流。
  - 上游远程公告系统（`announcements/`、`src/native/app-announcements.*`、`src/components/AnnouncementNotice.*`），本项目保持移除远程公告。
  - Android 手机／TV（`android/`）与 Docker／Web 服务端（`server/`、`Dockerfile`、`compose.yaml`、`.dockerignore`、`.github/workflows/docker.yml`）相关改动。
  - 上游 PR #194（与本项目云端书架实现冲突）及禁止接入的色情/违规来源。
- **冲突处理（保留本项目独立能力）**：以下能力与上游冲突时一律以本项目实现为准，不得被上游覆盖或删除：
  - 独立 `1.0.x` 版本线、`yuangy1995/hongguo` 更新与发布通道、macOS 临时签名（ad-hoc）及应用内空闲自动更新机制。
  - 自研云端账号收藏夹与进度同步（`src/native/account-library.js`、`src/native/account-progress-sync.js`、`src/components/useAccountLibrary.js`）。
  - 多套桌面皮肤、新拟物控件与自定义应用图标（`src/skin-*.css`、`src/desktop-mist.css`、`src/silk-glass.css`、`src/components/SoftControls.jsx`、`src/appIcons.js`、`build/app-icons/`）。
  - 自研原生 AES-128-CTR 解密与零拷贝 Worker 池、`openhongguo` Brotli 解压兜底、macOS 双架构与 Windows 内置 `hongguo-sdk-playback` 构建与核验。
- **多语言与界面同步**：合入上游新增的界面文案或面向用户的错误提示时，必须同步核对并补齐 `src/i18n/en.json`、`src/i18n/zh-TW.json` 及 `src/i18n/templates*.json`，确保无重复键、无漏译、英文界面无溢出。
- **消除 GitHub「落后上游」提示规范**：由于采用精选合入而非直接 `git merge` 上游分支，完成核心代码合入、审核并提交后，需对已审阅完毕的上游最新提交执行一次 `git merge -s ours <upstream_sha>`（合并后核对 `git diff HEAD~1 HEAD` 为空，仅同步 Git 提交祖先图、不改写任何本地文件），再推送到 `origin/main`，避免 GitHub 页面持续提示落后已处理过的上游提交。
