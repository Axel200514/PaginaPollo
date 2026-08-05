const ALLOWED_SOCIAL_HOSTS = new Set(["wa.me", "m.me", "ig.me"]);
const CONTACT_MESSAGE = encodeURIComponent("Hola, me interesan los pollos Brahma");
const SOCIAL_URLS = {
    WhatsApp: `https://wa.me/${atob("NTc0MzQxMDY=")}?text=${CONTACT_MESSAGE}`,
    Messenger: `https://m.me/TU_PAGINA_O_USUARIO_MESSENGER?text=${CONTACT_MESSAGE}`,
    Instagram: "https://ig.me/m/TU_USUARIO_INSTAGRAM"
};

function isSafeSocialUrl(rawUrl) {
    try {
        const parsed = new URL(rawUrl);
        return parsed.protocol === "https:" && ALLOWED_SOCIAL_HOSTS.has(parsed.hostname);
    } catch {
        return false;
    }
}

export function initCopyrightYear(startYear = 2026) {
    const el = document.getElementById("copyright-year");
    if (!el) return;
    const currentYear = new Date().getFullYear();
    el.textContent = currentYear > startYear ? `${startYear}-${currentYear}` : String(startYear);
}

export function initContactModal() {
    const modal = document.getElementById("contactModal");
    const closeBtn = modal?.querySelector(".close-modal");
    if (!modal || !closeBtn) return;

    let lastTrigger = null;

    const open = (e) => {
        lastTrigger = e?.currentTarget instanceof HTMLElement ? e.currentTarget : document.activeElement;
        modal.classList.add("active");
        document.body.style.overflow = "hidden";
        document.body.classList.add("modal-open");
        closeBtn.focus();
    };

    const close = () => {
        modal.classList.remove("active");
        document.body.style.overflow = "";
        document.body.classList.remove("modal-open");
        if (lastTrigger && typeof lastTrigger.focus === "function") lastTrigger.focus();
    };

    document.querySelectorAll(".open-modal").forEach((btn) => btn.addEventListener("click", open));
    closeBtn.addEventListener("click", close);
    modal.addEventListener("click", (e) => {
        if (e.target === modal) close();
    });
    window.addEventListener("keydown", (e) => {
        if (e.key === "Escape" && modal.classList.contains("active")) close();
    });

    modal.querySelectorAll(".social-btn").forEach((btn) => {
        btn.addEventListener("click", () => {
            const network = btn.getAttribute("data-network");
            const redirectUrl = Object.hasOwn(SOCIAL_URLS, network) ? SOCIAL_URLS[network] : "";
            if (redirectUrl && isSafeSocialUrl(redirectUrl)) {
                window.open(redirectUrl, "_blank", "noopener,noreferrer");
                close();
            }
        });
    });
}
