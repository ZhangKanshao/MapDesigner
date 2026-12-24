(() => {
  const $ = id => document.getElementById(id);
  const dialog = $('country-presets'), list = $('preset-list'), search = $('preset-search');
  const all = $('preset-all'), territory = $('preset-territory'), overwrite = $('preset-overwrite');
  const apply = $('preset-apply'), status = $('preset-status'), file = $('preset-file');
  const confirmation = $('preset-confirm');
  const { fullName, normalizedName } = CountryStore;
  const template = MapTemplate.key + '/' + MapTemplate.project.sourceFingerprint;
  const maxBytes = 16 * 1024 * 1024;
  const selected = new Set();
  let library = [], current = [], rows = [], fromMap = false, busy = false, database;
  let revision, existing, locked;

  // Store presets separately from both snapshots and autosaved workspaces.
  async function storage(action, mode = 'readonly') {
    if (!database) database = await new Promise((resolve, reject) => {
      const request = indexedDB.open('mapdesigner-country-presets', 1);
      request.onupgradeneeded = () => {
        const store = request.result.createObjectStore('presets', { keyPath: 'country.id' });
        store.createIndex('template', 'template');
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    return new Promise((resolve, reject) => {
      const tx = database.transaction('presets', mode);
      const request = action(tx.objectStore('presets'));
      tx.oncomplete = () => resolve(request?.result);
      tx.onabort = () => reject(tx.error);
    });
  }

  function report(message = '', error = false) {
    status.textContent = message;
    status.dataset.error = String(error);
    status.hidden = !message;
  }

  async function run(task) {
    if (busy) return;
    busy = true;
    dialog.inert = true;
    report();
    try { await task(); }
    catch (error) { report(error.message || '操作失败，请重试。', true); }
    finally {
      busy = false;
      dialog.inert = false;
      if (!dialog.open && !$('map').hidden && !document.querySelector('dialog[open]')) {
        $('map-viewport').focus({ preventScroll: true });
      }
    }
  }

  // A native confirm can leave the Electron window disabled when the preset
  // dialog closes immediately afterwards. Keep both dialogs in the document.
  async function confirmPreset(title, message, action) {
    $('preset-confirm-title').textContent = title;
    $('preset-confirm-message').textContent = message;
    $('preset-confirm-action').textContent = action;
    confirmation.returnValue = 'cancel';
    confirmation.showModal();
    await new Promise(resolve => confirmation.addEventListener('close', resolve, { once: true }));
    return dialog.open && confirmation.returnValue === 'confirm';
  }

  function mapEntries() {
    const plots = new Map(existing.map(c => [c.id, []]));
    for (const [id, owner] of Object.entries(MapPainting.capture().owners)) plots.get(owner)?.push(Number(id));
    return existing.map((country, index) => ({
      country, alias: fullName(country) || `未命名国家 ${index + 1}`, plots: plots.get(country.id)
    }));
  }

  // Never reuse IDs across maps. Retain edges only inside the transferred set.
  function copyEntries(entries) {
    const ids = new Map(entries.map(e => [e.country.id, crypto.randomUUID()]));
    return entries.map(({ country, alias, plots }) => {
      const copy = { ...country, id: ids.get(country.id) };
      if (ids.has(country.suzerainId)) copy.suzerainId = ids.get(country.suzerainId);
      else { delete copy.suzerainId; delete copy.tributary; }
      return { country: copy, alias, plots };
    });
  }

  async function loadLibrary() {
    const entries = await storage(store => store.index('template').getAll(template));
    return entries.sort((a, b) => b.time - a.time || a.index - b.index);
  }

  async function saveEntries(entries) {
    const time = Date.now();
    const used = new Set(library.map(e => normalizedName(e.alias)));
    const added = copyEntries(entries).map((entry, index) => {
      let alias = entry.alias, n = 2;
      while (used.has(normalizedName(alias))) alias = entry.alias.slice(0, 108) + ` (${n++})`;
      used.add(normalizedName(alias));
      return { ...entry, alias, template, time, index };
    });
    await storage(store => { for (const entry of added) store.add(entry); }, 'readwrite');
    library.unshift(...added);
    show(false, added);
    report(`已保存 ${added.length} 个本地预设。`);
  }

  async function readFile(source) {
    if (source.size > maxBytes) throw Error('预设文件不能超过 16 MB。');
    let data;
    try { data = JSON.parse((await source.text()).replace(/^\uFEFF/, '')); }
    catch { throw Error('无法读取国家预设文件。'); }
    if (data?.format !== 'MapDesignerCountries' || data.formatVersion !== 1 ||
        !Array.isArray(data.entries) || !data.entries.length || data.entries.length > 10000) {
      throw Error('请选择由「国家预设」导出的 JSON 文件。');
    }
    if (data.map?.id !== MapTemplate.project.id ||
        (data.map?.scenario ?? null) !== (MapTemplate.project.scenario ?? null) ||
        data.map?.sourceFingerprint !== MapTemplate.project.sourceFingerprint) {
      throw Error(`地图模板或版本不匹配，请选择 ${MapTemplate.label} 的国家预设。`);
    }
    const meta = await MapPainting.ready(), { kinds } = MapDesignerData.paintMeta;
    const entries = data.entries.map(entry => {
      const country = MapProject.parseCountry(entry?.country);
      if (typeof entry.alias !== 'string' || !entry.alias.trim() || entry.alias.length > 120 ||
          !Array.isArray(entry.plots) || entry.plots.length > meta.locations.length ||
          entry.plots.some(id => !Number.isInteger(id) || id < 1 || !meta.locations[id] || kinds[id] === 1) ||
          new Set(entry.plots).size !== entry.plots.length) throw Error('预设名称或领土地块无效。');
      return { country, alias: entry.alias.trim(), plots: entry.plots };
    });
    const countries = entries.map(e => e.country);
    CountryStore.hierarchy(countries);
    await MapProject.validateCapitals(countries, meta, kinds, async filename => {
      await loadLookupScript(filename);
      return MapDesignerData.bands[Number(filename.match(/\d+/)[0])];
    });
    await saveEntries(entries);
  }

  function exportFile(entries) {
    const data = { format: 'MapDesignerCountries', formatVersion: 1, map: MapTemplate.project, entries: copyEntries(entries) };
    const blob = new Blob([JSON.stringify(data)], { type: 'application/json' });
    if (blob.size > maxBytes) throw Error('文件超过 16 MB，请分批导出。');
    const link = document.createElement('a');
    const name = entries.length === 1 ? entries[0].alias : `国家预设_${entries.length}`;
    link.download = `${MapTemplate.key}_${name.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').slice(0, 56)}.json`;
    link.href = URL.createObjectURL(blob);
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 30000);
  }

  function chosen() {
    return (fromMap ? current : library).filter(entry => selected.has(entry.country.id));
  }

  function plan(entries) {
    const targets = new Map();
    let occupied = 0, protectedCount = 0, overlapping = 0;
    if (territory.checked) for (const { country, plots } of entries) {
      for (const id of plots) {
        if (targets.has(id)) { overlapping++; continue; }
        const owner = MapPainting.ownerOf(id);
        if (locked.has(owner)) { protectedCount++; continue; }
        if (owner) {
          occupied++;
          if (!overwrite.checked) continue;
        }
        targets.set(id, country.id);
      }
    }
    return { targets, occupied, protectedCount, overlapping };
  }

  // Prefer a small RGB adjustment when the original color is already in use.
  function uniqueColor(color, used) {
    if (!used.has(color)) return color;
    const rgb = color.slice(1).match(/../g).map(hex => parseInt(hex, 16));
    for (let d = 16; d < 256; d++) {
      for (const delta of [d, -d]) for (let i = 0; i < 3; i++) {
        const value = rgb[i] + delta;
        if (value < 0 || value > 255) continue;
        const candidate = '#' + rgb.map((v, j) => (j === i ? value : v).toString(16).padStart(2, '0')).join('');
        if (!used.has(candidate)) return candidate;
      }
    }
    return CountryStore.availableColor([...used].map(color => ({ color })));
  }

  async function importToMap(entries) {
    if (existing.length + entries.length > 10000) throw Error('导入后国家数量将超过 10000。');
    const names = new Set(existing.map(c => normalizedName(fullName(c))));
    const colors = new Set([...MapAppearance.reservedColors().keys(), ...existing.map(c => c.color)]);
    const added = copyEntries(entries);
    let renamed = 0, recolored = 0;
    for (const { country } of added) {
      const original = fullName(country);
      if (original && names.has(normalizedName(original))) {
        const base = country.name;
        let n = 2;
        do {
          const suffix = ` (${n++})`;
          const max = 100 - suffix.length - (country.countryType?.length || 0);
          if (max < 1) throw Error('同名国家的类型过长，无法添加编号。请先修改地图中的国名。');
          country.name = base.slice(0, max) + suffix;
        } while (names.has(normalizedName(fullName(country))));
        renamed++;
      }
      names.add(normalizedName(fullName(country)));
      const color = uniqueColor(country.color, colors);
      if (color !== country.color) recolored++;
      country.color = color;
      colors.add(color);
    }
    const { targets, occupied } = plan(added);
    const warnings = [];
    if (renamed) warnings.push(`${renamed} 个同名国家将添加编号`);
    if (recolored) warnings.push(`${recolored} 个冲突颜色将自动调整`);
    if (occupied && overwrite.checked) warnings.push(`将覆盖 ${occupied} 个已着色地块`);
    if (warnings.length && !await confirmPreset('导入国家', warnings.join('，') + '。', '确认导入')) return;
    const countries = [...existing, ...added.map(entry => entry.country)];
    await MapPainting.importCountries({ revision, countries, changes: [...targets] });
    dialog.close();
  }

  function update() {
    const count = selected.size;
    const visibleCount = rows.filter(row => selected.has(row.id)).length;
    all.disabled = !rows.length;
    all.checked = rows.length > 0 && visibleCount === rows.length;
    all.indeterminate = visibleCount > 0 && visibleCount !== rows.length;
    $('preset-remove').disabled = $('preset-export').disabled = apply.disabled = !count;
    overwrite.disabled = !territory.checked;
    apply.textContent = (fromMap ? '保存为预设' : '导入地图') + (count ? ` (${count})` : '');
    const hint = $('preset-hint');
    if (fromMap) {
      hint.textContent = '保存国家资料、首都和领土。一起保存的国家保留彼此的附庸和朝贡关系。';
    } else if (!count) {
      hint.textContent = '仅显示当前模板的预设。导入地图后可整批撤销。';
    } else {
      const { targets, occupied, protectedCount, overlapping } = plan(chosen());
      const parts = [territory.checked ? `导入 ${targets.size} 个地块` : '仅导入国家资料与首都'];
      if (occupied) parts.push(`${overwrite.checked ? '覆盖' : '跳过'} ${occupied} 个已着色地块`);
      if (protectedCount) parts.push(`跳过 ${protectedCount} 个锁定地块`);
      if (overlapping) parts.push('重叠领土归列表中靠前的预设');
      hint.textContent = parts.join('，') + '。';
    }
  }

  function rename(row, entry) {
    const input = document.createElement('input');
    input.type = 'text';
    input.maxLength = 120;
    input.value = entry.alias;
    input.setAttribute('aria-label', '预设名称');
    const save = document.createElement('button'), cancel = document.createElement('button');
    save.className = cancel.className = 'map-tool-button';
    save.textContent = '保存';
    cancel.textContent = '取消';
    cancel.onclick = () => { report(); render(); };
    save.onclick = () => run(async () => {
      const alias = input.value.trim();
      if (!alias || library.some(e => e !== entry && normalizedName(e.alias) === normalizedName(alias))) {
        throw Error('请输入未使用的预设名称。');
      }
      await storage(store => store.put({ ...entry, alias }), 'readwrite');
      entry.alias = alias;
      render();
    });
    input.onkeydown = event => {
      if (event.key === 'Enter' || event.key === 'Escape') {
        event.preventDefault();
        (event.key === 'Enter' ? save : cancel).click();
      }
    };
    row.replaceChildren(input, save, cancel);
    input.select();
  }

  function render() {
    const query = normalizedName(search.value);
    const source = fromMap ? current : library;
    const names = new Map(source.map(e => [e.country.id, e.alias]));
    const fragment = document.createDocumentFragment();
    rows = [];
    for (const entry of source) {
      const { country, alias, plots } = entry;
      const name = fullName(country);
      if (query && !normalizedName(alias + ' ' + name).includes(query)) continue;
      const row = document.createElement('div'), label = document.createElement('label');
      row.className = 'preset-row';
      const checkbox = document.createElement('input');
      checkbox.type = 'checkbox';
      checkbox.checked = selected.has(country.id);
      checkbox.onchange = () => {
        if (checkbox.checked) selected.add(country.id);
        else selected.delete(country.id);
        report();
        update();
      };
      rows.push({ id: country.id, checkbox });
      const swatch = document.createElement('span'), text = document.createElement('span');
      swatch.className = 'country-list-swatch';
      swatch.style.backgroundColor = country.color;
      text.className = 'preset-name';
      text.textContent = alias;
      const details = document.createElement('small');
      const parts = [`${plots.length} 个地块`];
      if (name && name !== alias) parts.unshift(name);
      if (country.capital) parts.push('首都 ' + (MapDesignerData.meta.locations[country.capital.locationId]?.[1] || country.capital.locationId));
      if (names.has(country.suzerainId)) parts.push((country.tributary ? '朝贡于 ' : '直属 ') + names.get(country.suzerainId));
      details.textContent = parts.join(' · ');
      text.append(details);
      label.title = [alias, details.textContent, country.description].filter(Boolean).join('\n');
      label.append(checkbox, swatch, text);
      row.append(label);
      if (!fromMap) {
        const edit = document.createElement('button');
        edit.className = 'map-tool-button';
        edit.textContent = '重命名';
        edit.title = '只修改预设名称，保留原国名';
        edit.onclick = () => rename(row, entry);
        row.append(edit);
      }
      fragment.append(row);
    }
    if (!rows.length) {
      const empty = document.createElement('p');
      empty.textContent = query ? '没有匹配的国家。' : fromMap ? '当前地图还没有国家。'
        : '暂无本地预设。可在「当前地图」中选择国家保存，或从文件导入。';
      fragment.append(empty);
    }
    list.replaceChildren(fragment);
    update();
  }

  function show(map, checked = []) {
    fromMap = map;
    selected.clear();
    for (const entry of checked) selected.add(entry.country.id);
    search.value = '';
    report();
    $('preset-current').setAttribute('aria-pressed', String(map));
    $('preset-library').setAttribute('aria-pressed', String(!map));
    $('preset-options').hidden = $('preset-remove').hidden = map;
    territory.checked = true;
    overwrite.checked = false;
    render();
    list.scrollTop = 0;
  }

  $('open-country-presets').onclick = () => run(async () => {
    dialog.showModal();
    $('preset-template').textContent = MapTemplate.label;
    library = [];
    current = [];
    show(false);
    await MapPainting.whenIdle();
    await MapPainting.ready();
    revision = MapPainting.revision();
    existing = CountryStore.list();
    locked = new Set(MapPainting.locked());
    current = mapEntries();
    library = await loadLibrary();
    const brush = CountryStore.selected();
    const startOnMap = !library.length && current.length > 0;
    show(startOnMap, startOnMap ? current.filter(e => e.country.id === brush) : []);
  });
  $('close-presets').onclick = () => dialog.close();
  dialog.onclose = () => {
    list.replaceChildren();
    rows = [];
    existing = current = library = [];
    selected.clear();
  };
  dialog.oncancel = event => { if (busy) event.preventDefault(); };
  window.addEventListener('hashchange', () => {
    confirmation.close('cancel');
    dialog.close();
  });
  $('preset-current').onclick = () => show(true);
  $('preset-library').onclick = () => show(false);
  search.oninput = () => { report(); render(); list.scrollTop = 0; };
  all.onchange = () => {
    for (const { id, checkbox } of rows) {
      checkbox.checked = all.checked;
      if (all.checked) selected.add(id);
      else selected.delete(id);
    }
    report();
    update();
  };
  territory.onchange = overwrite.onchange = update;
  $('preset-read').onclick = () => file.click();
  file.onchange = () => {
    const source = file.files[0];
    file.value = '';
    if (source) run(() => readFile(source));
  };
  $('preset-export').onclick = () => run(() => exportFile(chosen()));
  apply.onclick = () => run(() => fromMap ? saveEntries(chosen()) : importToMap(chosen()));
  $('preset-remove').onclick = () => run(async () => {
    if (!await confirmPreset('删除国家预设', `删除选中的 ${selected.size} 个本地预设？地图和已导出的文件不受影响。`, '确认删除')) return;
    const remaining = library.filter(e => !selected.has(e.country.id));
    await storage(store => {
      for (const id of selected) store.delete(id);
      for (const entry of remaining) if (selected.has(entry.country.suzerainId)) {
        const country = { ...entry.country };
        delete country.suzerainId;
        delete country.tributary;
        store.put({ ...entry, country });
      }
    }, 'readwrite');
    library = await loadLibrary();
    show(false);
  });
})();
