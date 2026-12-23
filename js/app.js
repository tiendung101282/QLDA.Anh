import {
  uid,
  getAllProjects,
  saveProjectOrder,
  getProject,
  saveProject,
  deleteProject,
  getMediaByProject,
  getMediaCountsByProject,
  saveMedia,
  saveMediaNote,
  saveProjectMediaOrder,
  updateMedia,
  deleteMedia,
  getSetting,
  setSetting,
  getAllMedia,
  getAllSettings,
  importBackupRecords
} from './db.js';
import { GPSManager } from './gps.js';
import { SketchPad } from './sketch.js';
import {
  processCapturedFile,
  LiveCameraController,
  OrientationWatcher,
  rotateImageBlob
} from './camera.js';
import {
  createStampedPhotoFile,
  DEFAULT_STAMP_SETTINGS,
  getStampLayoutMeta,
  renderStampPreviewCanvas
} from './stamp.js';
import { extractMediaMetadataFromFile } from './exif.js';
import { createBackupFile, parseBackupJsonText } from './backup.js';
import { generateProjectPdf } from './pdf.js';
import { generateProjectDocx } from './docx.js';
import { attachLongPressReorder } from './drag_reorder.js';

const gps = new GPSManager();

const state = {
  projects: [],
  mediaCounts: {},
  projReorderMode: false,
  projReorderDirty: false,
  projReorderPickIndex: -1,
  projOrderQueue: Promise.resolve(),
  currentProject: null,
  currentMedia: [],
  mediaFilter: 'all',
  selectMode: false,
  reorderMode: false,
  reorderDirty: false,
  reorderPickIndex: -1,
  orderSaveQueue: Promise.resolve(),
  selectedIds: new Set(),
  activeViewerItem: null,
  activeViewerUrl: null,
  viewerList: [],
  viewerIndex: 0,
  pdfBlobUrl: null,
  pdfFile: null,
  pdfSubsetIds: null,
  exportFormat: 'pdf',
  saveMode: 'stamped',
  saveZaloVariant: 'stamped',
  saveSubsetIds: null,
  bulkSaveFiles: [],
  backupFile: null,
  backupBlobUrl: null,
  settings: {
    autoSharePhoto: false,
    autoGeocode: true,
    stampLayout: DEFAULT_STAMP_SETTINGS.layout,
    stampSize: DEFAULT_STAMP_SETTINGS.size,
    stampBgTransparency: DEFAULT_STAMP_SETTINGS.bgTransparency
  },
  camMode: 'photo', // photo | video
  camRatio: 'full', // full | 4:3 | 16:9 | 1:1
  camOrientMode: 'auto', // auto | portrait | landscape
  isRecording: false,
  recStartAt: 0,
  recTimerId: null,
  camSessionCount: 0,
  camLastItem: null
};

// DOM helpers
const $ = (id) => document.getElementById(id);
const qsa = (sel) => Array.from(document.querySelectorAll(sel));

let toastTimer = null;
function showToast(msg, duration = 3000) {
  const el = $('toast');
  el.textContent = msg;
  el.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.add('hidden'), duration);
}

function formatDateShort(ts) {
  if (!ts) return '';
  const d = new Date(ts);
  const pad = (n) => String(n).padStart(2, '0');
  return `${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear()} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function formatDuration(sec) {
  if (!sec || !Number.isFinite(sec)) return '0:00';
  const s = Math.round(sec);
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${m}:${String(r).padStart(2, '0')}`;
}

function sanitizeFilename(name) {
  return (name || 'du-an')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-zA-Z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .toLowerCase() || 'du-an';
}

// Modals
function openModal(id) {
  $(id).classList.remove('hidden');
}
function closeModal(id) {
  $(id).classList.add('hidden');
  if (id === 'modal-media') {
    const vid = $('viewer-video');
    vid.pause();
    vid.removeAttribute('src');
    if (state.activeViewerUrl) {
      URL.revokeObjectURL(state.activeViewerUrl);
      state.activeViewerUrl = null;
    }
    state.activeViewerItem = null;
  }
  if (id === 'modal-live-cam') {
    const capturedCount = state.camSessionCount;
    stopLiveCamera();
    if (capturedCount > 0 && state.currentProject) {
      switchProjectTab('media');
    }
  }
}

qsa('[data-close]').forEach((el) => {
  el.addEventListener('click', () => closeModal(el.dataset.close));
});

// ==================== GPS UI SYNC ====================
gps.onChange(({ status, position, errorMsg }) => {
  const globalPill = $('gps-global-pill');
  const dot = $('gps-dot');
  const liveText = $('gps-live-text');
  const capGps = $('cap-gps-text');
  const camHudGps = $('cam-hud-gps');

  if (status === 'ready' && position) {
    const formatted = GPSManager.formatCoords(position.lat, position.lng, position.accuracy);
    globalPill.textContent = `GPS: ${formatted}`;
    dot.className = 'status-dot ready';
    liveText.textContent = formatted;
    capGps.textContent = formatted;
    camHudGps.textContent = `GPS: ${formatted}`;
  } else if (status === 'locating') {
    globalPill.textContent = 'Đang dò tín hiệu GPS...';
    dot.className = 'status-dot';
    liveText.textContent = position
      ? GPSManager.formatCoords(position.lat, position.lng, position.accuracy)
      : 'Đang lấy tọa độ GPS...';
  } else if (status === 'error' || status === 'unsupported') {
    globalPill.textContent = errorMsg || 'Không có GPS';
    dot.className = 'status-dot error';
    liveText.textContent = errorMsg || 'Không lấy được GPS';
    capGps.textContent = errorMsg || 'Chưa có tọa độ';
    camHudGps.textContent = errorMsg || 'Không có GPS';
  }
});

// ==================== PROJECT LIST ====================
async function loadProjectsView() {
  await state.projOrderQueue;
  state.projects = await getAllProjects();
  state.mediaCounts = await getMediaCountsByProject();
  renderProjectsList();
}

function queueSaveProjectOrder() {
  const orderedIds = state.projects.map((p) => p.id);
  state.projOrderQueue = state.projOrderQueue
    .then(() => saveProjectOrder(orderedIds))
    .catch((err) => {
      console.error('Save project order failed:', err);
      showToast('Không lưu được thứ tự dự án');
    });
  return state.projOrderQueue;
}

async function setProjectReorderMode(enabled) {
  state.projReorderMode = enabled;
  state.projReorderPickIndex = -1;
  if (enabled) {
    state.projReorderDirty = false;
    if ($('input-search-projects').value.trim()) {
      $('input-search-projects').value = '';
    }
  }
  $('btn-toggle-proj-reorder').classList.toggle('active', enabled);
  $('btn-toggle-proj-reorder').textContent = enabled ? '✓ Xong' : '⇅ Sắp xếp';
  $('proj-reorder-bar').classList.toggle('hidden', !enabled);
  $('proj-reorder-hint').textContent = 'Nhấn giữ để kéo thả, bấm ▲ ▼ hoặc chạm 2 dự án';
  renderProjectsList();

  if (!enabled && state.projReorderDirty) {
    state.projReorderDirty = false;
    await queueSaveProjectOrder();
    showToast('✓ Đã lưu thứ tự dự án');
  }
}

function moveProjectItem(fromIdx, toIdx, showSavedToast = false) {
  if (
    fromIdx < 0 ||
    toIdx < 0 ||
    fromIdx >= state.projects.length ||
    toIdx >= state.projects.length ||
    fromIdx === toIdx
  ) {
    return;
  }
  const [moved] = state.projects.splice(fromIdx, 1);
  state.projects.splice(toIdx, 0, moved);
  state.projReorderPickIndex = -1;
  state.projReorderDirty = state.projReorderMode;
  $('proj-reorder-hint').textContent = 'Nhấn giữ để kéo thả, bấm ▲ ▼ hoặc chạm 2 dự án';
  renderProjectsList();
  queueSaveProjectOrder();
  if (showSavedToast) {
    showToast('✓ Đã đổi thứ tự dự án');
  }
}

$('btn-toggle-proj-reorder').addEventListener('click', () => setProjectReorderMode(!state.projReorderMode));
$('btn-proj-reorder-done').addEventListener('click', () => setProjectReorderMode(false));
$('btn-proj-reset-order').addEventListener('click', async () => {
  state.projReorderPickIndex = -1;
  state.projReorderDirty = false;
  await saveProjectOrder(null);
  state.projects = await getAllProjects();
  renderProjectsList();
  showToast('Đã sắp xếp theo thời gian tạo dự án');
});

function renderProjectsList() {
  const query = ($('input-search-projects').value || '').trim().toLowerCase();
  const filtered = state.projects.filter((p) => {
    if (!query) return true;
    return (
      (p.name || '').toLowerCase().includes(query) ||
      (p.location || '').toLowerCase().includes(query)
    );
  });

  const subbar = $('projects-subbar');
  subbar.classList.toggle('hidden', state.projects.length === 0);
  $('proj-count-label').textContent = `${state.projects.length} dự án`;
  $('btn-toggle-proj-reorder').classList.toggle('hidden', state.projects.length < 2);

  const listEl = $('projects-list');
  const emptyEl = $('projects-empty');
  listEl.innerHTML = '';

  if (filtered.length === 0) {
    emptyEl.classList.remove('hidden');
    return;
  }
  emptyEl.classList.add('hidden');

  for (let idx = 0; idx < filtered.length; idx++) {
    const p = filtered[idx];
    const counts = state.mediaCounts[p.id] || { total: 0, images: 0, videos: 0, coverThumb: null };
    const card = document.createElement('article');
    card.className = 'project-card';
    if (state.projReorderMode && state.projReorderPickIndex === idx) {
      card.classList.add('reorder-picked');
    }

    card.addEventListener('click', () => {
      if (state.projReorderMode) {
        if (state.projReorderPickIndex === -1) {
          state.projReorderPickIndex = idx;
          $('proj-reorder-hint').textContent = `Đang chọn #${idx + 1} (${p.name}) — chạm dự án muốn chuyển tới`;
          renderProjectsList();
        } else if (state.projReorderPickIndex === idx) {
          state.projReorderPickIndex = -1;
          $('proj-reorder-hint').textContent = 'Nhấn giữ để kéo thả, bấm ▲ ▼ hoặc chạm 2 dự án';
          renderProjectsList();
        } else {
          moveProjectItem(state.projReorderPickIndex, idx);
        }
      } else {
        openProject(p.id);
      }
    });

    const thumb = document.createElement('div');
    thumb.className = 'project-thumb';
    if (counts.coverThumb) {
      const img = document.createElement('img');
      img.src = counts.coverThumb;
      img.alt = p.name;
      img.draggable = false;
      thumb.appendChild(img);
    } else if (p.sketchDataUrl) {
      const img = document.createElement('img');
      img.src = p.sketchDataUrl;
      img.alt = 'Sơ đồ';
      img.draggable = false;
      thumb.appendChild(img);
    } else {
      thumb.textContent = '🏗️';
    }

    const info = document.createElement('div');
    info.className = 'project-card-info';

    const title = document.createElement('h3');
    title.className = 'project-card-title';
    title.textContent = state.projReorderMode ? `#${idx + 1}  ${p.name}` : p.name;

    const loc = document.createElement('p');
    loc.className = 'project-card-meta';
    loc.textContent = p.location || 'Chưa cập nhật địa điểm';

    const badges = document.createElement('div');
    badges.className = 'project-card-badges';

    const b1 = document.createElement('span');
    b1.className = 'badge';
    b1.textContent = `${counts.images} ảnh • ${counts.videos} video`;
    badges.appendChild(b1);

    if (typeof p.lat === 'number' && typeof p.lng === 'number') {
      const b2 = document.createElement('span');
      b2.className = 'badge gray';
      b2.textContent = `📍 ${p.lat.toFixed(4)}, ${p.lng.toFixed(4)}`;
      badges.appendChild(b2);
    }

    const b3 = document.createElement('span');
    b3.className = 'badge gray';
    b3.textContent = formatDateShort(p.createdAt || p.updatedAt);
    badges.appendChild(b3);

    info.append(title, loc, badges);

    if (state.projReorderMode) {
      const ctrlWrap = document.createElement('div');
      ctrlWrap.className = 'proj-reorder-controls';

      const upBtn = document.createElement('button');
      upBtn.type = 'button';
      upBtn.className = 'proj-move-btn';
      upBtn.textContent = '▲';
      upBtn.disabled = idx === 0;
      upBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        moveProjectItem(idx, idx - 1);
      });

      const downBtn = document.createElement('button');
      downBtn.type = 'button';
      downBtn.className = 'proj-move-btn';
      downBtn.textContent = '▼';
      downBtn.disabled = idx === filtered.length - 1;
      downBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        moveProjectItem(idx, idx + 1);
      });

      ctrlWrap.append(upBtn, downBtn);
      card.append(thumb, info, ctrlWrap);
    } else {
      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'project-delete-btn';
      delBtn.title = 'Xóa dự án';
      delBtn.setAttribute('aria-label', `Xóa dự án ${p.name}`);
      delBtn.innerHTML = `<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2"><polyline points="3 6 5 6 21 6"></polyline><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"></path><path d="M10 11v6"></path><path d="M14 11v6"></path><path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"></path></svg>`;
      delBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        confirmAndDeleteProject(p.id, p.name);
      });

      card.append(thumb, info, delBtn);
    }
    listEl.appendChild(card);
  }
}

