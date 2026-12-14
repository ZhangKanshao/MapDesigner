(() => {
  const brightnessInput = document.getElementById('texture-brightness');
  const defaultBrightness = Number(brightnessInput.defaultValue);
  const defaults = { water: '#b9dfee', wasteland: '#dedede', fineBorder: '#969696', coarseBorder: '#555555', countryBorder: '#000000', groupBorderOpacity: 75, vassalColorMode: 'lighter', vassalDepth: null, tributariesAsVassals: false, style: 'classic',
    textureBrightness: defaultBrightness,
  };
  const labels = { water: '水域颜色', wasteland: '荒地颜色', fineBorder: '细粒度边界颜色', coarseBorder: '粗粒度边界颜色', countryBorder: '国家边界颜色' };
  const storageKey = `mapdesigner.${window.MapTemplate.key}.appearance.v1`;
  const reserved = new Map();
  let colors = { ...defaults };
  let previewBrightness;
  const sources = new Map(), urls = new Map();
  function validate(value = defaults, countries = [], template = window.MapTemplate) {
    if (!value || typeof value !== 'object') throw new Error('地图颜色设置无效。');
    value = { countryBorder: defaults.countryBorder, ...value };
    const result = {};
    for (const key of Object.keys(labels)) {
      if (typeof value[key] !== 'string' || !/^#[0-9a-f]{6}$/i.test(value[key])) throw new Error(`${labels[key]}无效，请使用 #RRGGBB。`);
      result[key] = value[key].toLowerCase();
      if (countries.some(country => country?.color?.toLowerCase() === result[key])) throw new Error(`${labels[key]}不能与现有国家颜色相同。`);
    }
    result.groupBorderOpacity = value.groupBorderOpacity === undefined ? defaults.groupBorderOpacity : value.groupBorderOpacity;
    if (!Number.isInteger(result.groupBorderOpacity) || result.groupBorderOpacity < 0 || result.groupBorderOpacity > 100) {
      throw new Error('集团边界不透明度须为 0 到 100 的整数。');
    }
    result.vassalColorMode = value.vassalColorMode ?? defaults.vassalColorMode;
    if (!['free', 'same', 'lighter'].includes(result.vassalColorMode)) throw new Error('附庸着色设置无效。');
    result.tributariesAsVassals = value.tributariesAsVassals ?? defaults.tributariesAsVassals;
    if (typeof result.tributariesAsVassals !== 'boolean') throw new Error('朝贡国显示设置无效。');
    result.vassalDepth = value.vassalDepth ?? defaults.vassalDepth;
    if (result.vassalDepth !== null && (!Number.isInteger(result.vassalDepth) || result.vassalDepth < 0 || result.vassalDepth >= 10000)) {
      throw new Error('附庸显示层级无效。');
    }
    const style = value.style ?? defaults.style;
    result.style = style === 'paper' || style === 'copper' ? 'classic'
      : style === 'bathymetry' && template.game === 'eu5' ? 'terrain'
      : style === 'eu5-game-texture' ? window.MapStyles.gameStyle : style;
    if (!window.MapStyles.valid(result.style)) throw new Error('地图风格设置无效。');
    const brightness = value.textureBrightness ?? defaultBrightness;
    if (!Number.isInteger(brightness) || brightness < Number(brightnessInput.min) || brightness > Number(brightnessInput.max)
      || (brightness - Number(brightnessInput.min)) % Number(brightnessInput.step) !== 0) {
      throw new Error('纹理亮度须为 50% 到 200%，以 5% 为步长。');
    }
    result.textureBrightness = brightness;
    return result;
  }
  try { const saved = localStorage.getItem(storageKey); if (saved) colors = validate(JSON.parse(saved)); } catch {}
  function updateReservedAndLegend() {
    reserved.clear();
    const reservedLabels = { water: '海洋 / 河流', wasteland: '荒地', fineBorder: '地块边界', coarseBorder: '行政区划边界', countryBorder: '国家边界' };
    for (const key of Object.keys(labels)) reserved.set(colors[key], reservedLabels[key]);
    for (const [selector, key] of [['.legend .water','water'],['.legend .wasteland','wasteland'],['.legend .boundary','fineBorder'],['.legend .admin-boundary','coarseBorder']]) document.querySelector(selector).style.backgroundColor = colors[key];
  }
  function restore(value = defaults) {
    const previous = colors;
    colors = validate(value); updateReservedAndLegend();
    try { localStorage.setItem(storageKey, JSON.stringify(colors)); } catch {}
    if (previous.vassalDepth !== colors.vassalDepth || previous.tributariesAsVassals !== colors.tributariesAsVassals) {
      window.dispatchEvent(new Event('vassal-depth-changed'));
    }
    window.CountryStore?.refresh();
  }
  async function applyAppearance(value, previous) {
    if (Object.keys(value).every(key => value[key] === previous[key])) return;
    if (value.style !== previous.style) await window.MapStyles.load(value.style, { requireLocal: true });
    restore(value);
    const rasterColors = ['water', 'wasteland', 'fineBorder', 'coarseBorder'];
    if (rasterColors.some(key => value[key] !== previous[key]) && !await loadAdminMap(adminLevel.value)) {
      throw new Error('地图颜色加载失败。');
    }
    updateBoundaryControls();
    window.MapPainting.redraw();
    await window.MapPainting.waitForRender();
  }
  updateReservedAndLegend();
  const crcTable = Uint32Array.from({ length: 256 }, (_, value) => {
    for (let bit = 0; bit < 8; bit++) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
    return value >>> 0;
  });
  function crc32(bytes, start, end) {
    let crc = 0xffffffff;
    for (let i = start; i < end; i++) crc = crcTable[(crc ^ bytes[i]) & 255] ^ (crc >>> 8);
    return (crc ^ 0xffffffff) >>> 0;
  }
  function sourceBytes(filename) {
    if (!sources.has(filename)) {
      const promise = new Promise((resolve, reject) => {
        const script = document.createElement('script');
        script.src = new URL(`${window.MapTemplate.assetRoot}/palette/${filename.replace(/\.png$/, '.js')}`, document.baseURI).href;
        script.onload = () => {
          try {
            const binary = atob(window.MapPaletteSources[filename]);
            const bytes = Uint8Array.from(binary, ch => ch.charCodeAt(0));
            delete window.MapPaletteSources[filename]; script.remove(); resolve(bytes);
          } catch (error) { sources.delete(filename); script.remove(); reject(error); }
        };
        script.onerror = () => { sources.delete(filename); script.remove(); reject(new Error('地图调色资源加载失败。')); };
        document.head.append(script);
      });
      sources.set(filename, promise);
    }
    return sources.get(filename);
  }
  async function load(filename, originalURL) {
    const palette = Object.fromEntries(Object.keys(labels).map(key => [key, colors[key]]));
    const hasCoarseBorder = filename !== 'basemap.png' && filename !== 'basemap-no-borders.png';
    if (['water','wasteland','fineBorder'].every(key => palette[key] === defaults[key]) && (!hasCoarseBorder || palette.coarseBorder === '#000000')) return loadMapAsset(originalURL);
    const key = JSON.stringify([filename, palette]);
    if (urls.has(key)) return loadMapAsset(urls.get(key));
    const bytes = (await sourceBytes(filename)).slice();
    const view = new DataView(bytes.buffer);
    let found = false;
    for (let offset = 8; offset + 12 <= bytes.length;) {
      const length = view.getUint32(offset);
      if (String.fromCharCode(...bytes.subarray(offset + 4, offset + 8)) === 'PLTE') {
        if (length < 15) throw new Error('地图调色板无效。');
        for (const [index, name] of [[1,'water'],[2,'wasteland'],[3,'fineBorder'],[4,'coarseBorder']]) {
          const color = palette[name];
          for (let channel = 0; channel < 3; channel++) bytes[offset + 8 + index * 3 + channel] = parseInt(color.slice(1 + channel * 2, 3 + channel * 2), 16);
        }
        view.setUint32(offset + 8 + length, crc32(bytes, offset + 4, offset + 8 + length)); found = true; break;
      }
      offset += length + 12;
    }
    if (!found) throw new Error('底图不支持调色。');
    const url = URL.createObjectURL(new Blob([bytes], { type: 'image/png' }));
    try {
      const result = await loadMapAsset(url); urls.set(key, url);
      while (urls.size > 2) { const oldest = urls.keys().next().value; URL.revokeObjectURL(urls.get(oldest)); urls.delete(oldest); }
      return result;
    } catch (error) { URL.revokeObjectURL(url); throw error; }
  }
  const dialog = document.getElementById('map-settings-dialog');
  const form = document.getElementById('map-settings-form');
  const status = document.getElementById('map-settings-status');
  const styleInput = document.getElementById('map-style');
  const brightnessRow = document.getElementById('texture-brightness-row');
  const brightnessValue = document.getElementById('texture-brightness-value');
  function setBrightnessPreview(value) {
    if (previewBrightness === value) return;
    previewBrightness = value;
    window.MapPainting.redraw();
  }
  function updateBrightnessControl() {
    const gameStyleSelected = styleInput.value === window.MapStyles.gameStyle;
    const brightness = brightnessInput.valueAsNumber;
    brightnessRow.hidden = !gameStyleSelected;
    brightnessValue.value = `${brightnessInput.value}%`;
    const previewing = gameStyleSelected && colors.style === styleInput.value && brightness !== colors.textureBrightness;
    setBrightnessPreview(previewing ? brightness : undefined);
  }
  styleInput.addEventListener('change', updateBrightnessControl);
  brightnessInput.addEventListener('input', updateBrightnessControl);
  const groupOpacityInput = document.getElementById('group-border-opacity');
  const groupOpacityValue = document.getElementById('group-border-opacity-value');
  function updateGroupOpacityValue() { groupOpacityValue.value = `${groupOpacityInput.value}%`; }
  groupOpacityInput.addEventListener('input', updateGroupOpacityValue);
  styleInput.replaceChildren(...Object.entries(window.MapStyles.options()).map(([value, label]) => new Option(label, value)));
  let working = false;
  for (const [key, label] of Object.entries(labels)) {
    const row = document.createElement('div'); row.className = 'map-color-row';
    const name = document.createElement('label'); name.htmlFor = `map-color-${key}`; name.textContent = label;
    const controls = document.createElement('div'); controls.className = 'map-color-controls';
    const swatch = document.createElement('input'); swatch.type = 'color'; swatch.id = `map-color-${key}`; swatch.setAttribute('aria-label', `选择${label}`);
    const text = document.createElement('input'); text.type = 'text'; text.id = `map-color-hex-${key}`; text.maxLength = 7; text.setAttribute('aria-label', `${label}十六进制值`);
    swatch.addEventListener('input', () => { text.value = swatch.value; });
    text.addEventListener('input', () => { if (/^#[0-9a-f]{6}$/i.test(text.value)) swatch.value = text.value; });
    controls.append(swatch, text); row.append(name, controls); document.getElementById('map-color-fields').append(row);
  }
  const depthInput = document.getElementById('vassal-depth');
  const tributeToggle = document.getElementById('tributaries-as-vassals');
  const includeTributaries = () => tributeToggle.getAttribute('aria-checked') === 'true';
  tributeToggle.addEventListener('click', () => {
    tributeToggle.setAttribute('aria-checked', String(!includeTributaries()));
    fillDepth(depthInput.value === '' ? null : Number(depthInput.value));
  });
  function fillDepth(limit) {
    const levels = document.createDocumentFragment();
    levels.append(new Option('显示全部', ''), new Option('仅显示最高宗主国', '0'));
    const deepest = Math.max(1, window.CountryStore.maxDepth(includeTributaries()), limit ?? 0);
    for (let depth = 1; depth <= deepest; depth++) {
      levels.append(new Option('显示至第 ' + depth + ' 级附庸', String(depth)));
    }
    depthInput.replaceChildren(levels);
    depthInput.value = limit ?? '';
  }
  function fill(value) {
    tributeToggle.setAttribute('aria-checked', String(value.tributariesAsVassals));
    fillDepth(value.vassalDepth);
    styleInput.value = value.style;
    brightnessInput.value = value.textureBrightness ?? defaultBrightness;
    updateBrightnessControl();
    groupOpacityInput.value = value.groupBorderOpacity;
    updateGroupOpacityValue();
    document.getElementById('vassal-color-mode').value = value.vassalColorMode;
    for (const key of Object.keys(labels)) {
      document.getElementById(`map-color-${key}`).value = value[key];
      document.getElementById(`map-color-hex-${key}`).value = value[key];
    }
  }
  document.getElementById('open-map-settings').addEventListener('click', () => { stopMapDrag(); fill(colors); window.CountryLabels.fillSettings(); status.textContent = ''; dialog.showModal(); });
  document.getElementById('close-map-settings').addEventListener('click', () => { if (!working) dialog.close(); });
  document.getElementById('reset-map-settings').addEventListener('click', () => saveColors(true));
  dialog.addEventListener('cancel', event => { if (working) event.preventDefault(); });
  dialog.addEventListener('close', () => setBrightnessPreview(undefined));
  async function saveColors(reset = false) {
    if (working) return;
    const before = { ...colors }, beforeLabels = window.CountryLabels.capture();
    if (reset) { fill(defaults); window.CountryLabels.fillSettings(window.CountryLabels.defaults()); }
    working = true; for (const control of form.querySelectorAll('button,input,select')) control.disabled = true;
    try {
      const next = Object.fromEntries(Object.keys(labels).map(key => [key, document.getElementById(`map-color-hex-${key}`).value.trim()]));
      next.groupBorderOpacity = Number(groupOpacityInput.value);
      next.tributariesAsVassals = includeTributaries();
      next.vassalDepth = depthInput.value === '' ? null : Number(depthInput.value);
      next.vassalColorMode = document.getElementById('vassal-color-mode').value;
      next.style = styleInput.value;
      next.textureBrightness = brightnessInput.valueAsNumber;
      const validated = validate(next, window.CountryStore.list());
      const nextLabels = reset ? window.CountryLabels.defaults() : window.CountryLabels.readSettings();
      status.textContent = '正在应用地图风格…';
      window.CountryLabels.restore(nextLabels);
      setBrightnessPreview(undefined);
      await applyAppearance(validated, before);
      await window.CountryLabels.waitForRender();
      window.dispatchEvent(new Event('project-edited'));
      status.textContent = reset ? '当前地图已恢复默认设置并保存。' : '设置已保存至当前地图，保存 snapshot 后可随文件恢复。';
    } catch (error) {
      window.CountryLabels.restore(beforeLabels);
      try { await applyAppearance(before, colors); } catch {}
      status.textContent = `保存失败：${error.message}`;
    } finally { working = false; for (const control of form.querySelectorAll('button,input,select')) control.disabled = false; }
  }
  form.addEventListener('submit', event => { event.preventDefault(); saveColors(); });
  window.MapAppearance = {
    defaults: () => ({ ...defaults }),
    capture: () => ({ ...colors }),
    renderColors: () => previewBrightness === undefined ? { ...colors } : { ...colors, textureBrightness: previewBrightness },
    validate, restore, reservedColors: () => reserved, load,
  };
})();
