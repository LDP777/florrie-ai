import { beforeEach, afterEach, describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, readFile, writeFile, rm, readdir, chmod, symlink, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { backup, verify, extract, inventory, checkLatest } from '../../scripts/private-files.mjs';

const project = 'a'.repeat(20);
const now = Date.parse('2026-05-10T12:00:00Z');
const expires = '2026-05-17T00:00:00Z';
const key = randomBytes(32);
let root, objects, storage, setup, approval, downloads;
function file(owner, name) {
  return { path:owner + '/gallery/' + name, id:randomUUID(), updated_at:'2026-05-01T00:00:00Z',
    bytes: Buffer.from('private test fixture ' + name) };
}
const version = ({path,id,updated_at}) => ({path,id,updated_at});
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(),'private-files-'));
  const owner = randomUUID();
  objects = [file(owner,'first.png'), file(owner,'second.png'), file(randomUUID(),'third.png')];
  downloads = 0;
  storage = {
    getBucket:async id => ({data:{id,public:false}}),
    from(bucket) {
      expect(bucket).toBe('florrie-private');
      return {
        async list(prefix,{offset}) {
          const children = new Map();
          for (const item of objects) {
            if (prefix && !item.path.startsWith(prefix + '/')) continue;
            const parts = item.path.slice(prefix ? prefix.length + 1 : 0).split('/');
            const name = parts[0];
            children.set(name,parts.length > 1 ? {name,id:null,metadata:null} : {
              name,id:item.id,updated_at:item.updated_at,metadata:{size:item.bytes.length,eTag:'test-tag'},
            });
          }
          // Intentionally return less than the requested page size.
          return {data:[...children.values()].slice(offset,offset+1)};
        },
        async download(path) {
          downloads++;
          return {data:new Blob([objects.find(o=>o.path===path).bytes])};
        },
      };
    },
  };
  setup = { storage, root, project, key, expires, now };
  approval = { project, checkedAt:new Date(now).toISOString(), erasureChecked:true, files:[version(objects[0])] };
});
afterEach(async () => rm(root,{recursive:true,force:true}));
async function snapshot() {
  const { directory } = await backup(setup);
  return { dir:join(root,directory), project, key, now };
}

