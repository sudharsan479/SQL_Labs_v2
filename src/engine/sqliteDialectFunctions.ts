import type { Database } from 'sql.js';

function parseDateValue(input: unknown): Date | null {
  if (input === null || input === undefined) return null;
  if (input instanceof Date) return Number.isNaN(input.getTime()) ? null : input;
  const s = String(input).trim();
  if (!s) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) {
    const [y, m, d] = s.split('-').map(Number);
    return new Date(Date.UTC(y, m - 1, d, 0, 0, 0));
  }
  const normalized = s.includes('T') ? s : s.replace(' ', 'T');
  const dt = new Date(normalized.endsWith('Z') || /[+-]\d{2}:?\d{2}$/.test(normalized) ? normalized : `${normalized}Z`);
  if (!Number.isNaN(dt.getTime())) return dt;
  const fallback = new Date(s);
  return Number.isNaN(fallback.getTime()) ? null : fallback;
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function formatDateIso(dt: Date): string {
  return `${dt.getUTCFullYear()}-${pad2(dt.getUTCMonth() + 1)}-${pad2(dt.getUTCDate())}`;
}

function formatDateTimeIso(dt: Date): string {
  return `${formatDateIso(dt)} ${pad2(dt.getUTCHours())}:${pad2(dt.getUTCMinutes())}:${pad2(dt.getUTCSeconds())}`;
}

const MONTH_NAMES = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];
const MONTH_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const DAY_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

function mysqlDateFormat(dt: Date, fmt: string): string {
  const Y = dt.getUTCFullYear();
  const M = dt.getUTCMonth();
  const D = dt.getUTCDate();
  const H = dt.getUTCHours();
  const i = dt.getUTCMinutes();
  const s = dt.getUTCSeconds();
  const dow = dt.getUTCDay();
  const h12 = H % 12 === 0 ? 12 : H % 12;
  const ampm = H >= 12 ? 'PM' : 'AM';

  return fmt.replace(/%[a-zA-Z%]/g, (token) => {
    switch (token) {
      case '%%': return '%';
      case '%Y': return String(Y).padStart(4, '0');
      case '%y': return String(Y).slice(-2).padStart(2, '0');
      case '%m': return pad2(M + 1);
      case '%c': return String(M + 1);
      case '%M': return MONTH_NAMES[M];
      case '%b': return MONTH_SHORT[M];
      case '%d': return pad2(D);
      case '%e': return String(D);
      case '%H': return pad2(H);
      case '%k': return String(H);
      case '%h':
      case '%I': return pad2(h12);
      case '%l': return String(h12);
      case '%i': return pad2(i);
      case '%s':
      case '%S': return pad2(s);
      case '%p': return ampm;
      case '%W': return DAY_NAMES[dow];
      case '%a': return DAY_SHORT[dow];
      case '%T': return `${pad2(H)}:${pad2(i)}:${pad2(s)}`;
      case '%r': return `${pad2(h12)}:${pad2(i)}:${pad2(s)} ${ampm}`;
      case '%w': return String(dow);
      default: return token;
    }
  });
}

function addIntervalToDate(dt: Date, amount: number, unitRaw: string): Date {
  const unit = unitRaw.trim().toUpperCase().replace(/S$/, '');
  const next = new Date(dt.getTime());
  switch (unit) {
    case 'SECOND':
      next.setUTCSeconds(next.getUTCSeconds() + amount);
      break;
    case 'MINUTE':
      next.setUTCMinutes(next.getUTCMinutes() + amount);
      break;
    case 'HOUR':
      next.setUTCHours(next.getUTCHours() + amount);
      break;
    case 'DAY':
      next.setUTCDate(next.getUTCDate() + amount);
      break;
    case 'WEEK':
      next.setUTCDate(next.getUTCDate() + amount * 7);
      break;
    case 'MONTH':
      next.setUTCMonth(next.getUTCMonth() + amount);
      break;
    case 'QUARTER':
      next.setUTCMonth(next.getUTCMonth() + amount * 3);
      break;
    case 'YEAR':
      next.setUTCFullYear(next.getUTCFullYear() + amount);
      break;
    default:
      next.setUTCDate(next.getUTCDate() + amount);
  }
  return next;
}

