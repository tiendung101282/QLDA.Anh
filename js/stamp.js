import { GPSManager } from './gps.js';

export const DEFAULT_STAMP_SETTINGS = {
  layout: 'bottom-bar',
  size: 'medium',
  bgTransparency: 25
};

export const STAMP_TRANSPARENCIES = [0, 25, 50, 75, 100];

export const STAMP_LAYOUTS = [
  {
    id: 'bottom-bar',
    label: 'Kiểu 3: 1 dải mép dưới',
    shortLabel: '1 dải mép dưới',
    desc: 'Chỉ 1 dải mờ sát đáy ảnh — giữ thoáng 100% phần trên & vùng giữa ảnh.'
  },
  {
    id: 'top-bottom',
    label: 'Kiểu 1: 2 mép Trên & Dưới',
    shortLabel: '2 mép Trên & Dưới',
    desc: 'Chia đều thông tin ở dải mỏng mép trên và mép dưới — vùng chủ thể giữa ảnh sạch hoàn toàn.'
  },
  {
    id: 'four-corners',
    label: 'Kiểu 2: Dàn 4 góc',
    shortLabel: 'Dàn 4 góc',
    desc: 'Đặt 4 thẻ nhỏ gọn ở 4 góc ảnh — không tạo dải ngang dọc cạnh ảnh.'
  },
  {
    id: 'top-bar',
    label: 'Kiểu 4: 1 dải mép trên',
    shortLabel: '1 dải mép trên',
    desc: 'Chỉ 1 dải mờ sát mép trên — giữ nguyên phần giữa & mặt đất/nền móng bên dưới.'
  },
  {
    id: 'bottom-corners',
    label: 'Kiểu 5: 2 góc dưới',
    shortLabel: '2 góc dưới',
    desc: 'Đặt 2 thẻ nhỏ ở 2 góc dưới — giữ thoáng toàn bộ nửa trên và cạnh đáy chính giữa.'
  },
  {
    id: 'bottom-left',
    label: 'Kiểu 6: Chỉ góc dưới trái',
    shortLabel: 'Góc dưới trái',
    desc: 'Gom gọn toàn bộ thông tin vào 1 hộp nhỏ ở góc dưới bên trái — giữ trống phần trên, bên phải và vùng giữa ảnh.'
  }
];

export const STAMP_SIZES = [
  { id: 'small', label: 'Nhỏ', scale: 0.78 },
  { id: 'medium', label: 'Vừa', scale: 1.0 },
  { id: 'large', label: 'Lớn', scale: 1.28 },
  { id: 'xlarge', label: 'Rất lớn', scale: 1.56 }
];

const FONT_SANS = '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif';
const FONT_MONO = 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';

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

export function getStampLayoutMeta(layoutId) {
  return STAMP_LAYOUTS.find((l) => l.id === layoutId) || STAMP_LAYOUTS[0];
}

export function getStampSizeScale(sizeId) {
  const found = STAMP_SIZES.find((s) => s.id === sizeId);
  return found ? found.scale : 1.0;
}

export function getStampBgAlpha(bgTransparency) {
  const raw = Number(bgTransparency);
  const pct = Number.isFinite(raw) ? Math.max(0, Math.min(100, raw)) : DEFAULT_STAMP_SETTINGS.bgTransparency;
  return Number((1 - pct / 100).toFixed(3));
}

function clearCanvasShadow(ctx) {
  ctx.shadowColor = 'transparent';
  ctx.shadowBlur = 0;
  ctx.shadowOffsetX = 0;
  ctx.shadowOffsetY = 0;
}

function applyTextShadow(ctx, baseUnit, bgAlpha) {
  if (bgAlpha >= 0.7) {
    clearCanvasShadow(ctx);
    return;
  }
  const strength = Math.min(0.92, 0.45 + (1 - bgAlpha) * 0.45);
  ctx.shadowColor = `rgba(0, 0, 0, ${strength.toFixed(2)})`;
  ctx.shadowBlur = Math.max(2, Math.round(baseUnit * 0.25));
  ctx.shadowOffsetX = 0;
  ctx.shadowOffsetY = Math.max(1, Math.round(baseUnit * 0.08));
}

function truncateText(ctx, text, maxWidth) {
  if (maxWidth <= 8) return '…';
  if (ctx.measureText(text).width <= maxWidth) return text;
  let out = text;
  while (out.length > 1 && ctx.measureText(`${out}…`).width > maxWidth) {
    out = out.slice(0, -1);
  }
  return `${out}…`;
}

function drawRoundedPill(ctx, x, y, w, h, r) {
  const rad = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rad, y);
  ctx.arcTo(x + w, y, x + w, y + h, rad);
  ctx.arcTo(x + w, y + h, x, y + h, rad);
  ctx.arcTo(x, y + h, x, y, rad);
  ctx.arcTo(x, y, x + w, y, rad);
  ctx.closePath();
}

