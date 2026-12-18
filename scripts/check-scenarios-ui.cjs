const assert = require('node:assert/strict');
const {chromium, _electron} = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const url = require('node:url').pathToFileURL(require('node:path').resolve('index.html')).href;
const checks = {
  'eu5-1337': {WLS:'ENG', GWR:'WLS', ADG:'TNZ', TNZ:'LNG', LNG:'CHI', LUB:'HSA'},
  'eu4-1444': {KOR:'MNG', SWE:'DAN', NOR:'DAN', NAP:'ARA', SOO:'ASK', HOL:'BUR', NAX:'VEN'},
  'vic3-1836': {BIC:'GBR', KUT:'BIC'},
  'hoi4-1936': {CAN:'ENG', MAN:'JAP'},
  'hoi4-1939': {CAN:'ENG', MAN:'JAP', SLO:'GER'},
  'ck3-867': {k_silla:'h_china', k_balhae:'h_china', c_rouen:'d_normandy', d_normandy:'k_france', c_chuzhou:'d_zhedong', d_zhedong:'k_liangzhe', k_liangzhe:'h_china'},
  'ck3-1066': {d_em_tataria:'k_gobi', k_gobi:'e_great_liao', d_LIAO_shangjing:'e_great_liao', c_evreux:'d_normandy', d_normandy:'k_france', d_et_mainz:'e_hre', c_LIAO_jinzhou:'d_liaoxi', d_liaoxi:'k_raole', k_raole:'e_great_liao'},
  'ck3-1178': {k_dzungaria:'e_kara_khitai', c_rouen:'k_england', c_lubeck:'d_angria', d_angria:'e_hre', c_luni:'e_hre'},
};
(async()=>{
  const fs = require('node:fs/promises'), path = require('node:path');
  await fs.mkdir('.cache',{recursive:true});
  const packaged = process.env.MAPDESIGNER_PACKAGED_EXE;
  const desktop = !!packaged || process.argv.includes('--desktop');
  const browser = desktop ? await _electron.launch({
    executablePath: packaged || require('electron'), args:packaged ? [] : [process.cwd()],
    env:{...process.env,MAPDESIGNER_TEST_PROFILE:await fs.mkdtemp(path.resolve('.cache/scenario-test-'))}
  }) : await chromium.launch({channel:'msedge', headless:true});
  const page = desktop ? await browser.firstWindow() : await browser.newPage({viewport:{width:1366,height:800}});
  const errors = [];
  page.on('pageerror', e => { errors.push(e.message); console.error(e.stack); });
  try {
    if (packaged) assert.equal(await browser.evaluate(({ app }) => app.isPackaged), true);
    if (!desktop) await page.goto(url);
    await page.click('#create-map');
    await page.click('#show-scenarios');
    assert.equal(await page.locator('[data-scenario]').count(), Object.keys(checks).length);
    assert.equal(await page.locator('#blank-templates').isVisible(), false);
    await page.evaluate(async () => Promise.all([...document.querySelectorAll('#scenario-grid img')].map(i=>i.decode())));
    if (!desktop) await page.screenshot({path:'.cache/scenario-library.png'});
    for (const [key, relations] of Object.entries(checks)) {
      const [game, year] = key.split('-');
      const start = Date.now();
      await page.click('#show-scenarios');
      await page.click('[data-scenario="' + key + '"]');
      await page.waitForFunction(year =>
        document.querySelector('#project-title')?.textContent.includes(year) ||
        document.querySelector('#scenario-status')?.textContent.includes('失败') ||
        document.querySelector('#project-open-status')?.textContent.includes('失败'), year, {timeout:90000});
      const result = await page.evaluate(async () => {
        if (location.hash !== '#map') throw Error(document.querySelector('#scenario-status').textContent + document.querySelector('#project-open-status').textContent);
        if (location.pathname.includes('app.asar/')) {
          const texture = await MapStyles.load('game-texture', {strict:true});
          if (!texture.ground || !texture.ocean || !texture.land) throw Error('Missing bundled textures');
          if (document.querySelector('#ai-chat-mode').hidden) throw Error('AI edit mode missing');
        }
        const snapshot = MapProject.snapshot('round-trip');
        await MapProject.validateSnapshot(snapshot);
        const {countries,painting,view,groups} = snapshot;
        if (JSON.stringify(groups) !== JSON.stringify(GroupStore.list()) ||
            groups.length !== document.querySelectorAll('#group-list .group-list-item').length) {
          throw Error('Group list and snapshot disagree');
        }
        const ids = new Set(countries.map(c=>c.id));
        for (const group of groups) {
          if (group.leaderId && !group.memberIds.includes(group.leaderId)) throw Error('Invalid leader '+group.name);
          if (!group.memberIds.length || group.memberIds.some(id=>!ids.has(id)) ||
              new Set(group.memberIds).size !== group.memberIds.length) throw Error('Invalid group '+group.name);
        }
        const {kinds} = MapDesignerData.paintMeta;
        if (!painting.wastelandEnabled || document.querySelector('#toggle-wasteland').getAttribute('aria-checked') !== 'true') {
          throw Error('Scenario wasteland painting should be enabled');
        }
        const waste = Object.keys(painting.owners).filter(id=>kinds[id]===2).length;
        if (MapTemplate.game === 'vic3' && ['ATB','THL','COM','DKT'].some(tag => ids.has(tag))) {
          throw Error('Unexpected decentralized polity');
        }
        if (MapTemplate.game === 'vic3') {
          const markers = CountryCapitals.markers();
          if (markers.length !== countries.length || new Set(markers.map(m=>m.locationId)).size !== countries.length ||
              markers.some(m => kinds[m.locationId] !== 0)) throw Error('Missing, overlapping or non-land V3 capitals');
          const locations = new Map(markers.map(m=>[m.id, MapDesignerData.meta.locations[m.locationId]]));
          for (const [tag, name] of Object.entries({
            HUN:'普雷斯堡', TRS:'科洛斯堡', NBS:'蒙克顿', OZH:'巴甫洛达尔', KZH:'利比申斯克',
            TAS:'霍巴特', UZH:'突厥斯坦', USA:'华盛顿', FRA:'巴黎', RUS:'圣彼得堡', BIC:'加尔各答'
          })) {
            if (locations.get(tag)?.[1] !== name) throw Error(tag+' capital should be '+name);
          }
          if (locations.get('BKH')?.[0] !== 'x024FEF') throw Error('V3 hubless split state seat mismatch');
          const legacy = {...snapshot.map, sourceFingerprint:'a2013e723fb64738c25824012348f221d06f06eadbc3551cd26638f4a20095ff'};
          await MapProject.validateSnapshot({...snapshot, map:legacy});
          let rejected = false;
          try { MapTemplates.forSnapshot({...legacy, sourceFingerprint:'unrelated'}); } catch { rejected = true; }
          if (!rejected) throw Error('Unexpected V3 template accepted');
        }
        if (MapTemplate.game === 'eu5' && [21289,21306,21291,21292,21321,21322,16447,20083].some(id=>painting.owners[id])) {
          throw Error('EU5 ocean assigned as wasteland');
        }
        const roots = CountryStore.borderRoots();
        if (snapshot.mapAppearance.tributariesAsVassals !== false || countries.some(c=>c.tributary && roots.get(c.id)!==c.id)) {
          throw Error('Tributaries must display independently by default');
        }
        if (MapTemplate.game === 'vic3' && !countries.find(c=>c.id==='KOR')?.tributary) throw Error('Missing Korea tribute');
        if (MapTemplate.game === 'eu5' && !countries.find(c=>c.id==='DAI')?.tributary) throw Error('Missing Dai Viet tribute');
        if (MapTemplate.game === 'eu4') {
          const targets = Object.keys(MapTemplate.levels).map(level => MapPainting.targets(236, level).length);
          if (targets.join() !== '1,4,56,464,840' || MapDesignerData.meta.locations[236][1] !== '伦敦') {
            throw Error('EU4 London district hierarchy mismatch');
          }
          if (countries.some(c => !c.capital) || countries.filter(c => c.tributary).length !== 29 ||
              countries.find(c => c.id === 'MNG').capital.locationId !== 1816 ||
              countries.find(c => c.id === 'HAB').capital.locationId !== 134 ||
              painting.owners[236] !== 'ENG') throw Error('EU4 starting map mismatch');
        }
        if (MapTemplate.game === 'ck3') {
          const ranks = 'cdkeh';
          const year = MapTemplate.project.scenario.split('.')[0];
          if (countries.filter(c=>c.tributary).length !== {867:177,1066:170,1178:119}[year]) throw Error('Unexpected tributary count');
          if (year==='1178' && countries.find(c=>c.id==='k_kamarupa')?.tributary) throw Error('Inherited obsolete county tribute');
          const owners = new Set(Object.values(painting.owners));
          for (const c of countries) {
            if (!c.capital || !owners.has(c.id) || !ranks.includes(c.id[0])) throw Error('Invalid realm '+c.id);
            if (c.suzerainId && !c.tributary && ranks.indexOf(c.suzerainId[0]) <= ranks.indexOf(c.id[0])) throw Error('Invalid rank '+c.id);
          }
        }
        for (const c of countries) {
          if (c.capital && painting.owners[c.capital.locationId] !== c.id) throw Error(c.id + ' capital mismatch');
          if (c.suzerainId && !ids.has(c.suzerainId)) throw Error('missing overlord');
        }
        return {game:MapTemplate.game,groups,source:!!MapProject.contextTitles()[0], mode:view.boundaryDisplay,
          names:Object.fromEntries(countries.map(c=>[c.id,c.name])),
          waste, empire:[2998,2971,2694,2516].map(id=>roots.get(painting.owners[id])), lubeck:roots.get(painting.owners[2804]),
          countries:countries.length, owners:Object.keys(painting.owners).length, vienna:painting.owners[11666],
          hoi4Overrides:[5042,12730,1996,10810].map(id=>painting.owners[id]),
          subjects:Object.fromEntries(countries.filter(c=>c.suzerainId).map(c=>[c.id,c.suzerainId]))};
      });
      console.log(key, Date.now()-start, 'ms',result.countries,'countries',result.owners,'plots',Object.keys(result.subjects).length,'subjects');
      assert.equal(result.game,game);
      const groups = Object.fromEntries(result.groups.map(g=>[g.name, g.memberIds]));
      const leaders = Object.fromEntries(result.groups.map(g=>[g.name, g.leaderId]));
      if (game === 'eu5') {
        assert.equal(leaders.天朝, 'CHI');
        assert.equal(leaders.神圣罗马帝国, 'UBV');
        assert.equal(leaders.瑞士邦联, undefined);
      }
      if (game === 'eu4') {
        assert.equal(result.countries, 665);
        assert.equal(Object.keys(result.subjects).length, 136);
        assert.equal(leaders.天朝, 'MNG');
        assert.equal(leaders.神圣罗马帝国, 'HAB');
        assert.equal(leaders.汉萨同盟, 'HSA');
        assert.equal(leaders.易洛魁联盟, 'ONO');
        assert.ok(groups.天朝.includes('KOR') && !groups.天朝.includes('AVA'));
        assert.ok(groups.汉萨同盟.includes('HAM') && groups.神圣罗马帝国.includes('HAM'));
      }
      if (game === 'vic3') assert.equal(leaders.德意志关税同盟, 'PRU');
      if (game === 'hoi4') assert.equal(leaders.同盟国, 'ENG');
      assert.equal(result.groups.length, {'eu5-1337':13, 'eu4-1444':8, 'vic3-1836':5, 'hoi4-1936':3, 'hoi4-1939':5}[key] ?? 0);
      assert.equal(Object.keys(groups).length, result.groups.length);
      assert.equal(new Set(result.groups.map(g=>g.color)).size, result.groups.length);
      if (game === 'eu5') {
        assert.ok(groups.神圣罗马帝国.includes('UBV') && groups.吉伯林派.includes('UBV'));
        assert.ok(groups.天朝.includes('CHI') && groups.天朝.includes('KOR'));
        assert.ok(groups.建州联盟.includes('HUI') && groups.海西联盟.includes('FUY'));
        assert.deepEqual(groups.瑞士邦联, ['BRN','LCU','SYZ','URI','OBW']);
      }
      if (game === 'vic3') {
        assert.ok(['GBR','BIC','KUT'].every(id=>groups.大英帝国.includes(id)));
        assert.ok(groups.德意志关税同盟.includes('PRU') && groups.德意志关税同盟.includes('BAV'));
        assert.ok(groups.梅特涅体系.includes('AUS') && groups.俄罗斯帝国.includes('FIN') && groups.崇高国度.includes('TUR'));
      }
      if (game === 'hoi4') {
        assert.ok(groups.同盟国.includes('ENG') && groups.同盟国.includes('CAN'));
        assert.equal(groups.同盟国.includes('FRA'), year === '1939');
        assert.deepEqual(groups.轴心国, year === '1939' ? ['GER','ITA','SLO'] : ['GER']);
        assert.deepEqual(groups.共产国际, ['SOV','MON','TAN']);
        if (year === '1939') {
          assert.deepEqual(new Set(groups.中华统一战线), new Set(['CHI','PRC','GXC','YUN','GSM','NXM','SIK','XSM']));
          assert.deepEqual(new Set(groups.东亚新秩序), new Set(['JAP','MAN','MEN']));
        }
      }
      assert.equal(result.mode,'countries');
      assert.equal(result.source,false);
      if (game === 'ck3') assert.equal(result.countries, {867:1933,1066:2061,1178:1971}[year]);
      if (key === 'ck3-1066' || key === 'ck3-1178') {
        // Coburg, Schaumberg, Mainz and Gorizia have ecclesiastical lieges.
        assert.deepEqual(result.empire, Array(4).fill('e_hre'));
        assert.equal(result.lubeck,year==='1066'?'c_lubeck':'e_hre');
      }
      assert.equal(result.owners-result.waste, {ck3:11297, eu5:13588, eu4:2472, vic3:26416, hoi4:10028}[game]);
      assert.ok(result.waste > 0);
      if (game === 'hoi4') assert.equal(result.waste,126);
      if (game === 'eu5') assert.equal(result.names.TUR, '奥斯曼');
      if (game === 'hoi4') {
        assert.equal(result.names.TUR, '土耳其');
        assert.equal(result.names.RAJ, '英属印度');
        assert.equal(result.names.CAN, '加拿大自治领');
        assert.equal(result.names.URG, '乌拉圭');
        if (year === '1939') assert.equal(result.names.SPR, '西班牙国');
      }
      if (game === 'vic3') {
        for (const [tag,name] of Object.entries({TUR:'奥斯曼帝国',CHI:'大清',JAP:'德川幕府',KOR:'朝鲜',
          FIN:'芬兰大公国',USA:'美利坚合众国',BIC:'东印度公司',MEX:'墨西哥'})) {
          assert.equal(result.names[tag],name);
        }
        assert.equal(result.countries,291);
        assert.equal(result.waste,6065);
      }
      if (game === 'hoi4') {
        assert.equal(result.vienna, year==='1936'?'AUS':'GER');
        assert.deepEqual(result.hoi4Overrides, [year==='1936'?'KHM':'SIK','TIB','TIB','TIB']);
      }
      for (const [tag,root] of Object.entries(relations)) assert.equal(result.subjects[tag],root);
      if (!desktop) await page.screenshot({path:'.cache/scenario-'+key+'.png'});
      if (key === 'hoi4-1936') {
        await page.click('#group-list .group-select');
        await page.fill('#group-name','测试阵营');
        await page.click('#group-form [type=submit]');
        assert.equal(await page.evaluate(()=>GroupStore.list()[0].name), '测试阵营');
        await page.click('#undo-map');
        assert.deepEqual(await page.evaluate(()=>GroupStore.list()), result.groups);
        await page.evaluate(() => MapPainting.applyPlots([11666], {mode:'erase'}));
        await page.click('#back-templates');
        await page.click('#show-scenarios');
        await page.click('[data-scenario="hoi4-1939"]');
        await page.waitForSelector('#replace-project[open]');
        await page.keyboard.press('Escape');
        await page.waitForSelector('#replace-project', {state:'hidden'});
        assert.equal(await page.evaluate(() => MapPainting.ownerOf(11666) || null), null);
        await page.click('#show-blank');
        assert.ok(await page.isVisible('#choose-hoi4'));
        await page.click('#show-scenarios');
        await page.click('[data-scenario="hoi4-1936"]');
        await page.click('#replace-project [value=keep]');
        await page.waitForFunction(() => location.hash === '#map' && !document.querySelector('#map').inert);
        assert.equal(await page.evaluate(() => MapPainting.ownerOf(11666)), 'AUS');
        assert.deepEqual(await page.evaluate(()=>GroupStore.list()), result.groups);
      }
      if (key === 'hoi4-1939' && desktop) {
        await page.evaluate(() => MapPainting.applyPlots([11666], {mode:'erase'}));
        await page.click('#save-map');
        await page.waitForSelector('#confirm-save:enabled');
        assert.match(await page.inputValue('#save-name'), /1939/);
        assert.ok(await page.isHidden('#save-overwrite-hint'));
        const folder = await fs.mkdtemp(path.resolve('.cache/scenario-copy-'));
        await page.fill('#save-directory',folder);
        await page.fill('#save-name','test');
        await page.click('#confirm-save');
        await page.waitForFunction(()=>document.querySelector('#save-status').textContent.startsWith('已保存'));
        const saved = JSON.parse(await fs.readFile(path.join(folder,'test.mapdesign'),'utf8'));
        assert.equal(saved.painting.owners[11666], undefined);
        assert.equal(saved.painting.wastelandEnabled,true);
        assert.deepEqual(saved.groups, result.groups);
        assert.equal(saved.painting.owners[1230],'INS');
        assert.equal(saved.countries.find(c=>c.id==='SLO').suzerainId,'GER');
        await page.click('#close-save-dialog');
      }
      await page.click('#back-templates');
      await page.waitForSelector('#scenario-library:visible');
    }
    assert.deepEqual(errors,[]);
  } catch(e) {
    console.error(await page.locator('#scenario-status,#project-open-status,#paint-status,#project-title').allTextContents());
    throw e;
  } finally {await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
