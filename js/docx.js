import { GPSManager } from './gps.js';
import { drawPhotoOverlay, formatDateOnly } from './stamp.js';

// ==================== CRC-32 & PURE-JS ZIP BUILDER ====================
const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(bytes) {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function dosTimeDate(date = new Date()) {
  const sec = Math.floor(date.getSeconds() / 2);
  const min = date.getMinutes();
  const hr = date.getHours();
  const dosTime = (hr << 11) | (min << 5) | sec;

  const yr = Math.max(1980, date.getFullYear()) - 1980;
  const mo = date.getMonth() + 1;
  const da = date.getDate();
  const dosDate = (yr << 9) | (mo << 5) | da;
  return { dosTime, dosDate };
}

export function buildZipBlob(entries, mimeType = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document') {
  const encoder = new TextEncoder();
  const { dosTime, dosDate } = dosTimeDate();
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBytes = encoder.encode(entry.name);
    const dataBytes = entry.data instanceof Uint8Array ? entry.data : encoder.encode(entry.data);
    const crc = crc32(dataBytes);
    const size = dataBytes.length;

    // Local file header (30 bytes + name)
    const lh = new ArrayBuffer(30);
    const lv = new DataView(lh);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true); // version needed 2.0
    lv.setUint16(6, 0x0800, true); // UTF-8 filename flag
    lv.setUint16(8, 0, true); // compression method: 0 = STORE
    lv.setUint16(10, dosTime, true);
    lv.setUint16(12, dosDate, true);
    lv.setUint32(14, crc, true);
    lv.setUint32(18, size, true);
    lv.setUint32(22, size, true);
    lv.setUint16(26, nameBytes.length, true);
    lv.setUint16(28, 0, true);

    localParts.push(new Uint8Array(lh), nameBytes, dataBytes);

    // Central directory header (46 bytes + name)
    const ch = new ArrayBuffer(46);
    const cv = new DataView(ch);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, 0x0800, true);
    cv.setUint16(10, 0, true);
    cv.setUint16(12, dosTime, true);
    cv.setUint16(14, dosDate, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, size, true);
    cv.setUint32(24, size, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint16(30, 0, true);
    cv.setUint16(32, 0, true);
    cv.setUint16(34, 0, true);
    cv.setUint16(36, 0, true);
    cv.setUint32(38, 0, true);
    cv.setUint32(42, offset, true);

    centralParts.push(new Uint8Array(ch), nameBytes);
    offset += 30 + nameBytes.length + size;
  }

  let centralSize = 0;
  for (const p of centralParts) centralSize += p.length;

  const eocd = new ArrayBuffer(22);
  const ev = new DataView(eocd);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(4, 0, true);
  ev.setUint16(6, 0, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, centralSize, true);
  ev.setUint32(16, offset, true);
  ev.setUint16(20, 0, true);

  return new Blob([...localParts, ...centralParts, new Uint8Array(eocd)], { type: mimeType });
}

// ==================== OOXML HELPERS ====================
function escXml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function wParagraph(text, { bold = false, sizeHalfPt = 22, color = '0F172A', spaceBefore = 0, spaceAfter = 100, align = 'left' } = {}) {
  const jc = align !== 'left' ? `<w:jc w:val="${align}"/>` : '';
  return `<w:p><w:pPr>${jc}<w:spacing w:before="${spaceBefore}" w:after="${spaceAfter}"/></w:pPr><w:r><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial" w:cs="Arial"/>${bold ? '<w:b/>' : ''}<w:color w:val="${color}"/><w:sz w:val="${sizeHalfPt}"/><w:szCs w:val="${sizeHalfPt}"/></w:rPr><w:t xml:space="preserve">${escXml(text)}</w:t></w:r></w:p>`;
}

function wPageBreak() {
  return '<w:p><w:r><w:br w:type="page"/></w:r></w:p>';
}

