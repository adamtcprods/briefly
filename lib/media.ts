const mediaFormats = [
  { extension: 'png', type: 'image/png', sourceType: 'image' },
  { extension: 'jpg', type: 'image/jpeg', sourceType: 'image' },
  { extension: 'wav', type: 'audio/wav', sourceType: 'audio' },
  { extension: 'mp3', type: 'audio/mpeg', sourceType: 'audio' },
  { extension: 'mp4', type: 'video/mp4', sourceType: 'video' },
] as const;

type MediaFormat = typeof mediaFormats[number];
export type QueryMediaType = Exclude<MediaFormat['type'], 'video/mp4'>;

export function mediaForFilename(filename: string) {
  const extension = filename.toLowerCase().match(/\.([a-z0-9]+)$/)?.[1];
  return mediaFormats.find(format => format.extension === (extension === 'jpeg' ? 'jpg' : extension));
}

function ascii(bytes: Uint8Array, offset: number, value: string) {
  return [...value].every((char, i) => bytes[offset + i] === char.charCodeAt(0));
}

function isWav(bytes: Uint8Array, view: DataView) {
  if (bytes.length < 44 || !ascii(bytes, 0, 'RIFF') || !ascii(bytes, 8, 'WAVE')) return false;
  const end = 8 + view.getUint32(4, true);
  if (end > bytes.length) return false;
  let format = false;
  for (let offset = 12; offset + 8 <= end;) {
    const size = view.getUint32(offset + 4, true);
    const next = offset + 8 + size + (size % 2);
    if (next > end) return false;
    if (ascii(bytes, offset, 'fmt ')) format = size >= 16;
    if (ascii(bytes, offset, 'data')) return format && size > 0;
    offset = next;
  }
  return false;
}

const bitratesV1 = [0,32,40,48,56,64,80,96,112,128,160,192,224,256,320];
const bitratesV2 = [0,8,16,24,32,40,48,56,64,80,96,112,128,144,160];
const sampleRates = [44100,48000,32000];

function isMp3(bytes: Uint8Array) {
  let offset = 0;
  if (ascii(bytes, 0, 'ID3')) {
    if (bytes.length < 10 || ![2, 3, 4].includes(bytes[3]) || bytes[4] === 255) return false;
    const size = bytes.subarray(6, 10);
    if (size.some(byte => byte & 0x80)) return false;
    offset = 10 + size.reduce((total, byte) => total * 128 + byte, 0);
    if (bytes[3] === 4 && (bytes[5] & 0x10)) offset += 10;
  }
  if (bytes.length < offset + 4 || bytes[offset] !== 0xff || (bytes[offset + 1] & 0xe0) !== 0xe0) return false;
  const version = (bytes[offset + 1] >> 3) & 3;
  const layer = (bytes[offset + 1] >> 1) & 3;
  if (version === 1 || layer !== 1) return false;
  const bitrate = (version === 3 ? bitratesV1 : bitratesV2)[bytes[offset + 2] >> 4];
  const rate = sampleRates[(bytes[offset + 2] >> 2) & 3] / (version === 3 ? 1 : version === 2 ? 2 : 4);
  if (!bitrate || !rate) return false;
  const frameLength = Math.floor((version === 3 ? 144000 : 72000) * bitrate / rate) + ((bytes[offset + 2] >> 1) & 1);
  return offset + frameLength <= bytes.length;
}

const mp4Brands = new Set(['isom', 'iso2', 'iso3', 'iso4', 'iso5', 'iso6', 'iso7', 'iso8', 'iso9', 'mp41', 'mp42', 'avc1', 'M4V ', 'dash']);

// Header checks, not a substitute for decoding. Never trust the upload's declared MIME type.
export function sniffMedia(bytes: Uint8Array): MediaFormat | undefined {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.length >= 33 && bytes[0] === 0x89 && ascii(bytes, 1, 'PNG\r\n\x1a\n') &&
      view.getUint32(8) === 13 && ascii(bytes, 12, 'IHDR') && view.getUint32(16) && view.getUint32(20)) return mediaFormats[0];
  if (bytes.length >= 6 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff &&
      bytes[3] >= 0xc0 && bytes[3] <= 0xfe && !(bytes[3] >= 0xd0 && bytes[3] <= 0xd9) &&
      view.getUint16(4) >= 2 && 4 + view.getUint16(4) <= bytes.length) return mediaFormats[1];
  if (isWav(bytes, view)) return mediaFormats[2];
  if (isMp3(bytes)) return mediaFormats[3];
  if (bytes.length >= 16 && ascii(bytes, 4, 'ftyp')) {
    const size = view.getUint32(0);
    if (size >= 16 && size <= bytes.length && size % 4 === 0 &&
        mp4Brands.has(String.fromCharCode(...bytes.subarray(8, 12)))) return mediaFormats[4];
  }
}

// An unknown unit, malformed header, or multiple ranges may be ignored. Null means a valid but unsatisfiable range.
export function mediaByteRange(header: string | null, size: number) {
  const match = header?.match(/^bytes=(\d*)-(\d*)$/i);
  if (!match || (!match[1] && !match[2])) return;
  if (!size) return null;
  if (!match[1]) {
    const length = Number(match[2]);
    return length ? { start: Math.max(0, size - length), end: size - 1 } : null;
  }
  const start = Number(match[1]);
  const end = match[2] ? Math.min(size - 1, Number(match[2])) : size - 1;
  return start <= end ? { start, end } : null;
}
