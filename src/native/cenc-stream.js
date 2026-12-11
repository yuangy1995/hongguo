// 流式 ISO-BMFF CENC (AES-128-CTR) 在线解密模块
// 仅探测首段/尾段解析 moov 索引，后续按 HTTP Range 边下边解密，无需整集落盘或全量缓冲内存。
const crypto = require('node:crypto');
const { Readable } = require('node:stream');
const { parseBoxes } = require('./mp4-decrypt');

const INITIAL_PROBE_BYTES = 512 * 1024;
const MAX_MOOV_BYTES = 8 * 1024 * 1024;
const ZERO_16 = Buffer.alloc(16);
const VALID_TOP_BOXES = new Set(['ftyp', 'free', 'wide', 'skip', 'moov', 'mdat', 'pdin', 'meta', 'uuid', 'styp', 'sidx']);

function readTopBoxHeader(buf, off, fileTotal) {
  if (off + 8 > buf.length) return null;
  let size = buf.readUInt32BE(off);
  const typ = buf.subarray(off + 4, off + 8).toString('latin1');
  if (!/^[\x20-\x7e]{4}$/.test(typ)) return null;
  let hdr = 8;
  if (size === 1) {
    if (off + 16 > buf.length) return null;
    size = Number(buf.readBigUInt64BE(off + 8));
    hdr = 16;
  } else if (size === 0) {
    size = fileTotal - off;
  }
  if (!Number.isSafeInteger(size) || size < hdr) return null;
  return { typ, off, size, hdr };
}

function scanTopBoxes(buf, baseOff, fileTotal) {
  const boxes = [];
  let rel = 0;
  while (rel + 8 <= buf.length) {
    const box = readTopBoxHeader(buf, rel, fileTotal - baseOff);
    if (!box) break;
    const absOff = baseOff + box.off;
    const clampedSize = box.size === (fileTotal - baseOff - box.off) ? (fileTotal - absOff) : box.size;
    boxes.push({ typ: box.typ, off: absOff, size: clampedSize, hdr: box.hdr });
    if (absOff + clampedSize > baseOff + buf.length) break;
    rel += clampedSize;
  }
  return boxes;
}

function parseContentRange(header) {
  const match = /^bytes\s+(\d+)-(\d+)\/(\d+)$/i.exec(String(header || '').trim());
  if (!match) return null;
  const start = Number(match[1]);
  const end = Number(match[2]);
  const total = Number(match[3]);
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || !Number.isSafeInteger(total)
    || start < 0 || end < start || end >= total || total <= 0) return null;
  return { start, end, total };
}

function parseHttpRange(rangeHeader, totalSize) {
  if (!rangeHeader) return { start: 0, end: totalSize - 1, partial: false };
  const match = /^bytes=(\d*)-(\d*)$/.exec(String(rangeHeader).trim());
  if (!match || (!match[1] && !match[2])) return null;
  let start;
  let end;
  if (!match[1]) {
    const suffix = Number(match[2]);
    if (!Number.isSafeInteger(suffix) || suffix <= 0) return null;
    start = Math.max(0, totalSize - suffix);
    end = totalSize - 1;
  } else {
    start = Number(match[1]);
    end = match[2] ? Math.min(Number(match[2]), totalSize - 1) : totalSize - 1;
  }
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || start >= totalSize || end < start) return null;
  return { start, end, partial: true };
}

function writeCounterIv(target, nonce, blockIndex) {
  if (nonce.length === 8) {
    nonce.copy(target, 0, 0, 8);
    target.writeBigUInt64BE(BigInt(blockIndex), 8);
    return;
  }
  // 16-byte IV: add blockIndex to 128-bit big-endian counter
  nonce.copy(target, 0, 0, 16);
  const low = target.readBigUInt64BE(8);
  const sum = low + BigInt(blockIndex);
  target.writeBigUInt64BE(sum & 0xffffffffffffffffn, 8);
  const carry = sum >> 64n;
  if (carry > 0n) {
    const high = target.readBigUInt64BE(0);
    target.writeBigUInt64BE((high + carry) & 0xffffffffffffffffn, 0);
  }
}

