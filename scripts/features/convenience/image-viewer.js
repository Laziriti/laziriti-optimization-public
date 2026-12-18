import { Feature } from "../../core/feature.js";

const I18N = "LAZOPT.Features.imageViewer.Controls";
const FULLSCREEN_CLASS = "lazopt-image-fullscreen";
const MIN_SCALE = 0.25;
const MAX_SCALE = 8;
const STEP = 1.25;
const WHEEL_ZOOM_DURATION = 140;

function clampScale(scale) {
    return Math.max(MIN_SCALE, Math.min(MAX_SCALE, scale));
}

export class ImageViewer extends Feature {
    static id = "imageViewer";
    static kind = "convenience";
    static section = "windows";
    static icon = "fa-solid fa-magnifying-glass-plus";
    static gmOnly = true;
    static shared = true;
    static enabledScope = "user";

    #viewers = new Map();

    onEnable() {
        this.hook("renderImagePopout", this.#mount);
        this.hook("closeImagePopout", app => this.#unmount(app));
        const { apps, instances } = foundry.applications;
        for (const app of instances.values()) {
            if (app.rendered && app instanceof apps.ImagePopout) this.#mount(app, app.element);
        }
    }

    onDisable() {
        for (const app of this.#viewers.keys()) this.#unmount(app);
    }

    #mount = (app, element) => {
        const mounted = this.#viewers.get(app);
        if (mounted && element.contains(mounted.viewport)) return;
        const fullscreen = mounted?.element === element && element.classList.contains(FULLSCREEN_CLASS);
        this.#unmount(app);
        const image = element.querySelector(".window-content > figure > img");
        if (image) this.#viewers.set(app, mountViewer(element, image, fullscreen));
    };

    #unmount(app) {
        this.#viewers.get(app)?.dispose();
        this.#viewers.delete(app);
    }
}

function mountViewer(element, image, fullscreen) {
    const doc = image.ownerDocument;
    const viewport = doc.createElement("div");
    viewport.className = "lazopt-image-viewport";
    const controls = doc.createElement("div");
    controls.className = "lazopt-image-controls";
    image.before(viewport, controls);
    viewport.append(image);

    const listeners = new AbortController();
    const listen = (target, type, callback, options) =>
        target.addEventListener(type, callback, { ...options, signal: listeners.signal });
    const fullscreenButton = mountFullscreen(element, listen, fullscreen);

    let scale = 1;
    let x = 0;
    let y = 0;
    let drag = null;
    let wheelZoom = null;
    let wheelFrame = null;

    function paint() {
        const { clientWidth: width, clientHeight: height } = viewport;
        const { naturalWidth, naturalHeight } = image;
        // Ограничиваем движение по видимой картинке с учётом полей вокруг неё.
        const fit = naturalWidth && naturalHeight ? Math.min(width / naturalWidth, height / naturalHeight) : 0;
        const maxX = Math.max(0, (naturalWidth * fit * scale - width) / 2);
        const maxY = Math.max(0, (naturalHeight * fit * scale - height) / 2);
        x = Math.max(-maxX, Math.min(maxX, x));
        y = Math.max(-maxY, Math.min(maxY, y));
        viewport.style.setProperty("--lazopt-image-transform", `translate(${x}px, ${y}px) scale(${scale})`);
        viewport.classList.toggle("lazopt-image-pannable", maxX > 0 || maxY > 0);
    }

    function zoom(next, anchorX = 0, anchorY = 0) {
        next = clampScale(next);
        const ratio = next / scale;
        x = anchorX + (x - anchorX) * ratio;
        y = anchorY + (y - anchorY) * ratio;
        scale = next;
        paint();
    }

    function stopWheelZoom() {
        if (wheelFrame !== null) cancelAnimationFrame(wheelFrame);
        wheelFrame = null;
        wheelZoom = null;
    }

    function animateWheelZoom(now) {
        const { from, target, anchorX, anchorY, start } = wheelZoom;
        const progress = Math.max(0, Math.min(1, (now - start) / WHEEL_ZOOM_DURATION));
        const eased = 1 - (1 - progress) ** 3;
        if (progress === 1) {
            zoom(target, anchorX, anchorY);
            wheelFrame = null;
            wheelZoom = null;
            return;
        }
        zoom(from * (target / from) ** eased, anchorX, anchorY);
        wheelFrame = requestAnimationFrame(animateWheelZoom);
    }

    function endDrag(event) {
        if (drag?.id !== event.pointerId) return;
        drag = null;
        viewport.classList.remove("lazopt-image-panning");
    }

    for (const [key, text, action] of [
        ["ZoomOut", "−", () => zoom(scale / STEP)],
        ["ZoomIn", "+", () => zoom(scale * STEP)],
        ["Fit", null, () => { x = y = 0; zoom(1); }]
    ]) {
        const button = doc.createElement("button");
        button.type = "button";
        const label = game.i18n.localize(`${I18N}.${key}`);
        button.textContent = text ?? label;
        button.title = label;
        if (text) button.setAttribute("aria-label", label);
        controls.append(button);
        listen(button, "click", () => {
            stopWheelZoom();
            action();
        });
    }

    listen(viewport, "wheel", event => {
        if (!event.deltaY || event.ctrlKey || event.metaKey) return;
        event.preventDefault();
        event.stopPropagation();
        const rect = viewport.getBoundingClientRect();
        const units = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? rect.height : 1;
        const delta = Math.max(-200, Math.min(200, event.deltaY * units));
        // Накапливаем прокрутку по целевому масштабу, даже если предыдущий переход ещё идёт.
        const target = clampScale((wheelZoom?.target ?? scale) * Math.exp(-delta * 0.0025));
        const anchorX = event.clientX - rect.left - rect.width / 2;
        const anchorY = event.clientY - rect.top - rect.height / 2;
        if (target === scale) {
            stopWheelZoom();
            return;
        }
        wheelZoom = { from: scale, target, anchorX, anchorY, start: performance.now() };
        wheelFrame ??= requestAnimationFrame(animateWheelZoom);
    }, { passive: false });
    listen(viewport, "dragstart", event => event.preventDefault());
    listen(viewport, "pointerdown", event => {
        if (drag || event.button !== 0 || !viewport.classList.contains("lazopt-image-pannable")) return;
        stopWheelZoom();
        viewport.setPointerCapture(event.pointerId);
        drag = { id: event.pointerId, x: event.clientX, y: event.clientY };
        viewport.classList.add("lazopt-image-panning");
        event.preventDefault();
    });
    listen(viewport, "pointermove", event => {
        if (drag?.id !== event.pointerId) return;
        x += event.clientX - drag.x;
        y += event.clientY - drag.y;
        drag.x = event.clientX;
        drag.y = event.clientY;
        paint();
    });
    listen(viewport, "lostpointercapture", endDrag);
    listen(image, "load", paint);
    const resize = new ResizeObserver(paint);
    resize.observe(viewport);
    paint();

    return {
        element,
        viewport,
        dispose() {
            stopWheelZoom();
            listeners.abort();
            resize.disconnect();
            fullscreenButton?.remove();
            element.classList.remove(FULLSCREEN_CLASS);
            controls.remove();
            if (image.parentElement === viewport) viewport.replaceWith(image);
            else viewport.remove();
        }
    };
}

function mountFullscreen(element, listen, fullscreen) {
    const anchor = element.querySelector(".window-header > [data-action='toggleControls']");
    if (!anchor) return;

    const button = element.ownerDocument.createElement("button");
    button.type = "button";
    button.className = "header-control icon fa-solid lazopt-image-fullscreen-toggle";
    anchor.before(button);

    function setFullscreen(active) {
        element.classList.toggle(FULLSCREEN_CLASS, active);
        button.classList.toggle("fa-expand", !active);
        button.classList.toggle("fa-compress", active);
        const key = active ? "ExitFullscreen" : "Fullscreen";
        const label = game.i18n.localize(`${I18N}.${key}`);
        button.dataset.tooltip = label;
        button.setAttribute("aria-label", label);
    }

    listen(button, "click", event => {
        event.stopPropagation();
        setFullscreen(!element.classList.contains(FULLSCREEN_CLASS));
    });
    listen(anchor.parentElement, "pointerdown", event => {
        if (element.classList.contains(FULLSCREEN_CLASS) && !event.target.closest(".header-control")) {
            event.stopImmediatePropagation();
        }
    }, { capture: true });
    listen(anchor.parentElement, "dblclick", event => {
        if (button.contains(event.target) || element.classList.contains(FULLSCREEN_CLASS)) {
            event.stopImmediatePropagation();
        }
    }, { capture: true });
    setFullscreen(fullscreen);
    return button;
}