function splitCoordsParts(coordsText) {
  const m = String(coordsText || '').match(/^(.+?)\s*(\(±[^)]+\))$/);
  if (m) {
    return { main: m[1].trim(), acc: m[2].trim() };
  }
  return { main: coordsText, acc: '' };
}

function prepareStampData(item, project) {
  const projName = (project?.name || item.projectName || 'Dự án').trim() || 'Dự án';
  const note = (item.note || '').trim();
  const titleLine = note ? `${projName}  •  ${note}` : projName;
  const rawLoc = item.location || project?.location || '';
  const addrLine = `📍 ${formatShortAddress(rawLoc)}`;
  const coordsLine = GPSManager.formatCoords(item.lat, item.lng, item.accuracy);
  const { main: coordsMain, acc: coordsAcc } = splitCoordsParts(coordsLine);
  const dateLine = formatDateOnly(item.capturedAt);
  return {
    projName,
    note,
    titleLine,
    addrLine,
    coordsLine,
    coordsMain,
    coordsAcc,
    dateLine
  };
}

/**
 * Draw selected overlay layout and size onto any target Canvas context
 * inside the image rectangle (dx, dy, drawW, drawH).
 */
export function drawPhotoOverlay(ctx, item, project, dx, dy, drawW, drawH, stampOptions = {}) {
  const layout = getStampLayoutMeta(stampOptions.layout).id;
  const sizeScale = getStampSizeScale(stampOptions.size);
  const bgAlpha = getStampBgAlpha(stampOptions.bgTransparency);
  const data = prepareStampData(item, project);

  const rawUnit = Math.max(6.8, Math.min(drawW / 46, (drawH * 1.35) / 52));
  const baseUnit = Math.max(5.5, rawUnit * sizeScale);

  const fontPrimary = Math.max(7, Math.round(baseUnit * 1.15));
  const fontSecondary = Math.max(6, Math.round(baseUnit * 0.98));
  const padX = Math.max(5, Math.round(baseUnit * 1.0));
  const padY = Math.max(4, Math.round(baseUnit * 0.72));
  const lineGap = Math.max(2.5, Math.round(baseUnit * 0.4));

  ctx.save();
  ctx.beginPath();
  ctx.rect(dx, dy, drawW, drawH);
  ctx.clip();

  const metrics = {
    baseUnit,
    fontPrimary,
    fontSecondary,
    padX,
    padY,
    lineGap,
    bgAlpha
  };

  if (layout === 'bottom-bar' || layout === 'top-bar') {
    drawEdgeBarLayout(ctx, data, dx, dy, drawW, drawH, {
      ...metrics,
      edge: layout === 'top-bar' ? 'top' : 'bottom'
    });
  } else if (layout === 'top-bottom') {
    drawTopBottomLayout(ctx, data, dx, dy, drawW, drawH, metrics);
  } else if (layout === 'four-corners') {
    drawFourCornersLayout(ctx, data, dx, dy, drawW, drawH, metrics);
  } else if (layout === 'bottom-corners') {
    drawBottomCornersLayout(ctx, data, dx, dy, drawW, drawH, metrics);
  } else if (layout === 'bottom-left') {
    drawBottomLeftLayout(ctx, data, dx, dy, drawW, drawH, metrics);
  }

  ctx.restore();
}

