import { NetworkService, deriveImageVariants, isImageKitUrl } from "../core/services/network.service.js";
import {
    TaskQueue,
    canAutoUpgradeImage,
    canDirectLoadGridImage,
    settleWithTimeout
} from "../shared/utils/image-upgrade-queue.utils.js";

const galleryContainer = document.getElementById("gallery-container");
const galleryTemplate = document.getElementById("gallery-card-template");
const lightboxTemplate = document.getElementById("lightbox-template");

function createAudioPlayer() {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    let audioCtx = null;
    return () => {
        if (!AudioCtx) return;
        try {
            if (!audioCtx) audioCtx = new AudioCtx();
            if (audioCtx.state === "suspended") audioCtx.resume();
            const osc = audioCtx.createOscillator();
            const gain = audioCtx.createGain();
            osc.type = "sine";
            osc.frequency.setValueAtTime(900, audioCtx.currentTime);
            osc.frequency.exponentialRampToValueAtTime(150, audioCtx.currentTime + 0.05);
            gain.gain.setValueAtTime(0.15, audioCtx.currentTime);
            gain.gain.exponentialRampToValueAtTime(0.001, audioCtx.currentTime + 0.05);
            osc.connect(gain);
            gain.connect(audioCtx.destination);
            osc.start();
            osc.stop(audioCtx.currentTime + 0.05);
        } catch {}
    };
}

class LightboxViewer {
    constructor(template) {
        this.root = null;
        this.img = null;
        this.title = null;
        this.activeDims = null;
        this.renderSeq = 0;
        this.isOpen = false;
        this.scrollPosition = 0;
        this.upgradeTimer = null;
        this.boundPreventScroll = () => window.scrollTo(0, this.scrollPosition);
        this.boundKeydown = (e) => {
            if (e.key === "Escape" && this.isOpen) this.close();
        };
        this.boundResize = () => {
            if (this.isOpen) this.applyBoxSize();
        };

        if (template) {
            const clone = template.content.cloneNode(true);
            this.root = clone.querySelector(".image-lightbox");
            this.img = clone.querySelector(".lightbox-img");
            this.title = clone.querySelector(".image-lightbox-title");
            if (this.root) {
                document.body.appendChild(this.root);
                this.root.addEventListener("click", (e) => {
                    if (e.target === this.root) this.close();
                });
            }
        }
        window.addEventListener("keydown", this.boundKeydown);
        window.addEventListener("resize", this.boundResize);
    }

    applyBoxSize() {
        if (!this.img) return;
        if (!this.activeDims || this.activeDims.width <= 0 || this.activeDims.height <= 0) {
            this.img.style.removeProperty("--lb-w");
            this.img.style.removeProperty("--lb-h");
            return;
        }
        const { width, height, maxNativeWidth } = this.activeDims;
        const targetW = maxNativeWidth > 0 ? Math.min(maxNativeWidth, width) : width;
        const targetH = targetW * (height / width);
        const maxW = window.innerWidth * 0.9;
        const maxH = window.innerHeight * (window.innerWidth <= 1024 ? 0.75 : 0.9);
        const scale = Math.min(maxW / targetW, maxH / targetH, 1);
        this.img.style.setProperty("--lb-w", `${Math.round(targetW * scale)}px`);
        this.img.style.setProperty("--lb-h", `${Math.round(targetH * scale)}px`);
    }

    clearTimers() {
        if (this.upgradeTimer) {
            clearTimeout(this.upgradeTimer);
            this.upgradeTimer = null;
        }
    }

    swapImage(sourceImg, targetUrl, seq, afterSwap = null) {
        const apply = () => {
            if (!this.isOpen || this.renderSeq !== seq || !this.img) return;
            this.img.decoding = "sync";
            this.img.src = targetUrl;
            if (typeof afterSwap === "function") afterSwap();
        };
        if (sourceImg && typeof sourceImg.decode === "function") {
            settleWithTimeout(sourceImg.decode(), apply, 300);
        } else {
            apply();
        }
    }

