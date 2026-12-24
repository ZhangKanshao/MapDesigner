(() => {
  const STORAGE_KEY = `mapdesigner.${window.MapTemplate.key}.paint.v1`;
  const layer = document.getElementById('paint-layer');
  const context = layer.getContext('2d');
  const eraseButton = document.getElementById('erase-map');
  const wasteButton = document.getElementById('toggle-wasteland');
  const undoButton = document.getElementById('undo-map');
  const status = document.getElementById('paint-status');
  let owners = {};
  let allowWasteland = false;
  let mode = 'pan';
  let countryPickRequest = 0;
  let metadataPromise;
  let groupMembers;
  let renderFrame = 0;
  let renderSequence = 0;
  let paintRevision = 0;
  let rendering = false;
  let renderedKey;
  let renderedView;
  let operationQueue = Promise.resolve();
  let pendingOperations = 0;
  const history = [], future = [];
  const redoButton = document.getElementById('redo-map');
  const historyList = document.getElementById('edit-history');
  let locks = new Set();
  let historyChanges = 0;
  function updateUndo() {
    redoButton.disabled = !future.length || pendingOperations > 0;
    redoButton.title = future.length ? '重做：' + future.at(-1).label : '暂无可重做的操作';
    if (!pendingOperations) {
      historyList.replaceChildren(...history.slice().reverse().map(entry => {
        const row = document.createElement('li');
        row.textContent = entry.label + (entry.changes.length ? ' · ' + entry.changes.length + ' 块' : '');
        return row;
      }));
    }
    undoButton.disabled = history.length === 0 || pendingOperations > 0;
    undoButton.title = history.length ? `撤销：${history[history.length - 1].label}` : '暂无可撤销的操作';
  }
  function remember(entry) {
    entry.changes ||= [];
    future.length = 0;
    history.push(entry);
    historyChanges += entry.changes.length;
    // Bound memory by both operation count and changed location count, never map bitmaps.
    while (history.length > 100 || (historyChanges > 150000 && history.length > 1)) {
      historyChanges -= history.shift().changes.length;
    }
    updateUndo();
  }
  try {
    const stored = JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}');
    allowWasteland = stored.wastelandEnabled === true;
    if (stored.owners && typeof stored.owners === 'object' && !Array.isArray(stored.owners)) {
      for (const [id, country] of Object.entries(stored.owners)) {
        if (/^[1-9]\d*$/.test(id) && typeof country === 'string') owners[id] = country;
      }
    }
  } catch { /* A new map can still be painted if storage is unavailable. */ }

  async function ready() {
    if (!metadataPromise) metadataPromise = (async () => {
      if (!window.MapDesignerData.meta) await loadLookupScript('meta.js');
      if (!window.MapDesignerData.paintMeta) await loadLookupScript('paint-meta.js');
      const metadata = window.MapDesignerData.meta;
      const kinds = window.MapDesignerData.paintMeta.kinds;
      groupMembers = Object.fromEntries(metadata.parentOrder.map(level => [level, new Map()]));
      metadata.locations.forEach((location, id) => {
        if (!location?.[2]) return;
        metadata.parentOrder.forEach((level, index) => {
          const parent = location[2][index];
          if (!groupMembers[level].has(parent)) groupMembers[level].set(parent, []);
          groupMembers[level].get(parent).push(id);
        });
      });
      for (const id of Object.keys(owners)) {
        if (!metadata.locations[id] || kinds[id] === 1) delete owners[id];
      }
      purgeDeletedCountries();
      return metadata;
    })().catch(error => { metadataPromise = null; throw error; });
    return metadataPromise;
  }

  function persist() {
    paintRevision++;
    window.dispatchEvent(new Event('territories-changed'));
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify({ version: 1, wastelandEnabled: allowWasteland, owners })); }
    catch { status.textContent = '当前着色已生效，但本地保存失败。'; }
  }
  function purgeDeletedCountries(countries = window.CountryStore.list()) {
    const ids = new Set(countries.map(country => country.id));
    const changes = [];
    for (const id of Object.keys(owners)) if (!ids.has(owners[id])) {
      changes.push([Number(id), owners[id]]);
      delete owners[id];
    }
    return changes;
  }
  function updateTools() {
    eraseButton.setAttribute('aria-pressed', String(mode === 'erase'));
    wasteButton.setAttribute('aria-checked', String(allowWasteland));
    wasteButton.title = allowWasteland ? '禁止继续绘制荒地，保留已有着色' : '允许荒地着色';
    viewport.classList.toggle('paint-mode', mode === 'paint');
    viewport.classList.toggle('erase-mode', mode === 'erase');
  }
  function getPixel(point) {
    const bounds = image.getBoundingClientRect();
    const view = viewport.getBoundingClientRect();
    if (!image.naturalWidth || point.x < view.left || point.x >= view.left + viewport.clientWidth || point.y < view.top || point.y >= view.top + viewport.clientHeight ||
        point.x < bounds.left || point.x >= bounds.right || point.y < bounds.top || point.y >= bounds.bottom) return null;
    return { x: Math.floor((point.x - bounds.left) * image.naturalWidth / bounds.width), y: Math.floor((point.y - bounds.top) * image.naturalHeight / bounds.height) };
  }
  async function locationAt(pixel, metadata) {
    const band = Math.floor(pixel.y / metadata.bandHeight);
    if (!window.MapDesignerData.bands[band]) await loadLookupScript(`band-${band}.js`);
    const row = window.MapDesignerData.bands[band][pixel.y % metadata.bandHeight];
    let low = 0, high = row.length / 2;
    while (low < high) {
      const mid = (low + high) >>> 1;
      if (pixel.x < row[mid * 2]) high = mid; else low = mid + 1;
    }
    return row[low * 2 + 1];
  }
  function enqueue(operation) {
    pendingOperations++;
    updateUndo();
    layer.dataset.busy = 'true';
    const result = operationQueue.then(operation);
    operationQueue = result.catch(() => { status.textContent = '地图着色数据加载失败，请重试。'; }).finally(() => {
      pendingOperations--;
      layer.dataset.busy = String(pendingOperations > 0);
      updateUndo();
      scheduleRender();
    });
    return result;
  }
  // A new gesture or snapshot supersedes an outstanding lookup on a cold map.
  for (const event of ['pointerdown', 'hashchange', 'editor-reset']) {
    window.addEventListener(event, () => { countryPickRequest++; }, true);
  }
  async function pickCountry(pixel) {
    const request = ++countryPickRequest;
    const initialMode = mode;
    const isCurrent = () => request === countryPickRequest && mode === initialMode &&
      !mapLoading && !restoringMapView && !CountryCapitals.selected() &&
      !GroupStore.pickingMember() && !CountryStore.pickingSuzerain();
    if (!isCurrent()) return;
    try {
      const id = await locationAt(pixel, await ready());
      await operationQueue;
      if (isCurrent() && owners[id]) CountryStore.openInfo(CountryStore.displayId(owners[id]));
    } catch {
      if (isCurrent()) status.textContent = '无法读取地块，请重试。';
    }
  }
  // Inspect the visible owner without routing the right click through the active brush.
  surface.addEventListener('contextmenu', event => {
    event.preventDefault();
    if (event.button !== 2 || (event.buttons & 1) || mapDrag) return;
    const pixel = getPixel({ x: event.clientX, y: event.clientY });
    if (pixel) pickCountry(pixel);
  });
  window.addEventListener('map-click', event => {
    if (mapLoading || restoringMapView) return;
    if (window.CountryCapitals?.selected()) return;
    if (window.GroupStore.pickingMember()) {
      window.GroupStore.pickMember(event.detail);
      return;
    }
    const pixel = getPixel(event.detail);
    if (!pixel) return;
    if (mode === 'pan') {
      // Releasing a long press should not open a dialog, even without movement.
      if ((event.detail.duration ?? 0) < 450) pickCountry(pixel);
      return;
    }
    const brush = currentBrush();
    enqueue(async () => {
      const id = await locationAt(pixel, await ready());
      paint(targets(id, brush.level), brush);
    });
  });
  function targets(id, level) {
    const metadata = window.MapDesignerData.meta;
    const kind = window.MapDesignerData.paintMeta.kinds[id];
    if (level === window.MapTemplate.baseLevel || kind === 1 || (kind === 2 && !allowWasteland)) return [id];
    const parent = metadata.locations[id]?.[2]?.[metadata.parentOrder.indexOf(level)];
    return parent ? groupMembers[level].get(parent) || [] : [];
  }
  function currentBrush() {
    return { mode, level: loadedAdminLevel, country: window.CountryStore.selected(), empty: document.getElementById('only-empty').checked };
  }
  function blocked(id, brush) {
    const kind = window.MapDesignerData.paintMeta.kinds[id];
    if (kind == null || kind === 1) return '海洋和湖泊不能着色。';
    if (kind === 2 && !allowWasteland && !brush.clearWaste) return '请先打开荒地着色。';
    if (locks.has(owners[id]) || (brush.mode === 'paint' && locks.has(brush.country))) return '国家领土已锁定。';
    if (brush.empty && brush.mode === 'paint' && owners[id]) return '已启用只填空白。';
    return '';
  }
  function paint(ids, brush) {
    if (brush.mode === 'paint' && !window.CountryStore.list().some(country => country.id === brush.country)) return;
    const owner = brush.mode === 'erase' ? null : brush.country;
    const changes = [];
    let reason = '', skipped = 0;
    for (const id of ids) {
      const skip = blocked(id, brush);
      if (skip) { reason = skip; skipped++; continue; }
      if ((owners[id] || null) === owner) continue;
      changes.push([id, owners[id] || null]);
      if (owner) owners[id] = owner; else delete owners[id];
    }
    const label = brush.label || (owner ? '着色' : '擦除');
    if (changes.length) { remember({ label, changes }); persist(); }
    status.textContent = changes.length ? label + ' ' + changes.length + ' 个地块' + (skipped ? '，跳过 ' + skipped + ' 个' : '')
      : reason || '没有可更改的地块。';
    return changes.length;
  }
  document.getElementById('clear-waste').onclick = () => enqueue(async () => {
    await ready();
    const ids = Object.keys(owners).map(Number).filter(id => window.MapDesignerData.paintMeta.kinds[id] === 2 && !locks.has(owners[id]));
    if (!ids.length) { status.textContent = '没有可清除的荒地。'; return; }
    if (window.confirm('清除 ' + ids.length + ' 个未锁定的荒地归属？')) paint(ids, { mode:'erase', clearWaste:true, label:'清除荒地' });
  });
  window.addEventListener('country-selection', event => {
    mode = event.detail.id ? 'paint' : 'pan';
    status.textContent = '';
    updateTools();
  });
  eraseButton.addEventListener('click', () => {
    const enable = mode !== 'erase';
    window.CountryStore.select(null);
    mode = enable ? 'erase' : 'pan';
    status.textContent = enable ? '擦除：单击还原所选粒度的地块' : '';
    updateTools();
  });
  wasteButton.addEventListener('click', () => {
    const desired = wasteButton.getAttribute('aria-checked') !== 'true';
    wasteButton.setAttribute('aria-checked', String(desired));
    enqueue(async () => {
      await ready();
      allowWasteland = desired;
      status.textContent = desired ? '荒地着色已开启。' : '已停止绘制荒地，原有着色保留。';
      updateTools();
      persist();
    });
  });
  window.addEventListener('countries-changed', event => {
    const apply = () => {
      const changes = purgeDeletedCountries(event.detail?.after);
      const before = event.detail?.before;
      if (before) {
        const after = event.detail.after;
        const label = event.detail.label || (before.length < after.length ? '创建国家' : before.length > after.length ? '删除国家' : '修改国家');
        remember({ label, changes, countries: before, groups: event.detail.groupsBefore });
      }
      persist();
      if (mode === 'paint') status.textContent = '';
      scheduleRender();
    };
    if (event.detail?.before) enqueue(apply); else apply();
  });
  window.addEventListener('groups-changed', ({ detail: { before, label } }) => {
    enqueue(() => remember({ label, groups: before }));
  });
  function step(source, destination) {
    if (!source.length || pendingOperations) return;
    enqueue(() => {
      const entry = source.pop();
      historyChanges += (source === history ? -1 : 1) * entry.changes.length;
      const inverse = { label: entry.label, changes: entry.changes.map(([id]) => [id, owners[id] || null]) };
      if (entry.countries) inverse.countries = CountryStore.list();
      if (entry.groups) inverse.groups = GroupStore.list();
      if (entry.countries) CountryStore.restore(entry.countries);
      if (entry.groups) GroupStore.restore(entry.groups);
      if (entry.annotations) {
        inverse.annotations = CountryLabels.overrides();
        CountryLabels.setOverrides(entry.annotations);
      }
      for (const [id, owner] of entry.changes) {
        if (owner) owners[id] = owner;
        else delete owners[id];
      }
      destination.push(inverse);
      updateTools();
      if (entry.changes.length || entry.countries) persist();
      status.textContent = (source === history ? '已撤销' : '已重做') + entry.label;
    });
  }
  undoButton.onclick = () => step(history, future);
  redoButton.onclick = () => step(future, history);

  function scheduleRender() {
    ++renderSequence;
    layer.dataset.rendered = 'false';
    if (renderedView && !restoringMapView) {
      const { scale, offsetX, offsetY } = readFrame();
      if (scale > 0) {
        const zoom = scale / renderedView.scale;
        layer.style.transform = `translate(${offsetX - renderedView.offsetX * zoom}px, ${offsetY - renderedView.offsetY * zoom}px) scale(${zoom})`;
      }
    }
    requestRender();
  }
  let displayed;
  window.addEventListener('vassal-depth-changed', () => {
    displayed = null;
    scheduleRender();
  });
  function requestRender() {
    if (!renderFrame && !rendering) renderFrame = requestAnimationFrame(() => {
      renderFrame = 0;
      renderTerritories();
    });
  }
  function renderOwners(depth) {
    if (depth === null) return owners;
    if (displayed?.revision !== paintRevision || displayed.depth !== depth) {
      displayed = { revision: paintRevision, depth, owners: CountryStore.displayOwners(owners) };
    }
    return displayed.owners;
  }
  function readFrame() {
    const bounds = image.getBoundingClientRect(), view = viewport.getBoundingClientRect();
    return {
      scale: bounds.width / window.MapTemplate.width,
      offsetX: bounds.left - view.left, offsetY: bounds.top - view.top,
      width: viewport.clientWidth, height: viewport.clientHeight, ratio: window.devicePixelRatio || 1,
      level: loadedBoundaryDisplay === 'countries' ? 'countries' : loadedBoundariesHidden ? 'none' : loadedAdminLevel,
      colors: window.MapAppearance.renderColors(),
      groupRevision: window.GroupStore.outlineRevision(),
    };
  }
  function frameKey(frame) {
    return JSON.stringify([paintRevision, frame]);
  }
  async function renderTerritories() {
    if (restoringMapView || !viewport.clientWidth || !viewport.clientHeight) return;
    if (!image.naturalWidth) {
      context.setTransform(1, 0, 0, 1, 0, 0);
      context.clearRect(0, 0, layer.width, layer.height); renderedKey = null;
      layer.dataset.rendered = 'true'; return;
    }
    rendering = true;
    let sequence = renderSequence;
    try {
      await ready();
      const frame = readFrame();
      if (restoringMapView || !frame.width || !frame.height || !frame.scale) return;
      sequence = renderSequence;
      const key = frameKey(frame);
      const isCurrent = () => !restoringMapView && (sequence === renderSequence || key === frameKey(readFrame()));
      if (key !== renderedKey) {
        renderedKey = null;
        const { width, height, ratio } = frame;
        if (layer.width !== Math.ceil(width * ratio)) layer.width = Math.ceil(width * ratio);
        if (layer.height !== Math.ceil(height * ratio)) layer.height = Math.ceil(height * ratio);
        layer.style.width = `${width}px`; layer.style.height = `${height}px`;
        await window.VectorMap.renderViewport(context, {
          ...frame, paintRevision, owners: renderOwners(frame.colors.vassalDepth), countries: window.CountryStore.displayColors(),
          countryRoots: frame.level === 'countries' ? window.CountryStore.borderRoots() : undefined,
          groups: frame.level === 'countries' ? window.GroupStore.list() : undefined,
        }, isCurrent);
      }
      if (!isCurrent()) return;
      renderedKey = key;
      renderedView = frame;
      layer.style.transform = '';
      layer.dataset.rendered = 'true';
    } catch {
      if (sequence === renderSequence) { status.textContent = '领土显示加载失败，请刷新重试。'; layer.dataset.rendered = 'error'; }
    } finally {
      rendering = false;
      if (sequence !== renderSequence && layer.dataset.rendered !== 'true') requestRender();
    }
  }
  for (const event of ['scroll']) viewport.addEventListener(event, scheduleRender);
  window.addEventListener('map-view-change', scheduleRender);
  image.addEventListener('load', scheduleRender);
  updateTools();
  updateUndo();
  function applyCountryBatch({ revision, countries, changes }, label) {
    return enqueue(async () => {
      await ready();
      if (revision !== paintRevision) throw new Error(label === '导入国家' ? '地图已更新，请重新打开国家预设。' : '地图已更新，请根据当前地图重新生成草案。');
      window.MapAppearance.validate(window.MapAppearance.capture(), countries);
      const before = window.CountryStore.list();
      if (changes.some(([id, owner]) => locks.has(owners[id]) || locks.has(owner))) throw new Error('操作涉及已锁定国家，请先解除锁定。');
      const previousOwners = changes.map(([id]) => [id, owners[id] || null]);
      const changedCountries = JSON.stringify(before) !== JSON.stringify(countries);
      if (!changedCountries && !changes.length) return;
      for (const [id, owner] of changes) owners[id] = owner;
      remember({ label, changes: previousOwners, countries: changedCountries ? before : undefined });
      if (changedCountries) window.CountryStore.restore(countries);
      else persist();
      status.textContent = label === '导入国家'
        ? `已导入 ${countries.length - before.length} 个国家，更新 ${changes.length} 个地块`
        : `已应用 AI 草案，更新 ${changes.length} 个地块`;
    });
  }
  window.MapPainting = {
    brush: currentBrush, targets, blocked, ready,
    locked: () => [...locks],
    setLocked: ids => { locks = new Set(ids); paintRevision++; window.dispatchEvent(new Event('project-edited')); },
    rememberLabels: annotations => remember({ label: '调整标注', annotations }),
    applyPlots: (ids, brush) => enqueue(() => paint(ids, brush)),
    ownerOf: id => owners[id] || null,
    displayOwners: () => ({ ...renderOwners(MapAppearance.capture().vassalDepth) }),
    revision: () => paintRevision,
    applyAIDraft: draft => applyCountryBatch(draft, 'AI 编辑地图'),
    importCountries: draft => applyCountryBatch(draft, '导入国家'),
    locationAtPoint: async point => {
      const pixel = getPixel(point); if (!pixel) return null;
      const metadata = await ready(), id = await locationAt(pixel, metadata);
      return { ...pixel, id, kind: window.MapDesignerData.paintMeta.kinds[id], name: metadata.locations[id]?.[1] || '' };
    },
    whenIdle: async () => { await operationQueue; },
    redraw: scheduleRender,
    waitForRender: async () => {
      const start = performance.now();
      while (layer.dataset.rendered !== 'true' || pendingOperations > 0) {
        if (layer.dataset.rendered === 'error') throw new Error('领土画面尚未正确加载。');
        if (performance.now() - start > 30000) throw new Error('等待地图绘制超时，请重试。');
        await new Promise(resolve => setTimeout(resolve, 20));
      }
    },
    capture: () => ({
      ...(locks.size ? { locked: CountryStore.list().map(c => c.id).filter(id => locks.has(id)) } : {}),
      owners: { ...owners }, wastelandEnabled: allowWasteland,
      mode, selectedCountry: window.CountryStore.selected()
    }),
    restore: async state => {
      await operationQueue;
      await ready();
      owners = { ...state.owners };
      allowWasteland = state.wastelandEnabled;
      history.length = future.length = 0; historyChanges = 0;
      locks = new Set(state.locked || []);
      window.dispatchEvent(new Event('editor-reset'));
      window.CountryStore.select(state.mode === 'paint' ? state.selectedCountry : null);
      mode = state.mode === 'erase' ? 'erase' : state.mode === 'paint' && window.CountryStore.selected() ? 'paint' : 'pan';
      updateTools(); updateUndo(); persist(); scheduleRender();
    }
  };
  ready().then(scheduleRender).catch(() => { status.textContent = '地图显示加载失败，请刷新重试。'; });
})();
