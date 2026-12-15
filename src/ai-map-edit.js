(() => {
  const { normalize, search, within, mentioned, places } = window.AIEditGeography;
  const fullName = country => window.CountryStore.fullName(country) || '未命名国家';
  const lookupRounds = 4;
  class UnknownMapReference extends Error {}

  function checkFields(value, fields) {
    if (!value || typeof value !== 'object' || Array.isArray(value) ||
        Object.keys(value).some(key => !fields.includes(key))) {
      throw new Error('AI 返回了不支持的地图编辑字段，请缩小范围后重试。');
    }
  }

  function readText(value, limit, field, required = true) {
    if (typeof value !== 'string' || value.length > limit || (required && !value.trim())) {
      throw new Error(`AI 草案的「${field}」无效，请重试。`);
    }
    return value.trim();
  }

  function readQuery(query) {
    if (typeof query === 'string') return readText(query, 200, '查询');
    checkFields(query, ['within', 'level', 'term', 'offset']);
    const level = readText(query.level, 30, '查询粒度');
    const offset = query.offset ?? 0;
    if (!Object.hasOwn(window.MapTemplate.levels, level) || !Number.isInteger(offset) || offset < 0 || offset > 500) {
      throw new Error('AI 的区划查询粒度或起始位置无效。');
    }
    return { within: readText(query.within, 180, '查询范围'), level, offset,
      term: Object.hasOwn(query, 'term') ? readText(query.term, 150, '查询地名', false) : '' };
  }

  function readReply(reply) {
    const text = reply.trim().replace(/^```(?:json)?\s*([\s\S]+?)\s*```$/i, '$1');
    let value;
    try { value = JSON.parse(text); }
    catch { throw new Error('AI 未返回可读取的草案。请重试，或把世界观分成几次描述。'); }
    checkFields(value, ['queries', 'question', 'summary', 'assumptions', 'countries']);
    if (Object.hasOwn(value, 'queries')) {
      checkFields(value, ['queries']);
      if (!Array.isArray(value.queries) || !value.queries.length || value.queries.length > 8) {
        throw new Error('AI 的地名查询数量无效，请缩小编辑范围后重试。');
      }
      return { queries: value.queries.map(readQuery) };
    }
    if (Object.hasOwn(value, 'question')) {
      checkFields(value, ['question']);
      return { question: readText(value.question, 3000, '补充说明') };
    }
    if (!Array.isArray(value.countries) || !value.countries.length || value.countries.length > 40) {
      throw new Error('一份草案须包含 1 至 40 个国家，请按地区分批生成。');
    }
    const assumptions = value.assumptions ?? [];
    if (!Array.isArray(assumptions) || assumptions.length > 8) throw new Error('AI 草案的推演假设格式无效。');
    return { summary: readText(value.summary, 3000, '草案说明'), countries: value.countries,
      assumptions: assumptions.map(assumption => readText(assumption, 500, '推演假设')) };
  }

  async function chooseCapital(place) {
    const geometry = await window.VectorMap.ready();
    const box = geometry.locationsById.get(place.id)?.box;
    if (!box) throw new Error(`无法在底图上定位首都「${place.name}」。`);
    const { bandHeight, width, height } = window.MapDesignerData.meta;
    const left = Math.max(0, Math.floor(box[0]));
    const top = Math.max(0, Math.floor(box[1]));
    const right = Math.min(width, Math.ceil(box[2]));
    const bottom = Math.min(height, Math.ceil(box[3]));
    const centerX = (left + right) / 2;
    const centerY = (top + bottom) / 2;
    let best;
    for (let y = top; y < bottom; y++) {
      const band = Math.floor(y / bandHeight);
      if (!window.MapDesignerData.bands[band]) await loadLookupScript(`band-${band}.js`);
      const row = window.MapDesignerData.bands[band][y % bandHeight];
      let start = 0;
      for (let i = 0; i < row.length && start < right; i += 2) {
        const end = row[i];
        if (end > left && row[i + 1] === place.id) {
          const x = Math.floor((start + end) / 2) + .5;
          const score = Math.abs(x - centerX) + Math.abs(y + .5 - centerY) - (end - start) / 2;
          if (!best || score < best.score) best = { x, y: y + .5, score };
        }
        start = end;
      }
    }
    if (!best) throw new Error(`无法在「${place.name}」地块内放置首都。`);
    return { locationId: place.id, x: best.x, y: best.y };
  }

  async function compile(reply, catalog, base) {
    const countries = base.countries.map(country => ({ ...country }));
    const original = new Map(base.countries.map(country => [country.id, country]));
    const byId = new Map(countries.map(country => [country.id, country]));
    const scopes = [];
    const claims = new Map();
    const reviewed = [];
    const seen = new Set();
    for (const edit of reply.countries) {
      checkFields(edit, ['ref', 'name', 'countryType', 'description', 'color', 'territory', 'capital']);
      const ref = readText(edit.ref, 110, '国家标识');
      if (seen.has(ref)) throw new Error('草案中有重复的国家操作，请重试。');
      seen.add(ref);
      const create = /^new:[a-z0-9][a-z0-9-]{0,39}$/.test(ref);
      const known = catalog.get(ref);
      const country = create ? { id: crypto.randomUUID(), name: '', description: '', color: '' } : byId.get(known?.country?.id);
      if (!country) throw new UnknownMapReference(`草案引用了未匹配的国家「${ref}」。`);
      if (create) {
        countries.push(country);
        byId.set(country.id, country);
      }
      if (create || Object.hasOwn(edit, 'name')) country.name = readText(edit.name, 100, '国家名称');
      if (Object.hasOwn(edit, 'countryType')) {
        const type = readText(edit.countryType, 100, '国家类型', false);
        if (type) country.countryType = type;
        else delete country.countryType;
      }
      if (Object.hasOwn(edit, 'description')) country.description = readText(edit.description, 2000, '国家介绍', false);
      if (Object.hasOwn(edit, 'color')) {
        country.color = readText(edit.color, 7, '国家颜色').toLowerCase();
        if (!/^#[0-9a-f]{6}$/.test(country.color)) throw new Error(`「${fullName(country)}」的颜色格式无效。`);
      }
      const records = [];
      if (Object.hasOwn(edit, 'territory')) {
        if (!Array.isArray(edit.territory) || (scopes.length + edit.territory.length > 160)) {
          throw new Error('草案最多支持 160 个着色范围，请按地区分批生成。');
        }
        for (const scope of edit.territory) {
          checkFields(scope, ['place', 'from', 'exclude']);
          const place = catalog.get(readText(scope.place, 180, '着色范围'))?.place;
          if (!place) throw new UnknownMapReference(`未在查询结果中找到着色范围「${scope.place}」。`);
          const from = Object.hasOwn(scope, 'from') ? catalog.get(readText(scope.from, 110, '领土原归属'))?.country : null;
          if (Object.hasOwn(scope, 'from') && (!from || from.id === country.id)) {
            throw new Error(`「${place.name}」的领土原归属无效。`);
          }
          const exclude = scope.exclude ?? [];
          if (!Array.isArray(exclude) || exclude.length > 24) throw new Error('每个着色范围最多可排除 24 个子范围。');
          const includedIds = exclude.length ? new Set(place.plots) : null;
          const excludedIds = new Set();
          const exclusions = exclude.map(ref => {
            const target = catalog.get(readText(ref, 180, '排除范围'))?.place;
            if (!target || !target.plots.some(id => includedIds.has(id))) {
              throw new Error(`「${place.name}」内未匹配到排除范围「${ref}」。`);
            }
            for (const id of target.plots) excludedIds.add(id);
            return target;
          });
          const plotIds = exclusions.length ? place.plots.filter(id => !excludedIds.has(id)) : place.plots;
          if (!plotIds.length) throw new Error(`扣除排除范围后，「${place.name}」没有可着色的地块。`);
          const record = { place, from, exclusions, plotIds, changed: new Set(), skipped: new Map(), kept: 0 };
          scopes.push(record);
          records.push(record);
          for (const id of plotIds) {
            const owner = base.owners[id] || null;
            if (owner === country.id) {
              record.kept++;
              continue;
            }
            if (owner !== (from?.id ?? null)) continue;
            const claimant = claims.get(id);
            if (claimant === country.id) continue;
            if (claimant) {
              throw new Error(`同一地块被划给多个国家（${window.MapDesignerData.meta.locations[id][1]}），请明确归属。`);
            }
            claims.set(id, country.id);
            record.changed.add(id);
          }
        }
      }
      const capital = Object.hasOwn(edit, 'capital') ? catalog.get(readText(edit.capital, 180, '首都'))?.place : null;
      if (Object.hasOwn(edit, 'capital') && !capital?.id) throw new UnknownMapReference(`「${fullName(country)}」的首都须为已匹配的单一陆地地块，当前标识为「${edit.capital}」。`);
      reviewed.push({ country, before: original.get(country.id), records, capital });
    }

    if (countries.length > 10000) throw new Error('应用后国家数会超过地图上限。');
    const names = new Set();
    const colors = new Set(window.MapAppearance.reservedColors().keys());
    for (const country of countries) {
      const name = window.CountryStore.fullName(country);
      const normalized = window.CountryStore.normalizedName(name);
      if ((country.countryType && !country.name) || name.length > 100) throw new Error('国家名称和国家类型合计不能超过 100 个字符。');
      if (normalized && names.has(normalized)) throw new Error(`地图上已有同名国家「${name}」，请指定修改该国或改用新名称。`);
      if (normalized) names.add(normalized);
      if (country.color && colors.has(country.color)) throw new Error(`「${fullName(country)}」的颜色与其他国家或底图颜色冲突。`);
      if (country.color) colors.add(country.color);
    }
    for (const country of countries) {
      if (!country.color) country.color = window.CountryStore.availableColor(countries);
    }
    const owners = { ...base.owners };
    for (const [id, country] of claims) owners[id] = country;
    for (const entry of reviewed) {
      for (const record of entry.records) {
        for (const id of record.plotIds) {
          const previous = base.owners[id] || null;
          if (owners[id] !== entry.country.id && previous !== (record.from?.id ?? null)) {
            record.skipped.set(previous, (record.skipped.get(previous) || 0) + 1);
          }
        }
      }
      if (!entry.capital) continue;
      if (owners[entry.capital.id] !== entry.country.id) throw new Error(`「${entry.capital.name}」在应用后不归「${fullName(entry.country)}」所有，无法设为首都。`);
      if (entry.country.capital?.locationId !== entry.capital.id) entry.country.capital = await chooseCapital(entry.capital);
    }
    const lostCapitals = base.countries.filter(country => country.capital && base.owners[country.capital.locationId] === country.id &&
      owners[country.capital.locationId] !== country.id && byId.get(country.id).capital?.locationId === country.capital.locationId);
    const changes = [...claims];
    const locked = new Set(MapPainting.locked());
    if (changes.some(([id, owner]) => locked.has(owner) || locked.has(base.owners[id]))) {
      throw new Error('草案涉及已锁定的领土。请修改范围，或先在「更多」中解除锁定。');
    }
    if (!changes.length && JSON.stringify(countries) === JSON.stringify(base.countries)) {
      if (scopes.some(record => record.skipped.size)) throw new Error('目标地块已有其他归属。请明确要从哪个国家移交，或调整范围。');
      throw new Error('这份草案没有产生地图改动。');
    }
    return { summary: reply.summary, assumptions: reply.assumptions, countries, reviewed, changes, owners, before: base, lostCapitals };
  }

  async function propose({ messages, request, isCurrent }) {
    await window.MapPainting.whenIdle();
    const base = { revision: window.MapPainting.revision(), countries: window.CountryStore.list(), owners: window.MapPainting.capture().owners };
    const geography = await places();
    const countryById = new Map(base.countries.map(country => [country.id, country]));
    const countryIndex = base.countries.map(country => ({
      country, ref: `country:${country.id}`, terms: [country.name, fullName(country), `country:${country.id}`].filter(Boolean).map(normalize),
      qualified: normalize(fullName(country))
    }));
    const catalog = new Map();
    const descriptions = new Map();
    const queries = [];
    const lastMessages = messages.filter(message => message.role === 'user').slice(-3).map(message => normalize(message.content));
    function offer(item) {
      if (descriptions.has(item.ref)) return;
      if (item.country) {
        catalog.set(item.ref, item);
        descriptions.set(item.ref, { ref: item.ref, 国家: fullName(item.country) });
        return;
      }
      const counts = new Map();
      for (const id of item.plots) {
        const owner = base.owners[id] || null;
        counts.set(owner, (counts.get(owner) || 0) + 1);
      }
      const ranked = [...counts].sort((a, b) => b[1] - a[1]).slice(0, 5);
      const owners = ranked.map(([id, count]) => {
        const country = countryById.get(id);
        if (!country) return ['未着色', null, count];
        const ref = `country:${id}`;
        catalog.set(ref, { ref, country });
        return [fullName(country), ref, count];
      });
      catalog.set(item.ref, { place: item });
      descriptions.set(item.ref, { ref: item.ref, 地名: item.name, 粒度: item.level, 上级区划: item.parentNames, 地块数: item.plots.length, 归属: owners });
    }

    function lookup(query) {
      if (typeof query === 'string') {
        const matches = search([...countryIndex, ...geography], query);
        for (const { item } of matches) offer(item);
        return { 名称: query, 匹配: matches.map(({ item }) => item.ref) };
      }
      const area = catalog.get(query.within)?.place;
      if (!area) return { 范围: query.within, 提示: '先按名称查找范围标识', 匹配: [] };
      const { matches, total } = within(geography, area, query.level, query);
      for (const { item } of matches) offer(item);
      const next = query.offset + matches.length;
      return {
        范围: area.ref, 粒度: query.level, 检索词: query.term || undefined,
        匹配: matches.map(({ item }) => item.ref),
        范围内地块数: matches.map(({ item, count }) => [item.ref, count, item.plots.length]),
        区划总数: total, 下页起点: next < total && next <= 500 ? next : undefined
      };
    }

    const anchors = mentioned(geography.filter(place => place.levelKey === 'modern'), lastMessages, 3);
    for (const area of anchors) {
      offer(area);
      queries.push(lookup({ within: area.ref, level: 'area', offset: 0 }));
    }
    for (const list of [countryIndex, geography]) {
      for (const item of mentioned(list, lastMessages, 24)) offer(item);
    }
    const levels = Object.entries(MapTemplate.levels).reverse();
    const roots = geography.filter(place => place.levelKey === levels[0][0]);
    for (const place of roots) offer(place);
    const searched = new Set();
    let feedback;
    for (let round = 0; round <= lookupRounds; round++) {
      if (!isCurrent()) return null;
      if (base.revision !== window.MapPainting.revision()) throw new Error('地图已更新，请根据当前地图重新生成草案。');
      const recent = queries.slice(-16);
      const payload = {
        地图模板: MapTemplate.label,
        区划层级从大到小: levels,
        首都地块层级: MapTemplate.baseLevel,
        地理入口: roots.map(place => [place.name, place.ref]),
        现代参照说明: MapTemplate.game === 'eu5' ? '今属标注中单一且已确认的普通陆地地块，可作为检索范围。相交区划只部分落在参照内时，应按需细查。' : undefined,
        查询: recent, 可用标识: [], 剩余查询轮数: lookupRounds - round,
        校验反馈: feedback,
        ...(round === lookupRounds ? { 提示: '这是最后一轮。请根据已找到的候选先提交可落图的草案，并说明未落实的部分。' } : {})
      };
      const recentMatches = recent.slice().reverse().flatMap(query => [query.范围, ...query.匹配]).filter(ref => descriptions.has(ref));
      const ordered = new Set([...recentMatches, ...descriptions.keys()]);
      for (const ref of ordered) {
        const item = descriptions.get(ref);
        payload.可用标识.push(item);
        if (JSON.stringify(payload).length > AIMessages.editContextLimit) {
          payload.可用标识.pop();
          break;
        }
      }
      const response = await request(JSON.stringify(payload));
      if (!isCurrent()) return null;
      if (base.revision !== window.MapPainting.revision()) throw new Error('地图已更新，请根据当前地图重新生成草案。');
      const reply = readReply(response);
      if (!reply.queries) {
        if (reply.question) return { message: reply.question };
        try {
          const plan = await compile(reply, catalog, base);
          const message = [reply.summary, ...reply.assumptions.map(assumption => `• ${assumption}`)].join('\n');
          return { message, plan };
        } catch (error) {
          if (!(error instanceof UnknownMapReference) || feedback || round === lookupRounds) throw error;
          feedback = `${error.message} 请改用已查到的标识，或查询对应地名和上级区划。`;
          continue;
        }
      }
      if (round === lookupRounds) return { message: '这次没能把推演对齐到可绘制的底图范围。可以从核心领土开始生成，随后再补边境或海外领土。' };
      for (const query of reply.queries) {
        const key = typeof query === 'string' ? normalize(query) : JSON.stringify(query);
        if (searched.has(key)) continue;
        searched.add(key);
        queries.push(lookup(query));
      }
    }
  }

  window.AIMapEdit = { propose, chooseCapital };
})();
