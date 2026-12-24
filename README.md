# MapDesigner

MapDesigner 是一款支持 Windows 和 macOS 的离线地图编辑器。你可以从空白底图或历史剧本出发，绘制领土、设定国家关系，制作历史或架空世界地图。

## 下载

在 [Releases](https://github.com/ZhangKanshao/MapDesigner/releases/latest) 按系统下载一个文件即可，无需另装运行环境或游戏。

- **Windows x64**　双击 `MapDesigner-<版本>-windows-x64.exe` 直接运行。程序未签名，首次运行时可能提示发布者未知。
- **macOS**　打开 `MapDesigner-<版本>-macos-universal.dmg`，将 MapDesigner 拖到「应用程序」。同一份安装包支持 Apple 芯片和 Intel。应用未经 Apple 开发者签名和公证，首次打开时系统可能提示无法验证开发者。
- **源码**　下载对应版本的 **Source code (zip)**，或克隆仓库获取最新代码。

## 在 Windows 上从源码启动

在 Windows x64 或 ARM64 上下载并解压完整项目，然后任选一种方式启动：

1. 双击项目目录中的 `启动MapDesigner.cmd`。
2. 在项目目录打开 PowerShell，执行与 `.cmd` 等效的命令：

   ```powershell
   & "$env:SystemRoot\System32\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -ExecutionPolicy Bypass -File ".\scripts\launch-windows.ps1"
   ```

`.cmd` 会自动调用 PowerShell 脚本。两种启动方式都会自动完成下面的步骤，无需手动执行，也无需安装 Python、pip、Node.js 或 pnpm。

1. 检查本地 Electron。缺失时从 GitHub 下载约 150 MB 的运行环境，校验 SHA-256 后解压到 `.cache/electron/`。
2. 在项目目录运行 `electron.exe .`，打开 MapDesigner。配置完成后可离线启动。

## 功能简介

- **绘制领土**　按地块或更大的行政区划着色，支持连刷、框选、锁定领土和只填空白。可叠加半透明参考图，拖动、旋转或拉伸后对照绘制。
- **管理国家和集团**　指定首都，设置多级附庸、朝贡关系和集团领袖。悬停在国家或集团名称上，可查看外边界和首都连线。
- **复用国家**　在国家列表顶部打开「国家预设」，从当前地图批量保存国家或导出 JSON 文件。在相同底图和法理日期下可导入国家，选择是否带入领土。一起保存并导入的国家会保留彼此的附庸和朝贡关系。
- **调整地图外观**　五套底图均可切换经典地图、地形图和原版纹理，无需安装游戏。可调整政治边界和附庸显示层级，在「地图标注」中分别显示或隐藏国家名称、集团名称、首都和飞地名称。国名和集团名可自动排版，也可手动调整位置、字号和角度。
- **保存与分享**　保存快照以继续编辑，或导出整张地图为 PNG。切换地图时可保留本地恢复稿。普通快照包含 AI 对话，导出分享副本可移除对话和提示词引用。
- **AI 辅助（可选）**　配置自己的 API 后，可与 AI 讨论当前地图。五套底图均支持在「编辑地图」模式下用自然语言创建或修改国家、分配领土和设置首都。改动先预览，确认后整批应用，可一次撤销。EU5 还提供现代国家归属参照。

### 内置剧本

在「创建地图 → 历史剧本」中选择开局，编辑后另存为快照。

| 底图 | 开局年份 | 剧本内容 |
| --- | --- | --- |
| Crusader Kings III | 867、1066、1178 | 细分至伯爵级领主，保留多级附庸和朝贡关系 |
| Europa Universalis V | 1337 | 神圣罗马帝国、天朝、瑞士邦联等 13 个政治组织 |
| Europa Universalis IV | 1444 | 神圣罗马帝国、天朝、汉萨同盟和五个北美部落联盟 |
| Victoria III | 1836 | 大英帝国、德意志关税同盟等 5 个势力集团 |
| Hearts of Iron IV | 1936、1939 | 分别包含 3 个和 5 个阵营 |

**常用快捷键**　`Ctrl+F` 查找地名、国家或集团，按住 `Ctrl` 拖动连刷，按住 `Shift` 多选或框选。`Ctrl+Z` 撤销，`Ctrl+Y` 重做，`F8` 切换专注模式。
