# HG Lite · 黄果短剧极简客户端

纯 HTML 单文件实现的安卓 WebView 客户端。搜索、四个分类、在线播放、全集直链下载、封面保存。

## 特性

- **零框架**：一个 `www/index.html` 搞定全部界面与逻辑
- **零后端**：直连上游 API，上游自带 `Access-Control-Allow-Origin: *`
- **在线播放**：原生 `<video>` + hls.js，支持 HLS/AES-128
- **全集直链**：一键取整部剧所有集的 m3u8 / mp4 直链，可分享可外播
- **封面下载**：长按或按钮保存封面到相册
- **自动打包**：GitHub Actions 出 APK，App 内检查更新

## 目录结构

```
.
├─ www/
│  └─ index.html            单文件应用（HTML + CSS + JS）
├─ android/                 最小 Android 工程（WebView 壳）
│  ├─ app/build.gradle
│  ├─ app/src/main/AndroidManifest.xml
│  ├─ app/src/main/java/com/hglite/app/MainActivity.java
│  └─ settings.gradle
├─ .github/workflows/
│  └─ build.yml             推送即编译 APK
└─ pkg.json                 package.json（版本号）
```

## 线路说明

| 域名 | 状态 |
|---|---|
| `huangguoai.io` | ✅ 默认可用 |
| `huangguoai.com` | ❌ DNS 污染 + SNI 阻断 |
| `huangguoai.ai` | ❌ 站点存活但 API 已移除（404） |

App 内「设置」可切换线路。

## 使用

1. Fork 本仓库
2. 进 Actions 页签，启用 workflow
3. push 任意改动触发构建，或手动 `Run workflow`
4. 在 Release 或 Artifacts 下载 `app-debug.apk`
5. 手机安装（需允许未知来源）

## 本地构建

```bash
# 需要 JDK 17 + Android SDK
cd android
./gradlew assembleDebug
# 产物：android/app/build/outputs/apk/debug/app-debug.apk
```

## 免责

仅供个人学习与技术研究。所有内容来自第三方站点，版权归原作者与上游站点所有。请勿用于商业用途、批量下载或二次分发。