/**
 * 任意偏移 AES-128-CTR 切片解密，输出与整帧解密后截取完全一致。
 */
function decryptSampleSlice(key, nonce, sampleRelOffset, cipherSlice) {
  if (!cipherSlice || cipherSlice.length === 0) return Buffer.alloc(0);
  const blockIndex = Math.floor(sampleRelOffset / 16);
  const skip = sampleRelOffset % 16;
  const iv = Buffer.allocUnsafe(16);
  writeCounterIv(iv, nonce, blockIndex);
  const decipher = crypto.createDecipheriv('aes-128-ctr', key, iv);
  if (skip > 0) decipher.update(ZERO_16.subarray(0, skip));
  const first = decipher.update(cipherSlice);
  const tail = decipher.final();
  return tail.length === 0 ? first : Buffer.concat([first, tail]);
}

function getBox(boxes, typ) {
  return (boxes || []).find(b => b.typ === typ);
}

function* walkBoxes(boxes) {
  for (const b of boxes || []) {
    if (b.children) {
      for (const x of walkBoxes(b.children)) yield x;
    }
    yield b;
  }
}

/**
 * 从单独的 moov Buffer 中提取所有加密 sample 索引，并生成去除加密盒、修正偏移后的明文 moov。
 * moovAbsOff: 原文件中 moov 的起始字节偏移
 * moovSize: 原文件中 moov 的字节长度
 */