    loadProgressive(urls, seq) {
        if (urls.length === 0) return;

        const loadStep = (stepIndex) => {
            const targetUrl = urls[stepIndex];
            if (!targetUrl || !this.isOpen || this.renderSeq !== seq) return;
            const startedAt = typeof performance !== "undefined" ? performance.now() : Date.now();
            let settled = false;
            const loader = new Image();
            loader.decoding = "async";

            const finish = () => {
                if (settled) return;
                settled = true;
                this.clearTimers();
            };

            loader.onload = () => {
                finish();
                if (!this.isOpen || this.renderSeq !== seq) return;
                NetworkService.measureAndRecordImageLoad(targetUrl, startedAt, true, true);
                this.swapImage(loader, targetUrl, seq, () => {
                    if (stepIndex + 1 < urls.length && NetworkService.getAdaptiveConfig().preloadFullInLightbox) {
                        loadStep(stepIndex + 1);
                    }
                });
            };

            loader.onerror = () => {
                finish();
                if (!this.isOpen || this.renderSeq !== seq) return;
                NetworkService.recordImageError();
            };

            this.upgradeTimer = setTimeout(() => {
                if (settled || !this.isOpen || this.renderSeq !== seq) return;
                if (loader.complete && loader.naturalWidth > 0) loader.onload();
                else loader.onerror();
            }, 12000);

            loader.src = targetUrl;
            if (loader.complete && loader.naturalWidth > 0) loader.onload();
        };

        loadStep(0);
    }

    open(item, currentPreviewSrc = "", fallbackDims = null) {
        if (!this.root || !this.img || !this.title || !item) return;

        this.clearTimers();
        const seq = ++this.renderSeq;
        this.isOpen = true;

        const config = NetworkService.getAdaptiveConfig();
        const titleText = item.title || item.alt || "Brahma";
        this.title.textContent = titleText;
        this.img.alt = item.alt || titleText;

        const natW = item.width > 0 ? item.width : (fallbackDims?.width || 0);
        const natH = item.height > 0 ? item.height : (fallbackDims?.height || 0);
        const isImageKit = isImageKitUrl(item.src);
        this.activeDims = natW > 0 && natH > 0
            ? { width: natW, height: natH, maxNativeWidth: isImageKit ? 1600 : 0 }
            : null;
        this.applyBoxSize();

        const immediateSrc = currentPreviewSrc || item.thumbnailUrl || item.sampleUrl || item.fullUrl;
        this.img.src = immediateSrc;

        const upgradeSteps = [];
        if (item.sampleUrl && item.sampleUrl !== immediateSrc) {
            upgradeSteps.push(item.sampleUrl);
        }
        if (
            config.preloadFullInLightbox &&
            item.fullUrl &&
            item.fullUrl !== immediateSrc &&
            !upgradeSteps.includes(item.fullUrl)
        ) {
            upgradeSteps.push(item.fullUrl);
        }

        this.loadProgressive(upgradeSteps, seq);

        this.scrollPosition = window.scrollY;
        window.addEventListener("scroll", this.boundPreventScroll);
        document.body.classList.add("lightbox-open");
        document.documentElement.classList.add("lightbox-open");
        this.root.classList.add("active");
    }

    close() {
        if (!this.root) return;
        this.isOpen = false;
        this.renderSeq += 1;
        this.clearTimers();
        this.root.classList.remove("active");
        document.body.classList.remove("lightbox-open");
        document.documentElement.classList.remove("lightbox-open");
        window.removeEventListener("scroll", this.boundPreventScroll);
    }
}

