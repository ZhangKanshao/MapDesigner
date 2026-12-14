"""Prepare optional MapDesigner textures from local game installations."""

import argparse
from base64 import b64encode
from functools import cache
import hashlib
from io import BytesIO
import json
from pathlib import Path
import re
from tempfile import TemporaryDirectory

import numpy as np
from PIL import Image, ImageFilter, ImageOps

from prepare_map_styles import ROOT, read_eu5_cache_layer


MAPS = ROOT / 'assets/maps'
OUTPUT = ROOT / 'output/maps/styles'
INSTALLS = {
    'ck3': 'Crusader Kings III',
    'eu5': 'Europa Universalis V',
    'vic3': 'Victoria 3',
    'hoi4': 'Hearts of Iron IV',
}
TEMPLATES = {key: MAPS / ('ck3/867' if key == 'ck3' else key) for key in INSTALLS}
COLOR_KEYS = ('climate', 'vegetation', 'topography')
TILE_SIZE = 256


def read_config(path):
    return re.sub(r'#[^\n]*', '', path.read_text(encoding='utf-8-sig'))


def read_biome_rules(path):
    rules = []
    for block in re.findall(r'\{([^{}]*)\}', read_config(path)):
        fields = {key: re.findall(rf'\b{key}\s*=\s*(\w+)', block) for key in (*COLOR_KEYS, 'biome')}
        rules.append((tuple(fields[key] for key in COLOR_KEYS), fields['biome'][0]))
    return sorted(rules, key=lambda rule: tuple(bool(values) for values in rule[0]), reverse=True)


def read_materials(terrain, shared):
    definitions, biomes = re.split(r'\bbiomes\s*=\s*\{', read_config(terrain / 'materials.txt'), maxsplit=1)
    diffuse = dict(re.findall(r'\bname\s*=\s*"(\w+)"[^{}]*?\bdiffuse\s*=\s*"([^"]+)"', definitions))
    palettes = dict(re.findall(r'\bname\s*=\s*(\w+)\s*materials\s*=\s*\{([^{}]+)\}', biomes))
    names = sorted(set(' '.join(palettes.values()).split()))
    textures = []
    for name in names:
        file = terrain / 'terrain_textures' / diffuse[name]
        if not file.is_file():
            file = shared / 'terrain_textures' / diffuse[name]
        with Image.open(file) as image:
            textures.append(np.asarray(image.convert('RGB').resize((TILE_SIZE, TILE_SIZE), Image.Resampling.LANCZOS)))
    indices = {name: index for index, name in enumerate(names)}
    lookup = []
    for materials in palettes.values():
        slots = [indices[name] for name in materials.split()]
        lookup.append((slots + [slots[-1]] * 17)[:16] + [slots[-1]])
    return np.asarray(textures), {name: index for index, name in enumerate(palettes)}, np.asarray(lookup, dtype=np.uint8)


def location_biomes(map_data, rules, biomes, image_size):
    @cache
    def biome_for(values):
        for conditions, biome in rules:
            if all(not allowed or value in allowed for value, allowed in zip(values, conditions)):
                return biomes[biome]
        return biomes['default_biome']

    terrain_for_location = {}
    templates = read_config(map_data / 'location_templates.txt')
    fields = re.compile(r'\b(' + '|'.join(COLOR_KEYS) + r')\s*=\s*(\w+)')
    for key, block in re.findall(r'(\w+)\s*=\s*\{([^{}]*)\}', templates):
        terrain = dict(fields.findall(block))
        terrain_for_location[key] = biome_for(tuple(terrain.get(field) for field in COLOR_KEYS))

    palette = np.zeros(1 << 24, dtype=np.uint8)
    for path in sorted((map_data / 'named_locations').glob('*.txt')):
        for key, rgb in re.findall(r'^\s*(\w+)\s*=\s*([\da-fA-F]{6})\s*$', read_config(path), re.M):
            palette[int(rgb, 16)] = terrain_for_location.get(key, biomes['default_biome'])
    with Image.open(map_data / 'locations.png') as source:
        rgb = np.asarray(source.convert('RGB').resize(image_size, Image.Resampling.NEAREST), dtype=np.uint32)
    return palette[(rgb[..., 0] << 16) | (rgb[..., 1] << 8) | rgb[..., 2]]