function drawEdgeBarLayout(ctx, data, dx, dy, drawW, drawH, m) {
  const { edge, baseUnit, fontPrimary, fontSecondary, padX, padY, lineGap, bgAlpha } = m;
  const barH = Math.round(padY * 2 + fontPrimary + lineGap + fontSecondary + baseUnit * 0.25);
  const fadeExtra = Math.round(barH * 0.42);
  const totalH = Math.min(drawH, barH + fadeExtra);

  if (bgAlpha > 0) {
    clearCanvasShadow(ctx);
    const midAlpha = (bgAlpha * 0.78).toFixed(3);
    const edgeAlpha = Math.min(1, bgAlpha * 1.12).toFixed(3);
    if (edge === 'bottom') {
      const gradTop = dy + drawH - totalH;
      const grad = ctx.createLinearGradient(0, gradTop, 0, dy + drawH);
      grad.addColorStop(0, 'rgba(15, 23, 42, 0)');
      grad.addColorStop(0.32, `rgba(15, 23, 42, ${midAlpha})`);
      grad.addColorStop(1, `rgba(15, 23, 42, ${edgeAlpha})`);
      ctx.fillStyle = grad;
      ctx.fillRect(dx, gradTop, drawW, totalH);
    } else {
      const gradBottom = dy + totalH;
      const grad = ctx.createLinearGradient(0, dy, 0, gradBottom);
      grad.addColorStop(0, `rgba(15, 23, 42, ${edgeAlpha})`);
      grad.addColorStop(0.68, `rgba(15, 23, 42, ${midAlpha})`);
      grad.addColorStop(1, 'rgba(15, 23, 42, 0)');
      ctx.fillStyle = grad;
      ctx.fillRect(dx, dy, drawW, totalH);
    }
  }

  ctx.font = `600 ${fontSecondary}px ${FONT_MONO}`;
  const rawCoordsW = ctx.measureText(data.coordsLine).width;
  ctx.font = `500 ${fontSecondary}px ${FONT_SANS}`;
  const rawDateW = ctx.measureText(data.dateLine).width;
  const innerW = Math.max(40, drawW - padX * 2);
  const colGap = Math.round(baseUnit * 1.2);
  const rightMaxW = Math.round(innerW * 0.48);
  const rightColW = Math.min(rightMaxW, Math.max(rawCoordsW, rawDateW));
  const leftMaxW = Math.max(40, innerW - rightColW - colGap);

  const row1Y =
    edge === 'bottom'
      ? dy + drawH - padY - fontSecondary - lineGap - fontPrimary * 0.2
      : dy + padY + fontPrimary * 0.9;
  const row2Y =
    edge === 'bottom'
      ? dy + drawH - padY - fontSecondary * 0.15
      : dy + padY + fontPrimary + lineGap + fontSecondary * 0.85;

  applyTextShadow(ctx, baseUnit, bgAlpha);
  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';

  ctx.font = `700 ${fontPrimary}px ${FONT_SANS}`;
  ctx.fillStyle = '#7dd3fc';
  ctx.fillText(truncateText(ctx, data.titleLine, leftMaxW), dx + padX, row1Y);

  ctx.font = `500 ${fontSecondary}px ${FONT_SANS}`;
  ctx.fillStyle = '#f8fafc';
  ctx.fillText(truncateText(ctx, data.addrLine, leftMaxW), dx + padX, row2Y);

  ctx.textAlign = 'right';
  ctx.font = `600 ${fontSecondary}px ${FONT_MONO}`;
  ctx.fillStyle = '#86efac';
  ctx.fillText(truncateText(ctx, data.coordsLine, rightMaxW), dx + drawW - padX, row1Y);

  ctx.font = `500 ${fontSecondary}px ${FONT_SANS}`;
  ctx.fillStyle = '#e2e8f0';
  ctx.fillText(truncateText(ctx, data.dateLine, rightMaxW), dx + drawW - padX, row2Y);
}

