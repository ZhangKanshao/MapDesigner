# MapDesigner

## 下载

- **Windows x64 免安装版**。在 [Releases](https://github.com/ZhangKanshao/MapDesigner/releases/latest) 下载 `MapDesigner-<版本>-windows-x64.exe`，双击运行。EXE 自带运行环境。
- **源码**。在 [仓库首页](https://github.com/ZhangKanshao/MapDesigner) 选择 **Code → Download ZIP**，或使用 Git 克隆。每个 Release 也提供与 EXE 对应的 **Source code (zip)**。

## 从源码启动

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

- 使用 Crusader Kings III、Europa Universalis V、Victoria III 或 Hearts of Iron IV 底图，按不同区划粒度查询地名和绘制领土。
- 从「创建地图 → 历史剧本」选择 CK3 的 867、1066、1178 年，EU5 的 1337 年，Victoria III 的 1836 年或 HOI4 的 1936、1939 年。EU5、Victoria III 和 HOI4 的开局集团和阵营可直接编辑。各剧本保留直属宗主关系，CK3 细分至伯爵级，同一领主的直辖领地合并显示，朝贡国默认独立显示，可在「当前地图设置 → 宗主-附庸」中开启「朝贡国按附庸显示」。编辑后另存为快照。
- 创建国家、指定首都、设置宗主与附庸关系和集团，调整国名、边界和地图风格。
- 按 `Ctrl+F` 查找地名，按住 `Ctrl` 拖动连刷，按住 `Shift` 多选或框选。`Ctrl+Z` 撤销，`Ctrl+Y` 重做，`F8` 切换专注模式。
- 在「更多」中锁定国家领土、启用只填空白或查看操作历史。在「调整标注」中拖动和微调国名、集团名。
- 首页可继续编辑本地恢复稿。普通快照包含 AI 对话，分享副本可去除对话和提示词引用。支持导出整张地图为 PNG。
- 连接自行配置的 AI 服务讨论地图。EU5 还支持生成地图编辑草案，预览后整批应用。

「原版纹理」从本机游戏安装生成。可用装有 Pillow 和 NumPy 的 Python 运行 `python scripts/prepare_game_textures.py --steam-common "D:/Steam/steamapps/common"`。只需处理一张地图时，可加 `--game ck3`、`--game eu5`、`--game vic3` 或 `--game hoi4`。生成后重启并在地图设置中选择该风格。
