import { log } from "../../../core/logger.js";
import { TAB_SELECTOR, FOLDER_SELECTOR, HEADER_SELECTOR, SEARCH_SELECTOR, active, parentTab, findContainer } from "./dom.js";
import { createSidebarContext } from "./context.js";
import { createFolders } from "./folders.js";
import { createScroll } from "./scroll.js";
import { createSearch } from "./search.js";
import { createTabs } from "./tabs.js";
import { createPlaylists } from "./playlists.js";

/**
 * Lazy Sidebar — сборка компонентов и жизненный цикл (Foundry VTT 14).
 *
 * - Выгрузка неактивных вкладок.
 * - Выгрузка содержимого свёрнутых папок.
 * - Выгрузка скрытых результатов поиска.
 * - Облегчённое сохранение прокрутки.
 * - Оптимизация свёрнутых плейлистов.
 * - Обход ошибки folder.contents в музыкальном поиске.
 *
 * @param {object} options
 * @param {Iterable<string>} options.excludeTabs   ID вкладок, полностью исключённых из оптимизации.
 * @param {boolean} options.unloadTabs             Выгружать DOM неактивных вкладок.
 * @param {boolean} options.unloadFolders          Выгружать содержимое свёрнутых папок.
 * @param {boolean} options.optimizeSearch         Отложенный поиск и выгрузка скрытых результатов.
 * @param {boolean} options.optimizePlaylists      Патчи вкладки музыки.
 * @param {number} options.minTabElements          Минимум DOM-элементов вкладки для выгрузки.
 * @param {number} options.searchDelay             Задержка поиска, мс.
 * @param {number} options.interval                Период фоновой проверки, мс.
 * @returns {{destroy: () => void}}
 */
