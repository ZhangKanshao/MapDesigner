"""Generate editable historical starting positions from local Clausewitz data (stdlib only)."""
import argparse
import base64
import gzip
import colorsys
import hashlib
import json
import math
import re
import struct
import zlib
from collections import Counter, defaultdict
from pathlib import Path

MAPS = Path(__file__).resolve().parents[1] / 'assets/maps'
OUT = MAPS / 'scenarios'
TOKEN = re.compile(r'"(?:\\.|[^"\\])*"|#[^\r\n]*|[{}=]|[^\s{}=#]+')
DATE = re.compile(r'\d+\.\d+\.\d+(?:\.\d+)?')
LOCAL = re.compile(r'^\s*([^\s:#]+):\s*\d*\s*"([^"\r\n]*)"', re.M)


def read(path):
    return path.read_text(encoding='utf-8-sig', errors='replace')


def parse(path):
    # Lists preserve repeated keys and same-day events. Plain lists use a None key.
    tokens = [t for t in TOKEN.findall(read(path)) if not t.startswith('#')]
    at = 0

    def block():
        nonlocal at
        result = []
        while at < len(tokens):
            key = tokens[at]
            at += 1
            if key == '}':
                return result
            if key == '{':
                block()
                continue
            if at < len(tokens) and tokens[at] == '?':
                at += 1
            if at == len(tokens) or tokens[at] != '=':
                result.append((None, key.strip('"')))
                continue
            at += 1
            if at == len(tokens):
                break
            value = tokens[at]
            at += 1
            if value == '{':
                value = block()
            elif value.lower() in ('rgb', 'hsv', 'hsv360') and tokens[at:at+1] == ['{']:
                at += 1
                value = [('model', value.lower())] + block()
            else:
                value = value.strip('"')
            result.append((key.strip('?"'), value))
        return result
    return block()


def files(folder):
    for path in sorted(folder.rglob('*.txt')):
        yield from parse(path)


def values(block, field=None):
    return [v for k, v in block if k == field]


def get(block, field, default=None):
    return next((v for k, v in reversed(block) if k == field), default)


def date(value):
    return tuple(int(n) for n in value.split('.'))


def dated(block, until):
    events = []
    for key, value in block:
        if key and DATE.fullmatch(key):
            if date(key) <= until:
                events.append((date(key), value))
        else:
            yield key, value
    for _, event in sorted(events, key=lambda e: e[0]):
        yield from event


def names(folder, pattern='*.yml'):
    result = {}
    for path in sorted(folder.rglob(pattern)):
        result.update(LOCAL.findall(read(path)))
    return result


def lookup(path):
    return json.loads(read(path).split('=', 1)[1].strip().rstrip(';'))


def rgb(value):
    if not isinstance(value, list):
        return
    channels = values(value)
    if len(channels) != 3:
        return
    try:
        a, b, c = map(float, channels)
    except ValueError:
        return
    model = get(value, 'model')
    if model == 'hsv360':
        a, b, c = a/360, b/100, c/100
    if model in ('hsv', 'hsv360'):
        a, b, c = [255*t for t in colorsys.hsv_to_rgb(a, b, c)]
    return tuple(max(0, min(255, round(t))) for t in (a, b, c))


def unique_color(tag, value, used):
    color = rgb(value)
    if not color:
        h = int(hashlib.sha256(tag.encode()).hexdigest()[:6], 16) / 2**24
        color = tuple(round(255*t) for t in colorsys.hsv_to_rgb(h, .53, .81))
    # Search outward, keeping countries with repeated colors close to their source.
    r, g, b = color
    for distance in range(256):
        for channel in range(3):
            for sign in (1, -1):
                trial = [r, g, b]
                trial[channel] += sign * distance
                if 0 <= trial[channel] <= 255:
                    candidate = '#%02x%02x%02x' % tuple(trial)
                    if candidate not in used:
                        used.add(candidate)
                        return candidate
    raise ValueError(tag)


def realm_root(tag, parents):
    seen = set()
    while tag in parents:
        if tag in seen:
            raise ValueError(f'Circular dependency {seen}')
        seen.add(tag)
        tag = parents[tag]
    return tag


def shade_wasteland(sc, max_area=None, by_realm=False):
    """Approximate map-mode shading where the game gives no explicit owner.

    Use only direct borders with regular land. Unowned land counts against a
    majority. Never propagate a guess across mountains, sea or adjacent deserts.
    """
    vector = json.loads(gzip.decompress(base64.b64decode(lookup(sc.folder/'vector-map.js'))))
    borders = defaultdict(Counter)
    area = Counter()
    for right, left, points in vector['arcs']:
        if sc.kinds[right] != 2 and sc.kinds[left] != 2:
            continue
        # Directed arcs keep the first province on the right in screen coordinates.
        length = twice_area = 0
        x, y = points[:2]
        for u, v in zip(points[2::2], points[3::2]):
            length += math.hypot(u-x, v-y)
            twice_area += x*v - u*y
            x, y = u, v
        area[right] += twice_area
        area[left] -= twice_area
        for waste, land in ((right, left), (left, right)):
            if sc.kinds[waste] == 2 and land in sc.land:
                borders[waste][sc.owners.get(land)] += length
    for pid, votes in borders.items():
        if pid in sc.owners or (max_area is not None and area[pid] >= 2*max_area):
            continue
        if by_realm:
            # Preserve CK3's realm-wide majority, then choose the closest local ruler.
            totals = Counter()
            for tag, size in votes.items():
                totals[realm_root(tag, sc.subjects)] += size
            realm, length = totals.most_common(1)[0]
            owner = next(tag for tag, _ in votes.most_common() if realm_root(tag, sc.subjects) == realm)
        else:
            owner, length = votes.most_common(1)[0]
        if owner and length > sum(votes.values()) / 2:
            sc.owners[pid] = owner


