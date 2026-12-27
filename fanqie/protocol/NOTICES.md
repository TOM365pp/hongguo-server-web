# 番茄小说子系统 · 第三方致谢与许可声明

本目录仅服务 `fanqie/` 子系统，与根目录红果 `protocol/` 相互独立、互不引用。

## 1. J3n5en/openfanqie（文字小说 SDK）

- 项目地址：https://github.com/J3n5en/openfanqie
- 许可证：**MIT License**，Copyright (c) 2026 J3n5en（全文见 `fanqie/protocol/LICENSE`）
- 涉及内容：`fanqie/protocol/openfanqie/` 下的书城、搜索、目录、章节正文、匿名设备注册（ttEncrypt）、请求签名与内容密钥解密实现，按原样 vendor（附加 `package.json` 声明 ESM 类型）
- 说明：本项目仅做本地调用与接口封装，未修改上游算法

## 2. alexcorvi/heic2any（HEIC 封面浏览器端转换）

- 项目地址：https://github.com/alexcorvi/heic2any
- 许可证：**MIT License**，Copyright (c) Alex Corvi
- 涉及内容：`fanqie/web/vendor/heic2any.min.js`，仅在浏览器不支持 HEIC 时按需加载，将番茄封面 HEIC 转为 JPEG；服务端 `/fanqie/image` 只做原样代理

## 3. 短剧取流协议（GPL-3.0-only 移植）

- `fanqie/protocol/drama/` 为独立拷贝并按 `FANQIE_*` 环境变量隔离，其算法来源与根目录 `NOTICES.md` 第 2、3 项相同：
  - v5 Medusa / Helios / Khronos 签名与取流：移植自 [N3urda/hongguoTV](https://github.com/N3urda/hongguoTV)（GPL-3.0-only）
  - ttEncrypt 匿名设备注册：移植自 [tsukiyo-zero/hongguoTV](https://github.com/tsukiyo-zero/hongguoTV)（GPL-3.0-only）
  - `core/spade.js`、`core/mp4.js` 等 CENC 解密与减壳：源自 [sunnysky123/hongguo-web](https://github.com/sunnysky123/hongguo-web)（MIT）
- 按 GPL-3.0 copyleft 要求，本子系统随整仓以 **GPL-3.0-only** 授权（见根目录 `LICENSE`）