function drawTopBottomLayout(ctx, data, dx, dy, drawW, drawH, m) {
  const { baseUnit, fontPrimary, fontSecondary, padX, padY, lineGap, bgAlpha } = m;
  const innerW = Math.max(40, drawW - padX * 2);
  const colGap = Math.round(baseUnit * 1.2);

  // Top translucent bar: Project Name (left) + Date (right)
  const topBarH = Math.round(padY * 1.6 + fontPrimary * 1.15);
  if (bgAlpha > 0) {
    clearCanvasShadow(ctx);
    ctx.fillStyle = `rgba(15, 23, 42, ${Math.min(1, bgAlpha * 0.92).toFixed(3)})`;
    ctx.fillRect(dx, dy, drawW, topBarH);
  }

  ctx.font = `500 ${fontSecondary}px ${FONT_SANS}`;
  const dateLabel = `📅 ${data.dateLine}`;
  const dateW = Math.min(innerW * 0.42, ctx.measureText(dateLabel).width);
  const projMaxW = Math.max(40, innerW - dateW - colGap);

  applyTextShadow(ctx, baseUnit, bgAlpha);
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';
  ctx.font = `700 ${fontPrimary}px ${FONT_SANS}`;
  ctx.fillStyle = '#ffffff';
  ctx.fillText(truncateText(ctx, `📌 ${data.projName}`, projMaxW), dx + padX, dy + topBarH / 2);

  ctx.textAlign = 'right';
  ctx.font = `500 ${fontSecondary}px ${FONT_SANS}`;
  ctx.fillStyle = '#e2e8f0';
  ctx.fillText(truncateText(ctx, dateLabel, innerW * 0.42), dx + drawW - padX, dy + topBarH / 2);

  // Bottom translucent bar: Address + Note (left), GPS coords + accuracy (right)
  const hasNote = Boolean(data.note);
  const hasAcc = Boolean(data.coordsAcc);
  const rightRows = hasAcc ? 2 : 1;
  const leftRows = hasNote ? 2 : 1;
  const maxRows = Math.max(leftRows, rightRows);

  const botBarH = Math.round(
    padY * 1.8 + fontSecondary * maxRows + (maxRows > 1 ? lineGap : 0) + baseUnit * 0.2
  );
  const botTop = dy + drawH - botBarH;
  if (bgAlpha > 0) {
    clearCanvasShadow(ctx);
    ctx.fillStyle = `rgba(15, 23, 42, ${bgAlpha.toFixed(3)})`;
    ctx.fillRect(dx, botTop, drawW, botBarH);
  }

  ctx.font = `600 ${fontSecondary}px ${FONT_MONO}`;
  const coordsMainW = ctx.measureText(data.coordsMain).width;
  const coordsAccW = hasAcc ? ctx.measureText(data.coordsAcc).width : 0;
  const rightMaxW = Math.round(innerW * 0.45);
  const rightColW = Math.min(rightMaxW, Math.max(coordsMainW, coordsAccW));
  const leftMaxW = Math.max(40, innerW - rightColW - colGap);

  applyTextShadow(ctx, baseUnit, bgAlpha);
  ctx.textBaseline = 'alphabetic';
  const row1Y =
    maxRows > 1
      ? botTop + padY * 0.9 + fontSecondary * 0.9
      : botTop + botBarH / 2 + fontSecondary * 0.34;
  const row2Y = dy + drawH - padY * 0.9 - fontSecondary * 0.15;

  ctx.textAlign = 'left';
  ctx.font = `500 ${fontSecondary}px ${FONT_SANS}`;
  ctx.fillStyle = '#f8fafc';
  ctx.fillText(truncateText(ctx, data.addrLine, leftMaxW), dx + padX, row1Y);

  if (hasNote) {
    ctx.fillStyle = '#fcd34d';
    ctx.fillText(truncateText(ctx, `📝 ${data.note}`, leftMaxW), dx + padX, row2Y);
  }

  ctx.textAlign = 'right';
  ctx.font = `600 ${fontSecondary}px ${FONT_MONO}`;
  ctx.fillStyle = '#86efac';
  ctx.fillText(
    truncateText(ctx, data.coordsMain, rightMaxW),
    dx + drawW - padX,
    hasAcc ? row1Y : botTop + botBarH / 2 + fontSecondary * 0.34
  );
  if (hasAcc) {
    ctx.font = `500 ${Math.max(5.5, Math.round(fontSecondary * 0.94))}px ${FONT_SANS}`;
    ctx.fillStyle = '#cbd5e1';
    ctx.fillText(truncateText(ctx, data.coordsAcc, rightMaxW), dx + drawW - padX, row2Y);
  }
}