def preview(sc, countries):
    # Render a small political map from the editor's run-length encoded hit-test grid.
    colors = {c['id']:bytes.fromhex(c['color'][1:]) for c in countries}
    # The default map treats tribute as a diplomatic link, not a shared color.
    parents = {c['id']: c['suzerainId'] for c in countries if 'suzerainId' in c and not c.get('tributary')}
    for c in countries:
        if c['id'] in parents:
            top = realm_root(c['id'], parents)
            colors[c['id']] = bytes((v*9+255)//10 for v in colors[top])
    palette = [colors.get(sc.owners.get(i), (b'\xff\xff\xff', b'\xb9\xdf\xee', b'\xde\xde\xde')[kind])
               for i,kind in enumerate(sc.kinds)]
    w = 600
    h = round(w * sc.meta['height'] / sc.meta['width']) if sc.key.startswith('eu4-') else 300
    pixels = bytearray()
    band = -1
    for row in range(h):
        y = (2*row+1)*sc.meta['height']//(2*h)
        if y//256 != band:
            band = y//256
            lines = lookup(sc.folder / f'band-{band}.js')
        line = lines[y%256]
        index = 0
        pixels.append(0)
        for col in range(w):
            x = (2*col+1)*sc.meta['width']//(2*w)
            while x >= line[index]:
                index += 2
            pixels.extend(palette[line[index+1]])

    def chunk(tag, body):
        return struct.pack('>I',len(body)) + tag + body + struct.pack('>I',zlib.crc32(tag+body))
    header = struct.pack('>IIBBBBB',w,h,8,2,0,0,0)
    (OUT / f'{sc.key}.png').write_bytes(b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR',header) +
                                      chunk(b'IDAT',zlib.compress(pixels,9)) + chunk(b'IEND',b''))


def markers(folder, ids, preferred=None):
    # Use a supplied game locator only inside the intended province. Otherwise
    # keep a safe point on the widest horizontal run of the exact hit-test grid.
    preferred = preferred or {}
    best = {}
    for path in sorted(folder.glob('band-*.js')):
        start = int(path.stem.split('-')[1]) * 256
        for y, row in enumerate(lookup(path), start):
            left = 0
            for right, pid in zip(row[::2], row[1::2]):
                if pid in ids:
                    point = preferred.get(pid)
                    if point and left <= point[0] < right and y <= point[1] < y+1:
                        best[pid] = math.inf, *point
                    elif pid not in best or right-left > best[pid][0]:
                        best[pid] = right-left, (left+right)//2+.5, y+.5
                left = right
    return {pid: dict(locationId=pid, x=x, y=y) for pid, (_, x, y) in best.items()}


class Scenario:
    def __init__(self, game, year):
        self.key = f'{game}-{year}'
        root = MAPS / game
        if game == 'ck3':
            self.project = lookup(root / 'templates.js')[str(year)]
            root /= str(year)
        elif game in ('eu5', 'eu4'):
            self.project = lookup(root / 'project-meta.js')
        else:
            self.project = lookup(MAPS / 'hoi4/templates.js')[game]['project']
        self.folder = root / 'lookup'
        self.meta = lookup(self.folder / 'meta.js')
        self.kinds = kinds = lookup(self.folder / 'paint-meta.js')['kinds']
        self.terrain = {i: v for i, v in enumerate(self.meta['locations']) if v and kinds[i] != 1}
        self.land = {i: v for i, v in self.terrain.items() if kinds[i] == 0}
        self.owners, self.labels, self.colors, self.subjects, self.capitals = {}, {}, {}, {}, {}
        self.marker_positions = {}
        self.tributaries = set()
        self.groups = []

    def add_group(self, key, name, members, color, description, leader=None):
        if any(g['id'] == key or g['name'] == name for g in self.groups):
            raise ValueError(f'{self.key}: duplicate group {key} / {name}')
        if isinstance(color, str):
            color = [(None, n) for n in bytes.fromhex(color.lstrip('#'))]
        shade = unique_color(key, color, {g['color'] for g in self.groups})
        group = dict(id=key, name=name, description=description,
                     color=shade, memberIds=list(dict.fromkeys(members)))
        if leader:
            group['leaderId'] = leader
        self.groups.append(group)

    def save(self):
        if any(pid not in self.terrain or self.kinds[pid] == 1 for pid in self.owners):
            raise ValueError(f'{self.key} contains an invalid or water plot')
        held = Counter(self.owners.values())
        # Keep direct edges even through a landless overlord (e.g. EU5's Hansa).
        parents = {}
        for tag in list(held):
            realm_root(tag, self.subjects)  # reject cycles before following the chain
            while tag in self.subjects and tag not in parents:
                parent = self.subjects[tag]
                if parent not in held and parent not in self.colors:
                    raise ValueError(f'{self.key}: unknown overlord {parent} of {tag}')
                held.setdefault(parent, 0)
                parents[tag] = parent
                tag = parent
        capital_ids = {pid for tag, pid in self.capitals.items() if self.owners.get(pid) == tag}
        points = markers(self.folder, capital_ids, self.marker_positions)
        if self.key.startswith(('vic3-', 'ck3-', 'eu4-')) and len(points) != len(held):
            raise ValueError(f'{self.key}: every starting ruler needs a distinct capital on their own land')
        countries = []
        used_names = set()
        used = {'#b9dfee', '#dedede', '#969696', '#555555', '#000000', '#ffffff'}
        unknown = []
        for tag, count in held.most_common():
            label = self.labels.get(tag, '')
            for _ in range(6):
                label = re.sub(r'\$([^$]+)\$', lambda m: self.labels.get(m[1], ''), label)
            if not label or '[' in label or '$' in label:
                unknown.append(tag)
                label = tag
            label = label.strip()
            if label.casefold() in used_names and self.key.startswith('ck3-'):
                # Localized titles can coincide across tiers or across the map.
                # Use the tier, then a geographic qualifier instead of a script ID.
                seat = self.land[self.capitals[tag]]
                tier = dict(c='伯爵领', d='公爵领', k='王国', e='帝国', h='霸权')[tag[0]]
                regions = [items[i][1] for items, i in zip(self.meta['groups'].values(), seat[2]) if i]
                qualifiers = [tier, *reversed(regions), seat[1]]
                for text in qualifiers:
                    qualified = f'{label}（{text}）'
                    if text != label and qualified.casefold() not in used_names:
                        label = qualified
                        break
            if label.casefold() in used_names:
                label += '（' + tag + '）'
            used_names.add(label.casefold())
            if not re.fullmatch(r'[\w-]+', tag, re.ASCII):
                raise ValueError(tag)
            entry = dict(id=tag, name=label, description='', color=unique_color(tag, self.colors.get(tag), used))
            if tag in parents:
                entry['suzerainId'] = parents[tag]
                if tag in self.tributaries:
                    entry['tributary'] = True
            pid = self.capitals.get(tag)
            if pid in points and self.owners[pid] == tag:
                entry['capital'] = points[pid]
            countries.append(entry)
        preview(self, countries)
        data = dict(map=self.project, countries=countries, owners=self.owners)
        # Some organizations include unrepresented, landless tags. Keep only
        # actual editor countries, without creating any new rulers or land.
        groups = []
        for group in self.groups:
            members = [tag for tag in group['memberIds'] if tag in held]
            if members:
                entry = dict(group, memberIds=members)
                if entry.get('leaderId') not in members:
                    entry.pop('leaderId', None)
                groups.append(entry)
        if groups:
            data['groups'] = groups
            print(self.key, [(g['name'], len(g['memberIds'])) for g in groups])
        text = json.dumps(data, ensure_ascii=False, separators=(',', ':'))
        (OUT / f'{self.key}.js').write_text(f'window.MapScenarios.register("{self.key}",{text});\n', encoding='utf8')
        print(self.key, 'countries', len(held), 'subjects', len(parents), 'capitals', len(points),
              'land', len(self.land.keys() & self.owners.keys()), '/', len(self.land),
              'wasteland', sum(self.kinds[i] == 2 for i in self.owners), 'unknown', len(unknown), unknown[:15])
        print('  largest', [(self.labels.get(t,t), n) for t,n in held.most_common(12)])
        print('  unowned', [v[0] for i,v in self.land.items() if i not in self.owners][:12])


def eu5_groups(sc, start, locale, countries):
    manager = get(parse(start/'15_international_organizations.txt'), 'international_organization_manager')
    labels = names(locale, 'international_organizations*.yml')
    # Only political organizations, not churches or religious schools.
    palette = {
        'hre':'#ad8935', 'middle_kingdom':'#bd3939', 'high_kingship':'#289653',
        'lordship_of_ireland':'#744c99', 'japanese_shogunate':'#a43172',
        'guelphs_io':'#2874b8', 'ghibellines_io':'#c74433', 'ilkhanate':'#447e63',
        'tatar_yoke':'#be7927', 'swiss_confederation':'#c22647',
        'haudenosaunee_tribal_confederation':'#7440a5',
        'jianzhou_jurchen_confederation':'#32726e', 'haixi_jurchen_confederation':'#43548f',
    }
    tribes = {'haudenosaunee_tribe':'haudenosaunee_tribal_confederation',
              'jianzhou_tribe':'jianzhou_jurchen_confederation',
              'haixi_tribe':'haixi_jurchen_confederation'}
    country_data = dict(countries)
    for org in values(manager, 'add_international_organization'):
        key = get(org, 'type')
        members = values(get(org, 'members', []))
        if key in ('tribal_confederation', 'jurchen_confederation'):
            # These types occur more than once. Identify them by their setup
            # templates, not by the order of organizations in the source file.
            key = next((tribes[t] for tag in members
                        for t in values(country_data.get(tag, []), 'include') if t in tribes), None)
        if key in palette:
            leader = get(org, 'leader')
            for role in ('tatar_overlord', 'lord_of_ireland'):
                leaders = values(get(org, role, []))
                if not leader and len(leaders) == 1:
                    leader = leaders[0]
            sc.add_group(key, labels[key], members, get(org, 'map_color', palette[key]),
                         '1337 年开局的政治组织，仅列出本剧本中存在的成员国。', leader)


def eu5(game):
    sc = Scenario('eu5', 1337)
    # EU5 marks some ocean zones as impassable too. Water wins in previews and
    # must never supply neighbors or receive wasteland ownership.
    config = dict(parse(game/'in_game/map_data/default.map'))
    water = set(values(config['sea_zones']) + values(config['lakes']))
    for pid, location in sc.terrain.items():
        if location[0] in water:
            sc.kinds[pid] = 1
    start = game / 'main_menu/setup/start'
    countries = get(get(parse(start/'10_countries.txt'), 'countries'), 'countries')
    named = {k:v for _, block in files(game/'main_menu/common/named_colors') if isinstance(block,list) for k,v in block}
    for tag, block in files(game/'in_game/setup/countries'):
        if isinstance(block,list):
            color = get(block,'color')
            sc.colors[tag] = named.get(color) if isinstance(color,str) else color
    sc.labels = names(game/'main_menu/localization/simp_chinese','*country*.yml')
    for group in [sc.land.values(), *sc.meta['groups'].values()]:
        sc.labels.update({v[0]:v[1] for v in group if v})
    by_name = {v[0]:i for i,v in sc.land.items()}
    for tag, block in countries:
        if not isinstance(block,list):
            continue
        for key, group in block:
            if (key or '').startswith('own_') and isinstance(group,list):
                for name in values(group):
                    if name in by_name:
                        sc.owners[by_name[name]] = tag
        sc.capitals[tag] = by_name.get(get(block,'capital'))
        if (name := get(block,'country_name')) in sc.labels:
            sc.labels[tag] = sc.labels[name]
    diplomacy = get(parse(start/'12_diplomacy.txt'),'diplomacy_manager')
    for dep in values(diplomacy, 'dependency'):
        subject = get(dep,'second')
        sc.subjects[subject] = get(dep,'first')
        if get(dep,'subject_type') == 'tributary':
            sc.tributaries.add(subject)
        else:
            sc.tributaries.discard(subject)
    eu5_groups(sc, start, game/'main_menu/localization/simp_chinese', countries)
    shade_wasteland(sc)
    sc.save()


def vic3_start_names(sc, common, definitions, pacts, by_name, capital_states, histories):
    """Evaluate supported naming triggers against 1836 data.
    Unknown tests stay unknown (even under NOT), so later event names cannot win by default.
    """
    active = set(sc.owners.values())
    setups = dict(parse(common/'scripted_effects/00_political_setup.txt'))
    flags = dict(parse(common/'scripted_triggers/00_coa_triggers.txt'))
    culture_religion = {k:get(b,'religion') for k,b in files(common/'cultures') if isinstance(b,list)}
    law_group = {k:get(b,'group',k) for k,b in files(common/'laws') if isinstance(b,list)}
    laws, variables = defaultdict(dict), defaultdict(set)
    cultures = {k:values(get(b,'cultures',[])) for k,b in definitions.items()}
    for _, countries in histories:
        if not isinstance(countries,list):
            continue
        for field, history in countries:
            tag = (field or '').removeprefix('c:')
            if tag not in active or not isinstance(history,list):
                continue
            for key, value in history:
                if key == 'set_variable':
                    variables[tag].add(get(value,'name') if isinstance(value,list) else value)
                entries = setups[key] if key in setups and value == 'yes' else [(key,value)]
                for action, law in entries:
                    # Of the two traditional branches only the non-decentralized
                    # governance branch applies to the retained countries.
                    if action == 'else' and key == 'effect_starting_politics_traditional':
                        if 'law_type:law_monarchy' not in values(law,'activate_law'):
                            continue
                        law = 'law_type:law_monarchy'
                    elif action != 'activate_law':
                        continue
                    law = law.removeprefix('law_type:')
                    laws[tag][law_group.get(law,law)] = law

    ruler_templates = {key for key,block in files(common/'character_templates')
                       if isinstance(block,list) and get(block,'ruler') == 'yes'}
    rulers = defaultdict(set)
    for _, countries in files(common/'history/characters'):
        if not isinstance(countries, list):
            continue
        for field, history in countries:
            if not (field or '').startswith('c:') or not isinstance(history,list):
                continue
            for character in values(history,'create_character'):
                if isinstance(character,list) and get(character,'template') in ruler_templates:
                    rulers[field[2:]].add(get(character,'template'))

    # A region is fully owned only when every constituent province is held.
    region_owners = defaultdict(set)
    for pid, loc in sc.terrain.items():
        state = loc[2][sc.meta['parentOrder'].index('state')]
        if state:
            region_owners[sc.meta['groups']['state'][state][0]].add(sc.owners.get(pid))

    def ancestors(tag):
        seen = set()
        while tag in sc.subjects and tag not in seen:
            seen.add(tag)
            tag = sc.subjects[tag]
            yield tag

    def evaluate(block, tag, actor, op='AND'):
        results = []
        i = 0
        while i < len(block):
            key, value = block[i]
            i += 1
            if (key,value) == (None,'game_date') and block[i:i+1] == [(None,'<')] and i+1 < len(block):
                results.append((1836,1,1) < date(block[i+1][1]))
                i += 2
            else:
                results.append(test(key, value, tag, actor))
        if op in ('OR','NOR'):
            result = True if True in results else None if None in results else False
        else:
            result = False if False in results else None if None in results else True
        return not result if result is not None and op in ('NOT','NOR') else result

    def test(key, value, tag, actor):
        if not key:
            return None
        if key in ('OR','AND','NOT','NOR'):
            return evaluate(value, tag, actor, key)
        if key == 'scope:actor':
            return actor == tag if value == 'this' else evaluate(value, actor, actor)
        if key == 'exists':
            if value == 'scope:actor':
                return True
            return value[2:] in active if value.startswith('c:') else None
        if key.startswith('c:'):
            if value == 'this':
                return tag == key[2:]
            return key[2:] in active and evaluate(value, key[2:], actor)
        if key == 'any_overlord_or_above':
            return any(evaluate(value, ruler, actor) is True for ruler in ancestors(tag))
        if key == 'has_diplomatic_pact' and get(value,'who') == 'scope:actor' and get(value,'is_initiator') == 'yes':
            return sc.subjects.get(actor) == tag and pacts.get(actor) == get(value,'type')
        if key == 'is_subject_type':
            return pacts.get(tag) == value.removeprefix('subject_type_')
        if key == 'is_subject':
            return (tag in sc.subjects) == (value == 'yes')
        if key in ('is_subject_of','is_direct_subject_of'):
            ruler = actor if value == 'scope:actor' else value.removeprefix('c:')
            return sc.subjects.get(tag) == ruler if key == 'is_direct_subject_of' else ruler in ancestors(tag)
        if key == 'has_government_type' and value == 'gov_chartered_company':
            return pacts.get(tag) == 'chartered_company'
        if key == 'is_country_type':
            return get(definitions[tag],'country_type') == value
        if key == 'any_scope_character' and get(value,'is_ruler_of_own_country') == 'yes' and len(value) == 2:
            return get(value,'has_template') in rulers[tag]
        if key == 'has_variable':
            return value in variables[tag]
        if key == 'country_has_primary_culture':
            return value.removeprefix('cu:') in cultures[tag]
        if key == 'country_has_state_religion':
            religion = get(definitions[tag],'religion') or next((culture_religion.get(c) for c in cultures[tag]),None)
            return religion == value.removeprefix('rel:')
        if key == 'owns_entire_state_region':
            return region_owners.get(value) == {tag} if value in region_owners else None
        if key == 'capital' and len(value) == 1 and get(value,'state_region'):
            return capital_states.get(tag) == get(value,'state_region').removeprefix('s:')
        if key.startswith('p:') and key.endswith('.state.owner'):
            owner = sc.owners.get(by_name.get(key[2:].split('.')[0]))
            return evaluate(value,owner,actor) if owner else None
        if key in ('has_law','has_law_or_variant'):
            return value.removeprefix('law_type:') in laws[tag].values()
        if key == 'country_has_monarchy_law':
            return ('law_monarchy' in laws[tag].values()) == (value == 'yes')
        if key == 'coa_def_british_ensign_trigger':
            return bool({'GBR','ENG'}.intersection(ancestors(actor))) == (value == 'yes')
        if key in flags and value in ('yes','no'):
            match = evaluate(flags[key],tag,actor)
            return match == (value == 'yes') if match is not None else None
        return None

    changes = {}
    for tag, block in files(common/'dynamic_country_names'):
        if tag not in active:
            continue
        for rule in values(block,'dynamic_country_name'):
            name = get(rule,'name')
            priority = int(get(rule,'priority','0'))
            if name not in sc.labels or get(rule,'is_revolutionary') == 'yes':
                continue
            if tag in changes and priority <= changes[tag][0]:
                continue
            if evaluate(get(rule,'trigger',[]), tag, tag) is True:
                changes[tag] = priority, sc.labels[name]
    for tag, (_, name) in changes.items():
        sc.labels[tag] = name


def vic3_capitals(sc, game, definitions, histories, by_name):
    """Resolve the capital state, then its seat within the country's share."""
    regions = dict(files(game/'map_data/state_regions'))
    held = defaultdict(lambda: defaultdict(set))
    state_index = sc.meta['parentOrder'].index('state')
    for pid, tag in sc.owners.items():
        if pid in sc.land:
            state_id = sc.land[pid][2][state_index]
            held[tag][sc.meta['groups']['state'][state_id][0]].add(pid)

    capitals = {tag:get(definitions[tag], 'capital') for tag in held}
    for key, countries in histories:
        if key != 'COUNTRIES':
            continue
        for country, history in countries:
            tag = (country or '').removeprefix('c:')
            if tag in held and isinstance(history, list):
                # Direct startup changes (HUN, TRS), not set_market_capital.
                override = get(history, 'set_capital')
                if override in held[tag]:
                    capitals[tag] = override

    # MapDesigner IDs are RGB-sorted. Within a state the game's province
    # numbers instead follow first appearance scanning up from bottom left.
    rank = {}
    for path in sorted(sc.folder.glob('band-*.js'), key=lambda p: int(p.stem[5:]), reverse=True):
        for row in reversed(lookup(path)):
            for pid in row[1::2]:
                rank.setdefault(pid, len(rank))

    # Inferred from split states in saves. A locator is a position, not an
    # ownership source: several locators actually lie in a foreign province.
    hubs = ('city', 'port', 'farm', 'mine', 'wood')
    locators = {}
    for hub in hubs:
        path = game/f'gfx/map/map_object_data/generated_map_object_locators_{hub}.txt'
        if path.is_file():
            for key, coords in re.findall(r'\bid\s*=\s*(\d+)\s+position\s*=\s*\{([^{}]+)\}', read(path)):
                x, _, z = map(float, coords.split())
                locators[hub, key] = (x, sc.meta['height']-z)

    for tag, states in held.items():
        if capitals[tag] not in states:
            # All seven mismatches in the 1836 data own exactly one state.
            if len(states) != 1:
                raise ValueError(f'{tag}: ambiguous capital state {capitals[tag]} among {list(states)}')
            capitals[tag] = next(iter(states))
        region = regions[capitals[tag]]
        plots = states[capitals[tag]]
        for hub in hubs:
            code = get(region, hub)
            pid = by_name.get('x' + code[1:].upper()) if code else None
            if pid in plots:
                sc.capitals[tag] = pid
                point = locators.get((hub, get(region, 'id')))
                if point:
                    sc.marker_positions[pid] = point
                break
        else:
            sc.capitals[tag] = min(plots, key=rank.__getitem__)
    return capitals


def with_subjects(members, subjects):
    children = defaultdict(list)
    for subject, ruler in subjects.items():
        children[ruler].append(subject)
    seen = set()
    pending = list(members)
    for tag in pending:
        if tag not in seen:
            seen.add(tag)
            yield tag
            pending.extend(children[tag])


def vic3_groups(sc, game):
    labels = names(game/'localization/simp_chinese', '*power_bloc*.yml')
    for section, entries in files(game/'common/history/power_blocs'):
        if section != 'POWER_BLOCS':
            continue
        for leader, block in entries:
            for bloc in values(block, 'create_power_bloc'):
                key = get(bloc, 'name')
                members = [tag.removeprefix('c:') for tag in [leader, *values(bloc, 'member')]]
                sc.add_group(key, labels[key], with_subjects(members, sc.subjects),
                             get(bloc, 'map_color'), '1836 年开局的势力集团，包括领袖、成员国及其属国。', members[0])


def vic3(game):
    sc = Scenario('vic3', 1836)
    by_name = {v[0]:i for i,v in sc.terrain.items()}
    decentralized = set()
    common = game/'common'
    sc.labels = names(game/'localization/simp_chinese','*countries*.yml')
    histories = list(files(common/'history/countries'))
    definitions = {k:b for k,b in files(common/'country_definitions') if isinstance(b,list)}
    for tag, block in definitions.items():
        if get(block,'country_type') == 'decentralized':
            decentralized.add(tag)
        sc.colors[tag] = get(block,'color')
    for _,state in get(parse(common/'history/states/00_states.txt'),'STATES'):
        for record in values(state,'create_state'):
            tag = get(record,'country').removeprefix('c:')
            for code in values(get(record,'owned_provinces',[])):
                code = 'x' + code[1:].upper()
                if code in by_name:
                    sc.owners[by_name[code]] = tag
    # Apply the exclusion after resolving repeated province assignments, so a
    # removed country does not hand land back to a previous claimant.
    sc.owners = {pid:tag for pid,tag in sc.owners.items() if tag not in decentralized}
    subject_types = {'chartered_company','colony','crown_land','dominion','personal_union','protectorate','puppet','tributary','vassal'}
    pacts = {}
    for ruler, block in get(parse(common/'history/diplomacy/00_subject_relationships.txt'),'DIPLOMACY'):
        for pact in values(block,'create_diplomatic_pact'):
            if get(pact,'type') in subject_types:
                subject = get(pact,'country').removeprefix('c:')
                sc.subjects[subject] = ruler.removeprefix('c:')
                pacts[subject] = get(pact,'type')
    sc.tributaries = {tag for tag, kind in pacts.items() if kind == 'tributary'}
    capital_states = vic3_capitals(sc, game, definitions, histories, by_name)
    vic3_start_names(sc, common, definitions, pacts, by_name, capital_states, histories)
    vic3_groups(sc, game)
    sc.save()


def conditions(block):
    # Prefer content-enabled history branches. Never apply both branches.
    tests = []
    for key, value in block:
        key = (key or '').lower()
        if key == 'has_dlc':
            tests.append(True)
        elif key == 'not':
            tests.append(not conditions(value))
        elif key == 'or':
            tests.append(any(conditions([(k,v)]) for k,v in value))
        elif key == 'and':
            tests.append(conditions(value))
        else:
            tests.append(False)
    return all(tests)


def effects(block, until):
    matched = False
    for key, value in dated(block, until):
        name = (key or '').lower()
        if name in ('if','else_if'):
            if name == 'else_if' and matched:
                continue
            matched = conditions(get(value,'limit',[]))
            if matched:
                yield from effects([(k,v) for k,v in value if k not in ('limit','else')], until)
            elif nested_else := get(value, 'else') or get(value, 'ELSE'):
                yield from effects(nested_else, until)
                matched = True
        elif name == 'else':
            if not matched:
                yield from effects(value,until)
        else:
            yield key, value


def hoi4_groups(sc, game, histories, year):
    templates = dict(files(game/'common/factions/templates'))
    locale = game/'localisation/simp_chinese'
    labels = names(locale, 'factions_l_*.yml')
    labels.update(names(locale, 'SEA_focus_l_*.yml'))
    colors = {'Allies':'#2863ad', 'Axis':'#41424e', 'Comintern':'#b72530',
              'chinese_united_front':'#c08c20', 'JAP_new_order_in_east_asia_faction':'#c34c72'}
    factions = {}
    members = defaultdict(list)
    for tag, history in histories.items():
        for field, value in history:
            if field == 'create_faction_from_template':
                factions[tag] = value
            elif field == 'add_to_faction':
                members[tag].append(value)
            elif field in histories and isinstance(value, list):
                # FRA joins via ENG = {...}, Chinese warlords via CHI = {... PREV}.
                for country in values(value, 'add_to_faction'):
                    members[field].append(tag if country == 'PREV' else country)

    # The later bookmark creates Japan's faction indirectly via a completed focus.
    focus_id = 'JAP_new_order_in_east_asia'
    if focus_id in values(histories['JAP'], 'complete_national_focus') and 'JAP' not in factions:
        tree = get(parse(game/'common/national_focus/japan.txt'), 'focus_tree')
        focus = next(f for f in values(tree, 'focus') if get(f, 'id') == focus_id)
        for branch in values(get(focus, 'completion_reward'), 'IF'):
            if template := get(branch, 'create_faction_from_template'):
                factions['JAP'] = template
                break
    for leader, key in factions.items():
        template = templates[key]
        if get(get(template, 'visible', []), 'always') == 'no':
            continue
        name = get(template, 'name')
        roster = with_subjects([leader, *members[leader]], sc.subjects)
        sc.add_group(key, labels[name], roster, colors.get(name),
                     f'{year} 年开局阵营，按建盟和入盟记录整理，属国随宗主国列入。', leader)


def hoi4(game, year):
    sc = Scenario('hoi4',year)
    bookmark = 'the_gathering_storm' if year==1936 else 'blitzkrieg'
    until = date(re.search(r'\bdate\s*=\s*([\d.]+)',read(game/f'common/bookmarks/{bookmark}.txt'))[1])
    locale = names(game/'localisation/simp_chinese','*countries*.yml')
    sc.labels = locale.copy()
    for tag, block in parse(game/'common/countries/colors.txt'):
        if isinstance(block, list):
            sc.colors[tag] = get(block, 'color')
    cities = {}
    for path in sorted((game/'history/states').glob('*.txt')):
        state = get(parse(path),'state')
        if not state:
            continue
        history = list(effects(get(state,'history',[]),until))
        owner = None
        for field, value in history:
            if field in ('owner','transfer_state_to'):
                owner = value
            elif isinstance(value,list) and get(value,'transfer_state') == 'PREV':
                owner = field
        if owner:
            for pid in values(get(state,'provinces')):
                if int(pid) in sc.terrain:
                    sc.owners[int(pid)] = owner
        points = [values(v) for v in values(history, 'victory_points')]
        if points:
            cities[get(state,'id')] = int(max(points,key=lambda v:float(v[1]))[0])
    # MapDesigner province overrides after applying the bookmark's state ownership.
    sc.owners.update({
        5042: {1936: 'KHM', 1939: 'SIK'}[year],
        12730: 'TIB',
        1996: 'TIB',
        10810: 'TIB',  # 林芝
    })
    parties, autonomy, cosmetics, histories = {}, {}, {}, {}
    for path in sorted((game/'history/countries').glob('*.txt')):
        tag = path.stem[:3]
        block = list(effects(parse(path),until))
        histories[tag] = block
        capital = None
        for key, value in block:
            if key == 'capital':
                capital = value
            elif key == 'set_capital':
                capital = get(value, 'state') if isinstance(value,list) else value
        sc.capitals[tag] = cities.get(capital)
        party = get(get(block,'set_politics',[]),'ruling_party')
        parties[tag] = party
        if cosmetic := get(block,'set_cosmetic_tag'):
            cosmetics[tag] = cosmetic
        if party and tag+'_'+party in sc.labels:
            sc.labels[tag] = sc.labels[tag+'_'+party]
        for key, value in block:
            if key == 'set_autonomy':
                sc.subjects[get(value,'target')] = tag
                autonomy[get(value,'target')] = get(value,'autonomous_state')
            elif key == 'puppet' and isinstance(value,str):
                sc.subjects[value] = tag
                autonomy[value] = 'autonomy_puppet'
    hoi4_groups(sc, game, histories, year)
    # Country history can override a tag's name based on the start date.
    # Prefer the cosmetic tag, then the overlord-specific localization.
    for tag in set(sc.owners.values()):
        party, level = parties.get(tag), autonomy.get(tag)
        prefixes = []
        if tag in cosmetics:
            prefixes.append(cosmetics[tag])
        if tag in sc.subjects:
            prefixes.append(f'{tag}_{sc.subjects[tag]}')
        for prefix in prefixes:
            keys = [f'{prefix}_{party}_{level}', f'{prefix}_{level}', f'{prefix}_{party}', prefix]
            # Some flags have just one translated name and no scripted ruling party.
            if not party:
                variants = [f'{prefix}_{p}' for p in ('democratic','neutrality','communism','fascism')
                            if f'{prefix}_{p}' in locale]
                if len(variants) == 1:
                    keys.extend(variants)
            label = next((locale[k] for k in keys if k in locale and '[' not in locale[k]
                          and '$OVERLORD' not in locale[k]), None)
            if label:
                # Resolve aliases such as $URG$ against the original dictionary.
                sc.labels[tag] = re.sub(r'\$([^$]+)\$', lambda m: locale.get(m[1],m[0]), label)
                break
    sc.save()


def ck3_tributaries(sc, effects, until, holders, primary, domains, historical):
    """Apply title history first, then the game's dated start effects in script order."""
    def establish(subject, ruler):
        if subject in domains and ruler in domains and subject != ruler:
            # The start effect explicitly releases the old feudal contract. A
            # tributary may have the same title rank as its suzerain.
            sc.subjects[subject] = ruler
            sc.tributaries.add(subject)

    for title, suzerain in historical.items():
        subject = primary.get(holders.get(title))
        # A county's pre-existing tribute does not bind a later king who acquires it.
        if subject and subject[0] == title[0]:
            establish(subject, primary.get(holders.get(suzerain)))

    def applies(limit):
        # The presets use the full MPO and TGP setup tables, including the steppe.
        if limit in ([('has_mpo_dlc_trigger', 'yes')], [('has_tgp_dlc_trigger', 'yes')]):
            return True
        # parse() tokenizes "current_date >= X" as a bare name followed by (">", X).
        if not limit or len(limit) % 2:
            raise ValueError(f'Unexpected CK3 tributary condition: {limit}')
        for name, (op, cutoff) in zip(limit[::2], limit[1::2]):
            if name != (None, 'current_date') or op not in ('>', '<'):
                raise ValueError(f'Unexpected CK3 tributary condition: {limit}')
            if (op == '>' and until < date(cutoff)) or (op == '<' and until > date(cutoff)):
                return False
        return True

    def apply(block, actor=None, ruler=None):
        matched = False
        for key, value in block:
            if key in ('if', 'else_if'):
                if key == 'else_if' and matched:
                    continue
                matched = applies(get(value, 'limit'))
                if matched:
                    apply(value, actor, ruler)
            elif key == 'save_scope_as' and value == 'suzerain':
                ruler = actor
            elif key == 'break_subject_contract_and_establish_tributary_effect':
                if get(value, 'SUZERAIN') != 'scope:suzerain' or get(value, 'TRIBUTARY') != 'this':
                    raise ValueError(f'Unexpected CK3 tributary scopes: {value}')
                establish(actor, ruler)
            elif key in effects and value == 'yes':
                apply(effects[key], actor, ruler)
            elif key and key.startswith(('character:', 'title:')):
                kind, target = key.split(':', 1)
                holder = target if kind == 'character' else holders.get(target.removesuffix('.holder'))
                if holder in primary:
                    apply(value, primary[holder], ruler)

    apply(effects['setup_tributaries_effect'])


def ck3(game):
    graphics = parse(game/'common/defines/graphic/00_graphics.txt')
    max_area = next(int(limit) for _, block in graphics if isinstance(block,list)
                    if (limit := get(block, 'LARGE_IMPASSABLE_PROVINCE_PIXELS')))
    titles = {}
    def walk(block):
        for tag, fields in block:
            if isinstance(fields,list) and re.fullmatch(r'[bcdkeh]_[\w-]+',tag or ''):
                titles[tag] = fields
                walk(fields)
    walk(files(game/'common/landed_titles'))
    never_primary = {tag for tag,fields in titles.items()
                     if ('add','@never_primary_score') in get(fields,'ai_primary_priority',[])}
    histories = defaultdict(list)
    for tag, fields in files(game/'history/titles'):
        if tag in titles and isinstance(fields,list):
            # Some title files abbreviate January dates to just the year or year.month.
            for key, value in fields:
                if key and isinstance(value, list) and re.fullmatch(r'\d+(?:\.\d+)?', key):
                    key += '.1' * (2 - key.count('.'))
                histories[tag].append((key, value))
    # Only a few characters have explicit primary title overrides.
    characters = {}
    for path in sorted((game/'history/characters').rglob('*.txt')):
        if 'set_primary_title_to' not in read(path):
            continue
        for holder, fields in parse(path):
            if isinstance(fields,list):
                characters[holder] = fields
    locale = names(game/'localization/simp_chinese')
    tribute_effects = dict(parse(game/'common/scripted_effects/00_tributary_setup_effects.txt'))
    for year in (867,1066,1178):
        sc = Scenario('ck3',year)
        until = date(sc.project['scenario'])
        sc.labels = locale.copy()
        lieges, holders, capitals, tributes = {}, {}, {}, {}
        rank = lambda title: 'bcdkeh'.index(title[0])
        by_holder = defaultdict(list)
        for tag, fields in titles.items():
            if tag.startswith('b_'):
                continue
            history = list(dated(histories[tag],until))
            holder = get(history,'holder')
            liege = get(history,'liege')
            for field, value in history:
                if field == 'liege':
                    tributes.pop(tag, None)
                elif field == 'tributary_of':
                    suzerain = get(value, 'suzerain')
                    if suzerain and suzerain != '0':
                        tributes[tag] = suzerain
                    else:
                        tributes.pop(tag, None)
            if holder and holder != '0':
                holders[tag] = holder
                by_holder[holder].append(tag)
            if liege and liege != '0':
                lieges[tag] = liege
            capitals[tag] = get(fields, 'capital')
            sc.colors[tag] = get(fields,'color')
            for effect in values(history,'effect'):
                if not isinstance(effect,list):
                    continue
                if name := get(effect,'set_title_name'):
                    if isinstance(name,str) and name in locale:
                        sc.labels[tag] = locale[name]
                if color := get(effect,'set_title_color'):
                    sc.colors[tag] = color
                if capital := get(effect,'set_capital_county'):
                    if isinstance(capital,str):
                        capitals[tag] = capital.removeprefix('title:')
        # Equal-tier crowns held in personal union represent one realm. Prefer the
        # scripted title, then the title with the most active direct vassal titles.
        strength = Counter(parent for child,parent in lieges.items() if child in holders)
        primary = {}
        for holder, entries in by_holder.items():
            preferred = ''
            if len(entries) > 1 and holder in characters:
                for field, value in dated(characters[holder], until):
                    if field == 'effect' and isinstance(value,list):
                        value = get(value,'set_primary_title_to')
                    elif field != 'set_primary_title_to':
                        continue
                    if isinstance(value,str):
                        preferred = value.removeprefix('title:')
            # A low AI naming priority cannot demote an ecclesiastical duchy
            # below a county or remove its historical link to the emperor.
            primary[holder] = max(entries, key=lambda t: (
                rank(t), t == preferred, t not in never_primary, strength[t],
                lieges.get(t) in holders, holders.get(capitals[t]) == holder))

        # One playable realm per landed count or higher. The baronies of a
        # county stay with its count, even if a separate baron holds one of them.
        county_seats = {}
        domains = defaultdict(list)
        for county, fields in titles.items():
            if not county.startswith('c_'):
                continue
            ruler = primary.get(holders.get(county))
            for key, value in fields:
                if (key or '').startswith('b_') and isinstance(value,list):
                    pid = int(get(value,'province',0))
                    if pid in sc.land and ruler:
                        county_seats.setdefault(county, pid)
                        sc.owners[pid] = ruler
            if county in county_seats:
                domains[ruler].append(county)

        def direct_liege(tag):
            # A coequal title can supply a missing historical liege. Ignore
            # de jure borders and stale lieges of subordinate titles.
            titles = by_holder[holders[tag]]
            for title in [tag, *(t for t in titles if t != tag and rank(t) == rank(tag))]:
                parent = lieges.get(title)
                visited = set()
                while parent and parent not in holders and parent not in visited:
                    visited.add(parent)
                    parent = lieges.get(parent)
                ruler = primary.get(holders.get(parent))
                if ruler in domains and rank(ruler) > rank(tag):
                    return ruler

        for tag, counties in domains.items():
            if parent := direct_liege(tag):
                sc.subjects[tag] = parent
            # Prefer the scripted seat, but never place the star inside a vassal.
            seats = [tag if rank(tag) == 1 else capitals[tag]]
            seats.extend(capitals[t] for t in sorted(by_holder[holders[tag]], key=rank, reverse=True))
            seat = next((county for county in seats if county in counties), counties[0])
            sc.capitals[tag] = county_seats[seat]
        ck3_tributaries(sc, tribute_effects, until, holders, primary, domains, tributes)
        shade_wasteland(sc, max_area, by_realm=True)
        sc.save()


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--steam-common',type=Path,default=Path('D:/Steam/steamapps/common'))
    parser.add_argument('--game',choices=['eu5','vic3','hoi4','ck3'])
    args = parser.parse_args()
    OUT.mkdir(parents=True,exist_ok=True)
    if args.game in (None,'eu5'):
        eu5(args.steam_common / 'Europa Universalis V/game')
    if args.game in (None,'vic3'):
        vic3(args.steam_common / 'Victoria 3/game')
    if args.game in (None,'hoi4'):
        for year in (1936,1939):
            hoi4(args.steam_common / 'Hearts of Iron IV',year)
    if args.game in (None,'ck3'):
        ck3(args.steam_common / 'Crusader Kings III/game')
