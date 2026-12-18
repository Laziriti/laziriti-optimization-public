import { setToolStatus } from "../../../utils/tool-status.js";
import { MODULE_ID } from "../../../constants.js";
import { log } from "../../../core/logger.js";
import { clearArchiveCache, listArchives, loadArchiveData } from "./archives.js";
import { askChoice, setupArchiveDialog, showMessage } from "./dialogs.js";
import { showExportDialog } from "./export.js";
import { importEntries } from "./import.js";
import { mountSelects, selectHTML } from "./select.js";
import { debounce, esc, formatDate, isVideo, prefs, safeRun } from "./util.js";

import { RememberedWindowSize } from "../../../core/remembered-window-size.js";

const { ApplicationV2, HandlebarsApplicationMixin, DialogV2 } = foundry.applications.api;

/** Минимальная ширина карточки (px) для каждого положения ползунка. */
const CARD_SIZES = [130, 165, 200, 250, 320];
/*
 * Виртуальная прокрутка: в DOM живут только видимые ряды плюс запас, поэтому
 * архив хоть на 10 тысяч сцен держит в документе сотню элементов. Для расчёта
 * позиций высота ряда фиксирована (см. CSS: .lazopt-sa-card / .lazopt-sa-line).
 */
const GRID_GAP = 12;
const CARD_BODY_H = 54;
const LINE_H = 48;
const LINE_GAP = 1;
const OVERSCAN_ROWS = 4;

const t = key => game.i18n.localize("LAZOPT.Features.sceneArchive.Browser." + key);

const SORT_OPTIONS = [
    { value: "name-asc", label: "NameAsc" },
    { value: "name-desc", label: "NameDesc" },
    { value: "folder-asc", label: "Folder" },
    { value: "pack-asc", label: "Pack" },
    { value: "size-desc", label: "Large" },
    { value: "size-asc", label: "Small" },
    { value: "world-first", label: "First" }
];
const DUPLICATE_OPTIONS = [
    { value: "ask", label: "Ask" },
    { value: "replace", label: "Replace" },
    { value: "skip", label: "Skip" },
    { value: "copy", label: "Copy" }
];
const FOLDER_MODE_OPTIONS = [
    { value: "structure", label: "Structure" },
    { value: "root", label: "Root" }
];
const PATH_SEP = " / ";

const inFolder = (entry, folder) => folder === ""
    ? !entry.folderPath
    : entry.folderPath === folder || Boolean(entry.folderPath?.startsWith(folder + PATH_SEP));

function buildFolderTree(entries) {
    const root = { children: new Map() };

    for (const entry of entries) {
        if (!entry.folderPath) continue;

        let node = root;
        let path = "";
        for (const part of entry.folderPath.split(PATH_SEP)) {
            path = path ? path + PATH_SEP + part : part;
            if (!node.children.has(part)) node.children.set(part, { name: part, path, children: new Map() });
            node = node.children.get(part);
        }
    }

    return root;
}

function countFolders(entries) {
    const counts = new Map();
    let none = 0;

    for (const entry of entries) {
        if (!entry.folderPath) {
            none++;
            continue;
        }

        let path = "";
        for (const part of entry.folderPath.split(PATH_SEP)) {
            path = path ? path + PATH_SEP + part : part;
            counts.set(path, (counts.get(path) ?? 0) + 1);
        }
    }

    return { counts, none };
}

const dimensions = entry => entry.width && entry.height ? `${esc(entry.width)}×${esc(entry.height)}` : "";
const area = entry => (entry.width || 0) * (entry.height || 0);
const byName = (a, b) => a.name.localeCompare(b.name, "ru", { numeric: true });

/**
 * Окно холодного архива сцен: список архивов, дерево папок, браузер сцен и импорт.
 *
 * Окно одно на клиент (singleton) и запоминает архив, фильтры и выбор между закрытиями.
 */
export class SceneArchiveApp extends RememberedWindowSize(HandlebarsApplicationMixin(ApplicationV2)) {
    static DEFAULT_OPTIONS = {
        id: "lazopt-scene-archive",
        classes: ["lazopt-sa-app"],
        window: {
            title: "LAZOPT.Features.sceneArchive.Browser.Title",
            icon: "fa-solid fa-snowflake",
            resizable: true
        },
        position: { width: 1220, height: 800 }
    };

    static PARTS = {
        body: { template: `modules/${MODULE_ID}/templates/scene-archive.hbs` }
    };

    static #instance = null;

    static show() {
        const app = SceneArchiveApp.#instance ??= new SceneArchiveApp();

        // Повторный render() пересоздал бы оболочку и сбросил состояние DOM.
        if (app.rendered) {
            app.bringToFront();
            return app;
        }
        return app.render({ force: true });
    }

    /** Закрыть окно, если оно открыто (при выключении фичи). */
    static dispose() {
        SceneArchiveApp.#instance?.close();
        SceneArchiveApp.#instance = null;
    }

    _getRememberedWindowSize() {
        return super._getRememberedWindowSize() ?? prefs.get("window", null);
    }

    _canRememberWindowSize() {
        return !this.#fullscreen && super._canRememberWindowSize();
    }

    /* ---------------------------------------------------- */
    /*  Состояние                                           */
    /* ---------------------------------------------------- */

    #el = null;
    #hooks = [];
    #resizeObserver = null;

    #archives = null;
    #current = null;
    #data = null;
    #loadToken = 0;

    #selected = new Set();
    #anchor = null;
    #query = "";
    #folder = null;
    #packs = new Set();
    #hideWorld = prefs.get("hideWorld", false);
    #sortKey = prefs.get("sortKey", "name-asc");
    #viewMode = prefs.get("viewMode", "grid");
    #sizeIndex = prefs.get("sizeIdx", 2);
    #duplicates = prefs.get("duplicates", "ask");
    #folderMode = prefs.get("folderMode", "structure");

    #base = [];
    #filtered = [];
    #layout = { cols: 1, cardH: LINE_H, rowH: LINE_H + LINE_GAP };
    #winFirst = -1;
    #winLast = -1;
    #scrollFrame = null;
    #selects = [];
    #fullscreen = null;
    #onWindowResize = () => {
        if (this.#fullscreen) this.#fitFullscreen();
    };
    #counts = { counts: new Map(), none: 0 };
    #tree = null;
    #expanded = new Set();
    #worldCache = null;

    #busy = null;
    #hoverKey = null;
    #previewKey = null;

    /* ---------------------------------------------------- */
    /*  Жизненный цикл                                      */
    /* ---------------------------------------------------- */