function drawFourCornersLayout(ctx, data, dx, dy, drawW, drawH, m) {
  const { baseUnit, fontPrimary, fontSecondary, lineGap, bgAlpha } = m;
  const margin = Math.max(5, Math.round(baseUnit * 0.72));
  const pillPadX = Math.max(5, Math.round(baseUnit * 0.78));
  const pillPadY = Math.max(3.5, Math.round(baseUnit * 0.52));
  const radius = Math.max(4, Math.round(baseUnit * 0.48));
  const cornerGap = Math.max(4, Math.round(baseUnit * 0.55));
  const availW = Math.max(40, drawW - margin * 2);

  // Top-Left pill: Project Name
  const tlLabelRaw = `📌 ${data.projName}`;
  ctx.font = `700 ${fontPrimary}px ${FONT_SANS}`;
  const tlMaxContentW = Math.max(30, availW * 0.56 - pillPadX * 2);
  const tlText = truncateText(ctx, tlLabelRaw, tlMaxContentW);
  const tlW = Math.round(ctx.measureText(tlText).width + pillPadX * 2);
  const tlH = Math.round(fontPrimary * 1.15 + pillPadY * 2);

  // Top-Right pill: Date
  const trLabelRaw = `📅 ${data.dateLine}`;
  ctx.font = `500 ${fontSecondary}px ${FONT_SANS}`;
  const trMaxContentW = Math.max(30, availW - tlW - cornerGap - pillPadX * 2);
  const trText = truncateText(ctx, trLabelRaw, trMaxContentW);
  const trW = Math.round(ctx.measureText(trText).width + pillPadX * 2);
  const trH = Math.round(fontSecondary * 1.15 + pillPadY * 2);

  if (bgAlpha > 0) {
    clearCanvasShadow(ctx);
    ctx.fillStyle = `rgba(15, 23, 42, ${Math.min(1, bgAlpha * 0.96).toFixed(3)})`;
    drawRoundedPill(ctx, dx + margin, dy + margin, tlW, tlH, radius);
    ctx.fill();
    drawRoundedPill(ctx, dx + drawW - margin - trW, dy + margin, trW, trH, radius);
    ctx.fill();
  }

  applyTextShadow(ctx, baseUnit, bgAlpha);
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';
  ctx.font = `700 ${fontPrimary}px ${FONT_SANS}`;
  ctx.fillStyle = '#ffffff';
  ctx.fillText(tlText, dx + margin + pillPadX, dy + margin + tlH / 2);

  ctx.textAlign = 'right';
  ctx.font = `500 ${fontSecondary}px ${FONT_SANS}`;
  ctx.fillStyle = '#e2e8f0';
  ctx.fillText(trText, dx + drawW - margin - pillPadX, dy + margin + trH / 2);

  // Bottom-Right pill: GPS coords (+ accuracy on 2nd line if present)
  const hasAcc = Boolean(data.coordsAcc);
  const fontSub = Math.max(5.5, Math.round(fontSecondary * 0.94));
  const brMaxContentW = Math.max(30, availW * 0.44 - pillPadX * 2);
  ctx.font = `600 ${fontSecondary}px ${FONT_MONO}`;
  const brLine1 = truncateText(ctx, data.coordsMain, brMaxContentW);
  const brW1 = ctx.measureText(brLine1).width;
  let brLine2 = '';
  let brW2 = 0;
  if (hasAcc) {
    brLine2 = `Sai số ${data.coordsAcc.replace(/[()]/g, '')}`;
    ctx.font = `500 ${fontSub}px ${FONT_SANS}`;
    brLine2 = truncateText(ctx, brLine2, brMaxContentW);
    brW2 = ctx.measureText(brLine2).width;
  }
  const brW = Math.round(Math.max(brW1, brW2) + pillPadX * 2);
  const brH = Math.round(
    pillPadY * 2 + fontSecondary + (hasAcc ? lineGap + fontSub : 0) + baseUnit * 0.14
  );

  // Bottom-Left pill: Address + optional Note
  const hasNote = Boolean(data.note);
  const blMaxContentW = Math.max(30, availW - brW - cornerGap - pillPadX * 2);
  ctx.font = `500 ${fontSecondary}px ${FONT_SANS}`;
  const blLine1 = truncateText(ctx, data.addrLine, blMaxContentW);
  const blW1 = ctx.measureText(blLine1).width;
  let blLine2 = '';
  let blW2 = 0;
  if (hasNote) {
    blLine2 = truncateText(ctx, `📝 ${data.note}`, blMaxContentW);
    blW2 = ctx.measureText(blLine2).width;
  }
  const blW = Math.round(Math.max(blW1, blW2) + pillPadX * 2);
  const blH = Math.round(
    pillPadY * 2 + fontSecondary * (hasNote ? 2 : 1) + (hasNote ? lineGap : 0) + baseUnit * 0.14
  );

  const botYLeft = dy + drawH - margin - blH;
  const botYRight = dy + drawH - margin - brH;

  if (bgAlpha > 0) {
    clearCanvasShadow(ctx);
    ctx.fillStyle = `rgba(15, 23, 42, ${bgAlpha.toFixed(3)})`;
    drawRoundedPill(ctx, dx + margin, botYLeft, blW, blH, radius);
    ctx.fill();
    drawRoundedPill(ctx, dx + drawW - margin - brW, botYRight, brW, brH, radius);
    ctx.fill();
  }

  applyTextShadow(ctx, baseUnit, bgAlpha);
  ctx.textBaseline = 'alphabetic';
  ctx.textAlign = 'left';
  ctx.font = `500 ${fontSecondary}px ${FONT_SANS}`;
  ctx.fillStyle = '#f8fafc';
  ctx.fillText(blLine1, dx + margin + pillPadX, botYLeft + pillPadY + fontSecondary * 0.88);
  if (hasNote) {
    ctx.fillStyle = '#fcd34d';
    ctx.fillText(
      blLine2,
      dx + margin + pillPadX,
      botYLeft + pillPadY + fontSecondary + lineGap + fontSecondary * 0.85
    );
  }

  ctx.textAlign = 'right';
  ctx.font = `600 ${fontSecondary}px ${FONT_MONO}`;
  ctx.fillStyle = '#86efac';
  ctx.fillText(brLine1, dx + drawW - margin - pillPadX, botYRight + pillPadY + fontSecondary * 0.88);
  if (hasAcc) {
    ctx.font = `500 ${fontSub}px ${FONT_SANS}`;
    ctx.fillStyle = '#cbd5e1';
    ctx.fillText(
      brLine2,
      dx + drawW - margin - pillPadX,
      botYRight + pillPadY + fontSecondary + lineGap + fontSub * 0.85
    );
  }
}