function parseAndRebuildMoov(moovBuf, moovAbsOff, moovSize) {
  const top = parseBoxes(moovBuf, 0, moovBuf.length);
  const moovBox = top.find(b => b.typ === 'moov');
  if (!moovBox || moovBox.size !== moovSize) return null;

  const stbls = Array.from(walkBoxes([moovBox])).filter(b => b.typ === 'stbl');
  const rawSamples = [];
  let sawEncryptedBox = false;

  for (const stbl of stbls) {
    const stsz = getBox(stbl.children, 'stsz');
    const stco = getBox(stbl.children, 'stco');
    const co64 = getBox(stbl.children, 'co64');
    const stsc = getBox(stbl.children, 'stsc');
    const senc = getBox(stbl.children, 'senc');
    if (!stsz || (!stco && !co64) || !stsc) continue;
    if (!senc) continue;
    sawEncryptedBox = true;

    const flags = (moovBuf[senc.off + 9] << 16) | (moovBuf[senc.off + 10] << 8) | moovBuf[senc.off + 11];
    // flags & 2 表示包含子样本加密（subsample encryption），流式整帧解密器不处理，回退整集路径
    if ((flags & 0x02) !== 0) return null;
    const sc = moovBuf.readUInt32BE(senc.off + 12);
    if (sc === 0) continue;
    const payloadBytes = senc.size - 16;
    const ivSize = payloadBytes / sc;
    if (ivSize !== 8 && ivSize !== 16) return null;

    const ss = moovBuf.readUInt32BE(stsz.off + 12);
    const n = moovBuf.readUInt32BE(stsz.off + 16);
    const sizes = new Uint32Array(n);
    if (ss === 0) {
      for (let i = 0; i < n; i++) sizes[i] = moovBuf.readUInt32BE(stsz.off + 20 + i * 4);
    } else {
      sizes.fill(ss);
    }

    const nc = co64 ? moovBuf.readUInt32BE(co64.off + 12) : moovBuf.readUInt32BE(stco.off + 12);
    const chunkOffs = new Float64Array(nc);
    if (co64) {
      for (let i = 0; i < nc; i++) chunkOffs[i] = Number(moovBuf.readBigUInt64BE(co64.off + 16 + i * 8));
    } else {
      for (let i = 0; i < nc; i++) chunkOffs[i] = moovBuf.readUInt32BE(stco.off + 16 + i * 4);
    }

    const ns = moovBuf.readUInt32BE(stsc.off + 12);
    const stscTab = new Array(ns);
    for (let i = 0; i < ns; i++) {
      stscTab[i] = [
        moovBuf.readUInt32BE(stsc.off + 16 + i * 12),
        moovBuf.readUInt32BE(stsc.off + 20 + i * 12),
        moovBuf.readUInt32BE(stsc.off + 24 + i * 12),
      ];
    }

    const chunkSpc = new Uint32Array(nc);
    for (let i = 0; i < stscTab.length; i++) {
      const fc = stscTab[i][0];
      const spc = stscTab[i][1];
      const nxt = (i + 1 < stscTab.length) ? stscTab[i + 1][0] : (nc + 1);
      const endCi = Math.min(nc, nxt - 1);
      for (let ci = Math.max(0, fc - 1); ci < endCi; ci++) chunkSpc[ci] = spc;
    }

    const limit = Math.min(n, sc);
    let si = 0;
    for (let ci = 0; ci < nc && si < limit; ci++) {
      let off = chunkOffs[ci];
      const spc = chunkSpc[ci] || 1;
      for (let s = 0; s < spc && si < limit; s++) {
        const sz = sizes[si];
        if (sz > 0) {
          const ivStart = senc.off + 16 + si * ivSize;
          const iv = Buffer.from(moovBuf.subarray(ivStart, ivStart + ivSize));
          rawSamples.push({ origOff: off, size: sz, iv });
        }
        off += sz;
        si++;
      }
    }
  }

  // 重建明文 moov（不修改调用方原始 Buffer）
  const workBuf = Buffer.from(moovBuf);

  function clone(box) {
    return { typ: box.typ, off: box.off, size: box.size, hdr: box.hdr, children: box.children ? box.children.map(clone) : null };
  }
  function prune(box) {
    if (!box.children) return box;
    const keep = [];
    for (const c of box.children) {
      if (['senc', 'saio', 'saiz', 'sgpd', 'sbgp'].includes(c.typ)) continue;
      keep.push(prune(c));
    }
    box.children = keep;
    return box;
  }

  const tree = prune(clone(moovBox));
  function* walkTree(box) {
    for (const c of (box.children || [])) {
      yield c;
      for (const x of walkTree(c)) yield x;
    }
  }

  const patches = {};
  for (const b of walkTree(tree)) {
    if (b.typ === 'stsd') {
      const content = b.off + 8;
      const count = workBuf.readUInt32BE(content + 4);
      let p = content + 8;
      const entries = [];
      for (let i = 0; i < count; i++) {
        const esize = workBuf.readUInt32BE(p);
        const etyp = workBuf.subarray(p + 4, p + 8).toString('latin1');
        if (etyp === 'encv' || etyp === 'enca') {
          sawEncryptedBox = true;
          const hdrSize = etyp === 'encv' ? 78 : 28;
          const children = parseBoxes(workBuf, p + 8 + hdrSize, p + esize);
          let newType = 'mp4a';
          if (etyp === 'encv') {
            const sinf = children.find(child => child.typ === 'sinf');
            const frma = sinf && parseBoxes(workBuf, sinf.off + sinf.hdr, sinf.off + sinf.size).find(child => child.typ === 'frma');
            const original = frma && frma.size === frma.hdr + 4
              ? workBuf.toString('latin1', frma.off + frma.hdr, frma.off + frma.hdr + 4) : null;
            const avc = children.some(child => child.typ === 'avcC');
            const hevc = children.some(child => child.typ === 'hvcC');
            newType = original || (avc && !hevc ? 'avc1' : hevc && !avc ? 'hvc1' : null);
            if (!['avc1', 'avc3', 'hvc1', 'hev1'].includes(newType)
              || (newType.startsWith('avc') ? !avc || hevc : !hevc || avc)) {
              throw new Error('无法确定加密视频的原始编码（codec），请更换片源重试。');
            }
          }
          const entry = Buffer.alloc(8 + hdrSize);
          entry.writeUInt32BE(0, 0);
          entry.write(newType, 4, 4, 'latin1');
          workBuf.copy(entry, 8, p + 8, p + 8 + hdrSize);
          const entryExtra = Buffer.concat(children.filter(child => child.typ !== 'sinf')
            .map(child => workBuf.subarray(child.off, child.off + child.size)));
          const fullEntry = Buffer.concat([entry, entryExtra]);
          fullEntry.writeUInt32BE(fullEntry.length, 0);
          entries.push(fullEntry);
        } else {
          entries.push(workBuf.subarray(p, p + esize));
        }
        p += esize;
      }
      const stsdHdr = Buffer.alloc(16);
      workBuf.copy(stsdHdr, 0, b.off, content + 8);
      stsdHdr.writeUInt32BE(entries.length, 12);
      const fullStsd = Buffer.concat([stsdHdr, ...entries]);
      fullStsd.writeUInt32BE(fullStsd.length, 0);
      patches[b.off] = fullStsd;
    }
  }

  function serialize(box) {
    if (!box.children) return patches[box.off] || workBuf.subarray(box.off, box.off + box.size);
    const body = Buffer.concat(box.children.map(serialize));
    const hdrb = Buffer.alloc(box.hdr);
    workBuf.copy(hdrb, 0, box.off, box.off + box.hdr);
    if (box.hdr === 8) hdrb.writeUInt32BE(8 + body.length, 0);
    else { hdrb.writeUInt32BE(1, 0); hdrb.writeBigUInt64BE(BigInt(16 + body.length), 8); }
    return Buffer.concat([hdrb, body]);
  }

  const firstPass = serialize(tree);
  const delta = moovSize - firstPass.length;
  const shiftBoundary = moovAbsOff + moovSize;

  for (const b of walkTree(tree)) {
    if (b.typ === 'stco') {
      const nc = workBuf.readUInt32BE(b.off + 12);
      for (let i = 0; i < nc; i++) {
        const v = workBuf.readUInt32BE(b.off + 16 + i * 4);
        if (v >= shiftBoundary) workBuf.writeUInt32BE(v - delta, b.off + 16 + i * 4);
      }
    } else if (b.typ === 'co64') {
      const nc = workBuf.readUInt32BE(b.off + 12);
      for (let i = 0; i < nc; i++) {
        const v = Number(workBuf.readBigUInt64BE(b.off + 16 + i * 8));
        if (v >= shiftBoundary) workBuf.writeBigUInt64BE(BigInt(v - delta), b.off + 16 + i * 8);
      }
    }
  }

  const newMoov = serialize(tree);
  const samples = rawSamples.map(item => ({
    virtOff: item.origOff >= shiftBoundary ? item.origOff - delta : item.origOff,
    size: item.size,
    iv: item.iv,
  })).sort((a, b) => a.virtOff - b.virtOff);

  for (let i = 1; i < samples.length; i++) {
    if (samples[i - 1].virtOff + samples[i - 1].size > samples[i].virtOff) return null;
  }

  return { newMoov, delta, samples, sawEncryptedBox };
}

