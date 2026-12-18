import { MODULE_ID } from "../../../constants.js";
import { setToolStatus } from "../../../utils/tool-status.js";
import { log } from "../../../core/logger.js";
import { DOCUMENT_TYPES, dragResult, findResults, openResult, typeLabel } from "./search.js";

const ID = "lazopt-global-search";
const POSITION_KEY = `${MODULE_ID}.globalSearch.position`;
const t = key => game.i18n.localize(`LAZOPT.Features.globalSearch.${key}`);
const { ApplicationV2 } = foundry.applications.api;

function icon(classes, label) {
    const element = document.createElement("i");
    element.className = classes;
    element.title = label;
    element.setAttribute("aria-hidden", "true");
    return element;
}

export class SearchPanel extends ApplicationV2 {
    static DEFAULT_OPTIONS = {
        id: ID,
        window: { title: "LAZOPT.Features.globalSearch.Name", positioned: false, minimizable: false }
    };

    #config;
    #root;
    #input;
    #list;
    #status;
    #previousFocus;
    #session;
    #timer;
    #results = [];
    #rows = [];
    #selected = -1;
    #opening = false;
    #disposed = false;

    constructor(config) {
        super();
        this.#config = config;
    }

    async open() {
        if (!this.rendered) {
            this.#previousFocus = document.activeElement;
            await this.render({ force: true });
        }
        if (this.#disposed || !this.rendered) return;
        this.bringToFront();
        this.#input.focus();
        this.#input.select();
    }

    async _renderHTML() {
        return `
            <div class="lazopt-global-search-bar">
                <span class="lazopt-global-search-handle"><i class="fa-solid fa-grip-vertical" aria-hidden="true"></i></span>
                <input type="text" autocomplete="off" spellcheck="false" role="combobox" aria-autocomplete="list"
                    aria-controls="${ID}-results" aria-expanded="false">
                <button type="button" class="lazopt-global-search-close" data-action="close"><i class="fa-solid fa-xmark" aria-hidden="true"></i></button>
            </div>
            <div class="lazopt-global-search-status lazopt-form-status"></div>
            <div id="${ID}-results" class="lazopt-global-search-results" role="listbox" hidden></div>`;
    }

    _replaceHTML(html, content, { isFirstRender }) {
        if (!isFirstRender) return;
        content.setAttribute("role", "search");
        content.classList.add("lazopt-form-layout", "lazopt-tool");
        content.dataset.density = "compact";
        content.setAttribute("aria-label", t("Name"));
        content.innerHTML = html;
    }

    _onFirstRender() {
        const root = this.#root = this.element;
        this.#session = new AbortController();
        const { signal } = this.#session;

        this.#input = root.querySelector("input");
        this.#input.placeholder = t("Placeholder");
        this.#input.setAttribute("aria-label", t("Name"));
        this.#list = root.querySelector("[role=listbox]");
        this.#list.setAttribute("aria-label", t("Results"));
        this.#status = root.querySelector(".lazopt-global-search-status");

        const closeButton = root.querySelector(".lazopt-global-search-close");
        closeButton.setAttribute("aria-label", t("Close"));
        closeButton.title = t("Close");
        const handle = root.querySelector(".lazopt-global-search-handle");
        handle.title = t("Move");
        this.#bindDrag(handle, signal);

        this.#input.addEventListener("input", event => {
            if (!event.isComposing) this.#queueSearch();
        }, { signal });
        this.#input.addEventListener("compositionend", () => this.#queueSearch(), { signal });
        root.addEventListener("keydown", event => this.#onKeyDown(event), { signal });
        this.#list.addEventListener("mousedown", event => {
            if (event.target.closest('[data-index]:not([draggable="true"])')) event.preventDefault();
        }, { signal });
        this.#list.addEventListener("dragstart", event => {
            const row = event.target.closest('[data-index][draggable="true"]');
            if (!row || !event.dataTransfer) return;
            const data = dragResult(this.#results[Number(row.dataset.index)], this.#config);
            if (!data) return event.preventDefault();
            event.dataTransfer.setData("text/plain", JSON.stringify(data));
        }, { signal });
        this.#list.addEventListener("click", event => {
            const option = event.target.closest("[data-index]");
            if (option) void this.#activate(Number(option.dataset.index));
        }, { signal });
        window.addEventListener("resize", () => this.#keepOnScreen(), { signal });
        const position = this.#readPosition();
        this.#position(position?.left ?? (window.innerWidth - root.offsetWidth) / 2, position?.top ?? window.innerHeight * 0.16);
        this.#refresh();
    }

    close(options = {}) {
        return super.close({ animate: false, ...options });
    }

    dispose() {
        this.#disposed = true;
        this.#session?.abort();
        return this.close();
    }

    _preClose() {
        if (!this.#root) return;
        const hadFocus = this.#root.contains(document.activeElement);
        this.#session.abort();
        clearTimeout(this.#timer);
        this.#timer = undefined;
        this.#root = null;
        this.#results = [];
        this.#rows = [];
        this.#opening = false;
        if (hadFocus && this.#previousFocus?.isConnected) {
            this.#previousFocus.focus({ preventScroll: true });
        }
        this.#previousFocus = null;
    }

    #queueSearch() {
        clearTimeout(this.#timer);
        this.#timer = setTimeout(() => this.#refresh(), 90);
    }

    #refresh() {
        clearTimeout(this.#timer);
        this.#timer = undefined;
        const query = this.#input.value.trim();
        const { types, searchWorld, searchPacks } = this.#config;
        const groups = Map.groupBy(findResults(query, this.#config), result => result.type);
        this.#results = [];
        this.#rows = [];
        this.#selected = -1;

        const sections = [];
        for (const [type, results] of groups) {
            const group = document.createElement("div");
            group.setAttribute("role", "group");
            const heading = document.createElement("div");
            heading.className = "lazopt-heading";
            heading.id = `${ID}-group-${type}`;
            const title = document.createElement("span");
            title.textContent = typeLabel(type);
            const count = document.createElement("small");
            count.className = "lazopt-badge";
            count.textContent = results.length;
            heading.append(title, count);
            group.setAttribute("aria-labelledby", heading.id);
            group.append(heading);
            for (const result of results) {
                const row = this.#renderRow(result, this.#results.length);
                this.#results.push(result);
                this.#rows.push(row);
                group.append(row);
            }
            sections.push(group);
        }
        const hasResults = Boolean(this.#rows.length);
        this.#list.replaceChildren(...sections);
        this.#list.scrollTop = 0;
        this.#list.hidden = !hasResults;
        this.#input.setAttribute("aria-expanded", String(hasResults));
        this.#input.removeAttribute("aria-activedescendant");
        if (hasResults) this.#select(0, { scroll: false });

        const noSources = !types.has("Setting") && !searchPacks
            && (!searchWorld || (types.size === 1 && types.has("Compendium")));
        this.#status.hidden = hasResults;
        if (!hasResults) {
            const missing = !types.size || noSources;
            setToolStatus(this.#root, t(missing ? "NoFilters" : query.length < 2 ? "StartTyping" : "NoResults"),
                { state: missing ? "warning" : "empty" });
        }
    }

    #renderRow(result, index) {
        const { showImages, showIcons } = this.#config;
        const option = document.createElement("div");
        option.className = "lazopt-global-search-option";
        option.id = `${ID}-option-${index}`;
        option.dataset.index = index;
        if (DOCUMENT_TYPES.includes(result.type)) option.draggable = true;
        option.setAttribute("role", "option");
        option.setAttribute("aria-selected", "false");
        if (showImages) {
            const preview = document.createElement("span");
            preview.className = "lazopt-global-search-preview";
            if (result.image) {
                const image = document.createElement("img");
                image.alt = "";
                image.loading = "lazy";
                image.draggable = false;
                image.addEventListener("error", () => image.remove(), { once: true });
                image.src = result.image;
                preview.append(image);
            }
            option.append(preview);
        }

        const text = document.createElement("div");
        text.className = "lazopt-global-search-text";
        const name = document.createElement("span");
        name.textContent = result.name;
        text.append(name);
        if (result.source || result.path) {
            const context = document.createElement("small");
            context.textContent = [result.source, result.path].filter(Boolean).join(" · ");
            context.title = context.textContent;
            text.append(context);
        }
        option.append(text);

        if (showIcons) {
            const icons = document.createElement("span");
            icons.className = "lazopt-global-search-icons";
            const typeIcon = result.type === "Setting" ? "fa-solid fa-gear" : CONFIG[result.type]?.sidebarIcon
                ?? (result.type === "Compendium" ? "fa-solid fa-book-atlas" : "fa-solid fa-file");
            icons.append(icon(typeIcon, typeLabel(result.type)));
            if (result.type !== "Setting") {
                icons.append(icon(result.pack ? "fa-solid fa-box-archive" : "fa-solid fa-globe",
                    t(result.pack ? "PackSource" : "WorldSource")));
            }
            option.append(icons);
        }
        return option;
    }

    #select(index, { scroll = true } = {}) {
        this.#rows[this.#selected]?.setAttribute("aria-selected", "false");
        this.#selected = index;
        const option = this.#rows[index];
        option.setAttribute("aria-selected", "true");
        this.#input.setAttribute("aria-activedescendant", option.id);
        if (scroll) option.scrollIntoView({ block: "nearest" });
    }

    #onKeyDown(event) {
        if (event.isComposing || event.keyCode === 229) return;
        if (!["Escape", "ArrowUp", "ArrowDown", "Enter"].includes(event.key)) return;
        if (event.key !== "Escape" && event.target !== this.#input) return;
        event.preventDefault();
        event.stopPropagation();
        if (event.key === "Escape") return this.close();

        if (this.#timer !== undefined) this.#refresh();
        const length = this.#results.length;
        if (!length) return;
        if (event.key === "Enter") {
            if (!event.repeat) void this.#activate(this.#selected);
        } else {
            const step = event.key === "ArrowDown" ? 1 : -1;
            this.#select((this.#selected + step + length) % length);
        }
    }

    async #activate(index) {
        const result = this.#results[index];
        if (this.#opening || !result) return;
        if (this.#timer !== undefined) return this.#refresh();
        this.#select(index, { scroll: false });

        const { signal } = this.#session;
        this.#opening = true;
        try {
            const opened = await openResult(result, this.#config, signal);
            if (signal.aborted) return;
            if (!opened) {
                this.#refresh();
                ui.notifications.warn(t("Unavailable"));
            }
        } catch (error) {
            if (signal.aborted) return;
            log.warn("globalSearch: ошибка открытия результата", error);
            ui.notifications.warn(t("Unavailable"));
        } finally {
            if (!signal.aborted) this.#opening = false;
        }
    }

    #bindDrag(handle, signal) {
        let drag = null;
        handle.addEventListener("pointerdown", event => {
            if (event.button !== 0 || drag) return;
            event.preventDefault();
            const { left, top } = this.#root.getBoundingClientRect();
            drag = { id: event.pointerId, x: event.clientX - left, y: event.clientY - top };
            handle.setPointerCapture(event.pointerId);
        }, { signal });
        handle.addEventListener("pointermove", event => {
            if (event.pointerId === drag?.id) this.#position(event.clientX - drag.x, event.clientY - drag.y);
        }, { signal });
        handle.addEventListener("lostpointercapture", () => {
            if (!drag) return;
            drag = null;
            const { left, top } = this.#root.getBoundingClientRect();
            try {
                localStorage.setItem(POSITION_KEY, JSON.stringify({ left, top }));
            } catch {
                // В приватном режиме браузер может запретить запись.
            }
        }, { signal });
    }

    #readPosition() {
        try {
            const position = JSON.parse(localStorage.getItem(POSITION_KEY));
            if (Number.isFinite(position?.left) && Number.isFinite(position?.top)) return position;
        } catch {
            // При недоступном или повреждённом хранилище используем стартовую позицию.
        }
        return null;
    }

    #keepOnScreen() {
        const { left, top } = this.#root.getBoundingClientRect();
        this.#position(left, top);
    }

    #position(left, top) {
        const width = this.#root.offsetWidth;
        const height = this.#root.offsetHeight;
        const x = Math.max(0, Math.min(left, window.innerWidth - width));
        const y = Math.max(0, Math.min(top, window.innerHeight - height));
        this.#root.style.left = `${x}px`;
        this.#root.style.top = `${y}px`;
        this.#root.style.setProperty("--lazopt-search-space", `${Math.max(0, window.innerHeight - y - height)}px`);
        this.#root.classList.toggle("lazopt-global-search-above", y > window.innerHeight - y - height);
        if (this.#root.classList.contains("lazopt-global-search-above")) {
            this.#root.style.setProperty("--lazopt-search-space", `${y}px`);
        }
    }
}