function computeDateDiffUnit(unitRaw: string, start: Date, end: Date): number {
  const unit = unitRaw.trim().toUpperCase().replace(/S$/, '');
  const diffMs = end.getTime() - start.getTime();
  switch (unit) {
    case 'SECOND': return Math.trunc(diffMs / 1000);
    case 'MINUTE': return Math.trunc(diffMs / 60_000);
    case 'HOUR': return Math.trunc(diffMs / 3_600_000);
    case 'DAY': return Math.trunc(diffMs / 86_400_000);
    case 'WEEK': return Math.trunc(diffMs / (86_400_000 * 7));
    case 'MONTH':
      return (
        (end.getUTCFullYear() - start.getUTCFullYear()) * 12 +
        (end.getUTCMonth() - start.getUTCMonth())
      );
    case 'QUARTER':
      return Math.trunc(
        ((end.getUTCFullYear() - start.getUTCFullYear()) * 12 +
          (end.getUTCMonth() - start.getUTCMonth())) /
          3,
      );
    case 'YEAR':
      return end.getUTCFullYear() - start.getUTCFullYear();
    default:
      return Math.trunc(diffMs / 86_400_000);
  }
}

// Pure-JS RFC 1321 MD5 for synchronous SQLite scalar function use in browser & Node
function md5Hex(str: string): string {
  const bytes = new TextEncoder().encode(str);
  const origLen = bytes.length;
  const paddedLen = (((origLen + 8) >> 6) + 1) << 6;
  const buf = new Uint8Array(paddedLen);
  buf.set(bytes);
  buf[origLen] = 0x80;
  const bitLen = origLen * 8;
  const view = new DataView(buf.buffer);
  view.setUint32(paddedLen - 8, bitLen >>> 0, true);
  view.setUint32(paddedLen - 4, Math.floor(bitLen / 0x100000000), true);

  let a0 = 0x67452301;
  let b0 = 0xefcdab89;
  let c0 = 0x98badcfe;
  let d0 = 0x10325476;

  const s = [
    7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22,
    5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20,
    4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23,
    6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21,
  ];
  const K = Array.from({ length: 64 }, (_, i) => Math.floor(Math.abs(Math.sin(i + 1)) * 0x100000000) >>> 0);

  for (let offset = 0; offset < paddedLen; offset += 64) {
    const M = Array.from({ length: 16 }, (_, j) => view.getUint32(offset + j * 4, true));
    let A = a0;
    let B = b0;
    let C = c0;
    let D = d0;
    for (let i = 0; i < 64; i++) {
      let F = 0;
      let g = 0;
      if (i < 16) {
        F = (B & C) | (~B & D);
        g = i;
      } else if (i < 32) {
        F = (D & B) | (~D & C);
        g = (5 * i + 1) % 16;
      } else if (i < 48) {
        F = B ^ C ^ D;
        g = (3 * i + 5) % 16;
      } else {
        F = C ^ (B | ~D);
        g = (7 * i) % 16;
      }
      F = (F + A + K[i] + M[g]) >>> 0;
      A = D;
      D = C;
      C = B;
      B = (B + ((F << s[i]) | (F >>> (32 - s[i])))) >>> 0;
    }
    a0 = (a0 + A) >>> 0;
    b0 = (b0 + B) >>> 0;
    c0 = (c0 + C) >>> 0;
    d0 = (d0 + D) >>> 0;
  }

  return [a0, b0, c0, d0]
    .map((word) =>
      [0, 8, 16, 24]
        .map((shift) => ((word >>> shift) & 0xff).toString(16).padStart(2, '0'))
        .join(''),
    )
    .join('');
}

