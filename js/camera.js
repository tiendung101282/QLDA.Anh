export async function createImageThumbnail(blob, maxDim = 480) {
  const url = URL.createObjectURL(blob);
  try {
    const img = await new Promise((resolve, reject) => {
      const i = new Image();
      i.onload = () => resolve(i);
      i.onerror = reject;
      i.src = url;
    });
    const ratio = Math.min(1, maxDim / Math.max(img.width || 1, img.height || 1));
    const w = Math.max(1, Math.round((img.width || maxDim) * ratio));
    const h = Math.max(1, Math.round((img.height || maxDim) * ratio));
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    const ctx = c.getContext('2d');
    ctx.drawImage(img, 0, 0, w, h);
    return {
      thumbDataUrl: c.toDataURL('image/jpeg', 0.78),
      width: img.width,
      height: img.height
    };
  } finally {
    URL.revokeObjectURL(url);
  }
}

export async function createVideoThumbnail(blob, maxDim = 480) {
  const url = URL.createObjectURL(blob);
  try {
    return await new Promise((resolve) => {
      const video = document.createElement('video');
      video.muted = true;
      video.playsInline = true;
      video.preload = 'metadata';
      video.src = url;

      let settled = false;
      const finish = (thumbDataUrl = null, duration = 0) => {
        if (settled) return;
        settled = true;
        resolve({ thumbDataUrl, duration });
      };

      const timeout = setTimeout(() => finish(null, video.duration || 0), 4000);

      video.onloadeddata = () => {
        const dur = Number.isFinite(video.duration) ? video.duration : 0;
        const seekTo = dur > 0.3 ? 0.2 : 0;
        if (seekTo > 0) {
          video.currentTime = seekTo;
        } else {
          captureFrame();
        }
      };

      const captureFrame = () => {
        clearTimeout(timeout);
        const vw = video.videoWidth || 640;
        const vh = video.videoHeight || 480;
        const ratio = Math.min(1, maxDim / Math.max(vw, vh));
        const w = Math.max(1, Math.round(vw * ratio));
        const h = Math.max(1, Math.round(vh * ratio));
        const c = document.createElement('canvas');
        c.width = w;
        c.height = h;
        const ctx = c.getContext('2d');
        ctx.drawImage(video, 0, 0, w, h);
        const dur = Number.isFinite(video.duration) ? video.duration : 0;
        finish(c.toDataURL('image/jpeg', 0.78), dur);
      };

      video.onseeked = captureFrame;
      video.onerror = () => {
        clearTimeout(timeout);
        finish(null, 0);
      };
    });
  } finally {
    URL.revokeObjectURL(url);
  }
}

export async function processCapturedFile(file) {
  const isVideo =
    (file.type && file.type.startsWith('video/')) ||
    /\.(mp4|mov|m4v|webm|3gp)$/i.test(file.name || '');

  if (isVideo) {
    const { thumbDataUrl, duration } = await createVideoThumbnail(file);
    return {
      type: 'video',
      mimeType: file.type || 'video/mp4',
      fileName: file.name || `video_${Date.now()}.mp4`,
      blob: file,
      thumbDataUrl,
      duration
    };
  }

  const { thumbDataUrl } = await createImageThumbnail(file);
  return {
    type: 'image',
    mimeType: file.type || 'image/jpeg',
    fileName: file.name || `photo_${Date.now()}.jpg`,
    blob: file,
    thumbDataUrl,
    duration: 0
  };
}

export async function rotateImageBlob(blob, degrees = 90) {
  const deg = ((degrees % 360) + 360) % 360;
  if (deg === 0) {
    const { thumbDataUrl } = await createImageThumbnail(blob);
    return { blob, thumbDataUrl };
  }
  const url = URL.createObjectURL(blob);
  try {
    const img = await new Promise((resolve, reject) => {
      const i = new Image();
      i.onload = () => resolve(i);
      i.onerror = reject;
      i.src = url;
    });
    const swap = deg === 90 || deg === 270;
    const outW = swap ? img.height : img.width;
    const outH = swap ? img.width : img.height;

    const c = document.createElement('canvas');
    c.width = outW;
    c.height = outH;
    const ctx = c.getContext('2d');
    ctx.translate(outW / 2, outH / 2);
    ctx.rotate((deg * Math.PI) / 180);
    ctx.drawImage(img, -img.width / 2, -img.height / 2);

    const outBlob = await new Promise((resolve) => c.toBlob(resolve, 'image/jpeg', 0.93));
    c.width = 1;
    c.height = 1;
    const { thumbDataUrl } = await createImageThumbnail(outBlob);
    return { blob: outBlob, thumbDataUrl };
  } finally {
    URL.revokeObjectURL(url);
  }
}

