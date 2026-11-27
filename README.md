# 验证系统

现场签到工具的工作区。

| 目录 | 说明 |
|---|---|
| `签到系统/` | **软件本体**：本地 Node 服务 + 大屏 + 控制台。使用说明见 `签到系统/README.md` |
| `docs/` | 平台资料：志愿汇操作手册、第二课堂说明 |
| `devtools/` | 开发工具（录制、截图、下载便携 Node、打包），软件运行不依赖 |
| `dist/` | 发布包产物（最小包 / 完整包，不入库） |

启动：

```bash
cd 签到系统
start.bat      # 首次会自动安装依赖；有 runtime/node 时优先使用
```

操作口令在 `.env`（首次启动由 `.env.example` 生成，默认 `password`）。`.env` 不入库、不打包。


操作口令在 `.env`（首次启动由 `.env.example` 生成，默认 `password`）。`.env` 不入库、不打包：
```

发布：

```bash
node devtools/fetch-node.mjs   # 下载便携 Node（首次）
node devtools/pack.mjs         # 生成 dist/签到大屏-{最小包,完整包}-vX.zip
```