$('input-search-projects').addEventListener('input', () => {
  if (state.projReorderMode && $('input-search-projects').value.trim()) {
    setProjectReorderMode(false);
    return;
  }
  renderProjectsList();
});

// ==================== CREATE / EDIT PROJECT MODAL ====================
async function openProjectForm(existing = null) {
  $('modal-project-title').textContent = existing ? 'Sửa thông tin dự án' : 'Tạo dự án mới';
  $('proj-form-id').value = existing ? existing.id : '';
  $('proj-form-name').value = existing ? existing.name : '';
  $('proj-form-location').value = existing ? existing.location || '' : '';
  $('proj-form-lat').value = existing && typeof existing.lat === 'number' ? existing.lat : '';
  $('proj-form-lng').value = existing && typeof existing.lng === 'number' ? existing.lng : '';

  if (existing) {
    $('btn-delete-project').classList.remove('hidden');
  } else {
    $('btn-delete-project').classList.add('hidden');
    if (gps.latest) {
      $('proj-form-lat').value = gps.latest.lat.toFixed(6);
      $('proj-form-lng').value = gps.latest.lng.toFixed(6);
      if (state.settings.autoGeocode) {
        gps.reverseGeocode(gps.latest.lat, gps.latest.lng).then((addr) => {
          if (addr && !$('proj-form-location').value.trim()) {
            $('proj-form-location').value = addr;
          }
        });
      }
    }
  }
  openModal('modal-project');
  setTimeout(() => $('proj-form-name').focus(), 120);
}

$('btn-new-project').addEventListener('click', () => openProjectForm(null));
$('btn-empty-new-project').addEventListener('click', () => openProjectForm(null));
$('btn-edit-project').addEventListener('click', () => {
  if (state.currentProject) openProjectForm(state.currentProject);
});

$('btn-autofill-location').addEventListener('click', async () => {
  showToast('Đang lấy vị trí GPS...');
  const pos = await gps.refreshOnce();
  if (!pos) {
    showToast('Không bắt được GPS. Kiểm tra quyền Vị trí trên iPhone.');
    return;
  }
  $('proj-form-lat').value = pos.lat.toFixed(6);
  $('proj-form-lng').value = pos.lng.toFixed(6);
  const addr = await gps.reverseGeocode(pos.lat, pos.lng);
  if (addr) {
    $('proj-form-location').value = addr;
    showToast('Đã cập nhật địa điểm từ GPS');
  } else {
    showToast('Đã lấy tọa độ GPS (chưa có mạng để dịch tên đường)');
  }
});

$('form-project').addEventListener('submit', async (e) => {
  e.preventDefault();
  const id = $('proj-form-id').value || uid('proj');
  const name = $('proj-form-name').value.trim();
  if (!name) return;

  const latVal = parseFloat($('proj-form-lat').value);
  const lngVal = parseFloat($('proj-form-lng').value);
  const existing = $('proj-form-id').value ? await getProject(id) : null;

  const saved = await saveProject({
    ...(existing || {}),
    id,
    name,
    location: $('proj-form-location').value.trim(),
    lat: Number.isFinite(latVal) ? latVal : null,
    lng: Number.isFinite(lngVal) ? lngVal : null,
    accuracy: gps.latest ? gps.latest.accuracy : (existing ? existing.accuracy : null)
  });

  closeModal('modal-project');
  await loadProjectsView();
  if (state.currentProject && state.currentProject.id === saved.id) {
    state.currentProject = saved;
    syncProjectHeaderUI();
  } else if (!existing) {
    await openProject(saved.id);
  }
  showToast(existing ? 'Đã cập nhật dự án' : 'Đã tạo dự án mới');
});

async function confirmAndDeleteProject(id, name = '') {
  if (!id) return false;
  const label = name ? `"${name}"` : 'này';
  if (!window.confirm(`Xóa dự án ${label} cùng toàn bộ ảnh, video, ghi chú và sơ đồ bên trong?`)) {
    return false;
  }
  await deleteProject(id);
  if (state.currentProject && state.currentProject.id === id) {
    state.currentProject = null;
    switchMainView('projects');
  }
  await loadProjectsView();
  showToast('Đã xóa dự án');
  return true;
}

$('btn-delete-project').addEventListener('click', async () => {
  const id = $('proj-form-id').value;
  const name = $('proj-form-name').value.trim();
  const ok = await confirmAndDeleteProject(id, name);
  if (ok) closeModal('modal-project');
});

// ==================== PROJECT DETAIL VIEW ====================
function switchMainView(name) {
  $('view-projects').classList.toggle('active', name === 'projects');
  $('view-project').classList.toggle('active', name === 'project');
}

function switchProjectTab(tabName) {
  qsa('.tab-panel').forEach((p) => p.classList.remove('active'));
  $(`tab-${tabName}`).classList.add('active');
  qsa('.bottom-nav .nav-item').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.tab === tabName);
  });
  if (tabName === 'notes') {
    requestAnimationFrame(() => sketchPad.fitSheetToViewport());
  }
}

qsa('.bottom-nav .nav-item').forEach((btn) => {
  btn.addEventListener('click', () => switchProjectTab(btn.dataset.tab));
});

function syncProjectHeaderUI() {
  const p = state.currentProject;
  if (!p) return;
  $('proj-title-display').textContent = p.name;
  $('proj-location-display').textContent = p.location || 'Chưa có địa điểm';
  $('cap-proj-name').textContent = p.name;
  $('cap-loc-text').textContent = p.location || 'Tự động theo GPS';
  $('cam-hud-proj').textContent = p.name;
}

async function openProject(projectId) {
  const proj = await getProject(projectId);
  if (!proj) return;
  state.currentProject = proj;
  state.selectMode = false;
  state.reorderMode = false;
  state.reorderPickIndex = -1;
  state.selectedIds.clear();
  state.mediaFilter = 'all';
  $('selection-bar').classList.add('hidden');
  $('reorder-bar').classList.add('hidden');
  $('btn-toggle-select').textContent = 'Chọn nhiều';
  $('btn-toggle-reorder').textContent = '⇅ Sắp xếp';
  $('btn-toggle-reorder').classList.remove('active');

  syncProjectHeaderUI();
  $('input-project-notes').value = proj.notes || '';
  $('notes-save-status').textContent = 'Đã lưu';

  // Load sketch
  const hasGrid = proj.sketchHasGrid !== false;
  sketchPad.gridEnabled = hasGrid;
  qsa('.btn-grid-any').forEach((b) => b.classList.toggle('active', hasGrid));
  $('sketch-sheet').classList.toggle('has-grid', hasGrid);
  await sketchPad.loadFromDataUrl(proj.sketchInkDataUrl || proj.sketchDataUrl || null);

  state.currentMedia = await getMediaByProject(projectId);
  renderMediaGrid();
  switchProjectTab('media');
  switchMainView('project');
  gps.startWatch();
}

async function flushPendingProjectEdits() {
  if (!state.currentProject) return;
  await state.orderSaveQueue;
  let dirty = false;
  if (notesSaveTimer) {
    clearTimeout(notesSaveTimer);
    notesSaveTimer = null;
    state.currentProject.notes = $('input-project-notes').value;
    dirty = true;
  }
  if (sketchPad.pendingSymbol || sketchPad.curveState) {
    sketchPad._cancelPendingCurve();
    sketchPad.commitPendingSymbol();
  }
  if (sketchSaveTimer) {
    clearTimeout(sketchSaveTimer);
    sketchSaveTimer = null;
    state.currentProject.sketchInkDataUrl = sketchPad.exportInkDataUrl();
    state.currentProject.sketchDataUrl = sketchPad.isBlank()
      ? null
      : sketchPad.exportFlatDataUrl('image/png');
    state.currentProject.sketchHasGrid = sketchPad.gridEnabled;
    dirty = true;
  }
  if (dirty) {
    await saveProject(state.currentProject);
  }
}

$('btn-back-projects').addEventListener('click', async () => {
  await flushPendingProjectEdits();
  state.currentProject = null;
  switchMainView('projects');
  await loadProjectsView();
});

$('btn-refresh-gps').addEventListener('click', async () => {
  const pos = await gps.refreshOnce();
  if (pos) {
    showToast(`GPS đã cập nhật (±${pos.accuracy}m)`);
    if (state.currentProject && !state.currentProject.location && state.settings.autoGeocode) {
      const addr = await gps.reverseGeocode(pos.lat, pos.lng);
      if (addr) {
        state.currentProject.location = addr;
        state.currentProject.lat = pos.lat;
        state.currentProject.lng = pos.lng;
        state.currentProject.accuracy = pos.accuracy;
        await saveProject(state.currentProject);
        syncProjectHeaderUI();
      }
    }
  } else {
    showToast('Chưa bắt được tín hiệu GPS');
  }
});

// ==================== MEDIA GALLERY & SELECTION ====================
qsa('.filter-pills .pill').forEach((btn) => {
  btn.addEventListener('click', () => {
    state.mediaFilter = btn.dataset.filter;
    qsa('.filter-pills .pill').forEach((b) => b.classList.toggle('active', b === btn));
    renderMediaGrid();
  });
});

$('btn-toggle-select').addEventListener('click', () => {
  if (state.reorderMode) setReorderMode(false);
  state.selectMode = !state.selectMode;
  state.selectedIds.clear();
  $('btn-toggle-select').textContent = state.selectMode ? 'Hủy chọn' : 'Chọn nhiều';
  $('selection-bar').classList.toggle('hidden', !state.selectMode);
  updateSelectionCount();
  renderMediaGrid();
});

function queueSaveMediaOrder() {
  if (!state.currentProject) return Promise.resolve();
  const projId = state.currentProject.id;
  const orderedIds = state.currentMedia.map((m) => m.id);
  state.currentProject.mediaOrder = orderedIds;
  state.orderSaveQueue = state.orderSaveQueue
    .then(() => saveProjectMediaOrder(projId, orderedIds))
    .catch((err) => {
      console.error('Save order failed:', err);
      showToast('Không lưu được thứ tự ảnh');
    });
  return state.orderSaveQueue;
}

async function setReorderMode(enabled) {
  state.reorderMode = enabled;
  state.reorderPickIndex = -1;
  if (enabled) {
    state.reorderDirty = false;
    if (state.selectMode) {
      state.selectMode = false;
      state.selectedIds.clear();
      $('btn-toggle-select').textContent = 'Chọn nhiều';
      $('selection-bar').classList.add('hidden');
    }
    if (state.mediaFilter !== 'all') {
      state.mediaFilter = 'all';
      qsa('.filter-pills .pill').forEach((b) => b.classList.toggle('active', b.dataset.filter === 'all'));
    }
  }
  $('btn-toggle-reorder').classList.toggle('active', enabled);
  $('btn-toggle-reorder').textContent = enabled ? '✓ Xong' : '⇅ Sắp xếp';
  $('reorder-bar').classList.toggle('hidden', !enabled);
  $('reorder-hint').textContent = 'Nhấn giữ để kéo thả, chạm ◀ ▶ hoặc chạm 2 ảnh';
  renderMediaGrid();

  if (!enabled && state.reorderDirty) {
    state.reorderDirty = false;
    await queueSaveMediaOrder();
    showToast('✓ Đã lưu thứ tự ảnh');
  }
}

$('btn-toggle-reorder').addEventListener('click', () => setReorderMode(!state.reorderMode));
$('btn-reorder-done').addEventListener('click', () => setReorderMode(false));

function moveMediaItem(fromIdx, toIdx, showSavedToast = false) {
  if (
    fromIdx < 0 ||
    toIdx < 0 ||
    fromIdx >= state.currentMedia.length ||
    toIdx >= state.currentMedia.length ||
    fromIdx === toIdx
  ) {
    return;
  }
  const [moved] = state.currentMedia.splice(fromIdx, 1);
  state.currentMedia.splice(toIdx, 0, moved);
  state.reorderPickIndex = -1;
  state.reorderDirty = state.reorderMode;
  $('reorder-hint').textContent = 'Nhấn giữ để kéo thả, chạm ◀ ▶ hoặc chạm 2 ảnh';
  renderMediaGrid();
  queueSaveMediaOrder();
  if (showSavedToast) {
    showToast('✓ Đã đổi thứ tự ảnh');
  }
}

function updateSelectionCount() {
  $('selection-count').textContent = `Đã chọn ${state.selectedIds.size}`;
}

function getFilteredMedia() {
  return state.currentMedia.filter((m) =>
    state.mediaFilter === 'all' ? true : m.type === state.mediaFilter
  );
}