function drawBottomCornersLayout(ctx, data, dx, dy, drawW, drawH, m) {
  const { baseUnit, fontPrimary, fontSecondary, lineGap, bgAlpha } = m;
  const margin = Math.max(5, Math.round(baseUnit * 0.72));
  const pillPadX = Math.max(5, Math.round(baseUnit * 0.78));
  const pillPadY = Math.max(4, Math.round(baseUnit * 0.56));
  const radius = Math.max(4, Math.round(baseUnit * 0.48));
  const cornerGap = Math.max(4, Math.round(baseUnit * 0.55));
  const availW = Math.max(40, drawW - margin * 2);

  // Bottom-Right pill: Coords + Date
  const brMaxContentW = Math.max(30, availW * 0.45 - pillPadX * 2);
  ctx.font = `600 ${fontSecondary}px ${FONT_MONO}`;
  const brLine1 = truncateText(ctx, data.coordsLine, brMaxContentW);
  const brW1 = ctx.measureText(brLine1).width;
  ctx.font = `500 ${fontSecondary}px ${FONT_SANS}`;
  const brLine2 = truncateText(ctx, `📅 ${data.dateLine}`, brMaxContentW);
  const brW2 = ctx.measureText(brLine2).width;
  const brW = Math.round(Math.max(brW1, brW2) + pillPadX * 2);
  const pillH = Math.round(pillPadY * 2 + fontPrimary + lineGap + fontSecondary + baseUnit * 0.16);

  // Bottom-Left pill: Project + Note, Address
  const blMaxContentW = Math.max(30, availW - brW - cornerGap - pillPadX * 2);
  ctx.font = `700 ${fontPrimary}px ${FONT_SANS}`;
  const blLine1 = truncateText(ctx, data.titleLine, blMaxContentW);
  const blW1 = ctx.measureText(blLine1).width;
  ctx.font = `500 ${fontSecondary}px ${FONT_SANS}`;
  const blLine2 = truncateText(ctx, data.addrLine, blMaxContentW);
  const blW2 = ctx.measureText(blLine2).width;
  const blW = Math.round(Math.max(blW1, blW2) + pillPadX * 2);

  const boxY = dy + drawH - margin - pillH;
  if (bgAlpha > 0) {
    clearCanvasShadow(ctx);
    ctx.fillStyle = `rgba(15, 23, 42, ${bgAlpha.toFixed(3)})`;
    drawRoundedPill(ctx, dx + margin, boxY, blW, pillH, radius);
    ctx.fill();
    drawRoundedPill(ctx, dx + drawW - margin - brW, boxY, brW, pillH, radius);
    ctx.fill();
  }

  const row1Y = boxY + pillPadY + fontPrimary * 0.88;
  const row2Y = boxY + pillH - pillPadY - fontSecondary * 0.15;

  applyTextShadow(ctx, baseUnit, bgAlpha);
  ctx.textBaseline = 'alphabetic';
  ctx.textAlign = 'left';
  ctx.font = `700 ${fontPrimary}px ${FONT_SANS}`;
  ctx.fillStyle = '#7dd3fc';
  ctx.fillText(blLine1, dx + margin + pillPadX, row1Y);

  ctx.font = `500 ${fontSecondary}px ${FONT_SANS}`;
  ctx.fillStyle = '#f8fafc';
  ctx.fillText(blLine2, dx + margin + pillPadX, row2Y);

  ctx.textAlign = 'right';
  ctx.font = `600 ${fontSecondary}px ${FONT_MONO}`;
  ctx.fillStyle = '#86efac';
  ctx.fillText(brLine1, dx + drawW - margin - pillPadX, row1Y);

  ctx.font = `500 ${fontSecondary}px ${FONT_SANS}`;
  ctx.fillStyle = '#e2e8f0';
  ctx.fillText(brLine2, dx + drawW - margin - pillPadX, row2Y);
}

