# 红果短剧 + 番茄小说 Web 服务

自建的局域网 Web 服务，一套进程、两个独立子系统：

| 子系统 | 访问地址 | 能力 |
|---|---|---|
| 红果短剧 | `/` | 榜单/分类/搜索、选集连播、倍速、清晰度、历史记录 |
| 番茄小说 | `/fanqie/` | **文字小说**（书城、搜索、目录、正文阅读、**AI 听书**、字号/背景/进度）与**短剧**（发现、搜索、分集、连播） |

服务端负责请求剧集/书籍数据、获取播放直链、解密并输出标准 MP4，浏览器负责播放与阅读；同一局域网内的电脑、手机、平板打开网页即可使用，无需安装客户端。

> **免责声明**：本项目是非官方第三方实现，与红果短剧、番茄小说官方无关，仅供个人学习与技术研究。可能违反平台服务条款，存在设备/账号受限风险；请勿用于商业用途或公开传播受版权保护的文字、视频内容。

## 功能特性

### 红果短剧（`/`）
- **Web 播放 + 自动连播**：原生 `<video>` 播放，当前集结束自动切下一集，播放时后台预热下一集
- **视频最大化且保持比例**：按视口动态计算最大尺寸，画面内全屏按钮与 `F` 快捷键
- **底部半透明选集浮层**：贴在画面最底部，可一键隐藏/显示，偏好本地保存
- **完整浏览体验**：推荐 / 热播 / 新剧榜、今日上新、漫剧、真人剧、搜索、按作者分组、跨剧上一部/下一部、倍速、清晰度、历史记录
- **Range 分片串流**：支持拖动进度条；解密结果落盘缓存，重复播放秒开

### 番茄小说（`/fanqie/`）
- **文字小说**：推荐书城 / 经典 / 知识 / 听书频道、书名与作者搜索、完整目录、正文解密阅读、字号缩放、深色/浅色/护眼背景、上一章/下一章、阅读进度与本地历史
- **AI 听书（服务端神经 TTS）**：阅读页底部「▶ 听书」，服务端用 edge-tts 神经音色按分段合成 MP3，前端 `<audio>` 播放
  - **分角色 + 旁白**：按引号切分旁白与对白，结合「某某道/说/问」识别说话人；旁白固定音色，同一角色固定音色，未识别对白的对白在多个音色间轮流朗读；每个角色可在「角色音色」面板手动改音色（按书保存）
  - **自动续章**：读完本章自动加载下一章继续；当前分段播放时后台预生成下一段、临近章末预生成下一章首段，衔接更快
  - **连续收听体验**：分段音频缓存命中秒开；段落高亮跟随朗读，点任意段落从该段开始读；语速 0.75x~2.0x；支持锁屏/通知栏控制（Media Session，上一章/播放暂停/下一章）
  - **降级兜底**：服务端语音不可用或未安装 edge-tts 时自动切换为浏览器自带朗读（只用旁白音色），并在界面提示
- **短剧**：**漫剧**、**真人剧**体裁分类（官方类别落地页，按最新上架翻页去重）、热门/重生/逆袭/甜宠/都市/古装等关键词频道与搜索、分集列表、自动连播、倍速、清晰度、选集浮层、全屏上下集箭头
- **封面兼容**：番茄封面为带签名的 HEIC，服务端原样代理，Chrome 等不支持 HEIC 的浏览器按需加载 `heic2any` 转 JPEG
- **按浏览器隔离的阅读/观看历史**：保存在当前浏览器 `localStorage`，多人访问互不干扰

### 共同特性
- **独立目录隔离**：两套协议、前端、设备身份、解密缓存完全分开，互不影响；共用 80 端口与 token 鉴权
- **纯 Node.js 实现**：无数据库、无需 WebView2 / Chromium；仅 AI 听书为可选外部 Python 依赖（未安装自动降级浏览器朗读）
- **可选访问口令**：默认内网免口令；暴露公网时可开启 `AUTH_ENABLED=1` 恢复 token 鉴权

## 目录结构

