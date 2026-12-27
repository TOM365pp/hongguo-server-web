# Windows 部署说明

适用于 Windows 10 / 11 x64，把服务部署在一台常开的电脑上，局域网内其它电脑、手机、平板通过浏览器访问播放。

## 一、环境要求

| 项目 | 要求 |
|---|---|
| 操作系统 | Windows 10 / 11 x64（Windows Server 亦可，需管理员权限绑定 80） |
| Node.js | **≥ 18，推荐 22 LTS**（[nodejs.org](https://nodejs.org/) 下载 Windows Installer .msi） |
| 依赖 | **无第三方 npm 包**，不需要 `npm install`，不需要 WebView2 / Chromium / ffmpeg（ffmpeg 仅用于少数 ByteVC2 片源的可选转码） |
| AI 听书（可选） | 需 Python 3.9+ 并执行 `python -m pip install edge-tts`，且能访问微软语音服务；未安装时听书自动降级为浏览器朗读 |
| CPU / 内存 | 1~2 台设备：1 核 / 1 GB 起；3~8 台同时看：2~4 核 / 2~4 GB |
| 磁盘 | 10 GB 起（缓存默认只保留最新 30 个成品，实际约 1~2 GB，建议 SSD） |
| 网络 | 本机需能直连红果上游接口与 CDN；同一局域网内客户端能访问本机 80 端口 |
| 客户端浏览器 | Edge / Chrome（HEVC 片源需装「HEVC 视频扩展」）或 Safari；H.264 片源通用 |

## 二、安装 Node.js

1. 下载并安装 Node.js 22 LTS Windows Installer（.msi），一路默认下一步即可。
2. 打开「命令提示符」或 PowerShell 验证：

```bat
node -v
```

显示 `v22.x.x`（或 ≥ v18.x）即可。

### 安装听书依赖（可选，推荐）

番茄文字阅读页的「▶ 听书」需要 Python 与 `edge-tts`：

```bat
python --version
python -m pip install edge-tts
python -m edge_tts --list-voices | findstr zh-CN
```

能列出一串 `zh-CN-...Neural` 音色即可。若提示找不到 `python`，安装 Python 3.9+ 并勾选「Add python.exe to PATH」；也可以在 `fanqie\config\config.json` 的 `tts.python` 填写 `python.exe` 的绝对路径。未安装时听书仍可用，会自动切换为浏览器自带朗读。

## 三、放置程序

建议放到**无中文、无空格**的路径，例如 `D:\hongguo-web-server\`（或 `C:\hongguo-web-server\`）。

必须包含的文件：

```
hongguo-web-server\
├── server.js
├── package.json
├── start.bat
├── web\                       index.html / style.css / app.js
├── protocol\                  红果协议层：core / service / util / LICENSE
├── fanqie\                    番茄小说子系统（server.js / config / protocol / tts / web / data）
└── server\config\
    ├── config.json
    ├── apikeys.json           建议保留，沿用已生成的 device_id
    └── access-token.txt       可选，恢复 token 鉴权时用
```

`server\stream-cache\`、`fanqie\stream-cache\` 与 `fanqie\tts-cache\` 不需要拷贝，首次播放会自动创建。两个页面分别位于 `/` 与 `/fanqie/`。角色音色映射保存在 `fanqie\data\tts-roles\`，删掉即恢复自动识别。

## 四、启动服务

### 方式一：双击 `start.bat`

双击后会出现一个黑色控制台窗口，打印访问地址与访问口令，**不要关闭该窗口**，关闭即停止服务。

### 方式二：命令行启动

```bat
cd /d D:\hongguo-web-server
node server.js
```

端口 80 被占用时临时换端口：

```bat
set PORT=8080
node server.js
```

启动成功后会看到类似输出（当前默认内网免口令）：

```
====================================================
  红果短剧 Web 播放服务已启动
====================================================
  本机访问:   http://127.0.0.1:80/
  局域网访问: http://192.168.1.238:80/
  鉴权:       已关闭（仅内网使用，设 AUTH_ENABLED=1 可恢复）
  解密缓存:   D:\hongguo-web-server\server\stream-cache
====================================================
```

## 五、访问与防火墙

- **本机**：打开启动日志里的 `http://127.0.0.1:80/`
- **其它电脑 / 手机**：打开 `http://<这台电脑的局域网IP>:80/`，IP 就是日志里打印的 `192.168.x.x`（确保与客户端在同一个路由器/网段）
- **首次运行**：Windows 安全中心可能弹出「是否允许 Node.js 访问网络」，勾选**专用网络**并允许；否则外部设备连不上。
- 需要手动放行 80 端口时，用**管理员身份**打开 PowerShell：

```powershell
New-NetFirewallRule -DisplayName "Hongguo Web Server" -Direction Inbound -Protocol TCP -LocalPort 80 -Action Allow -Profile Private
```

若改用了 8080 端口，把 `-LocalPort` 改为 8080。

## 六、后台常驻与开机自启

### 方案 A：任务计划程序（系统自带，推荐）

1. 打开「任务计划程序」→「创建基本任务」，名称填 `HongguoWebServer`。
2. 触发器选「计算机启动时」（或「用户登录时」）。
3. 操作选「启动程序」：
   - 程序或脚本：`C:\Program Files\nodejs\node.exe`（以 `where node` 实际路径为准）
   - 添加参数：`server.js`
   - 起始于：`D:\hongguo-web-server`（**必须填项目根目录**，否则找不到 `config.json`）
4. 勾选「不管用户是否登录都要运行」，并勾选「以最高权限运行」（绑定 80 端口需要）。
5. 完成后右键任务 →「运行」测试，浏览器打开 `http://127.0.0.1:80/` 验证。

> 此方案会有一个后台 `node.exe` 常驻，无控制台窗口；要查看日志可在任务计划里改用 `cmd /c "node server.js >> server\server.log 2>&1"` 把输出重定向到文件。

### 方案 B：NSSM 托管为 Windows 服务（更规范）

以管理员身份打开 PowerShell：

```powershell
choco install nssm -y
nssm install HongguoWeb "C:\Program Files\nodejs\node.exe" "server.js"
nssm set HongguoWeb AppDirectory "D:\hongguo-web-server"
nssm set HongguoWeb Start SERVICE_AUTO_START
nssm start HongguoWeb
```

日志默认在 `nssm` 安装目录的 `logs\` 下，也可用 `nssm edit HongguoWeb` 指定日志路径。

## 七、配置调整

配置文件：`server\config\config.json`，保存后重启服务生效。

| 需求 | 做法 |
|---|---|
| 换端口 | 命令行 `set PORT=8080`，或在任务计划/NSSM 的环境变量里设 `PORT` |
| 只允许局域网访问 | 设 `BIND_HOST=192.168.x.x`（本机内网 IP） |
| 恢复 token 鉴权 | 设 `AUTH_ENABLED=1`，口令在 `server\config\access-token.txt`，访问 `http://<IP>/?token=<口令>` |
| 减少缓存占用 | `runtime.cache.max_files` 调小（如 15）；设为 `0` 关闭自动清理 |
| 关闭 ffmpeg 转码省 CPU | `runtime.transcode` 改为 `"off"`，不安装 ffmpeg |
| 多实例并行 | 给每个实例设不同 `HONGGUO_DEVICE_ID`（10~20 位数字）或不同 `runtime.device_id` |
| 听书缓存与合成 | 编辑 `fanqie\config\config.json` 的 `tts` 段：`max_files` 音频缓存段数（默认 60）、`concurrency` 并发合成数、`part_chars` 每段字数、`python` 指定 Python 路径 |

## 八、常见问题排查

| 现象 | 原因与处理 |
|---|---|
| 启动报 `EADDRINUSE` | 80 端口被 IIS / 其它程序占用，关闭占用程序或 `set PORT=8080` |
| 其它电脑打不开网页 | 检查 Windows 防火墙是否放行、是否连同一局域网、IP 是否填对；家用路由器若有「AP 隔离」需关闭 |
| 杀毒软件拦截 / 误报 | 本项目无 exe、纯 Node 脚本；将项目目录与 `node.exe` 加入 Windows 安全中心 / 360 / 火绒白名单 |
| 榜单/搜索一直转圈或返回 502 | 检查本机能否上网、是否开了代理/VPN（建议关闭）、系统时间是否准确；接口变更时需更新 `protocol/` 层 |
| 有声音没画面 / 提示解码失败 | 浏览器不支持 HEVC：Edge/Chrome 安装「HEVC 视频扩展」；少数 ByteVC2 片源需 ffmpeg 转码兜底 |
| 缓存目录越来越大 | 正常会自动保留最新 30 个成品；可停服后手动删除 `server\stream-cache\` 内文件；听书缓存 `fanqie\tts-cache\` 保留最新 60 段，可手动清空 |
| 点听书后提示「已切换为浏览器朗读」 | 本机没装 `edge-tts`（`python -m pip install edge-tts`），或服务器连不上微软语音服务；在命令行执行 `python -m edge_tts --list-voices \| findstr zh-CN` 自检 |
| 角色音色想恢复自动识别 | 停服后删除 `fanqie\data\tts-roles\` 下对应 `<bookId>.json`，重启后重新自动分配 |
| 想查看实时日志 | 直接看 `start.bat` 控制台窗口；后台运行时查看重定向的 `server.log` 或 NSSM 日志 |

## 九、停止与卸载

- 控制台方式：关闭窗口或按 `Ctrl + C`
- 任务计划：任务计划程序中右键任务 →「结束」/「删除」
- NSSM 服务：`nssm stop HongguoWeb` 后 `nssm remove HongguoWeb confirm`
- 彻底卸载：停止服务后直接删除项目目录即可（缓存与配置都在目录内）
