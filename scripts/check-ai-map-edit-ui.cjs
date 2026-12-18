const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const http = require('node:http');
const path = require('node:path');
const { _electron } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');

const root = path.resolve(__dirname, '..');

async function main() {
  const calls = [];
  let nextReply;
  const server = http.createServer(async (request, response) => {
    try {
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      const body = JSON.parse(Buffer.concat(chunks));
      assert.equal(request.url, '/v1/chat/completions');
      calls.push(body);
      const reply = nextReply(body);
      response.setHeader('Content-Type', 'application/json');
      response.end(JSON.stringify({ choices: [{ message: { content: typeof reply === 'string' ? reply : JSON.stringify(reply) } }] }));
    } catch (error) {
      response.writeHead(500).end(error.message);
    }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  let app;
  try {
    const cache = path.join(root, '.cache');
    await fs.mkdir(cache, { recursive: true });
    const profile = await fs.mkdtemp(path.join(cache, 'ai-map-edit-'));
    app = await _electron.launch({
      executablePath: path.join(root, 'node_modules/electron/dist/electron.exe'), args: [root],
      env: { ...process.env, MAPDESIGNER_TEST_PROFILE: profile }
    });
    const page = await app.firstWindow();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.waitForFunction(() => window.MapProject && window.mapAI);
    await page.evaluate(async port => {
      await mapAI.saveProfile({ name: 'Map edit test', endpoint: 'http://127.0.0.1:' + port, model: 'offline-test' });
      location.hash = '#map';
      await MapProject.createBlank();
      CountryStore.restore([{ id: 'lakes', name: 'Lakes', countryType: 'Realm', description: 'Original description', color: '#778851', capital: { locationId: 1, x: 8526.5, y: 1239.5 } }]);
      await MapPainting.restore({ owners: { 1: 'lakes', 3: 'lakes' }, wastelandEnabled: false, mode: 'pan', selectedCountry: null });
    }, server.address().port);
    await page.waitForFunction(() => !mapLoading && !restoringMapView);
    const getState = () => page.evaluate(() => ({ countries: CountryStore.list(), painting: MapPainting.capture() }));
    const before = await getState();
    const submit = async text => {
      await page.locator('#ai-chat-input').fill(text);
      await page.locator('#send-ai-chat').click();
    };

    await page.locator('#open-ai-chat').click();
    await page.locator('#ai-chat-mode [value=edit]').check();
    nextReply = body => {
      const text = body.messages.at(-1).content;
      assert.match(text, /\u5730\u56fe\u7f16\u8f91\u67e5\u8be2/);
      if (calls.length === 1) return { queries: ['\u4e4c\u666e\u5170','\u65af\u5fb7\u54e5\u5c14\u6469','nykoping','Lakes'] };
      assert.match(text, /province:uppland_province/);
      assert.match(text, /location:stockholm/);
      assert.match(text, /location:nykoping/);
      assert.match(text, /country:lakes/);
      return {
        summary: 'A federation and a rename',
        countries: [
          { ref: 'new:north', name: 'North', countryType: 'Federation', description: 'New description', territory: [
            { place: 'province:uppland_province' },
            { place: 'location:stockholm', from: 'country:lakes' }
          ], capital: 'location:stockholm' },
          { ref: 'country:lakes', name: 'South', color: '#475d9b', description: 'Revised description', capital: 'location:nykoping' }
        ]
      };
    };
    await submit('Build a federation and change the neighboring realm.');
    await page.waitForSelector('#ai-edit-preview[open] #ai-edit-canvas[data-ready=true]', { timeout: 20000 });
    assert.deepEqual(await getState(), before, 'generating/rendering a draft must not edit the map');
    assert.match(await page.locator('#ai-edit-change-list').innerText(), /NorthFederation/);
    assert.match(await page.locator('#ai-edit-change-list').innerText(), /SouthRealm/);
    await page.locator('#ai-edit-focus').selectOption({ label: 'NorthFederation' });
    await page.waitForSelector('#ai-edit-canvas[data-ready=true]');
    await page.locator('#ai-edit-preview').screenshot({ path: path.join(profile, 'preview.png') });
    await page.locator('#apply-ai-edit').click();
    await page.waitForSelector('#ai-chat-dialog', { state: 'hidden' });
    const after = await getState();
    assert.equal(after.countries.length, 2);
    const north = after.countries.find(country => country.name === 'North');
    const south = after.countries.find(country => country.id === 'lakes');
    assert.equal(north.capital.locationId, 1);
    assert.equal(south.capital.locationId, 3);
    assert.equal(south.name, 'South');
    assert.equal(south.color, '#475d9b');
    assert.equal(south.description, 'Revised description');
    assert.equal(after.painting.owners[1], north.id);
    assert.equal(after.painting.owners[2], north.id);
    assert.equal(after.painting.owners[6], north.id);
    assert.equal(after.painting.owners[3], 'lakes');
    await page.evaluate(async () => MapProject.validateSnapshot(await MapProject.capture()));
    assert.match(await page.locator('#undo-map').getAttribute('title'), /AI/);
    await page.locator('#undo-map').click();
    await page.waitForFunction(() => !document.querySelector('#undo-map').disabled || document.querySelector('#paint-layer').dataset.busy === 'false');
    await page.evaluate(() => MapPainting.whenIdle());
    assert.deepEqual(await getState(), before, 'one undo must restore countries, capitals and all transferred land');
    await page.locator('#redo-map').click();
    await page.evaluate(() => MapPainting.whenIdle());
    assert.deepEqual(await getState(), after, 'redo must reapply all AI edits together');
    await page.locator('#undo-map').click();
    await page.evaluate(() => MapPainting.whenIdle());

    await page.locator('#open-ai-chat').click();
    nextReply = () => ({ summary: 'Ambiguous owners', countries: [
      { ref: 'new:one', name: 'One', territory: [{ place: 'province:uppland_province' }] },
      { ref: 'new:two', name: 'Two', territory: [{ place: 'location:norrtalje' }] }
    ] });
    await submit('uppland_province norrtalje');
    await page.waitForFunction(() => /\u540c\u4e00\u5730\u5757/.test(document.querySelector('#ai-chat-status').textContent));
    assert.deepEqual(await getState(), before);
    assert.equal(await page.locator('#ai-edit-preview').isVisible(), false);

    nextReply = () => ({ summary: 'Capital outside the country', countries: [
      { ref: 'new:north', name: 'North', territory: [{ place: 'location:norrtalje' }], capital: 'location:stockholm' }
    ] });
    await submit('norrtalje stockholm');
    await page.waitForFunction(() => /\u65e0\u6cd5\u8bbe\u4e3a\u9996\u90fd/.test(document.querySelector('#ai-chat-status').textContent));
    assert.deepEqual(await getState(), before);
    assert.equal(await page.locator('#ai-edit-preview').isVisible(), false);

    nextReply = () => ({ summary: 'No automatic transfer', countries: [
      { ref: 'new:north', name: 'North', territory: [{ place: 'province:uppland_province' }] }
    ] });
    await submit('uppland_province');
    await page.waitForSelector('#ai-edit-preview[open] #ai-edit-canvas[data-ready=true]');
    assert.match(await page.locator('#ai-edit-change-list').innerText(), /LakesRealm/);
    await page.locator('#cancel-ai-edit-preview').click();
    assert.deepEqual(await getState(), before);
    await page.evaluate(async () => {
      CountryStore.setCapital('lakes', null);
      await MapPainting.whenIdle();
    });
    await page.locator('#review-ai-edit').click();
    await page.waitForFunction(() => /\u5730\u56fe\u5df2\u66f4\u65b0/.test(document.querySelector('#ai-chat-status').textContent));
    assert.equal(await page.locator('#ai-edit-preview').isVisible(), false);

    const beforeScenario = await getState();
    let scenarioRound = 0;
    let modernRef;
    nextReply = body => {
      const text = body.messages.at(-1).content;
      const context = JSON.parse(text.split('\u67e5\u8be2\u7ed3\u679c\uff08JSON\uff09\uff1a\n')[1].split('\n\n')[0]);
      if (scenarioRound++ === 0) {
        const germany = context.\u53ef\u7528\u6807\u8bc6.find(entry =>
          entry.\u5730\u540d === '\u5fb7\u56fd' && entry.ref.startsWith('modern:'));
        assert.ok(germany, 'the prompt supplies a local anchor from the country name alone');
        modernRef = germany.ref;
        assert.ok(context.\u67e5\u8be2.some(entry => entry.\u8303\u56f4 === modernRef && entry.\u5339\u914d.length > 0));
        return { queries: [{ within: modernRef, level: 'location', term: 'berlin' }, 'upper alsace', 'Lorraine'] };
      }
      assert.match(text, /location:berlin/);
      assert.match(text, /province:upper_alsace_province/);
      if (scenarioRound === 2) return { queries: [{ within: 'area:lorraine_area', level: 'location', term: 'metz' }, 'cologne'] };
      if (scenarioRound === 3) return {
        summary: 'Draft needing one corrected place key',
        countries: [{ ref: 'new:germany', name: 'German Empire', territory: [{ place: 'region:missing-place-key' }] }]
      };
      assert.match(text, /region:missing-place-key/);
      assert.match(text, /location:metz/);
      assert.match(text, /location:cologne/);
      return {
        summary: 'One hypothetical post-war settlement',
        assumptions: ['A limited continental settlement. The core uses a present-day approximation.'],
        countries: [{
          ref: 'new:germany', name: 'German Empire', capital: 'location:berlin',
          territory: [{ place: modernRef, exclude: ['location:cologne'] }, { place: 'province:upper_alsace_province' }, { place: 'location:metz' }]
        }]
      };
    };
    await submit('\u5047\u5982\u5fb7\u56fd\u5728\u4e00\u6218\u80dc\u5229\uff0c\u5b83\u7684\u7248\u56fe\u4f1a\u662f\u4ec0\u4e48\u6837\uff1f\u521b\u5efa\u8fd9\u4e2a\u7248\u56fe\u3002');
    await page.waitForSelector('#ai-edit-preview[open] #ai-edit-canvas[data-ready=true]', { timeout: 30000 });
    assert.equal(scenarioRound, 4);
    assert.match(await page.locator('#ai-edit-assumptions').innerText(), /limited continental settlement/);
    assert.match(await page.locator('#ai-edit-change-list').innerText(), /\u79d1\u9686/);
    assert.deepEqual(await getState(), beforeScenario);
    await page.locator('#ai-edit-preview').screenshot({ path: path.join(profile, 'scenario-preview.png') });
    await page.locator('#apply-ai-edit').click();
    await page.waitForSelector('#ai-chat-dialog', { state: 'hidden' });
    const scenario = await getState();
    const germany = scenario.countries.find(country => country.name === 'German Empire');
    assert.equal(scenario.painting.owners[1013], germany.id);
    assert.equal(scenario.painting.owners[3305], germany.id);
    assert.equal(scenario.painting.owners[1206], undefined, 'a named exclusion must affect the painted footprint');
    assert.ok(Object.values(scenario.painting.owners).filter(id => id === germany.id).length > 300);
    await page.locator('#undo-map').click();
    await page.evaluate(() => MapPainting.whenIdle());
    assert.deepEqual(await getState(), beforeScenario);

    await page.locator('#open-ai-chat').click();
    await page.locator('#ai-chat-mode [value=chat]').check();
    nextReply = body => {
      assert.doesNotMatch(body.messages[0].content, /new:north/);
      return 'Ordinary chat still works.';
    };
    await submit('Hello');
    await page.getByText('Ordinary chat still works.', { exact: true }).waitFor();
    assert.deepEqual(errors, []);
    await page.locator('#close-ai-chat').click();

    async function checkTextures(game) {
      await page.click('#open-map-settings');
      await page.selectOption('#map-style', 'game-texture');
      await page.click('#save-map-settings');
      await page.waitForSelector('#save-map-settings:enabled');
      assert.equal(await page.evaluate(()=>MapAppearance.capture().style), 'game-texture',
        await page.textContent('#map-settings-status'));
      await page.click('#close-map-settings');
      const layers = await page.evaluate(async () => {
        const {ground, ocean, land} = await MapStyles.load('game-texture', {strict:true});
        return [ground, ocean, land].map(image => new URL(image.src).pathname.split('/').pop());
      });
      assert.deepEqual(layers, [game+'-game-ground.webp', game+'-game-ocean.webp', game+'-relief.png']);
    }
    await checkTextures('eu5');
    for (const key of ['ck3-867','ck3-1066','ck3-1178','eu4','vic3','hoi4']) {
      const game = key.split('-')[0];
      await page.evaluate(key => mapFiles.switchTemplate({key, fresh:true}), key);
      await page.waitForFunction(key => window.MapTemplate?.key === key && window.MapProject &&
        !document.querySelector('#map').hidden && !document.querySelector('#map').inert &&
        !mapLoading && !restoringMapView && document.querySelector('#project-title').textContent, key);
      await checkTextures(game);
      const initial = await getState();
      const [district, area, seat, plot] = {
        ck3:['米德尔塞克斯','county:c_middlesex','barony:b_london',1527],
        eu4:['伦敦','area:home_counties_area','province:236',236],
        vic3:['伦敦周边','state:STATE_HOME_COUNTIES','province:x7543C8',18819],
        hoi4:['大伦敦区','state:126','province:6103',6103],
      }[game];
      const level = seat.split(':')[0];
      let round = 0;
      nextReply = body => {
        const text = body.messages.at(-1).content;
        const ctx = JSON.parse(text.split('查询结果（JSON）：\n')[1].split('\n\n')[0]);
        assert.equal(ctx.首都地块层级,level);
        assert.ok(ctx.区划层级从大到小.some(([k])=>k===level));
        assert.ok(ctx.地理入口.length);
        assert.equal(ctx.现代参照说明,undefined);
        assert.doesNotMatch(body.messages[0].content,/EU5|location:stockholm/);
        if (round++ === 0) return { queries:[district] };
        assert.ok(ctx.可用标识.some(item=>item.ref===area), area);
        if (round===2) return {queries:[{within:area,level,term:'伦敦'}]};
        assert.equal(ctx.可用标识.find(item=>item.ref===seat)?.上级区划.at(-1),district);
        return {summary:'设置领土和首都',countries:[{ref:'new:capital',name:'测试国家',
          territory:[{place:area}],capital:seat}]};
      };
      await page.click('#open-ai-chat');
      await page.check('#ai-chat-mode [value=edit]');
      await submit('创建一个以伦敦为首都的国家。');
      await page.waitForFunction(()=>document.querySelector('#ai-edit-canvas[data-ready=true]') ||
        document.querySelector('#ai-chat-status').textContent.includes('失败'));
      assert.equal(await page.locator('#ai-edit-preview').isVisible(),true,await page.textContent('#ai-chat-status'));
      assert.deepEqual(await getState(),initial);
      await page.click('#apply-ai-edit');
      await page.waitForSelector('#ai-chat-dialog',{state:'hidden'});
      const result = await getState();
      assert.equal(result.countries.length,1);
      assert.equal(result.countries[0].capital.locationId,plot);
      assert.equal(result.painting.owners[plot],result.countries[0].id);
      await page.evaluate(async()=>MapProject.validateSnapshot(await MapProject.capture()));
      await page.click('#undo-map');
      await page.evaluate(()=>MapPainting.whenIdle());
      assert.deepEqual(await getState(),initial);
      console.log(key,'bundled textures, scoped lookup, AI preview, territory, capital and undo passed');
    }
    assert.deepEqual(errors, []);
    console.log('All map templates passed AI editing and bundled texture checks.');
    console.log('Preview:', path.join(profile, 'preview.png'));
  } finally {
    if (app) await app.close();
    await new Promise(resolve => server.close(resolve));
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