function renderMediaGrid() {
  const all = state.currentMedia;
  const imgCount = all.filter((m) => m.type === 'image').length;
  const vidCount = all.filter((m) => m.type === 'video').length;
  $('count-all').textContent = all.length;
  $('count-img').textContent = imgCount;
  $('count-vid').textContent = vidCount;
  $('cap-media-count').textContent = all.length;
  $('btn-save-all-media').classList.toggle('hidden', all.length === 0);

  const filtered = getFilteredMedia();

  const grid = $('media-grid');
  const empty = $('media-empty');
  grid.innerHTML = '';

  if (filtered.length === 0) {
    empty.classList.remove('hidden');
    return;
  }
  empty.classList.add('hidden');

  for (let idx = 0; idx < filtered.length; idx++) {
    const item = filtered[idx];
    const tile = document.createElement('div');
    tile.className = 'media-tile';
    if (state.selectMode && state.selectedIds.has(item.id)) {
      tile.classList.add('selected');
    }
    if (state.reorderMode && state.reorderPickIndex === idx) {
      tile.classList.add('reorder-picked');
    }

    if (item.thumbDataUrl) {
      const img = document.createElement('img');
      img.src = item.thumbDataUrl;
      img.alt = item.type;
      img.loading = 'lazy';
      img.draggable = false;
      tile.appendChild(img);
    }

    if (item.type === 'video') {
      const badge = document.createElement('span');
      badge.className = 'media-tile-badge';
      badge.textContent = `▶ ${formatDuration(item.duration)}`;
      tile.appendChild(badge);
    }

    if (state.reorderMode) {
      const numBadge = document.createElement('span');
      numBadge.className = 'tile-order-badge';
      numBadge.textContent = `#${idx + 1}`;
      tile.appendChild(numBadge);

      const moveBar = document.createElement('div');
      moveBar.className = 'tile-reorder-btns';

      const prevBtn = document.createElement('button');
      prevBtn.type = 'button';
      prevBtn.className = 'tile-move-btn';
      prevBtn.textContent = '◀';
      prevBtn.disabled = idx === 0;
      prevBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        moveMediaItem(idx, idx - 1);
      });

      const nextBtn = document.createElement('button');
      nextBtn.type = 'button';
      nextBtn.className = 'tile-move-btn';
      nextBtn.textContent = '▶';
      nextBtn.disabled = idx === filtered.length - 1;
      nextBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        moveMediaItem(idx, idx + 1);
      });

      moveBar.append(prevBtn, nextBtn);
      tile.appendChild(moveBar);
    } else {
      const gpsFoot = document.createElement('div');
      gpsFoot.className = 'media-tile-gps';
      gpsFoot.textContent =
        typeof item.lat === 'number'
          ? `${item.lat.toFixed(4)}, ${item.lng.toFixed(4)}`
          : formatDateShort(item.capturedAt);
      tile.appendChild(gpsFoot);
    }

    if (state.selectMode) {
      const chk = document.createElement('div');
      chk.className = 'media-tile-check';
      chk.textContent = state.selectedIds.has(item.id) ? '✓' : '';
      tile.appendChild(chk);
    }

    tile.addEventListener('click', () => {
      if (state.reorderMode) {
        if (state.reorderPickIndex === -1) {
          state.reorderPickIndex = idx;
          $('reorder-hint').textContent = `Đang chọn #${idx + 1} — chạm ảnh khác để chuyển tới`;
          renderMediaGrid();
        } else if (state.reorderPickIndex === idx) {
          state.reorderPickIndex = -1;
          $('reorder-hint').textContent = 'Nhấn giữ để kéo thả, chạm ◀ ▶ hoặc chạm 2 ảnh';
          renderMediaGrid();
        } else {
          moveMediaItem(state.reorderPickIndex, idx);
        }
      } else if (state.selectMode) {
        if (state.selectedIds.has(item.id)) state.selectedIds.delete(item.id);
        else state.selectedIds.add(item.id);
        updateSelectionCount();
        renderMediaGrid();
      } else {
        openMediaViewer(item);
      }
    });

    grid.appendChild(tile);
  }
}

// ==================== SAVE / SHARE CLEAN & STAMPED FILES ====================
async function downloadFilesSequentially(files, toastMsg) {
  for (let i = 0; i < files.length; i++) {
    const f = files[i];
    const url = URL.createObjectURL(f);
    const a = document.createElement('a');
    a.href = url;
    a.download = f.name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
    if (i < files.length - 1) {
      await new Promise((r) => setTimeout(r, 140));
    }
  }
  if (toastMsg) showToast(toastMsg);
}

async function shareOrDownloadFiles(files, shareTitle, shareToast, fallbackToast) {
  if (!files || files.length === 0) return false;
  if (navigator.canShare && navigator.canShare({ files })) {
    try {
      await navigator.share({ files, title: shareTitle });
      showToast(shareToast);
      return true;
    } catch (err) {
      if (err && err.name === 'AbortError') return false;
      console.warn('Share fallback:', err);
    }
  }

  await downloadFilesSequentially(files, fallbackToast);
  return true;
}

async function shareCleanMediaItems(items) {
  if (!items || items.length === 0) return;
  const files = items.map((item, idx) => {
    const ext = item.type === 'video' ? (item.mimeType?.includes('webm') ? 'webm' : 'mp4') : 'jpg';
    const name = item.fileName || `hien-truong-${idx + 1}.${ext}`;
    return new File([item.blob], name, { type: item.mimeType || (item.type === 'video' ? 'video/mp4' : 'image/jpeg') });
  });
  return shareOrDownloadFiles(
    files,
    'Lưu bản gốc vào Ảnh iPhone',
    'Đã mở bảng Lưu vào Ảnh iPhone',
    'Đã tải bản gốc sạch xuống thiết bị'
  );
}

// ==================== SAVE / SEND PROJECT MEDIA MODAL ====================
function syncSaveMediaModeUI() {
  qsa('.save-mode-btn').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.saveMode === state.saveMode);
  });
  qsa('.zalo-variant-btn').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.zaloVariant === state.saveZaloVariant);
  });
  $('save-zalo-options').classList.toggle('hidden', state.saveMode !== 'zalo');

  const targetItems = state.saveSubsetIds
    ? state.currentMedia.filter((m) => state.saveSubsetIds.includes(m.id))
    : state.currentMedia;
  const videoCount = targetItems.filter((m) => m.type === 'video').length;
  $('save-clean-video-row').classList.toggle(
    'hidden',
    state.saveMode !== 'clean' || videoCount === 0
  );

  const btn = $('btn-prepare-save-media');
  if (state.saveMode === 'zalo') btn.textContent = 'Chuẩn bị gửi Zalo';
  else if (state.saveMode === 'clean') btn.textContent = 'Lưu ảnh sạch vào Ảnh';
  else btn.textContent = 'Tạo & Lưu vào Ảnh';

  $('save-media-result-box').classList.add('hidden');
  $('save-media-progress-wrap').classList.add('hidden');
}

function openSaveMediaModal(subsetIds = null) {
  const targetItems = subsetIds
    ? state.currentMedia.filter((m) => subsetIds.includes(m.id))
    : state.currentMedia;

  if (!targetItems || targetItems.length === 0) {
    showToast('Chưa có ảnh hoặc video nào để lưu');
    return;
  }

  const imagesCount = targetItems.filter((m) => m.type === 'image').length;
  const videosCount = targetItems.filter((m) => m.type === 'video').length;

  state.saveSubsetIds = subsetIds;
  state.bulkSaveFiles = [];

  const projName = state.currentProject?.name || 'Dự án';
  const scopePrefix = subsetIds ? `Đã chọn ${targetItems.length} mục` : `Toàn bộ dự án ${projName}`;
  const detail = `${imagesCount} ảnh${videosCount > 0 ? ` • ${videosCount} video` : ''}`;
  $('save-media-scope').textContent = `${scopePrefix} (${detail})`;

  $('save-opt-video-label').textContent = `Kèm theo ${videosCount} video gốc`;
  $('save-opt-include-video').checked = imagesCount === 0 && videosCount > 0;

  if (imagesCount === 0 && videosCount > 0) {
    state.saveMode = 'clean';
  }
  syncSaveMediaModeUI();
  openModal('modal-save-media');
}

qsa('.save-mode-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    const mode = btn.dataset.saveMode;
    if (!mode) return;
    state.saveMode = mode;
    syncSaveMediaModeUI();
  });
});

qsa('.zalo-variant-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    const variant = btn.dataset.zaloVariant;
    if (!variant) return;
    state.saveZaloVariant = variant;
    syncSaveMediaModeUI();
  });
});

$('btn-save-all-media').addEventListener('click', () => openSaveMediaModal(null));

$('btn-batch-save-media').addEventListener('click', () => {
  const selected = state.currentMedia.filter((m) => state.selectedIds.has(m.id));
  if (selected.length === 0) {
    showToast('Hãy chọn ít nhất 1 ảnh/video');
    return;
  }
  openSaveMediaModal(selected.map((m) => m.id));
});

function buildCleanMediaFiles(items) {
  return items.map((item, i) => {
    const ext = item.type === 'video' ? (item.mimeType?.includes('webm') ? 'webm' : 'mp4') : 'jpg';
    const base = (item.fileName || `hien-truong-${i + 1}.${ext}`).replace(/\.[^.]+$/, '');
    const mime = item.mimeType || (item.type === 'video' ? 'video/mp4' : 'image/jpeg');
    return new File([item.blob], `${base}.${ext}`, { type: mime });
  });
}

