# Antigravity Context Widget

适用于 Windows 的 Google Antigravity 桌面上下文挂件。它读取单个会话的实际 Token 水位，并可在多个顶层会话之间切换。

<img src="assets/mascot/idle.png" alt="猫猫的默认立绘" width="240">

- 默认显示三态立绘和右上角常驻读数，也可以切换成极简 HUD。点击立绘或胶囊打开上下文和短句两页气泡。
- 从关闭状态点开气泡会先显示上下文，再点立绘进入短句页。上下文页的「⚡ 压缩」通过 Windows UI Automation 在当前打开且输入框为空的目标会话中选择并提交 Antigravity 的 `/compact`。挂件读取该会话的新检查点确认完成，再用后续模型读数计算释放量。
- 挂件会跟随 Antigravity 当前打开的对话。点击气泡里的会话标题，可以查看最近 10 个顶层会话中的任意一个。新对话收到首条消息前显示「等待首条消息」，读数为「—」，压缩按钮禁用。无法识别当前页面时，挂件先按窗口标题匹配，再参考最近写入的日志。
- 默认按输入、缓存读取与输出的 Token 总和计量，预设上限 1M，70% 预警，85% 危险。最近三个已完成步骤的净增速用于估算轮数，估算会在变化不足时留空。
- 当前步骤比上一步下降至少 35% 且释放至少 50K 时，短暂显示压缩释放量。默认轻音由 Web Audio 合成，支持本地导入立绘、按下和松开音频，以及编辑短句。
- 默认随 Antigravity 工作区显示。任务栏和浮窗接手焦点时保留当前显示状态，切到独立应用或最小化宿主时隐藏。也可以切换为桌面常驻。两种方式都可以拖动立绘或胶囊，靠近屏幕边缘时自动吸附。按住拖动时猫猫保持朝向，松手后按最终位置翻面。鼠标进入立绘或周围的透明热区即可显示设置齿轮。气泡关闭后，其预留空间可穿透点击。托盘可打开设置、控制显示和退出。

## Windows 安装

在 [GitHub Releases](https://github.com/Mghencious/Antigravity-Context-Widget/releases/latest) 下载文件名以 `Setup` 标识的 Windows x64 安装包，双击即可安装到当前用户目录。运行安装版无需另装 Node.js 或 npm。安装包暂未签名，发布页附有 SHA-256 校验值。

打开 Antigravity 后，猫猫会出现在宿主窗口中。也可以点击系统托盘里的猫猫打开设置。要随宿主启动，在「启动与诊断」中开启联动。升级时退出挂件并运行新版安装包，卸载可从 Windows 的「已安装的应用」进入。用户配置和自定义素材保存在个人目录。

## 从源码运行

需要 Windows 10 或更新版本、Node.js 22.13+、npm 及系统自带的 .NET Framework 4.x 编译器与 WPF UI Automation 程序集。

```powershell
npm ci
npm run build:native
npm start
```

`npm start -- --show-settings` 可直接打开设置。快捷键 `Ctrl+Alt+Shift+W` 切换挂件显示，`Ctrl+Alt+Shift+O` 打开设置。默认配置目录为 `%USERPROFILE%\.antigravity-context-widget`。用 `npm start -- --data-dir=E:\acw-dev` 可启动隔离配置实例。

在「启动与诊断」中开启随 Antigravity 自动启动后，程序才创建当前用户的 Windows Run 启动项并启动后台守护。关闭开关会删除该启动项并停止守护。守护在同一轮 Antigravity 运行期间只启动一次挂件，手动退出后可等到下次 Antigravity 启动再自动拉起。

## 数据与隐私

挂件从 `%USERPROFILE%\.gemini\antigravity` 读取会话数据库和日志。数据库及 WAL 稳定后复制到临时目录，由 Electron 的 `node:sqlite` 只读查询，临时副本查询后即删除。日志通过只读文件句柄流式解析，仅保留统计所需的少量步骤。用户配置、素材副本及 Electron 缓存放在独立配置目录。运行时无需网络权限，应用窗口的 HTTP、HTTPS、WebSocket 和 FTP 请求均被阻止。脱敏报告包含检测状态与计数，并用 `%USERPROFILE%` 显示路径。报告省略会话标题、ID 和日志内容。

## 开发与验证

```powershell
npm test
npx electron test/smoke-electron.cjs
npm run test:live
```

Electron 冒烟使用独立的临时配置和合成 SQLite/JSONL。真机检查需要本机已有 Antigravity 数据与打开的宿主窗口，它会比较源文件在检查前后的时间戳和 SHA-256。需要重新生成图标时执行 `npm run build:icons`。执行 `npm run build:windows` 会在 `dist\win-unpacked` 创建本地未签名的 Windows 程序目录。

`src/adapters/` 负责会话索引与日志读取，`src/domain/` 保存计算和交互规则，`src/main/` 管理本地进程、窗口和设置，`src/renderer/` 负责显示与音效。`src/native/` 中的两个 Windows 帮助程序负责窗口跟踪及自启动。统一品牌名称位于 `src/shared/brand.cjs`。

运行 `npm run build:installer` 可在 `build/release` 生成 Windows x64 安装包。

代码许可、素材边界和第三方声明见 [LICENSE](LICENSE)、[ASSETS.md](ASSETS.md) 和 [NOTICE.md](NOTICE.md)。