function wInfoTable(rows) {
  const trs = rows
    .map(
      ([label, value]) => `<w:tr>
        <w:tc><w:tcPr><w:tcW w:w="2700" w:type="dxa"/><w:shd w:val="clear" w:color="auto" w:fill="F1F5F9"/></w:tcPr>${wParagraph(label, { bold: true, sizeHalfPt: 21, color: '334155', spaceBefore: 40, spaceAfter: 40 })}</w:tc>
        <w:tc><w:tcPr><w:tcW w:w="6938" w:type="dxa"/></w:tcPr>${wParagraph(value, { sizeHalfPt: 21, color: '0F172A', spaceBefore: 40, spaceAfter: 40 })}</w:tc>
      </w:tr>`
    )
    .join('');

  return `<w:tbl>
    <w:tblPr>
      <w:tblW w:w="9638" w:type="dxa"/>
      <w:tblBorders>
        <w:top w:val="single" w:sz="6" w:space="0" w:color="CBD5E1"/>
        <w:left w:val="single" w:sz="6" w:space="0" w:color="CBD5E1"/>
        <w:bottom w:val="single" w:sz="6" w:space="0" w:color="CBD5E1"/>
        <w:right w:val="single" w:sz="6" w:space="0" w:color="CBD5E1"/>
        <w:insideH w:val="single" w:sz="4" w:space="0" w:color="E2E8F0"/>
        <w:insideV w:val="single" w:sz="4" w:space="0" w:color="E2E8F0"/>
      </w:tblBorders>
      <w:tblCellMar><w:top w:w="80" w:type="dxa"/><w:left w:w="120" w:type="dxa"/><w:bottom w:w="80" w:type="dxa"/><w:right w:w="120" w:type="dxa"/></w:tblCellMar>
    </w:tblPr>
    <w:tblGrid><w:gridCol w:w="2700"/><w:gridCol w:w="6938"/></w:tblGrid>
    ${trs}
  </w:tbl>`;
}

function wDrawingParagraph(rId, docPrId, fileName, cxEmu, cyEmu, spaceAfter = 120) {
  return `<w:p><w:pPr><w:jc w:val="center"/><w:spacing w:before="40" w:after="${spaceAfter}"/></w:pPr><w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"><wp:extent cx="${cxEmu}" cy="${cyEmu}"/><wp:effectExtent l="0" t="0" r="0" b="0"/><wp:docPr id="${docPrId}" name="${escXml(fileName)}"/><wp:cNvGraphicFramePr><a:graphicFrameLocks xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" noChangeAspect="1"/></wp:cNvGraphicFramePr><a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:nvPicPr><pic:cNvPr id="${docPrId}" name="${escXml(fileName)}"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="${rId}" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${cxEmu}" cy="${cyEmu}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>`;
}

function loadImage(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = reject;
    img.src = src;
  });
}

async function renderStampedJpegBytes(item, project, stampOpts = {}, includePhotoInfo = true) {
  let img = null;
  let objectUrl = null;
  try {
    if (item.blob) {
      objectUrl = URL.createObjectURL(item.blob);
      try {
        img = await loadImage(objectUrl);
      } catch (err) {
        console.warn('DOCX blob decode failed, falling back to thumbnail:', err);
        img = null;
      }
    }
    if (!img && item.thumbDataUrl) {
      img = await loadImage(item.thumbDataUrl);
    }
    if (!img) {
      throw new Error('Không đọc được dữ liệu ảnh');
    }
    const maxDim = 1800;
    const scale = Math.min(1, maxDim / Math.max(img.width || 1, img.height || 1));
    const w = Math.max(1, Math.round(img.width * scale));
    const h = Math.max(1, Math.round(img.height * scale));

    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(img, 0, 0, w, h);
    if (includePhotoInfo) {
      drawPhotoOverlay(ctx, item, project, 0, 0, w, h, stampOpts);
    }

    const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.88));
    canvas.width = 1;
    canvas.height = 1;
    return {
      bytes: new Uint8Array(await blob.arrayBuffer()),
      width: w,
      height: h
    };
  } finally {
    if (objectUrl) URL.revokeObjectURL(objectUrl);
  }
}

function dataUrlToUint8Array(dataUrl) {
  const base64 = dataUrl.split(',')[1];
  const bin = atob(base64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    bytes[i] = bin.charCodeAt(i);
  }
  return bytes;
}

function fitEmu(widthPx, heightPx, maxWidthCm, maxHeightCm) {
  const EMU_PER_CM = 360000;
  const maxW = maxWidthCm * EMU_PER_CM;
  const maxH = maxHeightCm * EMU_PER_CM;
  const ratio = Math.min(maxW / Math.max(1, widthPx), maxH / Math.max(1, heightPx));
  return {
    cx: Math.round(widthPx * ratio),
    cy: Math.round(heightPx * ratio)
  };
}

