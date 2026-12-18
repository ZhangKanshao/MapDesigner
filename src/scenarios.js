(() => {
  const $ = id => document.getElementById(id);
  const blank = $('show-blank'), historical = $('show-scenarios');
  const library = $('scenario-library'), grid = $('scenario-grid'), status = $('scenario-status');
  const hint = '选择开局后可自由编辑，保存为独立快照。CK3 细分至伯爵级领主，其他剧本包含开局集团或阵营。';
  const keys = ['ck3-867', 'ck3-1066', 'ck3-1178', 'eu5-1337', 'eu4-1444', 'vic3-1836', 'hoi4-1936', 'hoi4-1939'];
  const records = new Map();
  let fromLibrary = false;
  window.MapScenarios = {
    opened(key) {
      fromLibrary = keys.includes(key);
      return fromLibrary;
    },
    register(key, data) {
      if (keys.includes(key)) records.set(key, data);
    },
  };

  async function load(key) {
    if (!records.has(key)) {
      await new Promise((resolve, reject) => {
        const script = document.createElement('script');
        script.src = 'assets/maps/scenarios/' + key + '.js';
        script.onload = () => { script.remove(); resolve(); };
        script.onerror = () => { script.remove(); reject(Error('未找到剧本文件。')); };
        document.head.append(script);
      });
    }
    if (!records.has(key)) throw Error('剧本文件无效。');
    return records.get(key);
  }

  async function start(button, template, year) {
    if (!await Workspace.guard()) return;
    const name = template.name + ' · ' + year + ' 年';
    const buttons = [blank, historical, ...grid.children];
    buttons.forEach(b => b.disabled = true);
    button.setAttribute('aria-busy', 'true');
    status.textContent = '正在载入 ' + name + '…';
    try {
      const {map, countries, groups = [], owners} = await load(button.dataset.scenario);
      if (MapTemplates.forSnapshot(map).key !== template.key) throw Error('剧本与底图不匹配。');
      // A built-in scenario has no save source. Only validate it on the destination map.
      const text = JSON.stringify({
        format: 'MapDesignerSnapshot', formatVersion: 1, name: year + ' 年开局', scenarioKey: button.dataset.scenario, map, countries, groups,
        painting: {owners, wastelandEnabled:true, mode:'pan', selectedCountry:null},
        view: {zoom:100, adminLevel:template.baseLevel, boundaryDisplay:'countries',
          boundariesHidden:true, center:{x:.5, y:.5}},
      });
      if (template.key === MapTemplate.key) await MapProject.openText(text);
      else await MapTemplates.navigate(template.key, {text});
      status.textContent = hint;
    } catch (error) {
      status.textContent = '载入失败，' + error.message;
      location.hash = 'templates';
    } finally {
      button.removeAttribute('aria-busy');
      buttons.forEach(b => b.disabled = false);
    }
  }

  function show(showHistory) {
    blank.setAttribute('aria-pressed', String(!showHistory));
    historical.setAttribute('aria-pressed', String(showHistory));
    $('blank-templates').hidden = showHistory;
    library.hidden = !showHistory;
    if (!showHistory || grid.children.length) return;
    status.textContent = hint;
    for (const key of keys) {
      const [game, year] = key.split('-');
      const template = MapTemplates.catalog[game === 'ck3' ? key : game];
      const button = document.createElement('button');
      button.className = 'template-card';
      button.dataset.scenario = key;
      button.innerHTML = '<img alt=""><div class="template-copy"><h2></h2><time></time></div>';
      button.querySelector('img').src = 'assets/maps/scenarios/' + key + '.png';
      button.querySelector('h2').textContent = template.name;
      button.querySelector('time').textContent = year + ' 年';
      button.addEventListener('click', () => start(button, template, year));
      grid.append(button);
    }
  }
  $('back-templates').addEventListener('click', () => show(fromLibrary));
  $('create-map').addEventListener('click', () => show(false));
  blank.addEventListener('click', () => show(false));
  historical.addEventListener('click', () => show(true));
})();
