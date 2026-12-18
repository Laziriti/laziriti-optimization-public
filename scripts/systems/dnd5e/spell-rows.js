import { log } from "../../core/logger.js";

const INITIAL = 40;
const BATCH = 12;
let nextToken = 0;

/** Контекст одного рендера вкладки. Отложенные блоки Handlebars не выполняются до прокрутки. */
export class SpellRows {
    token = String(++nextToken);
    element = null;
    #count = 0;
    #renderers = new Map();
    #queue = new Set();
    #observer;
    #frame;
    #view;
    #bind;

    render(item, context, render) {
        if (++this.#count <= INITIAL || !context || context.isExpanded) return render();
        this.#renderers.set(item.id, render);
        const escape = Handlebars.escapeExpression;
        return `<li class="item collapsed lazopt-spell-placeholder" data-lazopt-spell="${this.token}"
            data-uuid="${escape(item.uuid)}" data-item-id="${escape(item.id)}"
            data-entry-id="${escape(item.id)}" data-item-name="${escape(item.name)}">
            <div class="item-row"><div class="item-name">${escape(item.name)}</div></div></li>`;
    }

    mount(element, bind) {
        this.element = element;
        this.#view = element.ownerDocument.defaultView;
        this.#bind = bind;
        const height = [...element.querySelectorAll(".item-list > .item.collapsed:not(.lazopt-spell-placeholder)")]
            .find(row => row.offsetHeight > 0)?.offsetHeight;
        if (height > 0) element.style.setProperty("--lazopt-spell-row-height", `${height}px`);
        // Прокручиваться может сама вкладка или вложенный список. Полный по высоте корень
        // без overflow считал бы видимыми даже далёкие строки за пределами окна.
        let root = element.querySelector(".items-list") ?? element;
        while (root && !/auto|scroll/.test(this.#view.getComputedStyle(root).overflowY)) root = root.parentElement;
        this.#observer = new this.#view.IntersectionObserver(entries => {
            for (const { target, isIntersecting } of entries) {
                if (isIntersecting) this.#queue.add(target);
                else this.#queue.delete(target);
            }
            this.#schedule();
        }, { root, rootMargin: "400px 0px" });
        for (const row of element.querySelectorAll("[data-lazopt-spell]")) this.#observer.observe(row);
    }

    #schedule() {
        if (this.#frame || !this.#queue.size) return;
        this.#frame = this.#view.requestAnimationFrame(() => {
            this.#frame = null;
            if (!this.element.isConnected) return this.destroy();
            let count = 0;
            for (const row of this.#queue) {
                this.#queue.delete(row);
                if (!row.isConnected || row.hidden) continue;
                this.#hydrate(row);
                if (++count === BATCH) break;
            }
            const inventory = this.element.querySelector("dnd5e-inventory");
            // Новые колонки должны участвовать и в последующих изменениях ширины окна.
            if (count && inventory) {
                inventory._cacheSections();
                inventory._onResize([{ borderBoxSize: [{ inlineSize: inventory.offsetWidth }] }]);
            }
            this.#schedule();
        });
    }

    #hydrate(row) {
        const render = this.#renderers.get(row.dataset.itemId);
        if (!render) return;
        try {
            const template = row.ownerDocument.createElement("template");
            template.innerHTML = String(render()).trim();
            const content = template.content.firstElementChild;
            if (content?.dataset.itemId !== row.dataset.itemId) throw new Error("Unexpected spell row template");
            // Сохраняем сам li, его место в отсортированном списке и состояние фильтра hidden.
            for (const { name, value } of content.attributes) {
                if (name !== "hidden") row.setAttribute(name, value);
            }
            row.replaceChildren(...content.childNodes);
            this.#bind(row);
            delete row.dataset.lazoptSpell;
            this.#renderers.delete(row.dataset.itemId);
            this.#observer.unobserve(row);
        } catch (error) {
            log.error("Lazy spells: failed to render row", error);
        }
    }

    destroy() {
        this.#observer?.disconnect();
        if (this.#frame) this.#view.cancelAnimationFrame(this.#frame);
        this.#frame = null;
        this.#queue.clear();
        this.#renderers.clear();
        this.element?.style.removeProperty("--lazopt-spell-row-height");
    }
}

/** Слушатели содержимого, которое появилось после connectedCallback InventoryElement и _onRender листа. */
export function bindSpellRow(row, sheet) {
    const inventory = row.closest("dnd5e-inventory");
    if (!inventory.canUse) {
        for (const element of row.querySelectorAll('[data-action="use"]')) {
            delete element.dataset.action;
            element.closest(".rollable")?.classList.remove("rollable");
        }
    }
    for (const [selector, event, method] of [
        ['input[type="number"]', "change", "_onChangeInput"],
        ['input[inputmode="numeric"]', "change", "_onChangeInputDelta"],
        [".adjustment-button", "click", "_onAdjustInput"]
    ]) {
        for (const element of row.querySelectorAll(selector)) {
            element.addEventListener(event, inventory[method].bind(inventory));
        }
    }
    for (const control of row.querySelectorAll(".item-action[data-action]")) {
        control.addEventListener("click", event => {
            if (control.ariaDisabled === "true") return;
            void inventory._onAction(control, control.dataset.action, { event });
        });
    }
    for (const control of row.querySelectorAll("[data-context-menu]")) {
        control.addEventListener("click", dnd5e.applications.ContextMenu5e.triggerEvent);
    }
    for (const element of row.querySelectorAll(".item-tooltip")) sheet._applyItemTooltips(element);
    for (const input of row.querySelectorAll("input")) {
        input.addEventListener("focus", () => input.select());
        input.draggable = true;
        input.ondragstart = event => { event.preventDefault(); event.stopPropagation(); };
    }
    // ActorSheetV2 привязывает .draggable только при рендере: добавляем новые строки и активности.
    new CONFIG.ux.DragDrop({
        dragSelector: ".draggable", dropSelector: null,
        permissions: { dragstart: sheet._canDragStart.bind(sheet), drop: () => false },
        callbacks: { dragstart: sheet._onDragStart.bind(sheet) }
    }).bind(row);
}
