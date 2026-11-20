# devtools

开发期工具，**不属于签到大屏的运行时**，软件运行不依赖这里的任何文件。

| 文件 | 用途 |
|---|---|
| `record.mjs` / `record-menu.mjs` / `start-record.bat` | 会话录制：用 CDP 旁听平台页面发出的请求，用来标定新平台或核对字段 |
| `test-record.mjs` | 录制器的端到端自测 |
| `shot.mjs` | 截图小工具：`node devtools/shot.mjs <url> <out.png> [w] [h]` |
| `fetch-node.mjs` | 下载 Node LTS 免安装版到 `签到系统/runtime/node`（打完整包前执行） |
| `pack.mjs` | 打最小包与完整包到 `dist/` |

录制器用法：双击 `start-record.bat`，在弹出的窗口里操作平台页面，结束后请求会落到 `签到系统/data/record/`（已被 gitignore）。

打包：

```bash
node devtools/fetch-node.mjs   # 首次或需要换 Node 版本时
node devtools/pack.mjs
```

平台字段与已标定的接口见 `docs/` 与 `签到系统/README.md` 第 3 节。
