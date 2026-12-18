"""Rebuild the fixed EU4 map and the 11 November 1444 bookmark from a local install."""
import argparse
from collections import defaultdict
from pathlib import Path
import re

import numpy as np
from PIL import Image

from prepare_eu5_ocean_styles import distance_to_coast
from prepare_game_textures import other_layers, write_textures
from prepare_grand_strategy_templates import build, unique_memberships, write_js
from prepare_map_styles import hillshade, save_overlay
from prepare_scenarios import (LOCAL, MAPS, OUT, Scenario, date, dated, files, get, names,
                               parse, read, shade_wasteland, values)

START = (1444, 11, 11)
LEVELS = ('area', 'region', 'superregion', 'continent')
CONTINENTS = dict(europe='欧洲', asia='亚洲', africa='非洲', north_america='北美洲',
                  south_america='南美洲', oceania='大洋洲')


def locale(game, folder):
    # Use only geographical labels, never events, descriptions or game scripts.
    labels = names(game / 'localisation', '*_l_english.yml')
    for part in ('prov_names', 'areas_regions', 'countries'):
        path = folder / f'{part}_l_english.yml'
        if not path.is_file():
            path = folder / f'{part}.yml'
        if not path.is_file():
            raise FileNotFoundError(f'{part}: see assets/maps/eu4/NOTICE.md')
        labels.update(LOCAL.findall(read(path)))
    labels.update(LOCAL.findall(read(Path(__file__).with_name('eu4-names.yml'))))
    return labels | CONTINENTS


def geography(game, labels):
    m = game / 'map'
    default = parse(m / 'default.map')
    seas = set(map(int, values(get(default, 'sea_starts'))))
    water = seas | set(map(int, values(get(default, 'lakes'))))
    waste = set(map(int, values(get(parse(m / 'climate.txt'), 'impassable'))))
    area = unique_memberships({k: map(int, values(v)) for k, v in parse(m / 'area.txt')})
    region = unique_memberships({k: values(get(v, 'areas', [])) for k, v in parse(m / 'region.txt')})
    sub = unique_memberships({k: [r for r in values(v) if r.endswith('_region')]
                              for k, v in parse(m / 'superregion.txt')})
    continent = unique_memberships({k: map(int, values(v)) for k, v in parse(m / 'continent.txt')
                                    if k in CONTINENTS})
    # definition.csv reserves IDs and colors for the Random New World.
    # Keep the actual province IDs (including gaps) for snapshots and lookups.
    with Image.open(m / 'provinces.bmp') as image:
        pixels = np.asarray(image, dtype=np.uint32)
    colors = (pixels[:, :, 0] << 16) | (pixels[:, :, 1] << 8) | pixels[:, :, 2]
    used = set(np.unique(colors))
    records, groups = [], [{} for _ in LEVELS]
    ocean_colors = []
    for line in read(m / 'definition.csv').splitlines():
        row = line.split(';')
        if not row[0].isdigit():
            continue
        pid, red, green, blue = map(int, row[:4])
        rgb = red << 16 | green << 8 | blue
        if rgb not in used:
            continue
        if pid in water:
            records.append((pid, rgb, 1, None))
            if pid in seas:
                ocean_colors.append(rgb)
            continue
        # Wastelands have a continent but generally no area, region or subcontinent.
        a = area.get(pid)
        r = region.get(a)
        parents = [a, r, sub.get(r), continent[pid]]
        if pid not in waste and None in parents:
            raise ValueError(f'Province {pid} lacks a parent: {parents}')
        for group, key in zip(groups, parents, strict=True):
            if key:
                group[key] = labels[key]
        records.append((pid, rgb, 2 if pid in waste else 0,
                        [str(pid), labels[f'PROV{pid}'], parents]))
    return (m / 'provinces.bmp', m / 'rivers.bmp', records, groups), np.isin(colors, ocean_colors)


def styles(game, ocean):
    target = MAPS / 'styles'
    with Image.open(game / 'map/heightmap.bmp') as image:
        elevation = np.asarray(image, dtype=np.float32)
    if elevation.shape != ocean.shape:
        raise ValueError('EU4 heightmap dimensions do not match provinces')
    # EU4's heightmap already includes subsea relief on the same pixel grid.
    land = (elevation - 94) * 256
    save_overlay(hillshade(land, 0, .75), target / 'eu4-relief.png')
    depth = np.clip((94 - elevation) / 90, 0, 1)
    dy, dx = np.gradient(depth)
    variation = np.clip(-34 * depth + 90 * dx + 75 * dy, -60, 12)
    d = distance_to_coast(ocean, limit=15)
    variation *= np.minimum(d / 16, 1)
    rgba = np.empty((*ocean.shape, 4), dtype=np.uint8)
    rgba[:, :, :3] = (129, 182, 218) + variation[:, :, None] * (.94, .86, .58)
    rgba[:, :, 3] = np.where(ocean, 240, 0)
    Image.fromarray(rgba).save(target / 'eu4-bathymetry.png', optimize=True)
    write_textures('eu4', *other_layers('eu4', game))


