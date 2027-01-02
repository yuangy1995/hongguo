const fs = require('node:fs');
const path = require('node:path');
const { createCipheriv, createDecipheriv, hkdfSync, randomBytes, randomUUID } = require('node:crypto');
const { setTimeout: delay } = require('node:timers/promises');
const { signedAccountRequest, extractCookieStoreRegion, requestJson } = require('./app-source');
const { getPlaybackDevice } = require('./playback-device');
const { writeJsonAtomic } = require('./atomic-json');
const { chooseAccountProgress, isSameAccountProgress, accountProgressBodies, verifyAccountProgressWrite } = require('./account-progress-sync');
const { createAccountLibrary, ID_FIELDS } = require('./account-library');
const { isPublicMediaUrl } = require('./web-media-guard');
const {
  SEND_CODE_PATH,
  SMS_LOGIN_PATH,
  UPSMS_VERIFY_PATH,
  ACCOUNT_INFO_PATH,
  REGIONS_SETTINGS_URL,
  DEFAULT_LOGIN_REGIONS,
  PASSPORT_HOSTS,
  xorEncode,
  normalizePassportMobile,
  parseLoginRegions,
  parseUpsmsChallenge,
  checkedPassportResponse,
  normalizePassportUserId,
  buildPassportRequestEnvelope,
  defaultPassportHttpRequest,
  parseJsonResponse,
} = require('./phone-login');
const {
  validNumericId,
  assertOkCode,
  buildCreateFolderPayload,
  buildRenameFolderPayload,
  buildDeleteFoldersPayload,
  buildPublishPayload,
  buildCommentLikePayload,
  buildDeleteCommentPayload,
  buildFollowUserPayload,
  parseMessageUnread,
  parseMessagesPage,
  parseCreatorProfile,
  parseCreatorWorks,
} = require('./account-extras');

const WEB_BASE = 'https://hongguoduanju.com';
const WEB_UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36';
const WEB_QUERY = {
  aid: '513755', passport_jssdk_version: '3.4.10', passport_jssdk_type: 'normal',
  account_sdk_source: 'web', is_from_ttaccountsdk: '1', language: 'zh',
};

function safeMessage(error, fallback = '账号操作失败，请稍后重试') {
  return String(error?.message || fallback)
    .replace(/https?:\/\/\S+/gi, '[地址]')
    .replace(/(?:sessionid|sid_tt|passport_csrf_token)=[^;\s]+/gi, '$1=[已隐藏]')
    .slice(0, 160);
}

function withTimeout(promise, timeout, message) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(message)), timeout); }),
  ]).finally(() => clearTimeout(timer));
}

function isExpiredSession(error) {
  return error?.status === 401 || /会话(?:已)?过期|登录(?:状态|态)?(?:已)?(?:失效|过期)|登录态未通过|账号编号无效|未登录|请(?:先|重新)登录|HTTP\s*401|(?:not logged in|session expired)/i.test(String(error?.message || ''));
}

function cleanText(value) {
  return String(value || '')
    .replace(/<[^>]*>/g, '')
    .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/\s+/g, ' ').trim();
}

function cleanCover(value) {
  const text = String(value || '').trim();
  const url = text.startsWith('//') ? `https:${text}` : text;
  if (!isPublicMediaUrl(url)) return '';
  try {
    const parsed = new URL(url);
    if (/\.heic$/i.test(parsed.pathname) && /-reading-sign\.fqnovelpic\.com$/i.test(parsed.hostname)) {
      const source = parsed.pathname.split('~tplv-', 1)[0];
      return `https://p3-novel.byteimg.com${source}~tplv-shrink:320:0.webp`;
    }
    return /\.heic$/i.test(parsed.pathname) ? '' : url;
  } catch { return ''; }
}

function responseData(payload) {
  if (!payload || typeof payload !== 'object') throw new Error('红果账号接口返回格式异常');
  if (payload.message && String(payload.message).trim().toLowerCase() !== 'success') {
    const description = payload.data?.description || payload.message;
    throw new Error(cleanText(description) || '红果账号操作未完成');
  }
  if (payload.code !== undefined && Number(payload.code) !== 0) {
    throw new Error(cleanText(payload.message || payload.msg) || `红果账号接口返回错误（${payload.code}）`);
  }
  if (!payload.data || typeof payload.data !== 'object') throw new Error('红果账号接口返回内容为空');
  return payload.data;
}

function parseQr(payload) {
  const data = responseData(payload);
  const token = String(data.token || '').trim();
  const source = String(data.qrcode || '').trim();
  if (!token || !source) throw new Error('红果登录二维码格式已变化');
  const image = /^data:image\//i.test(source) ? source : `data:image/png;base64,${source.split('base64,').pop()}`;
  const rawExpiry = Number(data.expire_time);
  const expiresIn = rawExpiry > 1_000_000_000
    ? Math.max(0, Math.min(600, rawExpiry - Math.floor(Date.now() / 1000)))
    : Math.max(0, Math.min(600, rawExpiry || 180));
  return { token, image, expiresIn: Math.round(expiresIn) };
}

function parsePassportProfile(payload) {
  const data = responseData(payload);
  const id = String(data.user_id_str || data.user_id || '').trim();
  if (!id) throw new Error('登录态未通过红果账号验证，请重新扫码');
  if (!/^\d{1,30}$/.test(id) || !/[1-9]/.test(id)) throw new Error('红果账号编号无效，请重新扫码');
  return { id, nickname: cleanText(data.screen_name || data.name || data.username) || '红果用户' };
}

function isPlaceholderNickname(value) {
  const text = cleanText(value);
  return !text || text === '红果用户' || /^用户\d{5,}$/.test(text);
}

function parseStoredProfile(value) {
  const id = String(value?.id || '').trim();
  if (!/^\d{1,30}$/.test(id) || !/[1-9]/.test(id)) return null;
  const avatar = cleanCover(value?.avatar);
  return { id, nickname: cleanText(value?.nickname) || '红果用户', ...(avatar ? { avatar } : {}) };
}

function extractAppProfile(raw) {
  const data = raw?.data;
  if (!data || typeof data !== 'object') return { nickname: '', avatar: '' };
  const candidates = [
    data.ugc_user?.base_info,
    data.user_info?.base_info,
    data.user_info,
    data.profile,
    data.author_info,
    data,
  ].filter(item => item && typeof item === 'object');
  let nickname = '';
  let avatar = '';
  for (const obj of candidates) {
    if (!nickname) {
      nickname = cleanText(obj.user_name || obj.screen_name || obj.name || obj.nickname);
    }
    if (!avatar) {
      avatar = cleanCover(obj.user_avatar || obj.expand_user_avatar || obj.avatar_url || obj.expand_avatar_url || obj.avatar);
    }
    if (nickname && avatar) break;
  }
  return { nickname, avatar };
}

function isDeletedHistoryRow(row) {
  if (!row || typeof row !== 'object') return false;
  return row.is_delete === true
    || row.is_delete === 1
    || row.is_delete === '1'
    || row.is_deleted === true
    || row.is_deleted === 1
    || row.is_deleted === '1'
    || Number(row.delete_status) === 1;
}