$('btn-prepare-save-media').addEventListener('click', async () => {
  if (!state.currentProject) return;

  const targetItems = state.saveSubsetIds
    ? state.currentMedia.filter((m) => state.saveSubsetIds.includes(m.id))
    : state.currentMedia;

  const isZalo = state.saveMode === 'zalo';
  const useStamped =
    state.saveMode === 'stamped' || (isZalo && state.saveZaloVariant === 'stamped');
  const includeVideos =
    state.saveMode === 'clean' && $('save-opt-include-video').checked;

  const itemsToExport = targetItems.filter((m) =>
    m.type === 'image' ? true : includeVideos && m.type === 'video'
  );

  if (itemsToExport.length === 0) {
    showToast(
      useStamped
        ? 'Không có ảnh nào (chế độ gắn thông tin chỉ áp dụng cho Ảnh)'
        : 'Không có ảnh/video nào phù hợp'
    );
    return;
  }

  const isIOSDevice =
    /iPad|iPhone|iPod/.test(navigator.userAgent) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const isAndroidDevice = /Android/i.test(navigator.userAgent);

  const prepBtn = $('btn-prepare-save-media');
  prepBtn.disabled = true;
  $('save-media-progress-wrap').classList.remove('hidden');
  $('save-media-result-box').classList.add('hidden');
  $('save-media-progress-fill').style.width = '5%';
  $('save-media-progress-text').textContent = `Đang chuẩn bị 0/${itemsToExport.length}...`;

  try {
    let files;
    if (!useStamped) {
      // Synchronous file wrapping preserves user-gesture activation on iOS Safari
      files = buildCleanMediaFiles(itemsToExport);
      $('save-media-progress-fill').style.width = '100%';
      $('save-media-progress-text').textContent = `Đã chuẩn bị ${files.length}/${files.length}`;
    } else {
      const stampOpts = {
        layout: state.settings.stampLayout,
        size: state.settings.stampSize,
        bgTransparency: state.settings.stampBgTransparency
      };
      const exportOpts = isZalo ? { maxDim: 2048, quality: 0.88 } : { maxDim: 3200, quality: 0.92 };
      files = [];
      for (let i = 0; i < itemsToExport.length; i++) {
        const item = itemsToExport[i];
        files.push(await createStampedPhotoFile(item, state.currentProject, stampOpts, exportOpts));
        const pct = Math.round(((i + 1) / itemsToExport.length) * 100);
        $('save-media-progress-fill').style.width = `${pct}%`;
        $('save-media-progress-text').textContent = `Đang xử lý ${i + 1}/${itemsToExport.length}...`;
      }
    }

    state.bulkSaveFiles = files;

    const actionsEl = $('save-media-result-actions');
    actionsEl.innerHTML = '';

    const chunkSize = isZalo ? 9 : 10;
    const canShareBatch = Boolean(
      navigator.canShare && navigator.canShare({ files: files.slice(0, 1) })
    );

    if (isZalo) {
      if (canShareBatch) {
        const totalChunks = Math.ceil(files.length / chunkSize);
        for (let c = 0; c < totalChunks; c++) {
          const start = c * chunkSize;
          const chunk = files.slice(start, start + chunkSize);
          const end = start + chunk.length;

          const shareBtn = document.createElement('button');
          shareBtn.type = 'button';
          shareBtn.className = 'btn btn-primary btn-block';
          shareBtn.textContent =
            totalChunks > 1
              ? `💬 Gửi Zalo phần ${c + 1}/${totalChunks} (Ảnh ${start + 1}–${end})`
              : `💬 Mở bảng chia sẻ → Chọn Zalo (${files.length} ảnh)`;
          shareBtn.addEventListener('click', async () => {
            try {
              await navigator.share({
                files: chunk,
                title: `Gửi ảnh dự án ${state.currentProject?.name || ''}`
              });
              shareBtn.textContent = `✓ Đã mở gửi (${start + 1}–${end})`;
            } catch (err) {
              if (err && err.name === 'AbortError') return;
              showToast('Không mở được bảng chia sẻ — dùng nút Tải về máy bên dưới');
            }
          });
          actionsEl.appendChild(shareBtn);
        }
      }
      const dlBtn = document.createElement('button');
      dlBtn.type = 'button';
      dlBtn.className = canShareBatch ? 'btn btn-secondary btn-block' : 'btn btn-primary btn-block';
      dlBtn.textContent = `⬇️ Tải ảnh về máy (${files.length} file)`;
      dlBtn.addEventListener('click', async () => {
        dlBtn.disabled = true;
        await downloadFilesSequentially(files, `Đã tải ${files.length} ảnh về máy — mở Zalo để gửi`);
        dlBtn.disabled = false;
      });
      actionsEl.appendChild(dlBtn);
      $('save-media-result-msg').textContent = `✅ Đã chuẩn bị ${files.length} ảnh! Bấm nút bên dưới để chọn Zalo gửi đi:`;
    } else if (isIOSDevice && canShareBatch) {
      // On iOS Safari/PWA, Web Share -> "Save Images" is the direct path into Apple Photos (Ảnh)
      const totalChunks = Math.ceil(files.length / chunkSize);
      for (let c = 0; c < totalChunks; c++) {
        const start = c * chunkSize;
        const chunk = files.slice(start, start + chunkSize);
        const end = start + chunk.length;

        const shareBtn = document.createElement('button');
        shareBtn.type = 'button';
        shareBtn.className = 'btn btn-primary btn-block';
        shareBtn.textContent =
          totalChunks > 1
            ? `📲 Lưu vào Ảnh iPhone — Phần ${c + 1}/${totalChunks} (${start + 1}–${end})`
            : `📲 Lưu ${files.length} mục vào Ảnh iPhone`;
        shareBtn.addEventListener('click', async () => {
          try {
            await navigator.share({
              files: chunk,
              title: `Lưu vào Ảnh iPhone - ${state.currentProject?.name || ''}`
            });
            shareBtn.textContent = `✓ Đã lưu xong phần ${start + 1}–${end}`;
          } catch (err) {
            if (err && err.name === 'AbortError') return;
            showToast('Hãy chọn "Lưu hình ảnh" trong bảng chia sẻ vừa mở');
          }
        });
        actionsEl.appendChild(shareBtn);
      }

      $('save-media-result-msg').textContent =
        '✅ Sẵn sàng! Chạm nút bên dưới rồi chọn "Lưu hình ảnh" (Save Images) để lưu thẳng vào app Ảnh iPhone:';

      // Fast synchronous launch when clean mode & <= 10 items on iPhone
      if (!useStamped && totalChunks === 1) {
        try {
          await navigator.share({
            files,
            title: `Lưu vào Ảnh iPhone - ${state.currentProject?.name || ''}`
          });
          showToast('Chọn "Lưu hình ảnh" để lưu vào Ảnh iPhone');
        } catch (err) {
          if (err && err.name !== 'AbortError') {
            console.warn('Immediate iOS share deferred to button:', err);
          }
        }
      }
    } else {
      // Android Chrome & Desktop: downloading .jpg writes directly into Download/ -> Android Gallery / Photos indexes it automatically
      const dlBtn = document.createElement('button');
      dlBtn.type = 'button';
      dlBtn.className = 'btn btn-primary btn-block';
      dlBtn.textContent = `⬇️ Lưu lại ${files.length} file vào Thư viện ảnh`;
      dlBtn.addEventListener('click', async () => {
        dlBtn.disabled = true;
        await downloadFilesSequentially(
          files,
          isAndroidDevice
            ? `Đã lưu ${files.length} ảnh vào Thư viện / Tải xuống`
            : `Đã tải ${files.length} file xuống máy`
        );
        dlBtn.disabled = false;
      });
      actionsEl.appendChild(dlBtn);

      if (canShareBatch && files.length <= chunkSize) {
        const altShareBtn = document.createElement('button');
        altShareBtn.type = 'button';
        altShareBtn.className = 'btn btn-secondary btn-block';
        altShareBtn.textContent = 'Chia sẻ qua ứng dụng khác';
        altShareBtn.addEventListener('click', async () => {
          try {
            await navigator.share({ files, title: state.currentProject?.name || 'Ảnh hiện trường' });
          } catch {}
        });
        actionsEl.appendChild(altShareBtn);
      }

      await downloadFilesSequentially(files);
      $('save-media-result-msg').textContent = isAndroidDevice
        ? `✅ Đã tải ${files.length} ảnh vào máy (tự hiển thị trong Thư viện Ảnh / Google Photos).`
        : `✅ Đã tải xuống ${files.length} file về máy.`;
      showToast(isAndroidDevice ? `Đã lưu ${files.length} ảnh vào Ảnh / Tải xuống` : `Đã tải ${files.length} file`);
    }

    $('save-media-result-box').classList.remove('hidden');
  } catch (err) {
    showToast(err.message || 'Lỗi khi chuẩn bị ảnh');
  } finally {
    prepBtn.disabled = false;
  }
});

$('btn-select-all').addEventListener('click', () => {
  const filtered = state.currentMedia.filter((m) =>
    state.mediaFilter === 'all' ? true : m.type === state.mediaFilter
  );
  const allSelected = filtered.length > 0 && filtered.every((m) => state.selectedIds.has(m.id));
  if (allSelected) {
    filtered.forEach((m) => state.selectedIds.delete(m.id));
  } else {
    filtered.forEach((m) => state.selectedIds.add(m.id));
  }
  $('btn-select-all').textContent = allSelected ? 'Chọn tất cả' : 'Bỏ chọn tất cả';
  updateSelectionCount();
  renderMediaGrid();
});

$('btn-goto-media-tab').addEventListener('click', () => switchProjectTab('media'));

$('btn-batch-delete').addEventListener('click', async () => {
  if (state.selectedIds.size === 0) return;
  if (!window.confirm(`Xóa ${state.selectedIds.size} mục đã chọn?`)) return;
  for (const id of state.selectedIds) {
    await deleteMedia(id);
  }
  if (Array.isArray(state.currentProject.mediaOrder)) {
    state.currentProject.mediaOrder = state.currentProject.mediaOrder.filter((id) => !state.selectedIds.has(id));
  }
  state.selectedIds.clear();
  state.currentMedia = await getMediaByProject(state.currentProject.id);
  updateSelectionCount();
  renderMediaGrid();
  showToast('Đã xóa các mục đã chọn');
});

$('btn-batch-pdf').addEventListener('click', () => {
  if (state.selectedIds.size === 0) {
    showToast('Hãy chọn ít nhất 1 ảnh để xuất PDF');
    return;
  }
  openPdfModal(Array.from(state.selectedIds));
});

// ==================== CAPTURE FLOW (NATIVE & LIVE WEB CAM) ====================
async function resolveCaptureMetadata() {
  const proj = state.currentProject;
  let pos = gps.latest;
  if (!pos) {
    pos = await gps.refreshOnce(2200);
  }
  const lat = pos ? pos.lat : proj.lat;
  const lng = pos ? pos.lng : proj.lng;
  const accuracy = pos ? pos.accuracy : proj.accuracy;

  let location = proj.location || '';
  if (typeof lat === 'number' && typeof lng === 'number' && state.settings.autoGeocode) {
    const movedFar =
      typeof proj.lat !== 'number' ||
      Math.abs(lat - proj.lat) > 0.002 ||
      Math.abs(lng - proj.lng) > 0.002;
    if (!location || movedFar) {
      const addr = await gps.reverseGeocode(lat, lng);
      if (addr) location = addr;
    }
  }

  return { lat, lng, accuracy, location };
}

async function saveProcessedMedia(processed, noteText = '', metaOverride = null) {
  const meta = metaOverride || (await resolveCaptureMetadata());
  const item = {
    id: uid('med'),
    projectId: state.currentProject.id,
    projectName: state.currentProject.name,
    location: meta.location || '',
    lat: meta.lat ?? null,
    lng: meta.lng ?? null,
    accuracy: meta.accuracy ?? null,
    note: noteText,
    capturedAt: meta.capturedAt || Date.now(),
    ...processed
  };
  await saveMedia(item);
  if (Array.isArray(state.currentProject.mediaOrder) && !state.currentProject.mediaOrder.includes(item.id)) {
    state.currentProject.mediaOrder = [...state.currentProject.mediaOrder, item.id];
  }

  // Update project's coords if it had none yet
  if (typeof state.currentProject.lat !== 'number' && typeof meta.lat === 'number') {
    state.currentProject.lat = meta.lat;
    state.currentProject.lng = meta.lng;
    state.currentProject.accuracy = meta.accuracy;
    if (!state.currentProject.location && meta.location) {
      state.currentProject.location = meta.location;
    }
    await saveProject(state.currentProject);
    syncProjectHeaderUI();
  }

  state.currentMedia = await getMediaByProject(state.currentProject.id);
  renderMediaGrid();
  return item;
}

async function resolveImportedFileMetadata(file) {
  const isVideo =
    (file.type && file.type.startsWith('video/')) ||
    /\.(mp4|mov|m4v|webm|3gp)$/i.test(file.name || '');
  const exif = await extractMediaMetadataFromFile(file, isVideo);
  const capturedAt = exif?.capturedAt || file.lastModified || Date.now();

  if (exif && typeof exif.lat === 'number' && typeof exif.lng === 'number') {
    const location = state.settings.autoGeocode
      ? (await gps.reverseGeocode(exif.lat, exif.lng)) || ''
      : '';
    return {
      lat: exif.lat,
      lng: exif.lng,
      accuracy: exif.accuracy ?? null,
      location,
      capturedAt
    };
  }

  return {
    lat: null,
    lng: null,
    accuracy: null,
    location: '',
    capturedAt
  };
}

async function storeCapturedFiles(fileArray, stayOnCapture = false, isLibraryImport = false) {
  if (!state.currentProject || !fileArray || fileArray.length === 0) return;
  showToast(isLibraryImport ? 'Đang nhập ảnh & đọc tọa độ EXIF...' : 'Đang lưu ảnh/video & gắn tọa độ...');

  const noteText = ($('input-next-capture-note').value || '').trim();
  const savedItems = [];
  let exifGpsCount = 0;

  for (const f of fileArray) {
    const metaOverride = isLibraryImport ? await resolveImportedFileMetadata(f) : null;
    if (metaOverride && typeof metaOverride.lat === 'number') exifGpsCount += 1;
    const processed = await processCapturedFile(f);
    savedItems.push(await saveProcessedMedia(processed, noteText, metaOverride));
  }

  $('input-next-capture-note').value = '';
  if (!stayOnCapture) {
    switchProjectTab('media');
  }

  if (stayOnCapture && state.settings.autoSharePhoto && savedItems.length > 0) {
    const ok = await tryShareOrOpenViewer(savedItems);
    if (!ok) {
      showToast(`✓ Đã lưu ${savedItems.length} mục — Sẵn sàng chụp/quay tiếp`);
    }
  } else if (stayOnCapture) {
    showToast(`✓ Đã lưu ${savedItems.length} mục — Sẵn sàng chụp/quay tiếp`);
  } else if (isLibraryImport) {
    showToast(
      exifGpsCount > 0
        ? `Đã nhập ${savedItems.length} mục (${exifGpsCount} mục có GPS gốc từ ảnh)`
        : `Đã nhập ${savedItems.length} mục (ảnh chưa có dữ liệu GPS gốc)`
    );
  } else {
    showToast(`Đã lưu ${savedItems.length} mục vào dự án`);
  }
}

async function tryShareOrOpenViewer(savedItems) {
  const files = savedItems.map((item, idx) => {
    const ext = item.type === 'video' ? (item.mimeType?.includes('webm') ? 'webm' : 'mp4') : 'jpg';
    return new File([item.blob], item.fileName || `hien-truong-${idx + 1}.${ext}`, {
      type: item.mimeType || (item.type === 'video' ? 'video/mp4' : 'image/jpeg')
    });
  });

  if (navigator.canShare && navigator.canShare({ files })) {
    try {
      await navigator.share({ files, title: 'Lưu vào Ảnh iPhone' });
      return true;
    } catch (err) {
      if (err && err.name === 'AbortError') return true;
      // NotAllowedError happens on iOS when user gesture expired after file picker/async work:
      // Open viewer on the first captured item so user has 1 big button ready.
      openMediaViewer(savedItems[0]);
      showToast('Chạm "Lưu bản gốc vào Ảnh iPhone" để đưa vào Thư viện ảnh');
      return true;
    }
  }
  return false;
}

$('btn-native-photo').addEventListener('click', () => $('input-native-photo').click());
$('btn-native-video').addEventListener('click', () => $('input-native-video').click());
$('btn-import-library').addEventListener('click', () => $('input-library-files').click());