function sha256Hex(str: string): string {
  const bytes = new TextEncoder().encode(str);
  const bitLen = bytes.length * 8;
  const paddedLen = Math.ceil((bytes.length + 9) / 64) * 64;
  const buf = new Uint8Array(paddedLen);
  buf.set(bytes);
  buf[bytes.length] = 0x80;
  const view = new DataView(buf.buffer);
  view.setUint32(paddedLen - 4, bitLen >>> 0, false);
  view.setUint32(paddedLen - 8, Math.floor(bitLen / 0x100000000), false);

  const K = [
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
  ];
  let H = [
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
    0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
  ];
  const rrot = (v: number, n: number) => (v >>> n) | (v << (32 - n));

  for (let offset = 0; offset < paddedLen; offset += 64) {
    const W = new Uint32Array(64);
    for (let i = 0; i < 16; i++) W[i] = view.getUint32(offset + i * 4, false);
    for (let i = 16; i < 64; i++) {
      const s0 = rrot(W[i - 15], 7) ^ rrot(W[i - 15], 18) ^ (W[i - 15] >>> 3);
      const s1 = rrot(W[i - 2], 17) ^ rrot(W[i - 2], 19) ^ (W[i - 2] >>> 10);
      W[i] = (W[i - 16] + s0 + W[i - 7] + s1) >>> 0;
    }
    let [a, b, c, d, e, f, g, h] = H;
    for (let i = 0; i < 64; i++) {
      const S1 = rrot(e, 6) ^ rrot(e, 11) ^ rrot(e, 25);
      const ch = (e & f) ^ (~e & g);
      const t1 = (h + S1 + ch + K[i] + W[i]) >>> 0;
      const S0 = rrot(a, 2) ^ rrot(a, 13) ^ rrot(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const t2 = (S0 + maj) >>> 0;
      h = g; g = f; f = e; e = (d + t1) >>> 0;
      d = c; c = b; b = a; a = (t1 + t2) >>> 0;
    }
    H = [
      (H[0] + a) >>> 0, (H[1] + b) >>> 0, (H[2] + c) >>> 0, (H[3] + d) >>> 0,
      (H[4] + e) >>> 0, (H[5] + f) >>> 0, (H[6] + g) >>> 0, (H[7] + h) >>> 0,
    ];
  }
  return H.map((x) => x.toString(16).padStart(8, '0')).join('');
}

/**
 * Registers 60+ MySQL, PostgreSQL, T-SQL, Oracle, DuckDB, and MS Access
 * scalar functions directly inside a sql.js SQLite Database instance.
 */
export function registerDialectFunctions(db: Database, getDbName: () => string): void {
  const reg = (name: string, fn: (...args: any[]) => any) => {
    db.create_function(name.toLowerCase(), fn);
  };

  const makeWrapperWithArity = (
    arity: number,
    fn: (...args: any[]) => any,
  ): ((...args: any[]) => any) => {
    switch (arity) {
      case 0: return () => fn();
      case 1: return (a: any) => fn(a);
      case 2: return (a: any, b: any) => fn(a, b);
      case 3: return (a: any, b: any, c: any) => fn(a, b, c);
      case 4: return (a: any, b: any, c: any, d: any) => fn(a, b, c, d);
      case 5: return (a: any, b: any, c: any, d: any, e: any) => fn(a, b, c, d, e);
      case 6: return (a: any, b: any, c: any, d: any, e: any, f: any) => fn(a, b, c, d, e, f);
      case 7: return (a: any, b: any, c: any, d: any, e: any, f: any, g: any) => fn(a, b, c, d, e, f, g);
      case 8: return (a: any, b: any, c: any, d: any, e: any, f: any, g: any, h: any) => fn(a, b, c, d, e, f, g, h);
      case 9: return (a: any, b: any, c: any, d: any, e: any, f: any, g: any, h: any, i: any) => fn(a, b, c, d, e, f, g, h, i);
      case 10: return (a: any, b: any, c: any, d: any, e: any, f: any, g: any, h: any, i: any, j: any) => fn(a, b, c, d, e, f, g, h, i, j);
      default: return fn;
    }
  };

  const regRange = (name: string, fn: (...args: any[]) => any, minArgs: number, maxArgs: number) => {
    const lower = name.toLowerCase();
    for (let n = minArgs; n <= maxArgs; n++) {
      db.create_function(lower, makeWrapperWithArity(n, fn));
    }
  };

  // --- String Functions ---
  regRange(
    'concat',
    (...args) => {
      if (args.some((a) => a === null || a === undefined)) return null;
      return args.map((a) => String(a)).join('');
    },
    1,
    10,
  );

  regRange(
    'concat_ws',
    (sep, ...args) => {
      if (sep === null || sep === undefined) return null;
      const s = String(sep);
      return args
        .filter((a) => a !== null && a !== undefined)
        .map((a) => String(a))
        .join(s);
    },
    2,
    10,
  );

  reg('left', (val, n) => {
    if (val === null || val === undefined || n === null || n === undefined) return null;
    const count = Math.max(0, Number(n));
    return String(val).slice(0, count);
  });

  reg('right', (val, n) => {
    if (val === null || val === undefined || n === null || n === undefined) return null;
    const count = Math.max(0, Number(n));
    if (count === 0) return '';
    return String(val).slice(-count);
  });

  regRange(
    'mid',
    (val, start, len) => {
      if (val === null || val === undefined || start === null || start === undefined) return null;
      const s = String(val);
      const pos = Number(start);
      const idx = pos > 0 ? pos - 1 : Math.max(0, s.length + pos);
      if (len === undefined || len === null) return s.slice(idx);
      return s.slice(idx, idx + Math.max(0, Number(len)));
    },
    2,
    3,
  );

  regRange(
    'lpad',
    (val, len, pad) => {
      if (val === null || val === undefined || len === null || len === undefined) return null;
      const targetLen = Math.max(0, Number(len));
      const s = String(val);
      if (s.length >= targetLen) return s.slice(0, targetLen);
      const padStr = pad === undefined || pad === null ? ' ' : String(pad);
      if (!padStr) return s;
      const needed = targetLen - s.length;
      return padStr.repeat(Math.ceil(needed / padStr.length)).slice(0, needed) + s;
    },
    2,
    3,
  );

  regRange(
    'rpad',
    (val, len, pad) => {
      if (val === null || val === undefined || len === null || len === undefined) return null;
      const targetLen = Math.max(0, Number(len));
      const s = String(val);
      if (s.length >= targetLen) return s.slice(0, targetLen);
      const padStr = pad === undefined || pad === null ? ' ' : String(pad);
      if (!padStr) return s;
      const needed = targetLen - s.length;
      return s + padStr.repeat(Math.ceil(needed / padStr.length)).slice(0, needed);
    },
    2,
    3,
  );

  reg('reverse', (val) => {
    if (val === null || val === undefined) return null;
    return Array.from(String(val)).reverse().join('');
  });

  reg('repeat', (val, count) => {
    if (val === null || val === undefined || count === null || count === undefined) return null;
    return String(val).repeat(Math.max(0, Math.trunc(Number(count))));
  });
  reg('replicate', (val, count) => {
    if (val === null || val === undefined || count === null || count === undefined) return null;
    return String(val).repeat(Math.max(0, Math.trunc(Number(count))));
  });

  regRange(
    'locate',
    (substr, str, pos) => {
      if (substr === null || str === null || substr === undefined || str === undefined) return null;
      const startIdx = pos !== undefined && pos !== null ? Math.max(0, Number(pos) - 1) : 0;
      const idx = String(str).toLowerCase().indexOf(String(substr).toLowerCase(), startIdx);
      return idx === -1 ? 0 : idx + 1;
    },
    2,
    3,
  );
  reg('position', (substr, str) => {
    if (substr === null || str === null || substr === undefined || str === undefined) return null;
    const idx = String(str).toLowerCase().indexOf(String(substr).toLowerCase());
    return idx === -1 ? 0 : idx + 1;
  });
  regRange(
    'charindex',
    (substr, str, pos) => {
      if (substr === null || str === null || substr === undefined || str === undefined) return null;
      const startIdx = pos !== undefined && pos !== null ? Math.max(0, Number(pos) - 1) : 0;
      const idx = String(str).toLowerCase().indexOf(String(substr).toLowerCase(), startIdx);
      return idx === -1 ? 0 : idx + 1;
    },
    2,
    3,
  );

  reg('substring_index', (str, delim, countRaw) => {
    if (str === null || delim === null || countRaw === null) return null;
    const s = String(str);
    const d = String(delim);
    const count = Number(countRaw);
    if (!d || count === 0) return '';
    const parts = s.split(d);
    if (count > 0) return parts.slice(0, count).join(d);
    return parts.slice(count).join(d);
  });

  reg('char_length', (val) => (val === null || val === undefined ? null : Array.from(String(val)).length));
  reg('character_length', (val) => (val === null || val === undefined ? null : Array.from(String(val)).length));
  reg('bit_length', (val) => (val === null || val === undefined ? null : new TextEncoder().encode(String(val)).length * 8));
  reg('ascii', (val) => {
    if (val === null || val === undefined) return null;
    const s = String(val);
    return s.length === 0 ? 0 : s.charCodeAt(0);
  });
  reg('space', (n) => (n === null || n === undefined ? null : ' '.repeat(Math.max(0, Number(n)))));
  reg('ucase', (val) => (val === null || val === undefined ? null : String(val).toUpperCase()));
  reg('lcase', (val) => (val === null || val === undefined ? null : String(val).toLowerCase()));

  regRange(
    'elt',
    (idxRaw, ...items) => {
      if (idxRaw === null || idxRaw === undefined) return null;
      const idx = Math.trunc(Number(idxRaw));
      if (idx < 1 || idx > items.length) return null;
      return items[idx - 1];
    },
    2,
    10,
  );

  regRange(
    'field',
    (needle, ...haystack) => {
      if (needle === null || needle === undefined) return 0;
      const n = String(needle).toLowerCase();
      for (let i = 0; i < haystack.length; i++) {
        if (haystack[i] !== null && haystack[i] !== undefined && String(haystack[i]).toLowerCase() === n) {
          return i + 1;
        }
      }
      return 0;
    },
    2,
    10,
  );

  reg('find_in_set', (needle, listStr) => {
    if (needle === null || listStr === null || needle === undefined || listStr === undefined) return null;
    const items = String(listStr).split(',');
    const target = String(needle);
    const idx = items.indexOf(target);
    return idx === -1 ? 0 : idx + 1;
  });

  reg('split_part', (str, delim, partNum) => {
    if (str === null || delim === null || partNum === null) return null;
    const parts = String(str).split(String(delim));
    const idx = Math.trunc(Number(partNum)) - 1;
    return idx >= 0 && idx < parts.length ? parts[idx] : '';
  });

  reg('initcap', (str) => {
    if (str === null || str === undefined) return null;
    return String(str).replace(/\b\w+/g, (w) => w[0].toUpperCase() + w.slice(1).toLowerCase());
  });

  reg('translate', (str, fromChars, toChars) => {
    if (str === null || fromChars === null || toChars === null) return null;
    const s = String(str);
    const from = String(fromChars);
    const to = String(toChars);
    let out = '';
    for (const ch of s) {
      const idx = from.indexOf(ch);
      if (idx === -1) out += ch;
      else if (idx < to.length) out += to[idx];
    }
    return out;
  });

  reg('stuff', (str, startRaw, lenRaw, replaceWith) => {
    if (str === null || startRaw === null || lenRaw === null || replaceWith === null) return null;
    const s = String(str);
    const start = Math.max(0, Number(startRaw) - 1);
    const len = Math.max(0, Number(lenRaw));
    return s.slice(0, start) + String(replaceWith) + s.slice(start + len);
  });

  // SQLite REGEXP operator passes (pattern, target)
  reg('regexp', (pattern, target) => {
    if (pattern === null || target === null || pattern === undefined || target === undefined) return 0;
    try {
      return new RegExp(String(pattern), 'i').test(String(target)) ? 1 : 0;
    } catch {
      return 0;
    }
  });

  // --- Date & Time Functions ---
  reg('now', () => formatDateTimeIso(new Date()));
  reg('curdate', () => formatDateIso(new Date()));
  reg('curtime', () => {
    const dt = new Date();
    return `${pad2(dt.getUTCHours())}:${pad2(dt.getUTCMinutes())}:${pad2(dt.getUTCSeconds())}`;
  });
  reg('utc_timestamp', () => formatDateTimeIso(new Date()));
  reg('sysdate', () => formatDateTimeIso(new Date()));

  reg('year', (v) => {
    const dt = parseDateValue(v);
    return dt ? dt.getUTCFullYear() : null;
  });
  reg('month', (v) => {
    const dt = parseDateValue(v);
    return dt ? dt.getUTCMonth() + 1 : null;
  });
  reg('day', (v) => {
    const dt = parseDateValue(v);
    return dt ? dt.getUTCDate() : null;
  });
  reg('dayofmonth', (v) => {
    const dt = parseDateValue(v);
    return dt ? dt.getUTCDate() : null;
  });
  reg('hour', (v) => {
    const dt = parseDateValue(v);
    return dt ? dt.getUTCHours() : null;
  });
  reg('minute', (v) => {
    const dt = parseDateValue(v);
    return dt ? dt.getUTCMinutes() : null;
  });
  reg('second', (v) => {
    const dt = parseDateValue(v);
    return dt ? dt.getUTCSeconds() : null;
  });
  reg('dayofweek', (v) => {
    const dt = parseDateValue(v);
    return dt ? dt.getUTCDay() + 1 : null; // MySQL: 1 = Sunday ... 7 = Saturday
  });
  reg('dayofyear', (v) => {
    const dt = parseDateValue(v);
    if (!dt) return null;
    const start = Date.UTC(dt.getUTCFullYear(), 0, 0);
    return Math.floor((dt.getTime() - start) / 86_400_000);
  });
  reg('quarter', (v) => {
    const dt = parseDateValue(v);
    return dt ? Math.floor(dt.getUTCMonth() / 3) + 1 : null;
  });
  reg('monthname', (v) => {
    const dt = parseDateValue(v);
    return dt ? MONTH_NAMES[dt.getUTCMonth()] : null;
  });
  reg('dayname', (v) => {
    const dt = parseDateValue(v);
    return dt ? DAY_NAMES[dt.getUTCDay()] : null;
  });
  reg('week', (v) => {
    const dt = parseDateValue(v);
    if (!dt) return null;
    const start = Date.UTC(dt.getUTCFullYear(), 0, 1);
    return Math.floor((dt.getTime() - start) / (7 * 86_400_000));
  });
  reg('weekofyear', (v) => {
    const dt = parseDateValue(v);
    if (!dt) return null;
    const start = Date.UTC(dt.getUTCFullYear(), 0, 1);
    return Math.max(1, Math.ceil((dt.getTime() - start + 86_400_000) / (7 * 86_400_000)));
  });
  reg('last_day', (v) => {
    const dt = parseDateValue(v);
    if (!dt) return null;
    const last = new Date(Date.UTC(dt.getUTCFullYear(), dt.getUTCMonth() + 1, 0));
    return formatDateIso(last);
  });
  reg('date_format', (v, fmt) => {
    const dt = parseDateValue(v);
    if (!dt || fmt === null || fmt === undefined) return null;
    return mysqlDateFormat(dt, String(fmt));
  });
  reg('datediff', (endVal, startVal) => {
    const endDt = parseDateValue(endVal);
    const startDt = parseDateValue(startVal);
    if (!endDt || !startDt) return null;
    const utcEnd = Date.UTC(endDt.getUTCFullYear(), endDt.getUTCMonth(), endDt.getUTCDate());
    const utcStart = Date.UTC(startDt.getUTCFullYear(), startDt.getUTCMonth(), startDt.getUTCDate());
    return Math.round((utcEnd - utcStart) / 86_400_000);
  });
  regRange(
    'date_add',
    (dateVal, amountVal, unitVal = 'DAY') => {
      const dt = parseDateValue(dateVal);
      if (!dt || amountVal === null || amountVal === undefined) return null;
      const res = addIntervalToDate(dt, Number(amountVal), String(unitVal));
      return typeof dateVal === 'string' && !String(dateVal).includes(':')
        ? formatDateIso(res)
        : formatDateTimeIso(res);
    },
    2,
    3,
  );
  regRange(
    'date_sub',
    (dateVal, amountVal, unitVal = 'DAY') => {
      const dt = parseDateValue(dateVal);
      if (!dt || amountVal === null || amountVal === undefined) return null;
      const res = addIntervalToDate(dt, -Number(amountVal), String(unitVal));
      return typeof dateVal === 'string' && !String(dateVal).includes(':')
        ? formatDateIso(res)
        : formatDateTimeIso(res);
    },
    2,
    3,
  );
  reg('add_months', (dateVal, monthsVal) => {
    const dt = parseDateValue(dateVal);
    if (!dt || monthsVal === null || monthsVal === undefined) return null;
    return formatDateIso(addIntervalToDate(dt, Number(monthsVal), 'MONTH'));
  });
  reg('timestampdiff', (unitVal, startVal, endVal) => {
    const startDt = parseDateValue(startVal);
    const endDt = parseDateValue(endVal);
    if (!startDt || !endDt || !unitVal) return null;
    return computeDateDiffUnit(String(unitVal), startDt, endDt);
  });
  reg('tsql_datediff', (unitVal, startVal, endVal) => {
    const startDt = parseDateValue(startVal);
    const endDt = parseDateValue(endVal);
    if (!startDt || !endDt || !unitVal) return null;
    return computeDateDiffUnit(String(unitVal), startDt, endDt);
  });
  reg('tsql_dateadd', (unitVal, amountVal, dateVal) => {
    const dt = parseDateValue(dateVal);
    if (!dt || !unitVal || amountVal === null || amountVal === undefined) return null;
    return formatDateTimeIso(addIntervalToDate(dt, Number(amountVal), String(unitVal)));
  });
  reg('date_part', (unitVal, dateVal) => {
    const dt = parseDateValue(dateVal);
    if (!dt || !unitVal) return null;
    switch (String(unitVal).trim().toUpperCase()) {
      case 'YEAR': return dt.getUTCFullYear();
      case 'QUARTER': return Math.floor(dt.getUTCMonth() / 3) + 1;
      case 'MONTH': return dt.getUTCMonth() + 1;
      case 'DAY': return dt.getUTCDate();
      case 'HOUR': return dt.getUTCHours();
      case 'MINUTE': return dt.getUTCMinutes();
      case 'SECOND': return dt.getUTCSeconds();
      case 'DOW': return dt.getUTCDay();
      case 'DOY': {
        const start = Date.UTC(dt.getUTCFullYear(), 0, 0);
        return Math.floor((dt.getTime() - start) / 86_400_000);
      }
      default: return null;
    }
  });
  reg('date_trunc', (unitVal, dateVal) => {
    const dt = parseDateValue(dateVal);
    if (!dt || !unitVal) return null;
    const u = String(unitVal).trim().toLowerCase();
    const y = dt.getUTCFullYear();
    const m = dt.getUTCMonth();
    const d = dt.getUTCDate();
    if (u === 'year') return `${y}-01-01 00:00:00`;
    if (u === 'quarter') return `${y}-${pad2(Math.floor(m / 3) * 3 + 1)}-01 00:00:00`;
    if (u === 'month') return `${y}-${pad2(m + 1)}-01 00:00:00`;
    if (u === 'day') return `${y}-${pad2(m + 1)}-${pad2(d)} 00:00:00`;
    if (u === 'hour') return `${y}-${pad2(m + 1)}-${pad2(d)} ${pad2(dt.getUTCHours())}:00:00`;
    return formatDateTimeIso(dt);
  });
  regRange(
    'unix_timestamp',
    (v) => {
      const dt = v === undefined || v === null ? new Date() : parseDateValue(v);
      return dt ? Math.floor(dt.getTime() / 1000) : null;
    },
    0,
    1,
  );
  regRange(
    'from_unixtime',
    (ts, fmt) => {
      if (ts === null || ts === undefined) return null;
      const dt = new Date(Number(ts) * 1000);
      return fmt ? mysqlDateFormat(dt, String(fmt)) : formatDateTimeIso(dt);
    },
    1,
    2,
  );
  reg('str_to_date', (v) => {
    const dt = parseDateValue(v);
    return dt ? formatDateIso(dt) : null;
  });

  // --- Control Flow, Math & Misc Functions ---
  reg('if', (cond, truthy, falsy) => (cond ? truthy : falsy));
  regRange('nz', (v, fallback = '') => (v === null || v === undefined ? fallback : v), 1, 2);
  reg('nvl2', (expr, notNullVal, nullVal) => (expr !== null && expr !== undefined ? notNullVal : nullVal));
  regRange(
    'decode',
    (expr, ...rest) => {
      for (let i = 0; i + 1 < rest.length; i += 2) {
        if (expr === rest[i] || String(expr) === String(rest[i])) {
          return rest[i + 1];
        }
      }
      return rest.length % 2 === 1 ? rest[rest.length - 1] : null;
    },
    3,
    10,
  );
  reg('val', (v) => {
    if (v === null || v === undefined) return 0;
    const num = parseFloat(String(v).trim());
    return Number.isNaN(num) ? 0 : num;
  });

  reg('ceil', (x) => (x === null || x === undefined ? null : Math.ceil(Number(x))));
  reg('ceiling', (x) => (x === null || x === undefined ? null : Math.ceil(Number(x))));
  reg('floor', (x) => (x === null || x === undefined ? null : Math.floor(Number(x))));
  regRange(
    'truncate',
    (x, d = 0) => {
      if (x === null || x === undefined) return null;
      const factor = 10 ** Math.trunc(Number(d));
      return Math.trunc(Number(x) * factor) / factor;
    },
    1,
    2,
  );
  regRange(
    'trunc',
    (x, d = 0) => {
      if (x === null || x === undefined) return null;
      if (typeof x === 'string' && /^\d{4}-\d{2}-\d{2}/.test(x)) {
        return x.slice(0, 10);
      }
      const factor = 10 ** Math.trunc(Number(d));
      return Math.trunc(Number(x) * factor) / factor;
    },
    1,
    2,
  );
  reg('mod', (a, b) => {
    if (a === null || b === null || Number(b) === 0) return null;
    return Number(a) % Number(b);
  });
  reg('pow', (a, b) => (a === null || b === null ? null : Math.pow(Number(a), Number(b))));
  reg('power', (a, b) => (a === null || b === null ? null : Math.pow(Number(a), Number(b))));
  reg('sqrt', (a) => (a === null || Number(a) < 0 ? null : Math.sqrt(Number(a))));
  regRange(
    'log',
    (a, b) => {
      if (a === null) return null;
      if (b === undefined) return Math.log(Number(a));
      return Math.log(Number(b)) / Math.log(Number(a));
    },
    1,
    2,
  );
  reg('log10', (a) => (a === null ? null : Math.log10(Number(a))));
  reg('log2', (a) => (a === null ? null : Math.log2(Number(a))));
  reg('exp', (a) => (a === null ? null : Math.exp(Number(a))));
  reg('pi', () => Math.PI);
  reg('rand', () => Math.random());
  reg('sign', (a) => (a === null ? null : Math.sign(Number(a))));

  regRange(
    'greatest',
    (...args) => {
      if (args.length === 0 || args.some((a) => a === null || a === undefined)) return null;
      if (args.every((a) => typeof a === 'number')) return Math.max(...(args as number[]));
      return args.map(String).sort().pop() ?? null;
    },
    1,
    10,
  );
  regRange(
    'least',
    (...args) => {
      if (args.length === 0 || args.some((a) => a === null || a === undefined)) return null;
      if (args.every((a) => typeof a === 'number')) return Math.min(...(args as number[]));
      return args.map(String).sort()[0] ?? null;
    },
    1,
    10,
  );

  // --- Crypto & System Helpers ---
  reg('md5', (v) => (v === null || v === undefined ? null : md5Hex(String(v))));
  reg('sha1', (v) => (v === null || v === undefined ? null : sha256Hex(String(v)).slice(0, 40)));
  regRange(
    'sha2',
    (v, bits = 256) => {
      if (v === null || v === undefined) return null;
      const h = sha256Hex(String(v));
      if (Number(bits) === 224) return h.slice(0, 56);
      return h;
    },
    1,
    2,
  );
  reg('uuid', () => {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return crypto.randomUUID();
    }
    return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
      const r = (Math.random() * 16) | 0;
      const v = c === 'x' ? r : (r & 0x3) | 0x8;
      return v.toString(16);
    });
  });
  reg('newid', () => {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return crypto.randomUUID();
    }
    return `${Date.now().toString(16)}-4000-8000-000000000000`;
  });
  reg('database', () => getDbName());
  reg('schema', () => getDbName());
  reg('version', () => '8.0.36-SQLLabs-Sandbox');
  reg('connection_id', () => 1);
  reg('user', () => 'sandbox_user@localhost');
  reg('current_user', () => 'sandbox_user@localhost');

  regRange(
    'yearweek',
    (v, _mode = 0) => {
      const dt = parseDateValue(v);
      if (!dt) return null;
      const start = Date.UTC(dt.getUTCFullYear(), 0, 1);
      const wk = Math.max(1, Math.ceil((dt.getTime() - start + 86_400_000) / (7 * 86_400_000)));
      return Number(`${dt.getUTCFullYear()}${String(wk).padStart(2, '0')}`);
    },
    1,
    2,
  );

  reg('to_days', (v) => {
    const dt = parseDateValue(v);
    if (!dt) return null;
    const utcDay = Math.floor(
      Date.UTC(dt.getUTCFullYear(), dt.getUTCMonth(), dt.getUTCDate()) / 86_400_000,
    );
    return utcDay + 719528;
  });

  reg('sec_to_time', (secsRaw) => {
    if (secsRaw === null || secsRaw === undefined) return null;
    const total = Math.trunc(Number(secsRaw));
    if (Number.isNaN(total)) return null;
    const sign = total < 0 ? '-' : '';
    const abs = Math.abs(total);
    const h = Math.floor(abs / 3600);
    const m = Math.floor((abs % 3600) / 60);
    const s = abs % 60;
    return `${sign}${pad2(h)}:${pad2(m)}:${pad2(s)}`;
  });

  reg('time_to_sec', (val) => {
    if (val === null || val === undefined) return null;
    const raw = String(val).trim();
    const timePart = raw.includes(' ') ? raw.split(/\s+/).pop() ?? raw : raw;
    const m = /^(-)?(\d+):(\d{1,2})(?::(\d{1,2}))?$/.exec(timePart);
    if (!m) return null;
    const sign = m[1] ? -1 : 1;
    const h = Number(m[2]);
    const min = Number(m[3]);
    const sec = Number(m[4] ?? 0);
    return sign * (h * 3600 + min * 60 + sec);
  });

  reg('quote', (v) => {
    if (v === null || v === undefined) return 'NULL';
    return `'${String(v).replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;
  });

  reg('hex', (v) => {
    if (v === null || v === undefined) return null;
    if (v instanceof Uint8Array) {
      return Array.from(v)
        .map((b) => b.toString(16).padStart(2, '0'))
        .join('')
        .toUpperCase();
    }
    if (typeof v === 'number' && Number.isFinite(v)) {
      const n = BigInt(Math.trunc(v));
      return BigInt.asUintN(64, n).toString(16).toUpperCase();
    }
    const bytes = new TextEncoder().encode(String(v));
    return Array.from(bytes)
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('')
      .toUpperCase();
  });

  reg('unhex', (v) => {
    if (v === null || v === undefined) return null;
    const clean = String(v).replace(/\s+/g, '');
    if (clean.length === 0) return '';
    if (clean.length % 2 !== 0 || !/^[0-9a-fA-F]+$/.test(clean)) return null;
    const bytes = new Uint8Array(clean.length / 2);
    for (let i = 0; i < clean.length; i += 2) {
      bytes[i / 2] = parseInt(clean.slice(i, i + 2), 16);
    }
    return new TextDecoder().decode(bytes);
  });
}
