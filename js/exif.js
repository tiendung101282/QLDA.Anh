/**
 * Lightweight zero-dependency EXIF GPS + DateTime parser for iPhone JPEG/HEIC photos
 * and ISO-6709 GPS location parser for iPhone MOV/MP4 videos.
 */

function readAscii(view, offset, maxLen) {
  let out = '';
  const end = Math.min(view.byteLength, offset + maxLen);
  for (let i = offset; i < end; i++) {
    const c = view.getUint8(i);
    if (c === 0) break;
    out += String.fromCharCode(c);
  }
  return out.trim();
}

function readRational(view, offset, littleEndian) {
  if (offset + 8 > view.byteLength) return NaN;
  const num = view.getUint32(offset, littleEndian);
  const den = view.getUint32(offset + 4, littleEndian);
  if (den === 0) return NaN;
  return num / den;
}

function readTagString(view, tiffStart, entryOffset, count, littleEndian) {
  if (count <= 0) return '';
  if (count <= 4) {
    return readAscii(view, entryOffset + 8, count);
  }
  const valueOffset = view.getUint32(entryOffset + 8, littleEndian);
  const absOffset = tiffStart + valueOffset;
  if (absOffset + count > view.byteLength) return '';
  return readAscii(view, absOffset, count);
}

function readIfdEntries(view, tiffStart, ifdOffset, littleEndian) {
  const absIfd = tiffStart + ifdOffset;
  if (absIfd + 2 > view.byteLength) return new Map();
  const numEntries = view.getUint16(absIfd, littleEndian);
  const map = new Map();
  for (let i = 0; i < numEntries; i++) {
    const entryOffset = absIfd + 2 + i * 12;
    if (entryOffset + 12 > view.byteLength) break;
    const tag = view.getUint16(entryOffset, littleEndian);
    const type = view.getUint16(entryOffset + 2, littleEndian);
    const count = view.getUint32(entryOffset + 4, littleEndian);
    map.set(tag, { tag, type, count, entryOffset });
  }
  return map;
}

function parseExifDateTime(str) {
  if (!str) return null;
  const m = str.match(/^(\d{4}):(\d{2}):(\d{2})[ T](\d{2}):(\d{2}):(\d{2})/);
  if (!m) return null;
  const d = new Date(
    Number(m[1]),
    Number(m[2]) - 1,
    Number(m[3]),
    Number(m[4]),
    Number(m[5]),
    Number(m[6])
  );
  const ts = d.getTime();
  return Number.isFinite(ts) ? ts : null;
}

export function parseTiffExif(view, tiffStart) {
  if (tiffStart + 8 > view.byteLength) return null;
  const byteOrder = view.getUint16(tiffStart, false);
  let littleEndian;
  if (byteOrder === 0x4949) littleEndian = true; // II
  else if (byteOrder === 0x4d4d) littleEndian = false; // MM
  else return null;

  if (view.getUint16(tiffStart + 2, littleEndian) !== 42) return null;
  const ifd0Offset = view.getUint32(tiffStart + 4, littleEndian);
  const ifd0 = readIfdEntries(view, tiffStart, ifd0Offset, littleEndian);

  let lat = null;
  let lng = null;
  let accuracy = null;
  let capturedAt = null;

  // DateTimeOriginal in ExifIFD (0x8769) or DateTime in IFD0 (0x0132)
  const exifPtrEntry = ifd0.get(0x8769);
  if (exifPtrEntry) {
    const exifIfdOffset = view.getUint32(exifPtrEntry.entryOffset + 8, littleEndian);
    const exifIfd = readIfdEntries(view, tiffStart, exifIfdOffset, littleEndian);
    const dto = exifIfd.get(0x9003) || exifIfd.get(0x9004);
    if (dto) {
      capturedAt = parseExifDateTime(readTagString(view, tiffStart, dto.entryOffset, dto.count, littleEndian));
    }
  }
  if (!capturedAt && ifd0.has(0x0132)) {
    const dt = ifd0.get(0x0132);
    capturedAt = parseExifDateTime(readTagString(view, tiffStart, dt.entryOffset, dt.count, littleEndian));
  }

  // GPS IFD (0x8825)
  const gpsPtrEntry = ifd0.get(0x8825);
  if (gpsPtrEntry) {
    const gpsIfdOffset = view.getUint32(gpsPtrEntry.entryOffset + 8, littleEndian);
    const gpsIfd = readIfdEntries(view, tiffStart, gpsIfdOffset, littleEndian);

    const latRefEntry = gpsIfd.get(0x0001);
    const latEntry = gpsIfd.get(0x0002);
    const lngRefEntry = gpsIfd.get(0x0003);
    const lngEntry = gpsIfd.get(0x0004);

    if (latEntry && lngEntry && latEntry.count >= 3 && lngEntry.count >= 3) {
      const latValOff = tiffStart + view.getUint32(latEntry.entryOffset + 8, littleEndian);
      const lngValOff = tiffStart + view.getUint32(lngEntry.entryOffset + 8, littleEndian);

      const latDeg = readRational(view, latValOff, littleEndian);
      const latMin = readRational(view, latValOff + 8, littleEndian);
      const latSec = readRational(view, latValOff + 16, littleEndian);

      const lngDeg = readRational(view, lngValOff, littleEndian);
      const lngMin = readRational(view, lngValOff + 8, littleEndian);
      const lngSec = readRational(view, lngValOff + 16, littleEndian);

      if (
        Number.isFinite(latDeg) &&
        Number.isFinite(latMin) &&
        Number.isFinite(latSec) &&
        Number.isFinite(lngDeg) &&
        Number.isFinite(lngMin) &&
        Number.isFinite(lngSec)
      ) {
        let parsedLat = latDeg + latMin / 60 + latSec / 3600;
        let parsedLng = lngDeg + lngMin / 60 + lngSec / 3600;

        const latRef = latRefEntry
          ? readTagString(view, tiffStart, latRefEntry.entryOffset, latRefEntry.count, littleEndian)
          : 'N';
        const lngRef = lngRefEntry
          ? readTagString(view, tiffStart, lngRefEntry.entryOffset, lngRefEntry.count, littleEndian)
          : 'E';

        if (latRef.toUpperCase().startsWith('S')) parsedLat = -Math.abs(parsedLat);
        if (lngRef.toUpperCase().startsWith('W')) parsedLng = -Math.abs(parsedLng);

        if (
          Math.abs(parsedLat) <= 90 &&
          Math.abs(parsedLng) <= 180 &&
          (parsedLat !== 0 || parsedLng !== 0)
        ) {
          lat = parsedLat;
          lng = parsedLng;
        }
      }
    }

    // Tag 0x001F: GPSHPositioningError (horizontal accuracy in meters on iOS)
    const errEntry = gpsIfd.get(0x001f);
    if (errEntry) {
      const errOff = tiffStart + view.getUint32(errEntry.entryOffset + 8, littleEndian);
      const errVal = readRational(view, errOff, littleEndian);
      if (Number.isFinite(errVal) && errVal > 0 && errVal < 10000) {
        accuracy = Math.round(errVal);
      }
    }
  }

  return { lat, lng, accuracy, capturedAt };
}

