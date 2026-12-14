(() => {
  const byId = id => document.getElementById(id);
  const dialog = byId('ai-edit-preview');
  const focus = byId('ai-edit-focus');
  const canvas = byId('ai-edit-canvas');
  const list = byId('ai-edit-change-list');
  const status = byId('ai-edit-status');
  const warnings = byId('ai-edit-warnings');
  const apply = byId('apply-ai-edit');
  let plan, onApplied, ranges, revision = 0, applying = false;

  const name = country => window.CountryStore.fullName(country) || '未命名国家';
  const placeName = id => window.MapDesignerData.meta.locations[id]?.[1] || '未命名地块';
  const paragraph = (parent, text, className) => {
    const line = document.createElement('p');
    if (className) line.className = className;
    line.textContent = text;
    parent.append(line);
  };

  function renderDetails() {
    byId('ai-edit-preview-summary').textContent = `${plan.summary} · ${plan.changes.length} 个地块改动`;
    const assumptions = byId('ai-edit-assumptions');
    const usesModern = plan.reviewed.some(entry => entry.records.some(record =>
      record.place.levelKey === 'modern' || record.exclusions.some(place => place.levelKey === 'modern')));
    const notes = [...plan.assumptions];
    if (usesModern) notes.push('草案采用了现代国界参照作为近似，仅包含底图中归属明确的单国陆地地块。');
    assumptions.hidden = !notes.length;
    assumptions.open = true;
    byId('ai-edit-assumptions-list').replaceChildren(...notes.map(note => {
      const item = document.createElement('li');
      item.textContent = note;
      return item;
    }));
    const priorCountries = new Map(plan.before.countries.map(country => [country.id, country]));
    ranges = [{ ids: new Set(plan.changes.map(([id]) => id)), capitals: [] }];
    focus.replaceChildren(new Option('全部改动', '0'));
    list.replaceChildren();
    const groups = new Map();
    for (const entry of plan.reviewed) {
      const range = { ids: new Set(), capitals: [] };
      ranges.push(range);
      focus.add(new Option(name(entry.country), String(ranges.length - 1)));
      groups.set(entry.country.id, range);
      const card = document.createElement('article');
      const title = document.createElement('h3');
      const swatch = document.createElement('span');
      swatch.className = 'ai-edit-swatch';
      swatch.style.backgroundColor = entry.country.color;
      title.append(swatch, name(entry.country));
      card.append(title);
      const { before, country, capital, records } = entry;
      if (!before) paragraph(card, '新建国家');
      else if (name(before) !== name(country) || before.name !== country.name || before.countryType !== country.countryType) {
        paragraph(card, `名称 ${before.name || '未命名'}${before.countryType ? ` · ${before.countryType}` : ''} → ${country.name}${country.countryType ? ` · ${country.countryType}` : ''}`);
      }
      if (before && before.color !== country.color) paragraph(card, `颜色 ${before.color} → ${country.color}`);
      if ((before?.description || '') !== country.description) {
        const details = document.createElement('details');
        const label = document.createElement('summary');
        label.textContent = '国家介绍';
        details.append(label);
        if (before?.description) paragraph(details, `原介绍：${before.description}`);
        paragraph(details, country.description ? `新介绍：${country.description}` : '清空介绍');
        card.append(details);
      }
      if (capital) {
        paragraph(card, `首都 ${before?.capital ? `${placeName(before.capital.locationId)} → ` : ''}${capital.name}`);
        range.capitals.push(country.capital);
        range.ids.add(capital.id);
        ranges[0].capitals.push(country.capital);
        ranges[0].ids.add(capital.id);
      }
      for (const { place, from, exclusions, changed, skipped, kept } of records) {
        for (const id of changed) range.ids.add(id);
        const label = [...place.parentNames.slice(-2), `${place.name}（${place.level}）`].join(' › ');
        paragraph(card, `${label} · ${from ? `从${name(from)}移交` : '新着色'} ${changed.size} 块${kept ? `，本国已有 ${kept} 块` : ''}`);
        if (exclusions.length) paragraph(card, `排除 ${exclusions.map(place => `${place.name}（${place.level}）`).join('、')}`);
        if (skipped.size) {
          const skippedText = [...skipped].map(([owner, count]) => `${priorCountries.has(owner) ? name(priorCountries.get(owner)) : '未着色'} ${count} 块`).join('、');
          paragraph(card, `跳过 ${skippedText}`, 'ai-edit-skipped');
        }
      }
      if (before && card.childElementCount === 1) paragraph(card, '国家资料无改动');
      list.append(card);
    }
    const missing = new Set([...groups].filter(([, range]) => !range.ids.size).map(([id]) => id));
    for (const [id, owner] of Object.entries(plan.owners)) {
      if (missing.has(owner)) groups.get(owner).ids.add(Number(id));
    }
    if (!ranges[0].ids.size) {
      for (const range of ranges.slice(1)) for (const id of range.ids) ranges[0].ids.add(id);
    }
    const alerts = [];
    if (plan.reviewed.some(entry => entry.records.some(record => record.skipped.size))) alerts.push('草案已跳过一部分地块，详情见各国条目。');
    if (plan.lostCapitals.length) alerts.push(`领土移交后，${plan.lostCapitals.map(name).join('、')}的原首都将失效。`);
    warnings.textContent = alerts.join(' ');
    warnings.hidden = !alerts.length;
  }

  function rangeBounds(ids, data) {
    let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
    for (const id of ids) {
      const box = data.locationsById.get(id)?.box;
      if (!box) continue;
      left = Math.min(left, box[0]);
      top = Math.min(top, box[1]);
      right = Math.max(right, box[2]);
      bottom = Math.max(bottom, box[3]);
    }
    return Number.isFinite(left) ? [left, top, right, bottom] : [0, 0, data.width, data.height];
  }

  async function renderPreview() {
    if (!dialog.open || applying) return;
    const request = ++revision;
    const current = plan;
    const range = ranges[Number(focus.value)];
    apply.disabled = true;
    canvas.dataset.ready = 'false';
    status.textContent = '正在绘制预览…';
    try {
      const data = await window.VectorMap.ready();
      if (request !== revision || !dialog.open) return;
      const width = canvas.clientWidth, height = canvas.clientHeight;
      const ratio = Math.min(devicePixelRatio || 1, 2);
      const [left, top, right, bottom] = rangeBounds(range.ids, data);
      const scale = Math.min((width - 28) / Math.max(32, right - left), (height - 28) / Math.max(32, bottom - top), 4);
      const offsetX = (width - (left + right) * scale) / 2;
      const offsetY = (height - (top + bottom) * scale) / 2;
      const frame = {
        width, height, ratio, scale, offsetX, offsetY, owners: current.owners,
        countries: window.CountryStore.displayColors(current.countries), level: 'none',
        colors: { ...window.MapAppearance.capture(), style: 'classic' }
      };
      const buffer = new OffscreenCanvas(Math.ceil(width * ratio), Math.ceil(height * ratio));
      const context = buffer.getContext('2d');
      await window.VectorMap.render(context, frame);
      if (request !== revision || !dialog.open) return;
      await window.VectorMap.highlightChanges(context, frame, current.changes, current.before.owners);
      if (request !== revision || !dialog.open) return;
      context.setTransform(ratio, 0, 0, ratio, 0, 0);
      context.font = '20px sans-serif';
      context.textAlign = 'center';
      context.textBaseline = 'middle';
      context.lineWidth = 3;
      context.strokeStyle = '#ffffff';
      context.fillStyle = '#51350a';
      for (const capital of range.capitals) {
        const x = capital.x * scale + offsetX, y = capital.y * scale + offsetY;
        context.strokeText('★', x, y);
        context.fillText('★', x, y);
      }
      canvas.width = buffer.width;
      canvas.height = buffer.height;
      canvas.getContext('2d').drawImage(buffer, 0, 0);
      canvas.dataset.ready = 'true';
      const stale = current.before.revision !== window.MapPainting.revision();
      status.textContent = stale ? '地图已更新，请重新生成草案。' : '';
      apply.disabled = stale;
    } catch {
      if (request === revision && dialog.open) status.textContent = '无法生成预览。请返回对话后再试。';
    }
  }

  function close() {
    revision++;
    if (dialog.open) dialog.close();
    plan = null;
    ranges = onApplied = null;
  }
  focus.addEventListener('change', renderPreview);
  new ResizeObserver(() => { if (dialog.open) renderPreview(); }).observe(canvas);
  byId('close-ai-edit-preview').addEventListener('click', close);
  byId('cancel-ai-edit-preview').addEventListener('click', close);
  dialog.addEventListener('cancel', event => {
    event.preventDefault();
    if (!applying) close();
  });
  apply.addEventListener('click', async () => {
    if (applying || !plan) return;
    const current = plan;
    const complete = onApplied;
    applying = true;
    apply.disabled = focus.disabled = true;
    byId('close-ai-edit-preview').disabled = byId('cancel-ai-edit-preview').disabled = true;
    status.textContent = '正在应用改动…';
    try {
      await window.MapPainting.applyAIDraft({ revision: current.before.revision, countries: current.countries, changes: current.changes });
      if (plan !== current) return;
      close();
      complete();
    } catch (error) {
      status.textContent = error.message;
      apply.disabled = !plan || plan.before.revision !== window.MapPainting.revision();
    } finally {
      applying = focus.disabled = false;
      byId('close-ai-edit-preview').disabled = byId('cancel-ai-edit-preview').disabled = false;
    }
  });

  window.AIEditPreview = {
    open: (draft, applied) => {
      plan = draft;
      onApplied = applied;
      renderDetails();
      dialog.showModal();
      renderPreview();
    },
    close
  };
})();