$('input-native-photo').addEventListener('change', async (e) => {
  const files = Array.from(e.target.files || []);
  e.target.value = '';
  if (files.length) await storeCapturedFiles(files, true);
});

$('input-native-video').addEventListener('change', async (e) => {
  const files = Array.from(e.target.files || []);
  e.target.value = '';
  if (files.length) await storeCapturedFiles(files, true);
});

$('input-library-files').addEventListener('change', async (e) => {
  const files = Array.from(e.target.files || []);
  e.target.value = '';
  if (files.length) await storeCapturedFiles(files, false, true);
});

// ==================== LIVE WEB CAMERA ====================
const liveCam = new LiveCameraController($('live-cam-video'));
const orientWatcher = new OrientationWatcher(() => updateCamOrientUI());

function computeCaptureRotationDeg() {
  const video = $('live-cam-video');
  const vw = video.videoWidth || 0;
  const vh = video.videoHeight || 0;
  const streamIsLandscape = vw > vh && vw > 0;

  if (state.camOrientMode === 'portrait') {
    return streamIsLandscape ? 90 : 0;
  }
  if (state.camOrientMode === 'landscape') {
    if (streamIsLandscape) return 0;
    return orientWatcher.physicalDeg === 90 || orientWatcher.physicalDeg === 270
      ? orientWatcher.physicalDeg
      : 270;
  }
  // auto mode
  if (streamIsLandscape) return 0;
  return orientWatcher.physicalDeg;
}

function updateCamOrientUI() {
  const btn = $('btn-cam-orient');
  if (!btn) return;
  const video = $('live-cam-video');
  const vw = video.videoWidth || 0;
  const vh = video.videoHeight || 0;
  const rot = computeCaptureRotationDeg();
  const effectiveLandscape = (vw > vh && (rot === 0 || rot === 180)) || (vh >= vw && (rot === 90 || rot === 270));

  btn.classList.toggle('is-landscape', effectiveLandscape);
  if (state.camOrientMode === 'portrait') {
    btn.textContent = '🔒 Dọc';
  } else if (state.camOrientMode === 'landscape') {
    btn.textContent = '🔒 Ngang';
  } else {
    btn.textContent = effectiveLandscape ? '📺 Ngang' : '📱 Dọc';
  }
}

function updateLiveCamSessionUI() {
  const count = state.camSessionCount;
  $('btn-cam-close').textContent = count > 0 ? `✓ Xong (${count})` : '✕ Đóng';
  $('cam-session-badge').textContent = `Đã lưu: ${count}`;
  if (state.camLastItem && state.camLastItem.thumbDataUrl) {
    $('cam-last-thumb').src = state.camLastItem.thumbDataUrl;
    $('cam-last-thumb-btn').classList.remove('hidden');
    $('cam-thumb-spacer').classList.add('hidden');
  } else {
    $('cam-last-thumb-btn').classList.add('hidden');
    $('cam-thumb-spacer').classList.remove('hidden');
  }
}

function flashLiveCamera() {
  const el = $('cam-flash');
  el.classList.add('active');
  setTimeout(() => el.classList.remove('active'), 110);
}

function updateCamFrameBox() {
  const stage = $('live-cam-stage');
  const box = $('cam-frame-box');
  const video = $('live-cam-video');
  if (!stage || !box || !video) return;

  const stageW = stage.clientWidth;
  const stageH = stage.clientHeight;
  if (stageW <= 0 || stageH <= 0) return;

  const vw = video.videoWidth || stageW;
  const vh = video.videoHeight || stageH;
  const ratioKey = state.camMode === 'video' ? 'full' : state.camRatio;
  const { aspect } = LiveCameraController.computeCropRect(vw, vh, ratioKey);

  let boxW = stageW;
  let boxH = boxW / aspect;
  if (boxH > stageH) {
    boxH = stageH;
    boxW = boxH * aspect;
  }
  box.style.width = `${Math.round(boxW)}px`;
  box.style.height = `${Math.round(boxH)}px`;
}

$('live-cam-video').addEventListener('loadedmetadata', () => {
  updateCamFrameBox();
  updateCamOrientUI();
});
window.addEventListener('resize', () => {
  if (!$('modal-live-cam').classList.contains('hidden')) {
    updateCamFrameBox();
  }
});

async function startLiveCamera(mode = 'photo') {
  state.camMode = mode;
  state.camSessionCount = 0;
  state.camLastItem = null;
  updateCamModeUI();
  updateLiveCamSessionUI();
  openModal('modal-live-cam');
  updateCamFrameBox();
  orientWatcher.start();
  updateCamOrientUI();
  try {
    await liveCam.start();
    updateCamFrameBox();
    updateCamOrientUI();
  } catch (err) {
    closeModal('modal-live-cam');
    showToast(err.message || 'Không mở được camera. Hãy dùng Camera gốc iPhone.');
  }
}

function stopLiveCamera() {
  clearInterval(state.recTimerId);
  state.isRecording = false;
  $('cam-rec-badge').classList.add('hidden');
  $('btn-cam-shutter').classList.remove('recording');
  orientWatcher.stop();
  liveCam.stop();
}

function updateCamModeUI() {
  $('cam-mode-photo').classList.toggle('active', state.camMode === 'photo');
  $('cam-mode-video').classList.toggle('active', state.camMode === 'video');
  $('btn-cam-shutter').classList.toggle('video-mode', state.camMode === 'video');
  $('cam-ratio-bar').classList.toggle('hidden', state.camMode === 'video');
  $('btn-cam-orient').classList.toggle('hidden', state.camMode === 'video');
  updateCamFrameBox();
}

$('btn-cam-orient').addEventListener('click', () => {
  const order = ['auto', 'portrait', 'landscape'];
  const next = order[(order.indexOf(state.camOrientMode) + 1) % order.length];
  state.camOrientMode = next;
  updateCamOrientUI();
  const labels = {
    auto: 'Chiều ảnh: Tự động theo tư thế cầm máy',
    portrait: 'Chiều ảnh: Khóa chiều Dọc',
    landscape: 'Chiều ảnh: Khóa chiều Ngang'
  };
  showToast(labels[next]);
});

qsa('.cam-ratio-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    state.camRatio = btn.dataset.ratio || 'full';
    qsa('.cam-ratio-btn').forEach((b) => b.classList.toggle('active', b === btn));
    updateCamFrameBox();
  });
});

$('btn-live-web-cam').addEventListener('click', async () => {
  // Request iOS Motion permission right inside user tap gesture before opening camera
  await orientWatcher.requestPermission();
  startLiveCamera('photo');
});
$('btn-cam-close').addEventListener('click', () => closeModal('modal-live-cam'));
$('btn-cam-flip').addEventListener('click', async () => {
  if (state.isRecording) return;
  try {
    await liveCam.toggleFacing();
  } catch (err) {
    showToast('Không đổi được camera');
  }
});

$('cam-mode-photo').addEventListener('click', () => {
  if (state.isRecording || state.camMode === 'photo') return;
  state.camMode = 'photo';
  updateCamModeUI();
});

$('cam-mode-video').addEventListener('click', () => {
  if (state.isRecording || state.camMode === 'video') return;
  state.camMode = 'video';
  updateCamModeUI();
});

$('cam-last-thumb-btn').addEventListener('click', () => {
  const last = state.camLastItem;
  if (!last || state.isRecording) return;
  closeModal('modal-live-cam');
  openMediaViewer(last);
});

$('btn-cam-shutter').addEventListener('click', async () => {
  if (!state.currentProject) return;

  if (state.camMode === 'photo') {
    flashLiveCamera();
    const noteText = ($('input-next-capture-note').value || '').trim();
    const rotateDeg = computeCaptureRotationDeg();
    const processed = await liveCam.snapCleanPhoto(state.camRatio, rotateDeg);
    state.camSessionCount += 1;
    state.camLastItem = { ...processed };
    updateLiveCamSessionUI();

    const saved = await saveProcessedMedia(processed, noteText);
    state.camLastItem = saved;
    updateLiveCamSessionUI();
    showToast(`✓ Đã chụp ảnh #${state.camSessionCount} — Chạm tiếp để chụp`);
    return;
  }

  // Video mode
  if (!state.isRecording) {
    try {
      await liveCam.startVideoRecording();
      state.isRecording = true;
      state.recStartAt = Date.now();
      $('btn-cam-shutter').classList.add('recording');
      $('cam-rec-badge').classList.remove('hidden');
      $('cam-rec-timer').textContent = '00:00';
      state.recTimerId = setInterval(() => {
        const sec = Math.floor((Date.now() - state.recStartAt) / 1000);
        const m = String(Math.floor(sec / 60)).padStart(2, '0');
        const s = String(sec % 60).padStart(2, '0');
        $('cam-rec-timer').textContent = `${m}:${s}`;
      }, 400);
    } catch (err) {
      showToast(err.message);
    }
  } else {
    clearInterval(state.recTimerId);
    state.isRecording = false;
    $('btn-cam-shutter').classList.remove('recording');
    $('cam-rec-badge').classList.add('hidden');
    const noteText = ($('input-next-capture-note').value || '').trim();
    const processed = await liveCam.stopVideoRecording();
    state.camSessionCount += 1;
    state.camLastItem = { ...processed };
    updateLiveCamSessionUI();

    const saved = await saveProcessedMedia(processed, noteText);
    state.camLastItem = saved;
    updateLiveCamSessionUI();
    showToast(`✓ Đã lưu video #${state.camSessionCount} — Sẵn sàng quay tiếp`);
  }
});

// ==================== MEDIA DETAIL VIEWER (ZOOM + SWIPE + EDIT SHEET) ====================
const viewerZoom = {
  scale: 1,
  panX: 0,
  panY: 0,
  swipeDx: 0,
  pointers: new Map(),
  isPinching: false,
  isPanning: false,
  isSwiping: false,
  startX: 0,
  startY: 0,
  lastX: 0,
  lastY: 0,
  pinchStartDist: 0,
  pinchStartScale: 1,
  pinchStartPanX: 0,
  pinchStartPanY: 0,
  pinchStartMidX: 0,
  pinchStartMidY: 0,
  lastTapAt: 0,
  lastTapX: 0,
  lastTapY: 0
};

function applyViewerTransform(animate = false) {
  const wrap = $('viewer-zoom-wrap');
  wrap.style.transition = animate ? 'transform 0.18s ease-out' : 'none';
  if (viewerZoom.scale <= 1.01) {
    wrap.style.transform = `translate3d(${viewerZoom.swipeDx}px, 0, 0) scale(1)`;
  } else {
    wrap.style.transform = `translate3d(${viewerZoom.panX}px, ${viewerZoom.panY}px, 0) scale(${viewerZoom.scale})`;
  }
  const zoomed = viewerZoom.scale > 1.03;
  const resetBtn = $('btn-viewer-zoom-reset');
  resetBtn.classList.toggle('hidden', !zoomed);
  if (zoomed) {
    resetBtn.textContent = `${Math.round(viewerZoom.scale * 100)}%`;
  }
  updateViewerNavArrows();
}

function clampViewerPan() {
  if (viewerZoom.scale <= 1.01) {
    viewerZoom.scale = 1;
    viewerZoom.panX = 0;
    viewerZoom.panY = 0;
    return;
  }
  const stage = $('viewer-stage');
  const maxX = Math.max(0, (stage.clientWidth * (viewerZoom.scale - 1)) / 2);
  const maxY = Math.max(0, (stage.clientHeight * (viewerZoom.scale - 1)) / 2);
  viewerZoom.panX = Math.max(-maxX, Math.min(maxX, viewerZoom.panX));
  viewerZoom.panY = Math.max(-maxY, Math.min(maxY, viewerZoom.panY));
}

function resetViewerZoom(animate = false) {
  viewerZoom.scale = 1;
  viewerZoom.panX = 0;
  viewerZoom.panY = 0;
  viewerZoom.swipeDx = 0;
  viewerZoom.pointers.clear();
  viewerZoom.isPinching = false;
  viewerZoom.isPanning = false;
  viewerZoom.isSwiping = false;
  applyViewerTransform(animate);
}

function toggleViewerSheet(show) {
  const sheet = $('viewer-sheet');
  const bar = $('viewer-bottom-bar');
  const shouldOpen = typeof show === 'boolean' ? show : sheet.classList.contains('hidden');
  sheet.classList.toggle('hidden', !shouldOpen);
  bar.classList.toggle('hidden', shouldOpen);
}

function updateViewerNavArrows() {
  const zoomed = viewerZoom.scale > 1.03;
  const len = state.viewerList.length;
  $('btn-viewer-prev').classList.toggle('hidden', zoomed || state.viewerIndex <= 0);
  $('btn-viewer-next').classList.toggle('hidden', zoomed || state.viewerIndex >= len - 1);
}