class GalleryController {
    constructor(container, cardTemplate, lightbox, playClick) {
        this.container = container;
        this.cardTemplate = cardTemplate;
        this.lightbox = lightbox;
        this.playClick = playClick;
        this.columns = [];
        this.columnHeights = [];
        this.cards = [];
        this.sharedObserver = null;
        this.sharedObserverMargin = null;
        this.observedCards = new Map();
        this.upgradeTriggers = new Set();
        this.resizeTimer = null;

        this.baseQueue = new TaskQueue({
            getMaxConcurrent: () => Math.max(1, NetworkService.getAdaptiveConfig().maxConcurrentBaseLoads),
            slotTimeoutMs: 8000,
            onIdle: () => this.upgradeQueue.drain()
        });
        this.upgradeQueue = new TaskQueue({
            getMaxConcurrent: () => NetworkService.getAdaptiveConfig().maxConcurrentUpgrades,
            slotTimeoutMs: 20000,
            isPaused: () => !NetworkService.getAdaptiveConfig().directSampleInGrid && this.baseQueue.hasPending()
        });

        NetworkService.init();
        NetworkService.subscribe((cfg) => {
            this.getSharedObserver();
            if (cfg.isDataSaver || cfg.maxConcurrentUpgrades <= 0) {
                this.upgradeQueue.flush();
            } else {
                for (const trigger of Array.from(this.upgradeTriggers)) {
                    try { trigger(); } catch {}
                }
                this.upgradeQueue.drain();
            }
        });

        window.addEventListener("resize", () => {
            if (this.resizeTimer) clearTimeout(this.resizeTimer);
            this.resizeTimer = setTimeout(() => {
                if (this.getOptimalColumnCount() !== this.columns.length && this.cards.length > 0) {
                    this.distributeCards();
                }
            }, 150);
        });
    }

    getOptimalColumnCount() {
        return window.innerWidth <= 1024 ? 2 : 3;
    }

    distributeCards() {
        this.container.textContent = "";
        const colCount = this.getOptimalColumnCount();
        this.columns = [];
        this.columnHeights = new Array(colCount).fill(0);
        const fragments = [];

        for (let i = 0; i < colCount; i += 1) {
            const col = document.createElement("div");
            col.className = "gallery-col";
            this.container.appendChild(col);
            this.columns.push(col);
            fragments.push(document.createDocumentFragment());
        }

        for (const entry of this.cards) {
            let shortest = 0;
            for (let i = 1; i < this.columnHeights.length; i += 1) {
                if (this.columnHeights[i] < this.columnHeights[shortest]) {
                    shortest = i;
                }
            }
            fragments[shortest].appendChild(entry.card);
            this.columnHeights[shortest] += entry.ratio;
        }

        for (let i = 0; i < this.columns.length; i += 1) {
            this.columns[i].appendChild(fragments[i]);
        }
    }

    getSharedObserver() {
        if (!("IntersectionObserver" in window)) return null;
        const margin = NetworkService.getAdaptiveConfig().cardRootMargin;
        if (this.sharedObserver && this.sharedObserverMargin === margin) {
            return this.sharedObserver;
        }
        if (this.sharedObserver) this.sharedObserver.disconnect();
        this.sharedObserverMargin = margin;
        this.sharedObserver = new IntersectionObserver(
            (entries) => {
                for (const entry of entries) {
                    const handler = this.observedCards.get(entry.target);
                    if (handler) handler(Boolean(entry.isIntersecting));
                }
            },
            { rootMargin: margin }
        );
        for (const cardEl of this.observedCards.keys()) {
            if (cardEl.isConnected) this.sharedObserver.observe(cardEl);
            else this.observedCards.delete(cardEl);
        }
        return this.sharedObserver;
    }

    observeCard(card, handler) {
        const obs = this.getSharedObserver();
        if (!obs) return;
        this.observedCards.set(card, handler);
        obs.observe(card);
    }

    unobserveCard(card) {
        this.observedCards.delete(card);
        if (this.sharedObserver) this.sharedObserver.unobserve(card);
    }

