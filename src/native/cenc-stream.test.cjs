const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { Readable } = require('node:stream');
const { decryptMp4Buffer } = require('./mp4-decrypt');
const { initCencStreamSession, decryptSampleSlice } = require('./cenc-stream');

function box(type, ...parts) {
  const body = Buffer.concat(parts);
  const hdr = Buffer.alloc(8);
  hdr.writeUInt32BE(8 + body.length, 0);
  hdr.write(type, 4, 4, 'latin1');
  return Buffer.concat([hdr, body]);
}

function fullBox(type, version, flags, ...parts) {
  const vf = Buffer.alloc(4);
  vf[0] = version;
  vf[1] = (flags >> 16) & 0xff;
  vf[2] = (flags >> 8) & 0xff;
  vf[3] = flags & 0xff;
  return box(type, vf, ...parts);
}

function u32(value) {
  const b = Buffer.alloc(4);
  b.writeUInt32BE(value >>> 0, 0);
  return b;
}

function encryptSample(key, nonce8, plain) {
  const iv = Buffer.alloc(16);
  nonce8.copy(iv, 0, 0, 8);
  const cipher = crypto.createCipheriv('aes-128-ctr', key, iv);
  return Buffer.concat([cipher.update(plain), cipher.final()]);
}

function buildEncryptedMp4({ key, moovAtEnd = false }) {
  const ftyp = box('ftyp', Buffer.from('isom\x00\x00\x02\x00isommp41', 'latin1'));
  const plainSamples = [
    crypto.randomBytes(137),
    crypto.randomBytes(513),
    crypto.randomBytes(89),
    crypto.randomBytes(1024),
  ];
  const ivs = plainSamples.map((_, i) => Buffer.from([1, 2, 3, 4, 5, 6, 7, i + 1]));
  const cipherSamples = plainSamples.map((p, i) => encryptSample(key, ivs[i], p));
  const mdatPayload = Buffer.concat(cipherSamples);
  const mdat = box('mdat', mdatPayload);

  // Build stsd with encv -> avcC + sinf(frma='avc1')
  const avcC = box('avcC', Buffer.from([1, 0x42, 0x00, 0x1e]));
  const frma = box('frma', Buffer.from('avc1', 'latin1'));
  const sinf = box('sinf', frma);
  const encv = box('encv', Buffer.alloc(78), avcC, sinf);
  const stsd = fullBox('stsd', 0, 0, u32(1), encv);

  const stsz = fullBox('stsz', 0, 0, u32(0), u32(plainSamples.length), ...plainSamples.map(p => u32(p.length)));
  const stsc = fullBox('stsc', 0, 0, u32(1), u32(1), u32(plainSamples.length), u32(1));
  const senc = fullBox('senc', 0, 0, u32(ivs.length), ...ivs);

  function buildMoov(mdatDataStart) {
    const stco = fullBox('stco', 0, 0, u32(1), u32(mdatDataStart));
    const stbl = box('stbl', stsd, stsz, stsc, stco, senc);
    return box('moov', box('trak', box('mdia', box('minf', stbl))));
  }

  if (!moovAtEnd) {
    const probeMoov = buildMoov(0);
    const mdatDataStart = ftyp.length + probeMoov.length + 8;
    const moov = buildMoov(mdatDataStart);
    return Buffer.concat([ftyp, moov, mdat]);
  }
  const mdatDataStart = ftyp.length + 8;
  const moov = buildMoov(mdatDataStart);
  return Buffer.concat([ftyp, mdat, moov]);
}

function makeRangeFetcher(buf, chunkSize = 73) {
  let requests = 0;
  return {
    get requests() { return requests; },
    async fetchRange(start, end) {
      requests++;
      const clampedEnd = Math.min(end, buf.length - 1);
      const slice = buf.subarray(start, clampedEnd + 1);
      async function* chunks() {
        for (let off = 0; off < slice.length; off += chunkSize) {
          yield slice.subarray(off, Math.min(slice.length, off + chunkSize));
        }
      }
      return {
        status: 206,
        headers: {
          'content-range': `bytes ${start}-${clampedEnd}/${buf.length}`,
          'content-length': String(slice.length),
        },
        data: Readable.from(chunks()),
      };
    },
  };
}

