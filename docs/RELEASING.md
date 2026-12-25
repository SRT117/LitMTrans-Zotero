# 首次公开发布指南

这份清单用于把当前本地仓库发布为 `SRT117/LitMTrans-Zotero`，发布首个 `v2.0.0`，并申请加入 Zotero Add-on Market。插件 ID `litmtrans@srt117.github.io` 已经定稿，后续版本不要更换，否则已有用户无法收到更新。

Zotero 插件以 XPI 分发，不需要购买代码签名证书。项目使用 MIT License，随包第三方组件和字体的许可证已经收录在 `THIRD_PARTY_NOTICES.md` 及对应资源目录中。

## 2.1.9发布前提醒

准备打Tag、发布Release或更新国内渠道前，先向用户说明以下三项的核验结果和未完成项。不要将本地快照或清单格式检查当作线上核验。后续版本继续检查未完成项。

- [x] **Gitee合并与更新入口**：已核验线上最新Gitee `main`（`cc08943`）与待发布提交无合并冲突；`.github/workflows/publish-gitee.yml`已改为同步源码时强制保留Gitee现有`update.json`，仅在无其他冲突时推送，待新版XPI上传并校验后再切换。
- [x] **国内BabelDoc附件**：已确认工作流使用`docs/parser-models-gitee.json`；已通过云端服务器完成GitHub通用资源ZIP、GitCode通用资源ZIP及五个平台运行时ZIP（含新版无FFmpeg的两个macOS运行时）的未登录公开下载、大小与SHA-256全量核验。本次保留现有`litmtrans-babeldoc-parser-assets-v1.zip`不重打包。
- [x] **macOS运行时源码材料**：已通过GitHub Actions（run `50472835091`）以`-DWITH_FFMPEG=OFF`从`opencv-python-headless` 5.1.0.95上游源码重编译macOS ARM64与x64运行时，经`otool -L`核验零Homebrew/FFmpeg动态库；已修正`docs/licensing/babeldoc-parser.md`，并已将精简重构后的`litmtrans-babeldoc-sources-2.1.9.zip`上传至GitCode `babeldoc-parser-v1`且完成线上未登录SHA-256复验。（发版前保持对工作脚本引用AGPL/GPL依赖组合许可边界的关注。）
- [ ] **清理 GitCode 过期插件源码附件**：GitCode `babeldoc-parser-v1` 仅负责托管 BabelDoc 解析包、五平台运行时与随运行时分发的第三方源码材料（`litmtrans-babeldoc-sources-2.1.9.zip`）；插件本体源码已由 GitHub 与 Gitee 主仓库及对应 Tag Release 自动公开提供，删除 12 月 8 日旧附件 `litmtrans-source-2.1.9.zip` 并在 Release 说明中附主仓库链接即可，后续日常发版无需重复向 GitCode 上传插件源码包。
- [ ] **隔离Zotero端到端实测与CI全绿**：全部改动最终提交并推送`origin/main`后，确认三系统CI全绿，并用最终XPI在隔离环境中完成`npm run dev:new-user`（BabelDoc首次下载与本地解析）和`npm run dev:upgrade`（老版本升级与旧缓存兼容性）实测，再推送`v2.1.9` Tag。

## 1. 可选：补 README 截图

README 已预留三个隐藏的截图位置。没有截图也不会在 GitHub 页面显示占位提示。准备好图片后保存为：

```text
docs/images/overview.png
docs/images/translation.png
docs/images/research-tools.png
```

然后在 `README.md` 中找到相应注释，取消图片行的注释并提交。

## 2. 创建并推送 GitHub 仓库

在项目根目录运行：

```powershell
gh auth status
gh repo create SRT117/LitMTrans-Zotero --public --source=. --remote=origin --push
```

不要在 GitHub 网页上预先添加 README、`.gitignore` 或 License，避免产生无关的初始化提交。如果选择先在网页创建仓库，请创建完全空的公共仓库，然后运行：

```powershell
git remote add origin https://github.com/SRT117/LitMTrans-Zotero.git
git push -u origin main
```

推送后设置仓库简介与 Topics：

```powershell
gh repo edit SRT117/LitMTrans-Zotero `
  --description "全文对照翻译、AI对话、思维导图、智能体MCP、Markdown转换、公式Latex提取" `
  --add-topic zotero `
  --add-topic zotero-plugin `
  --add-topic translation `
  --add-topic pdf `
  --add-topic mind-map `
  --add-topic llm
