import { Feature } from "../../core/feature.js";

const DRAG_CLASS = "lazopt-dragging";
const RESIZE_CLASS = "lazopt-resizing";
const HIDE_CLASS = "lazopt-hide-content";

const HEADER_SELECTOR = ".window-header";
// v14 ApplicationV2 — .window-resize-handle; остальные — AppV1 и сторонние окна.
const RESIZE_SELECTOR = ".window-resize-handle, .window-resizable-handle, .resize-handle";
const APP_SELECTOR = ".application, .app, .window-app, .dialog";

/**
 * Drag & Resize — облегчение окон во время перетаскивания и изменения размера:
 * на время жеста содержимое окна не участвует в hit-testing
 * и (опционально) не отрисовывается.
 */
export class DragResize extends Feature {
    static id = "dragResize";
    static section = "windows";
    static icon = "fa-solid fa-up-down-left-right";

    static defineSettings() {
        const { BooleanField, NumberField } = foundry.data.fields;
        return {
            hideContent: {
                type: new BooleanField({ initial: true }),
                default: true
            },
            optimizeResize: {
                type: new BooleanField({ initial: true }),
                default: true
            },
            safetyTimeout: {
                type: new NumberField({
                    required: true, nullable: false, integer: true,
                    min: 1000, max: 30000, step: 500, initial: 5000
                }),
                default: 5000
            }
        };
    }

    /** @type {Set<() => void>} незавершённые жесты */
    #gestures = new Set();

    onEnable() {
        this.listen(document, "pointerdown", event => this.#onPointerDown(event), true);
    }

    onDisable() {
        for (const finish of [...this.#gestures]) finish();
        document.querySelectorAll(`.${DRAG_CLASS}, .${RESIZE_CLASS}`).forEach(element =>
            element.classList.remove(DRAG_CLASS, RESIZE_CLASS, HIDE_CLASS)
        );
    }

    #onPointerDown(event) {
        if (!(event.target instanceof Element)) return;

        const header = event.target.closest(HEADER_SELECTOR);
        const resize = this.config.optimizeResize
            ? event.target.closest(RESIZE_SELECTOR)
            : null;
        if (!header && !resize) return;

        // Клик по кнопкам заголовка — не перетаскивание.
        if (header && event.target.closest("button, a, [data-action], input, select")) return;

        const app = (header ?? resize).closest(APP_SELECTOR);
        if (!app) return;

        const classes = [header ? DRAG_CLASS : RESIZE_CLASS];
        if (this.config.hideContent) classes.push(HIDE_CLASS);
        app.classList.add(...classes);

        let timer = null;

        const finish = () => {
            app.classList.remove(...classes);
            document.removeEventListener("pointerup", finish, true);
            document.removeEventListener("pointercancel", finish, true);
            clearTimeout(timer);
            this.#gestures.delete(finish);
        };

        document.addEventListener("pointerup", finish, true);
        document.addEventListener("pointercancel", finish, true);
        timer = setTimeout(finish, this.config.safetyTimeout);
        this.#gestures.add(finish);
    }
}