export class OrientationWatcher {
  constructor(onChange = () => {}) {
    this.onChange = onChange;
    this.gravity = null; // { x, y, z }
    this.physicalDeg = 0; // 0 (portrait), 90 (cw landscape), 270 (ccw landscape), 180
    this.listening = false;
    this._handler = (e) => this._onMotion(e);
  }

  static isAppleDevice() {
    if (typeof navigator === 'undefined') return false;
    return /iPhone|iPad|iPod/i.test(navigator.userAgent) ||
      (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  }

  async requestPermission() {
    if (
      typeof DeviceMotionEvent !== 'undefined' &&
      typeof DeviceMotionEvent.requestPermission === 'function'
    ) {
      try {
        const res = await DeviceMotionEvent.requestPermission();
        return res === 'granted';
      } catch {
        return false;
      }
    }
    return true;
  }

  start() {
    if (this.listening || typeof window === 'undefined') return;
    window.addEventListener('devicemotion', this._handler);
    this.listening = true;
  }

  stop() {
    if (!this.listening || typeof window === 'undefined') return;
    window.removeEventListener('devicemotion', this._handler);
    this.listening = false;
  }

  _onMotion(e) {
    const ag = e.accelerationIncludingGravity;
    if (!ag || typeof ag.x !== 'number' || typeof ag.y !== 'number') return;
    this.gravity = { x: ag.x, y: ag.y, z: ag.z || 0 };

    // Ignore when device is held nearly flat parallel to ground
    if (Math.hypot(ag.x, ag.y) < 4.2) return;

    const axisSign = OrientationWatcher.isAppleDevice() ? -1 : 1;
    const ux = axisSign * ag.x;
    const uy = axisSign * ag.y;

    let next = this.physicalDeg;
    if (Math.abs(ux) > Math.abs(uy) * 1.25) {
      next = ux > 0 ? 270 : 90;
    } else if (Math.abs(uy) > Math.abs(ux) * 1.25) {
      next = uy < 0 ? 180 : 0;
    }

    if (next !== this.physicalDeg) {
      this.physicalDeg = next;
      this.onChange(next);
    }
  }
}

export class LiveCameraController {
  constructor(videoEl) {
    this.videoEl = videoEl;
    this.stream = null;
    this.audioStream = null;
    this.recorder = null;
    this.recordedChunks = [];
    this.facingMode = 'environment';
  }

  async start() {
    this.stop();
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      throw new Error('Trình duyệt không hỗ trợ Camera trực tiếp. Hãy dùng Camera gốc iPhone.');
    }
    this.stream = await navigator.mediaDevices.getUserMedia({
      video: {
        facingMode: { ideal: this.facingMode },
        width: { ideal: 1920 },
        height: { ideal: 1440 }
      },
      audio: false
    });
    this.videoEl.srcObject = this.stream;
    await this.videoEl.play();
  }

  async toggleFacing() {
    this.facingMode = this.facingMode === 'environment' ? 'user' : 'environment';
    await this.start();
  }

  stop() {
    if (this.recorder && this.recorder.state !== 'inactive') {
      try {
        this.recorder.stop();
      } catch {}
    }
    if (this.stream) {
      for (const track of this.stream.getTracks()) {
        track.stop();
      }
      this.stream = null;
    }
    if (this.audioStream) {
      for (const track of this.audioStream.getTracks()) {
        track.stop();
      }
      this.audioStream = null;
    }
    if (this.videoEl) {
      this.videoEl.srcObject = null;
    }
  }

  static computeCropRect(vw, vh, ratioKey = 'full') {
    const safeW = vw || 1280;
    const safeH = vh || 720;
    if (!ratioKey || ratioKey === 'full') {
      return { sx: 0, sy: 0, sw: safeW, sh: safeH, aspect: safeW / safeH };
    }
    const isPortrait = safeH > safeW;
    let target = safeW / safeH;
    if (ratioKey === '4:3') target = isPortrait ? 3 / 4 : 4 / 3;
    else if (ratioKey === '16:9') target = isPortrait ? 9 / 16 : 16 / 9;
    else if (ratioKey === '1:1') target = 1;

    const current = safeW / safeH;
    let sw = safeW;
    let sh = safeH;
    let sx = 0;
    let sy = 0;
    if (current > target + 0.001) {
      sw = Math.max(1, Math.round(safeH * target));
      sx = Math.round((safeW - sw) / 2);
    } else if (current < target - 0.001) {
      sh = Math.max(1, Math.round(safeW / target));
      sy = Math.round((safeH - sh) / 2);
    }
    return { sx, sy, sw, sh, aspect: sw / sh };
  }