export async function generateProjectDocx(project, mediaItems, options = {}, onProgress = () => {}) {
  const {
    includeCover = true,
    includeSketch = true,
    includePhotoInfo = true,
    photosPerPage = 1,
    stampLayout = 'bottom-bar',
    stampSize = 'medium',
    stampBgTransparency = 25
  } = options;
  const stampOpts = { layout: stampLayout, size: stampSize, bgTransparency: stampBgTransparency };

  const images = mediaItems.filter((m) => m.type === 'image');
  const hasSketch = includeSketch && Boolean(project.sketchDataUrl);
  const totalWork = (includeCover ? 1 : 0) + images.length;
  let doneWork = 0;
  const tick = (label) => {
    doneWork++;
    onProgress(Math.min(1, doneWork / Math.max(1, totalWork)), label);
  };

  if (!includeCover && images.length === 0) {
    throw new Error('Không có nội dung nào được chọn để xuất báo cáo.');
  }

  const bodyParts = [];
  const mediaEntries = [];
  const relEntries = [];
  let imgCounter = 0;

  const registerImage = (bytes, ext, mime) => {
    imgCounter += 1;
    const rId = `rId${imgCounter}`;
    const fileName = `image${imgCounter}.${ext}`;
    mediaEntries.push({ name: `word/media/${fileName}`, data: bytes, mime });
    relEntries.push({ rId, fileName });
    return { rId, docPrId: imgCounter, fileName };
  };

  if (includeCover) {
    bodyParts.push(wParagraph('BÁO CÁO HIỆN TRƯỜNG DỰ ÁN', { bold: true, sizeHalfPt: 34, color: '0F172A', spaceAfter: 60 }));
    bodyParts.push(wParagraph(project.name || 'Dự án không tên', { bold: true, sizeHalfPt: 28, color: '1D4ED8', spaceAfter: 180 }));

    bodyParts.push(
      wInfoTable([
        ['Tên dự án', project.name || '—'],
        ['Địa điểm', project.location || 'Chưa cập nhật'],
        ['Tọa độ GPS', GPSManager.formatCoords(project.lat, project.lng, project.accuracy)],
        ['Ngày xuất báo cáo', `${formatDateOnly(Date.now())}   |   Số ảnh: ${images.length} ảnh`]
      ])
    );

    bodyParts.push(wParagraph('GHI CHÚ HIỆN TRƯỜNG', { bold: true, sizeHalfPt: 24, color: '0F172A', spaceBefore: 220, spaceAfter: 80 }));
    const noteText = (project.notes || '').trim() || 'Không có ghi chú.';
    for (const line of noteText.split(/\r?\n/)) {
      bodyParts.push(wParagraph(line || ' ', { sizeHalfPt: 21, color: '1E293B', spaceAfter: 60 }));
    }

    if (hasSketch) {
      bodyParts.push(wParagraph('SƠ ĐỒ VẼ TAY NHÀ / ĐẤT', { bold: true, sizeHalfPt: 24, color: '0F172A', spaceBefore: 200, spaceAfter: 80 }));
      try {
        const sketchImg = await loadImage(project.sketchDataUrl);
        const sketchBytes = dataUrlToUint8Array(project.sketchDataUrl);
        const ref = registerImage(sketchBytes, 'png', 'image/png');
        const { cx, cy } = fitEmu(sketchImg.width || 1200, sketchImg.height || 840, 16.5, 11.2);
        bodyParts.push(wDrawingParagraph(ref.rId, ref.docPrId, ref.fileName, cx, cy, 120));
      } catch (err) {
        console.warn('Sketch DOCX embed error:', err);
      }
    }

    tick('Đang tạo trang thông tin & sơ đồ...');
    if (images.length > 0) {
      bodyParts.push(wPageBreak());
    }
  }

  if (photosPerPage === 4 || photosPerPage === 8) {
    const perPage = photosPerPage;
    const maxW = 8.0;
    const maxH = photosPerPage === 8 ? 4.8 : 10.4;

    for (let pStart = 0; pStart < images.length; pStart += perPage) {
      if (pStart > 0) bodyParts.push(wPageBreak());
      const pageItems = images.slice(pStart, pStart + perPage);
      const rowXmls = [];

      for (let r = 0; r < pageItems.length; r += 2) {
        const pair = [pageItems[r], pageItems[r + 1]];
        const cells = [];

        for (let c = 0; c < 2; c++) {
          const item = pair[c];
          const globalIdx = pStart + r + c;
          if (!item) {
            cells.push(`<w:tc><w:tcPr><w:tcW w:w="4819" w:type="dxa"/></w:tcPr>${wParagraph(' ', { spaceAfter: 0 })}</w:tc>`);
            continue;
          }
          let inner = wParagraph(`ẢNH #${globalIdx + 1}`, {
            bold: true,
            sizeHalfPt: photosPerPage === 8 ? 18 : 20,
            color: '1D4ED8',
            spaceBefore: 0,
            spaceAfter: 30
          });
          try {
            const { bytes, width, height } = await renderStampedJpegBytes(item, project, stampOpts, includePhotoInfo);
            const ref = registerImage(bytes, 'jpg', 'image/jpeg');
            const { cx, cy } = fitEmu(width, height, maxW, maxH);
            inner += wDrawingParagraph(ref.rId, ref.docPrId, ref.fileName, cx, cy, 40);
          } catch (err) {
            console.warn('Image DOCX grid embed error:', err);
          }
          cells.push(`<w:tc><w:tcPr><w:tcW w:w="4819" w:type="dxa"/></w:tcPr>${inner}</w:tc>`);
          tick(`Đang chèn ảnh ${globalIdx + 1}/${images.length}...`);
        }
        rowXmls.push(`<w:tr>${cells.join('')}</w:tr>`);
      }

      bodyParts.push(`<w:tbl>
        <w:tblPr>
          <w:tblW w:w="9638" w:type="dxa"/>
          <w:tblBorders>
            <w:top w:val="none"/><w:left w:val="none"/><w:bottom w:val="none"/><w:right w:val="none"/>
            <w:insideH w:val="none"/><w:insideV w:val="none"/>
          </w:tblBorders>
          <w:tblCellMar><w:top w:w="40" w:type="dxa"/><w:left w:w="60" w:type="dxa"/><w:bottom w:w="40" w:type="dxa"/><w:right w:w="60" w:type="dxa"/></w:tblCellMar>
        </w:tblPr>
        <w:tblGrid><w:gridCol w:w="4819"/><w:gridCol w:w="4819"/></w:tblGrid>
        ${rowXmls.join('')}
      </w:tbl>`);
    }
  } else {
    for (let i = 0; i < images.length; i++) {
      const item = images[i];
      if (photosPerPage === 2 && i > 0 && i % 2 === 0) {
        bodyParts.push(wPageBreak());
      } else if (photosPerPage === 1 && i > 0) {
        bodyParts.push(wPageBreak());
      }

      bodyParts.push(
        wParagraph(`ẢNH HIỆN TRƯỜNG #${i + 1}`, {
          bold: true,
          sizeHalfPt: 22,
          color: '1D4ED8',
          spaceBefore: photosPerPage === 2 && i % 2 === 1 ? 140 : 0,
          spaceAfter: 60
        })
      );

      try {
        const { bytes, width, height } = await renderStampedJpegBytes(item, project, stampOpts, includePhotoInfo);
        const ref = registerImage(bytes, 'jpg', 'image/jpeg');
        const maxH = photosPerPage === 2 ? 10.6 : 22.5;
        const { cx, cy } = fitEmu(width, height, 16.6, maxH);
        bodyParts.push(wDrawingParagraph(ref.rId, ref.docPrId, ref.fileName, cx, cy, 80));
      } catch (err) {
        console.warn('Image DOCX embed error:', err);
      }

      tick(`Đang chèn ảnh ${i + 1}/${images.length}...`);
    }
  }

  onProgress(1, 'Đang đóng gói file Word (.docx)...');

  const contentTypesXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/contenttypes">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Default Extension="png" ContentType="image/png"/>
  <Default Extension="jpg" ContentType="image/jpeg"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
</Types>`;

  const rootRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`;

  const docRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
${relEntries
  .map(
    (r) =>
      `  <Relationship Id="${r.rId}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/${r.fileName}"/>`
  )
  .join('\n')}
</Relationships>`;

  const documentXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <w:body>
    ${bodyParts.join('\n    ')}
    <w:sectPr>
      <w:pgSz w:w="11906" w:h="16838"/>
      <w:pgMar w:top="1134" w:right="1134" w:bottom="1134" w:left="1134" w:header="708" w:footer="708" w:gutter="0"/>
    </w:sectPr>
  </w:body>
</w:document>`;

  return buildZipBlob([
    { name: '[Content_Types].xml', data: contentTypesXml },
    { name: '_rels/.rels', data: rootRelsXml },
    { name: 'word/_rels/document.xml.rels', data: docRelsXml },
    { name: 'word/document.xml', data: documentXml },
    ...mediaEntries.map((m) => ({ name: m.name, data: m.data }))
  ]);
}