function showViewerAtIndex(idx) {
  const list = state.viewerList;
  if (!list || list.length === 0) return;
  const clamped = Math.max(0, Math.min(list.length - 1, idx));
  state.viewerIndex = clamped;
  const item = list[clamped];
  state.activeViewerItem = item;

  const vidEl = $('viewer-video');
  vidEl.pause();
  vidEl.removeAttribute('src');

  if (state.activeViewerUrl) URL.revokeObjectURL(state.activeViewerUrl);
  state.activeViewerUrl =
    item.blob && item.blob.size > 0 ? URL.createObjectURL(item.blob) : null;

  resetViewerZoom(false);

  const imgEl = $('viewer-img');
  const rotateRow = $('viewer-rotate-row');
  $('viewer-counter').textContent = `${clamped + 1} / ${list.length}`;

  if (item.type === 'video') {
    imgEl.classList.add('hidden');
    imgEl.removeAttribute('src');
    vidEl.classList.remove('hidden');
    if (state.activeViewerUrl) vidEl.src = state.activeViewerUrl;
    $('viewer-type-badge').textContent = 'VIDEO';
    rotateRow.classList.add('hidden');
  } else {
    vidEl.classList.add('hidden');
    imgEl.classList.remove('hidden');
    imgEl.src = state.activeViewerUrl || item.thumbDataUrl || '';
    $('viewer-type-badge').textContent = 'ẢNH';
    rotateRow.classList.remove('hidden');
  }

  $('viewer-proj').textContent = state.currentProject?.name || item.projectName || '—';
  $('viewer-loc').textContent = item.location || state.currentProject?.location || 'Chưa cập nhật';
  $('viewer-coords').textContent = GPSManager.formatCoords(item.lat, item.lng, item.accuracy);
  $('viewer-time').textContent = formatDateShort(item.capturedAt);
  $('viewer-note-input').value = item.note || '';

  const mapUrl = GPSManager.getMapsUrl(item.lat, item.lng);
  const mapLink = $('viewer-maps-link');
  if (mapUrl) {
    mapLink.href = mapUrl;
    mapLink.classList.remove('hidden');
  } else {
    mapLink.classList.add('hidden');
  }

  updateViewerNavArrows();
}

function openMediaViewer(item, list = null) {
  const sourceList = list && list.length ? list : getFilteredMedia();
  let idx = sourceList.findIndex((m) => m.id === item.id);
  if (idx === -1) {
    state.viewerList = [item];
    idx = 0;
  } else {
    state.viewerList = sourceList;
  }
  toggleViewerSheet(false);
  showViewerAtIndex(idx);
  openModal('modal-media');
}

function stepViewer(delta) {
  const next = state.viewerIndex + delta;
  if (next >= 0 && next < state.viewerList.length) {
    showViewerAtIndex(next);
  }
}

$('btn-viewer-prev').addEventListener('click', () => stepViewer(-1));
$('btn-viewer-next').addEventListener('click', () => stepViewer(1));
$('btn-viewer-zoom-reset').addEventListener('click', () => resetViewerZoom(true));
$('btn-viewer-toggle-sheet').addEventListener('click', () => toggleViewerSheet(true));
$('btn-viewer-close-sheet').addEventListener('click', () => toggleViewerSheet(false));

// Pinch zoom, double-tap zoom, pan, and horizontal swipe navigation
const viewerStageEl = $('viewer-stage');

viewerStageEl.addEventListener('pointerdown', (e) => {
  if (e.target.closest('button')) return;
  const item = state.activeViewerItem;
  if (!item) return;

  if (item.type === 'video') {
    // Let native video controls handle taps/scrub; only track simple swipe
    viewerZoom.pointers.set(e.pointerId, { clientX: e.clientX, clientY: e.clientY });
    viewerZoom.startX = e.clientX;
    viewerZoom.startY = e.clientY;
    return;
  }

  e.preventDefault();
  try {
    viewerStageEl.setPointerCapture(e.pointerId);
  } catch {}
  viewerZoom.pointers.set(e.pointerId, { clientX: e.clientX, clientY: e.clientY });

  if (viewerZoom.pointers.size >= 2) {
    viewerZoom.isSwiping = false;
    viewerZoom.isPanning = false;
    viewerZoom.swipeDx = 0;
    viewerZoom.isPinching = true;
    const pts = Array.from(viewerZoom.pointers.values());
    viewerZoom.pinchStartDist = Math.max(10, Math.hypot(pts[1].clientX - pts[0].clientX, pts[1].clientY - pts[0].clientY));
    viewerZoom.pinchStartScale = viewerZoom.scale;
    viewerZoom.pinchStartPanX = viewerZoom.panX;
    viewerZoom.pinchStartPanY = viewerZoom.panY;
    viewerZoom.pinchStartMidX = (pts[0].clientX + pts[1].clientX) / 2;
    viewerZoom.pinchStartMidY = (pts[0].clientY + pts[1].clientY) / 2;
    return;
  }

  viewerZoom.startX = e.clientX;
  viewerZoom.startY = e.clientY;
  viewerZoom.lastX = e.clientX;
  viewerZoom.lastY = e.clientY;

  if (viewerZoom.scale > 1.02) {
    viewerZoom.isPanning = true;
    viewerZoom.isSwiping = false;
  } else {
    viewerZoom.isSwiping = true;
    viewerZoom.isPanning = false;
    viewerZoom.swipeDx = 0;
  }
});

viewerStageEl.addEventListener('pointermove', (e) => {
  if (!viewerZoom.pointers.has(e.pointerId)) return;
  viewerZoom.pointers.set(e.pointerId, { clientX: e.clientX, clientY: e.clientY });

  const item = state.activeViewerItem;
  if (!item || item.type === 'video') return;

  if (viewerZoom.isPinching && viewerZoom.pointers.size >= 2) {
    e.preventDefault();
    const pts = Array.from(viewerZoom.pointers.values());
    const dist = Math.hypot(pts[1].clientX - pts[0].clientX, pts[1].clientY - pts[0].clientY);
    const midX = (pts[0].clientX + pts[1].clientX) / 2;
    const midY = (pts[0].clientY + pts[1].clientY) / 2;

    const newScale = Math.max(1, Math.min(5, viewerZoom.pinchStartScale * (dist / viewerZoom.pinchStartDist)));
    const rect = viewerStageEl.getBoundingClientRect();
    const cx = rect.left + rect.width / 2;
    const cy = rect.top + rect.height / 2;
    const ratio = newScale / viewerZoom.pinchStartScale;

    viewerZoom.scale = newScale;
    viewerZoom.panX = (midX - cx) - ((viewerZoom.pinchStartMidX - cx) - viewerZoom.pinchStartPanX) * ratio;
    viewerZoom.panY = (midY - cy) - ((viewerZoom.pinchStartMidY - cy) - viewerZoom.pinchStartPanY) * ratio;
    clampViewerPan();
    applyViewerTransform(false);
    return;
  }

  if (viewerZoom.isPanning) {
    e.preventDefault();
    viewerZoom.panX += e.clientX - viewerZoom.lastX;
    viewerZoom.panY += e.clientY - viewerZoom.lastY;
    viewerZoom.lastX = e.clientX;
    viewerZoom.lastY = e.clientY;
    clampViewerPan();
    applyViewerTransform(false);
    return;
  }

  if (viewerZoom.isSwiping) {
    const dx = e.clientX - viewerZoom.startX;
    const dy = e.clientY - viewerZoom.startY;
    if (Math.abs(dx) > 8 && Math.abs(dx) > Math.abs(dy)) {
      e.preventDefault();
      const atEdge = (dx > 0 && state.viewerIndex === 0) || (dx < 0 && state.viewerIndex >= state.viewerList.length - 1);
      viewerZoom.swipeDx = atEdge ? dx * 0.25 : dx;
      applyViewerTransform(false);
    }
  }
});

function handleViewerPointerEnd(e) {
  if (!viewerZoom.pointers.has(e.pointerId)) return;
  viewerZoom.pointers.delete(e.pointerId);

  const item = state.activeViewerItem;
  if (!item) return;

  if (item.type === 'video') {
    const dx = e.clientX - viewerZoom.startX;
    const dy = e.clientY - viewerZoom.startY;
    if (Math.abs(dx) > 70 && Math.abs(dx) > Math.abs(dy) * 1.5) {
      stepViewer(dx < 0 ? 1 : -1);
    }
    return;
  }

  if (viewerZoom.isPinching) {
    if (viewerZoom.pointers.size < 2) {
      viewerZoom.isPinching = false;
      clampViewerPan();
      applyViewerTransform(true);
    }
    return;
  }

  const totalDist = Math.hypot(e.clientX - viewerZoom.startX, e.clientY - viewerZoom.startY);
  if (totalDist < 10 && viewerZoom.pointers.size === 0) {
    // Check double-tap to zoom in/out
    const now = Date.now();
    const dt = now - viewerZoom.lastTapAt;
    const dTap = Math.hypot(e.clientX - viewerZoom.lastTapX, e.clientY - viewerZoom.lastTapY);
    if (dt < 280 && dTap < 30) {
      viewerZoom.lastTapAt = 0;
      if (viewerZoom.scale > 1.05) {
        resetViewerZoom(true);
      } else {
        const rect = viewerStageEl.getBoundingClientRect();
        const cx = rect.left + rect.width / 2;
        const cy = rect.top + rect.height / 2;
        viewerZoom.scale = 2.5;
        viewerZoom.panX = (cx - e.clientX) * 1.5;
        viewerZoom.panY = (cy - e.clientY) * 1.5;
        clampViewerPan();
        applyViewerTransform(true);
      }
      return;
    }
    viewerZoom.lastTapAt = now;
    viewerZoom.lastTapX = e.clientX;
    viewerZoom.lastTapY = e.clientY;
  }

  if (viewerZoom.isPanning) {
    viewerZoom.isPanning = false;
    clampViewerPan();
    applyViewerTransform(true);
    return;
  }

  if (viewerZoom.isSwiping) {
    viewerZoom.isSwiping = false;
    const dx = viewerZoom.swipeDx;
    viewerZoom.swipeDx = 0;
    if (dx < -55 && state.viewerIndex < state.viewerList.length - 1) {
      stepViewer(1);
    } else if (dx > 55 && state.viewerIndex > 0) {
      stepViewer(-1);
    } else {
      applyViewerTransform(true);
    }
  }
}

viewerStageEl.addEventListener('pointerup', handleViewerPointerEnd);
viewerStageEl.addEventListener('pointercancel', handleViewerPointerEnd);

viewerStageEl.addEventListener(
  'wheel',
  (e) => {
    if (!state.activeViewerItem || state.activeViewerItem.type === 'video') return;
    e.preventDefault();
    const factor = e.deltaY < 0 ? 1.2 : 0.83;
    const nextScale = Math.max(1, Math.min(5, viewerZoom.scale * factor));
    const rect = viewerStageEl.getBoundingClientRect();
    const cx = rect.left + rect.width / 2;
    const cy = rect.top + rect.height / 2;
    const ratio = nextScale / viewerZoom.scale;
    viewerZoom.scale = nextScale;
    viewerZoom.panX = (e.clientX - cx) - ((e.clientX - cx) - viewerZoom.panX) * ratio;
    viewerZoom.panY = (e.clientY - cy) - ((e.clientY - cy) - viewerZoom.panY) * ratio;
    clampViewerPan();
    applyViewerTransform(false);
  },
  { passive: false }
);

window.addEventListener('keydown', (e) => {
  if ($('modal-media').classList.contains('hidden')) return;
  if (document.activeElement === $('viewer-note-input')) return;
  if (e.key === 'ArrowLeft') stepViewer(-1);
  else if (e.key === 'ArrowRight') stepViewer(1);
  else if (e.key === 'Escape') closeModal('modal-media');
});

async function rotateCurrentViewerImage(deg) {
  const item = state.activeViewerItem;
  if (!item || item.type !== 'image') return;
  showToast('Đang xoay ảnh...');
  try {
    const { blob, thumbDataUrl } = await rotateImageBlob(item.blob, deg);
    item.blob = blob;
    item.mimeType = 'image/jpeg';
    item.thumbDataUrl = thumbDataUrl;
    await updateMedia(item);

    if (state.activeViewerUrl) URL.revokeObjectURL(state.activeViewerUrl);
    state.activeViewerUrl = item.blob ? URL.createObjectURL(item.blob) : null;
    $('viewer-img').src = state.activeViewerUrl || item.thumbDataUrl || '';
    resetViewerZoom(false);
    renderMediaGrid();
    showToast('Đã xoay & lưu ảnh');
  } catch (err) {
    showToast('Không thể xoay ảnh này');
  }
}

$('btn-viewer-rotate-left').addEventListener('click', () => rotateCurrentViewerImage(-90));
$('btn-viewer-rotate-right').addEventListener('click', () => rotateCurrentViewerImage(90));

$('viewer-img').addEventListener('error', () => {
  const item = state.activeViewerItem;
  if (item && item.thumbDataUrl && $('viewer-img').src !== item.thumbDataUrl) {
    $('viewer-img').src = item.thumbDataUrl;
  }
});

