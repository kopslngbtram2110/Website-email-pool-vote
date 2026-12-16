/**
 * Email Pool – web app phát email từ Google Sheet cho người đã đăng nhập.
 *
 * Luồng:
 *  1. Người dùng nhập email của mình -> hệ thống gửi mã 6 số qua email.
 *  2. Nhập đúng mã -> có phiên đăng nhập (token lưu trong CacheService).
 *  3. Bấm "Lấy email" -> hệ thống gán 1 email còn trống trong sheet Pool
 *     cho người đó (mỗi người tối đa CONFIG.MAX_PER_USER email).
 *
 * Sheet "Pool": Email | Status | AssignedTo | AssignedAt
 *   Status: available (hoặc để trống) | assigned | disabled
 */

const CONFIG = {
  APP_NAME: 'Email Pool',
  SHEET_POOL: 'Pool',
  MAX_PER_USER: 1,          // mỗi người được lấy tối đa bao nhiêu email
  CODE_TTL_SEC: 600,        // mã đăng nhập sống 10 phút
  CODE_COOLDOWN_SEC: 60,    // phải chờ 60s mới gửi lại mã
  CODE_MAX_TRIES: 5,        // nhập sai quá 5 lần thì mã bị huỷ
  SESSION_TTL_SEC: 21600,   // phiên đăng nhập 6 tiếng (tối đa của CacheService)
  ALLOWED_DOMAINS: []       // ví dụ ['fpt.edu.vn']; để trống = mọi email
};

const COL = { EMAIL: 0, STATUS: 1, ASSIGNED_TO: 2, ASSIGNED_AT: 3 };
const HEADERS = ['Email', 'Status', 'AssignedTo', 'AssignedAt'];

/* ============================ Web app ============================ */

function doGet() {
  return HtmlService.createTemplateFromFile('Index')
    .evaluate()
    .setTitle(CONFIG.APP_NAME)
    .addMetaTag('viewport', 'width=device-width, initial-scale=1');
}

/** Chạy 1 lần trong editor để tạo sheet + cấp quyền. */
function setup() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let sh = ss.getSheetByName(CONFIG.SHEET_POOL);
  if (!sh) sh = ss.insertSheet(CONFIG.SHEET_POOL);
  sh.getRange(1, 1, 1, HEADERS.length).setValues([HEADERS]).setFontWeight('bold');
  sh.setFrozenRows(1);
  sh.getRange('B2:B').setDataValidation(
    SpreadsheetApp.newDataValidation()
      .requireValueInList(['available', 'assigned', 'disabled'], true)
      .setAllowInvalid(true)
      .build()
  );
  Logger.log('Quota email còn lại hôm nay: ' + MailApp.getRemainingDailyQuota());
}

/* ============================ Auth ============================ */

function requestCode(rawEmail) {
  const email = normalizeEmail_(rawEmail);
  const cache = CacheService.getScriptCache();

  if (cache.get('cd_' + email)) {
    throw new Error('Bạn vừa yêu cầu mã, vui lòng chờ 1 phút rồi thử lại.');
  }

  const code = String(Math.floor(100000 + Math.random() * 900000));
  cache.put('otp_' + email, JSON.stringify({ code: code, tries: 0 }), CONFIG.CODE_TTL_SEC);
  cache.put('cd_' + email, '1', CONFIG.CODE_COOLDOWN_SEC);

  MailApp.sendEmail({
    to: email,
    subject: '[' + CONFIG.APP_NAME + '] Mã đăng nhập: ' + code,
    body: 'Mã đăng nhập của bạn là: ' + code +
      '\nMã có hiệu lực trong ' + (CONFIG.CODE_TTL_SEC / 60) + ' phút.' +
      '\nNếu bạn không yêu cầu, hãy bỏ qua email này.'
  });
  return { ok: true };
}

