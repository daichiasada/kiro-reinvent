/**
 * Issue #39: a small, dependency-free EXIF reader for JPEG (APP1 / TIFF). Reads when and where a photo was taken.
 * Never throws: anything odd (truncated, malformed, not a JPEG) gives null or a partial result.
 * HEIC/HEIF is not handled (browsers hand JPEG to a file input in practice); such files give null.
 * Pure apart from readPhotoMeta (reads a Blob). Coordinates stay on the device: nothing here is shared or exported.
 */

export interface PhotoMeta39 {
  /** UTC ms of DateTimeOriginal (offset tag when present, else Las Vegas local time). */
  takenAt?: number;
  takenPos?: { lat: number; lng: number };
}

const MAX_ENTRIES = 512;
const HEAD_BYTES = 256 * 1024;
const LA_TZ = 'America/Los_Angeles';

/** UTC ms of a wall-clock time in Las Vegas (America/Los_Angeles). Two passes settle the DST offset. */
export function laLocalToUtc(y: number, mo: number, d: number, h: number, mi: number, s: number): number {
  const wall = Date.UTC(y, mo - 1, d, h, mi, s);
  const fmt = new Intl.DateTimeFormat('en-US', { timeZone: LA_TZ, year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric', hourCycle: 'h23' });
  const offsetAt = (t: number) => {
    const p = Object.fromEntries(fmt.formatToParts(new Date(t)).map((x) => [x.type, Number(x.value)]));
    return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - Math.floor(t / 1000) * 1000;
  };
  let t = wall - offsetAt(wall);
  t = wall - offsetAt(t);
  return t;
}

class Reader {
  constructor(private v: DataView, private le: boolean, private base: number) {}
  u16(o: number) { return this.v.getUint16(this.base + o, this.le); }
  u32(o: number) { return this.v.getUint32(this.base + o, this.le); }
  u8(o: number) { return this.v.getUint8(this.base + o); }
  size() { return this.v.byteLength - this.base; }
}

interface Tag { type: number; count: number; /** offset (TIFF-relative) of the value bytes */ at: number }

/** Reads the entries of one IFD. Throws on out-of-range access (caught by the caller). */
function readIfd(r: Reader, off: number): Map<number, Tag> {
  const out = new Map<number, Tag>();
  const n = r.u16(off);
  if (n > MAX_ENTRIES) throw new Error('ifd too large');
  for (let i = 0; i < n; i++) {
    const e = off + 2 + i * 12;
    const type = r.u16(e + 2);
    const count = r.u32(e + 4);
    const unit = [0, 1, 1, 2, 4, 8, 1, 1, 2, 4, 8][type] ?? 0;
    if (!unit) continue;
    const len = unit * count;
    if (!Number.isFinite(len) || len > r.size()) continue;
    const at = len <= 4 ? e + 8 : r.u32(e + 8);
    if (at + len > r.size()) continue;
    out.set(r.u16(e), { type, count, at });
  }
  return out;
}

function ascii(r: Reader, t?: Tag): string | undefined {
  if (!t || t.type !== 2) return undefined;
  let s = '';
  for (let i = 0; i < t.count; i++) {
    const c = r.u8(t.at + i);
    if (c === 0) break;
    s += String.fromCharCode(c);
  }
  return s;
}

function rationals(r: Reader, t: Tag | undefined, n: number): number[] | undefined {
  if (!t || t.type !== 5 || t.count < n) return undefined;
  const out: number[] = [];
  for (let i = 0; i < n; i++) {
    const num = r.u32(t.at + i * 8);
    const den = r.u32(t.at + i * 8 + 4);
    if (!den) return undefined;
    out.push(num / den);
  }
  return out;
}

function coord(r: Reader, val: Tag | undefined, ref: Tag | undefined, neg: string, max: number): number | undefined {
  const dms = rationals(r, val, 3);
  const sign = ascii(r, ref)?.trim().toUpperCase();
  if (!dms || !sign) return undefined;
  const deg = dms[0] + dms[1] / 60 + dms[2] / 3600;
  const v = sign === neg ? -deg : deg;
  return Number.isFinite(v) && Math.abs(v) <= max ? v : undefined;
}

/** UTC ms from GPSDateStamp (0x1D, "YYYY:MM:DD") and GPSTimeStamp (0x07, h/m/s rationals). */
function gpsUtc(r: Reader, g: Map<number, Tag>): number | undefined {
  const m = /^(\d{4}):(\d{2}):(\d{2})$/.exec(ascii(r, g.get(0x1d))?.trim() ?? '');
  const hms = rationals(r, g.get(0x07), 3);
  if (!m || !hms) return undefined;
  const [y, mo, d] = m.slice(1).map(Number);
  const [h, mi, s] = hms;
  if (!(h >= 0 && h < 24 && mi >= 0 && mi < 60 && s >= 0 && s < 60) || !validDate(y, mo, d)) return undefined;
  return Date.UTC(y, mo - 1, d) + Math.round(((h * 60 + mi) * 60 + s) * 1000);
}

/** Calendar-valid and plausible year (2000 or later); rejects 2026:02:31 by a round trip. */
function validDate(y: number, mo: number, d: number): boolean {
  if (y < 2000 || mo < 1 || mo > 12 || d < 1 || d > 31) return false;
  const t = new Date(Date.UTC(y, mo - 1, d));
  return t.getUTCFullYear() === y && t.getUTCMonth() === mo - 1 && t.getUTCDate() === d;
}

function parseTime(r: Reader, ex: Map<number, Tag>, gps?: number): number | undefined {
  const s = ascii(r, ex.get(0x9003));
  const m = s && /^(\d{4}):(\d{2}):(\d{2})[ T](\d{2}):(\d{2}):(\d{2})$/.exec(s.trim());
  if (!m) return undefined;
  const [y, mo, d, h, mi, sec] = m.slice(1).map(Number);
  if (!validDate(y, mo, d) || h > 23 || mi > 59 || sec > 59) return undefined;
  const sub = ascii(r, ex.get(0x9291))?.trim();
  const ms = sub && /^\d{1,3}/.test(sub) ? Number(sub.slice(0, 3).padEnd(3, '0')) : 0;
  const off = /^([+-])(\d{2}):(\d{2})$/.exec(ascii(r, ex.get(0x9011))?.trim() ?? '');
  let t: number;
  if (off && Number(off[2]) <= 14 && Number(off[3]) <= 59) {
    const mins = (off[1] === '-' ? -1 : 1) * (Number(off[2]) * 60 + Number(off[3]));
    t = Date.UTC(y, mo - 1, d, h, mi, sec) - mins * 60_000;
  } else if (gps !== undefined && Math.abs(gps - Date.UTC(y, mo - 1, d, h, mi, sec)) <= 15 * 3_600_000) {
    // No offset tag: the GPS clock gives the exact instant (kept only when it agrees with the wall time to within a time zone).
    t = Math.floor(gps / 1000) * 1000;
  } else t = laLocalToUtc(y, mo, d, h, mi, sec);
  return Number.isFinite(t) ? t + ms : undefined;
}

/** Parses EXIF from the start of a JPEG file. Returns null when there is no usable time or position. */
export function parseExif(bytes: Uint8Array): PhotoMeta39 | null {
  try {
    const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    if (v.byteLength < 4 || v.getUint16(0) !== 0xffd8) return null;
    let p = 2;
    while (p + 4 <= v.byteLength) {
      if (v.getUint8(p) !== 0xff) return null;
      const marker = v.getUint8(p + 1);
      if (marker === 0xff) { p++; continue; } // fill byte
      if (marker === 0xda || marker === 0xd9) return null; // no EXIF before the picture data
      if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) { p += 2; continue; } // no length
      const len = v.getUint16(p + 2);
      if (len < 2) return null;
      if (marker === 0xe1 && len >= 14 && p + 10 <= v.byteLength && v.getUint32(p + 4) === 0x45786966 && v.getUint16(p + 8) === 0) {
        return parseTiff(new DataView(bytes.buffer, bytes.byteOffset + p + 10, Math.min(len - 8, v.byteLength - p - 10)));
      }
      p += 2 + len;
    }
    return null;
  } catch {
    return null;
  }
}

function parseTiff(v: DataView): PhotoMeta39 | null {
  try {
    if (v.byteLength < 8) return null;
    const bo = v.getUint16(0);
    if (bo !== 0x4949 && bo !== 0x4d4d) return null;
    const r = new Reader(v, bo === 0x4949, 0);
    if (r.u16(2) !== 42) return null;
    const ifd0 = readIfd(r, r.u32(4));
    const out: PhotoMeta39 = {};
    const gpsOff = ifd0.get(0x8825);
    let g: Map<number, Tag> | undefined;
    let gu: number | undefined;
    if (gpsOff && gpsOff.type === 4) {
      try {
        g = readIfd(r, r.u32(gpsOff.at));
        gu = gpsUtc(r, g);
      } catch { /* position stays unknown */ }
    }
    const exOff = ifd0.get(0x8769);
    if (exOff && exOff.type === 4) {
      try {
        const t = parseTime(r, readIfd(r, r.u32(exOff.at)), gu);
        if (t !== undefined) out.takenAt = t;
      } catch { /* time stays unknown */ }
    }
    if (g) {
      try {
        const lat = coord(r, g.get(2), g.get(1), 'S', 90);
        const lng = coord(r, g.get(4), g.get(3), 'W', 180);
        if (lat !== undefined && lng !== undefined && !(lat === 0 && lng === 0)) out.takenPos = { lat, lng };
      } catch { /* position stays unknown */ }
    }
    return out.takenAt === undefined && !out.takenPos ? null : out;
  } catch {
    return null;
  }
}

/**
 * Reads EXIF from the original picked file (call BEFORE re-encoding: toJpeg drops all metadata). Never throws.
 * A time more than a day in the future is dropped (a camera with an unset clock). Returns only the keys that were found.
 */
export async function readPhotoMeta(file: Blob, now = Date.now()): Promise<PhotoMeta39> {
  try {
    const m = parseExif(new Uint8Array(await file.slice(0, HEAD_BYTES).arrayBuffer()));
    if (!m) return {};
    const out: PhotoMeta39 = {};
    if (m.takenAt !== undefined && m.takenAt <= now + 86_400_000) out.takenAt = m.takenAt;
    if (m.takenPos) out.takenPos = m.takenPos;
    return out;
  } catch {
    return {};
  }
}
