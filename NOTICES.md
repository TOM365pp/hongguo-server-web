# 致谢与第三方许可声明

本项目的协议层参考、移植自以下开源项目。公开发布或再分发时，请保留本文件、`LICENSE`（GPL-3.0 全文）及 `protocol/LICENSE`（MIT 全文）。

## 1. sunnysky123/hongguo-web

- 项目地址：https://github.com/sunnysky123/hongguo-web
- 许可证：**MIT License**，Copyright (c) 2026 sunnysky123（全文见 `protocol/LICENSE`）
- 涉及内容：`protocol/` 目录下的协议核心模块，包括 `core/`（签名、设备身份、密钥库、spade 密钥派生、MP4 容器解析、风控守卫）、`service/`（API 客户端、取址、解密流、转码、缓存等）与 `util/`（配置、HTTP、日志、JSON、分页、通用工具）
- 本项目所作改动：调整 `protocol/service/stream.js` 的缓存清理失败处理（遇到批量删除被拦截时提前结束本轮、告警汇总节流）；其余模块按原样集成
- 说明：`server.js`、`web/` 及本项目的启动脚本、部署文档为本项目独立编写

## 2. N3urda/hongguoTV

- 项目地址：https://github.com/N3urda/hongguoTV
- 许可证：**GPL-3.0-only**
- 涉及内容：`protocol/service/app-source.js` 中 v5 播放取流相关实现移植自该项目的 `SIGNING_V5.md`、`MobilePlayback.kt`、`Signer.kt`（Medusa / Helios / Khronos 签名与取流形态）
- 本项目所作改动：将其接入本项目协议层的匿名播放设备身份与缓存/重试流程

## 3. tsukiyo-zero/hongguoTV

- 项目地址：https://github.com/tsukiyo-zero/hongguoTV
- 许可证：**GPL-3.0-only**
- 涉及内容：`protocol/service/playback-device.js` 中 ttEncrypt 匿名设备注册实现移植自该项目的 `DeviceRegister.kt`（注册请求体构造、KDF 盐与 AES-128-CBC 加密链路）
- 本项目所作改动：将注册身份限定为进程内存中的 `device_id / iid / cdid`，并增加失败冷却与 fresh 注册重试窗口

## 4. J3n5en/openfanqie（番茄小说文字 SDK）

- 项目地址：https://github.com/J3n5en/openfanqie
- 许可证：**MIT License**，Copyright (c) 2026 J3n5en（全文见 `fanqie/protocol/LICENSE`）
- 涉及内容：`fanqie/protocol/openfanqie/` 下的番茄小说书城、搜索、目录、章节正文、匿名设备注册与内容密钥解密
- 详细说明见 `fanqie/protocol/NOTICES.md`

## 5. alexcorvi/heic2any（HEIC 封面转换）

- 项目地址：https://github.com/alexcorvi/heic2any
- 许可证：**MIT License**
- 涉及内容：`fanqie/web/vendor/heic2any.min.js`，浏览器端按需把番茄 HEIC 封面转为 JPEG

## 6. 番茄短剧取流协议

- `fanqie/protocol/drama/` 为独立目录拷贝（环境变量、配置、缓存均与红果隔离），其核心 v5 签名与 ttEncrypt 注册移植自上述第 2、3 项 GPL-3.0-only 项目，CENC 解密源自第 1 项 MIT 项目

## 7. rany2/edge-tts（AI 听书语音合成，外部可选依赖）

- 项目地址：https://github.com/rany2/edge-tts
- 许可证：**LGPL-3.0**（Python 包，不由本仓库分发）
- 使用方式：`fanqie/tts/synth.js` 以子进程方式调用部署环境中 `pip install edge-tts` 安装的 `python -m edge_tts`，仅通过命令行传入文本/音色/语速并读取其输出的 MP3；本仓库未包含、未修改其源代码
- 说明：若未安装或服务不可用，听书自动降级为浏览器自带 `speechSynthesis` 朗读；对音色稳定性有更高要求时可将合成层替换为火山引擎、腾讯云等官方付费 TTS 服务

## 整体授权

由于本仓库包含上述 GPL-3.0-only 移植代码，按 GPL-3.0 的 copyleft 要求，**整个组合作品以 GNU General Public License Version 3, GPL-3.0-only 授权**（全文见根目录 `LICENSE`）。MIT 许可的 `protocol/` 代码与 GPL-3.0 兼容，其原版权声明与许可文本继续保留于 `protocol/LICENSE`。

本项目不包含上述任何项目的商标、Logo 或官方标识，亦与相关平台官方无关。