```
hongguo-web-server/
├── server.js                 # 总入口：鉴权、路由分发、Range 串流、图片代理
├── package.json
├── start.bat                 # Windows 一键启动
├── publish-github.bat        # Windows GitHub 发布助手（含敏感文件拦截）
├── web/                      # 红果前端
├── protocol/                 # 红果协议层（与 fanqie 完全隔离）
│   └── LICENSE               # 上游 MIT 许可
├── server/config/
│   ├── config.json           # 红果上游接口参数与运行时调优
│   ├── apikeys.json          # 本机持久化的 device_id（勿提交）
│   └── access-token.txt      # 访问口令（勿提交）
├── server/stream-cache/      # 红果解密缓存（最多 30 个，勿提交）
├── fanqie/                   # ★ 番茄小说独立子系统
│   ├── server.js             # 番茄路由：文字/短剧/听书/封面代理
│   ├── config/config.json    # 番茄独立配置（短剧缓存上限 30、听书段长与缓存上限 60）
│   ├── data/                 # 番茄匿名设备档案、tts-roles/ 角色音色映射（勿提交）
│   ├── stream-cache/         # 番茄短剧解密缓存（最多 30 个，勿提交）
│   ├── tts-cache/            # 听书分段音频缓存（最多 60 段，勿提交）
│   ├── tts/                  # 听书模块：文本切分/角色识别、edge-tts 合成、计划与缓存
│   ├── protocol/
│   │   ├── openfanqie/       # 文字小说 SDK（MIT，ESM）
│   │   ├── drama/            # 短剧取流与解密（独立拷贝，FANQIE_* 环境变量）
│   │   ├── LICENSE           # MIT
│   │   └── NOTICES.md        # 番茄子系统第三方归属
│   └── web/                  # 番茄前端（index.html / style.css / app.js / vendor）
├── LICENSE                   # GPL-3.0 全文（整体授权）
├── NOTICES.md                # 全部第三方致谢与许可声明
├── .gitignore
├── 部署说明-Windows.md
└── 部署说明-Debian13.md
```

## 快速开始

| 平台 | 要求 | 说明 |
|---|---|---|
| Windows 10/11 x64 | Node.js ≥ 18（推荐 22 LTS） | 见 [部署说明-Windows.md](部署说明-Windows.md) |
| Debian 13 (trixie) | 官方源 `nodejs` 20.19.x 即可 | 见 [部署说明-Debian13.md](部署说明-Debian13.md) |

**听书额外依赖（可选）**：番茄文字阅读的 AI 听书需要本机有 Python 3.9+ 并安装 `edge-tts`（`python -m pip install edge-tts`），且服务器能访问微软语音服务（`speech.platform.bing.com`）。不安装也不影响阅读与短剧，点听书会自动降级为浏览器朗读。

Windows 最快启动：

```bat
node server.js
```

或双击 `start.bat`。服务默认监听 `0.0.0.0:80`，启动后打印：

- 红果短剧：`http://127.0.0.1:80/`、局域网 `http://192.168.x.x:80/`
- 番茄小说：`http://127.0.0.1:80/fanqie/`、局域网 `http://192.168.x.x:80/fanqie/`

两个页面顶部有互相切换入口；`AUTH_ENABLED=1` 时 token 存在浏览器本地，切换无需重复输入。

## 常用配置

红果 `server/config/config.json` 与番茄 `fanqie/config/config.json` 各自独立：

| 项 | 默认 | 说明 |
|---|---|---|
| `runtime.cache.max_files` | `30` | 各自缓存目录的成品文件数上限，超出按修改时间删最旧 |
| `runtime.transcode` | `"auto"` | 有 ffmpeg 7.0+ 时把 ByteVC2/H.266 转 H.264；设 `"off"` 关闭以省 CPU |
| `runtime.throttle_ms` | `260` | 同一上游接口最小请求间隔，调大更稳 |
| `tts.python`（番茄） | `""` | 指定 Python 可执行文件；留空则 Windows 用 `python`、Linux 用 `python3` |
| `tts.concurrency`（番茄） | `8` | 同时合成的语音段数；调小更稳，调大首段更快 |
| `tts.part_chars`（番茄） | `280` | 每个音频分段的大致字数（约 60~80 秒），越小首段出音越快 |
| `tts.max_files`（番茄） | `60` | 听书音频缓存段数上限（`fanqie/tts-cache/`），超出删最旧 |

环境变量覆盖（两套前缀互不干扰）：
- 通用：`PORT`、`BIND_HOST`、`AUTH_ENABLED`
- 红果：`HONGGUO_CACHE_MAX_FILES`、`HONGGUO_TRANSCODE`、`HONGGUO_DEVICE_ID`、`HONGGUO_STREAM_CACHE`
- 番茄：`FANQIE_CACHE_MAX_FILES`、`FANQIE_TRANSCODE`、`FANQIE_STREAM_CACHE`、`FANQIE_TTS_PYTHON`、`FQ_*`

**听书接口说明**（并入 `/fanqie` 子系统，同样受 token 鉴权保护）：
- `GET /fanqie/api/tts/plan?bookId=&itemId=`：返回朗读计划（分段、角色映射、音色目录、计划版本 `v`）
- `GET /fanqie/api/tts/audio?bookId=&itemId=&part=&v=`：返回该段 MP3，响应头 `X-TTS-Segments`（段落时间表）、`X-TTS-Cached`
- `GET/POST /fanqie/api/tts/roles`：读取/保存本书的旁白与角色音色映射（保存在 `fanqie/data/tts-roles/<bookId>.json`）