def build_eu5_ground(game, image_size):
    gfx = game / 'gfx'
    terrain = gfx / 'terrain2'
    rules = read_biome_rules(gfx / 'map/biome_definitions/biomes.txt')
    textures, biomes, lookup = read_materials(terrain, game.parent / 'main_menu/gfx/terrain2')
    regions = location_biomes(game / 'map_data', rules, biomes, image_size)
    mask = read_eu5_cache_layer(terrain / 'terrain_cache', 'materials')
    if mask.shape != regions.shape:
        raise ValueError('EU5 terrain material cache no longer aligns with the map.')

    # Pick the highest-priority available material and tile its color texture at map coordinates.
    slot = np.array([16] + [(value & -value).bit_length() - 1 for value in range(1, 1 << 16)], dtype=np.uint8)
    material = lookup[regions, slot[mask]]
    width, height = image_size
    x = np.arange(width) % TILE_SIZE
    y = (np.arange(height) % TILE_SIZE)[:, None]
    return Image.fromarray(textures[material, y, x])


def grade_ground(ground):
    # Keep the biome colors while softening material grain and cooling the warm cast.
    ground = Image.blend(ground, ground.filter(ImageFilter.GaussianBlur(2.1)), .74)
    neutral = ImageOps.colorize(ground.convert('L'), '#344653', '#f2f4f5')
    ground = Image.blend(ground, neutral, .34)
    return Image.blend(ground, Image.new('RGB', ground.size, '#edf2f3'), .29)


def balance_colormap(ground, template):
    # The native global color maps are usually dark tint maps. Recenter their
    # land midtones for a standalone basemap while retaining the biome hues.
    with Image.open(template / 'basemap-no-borders.png') as base:
        land = np.asarray(base.resize(ground.size, Image.Resampling.NEAREST)) != 1
    luma = np.asarray(ground.convert('L'), dtype=np.float32)
    low, middle, high = np.percentile(luma[land], (10, 50, 90))
    contrast = min(2.0, 58 / max(1, high - low))
    lightness = np.clip(164 + (luma - middle) * contrast, 105, 225)[..., None]
    color = lightness + (np.asarray(ground, dtype=np.float32) - luma[..., None]) * 1.6
    return Image.fromarray(np.clip(color, 0, 255).astype(np.uint8))


def grade_ocean(detail):
    detail = detail.filter(ImageFilter.GaussianBlur(1.5))
    # Lift the contrast in inland seas while keeping the brightest shoals soft.
    levels = []
    for value in range(256):
        soft = value / (value + 55)
        detail_level = min((value + 18) / 138, 1)
        levels.append(round(255 * (0.6 * soft + 0.4 * detail_level)))
    return ImageOps.colorize(detail.point(levels), '#436f99', '#95bed6')


def encode_image(image, image_format, **options):
    buffer = BytesIO()
    image.save(buffer, format=image_format, **options)
    return b64encode(buffer.getvalue()).decode('ascii')


def read_map_texture(path, size, mode, *, allow_stretch=False):
    with Image.open(path) as image:
        if not allow_stretch and image.width * size[1] != image.height * size[0]:
            raise ValueError(f'{path.name} 的宽高比与底图不匹配。')
        return image.convert(mode).resize(size, Image.Resampling.LANCZOS)


def eu5_layers(install):
    game = install / 'game/in_game'
    locations = game / 'map_data/locations.png'
    local_digest = hashlib.sha256(locations.read_bytes()).digest()
    template_digest = hashlib.sha256((MAPS / 'eu5/locations.png').read_bytes()).digest()
    if local_digest != template_digest:
        raise ValueError('本机 EU5 地块图与 MapDesigner 底图版本不同，无法保证纹理对齐。')

    with Image.open(locations) as image:
        image_size = image.width // 4, image.height // 4
    water = game / 'gfx/map/water/watercolor_rgb_waterspec_a.dds'
    return build_eu5_ground(game, image_size), read_map_texture(water, image_size, 'L')


def check_coastline(template, rivers):
    with Image.open(template / 'basemap-no-borders.png') as base, Image.open(rivers) as game:
        if base.size != game.size or game.mode != 'P':
            raise ValueError('本机地图尺寸或河海图格式与底图不匹配。')
        size = base.width // 4, base.height // 4
        expected = np.asarray(base.resize(size, Image.Resampling.NEAREST)) == 1
        actual = np.asarray(game.resize(size, Image.Resampling.NEAREST)) != 255
        land_overlap = np.count_nonzero(~expected & ~actual) / np.count_nonzero(~expected | ~actual)
        water_overlap = np.count_nonzero(expected & actual) / np.count_nonzero(expected | actual)
        if min(land_overlap, water_overlap) < .95:
            raise ValueError('本机地图的海陆轮廓与底图不匹配。')
        print(f'陆地和水域像素重叠率 {land_overlap:.1%} / {water_overlap:.1%}', flush=True)
        return base.size