def opening(path):
    return list(dated(parse(path), START))


def diplomacy(sc, game, countries, imperial):
    folder = game / 'history/diplomacy'
    emperor = get(opening(folder / 'hre.txt'), 'emperor')
    celestial = get(opening(folder / 'celestial_empire.txt'), 'celestial_emperor')
    leagues = defaultdict(list)
    for kind, relation in files(folder):
        if not isinstance(relation, list) or not get(relation, 'first'):
            continue
        if not date(get(relation, 'start_date', '1.1.1')) <= START < date(get(relation, 'end_date', '9999.1.1')):
            continue
        parent, child = get(relation, 'first'), get(relation, 'second')
        if kind == 'alliance' and get(relation, 'trade_league') == '1':
            leagues[parent].append(child)
        if kind not in ('dependency', 'union', 'march', 'vassal'):
            continue
        if parent not in countries or child not in countries:
            raise ValueError(f'Missing country in {kind}: {parent}, {child}')
        if child in sc.subjects and sc.subjects[child] != parent:
            raise ValueError(f'Ambiguous overlord for {child}')
        sc.subjects[child] = parent
        if get(relation, 'subject_type') == 'tributary_state':
            sc.tributaries.add(child)
    princes = [tag for tag, pid in sc.capitals.items() if pid in imperial]
    sc.add_group('hre', '神圣罗马帝国', princes, '#d7aa27', '以首都位于帝国境内的国家为成员。', emperor)
    tributaries = [tag for tag in sorted(sc.tributaries) if sc.subjects[tag] == celestial]
    sc.add_group('celestial', '天朝', [celestial, *tributaries], '#b23838',
                 '按开局天子及其直属朝贡国展示。', celestial)
    for leader, partners in leagues.items():
        sc.add_group('trade-' + leader, '汉萨同盟' if leader == 'HSA' else sc.labels[leader] + '贸易联盟',
                     [leader, *partners], '#247f9a', '开局贸易联盟。', leader)
    federations = {
        'huron_federation_name': ('休伦联盟', '#7459a8'),
        'iroquois_federation_name': ('易洛魁联盟', '#345ab5'),
        'illini_federation_name': ('伊利诺伊联盟', '#b97a32'),
        'THREE_FIRES_FEDERATION': ('三火联盟', '#ca5528'),
        'SIO_federation_name': ('大苏族联盟', '#338361'),
    }
    for leader, history in countries.items():
        for bloc in values(history, 'federation'):
            name, color = federations[get(bloc, 'name')]
            sc.add_group('federation-' + leader, name, [leader, *values(get(bloc, 'members'))],
                         color, '开局部落联盟。', leader)


def scenario(game, labels):
    sc = Scenario('eu4', 1444)
    imperial, held = set(), defaultdict(list)
    for path in sorted((game / 'history/provinces').glob('*.txt')):
        pid = int(re.match(r'\d+', path.name)[0])
        if pid not in sc.land:
            continue
        state = opening(path)
        if get(state, 'hre') == 'yes':
            imperial.add(pid)
        owner = get(state, 'owner')
        if owner and owner != '---':
            sc.owners[pid] = owner
            held[owner].append(pid)
    tags = dict(files(game / 'common/country_tags'))
    countries = {}
    for path in sorted((game / 'history/countries').glob('*.txt')):
        tag = path.name[:3]
        if tag not in held:
            continue
        countries[tag] = history = opening(path)
        sc.labels[tag] = labels[tag]
        sc.colors[tag] = get(parse(game / 'common' / tags[tag]), 'color')
        capital = int(get(history, 'capital'))
        # WAI in 1.37 lists province 1106 (held by TTT), but owns only Te Tau Ihu.
        if capital not in held[tag]:
            if len(held[tag]) != 1:
                raise ValueError(f'{tag}: capital {capital} is outside the realm')
            capital = held[tag][0]
        sc.capitals[tag] = capital
    if set(held) != countries.keys():
        raise ValueError(f'Missing country histories: {set(held) - countries.keys()}')
    for pid, block in parse(game / 'map/positions.txt'):
        point = values(get(block, 'position', []))
        if point:
            sc.marker_positions[int(pid)] = (float(point[0]), sc.meta['height'] - float(point[1]))
    diplomacy(sc, game, countries, imperial)
    shade_wasteland(sc)
    OUT.mkdir(parents=True, exist_ok=True)
    sc.save()


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--game-root', type=Path, default=Path('D:/Steam/steamapps/common/Europa Universalis IV'))
    parser.add_argument('--chinese', type=Path, default=MAPS.parents[1] / '.cache/eu4-zh')
    parser.add_argument('--scenario-only', action='store_true')
    opts = parser.parse_args()
    labels = locale(opts.game_root, opts.chinese)
    if not opts.scenario_only:
        source, ocean = geography(opts.game_root, labels)
        template = build('eu4', source, LEVELS)
        write_js(MAPS / 'eu4/templates.js', 'window.EU4Template', template)
        styles(opts.game_root, ocean)
    scenario(opts.game_root, labels)