/**
 * 二分查找首个与 virtPos 有交集或位于其后的 sample 索引
 */
function findFirstSampleIndex(samples, virtPos) {
  let lo = 0;
  let hi = samples.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    const s = samples[mid];
    if (s.virtOff + s.size <= virtPos) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/**
 * 就地解密处于虚拟偏移 [chunkVirtStart, chunkVirtStart + buf.length) 的原始密文块。
 */
function decryptVirtualBuffer(buf, chunkVirtStart, samples, key, hintIndex = 0) {
  if (!buf.length || !samples.length) return { data: buf, nextIndex: hintIndex };
  const chunkVirtEnd = chunkVirtStart + buf.length;
  let idx = hintIndex;
  if (idx < 0 || idx >= samples.length || samples[idx].virtOff + samples[idx].size <= chunkVirtStart
    || (idx > 0 && samples[idx - 1].virtOff + samples[idx - 1].size > chunkVirtStart)) {
    idx = findFirstSampleIndex(samples, chunkVirtStart);
  }
  let out = null;
  while (idx < samples.length) {
    const s = samples[idx];
    if (s.virtOff >= chunkVirtEnd) break;
    const sEnd = s.virtOff + s.size;
    if (sEnd <= chunkVirtStart) { idx++; continue; }
    const ovStart = Math.max(chunkVirtStart, s.virtOff);
    const ovEnd = Math.min(chunkVirtEnd, sEnd);
    const localStart = ovStart - chunkVirtStart;
    const localEnd = ovEnd - chunkVirtStart;
    const plain = decryptSampleSlice(key, s.iv, ovStart - s.virtOff, buf.subarray(localStart, localEnd));
    if (!out) out = Buffer.from(buf);
    plain.copy(out, localStart);
    if (sEnd <= chunkVirtEnd) idx++;
    else break;
  }
  return { data: out || buf, nextIndex: idx };
}

async function readStreamToBuffer(readable, maxBytes, signal) {
  const chunks = [];
  let total = 0;
  for await (const chunk of readable) {
    if (signal?.aborted) throw new Error('已取消播放');
    const b = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += b.length;
    if (total > maxBytes) throw Object.assign(new Error('片源元数据过大，请重试'), { code: 'MEDIA_TOO_LARGE' });
    chunks.push(b);
  }
  return Buffer.concat(chunks);
}

/**
 * 探测远端加密 MP4 并构建流式 CENC 解密会话。
 * fetchRange(start, end, signal) -> Promise<{ status, headers, data: Readable }>
 * 若远端不支持 Range、非标准可流式 MP4 或含子样本加密，返回 null（调用方自动回退整集解密）。
 */
async function initCencStreamSession({ key, fetchRange, maxBytes = 300 * 1024 * 1024, probeBytes = INITIAL_PROBE_BYTES, signal }) {
  if (!Buffer.isBuffer(key) || key.length !== 16) return null;
  const firstRes = await fetchRange(0, probeBytes - 1, signal);
  let probeBuf;
  try {
    if (firstRes.status !== 206) {
      firstRes.data?.destroy?.();
      return null;
    }
    const cr = parseContentRange(firstRes.headers?.['content-range']);
    if (!cr || cr.start !== 0 || cr.total > maxBytes) {
      firstRes.data?.destroy?.();
      return null;
    }
    probeBuf = await readStreamToBuffer(firstRes.data, probeBytes + 64 * 1024, signal);
    if (probeBuf.length !== cr.end - cr.start + 1) return null;
    const origTotal = cr.total;
    const top = scanTopBoxes(probeBuf, 0, origTotal);
    if (!top.length || !VALID_TOP_BOXES.has(top[0].typ)) return null;

    let moovBox = top.find(b => b.typ === 'moov');
    let regions;
    let virtualTotal;
    let parsed;

    if (moovBox) {
      if (moovBox.size > MAX_MOOV_BYTES) return null;
      const moovEnd = moovBox.off + moovBox.size;
      let prefixBuf = probeBuf;
      if (moovEnd > probeBuf.length) {
        const extraRes = await fetchRange(probeBuf.length, moovEnd - 1, signal);
        try {
          if (extraRes.status !== 206) { extraRes.data?.destroy?.(); return null; }
          const extra = await readStreamToBuffer(extraRes.data, MAX_MOOV_BYTES, signal);
          if (extra.length !== moovEnd - probeBuf.length) return null;
          prefixBuf = Buffer.concat([probeBuf, extra]);
        } finally {
          extraRes.data?.destroy?.();
        }
      }
      parsed = parseAndRebuildMoov(prefixBuf.subarray(moovBox.off, moovEnd), moovBox.off, moovBox.size);
      if (!parsed) return null;
      const { newMoov, delta, samples } = parsed;
      virtualTotal = origTotal - delta;
      if (virtualTotal <= 0) return null;

      // 把初始探测中已下载到的 mdat 前缀顺带解密缓存，首屏起播零额外请求
      const headerLen = moovBox.off + newMoov.length;
      const alreadyTail = prefixBuf.length > moovEnd ? prefixBuf.subarray(moovEnd) : Buffer.alloc(0);
      const decryptedTail = alreadyTail.length
        ? decryptVirtualBuffer(alreadyTail, headerLen, samples, key).data
        : Buffer.alloc(0);
      const memHeader = Buffer.concat([prefixBuf.subarray(0, moovBox.off), newMoov, decryptedTail]);
      regions = [{ kind: 'memory', virtStart: 0, virtEnd: memHeader.length, data: memHeader }];
      if (memHeader.length < virtualTotal) {
        regions.push({ kind: 'upstream', virtStart: memHeader.length, virtEnd: virtualTotal, origOffsetDelta: delta });
      }
    } else {
      // moov 位于 mdat 之后：根据最后一个顶层盒的末尾探测尾部 moov
      const last = top[top.length - 1];
      const tailStart = last.off + last.size;
      if (tailStart >= origTotal || origTotal - tailStart > MAX_MOOV_BYTES) return null;
      const tailRes = await fetchRange(tailStart, origTotal - 1, signal);
      let tailBuf;
      try {
        if (tailRes.status !== 206) { tailRes.data?.destroy?.(); return null; }
        tailBuf = await readStreamToBuffer(tailRes.data, MAX_MOOV_BYTES, signal);
        if (tailBuf.length !== origTotal - tailStart) return null;
      } finally {
        tailRes.data?.destroy?.();
      }
      const tailBoxes = scanTopBoxes(tailBuf, tailStart, origTotal);
      moovBox = tailBoxes.find(b => b.typ === 'moov');
      if (!moovBox || moovBox.off + moovBox.size > origTotal) return null;
      const moovRelOff = moovBox.off - tailStart;
      parsed = parseAndRebuildMoov(tailBuf.subarray(moovRelOff, moovRelOff + moovBox.size), moovBox.off, moovBox.size);
      if (!parsed) return null;
      const { newMoov, delta, samples } = parsed;
      virtualTotal = origTotal - delta;
      if (virtualTotal <= 0) return null;

      const decryptedHead = decryptVirtualBuffer(probeBuf.subarray(0, Math.min(probeBuf.length, moovBox.off)), 0, samples, key).data;
      const afterMoovRel = moovRelOff + moovBox.size;
      const tailMem = Buffer.concat([
        tailBuf.subarray(0, moovRelOff),
        newMoov,
        afterMoovRel < tailBuf.length ? tailBuf.subarray(afterMoovRel) : Buffer.alloc(0),
      ]);
      regions = [];
      if (decryptedHead.length > 0) regions.push({ kind: 'memory', virtStart: 0, virtEnd: decryptedHead.length, data: decryptedHead });
      if (decryptedHead.length < tailStart) {
        regions.push({ kind: 'upstream', virtStart: decryptedHead.length, virtEnd: tailStart, origOffsetDelta: 0 });
      }
      regions.push({ kind: 'memory', virtStart: tailStart, virtEnd: tailStart + tailMem.length, data: tailMem });
    }

    const { samples } = parsed;

    return {
      size: virtualTotal,
      origSize: origTotal,
      sampleCount: samples.length,
      serve(request, { signal: reqSignal, fetchRange: rangeFetcher = fetchRange, onDone } = {}) {
        const doneOnce = (() => {
          let called = false;
          return () => { if (!called) { called = true; onDone?.(); } };
        })();
        const rangeHeader = request.headers.get('range');
        const parsedRange = parseHttpRange(rangeHeader, virtualTotal);
        if (!parsedRange) {
          doneOnce();
          return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${virtualTotal}` } });
        }
        const { start, end, partial } = parsedRange;
        const length = end - start + 1;
        const headers = {
          'Content-Type': 'video/mp4',
          'Accept-Ranges': 'bytes',
          'Content-Length': String(length),
          'Cache-Control': 'no-store',
          ...(partial ? { 'Content-Range': `bytes ${start}-${end}/${virtualTotal}` } : {}),
        };
        if (request.method === 'HEAD') {
          doneOnce();
          return new Response(null, { status: partial ? 206 : 200, headers });
        }

        // 计算覆盖 [start, end + 1) 的所有段
        const slices = [];
        for (const region of regions) {
          const segStart = Math.max(start, region.virtStart);
          const segEnd = Math.min(end + 1, region.virtEnd);
          if (segStart < segEnd) slices.push({ region, segStart, segEnd });
        }

        // 若全部命中内存缓存（如 moov 元数据或首屏缓冲段），直接零开销同步返回
        if (slices.every(s => s.region.kind === 'memory')) {
          const parts = slices.map(s => s.region.data.subarray(s.segStart - s.region.virtStart, s.segEnd - s.region.virtStart));
          const body = parts.length === 1 ? parts[0] : Buffer.concat(parts);
          doneOnce();
          return new Response(body, { status: partial ? 206 : 200, headers });
        }

        // 含远端密文段：流式拉取并逐块 AES-128-CTR 解密输出
        let activeUpstream = null;
        const stream = new Readable({ read() {} });
        const abortUpstream = () => {
          try { activeUpstream?.destroy?.(); } catch (_) {}
          activeUpstream = null;
        };
        const onAbort = () => {
          abortUpstream();
          stream.destroy();
          doneOnce();
        };
        reqSignal?.addEventListener('abort', onAbort, { once: true });
        stream.once('close', doneOnce);

        (async () => {
          try {
            for (const { region, segStart, segEnd } of slices) {
              if (reqSignal?.aborted || stream.destroyed) break;
              if (region.kind === 'memory') {
                const sub = region.data.subarray(segStart - region.virtStart, segEnd - region.virtStart);
                stream.push(sub);
                continue;
              }
              const origStart = segStart + region.origOffsetDelta;
              const origEnd = segEnd - 1 + region.origOffsetDelta;
              const res = await rangeFetcher(origStart, origEnd, reqSignal);
              if (![200, 206].includes(res.status)) {
                res.data?.destroy?.();
                throw new Error(`HTTP ${res.status}`);
              }
              activeUpstream = res.data;
              let cursor = segStart;
              let sampleIdx = findFirstSampleIndex(samples, segStart);
              let skipBytes = res.status === 200 ? origStart : 0;
              const needed = segEnd - segStart;
              let delivered = 0;

              for await (const raw of res.data) {
                if (reqSignal?.aborted || stream.destroyed) break;
                let chunk = Buffer.isBuffer(raw) ? raw : Buffer.from(raw);
                if (skipBytes > 0) {
                  if (chunk.length <= skipBytes) { skipBytes -= chunk.length; continue; }
                  chunk = chunk.subarray(skipBytes);
                  skipBytes = 0;
                }
                const remain = needed - delivered;
                if (remain <= 0) break;
                if (chunk.length > remain) chunk = chunk.subarray(0, remain);
                const decrypted = decryptVirtualBuffer(chunk, cursor, samples, key, sampleIdx);
                sampleIdx = decrypted.nextIndex;
                cursor += chunk.length;
                delivered += chunk.length;
                if (!stream.push(decrypted.data)) {
                  await new Promise(resolve => {
                    const done = () => { stream.off('drain', done); stream.off('close', done); resolve(); };
                    stream.once('drain', done);
                    stream.once('close', done);
                  });
                }
                if (delivered >= needed) break;
              }
              abortUpstream();
              if (!reqSignal?.aborted && !stream.destroyed && delivered < needed) {
                throw new Error('远端视频流提前中断');
              }
            }
            if (!stream.destroyed) stream.push(null);
          } catch (error) {
            abortUpstream();
            if (!stream.destroyed) stream.destroy(error);
          } finally {
            reqSignal?.removeEventListener('abort', onAbort);
            doneOnce();
          }
        })();

        return new Response(Readable.toWeb(stream), { status: partial ? 206 : 200, headers });
      },
    };
  } finally {
    firstRes.data?.destroy?.();
  }
}

module.exports = {
  INITIAL_PROBE_BYTES,
  parseHttpRange,
  decryptSampleSlice,
  parseAndRebuildMoov,
  initCencStreamSession,
};
