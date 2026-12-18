const assert = require('node:assert/strict');
const {chromium} = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const url = require('node:url').pathToFileURL(require('node:path').resolve('index.html')).href;

(async () => {
  const browser = await chromium.launch({channel:'msedge',headless:true});
  try {
    const page = await browser.newPage({viewport:{width:1366,height:768}});
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(url);
    await page.click('#create-map');
    await page.click('#show-scenarios');
    await page.click('[data-scenario="hoi4-1936"]');
    await page.waitForFunction(()=>document.querySelector('#project-title').textContent.includes('1936'));
    const inspect = () => page.evaluate(async () => {
      await CountryLabels.waitForRender();
      await CountryCapitals.waitForRender();
      const labels = MapLabelEditor.resolve(CountryLabels.placements());
      return [labels.some(l=>!l.group && !l.enclave), labels.some(l=>l.group),
        Number(document.querySelector('#capital-layer').dataset.markerCount)>0, labels.some(l=>l.enclave)];
    });
    const menu = page.locator('#map-labels-menu');
    const checked = () => menu.locator('input').evaluateAll(items=>items.map(item=>item.checked));
    const all = [true,true,true,true], none = [false,false,false,false];
    assert.deepEqual(await inspect(),all);
    // Locked labels must not bypass the layer switches, or lose their edits.
    const locked = await page.evaluate(() => {
      const labels = CountryLabels.placements();
      const overrides = {};
      for(const group of [false,true]){
        const label = labels.find(l=>Boolean(l.group)===group && !l.enclave);
        overrides[(group?'g:':'c:')+label.id] = {x:label.x,y:label.y,size:22,angle:12,spacing:0,wrap:0,hidden:false};
      }
      CountryLabels.setOverrides(overrides);
      return overrides;
    });
    await page.click('#map-labels-button');
    assert.deepEqual(await checked(),all);
    for(const name of ['国家名称','首都']){
      await menu.getByLabel(name).uncheck();
    }
    const some = [false,true,false,true];
    assert.deepEqual(await inspect(),some);
    const saved = await page.evaluate(()=>MapProject.capture());
    assert.ok(saved.countries.some(c=>c.capital));
    await menu.getByLabel('集团名称').uncheck();
    assert.deepEqual(await inspect(),[false,false,false,true]);
    await menu.getByLabel('飞地名称').uncheck();
    assert.deepEqual(await inspect(),none);
    await page.keyboard.press('Escape');
    assert.equal(await menu.isVisible(),false);
    // Compare the actual full-map PNG with only capital markers switched on.
    const png = () => page.evaluate(async () => {
      const data = await MapProject.capturePNG();
      if(!data.startsWith('iVBOR'))throw Error('Invalid PNG');
      return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(data))));
    });
    const blank = await png();
    await page.click('#map-labels-button');
    await menu.getByLabel('首都').check();
    await page.click('#map-labels-button');
    assert.deepEqual(await inspect(),[false,false,true,false]);
    assert.notDeepEqual(await png(),blank);
    const open = snapshot=>page.evaluate(value=>MapProject.openText(JSON.stringify(value)),snapshot);
    await open(saved);
    assert.deepEqual(await inspect(),some);
    assert.deepEqual(await checked(),some);
    assert.deepEqual(await page.evaluate(()=>CountryLabels.overrides()),locked);
    delete saved.countryLabels.groupsEnabled;
    delete saved.countryLabels.capitalsEnabled;
    await open(saved);
    assert.deepEqual(await inspect(),[false,false,true,false]);
    saved.countryLabels.enabled = true;
    saved.countryLabels.enclaveNaming = false;
    await open(saved);
    assert.deepEqual(await inspect(),[true,true,true,false]);
    assert.deepEqual(errors,[]);
    console.log('Independent map annotations, capital PNG rendering and legacy snapshots passed.');
  } finally { await browser.close(); }
})().catch(error=>{console.error(error);process.exitCode=1;});
