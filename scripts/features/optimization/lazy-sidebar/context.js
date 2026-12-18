import { TAB_SELECTOR, SEARCH_SELECTOR, asElement, tabId, findContainer } from "./dom.js";

/**
 * Состояние одного запуска и общие операции. Создание контекста не ставит патчи и обработчики.
 * Кэши принадлежат соответствующим компонентам; общие блокировки поиска, рендера и прокрутки
 * позволяют им согласовать изменения DOM. Освобождение ресурсов централизовано в engine.js.
 */
export function createSidebarContext(options) {
    const EXCLUDE_TABS = new Set(options.excludeTabs ?? []);

    /*
     * Только оптимизация поиска.
     * Не влияет на выгрузку вкладки и папок.
     */
    const SEARCH_APP_KEYS = options.optimizeSearch
        ? ["scenes", "actors", "items", "journal", "tables", "cards", "macros", "playlists"]
        : [];

    const container = findContainer();

    if (!container) throw new Error("Lazy Sidebar: sidebar not found");

    // =========================================================
    // СОСТОЯНИЕ
    // =========================================================

    const state = {
        enabled: true,
        container,

        tabCache: new Map(),
        folderRecords: new Map(),
        searchRecords: new Map(),

        renderDepth: new Map(),
        searchRunning: new Set(),
        searchJobs: new Map(),
        appliedQueries: new WeakMap(),

        // tabId → Map(query → Map(path → position))
        scrollCache: new Map(),

        // DOM вкладки → кэш её скроллеров
        scrollers: new WeakMap(),

        scrollLocks: new Map(),
        scrollDirty: new Set(),
        scrollFrame: null,
        anchorTimers: new Map(),

        patchedApps: new WeakSet(),
        patches: [],
        hooks: [],
        listeners: [],

        ownNodes: new WeakMap(),

        observer: null,
        interval: null,
        folderFrame: null,
        folderTimer: null,

        pendingTabs: new WeakSet(),
        rafs: new Set(),

        playlistNeedsRender: true
    };

    // =========================================================
    // ОБЩИЕ ФУНКЦИИ
    // =========================================================

    const excluded = tab => EXCLUDE_TABS.has(tabId(tab));

    function getTabs() {
        if (!state.container?.isConnected) return [];

        const direct = Array.from(state.container.children)
            .filter(element => element.matches?.(TAB_SELECTOR));

        return direct.length
            ? direct
            : Array.from(state.container.querySelectorAll(TAB_SELECTOR));
    }

    const currentTab = id =>
        getTabs().find(tab => tabId(tab) === id) ?? null;

    function getApp(tab) {
        if (!tab) return null;

        const direct = ui[tabId(tab)];

        if (asElement(direct?.element) === tab) return direct;

        return Object.values(ui).find(
            app =>
                app &&
                typeof app === "object" &&
                asElement(app.element) === tab
        ) ?? null;
    }

    function getSearchApp(tab) {
        if (!tab || excluded(tab)) return null;

        const app = getApp(tab);

        if (!app) return null;
        if (!SEARCH_APP_KEYS.some(key => ui[key] === app)) return null;

        if (
            typeof app._onSearchFilter !== "function" ||
            typeof app._matchSearchFolders !== "function" ||
            typeof app._matchSearchEntries !== "function"
        ) {
            return null;
        }

        return app;
    }

    const musicEnabled = () =>
        options.optimizePlaylists && !EXCLUDE_TABS.has("playlists");

    function searchValue(tab) {
        if (!tab) return "";

        for (const input of tab.querySelectorAll(SEARCH_SELECTOR)) {
            if (input instanceof HTMLInputElement && input.value.trim()) {
                return input.value;
            }
        }

        return "";
    }

    function frame(fn) {
        const id = requestAnimationFrame(() => {
            state.rafs.delete(id);
            if (state.enabled) fn();
        });

        state.rafs.add(id);
        return id;
    }

    function listen(type, handler) {
        document.addEventListener(type, handler, true);
        state.listeners.push({ type, handler });
    }

    function hook(name, handler) {
        state.hooks.push({
            name,
            id: Hooks.on(name, handler)
        });
    }

    function markOwn(nodes) {
        for (const node of nodes) {
            state.ownNodes.set(
                node,
                (state.ownNodes.get(node) ?? 0) + 1
            );
        }
    }

    function consumeOwn(mutation) {
        const nodes = [
            ...mutation.addedNodes,
            ...mutation.removedNodes
        ];

        if (!nodes.length) return false;

        let allOwn = true;

        for (const node of nodes) {
            const count = state.ownNodes.get(node) ?? 0;

            if (!count) {
                allOwn = false;
                continue;
            }

            if (count === 1) state.ownNodes.delete(node);
            else state.ownNodes.set(node, count - 1);
        }

        return allOwn;
    }

    function patchMethod(object, name, factory) {
        if (!object || typeof object[name] !== "function") return false;

        const hadOwn = Object.hasOwn(object, name);
        const original = hadOwn ? object[name] : null;

        const callOriginal = (self, args) => {
            const fn = hadOwn
                ? original
                : Object.getPrototypeOf(object)?.[name];

            if (typeof fn !== "function") {
                throw new Error(`Lazy Sidebar: no original ${name}`);
            }

            return fn.apply(self, args);
        };

        const wrapped = factory(callOriginal);

        object[name] = wrapped;

        state.patches.push({
            object,
            name,
            hadOwn,
            original,
            wrapped
        });

        return true;
    }

    function unpatchAll() {
        for (const patch of [...state.patches].reverse()) {
            const { object, name, hadOwn, original, wrapped } = patch;

            // Не удаляем чужую обёртку, установленную поверх нашей.
            if (object[name] !== wrapped) continue;

            if (hadOwn) object[name] = original;
            else delete object[name];
        }

        state.patches.length = 0;
    }

    function hasPendingSearch(tab) {
        for (const job of state.searchJobs.values()) {
            if (job.tab === tab) return true;
        }

        return false;
    }

    return {
        getTabs,
        getApp,
        getSearchApp,
        searchValue,
        frame,
        listen,
        hook,
        markOwn,
        consumeOwn,
        patchMethod,
        unpatchAll,
        hasPendingSearch,
        state,
        currentTab,
        excluded,
        musicEnabled
    };
}
