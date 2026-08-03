export function isImageKitUrl(rawUrl) {
  if (typeof rawUrl !== "string") return false;
  try {
    const parsed = new URL(rawUrl.trim());
    return parsed.protocol === "https:" && parsed.hostname === "ik.imagekit.io";
  } catch {
    return false;
  }
}

export function sanitizeImageUrl(rawUrl) {
  if (typeof rawUrl !== "string") return "";
  const trimmed = rawUrl.trim();
  if (!trimmed) return "";
  if (isImageKitUrl(trimmed)) return trimmed;
  if (/^(?:\.\.?\/|\/(?!\/))/.test(trimmed) && !/[\r\n\t]/.test(trimmed)) {
    return trimmed;
  }
  return "";
}

export function buildImageKitUrl(rawUrl, transformation) {
  if (!isImageKitUrl(rawUrl)) {
    return sanitizeImageUrl(rawUrl);
  }
  try {
    const parsed = new URL(rawUrl.trim());
    if (transformation) {
      parsed.searchParams.set("tr", transformation);
    }
    return parsed.toString();
  } catch {
    return "";
  }
}

export function deriveImageVariants(item) {
  const baseSrc = sanitizeImageUrl(item?.src);
  const width = typeof item?.width === "number" && item.width > 0 ? item.width : 0;
  const height = typeof item?.height === "number" && item.height > 0 ? item.height : 0;

  if (!isImageKitUrl(baseSrc)) {
    return { width, height, thumbnailUrl: baseSrc, sampleUrl: baseSrc, fullUrl: baseSrc };
  }

  if (isImageKitUrl(item?.thumbnailUrl) && isImageKitUrl(item?.sampleUrl) && isImageKitUrl(item?.fullUrl)) {
    return {
      width,
      height,
      thumbnailUrl: item.thumbnailUrl.trim(),
      sampleUrl: item.sampleUrl.trim(),
      fullUrl: item.fullUrl.trim()
    };
  }

  const pickWidth = (max) => (width > 0 ? Math.min(max, width) : max);
  const thumbnailUrl = buildImageKitUrl(baseSrc, `f-auto,q-60,w-${pickWidth(320)}`);
  const sampleUrl = buildImageKitUrl(baseSrc, `f-auto,q-80,w-${pickWidth(800)}`);
  const fullUrl = width > 0 && width <= 800
    ? sampleUrl
    : buildImageKitUrl(baseSrc, `f-auto,q-85,w-${pickWidth(1600)}`);

  return { width, height, thumbnailUrl, sampleUrl, fullUrl };
}

export class NetworkService {
  static listeners = new Set();
  static initialized = false;
  static observedSlow = false;
  static degraded = false;
  static fastImageStreak = 0;
  static slowImageStreak = 0;
  static verySlowImageStreak = 0;
  static imageErrorStreak = 0;
  static imageTimeoutStreak = 0;
  static slowEnteredAt = 0;

  static getConnection() {
    if (typeof navigator === "undefined") return null;
    return navigator.connection || navigator.mozConnection || navigator.webkitConnection || null;
  }

  static hasStrongConnectionHint() {
    const conn = this.getConnection();
    if (!conn || conn.saveData === true) return false;
    const type = typeof conn.effectiveType === "string" ? conn.effectiveType.toLowerCase() : "";
    if (type !== "4g") return false;
    const goodDownlink = typeof conn.downlink !== "number" || conn.downlink === 0 || conn.downlink >= 3.2;
    const goodRtt = typeof conn.rtt !== "number" || conn.rtt === 0 || conn.rtt < 250;
    return goodDownlink && goodRtt;
  }

  static isSlowConnectionDetected() {
    const conn = this.getConnection();
    if (!conn) return false;
    if (conn.saveData === true) return true;
    const type = typeof conn.effectiveType === "string" ? conn.effectiveType.toLowerCase() : "";
    if (type === "slow-2g" || type === "2g" || type === "3g") return true;
    if (typeof conn.downlink === "number" && conn.downlink > 0 && conn.downlink <= 0.75) return true;
    if (typeof conn.rtt === "number" && conn.rtt >= 550) return true;
    return false;
  }

  static isSlowNetwork() {
    return this.isSlowConnectionDetected() || this.observedSlow;
  }

  static isMediumLatency() {
    if (this.degraded) return true;
    const conn = this.getConnection();
    if (!conn) return false;
    const rtt = typeof conn.rtt === "number" ? conn.rtt : 0;
    const downlink = typeof conn.downlink === "number" ? conn.downlink : 0;
    if (rtt >= 350) return true;
    if (downlink > 0 && downlink <= 1.7) return true;
    if (rtt >= 200 && downlink > 0 && downlink <= 3) return true;
    return false;
  }

  static getNetworkTier() {
    if (this.isSlowNetwork()) return "slow";
    if (this.isMediumLatency()) return "medium";
    return "fast";
  }

  static withTierCheck(updateFn) {
    const conn = this.getConnection();
    if (conn && conn.saveData === true) return;
    const prevTier = this.getNetworkTier();
    updateFn();
    if (prevTier !== this.getNetworkTier()) {
      this.notifyChange();
    }
  }