$('btn-viewer-save-note').addEventListener('click', async () => {
  if (!state.activeViewerItem || !state.currentProject) return;
  const noteText = $('viewer-note-input').value.trim();
  state.activeViewerItem.note = noteText;
  state.currentProject.mediaNotes = {
    ...(state.currentProject.mediaNotes || {}),
    [state.activeViewerItem.id]: noteText
  };
  await saveMediaNote(state.currentProject.id, state.activeViewerItem.id, noteText);
  showToast('Đã lưu ghi chú ảnh');
});

$('btn-viewer-delete').addEventListener('click', async () => {
  if (!state.activeViewerItem) return;
  if (!window.confirm('Xóa ảnh/video này khỏi dự án?')) return;
  const deletedId = state.activeViewerItem.id;
  await deleteMedia(deletedId);
  if (Array.isArray(state.currentProject.mediaOrder)) {
    state.currentProject.mediaOrder = state.currentProject.mediaOrder.filter((id) => id !== deletedId);
  }
  state.currentMedia = await getMediaByProject(state.currentProject.id);
  renderMediaGrid();
  state.viewerList = state.viewerList.filter((m) => m.id !== deletedId);
  showToast('Đã xóa');
  if (state.viewerList.length === 0) {
    closeModal('modal-media');
  } else {
    showViewerAtIndex(Math.min(state.viewerIndex, state.viewerList.length - 1));
  }
});

// ==================== NOTES & SKETCH PAD ====================
let notesSaveTimer = null;
$('input-project-notes').addEventListener('input', () => {
  if (!state.currentProject) return;
  $('notes-save-status').textContent = 'Đang lưu...';
  clearTimeout(notesSaveTimer);
  notesSaveTimer = setTimeout(async () => {
    state.currentProject.notes = $('input-project-notes').value;
    await saveProject(state.currentProject);
    $('notes-save-status').textContent = 'Đã lưu';
  }, 450);
});

qsa('.quick-tags .tag-chip').forEach((chip) => {
  chip.addEventListener('click', () => {
    const ta = $('input-project-notes');
    const prefix = ta.value && !ta.value.endsWith('\n') ? '\n' : '';
    ta.value = `${ta.value}${prefix}${chip.dataset.tag}`;
    ta.focus();
    ta.dispatchEvent(new Event('input'));
  });
});

let sketchSaveTimer = null;
const sketchPad = new SketchPad($('sketch-canvas'), {
  viewportEl: $('sketch-board-wrap'),
  sheetEl: $('sketch-sheet'),
  onZoomChange: (z) => {
    const pct = `${Math.round(z * 100)}%`;
    qsa('.sketch-zoom-val').forEach((el) => {
      el.textContent = pct;
    });
  },
  onHint: (msg) => {
    if (msg) showToast(msg, 3500);
  },
  onSymbolChange: (sym) => {
    const bar = $('sketch-symbol-bar');
    if (!sym) {
      bar.classList.add('hidden');
      return;
    }
    bar.classList.remove('hidden');
    const isDoor = sym.type === 'door';
    $('sym-title').textContent = isDoor ? '🚪 Cửa đi (kéo để dời vị trí)' : '🪟 Cửa sổ (kéo để dời vị trí)';
    $('sym-door-opts').classList.toggle('hidden', !isDoor);
    if (isDoor) {
      $('btn-sym-leaves').textContent = sym.leaves === 2 ? '2 cánh' : '1 cánh';
      $('btn-sym-hinge').classList.toggle('hidden', sym.leaves === 2);
    }
  },
  onChange: () => {
    if (!state.currentProject) return;
    clearTimeout(sketchSaveTimer);
    sketchSaveTimer = setTimeout(async () => {
      state.currentProject.sketchInkDataUrl = sketchPad.exportInkDataUrl();
      state.currentProject.sketchDataUrl = sketchPad.exportFlatDataUrl('image/png');
      state.currentProject.sketchHasGrid = sketchPad.gridEnabled;
      await saveProject(state.currentProject);
    }, 500);
  }
});

function syncToolButtons(toolName) {
  sketchPad.setTool(toolName);
  qsa('.tool-btn').forEach((b) => b.classList.toggle('active', b.dataset.tool === toolName));
}

qsa('.tool-btn').forEach((btn) => {
  btn.addEventListener('click', () => syncToolButtons(btn.dataset.tool));
});

qsa('.color-dot').forEach((dot) => {
  dot.addEventListener('click', () => {
    const chosen = dot.dataset.color;
    qsa('.color-dot').forEach((d) => d.classList.toggle('active', d.dataset.color === chosen));
    sketchPad.color = chosen;
    if (sketchPad.tool === 'eraser' || sketchPad.tool === 'pan') {
      syncToolButtons('pen');
    }
  });
});

qsa('.size-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    const chosen = btn.dataset.size;
    qsa('.size-btn').forEach((b) => b.classList.toggle('active', b.dataset.size === chosen));
    sketchPad.lineWidth = Number(chosen) || 4;
  });
});

qsa('.btn-zoom-in').forEach((btn) => {
  btn.addEventListener('click', () => sketchPad.setZoom(sketchPad.zoom * 1.4));
});
qsa('.btn-zoom-out').forEach((btn) => {
  btn.addEventListener('click', () => sketchPad.setZoom(sketchPad.zoom / 1.4));
});
qsa('.btn-zoom-reset').forEach((btn) => {
  btn.addEventListener('click', () => sketchPad.resetZoom());
});

qsa('.btn-sketch-undo-any').forEach((btn) => {
  btn.addEventListener('click', () => sketchPad.undo());
});
qsa('.btn-sketch-redo-any').forEach((btn) => {
  btn.addEventListener('click', () => sketchPad.redo());
});
qsa('.btn-clear-any').forEach((btn) => {
  btn.addEventListener('click', () => {
    if (sketchPad.isBlank()) return;
    if (window.confirm('Xóa toàn bộ nét vẽ trên sơ đồ?')) {
      sketchPad.clear();
    }
  });
});

qsa('.btn-grid-any').forEach((btn) => {
  btn.addEventListener('click', async () => {
    sketchPad.gridEnabled = !sketchPad.gridEnabled;
    qsa('.btn-grid-any').forEach((b) => b.classList.toggle('active', sketchPad.gridEnabled));
    $('sketch-sheet').classList.toggle('has-grid', sketchPad.gridEnabled);
    if (state.currentProject) {
      state.currentProject.sketchHasGrid = sketchPad.gridEnabled;
      state.currentProject.sketchDataUrl = sketchPad.exportFlatDataUrl('image/png');
      await saveProject(state.currentProject);
    }
  });
});

$('btn-sym-leaves').addEventListener('click', () => {
  sketchPad.updatePendingSymbol((s) => {
    s.leaves = s.leaves === 2 ? 1 : 2;
  });
});
$('btn-sym-swing').addEventListener('click', () => {
  sketchPad.updatePendingSymbol((s) => {
    s.swingDir = s.swingDir < 0 ? 1 : -1;
  });
});
$('btn-sym-hinge').addEventListener('click', () => {
  sketchPad.updatePendingSymbol((s) => {
    s.hingeSide = s.hingeSide < 0 ? 1 : -1;
  });
});
$('btn-sym-rot-left').addEventListener('click', () => {
  sketchPad.updatePendingSymbol((s) => {
    s.angleDeg = (s.angleDeg - 45 + 360) % 360;
  });
});
$('btn-sym-rot-right').addEventListener('click', () => {
  sketchPad.updatePendingSymbol((s) => {
    s.angleDeg = (s.angleDeg + 45) % 360;
  });
});
$('btn-sym-smaller').addEventListener('click', () => {
  sketchPad.updatePendingSymbol((s) => {
    s.width = Math.max(44, s.width - 16);
  });
});
$('btn-sym-larger').addEventListener('click', () => {
  sketchPad.updatePendingSymbol((s) => {
    s.width = Math.min(340, s.width + 16);
  });
});
$('btn-sym-commit').addEventListener('click', () => sketchPad.commitPendingSymbol());
$('btn-sym-cancel').addEventListener('click', () => sketchPad.cancelPendingSymbol());

$('btn-sketch-fullscreen').addEventListener('click', () => {
  sketchPad._cancelPendingCurve();
  sketchPad.commitPendingSymbol();
  const wrap = $('sketch-board-wrap');
  wrap.classList.add('is-fullscreen');
  $('sketch-full-stage').appendChild(wrap);
  $('sketch-full-symbol-slot').appendChild($('sketch-symbol-bar'));
  openModal('modal-sketch-full');
  requestAnimationFrame(() => {
    sketchPad.fitSheetToViewport();
    sketchPad.resetZoom();
  });
});

$('btn-sketch-exit-full').addEventListener('click', () => {
  sketchPad._cancelPendingCurve();
  sketchPad.commitPendingSymbol();
  const wrap = $('sketch-board-wrap');
  wrap.classList.remove('is-fullscreen');
  $('sketch-inline-slot').appendChild(wrap);
  $('sketch-inline-symbol-slot').appendChild($('sketch-symbol-bar'));
  closeModal('modal-sketch-full');
  requestAnimationFrame(() => {
    sketchPad.fitSheetToViewport();
    sketchPad.resetZoom();
  });
});

$('btn-save-sketch-photo').addEventListener('click', async () => {
  sketchPad._cancelPendingCurve();
  sketchPad.commitPendingSymbol();
  if (!state.currentProject || sketchPad.isBlank()) {
    showToast('Sơ đồ đang trống');
    return;
  }
  const flatUrl = sketchPad.exportFlatDataUrl('image/png');
  const res = await fetch(flatUrl);
  const blob = await res.blob();
  const file = new File([blob], `so-do-${sanitizeFilename(state.currentProject.name)}.png`, {
    type: 'image/png'
  });
  await storeCapturedFiles([file], false);
  showToast('Đã lưu sơ đồ vào thư viện ảnh của dự án');
});

// ==================== REPORT EXPORT (PDF / DOCX) ====================
function syncExportFormatUI() {
  const isDocx = state.exportFormat === 'docx';
  qsa('.format-btn').forEach((b) => {
    b.classList.toggle('active', b.dataset.format === state.exportFormat);
  });
  $('btn-generate-pdf').textContent = isDocx ? 'Tạo báo cáo Word (.docx)' : 'Tạo báo cáo PDF';
}

qsa('.format-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    state.exportFormat = btn.dataset.format === 'docx' ? 'docx' : 'pdf';
    $('pdf-result-box').classList.add('hidden');
    $('pdf-progress-wrap').classList.add('hidden');
    syncExportFormatUI();
  });
});

function openPdfModal(subsetIds = null) {
  state.pdfSubsetIds = subsetIds;
  $('pdf-progress-wrap').classList.add('hidden');
  $('pdf-result-box').classList.add('hidden');
  $('btn-generate-pdf').disabled = false;
  if (state.pdfBlobUrl) {
    URL.revokeObjectURL(state.pdfBlobUrl);
    state.pdfBlobUrl = null;
  }
  state.pdfFile = null;
  syncExportFormatUI();
  openModal('modal-pdf');
}

$('btn-open-pdf').addEventListener('click', () => openPdfModal(null));

$('btn-generate-pdf').addEventListener('click', async () => {
  if (!state.currentProject) return;
  const isDocx = state.exportFormat === 'docx';
  $('btn-generate-pdf').disabled = true;
  $('pdf-progress-wrap').classList.remove('hidden');
  $('pdf-result-box').classList.add('hidden');
  $('pdf-progress-fill').style.width = '5%';
  $('pdf-progress-text').textContent = 'Đang chuẩn bị dữ liệu...';

  try {
    await state.orderSaveQueue;
    sketchPad._cancelPendingCurve();
    sketchPad.commitPendingSymbol();
    // Ensure latest notes & sketch are synced into project object
    state.currentProject.notes = $('input-project-notes').value;
    state.currentProject.sketchDataUrl = sketchPad.isBlank()
      ? null
      : sketchPad.exportFlatDataUrl('image/png');

    const mediaForReport = state.pdfSubsetIds
      ? state.currentMedia.filter((m) => state.pdfSubsetIds.includes(m.id))
      : state.currentMedia;

    const opts = {
      includeCover: $('pdf-opt-cover').checked,
      includeSketch: $('pdf-opt-sketch').checked,
      includePhotoInfo: $('pdf-opt-photo-info').checked,
      photosPerPage: Number($('pdf-opt-layout').value) || 1,
      stampLayout: state.settings.stampLayout,
      stampSize: state.settings.stampSize,
      stampBgTransparency: state.settings.stampBgTransparency
    };
    const onProg = (progress, label) => {
      $('pdf-progress-fill').style.width = `${Math.round(progress * 100)}%`;
      $('pdf-progress-text').textContent = label || 'Đang xuất báo cáo...';
    };

    const reportBlob = isDocx
      ? await generateProjectDocx(state.currentProject, mediaForReport, opts, onProg)
      : await generateProjectPdf(state.currentProject, mediaForReport, opts, onProg);

    const ext = isDocx ? 'docx' : 'pdf';
    const mime = isDocx
      ? 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
      : 'application/pdf';
    const fileName = `bao-cao-${sanitizeFilename(state.currentProject.name)}.${ext}`;

    state.pdfFile = new File([reportBlob], fileName, { type: mime });
    if (state.pdfBlobUrl) URL.revokeObjectURL(state.pdfBlobUrl);
    state.pdfBlobUrl = URL.createObjectURL(reportBlob);

    const dl = $('btn-download-pdf');
    dl.href = state.pdfBlobUrl;
    dl.download = fileName;
    dl.textContent = isDocx ? 'Tải xuống Word (.docx)' : 'Tải xuống PDF';

    $('pdf-result-msg').textContent = isDocx
      ? '✅ Đã tạo báo cáo Word (.docx) thành công!'
      : '✅ Đã tạo báo cáo PDF thành công!';
    $('pdf-result-box').classList.remove('hidden');
    showToast(isDocx ? 'Xuất file Word (.docx) thành công!' : 'Xuất PDF thành công!');
  } catch (err) {
    showToast(err.message || 'Lỗi khi tạo file báo cáo');
  } finally {
    $('btn-generate-pdf').disabled = false;
  }
});

