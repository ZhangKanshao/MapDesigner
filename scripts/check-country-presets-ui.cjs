const assert = require('node:assert/strict');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const fs = require('node:fs');
const url = require('node:url').pathToFileURL(require('node:path').resolve('index.html')).href;

(async () => {
  const browser = await chromium.launch({ channel: 'msedge', headless: true });
  const page = await browser.newPage({ viewport: { width: 1150, height: 680 } });
  const errors = [];
  page.on('pageerror', error => { errors.push(error.message); console.error(error); });
  page.setDefaultTimeout(7000);
  const click = id => page.click('#' + id);
  const state = () => page.evaluate(() => ({ countries: CountryStore.list(), owners: MapPainting.capture().owners }));
  const open = async () => {
    await click('open-country-presets');
    await page.waitForSelector('#country-presets[open]:not([inert])');
  };
  const checkTools = async (level, boundaries) => {
    assert.equal(await page.evaluate(() => document.activeElement.id), 'map-viewport');
    for (const [id, value] of [['admin-level', level], ['toggle-boundaries', boundaries]]) {
      await click(id);
      await page.locator('#' + id + ' option[value="' + value + '"]').click();
      await page.waitForFunction(([id, value]) => !mapLoading &&
        (id === 'admin-level' ? loadedAdminLevel : loadedBoundaryDisplay) === value, [id, value]);
    }
  };
  const upload = async data => {
    await page.setInputFiles('#preset-file', { name: 'test.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(data)) });
    await page.waitForSelector('#country-presets[open]:not([inert]) #preset-status:visible');
    return page.textContent('#preset-status');
  };
  try {
    await page.goto(url);
    const raw = fs.readFileSync('assets/maps/scenarios/eu5-1337.js', 'utf8');
    const { map, countries, owners } = JSON.parse(raw.slice(raw.indexOf('{'), raw.lastIndexOf('}') + 1));
    const selected = countries.filter(c => ['ENG', 'WLS', 'LAN'].includes(c.id));
    selected[0].countryType = '王国';
    selected[0].description = '资料测试';
    selected[2].tributary = true;
    const plots = Object.fromEntries(Object.entries(owners).filter(([, id]) => selected.some(c => c.id === id)));
    const snapshot = {
      format: 'MapDesignerSnapshot', formatVersion: 1, name: '预设测试', map, countries: selected,
      painting: { owners: plots, mode: 'pan', selectedCountry: null, wastelandEnabled: true },
      view: { zoom: 100, adminLevel: 'location', boundariesHidden: false, center: { x: .5, y: .5 } }
    };
    const load = data => page.evaluate(text => MapProject.openText(text), JSON.stringify(data));
    await load(snapshot);
    await open();
    await page.fill('#preset-search', '威尔士');
    await click('preset-all');
    await page.fill('#preset-search', '');
    assert.equal(await page.locator('.preset-row :checked').count(), 1);
    await click('preset-all');
    await click('preset-apply');
    await page.waitForSelector('#preset-remove:visible');
    await page.locator('.preset-row button').first().click();
    await page.fill('.preset-row input[type=text]', '英格兰 1337');
    await page.press('.preset-row input[type=text]', 'Enter');
    await page.waitForSelector('.preset-name:text("英格兰 1337")');
    fs.mkdirSync('.cache', { recursive: true });
    await page.locator('#country-presets').screenshot({ path: '.cache/country-presets.png' });
    const download = page.waitForEvent('download');
    await click('preset-export');
    const data = JSON.parse(fs.readFileSync(await (await download).path(), 'utf8'));
    assert.equal(data.entries.length, 3);
    assert.equal(data.entries[0].alias, '英格兰 1337');
    assert.ok(!data.aiChat && !data.view);
    await click('preset-remove');
    await click('preset-confirm-action');
    await page.waitForSelector('#preset-list p');
    assert.match(await upload({ ...data, map: { ...map, id: 'eu4' } }), /不匹配/);
    const bad = structuredClone(data);
    bad.entries[2].plots.push(9999999);
    assert.match(await upload(bad), /无效/);
    assert.equal(await page.locator('.preset-row').count(), 0);
    assert.match(await upload(data), /已保存 3/);
    await click('close-presets');
    await page.reload();
    await load({ ...snapshot, countries: [], painting: { ...snapshot.painting, owners: {} } });
    await open();
    await click('preset-all');
    await click('preset-apply');
    await page.waitForSelector('#country-presets', { state: 'hidden' });
    await checkTools('province', 'plots');
    const next = await state();
    const [eng, wls, lan] = next.countries;
    assert.equal(eng.name, '英格兰');
    assert.equal(eng.countryType, '王国');
    assert.equal(eng.description, '资料测试');
    assert.deepEqual(eng.capital, selected[0].capital);
    assert.notEqual(eng.id, 'ENG');
    assert.equal(wls.suzerainId, eng.id);
    assert.equal(lan.suzerainId, eng.id);
    assert.equal(lan.tributary, true);
    const ids = { ENG: eng.id, WLS: wls.id, LAN: lan.id };
    for (const [id, owner] of Object.entries(plots)) assert.equal(next.owners[id], ids[owner]);
    await page.evaluate(() => MapProject.validateSnapshot(MapProject.snapshot('测试')));
    await click('undo-map');
    assert.deepEqual(await state(), { countries: [], owners: {} });
    await click('redo-map');
    assert.deepEqual(await state(), next);
    await page.evaluate(id => MapPainting.setLocked([id]), eng.id);
    await open();
    await click('preset-all');
    assert.match(await page.textContent('#preset-hint'), /锁定/);
    await click('preset-overwrite');
    await click('preset-apply');
    await page.waitForSelector('#preset-confirm[open]');
    await page.keyboard.press('Escape');
    await page.waitForSelector('#country-presets[open]:not([inert])');
    assert.deepEqual(await state(), next);
    await click('preset-apply');
    await click('preset-confirm-action');
    await page.waitForSelector('#country-presets', { state: 'hidden' });
    await checkTools('area', 'hidden');
    const merged = await state();
    assert.equal(new Set(merged.countries.map(c => c.color)).size, 6);
    assert.equal(merged.countries[3].countryType, '王国');
    assert.equal(merged.owners[583], eng.id);
    assert.notEqual(merged.owners[584], wls.id);
    await click('undo-map');
    assert.deepEqual(await state(), next);
    await open();
    await page.locator('.preset-row input').first().check();
    await click('preset-remove');
    await click('preset-confirm-action');
    await page.waitForFunction(() => document.querySelectorAll('.preset-row').length === 2);
    await click('preset-all');
    await click('preset-territory');
    await click('preset-apply');
    await click('preset-confirm-action');
    await page.waitForSelector('#country-presets', { state: 'hidden' });
    await checkTools('location', 'countries');
    const infoOnly = await state();
    assert.equal(infoOnly.countries.length, 5);
    assert.equal(infoOnly.countries.at(-1).suzerainId, undefined);
    assert.deepEqual(infoOnly.owners, next.owners);
    assert.deepEqual(errors, []);
    console.log('Country presets UI passed');
  } catch (error) {
    console.error(await page.textContent('#preset-status').catch(() => ''));
    throw error;
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
