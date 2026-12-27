# 红果短剧 Web 播放服务 — Debian 13 部署说明

## 一、服务性质与资源模型

这是一个**纯 Node.js 无第三方 npm 依赖**的服务，不需要数据库、不需要浏览器运行时（无 WebView2/Chromium）、不需要 GPU。代码总量不到 1 MB，启动后常驻内存通常只有几十 MB。

服务端只做三件耗资源的事：

1. **取址与签名**：向红果上游接口请求剧集列表、播放直链，纯 HTTP + 计算；
2. **解密与减壳**：下载加密 MP4 → `spade` 派生密钥 → AES-128-CTR 解密 → 纯 JS 重写 MP4 容器（去 CENC 信令），输出标准 MP4，浏览器直接播；
3. **缓存与预热**：解密结果落盘到 `server/stream-cache`，播放当前集时后台提前解密下一集；`Range` 请求直接命中本地文件。

**实测参考（Windows 单机）**：首次取址+解密一集约 10~20 MB 耗时 1~2 秒；命中缓存的 Range 请求 5 ms 内响应。CPU 压力集中在「首播/预热」，命中缓存后几乎为零。

> 注：服务端默认**不转码**，解码交给客户端浏览器。只有少数 ByteVC2/H.266 片源，在装了 ffmpeg 7.0+ 且 `transcode=auto` 时才会后台转 H.264，这一步才明显吃 CPU。

---

## 二、硬件配置建议

### 推荐配置（家庭 / 小团队，3~8 台设备同时看）

| 项目 | 建议 |
|---|---|
| CPU | **2~4 核 x86_64**，主频 ≥ 2.0 GHz（单核性能优先，解密是单线程顺序处理） |
| 内存 | **2~4 GB**（Node 常驻几十 MB，余量给文件页缓存和并发） |
| 磁盘 | **20~40 GB SSD**（系统 + 缓存；实际缓存稳定在 1~2 GB，SSD 让预热和起播更快） |
| 网络 | **入/出 100~300 Mbps**，出方向能直连国内红果接口与 CDN |
| 架构 | amd64（x86_64）最佳；arm64 可运行，同核数下解密稍慢 |

### 最低配置（自己 1~2 台设备用）

| 项目 | 最低要求 |
|---|---|
| CPU | 1 核 x86_64 / arm64 |
| 内存 | **1 GB**（512 MB 勉强够，不建议） |
| 磁盘 | **10 GB** 可用空间 |
| 网络 | 50 Mbps 以上，国内线路 |

### 需要加配置的场景

| 场景 | 调整 |
|---|---|
| 同时观看 ≥ 10 路 / 频繁整剧预热 | 升到 4 核、4 GB 内存，磁盘 50 GB+ |
| 开启 ffmpeg 转码（兼容不支持 HEVC 的浏览器） | 每路转码约需 1 核，建议 4~8 核、4~8 GB、SSD 50 GB+，或直接把 `transcode` 设为 `off` |
| 想缓存整季 / 关闭自动清理 | 按「单集 15~30 MB × 集数 × 2（raw+play）」估算磁盘，100 GB 起步 |

**带宽估算**：单路视频约 1~3 Mbps，加上后台预热，按 **2~4 Mbps/路** 预留即可；5 路并发约需 15~20 Mbps。

---

## 三、网络与地区要求（很关键）

- **服务器建议放在中国大陆境内**（阿里云/腾讯云/家庭宽带主机均可）。配置里地区头为 `cn-sh`，海外机房大概率被上游风控拦截或返回空响应。
- **出方向**：需要能访问 HTTPS 外网，至少放行：
  - `api5-normal-sinfonlinea.fqnovel.com`（数据接口）
  - `log5-applog-lf.fqnovel.com`（匿名设备注册）
  - `p3-reading-sign.fqnovelpic.com` 等封面域名
  - 上游返回的动态 CDN 直链域名（域名不固定，**建议出方向不要做严格域名白名单**）
- **入方向**：默认监听 `0.0.0.0:80`。仅内网使用可把 `BIND_HOST` 设为服务器内网 IP，或用防火墙限制来源网段；若暴露公网，**务必恢复 token 鉴权**（见第六节）。
- **时间同步**：接口签名带时间戳 `_rticket`，服务器系统时间必须准确，务必开启 `systemd-timesyncd` 或 `chrony`。

---

## 四、Debian 13 部署步骤

### 1. 安装 Node.js

Debian 13 (trixie) 官方源自带 Node.js **20.19.x**，满足 `package.json` 的 `node >= 18`，直接装即可：

