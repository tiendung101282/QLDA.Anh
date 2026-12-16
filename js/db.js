const DB_NAME = 'FieldCamDB';
const DB_VERSION = 1;

let dbPromise = null;

export function openDB() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = (e) => {
      const db = e.target.result;
      if (!db.objectStoreNames.contains('projects')) {
        const pStore = db.createObjectStore('projects', { keyPath: 'id' });
        pStore.createIndex('updatedAt', 'updatedAt', { unique: false });
      }
      if (!db.objectStoreNames.contains('media')) {
        const mStore = db.createObjectStore('media', { keyPath: 'id' });
        mStore.createIndex('projectId', 'projectId', { unique: false });
        mStore.createIndex('capturedAt', 'capturedAt', { unique: false });
      }
      if (!db.objectStoreNames.contains('settings')) {
        db.createObjectStore('settings', { keyPath: 'key' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

function txDone(tx) {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}

function reqPromise(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export function uid(prefix = 'id') {
  if (typeof crypto !== 'undefined' && crypto.randomUUID) {
    return `${prefix}_${crypto.randomUUID()}`;
  }
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`;
}

// Projects
export async function getAllProjects() {
  const db = await openDB();
  const tx = db.transaction(['projects', 'settings'], 'readonly');
  const [all, orderRes] = await Promise.all([
    reqPromise(tx.objectStore('projects').getAll()),
    reqPromise(tx.objectStore('settings').get('projectOrder'))
  ]);

  const orderList = Array.isArray(orderRes?.value) && orderRes.value.length > 0 ? orderRes.value : null;
  if (orderList) {
    const orderMap = new Map();
    orderList.forEach((id, i) => orderMap.set(id, i));
    return all.sort((a, b) => {
      const ia = orderMap.has(a.id) ? orderMap.get(a.id) : -1;
      const ib = orderMap.has(b.id) ? orderMap.get(b.id) : -1;
      if (ia !== -1 && ib !== -1) return ia - ib;
      if (ia === -1 && ib === -1) return (b.createdAt || 0) - (a.createdAt || 0);
      return ia === -1 ? -1 : 1;
    });
  }

  return all.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
}

export async function saveProjectOrder(orderedIds) {
  await setSetting('projectOrder', orderedIds ? [...orderedIds] : null);
}

export async function getProject(id) {
  const db = await openDB();
  const tx = db.transaction('projects', 'readonly');
  return reqPromise(tx.objectStore('projects').get(id));
}

export async function saveProject(project) {
  const db = await openDB();
  const tx = db.transaction(['projects', 'settings'], 'readwrite');
  const pStore = tx.objectStore('projects');
  const sStore = tx.objectStore('settings');
  const existing = project.id ? await reqPromise(pStore.get(project.id)) : null;
  const now = Date.now();
  const record = {
    createdAt: now,
    notes: '',
    location: '',
    lat: null,
    lng: null,
    accuracy: null,
    sketchDataUrl: null,
    sketchHasGrid: true,
    mediaOrder: null,
    mediaNotes: null,
    ...project,
    updatedAt: now
  };
  pStore.put(record);

  if (!existing) {
    const orderRes = await reqPromise(sStore.get('projectOrder'));
    if (orderRes && Array.isArray(orderRes.value)) {
      const nextOrder = [record.id, ...orderRes.value.filter((id) => id !== record.id)];
      sStore.put({ key: 'projectOrder', value: nextOrder });
    }
  }

  await txDone(tx);
  return record;
}

export async function deleteProject(projectId) {
  const db = await openDB();
  const media = await getMediaByProject(projectId);
  const tx = db.transaction(['projects', 'media', 'settings'], 'readwrite');
  tx.objectStore('projects').delete(projectId);
  const mStore = tx.objectStore('media');
  for (const item of media) {
    mStore.delete(item.id);
  }
  const sStore = tx.objectStore('settings');
  const orderRes = await reqPromise(sStore.get('projectOrder'));
  if (orderRes && Array.isArray(orderRes.value)) {
    sStore.put({
      key: 'projectOrder',
      value: orderRes.value.filter((id) => id !== projectId)
    });
  }
  await txDone(tx);
}

function hydrateMediaItem(item, proj = null) {
  if (!item) return item;
  if (!item.blob && item.buffer) {
    item.blob = new Blob([item.buffer], { type: item.mimeType || 'image/jpeg' });
  }
  if (proj && proj.mediaNotes && Object.prototype.hasOwnProperty.call(proj.mediaNotes, item.id)) {
    item.note = proj.mediaNotes[item.id];
  }
  return item;
}

async function prepareMediaRecordForStore(mediaItem) {
  const record = { ...mediaItem };
  if (record.type === 'image' && record.blob && typeof record.blob.arrayBuffer === 'function') {
    const buf = await record.blob.arrayBuffer();
    if (buf.byteLength > 0) {
      record.buffer = buf;
      delete record.blob;
      mediaItem.blob = new Blob([buf], { type: mediaItem.mimeType || 'image/jpeg' });
    }
  }
  return record;
}

// Media
export async function getMediaByProject(projectId) {
  const db = await openDB();
  const tx = db.transaction(['media', 'projects'], 'readonly');
  const idx = tx.objectStore('media').index('projectId');
  const [rawItems, proj] = await Promise.all([
    reqPromise(idx.getAll(projectId)),
    reqPromise(tx.objectStore('projects').get(projectId))
  ]);

  const items = rawItems.map((it) => hydrateMediaItem(it, proj));
  const orderList = Array.isArray(proj?.mediaOrder) && proj.mediaOrder.length > 0 ? proj.mediaOrder : null;
  if (orderList) {
    const orderMap = new Map();
    orderList.forEach((id, i) => orderMap.set(id, i));
    return items.sort((a, b) => {
      const ia = orderMap.has(a.id) ? orderMap.get(a.id) : Number.MAX_SAFE_INTEGER;
      const ib = orderMap.has(b.id) ? orderMap.get(b.id) : Number.MAX_SAFE_INTEGER;
      if (ia !== ib) return ia - ib;
      return (b.capturedAt || 0) - (a.capturedAt || 0);
    });
  }

  return items.sort((a, b) => {
    const oa = typeof a.sortOrder === 'number' ? a.sortOrder : -(a.capturedAt || 0);
    const ob = typeof b.sortOrder === 'number' ? b.sortOrder : -(b.capturedAt || 0);
    if (oa !== ob) return oa - ob;
    return (b.capturedAt || 0) - (a.capturedAt || 0);
  });
}

export async function getMediaCountsByProject() {
  const db = await openDB();
  const tx = db.transaction('media', 'readonly');
  const all = await reqPromise(tx.objectStore('media').getAll());
  const map = {};
  for (const item of all) {
    if (!map[item.projectId]) {
      map[item.projectId] = { total: 0, images: 0, videos: 0, coverThumb: null, latestAt: 0 };
    }
    const entry = map[item.projectId];
    entry.total += 1;
    if (item.type === 'video') entry.videos += 1;
    else entry.images += 1;
    if ((item.capturedAt || 0) >= entry.latestAt && item.thumbDataUrl) {
      entry.latestAt = item.capturedAt || 0;
      entry.coverThumb = item.thumbDataUrl;
    }
  }
  return map;
}

export async function saveMedia(mediaItem) {
  const record = await prepareMediaRecordForStore(mediaItem);
  const db = await openDB();
  const tx = db.transaction(['media', 'projects'], 'readwrite');
  const mStore = tx.objectStore('media');
  mStore.put(record);
  const pStore = tx.objectStore('projects');
  const proj = await reqPromise(pStore.get(mediaItem.projectId));
  if (proj) {
    proj.updatedAt = Date.now();
    if (Array.isArray(proj.mediaOrder) && !proj.mediaOrder.includes(mediaItem.id)) {
      proj.mediaOrder = [...proj.mediaOrder, mediaItem.id];
    }
    pStore.put(proj);
  }
  await txDone(tx);
  return mediaItem;
}

export async function saveMediaNote(projectId, mediaId, noteText) {
  const db = await openDB();
  const tx = db.transaction('projects', 'readwrite');
  const pStore = tx.objectStore('projects');
  const proj = await reqPromise(pStore.get(projectId));
  if (proj) {
    proj.mediaNotes = { ...(proj.mediaNotes || {}), [mediaId]: noteText };
    proj.updatedAt = Date.now();
    pStore.put(proj);
  }
  await txDone(tx);
  return proj ? proj.mediaNotes : null;
}

export async function saveProjectMediaOrder(projectId, orderedIds) {
  const db = await openDB();
  const tx = db.transaction('projects', 'readwrite');
  const pStore = tx.objectStore('projects');
  const proj = await reqPromise(pStore.get(projectId));
  if (proj) {
    proj.mediaOrder = [...orderedIds];
    proj.updatedAt = Date.now();
    pStore.put(proj);
  }
  await txDone(tx);
  return proj ? proj.mediaOrder : [...orderedIds];
}

export async function updateMedia(mediaItem) {
  const record = await prepareMediaRecordForStore(mediaItem);
  const db = await openDB();
  const tx = db.transaction('media', 'readwrite');
  tx.objectStore('media').put(record);
  await txDone(tx);
  return mediaItem;
}

export async function deleteMedia(mediaId) {
  const db = await openDB();
  const tx = db.transaction(['media', 'projects'], 'readwrite');
  const mStore = tx.objectStore('media');
  const existing = await reqPromise(mStore.get(mediaId));
  mStore.delete(mediaId);
  if (existing && existing.projectId) {
    const pStore = tx.objectStore('projects');
    const proj = await reqPromise(pStore.get(existing.projectId));
    if (proj) {
      let changed = false;
      if (Array.isArray(proj.mediaOrder)) {
        proj.mediaOrder = proj.mediaOrder.filter((id) => id !== mediaId);
        changed = true;
      }
      if (proj.mediaNotes && Object.prototype.hasOwnProperty.call(proj.mediaNotes, mediaId)) {
        delete proj.mediaNotes[mediaId];
        changed = true;
      }
      if (changed) pStore.put(proj);
    }
  }
  await txDone(tx);
}

// Settings
export async function getSetting(key, defaultValue = null) {
  const db = await openDB();
  const tx = db.transaction('settings', 'readonly');
  const res = await reqPromise(tx.objectStore('settings').get(key));
  return res ? res.value : defaultValue;
}

export async function setSetting(key, value) {
  const db = await openDB();
  const tx = db.transaction('settings', 'readwrite');
  tx.objectStore('settings').put({ key, value });
  await txDone(tx);
}

// Backup / Restore helpers
export async function getAllMedia() {
  const db = await openDB();
  const tx = db.transaction(['media', 'projects'], 'readonly');
  const [rawItems, projects] = await Promise.all([
    reqPromise(tx.objectStore('media').getAll()),
    reqPromise(tx.objectStore('projects').getAll())
  ]);
  const projMap = new Map(projects.map((p) => [p.id, p]));
  return rawItems.map((it) => hydrateMediaItem(it, projMap.get(it.projectId)));
}

export async function getAllSettings() {
  const db = await openDB();
  const tx = db.transaction('settings', 'readonly');
  return reqPromise(tx.objectStore('settings').getAll());
}

export async function importBackupRecords({ projects = [], media = [], settings = [] }, mode = 'merge') {
  const preparedMedia = [];
  for (const m of media) {
    if (m && m.id && m.projectId) {
      preparedMedia.push(await prepareMediaRecordForStore({ ...m }));
    }
  }
  const db = await openDB();
  const tx = db.transaction(['projects', 'media', 'settings'], 'readwrite');
  const pStore = tx.objectStore('projects');
  const mStore = tx.objectStore('media');
  const sStore = tx.objectStore('settings');

  if (mode === 'replace') {
    pStore.clear();
    mStore.clear();
  }

  for (const p of projects) {
    if (p && p.id) pStore.put(p);
  }
  for (const m of preparedMedia) {
    mStore.put(m);
  }
  for (const s of settings) {
    if (s && s.key !== undefined) sStore.put(s);
  }

  await txDone(tx);
}