    createCard(rawItem, index, priorityLimit) {
        const item = { ...rawItem, ...deriveImageVariants(rawItem) };
        const clone = this.cardTemplate.content.cloneNode(true);
        const card = clone.querySelector(".gallery-card");
        const mediaWrapper = clone.querySelector(".gallery-media-wrapper");
        const img = clone.querySelector(".gallery-img");
        const titleEl = clone.querySelector(".gallery-title");

        const ratio = item.width > 0 && item.height > 0 ? item.height / item.width : 1.25;
        if (mediaWrapper) {
            mediaWrapper.style.aspectRatio = item.width > 0 && item.height > 0
                ? `${item.width} / ${item.height}`
                : "4 / 5";
        }

        const isPriority = index < priorityLimit;
        img.loading = isPriority ? "eager" : "lazy";
        img.decoding = "async";
        if (isPriority) img.setAttribute("fetchpriority", "high");
        if (item.width > 0 && item.height > 0) {
            img.width = item.width;
            img.height = item.height;
        }
        img.alt = item.alt || item.title || "Brahma";
        titleEl.textContent = item.title || item.alt || "Brahma";

        const shouldLoadDirectSample = canDirectLoadGridImage(item.sampleUrl);
        const candidates = shouldLoadDirectSample
            ? [item.sampleUrl, item.thumbnailUrl]
            : [item.thumbnailUrl, item.sampleUrl];
        const uniqueSources = [];
        for (const candidate of candidates) {
            if (candidate && !uniqueSources.includes(candidate)) uniqueSources.push(candidate);
        }

        const hasDistinctSample = Boolean(item.sampleUrl && uniqueSources[0] && item.sampleUrl !== uniqueSources[0]);

        let sourceIndex = 0;
        let baseLoadStarted = false;
        let isBaseQueued = false;
        let isBaseLoaded = false;
        let baseMeasured = false;
        let baseLoadStartedAt = 0;
        let releaseBaseSlot = null;
        let isIntersecting = false;
        let isQueued = false;
        let isUpgrading = false;
        let isUpgraded = false;
        let upgradeRetries = 0;
        let retryTimer = null;
        let collapseTimer = null;
        let retryBtn = null;
        let hiResEl = null;
        let isObserved = false;
        let currentLoadedSrc = "";

        const doneBaseSlot = () => {
            if (!releaseBaseSlot) return;
            const fn = releaseBaseSlot;
            releaseBaseSlot = null;
            fn();
        };

        const clearTimers = () => {
            if (retryTimer) { clearTimeout(retryTimer); retryTimer = null; }
            if (collapseTimer) { clearTimeout(collapseTimer); collapseTimer = null; }
        };

        const canUpgradeNow = () => (
            hasDistinctSample &&
            isBaseLoaded &&
            isIntersecting &&
            sourceIndex === 0 &&
            !isQueued &&
            !isUpgrading &&
            !isUpgraded &&
            canAutoUpgradeImage(item.sampleUrl, uniqueSources[0])
        );

        const cleanupObserver = () => {
            clearTimers();
            doneBaseSlot();
            this.upgradeTriggers.delete(tryUpgrade);
            if (isObserved) {
                isObserved = false;
                this.unobserveCard(card);
            }
        };

        const removeRetryBtn = () => {
            if (retryBtn && retryBtn.parentNode) {
                retryBtn.remove();
                retryBtn = null;
            }
        };

        const startSampleUpgrade = () => {
            if (!canUpgradeNow()) return;
            clearTimers();
            isQueued = true;
            this.upgradeQueue.enqueue({
                shouldRun: () => Boolean(card.isConnected && img.isConnected && isIntersecting && !isUpgraded && canAutoUpgradeImage(item.sampleUrl, uniqueSources[0])),
                onSkip: () => { isQueued = false; },
                run: (done) => {
                    isQueued = false;
                    if (!card.isConnected || !img.isConnected || !isIntersecting || isUpgraded || !canAutoUpgradeImage(item.sampleUrl, uniqueSources[0])) {
                        done();
                        return;
                    }
                    isUpgrading = true;
                    const hiRes = document.createElement("img");
                    hiRes.className = "gallery-img-hires";
                    hiRes.alt = "";
                    hiRes.setAttribute("aria-hidden", "true");
                    hiRes.decoding = "async";

                    const revealHiRes = () => {
                        isUpgrading = false;
                        if (!card.isConnected || !mediaWrapper.isConnected) {
                            done();
                            return;
                        }
                        isUpgraded = true;
                        currentLoadedSrc = item.sampleUrl;
                        cleanupObserver();
                        if (hiResEl && hiResEl.parentNode) hiResEl.remove();
                        hiResEl = hiRes;
                        mediaWrapper.appendChild(hiRes);
                        if (typeof requestAnimationFrame === "function") {
                            requestAnimationFrame(() => hiRes.classList.add("loaded"));
                        } else {
                            hiRes.classList.add("loaded");
                        }
                        collapseTimer = setTimeout(() => {
                            collapseTimer = null;
                            if (card.isConnected && img.isConnected && hiRes.isConnected && hiRes.complete && hiRes.naturalWidth > 0) {
                                const finishCollapse = () => {
                                    if (hiRes.isConnected) hiRes.remove();
                                    if (hiResEl === hiRes) hiResEl = null;
                                };
                                img.src = hiRes.src;
                                if (typeof img.decode === "function") img.decode().then(finishCollapse, finishCollapse);
                                else finishCollapse();
                            }
                        }, 300);
                        done();
                    };

                    hiRes.onload = () => {
                        if (typeof hiRes.decode === "function") settleWithTimeout(hiRes.decode(), revealHiRes, 300);
                        else revealHiRes();
                    };

                    hiRes.onerror = () => {
                        isUpgrading = false;
                        done();
                        if (upgradeRetries < 1 && card.isConnected && canUpgradeNow()) {
                            upgradeRetries += 1;
                            retryTimer = setTimeout(() => {
                                retryTimer = null;
                                startSampleUpgrade();
                            }, 1500);
                        }
                    };

                    hiRes.src = item.sampleUrl;
                }
            });
        };

        const tryUpgrade = () => {
            if (!card.isConnected || !img.isConnected) {
                cleanupObserver();
                return;
            }
            startSampleUpgrade();
        };

        const showRetryBtn = () => {
            if (!mediaWrapper || retryBtn) return;
            retryBtn = document.createElement("button");
            retryBtn.type = "button";
            retryBtn.className = "gallery-retry-btn";
            retryBtn.textContent = "Reintentar";
            retryBtn.addEventListener("click", (e) => {
                e.stopPropagation();
                clearTimers();
                doneBaseSlot();
                sourceIndex = 0;
                baseLoadStarted = false;
                isBaseQueued = false;
                isBaseLoaded = false;
                baseMeasured = false;
                isQueued = false;
                isUpgrading = false;
                isUpgraded = false;
                upgradeRetries = 0;
                if (hiResEl && hiResEl.parentNode) {
                    hiResEl.remove();
                    hiResEl = null;
                }
                img.classList.remove("error", "loaded");
                mediaWrapper.classList.remove("is-loaded");
                removeRetryBtn();
                if (hasDistinctSample) this.upgradeTriggers.add(tryUpgrade);
                attachObserver();
                startBaseLoad(true);
            });
            mediaWrapper.appendChild(retryBtn);
        };

        const onImageLoaded = (fromSyncCache = false) => {
            isBaseLoaded = true;
            baseLoadStarted = true;
            currentLoadedSrc = img.currentSrc || img.src || uniqueSources[sourceIndex] || "";
            doneBaseSlot();

            if (!item.width && !item.height && img.naturalWidth > 0 && img.naturalHeight > 0 && mediaWrapper) {
                mediaWrapper.style.aspectRatio = `${img.naturalWidth} / ${img.naturalHeight}`;
            }

            if (fromSyncCache) {
                baseMeasured = true;
            } else if (sourceIndex === 0 && !baseMeasured) {
                baseMeasured = true;
                NetworkService.measureAndRecordImageLoad(
                    currentLoadedSrc,
                    baseLoadStartedAt,
                    img.loading === "eager",
                    shouldLoadDirectSample
                );
            }

            removeRetryBtn();
            img.classList.remove("error");
            img.classList.add("loaded");
            if (mediaWrapper) mediaWrapper.classList.add("is-loaded");

            if (isUpgraded || !hasDistinctSample) {
                cleanupObserver();
                return;
            }
            startSampleUpgrade();
        };

        const onImageError = () => {
            if (!baseLoadStarted || isUpgraded) return;
            sourceIndex += 1;
            if (sourceIndex < uniqueSources.length) {
                const nextSrc = uniqueSources[sourceIndex];
                if (navigator.onLine !== false) {
                    clearTimers();
                    retryTimer = setTimeout(() => {
                        retryTimer = null;
                        if (img.isConnected && !isBaseLoaded) img.src = nextSrc;
                        else doneBaseSlot();
                    }, 500);
                } else {
                    img.src = nextSrc;
                }
                return;
            }
            doneBaseSlot();
            NetworkService.recordImageError();
            cleanupObserver();
            img.classList.add("loaded", "error");
            if (mediaWrapper) mediaWrapper.classList.add("is-loaded");
            showRetryBtn();
        };

        const startBaseLoad = (priority = false) => {
            if (isBaseLoaded || baseLoadStarted || isBaseQueued) return;
            const nextSrc = uniqueSources[sourceIndex] || uniqueSources[0] || "";
            if (!nextSrc) {
                baseLoadStarted = true;
                return;
            }
            isBaseQueued = true;
            this.baseQueue.enqueue({
                priority: Boolean(priority),
                shouldRun: () => Boolean(
                    card.isConnected &&
                    img.isConnected &&
                    !isBaseLoaded &&
                    !baseLoadStarted &&
                    (priority || isPriority || isIntersecting || !("IntersectionObserver" in window))
                ),
                onSkip: () => { isBaseQueued = false; },
                onTimeout: () => {
                    if (isBaseLoaded || isUpgraded || !card.isConnected) return;
                    if (img.complete && img.naturalWidth > 0) {
                        onImageLoaded(true);
                        return;
                    }
                    NetworkService.recordImageTimeout();
                    releaseBaseSlot = null;
                    onImageError();
                },
                run: (done) => {
                    isBaseQueued = false;
                    if (!card.isConnected || !img.isConnected || isBaseLoaded || baseLoadStarted) {
                        done();
                        return;
                    }
                    baseLoadStarted = true;
                    releaseBaseSlot = done;
                    baseLoadStartedAt = typeof performance !== "undefined" ? performance.now() : Date.now();
                    img.loading = "eager";
                    img.src = uniqueSources[sourceIndex] || uniqueSources[0];
                    if (img.complete && img.naturalWidth > 0) onImageLoaded(true);
                }
            });
        };

        const attachObserver = () => {
            if (isObserved || !("IntersectionObserver" in window)) return;
            isObserved = true;
            this.observeCard(card, (intersecting) => {
                if (!card.isConnected) {
                    cleanupObserver();
                    return;
                }
                isIntersecting = intersecting;
                if (isIntersecting) {
                    if (!isBaseLoaded && !baseLoadStarted) startBaseLoad(true);
                    else startSampleUpgrade();
                }
            });
        };

        if (hasDistinctSample) this.upgradeTriggers.add(tryUpgrade);

        img.addEventListener("load", () => onImageLoaded(false));
        img.addEventListener("error", onImageError);

        card.addEventListener("click", () => {
            if (img.classList.contains("error")) return;
            this.playClick();
            this.lightbox.open(item, currentLoadedSrc, {
                width: img.naturalWidth,
                height: img.naturalHeight
            });
        });

        const initAfterMount = () => {
            if (isPriority) {
                isIntersecting = true;
                startBaseLoad(true);
                if (hasDistinctSample) attachObserver();
            } else if ("IntersectionObserver" in window) {
                attachObserver();
            } else {
                isIntersecting = true;
                startBaseLoad(false);
            }
        };

        return { card, ratio, initAfterMount };
    }