export function createLazySidebar(options) {
    const context = createSidebarContext(options);
    const {
        state, getTabs, currentTab, getApp, getSearchApp, searchValue, excluded, musicEnabled,
        listen, hook, consumeOwn, unpatchAll
    } = context;
    const { isFolderCollapsed, restoreFolder, restoreFolders, scanFolders, queueFolders, delayedFolders } =
        createFolders(context, options);
    const { scrollMode, saveScroll, restoreScroll, onScroll, onUserScrollIntent } = createScroll(context);

    // Эти вызовы выполняются после сборки компонентов, когда вкладки уже созданы.
    const { restoreSearch, pruneSearch, patchSearchController } = createSearch(context, options, {
        scrollMode, restoreScroll, restoreFolders, queueFolders,
        attachTab: tab => attachTab(tab),
        scheduleDetach: tab => scheduleDetach(tab)
    });
    const { requestRender, attachTab, detachTab, scheduleDetach, patchApp, activateTab, patchSidebar } =
        createTabs(context, options, {
            saveScroll, restoreScroll, restoreFolder, restoreFolders, queueFolders, delayedFolders,
            restoreSearch, pruneSearch
        });
    const { patchPlaylists, onRenderPlaylists, removeBadges } = createPlaylists(context, {
        requestRender, queueFolders
    });

    function folderFromEvent(event) {
        if (!(event.target instanceof Element)) return null;

        const tab = parentTab(event.target);

        if (
            !tab ||
            excluded(tab) ||
            !state.container.contains(tab)
        ) {
            return null;
        }

        const header = event.target.closest(HEADER_SELECTOR);
        const folder = header?.parentElement;

        return folder?.matches(FOLDER_SELECTOR) ? folder : null;
    }

    function onPointerDown(event) {
        onUserScrollIntent(event);

        if (!(event.target instanceof Element)) return;
        if (!event.target.closest("#sidebar, #sidebar-tabs")) return;

        // Сохранить до скрытия текущей вкладки Foundry.
        for (const tab of getTabs()) {
            if (active(tab) && !excluded(tab)) saveScroll(tab);
        }
    }

    function onClick(event) {
        const folder = folderFromEvent(event);
        if (!folder) return;

        restoreFolder(folder);
        queueFolders();
        delayedFolders();
    }

    function onKeyDown(event) {
        if ([
            "ArrowUp", "ArrowDown",
            "PageUp", "PageDown",
            "Home", "End", " "
        ].includes(event.key)) {
            onUserScrollIntent(event);
        }

        if (event.key !== "Enter" && event.key !== " ") return;

        const folder = folderFromEvent(event);
        if (!folder) return;

        restoreFolder(folder);
        delayedFolders();
    }

    function onInput(event) {
        const input = event.target;

        if (!(input instanceof HTMLInputElement)) return;
        if (!input.matches(SEARCH_SELECTOR)) return;

        const tab = parentTab(input);

        if (
            !tab ||
            !state.container.contains(tab) ||
            excluded(tab)
        ) {
            return;
        }

        saveScroll(tab);

        if (getSearchApp(tab)) {
            // DOM вернётся непосредственно перед фильтрацией.
            return;
        }

        // Штатный поиск неподдерживаемых директорий.
        restoreSearch(tab);
        restoreFolders(tab);
        delayedFolders();
    }

    // =========================================================
    // MUTATION OBSERVER
    // =========================================================

    function onMutations(mutations) {
        if (!state.enabled) return;

        for (const mutation of mutations) {
            if (mutation.type === "childList" && consumeOwn(mutation)) {
                continue;
            }

            const target = mutation.target instanceof Element
                ? mutation.target
                : mutation.target.parentElement;

            if (!target) continue;

            const tab = parentTab(target);

            if (mutation.type === "attributes") {
                if (
                    tab === target &&
                    mutation.attributeName === "class"
                ) {
                    if (excluded(tab)) continue;

                    if (active(tab)) activateTab(tab);
                    else scheduleDetach(tab);

                    continue;
                }

                if (!tab || excluded(tab)) continue;

                const folder = target.matches(FOLDER_SELECTOR)
                    ? target
                    : target.matches(HEADER_SELECTOR) &&
                    target.parentElement?.matches(FOLDER_SELECTOR)
                        ? target.parentElement
                        : null;

                if (folder) {
                    if (!isFolderCollapsed(folder)) restoreFolder(folder);
                    queueFolders();
                }

                continue;
            }

            if (tab) {
                if (excluded(tab)) continue;

                /*
                 * Чужое изменение структуры может заменить скроллер.
                 * Собственные attach/detach отфильтрованы выше.
                 */
                state.scrollers.delete(tab);

                if (active(tab)) queueFolders();
                else scheduleDetach(tab);

                continue;
            }

            for (const node of mutation.addedNodes) {
                if (!(node instanceof Element)) continue;

                const tabs = node.matches(TAB_SELECTOR)
                    ? [node]
                    : Array.from(node.querySelectorAll(TAB_SELECTOR));

                for (const added of tabs) {
                    if (excluded(added)) continue;

                    patchApp(added);

                    if (active(added)) activateTab(added);
                    else scheduleDetach(added);
                }
            }
        }
    }

    function observe() {
        state.observer ??= new MutationObserver(onMutations);

        state.observer.observe(state.container, {
            subtree: true,
            childList: true,
            attributes: true,
            attributeFilter: ["class", "aria-expanded"]
        });
    }

    function onRenderSidebar() {
        if (!state.enabled) return;

        const next = findContainer();

        if (next && next !== state.container) {
            state.observer?.disconnect();
            state.container = next;
            observe();
        }

        for (const tab of getTabs()) {
            if (excluded(tab)) continue;

            patchApp(tab);

            if (active(tab)) activateTab(tab);
            else scheduleDetach(tab);
        }
    }

    function onInterval() {
        if (!state.enabled || document.hidden) return;

        if (!state.container?.isConnected) {
            onRenderSidebar();
            return;
        }

        for (const tab of getTabs()) {
            if (excluded(tab)) continue;

            patchApp(tab);

            if (active(tab)) {
                queueFolders();

                // Намеренно без pruneSearch:
                // результаты обрабатываются после самого поиска.
            } else {
                scheduleDetach(tab);
            }
        }
    }

    // =========================================================
    // ВЫКЛЮЧЕНИЕ
    // =========================================================

    function destroy() {
        if (!state.enabled) return;

        for (const tab of getTabs()) {
            if (active(tab) && !excluded(tab)) saveScroll(tab);
        }

        state.enabled = false;

        state.observer?.disconnect();

        clearInterval(state.interval);
        clearTimeout(state.folderTimer);

        for (const id of state.rafs) cancelAnimationFrame(id);
        state.rafs.clear();

        for (const timer of state.anchorTimers.values()) {
            clearTimeout(timer);
        }

        state.anchorTimers.clear();
        state.scrollDirty.clear();
        state.scrollLocks.clear();

        const pendingSearches = Array.from(state.searchJobs.entries());

        for (const [, job] of pendingSearches) {
            clearTimeout(job.timer);
        }

        state.searchJobs.clear();

        for (const { type, handler } of state.listeners) {
            document.removeEventListener(type, handler, true);
        }

        for (const { name, id } of state.hooks) {
            Hooks.off(name, id);
        }

        state.listeners.length = 0;
        state.hooks.length = 0;

        restoreSearch();
        restoreFolders();

        const toRender = new Set();

        for (const [id, cached] of state.tabCache) {
            const tab = currentTab(id) ?? cached.owner;
            if (!tab) continue;

            const conflict = tab.hasChildNodes();

            tab.replaceChildren(cached.fragment);

            if (conflict) {
                const app = getApp(tab);
                if (app) toRender.add(app);
            }
        }

        state.tabCache.clear();

        unpatchAll();

        removeBadges();

        // Передаём незавершённый ввод штатному SearchFilter.
        for (const [controller, job] of pendingSearches) {
            if (!controller._input?.isConnected) continue;
            if (controller._input !== job.input) continue;

            try {
                controller.filter(null, job.input.value);
            } catch (error) {
                log.warn("Lazy Sidebar | search restore:", error);
            }
        }

        // Исключённую музыку не перерисовываем.
        if (musicEnabled() && ui.playlists) {
            toRender.add(ui.playlists);
        }

        for (const app of toRender) requestRender(app);

        state.renderDepth.clear();
        state.searchRunning.clear();
        state.scrollCache.clear();
        state.scrollers = new WeakMap();
    }

    // =========================================================
    // ЗАПУСК
    // =========================================================

    function init() {
        for (const tab of getTabs()) {
            if (excluded(tab)) continue;

            if (active(tab)) saveScroll(tab);
            patchApp(tab);
        }

        patchSidebar();
        patchPlaylists();
        patchSearchController();

        hook("renderSidebar", onRenderSidebar);

        if (musicEnabled()) {
            hook("renderPlaylistDirectory", onRenderPlaylists);
        }

        listen("pointerdown", onPointerDown);
        listen("wheel", onUserScrollIntent);
        listen("touchstart", onUserScrollIntent);
        listen("scroll", onScroll);
        listen("click", onClick);
        listen("keydown", onKeyDown);
        listen("input", onInput);

        observe();

        state.interval = setInterval(onInterval, options.interval);

        for (const tab of getTabs()) {
            if (excluded(tab)) continue;

            if (active(tab)) {
                activateTab(tab);

                /*
                 * Если включили с уже введённым запросом,
                 * render заново применит поиск.
                 *
                 * Активная музыка уже перерисовывается в activateTab.
                 */
                if (
                    getSearchApp(tab) &&
                    searchValue(tab) &&
                    getApp(tab) !== ui.playlists
                ) {
                    requestRender(getApp(tab));
                }
            } else {
                detachTab(tab);
            }
        }

        scanFolders();
    }

    try {
        init();
    } catch (error) {
        try {
            destroy();
        } catch (rollbackError) {
            log.error("Lazy Sidebar | rollback error:", rollbackError);
        }

        throw error;
    }

    return { destroy };
}