function drawBottomLeftLayout(ctx, data, dx, dy, drawW, drawH, m) {
  const { baseUnit, fontPrimary, fontSecondary, lineGap, bgAlpha } = m;
  const margin = Math.max(5, Math.round(baseUnit * 0.72));
  const pillPadX = Math.max(6, Math.round(baseUnit * 0.85));
  const pillPadY = Math.max(4.5, Math.round(baseUnit * 0.62));
  const radius = Math.max(5, Math.round(baseUnit * 0.52));
  const availW = Math.max(60, drawW - margin * 2);
  const maxContentW = Math.max(50, Math.round(availW * 0.68) - pillPadX * 2);

  const lines = [];
  ctx.font = `700 ${fontPrimary}px ${FONT_SANS}`;
  const l1 = truncateText(ctx, `📌 ${data.projName}`, maxContentW);
  lines.push({ text: l1, font: `700 ${fontPrimary}px ${FONT_SANS}`, color: '#7dd3fc', size: fontPrimary });

  ctx.font = `500 ${fontSecondary}px ${FONT_SANS}`;
  const l2 = truncateText(ctx, data.addrLine, maxContentW);
  lines.push({ text: l2, font: `500 ${fontSecondary}px ${FONT_SANS}`, color: '#f8fafc', size: fontSecondary });

  ctx.font = `600 ${fontSecondary}px ${FONT_MONO}`;
  const l3 = truncateText(ctx, data.coordsLine, maxContentW);
  lines.push({ text: l3, font: `600 ${fontSecondary}px ${FONT_MONO}`, color: '#86efac', size: fontSecondary });

  const dateStr = `📅 ${data.dateLine}`;
  const dateNoteStr = data.note ? `${dateStr}  •  📝 ${data.note}` : dateStr;
  ctx.font = `500 ${fontSecondary}px ${FONT_SANS}`;
  const l4 = truncateText(ctx, dateNoteStr, maxContentW);
  lines.push({ text: l4, font: `500 ${fontSecondary}px ${FONT_SANS}`, color: data.note ? '#fde68a' : '#e2e8f0', size: fontSecondary });

  let maxLineW = 0;
  let totalTextH = 0;
  for (let i = 0; i < lines.length; i++) {
    ctx.font = lines[i].font;
    const w = ctx.measureText(lines[i].text).width;
    if (w > maxLineW) maxLineW = w;
    totalTextH += lines[i].size + (i > 0 ? lineGap : 0);
  }

  const cardW = Math.min(availW, Math.round(maxLineW + pillPadX * 2));
  const cardH = Math.round(pillPadY * 2 + totalTextH + baseUnit * 0.16);
  const cardX = dx + margin;
  const cardY = dy + drawH - margin - cardH;

  if (bgAlpha > 0) {
    clearCanvasShadow(ctx);
    ctx.fillStyle = `rgba(15, 23, 42, ${bgAlpha.toFixed(3)})`;
    drawRoundedPill(ctx, cardX, cardY, cardW, cardH, radius);
    ctx.fill();
  }

  applyTextShadow(ctx, baseUnit, bgAlpha);
  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';
  let curY = cardY + pillPadY;
  for (let i = 0; i < lines.length; i++) {
    const ln = lines[i];
    curY += ln.size * 0.88;
    ctx.font = ln.font;
    ctx.fillStyle = ln.color;
    ctx.fillText(ln.text, cardX + pillPadX, curY);
    curY += ln.size * 0.12 + lineGap;
  }
}

/**
 * Backward-compatible wrapper preserved for existing imports.
 */
export function drawStyle3Overlay(ctx, item, project, dx, dy, drawW, drawH, stampOptions = {}) {
  drawPhotoOverlay(ctx, item, project, dx, dy, drawW, drawH, stampOptions);
}

/**
 * Render realistic architectural field-photo sample + live overlay onto a preview <canvas>.
 */
