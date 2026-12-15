const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const root = path.resolve(__dirname, '..');

function defaults() {
  return require('./global-settings.cjs').read().files;
}
// Enough for the largest template (16384 × 8192 RGBA) even with incompressible
// pixels, scanline filters, DEFLATE overhead and PNG chunk headers.
const maxPngSize = 544 * 1024 * 1024;
async function* pngBytes(source, size) {
  let received = 0;
  const signature = Buffer.alloc(8), end = Buffer.alloc(12);
  for await (const chunk of source) {
    if (!(chunk instanceof Uint8Array) || !chunk.length || received + chunk.length > size) {
      throw new Error('PNG 数据块无效。');
    }
    if (received < signature.length) signature.set(chunk.subarray(0, signature.length - received), received);
    const start = size - end.length;
    if (received + chunk.length > start) end.set(chunk.subarray(Math.max(0, start - received)), Math.max(0, received - start));
    received += chunk.length;
    yield chunk;
  }
  if (received !== size || signature.toString('hex') !== '89504e470d0a1a0a' ||
      end.toString('hex') !== '0000000049454e44ae426082') throw new Error('PNG 图片数据无效或不完整。');
}
async function saveFile(request, pngSource) {
  if (!request || !['snapshot', 'png'].includes(request.type)) throw new Error('未知的保存格式。');
  const name = typeof request.name === 'string' ? request.name.trim() : '';
  if (!name || name.length > 160 || /[<>:"/\\|?*\x00-\x1f]/.test(name) || /[. ]$/.test(name) || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name)) throw new Error('名称包含无效字符，请修改。');
  if (typeof request.directory !== 'string' || !path.isAbsolute(request.directory)) throw new Error('请填写完整的保存文件夹路径。');
  const extension = request.type === 'snapshot' && request.extension === '.json' ? '.json' : request.type === 'snapshot' ? '.mapdesign' : '.png';
  const fileName = name.toLowerCase().endsWith(extension) ? name : name + extension;
  const directory = path.resolve(request.directory);
  const target = path.join(directory, fileName);
  let bytes;
  if (request.type === 'snapshot') {
    if (typeof request.text !== 'string' || Buffer.byteLength(request.text) > 16 * 1024 * 1024) throw new Error('快照文件过大。');
    const snapshot = JSON.parse(request.text.replace(/^\uFEFF/, ''));
    if (snapshot.format !== 'MapDesignerSnapshot' || snapshot.formatVersion !== 1) throw new Error('快照格式无效。');
    bytes = Buffer.from(request.text, 'utf8');
  } else {
    if (!pngSource || !Number.isSafeInteger(request.size) || request.size < 57) throw new Error('PNG 图片数据无效。');
    if (request.size > maxPngSize) throw new Error('PNG 文件超过整图导出大小上限。');
    bytes = pngBytes(pngSource, request.size);
  }
  await fs.mkdir(directory, { recursive: true });
  try {
    await fs.access(target);
    if (!request.overwrite) return { exists: true, path: target };
  } catch (error) { if (error.code !== 'ENOENT') throw error; }
  const temporary = path.join(directory, `.${fileName}.${crypto.randomUUID()}.tmp`);
  try {
    await fs.writeFile(temporary, bytes, { flag: 'wx' });
    if (request.overwrite) await fs.rename(temporary, target);
    else {
      try { await fs.copyFile(temporary, target, require('node:fs').constants.COPYFILE_EXCL); }
      catch (error) { if (error.code === 'EEXIST') return { exists: true, path: target }; throw error; }
    }
    return { saved: true, path: target };
  } finally { await fs.unlink(temporary).catch(() => {}); }
}
async function listSnapshots() {
  const directory = defaults().snapshot;
  await fs.mkdir(directory, { recursive: true });
  const entries = await fs.readdir(directory, { withFileTypes: true });
  const files = await Promise.all(entries.filter(entry => entry.isFile() && /\.(mapdesign|json)$/i.test(entry.name)).map(async entry => {
    const stat = await fs.stat(path.join(directory, entry.name));
    let thumbnail;
    if (stat.size <= 16 * 1024 * 1024) {
      try {
        const handle = await fs.open(path.join(directory, entry.name), 'r');
        try {
          const tail = Buffer.alloc(Math.min(stat.size, 128 * 1024));
          await handle.read(tail, 0, tail.length, stat.size - tail.length);
          thumbnail = /"thumbnail"\s*:\s*"(data:image\/png;base64,[a-zA-Z0-9+/=]+)"\s*}\s*$/.exec(tail.toString())?.[1];
        } finally { await handle.close(); }
      } catch { /* Older snapshots use a text-only row. */ }
    }
    return { name: entry.name, thumbnail, modifiedAt: stat.mtime.toISOString(), size: stat.size };
  }));
  files.sort((a, b) => b.modifiedAt.localeCompare(a.modifiedAt) || a.name.localeCompare(b.name));
  return { directory, files };
}
async function readSnapshot(name) {
  if (typeof name !== 'string' || path.basename(name) !== name || !/\.(mapdesign|json)$/i.test(name)) throw new Error('快照文件名无效。');
  const directory = await fs.realpath(defaults().snapshot);
  const target = await fs.realpath(path.join(directory, name));
  if (path.dirname(target).toLowerCase() !== directory.toLowerCase()) throw new Error('只能加载默认文件夹中的快照。');
  const stat = await fs.stat(target);
  if (!stat.isFile() || stat.size > 16 * 1024 * 1024) throw new Error('快照文件无效或过大。');
  return { text: await fs.readFile(target, 'utf8'), path: target };
}
async function importSnapshot(request) {
  if (!request || typeof request.name !== 'string') throw new Error('快照文件名无效。');
  const name = path.basename(request.name).replace(/\.(mapdesign|json)$/i, '');
  for (let i = 1; i <= 10000; i++) {
    const result = await saveFile({ type: 'snapshot', name: i === 1 ? name : `${name} (${i})`, directory: defaults().snapshot, text: request.text });
    if (result.saved) return result;
  }
  throw new Error('同名快照过多，请重命名后导入。');
}
async function deleteSnapshot(name, remove = fs.unlink) {
  if (typeof name !== 'string' || path.basename(name) !== name || !/\.(mapdesign|json)$/i.test(name)) throw new Error('快照文件名无效。');
  const directory=await fs.realpath(defaults().snapshot),target=path.join(directory,name);
  const stat=await fs.lstat(target);
  if(!stat.isFile()||stat.isSymbolicLink())throw new Error('只能删除默认文件夹中的快照文件。');
  const resolved=await fs.realpath(target);
  if(path.dirname(resolved).toLowerCase()!==directory.toLowerCase())throw new Error('只能删除默认文件夹中的快照。');
  await remove(target);return{deleted:true,name};
}
async function renameSnapshot({name,newName}={}) {
  if(typeof name!=='string'||path.basename(name)!==name||! /\.(mapdesign|json)$/i.test(name))throw new Error('快照文件名无效。');
  const stem=typeof newName==='string'?newName.trim():'';
  if(!stem||stem.length>160||/[<>:"/\\|?*\x00-\x1f]/.test(stem)||/[. ]$/.test(stem)||/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(stem))throw new Error('名称包含无效字符，请修改。');
  const filename=stem+path.extname(name),directory=await fs.realpath(defaults().snapshot),source=path.join(directory,name),target=path.join(directory,filename);
  const stat=await fs.lstat(source);
  if(!stat.isFile()||stat.isSymbolicLink()||path.dirname(await fs.realpath(source)).toLowerCase()!==directory.toLowerCase())throw new Error('只能重命名默认文件夹中的快照文件。');
  if(filename===name)return{renamed:true,name:filename};
  try{await fs.copyFile(source,target,require('node:fs').constants.COPYFILE_EXCL);}
  catch(error){if(error.code==='EEXIST')throw new Error('同名快照已存在，请换一个名称。');throw error;}
  try{await fs.unlink(source);}catch(error){await fs.unlink(target).catch(()=>{});throw error;}
  return{renamed:true,name:filename};
}
module.exports = { defaults, saveFile, listSnapshots, readSnapshot, importSnapshot, deleteSnapshot, renameSnapshot };
