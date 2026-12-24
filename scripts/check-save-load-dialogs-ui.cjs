const assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path'),{spawn}=require('node:child_process');
const{chromium,_electron}=require(process.env.PLAYWRIGHT_MODULE||'playwright');const root=path.resolve(__dirname,'..'),folder=path.join(root,'output','dialog-test-'+Date.now());
async function check(page,kind){
 const directory=path.join(folder,kind),snapshots=path.join(directory,'snapshots');await fs.mkdir(snapshots,{recursive:true});
 const errors=[];page.on('pageerror',e=>errors.push(e.message));await page.waitForFunction(()=>document.querySelector('#basemap').naturalWidth===16384);await page.evaluate(async()=>{await MapPainting.waitForRender();CountryStore.restore([{id:'current',name:'当前国家',description:'',color:'#c85b51'}]);});
 await page.locator('#save-map').click();await page.waitForFunction(()=>!document.querySelector('#confirm-save').disabled);assert.equal(await page.locator('#cancel-save').count(),0);assert.equal(await page.locator('#save-dialog .country-dialog-footer button').count(),1);
 const button=await page.locator('#confirm-save').boundingBox(),footer=await page.locator('#save-dialog .country-dialog-footer').boundingBox();assert.ok(Math.abs(button.x+button.width/2-footer.x-footer.width/2)<2);
 const overwrite = page.locator('#overwrite-original');
 assert.ok(await overwrite.isDisabled());
 await page.locator('#save-name').fill('ui-save');await page.locator('#confirm-save').click();await page.waitForFunction(()=>document.querySelector('#save-status').textContent.startsWith('已保存：'));await page.evaluate(()=>AIChat.restore([{role:'user',content:'private'},{role:'assistant',content:'answer'}]));
 assert.ok(await overwrite.isChecked());
 await overwrite.uncheck();
 assert.equal(await page.inputValue('#save-name'),'ui-save_副本');
 await page.fill('#save-name','alternative');
 await overwrite.check();
 assert.equal(await page.inputValue('#save-name'),'ui-save');
 await overwrite.uncheck();
 assert.equal(await page.inputValue('#save-name'),'alternative');
 await overwrite.check();
 await page.locator('#share-copy').check();
 assert.ok(await overwrite.isDisabled() && !await overwrite.isChecked());
 await page.locator('#confirm-save').click();
 await page.waitForFunction(()=>document.querySelector('#save-status').textContent.includes('_分享.mapdesign'));
 const copy=JSON.parse(await fs.readFile(path.join(snapshots,'ui-save_分享.mapdesign'),'utf8'));
 assert.ok(!('aiChat' in copy)&&!('aiPromptId' in copy)&&copy.thumbnail.startsWith('data:image/png'));
 assert.equal(await page.evaluate(()=>AIChat.capture().length),2);
 await fs.unlink(path.join(snapshots,'ui-save_分享.mapdesign'));
 await page.locator('#close-save-dialog').click();assert.ok((await fs.stat(path.join(snapshots,'ui-save.mapdesign'))).isFile());await fs.unlink(path.join(snapshots,'ui-save.mapdesign'));
 const original=await page.evaluate(()=>MapProject.capture()),saved={...original,countries:[{id:'saved',name:'加载后的国家',description:'',color:'#499483'}],view:{...original.view,zoom:950,adminLevel:'area',paintLevel:'province',namesEnabled:false,boundaryDisplay:'countries',boundariesHidden:true}};
 await fs.writeFile(path.join(snapshots,'A.mapdesign'),JSON.stringify(saved));await fs.writeFile(path.join(snapshots,'B.json'),JSON.stringify({...original,thumbnail:copy.thumbnail}));const outside=path.join(directory,'outside.mapdesign');await fs.writeFile(outside,'outside sentinel');await fs.writeFile(path.join(snapshots,'keep.txt'),'not a snapshot');
 await page.locator('#nav-home').click();await page.locator('#open-snapshot').click();await page.waitForFunction(()=>document.querySelectorAll('.snapshot-entry').length===2&&!document.querySelector('#open-snapshot').disabled);
 assert.equal(await page.locator('#refresh-snapshots').count(),0);assert.equal(await page.locator('#cancel-load').count(),0);assert.equal(await page.locator('#load-selected-snapshot').isDisabled(),true);assert.equal(await page.locator('#delete-selected-snapshot').isDisabled(),true);
 const a=page.locator('.snapshot-entry[data-snapshot="A.mapdesign"]'),b=page.locator('.snapshot-entry[data-snapshot="B.json"]');await b.click();assert.equal(await b.getAttribute('aria-pressed'),'true');assert.equal(await a.getAttribute('aria-pressed'),'false');assert.deepEqual(await page.evaluate(()=>CountryStore.list()),original.countries);assert.equal(await page.locator('#load-dialog').evaluate(d=>d.open),true);
 for (const selector of ['.snapshot-entry','.snapshot-entry strong','.snapshot-entry small']) {
   const starts=await page.locator(selector).evaluateAll(els=>els.map(el=>el.getBoundingClientRect().left));
   assert.equal(starts[0],starts[1]);
 }
 await a.click();await b.locator('.snapshot-thumb').click();assert.equal(await b.getAttribute('aria-pressed'),'true');
 const beforeRename=await fs.readFile(path.join(snapshots,'B.json'),'utf8');
 const pencil=()=>page.locator('.snapshot-row').filter({has:page.locator('[data-snapshot="B.json"]')}).locator('.snapshot-rename');
 await pencil().click();const nameInput=page.getByRole('textbox',{name:'新的快照名称'});await nameInput.fill('../bad');await nameInput.press('Enter');await page.waitForFunction(()=>document.querySelector('#snapshot-library-status').textContent.includes('无效字符'));
 await fs.writeFile(path.join(snapshots,'Collision.json'),'collision sentinel');await nameInput.fill('Collision');await nameInput.press('Enter');await page.waitForFunction(()=>document.querySelector('#snapshot-library-status').textContent.includes('同名快照已存在'));assert.equal(await fs.readFile(path.join(snapshots,'Collision.json'),'utf8'),'collision sentinel');await fs.unlink(path.join(snapshots,'Collision.json'));await nameInput.fill('A');await nameInput.press('Enter');await page.waitForFunction(()=>document.querySelector('#snapshot-library-status').textContent.startsWith('已重命名：'));assert.equal(await fs.readFile(path.join(snapshots,'A.json'),'utf8'),beforeRename);await assert.rejects(fs.access(path.join(snapshots,'B.json')));
 const renamed=()=>page.locator('.snapshot-row').filter({has:page.locator('[data-snapshot="A.json"]')}).locator('.snapshot-rename');await renamed().click();await nameInput.fill('cancel');await nameInput.press('Escape');assert.equal(await page.locator('.snapshot-rename-form').count(),0);
 await renamed().click();await nameInput.fill('A');await nameInput.press('Enter');await page.waitForFunction(()=>document.querySelector('#snapshot-library-status').textContent.startsWith('已重命名：')&&!document.querySelector('#close-load-dialog').disabled);
 await page.getByRole('button',{name:'取消重命名'}).count().then(async count=>{if(count)await page.getByRole('button',{name:'取消重命名'}).click();});
 await renamed().click();await nameInput.fill('B');await nameInput.press('Enter');await page.waitForFunction(()=>document.querySelector('#snapshot-library-status').textContent==='已重命名：B.json');assert.equal(await fs.readFile(path.join(snapshots,'B.json'),'utf8'),beforeRename);assert.equal(await b.getAttribute('aria-pressed'),'true');assert.deepEqual(await page.evaluate(()=>CountryStore.list()),original.countries);
 const left=await page.locator('#load-selected-snapshot').boundingBox(),right=await page.locator('#delete-selected-snapshot').boundingBox(),row=await page.locator('#load-dialog .country-dialog-footer').boundingBox();assert.ok(Math.abs(left.y-right.y)<1);assert.ok(Math.abs(left.width-right.width)<1);assert.ok(Math.abs((left.x+right.x+right.width)/2-row.x-row.width/2)<2);
 await page.locator('#load-dialog').screenshot({path:path.join(directory,'load-dialog.png')});await page.locator('#delete-selected-snapshot').click();await page.locator('#delete-project [value=delete]').click();await page.waitForFunction(()=>document.querySelector('#snapshot-library-status').textContent.startsWith('已删除：')&&!document.querySelector('#close-load-dialog').disabled);await assert.rejects(fs.access(path.join(snapshots,'B.json')));assert.ok((await fs.stat(path.join(snapshots,'A.mapdesign'))).isFile());assert.deepEqual(await page.evaluate(()=>CountryStore.list()),original.countries);assert.equal(await page.locator('#load-selected-snapshot').isDisabled(),true);
 // Reload on the home screen so the first snapshot load starts without a basemap.
 await page.locator('#close-load-dialog').click();
 await page.reload();
 assert.equal(await page.locator('#basemap').getAttribute('src'),null);
 await page.locator('#open-snapshot').click();
 await a.click();await page.locator('#load-selected-snapshot').click();await page.waitForFunction(()=>!document.querySelector('#load-dialog').open&&location.hash==='#map');assert.deepEqual(await page.evaluate(()=>CountryStore.list()),saved.countries);
 assert.equal(await page.locator('#admin-level').inputValue(),'province');
 assert.equal(await page.locator('#toggle-boundaries').inputValue(),'countries');
 assert.equal(await page.locator('#map-zoom').inputValue(),'950');
 const edited=saved.countries.map(c=>({...c,description:'覆盖更新'}));await page.evaluate(c=>CountryStore.restore(c),edited);
 await page.locator('#save-map').click();await page.waitForFunction(()=>!document.querySelector('#save-name').disabled);assert.equal(await page.locator('#save-name').inputValue(),'A');assert.equal(await page.locator('#save-directory').inputValue(),snapshots);assert.ok((await page.locator('#save-overwrite-hint').textContent()).includes('将覆盖原 Snapshot'));
 await page.locator('#confirm-save').click();await page.waitForFunction(()=>document.querySelector('#save-status').textContent.startsWith('已保存：'));assert.deepEqual(JSON.parse(await fs.readFile(path.join(snapshots,'A.mapdesign'),'utf8')).countries,edited);
 const originalBytes=await fs.readFile(path.join(snapshots,'A.mapdesign'),'utf8');await page.locator('#save-name').fill('另存地图');assert.ok((await page.locator('#save-overwrite-hint').textContent()).includes('另存为新的'));
 await page.locator('#confirm-save').click();await page.waitForFunction(()=>document.querySelector('#save-status').textContent.includes('另存地图.mapdesign')&&document.querySelector('#save-status').textContent.startsWith('已保存：'));assert.equal(await fs.readFile(path.join(snapshots,'A.mapdesign'),'utf8'),originalBytes);await page.locator('#close-save-dialog').click();
 await page.reload();await page.waitForFunction(()=>document.querySelector('#basemap').naturalWidth===16384);await page.locator('#save-map').click();await page.waitForFunction(()=>!document.querySelector('#save-name').disabled);assert.equal(await page.locator('#save-name').inputValue(),'另存地图');await page.locator('#close-save-dialog').click();
 await fs.writeFile(path.join(snapshots,'Legacy.json'),JSON.stringify(saved));await page.locator('#nav-home').click();await page.locator('#open-snapshot').click();await page.locator('[data-snapshot="Legacy.json"]').click();await page.locator('#load-selected-snapshot').click();await page.waitForFunction(()=>!document.querySelector('#load-dialog').open);
 await page.locator('#save-map').click();await page.waitForFunction(()=>!document.querySelector('#save-name').disabled);assert.equal(await page.locator('#save-name').inputValue(),'Legacy');assert.equal(await page.locator('#save-extension').textContent(),'.json');await page.evaluate(c=>CountryStore.restore(c),edited);await page.locator('#confirm-save').click();await page.waitForFunction(()=>document.querySelector('#save-status').textContent.startsWith('已保存：'));assert.deepEqual(JSON.parse(await fs.readFile(path.join(snapshots,'Legacy.json'),'utf8')).countries,edited);await assert.rejects(fs.access(path.join(snapshots,'Legacy.mapdesign')));await page.locator('#close-save-dialog').click();
 await page.evaluate(()=>MapProject.createBlank());await page.locator('#save-map').click();await page.waitForFunction(()=>!document.querySelector('#save-name').disabled);assert.ok((await page.locator('#save-name').inputValue()).startsWith('snapshot_'));assert.equal(await page.locator('#save-overwrite-hint').isVisible(),false);await page.locator('#close-save-dialog').click();
 await fs.unlink(path.join(snapshots,'Legacy.json'));await fs.unlink(path.join(snapshots,'另存地图.mapdesign'));await fs.writeFile(path.join(snapshots,'A.mapdesign'),JSON.stringify(saved));await page.evaluate(c=>CountryStore.restore(c),saved.countries);
 const forbidden=await page.evaluate(async()=>{for(const name of ['../outside.mapdesign','keep.txt']){try{if(window.mapFiles)await mapFiles.deleteSnapshot(name);else{const response=await fetch('/api/snapshot-delete',{method:'POST',headers:{'Content-Type':'application/json','X-MapDesigner-Request':'1'},body:JSON.stringify({name})});if(!response.ok)continue;}return false;}catch{}}return true;});assert.equal(forbidden,true);assert.equal(await fs.readFile(outside,'utf8'),'outside sentinel');assert.equal(await fs.readFile(path.join(snapshots,'keep.txt'),'utf8'),'not a snapshot');
 await page.locator('#nav-home').click();await page.locator('#open-snapshot').click();await a.waitFor();assert.equal(await page.locator('#load-selected-snapshot').isDisabled(),true);await a.click();await page.locator('#delete-selected-snapshot').click();await page.locator('#delete-project [value=delete]').click();await page.waitForFunction(()=>document.querySelectorAll('.snapshot-entry').length===0&&document.querySelector('#snapshot-library-status').textContent.includes('已没有'));assert.equal(await page.locator('#delete-selected-snapshot').isDisabled(),true);assert.deepEqual(await page.evaluate(()=>CountryStore.list()),saved.countries);await page.locator('#close-load-dialog').click();
 await page.evaluate(()=>MapProject.createBlank());
 await page.click('#save-map');
 await page.waitForSelector('#confirm-save:enabled');
 const pngTab = page.locator('[name=save-type][value=png]');
 await pngTab.check();
 assert.ok(await overwrite.isDisabled());
 await page.fill('#save-name','original');
 await page.click('#confirm-save');
 await page.waitForFunction(()=>document.querySelector('#save-status').textContent.startsWith('已保存'),null,{timeout:120000});
 await page.click('#close-save-dialog');
 const pngFile = path.join(directory,'png','original.png');
 const first = await fs.stat(pngFile);
 await page.click('#save-map');
 await page.waitForSelector('#confirm-save:enabled');
 await pngTab.check();
 assert.ok(await overwrite.isEnabled() && !await overwrite.isChecked());
 await overwrite.check();
 assert.equal(await page.inputValue('#save-name'),'original');
 assert.equal(await page.inputValue('#save-directory'),path.dirname(pngFile));
 await page.locator('[name=save-type][value=snapshot]').check();
 assert.ok(await overwrite.isDisabled());
 await pngTab.check();
 assert.ok(await overwrite.isChecked());
 await page.click('#confirm-save');
 await page.waitForFunction(()=>document.querySelector('#save-status').textContent.startsWith('已保存'),null,{timeout:120000});
 assert.ok((await fs.stat(pngFile)).mtimeMs>first.mtimeMs);
 await page.click('#close-save-dialog');
 await page.evaluate(()=>MapProject.createBlank());
 await page.click('#save-map');
 await page.waitForSelector('#confirm-save:enabled');
 await pngTab.check();
 assert.ok(await overwrite.isDisabled());
 await page.click('#close-save-dialog');
 assert.deepEqual(errors,[]);console.log(kind+': centered save, selection-before-load, selected-only deletion, empty state, current map preservation and path restrictions passed.');
}
(async()=>{
 await fs.mkdir(folder,{recursive:true});const settings=require('./global-settings.cjs').initial();
 const browserDir=path.join(folder,'browser'),nativeDir=path.join(folder,'desktop');for(const dir of [browserDir,nativeDir]){await fs.mkdir(dir,{recursive:true});await fs.writeFile(path.join(dir,'settings.json'),JSON.stringify({...settings,files:{snapshot:path.join(dir,'snapshots'),png:path.join(dir,'png')}}));}
 const port=4185,server=spawn(process.execPath,['scripts/preview.cjs'],{cwd:root,env:{...process.env,MAPDESIGNER_PREVIEW_PORT:String(port),MAPDESIGNER_SETTINGS_FILE:path.join(browserDir,'settings.json')},windowsHide:true,stdio:['ignore','pipe','pipe']});
 try{
  await new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(Error('Preview startup timeout')),10000);server.stdout.on('data',data=>{if(String(data).includes('MapDesigner:')){clearTimeout(timer);resolve();}});server.once('error',reject);server.once('exit',code=>{clearTimeout(timer);reject(Error('Preview exited '+code));});});
  const browser=await chromium.launch({channel:'msedge',headless:true});try{const page=await browser.newPage({viewport:{width:1440,height:920}});await page.goto(`http://127.0.0.1:${port}/#map`);await check(page,'browser');}finally{await browser.close();}
 }finally{server.kill();}
 const app=await _electron.launch({executablePath:path.join(root,'node_modules/electron/dist/electron.exe'),args:[root],env:{...process.env,MAPDESIGNER_TEST_PROFILE:path.join(nativeDir,'profile'),MAPDESIGNER_SETTINGS_FILE:path.join(nativeDir,'settings.json')}});try{const page=await app.firstWindow();await page.evaluate(()=>location.hash='map');await check(page,'desktop');}finally{await app.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
