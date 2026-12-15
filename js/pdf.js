import { GPSManager } from './gps.js';

const PAGE_W_PX = 1240; // A4 @ ~150 DPI
const PAGE_H_PX = 1754;
const A4_W_PT = 595.28;
const A4_H_PT = 841.89;

function formatDateTime(ts) {
  if (!ts) return '—';
  const d = new Date(ts);
  const pad = (n) => String(n).padStart(2, '0');
  return `${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear()} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

function dataUrlToUint8Array(dataUrl) {
  const base64 = dataUrl.split(',')[1];
  const bin = atob(base64);
  const len = bin.length;
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    bytes[i] = bin.charCodeAt(i);
  }
  return bytes;
}

/**
 * Pure-JS PDF 1.4 writer wrapping JPEG pages (/DCTDecode).
 * Zero external dependencies, works 100% offline with crisp Vietnamese rendering.
 */
export function buildPdfFromJpegPages(pages) {
  const encoder = new TextEncoder();
  const chunks = [];
  let offset = 0;
  const offsets = [0]; // 1-indexed PDF objects

  const pushBytes = (uint8) => {
    chunks.push(uint8);
    offset += uint8.length;
  };
  const pushStr = (str) => {
    pushBytes(encoder.encode(str));
  };

  pushStr('%PDF-1.4\n%\xFF\xFF\xFF\xFF\n');

  const pageCount = pages.length;
  // Object numbering:
  // 1 = Catalog
  // 2 = Pages
  // For page i (0..pageCount-1):
  //   pageObj = 3 + i * 3
  //   contentObj = 4 + i * 3
  //   imageObj = 5 + i * 3

  const startObj = (id) => {
    offsets[id] = offset;
    pushStr(`${id} 0 obj\n`);
  };
  const endObj = () => pushStr('\nendobj\n');

  // 1: Catalog
  startObj(1);
  pushStr('<< /Type /Catalog /Pages 2 0 R >>');
  endObj();

  // 2: Pages
  const kids = [];
  for (let i = 0; i < pageCount; i++) {
    kids.push(`${3 + i * 3} 0 R`);
  }
  startObj(2);
  pushStr(`<< /Type /Pages /Kids [${kids.join(' ')}] /Count ${pageCount} >>`);
  endObj();

  for (let i = 0; i < pageCount; i++) {
    const p = pages[i];
    const pageId = 3 + i * 3;
    const contentId = 4 + i * 3;
    const imageId = 5 + i * 3;
    const jpgBytes = p.jpegBytes || dataUrlToUint8Array(p.dataUrl);

    startObj(pageId);
    pushStr(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${A4_W_PT.toFixed(2)} ${A4_H_PT.toFixed(2)}] ` +
      `/Resources << /XObject << /Im0 ${imageId} 0 R >> >> /Contents ${contentId} 0 R >>`
    );
    endObj();

    const streamText = `q\n${A4_W_PT.toFixed(2)} 0 0 ${A4_H_PT.toFixed(2)} 0 0 cm\n/Im0 Do\nQ\n`;
    startObj(contentId);
    pushStr(`<< /Length ${streamText.length} >>\nstream\n${streamText}endstream`);
    endObj();

    startObj(imageId);
    pushStr(
      `<< /Type /XObject /Subtype /Image /Width ${p.widthPx} /Height ${p.heightPx} ` +
      `/ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpgBytes.length} >>\nstream\n`
    );
    pushBytes(jpgBytes);
    pushStr('\nendstream');
    endObj();
  }

  const xrefOffset = offset;
  const totalObjs = 2 + pageCount * 3 + 1;
  pushStr(`xref\n0 ${totalObjs}\n`);
  pushStr('0000000000 65535 f \n');
  for (let id = 1; id < totalObjs; id++) {
    const offStr = String(offsets[id]).padStart(10, '0');
    pushStr(`${offStr} 00000 n \n`);
  }
  pushStr(`trailer\n<< /Size ${totalObjs} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF`);

  return new Blob(chunks, { type: 'application/pdf' });
}

function makeCanvas() {
  const c = document.createElement('canvas');
  c.width = PAGE_W_PX;
  c.height = PAGE_H_PX;
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, PAGE_W_PX, PAGE_H_PX);
  return { canvas: c, ctx };
}

function drawRoundedRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + w - r, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + r);
  ctx.lineTo(x + w, y + h - r);
  ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  ctx.lineTo(x + r, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - r);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.closePath();
}

function wrapLines(ctx, text, maxWidth) {
  if (!text) return ['—'];
  const paragraphs = String(text).split(/\r?\n/);
  const lines = [];
  for (const para of paragraphs) {
    if (!para.trim()) {
      lines.push('');
      continue;
    }
    const words = para.split(/\s+/);
    let current = '';
    for (const word of words) {
      const test = current ? `${current} ${word}` : word;
      if (ctx.measureText(test).width <= maxWidth) {
        current = test;
      } else {
        if (current) lines.push(current);
        // Break overly long single tokens
        if (ctx.measureText(word).width > maxWidth) {
          let chunk = '';
          for (const ch of word) {
            if (ctx.measureText(chunk + ch).width > maxWidth) {
              lines.push(chunk);
              chunk = ch;
            } else {
              chunk += ch;
            }
          }
          current = chunk;
        } else {
          current = word;
        }
      }
    }
    if (current) lines.push(current);
  }
  return lines.length ? lines : ['—'];
}

function drawPageFooter(ctx, project, pageNum, totalPages) {
  ctx.save();
  ctx.strokeStyle = '#e2e8f0';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(60, PAGE_H_PX - 76);
  ctx.lineTo(PAGE_W_PX - 60, PAGE_H_PX - 76);
  ctx.stroke();

  ctx.fillStyle = '#64748b';
  ctx.font = '20px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif';
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';
  const leftText = `Dự án: ${project.name || 'Không tên'}`;
  ctx.fillText(leftText.slice(0, 65), 60, PAGE_H_PX - 44);

  ctx.textAlign = 'right';
  ctx.fillText(`Trang ${pageNum} / ${totalPages}`, PAGE_W_PX - 60, PAGE_H_PX - 44);
  ctx.restore();
}

function loadImageFromSource(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = (e) => reject(e);
    img.src = src;
  });
}

async function loadMediaImage(item) {
  if (item.type === 'image' && item.blob) {
    const url = URL.createObjectURL(item.blob);
    try {
      const img = await loadImageFromSource(url);
      return img;
    } finally {
      URL.revokeObjectURL(url);
    }
  }
  if (item.thumbDataUrl) {
    return loadImageFromSource(item.thumbDataUrl);
  }
  return null;
}

function drawFitImage(ctx, img, boxX, boxY, boxW, boxH) {
  const ratio = Math.min(boxW / img.width, boxH / img.height);
  const drawW = img.width * ratio;
  const drawH = img.height * ratio;
  const dx = boxX + (boxW - drawW) / 2;
  const dy = boxY + (boxH - drawH) / 2;
  ctx.drawImage(img, dx, dy, drawW, drawH);
}

function drawMetaRow(ctx, label, value, x, y, maxW) {
  ctx.font = '600 23px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif';
  ctx.fillStyle = '#475569';
  ctx.fillText(label, x, y);
  const labelW = ctx.measureText(label).width + 12;

  ctx.font = '500 23px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif';
  ctx.fillStyle = '#0f172a';
  const lines = wrapLines(ctx, value || '—', maxW - labelW);
  let curY = y;
  for (let i = 0; i < Math.min(lines.length, 3); i++) {
    ctx.fillText(lines[i], x + labelW, curY);
    curY += 32;
  }
  return Math.max(curY, y + 34);
}