```bash
sudo apt update
sudo apt install -y nodejs
node -v     # 应显示 v20.x
```

（如想用 Node 22 LTS，可从 NodeSource 安装，但非必需。）

### 1.5 安装听书依赖（可选，但推荐）

番茄文字阅读的「AI 听书」由服务端调用 Python 的 `edge-tts` 合成神经语音；不安装也不影响阅读和短剧，只是点听书会降级为浏览器朗读：

```bash
sudo apt install -y python3 python3-pip
sudo -u hongguo python3 -m pip install --user --break-system-packages edge-tts
# 验证（应列出 zh-CN 音色）
sudo -u hongguo python3 -m edge_tts --list-voices | grep zh-CN
```

- 运行用户是 `hongguo`，务必用 `sudo -u hongguo` 安装（装到该用户的 `~/.local`）；Node 服务默认用 `python3` 调起。
- 服务器需能出网访问微软语音服务（`speech.platform.bing.com`，443/tcp）；若服务器完全不能出网，听书会自动降级浏览器朗读。
- 若想指定别的 Python 路径，在 `fanqie/config/config.json` 的 `tts.python` 里填写绝对路径。

### 2. 创建运行用户与目录

```bash
sudo useradd -r -m -d /opt/hongguo-web-server -s /usr/sbin/nologin hongguo
sudo mkdir -p /opt/hongguo-web-server
sudo chown -R hongguo:hongguo /opt/hongguo-web-server
```

### 3. 上传项目文件

从 Windows 把项目拷到服务器，**不需要拷贝 `server/stream-cache`、`fanqie/stream-cache`、`fanqie/tts-cache`（会自动重建）**，保留以下即可：

```
server.js
package.json
web/                       (红果前端)
protocol/                  (红果协议层，含 LICENSE、core / service / util)
server/config/config.json
server/config/apikeys.json        (含已生成的 device_id，建议保留以延续设备身份)
server/config/access-token.txt    (如需恢复 token 鉴权)
fanqie/                    (番茄小说子系统：server.js、config、protocol、tts、web、data；不含 stream-cache、tts-cache)
```

> 番茄子系统是独立目录，**不要漏传 `fanqie/`（含新增的 `fanqie/tts/`）**，否则 `/fanqie/` 页面会 404 或听书报「接口不存在」。上传后用 `sudo chown -R hongguo:hongguo /opt/hongguo-web-server` 统一属主，确保 `hongguo` 能写 `fanqie/data/`（含 `tts-roles/`）、`fanqie/stream-cache/` 与 `fanqie/tts-cache/`。

```bash
# 假设通过 scp 传到 /tmp/hongguo-web-server
sudo -u hongguo cp -a /tmp/hongguo-web-server/. /opt/hongguo-web-server/
cd /opt/hongguo-web-server
node -v && node --check server.js
```

> **注意**：配置文件和缓存目录都按**相对工作目录**解析，systemd 的 `WorkingDirectory` 必须设为 `/opt/hongguo-web-server`，否则会找不到 `config.json` 或缓存落错位置。

### 4. 配置 systemd 服务（允许非 root 绑定 80 端口）

创建 `/etc/systemd/system/hongguo-web.service`：

```ini
[Unit]
Description=Hongguo Short Drama Web Player Server
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=hongguo
Group=hongguo
WorkingDirectory=/opt/hongguo-web-server
ExecStart=/usr/bin/node /opt/hongguo-web-server/server.js
Environment=PORT=80
Environment=BIND_HOST=0.0.0.0
# 公网部署请改为 1 开启 token 鉴权
Environment=AUTH_ENABLED=0
AmbientCapabilities=CAP_NET_BIND_SERVICE
NoNewPrivileges=true
Restart=on-failure
RestartSec=3
StandardOutput=journal
StandardError=journal

[Install]
WantedBy=multi-user.target
```

> 若 `command -v node` 输出的不是 `/usr/bin/node`，请把 `ExecStart` 中的 node 路径换成实际路径。

```bash
sudo systemctl daemon-reload
sudo systemctl enable --now hongguo-web
sudo systemctl status hongguo-web
journalctl -u hongguo-web -f        # 查看实时日志与访问地址
curl -s http://127.0.0.1:80/health  # 应返回 {"ok":true,...}
```

如果不想用 CAP_NET_BIND_SERVICE，也可以让服务跑在 `PORT=8080`，再用 nginx 反代 80 → 8080。

### 5. 防火墙

```bash
sudo apt install -y ufw
sudo ufw allow 80/tcp
sudo ufw enable
```