**客户端解码**：短剧服务端只做解密、不转码，输出 H.264 或 HEVC 原始流。HEVC 需要 Edge/Chrome 安装 HEVC 视频扩展，或 Safari 原生支持；少数仅 ByteVC2 编码的片源会提示无法在浏览器解码。

## 致谢与许可证

协议层参考/移植自以下开源项目，特此致谢：

| 来源 | 许可 | 涉及内容 |
|---|---|---|
| [sunnysky123/hongguo-web](https://github.com/sunnysky123/hongguo-web) | MIT（见 `protocol/LICENSE`，Copyright © 2026 sunnysky123） | `protocol/` 与 `fanqie/protocol/drama/` 的签名、取址、spade 密钥派生、CENC MP4 减壳与缓存模块 |
| [N3urda/hongguoTV](https://github.com/N3urda/hongguoTV) | GPL-3.0-only | v5 Medusa/Helios/Khronos 签名与取流实现（SIGNING_V5.md / MobilePlayback.kt / Signer.kt） |
| [tsukiyo-zero/hongguoTV](https://github.com/tsukiyo-zero/hongguoTV) | GPL-3.0-only | ttEncrypt 匿名设备注册实现（DeviceRegister.kt） |
| [J3n5en/openfanqie](https://github.com/J3n5en/openfanqie) | MIT（见 `fanqie/protocol/LICENSE`，Copyright © 2026 J3n5en） | `fanqie/protocol/openfanqie/`：书城、搜索、目录、正文密钥解密 |
| [alexcorvi/heic2any](https://github.com/alexcorvi/heic2any) | MIT | `fanqie/web/vendor/heic2any.min.js`：浏览器端 HEIC 封面转换 |

听书功能通过子进程调用外部工具 [rany2/edge-tts](https://github.com/rany2/edge-tts)（Python 包，LGPL-3.0）访问微软 Edge 在线神经语音；本项目**不内嵌、不修改**其代码，仅由部署环境 `pip install` 后命令行调用，不属于本仓库分发文件。

**整体授权**：因包含 GPL-3.0-only 移植代码，本仓库整体以 **GNU General Public License v3, GPL-3.0-only** 授权（全文见根目录 [`LICENSE`](LICENSE)），各来源与改动说明见 [`NOTICES.md`](NOTICES.md) 与 [`fanqie/protocol/NOTICES.md`](fanqie/protocol/NOTICES.md)。不能仅以 MIT 发布。

## 公开到 GitHub 前检查清单

1. ✅ 根目录 `LICENSE`（GPL-3.0）、`NOTICES.md`、`protocol/LICENSE`、`fanqie/protocol/LICENSE` 与 `fanqie/protocol/NOTICES.md` 均已就位；
2. ✅ `.gitignore` 与 `publish-github.bat` 已排除 `access-token.txt`、`apikeys.json`、`fanqie/data/`（含 `tts-roles/`）、`server/stream-cache/`、`fanqie/stream-cache/`、`fanqie/tts-cache/`、`_ref_server.js` 与媒体缓存；提交前请再次确认未暂存这些文件；
3. 不使用任何官方 Logo / 商标，README 已标注「非官方、仅供个人学习研究」；
4. 评估平台服务条款与法务投诉风险：公开逆向客户端实现可能触发投诉或风控，是否公开请自行决定。

## 风险提示

- 红果与番茄私有接口经常调整，接口变更后需同步更新对应 `protocol/` 层；
- 短剧视频流为加密 CENC-MP4，解密后的文件一般只能用本服务播放，VLC 等播放器打不开属正常现象；
- 首次启动需能直连上游接口与 CDN，建议关闭代理/VPN，并保持服务器系统时间准确；
- 番茄正文接口在匿名设备用久后可能返回空响应，删除 `fanqie/data/profile.json` 重启即可重新注册匿名设备；
- 听书的 edge-tts 为非官方免费接口，依赖服务器能访问微软语音服务，偶发超时或限流会自动重试，仍失败则降级浏览器朗读；对音色稳定性要求高时可把 `fanqie/tts/synth.js` 的合成层替换为火山引擎/腾讯云等官方付费 TTS；
- 分角色识别是文本启发式推断（引号 + 说话动词 + 常见人名），并非人工标注，未识别到人名时对白会自动轮换多个音色；可在「角色音色」面板手动指定；
- 首次播放某段需等待服务端合成（通常数秒），命中缓存后秒开；iOS 锁屏续播依赖 Safari/主屏 PWA 的音频策略，个别系统版本切后台可能暂停，回前台点继续即可；
- 本软件按「现状」提供，不附带任何明示或默示担保。
