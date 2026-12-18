# Europa Universalis IV · 1444 年 11 月 11 日

本底图采用本机 Europa Universalis IV 1.37.5.0 的固定世界地图。省份、国界、首都、外交关系和地图纹理均由本地游戏文件生成。未启用随机新大陆。

中文地名和国名部分采用 [ParaTranz 欧陆风云 IV 中文本地化项目](https://github.com/paratranz/EU4-Chinese-Localisation/tree/d0fddfe104f5f0efd1279870a09de67db3ede3e7/localisation) 的译名，并根据 1.37.5 增补、修订了名称。原译名和改编的中文名称按 [CC BY-NC-SA 4.0](https://creativecommons.org/licenses/by-nc-sa/4.0/) 许可使用。该许可仅涉及这些译名。

重建时，将上面链接中的 `prov_names_l_english.yml`、`areas_regions_l_english.yml` 和 `countries_l_english.yml` 放入 `.cache/eu4-zh`，运行 `python scripts/prepare_eu4.py --game-root "D:\Steam\steamapps\common\Europa Universalis IV"`。脚本依赖 NumPy 和 Pillow，支持用 `--chinese` 指定译名目录，或用 `--scenario-only` 只更新剧本。日常使用无需这些文件。

神圣罗马帝国按首都的帝国归属确定成员。天朝集团包括开局天子和直属朝贡国。汉萨同盟及北美部落联盟按游戏明确列出的成员生成。联合统治、封邑和大名按普通附庸显示，朝贡关系单独标记。未殖民省份保留空白，荒地按相邻陆地的边界长度多数着色。
