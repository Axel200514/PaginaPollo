export function buildImageKitUrl(rawUrl, transformation) {
  if (typeof rawUrl !== "string" || !rawUrl.includes("ik.imagekit.io")) {
    return rawUrl || "";
  }
  try {
    const parsed = new URL(rawUrl);
    if (transformation) {
      parsed.searchParams.set("tr", transformation);
    }
    return parsed.toString();
  } catch {
    return rawUrl;
  }
}

export function deriveImageVariants(item) {
  const baseSrc = item && typeof item.src === "string" ? item.src.trim() : "";
  const width = item && typeof item.width === "number" && item.width > 0 ? item.width : 0;
  const height = item && typeof item.height === "number" && item.height > 0 ? item.height : 0;

  if (!baseSrc.includes("ik.imagekit.io")) {
    return {
      width,
      height,
      thumbnailUrl: baseSrc,
      sampleUrl: baseSrc,
      fullUrl: baseSrc
    };
  }

  const thumbWidth = width > 0 ? Math.min(320, width) : 320;
  const sampleWidth = width > 0 ? Math.min(800, width) : 800;
  const fullWidth = width > 0 ? Math.min(1600, width) : 1600;

  const thumbnailUrl = buildImageKitUrl(baseSrc, `f-auto,q-60,w-${thumbWidth}`);
  const sampleUrl = buildImageKitUrl(baseSrc, `f-auto,q-80,w-${sampleWidth}`);
  const fullUrl = width > 0 && width <= 800
    ? sampleUrl
    : buildImageKitUrl(baseSrc, `f-auto,q-85,w-${fullWidth}`);

  return {
    width,
    height,
    thumbnailUrl,
    sampleUrl,
    fullUrl
  };
}

export class NetworkService {
  static listeners = new Set();
  static initialized = false;
  static observedSlow = false;
  static degraded = false;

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
}