test('decryptSampleSlice matches full-sample AES-128-CTR decryption at arbitrary byte offsets', () => {
  const key = crypto.randomBytes(16);
  const nonce = crypto.randomBytes(8);
  const plain = crypto.randomBytes(409);
  const cipher = encryptSample(key, nonce, plain);

  for (const [start, end] of [[0, 16], [0, 409], [1, 15], [7, 63], [15, 33], [16, 48], [17, 409], [399, 409]]) {
    const decrypted = decryptSampleSlice(key, nonce, start, cipher.subarray(start, end));
    assert.deepEqual(decrypted, plain.subarray(start, end), `slice ${start}-${end} must match`);
  }
});

for (const moovAtEnd of [false, true]) {
  test(`streaming CENC decryptor matches decryptMp4Buffer byte-for-byte (moovAtEnd=${moovAtEnd})`, async () => {
    const key = crypto.randomBytes(16);
    const encrypted = buildEncryptedMp4({ key, moovAtEnd });
    const expected = decryptMp4Buffer(Buffer.from(encrypted), key);

    // Use a small probe so both memory and upstream streaming regions are exercised.
    const fetcher = makeRangeFetcher(encrypted, 59);
    const session = await initCencStreamSession({
      key,
      fetchRange: fetcher.fetchRange,
      probeBytes: 600,
    });
    assert.ok(session, 'session should initialize for valid CENC MP4');
    assert.equal(session.size, expected.length);

    // Full GET without Range
    const fullRes = session.serve(new Request('hongguo-stream://play/test'));
    assert.equal(fullRes.status, 200);
    const fullBody = Buffer.from(await fullRes.arrayBuffer());
    assert.deepEqual(fullBody, expected);

    // HEAD request
    const headRes = session.serve(new Request('hongguo-stream://play/test', { method: 'HEAD' }));
    assert.equal(headRes.status, 200);
    assert.equal(headRes.headers.get('content-length'), String(expected.length));

    // Arbitrary misaligned Range requests across moov/mdat/sample/16-byte-block boundaries
    const ranges = [
      [0, 63],
      [17, 420],
      [250, 950],
      [601, expected.length - 1],
      [expected.length - 200, expected.length - 1],
      [Math.floor(expected.length / 2), Math.floor(expected.length / 2) + 123],
    ];
    for (const [start, end] of ranges) {
      const r = session.serve(new Request('hongguo-stream://play/test', { headers: { range: `bytes=${start}-${end}` } }));
      assert.equal(r.status, 206);
      assert.equal(r.headers.get('content-range'), `bytes ${start}-${end}/${expected.length}`);
      const part = Buffer.from(await r.arrayBuffer());
      assert.deepEqual(part, expected.subarray(start, end + 1), `range ${start}-${end} mismatch`);
    }

    // Suffix Range & out-of-bounds 416
    const suffixRes = session.serve(new Request('hongguo-stream://play/test', { headers: { range: 'bytes=-128' } }));
    assert.equal(suffixRes.status, 206);
    assert.deepEqual(Buffer.from(await suffixRes.arrayBuffer()), expected.subarray(expected.length - 128));

    const badRes = session.serve(new Request('hongguo-stream://play/test', { headers: { range: `bytes=${expected.length}-${expected.length + 10}` } }));
    assert.equal(badRes.status, 416);
  });
}

test('streaming CENC decryptor returns null for non-Range or non-MP4 responses (graceful fallback)', async () => {
  const key = crypto.randomBytes(16);
  const res200 = await initCencStreamSession({
    key,
    fetchRange: async () => ({ status: 200, headers: {}, data: Readable.from([Buffer.from('0123456789')]) }),
  });
  assert.equal(res200, null);

  const nonMp4 = await initCencStreamSession({
    key,
    fetchRange: async () => ({
      status: 206,
      headers: { 'content-range': 'bytes 0-9/10' },
      data: Readable.from([Buffer.from('0123456789')]),
    }),
  });
  assert.equal(nonMp4, null);
});