  /**
   * Captures a clean photo (NO metadata watermark) matching the selected viewfinder aspect ratio
   * and auto-rotates if the camera stream is locked to portrait while holding the phone sideways.
   */
  async snapCleanPhoto(ratioKey = 'full', rotateDeg = 0) {
    const vw = this.videoEl.videoWidth || 1280;
    const vh = this.videoEl.videoHeight || 720;
    const { sx, sy, sw, sh } = LiveCameraController.computeCropRect(vw, vh, ratioKey);
    const deg = ((rotateDeg % 360) + 360) % 360;
    const swap = deg === 90 || deg === 270;

    const c = document.createElement('canvas');
    c.width = swap ? sh : sw;
    c.height = swap ? sw : sh;
    const ctx = c.getContext('2d');

    if (deg !== 0) {
      ctx.translate(c.width / 2, c.height / 2);
      ctx.rotate((deg * Math.PI) / 180);
      ctx.drawImage(this.videoEl, sx, sy, sw, sh, -sw / 2, -sh / 2, sw, sh);
    } else {
      ctx.drawImage(this.videoEl, sx, sy, sw, sh, 0, 0, sw, sh);
    }

    const blob = await new Promise((resolve) => c.toBlob(resolve, 'image/jpeg', 0.93));
    const thumbDataUrl = c.toDataURL('image/jpeg', 0.78);
    c.width = 1;
    c.height = 1;
    return {
      type: 'image',
      mimeType: 'image/jpeg',
      fileName: `IMG_${Date.now()}.jpg`,
      blob,
      thumbDataUrl,
      duration: 0
    };
  }

  async startVideoRecording() {
    if (!this.stream || typeof MediaRecorder === 'undefined') {
      throw new Error('Thiết bị không hỗ trợ quay video trực tiếp trong web. Hãy dùng nút Quay gốc iPhone.');
    }

    // Grab microphone lazily so Photo <-> Video switching is instant without restarting camera
    if (!this.audioStream) {
      try {
        this.audioStream = await navigator.mediaDevices.getUserMedia({ audio: true });
      } catch {
        this.audioStream = null;
      }
    }

    const combinedStream = new MediaStream([
      ...this.stream.getVideoTracks(),
      ...(this.audioStream ? this.audioStream.getAudioTracks() : [])
    ]);

    const candidates = [
      'video/mp4;codecs=avc1',
      'video/mp4',
      'video/webm;codecs=vp9,opus',
      'video/webm;codecs=vp8,opus',
      'video/webm'
    ];
    let mimeType = '';
    for (const c of candidates) {
      if (MediaRecorder.isTypeSupported && MediaRecorder.isTypeSupported(c)) {
        mimeType = c;
        break;
      }
    }
    this.recordedChunks = [];
    this.recorder = mimeType
      ? new MediaRecorder(combinedStream, { mimeType })
      : new MediaRecorder(combinedStream);

    this.recorder.ondataavailable = (e) => {
      if (e.data && e.data.size > 0) {
        this.recordedChunks.push(e.data);
      }
    };
    this.recorder.start(250);
  }

  stopVideoRecording() {
    return new Promise((resolve, reject) => {
      if (!this.recorder || this.recorder.state === 'inactive') {
        reject(new Error('Chưa bắt đầu quay'));
        return;
      }
      const mimeType = this.recorder.mimeType || 'video/mp4';
      const ext = mimeType.includes('mp4') ? 'mp4' : 'webm';
      this.recorder.onstop = async () => {
        const blob = new Blob(this.recordedChunks, { type: mimeType });
        this.recordedChunks = [];
        const { thumbDataUrl, duration } = await createVideoThumbnail(blob);
        resolve({
          type: 'video',
          mimeType,
          fileName: `VID_${Date.now()}.${ext}`,
          blob,
          thumbDataUrl,
          duration
        });
      };
      this.recorder.stop();
    });
  }
}