    render(items) {
        if (!Array.isArray(items) || items.length === 0) return;

        const colCount = this.getOptimalColumnCount();
        const adaptive = NetworkService.getAdaptiveConfig();
        const priorityLimit = adaptive.isDataSaver ? Math.min(4, colCount * 2) : Math.min(6, colCount * 2);

        this.cards = [];
        for (let i = 0; i < items.length; i += 1) {
            this.cards.push(this.createCard(items[i], i, priorityLimit));
        }

        this.distributeCards();

        for (const entry of this.cards) {
            entry.initAfterMount();
        }
    }
}

if (galleryContainer && galleryTemplate) {
    const playClick = createAudioPlayer();
    const lightbox = new LightboxViewer(lightboxTemplate);
    const controller = new GalleryController(galleryContainer, galleryTemplate, lightbox, playClick);

    fetch(`galeria.json?t=${Date.now()}`)
        .then((response) => {
            if (!response.ok) throw new Error(`HTTP ${response.status}`);
            return response.json();
        })
        .then((data) => controller.render(data.aves || []))
        .catch(() => {});
}

const copyrightYearEl = document.getElementById("copyright-year");
if (copyrightYearEl) {
    const startYear = 2026;
    const currentYear = new Date().getFullYear();
    copyrightYearEl.textContent = currentYear > startYear ? `${startYear}-${currentYear}` : String(startYear);
}

