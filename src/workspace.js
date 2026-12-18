(() => {
  const $ = id => document.getElementById(id);
  const resume = $('resume-project'), status = $('draft-status');
  const store = 'drafts';
  let active = false, loading = false, dirty = false, key, title = '', lastView, seq = 0;
  let drafts = [], write = Promise.resolve();
  const database = new Promise((resolve, reject) => {
    const request = indexedDB.open('mapdesigner-workspace', 1);
    request.onupgradeneeded = () => request.result.createObjectStore(store, { keyPath: 'key' });
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  async function transact(action) {
    const db = await database;
    return new Promise((resolve, reject) => {
      const tx = db.transaction(store, 'readwrite');
      const request = action(tx.objectStore(store));
      tx.oncomplete = () => resolve(request.result);
      tx.onabort = () => reject(tx.error);
    });
  }
  function showResume() {
    resume.hidden = !active && !drafts.length;
    resume.querySelector('p').textContent = active ? title + ' · ' + MapTemplate.label : drafts[0]?.caption || drafts[0]?.title || '';
    $('project-title').textContent = title;
    $('project-title').title = title;
    for (const row of document.querySelectorAll('.draft-row')) row.remove();
    const section = $('draft-list');
    for (const item of drafts.filter(d => d.key !== key)) {
      const row = document.createElement('div');
      row.className = 'draft-row';
      const open = document.createElement('button'), remove = document.createElement('button');
      open.className = remove.className = 'map-tool-button';
      open.textContent = (item.caption || item.title) + ' · ' + new Date(item.time).toLocaleString();
      open.onclick = () => recover(item);
      remove.textContent = '删除恢复稿';
      remove.onclick = async () => {
        if (!confirm('删除此本地恢复稿？正式快照将保留。')) return;
        await transact(s => s.delete(item.key));
        await refresh();
      };
      row.append(open, remove);
      section.append(row);
    }
    section.hidden = !section.children.length;
  }
  async function refresh() {
    drafts = (await transact(s => s.getAll())).sort((a,b) => b.time-a.time);
    showResume();
  }
  function failure() {
    status.textContent = '恢复稿保存失败，请手动保存';
    $('project-open-status').textContent = '本地恢复稿不可用，请先手动保存快照。';
  }
  async function recover(item) {
    if (!item || !await guard()) return;
    try {
      await MapProject.openText(JSON.stringify(item.data), { source: { recoveryKey: item.key } });
      $('load-dialog').close();
    } catch (error) { $('project-open-status').textContent = error.message; $('snapshot-library-status').textContent = error.message; }
  }
  resume.onclick = () => {
    if (active) location.hash = 'map';
    else recover(drafts[0]);
  };
  function view() {
    if (!$('map').hidden && image.naturalWidth && !restoringMapView && image.clientWidth) lastView = MapView.capture();
    return lastView;
  }
  function edited() {
    if (!active || loading) return;
    dirty = true;
    const expected = ++seq;
    status.textContent = '正在保存恢复稿…';
    write = write.catch(() => {}).then(async () => {
      await MapPainting.whenIdle();
      if (expected !== seq || !dirty || loading) return;
      const data = MapProject.snapshot(title, view());
      if (!data.view) throw Error('地图尚未就绪');
      await transact(s => s.put({ key, title, caption:title+' · '+ MapTemplate.label, time: Date.now(), data }));
      if (expected === seq) status.textContent = '恢复稿已保存';
    });
    write.catch(failure);
  }
  function opened(name, recoveryKey) {
    active = true; dirty = Boolean(recoveryKey); key = recoveryKey || crypto.randomUUID();
    title = name || '未命名地图';
    lastView = MapView.capture();
    status.textContent = recoveryKey ? '已恢复 · 请另存快照' : '';
    showResume();
    refresh().catch(failure);
  }
  async function saved(name) {
    ++seq;
    dirty = false;
    title = name;
    const previous = key;
    key = crypto.randomUUID();
    status.textContent = '快照已保存';
    showResume();
    try { if (previous) await transact(s => s.delete(previous)); await refresh(); } catch { failure(); }
  }
  async function guard() {
    if (!dirty) return true;
    const dialog = $('replace-project');
    dialog.returnValue = 'cancel';
    dialog.showModal();
    const result = await new Promise(resolve => dialog.addEventListener('close', () => resolve(dialog.returnValue), { once:true }));
    if (result !== 'discard' && result !== 'keep') return false;
    clearTimeout(timer);
    if (result === 'keep') {
      try { await write; return true; } catch { failure(); return false; }
    }
    // Cancel queued autosaves and let any in-flight write finish before deleting this draft.
    const discarded = key;
    ++seq;
    dirty = false;
    try {
      await write.catch(() => {});
      await transact(s => s.delete(discarded));
      drafts = drafts.filter(item => item.key !== discarded);
      status.textContent = '';
      showResume();
      return true;
    } catch {
      dirty = true;
      status.textContent = '未能删除恢复稿，请重试';
      return false;
    }
  }
  for (const id of ['choose-eu5','choose-eu4','choose-hoi4','choose-vic3','create-ck3-map','load-selected-snapshot']) {
    const button = $(id);
    let allowed = false;
    button.addEventListener('click', async event => {
      if (!dirty || allowed) return;
      event.stopImmediatePropagation(); event.preventDefault();
      if (await guard()) {
        allowed = true;
        try { button.click(); } finally { allowed = false; }
      } else if (location.hash === '#map') $('ck3-date-dialog').close();
    }, true);
  }
  function tool() {
    const brush = MapPainting.brush(), country = CountryStore.list().find(c => c.id === brush.country);
    $('active-tool').textContent = CountryCapitals.selected() ? '指定首都' :
      brush.mode === 'erase' ? '擦除' :
      country ? '当前画笔　' + (CountryStore.fullName(country) || '未命名') : '单击查看国家';
    $('active-tool').classList.toggle('has-brush', brush.mode === 'paint' && !CountryCapitals.selected());
  }
  for (const name of ['country-selection','capital-mode-change','territories-changed','editor-reset']) window.addEventListener(name, tool);
  $('erase-map').addEventListener('click', tool);
  for (const name of ['territories-changed','group-labels-changed','project-edited']) window.addEventListener(name, edited);
  $('ai-prompt-select').addEventListener('change', edited);
  let timer;
  function moved() {
    if (!active || loading || restoringMapView || $('map').hidden) return;
    view();
    clearTimeout(timer);
    if (dirty) timer = setTimeout(edited, 450);
  }
  window.addEventListener('map-view-change', moved);
  viewport.addEventListener('scroll', moved);
  $('focus-map').onclick = () => {
    const focus = $('map').classList.toggle('focus-mode');
    $('focus-map').querySelector('span').textContent = focus ? '退出专注' : '专注';
  };
  window.addEventListener('keydown', e => {
    if (e.key === 'F8' && !$('map').hidden && !document.querySelector('dialog[open]')) $('focus-map').click();
  });
  window.Workspace = {
    opened, saved, edited, guard,
    renamed(name) { title = name; showResume(); if (dirty) edited(); },
    loading(value) { loading = value; clearTimeout(timer); },
  };
  refresh().catch(failure);
})();
