// Offline verification and extraction do not initialise a Supabase client.
// See docs/private-file-recovery.md for authorisation and erasure checks.
import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID } from 'node:crypto';
import { lstat, readFile, writeFile, mkdir, mkdtemp, rename, rm, readdir } from 'node:fs/promises';
import { join, dirname, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const bucket = 'florrie-private';
const version = 'florrie-private-v1';
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const fileLimit = 128 * 1024 * 1024;
const manifestLimit = 16 * 1024 * 1024;
const ensure = (condition, reason = 'invalid input') => {
  if (!condition) throw new Error(reason);
};
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const encode = value => Buffer.from(JSON.stringify(value));
const utc = value => typeof value === 'string' && value.endsWith('Z') && Number.isFinite(Date.parse(value));
const identity = item => JSON.stringify([item.path, item.id, item.updated_at]);
const summary = items => ({ files: items.length, bytes: items.reduce((n, item) => n + item.size, 0) });

function validatePath(path) {
  const parts = path.split('/');
  ensure(uuid.test(parts[0]) && parts.length <= 16);
  for (const part of parts) {
    ensure(part.length && part !== '.' && part !== '..' && !/[\\%?#\x00-\x1f\x7f]/.test(part));
  }
}

function validateItem(item) {
  validatePath(item.path);
  ensure(item.path.includes('/') && uuid.test(item.id) && Number.isFinite(Date.parse(item.updated_at)));
  ensure(Number.isSafeInteger(item.size) && item.size >= 0 && item.size <= fileLimit);
  ensure(typeof item.etag === 'string' && item.etag.length > 0);
}

function checked(response) {
  ensure(!response.error && response.data != null, 'storage read failed');
  return response.data;
}

export async function inventory(storage) {
  const info = checked(await storage.getBucket(bucket));
  ensure(info.id === bucket && info.public === false, 'wrong bucket or visibility');
  const store = storage.from(bucket), seen = new Set(), files = [];
  async function visit(prefix) {
    for (let offset = 0; ; ) {
      const page = checked(await store.list(prefix, { limit:100, offset, sortBy:{ column:'name', order:'asc' } }));
      ensure(Array.isArray(page));
      if (!page.length) return;
      offset += page.length; // A server may cap a page below the requested limit.
      for (const object of page) {
        ensure(typeof object.name === 'string' && !object.name.includes('/'));
        const path = prefix ? prefix + '/' + object.name : object.name;
        validatePath(path);
        ensure(!seen.has(path), 'unstable listing');
        seen.add(path);
        if (object.id === null && object.metadata === null) {
          await visit(path);
          continue;
        }
        const item = { path, id:object.id, updated_at:object.updated_at, size:object.metadata?.size, etag:object.metadata?.eTag };
        validateItem(item);
        files.push(item);
      }
    }
  }
  await visit('');
  return files.sort((a,b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
}

function seal(key, context, bytes) {
  const nonce = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, nonce);
  cipher.setAAD(encode(context));
  const encrypted = Buffer.concat([cipher.update(bytes), cipher.final()]);
  return Buffer.concat([nonce, cipher.getAuthTag(), encrypted]);
}

function open(key, context, bytes) {
  ensure(bytes.length >= 28);
  const cipher = createDecipheriv('aes-256-gcm', key, bytes.subarray(0,12));
  cipher.setAAD(encode(context));
  cipher.setAuthTag(bytes.subarray(12,28));
  return Buffer.concat([cipher.update(bytes.subarray(28)), cipher.final()]);
}

async function privatePath(path, directory, max = 0) {
  const stat = await lstat(path);
  ensure((stat.mode & 0o077) === 0 && stat.uid === process.getuid(), 'use a private path');
  ensure(directory ? stat.isDirectory() : stat.isFile() && stat.nlink === 1 && stat.size <= max);
}

const write = (path, bytes) => writeFile(path, bytes, { flag:'wx', mode:0o600 });
async function read(path, max) {
  await privatePath(path, false, max);
  return readFile(path);
}

// Only a complete, checked snapshot gets a final name. Never overwrite an
// earlier snapshot or extract into an existing tree, even on an operator retry.
async function publish(root, label, action) {
  await privatePath(root, true);
  const name = label + '-' + randomUUID();
  const tmp = await mkdtemp(join(root, '.incomplete-'));
  try {
    const result = await action(tmp);
    await rename(tmp, join(root, name));
    return { ...result, directory:name };
  } catch (error) {
    await rm(tmp, { recursive:true, force:true });
    throw error;
  }
}

const context = (project, ...rest) => {
  ensure(/^[a-z0-9]{20}$/.test(project));
  return [version, project, bucket, ...rest];
};
const filename = index => String(index) + '.bin';

export async function backup({ storage, project, key, root, expires, now }) {
  const started = now ?? Date.now();
  ensure(utc(expires) && Date.parse(expires) > started);
  const items = await inventory(storage);
  ensure(items.length > 0, 'empty bucket requires investigation');
  const snapshot = randomUUID();
  return publish(root, 'snapshot', async dir => {
    const files = [];
    for (const item of items) {
      const blob = checked(await storage.from(bucket).download(item.path));
      ensure(blob.size === item.size, 'size changed');
      const bytes = Buffer.from(await blob.arrayBuffer());
      ensure(bytes.length === item.size);
      const index = files.length;
      await write(join(dir, filename(index)), seal(key, context(project, snapshot, index, identity(item)), bytes));
      files.push({ ...item, sha256:sha(bytes) });
    }
    ensure(JSON.stringify(items) === JSON.stringify(await inventory(storage)), 'bucket changed during copy');
    const manifest = encode({ snapshot, created:new Date(started).toISOString(), expires, files });
    ensure(manifest.length <= manifestLimit);
    await write(join(dir,'manifest.bin'), seal(key, context(project,'manifest'), manifest));
    return verify({ dir, project, key, now:now ?? Date.now() });
  });
}

async function inspect({ dir, project, key, now }, selection, out) {
  await privatePath(dir,true);
  const sealed = await read(join(dir,'manifest.bin'),manifestLimit + 28);
  const manifest = JSON.parse(open(key, context(project,'manifest'), sealed));
  const { snapshot, created, expires, files } = manifest;
  ensure(uuid.test(snapshot) && utc(created) && Date.parse(created) <= now && utc(expires) && now < Date.parse(expires));
  ensure(Array.isArray(files) && files.length && (await readdir(dir)).length === files.length + 1);
  const paths = new Set(), selected = [];
  for (const [index,item] of files.entries()) {
    validateItem(item);
    ensure(!paths.has(item.path));
    paths.add(item.path);
    const encrypted = await read(join(dir, filename(index)), item.size + 28);
    const bytes = open(key, context(project, snapshot, index, identity(item)), encrypted);
    ensure(bytes.length === item.size && sha(bytes) === item.sha256);
    if (!selection?.has(identity(item))) continue;
    selected.push(item);
    if (!out) continue;
    const target = join(out, item.path);
    await mkdir(dirname(target), { recursive:true, mode:0o700 });
    await write(target,bytes);
  }
  if (selection) {
    ensure(selected.length === selection.size, 'approved versions missing');
    return summary(selected);
  }
  return { ...summary(files), created, expires };
}

export const verify = options => inspect({ now:Date.now(), ...options });

// Monitor from the recovery host. Use the authenticated creation time rather
// than filesystem timestamps, which copying an old snapshot can refresh.
// Inspect every published manifest, then verify every byte of the newest copy.
// Fail closed on an unreadable manifest or broken newest copy.
export async function checkLatest({root,project,key,maxHours,now=Date.now()}) {
  ensure(Number.isFinite(maxHours) && maxHours > 0);
  await privatePath(root,true);
  let newest = null;
  for (const name of await readdir(root)) {
    if (!name.startsWith('snapshot-') || !uuid.test(name.slice(9))) continue;
    const dir = join(root,name);
    await privatePath(dir,true);
    const sealed = await read(join(dir,'manifest.bin'),manifestLimit+28);
    const {created} = JSON.parse(open(key,context(project,'manifest'),sealed));
    ensure(utc(created) && Date.parse(created) <= now);
    if (!newest || Date.parse(created) > newest.time) newest = {dir,time:Date.parse(created)};
  }
  ensure(newest && now-newest.time <= maxHours*3600000, 'missing or stale backup');
  const result = await verify({dir:newest.dir,project,key,now});
  ensure(Date.parse(result.created) === newest.time);
  return {...result,ageMinutes:Math.floor((now-newest.time)/60000)};
}

// A restored database or a backup manifest alone is never proof that an
// object can come back. Require a separate, current erasure-reviewed list.
export async function extract({ dir, project, key, root, approval, now = Date.now() }) {
  ensure(approval.project === project && approval.erasureChecked === true && utc(approval.checkedAt));
  const age = now - Date.parse(approval.checkedAt);
  ensure(age >= 0 && age < 86400000 && Array.isArray(approval.files) && approval.files.length);
  const selection = new Set(approval.files.map(identity));
  ensure(selection.size === approval.files.length);
  // Verify the entire archive and exact selection before creating plaintext.
  // Authenticate again while extracting, in case a file changes between reads.
  await inspect({ dir, project, key, now }, selection);
  return publish(root, 'isolated', out => inspect({ dir, project, key, now }, selection, out));
}

async function main() {
  const [command, ...args] = process.argv.slice(2);
  const project = process.env.FLORRIE_BACKUP_PROJECT;
  context(project);
  let storage;
  if (command === 'inventory' || command === 'backup') {
    const url = 'https://' + project + '.supabase.co';
    ensure(process.env.SUPABASE_URL?.replace(/\/$/,'') === url);
    const { createClient } = await import('@supabase/supabase-js');
    storage = createClient(url, process.env.SUPABASE_SERVICE_KEY, {
      auth:{ persistSession:false, autoRefreshToken:false, detectSessionInUrl:false },
      global:{ fetch:(url,init) => fetch(url,{ ...init, redirect:'error' }) },
    }).storage;
    if (command === 'inventory' && args.length === 0) return summary(await inventory(storage));
  }
  const key = await read(process.env.FLORRIE_BACKUP_KEY_FILE,32);
  ensure(key.length === 32);
  if (command === 'backup' && args.length === 2) return backup({ storage, project, key, root:args[0], expires:args[1] });
  if (command === 'check-latest' && args.length === 2) return checkLatest({project,key,root:args[0],maxHours:Number(args[1])});
  if (command === 'verify' && args.length === 1) return verify({ project, key, dir:args[0] });
  if (command === 'extract' && args.length === 3) {
    const approval = JSON.parse(await read(args[1], manifestLimit));
    return extract({ project, key, dir:args[0], approval, root:args[2] });
  }
  throw new Error('unknown command');
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().then(result => console.log(JSON.stringify(result))).catch(() => {
    // SDK and filesystem errors can contain private keys, names and signed URLs.
    console.error('Private file check failed. Check the project, permissions, expiry, inventory and recovery instructions.');
    process.exitCode = 1;
  });
}
