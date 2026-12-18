(() => {
  const normalize = value => value.normalize('NFKC').trim().toLowerCase();
  let index;

  function modernAliases(names) {
    const translations = Object.fromEntries(['zh-CN', 'en', 'de', 'fr', 'es', 'pt', 'ja', 'ko', 'ru'].map(locale =>
      [locale, new Intl.DisplayNames(locale, { type: 'region', fallback: 'none' })]));
    const countries = new Set(names);
    const aliases = new Map();
    for (const a of 'ABCDEFGHIJKLMNOPQRSTUVWXYZ') {
      for (const b of 'ABCDEFGHIJKLMNOPQRSTUVWXYZ') {
        const code = a + b;
        const name = translations['zh-CN'].of(code);
        if (!countries.has(name)) continue;
        aliases.set(name, Object.values(translations).map(language => language.of(code)).filter(Boolean));
      }
    }
    return aliases;
  }

  async function buildIndex() {
    const [{ groups, plots }, modern] = await Promise.all([window.AIMapContext.readGeography(), window.MapTemplate.game === 'eu5' ? loadPresentDayCountries() : null]);
    const places = [
      ...groups.map(group => ({ ...group, ref: `${group.levelKey}:${group.key}` })),
      ...plots.filter(plot => plot?.kind === 0).map(plot => ({
        ...plot, ref: `${MapTemplate.baseLevel}:${plot.key}`, levelKey: MapTemplate.baseLevel, level: MapTemplate.levels[MapTemplate.baseLevel], plots: [plot.id]
      }))
    ].map(place => ({
      ...place,
      terms: [...new Set([place.name, place.key, place.ref, place.key.replace(/^(?:[bcdke]|STATE|region)_/, '').replace(/_(area|province|region|superregion|subcontinent|continent)$/, '').replaceAll('_', ' ')].filter(Boolean).map(normalize))],
      qualified: normalize([...place.parentNames, place.level, place.name, place.key].filter(Boolean).join('/'))
    }));
    if (!modern) return places;
    const aliases = modernAliases(modern.names);
    const footprints = modern.names.map((name, id) => ({
      name, level: '现代国界参照', levelKey: 'modern', parentNames: [], ref: `modern:${id}`, plots: [],
      terms: [...new Set([name, `现代${name}`, `今${name}`, `modern ${name}`, `modern:${id}`, ...(aliases.get(name) || [])].map(normalize))],
      qualified: normalize(name)
    }));
    const estimated = new Set(modern.estimated);
    for (const plot of places) {
      if (!plot.id || estimated.has(plot.id)) continue;
      const owners = modern.locations[plot.id];
      if (owners?.length === 1) footprints[owners[0]]?.plots.push(plot.id);
    }
    return places.concat(footprints.filter(place => place.plots.length));
  }

  function matchScore(item, query) {
    if (item.terms.includes(query)) return 4;
    const parents = query.split(/\s*[\/／>›、]\s*/u).filter(Boolean);
    const name = parents.pop();
    if (!name || !parents.every(term => item.qualified.includes(term))) return 0;
    if (item.terms.includes(name)) return 3;
    return item.terms.some(term => term.includes(name)) ? 2 : 0;
  }

  function search(entries, term, limit = 8) {
    const query = normalize(term);
    return entries.map(item => ({ item, score: matchScore(item, query) }))
      .filter(match => match.score).sort((a, b) => b.score - a.score)
      .slice(0, limit).map(({ item }) => ({ item }));
  }

  function within(entries, area, level, { term, offset = 0 } = {}) {
    const ids = new Set(area.plots);
    const query = term && normalize(term);
    const candidates = [];
    for (const item of entries) {
      if (item.levelKey !== level) continue;
      const score = query ? matchScore(item, query) : 1;
      if (!score) continue;
      const count = item.plots.reduce((sum, id) => sum + Number(ids.has(id)), 0);
      if (count) candidates.push({ item, count, score });
    }
    candidates.sort((a, b) => b.score - a.score || b.count - a.count || a.item.ref.localeCompare(b.item.ref));
    return { matches: candidates.slice(offset, offset + 10), total: candidates.length };
  }

  function mentioned(entries, history, limit) {
    const score = term => {
      // A year such as 1939 is not a mention of dozens of numeric HOI4 IDs.
      if (term.length < 2 || /^\d+$/.test(term)) return 0;
      const latin = /^[a-z]+(?: [a-z]+)*$/.test(term);
      const words = latin ? new RegExp(`\\b${term}\\b`) : null;
      const index = history.findLastIndex(text => words ? words.test(text) : text.includes(term));
      return index < 0 ? 0 : (index + 1) * 200 + term.length;
    };
    return entries.map(item => ({ item, score: Math.max(...item.terms.map(score)) }))
      .filter(match => match.score).sort((a, b) => b.score - a.score).slice(0, limit).map(({ item }) => item);
  }

  window.AIEditGeography = {
    normalize, search, within, mentioned,
    places: () => index ??= buildIndex().catch(error => { index = null; throw error; })
  };
})();
