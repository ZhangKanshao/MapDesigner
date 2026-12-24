const assert = require('node:assert/strict');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const { readFileSync } = require('node:fs');
const url = require('node:url').pathToFileURL(require('node:path').resolve('index.html')).href;

(async () => {
  const browser = await chromium.launch({ channel: 'msedge', headless: true });
  try {
    const page = await browser.newPage({ viewport: {width: 1366, height: 820} });
    const errors = [];
    page.on('pageerror', e => { errors.push(e.message); console.error(e.stack); });
    page.on('console', m => { if (m.type() === 'warning') console.warn(m.text()); });
    await page.goto(url);
    const raw = readFileSync('assets/maps/scenarios/eu5-1337.js', 'utf8');
    const { map, countries, owners } = JSON.parse(raw.slice(raw.indexOf('{'), raw.lastIndexOf('}')+1));
    // Keep two adjoining vassals and merge the remaining English territories.
    const selected = countries.filter(c => ['ENG','LAN','WLS','SCO'].includes(c.id));
    const kept = new Set(selected.map(c => c.id));
    const merged = new Set(['ENG']);
    for (const ruler of merged) {
      for (const c of countries) if (c.suzerainId === ruler) merged.add(c.id);
    }
    const plots = {};
    for (const [id, owner] of Object.entries(owners)) {
      if (kept.has(owner)) plots[id] = owner;
      else if (merged.has(owner)) plots[id] = 'ENG';
    }
    const snapshot = {
      format:'MapDesignerSnapshot', formatVersion:1, name:'悬停测试', map, countries:selected,
      painting:{owners:plots, mode:'pan', selectedCountry:null, wastelandEnabled:true},
      view:{zoom:1700, adminLevel:'location', boundaryDisplay:'countries', boundariesHidden:true,
        center:{x:7560/16384, y:1690/8192}},
    };
    await page.evaluate(text => MapProject.openText(text), JSON.stringify(snapshot));
    const hover = async (id, links) => {
      const {x,y} = await page.evaluate(id => {
        const b = image.getBoundingClientRect(), c = CountryStore.list().find(c=>c.id===id).capital;
        return {x:b.left+c.x*b.width/MapTemplate.width, y:b.top+c.y*b.height/MapTemplate.height};
      }, id);
      await page.mouse.move(x,y);
      await page.waitForFunction(([id,links]) => {
        const layer = document.getElementById('country-hover-layer');
        return !layer.hidden && layer.dataset.hoverOwner === id && Number(layer.dataset.linkCount) === links;
      }, [id,links], {timeout:5000});
      return {x,y};
    };
    const shot = name => page.screenshot({path: '.cache/country-hover-'+name+'.png'});
    const hidden = () => page.waitForFunction(() => document.getElementById('country-hover-layer').hidden);
    await hover('ENG',2);
    await shot('root');
    const borderCount = () => page.evaluate(async () => {
      const canvas = document.getElementById('country-hover-layer');
      const b = image.getBoundingClientRect(), v = viewport.getBoundingClientRect();
      const scale = b.width/MapTemplate.width, ratio = devicePixelRatio;
      const pixels = canvas.getContext('2d').getImageData(0,0,canvas.width,canvas.height).data;
      const counts = { ENG:0, WLS:0, coast:0 };
      for (const [a,bId,points] of (await VectorMap.ready()).arcs) {
        const first = MapPainting.ownerOf(a), second = MapPainting.ownerOf(bId);
        if (first !== 'LAN' && second !== 'LAN') continue;
        const other = (first === 'LAN' ? second : first) || 'coast';
        if (!(other in counts)) continue;
        for (let i=0; i<points.length-2; i+=2) {
          const x = Math.floor((b.left-v.left + (points[i]+points[i+2])*scale/2)*ratio);
          const y = Math.floor((b.top-v.top + (points[i+1]+points[i+3])*scale/2)*ratio);
          const index = (y*canvas.width+x)*4;
          if (pixels[index]>215 && pixels[index+1]>190 && pixels[index+2]<155 && pixels[index+3]>180) counts[other]++;
        }
      }
      return counts;
    });
    const root = await borderCount();
    console.log('root',root);
    assert.ok(root.coast>10 && root.ENG<=3 && root.WLS<=3);
    await hover('LAN',1);
    await shot('subject');
    const dashes = await page.evaluate(() => {
      const canvas = document.getElementById('country-hover-layer');
      const pixels = canvas.getContext('2d').getImageData(0,0,canvas.width,canvas.height).data;
      const b = image.getBoundingClientRect(), v = viewport.getBoundingClientRect();
      const point = id => {
        const c = CountryStore.list().find(c => c.id === id).capital;
        return [b.left-v.left+c.x*b.width/MapTemplate.width, b.top-v.top+c.y*b.height/MapTemplate.height];
      };
      const [sx,sy] = point('LAN'), [tx,ty] = point('ENG');
      const length = Math.hypot(tx-sx,ty-sy);
      let marks=0, gaps=0;
      for (let i=10; i<length-10; i++) {
        const x = Math.floor(sx + (tx-sx)*i/length), y = Math.floor(sy + (ty-sy)*i/length);
        const alpha = pixels[(y*canvas.width+x)*4+3];
        if (alpha>90 && alpha<250) marks++;
        if (alpha<15) gaps++;
      }
      return {marks,gaps};
    });
    assert.ok(dashes.marks>70 && dashes.gaps>15, JSON.stringify(dashes));
    const subject = await borderCount();
    console.log('subject',subject);
    assert.ok(subject.ENG>25 && subject.WLS>6 && subject.coast>10);
    await hover('SCO',0);
    await page.mouse.move(50,50);
    await hidden();
    assert.deepEqual(await page.evaluate(()=>MapProject.snapshot('test').painting),snapshot.painting);
    await hover('ENG',2);
    // Three levels: the root includes Wales in the outline but has only one link.
    const row = id => page.locator('[data-country-id="'+id+'"]');
    const name = id => row(id).locator('.country-select');
    const parent = id => page.evaluate(id=>CountryStore.list().find(c=>c.id===id)?.suzerainId, id);
    const waitListHover = (key, id, links) => page.waitForFunction(([key,id,links]) => {
      const layer = document.getElementById('country-hover-layer');
      return !layer.hidden && layer.dataset[key] === id && Number(layer.dataset.linkCount) === links;
    }, [key,id,links], {timeout:5000});
    await name('LAN').locator('.country-name').hover();
    await waitListHover('hoverOwner','LAN',1);
    assert.deepEqual(await borderCount(), subject);
    await name('ENG').hover();
    await waitListHover('hoverOwner','ENG',2);
    assert.deepEqual(await borderCount(), root);
    await row('ENG').locator('.country-branch').hover();
    await hidden();

    // A group is exactly its members, even when one of them has other vassals.
    await page.click('#create-group');
    await page.fill('#group-name','测试联盟');
    assert.equal(await page.isDisabled('#group-leader'),true);
    for (const id of ['ENG','LAN']) await page.check('#group-members input[value="'+id+'"]');
    assert.equal(await page.locator('#group-leader option').count(),3);
    await page.click('#group-form [type=submit]');
    const group = page.locator('.group-select');
    const groupId = await page.evaluate(()=>GroupStore.list()[0].id);
    await group.locator('.country-name').hover();
    await waitListHover('hoverGroup',groupId,0);
    const outline = await borderCount();
    assert.ok(outline.coast>10 && outline.ENG<=3 && outline.WLS>6);
    await group.click();
    await page.selectOption('#group-leader','ENG');
    await page.click('#group-form [type=submit]');
    await group.hover();
    await waitListHover('hoverGroup',groupId,1);
    await shot('group');
    await page.evaluate(async()=>{
      const saved = MapProject.snapshot('leader');
      const decoded = await MapProject.validateSnapshot(saved);
      if (decoded.groups[0].leaderId !== 'ENG') throw Error('leader not saved');
    });
    await name('ENG').click();
    await page.uncheck('#country-groups input');
    await page.click('#confirm-country');
    const leader = () => page.evaluate(()=>GroupStore.list()[0].leaderId);
    assert.equal(await leader(),undefined);
    await group.hover();
    await waitListHover('hoverGroup',groupId,0);
    await page.click('#undo-map');
    assert.equal(await leader(),'ENG');
    await name('ENG').click();
    await page.click('#delete-country');
    assert.equal(await leader(),undefined);
    await page.click('#undo-map');
    assert.equal(await leader(),'ENG');
    await page.click('#undo-map');
    await page.click('#undo-map');
    assert.equal(await group.count(),0);

    await name('WLS').click();
    assert.equal(await page.inputValue('#country-relation'),'vassal');
    await page.selectOption('#country-relation','tributary');
    await page.click('#confirm-country');
    const tribute = id => page.evaluate(id=>CountryStore.list().find(c=>c.id===id)?.tributary, id);
    assert.equal(await tribute('WLS'),true);
    await name('WLS').hover();
    await waitListHover('hoverOwner','WLS',0);
    await name('ENG').hover();
    await waitListHover('hoverOwner','ENG',1);
    await page.evaluate(()=>MapAppearance.restore({...MapAppearance.capture(),tributariesAsVassals:true}));
    await waitListHover('hoverOwner','ENG',2);
    await page.evaluate(()=>MapAppearance.restore({...MapAppearance.capture(),tributariesAsVassals:false}));
    await name('WLS').click();
    assert.equal(await page.inputValue('#country-relation'),'tributary');
    await page.selectOption('#country-relation','vassal');
    await page.click('#confirm-country');
    assert.equal(await tribute('WLS'),undefined);
    assert.equal(await parent('WLS'),'ENG');
    await page.click('#undo-map');
    assert.equal(await tribute('WLS'),true);
    await page.click('#undo-map');
    await page.click('#create-country');
    assert.equal(await page.isDisabled('#country-relation'),true);
    await page.fill('#country-name','测试朝贡国');
    await page.fill('#country-description','保留未提交的说明');
    const pick = async (id, links) => {
      const {x,y} = await hover(id,links);
      await page.mouse.click(x,y);
    };
    await page.click('#pick-suzerain');
    await page.keyboard.press('Escape');
    assert.equal(await page.inputValue('#country-suzerain'),'');
    assert.equal(await page.inputValue('#country-name'),'测试朝贡国');
    await page.click('#pick-suzerain');
    await pick('ENG',2);
    await page.waitForSelector('#country-dialog[open]');
    assert.equal(await page.inputValue('#country-suzerain'),'ENG');
    assert.equal(await page.inputValue('#country-description'),'保留未提交的说明');
    assert.equal(await page.inputValue('#country-relation'),'vassal');
    await page.selectOption('#country-relation','tributary');
    await page.click('#pick-suzerain');
    await page.click('#cancel-suzerain-pick');
    assert.equal(await page.inputValue('#country-suzerain'),'ENG');
    assert.equal(await page.inputValue('#country-relation'),'tributary');
    await page.click('#confirm-country');
    const created = await page.evaluate(()=>CountryStore.selected());
    assert.equal(await parent(created),'ENG');
    assert.equal(await tribute(created),true);
    await page.click('#undo-map');
    await name('WLS').dragTo(name('LAN'));
    assert.equal(await parent('WLS'),'LAN');
    assert.equal(await row('WLS').getAttribute('data-depth'),'2');
    await row('LAN').locator('.country-branch').click();
    assert.equal(await row('WLS').count(),0);
    await row('LAN').locator('.country-branch').click();
    await hover('ENG',1);
    const combined = await borderCount();
    assert.ok(combined.coast>10 && combined.ENG<=3 && combined.WLS<=3);
    await hover('LAN',2);
    const intermediate = await borderCount();
    assert.ok(intermediate.ENG>25 && intermediate.WLS<=3 && intermediate.coast>10);
    await hover('WLS',1);
    await name('ENG').dragTo(name('WLS'));
    assert.equal(await parent('ENG'),undefined);
    await name('ENG').click();
    assert.equal(await page.locator('#country-suzerain option[value=WLS]').count(),0);
    await page.click('#pick-suzerain');
    await pick('WLS',1);
    await page.waitForFunction(()=>document.querySelector('#suzerain-pick-status').textContent.includes('下级国家'));
    await pick('SCO',0);
    await page.waitForSelector('#country-dialog[open]');
    assert.equal(await page.inputValue('#country-suzerain'),'SCO');
    assert.equal(await parent('ENG'),undefined);
    await page.click('#confirm-country');
    assert.equal(await parent('ENG'),'SCO');
    assert.equal(await parent('LAN'),'ENG');
    assert.equal(await parent('WLS'),'LAN');
    await hover('SCO',1);
    await hover('ENG',2);
    await page.evaluate(async()=>{
      const snapshot = MapProject.snapshot('hierarchy');
      const entries = snapshot.countries.reverse();
      const {countries} = await MapProject.validateSnapshot(snapshot);
      const appearance = MapAppearance.capture();
      MapAppearance.restore({...appearance,vassalColorMode:'same'});
      if (new Set(CountryStore.displayColors(countries).values()).size !== 1) throw Error('color inheritance');
      MapAppearance.restore(appearance);
      if (new Set(CountryStore.displayColors(countries).values()).size !== 4) throw Error('color collision');
      if (CountryStore.borderRoots().get('WLS') !== 'SCO') throw Error('incorrect border');
      for (const id of ['missing','WLS','SCO']) {
        entries.find(c=>c.id==='SCO').suzerainId = id;
        let rejected = false;
        try { await MapProject.validateSnapshot(snapshot); } catch { rejected = true; }
        if (!rejected) throw Error('invalid parent accepted '+id);
      }
    });
    await name('ENG').click();
    await page.click('#delete-country');
    assert.equal(await parent('LAN'),undefined);
    assert.equal(await parent('WLS'),'LAN');
    await page.click('#undo-map');
    assert.equal(await parent('LAN'),'ENG');
    await page.click('#undo-map');
    assert.equal(await parent('ENG'),undefined);
    await page.click('#undo-map');
    assert.equal(await parent('WLS'),'ENG');
    await page.click('#redo-map');
    assert.equal(await parent('WLS'),'LAN');
    await page.click('#create-country');
    await page.fill('#country-name','测试伯爵领');
    await page.selectOption('#country-suzerain','WLS');
    await page.click('#confirm-country');
    const count = await page.evaluate(()=>CountryStore.selected());
    assert.equal(await parent(count),'WLS');
    assert.equal(await row(count).getAttribute('data-depth'),'3');
    await page.click('#undo-map');
    await page.click('#undo-map');
    await page.evaluate(()=>CountryStore.setCapital('LAN',null));
    await hover('ENG',2);
    await page.evaluate(()=>{
      const list=CountryStore.list();
      delete list.find(c=>c.id==='WLS').suzerainId;
      CountryStore.restore(list);
    });
    await hover('ENG',1);
    await page.evaluate(()=>setZoom(1400));
    assert.equal(await page.locator('#pick-country').count(),0);
    const dialog = page.locator('#country-dialog');
    const wales = await hover('WLS',0);
    await page.mouse.down();
    await hidden();
    await page.mouse.up();
    await dialog.waitFor({state:'visible',timeout:3000});
    assert.equal(await page.inputValue('#country-name'),selected.find(c=>c.id==='WLS').name);
    await page.click('#close-country-dialog');
    await page.mouse.click(1100,400);
    await hidden();
    assert.equal(await dialog.isVisible(),false);

    // Even returning to the starting point after a drag must not open a country.
    await page.mouse.click(wales.x,wales.y,{delay:550});
    assert.equal(await dialog.isVisible(),false);
    const left = () => page.evaluate(()=>viewport.scrollLeft);
    const before = await left();
    await page.mouse.move(wales.x,wales.y);
    await page.mouse.down();
    await page.mouse.move(wales.x+65,wales.y,{steps:4});
    assert.ok(await left() < before-60);
    await page.mouse.move(wales.x,wales.y);
    await page.mouse.up();
    await hover('WLS',0);
    assert.equal(await dialog.isVisible(),false);

    // Capital, group, paint and erase tools still consume their own clicks.
    const clickWales = () => page.mouse.click(wales.x,wales.y);
    await page.evaluate(()=>CountryCapitals.begin('WLS'));
    await clickWales();
    await page.waitForFunction(()=>!CountryCapitals.selected());
    await page.evaluate(()=>GroupStore.restore([{id:'allies',name:'同盟',description:'',color:'#147ab8',memberIds:[]}]));
    await page.click('.group-member-action[data-action="add"]');
    await clickWales();
    await page.waitForFunction(()=>GroupStore.membershipsOf('WLS').has('allies'));
    await page.keyboard.press('Escape');
    assert.equal(await dialog.isVisible(),false);
    await clickWales();
    await page.click('#country-info-brush');
    const england = await hover('ENG',1);
    // Inspect another country while painting, then continue with the original brush.
    const painting = () => page.evaluate(()=>MapPainting.capture());
    const beforePick = await painting();
    await page.mouse.click(england.x,england.y,{button:'right'});
    await dialog.waitFor({state:'visible',timeout:3000});
    assert.equal(await page.inputValue('#country-name'),selected.find(c=>c.id==='ENG').name);
    await page.click('#close-country-dialog');
    assert.deepEqual(await painting(),beforePick);
    await page.mouse.click(england.x,england.y);
    await page.waitForFunction(()=>MapPainting.ownerOf(583)==='WLS');
    await page.click('#erase-map');
    await page.mouse.click(england.x,england.y);
    await page.waitForFunction(()=>!MapPainting.ownerOf(583));
    assert.equal(await dialog.isVisible(),false);
    await page.mouse.click(england.x,england.y,{button:'right'});
    await page.evaluate(()=>MapPainting.whenIdle());
    assert.equal(await dialog.isVisible(),false);
    await page.mouse.click(wales.x,wales.y,{button:'right'});
    await dialog.waitFor({state:'visible',timeout:3000});
    assert.equal(await page.inputValue('#country-name'),selected.find(c=>c.id==='WLS').name);
    await page.click('#country-info-brush');
    assert.equal(await page.evaluate(()=>CountryStore.selected()),'WLS');
    await page.evaluate(async () => {
      const saved = MapProject.snapshot('nested');
      saved.countries.find(c=>c.id==='WLS').suzerainId = 'LAN';
      saved.countries.reverse();
      await MapProject.openText(JSON.stringify(saved));
    });
    assert.equal(await parent('WLS'),'LAN');
    assert.equal(await row('WLS').getAttribute('data-depth'),'2');
    await page.reload();
    assert.equal(await parent('WLS'),'LAN');
    assert.equal(await parent('LAN'),'ENG');
    assert.deepEqual(errors,[]);
    console.log('Country hover, click, drag and tool priority passed');
  } finally { await browser.close(); }
})().catch(error => {console.error(error); process.exitCode=1;});