const contactModal = document.getElementById("contactModal");
const openBtns = document.querySelectorAll(".open-modal");
const closeBtn = document.querySelector(".close-modal");

if (contactModal && closeBtn) {
    const openContactModal = () => {
        if (document.activeElement) document.activeElement.blur();
        contactModal.classList.add("active");
        document.body.style.overflow = "hidden";
        document.body.classList.add("modal-open");
    };
    const closeContactModal = () => {
        contactModal.classList.remove("active");
        document.body.style.overflow = "";
        document.body.classList.remove("modal-open");
    };
    openBtns.forEach((btn) => btn.addEventListener("click", openContactModal));
    closeBtn.addEventListener("click", closeContactModal);
    contactModal.addEventListener("click", (e) => {
        if (e.target === contactModal) {
            closeContactModal();
        }
    });

    const socialBtns = document.querySelectorAll(".social-btn");
    const WHATSAPP_NUMBER = atob("NTc0MzQxMDY=");
    const MESSENGER_USERNAME = "TU_PAGINA_O_USUARIO_MESSENGER";
    const INSTAGRAM_USERNAME = "TU_USUARIO_INSTAGRAM";
    const DEFAULT_MESSAGE = "Hola, me interesan los pollos Brahma";
    const ENCODED_MSG = encodeURIComponent(DEFAULT_MESSAGE);

    socialBtns.forEach((btn) => {
        btn.addEventListener("click", () => {
            const network = btn.getAttribute("data-network");
            let redirectUrl = "";
            if (network === "WhatsApp") {
                redirectUrl = `https://wa.me/${WHATSAPP_NUMBER}?text=${ENCODED_MSG}`;
            } else if (network === "Messenger") {
                redirectUrl = `https://m.me/${MESSENGER_USERNAME}?text=${ENCODED_MSG}`;
            } else if (network === "Instagram") {
                redirectUrl = `https://ig.me/m/${INSTAGRAM_USERNAME}`;
            }
            if (redirectUrl) {
                window.open(redirectUrl, "_blank", "noopener,noreferrer");
                closeContactModal();
            }
        });
    });
}