仅内网使用建议限制来源网段，例如只允许局域网：

```bash
sudo ufw delete allow 80/tcp
sudo ufw allow from 192.168.0.0/16 to any port 80 proto tcp
```

---

## 五、关键配置说明（`server/config/config.json`）

| 配置项 | 默认值 | 说明 |
|---|---|---|
| `runtime.cache.max_files` | `30` | 缓存文件数上限，按修改时间保留最新的 30 个成品（每个 vid 的 `.raw.mp4` + `.play.mp4` 算两份）。Debian 上没有本机会话的删除额度限制，可正常自动清理 |
| `runtime.transcode` | `"auto"` | 有 ffmpeg 7.0+ 时自动把 ByteVC2/H.266 片源转 H.264；服务器不想吃转码 CPU 就改成 `"off"`，且不装 ffmpeg |
| `runtime.device_id` | `""` | 留空则复用 `apikeys.json` 中的 device_id；多实例并行时给每个实例设不同值 |
| `runtime.throttle_ms` | `260` | 同一上游接口的最小请求间隔，调大更稳、调小更快 |
| `upstream.api_host` | `api5-normal-sinfonlinea.fqnovel.com` | 上游接口域名，接口变更时可能需要更新 |

环境变量覆盖：`PORT`、`BIND_HOST`、`AUTH_ENABLED`、`HONGGUO_CACHE_MAX_FILES`、`HONGGUO_TRANSCODE`、`HONGGUO_DEVICE_ID`。

番茄子系统另有独立配置 `fanqie/config/config.json`：`runtime.cache.max_files` 控制短剧缓存上限（默认 30）；`tts` 段控制听书（`python` 路径、`concurrency` 并发合成数、`part_chars` 分段字数、`max_files` 音频缓存上限默认 60），详见 README。

---

## 六、鉴权与客户端注意事项

- **内网使用**：保持 `AUTH_ENABLED=0`，浏览器直接打开 `http://<服务器IP>/` 即可。
- **公网使用**：在 systemd 里设 `Environment=AUTH_ENABLED=1` 并重启，访问需带 `?token=<access-token.txt 中的口令>`，或首次打开后手动输入口令。
- **浏览器解码**：服务端输出的是原始 H.264 / HEVC 流。H.264 通用；HEVC 需 Edge/Chrome 安装 HEVC 视频扩展，或 Safari 原生支持。少数仅 ByteVC2 的片源会提示无法在浏览器解码（可开 ffmpeg 转码兜底）。
- **自动连播**：前端 `video.ended` 自动切下一集，播放时后台调用 `/api/prewarm` 提前解密下一集。播放进度记在浏览器 localStorage，按设备独立保存。

---

## 七、日常运维

```bash
# 重启 / 查看日志
sudo systemctl restart hongguo-web
journalctl -u hongguo-web -n 100 --no-pager

# 查看缓存占用（短剧缓存各自最多 30 个文件；听书音频最多 60 段）
du -sh /opt/hongguo-web-server/server/stream-cache /opt/hongguo-web-server/fanqie/stream-cache /opt/hongguo-web-server/fanqie/tts-cache

# 手动清空缓存（停服后操作更干净；清 tts-cache 后首次听书需重新合成）
sudo systemctl stop hongguo-web
sudo -u hongguo rm -rf /opt/hongguo-web-server/server/stream-cache/* /opt/hongguo-web-server/fanqie/stream-cache/* /opt/hongguo-web-server/fanqie/tts-cache/*
sudo systemctl start hongguo-web
```

**听书排障**：
- 点听书几秒后提示「已切换为浏览器朗读」：多为 `edge-tts` 未安装或服务器连不上微软语音服务。执行 `sudo -u hongguo python3 -m edge_tts --list-voices | head` 验证；能列出音色说明是出网问题，检查 DNS/防火墙/代理。
- 角色音色保存在 `fanqie/data/tts-roles/<bookId>.json`；删掉该文件即恢复默认并重新自动识别角色。
- 想清空听书音频缓存：停服后删 `fanqie/tts-cache/*`。修改 `fanqie/config/config.json` 的 `tts` 段后重启服务生效。

**风险提示**：这是参考开源协议实现的非官方第三方服务，仅供个人学习研究，可能违反平台服务条款并存在账号/设备受限风险；红果或番茄接口若调整，需要同步更新对应的 `protocol/` 或 `fanqie/protocol/` 层。听书依赖的 edge-tts 为非官方免费接口，微软侧策略变化可能导致不可用，届时自动降级浏览器朗读。