export async function generateProjectPdf(project, mediaItems, options = {}, onProgress = () => {}) {
  const {
    includeCover = true,
    includeSketch = true,
    includeVideos = true,
    photosPerPage = 1
  } = options;

  const images = mediaItems.filter((m) => m.type === 'image');
  const videos = mediaItems.filter((m) => m.type === 'video');
  const rawPages = [];

  const totalWork = (includeCover ? 1 : 0) + images.length + (includeVideos && videos.length ? 1 : 0);
  let doneWork = 0;
  const tick = (label) => {
    doneWork++;
    onProgress(Math.min(1, doneWork / Math.max(1, totalWork)), label);
  };

  // 1. Cover / Project Info + Notes + Sketch
  if (includeCover) {
    const { canvas, ctx } = makeCanvas();

    // Top Header Banner
    ctx.fillStyle = '#0f172a';
    ctx.fillRect(0, 0, PAGE_W_PX, 190);
    ctx.fillStyle = '#2563eb';
    ctx.fillRect(0, 182, PAGE_W_PX, 8);

    ctx.fillStyle = '#93c5fd';
    ctx.font = '700 22px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif';
    ctx.fillText('BÁO CÁO HIỆN TRƯỜNG DỰ ÁN', 60, 58);

    ctx.fillStyle = '#ffffff';
    ctx.font = '700 40px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif';
    const titleLines = wrapLines(ctx, project.name || 'Dự án không tên', PAGE_W_PX - 120);
    ctx.fillText(titleLines[0], 60, 112);
    if (titleLines[1]) {
      ctx.font = '700 30px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif';
      ctx.fillText(titleLines[1], 60, 152);
    }

    // Metadata Info Box
    let y = 225;
    drawRoundedRect(ctx, 60, y, PAGE_W_PX - 120, 235, 16);
    ctx.fillStyle = '#f8fafc';
    ctx.fill();
    ctx.strokeStyle = '#cbd5e1';
    ctx.lineWidth = 2;
    ctx.stroke();

    let iy = y + 42;
    const coordsStr = GPSManager.formatCoords(project.lat, project.lng, project.accuracy);
    iy = drawMetaRow(ctx, 'Tên dự án:', project.name || '—', 88, iy, PAGE_W_PX - 176);
    iy = drawMetaRow(ctx, 'Địa điểm:', project.location || 'Chưa cập nhật', 88, iy, PAGE_W_PX - 176);
    iy = drawMetaRow(ctx, 'Tọa độ GPS:', coordsStr, 88, iy, PAGE_W_PX - 176);
    iy = drawMetaRow(
      ctx,
      'Ngày xuất PDF:',
      `${formatDateTime(Date.now())}   |   Tư liệu: ${images.length} ảnh, ${videos.length} video`,
      88,
      iy,
      PAGE_W_PX - 176
    );

    y = 486;

    // Project Notes section
    const hasSketch = includeSketch && Boolean(project.sketchDataUrl);
    const notesBoxH = hasSketch ? 330 : 1080;

    drawRoundedRect(ctx, 60, y, PAGE_W_PX - 120, notesBoxH, 16);
    ctx.fillStyle = '#ffffff';
    ctx.fill();
    ctx.strokeStyle = '#cbd5e1';
    ctx.lineWidth = 2;
    ctx.stroke();

    ctx.fillStyle = '#0f172a';
    ctx.font = '700 25px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif';
    ctx.fillText('GHI CHÚ HIỆN TRƯỜNG', 88, y + 42);

    ctx.font = '400 22px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif';
    ctx.fillStyle = '#1e293b';
    const noteLines = wrapLines(ctx, project.notes || 'Không có ghi chú.', PAGE_W_PX - 176);
    let ny = y + 84;
    const maxNoteY = y + notesBoxH - 26;
    for (let i = 0; i < noteLines.length; i++) {
      if (ny > maxNoteY) {
        ctx.fillStyle = '#64748b';
        ctx.fillText('... (còn nữa)', 88, maxNoteY);
        break;
      }
      ctx.fillText(noteLines[i], 88, ny);
      ny += 32;
    }

    // Sketch section
    if (hasSketch) {
      const sy = y + notesBoxH + 28;
      const sh = PAGE_H_PX - 105 - sy;
      drawRoundedRect(ctx, 60, sy, PAGE_W_PX - 120, sh, 16);
      ctx.fillStyle = '#ffffff';
      ctx.fill();
      ctx.strokeStyle = '#cbd5e1';
      ctx.lineWidth = 2;
      ctx.stroke();

      ctx.fillStyle = '#0f172a';
      ctx.font = '700 25px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif';
      ctx.fillText('SƠ ĐỒ VẼ TAY NHÀ / ĐẤT', 88, sy + 42);

      try {
        const sketchImg = await loadImageFromSource(project.sketchDataUrl);
        drawFitImage(ctx, sketchImg, 84, sy + 64, PAGE_W_PX - 168, sh - 84);
      } catch (err) {
        console.warn('Sketch load error:', err);
      }
    }

    rawPages.push({ canvas, ctx });
    tick('Đang tạo trang bìa & sơ đồ...');
  }

  // 2. Photo Pages
  if (photosPerPage === 2) {
    for (let i = 0; i < images.length; i += 2) {
      const { canvas, ctx } = makeCanvas();
      const pair = [images[i], images[i + 1]].filter(Boolean);

      for (let slot = 0; slot < pair.length; slot++) {
        const item = pair[slot];
        const cardY = slot === 0 ? 52 : 864;
        const cardH = 770;
        drawRoundedRect(ctx, 56, cardY, PAGE_W_PX - 112, cardH, 16);
        ctx.fillStyle = '#f8fafc';
        ctx.fill();
        ctx.strokeStyle = '#cbd5e1';
        ctx.lineWidth = 2;
        ctx.stroke();

        // Image area
        const imgBoxX = 76;
        const imgBoxY = cardY + 20;
        const imgBoxW = PAGE_W_PX - 152;
        const imgBoxH = 510;
        ctx.fillStyle = '#0f172a';
        ctx.fillRect(imgBoxX, imgBoxY, imgBoxW, imgBoxH);

        try {
          const img = await loadMediaImage(item);
          if (img) drawFitImage(ctx, img, imgBoxX, imgBoxY, imgBoxW, imgBoxH);
        } catch (err) {
          console.warn('Photo draw error:', err);
        }

        // Metadata area below photo
        let my = imgBoxY + imgBoxH + 34;
        const maxW = PAGE_W_PX - 164;
        const loc = item.location || project.location || 'Chưa cập nhật';
        const coords = GPSManager.formatCoords(item.lat, item.lng, item.accuracy);

        ctx.font = '700 22px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif';
        ctx.fillStyle = '#1d4ed8';
        ctx.fillText(`ẢNH #${i + slot + 1}  —  ${project.name || ''}`, 78, my);
        my += 32;

        my = drawMetaRow(ctx, 'Địa điểm:', loc, 78, my, maxW);
        my = drawMetaRow(ctx, 'Tọa độ:', coords, 78, my, maxW);
        my = drawMetaRow(
          ctx,
          'Thời gian:',
          `${formatDateTime(item.capturedAt)}${item.note ? `   |   Ghi chú: ${item.note}` : ''}`,
          78,
          my,
          maxW
        );
        tick(`Đang xử lý ảnh ${i + slot + 1}/${images.length}...`);
      }
      rawPages.push({ canvas, ctx });
    }
  } else {
    // 1 Photo per page (large, high detail)
    for (let i = 0; i < images.length; i++) {
      const item = images[i];
      const { canvas, ctx } = makeCanvas();

      // Header bar
      ctx.fillStyle = '#f1f5f9';
      ctx.fillRect(0, 0, PAGE_W_PX, 84);
      ctx.fillStyle = '#1d4ed8';
      ctx.font = '700 26px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif';
      ctx.fillText(`ẢNH HIỆN TRƯỜNG #${i + 1}`, 60, 52);
      ctx.fillStyle = '#475569';
      ctx.textAlign = 'right';
      ctx.font = '500 22px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif';
      ctx.fillText(formatDateTime(item.capturedAt), PAGE_W_PX - 60, 52);
      ctx.textAlign = 'left';

      // Photo frame
      const imgX = 60;
      const imgY = 112;
      const imgW = PAGE_W_PX - 120;
      const imgH = 1160;
      drawRoundedRect(ctx, imgX, imgY, imgW, imgH, 12);
      ctx.fillStyle = '#0f172a';
      ctx.fill();

      try {
        const img = await loadMediaImage(item);
        if (img) drawFitImage(ctx, img, imgX + 8, imgY + 8, imgW - 16, imgH - 16);
      } catch (err) {
        console.warn('Photo draw error:', err);
      }

      // Metadata card
      const boxY = 1304;
      const boxH = 340;
      drawRoundedRect(ctx, 60, boxY, PAGE_W_PX - 120, boxH, 16);
      ctx.fillStyle = '#f8fafc';
      ctx.fill();
      ctx.strokeStyle = '#cbd5e1';
      ctx.lineWidth = 2;
      ctx.stroke();

      let my = boxY + 46;
      const maxW = PAGE_W_PX - 176;
      const loc = item.location || project.location || 'Chưa cập nhật';
      const coords = GPSManager.formatCoords(item.lat, item.lng, item.accuracy);

      my = drawMetaRow(ctx, 'Tên dự án:', project.name || '—', 88, my, maxW);
      my = drawMetaRow(ctx, 'Địa điểm:', loc, 88, my, maxW);
      my = drawMetaRow(ctx, 'Tọa độ GPS:', coords, 88, my, maxW);
      my = drawMetaRow(ctx, 'Thời gian chụp:', formatDateTime(item.capturedAt), 88, my, maxW);
      if (item.note) {
        drawMetaRow(ctx, 'Ghi chú ảnh:', item.note, 88, my, maxW);
      }

      rawPages.push({ canvas, ctx });
      tick(`Đang xử lý ảnh ${i + 1}/${images.length}...`);
    }
  }

  // 3. Videos summary page(s)
  if (includeVideos && videos.length > 0) {
    const perPage = 4;
    for (let i = 0; i < videos.length; i += perPage) {
      const { canvas, ctx } = makeCanvas();
      ctx.fillStyle = '#0f172a';
      ctx.fillRect(0, 0, PAGE_W_PX, 100);
      ctx.fillStyle = '#ffffff';
      ctx.font = '700 30px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif';
      ctx.fillText('DANH SÁCH VIDEO HIỆN TRƯỜNG', 60, 62);

      const slice = videos.slice(i, i + perPage);
      for (let s = 0; s < slice.length; s++) {
        const v = slice[s];
        const vy = 135 + s * 375;
        drawRoundedRect(ctx, 60, vy, PAGE_W_PX - 120, 345, 16);
        ctx.fillStyle = '#f8fafc';
        ctx.fill();
        ctx.strokeStyle = '#cbd5e1';
        ctx.lineWidth = 2;
        ctx.stroke();

        // Video poster thumb
        const tx = 84, ty = vy + 24, tw = 380, th = 297;
        ctx.fillStyle = '#0f172a';
        ctx.fillRect(tx, ty, tw, th);
        if (v.thumbDataUrl) {
          try {
            const img = await loadImageFromSource(v.thumbDataUrl);
            drawFitImage(ctx, img, tx, ty, tw, th);
          } catch {}
        }
        // Badge
        ctx.fillStyle = 'rgba(220, 38, 38, 0.9)';
        drawRoundedRect(ctx, tx + 12, ty + 12, 110, 36, 8);
        ctx.fill();
        ctx.fillStyle = '#ffffff';
        ctx.font = '700 20px -apple-system, sans-serif';
        ctx.fillText('VIDEO', tx + 34, ty + 37);

        // Info
        let my = vy + 50;
        const ix = tx + tw + 28;
        const mw = PAGE_W_PX - 90 - ix;
        my = drawMetaRow(ctx, 'Video:', `#${i + s + 1} (${v.duration ? `${Math.round(v.duration)}s` : 'Clip'})`, ix, my, mw);
        my = drawMetaRow(ctx, 'Dự án:', project.name || '—', ix, my, mw);
        my = drawMetaRow(ctx, 'Địa điểm:', v.location || project.location || 'Chưa cập nhật', ix, my, mw);
        my = drawMetaRow(ctx, 'Tọa độ:', GPSManager.formatCoords(v.lat, v.lng, v.accuracy), ix, my, mw);
        drawMetaRow(ctx, 'Thời gian:', formatDateTime(v.capturedAt), ix, my, mw);
      }

      rawPages.push({ canvas, ctx });
      tick('Đang tạo trang danh sách video...');
    }
  }

  if (rawPages.length === 0) {
    throw new Error('Không có nội dung nào được chọn để xuất PDF.');
  }

  const totalPages = rawPages.length;
  const jpegPages = rawPages.map((p, idx) => {
    drawPageFooter(p.ctx, project, idx + 1, totalPages);
    const dataUrl = p.canvas.toDataURL('image/jpeg', 0.88);
    // Free canvas memory promptly for iPhone Safari
    p.canvas.width = 1;
    p.canvas.height = 1;
    return {
      dataUrl,
      widthPx: PAGE_W_PX,
      heightPx: PAGE_H_PX
    };
  });

  onProgress(1, 'Đang đóng gói file PDF...');
  return buildPdfFromJpegPages(jpegPages);
}