describe('private file recovery', () => {
  it('checks a paginated private inventory without fetching media, then verifies offline', async () => {
    expect(await inventory(storage)).toHaveLength(3);
    expect(downloads).toBe(0);
    const saved = await snapshot();
    expect(downloads).toBe(3);
    expect(await verify(saved)).toMatchObject({files:3,expires});
    for (const name of await readdir(saved.dir)) {
      const path = join(saved.dir,name);
      expect((await stat(path)).mode & 0o077).toBe(0);
      const bytes = await readFile(path);
      expect(bytes.includes('private test fixture')).toBe(false);
      expect(bytes.includes('first.png')).toBe(false);
      expect(bytes.includes(objects[0].id)).toBe(false);
    }
  });
  it('recovers the exact approved bytes in isolation and leaves a removed photo and another salon out', async () => {
    const saved = await snapshot();
    const result = await extract({...saved,root,approval});
    const dir = join(root,result.directory);
    expect(result.files).toBe(1);
    expect(await readFile(join(dir,objects[0].path))).toEqual(objects[0].bytes);
    for (const item of objects.slice(1)) await expect(stat(join(dir,item.path))).rejects.toThrow();
    expect((await extract({...saved,root,approval})).directory).not.toBe(result.directory);
  });
  it('refuses stale reviews, other projects, deleted or replaced versions and mixed approval lists', async () => {
    const saved = await snapshot();
    for (const change of [
      {erasureChecked:false}, {project:'b'.repeat(20)}, {checkedAt:'2026-05-01T00:00:00Z'},
      {files:[]}, {files:[{...approval.files[0],path:objects[2].path}]},
      {files:[...approval.files,{...version(objects[1]),id:randomUUID()}]},
      {files:[{...approval.files[0],updated_at:'2026-05-02T00:00:00Z'}]},
    ]) await expect(extract({...saved,root,approval:{...approval,...change}})).rejects.toThrow();
    expect(await readdir(root)).toHaveLength(1);
  });
  it('rejects wrong keys, wrong projects, expiry and a modified manifest', async () => {
    const saved = await snapshot();
    for (const change of [{key:randomBytes(32)}, {project:'b'.repeat(20)}, {now:Date.parse(expires)}]) {
      await expect(verify({...saved,...change})).rejects.toThrow();
    }
    const path = join(saved.dir,'manifest.bin'), bytes = await readFile(path);
    bytes[30] ^= 1;
    await writeFile(path,bytes);
    await expect(verify(saved)).rejects.toThrow();
  });
  it.each(['tamper','missing','symlink','splice'])('leaves no recovered data after %s, even on an unrequested file',async mode=>{
    const saved = await snapshot(), path = join(saved.dir,'2.bin');
    if (mode === 'tamper') {
      const bytes = await readFile(path); bytes[31] ^= 1; await writeFile(path,bytes);
    } else if (mode === 'splice') {
      const other = await snapshot(); await writeFile(path,await readFile(join(other.dir,'2.bin')));
    } else {
      await rm(path);
      if (mode === 'symlink') await symlink(join(saved.dir,'1.bin'),path);
    }
    await expect(extract({...saved,root,approval})).rejects.toThrow();
    expect((await readdir(root)).every(name=>name.startsWith('snapshot-'))).toBe(true);
  });
  it('never publishes a partial snapshot after a changed listing, empty bucket or download error',async()=>{
    const original = storage.from.bind(storage);
    storage.from = b => ({...original(b),download:async path=>{
      const result = await original(b).download(path); objects[0].id=randomUUID(); return result;
    }});
    await expect(backup(setup)).rejects.toThrow('changed');
    storage.from = b => ({...original(b),download:async()=>({error:{message:'private detail'}})});
    await expect(backup(setup)).rejects.toThrow('storage read failed');
    objects=[];
    await expect(backup(setup)).rejects.toThrow('empty');
    expect(await readdir(root)).toEqual([]);
  });
  it('runs the offline CLI without service credentials and never prints private paths or key material',async()=>{
    const saved = await snapshot();
    const keyFile = join(root,'fixture.key'), list = join(root,'selection.json');
    await writeFile(keyFile,key,{ mode:0o600 });
    await writeFile(list,JSON.stringify(approval),{ mode:0o600 });
    const run = (...args) => spawnSync(process.execPath,[
      '--import', 'data:text/javascript,Date.now%3D()%3D%3E' + now,
      fileURLToPath(new URL('../../scripts/private-files.mjs',import.meta.url)),...args,
    ], { encoding:'utf8', env:{ FLORRIE_BACKUP_PROJECT:project, FLORRIE_BACKUP_KEY_FILE:keyFile } });
    const verified = run('verify',saved.dir);
    expect(verified.status).toBe(0);
    expect(JSON.parse(verified.stdout).files).toBe(3);
    const restored = run('extract',saved.dir,list,root);
    expect(restored.status).toBe(0);
    expect(JSON.parse(restored.stdout).files).toBe(1);
    expect(restored.stdout).not.toContain('first.png');
    await chmod(keyFile,0o644);
    const rejected = run('verify',saved.dir);
    expect(rejected.status).not.toBe(0);
    expect(rejected.stderr).not.toContain(root);
  });
  it('rejects traversal, public buckets and shared destinations',async()=>{
    const path = objects[0].path;
    objects[0].path=path.replace('gallery','..');
    await expect(backup(setup)).rejects.toThrow();
    objects[0].path=path;
    await chmod(root,0o755);
    await expect(backup(setup)).rejects.toThrow('private path');
    storage.getBucket=async id=>({data:{id,public:true}});
    await expect(inventory(storage)).rejects.toThrow('visibility');
    expect(downloads).toBe(0);
  });
});

it('detects a missed or damaged backup independently of file timestamps and older good copies',async()=>{
  const check=(at=now,extra={})=>checkLatest({root,project,key,maxHours:26,now:at,...extra});
  await expect(check()).rejects.toThrow();
  await snapshot();
  expect(await check(now+3600000)).toMatchObject({files:3,ageMinutes:60});
  await expect(check(now+27*3600000)).rejects.toThrow();
  await expect(check(now,{key:randomBytes(32)})).rejects.toThrow();
  const newer=await backup({...setup,now:now+26*3600000});
  expect(await check(now+27*3600000)).toMatchObject({ageMinutes:60});
  await writeFile(join(root,newer.directory,'0.bin'),Buffer.alloc(4));
  await expect(check(now+26*3600000)).rejects.toThrow();
});
