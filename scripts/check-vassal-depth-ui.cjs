const assert = require('node:assert/strict');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const url = require('node:url').pathToFileURL(require('node:path').resolve('index.html')).href;

(async () => {
  const browser = await chromium.launch({channel:'msedge', headless:true, args:['--disable-accelerated-2d-canvas']});
  try {
    const page = await browser.newPage({ viewport: {width:1366,height:820} });
    const errors = [];
    page.on('pageerror', e => { errors.push(e.message); console.error(e.stack); });
    await page.goto(url);
    await page.click('#create-map');
    await page.click('#show-scenarios');
    await page.click('[data-scenario="ck3-1066"]');
    await page.waitForFunction(() => document.querySelector('#project-title').textContent.includes('1066'));
    const ready = () => page.evaluate(async () => {
      await MapPainting.waitForRender();
      await CountryCapitals.waitForRender();
      await CountryLabels.waitForRender();
    });
    await ready();
    const change = async (depth, include=true, mode='free') => {
      await page.click('#open-map-settings');
      const toggle = page.locator('#tributaries-as-vassals');
      if (await toggle.getAttribute('aria-checked') !== String(include)) await toggle.click();
      assert.equal(await toggle.getAttribute('aria-checked'),String(include));
      assert.deepEqual(await page.locator('#vassal-depth option').evaluateAll(items=>items.map(i=>i.value)),['','0','1','2','3']);
      await page.selectOption('#vassal-depth',depth == null ? '' : String(depth));
      await page.selectOption('#vassal-color-mode',mode);
      await page.click('#save-map-settings');
      await page.waitForSelector('#save-map-settings:enabled',{timeout:90000});
      assert.match(await page.textContent('#map-settings-status'),/^设置已保存/);
      await page.click('#close-map-settings');
      await ready();
    };
    const verify = async (depth,include=true) => page.evaluate(([limit,include])=>{
      const countries = CountryStore.list(), byId = new Map(countries.map(c=>[c.id,c]));
      const visible = new Set(), displayed = MapPainting.displayOwners(), colors = CountryStore.displayColors();
      for (const c of countries) {
        const chain = [c];
        while (chain[0].suzerainId && (include || !chain[0].tributary)) chain.unshift(byId.get(chain[0].suzerainId));
        const owner = chain[Math.min(limit ?? Infinity,chain.length-1)];
        visible.add(owner.id);
        if (MapPainting.ownerOf(c.capital.locationId)!==c.id || displayed[c.capital.locationId]!==owner.id ||
            CountryStore.displayId(c.id)!==owner.id || colors.get(c.id)!==owner.color) throw Error('Wrong projection for '+c.id);
      }
      const markers = CountryCapitals.markers(), labels = MapLabelEditor.resolve(CountryLabels.placements());
      if (markers.length!==visible.size || markers.some(c=>!visible.has(c.id))) throw Error('Unexpected capital');
      if (!labels.length || labels.some(c=>!visible.has(c.id))) throw Error('Unexpected label');
      const canvas = document.getElementById('paint-layer');
      const data = canvas.getContext('2d').getImageData(0,0,canvas.width,canvas.height).data;
      let hash=0;
      for (const byte of data) hash=Math.imul(hash,31)+byte|0;
      return {count:visible.size,hash,labels:labels.length};
    },[depth,include]);
    const snapshot = () => page.evaluate(()=>MapProject.snapshot('层级测试'));
    const original = await snapshot();
    assert.equal(original.mapAppearance.vassalDepth,null);
    const tribute = original.countries.filter(c=>c.tributary && c.suzerainId==='e_great_liao');
    assert.equal(tribute.length,36);
    for (const id of ['k_gobi','d_LIAO_shangjing','d_LIAO_dongjing','d_SW_ruzheguo','c_eman_boli']) {
      assert.ok(tribute.some(c=>c.id===id),id);
    }
    for (const id of ['d_em_wuguguo','d_SW_heicheziguo','d_EM_onon']) {
      assert.equal(original.countries.find(c=>c.id===id).suzerainId,undefined);
    }
    assert.equal(original.mapAppearance.tributariesAsVassals,false);
    const gobi = () => page.evaluate(()=>{
      const borders = CountryStore.borderRoots(), colors = CountryStore.displayColors();
      const info = CountryStore.displayList().find(c=>c.id==='k_gobi');
      return [borders.get('d_em_tataria'),info?.suzerainId || null,
        colors.get('d_em_tataria')===colors.get('k_gobi'),colors.get('k_gobi')===colors.get('e_great_liao')];
    });
    const hoverLinks = async id => {
      await page.evaluate(id=>{
        CountryHover.clear();
        const area = document.getElementById('basemap').getBoundingClientRect();
        const view = document.getElementById('map-viewport').getBoundingClientRect();
        CountryHover.show(CountryStore.list().find(c=>c.id===id).capital.locationId,area,view);
      }, id);
      await page.waitForFunction(id=>document.getElementById('country-hover-layer').dataset.hoverOwner===id,id);
      const count = Number(await page.getAttribute('#country-hover-layer','data-link-count'));
      await page.evaluate(()=>CountryHover.clear());
      return count;
    };
    await change(null,false,'same');
    assert.deepEqual(await gobi(),['k_gobi',null,true,false]);
    const gobiChildren = original.countries.filter(c=>c.suzerainId==='k_gobi').length;
    assert.equal(await hoverLinks('k_gobi'),gobiChildren);
    await change(null,true,'same');
    assert.equal(await hoverLinks('k_gobi'),gobiChildren+1);
    assert.deepEqual(await gobi(),['e_great_liao','e_great_liao',true,true]);
    await change(0,false);
    const independent = await verify(0,false);
    assert.equal(independent.count,838);
    const oldStyle = await snapshot();
    delete oldStyle.mapAppearance.tributariesAsVassals;
    await change(0);
    const roots = await verify(0);
    assert.equal(roots.count,668);
    assert.notEqual(roots.hash,independent.hash);
    const saved = await snapshot();
    assert.deepEqual(saved.countries,original.countries);
    assert.deepEqual(saved.painting.owners,original.painting.owners);
    assert.equal(saved.mapAppearance.vassalDepth,0);
    assert.equal(saved.mapAppearance.tributariesAsVassals,true);
    await page.evaluate(()=>{
      const area = document.getElementById('basemap').getBoundingClientRect();
      const view = document.getElementById('map-viewport').getBoundingClientRect();
      const plot = CountryStore.list().find(c=>c.id==='c_LIAO_jinzhou').capital.locationId;
      CountryHover.show(plot,area,view);
    });
    await page.waitForFunction(()=>document.getElementById('country-hover-layer').dataset.hoverOwner==='e_great_liao');
    assert.equal(await page.getAttribute('#country-hover-layer','data-link-count'),'0');
    await page.evaluate(()=>CountryHover.clear());
    await change(0,false);
    assert.deepEqual(await verify(0,false),independent);
    assert.equal(await page.evaluate(()=>CountryStore.displayId('d_em_tataria')),'k_gobi');
    await change(1);
    const first = await verify(1);
    assert.equal(first.count,1484);
    assert.notEqual(first.hash,roots.hash);
    await change(2);
    const second = await verify(2);
    assert.equal(second.count,1956);
    await change(null);
    const all = await verify(null);
    assert.equal(all.count,2061);
    assert.notEqual(second.hash,all.hash);
    await page.evaluate(data=>MapProject.openText(JSON.stringify(data)),saved);
    await ready();
    assert.deepEqual(await verify(0),roots);
    assert.equal(await page.evaluate(()=>CountryStore.list().find(c=>c.id==='k_gobi').tributary),true);
    assert.equal(await page.evaluate(()=>CountryStore.displayId('d_em_tataria')),'e_great_liao');
    // Compare the projection to a separate, physically merged copy in this test browser.
    const layout = () => page.evaluate(()=>CountryLabels.placements().map(l=>[l.id,l.x,l.y,l.fontSize,l.angle,l.glyphs,l.layout]));
    // Compare every glyph's layout above the map separately from the PNG pixels.
    // Chromium can rasterize identical text with slightly different edge pixels.
    const terrainHash = () => page.evaluate(async () => {
      CountryLabels.restore({...CountryLabels.capture(),enabled:false});
      const png = await MapProject.capturePNG();
      if (!png.startsWith('iVBOR')) throw Error('Invalid PNG');
      return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(png))));
    });
    const projectedLabels = await layout();
    const projectedMarkers = await page.evaluate(()=>CountryCapitals.markers());
    const projectedPNG = process.argv.includes('--png') ? await terrainHash() : null;
    const merged = structuredClone(saved);
    merged.mapAppearance.vassalDepth = null;
    merged.countries = merged.countries.filter(c=>!c.suzerainId);
    const parents = new Map(saved.countries.map(c=>[c.id,c.suzerainId]));
    for (const [plot,owner] of Object.entries(merged.painting.owners)) {
      let ruler = owner;
      while (parents.get(ruler)) ruler = parents.get(ruler);
      merged.painting.owners[plot] = ruler;
    }
    await page.evaluate(data=>MapProject.openText(JSON.stringify(data)),merged);
    await ready();
    assert.deepEqual(await verify(null),roots);
    assert.deepEqual(await layout(),projectedLabels);
    assert.deepEqual(await page.evaluate(()=>CountryCapitals.markers()),projectedMarkers);
    if (projectedPNG) {
      assert.deepEqual(await terrainHash(),projectedPNG);
      console.log('Full PNG terrain, borders, capitals and separate label geometry match merged realms');
    }
    await page.evaluate(data=>MapProject.openText(JSON.stringify(data)),oldStyle);
    await ready();
    assert.deepEqual(await verify(0,false),independent);
    const legacy = structuredClone(saved);
    delete legacy.mapAppearance.vassalDepth;
    await page.evaluate(data=>MapProject.openText(JSON.stringify(data)),legacy);
    await ready();
    assert.deepEqual(await verify(null),all);
    await page.evaluate(()=>CountryStore.openInfo('k_gobi'));
    assert.equal(await page.textContent('label[for="country-suzerain"]'),'朝贡对象');
    assert.equal(await page.inputValue('#country-suzerain'),'e_great_liao');
    await page.selectOption('#country-suzerain','');
    await page.click('#confirm-country');
    await page.evaluate(()=>MapPainting.whenIdle());
    assert.equal(await page.evaluate(()=>CountryStore.list().find(c=>c.id==='k_gobi').tributary),undefined);
    await page.click('#undo-map');
    await page.evaluate(()=>MapPainting.whenIdle());
    assert.equal(await page.evaluate(()=>CountryStore.list().find(c=>c.id==='k_gobi').tributary),true);
    assert.deepEqual(errors,[]);
    console.log('CK3 projection, markers, labels, hover, snapshots and full restoration passed',roots,first,second,all);
  } finally {await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
