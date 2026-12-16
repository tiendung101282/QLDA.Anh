export class GPSManager {
  constructor() {
    this.latest = null; // { lat, lng, accuracy, timestamp }
    this.watchId = null;
    this.listeners = new Set();
    this.geocodeCache = new Map();
    this.status = 'idle'; // idle | locating | ready | error | unsupported
    this.errorMsg = '';
  }

  onChange(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  _notify() {
    for (const fn of this.listeners) {
      try {
        fn({
          status: this.status,
          position: this.latest,
          errorMsg: this.errorMsg
        });
      } catch (e) {
        console.error(e);
      }
    }
  }

  startWatch() {
    if (!('geolocation' in navigator)) {
      this.status = 'unsupported';
      this.errorMsg = 'Trình duyệt không hỗ trợ GPS';
      this._notify();
      return;
    }
    if (this.watchId !== null) return;
    this.status = 'locating';
    this._notify();

    this.watchId = navigator.geolocation.watchPosition(
      (pos) => {
        this.latest = {
          lat: pos.coords.latitude,
          lng: pos.coords.longitude,
          accuracy: Math.round(pos.coords.accuracy || 0),
          timestamp: pos.timestamp || Date.now()
        };
        this.status = 'ready';
        this.errorMsg = '';
        this._notify();
      },
      (err) => {
        this.status = 'error';
        if (err.code === 1) {
          this.errorMsg = 'Chưa cấp quyền Vị trí (GPS)';
        } else if (err.code === 2) {
          this.errorMsg = 'Không bắt được tín hiệu GPS';
        } else {
          this.errorMsg = 'Quá thời gian chờ GPS';
        }
        this._notify();
      },
      {
        enableHighAccuracy: true,
        timeout: 15000,
        maximumAge: 10000
      }
    );
  }

  stopWatch() {
    if (this.watchId !== null && 'geolocation' in navigator) {
      navigator.geolocation.clearWatch(this.watchId);
      this.watchId = null;
    }
  }

  refreshOnce(timeoutMs = 8000) {
    return new Promise((resolve) => {
      if (!('geolocation' in navigator)) {
        resolve(this.latest);
        return;
      }
      this.status = 'locating';
      this._notify();
      navigator.geolocation.getCurrentPosition(
        (pos) => {
          this.latest = {
            lat: pos.coords.latitude,
            lng: pos.coords.longitude,
            accuracy: Math.round(pos.coords.accuracy || 0),
            timestamp: pos.timestamp || Date.now()
          };
          this.status = 'ready';
          this.errorMsg = '';
          this._notify();
          resolve(this.latest);
        },
        () => {
          if (!this.latest) {
            this.status = 'error';
          } else {
            this.status = 'ready';
          }
          this._notify();
          resolve(this.latest);
        },
        {
          enableHighAccuracy: true,
          timeout: timeoutMs,
          maximumAge: 5000
        }
      );
    });
  }

  static formatCoords(lat, lng, accuracy = null) {
    if (typeof lat !== 'number' || typeof lng !== 'number' || Number.isNaN(lat) || Number.isNaN(lng)) {
      return 'Chưa có tọa độ';
    }
    const base = `${lat.toFixed(6)}, ${lng.toFixed(6)}`;
    if (typeof accuracy === 'number' && accuracy > 0) {
      return `${base} (±${accuracy}m)`;
    }
    return base;
  }

  static getMapsUrl(lat, lng) {
    if (typeof lat !== 'number' || typeof lng !== 'number') return null;
    return `https://maps.google.com/?q=${lat.toFixed(6)},${lng.toFixed(6)}`;
  }

  async reverseGeocode(lat, lng) {
    if (typeof lat !== 'number' || typeof lng !== 'number') return null;
    const key = `${lat.toFixed(4)},${lng.toFixed(4)}`;
    if (this.geocodeCache.has(key)) {
      return this.geocodeCache.get(key);
    }
    if (!navigator.onLine) return null;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 4500);
    try {
      const url = `https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=${encodeURIComponent(
        lat
      )}&lon=${encodeURIComponent(lng)}&accept-language=vi&zoom=18`;
      const res = await fetch(url, {
        signal: controller.signal,
        headers: { Accept: 'application/json' }
      });
      if (!res.ok) return null;
      const data = await res.json();
      const addr = data.address || {};
      const parts = [
        [addr.house_number, addr.road].filter(Boolean).join(' ').trim(),
        addr.suburb || addr.quarter || addr.village || addr.hamlet || addr.neighbourhood,
        addr.city_district || addr.district || addr.town || addr.county,
        addr.city || addr.state || addr.province
      ].filter(Boolean);
      const formatted = parts.length > 0 ? [...new Set(parts)].join(', ') : (data.display_name || null);
      if (formatted) {
        if (this.geocodeCache.size >= 50) {
          const firstKey = this.geocodeCache.keys().next().value;
          this.geocodeCache.delete(firstKey);
        }
        this.geocodeCache.set(key, formatted);
      }
      return formatted;
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  }
}
