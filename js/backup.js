export function blobToDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(reader.error || new Error('Không đọc được dữ liệu media'));
    reader.readAsDataURL(blob);
  });
}

export function dataUrlToBlob(dataUrl, fallbackMime = 'application/octet-stream') {
  const commaIdx = dataUrl.indexOf(',');
  if (commaIdx === -1) {
    throw new Error('Dữ liệu media trong file sao lưu không hợp lệ.');
  }
  const header = dataUrl.slice(0, commaIdx);
  const base64 = dataUrl.slice(commaIdx + 1);
  const mimeMatch = header.match(/data:([^;]+);base64/i);
  const mime = mimeMatch ? mimeMatch[1] : fallbackMime;

  const binStr = atob(base64);
  const len = binStr.length;
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    bytes[i] = binStr.charCodeAt(i);
  }
  return new Blob([bytes], { type: mime });
}

export async function createBackupFile(projects, mediaItems, settings, onProgress = () => {}) {
  const serializedMedia = [];
  const total = mediaItems.length;

  for (let i = 0; i < total; i++) {
    const item = mediaItems[i];
    onProgress(`Đang đóng gói ảnh/video ${i + 1}/${total}...`);
    const { blob, ...rest } = item;
    let blobDataUrl = null;
    if (blob) {
      blobDataUrl = await blobToDataUrl(blob);
    }
    serializedMedia.push({
      ...rest,
      blobDataUrl
    });
  }

  onProgress('Đang tạo file sao lưu JSON...');
  const payload = {
    app: 'FieldCamPWA',
    version: 1,
    exportedAt: Date.now(),
    projects,
    media: serializedMedia,
    settings
  };

  const jsonStr = JSON.stringify(payload);
  const jsonBlob = new Blob([jsonStr], { type: 'application/json' });

  const now = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  const datePart = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
  return new File([jsonBlob], `sao-luu-hien-truong-${datePart}.json`, {
    type: 'application/json'
  });
}

export function parseBackupJsonText(jsonText, onProgress = () => {}) {
  let data;
  try {
    data = JSON.parse(jsonText);
  } catch {
    throw new Error('File không phải định dạng JSON hợp lệ.');
  }

  if (!data || !Array.isArray(data.projects) || !Array.isArray(data.media)) {
    throw new Error('File JSON không đúng cấu trúc sao lưu của ứng dụng Hiện Trường.');
  }

  const projects = data.projects.filter((p) => p && typeof p.id === 'string' && typeof p.name === 'string');
  const settings = Array.isArray(data.settings)
    ? data.settings.filter((s) => s && typeof s.key === 'string')
    : [];

  const media = [];
  const total = data.media.length;
  for (let i = 0; i < total; i++) {
    const m = data.media[i];
    if (!m || typeof m.id !== 'string' || typeof m.projectId !== 'string') continue;
    onProgress(`Đang khôi phục ảnh/video ${i + 1}/${total}...`);
    const { blobDataUrl, ...rest } = m;
    let blob = null;
    if (typeof blobDataUrl === 'string' && blobDataUrl.startsWith('data:')) {
      blob = dataUrlToBlob(blobDataUrl, m.mimeType || 'image/jpeg');
    }
    if (blob) {
      media.push({ ...rest, blob });
    }
  }

  return { projects, media, settings };
}