```

在仓库的 **Settings** 中确认：

- **Issues** 已启用；
- **Security → Private vulnerability reporting** 已启用；
- 默认分支是 `main`。

## 3. 发布 v2.0.0

确认 GitHub 上的 `main` 已经包含准备发布的内容，然后创建并推送版本标签：

```powershell
git tag -a v2.0.0 -m "LitMTrans 2.0.0"
git push origin v2.0.0
```

标签会触发 GitHub Actions 中的 **Release Zotero add-on** 工作流。它会重新安装依赖、验证源码、构建 XPI、计算 SHA-256、生成 `update.json`，并创建 Draft Release。

等待工作流成功后，打开仓库的 **Releases**，检查草稿：

- 标题为 `LitMTrans v2.0.0`；
- 包含且只包含一个可安装 XPI：`litmtrans-2.0.0.xpi`；
- 包含 `update.json`；
- 不是 Pre-release；
- 自动生成的发行说明没有敏感信息或无关开发记录。

确认后点击 **Publish release**。不要在工作流失败时手工发布不完整的草稿，也不要把其他版本的 `update.json` 混入 Release。

发布后在未登录状态或隐私窗口检查：

```text
https://github.com/SRT117/LitMTrans-Zotero/releases/latest
https://github.com/SRT117/LitMTrans-Zotero/releases/latest/download/update.json
```

再下载 XPI，在隔离的 Zotero profile 中完成一次安装、重启和核心功能检查。自动更新的端到端升级链路可在本地直接运行 `npm run dev:upgrade`（或按快捷键 `Ctrl+Shift+O`）进行全流程实测验证。

## 4. 同步 Gitee 国内更新渠道

Gitee 公共仓库为 `https://gitee.com/SRT117/LitMTrans-Zotero`。在 GitHub 仓库 Settings → Secrets and variables → Actions 中添加 Secret：`GITEE_ACCESS_TOKEN`。

正式发布 GitHub Release 后，`Publish Gitee update channel` 工作流会自动同步源码和 Tag、创建 Gitee Release、上传 XPI，并更新：

```text
https://gitee.com/SRT117/LitMTrans-Zotero/raw/main/update.json
```

发布后确认该地址返回 JSON，且 Gitee Release 中的 XPI 可以在未登录状态下载。插件会优先尝试 Gitee，GitHub 仍作为备用渠道。

## 5. 申请加入中文插件市场

`zotero-chinese/zotero-plugins` 已暂停接收新插件。新插件应提交到：

```text
https://github.com/syt2/zotero-addons-scraper
```

操作步骤：

1. Fork `syt2/zotero-addons-scraper`。
2. 在 Fork 的 `addons/` 目录选择 **Add file → Create new file**。
3. 文件名填写：

   ```text
   SRT117@LitMTrans-Zotero
   ```

4. 文件内容填写：

   ```json
   {"tags":["ai","reader"]}
   ```

5. 提交修改，并向 `syt2/zotero-addons-scraper` 的 `master` 分支创建 Pull Request。
6. PR 标题可使用 `Add SRT117/LitMTrans-Zotero`。

市场会读取公开仓库及 GitHub Release。提交 PR 前最好确认仓库为 Public、正式 Release 已发布、XPI 能公开下载，且 `manifest.json` 中的主页和更新地址有效；如果有一项还没准备好，也可以先开 PR 讨论。

## 6. 后续发版

每次发布都要：

1. 同步修改 `manifest.json`、`package.json` 和 `package-lock.json` 的版本号。
2. 更新 `CHANGELOG.md`。
3. 在 `src/release-notes.js` 中增加对应版本的工作台更新条目，并保留历史版本；跨版本升级的用户会看到尚未展示的所有版本说明。
4. 运行 `npm ci`、`npm run validate` 和 `npm run build:windows`。
5. 在隔离 Zotero profile 中完成必要的手工测试。
6. 提交并推送代码，再推送与版本一致的标签，例如 `v2.0.1`。
7. 检查 GitHub Actions 创建的 Draft Release，确认后再正式发布；发布后等待 Gitee 同步工作流完成。

保留旧 Release 和旧 XPI，不要覆盖已经发布的文件。发布后确认 `releases/latest/download/update.json` 指向最新正式版本。

### BabelDoc跨平台解析资源

GitHub通道通过独立Release `babeldoc-parser-v1` 分发通用资源包和五个平台运行包。Gitee通道继续同步XPI和更新清单，所有通道首次安装只下载项目通用资源包和当前平台的完整运行时包，禁止客户端在线安装依赖。官方解析包均优先从GitCode下载。连续15秒低于500KB/s时，每个包最多探测一次GitHub，速度至少快50%才切换。下载中断后可从另一来源续传，同名附件必须逐字节一致。更新时同步内置清单及两个parser-models清单。插件支持Windows x64、macOS Intel与Apple Silicon、Linux glibc x64与ARM64。