export function extractExifFromArrayBuffer(buffer) {
  const view = new DataView(buffer);
  if (view.byteLength < 12) return null;

  // 1. Standard JPEG APP1 scan
  if (view.getUint16(0, false) === 0xffd8) {
    let offset = 2;
    while (offset + 4 <= view.byteLength) {
      const marker = view.getUint16(offset, false);
      if (marker === 0xffda || marker === 0xffd9) break; // SOS or EOI
      if ((marker & 0xff00) !== 0xff00) break;

      const segLen = view.getUint16(offset + 2, false);
      if (segLen < 2 || offset + 2 + segLen > view.byteLength) break;

      if (marker === 0xffe1 && segLen > 8) {
        if (
          view.getUint32(offset + 4, false) === 0x45786966 && // "Exif"
          view.getUint16(offset + 8, false) === 0x0000
        ) {
          const res = parseTiffExif(view, offset + 10);
          if (res) return res;
        }
      }
      offset += 2 + segLen;
    }
  }

  // 2. Fallback scan for "Exif\0\0" inside HEIC/HEIF or non-standard JPEG
  const bytes = new Uint8Array(buffer);
  const limit = Math.min(bytes.length - 14, 524288);
  for (let i = 0; i < limit; i++) {
    if (
      bytes[i] === 0x45 &&
      bytes[i + 1] === 0x78 &&
      bytes[i + 2] === 0x69 &&
      bytes[i + 3] === 0x66 &&
      bytes[i + 4] === 0x00 &&
      bytes[i + 5] === 0x00
    ) {
      const res = parseTiffExif(view, i + 6);
      if (res && (res.lat !== null || res.capturedAt !== null)) {
        return res;
      }
    }
  }

  return null;
}

export function extractVideoIso6709FromBuffer(buffer) {
  const text = new TextDecoder('latin1').decode(new Uint8Array(buffer));
  const match = text.match(/([+-]\d{1,2}\.\d{3,})([+-]\d{1,3}\.\d{3,})(?:[+-]\d+(?:\.\d+)?)?\//);
  if (!match) return null;
  const lat = parseFloat(match[1]);
  const lng = parseFloat(match[2]);
  if (
    Number.isFinite(lat) &&
    Number.isFinite(lng) &&
    Math.abs(lat) <= 90 &&
    Math.abs(lng) <= 180 &&
    (lat !== 0 || lng !== 0)
  ) {
    return { lat, lng, accuracy: null, capturedAt: null };
  }
  return null;
}

export async function extractMediaMetadataFromFile(file, isVideo = false) {
  if (!file || typeof file.slice !== 'function') return null;
  try {
    if (isVideo) {
      // QuickTime moov atom is either at start or end of file
      const chunk = 262144;
      const headBuf = await file.slice(0, Math.min(file.size, chunk)).arrayBuffer();
      const headRes = extractVideoIso6709FromBuffer(headBuf);
      if (headRes) return headRes;
      if (file.size > chunk) {
        const tailStart = Math.max(0, file.size - chunk);
        const tailBuf = await file.slice(tailStart, file.size).arrayBuffer();
        const tailRes = extractVideoIso6709FromBuffer(tailBuf);
        if (tailRes) return tailRes;
      }
      return null;
    }

    const sliceSize = Math.min(file.size, 524288);
    const buf = await file.slice(0, sliceSize).arrayBuffer();
    return extractExifFromArrayBuffer(buf);
  } catch {
    return null;
  }
}
