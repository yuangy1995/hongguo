const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { readFileIdentity, readFileIdentityAsync, sameFileObject } = require('./file-identity');

test('sameFileObject tolerates macOS APFS st_dev drift only with strong inode + size + hash/timestamp proof', () => {
  const base = {
    dev: '16777234',
    ino: '99887766',
    size: '204800',
    mtimeNs: '1700000000123456789',
    ctimeNs: '1700000000123456789',
    birthtimeNs: '1700000000000000001',
    contentHash: 'deadbeef'.repeat(8),
  };
  const driftedFull = { ...base, dev: '16777239' };
  const driftedFast = { ...driftedFull };
  delete driftedFast.contentHash;

  // macOS: strong contentHash or birthtimeNs+mtimeNs proof allows st_dev drift
  assert.equal(sameFileObject(base, driftedFull, { platform: 'darwin' }), true);
  assert.equal(sameFileObject(base, driftedFast, { platform: 'darwin' }), true);
  assert.equal(sameFileObject(base, { ...driftedFull, mtimeNs: '1700000099999999999' }, { platform: 'darwin' }), true);

  // macOS: mismatched hash, inode, size, or missing strong proof must be rejected
  assert.equal(sameFileObject(base, { ...driftedFull, contentHash: '00000000'.repeat(8) }, { platform: 'darwin' }), false);
  assert.equal(sameFileObject(base, { ...driftedFull, ino: '99887767' }, { platform: 'darwin' }), false);
  assert.equal(sameFileObject(base, { ...driftedFull, size: '204801' }, { platform: 'darwin' }), false);
  assert.equal(sameFileObject(base, { ...driftedFast, mtimeNs: '1700000099999999999' }, { platform: 'darwin' }), false);
  assert.equal(sameFileObject(base, { ...driftedFast, birthtimeNs: '' }, { platform: 'darwin' }), false);
  assert.equal(sameFileObject(
    { dev: '1', ino: '10', size: '100' },
    { dev: '2', ino: '10', size: '100' },
    { platform: 'darwin' },
  ), false);
  assert.equal(sameFileObject(
    { ...base, ino: '0' },
    { ...driftedFull, ino: '0' },
    { platform: 'darwin' },
  ), false);

  // Non-macOS platforms must never tolerate st_dev drift
  assert.equal(sameFileObject(base, driftedFull, { platform: 'win32' }), false);
  assert.equal(sameFileObject(base, driftedFull, { platform: 'linux' }), false);
  assert.equal(sameFileObject(base, { ...base }, { platform: 'win32' }), true);
  assert.equal(sameFileObject(null, null), true);
  assert.equal(sameFileObject(base, null), false);
});

test('readFileIdentity and readFileIdentityAsync capture matching metadata and content hashes', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hongguo-file-id-'));
  try {
    const file = path.join(dir, 'sample.mp4');
    fs.writeFileSync(file, Buffer.alloc(64 * 1024, 0x41));
    const syncId = readFileIdentity(file);
    const asyncId = await readFileIdentityAsync(file);
    assert.deepEqual(syncId, asyncId);
    assert.ok(syncId.contentHash.length === 64);
    assert.equal(sameFileObject(syncId, asyncId), true);

    fs.writeFileSync(file, Buffer.alloc(64 * 1024, 0x42));
    const modifiedId = readFileIdentity(file);
    assert.notEqual(modifiedId.contentHash, syncId.contentHash);
    assert.equal(sameFileObject(syncId, modifiedId), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