$('btn-share-pdf').addEventListener('click', async () => {
  if (!state.pdfFile) return;
  if (navigator.canShare && navigator.canShare({ files: [state.pdfFile] })) {
    try {
      await navigator.share({
        files: [state.pdfFile],
        title: `Báo cáo dự án: ${state.currentProject?.name || ''}`
      });
      return;
    } catch (err) {
      if (err && err.name === 'AbortError') return;
    }
  }
  $('btn-download-pdf').click();
});

// ==================== SETTINGS & HELP ====================
function renderStampSettingsPreview() {
  const canvas = $('stamp-preview-canvas');
  const noteEl = $('stamp-preview-note');
  const layout = state.settings.stampLayout || DEFAULT_STAMP_SETTINGS.layout;
  const size = state.settings.stampSize || DEFAULT_STAMP_SETTINGS.size;
  const bgTransparency =
    state.settings.stampBgTransparency ?? DEFAULT_STAMP_SETTINGS.bgTransparency;
  if (noteEl) {
    noteEl.textContent = getStampLayoutMeta(layout).desc;
  }
  if (canvas && canvas.clientWidth > 0) {
    renderStampPreviewCanvas(canvas, { layout, size, bgTransparency });
  }
}

function syncSettingsUI() {
  $('set-auto-share-photo').checked = state.settings.autoSharePhoto;
  $('set-auto-geocode').checked = state.settings.autoGeocode;
  qsa('.stamp-layout-btn').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.stampLayout === state.settings.stampLayout);
  });
  qsa('.stamp-size-btn').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.stampSize === state.settings.stampSize);
  });
  qsa('.stamp-alpha-btn').forEach((btn) => {
    btn.classList.toggle(
      'active',
      Number(btn.dataset.stampAlpha) === Number(state.settings.stampBgTransparency)
    );
  });
  renderStampSettingsPreview();
}

async function loadSettingsFromDb() {
  state.settings.autoSharePhoto = await getSetting('autoSharePhoto', false);
  state.settings.autoGeocode = await getSetting('autoGeocode', true);
  state.settings.stampLayout = await getSetting('stampLayout', DEFAULT_STAMP_SETTINGS.layout);
  state.settings.stampSize = await getSetting('stampSize', DEFAULT_STAMP_SETTINGS.size);
  state.settings.stampBgTransparency = await getSetting(
    'stampBgTransparency',
    DEFAULT_STAMP_SETTINGS.bgTransparency
  );
  syncSettingsUI();
}

qsa('.btn-open-settings').forEach((btn) => {
  btn.addEventListener('click', async () => {
    openModal('modal-help');
    syncSettingsUI();
    requestAnimationFrame(() => renderStampSettingsPreview());
    if (navigator.storage && navigator.storage.estimate) {
      try {
        const est = await navigator.storage.estimate();
        const usedMB = ((est.usage || 0) / (1024 * 1024)).toFixed(1);
        const quotaMB = ((est.quota || 0) / (1024 * 1024)).toFixed(0);
        $('storage-info').textContent = `Bộ nhớ đã dùng trên thiết bị: ${usedMB} MB (giới hạn ước tính ~${quotaMB} MB)`;
      } catch {
        $('storage-info').textContent = 'Dữ liệu lưu cục bộ trên trình duyệt iPhone (IndexedDB).';
      }
    }
  });
});

qsa('.stamp-layout-btn').forEach((btn) => {
  btn.addEventListener('click', async () => {
    const layout = btn.dataset.stampLayout;
    if (!layout) return;
    state.settings.stampLayout = layout;
    syncSettingsUI();
    await setSetting('stampLayout', layout);
  });
});

qsa('.stamp-size-btn').forEach((btn) => {
  btn.addEventListener('click', async () => {
    const size = btn.dataset.stampSize;
    if (!size) return;
    state.settings.stampSize = size;
    syncSettingsUI();
    await setSetting('stampSize', size);
  });
});

qsa('.stamp-alpha-btn').forEach((btn) => {
  btn.addEventListener('click', async () => {
    const alpha = Number(btn.dataset.stampAlpha);
    if (!Number.isFinite(alpha)) return;
    state.settings.stampBgTransparency = alpha;
    syncSettingsUI();
    await setSetting('stampBgTransparency', alpha);
  });
});

window.addEventListener('resize', () => {
  const modalHelp = $('modal-help');
  if (modalHelp && !modalHelp.classList.contains('hidden')) {
    renderStampSettingsPreview();
  }
});

$('set-auto-share-photo').addEventListener('change', async (e) => {
  state.settings.autoSharePhoto = e.target.checked;
  await setSetting('autoSharePhoto', e.target.checked);
});

$('set-auto-geocode').addEventListener('change', async (e) => {
  state.settings.autoGeocode = e.target.checked;
  await setSetting('autoGeocode', e.target.checked);
});

// ==================== BACKUP & RESTORE (JSON) ====================
function setBackupStatus(msg, isError = false) {
  const el = $('backup-status');
  if (!msg) {
    el.classList.add('hidden');
    return;
  }
  el.textContent = msg;
  el.style.color = isError ? '#dc2626' : '';
  el.classList.remove('hidden');
}

$('btn-backup-json').addEventListener('click', async () => {
  const btn = $('btn-backup-json');
  btn.disabled = true;
  $('backup-result-box').classList.add('hidden');
  setBackupStatus('Đang chuẩn bị dữ liệu sao lưu...');
  try {
    await flushPendingProjectEdits();
    const [projects, media, settings] = await Promise.all([
      getAllProjects(),
      getAllMedia(),
      getAllSettings()
    ]);
    const backupFile = await createBackupFile(projects, media, settings, (msg) => setBackupStatus(msg));

    state.backupFile = backupFile;
    if (state.backupBlobUrl) URL.revokeObjectURL(state.backupBlobUrl);
    // Use application/octet-stream for <a download> so Safari always prompts file download instead of displaying JSON text
    const dlBlob = new Blob([backupFile], { type: 'application/octet-stream' });
    state.backupBlobUrl = URL.createObjectURL(dlBlob);

    const dlLink = $('btn-download-backup');
    dlLink.href = state.backupBlobUrl;
    dlLink.download = backupFile.name;

    $('backup-result-msg').textContent = `✅ Đã tạo file sao lưu (${projects.length} dự án, ${media.length} ảnh/video). Bấm nút bên dưới để lưu về máy:`;
    $('backup-result-box').classList.remove('hidden');
    setBackupStatus('');
    $('backup-result-box').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    showToast('File sao lưu .json đã sẵn sàng!');
  } catch (err) {
    setBackupStatus(err.message || 'Lỗi khi sao lưu dữ liệu.', true);
    showToast('Sao lưu thất bại');
  } finally {
    btn.disabled = false;
  }
});

$('btn-share-backup').addEventListener('click', async () => {
  if (!state.backupFile) return;
  if (navigator.canShare && navigator.canShare({ files: [state.backupFile] })) {
    try {
      await navigator.share({
        files: [state.backupFile],
        title: 'Sao lưu dữ liệu Chụp ảnh hiện trường (.json)'
      });
      showToast('Đã mở bảng chia sẻ / Lưu vào Tệp');
      return;
    } catch (err) {
      if (err && err.name === 'AbortError') return;
    }
  }
  $('btn-download-backup').click();
});

$('btn-restore-json').addEventListener('click', () => {
  $('input-restore-json').click();
});

$('input-restore-json').addEventListener('change', async (e) => {
  const file = e.target.files && e.target.files[0];
  e.target.value = '';
  if (!file) return;

  const mode = $('restore-mode').value;
  if (
    mode === 'replace' &&
    !window.confirm('Thao tác này sẽ XÓA TOÀN BỘ dữ liệu hiện có trên máy và thay bằng file sao lưu. Tiếp tục?')
  ) {
    return;
  }

  const btn = $('btn-restore-json');
  btn.disabled = true;
  setBackupStatus('Đang đọc file sao lưu...');

  try {
    const jsonText = await file.text();
    const parsed = parseBackupJsonText(jsonText, (msg) => setBackupStatus(msg));
    setBackupStatus('Đang ghi vào bộ nhớ thiết bị...');
    await importBackupRecords(parsed, mode);

    await loadSettingsFromDb();

    state.currentProject = null;
    switchMainView('projects');
    await loadProjectsView();

    const okMsg = `✅ Đã khôi phục ${parsed.projects.length} dự án và ${parsed.media.length} ảnh/video.`;
    setBackupStatus(okMsg);
    showToast('Khôi phục dữ liệu thành công!');
  } catch (err) {
    setBackupStatus(err.message || 'Không thể khôi phục từ file này.', true);
    showToast('Lỗi khi khôi phục dữ liệu');
  } finally {
    btn.disabled = false;
  }
});

// ==================== INIT ====================
async function init() {
  attachLongPressReorder({
    container: $('projects-list'),
    getScrollContainer: () => $('projects-list').closest('.view-body'),
    isEnabled: () => !$('input-search-projects').value.trim() && state.projects.length >= 2,
    itemSelector: '.project-card',
    onStart: () => {
      state.projReorderPickIndex = -1;
    },
    onCommit: (fromIdx, toIdx) => {
      moveProjectItem(fromIdx, toIdx, !state.projReorderMode);
    },
    onCancel: (domChanged) => {
      if (domChanged) renderProjectsList();
    }
  });

  attachLongPressReorder({
    container: $('media-grid'),
    getScrollContainer: () => $('media-grid').closest('.view-body'),
    isEnabled: () => !state.selectMode && getFilteredMedia().length >= 2,
    itemSelector: '.media-tile',
    onStart: () => {
      state.reorderPickIndex = -1;
    },
    onCommit: (fromFilteredIdx, toFilteredIdx) => {
      const filtered = getFilteredMedia();
      const fromItem = filtered[fromFilteredIdx];
      const toItem = filtered[toFilteredIdx];
      if (!fromItem || !toItem) {
        renderMediaGrid();
        return;
      }
      const realFrom = state.currentMedia.findIndex((m) => m.id === fromItem.id);
      const realTo = state.currentMedia.findIndex((m) => m.id === toItem.id);
      moveMediaItem(realFrom, realTo, !state.reorderMode);
    },
    onCancel: (domChanged) => {
      if (domChanged) renderMediaGrid();
    }
  });

  await loadSettingsFromDb();

  gps.startWatch();
  await loadProjectsView();

  const APP_VERSION = 'v30';
  if ($('app-version-label')) {
    $('app-version-label').textContent = `Phiên bản: ${APP_VERSION}`;
  }

  let swReg = null;
  $('btn-check-update').addEventListener('click', async () => {
    const btn = $('btn-check-update');
    btn.disabled = true;
    showToast('Đang tải lại phiên bản mới...');
    try {
      if (swReg) await swReg.update();
      if ('caches' in window) {
        const keys = await caches.keys();
        await Promise.all(keys.map((k) => caches.delete(k)));
      }
      if ('serviceWorker' in navigator) {
        const regs = await navigator.serviceWorker.getRegistrations();
        await Promise.all(regs.map((r) => r.update()));
      }
    } catch (err) {
      console.warn('Update check warning:', err);
    }
    window.location.reload();
  });

  if ('serviceWorker' in navigator) {
    const hadController = Boolean(navigator.serviceWorker.controller);
    let refreshing = false;

    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (!hadController || refreshing) return;
      const camOpen = !$('modal-live-cam').classList.contains('hidden');
      if (state.isRecording || camOpen) {
        showToast('Đã có bản mới — đóng camera để cập nhật', 4000);
        return;
      }
      refreshing = true;
      showToast('Đã có phiên bản mới, đang làm mới...');
      setTimeout(() => window.location.reload(), 250);
    });

    navigator.serviceWorker
      .register('./sw.js', { updateViaCache: 'none' })
      .then((reg) => {
        swReg = reg;
        reg.update().catch(() => {});
      })
      .catch((err) => {
        console.warn('SW registration failed:', err);
      });

    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible' && swReg) {
        swReg.update().catch(() => {});
      }
    });
  }
}

init();
