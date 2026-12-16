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
  const tx = db.transaction('projects', 'readonly');
  const all = await reqPromise(tx.objectStore('projects').getAll());
  return all.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
}

export async function getProject(id) {
  const db = await openDB();
  const tx = db.transaction('projects', 'readonly');
  return reqPromise(tx.objectStore('projects').get(id));
}

export async function saveProject(project) {
  const db = await openDB();
  const tx = db.transaction('projects', 'readwrite');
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
    ...project,
    updatedAt: now
  };
  tx.objectStore('projects').put(record);
  await txDone(tx);
  return record;
}

export async function deleteProject(projectId) {
  const db = await openDB();
  const media = await getMediaByProject(projectId);
  const tx = db.transaction(['projects', 'media'], 'readwrite');
  tx.objectStore('projects').delete(projectId);
  const mStore = tx.objectStore('media');
  for (const item of media) {
    mStore.delete(item.id);
  }
  await txDone(tx);
}

// Media
export async function getMediaByProject(projectId) {
  const db = await openDB();
  const tx = db.transaction('media', 'readonly');
  const idx = tx.objectStore('media').index('projectId');
  const items = await reqPromise(idx.getAll(projectId));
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
  const db = await openDB();
  const tx = db.transaction(['media', 'projects'], 'readwrite');
  const mStore = tx.objectStore('media');
  if (typeof mediaItem.sortOrder !== 'number') {
    const existing = await reqPromise(mStore.index('projectId').getAll(mediaItem.projectId));
    const customOrders = existing
      .map((m) => m.sortOrder)
      .filter((v) => typeof v === 'number' && v >= 0);
    if (customOrders.length > 0) {
      mediaItem.sortOrder = Math.max(...customOrders) + 1;
    } else {
      mediaItem.sortOrder = -(mediaItem.capturedAt || Date.now());
    }
  }
  mStore.put(mediaItem);
  const pStore = tx.objectStore('projects');
  const proj = await reqPromise(pStore.get(mediaItem.projectId));
  if (proj) {
    proj.updatedAt = Date.now();
    pStore.put(proj);
  }
  await txDone(tx);
  return mediaItem;
}

export async function saveMediaOrder(orderedItems) {
  const db = await openDB();
  const tx = db.transaction('media', 'readwrite');
  const mStore = tx.objectStore('media');
  orderedItems.forEach((item, idx) => {
    item.sortOrder = idx;
    mStore.put(item);
  });
  await txDone(tx);
}

export async function updateMedia(mediaItem) {
  const db = await openDB();
  const tx = db.transaction('media', 'readwrite');
  tx.objectStore('media').put(mediaItem);
  await txDone(tx);
  return mediaItem;
}

export async function deleteMedia(mediaId) {
  const db = await openDB();
  const tx = db.transaction('media', 'readwrite');
  tx.objectStore('media').delete(mediaId);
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
  const tx = db.transaction('media', 'readonly');
  return reqPromise(tx.objectStore('media').getAll());
}

export async function getAllSettings() {
  const db = await openDB();
  const tx = db.transaction('settings', 'readonly');
  return reqPromise(tx.objectStore('settings').getAll());
}

export async function importBackupRecords({ projects = [], media = [], settings = [] }, mode = 'merge') {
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
  for (const m of media) {
    if (m && m.id && m.projectId) mStore.put(m);
  }
  for (const s of settings) {
    if (s && s.key !== undefined) sStore.put(s);
  }

  await txDone(tx);
}