    /** @override */
    async _onFirstRender(context, options) {
        await super._onFirstRender(context, options);

        const root = this.element;
        const $ = selector => root.querySelector(selector);

        const selectSlots = {
            sort: { name: "sort", options: SORT_OPTIONS, value: this.#sortKey, attrs: "data-sort" },
            duplicates: { name: "duplicates", options: DUPLICATE_OPTIONS, value: this.#duplicates, attrs: "data-duplicates", placement: "up" },
            "folder-mode": { name: "folderMode", options: FOLDER_MODE_OPTIONS, value: this.#folderMode, attrs: "data-folder-mode", placement: "up" }
        };
        for (const [slot, config] of Object.entries(selectSlots)) {
            const host = $(`[data-slot="${slot}"]`);
            host.innerHTML = selectHTML({
                ...config, options: config.options.map(({ value, label }) => ({ value, label: t(label) }))
            });
            host.querySelector("[role=combobox]").setAttribute("aria-label", slot === "sort" ? t("Sort") : host.previousElementSibling.textContent.trim());
        }
        this.#selects = mountSelects(root);

        this.#el = {
            shell: $(".lazopt-sa-shell"),
            archives: $("[data-archives]"),
            filters: $("[data-filters]"),
            tree: $("[data-tree]"),
            packsBox: $("[data-packs-box]"),
            packsSummary: $("[data-packs-summary]"),
            packs: $("[data-packs]"),
            placeholder: $("[data-placeholder]"),
            browser: $("[data-browser]"),
            search: $("[data-search]"),
            searchWrap: $("[data-search-wrap]"),
            hideWorld: $("[data-hide-world]"),
            size: $("[data-size]"),
            status: $("[data-results]"),
            scroll: $("[data-scroll]"),
            viewport: $("[data-viewport]"),
            grid: $("[data-grid]"),
            list: $("[data-list]"),
            empty: $("[data-empty]"),
            importButton: $("[data-import-btn]"),
            importLabel: $("[data-import-label]"),
            stop: $('[data-act="stop-import"]'),
            navigation: $('[data-act="navigation"]'),
            lightbox: $("[data-lightbox]"),
            previewMedia: $("[data-preview-media]"),
            previewInfo: $("[data-preview-info]"),
            previewSelect: $("[data-preview-select]")
        };

        const el = this.#el;
        el.hideWorld.checked = this.#hideWorld;
        el.size.value = this.#sizeIndex;
        this.#applyViewMode();
        this.#injectFullscreenButton();

        root.addEventListener("click", event => this.#onClick(event));
        root.addEventListener("keydown", event => this.#onKeyDown(event));
        root.addEventListener("change", event => this.#onChange(event));
        // Ползунок размера карточек меняет вид сразу, не дожидаясь отпускания.
        root.addEventListener("input", event => {
            if (event.target.matches("[data-size]")) this.#onChange(event);
        });
        el.search.addEventListener("input", debounce(() => {
            if (this.#el !== el) return;
            this.#query = el.search.value;
            this.#refresh();
        }, 160));
        el.scroll.addEventListener("scroll", () => this.#queueWindow(), { passive: true });
        el.scroll.addEventListener("mouseover", event => {
            this.#hoverKey = event.target.closest?.("[data-key]")?.dataset.key ?? null;
        });
        el.scroll.addEventListener("mouseleave", () => { this.#hoverKey = null; });
        // error не всплывает — ловим на захвате и прячем битые картинки.
        el.scroll.addEventListener("error", event => {
            if (event.target instanceof HTMLImageElement) event.target.classList.add("broken");
        }, true);

        this.#resizeObserver = new ResizeObserver(() => this.#onResize());
        this.#resizeObserver.observe(el.scroll);

        const syncWorld = debounce(() => this.#syncWorld(), 150);
        for (const name of ["createScene", "deleteScene"]) {
            this.#hooks.push([name, Hooks.on(name, syncWorld)]);
        }

        this.#worldCache = null;
        this.#renderArchives();
        this.#showPlaceholder("loading", t("Loading"));
        this.#loadArchives(undefined, { reload: false });
    }

    /** @override */
    _onClose(options) {
        super._onClose(options);

        // Тот же экземпляр может открыться снова после закрытия во весь экран.
        if (this.#fullscreen) {
            const { width, height } = this.#fullscreen.previous;
            this.position.width = width;
            this.position.height = height;
        }

        window.removeEventListener("resize", this.#onWindowResize);
        this.#fullscreen = null;
        this.#selects.splice(0).forEach(select => select.destroy());
        if (this.#scrollFrame !== null) cancelAnimationFrame(this.#scrollFrame);
        this.#scrollFrame = null;

        for (const [name, id] of this.#hooks.splice(0)) Hooks.off(name, id);
        this.#resizeObserver?.disconnect();
        this.#resizeObserver = null;

        // Идущий импорт остановится на ближайшей сцене.
        if (this.#busy) this.#busy.cancelled = true;
        this.#hoverKey = null;
        this.#loadToken++;
        this.#el = null;
        this.#previewKey = null;
    }

    /* ---------------------------------------------------- */
    /*  Полноэкранный режим                                 */
    /* ---------------------------------------------------- */

    #injectFullscreenButton() {
        const header = this.element.querySelector(".window-header");
        if (!header || header.querySelector(".lazopt-sa-fullscreen")) return;

        const button = document.createElement("button");
        button.type = "button";
        button.className = "header-control icon fa-solid fa-expand lazopt-sa-fullscreen";
        button.addEventListener("click", event => {
            event.stopPropagation();
            this.#toggleFullscreen();
        });

        const anchor = header.querySelector('[data-action="toggleControls"]');
        if (anchor) anchor.before(button);
        else header.append(button);

        this.#syncFullscreenButton();
    }

    #syncFullscreenButton() {
        const button = this.element?.querySelector(".lazopt-sa-fullscreen");
        if (!button) return;

        const on = Boolean(this.#fullscreen);
        const label = on ? t("Exit") : t("Full");
        button.classList.toggle("fa-expand", !on);
        button.classList.toggle("fa-compress", on);
        button.dataset.tooltip = label;
        button.setAttribute("aria-label", label);
    }

    #fitFullscreen() {
        this.setPosition({ left: 0, top: 0, width: window.innerWidth, height: window.innerHeight });
    }

    #toggleFullscreen() {
        if (this.#fullscreen) {
            const { previous } = this.#fullscreen;
            this.#fullscreen = null;
            window.removeEventListener("resize", this.#onWindowResize);
            this.setPosition(previous);
        } else {
            const { left, top, width, height } = this.position;
            this.#fullscreen = { previous: { left, top, width, height } };
            window.addEventListener("resize", this.#onWindowResize);
            this.#fitFullscreen();
        }
        this.#syncFullscreenButton();
    }

    /* ---------------------------------------------------- */
    /*  Архивы                                              */
    /* ---------------------------------------------------- */

    /**
     * @param {string|"newest"} [select] какой архив открыть после обновления списка
     * @param {object} [options]
     * @param {boolean} [options.reload=true] сбросить кэш каталогов (кнопка «обновить», новый экспорт)
     */
    async #loadArchives(select, { reload = true } = {}) {
        const token = ++this.#loadToken;
        if (reload) clearArchiveCache();

        const archives = await safeRun(listArchives);
        if (!this.#el || token !== this.#loadToken || (reload && this.#busy)) return;

        this.#closePreview();
        this.#archives = archives ?? [];
        this.#renderArchives();

        if (!this.#archives.length) {
            this.#current = null;
            this.#data = null;
            this.#showEmptyArchives();
            return;
        }

        const wanted = select === "newest"
            ? this.#archives[0]?.folder
            : select ?? this.#current?.folder ?? prefs.get("lastArchive", null);

        const target = this.#archives.find(archive => archive.folder === wanted)
            ?? (this.#archives.length === 1 ? this.#archives[0] : null);

        if (target) await this.#openArchive(target, { keepState: !reload });
        else {
            this.#current = this.#data = null;
            this.#showPlaceholder("hint", t("Pick"));
        }
    }

    #renderArchives() {
        const list = this.#el.archives;

        if (this.#archives === null) {
            list.innerHTML = "";
            return;
        }

        list.innerHTML = this.#archives.map(({ folder, meta }) => {
            const source = meta.source ?? {};
            const errors = meta.skippedCount
                ? `<span class="lazopt-sa-badge warn" data-tooltip="${esc(t("Errors"))}">⚠ ${esc(meta.skippedCount)}</span>`
                : "";

            // Подпись модуля показываем, только если она не повторяет название архива.
            const moduleLine = [source.moduleTitle !== meta.name ? source.moduleTitle : "", source.moduleVersion ? `v${source.moduleVersion}` : ""]
                .filter(Boolean).join(" · ");

            return `<button type="button" class="lazopt-sa-archive${folder === this.#current?.folder ? " active" : ""}"
                    aria-pressed="${folder === this.#current?.folder}" data-archive="${esc(folder)}" data-tooltip="${esc(meta.name)}">
                <span class="title">${esc(meta.name)}</span>
                <span class="meta">
                    <span class="lazopt-sa-badge accent">${esc(t("Scenes"))} · ${esc(meta.sceneCount)}</span>${errors}
                    <span>${esc(formatDate(meta.createdAt))}</span>
                </span>
                ${moduleLine ? `<span class="meta sub">${esc(moduleLine)}</span>` : ""}
            </button>`;
        }).join("");
    }

    async #openArchive(archive, { keepState = false } = {}) {
        const token = ++this.#loadToken;

        // Окно открыли повторно: возвращаем архив, поиск, фильтры и выбор как были.
        const restore = keepState && this.#data && this.#current?.folder === archive.folder;

        this.#current = archive;
        this.#renderArchives();
        if (restore) {
            this.#showBrowser();
            return;
        }

        this.#el.browser.hidden = true;
        this.#el.filters.hidden = true;
        this.#data = null;
        this.#showPlaceholder("loading", t("Catalog"));

        let loaded;
        try {
            loaded = await loadArchiveData(archive);
        } catch (error) {
            log.error("Scene archive:", error);
            if (token === this.#loadToken && this.#el) this.#showPlaceholder("error", `${t("Failed")}: ${error?.message ?? error}`);
            return;
        }
        if (token !== this.#loadToken || !this.#el) return;

        const { entries, filesByName } = loaded;
        const packs = new Map();
        const hay = new Map();

        for (const entry of entries) {
            if (!packs.has(entry.packCollection)) packs.set(entry.packCollection, { label: entry.packLabel, count: 0 });
            packs.get(entry.packCollection).count++;
            hay.set(entry.key, [entry.name, entry.packLabel, entry.folderPath].filter(Boolean).join(" ").toLocaleLowerCase("ru"));
        }

        this.#data = {
            entries,
            filesByName,
            byKey: new Map(entries.map(entry => [entry.key, entry])),
            packs: [...packs.entries()].sort((a, b) => a[1].label.localeCompare(b[1].label, "ru")),
            hay
        };

        this.#tree = buildFolderTree(entries);
        this.#selected.clear();
        this.#anchor = null;
        this.#folder = null;
        this.#query = "";
        this.#el.search.value = "";
        this.#packs = new Set(packs.keys());

        // Небольшое дерево раскрываем сразу, большое — по запросу.
        this.#expanded.clear();
        const allPaths = new Set(entries.map(entry => entry.folderPath).filter(Boolean));
        if (allPaths.size <= 40) {
            for (const path of allPaths) {
                const parts = path.split(PATH_SEP);
                for (let i = 1; i <= parts.length; i++) this.#expanded.add(parts.slice(0, i).join(PATH_SEP));
            }
        }

        prefs.set("lastArchive", archive.folder);
        this.#showBrowser();
    }

    #navigation(open) {
        const { shell, navigation } = this.#el;
        shell.classList.toggle("show-navigation", open);
        navigation.setAttribute("aria-expanded", String(open));
        navigation.querySelector("span").textContent = t(open ? "Back" : "Browse");
    }

    #showBrowser() {
        const el = this.#el;
        this.#navigation(false);
        el.search.value = this.#query;
        this.#renderPacks();
        el.placeholder.hidden = true;
        el.browser.hidden = false;
        el.filters.hidden = false;
        if (this.#busy) this.#lockImport(true);
        this.#refresh();
        el.shell.focus({ preventScroll: true });
    }

    /* ---------------------------------------------------- */
    /*  Заглушки                                            */
    /* ---------------------------------------------------- */

    #showPlaceholder(kind, text, extra = "") {
        const icons = {
            loading: "fa-solid fa-spinner fa-spin",
            hint: "fa-regular fa-hand-point-left",
            error: "fa-solid fa-triangle-exclamation",
            empty: "fa-regular fa-snowflake"
        };

        const el = this.#el;
        this.#navigation(kind === "hint");
        el.filters.hidden = true;
        el.browser.hidden = true;
        el.placeholder.hidden = false;
        el.placeholder.className = `lazopt-sa-placeholder lazopt-empty ${kind}`;
        el.placeholder.innerHTML = `<i class="${icons[kind] ?? icons.hint}" inert></i><p>${esc(text)}</p>${extra}`;
    }

    #showEmptyArchives() {
        this.#el.filters.hidden = true;
        this.#showPlaceholder("empty", t("Empty"), `
            <p class="sub">${esc(t("Hint"))}</p>
            <button type="button" class="lazopt-sa-btn primary" data-act="export">
                <i class="fa-solid fa-file-export" inert></i> ${esc(t("Export"))}
            </button>`);
    }

    /* ---------------------------------------------------- */
    /*  Фильтры, сортировка, статистика                     */
    /* ---------------------------------------------------- */

    #worldIds() {
        return this.#worldCache ??= new Set(game.scenes.map(scene => scene.id));
    }

    #applyFilter() {
        const { entries, hay } = this.#data;
        const terms = this.#query.toLocaleLowerCase("ru").split(/\s+/).filter(Boolean);
        const wids = this.#worldIds();

        this.#base = entries.filter(entry => {
            if (!this.#packs.has(entry.packCollection)) return false;
            if (this.#hideWorld && wids.has(entry.sourceId)) return false;
            if (!terms.length) return true;
            const haystack = hay.get(entry.key);
            return terms.every(term => haystack.includes(term));
        });

        this.#counts = countFolders(this.#base);

        this.#filtered = this.#folder === null
            ? this.#base.slice()
            : this.#base.filter(entry => inFolder(entry, this.#folder));

        this.#filtered.sort((a, b) => {
            switch (this.#sortKey) {
                case "name-desc": return byName(b, a);
                case "pack-asc": return a.packLabel.localeCompare(b.packLabel, "ru") || byName(a, b);
                case "folder-asc":
                    return (a.folderPath ?? "￿").localeCompare(b.folderPath ?? "￿", "ru") || byName(a, b);
                case "size-desc": return area(b) - area(a);
                case "size-asc": return area(a) - area(b);
                case "world-first":
                    return (wids.has(b.sourceId) ? 1 : 0) - (wids.has(a.sourceId) ? 1 : 0) || byName(a, b);
                default: return byName(a, b);
            }
        });
    }

    /** Пересчитать фильтр и перерисовать всё, что от него зависит. */
    #refresh({ keepScroll = false } = {}) {
        if (!this.#data) return;

        this.#applyFilter();
        this.#renderTree();
        this.#renderItems({ keepScroll });
        this.#updateStatus();
        this.#el.searchWrap.classList.toggle("has-value", Boolean(this.#query));
    }

    #updateStatus() {
        const wids = this.#worldIds();
        const selected = this.#selected.size;
        let hidden = selected;
        let inWorld = 0;
        for (const entry of this.#filtered) {
            if (wids.has(entry.sourceId)) inWorld++;
            if (this.#selected.has(entry.key)) hidden--;
        }
        const el = this.#el;
        const parts = [`<span>${esc(t("Found"))} <b>${this.#filtered.length}</b></span>`];
        if (this.#folder !== null) {
            parts.push(`<span class="lazopt-sa-crumb"><i class="fa-regular fa-folder-open" inert></i> ${esc(this.#folder || t("NoFolder"))}</span>`);
        }
        if (inWorld) parts.push(`<span class="lazopt-sa-badge ok">${esc(t("World"))} · ${inWorld}</span>`);
        el.status.innerHTML = parts.join("");
        el.importButton.disabled = !selected || Boolean(this.#busy);
        el.importButton.hidden = Boolean(this.#busy);
        el.stop.hidden = !this.#busy;
        el.stop.disabled = Boolean(this.#busy?.cancelled);
        el.importLabel.textContent = selected ? `${t("Import")} (${selected})` : t("Import");
        if (this.#busy) return;
        const summary = selected ? `${t("Selected")} ${selected}` : t("Choose");
        setToolStatus(el.shell, hidden ? `${summary} · ${t("Hidden")} ${hidden}` : summary,
            { state: hidden ? "warning" : selected ? "idle" : "empty" });
    }

    /* ---------------------------------------------------- */
    /*  Паки и дерево папок                                 */
    /* ---------------------------------------------------- */

    #renderPacks() {
        const { packs } = this.#data;
        this.#el.packsBox.hidden = packs.length < 2;

        this.#el.packs.innerHTML = packs.map(([collection, info]) =>
            `<label class="lazopt-choice" title="${esc(collection)}">
                <input type="checkbox" data-pack="${esc(collection)}" ${this.#packs.has(collection) ? "checked" : ""}>
                <span class="name">${esc(info.label)}</span>
                <span class="count lazopt-badge">${info.count}</span>
            </label>`
        ).join("");

        this.#updatePacksSummary();
    }

    #updatePacksSummary() {
        const total = this.#data.packs.length;
        const active = this.#packs.size;
        this.#el.packsSummary.textContent = `${active} / ${total}`;
    }

    #renderTree() {
        const { counts, none } = this.#counts;
        const rows = [];

        const row = ({ kind, path = "", name, count, depth, icon, caret }) => {
            const active = kind === "all" ? this.#folder === null
                : kind === "none" ? this.#folder === ""
                    : this.#folder === path;

            const caretHtml = caret === undefined
                ? `<span class="caret-space"></span>`
                : `<button type="button" class="caret${caret ? " open" : ""}" data-toggle="${esc(path)}" aria-expanded="${caret}" aria-label="${esc(t("Toggle"))} · ${esc(name)}"><i class="fa-solid fa-chevron-right" inert></i></button>`;

            const importHtml = count
                ? `<button type="button" class="row-import" data-act="import-folder" data-kind="${kind}" data-path="${esc(path)}" aria-label="${esc(t("ImportFolder"))} · ${esc(name)}" data-tooltip="${esc(t("ImportFolder"))}"><i class="fa-solid fa-download" inert></i></button>`
                : "";

            return `<div class="lazopt-sa-tree-row${active ? " active" : ""}" style="--depth:${depth}" data-kind="${kind}" data-path="${esc(path)}">
                ${caretHtml}
                <i class="${icon}" inert></i>
                <button type="button" class="name" aria-pressed="${active}" title="${esc(name)}">${esc(name)}</button>
                <span class="count">${count}</span>
                ${importHtml}
            </div>`;
        };

        rows.push(row({ kind: "all", name: t("AllScenes"), count: this.#base.length, depth: 0, icon: "fa-solid fa-layer-group" }));

        const walk = (node, depth) => {
            const children = [...node.children.values()].sort((a, b) => a.name.localeCompare(b.name, "ru", { numeric: true }));

            for (const child of children) {
                const count = counts.get(child.path) ?? 0;
                // Пустые из-за фильтров папки скрываем, кроме выбранной.
                if (!count && this.#folder !== child.path) continue;

                const hasChildren = child.children.size > 0;
                const open = this.#expanded.has(child.path);

                rows.push(row({
                    kind: "path", path: child.path, name: child.name, count, depth,
                    icon: open && hasChildren ? "fa-regular fa-folder-open" : "fa-regular fa-folder",
                    caret: hasChildren ? open : undefined
                }));

                if (hasChildren && open) walk(child, depth + 1);
            }
        };
        walk(this.#tree, 1);

        if (none || this.#folder === "") {
            rows.push(row({ kind: "none", name: t("NoFolder"), count: none, depth: 1, icon: "fa-regular fa-file" }));
        }

        const tree = this.#el.tree;
        const focused = tree.ownerDocument.activeElement;
        const previous = focused?.closest(".lazopt-sa-tree-row");
        const top = tree.scrollTop;
        tree.innerHTML = rows.join("");
        tree.scrollTop = top;
        if (previous) {
            const row = [...tree.children].find(node => node.dataset.kind === previous.dataset.kind
                && node.dataset.path === previous.dataset.path);
            row?.querySelector(focused.matches(".caret") ? ".caret" : ".name")?.focus({ preventScroll: true });
        }
    }

    #setFolder(folder) {
        this.#folder = folder;
        this.#navigation(false);
        this.#refresh();
    }

    /* ---------------------------------------------------- */
    /*  Сетка и список                                      */
    /* ---------------------------------------------------- */

    #applyViewMode() {
        const el = this.#el;
        el.grid.hidden = this.#viewMode !== "grid";
        el.list.hidden = this.#viewMode !== "list";
        el.size.hidden = el.grid.hidden;
        this.element.querySelectorAll("[data-view]").forEach(button => {
            const active = button.dataset.view === this.#viewMode;
            button.classList.toggle("active", active);
            button.setAttribute("aria-pressed", String(active));
        });
    }

    /** Геометрия: число колонок и фиксированная высота ряда. @returns {boolean} false, если область скрыта */
    #measure() {
        const { scroll } = this.#el;
        const style = getComputedStyle(scroll);
        const width = scroll.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
        if (!(width > 0)) return false;

        if (this.#viewMode === "list") {
            this.#layout = { cols: 1, cardH: LINE_H, rowH: LINE_H + LINE_GAP };
        } else {
            const min = CARD_SIZES[this.#sizeIndex] ?? CARD_SIZES[2];
            const cols = Math.max(1, Math.floor((width + GRID_GAP) / (min + GRID_GAP)));
            const cardW = (width - GRID_GAP * (cols - 1)) / cols;
            // Превью 16:10 внутри рамки 1px + фиксированный текстовый блок.
            const cardH = Math.round((cardW - 2) * 10 / 16) + CARD_BODY_H + 2;
            this.#layout = { cols, cardH, rowH: cardH + GRID_GAP };
        }

        scroll.style.setProperty("--lazopt-sa-cols", this.#layout.cols);
        scroll.style.setProperty("--lazopt-sa-card-h", `${this.#layout.cardH}px`);
        return true;
    }

    #setViewportHeight() {
        const { cols, rowH } = this.#layout;
        this.#el.viewport.style.height = `${Math.ceil(this.#filtered.length / cols) * rowH}px`;
    }

    #renderItems({ keepScroll = false } = {}) {
        const el = this.#el;
        const top = keepScroll ? el.scroll.scrollTop : 0;
        this.#hoverKey = null;
        const grid = this.#viewMode === "grid";

        (grid ? el.list : el.grid).replaceChildren();

        const empty = !this.#filtered.length;
        el.empty.hidden = !empty;
        if (empty) {
            el.empty.innerHTML = this.#data.entries.length
                ? `<i class="fa-solid fa-magnifying-glass" inert></i><span>${esc(t("NoResults"))}</span>
                    <button type="button" data-act="reset">${esc(t("Reset"))}</button>`
                : `<i class="fa-solid fa-box-open" inert></i><span>${esc(t("NoScenes"))}</span>`;
        }

        if (this.#measure()) {
            this.#setViewportHeight();
            el.scroll.scrollTop = top;
        }
        this.#renderWindow(true);
    }

    /** Отрисовать видимые ряды с запасом; без force — только если вышли за уже нарисованное. */
    #renderWindow(force = false) {
        const el = this.#el;
        const { cols, rowH } = this.#layout;
        if (!el || !rowH || !el.scroll.clientHeight) return;

        const rows = Math.ceil(this.#filtered.length / cols);
        const visibleFirst = Math.floor(el.scroll.scrollTop / rowH);
        const visibleLast = Math.min(rows - 1, Math.ceil((el.scroll.scrollTop + el.scroll.clientHeight) / rowH) - 1);

        if (!force && visibleFirst >= this.#winFirst && visibleLast <= this.#winLast) return;

        const first = Math.max(0, visibleFirst - OVERSCAN_ROWS);
        const last = Math.min(rows - 1, visibleLast + OVERSCAN_ROWS);
        this.#winFirst = first;
        this.#winLast = last;

        const grid = this.#viewMode === "grid";
        const container = grid ? el.grid : el.list;
        const wids = this.#worldIds();

        container.style.transform = `translateY(${first * rowH}px)`;
        container.innerHTML = this.#filtered
            .slice(first * cols, (last + 1) * cols)
            .map(entry => grid ? this.#cardHTML(entry, wids) : this.#rowHTML(entry, wids))
            .join("");
    }

    #queueWindow() {
        if (this.#scrollFrame !== null) return;
        this.#scrollFrame = requestAnimationFrame(() => {
            this.#scrollFrame = null;
            if (this.#el) this.#renderWindow();
        });
    }

    #onResize() {
        if (!this.#el || !this.#data) return;
        const { scroll } = this.#el;
        const { cols, rowH } = this.#layout;
        // При смене числа колонок привязываемся к первой видимой сцене.
        const first = Math.floor(scroll.scrollTop / rowH) * cols;
        if (!this.#measure()) return;
        this.#setViewportHeight();
        if (cols !== this.#layout.cols || rowH !== this.#layout.rowH) {
            scroll.scrollTop = Math.floor(first / this.#layout.cols) * this.#layout.rowH;
        }
        this.#renderWindow(true);
    }

    /** Прокрутить список так, чтобы сцена была видна (её карточка может быть ещё не в DOM). */
    #scrollToKey(key) {
        const index = this.#filtered.findIndex(entry => entry.key === key);
        if (index < 0) return;

        const { scroll } = this.#el;
        const { cols, rowH } = this.#layout;
        const y = Math.floor(index / cols) * rowH;

        if (y < scroll.scrollTop) scroll.scrollTop = y;
        else if (y + rowH > scroll.scrollTop + scroll.clientHeight) scroll.scrollTop = y + rowH - scroll.clientHeight;

        this.#renderWindow();
    }

    #thumb(entry) {
        const src = entry.preview || entry.background;
        if (!src) return `<i class="fa-regular fa-image placeholder" inert></i>`;
        if (isVideo(src)) return `<i class="fa-solid fa-film placeholder" inert></i>`;
        return `<img src="${esc(src)}" loading="lazy" decoding="async" alt="">`;
    }

    #stateClasses(entry, wids) {
        return `${this.#selected.has(entry.key) ? " selected" : ""}${wids.has(entry.sourceId) ? " inworld" : ""}`;
    }

    #cardHTML(entry, wids) {
        const dims = dimensions(entry);

        return `<article class="lazopt-sa-card${this.#stateClasses(entry, wids)}" data-key="${esc(entry.key)}">
            <div class="thumb">
                ${this.#thumb(entry)}
                <button type="button" class="lazopt-sa-check" aria-pressed="${this.#selected.has(entry.key)}" aria-label="${esc(t("Select"))} · ${esc(entry.name)}"><i class="fa-solid fa-check" inert></i></button>
                <span class="lazopt-sa-world" data-tooltip="${esc(t("World"))}"><i class="fa-solid fa-earth-europe" inert></i></span>
                ${dims ? `<span class="dims">${dims}</span>` : ""}
                <span class="card-actions">
                    <button type="button" class="lazopt-sa-icon-btn solid" data-act="preview" data-tooltip="${esc(t("Preview"))}" aria-label="${esc(t("Preview"))} · ${esc(entry.name)}"><i class="fa-solid fa-expand" inert></i></button>
                    <button type="button" class="lazopt-sa-icon-btn solid" data-act="import-one" data-tooltip="${esc(t("One"))}" aria-label="${esc(t("One"))} · ${esc(entry.name)}"><i class="fa-solid fa-download" inert></i></button>
                </span>
            </div>
            <div class="body">
                <div class="title" title="${esc(entry.name)}">${esc(entry.name)}</div>
                <div class="sub" title="${esc(entry.folderPath || entry.packLabel)}">${entry.folderPath ? `<i class="fa-regular fa-folder" inert></i> ${esc(entry.folderPath)}` : esc(entry.packLabel)}</div>
            </div>
        </article>`;
    }

    #rowHTML(entry, wids) {
        return `<div class="lazopt-sa-line${this.#stateClasses(entry, wids)}" data-key="${esc(entry.key)}">
            <button type="button" class="lazopt-sa-check" aria-pressed="${this.#selected.has(entry.key)}" aria-label="${esc(t("Select"))} · ${esc(entry.name)}"><i class="fa-solid fa-check" inert></i></button>
            <div class="thumb">${this.#thumb(entry)}</div>
            <div class="title" title="${esc(entry.name)}">${esc(entry.name)}<span class="lazopt-sa-world inline" data-tooltip="${esc(t("World"))}"><i class="fa-solid fa-earth-europe" inert></i></span></div>
            <div class="folder" title="${esc(entry.folderPath ?? "")}">${esc(entry.folderPath || "—")}</div>
            <div class="pack" title="${esc(entry.packLabel)}">${esc(entry.packLabel)}</div>
            <div class="dims">${dimensions(entry) || "—"}</div>
            <div class="row-actions">
                <button type="button" class="lazopt-sa-icon-btn" data-act="preview" data-tooltip="${esc(t("Preview"))}" aria-label="${esc(t("Preview"))} · ${esc(entry.name)}"><i class="fa-solid fa-expand" inert></i></button>
                <button type="button" class="lazopt-sa-icon-btn" data-act="import-one" data-tooltip="${esc(t("One"))}" aria-label="${esc(t("One"))} · ${esc(entry.name)}"><i class="fa-solid fa-download" inert></i></button>
            </div>
        </div>`;
    }

    /* ---------------------------------------------------- */
    /*  Выбор                                               */
    /* ---------------------------------------------------- */

    #syncSelection() {
        this.#el.scroll.querySelectorAll("[data-key]").forEach(element => {
            const selected = this.#selected.has(element.dataset.key);
            element.classList.toggle("selected", selected);
            element.querySelector(".lazopt-sa-check").setAttribute("aria-pressed", String(selected));
        });
        this.#updateStatus();
        if (this.#previewKey) this.#renderPreview();
    }

    #toggle(key, { range = false } = {}) {
        if (range && this.#anchor && this.#anchor !== key) {
            const keys = this.#filtered.map(entry => entry.key);
            const from = keys.indexOf(this.#anchor);
            const to = keys.indexOf(key);

            if (from >= 0 && to >= 0) {
                for (const k of keys.slice(Math.min(from, to), Math.max(from, to) + 1)) this.#selected.add(k);
                this.#syncSelection();
                return;
            }
        }

        if (this.#selected.has(key)) this.#selected.delete(key);
        else this.#selected.add(key);

        this.#anchor = key;
        this.#syncSelection();
    }

    #selectAll() {
        for (const entry of this.#filtered) this.#selected.add(entry.key);
        this.#syncSelection();
    }

    #clearSelection() {
        this.#selected.clear();
        this.#anchor = null;
        this.#syncSelection();
    }

    /** Мир изменился (сцены созданы/удалены): обновить пометки «уже в мире». */
    #syncWorld() {
        this.#worldCache = null;
        if (!this.#el || !this.#data) return;

        if (this.#hideWorld || this.#sortKey === "world-first") {
            this.#refresh({ keepScroll: true });
            return;
        }

        const wids = this.#worldIds();
        this.#el.scroll.querySelectorAll("[data-key]").forEach(element => {
            const entry = this.#data.byKey.get(element.dataset.key);
            element.classList.toggle("inworld", Boolean(entry) && wids.has(entry.sourceId));
        });
        this.#updateStatus();
        if (this.#previewKey) this.#renderPreview();
    }

    /* ---------------------------------------------------- */
    /*  Импорт                                              */
    /* ---------------------------------------------------- */

    #lockImport(locked) {
        const { shell, navigation } = this.#el;
        navigation.disabled = locked;
        shell.classList.toggle("importing", locked);
        for (const node of shell.querySelectorAll(".lazopt-sa-rail, .lazopt-sa-action-options, .lazopt-sa-toolbar, .lazopt-sa-status, [data-scroll]")) {
            node.inert = locked;
        }
    }

    #setProgress(done, total, name) {
        const el = this.#el;
        if (!el) return;

        const message = this.#busy.cancelled ? t("Stopping") : `${done} / ${total}${name ? " · " + name : ""}`;
        setToolStatus(el.shell, message, { state: "loading", done, total });
    }

    async #import(entries) {
        if (this.#busy) {
            ui.notifications.warn(t("Busy"));
            return;
        }
        if (!entries.length || !this.#data) return;

        const data = this.#data;
        const duplicates = entries.filter(entry => game.scenes.has(entry.sourceId));
        let strategy = this.#duplicates;

        if (!duplicates.length) {
            strategy = "replace";
        } else if (strategy === "ask") {
            strategy = await askChoice({
                title: t("DuplicateTitle"),
                icon: "fas fa-clone",
                width: 560,
                summary: `${t("Scenes")} ${entries.length} · ${t("World")} ${duplicates.length}`,
                content: `<div class="lazopt-callout" data-tone="gold">${esc(t("DuplicateHint"))}</div>`,
                choices: [
                    { action: "replace", label: `${t("Replace")} (${duplicates.length})`, icon: "fas fa-sync", default: true },
                    { action: "skip", label: t("Skip"), icon: "fas fa-forward" },
                    { action: "copy", label: t("Copy"), icon: "fas fa-copy" },
                    { action: null, label: "COMMON.Cancel", icon: "fas fa-times" }
                ]
            });
            if (!strategy) return;
        }

        if (!this.#el || this.#data !== data || this.#busy) return;
        this.#closePreview();
        const busy = { cancelled: false };
        this.#busy = busy;
        this.#navigation(false);
        this.#lockImport(true);
        this.#setProgress(0, entries.length, "");
        this.#updateStatus();
        this.#el.stop.focus({ preventScroll: true });

        let result = null;
        try {
            result = await importEntries({
                entries,
                filesByName: this.#data.filesByName,
                strategy,
                folderMode: this.#folderMode,
                isCancelled: () => busy.cancelled,
                onProgress: (done, total, name) => this.#setProgress(done, total, name)
            });
        } catch (error) {
            log.error("Scene archive import:", error);
            ui.notifications.error(`${t("Import")}: ${error?.message ?? error}`);
        } finally {
            this.#busy = null;
            if (this.#el) this.#lockImport(false);
        }

        if (!result) {
            if (this.#el) this.#updateStatus();
            return;
        }

        this.#report(result);

        // Обработанные сцены из выбора убираем, ошибочные оставляем для повтора.
        if (this.#data === data) {
            for (const group of [result.created, result.replaced, result.skipped]) {
                for (const { key } of group) this.#selected.delete(key);
            }
        }
        if (this.#el && this.#data) {
            this.#syncWorld();
            this.#syncSelection();
        }
    }

    #report(result) {
        const { created, replaced, skipped, errors, cancelled } = result;
        const counts = game.i18n.format("LAZOPT.Features.sceneArchive.Browser.Result", {
            created: created.length, replaced: replaced.length, skipped: skipped.length, errors: errors.length
        });
        const summary = `${t(cancelled ? "Stopped" : "Finished")} ${counts}`;

        if (errors.length) ui.notifications.warn(summary);
        else ui.notifications.info(summary);

        if (!errors.length) return;

        showMessage({
            title: t("ImportErrors"),
            icon: "fas fa-triangle-exclamation",
            width: 640,
            summary, state: "warning",
            details: errors.map(item => `${item.name} · ${item.error}`)
        });
    }

    async #importFolder(kind, path) {
        const entries = kind === "all" ? this.#base
            : this.#base.filter(entry => inFolder(entry, kind === "none" ? "" : path));
        if (!entries.length) return;

        const data = this.#data;
        const source = kind === "all" ? t("AllScenes") : kind === "none" ? t("NoFolder") : path;
        const question = game.i18n.format("LAZOPT.Features.sceneArchive.Browser.Confirm", { count: entries.length, source });
        const confirmed = await DialogV2.confirm({
            window: { title: t("ImportFolder"), icon: "fas fa-folder-plus" },
            content: this.#query || this.#packs.size < this.#data.packs.length || this.#hideWorld
                ? `<div class="lazopt-callout" data-tone="gold">${esc(t("Filtered"))}</div>` : "",
            render: (_event, dialog) => {
                const form = setupArchiveDialog(dialog, "yes");
                setToolStatus(form, question);
            },
            no: { default: false },
            yes: { default: true }
        });
        if (confirmed && this.#data === data) await this.#import(entries);
    }

    /* ---------------------------------------------------- */
    /*  Просмотр                                            */
    /* ---------------------------------------------------- */

    #openPreview(key) {
        if (!this.#data.byKey.has(key)) return;
        this.#previewKey = key;
        this.#el.lightbox.hidden = false;
        this.#el.shell.querySelectorAll(":scope > :not([data-lightbox])").forEach(node => node.inert = true);
        this.#renderPreview();
        this.#el.lightbox.focus({ preventScroll: true });
    }

    #closePreview() {
        if (!this.#previewKey) return;

        const key = this.#previewKey;
        this.#previewKey = null;
        this.#el.lightbox.hidden = true;
        this.#el.shell.querySelectorAll(":scope > :not([data-lightbox])").forEach(node => node.inert = false);
        this.#el.previewMedia.replaceChildren();
        delete this.#el.previewMedia.dataset.shown;

        // Вернуть список к последней просмотренной сцене.
        this.#scrollToKey(key);
        const card = [...this.#el.scroll.querySelectorAll("[data-key]")].find(node => node.dataset.key === key);
        (card?.querySelector('[data-act="preview"]') ?? this.#el.scroll).focus({ preventScroll: true });
    }

    #stepPreview(delta) {
        const index = this.#filtered.findIndex(entry => entry.key === this.#previewKey);
        const count = this.#filtered.length;
        if (index < 0 || count < 2) return;

        this.#previewKey = this.#filtered[(index + delta + count) % count].key;
        this.#renderPreview();
        this.#scrollToKey(this.#previewKey);
    }

    #renderPreview() {
        const entry = this.#data.byKey.get(this.#previewKey);
        if (!entry) return;

        const full = entry.background || entry.preview || "";
        const low = entry.preview && entry.preview !== full ? entry.preview : "";
        const media = this.#el.previewMedia;

        if (media.dataset.shown !== entry.key) {
            media.dataset.shown = entry.key;

            if (!full) {
                media.innerHTML = `<i class="fa-regular fa-image placeholder" inert></i>`;
            } else if (isVideo(full)) {
                media.innerHTML = `<video src="${esc(full)}" controls autoplay loop muted></video>`;
            } else {
                // Сначала лёгкое превью, поверх него подгружается полноразмерная карта.
                media.innerHTML = `${low && !isVideo(low) ? `<img class="low" src="${esc(low)}" alt="">` : ""}<img class="full" src="${esc(full)}" alt="${esc(entry.name)}">`;
                const fullImage = media.querySelector("img.full");
                fullImage.addEventListener("load", () => fullImage.classList.add("loaded"), { once: true });
                fullImage.addEventListener("error", () => fullImage.classList.add("broken"), { once: true });
            }
        }

        const index = this.#filtered.findIndex(item => item.key === entry.key) + 1;
        const dims = dimensions(entry);
        const inWorld = this.#worldIds().has(entry.sourceId);

        this.#el.previewInfo.innerHTML = `
            <h3>${esc(entry.name)}</h3>
            <div class="meta">
                <span><i class="fa-regular fa-folder" inert></i> ${esc(entry.folderPath || t("NoFolder"))}</span>
                <span><i class="fa-solid fa-box-archive" inert></i> ${esc(entry.packLabel)}</span>
                ${dims ? `<span><i class="fa-solid fa-ruler-combined" inert></i> ${dims}</span>` : ""}
                ${inWorld ? `<span class="lazopt-sa-badge ok">${esc(t("World"))}</span>` : ""}
                ${index ? `<span class="dim">${index} / ${this.#filtered.length}</span>` : ""}
            </div>`;

        const selected = this.#selected.has(entry.key);
        this.#el.previewSelect.innerHTML = selected
            ? `<i class="fa-solid fa-square-check" inert></i> ${esc(t("Selected"))}`
            : `<i class="fa-regular fa-square" inert></i> ${esc(t("Select"))}`;
        this.#el.previewSelect.setAttribute("aria-pressed", String(selected));
        this.#el.previewSelect.classList.toggle("active", selected);
    }

    /* ---------------------------------------------------- */
    /*  События                                             */
    /* ---------------------------------------------------- */

    #onChange(event) {
        const target = event.target;

        if (target.matches("[data-pack]")) {
            if (target.checked) this.#packs.add(target.dataset.pack);
            else this.#packs.delete(target.dataset.pack);
            this.#updatePacksSummary();
            this.#refresh();
        } else if (target.matches("[data-sort]")) {
            this.#sortKey = target.value;
            prefs.set("sortKey", this.#sortKey);
            this.#refresh();
        } else if (target.matches("[data-hide-world]")) {
            this.#hideWorld = target.checked;
            prefs.set("hideWorld", this.#hideWorld);
            this.#refresh();
        } else if (target.matches("[data-size]")) {
            this.#sizeIndex = Number(target.value);
            prefs.set("sizeIdx", this.#sizeIndex);
            this.#onResize();
        } else if (target.matches("[data-duplicates]")) {
            this.#duplicates = target.value;
            prefs.set("duplicates", this.#duplicates);
        } else if (target.matches("[data-folder-mode]")) {
            this.#folderMode = target.value;
            prefs.set("folderMode", this.#folderMode);
        }
    }

    #onClick(event) {
        const target = event.target;
        if (!(target instanceof Element)) return;

        const actionEl = target.closest("[data-act]");
        if (actionEl) {
            event.preventDefault();
            this.#onAction(actionEl.dataset.act, actionEl, event);
            return;
        }

        const viewEl = target.closest("[data-view]");
        if (viewEl) {
            this.#viewMode = viewEl.dataset.view;
            prefs.set("viewMode", this.#viewMode);
            this.#applyViewMode();
            (this.#el.grid.hidden ? this.#el.grid : this.#el.list).replaceChildren();
            this.#onResize();
            return;
        }

        const archiveEl = target.closest("[data-archive]");
        if (archiveEl) {
            const archive = this.#archives?.find(item => item.folder === archiveEl.dataset.archive);
            if (archive && (archive.folder !== this.#current?.folder || !this.#data)) this.#openArchive(archive);
            else this.#navigation(false);
            return;
        }

        const caret = target.closest("[data-toggle]");
        if (caret) {
            const path = caret.dataset.toggle;
            if (this.#expanded.has(path)) this.#expanded.delete(path);
            else this.#expanded.add(path);
            this.#renderTree();
            return;
        }

        const treeRow = target.closest(".lazopt-sa-tree-row");
        if (treeRow) {
            const { kind, path } = treeRow.dataset;
            this.#setFolder(kind === "all" ? null : kind === "none" ? "" : path);
            return;
        }

        const item = target.closest("[data-key]");
        if (item && this.#el.scroll.contains(item)) {
            const key = item.dataset.key;

            if (event.detail === 2) {
                // Двойной клик: первый клик уже переключил выбор — возвращаем и открываем просмотр.
                this.#toggle(key);
                this.#openPreview(key);
            } else if (event.detail < 2) {
                this.#toggle(key, { range: event.shiftKey });
            }
        }
    }

    #onAction(action, element, event) {
        const keyOf = () => element.closest("[data-key]")?.dataset.key;

        switch (action) {
            case "navigation": this.#navigation(!this.#el.shell.classList.contains("show-navigation")); break;
            case "refresh": this.#loadArchives(); break;
            case "export": showExportDialog(() => this.#loadArchives("newest")); break;
            case "expand-all": {
                const walk = node => {
                    for (const child of node.children.values()) {
                        this.#expanded.add(child.path);
                        walk(child);
                    }
                };
                if (this.#tree) walk(this.#tree);
                this.#renderTree();
                break;
            }
            case "collapse-all": this.#expanded.clear(); this.#renderTree(); break;
            case "packs-all":
            case "packs-none":
                this.#packs = action === "packs-all" ? new Set(this.#data.packs.map(([collection]) => collection)) : new Set();
                this.#renderPacks();
                this.#refresh();
                break;
            case "reset":
                this.#packs = new Set(this.#data.packs.map(([id]) => id));
                this.#folder = null;
                this.#hideWorld = this.#el.hideWorld.checked = false;
                prefs.set("hideWorld", false);
                this.#renderPacks();
                // Сброс включает и поисковую строку.
            case "clear-search":
                this.#el.search.value = "";
                this.#query = "";
                this.#refresh();
                this.#el.search.focus();
                break;
            case "select-all": this.#selectAll(); break;
            case "select-none": this.#clearSelection(); break;
            case "import":
                this.#import(this.#data.entries.filter(entry => this.#selected.has(entry.key)));
                break;
            case "stop-import":
                if (this.#busy) {
                    this.#busy.cancelled = true;
                    element.disabled = true;
                    this.#setProgress(0, 0);
                }
                break;
            case "import-folder": {
                event.stopPropagation();
                this.#importFolder(element.dataset.kind, element.dataset.path);
                break;
            }
            case "preview": {
                const key = keyOf();
                if (key) this.#openPreview(key);
                break;
            }
            case "import-one": {
                const entry = this.#data.byKey.get(keyOf());
                if (entry) this.#import([entry]);
                break;
            }
            case "close-preview": this.#closePreview(); break;
            case "preview-prev": this.#stepPreview(-1); break;
            case "preview-next": this.#stepPreview(1); break;
            case "preview-select": this.#toggle(this.#previewKey); break;
            case "preview-import": {
                const entry = this.#data.byKey.get(this.#previewKey);
                if (entry) this.#import([entry]);
                break;
            }
        }
    }

    #onKeyDown(event) {
        const consume = () => {
            event.preventDefault();
            event.stopPropagation();
        };
        const typing = Boolean(event.target.closest?.("input, select, textarea"));

        // Просмотр открыт: клавиши принадлежат ему, Esc закрывает только его.
        if (this.#previewKey) {
            if (event.target.closest("video") && event.key !== "Escape") return;
            if (event.key === " " && event.target.closest("button")) return;
            switch (event.key) {
                case "Escape": this.#closePreview(); consume(); break;
                case "ArrowLeft": this.#stepPreview(-1); consume(); break;
                case "ArrowRight": this.#stepPreview(1); consume(); break;
                case " ": this.#toggle(this.#previewKey); consume(); break;
            }
            return;
        }

        if (!this.#data || this.#el.browser.hidden || this.#busy) return;

        if (event.key === "Escape") {
            // Сначала сбрасываем поиск, затем выбор; пустой Esc закрывает окно как обычно.
            if (typing && this.#query) {
                this.#el.search.value = "";
                this.#query = "";
                this.#refresh();
                consume();
            } else if (!typing && this.#selected.size) {
                this.#clearSelection();
                consume();
            }
            return;
        }

        if (typing || (event.key === " " && event.target.closest("button, summary"))) return;

        if (event.key === "/") {
            this.#el.search.focus();
            consume();
        } else if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "a") {
            this.#selectAll();
            consume();
        } else if (event.key === " " && this.#hoverKey) {
            this.#openPreview(this.#hoverKey);
            consume();
        }
    }
}
