import { initCopyrightYear, initContactModal } from "../shared/utils/site-ui.utils.js";

initCopyrightYear();
initContactModal();

const accordionItems = document.querySelectorAll(".accordion-item");
accordionItems.forEach((item) => {
    const header = item.querySelector(".accordion-header");
    header?.addEventListener("click", () => {
        accordionItems.forEach((other) => {
            if (other !== item && other.classList.contains("active")) {
                other.classList.remove("active");
                other.querySelector(".accordion-header")?.setAttribute("aria-expanded", "false");
            }
        });
        const isOpen = item.classList.toggle("active");
        header.setAttribute("aria-expanded", String(isOpen));
    });
});