function parseHistory(payload) {
  const data = responseData(payload);
  const rows = data.data_list;
  if (!Array.isArray(rows)) throw new Error('APP 观看记录格式已变化');
  const seen = new Set();
  return rows.map(row => {
    if (isDeletedHistoryRow(row)) return null;
    const seriesId = String(row?.book_id_str || row?.book_id || row?.series_id || '').trim();
    const episodeId = String(row?.vid || row?.item_id || '').trim();
    if (!/^\d{1,30}$/.test(seriesId) || !/^\d{1,30}$/.test(episodeId)) return null;
    const index = Number(row?.vid_index);
    const seconds = value => Math.max(0, (Number(value) || 0) / 1000);
    const rawTime = Number(row?.read_timestamp_ms || row?.last_watch_time) || 0;
    return {
      series_id: seriesId,
      series_title: cleanText(row?.series_title || row?.book_name),
      cover: cleanCover(row?.series_cover_url || row?.thumb_url || row?.cover),
      episode_id: episodeId,
      vid_index: Number.isSafeInteger(index) && index > 0 ? index : 0,
      currentTime: seconds(row?.current_play_position ?? row?.current_play_time),
      duration: seconds(row?.duration ?? row?.current_total_time),
      updatedAt: rawTime > 0 && rawTime < 10_000_000_000 ? rawTime * 1000 : rawTime,
      total: Math.max(0, Number(row?.episode_cnt || row?.episode_count) || 0),
      account: true,
    };
  }).filter(Boolean)
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .filter(row => {
      if (seen.has(row.series_id)) return false;
      seen.add(row.series_id);
      return true;
    });
}

class CookieJar {
  constructor(header = '') {
    this.values = new Map();
    for (const pair of String(header).split(';')) {
      const at = pair.indexOf('=');
      if (at > 0) this.values.set(pair.slice(0, at).trim(), pair.slice(at + 1).trim());
    }
  }
  absorb(headers) {
    const raw = headers?.['set-cookie'];
    const lines = Array.isArray(raw) ? raw : raw ? [raw] : [];
    for (const line of lines) {
      const pair = String(line).split(';', 1)[0];
      const at = pair.indexOf('=');
      if (at <= 0) continue;
      this.values.set(pair.slice(0, at).trim(), pair.slice(at + 1).trim());
    }
  }
  header() {
    return [...this.values].filter(([name, value]) => name && value).map(([name, value]) => `${name}=${value}`).join('; ');
  }
  hasSession() {
    return this.values.has('sessionid') || this.values.has('sessionid_ss');
  }
}

async function defaultWebRequest(url, options) {
  const axios = require('axios');
  const response = await axios({
    url, method: options.method || 'GET', headers: options.headers || {}, timeout: 12000,
    maxRedirects: 0, responseType: 'text', transformResponse: [data => data],
    maxContentLength: 2 * 1024 * 1024, maxBodyLength: 1024 * 1024, validateStatus: () => true,
  });
  return { status: response.status, headers: response.headers || {}, data: response.data || '' };
}

function checkedWebResponse(response) {
  if (!response || response.status !== 200) throw new Error(`红果网页登录请求失败（HTTP ${response?.status || '未知'}）`);
  const raw = typeof response.data === 'string' ? response.data : JSON.stringify(response.data || {});
  if (!raw.trim() || raw.length > 2 * 1024 * 1024) throw new Error('红果网页登录响应异常');
  let payload;
  try { payload = JSON.parse(raw); } catch { throw new Error('红果网页登录响应格式异常'); }
  return payload;
}

function secureSessionStore({ filePath, safeStorage }) {
  const encryptionAvailable = () => {
    try {
      return safeStorage?.isEncryptionAvailable?.() === true
        && safeStorage?.getSelectedStorageBackend?.() !== 'basic_text';
    } catch { return false; }
  };
  return {
    save(credentials) {
      if (!encryptionAvailable()) throw new Error('系统安全存储不可用，本次登录只保留到应用退出');
      const encrypted = safeStorage.encryptString(JSON.stringify(credentials));
      const temporary = `${filePath}.${randomUUID()}.tmp`;
      fs.mkdirSync(path.dirname(filePath), { recursive: true });
      try {
        const fd = fs.openSync(temporary, 'wx', 0o600);
        try { fs.writeFileSync(fd, encrypted); fs.fsyncSync(fd); }
        finally { fs.closeSync(fd); }
        fs.renameSync(temporary, filePath);
        try { fs.chmodSync(filePath, 0o600); } catch {}
      } catch (error) {
        try { fs.unlinkSync(temporary); } catch {}
        throw error;
      }
    },
    load() {
      if (!fs.existsSync(filePath)) return null;
      if (!encryptionAvailable()) throw new Error('系统安全存储不可用，无法读取上次登录');
      const text = safeStorage.decryptString(fs.readFileSync(filePath));
      const value = JSON.parse(text);
      if (value?.expired === true) return value;
      if (!value || typeof value.cookie !== 'string' || !value.cookie.trim()) throw new Error('登录态文件无效，请重新扫码');
      return value;
    },
    clear() {
      try { fs.unlinkSync(filePath); } catch (error) { if (error.code !== 'ENOENT') throw error; }
    },
  };
}

const LOCAL_ENVELOPE_VERSION = 1;
const LOCAL_ENVELOPE_ALG = 'aes-256-gcm';
const LOCAL_KEY_BYTES = 32;
const LOCAL_IV_BYTES = 12;
const LOCAL_TAG_BYTES = 16;
const LOCAL_KEY_INFO = Buffer.from('hongguo-account-session-v1', 'utf8');
const LOCAL_AAD = Buffer.from(`v${LOCAL_ENVELOPE_VERSION}:${LOCAL_ENVELOPE_ALG}`, 'utf8');

function localKeyPath(filePath) {
  return path.join(path.dirname(filePath), `.${path.basename(filePath)}.key`);
}

function isLocalEnvelope(value) {
  return Boolean(
    value && typeof value === 'object'
    && value.v === LOCAL_ENVELOPE_VERSION
    && value.alg === LOCAL_ENVELOPE_ALG
    && typeof value.iv === 'string'
    && typeof value.tag === 'string'
    && typeof value.data === 'string'
  );
}

function readLocalKeyFile(keyPath) {
  const stat = fs.lstatSync(keyPath);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size !== LOCAL_KEY_BYTES) {
    throw new Error('本机登录信息无效，请重新登录。');
  }
  const key = fs.readFileSync(keyPath);
  if (key.length !== LOCAL_KEY_BYTES) throw new Error('本机登录信息无效，请重新登录。');
  return key;
}

