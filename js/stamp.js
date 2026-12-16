import { GPSManager } from './gps.js';

/**
 * Format timestamp as date only (DD/MM/YYYY) per user preference.
 */
export function formatDateOnly(ts) {
  if (!ts) return '—';
  const d = new Date(ts);
  const pad = (n) => String(n).padStart(2, '0');
  return `${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear()}`;
}

/**
 * Extract only Street/Alley (Đường/Ngõ) and Ward (Phường/Xã/Thị trấn)
 * from a full Vietnamese address string.
 */
export function formatShortAddress(address) {
  if (!address || !String(address).trim()) return 'Chưa cập nhật địa điểm';
  const parts = String(address)
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

  if (parts.length <= 2) return parts.join(', ');

  // Prefer the street/alley part (first segment) + ward segment if identifiable
  const streetPart = parts[0];
  const wardPart = parts.find(
    (p, idx) =>
      idx > 0 &&
      /(phường|xã|thị trấn|ward|commune|\bp\.\s*|\bx\.\s*)/i.test(p)
  );

  if (wardPart) {
    return `${streetPart}, ${wardPart}`;
  }
  return `${parts[0]}, ${parts[1]}`;
}

/**
 * Draw Style 3 (1 compact translucent bar at bottom edge of photo)
 * onto any target Canvas context inside the image rectangle (dx, dy, drawW, drawH).
 */
export function drawStyle3Overlay(ctx, item, project, dx, dy, drawW, drawH) {
  const projName = project?.name || item.projectName || 'Dự án';
  const note = (item.note || '').trim();
  const titleLine = note ? `${projName}  •  ${note}` : projName;

  const rawLoc = item.location || project?.location || '';
  const addrLine = `📍 ${formatShortAddress(rawLoc)}`;
  const coordsLine = GPSManager.formatCoords(item.lat, item.lng, item.accuracy);
  const dateLine = formatDateOnly(item.capturedAt);

  // Scale typography cleanly relative to rendered photo width (works from 8-per-page thumbs to full-res)
  const baseUnit = Math.max(7.5, Math.min(drawW / 46, (drawH * 1.35) / 52));
  const fontPrimary = Math.max(8, Math.round(baseUnit * 1.15));
  const fontSecondary = Math.max(7, Math.round(baseUnit * 1.0));
  const padX = Math.max(6, Math.round(baseUnit * 1.05));
  const padY = Math.max(4, Math.round(baseUnit * 0.8));
  const lineGap = Math.max(3, Math.round(baseUnit * 0.42));
  const barH = Math.round(padY * 2 + fontPrimary + lineGap + fontSecondary + baseUnit * 0.28);
  const fadeExtra = Math.round(barH * 0.42);

  const barTop = dy + drawH - barH;
  const gradTop = Math.max(dy, barTop - fadeExtra);

  ctx.save();
  // Clip strictly inside the photo rectangle
  ctx.beginPath();
  ctx.rect(dx, dy, drawW, drawH);
  ctx.clip();

  // Smooth dark translucent gradient only at the very bottom edge
  const grad = ctx.createLinearGradient(0, gradTop, 0, dy + drawH);
  grad.addColorStop(0, 'rgba(15, 23, 42, 0)');
  grad.addColorStop(0.32, 'rgba(15, 23, 42, 0.58)');
  grad.addColorStop(1, 'rgba(15, 23, 42, 0.84)');
  ctx.fillStyle = grad;
  ctx.fillRect(dx, gradTop, drawW, dy + drawH - gradTop);

  const fontFamily = '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif';
  const monoFamily = 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';

  // Measure right-column width so left column truncates cleanly without colliding
  ctx.font = `600 ${fontSecondary}px ${monoFamily}`;
  const coordsW = ctx.measureText(coordsLine).width;
  ctx.font = `500 ${fontSecondary}px ${fontFamily}`;
  const dateW = ctx.measureText(dateLine).width;
  const rightColW = Math.max(coordsW, dateW);
  const colGap = Math.round(baseUnit * 1.4);
  const leftMaxW = Math.max(60, drawW - padX * 2 - rightColW - colGap);

  const row1Y = dy + drawH - padY - fontSecondary - lineGap - fontPrimary * 0.2;
  const row2Y = dy + drawH - padY - fontSecondary * 0.15;

  // Left Column
  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';

  ctx.font = `700 ${fontPrimary}px ${fontFamily}`;
  ctx.fillStyle = '#7dd3fc';
  ctx.fillText(truncateText(ctx, titleLine, leftMaxW), dx + padX, row1Y);

  ctx.font = `500 ${fontSecondary}px ${fontFamily}`;
  ctx.fillStyle = '#f8fafc';
  ctx.fillText(truncateText(ctx, addrLine, leftMaxW), dx + padX, row2Y);

  // Right Column
  ctx.textAlign = 'right';
  ctx.font = `600 ${fontSecondary}px ${monoFamily}`;
  ctx.fillStyle = '#86efac';
  ctx.fillText(coordsLine, dx + drawW - padX, row1Y);

  ctx.font = `500 ${fontSecondary}px ${fontFamily}`;
  ctx.fillStyle = '#e2e8f0';
  ctx.fillText(dateLine, dx + drawW - padX, row2Y);

  ctx.restore();
}

function truncateText(ctx, text, maxWidth) {
  if (ctx.measureText(text).width <= maxWidth) return text;
  let out = text;
  while (out.length > 1 && ctx.measureText(`${out}…`).width > maxWidth) {
    out = out.slice(0, -1);
  }
  return `${out}…`;
}

/**
 * Render a standalone full-resolution JPEG File with Style 3 metadata stamped onto the bottom edge.
 */
export async function createStampedPhotoFile(item, project) {
  if (!item || item.type !== 'image' || !item.blob) {
    throw new Error('Chỉ hỗ trợ xuất ảnh có dán thông tin.');
  }

  const url = URL.createObjectURL(item.blob);
  try {
    const img = await new Promise((resolve, reject) => {
      const i = new Image();
      i.onload = () => resolve(i);
      i.onerror = reject;
      i.src = url;
    });

    // Cap extreme megapixels slightly if needed for iOS Safari canvas limits (max ~4096px)
    const maxDim = 3200;
    const scale = Math.min(1, maxDim / Math.max(img.width || 1, img.height || 1));
    const w = Math.max(1, Math.round(img.width * scale));
    const h = Math.max(1, Math.round(img.height * scale));

    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(img, 0, 0, w, h);

    drawStyle3Overlay(ctx, item, project, 0, 0, w, h);

    const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.92));
    canvas.width = 1;
    canvas.height = 1;

    const baseName = (item.fileName || `anh-${Date.now()}`).replace(/\.[^.]+$/, '');
    return new File([blob], `${baseName}-thong-tin.jpg`, { type: 'image/jpeg' });
  } finally {
    URL.revokeObjectURL(url);
  }
}