1. 本地运行 `python scripts/build-babeldoc-parser-package.py --source-root <离线资源目录>`。默认资源目录为项目内的`.zotero-dev/babeldoc-local`，也可通过环境变量`BABELDOC_LOCAL_ROOT`指定。使用输出的 `manifest.json` 核对 `docs/parser-models.json` 和插件内置清单中的文件名、字节数和SHA-256。更新解析包时使用新资产版本和URL，保留旧资产供旧版插件使用。
2. 将 `litmtrans-babeldoc-parser-assets-v1.zip` 作为独立Release附件。资源包内提供许可声明，配套工作脚本及打包脚本可在同一Release的源码归档中获取。详细来源见[解析包第三方许可](licensing/babeldoc-parser.md)。
3. 获准公开发布后，先将独立解析包Release公开标为预发行，并在未登录状态核对下载和SHA-256。再推送插件版本Tag。插件发版工作流会核对解析包公开状态、大小和SHA-256。解析包Release不会触发Gitee镜像。
4. 用正式XPI在隔离Zotero中验证首次下载、解析和输出PDF，并验证旧版升级后缓存仍可读。插件发布成功后再切换正式自动更新入口。

#### 各通道共用的离线运行时

Gitee继续提供插件XPI和更新清单；BabelDoc离线资源使用GitCode Release附件。每个通用资源包和平台运行时各上传一个完整ZIP，保留旧清单仍引用的资产。

1. 为每个平台准备装好依赖的独立Python目录，记录所用wheel版本并保留许可文件。转分发BabelDOC、PyMuPDF与MuPDF时随发行资产提供与实际版本对应的源码，并在附件说明中标明源码和许可证的获取位置。工作脚本直接导入这些库，发布前确认组合许可边界；插件主体的MIT声明不替代这些组件的许可。先在目标平台验证工作脚本可以导入依赖并处理样例PDF。
   当前2.1.9离线运行时的源码材料位于`litmtrans-babeldoc-sources-2.1.9.zip`，包含BabelDOC 0.6.4、PyMuPDF/MuPDF 1.28.2、Levenshtein 0.27.6、全平台统一的`opencv-python-headless` 5.1.0.95、Windows/Linux随包LGPL FFmpeg源码、五个平台的Python依赖版本清单，以及macOS无FFmpeg OpenCV的构建参数与链接核验记录。发布前须确认最新源码附件已上传至GitCode公开地址，并最终确认工作脚本引用AGPL/GPL组件的组合许可边界。
2. 在已生成通用资源ZIP的输出目录调用 `python scripts/build-babeldoc-parser-package.py --offline-base-url <GitCode Release附件下载路径> --runtime windows-x64=<Python目录>`，重复传入`--runtime`覆盖其余平台。脚本生成完整运行时ZIP和`parser-models-offline.json`，清单记录每个ZIP的GitCode下载地址、大小和SHA-256。
3. 将通用资源ZIP和全部平台运行时ZIP上传至对应的GitCode和GitHub Release，保证清单中的地址与实际附件一致。将生成的清单保存为`docs/parser-models-gitee.json`供Gitee更新工作流使用。
4. 在未登录状态检查所有附件可下载，并核对大小和SHA-256。验证普通网络下首次安装，以及中断下载后恢复、无海外网络时的解析和PDF输出。

## 7. 本地图片识别模型包（`local-ocr-v1`）

`PP-OCRv6 tiny` 模型与 ONNX Runtime WASM 资源未直接打入 XPI（约 36 MB），而是在用户首次开启“翻译图片”时按 `docs/parser-models.json` 中的渠道顺序自动下载并做 SHA-256 校验（优先 Gitee Release `local-ocr-v1`，失败时自动回退国内镜像与 GitHub Release）：

- 4 个模型组件已校验整理于本地 `dist/local-ocr-v1/`（不入 Git）：`ort-wasm-simd-threaded.jsep.mjs`、`ort-wasm-simd-threaded.jsep.wasm`、`PP-OCRv6_tiny_det_onnx_infer.tar`、`PP-OCRv6_tiny_rec_onnx_infer.tar`。
- 请确保 Gitee 与 GitHub 仓库的 `local-ocr-v1` Release 下已上传上述 4 个附件，国内用户即可优先走 Gitee 通道稳定下载；若 Gitee 通道暂未就绪或不可达，客户端会自动切换至 `npmmirror` / `bcebos` 等国内镜像完成下载。