export function renderStampPreviewCanvas(canvas, stampOptions = {}) {
  if (!canvas) return;
  const cssW = Math.max(280, Math.round(canvas.clientWidth || 360));
  const cssH = Math.round((cssW * 10) / 16);
  const dpr = Math.min(2, window.devicePixelRatio || 1);

  canvas.width = Math.round(cssW * dpr);
  canvas.height = Math.round(cssH * dpr);
  canvas.style.height = `${cssH}px`;

  const ctx = canvas.getContext('2d');
  ctx.save();
  ctx.scale(dpr, dpr);

  // Sky gradient
  const sky = ctx.createLinearGradient(0, 0, 0, cssH * 0.72);
  sky.addColorStop(0, '#38bdf8');
  sky.addColorStop(0.55, '#bae6fd');
  sky.addColorStop(1, '#e0f2fe');
  ctx.fillStyle = sky;
  ctx.fillRect(0, 0, cssW, cssH * 0.72);

  // Soft clouds
  ctx.fillStyle = 'rgba(255, 255, 255, 0.72)';
  ctx.beginPath();
  ctx.ellipse(cssW * 0.2, cssH * 0.17, cssW * 0.085, cssH * 0.045, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.beginPath();
  ctx.ellipse(cssW * 0.78, cssH * 0.14, cssW * 0.11, cssH * 0.05, 0, 0, Math.PI * 2);
  ctx.fill();

  // Neighboring buildings
  ctx.fillStyle = '#cbd5e1';
  ctx.fillRect(cssW * 0.05, cssH * 0.32, cssW * 0.19, cssH * 0.40);
  ctx.fillRect(cssW * 0.76, cssH * 0.28, cssW * 0.20, cssH * 0.44);

  // Center main house subject
  const hx = cssW * 0.275;
  const hy = cssH * 0.22;
  const hw = cssW * 0.45;
  const hh = cssH * 0.50;
  ctx.fillStyle = '#f8fafc';
  ctx.fillRect(hx, hy, hw, hh);
  ctx.strokeStyle = '#94a3b8';
  ctx.lineWidth = 1.5;
  ctx.strokeRect(hx, hy, hw, hh);

  // Roof
  ctx.fillStyle = '#1e3a8a';
  ctx.beginPath();
  ctx.moveTo(hx - cssW * 0.02, hy + cssH * 0.01);
  ctx.lineTo(cssW * 0.5, cssH * 0.09);
  ctx.lineTo(hx + hw + cssW * 0.02, hy + cssH * 0.01);
  ctx.closePath();
  ctx.fill();

  // Upper windows
  ctx.fillStyle = 'rgba(59, 130, 246, 0.82)';
  const winW = hw * 0.21;
  const winH = hh * 0.23;
  ctx.fillRect(hx + hw * 0.10, hy + hh * 0.14, winW, winH);
  ctx.fillRect(hx + hw * 0.395, hy + hh * 0.14, winW, winH);
  ctx.fillRect(hx + hw * 0.69, hy + hh * 0.14, winW, winH);

  // Balcony slab
  ctx.fillStyle = '#64748b';
  ctx.fillRect(hx + hw * 0.07, hy + hh * 0.40, hw * 0.86, hh * 0.05);

  // Ground gate & wide window
  ctx.fillStyle = '#334155';
  ctx.fillRect(hx + hw * 0.11, hy + hh * 0.54, hw * 0.33, hh * 0.46);
  ctx.fillStyle = '#93c5fd';
  ctx.fillRect(hx + hw * 0.55, hy + hh * 0.58, hw * 0.32, hh * 0.28);

  // Trees
  ctx.fillStyle = '#22c55e';
  ctx.beginPath();
  ctx.arc(cssW * 0.18, cssH * 0.60, cssW * 0.058, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = '#16a34a';
  ctx.beginPath();
  ctx.arc(cssW * 0.82, cssH * 0.59, cssW * 0.065, 0, Math.PI * 2);
  ctx.fill();

  // Sidewalk & road
  ctx.fillStyle = '#cbd5e1';
  ctx.fillRect(0, cssH * 0.72, cssW, cssH * 0.056);

  const road = ctx.createLinearGradient(0, cssH * 0.776, 0, cssH);
  road.addColorStop(0, '#64748b');
  road.addColorStop(1, '#334155');
  ctx.fillStyle = road;
  ctx.fillRect(0, cssH * 0.776, cssW, cssH * 0.224);

  // Dashed lane lines
  ctx.strokeStyle = 'rgba(248, 250, 252, 0.7)';
  ctx.lineWidth = Math.max(2, cssH * 0.01);
  ctx.setLineDash([cssW * 0.04, cssW * 0.03]);
  ctx.beginPath();
  ctx.moveTo(cssW * 0.06, cssH * 0.888);
  ctx.lineTo(cssW * 0.94, cssH * 0.888);
  ctx.stroke();
  ctx.setLineDash([]);

  // Overlay with realistic sample metadata matching current settings
  const sampleProject = {
    name: 'Nhà D - Khảo sát hiện trạng',
    location: '75 Phố Đinh Tiên Hoàng, Phường Hoàn Kiếm, Hà Nội'
  };
  const sampleItem = {
    projectName: sampleProject.name,
    location: sampleProject.location,
    lat: 21.026334,
    lng: 105.853973,
    accuracy: 7,
    capturedAt: Date.now(),
    note: 'Mặt tiền chính'
  };

  drawPhotoOverlay(ctx, sampleItem, sampleProject, 0, 0, cssW, cssH, stampOptions);
  ctx.restore();
}

/**
 * Render a standalone full-resolution JPEG File with selected metadata overlay stamped onto the photo.
 */
export async function createStampedPhotoFile(item, project, stampOptions = {}, exportOptions = {}) {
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
    const maxDim = exportOptions.maxDim || 3200;
    const quality = exportOptions.quality || 0.92;
    const scale = Math.min(1, maxDim / Math.max(img.width || 1, img.height || 1));
    const w = Math.max(1, Math.round(img.width * scale));
    const h = Math.max(1, Math.round(img.height * scale));

    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(img, 0, 0, w, h);

    drawPhotoOverlay(ctx, item, project, 0, 0, w, h, stampOptions);

    const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', quality));
    canvas.width = 1;
    canvas.height = 1;

    const baseName = (item.fileName || `anh-${Date.now()}`).replace(/\.[^.]+$/, '');
    return new File([blob], `${baseName}-thong-tin.jpg`, { type: 'image/jpeg' });
  } finally {
    URL.revokeObjectURL(url);
  }
}