function readOrCreateLocalKey(keyPath) {
  try {
    return readLocalKeyFile(keyPath);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  fs.mkdirSync(path.dirname(keyPath), { recursive: true });
  const key = randomBytes(LOCAL_KEY_BYTES);
  let fd;
  try {
    fd = fs.openSync(keyPath, 'wx', 0o600);
    fs.writeFileSync(fd, key);
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = undefined;
    try { fs.chmodSync(keyPath, 0o600); } catch {}
    return key;
  } catch (error) {
    if (fd !== undefined) try { fs.closeSync(fd); } catch {}
    if (error.code === 'EEXIST') return readLocalKeyFile(keyPath);
    throw error;
  }
}

function deriveLocalKey(masterKey, filePath) {
  return Buffer.from(hkdfSync('sha256', masterKey, Buffer.from(path.basename(filePath), 'utf8'), LOCAL_KEY_INFO, LOCAL_KEY_BYTES));
}

function encryptLocalPayload(credentials, masterKey, filePath) {
  const iv = randomBytes(LOCAL_IV_BYTES);
  const cipher = createCipheriv(LOCAL_ENVELOPE_ALG, deriveLocalKey(masterKey, filePath), iv);
  cipher.setAAD(LOCAL_AAD);
  const plaintext = Buffer.from(JSON.stringify(credentials), 'utf8');
  const encrypted = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  return {
    v: LOCAL_ENVELOPE_VERSION,
    alg: LOCAL_ENVELOPE_ALG,
    iv: iv.toString('base64'),
    tag: cipher.getAuthTag().toString('base64'),
    data: encrypted.toString('base64'),
  };
}

function decryptLocalPayload(envelope, masterKey, filePath) {
  const iv = Buffer.from(envelope.iv, 'base64');
  const tag = Buffer.from(envelope.tag, 'base64');
  const data = Buffer.from(envelope.data, 'base64');
  if (iv.length !== LOCAL_IV_BYTES || tag.length !== LOCAL_TAG_BYTES) {
    throw new Error('本机登录信息无效，请重新登录。');
  }
  const decipher = createDecipheriv(LOCAL_ENVELOPE_ALG, deriveLocalKey(masterKey, filePath), iv);
  decipher.setAAD(LOCAL_AAD);
  decipher.setAuthTag(tag);
  const plaintext = Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8');
  return JSON.parse(plaintext);
}

function validateLocalSessionValue(value) {
  if (value?.expired === true) return value;
  if (typeof value?.cookie !== 'string' || !value.cookie.trim()) {
    throw new Error('本机登录信息无效，请重新登录。');
  }
  return value;
}

function localSessionStore(filePath) {
  const keyPath = localKeyPath(filePath);
  const saveEncrypted = (credentials) => {
    const masterKey = readOrCreateLocalKey(keyPath);
    const envelope = encryptLocalPayload(credentials, masterKey, filePath);
    writeJsonAtomic(filePath, envelope, { pretty: 0, mode: 0o600 });
    return masterKey;
  };
  return {
    save(credentials) {
      try { saveEncrypted(credentials); }
      catch { throw new Error('无法保存本机登录信息，下次启动需重新登录。'); }
    },
    load() {
      let text;
      try { text = fs.readFileSync(filePath, 'utf8'); }
      catch (error) {
        if (error.code === 'ENOENT') return null;
        throw new Error('无法读取本机登录信息，请检查资料目录权限后重试。');
      }
      let parsed;
      try { parsed = JSON.parse(text); } catch {
        throw new Error('本机登录信息无效，请重新登录。');
      }
      if (isLocalEnvelope(parsed)) {
        try {
          const masterKey = readLocalKeyFile(keyPath);
          return validateLocalSessionValue(decryptLocalPayload(parsed, masterKey, filePath));
        } catch {
          throw new Error('本机登录信息无效，请重新登录。');
        }
      }
      // 兼容并原地迁移旧版明文 JSON 登录信息，先写入加密封套并回验通过后再继续使用
      const legacy = validateLocalSessionValue(parsed);
      try {
        const masterKey = saveEncrypted(legacy);
        const migrated = JSON.parse(fs.readFileSync(filePath, 'utf8'));
        if (isLocalEnvelope(migrated)) {
          validateLocalSessionValue(decryptLocalPayload(migrated, masterKey, filePath));
        }
      } catch { /* 若目录只读等原因导致迁移失败，保留旧文件不损坏当前会话 */ }
      return legacy;
    },
    clear() {
      let failure = null;
      for (const target of [filePath, keyPath]) {
        try { fs.unlinkSync(target); }
        catch (error) {
          if (error.code !== 'ENOENT' && !failure) failure = error;
        }
      }
      if (failure) throw new Error('无法清除本机登录信息，请检查资料目录权限后重试。');
    },
  };
}

function createAccountService({
  filePath, safeStorage, local = false, webRequest = defaultWebRequest, passportRequest = defaultPassportHttpRequest, identityRequest = getPlaybackDevice,
  accountRequest = requestJson, now = Date.now, onAccountExpired = () => {}, onProfileUpdated = () => {}, historyFilePath,
}) {
  const sessionStore = local ? localSessionStore(filePath) : secureSessionStore({ filePath, safeStorage });
  let credentials = null;
  let profile = null;
  let expired = false;
  let history = [];
  let historyLoaded = false;
  let historyRefresh = null;
  let restorePromise = null;
  let generation = 0;
  let verifiedAt = 0;
  let sessionVerification = null;
  let login = null;
  let loginGeneration = 0;
  let smsSession = null;
  let smsRegions = DEFAULT_LOGIN_REGIONS.map(item => ({ ...item }));
  let smsRegionsFetchedAt = 0;
  let smsRegionsPromise = null;
  let smsNextSendAt = 0;
  let librarySession = null;
  let enrichedProfileKey = '';

  function resetLibrarySession(current = null) {
    librarySession?.controller.abort();
    librarySession = null;
    if (!current) return;
    const controller = new AbortController();
    librarySession = {
      id: randomUUID(), controller,
      library: createAccountLibrary({
        cleanText, cleanCover, now, signal: controller.signal,
        userId: () => profile?.id || '',
        request: (apiPath, params, payload, deadline) => accountJson(current, apiPath, params, payload, undefined, controller.signal, deadline),
      }),
    };
  }

  async function libraryAction(id, run) {
    const current = librarySession;
    const checkSession = () => {
      if (!current || current !== librarySession || current.id !== id) throw new Error('红果账号已变更，请重新登录。');
    };
    checkSession();
    try {
      const result = await run(current.library);
      checkSession();
      return result;
    } catch (error) {
      checkSession();
      if (isExpiredSession(error)) expireAccount();
      throw error;
    }
  }

  const publicAccount = extra => ({
    success: true, signedIn: !!profile, ...(expired ? { expired: true } : {}), account: profile ? { ...profile } : null, ...extra,
  });

  let savedHistory;
  const historyMaxBytes = 24 * 1024 * 1024;
  function localHistory() {
    if (savedHistory === undefined && historyFilePath) {
      try {
        if (fs.statSync(historyFilePath).size <= historyMaxBytes) {
          const stored = JSON.parse(fs.readFileSync(historyFilePath, 'utf8'));
          if (typeof stored?.accountId === 'string' && Array.isArray(stored.rows)) {
            savedHistory = { accountId: stored.accountId, rows: stored.rows.filter(row => typeof row?.series_title === 'string' && typeof row?.episode_id === 'string') };
          }
        }
      } catch {}
    }
    savedHistory ??= null;
    return savedHistory;
  }

  function cacheLocalHistory(accountId, rows) {
    if (!historyFilePath) return;
    const previous = localHistory();
    if (previous?.accountId === accountId && JSON.stringify(previous.rows) === JSON.stringify(rows)) return;
    const next = { accountId, rows };
    try { writeJsonAtomic(historyFilePath, next, { maxBytes: historyMaxBytes }); }
    catch { throw new Error('无法保存云端观看记录，请检查本机存储后重试。'); }
    savedHistory = next;
  }

  function expireAccount() {
    generation++;
    resetLibrarySession();
    credentials = null;
    profile = null;
    expired = true;
    history = [];
    historyLoaded = false;
    restorePromise = Promise.resolve(publicAccount());
    try { sessionStore.save({ expired: true }); } catch { try { sessionStore.clear(); } catch {} }
    onAccountExpired();
  }

  async function accountJson(targetCredentials, apiPath, params = {}, payload, beforeWrite, librarySignal, libraryDeadline = Infinity) {
    librarySignal?.throwIfAborted();
    // Website authentication does not depend on anonymous App device availability.
    const identity = targetCredentials.deviceId && targetCredentials.installId && targetCredentials.cdid ? {
      device_id: targetCredentials.deviceId, iid: targetCredentials.installId, cdid: targetCredentials.cdid,
    } : await withTimeout(identityRequest(accountRequest), 10000, '账号设备初始化超时，请重试');
    if (targetCredentials !== credentials) throw new Error('账号已退出，请重新登录');
    librarySignal?.throwIfAborted();
    beforeWrite?.();
    const signed = signedAccountRequest(apiPath, params, identity, payload);
    const remaining = Math.min(12000, libraryDeadline - now());
    if (remaining <= 0) throw Object.assign(new Error('红果云端收藏未读取完整，请稍后重试'), { code: 'ETIMEDOUT' });
    const deadline = Date.now() + remaining;
    const timeout = AbortSignal.timeout(remaining);
    return accountRequest(signed.url, {
      method: signed.body ? 'POST' : 'GET',
      ...(signed.body ? { data: signed.body } : {}),
      headers: {
        ...signed.headers,
        Cookie: targetCredentials.cookie,
        ...(targetCredentials.token ? { 'x-tt-token': targetCredentials.token } : {}),
      },
      preserveLargeIntegerFields: librarySignal ? ID_FIELDS : ['vid', 'video_id', 'item_id'],
    }, deadline, librarySignal ? AbortSignal.any([timeout, librarySignal]) : timeout);
  }

  async function accountExtrasJson(targetCredentials, apiPath, params = {}, options = {}) {
    const identity = targetCredentials.deviceId && targetCredentials.installId && targetCredentials.cdid ? {
      device_id: targetCredentials.deviceId, iid: targetCredentials.installId, cdid: targetCredentials.cdid,
    } : await withTimeout(identityRequest(accountRequest), 10000, '账号设备初始化超时，请重试');
    if (targetCredentials !== credentials) throw new Error('账号已退出，请重新登录');
    const signed = signedAccountRequest(apiPath, params, identity, options.payload, {
      host: options.host,
      extraHeaders: options.extraHeaders,
      gzip: options.gzip,
      storeRegion: extractCookieStoreRegion(targetCredentials.cookie),
    });
    const remaining = Number.isFinite(options.deadline) ? Math.min(12000, options.deadline - now()) : 12000;
    if (remaining <= 0) throw Object.assign(new Error('红果账号请求超时，请稍后重试'), { code: 'ETIMEDOUT' });
    const deadline = Date.now() + remaining;
    const timeout = AbortSignal.timeout(remaining);
    const signal = options.signal ? AbortSignal.any([timeout, options.signal]) : timeout;
    return accountRequest(signed.url, {
      method: signed.body ? 'POST' : 'GET',
      ...(signed.body ? { data: signed.body } : {}),
      headers: {
        ...signed.headers,
        Cookie: targetCredentials.cookie,
        ...(targetCredentials.token ? { 'x-tt-token': targetCredentials.token } : {}),
      },
      preserveLargeIntegerFields: options.preserveLargeIntegerFields || ID_FIELDS,
    }, deadline, signal);
  }

  async function verifyAppSession(targetCredentials) {
    const identity = targetCredentials.deviceId && targetCredentials.installId && targetCredentials.cdid
      ? { device_id: targetCredentials.deviceId, iid: targetCredentials.installId, cdid: targetCredentials.cdid }
      : await withTimeout(identityRequest(accountRequest), 10000, '账号设备初始化超时，请重试');
    const jar = new CookieJar(targetCredentials.cookie);
    let lastError = null;
    for (let index = 0; index < PASSPORT_HOSTS.length; index += 1) {
      try {
        const envelope = buildPassportRequestEnvelope({
          apiPath: ACCOUNT_INFO_PATH,
          form: null,
          session: null,
          identity,
          host: PASSPORT_HOSTS[index],
          jar,
          token: targetCredentials.token || '',
          nowMs: now(),
        });
        const response = await passportRequest(envelope.url, {
          method: envelope.method,
          headers: envelope.headers,
          timeout: 12000,
        });
        const payload = parseJsonResponse(response, '红果账号态核验失败');
        checkedPassportResponse(payload, 'profile');
        return parsePassportProfile(payload);
      } catch (error) {
        lastError = error;
        const retryable = [429, 502, 503, 504].includes(error?.status) || ['ETIMEDOUT', 'ECONNABORTED'].includes(error?.code);
        if (index + 1 >= PASSPORT_HOSTS.length || !retryable) throw error;
      }
    }
    throw lastError;
  }

  async function ensureSmsSession({ resetCookies = false, reuseForMobile = '' } = {}) {
    if (!resetCookies && smsSession && (!reuseForMobile || smsSession.mobileFormatted === reuseForMobile)) {
      return smsSession;
    }
    const identity = smsSession?.identity
      || await withTimeout(identityRequest(accountRequest), 10000, '账号设备初始化超时，请检查网络后重试');
    smsSession = {
      id: randomUUID(),
      jar: new CookieJar(),
      token: '',
      identity,
      env: { normal_session_id: randomUUID(), cold_start_session_id: randomUUID() },
      host: PASSPORT_HOSTS[0],
      mobileFormatted: '',
      code: '',
      challenge: null,
      verifying: false,
    };
    return smsSession;
  }

  async function sendPassportPost(activeSession, apiPath, form) {
    const envelope = buildPassportRequestEnvelope({
      apiPath,
      form,
      session: activeSession.env,
      identity: activeSession.identity,
      host: activeSession.host,
      jar: activeSession.jar,
      token: activeSession.token,
      nowMs: now(),
    });
    const response = await passportRequest(envelope.url, {
      method: envelope.method,
      headers: envelope.headers,
      body: envelope.body,
      timeout: 15000,
    });
    activeSession.jar.absorb(response?.headers);
    const nextToken = response?.headers?.['x-tt-token'] || response?.headers?.['X-TT-Token'] || '';
    if (typeof nextToken === 'string' && nextToken.trim() && nextToken.length <= 8192) {
      activeSession.token = nextToken.trim();
    }
    return parseJsonResponse(response);
  }

  async function completeSmsLogin(activeSession, mobileFormatted, code, retry = false, attempt = loginGeneration) {
    const form = {
      account_sdk_source: 'app',
      passport_support_flow: 'captcha,verify',
      mix_mode: '1',
      mobile: xorEncode(mobileFormatted),
      code: xorEncode(code),
    };
    if (retry) {
      if (!activeSession.challenge) throw new Error('验证会话已失效，请重新登录');
      form.passport_mfa_retry_tag = '1';
      form.sms_code_key = xorEncode(activeSession.challenge.smsCodeKey);
    }
    const root = await sendPassportPost(activeSession, SMS_LOGIN_PATH, form);
    if (attempt !== loginGeneration || smsSession !== activeSession) {
      return { success: true, status: 'cancelled' };
    }
    const challenge = parseUpsmsChallenge(root, now());
    if (challenge) {
      activeSession.challenge = challenge;
      activeSession.mobileFormatted = mobileFormatted;
      activeSession.code = code;
      return {
        success: true,
        status: 'mfa_required',
        verification: {
          kind: 'upsms',
          destination: challenge.destination,
          content: challenge.content,
          expiresIn: Math.max(0, Math.round((challenge.expiresAt - now()) / 1000)),
        },
      };
    }
    const data = checkedPassportResponse(root, retry ? 'resume' : 'login');
    const uid = normalizePassportUserId(data);
    const cookie = activeSession.jar.header();
    if (!uid || (!activeSession.jar.hasSession() && !activeSession.token)) {
      throw new Error('红果尚未返回完整的登录会话，请重试');
    }
    if (data.user_id_str !== undefined && data.user_id !== undefined) {
      const strId = String(data.user_id_str).trim();
      const numId = String(data.user_id).trim();
      if (/^\d{1,30}$/.test(strId) && /^\d{1,30}$/.test(numId) && strId !== numId) {
        throw new Error('登录响应的账号身份不一致，请重试');
      }
    }
    const nextProfile = {
      id: uid,
      nickname: cleanText(data.screen_name || data.name || data.username) || '红果用户',
    };
    const nextCredentials = {
      cookie: cookie || `sessionid=${activeSession.token}`,
      ...(activeSession.token ? { token: activeSession.token } : {}),
      deviceId: activeSession.identity.device_id,
      installId: activeSession.identity.iid,
      cdid: activeSession.identity.cdid,
      authSource: 'sms',
    };
    let storageWarning = '';
    try { sessionStore.save({ ...nextCredentials, profile: nextProfile }); }
    catch (error) { storageWarning = safeMessage(error); }
    credentials = nextCredentials;
    profile = nextProfile;
    resetLibrarySession(nextCredentials);
    expired = false;
    verifiedAt = now();
    history = [];
    historyLoaded = false;
    generation++;
    login = null;
    smsSession = null;
    restorePromise = Promise.resolve(publicAccount());
    return publicAccount({ status: 'signed-in', storageWarning });
  }

  async function verify(targetCredentials) {
    if (targetCredentials?.authSource === 'sms') return verifyAppSession(targetCredentials);
    try {
      return await parsePassportProfile(await webJson('/passport/account/info/v2/', {}, new CookieJar(targetCredentials.cookie)));
    } catch (error) {
      if (targetCredentials?.token) return verifyAppSession(targetCredentials);
      throw error;
    }
  }

  async function enrichProfileFromApp(current, token, { force = false } = {}) {
    if (!profile?.id || token !== generation || credentials !== current) return;
    const key = `${token}:${profile.id}`;
    if (!force && enrichedProfileKey === key && !isPlaceholderNickname(profile.nickname) && profile.avatar) return;
    let appName = '';
    let appAvatar = '';
    let fetchedAny = false;
    try {
      const infoRaw = await accountExtrasJson(current, '/reading/user/info/v1/', {}, {
        host: 'api5-normal-lq.fqnovel.com',
        preserveLargeIntegerFields: ['user_id'],
      });
      if (token !== generation || credentials !== current || !profile) return;
      const extracted = extractAppProfile(infoRaw);
      if (extracted.nickname) appName = extracted.nickname;
      if (extracted.avatar) appAvatar = extracted.avatar;
      fetchedAny = true;
    } catch {}
    if ((!appName || isPlaceholderNickname(appName) || !appAvatar) && token === generation && credentials === current && profile) {
      try {
        const raw = await accountExtrasJson(current, '/reading/user/profile/get/v', {
          target_user_id: profile.id,
          user_id: profile.id,
        }, { host: 'api5-normal-lq.fqnovel.com', preserveLargeIntegerFields: ['user_id'] });
        if (token !== generation || credentials !== current || !profile) return;
        const extracted = extractAppProfile(raw);
        if (extracted.nickname && (!appName || (isPlaceholderNickname(appName) && !isPlaceholderNickname(extracted.nickname)))) {
          appName = extracted.nickname;
        }
        if (!appAvatar && extracted.avatar) appAvatar = extracted.avatar;
        fetchedAny = true;
      } catch {}
    }
    if (!fetchedAny || token !== generation || credentials !== current || !profile) return;
    enrichedProfileKey = key;
    const nextNickname = appName && (!isPlaceholderNickname(appName) || isPlaceholderNickname(profile.nickname))
      ? appName
      : profile.nickname;
    const nextAvatar = appAvatar || profile.avatar || '';
    if (nextNickname !== profile.nickname || nextAvatar !== (profile.avatar || '')) {
      profile = { ...profile, nickname: nextNickname, ...(nextAvatar ? { avatar: nextAvatar } : {}) };
      try { sessionStore.save({ ...current, profile }); } catch {}
      try { onProfileUpdated({ ...profile }); } catch {}
    }
  }

  function verifySession(current, token) {
    if (sessionVerification?.token === token) return sessionVerification.promise;
    const validation = { token };
    sessionVerification = validation;
    validation.promise = withTimeout(verify(current), 12000, '登录态验证超时').then(nextProfile => {
      if (token !== generation) return false;
      if (profile?.id !== nextProfile.id) { expireAccount(); return false; }
      const keepNickname = isPlaceholderNickname(nextProfile.nickname)
        && profile?.nickname
        && !isPlaceholderNickname(profile.nickname)
        ? profile.nickname
        : nextProfile.nickname;
      const keepAvatar = nextProfile.avatar || profile?.avatar || '';
      profile = {
        ...nextProfile,
        nickname: keepNickname,
        ...(keepAvatar ? { avatar: keepAvatar } : {}),
      };
      verifiedAt = now();
      try { sessionStore.save({ ...current, profile }); } catch {}
      enrichProfileFromApp(current, token).catch(() => {});
      return true;
    }).catch(error => {
      if (token === generation && isExpiredSession(error)) expireAccount();
      return false;
    }).finally(() => { if (sessionVerification === validation) sessionVerification = null; });
    return validation.promise;
  }

  async function restore() {
    try {
      const saved = sessionStore.load();
      if (!saved) return publicAccount();
      if (saved.expired === true) { expired = true; return publicAccount(); }
      const token = generation;
      const cachedProfile = parseStoredProfile(saved.profile);
      if (cachedProfile) {
        credentials = saved;
        profile = cachedProfile;
        resetLibrarySession(saved);
        void verifySession(saved, token);
        return publicAccount();
      }
      const nextProfile = await withTimeout(verify(saved), 12000, '登录态验证超时，请稍后重试').catch(error => {
        if (token === generation && isExpiredSession(error)) expireAccount();
        throw error;
      });
      if (token !== generation) return publicAccount();
      credentials = saved;
      profile = nextProfile;
      resetLibrarySession(saved);
      verifiedAt = now();
      try { sessionStore.save({ ...saved, profile: nextProfile }); } catch {}
      return publicAccount();
    } catch (error) {
      return expired ? publicAccount() : { ...publicAccount(), error: safeMessage(error, '上次登录暂时无法恢复') };
    }
  }

  async function ensureRestored() {
    if (!restorePromise) restorePromise = restore();
    return restorePromise;
  }

  async function webJson(pathname, params = {}, jar = new CookieJar(), referer = `${WEB_BASE}/`) {
    const url = new URL(pathname, WEB_BASE);
    for (const [name, value] of Object.entries({ ...WEB_QUERY, ...params })) url.searchParams.set(name, value);
    const cookie = jar.header();
    const headers = {
      'User-Agent': WEB_UA, Referer: referer, Origin: WEB_BASE,
      Accept: 'application/json, text/javascript',
      ...(cookie ? { Cookie: cookie } : {}),
    };
    const response = await webRequest(url.href, { method: 'GET', headers });
    jar.absorb(response.headers);
    return checkedWebResponse(response);
  }

  async function finishRedirect(value, jar) {
    let url = new URL(value, WEB_BASE);
    for (let count = 0; count < 5; count++) {
      if (url.protocol !== 'https:' || !(url.hostname === 'hongguoduanju.com' || url.hostname.endsWith('.hongguoduanju.com'))) {
        throw new Error('登录确认跳转到了不支持的站点');
      }
      const response = await webRequest(url.href, {
        method: 'GET', headers: { 'User-Agent': WEB_UA, Referer: `${WEB_BASE}/`, Cookie: jar.header() },
      });
      jar.absorb(response.headers);
      if ([301, 302, 303, 307, 308].includes(response.status) && response.headers?.location) {
        url = new URL(response.headers.location, url);
        continue;
      }
      if (response.status !== 200) throw new Error(`登录确认失败（HTTP ${response.status}）`);
      return;
    }
    throw new Error('登录确认跳转次数过多');
  }

  return {
    async status() {
      const restored = await ensureRestored();
      return restored.signedIn ? publicAccount() : restored;
    },

    librarySessionId() { return librarySession?.id || ''; },
    readLibrary(id, kind) { return libraryAction(id, library => library.read(kind)); },
    readFavoriteFolder(id, folderId) { return libraryAction(id, library => library.readFavoriteFolder(folderId)); },
    changeLibrary(id, change) { return libraryAction(id, library => library.change(change)); },
    favoriteFolders(id) {
      if (!librarySession || !id || librarySession.id !== id) return [];
      return librarySession.library.favoriteFolders?.() || [];
    },

    async completeWebLogin(cookie) {
      const attempt = ++loginGeneration;
      login = null;
      smsSession = null;
      const token = generation;
      const nextProfile = await withTimeout(verify({ cookie }), 15000, '账号资料验证超时，请重试');
      if (attempt !== loginGeneration || token !== generation) return { success: true, status: 'cancelled' };
      const nextCredentials = { cookie };
      let storageWarning = '';
      try { sessionStore.save({ ...nextCredentials, profile: nextProfile }); } catch (error) { storageWarning = safeMessage(error); }
      credentials = nextCredentials; profile = nextProfile; expired = false; history = []; historyLoaded = false;
      resetLibrarySession(nextCredentials);
      verifiedAt = now();
      generation++; restorePromise = Promise.resolve(publicAccount());
      return publicAccount({ status: 'signed-in', storageWarning });
    },

    async startLogin() {
      const attempt = ++loginGeneration;
      login = null;
      smsSession = null;
      const jar = new CookieJar();
      const payload = await webJson('/passport/web/get_qrcode/', { next: `${WEB_BASE}/` }, jar);
      if (attempt !== loginGeneration) throw new Error('扫码已取消，请重新获取二维码');
      const qr = parseQr(payload);
      login = { id: randomUUID(), token: qr.token, jar, expiresAt: now() + qr.expiresIn * 1000 };
      return { success: true, loginId: login.id, image: qr.image, expiresIn: qr.expiresIn, expiresAt: login.expiresAt };
    },

    async pollLogin(loginId) {
      if (!login || login.id !== loginId) throw new Error('扫码会话已失效，请重新获取二维码');
      if (now() >= login.expiresAt) {
        login = null;
        return { success: true, status: 'expired' };
      }
      const currentLogin = login;
      const attempt = loginGeneration;
      const stillCurrent = () => login === currentLogin && attempt === loginGeneration;
      const data = responseData(await webJson('/passport/web/check_qrconnect/', {
        next: `${WEB_BASE}/`, token: login.token,
      }, login.jar));
      if (!stillCurrent()) return { success: true, status: 'cancelled' };
      console.log('[Account] QR status:', String(data.status || ''), data.redirect_url ? 'redirect' : 'no-redirect');
      if (['5', 'expired'].includes(String(data.status))) {
        login = null;
        return { success: true, status: 'expired' };
      }
      if (!['3', 'confirmed'].includes(String(data.status))) return { success: true, status: 'pending' };
      if (data.redirect_url) await finishRedirect(String(data.redirect_url), login.jar);
      if (!stillCurrent()) return { success: true, status: 'cancelled' };
      console.log('[Account] Login session cookie:', login.jar.hasSession() ? 'present' : 'missing');
      if (!login.jar.hasSession()) return { success: true, status: 'pending' };

      const cookie = login.jar.header();
      console.log('[Account] Profile verify: start');
      const nextProfile = await withTimeout(verify({ cookie }), 15000, '账号资料验证超时，请重试');
      if (!stillCurrent()) return { success: true, status: 'cancelled' };
      console.log('[Account] Profile verify: done');
      const nextCredentials = { cookie };
      let storageWarning = '';
      try { sessionStore.save({ ...nextCredentials, profile: nextProfile }); }
      catch (error) { storageWarning = safeMessage(error); }
      credentials = nextCredentials;
      profile = nextProfile;
      resetLibrarySession(nextCredentials);
      expired = false;
      verifiedAt = now();
      history = [];
      historyLoaded = false;
      generation++;
      login = null;
      restorePromise = Promise.resolve(publicAccount());
      return publicAccount({ storageWarning, status: 'signed-in' });
    },

    cancelLogin(loginId) {
      if (loginId && login && login.id !== loginId) return { success: true };
      loginGeneration++;
      login = null;
      smsSession = null;
      return { success: true };
    },

    async getLoginRegions() {
      const currentTime = now();
      if (!smsRegionsPromise && currentTime - smsRegionsFetchedAt > 30 * 60 * 1000) {
        smsRegionsPromise = (async () => {
          try {
            const response = await passportRequest(REGIONS_SETTINGS_URL, {
              method: 'GET',
              headers: { Accept: 'application/json' },
              timeout: 5000,
            });
            const parsed = parseLoginRegions(parseJsonResponse(response, '获取区号列表失败'));
            if (parsed.length) {
              smsRegions = parsed;
              smsRegionsFetchedAt = now();
            }
          } catch {
            // 网络受限时保留内置区号列表，不阻断登录流程。
          } finally {
            smsRegionsPromise = null;
          }
        })();
        await withTimeout(smsRegionsPromise, 2500, '').catch(() => {});
      }
      return { success: true, regions: smsRegions.map(item => ({ ...item })) };
    },

    async sendSmsCode({ regionCode = '86', phone = '' } = {}) {
      const { region, formatted } = normalizePassportMobile(regionCode, phone, smsRegions);
      const currentTime = now();
      if (currentTime < smsNextSendAt) {
        const retryAfter = Math.max(1, Math.ceil((smsNextSendAt - currentTime) / 1000));
        return { success: false, error: `请等待 ${retryAfter} 秒后再获取验证码`, retryAfter };
      }
      const attempt = ++loginGeneration;
      login = null;
      const activeSession = await ensureSmsSession({ resetCookies: true });
      if (attempt !== loginGeneration) return { success: true, status: 'cancelled' };
      smsNextSendAt = now() + 60_000;
      try {
        const root = await sendPassportPost(activeSession, SEND_CODE_PATH, {
          auto_read: '0',
          account_sdk_source: 'app',
          passport_support_flow: 'captcha,verify',
          unbind_exist: '34',
          mix_mode: '1',
          mobile: xorEncode(formatted),
          type: xorEncode('24'),
        });
        if (attempt !== loginGeneration || smsSession !== activeSession) {
          return { success: true, status: 'cancelled' };
        }
        const data = checkedPassportResponse(root, 'send');
        const retryRaw = Number(data.retry_time);
        const retryAfter = Number.isFinite(retryRaw) && retryRaw >= 30 && retryRaw <= 600 ? Math.round(retryRaw) : 60;
        smsNextSendAt = now() + retryAfter * 1000;
        activeSession.mobileFormatted = formatted;
        activeSession.challenge = null;
        return { success: true, retryAfter, regionCode: region.code };
      } catch (error) {
        if (attempt !== loginGeneration || smsSession !== activeSession) {
          return { success: true, status: 'cancelled' };
        }
        if (!error?.businessCode || !['2006', '7'].includes(String(error.businessCode))) {
          smsNextSendAt = now() + 5_000;
        }
        return {
          success: false,
          error: safeMessage(error, '发送验证码失败，可在手机红果 App 获取验证码后直接填回此处登录'),
          suggestAppCode: true,
          captchaRequired: Boolean(error?.captchaRequired),
        };
      }
    },

    async loginWithSms({ regionCode = '86', phone = '', code = '' } = {}) {
      const { formatted } = normalizePassportMobile(regionCode, phone, smsRegions);
      const cleanCode = String(code ?? '').trim();
      if (!/^\d{4,8}$/.test(cleanCode)) throw new Error('请输入 4–8 位短信验证码');
      const attempt = ++loginGeneration;
      login = null;
      const activeSession = await ensureSmsSession({ reuseForMobile: formatted });
      if (attempt !== loginGeneration) return { success: true, status: 'cancelled' };
      activeSession.mobileFormatted = formatted;
      activeSession.code = cleanCode;
      activeSession.challenge = null;
      return completeSmsLogin(activeSession, formatted, cleanCode, false, attempt);
    },

    async verifySmsMfa() {
      const activeSession = smsSession;
      if (!activeSession || !activeSession.challenge) {
        return { success: false, error: '没有待确认的上行短信验证，请重新登录' };
      }
      if (now() >= activeSession.challenge.expiresAt) {
        activeSession.challenge = null;
        return { success: true, status: 'expired' };
      }
      if (activeSession.verifying) return { success: true, status: 'pending' };
      const attempt = loginGeneration;
      activeSession.verifying = true;
      try {
        const challenge = activeSession.challenge;
        const root = await sendPassportPost(activeSession, UPSMS_VERIFY_PATH, {
          encrypt_uid: challenge.encryptUid,
          verify_ticket: '',
          biz_params: JSON.stringify({ passport_mfa_retry_tag: '1', sms_code_key: challenge.smsCodeKey }),
          verify_scene: 'sms_login',
          verify_reason: 'ato',
          copywriting_key: 'sms_login',
          ies_safety_diversion_tag: 'mfa',
          new_verify_flow: '1',
          new_authn_sdk_version: '1.1.31',
          new_authn_sdk_log_id: challenge.logId,
          new_authn_sdk_verify_reason: 'ato',
          new_authn_sdk_verify_scene: 'sms_login',
          request_tag_from: 'h5',
        });
        if (attempt !== loginGeneration || smsSession !== activeSession) {
          return { success: true, status: 'cancelled' };
        }
        const rawCode = root?.data?.error_code ?? root?.error_code ?? root?.code;
        if (String(rawCode) === '1045') return { success: true, status: 'pending' };
        const data = checkedPassportResponse(root, 'verify');
        const ticket = typeof data.ticket === 'string' && data.ticket.trim()
          ? data.ticket.trim()
          : (typeof data.verify_ticket === 'string' ? data.verify_ticket.trim() : '');
        if (!ticket) return { success: true, status: 'pending' };
        return await completeSmsLogin(activeSession, activeSession.mobileFormatted, activeSession.code, true, attempt);
      } finally {
        activeSession.verifying = false;
      }
    },

    cancelSmsLogin() {
      loginGeneration++;
      smsSession = null;
      return { success: true };
    },

    async logout() {
      try {
        sessionStore.clear();
      } catch {
        return { ...publicAccount(), success: false, error: '退出账号失败，无法清除本机登录凭据；请关闭占用后重试。' };
      }
      loginGeneration++;
      generation++;
      resetLibrarySession();
      credentials = null;
      profile = null;
      expired = false;
      history = [];
      historyLoaded = false;
      login = null;
      smsSession = null;
      restorePromise = Promise.resolve(publicAccount());
      return publicAccount();
    },

    refreshHistory() {
      const current = credentials;
      if (!current || !profile) return Promise.resolve({ success: true, signedIn: false, account: null, results: [] });
      const token = generation;
      if (historyRefresh?.token === token) return historyRefresh.promise;
      if (now() - verifiedAt >= 120000) void verifySession(current, token);
      const pending = { token, promise: null };
      historyRefresh = pending;
      pending.promise = (async () => {
        const combined = [];
        const seenPages = new Set();
        let offset = 0;
        for (let page = 0; page < 200; page++) {
          const raw = responseData(await accountJson(current, '/reading/bookapi/read_history/list/v1/', {
            book_type: '2', limit: '0', offset: String(offset), last_min_read_timestamp_ms: '0',
            full_field: 'true', is_first_load: String(page === 0), query_soft_deleted: 'false',
          }));
          if (token !== generation || current !== credentials) return { success: true, signedIn: false, account: null, results: [] };
          if (!Array.isArray(raw.data_list)) throw new Error('APP 观看记录格式已变化');
          const pageKey = JSON.stringify(raw.data_list.map(row => row?.book_id_str || row?.book_id || row?.series_id));
          if (seenPages.has(pageKey)) break;
          seenPages.add(pageKey);
          combined.push(...raw.data_list);
          if (![true, 1, '1', 'true'].includes(raw.has_more)) {
            if (!combined.length && localHistory()?.accountId === profile.id && localHistory().rows.length) {
              const confirmed = await verifySession(current, token);
              if (token !== generation) return publicAccount({ results: [] });
              if (!confirmed) throw new Error('暂时无法确认云端观看记录，请稍后重试。');
            }
            history = parseHistory({ data: { data_list: combined } }).map(row => ({
              ...row, series_title: row.series_title || `剧集 ${row.series_id}`,
            }));
            historyLoaded = true;
            cacheLocalHistory(profile.id, history);
            await enrichProfileFromApp(current, token);
            if (token !== generation || current !== credentials) return { success: true, signedIn: false, account: null, results: [] };
            return publicAccount({ results: history.map(row => ({ ...row })) });
          }
          const next = Number(raw.next_offset ?? offset + 500);
          if (!raw.data_list.length || !Number.isSafeInteger(next) || next <= offset) break;
          offset = next;
        }
        throw new Error('云端观看记录未读取完整，请稍后刷新。');
      })().catch(error => {
        if (token === generation && current === credentials && isExpiredSession(error)) {
          expireAccount();
          return publicAccount({ results: [] });
        }
        throw error;
      }).finally(() => { if (historyRefresh === pending) historyRefresh = null; });
      return pending.promise;
    },

    async history({ refresh = false } = {}) {
      const current = credentials;
      if (!current || !profile) return { success: true, signedIn: false, account: null, results: [] };
      if (!historyLoaded || refresh) return this.refreshHistory();
      return publicAccount({ results: history.map(row => ({ ...row })) });
    },

    activeAccountId() {
      return profile?.id || '';
    },

    cachedHistory() {
      const saved = localHistory();
      return profile ? (historyLoaded ? history : saved?.accountId === profile.id ? saved.rows : []) : [];
    },

    localHistory,

    async uploadProgress(accountId, position, expectedCloud, { allowNew = false, retryProgress = false, shouldSend } = {}) {
      const current = credentials;
      const token = generation;
      const checkAccount = () => {
        if (!current || current !== credentials || profile?.id !== accountId || token !== generation) {
          throw new Error(allowNew ? '红果账号已变更，请重新登录。' : '测试账号已变更，请重新开始测试。');
        }
      };
      const beforeWrite = () => {
        checkAccount();
        if (shouldSend && !shouldSend()) throw new Error('本机观看进度已更新，将在下次同步时处理。');
      };
      checkAccount();
      await this.refreshHistory();
      beforeWrite();
      const cloud = this.row(position.series_id);
      const direction = chooseAccountProgress(position, cloud, { allowNew });
      const sameBaseline = cloud && expectedCloud
        ? cloud.updatedAt === expectedCloud.updatedAt && isSameAccountProgress(cloud, expectedCloud)
        : !cloud && !expectedCloud;
      const alreadyHasHistory = retryProgress && direction === 'unchanged' && cloud?.updatedAt <= position.updatedAt;
      if ((!alreadyHasHistory && direction !== 'upload') || !sameBaseline) {
        throw new Error('云端进度已变更，请重新查看后再同步。');
      }
      const { history: historyBody, progress: progressBody } = accountProgressBodies(position);
      if (!alreadyHasHistory) verifyAccountProgressWrite(await accountJson(current, '/reading/bookapi/read_history/update/v', {}, historyBody, beforeWrite));
      beforeWrite();
      try {
        verifyAccountProgressWrite(await accountJson(current, '/reading/bookapi/read_progress/upload/v', {}, progressBody, beforeWrite));
      } catch (error) {
        beforeWrite();
        if (allowNew) throw error;
        throw new Error('云端观看记录已提交，断点回写未获确认。请先在手机上刷新核对。');
      }
      if (allowNew) return;
      for (const wait of [0, 1000, 3000, 7000, 15000]) {
        if (wait) await delay(wait);
        checkAccount();
        try { await this.refreshHistory(); }
        catch { continue; }
        checkAccount();
        const readBack = this.row(position.series_id);
        if (isSameAccountProgress(position, readBack)) return { ...readBack };
      }
      checkAccount();
      throw new Error(allowNew ? '云端进度还未更新，稍后会自动重试。' : '服务器已响应，但还未读回相同的分集和断点。请在手机上刷新核对。');
    },

    uploadProgressForTest(accountId, position, expectedCloud) {
      return this.uploadProgress(accountId, position, expectedCloud);
    },

    async createFolder(name) {
      await ensureRestored();
      const current = credentials;
      if (!current || !profile) return { success: false, signedIn: false, error: '请先登录红果账号' };
      const payload = buildCreateFolderPayload(name);
      const raw = await accountExtrasJson(current, '/reading/distribution/bookshelf_folder/update/v1/', {}, { payload });
      assertOkCode(raw, '新建收藏夹失败');
      return { success: true };
    },

    async renameFolder(folderId, name) {
      await ensureRestored();
      const current = credentials;
      if (!current || !profile) return { success: false, signedIn: false, error: '请先登录红果账号' };
      const payload = buildRenameFolderPayload(folderId, name);
      const raw = await accountExtrasJson(current, '/reading/distribution/bookshelf_folder/update/v1/', {}, { payload });
      assertOkCode(raw, '重命名收藏夹失败');
      return { success: true };
    },

    async deleteFolders(folderIds) {
      await ensureRestored();
      const current = credentials;
      if (!current || !profile) return { success: false, signedIn: false, error: '请先登录红果账号' };
      const payload = buildDeleteFoldersPayload(folderIds);
      const raw = await accountExtrasJson(current, '/reading/distribution/bookshelf_folder/update/v1/', {}, { payload });
      assertOkCode(raw, '删除收藏夹失败');
      return { success: true };
    },

    async publishInteraction(options = {}) {
      await ensureRestored();
      const current = credentials;
      if (!current || !profile) return { success: false, signedIn: false, error: '请先登录红果账号' };
      const built = buildPublishPayload(options);
      const raw = await accountExtrasJson(current, built.path, {}, {
        payload: built.body,
        extraHeaders: { 'comment-source': '4', 'server-channel': '18' },
        preserveLargeIntegerFields: ['comment_id', 'reply_id', 'user_id'],
      });
      const data = assertOkCode(raw, '发送失败') || {};
      const isReply = options.kind === 'replies' || options.kind === 'danmaku-replies';
      const obj = (isReply ? data.reply : data.comment) || data;
      const commentId = String(obj?.reply_id || obj?.comment_id || '');
      return { success: true, commentId, message: '已提交给红果，公开展示可能稍有延迟。' };
    },

    async likeInteraction(options = {}) {
      await ensureRestored();
      const current = credentials;
      if (!current || !profile) return { success: false, signedIn: false, error: '请先登录红果账号' };
      const payload = buildCommentLikePayload(options);
      const raw = await accountExtrasJson(current, '/novel/commentapi/comment/do_action/v1/', {}, {
        payload,
        extraHeaders: options.kind === 'danmaku' ? null : { 'comment-source': '4', 'server-channel': '18' },
      });
      assertOkCode(raw, options.liked === false ? '取消点赞失败' : '点赞失败');
      return { success: true, liked: options.liked !== false };
    },

    async deleteInteraction(options = {}) {
      await ensureRestored();
      const current = credentials;
      if (!current || !profile) return { success: false, signedIn: false, error: '请先登录红果账号' };
      const payload = buildDeleteCommentPayload(options);
      const raw = await accountExtrasJson(current, '/novel/commentapi/comment/del/v1/', {}, { payload });
      assertOkCode(raw, '删除失败');
      return { success: true };
    },

    async getMessageUnread() {
      await ensureRestored();
      const current = credentials;
      if (!current || !profile) return { success: true, signedIn: false, counts: { total: 0, mention: 0, comment: 0, like: 0, fan: 0, system: 0 } };
      const raw = await accountExtrasJson(current, '/reading/msgapi/getnewmsggroupcount/v', {
        skip_cache: 'false',
        im_merchant_msg_count: '0',
        im_conversation_msg_count: '0',
        is_pull_notifications: 'false',
        im_show_count: 'true',
        msg_group_list_type: '2',
      }, { host: 'api5-normal-lq.fqnovel.com' });
      return publicAccount({ counts: parseMessageUnread(raw) });
    },

    async getMessages({ groupType = 10, cursor = '' } = {}) {
      await ensureRestored();
      const current = credentials;
      if (!current || !profile) return { success: true, signedIn: false, items: [], hasMore: false, nextCursor: '' };
      const safeGroup = [10, 2, 3, 1].includes(Number(groupType)) ? Number(groupType) : 10;
      const raw = await accountExtrasJson(current, '/reading/msgapi/get_ugc_message/v', {
        msg_group_type: String(safeGroup),
        count: '20',
        cursor: String(cursor || '0'),
        before_session_read_max_msg_id: '0',
      }, { host: 'api5-normal-lq.fqnovel.com', preserveLargeIntegerFields: ['msg_id', 'next_max_msg_id', 'user_id', 'from_user_id', 'book_id', 'series_id'] });
      return publicAccount(parseMessagesPage(raw, cleanCover));
    },

    async getUserProfile(userId) {
      await ensureRestored();
      const uid = validNumericId(userId, 5, 30);
      if (!uid) throw new Error('创作者编号无效');
      const current = credentials;
      if (!current || !profile) return { success: false, signedIn: false, error: '请先登录红果账号后查看创作者主页' };
      const raw = await accountExtrasJson(current, '/reading/user/profile/get/v', {
        target_user_id: uid,
        user_id: uid,
      }, { host: 'api5-normal-lq.fqnovel.com', preserveLargeIntegerFields: ['user_id'] });
      return publicAccount({ creator: parseCreatorProfile(raw, cleanCover) });
    },

    async getUserWorks(userId, cursor = '') {
      await ensureRestored();
      const uid = validNumericId(userId, 5, 30);
      if (!uid) throw new Error('创作者编号无效');
      const current = credentials;
      if (!current || !profile) return { success: false, signedIn: false, error: '请先登录红果账号后查看创作者作品' };
      const raw = await accountExtrasJson(current, '/novel/commentapi/user/profile/v1/', {
        target_user_id: uid,
        tab_type: '1',
        sub_tab_type: '0',
        profile_user_type: '1',
        count: '20',
        cursor: String(cursor || '0'),
        sort: '0',
        is_video_tab_comment: '1',
      }, { host: 'api5-normal-lq.fqnovel.com' });
      return publicAccount(parseCreatorWorks(raw, cleanCover));
    },

    async setFollowUser({ userId, following = true } = {}) {
      await ensureRestored();
      const current = credentials;
      if (!current || !profile) return { success: false, signedIn: false, error: '请先登录红果账号' };
      const uid = validNumericId(userId, 5, 30);
      if (!uid) throw new Error('创作者编号无效');
      if (String(profile.id) === uid) throw new Error('不能关注自己');
      const payload = buildFollowUserPayload({ userId: uid, following: following !== false });
      const raw = await accountExtrasJson(current, '/novel/commentapi/comment/do_action/v1/', {}, {
        payload,
        host: 'api5-normal-lq.fqnovel.com',
      });
      assertOkCode(raw, following !== false ? '关注失败' : '取消关注失败');
      return { success: true, following: following !== false };
    },

    async readSignedJson(apiPath, params = {}, options = {}) {
      const allowed = new Set([
        '/reading/bookapi/bookmall/cell/change/v',
        '/reading/bookapi/search/suggest/v',
        '/reading/bookapi/multi-detail/v1/',
      ]);
      if (!allowed.has(apiPath)) return null;
      await ensureRestored();
      const current = credentials;
      if (!current || !profile) return null;
      return accountExtrasJson(current, apiPath, params, {
        host: options?.host || 'api5-normal-lq.fqnovel.com',
        ...(Number.isFinite(options?.deadline) ? { deadline: options.deadline } : {}),
        ...(options?.signal ? { signal: options.signal } : {}),
        ...(Array.isArray(options?.preserveLargeIntegerFields) ? { preserveLargeIntegerFields: options.preserveLargeIntegerFields } : {}),
      });
    },

    row(seriesId) {
      return profile ? history.find(row => row.series_id === String(seriesId)) || null : null;
    },
  };
}

module.exports = {
  createAccountService, secureSessionStore, parseQr, parsePassportProfile, parseHistory, safeMessage,
  isDeletedHistoryRow, isPlaceholderNickname,
};
