const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const zlib = require('node:zlib');
const { _electron } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');

// Decode every scanline and verify every chunk, including the final IEND.
async function checkImage(file) {
  const png = await fs.readFile(file);
  assert.equal(png.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
  assert.equal(png.readUInt32BE(16), 16384);
  assert.equal(png.readUInt32BE(20), 8192);
  const stream = zlib.createInflate();
  let raw = 0, type;
  const decoded = (async () => { for await (const block of stream) raw += block.length; })();
  for (let pos = 8; pos < png.length;) {
    const end = pos + 8 + png.readUInt32BE(pos);
    type = png.toString('ascii', pos + 4, pos + 8);
    assert.equal(zlib.crc32(png.subarray(pos + 4, end)), png.readUInt32BE(end));
    if (type === 'IDAT') stream.write(png.subarray(pos + 8, end));
    pos = end + 4;
  }
  stream.end();
  await decoded;
  assert.equal(type, 'IEND');
  assert.equal(raw, 8192 * (16384 * 4 + 1));
  console.log(png.length, 'bytes, 16384 × 8192, all CRCs and decompressed size verified.');
  assert.ok(png.length > 67.5 * 1024 * 1024, 'Test image should exceed the old limit');
}

async function main() {
  const packaged = process.env.MAPDESIGNER_PACKAGED_EXE;
  await fs.mkdir('.cache', { recursive: true });
  const dir = await fs.mkdtemp(path.resolve('.cache/png-export-'));
  const app = await _electron.launch({
    executablePath: packaged || require('electron'), args: packaged ? [] : [process.cwd()],
    env: { ...process.env, MAPDESIGNER_TEST_PROFILE: dir }
  });
  try {
    const page = await app.firstWindow();
    await page.click('#create-map');
    await page.click('#show-scenarios');
    await page.click('[data-scenario="eu5-1337"]');
    await page.waitForFunction(() => document.querySelector('#project-title').textContent.includes('1337'));
    await page.click('#open-map-settings');
    await page.selectOption('#map-style', 'game-texture');
    await page.click('#save-map-settings');
    await page.waitForSelector('#save-map-settings:enabled');
    await page.click('#close-map-settings');
    assert.equal(await page.evaluate(() => MapAppearance.capture().style), 'game-texture');
    await page.click('#save-map');
    await page.check('[name=save-type][value=png]');
    await page.fill('#save-name', '整图');
    await page.fill('#save-directory', dir);
    await page.click('#confirm-save');
    await page.waitForSelector('#confirm-save:enabled', {timeout: 300000});
    const result = await page.textContent('#save-status');
    console.log(result);
    assert.match(result, /^已保存/);
    const file = path.join(dir, '整图.png');
    await checkImage(file);
    const before = await fs.stat(file);
    const protectedFile = await page.evaluate(async directory => {
      const request = { type: 'png', name: '整图', directory, size: 8 * 1024 * 1024 };
      const conflict = await mapFiles.savePNG(request, () => { throw Error('Unexpected read'); });
      const interrupted = await mapFiles.savePNG({ ...request, overwrite: true }, (offset, length) =>
        new Uint8Array(offset ? length - 1 : length)).then(() => false, () => true);
      return conflict.exists && interrupted;
    }, dir);
    assert.ok(protectedFile);
    const after = await fs.stat(file);
    assert.equal(after.size, before.size);
    assert.equal(after.mtimeMs, before.mtimeMs);
    assert.ok(!(await fs.readdir(dir)).some(name => name.endsWith('.tmp')));
  } finally { await app.close(); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