  static recordImageLoad(durationMs, isSubstantialAsset = false) {
    if (typeof durationMs !== "number" || !Number.isFinite(durationMs) || durationMs < 25) return;
    this.withTierCheck(() => {
      const canDegrade = !isSubstantialAsset && !this.hasStrongConnectionHint();
      if (canDegrade && durationMs >= 2500) {
        this.fastImageStreak = 0;
        this.slowImageStreak += 1;
        this.verySlowImageStreak += 1;
        if (this.verySlowImageStreak >= 3) {
          this.observedSlow = true;
          this.degraded = true;
          this.slowEnteredAt = Date.now();
        } else if (this.slowImageStreak >= 3) {
          this.degraded = true;
        }
      } else if (canDegrade && durationMs >= 1500) {
        this.fastImageStreak = 0;
        this.verySlowImageStreak = 0;
        this.slowImageStreak += 1;
        if (this.slowImageStreak >= 3) {
          this.degraded = true;
        }
      } else if (durationMs < 500) {
        this.slowImageStreak = 0;
        this.verySlowImageStreak = 0;
        this.imageErrorStreak = 0;
        this.imageTimeoutStreak = 0;
        const canRecover = isSubstantialAsset || durationMs < 400;
        const required = isSubstantialAsset ? 3 : 6;
        const minWaitMs = this.observedSlow ? 15000 : 0;
        if (
          canRecover &&
          !this.isSlowConnectionDetected() &&
          (this.observedSlow || this.degraded) &&
          Date.now() - this.slowEnteredAt >= minWaitMs
        ) {
          this.fastImageStreak += 1;
          if (this.fastImageStreak >= required) {
            this.fastImageStreak = 0;
            if (this.observedSlow) this.observedSlow = false;
            else this.degraded = false;
          }
        }
      } else {
        this.slowImageStreak = 0;
        this.verySlowImageStreak = 0;
      }
    });
  }

  static recordImageError() {
    this.withTierCheck(() => {
      this.fastImageStreak = 0;
      this.imageErrorStreak += 1;
      const slowThreshold = this.hasStrongConnectionHint() ? 8 : 5;
      if (this.imageErrorStreak >= slowThreshold) {
        this.observedSlow = true;
        this.degraded = true;
        this.slowEnteredAt = Date.now();
      } else if (this.imageErrorStreak >= 3) {
        this.degraded = true;
      }
    });
  }

  static recordImageTimeout() {
    this.withTierCheck(() => {
      this.fastImageStreak = 0;
      this.imageTimeoutStreak += 1;
      if (this.imageTimeoutStreak >= 4) {
        this.observedSlow = true;
        this.degraded = true;
        this.slowEnteredAt = Date.now();
      } else if (this.imageTimeoutStreak >= 2) {
        this.degraded = true;
      }
    });
  }

  static measureAndRecordImageLoad(url, startedAt = 0, allowFallback = true, isSubstantialAsset = false) {
    let measuredMs = 0;
    let hasTiming = false;
    if (url && typeof performance !== "undefined" && typeof performance.getEntriesByName === "function") {
      const entries = performance.getEntriesByName(url);
      const last = entries && entries.length > 0 ? entries[entries.length - 1] : null;
      if (last && typeof last.duration === "number") {
        hasTiming = true;
        measuredMs = (last.requestStart > 0 && last.responseEnd >= last.requestStart)
          ? (last.responseEnd - last.requestStart)
          : last.duration;
      }
    }
    if (!hasTiming && allowFallback && startedAt > 0) {
      const now = typeof performance !== "undefined" ? performance.now() : Date.now();
      measuredMs = now - startedAt;
    }
    if (measuredMs >= 25) {
      this.recordImageLoad(measuredMs, isSubstantialAsset);
    }
  }

  static getAdaptiveConfig() {
    const tier = this.getNetworkTier();
    const isWide = typeof window !== "undefined" && window.innerWidth >= 768;

    if (tier === "slow") {
      return {
        isDataSaver: true,
        cardRootMargin: "160px",
        directSampleInGrid: false,
        upgradeGridToSample: false,
        maxConcurrentBaseLoads: 3,
        maxConcurrentUpgrades: 0,
        preloadFullInLightbox: false
      };
    }

    if (tier === "medium") {
      return {
        isDataSaver: false,
        cardRootMargin: "240px",
        directSampleInGrid: false,
        upgradeGridToSample: true,
        maxConcurrentBaseLoads: 4,
        maxConcurrentUpgrades: 2,
        preloadFullInLightbox: false
      };
    }

    return {
      isDataSaver: false,
      cardRootMargin: isWide ? "320px" : "360px",
      directSampleInGrid: !isWide,
      upgradeGridToSample: true,
      maxConcurrentBaseLoads: 6,
      maxConcurrentUpgrades: isWide ? 4 : 6,
      preloadFullInLightbox: true
    };
  }

  static init() {
    if (this.initialized) return;
    this.initialized = true;
    const conn = this.getConnection();
    if (conn && typeof conn.addEventListener === "function") {
      conn.addEventListener("change", () => {
        this.fastImageStreak = 0;
        this.slowImageStreak = 0;
        this.verySlowImageStreak = 0;
        this.imageErrorStreak = 0;
        this.imageTimeoutStreak = 0;
        this.slowEnteredAt = 0;
        if (!this.isSlowConnectionDetected()) {
          this.observedSlow = false;
          this.degraded = false;
        }
        this.notifyChange();
      });
    }
    this.syncBodyClass();
  }

  static syncBodyClass() {
    if (typeof document !== "undefined" && document.body) {
      document.body.classList.toggle("data-saver-active", this.isSlowNetwork());
    }
  }

  static notifyChange() {
    this.syncBodyClass();
    const config = this.getAdaptiveConfig();
    for (const cb of this.listeners) {
      try { cb(config); } catch {}
    }
  }

  static subscribe(callback) {
    if (typeof callback !== "function") return () => {};
    this.init();
    this.listeners.add(callback);
    return () => {
      this.listeners.delete(callback);
    };
  }
}
