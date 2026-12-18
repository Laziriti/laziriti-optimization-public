import { log } from "../../../core/logger.js";

const NATIVE_TABS = new Set(["description", "details", "activities", "effects", "advancement"]);

/** Отложенные компоненты принадлежат окну: close удаляет их даже после отключения фичи. */
export class LazyItemTabs {
    #sheet;
    #framework;
    #entries = new Set();
    #observer;
    #queued = false;
    #eager = false;
    #closed = false;
    #release;
    #onClose = () => this.dispose();

    constructor(sheet, framework, release = () => {}) {
        this.#sheet = sheet;
        this.#framework = framework;
        this.#release = release;
        sheet.addEventListener("close", this.#onClose, { once: true });
    }

    prepare(tabs, currentTabId) {
        const active = tabs.some(tab => tab.id === currentTabId) ? currentTabId : tabs[0]?.id;
        return tabs.map(tab => {
            const content = tab.content;
            if (tab.id === active || !NATIVE_TABS.has(tab.id)
                || content?.type !== "svelte" || typeof content.component !== "function") return tab;
            const entry = { content, target: null, props: null, context: null, instance: null, failed: false };
            this.#entries.add(entry);
            const session = this;
            return { ...tab, content: {
                ...content,
                getProps(context) {
                    entry.props = content.getProps?.(context) ?? {};
                    return entry.props;
                },
                getContext(context) {
                    entry.context = content.getContext?.(context) ?? context;
                    return entry.context;
                },
                component(anchor, props) {
                    // При отключении до onMount используем обычное владение компонентом Tidy.
                    if (session.#eager || !anchor?.parentNode) return content.component(anchor, props);
                    entry.target = anchor.parentNode;
                    session.#observe();
                    session.#schedule();
                    return {};
                }
            } };
        });
    }

    #observe() {
        if (this.#observer || this.#closed || this.#eager) return;
        this.#observer = new MutationObserver(mutations => {
            if (mutations.some(m => m.type === "childList" || m.target.matches?.("[data-tab-contents-for]"))) {
                this.#schedule();
            }
        });
        this.#observer.observe(this.#sheet.element, {
            subtree: true, childList: true, attributes: true, attributeFilter: ["class"]
        });
    }

    #schedule() {
        if (this.#queued || this.#closed) return;
        this.#queued = true;
        queueMicrotask(() => {
            this.#queued = false;
            if (this.#closed) return;
            for (const entry of this.#entries) {
                if (!entry.target) continue;
                if (!this.#sheet.element?.contains(entry.target)) {
                    this.#unmount(entry);
                    this.#entries.delete(entry);
                } else if (this.#eager || entry.target.classList.contains("active")) this.#mount(entry);
            }
        });
    }

    #mount(entry) {
        if (entry.instance || entry.failed || this.#closed) return;
        try {
            entry.instance = this.#framework.mount(entry.content.component, {
                target: entry.target, props: entry.props, context: entry.context
            });
            // DragDrop Tidy привязывается до появления поздних строк. Добавляем только dragstart;
            // drop остаётся на исходной форме, чтобы не вызвать его дважды при всплытии.
            queueMicrotask(() => {
                if (!this.#closed && entry.instance) this.#bindDrag(entry.target);
            });
        } catch (error) {
            entry.failed = true;
            log.error("Tidy lazy item tab: mount failed", error);
        }
    }

    #bindDrag(target) {
        const sheet = this.#sheet;
        const DragDrop = globalThis.CONFIG?.ux?.DragDrop;
        if (!DragDrop) return;
        for (const { dragSelector } of sheet.options?.dragDrop ?? []) {
            if (!dragSelector) continue;
            new DragDrop({
                dragSelector, dropSelector: null,
                permissions: { dragstart: sheet._canDragStart.bind(sheet), drop: () => false },
                callbacks: { dragstart: sheet._onDragStart.bind(sheet) }
            }).bind(target);
        }
    }

    revealAll() {
        this.#eager = true;
        this.#observer?.disconnect();
        this.#observer = null;
        for (const entry of this.#entries) {
            if (entry.target && this.#sheet.element?.contains(entry.target)) this.#mount(entry);
        }
        // Слушатель close остаётся у окна до его закрытия, чтобы снять ручные Svelte-монтажи.
    }

    #unmount(entry) {
        if (!entry.instance) return;
        const instance = entry.instance;
        entry.instance = null;
        try {
            Promise.resolve(this.#framework.unmount(instance)).catch(error => log.error("Tidy lazy item tab: unmount failed", error));
        } catch (error) {
            log.error("Tidy lazy item tab: unmount failed", error);
        }
    }

    dispose() {
        if (this.#closed) return;
        this.#closed = true;
        this.#observer?.disconnect();
        this.#sheet.removeEventListener("close", this.#onClose);
        for (const entry of this.#entries) this.#unmount(entry);
        this.#entries.clear();
        this.#release();
    }
}