def material_detail(terrain, colormap, map_size):
    size = colormap.size
    with Image.open(terrain / 'detail_index.tga') as index, Image.open(terrain / 'detail_intensity.tga') as intensity:
        if index.size != map_size or intensity.size != map_size or index.mode != 'RGBA' or intensity.mode != 'RGBA':
            raise ValueError('地面材质索引的尺寸或格式与底图不匹配。')
        indices = np.asarray(index.resize(size, Image.Resampling.NEAREST))
        weights = np.asarray(intensity.resize(size, Image.Resampling.NEAREST), dtype=np.float32)
    weights[indices == 255] = 0
    total_weight = weights.sum(axis=2)
    files = re.findall(r'\bdiffuse\s*=\s*"([^"]+)"', read_config(terrain / 'materials.settings'))
    tile_size = 32
    tiles = np.zeros((256, tile_size, tile_size, 3), dtype=np.uint8)
    required = np.unique(indices[weights > 0])
    if required.size and required[-1] >= len(files):
        raise ValueError('地面材质索引与本机材质表不匹配。')
    for index in required:
        with Image.open(terrain / files[int(index)]) as image:
            tiles[index] = np.asarray(image.convert('RGB').resize((tile_size, tile_size), Image.Resampling.LANCZOS))
    x = np.arange(size[0]) % tile_size
    y = (np.arange(size[1]) % tile_size)[:, None]
    colors = np.zeros(indices.shape[:2] + (3,), dtype=np.float32)
    for channel in range(indices.shape[2]):
        colors += tiles[indices[..., channel], y, x] * weights[..., channel, None]
    fallback = np.array(colormap, dtype=np.float32)
    np.divide(colors, total_weight[..., None], out=fallback, where=total_weight[..., None] > 0)
    return Image.fromarray(fallback.clip(0, 255).astype(np.uint8))


def other_layers(key, install):
    if key == 'hoi4':
        map_path = install / 'map'
        water_map = map_path / 'rivers.bmp'
        colormap = map_path / 'terrain/colormap_rgb_cityemissivemask_a.dds'
        water = map_path / 'terrain/colormap_water_0.dds'
    else:
        gfx = install / 'game/gfx/map'
        water_map = install / 'game/map_data/rivers.png'
        colormap = gfx / ('terrain/colormap.dds' if key == 'ck3' else 'textures/colormap.dds')
        water = gfx / 'water/watercolor_rgb_waterspec_a.dds'
    width, height = check_coastline(TEMPLATES[key], water_map)
    texture_width = min(width // 2, 4096)
    size = texture_width, texture_width * height // width
    # Victoria's power-of-two color map spans the same normalized coordinates as its rectangular map.
    ground = read_map_texture(colormap, size, 'RGB', allow_stretch=key == 'vic3')
    if key in ('ck3', 'vic3'):
        detail = material_detail(gfx / 'terrain', ground, (width, height))
        ground = Image.blend(ground, detail, .55 if key == 'ck3' else .36)
    return ground, read_map_texture(water, size, 'L')


def write_textures(key, ground, ocean):
    ground = grade_ground(ground)
    if key != 'eu5':
        ground = balance_colormap(ground, TEMPLATES[key])
    with Image.open(MAPS / 'styles' / f'{key}-relief.png') as image:
        alpha = bytes(round(value * .64) for value in image.info['transparency'])
        relief = encode_image(image, 'PNG', transparency=alpha)
    textures = dict(ground=encode_image(ground, 'WEBP', quality=89),
                    ocean=encode_image(grade_ocean(ocean), 'WEBP', quality=89), land=relief)
    OUTPUT.mkdir(parents=True, exist_ok=True)
    with TemporaryDirectory(dir=OUTPUT) as staging:
        target = Path(staging) / f'{key}-game-textures.js'
        target.write_text('window.GameTextureSources=' + json.dumps(textures, separators=(',', ':')) + ';', encoding='ascii')
        target.replace(OUTPUT / target.name)
    print(f'{key}: {ground.width} × {ground.height} → {OUTPUT / target.name}', flush=True)


def main(default_games=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--steam-common', type=Path, default=Path('D:/Steam/steamapps/common'))
    parser.add_argument('--game', choices=INSTALLS, action='append', help='只生成指定游戏的纹理，可重复使用。')
    parser.add_argument('--game-root', type=Path, help='为单个游戏指定安装目录。')
    args = parser.parse_args()
    keys = dict.fromkeys(args.game or default_games or INSTALLS)
    if args.game_root and len(keys) != 1:
        parser.error('--game-root 需要指定单个游戏。')

    for key in keys:
        install = args.game_root or args.steam_common / INSTALLS[key]
        try:
            ground, ocean = eu5_layers(install) if key == 'eu5' else other_layers(key, install)
            write_textures(key, ground, ocean)
        except (OSError, ValueError) as error:
            parser.error(f'{INSTALLS[key]}：{error}')


if __name__ == '__main__':
    main()
