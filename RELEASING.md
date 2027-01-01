# 发布手册（桌面端与 Docker）

推送稳定版 tag `vX.Y.Z` 后，GitHub Actions 并行构建桌面安装包和 Docker 镜像。
两个工作流都用 tag 给构建目录中的 `package.json` 设置版本。桌面构建再通过
`yarn update-version` 同步到 `src-tauri/tauri.conf.json`。

## 步骤

1. **确认桌面分支通过 CI**。发布工作流还会固定一个桌面提交 SHA 复验，五个平台不会重复读取分支头；已有草稿标题和说明不改动。更新 `feat/tauri-desktop` 后，等待 Desktop CI
   的 lint、typecheck、三个跨仓契约检查、Rust 测试和 Clippy 全部通过。
2. **在包含发布工作流的 `main` 提交上打 tag 并推送**。
   例如 `git tag v3.3.0` 后执行 `git push origin v3.3.0`。
3. **检查两条工作流**。`Build Desktop App` 从 `feat/tauri-desktop` 取桌面源码。
   `Build and Push Docker Image` 从 tag 对应的提交构建 Web 镜像，并将
   `linux/amd64` 和 `linux/arm64` 发布到 Docker Hub 与 GHCR。
   例如 `v3.3.0` 会生成 `3.3.0`、`3.3`、`3` 和 `latest` 四个镜像标签。
4. **等五个平台矩阵跑完**,会得到一条 release:
   - NSIS setup(`SubtitleTranslator_X.Y.Z_x64_setup.exe`)、MSI、
     macOS 两套 `.app.tar.gz`、Linux AppImage,全部带 `.sig`;
   - `latest.json`(updater 清单);
   - 便携版 `SubtitleTranslator_X.Y.Z_x64_portable.exe`(单独挂上去,**不自更新**);
   - Windows Arm64 的 setup、MSI 和便携版(文件名里带 `_arm64`)。这个平台构建失败不会阻止发布,
     只是那条 release 没有 Arm64 文件。
5. **`publish` job 接手**:矩阵跑完后它把那条 release 发布出去,并一次 PATCH 带上
   `draft=false` 与 `make_latest=true`,然后**自己查 API 确认** `releases/latest`
   指着这个 tag——指错就让这一趟红。

   为什么必须显式带 `make_latest`:草稿转成已发布时,GitHub **不会**重算
   `releases/latest` 指向谁——2026-10-20 在 rclone-deck 上撞到过一次:release 已经是
   `draft=false`、`prerelease=false`、`published_at` 也填上了,`releases/latest` 却仍返回
   旧版本,于是端点 `releases/latest/download/latest.json` 直接 404(旧 release 里根本没有
   `latest.json`)。所以判据是**看 API 指到谁**,不是看 release 的字段。

   CDN 那层重定向会再滞后几分钟,属正常——流水线判的是 API。

6. **客户端这就开始收到更新了**:启动检查 / 24h 轮询时,updater 会拿到新版本。

## 手动运行

桌面工作流的手动运行只上传 Actions artifacts。Docker 工作流可通过
`gh workflow run docker.yml --ref vX.Y.Z` 重新发布指定 tag 的镜像。该 tag
须包含支持手动按 tag 发布的 Docker 工作流。重新发布也会更新该版本对应的镜像别名。

## 更新链路须知

- 端点:`releases/latest/download/latest.json`;安装包用 minisign 签名,
  私钥在 `TAURI_SIGNING_PRIVATE_KEY` secret,公钥烘焙在 `tauri.conf.json`。
- 更新流程是 check → 弹窗 → **用户确认后才下载** → 安装重启。Esc / 遮罩关闭
  不等于跳过,只有「Skip This Version」按钮会永久静音该版本。
- **macOS 未签名、未公证**:dmg/app 只能手动下载、右键打开,更新体验不保证。
- **Linux 只有 AppImage**,更新支持受限。
- 已发布的 tag 不重跑、不删除；修复已发布的问题使用新版本。

## 用户报 bug 时要的日志

release 构建的日志(Info 级及以上)在:

- Windows:`%LOCALAPPDATA%\com.rockbenben.subtitletranslator\logs\`
- macOS:`~/Library/Logs/com.rockbenben.subtitletranslator/`
- Linux:`~/.config/com.rockbenben.subtitletranslator/logs/`

导出兜底路径(目录不可写、候选名占满、下载失败)的 warn/error 都在这里。