function verifyCode(rawEmail, rawCode) {
  const email = normalizeEmail_(rawEmail);
  const code = String(rawCode || '').trim();
  const cache = CacheService.getScriptCache();
  const stored = cache.get('otp_' + email);
  if (!stored) throw new Error('Mã đã hết hạn hoặc chưa được gửi. Hãy yêu cầu mã mới.');

  const otp = JSON.parse(stored);
  if (otp.code !== code) {
    otp.tries++;
    if (otp.tries >= CONFIG.CODE_MAX_TRIES) {
      cache.remove('otp_' + email);
      throw new Error('Nhập sai quá nhiều lần. Hãy yêu cầu mã mới.');
    }
    cache.put('otp_' + email, JSON.stringify(otp), CONFIG.CODE_TTL_SEC);
    throw new Error('Mã không đúng (còn ' + (CONFIG.CODE_MAX_TRIES - otp.tries) + ' lần thử).');
  }

  cache.remove('otp_' + email);
  const token = Utilities.getUuid();
  cache.put('sess_' + token, email, CONFIG.SESSION_TTL_SEC);
  return { token: token, email: email };
}

function logout(token) {
  if (token) CacheService.getScriptCache().remove('sess_' + token);
  return { ok: true };
}

/* ============================ Pool ============================ */

/** Trạng thái của người dùng: email đã nhận + số email còn trống. */
function getStatus(token) {
  const user = requireUser_(token);
  const rows = readPool_().rows;
  const mine = [];
  let available = 0;
  rows.forEach(function (r) {
    if (sameEmail_(r[COL.ASSIGNED_TO], user)) mine.push(String(r[COL.EMAIL]));
    if (isAvailable_(r)) available++;
  });
  return {
    user: user,
    mine: mine,
    available: available,
    max: CONFIG.MAX_PER_USER,
    canClaim: mine.length < CONFIG.MAX_PER_USER && available > 0
  };
}

/** Gán 1 email còn trống cho người dùng (có khoá để tránh 2 người lấy trùng). */
function claimEmail(token) {
  const user = requireUser_(token);
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) throw new Error('Hệ thống đang bận, thử lại sau vài giây.');
  try {
    const pool = readPool_();
    const mine = pool.rows.filter(function (r) { return sameEmail_(r[COL.ASSIGNED_TO], user); });
    if (mine.length >= CONFIG.MAX_PER_USER) {
      throw new Error('Bạn đã nhận đủ ' + CONFIG.MAX_PER_USER + ' email.');
    }
    const idx = pool.rows.findIndex(isAvailable_);
    if (idx === -1) throw new Error('Kho đã hết email.');

    const rowNumber = idx + 2; // +1 header, +1 index từ 1
    pool.sheet.getRange(rowNumber, COL.STATUS + 1, 1, 3)
      .setValues([['assigned', user, new Date()]]);
    SpreadsheetApp.flush();
    return getStatus(token);
  } finally {
    lock.releaseLock();
  }
}

/* ============================ Helpers ============================ */

function readPool_() {
  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(CONFIG.SHEET_POOL);
  if (!sheet) throw new Error('Chưa có sheet "' + CONFIG.SHEET_POOL + '". Hãy chạy hàm setup().');
  const last = sheet.getLastRow();
  const rows = last < 2 ? [] : sheet.getRange(2, 1, last - 1, HEADERS.length).getValues();
  return { sheet: sheet, rows: rows };
}

function isAvailable_(r) {
  const status = String(r[COL.STATUS] || '').trim().toLowerCase();
  return String(r[COL.EMAIL]).trim() !== '' &&
    !String(r[COL.ASSIGNED_TO]).trim() &&
    (status === '' || status === 'available');
}

function requireUser_(token) {
  const email = token && CacheService.getScriptCache().get('sess_' + token);
  if (!email) throw new Error('SESSION_EXPIRED');
  return email;
}

function normalizeEmail_(raw) {
  const email = String(raw || '').trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error('Email không hợp lệ.');
  if (CONFIG.ALLOWED_DOMAINS.length) {
    const domain = email.split('@')[1];
    if (CONFIG.ALLOWED_DOMAINS.indexOf(domain) === -1) {
      throw new Error('Chỉ chấp nhận email thuộc: ' + CONFIG.ALLOWED_DOMAINS.join(', '));
    }
  }
  return email;
}

function sameEmail_(a, b) {
  return String(a || '').trim().toLowerCase() === String(b || '').trim().toLowerCase();
}
