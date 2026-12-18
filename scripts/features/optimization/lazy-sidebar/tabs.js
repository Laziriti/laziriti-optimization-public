import { log } from "../../../core/logger.js";
import { FOLDER_SELECTOR, domCount, asElement, tabId, active } from "./dom.js";

/** Кэш DOM вкладок и обёртки рендера. Перед рендером восстанавливается полный DOM. */
export function createTabs(context, options, {
    saveScroll, restoreScroll, restoreFolder, restoreFolders, queueFolders, delayedFolders,
    restoreSearch, pruneSearch
}) {
    const {
        state, getTabs, currentTab, getApp, excluded, musicEnabled,
        frame, markOwn, patchMethod, hasPendingSearch
    } = context;
    const UNLOAD_TABS = options.unloadTabs;
    const MIN_TAB_ELEMENTS = options.minTabElements;

    /*
     * Конфликт: пока вкладка была выгружена, мимо нашей обёртки (например,
     * рендер, начатый до старта модуля) в неё записали свежий DOM.
     * Дописывать кэш к нему нельзя — части (header/directory/footer)
     * задвоятся, а render заменит только первый экземпляр каждой.
     * Поэтому содержимое вкладки заменяется кэшем, затем идёт полный render.
     */
    function mergeCache(tab, id) {
        const cached = state.tabCache.get(id);
        if (!cached) return { attached: false, conflict: false };

        state.tabCache.delete(id);

        const conflict = tab.hasChildNodes();

        if (state.container.contains(tab)) {
            markOwn([
                ...tab.childNodes,
                ...cached.fragment.childNodes
            ]);
        }

        tab.replaceChildren(cached.fragment);

        return { attached: true, conflict };
    }

    function requestRender(app, renderOptions = { force: true }) {
        if (typeof app?.render !== "function") return;

        try {
            const result = app.render(renderOptions);

            if (typeof result?.catch === "function") {
                result.catch(error =>
                    log.warn("Lazy Sidebar | render:", error)
                );
            }

            return result;
        } catch (error) {
            log.warn("Lazy Sidebar | render:", error);
        }
    }

    function attachTab(tab) {
        const id = tabId(tab);
        if (!id) return false;

        const { attached, conflict } = mergeCache(tab, id);

        if (conflict) {
            log.warn(
                `Lazy Sidebar | "${id}" re-rendered bypassing the patch; full render.`
            );

            requestRender(getApp(tab));
        }

        return attached;
    }

    function detachTab(tab) {
        if (!state.enabled || !UNLOAD_TABS || !tab?.isConnected) return 0;

        const id = tabId(tab);
        const app = getApp(tab);

        if (!id || excluded(tab) || active(tab)) return 0;
        if (!app || !state.patchedApps.has(app)) return 0;
        if (state.tabCache.has(id) || !tab.hasChildNodes()) return 0;
        if ((state.renderDepth.get(id) ?? 0) > 0) return 0;
        if (hasPendingSearch(tab) || state.searchRunning.has(tab)) return 0;

        restoreSearch(tab);
        restoreFolders(tab);

        const elements = domCount(tab);
        if (elements < MIN_TAB_ELEMENTS) return 0;

        const fragment = document.createDocumentFragment();

        markOwn(Array.from(tab.childNodes));

        while (tab.firstChild) {
            fragment.appendChild(tab.firstChild);
        }

        state.tabCache.set(id, {
            fragment,
            owner: tab,
            elements
        });

        return elements;
    }

    function scheduleDetach(tab) {
        if (!state.enabled || !tab || excluded(tab)) return;
        if (state.pendingTabs.has(tab)) return;

        state.pendingTabs.add(tab);

        frame(() => {
            state.pendingTabs.delete(tab);

            if (!tab.isConnected || active(tab)) return;

            const id = tabId(tab);

            if (state.tabCache.has(id) && tab.hasChildNodes()) {
                attachTab(tab);
                return;
            }

            detachTab(tab);
        });
    }

    function finishRender(id) {
        const depth = (state.renderDepth.get(id) ?? 1) - 1;

        if (depth > 0) {
            state.renderDepth.set(id, depth);
            return;
        }

        state.renderDepth.delete(id);
        if (!state.enabled) return;

        const tab = currentTab(id);
        if (!tab || excluded(tab)) return;

        state.scrollers.delete(tab);

        if (active(tab)) {
            queueFolders();

            if (!hasPendingSearch(tab)) {
                pruneSearch(tab);
                restoreScroll(tab);
            }
        } else {
            scheduleDetach(tab);
        }
    }

    function patchApp(tab) {
        if (!tab || excluded(tab)) return;

        const app = getApp(tab);
        if (!app || state.patchedApps.has(app)) return;

        const ok = patchMethod(app, "render", callOriginal =>
            function (...args) {
                const element = asElement(this.element);
                const id = tabId(element);

                if (!state.enabled || !id || excluded(element)) {
                    return callOriginal(this, args);
                }

                if (!(state.renderDepth.get(id) ?? 0)) {
                    saveScroll(element);
                }

                state.renderDepth.set(
                    id,
                    (state.renderDepth.get(id) ?? 0) + 1
                );

                const { conflict } = mergeCache(element, id);

                restoreSearch(element);
                restoreFolders(element);

                state.scrollers.delete(element);

                let result;

                try {
                    result = callOriginal(this, args);
                } catch (error) {
                    finishRender(id);
                    throw error;
                }

                const done = () => {
                    finishRender(id);

                    if (conflict && state.enabled) {
                        requestRender(this);
                    }
                };

                if (typeof result?.then === "function") {
                    result.then(done, done);
                } else {
                    done();
                }

                return result;
            }
        );

        if (!ok) return;

        for (const name of ["_toggleFolder", "_onToggleFolder"]) {
            patchMethod(app, name, callOriginal =>
                function (...args) {
                    if (state.enabled) {
                        const target =
                            args.find(arg => arg instanceof Element) ??
                            args[0]?.target;

                        const folder = target instanceof Element
                            ? target.closest(FOLDER_SELECTOR)
                            : null;

                        if (folder) restoreFolder(folder);
                        else restoreFolders(asElement(this.element));
                    }

                    const result = callOriginal(this, args);

                    if (state.enabled) delayedFolders();

                    return result;
                }
            );
        }

        state.patchedApps.add(app);
    }

    function activateTab(tab) {
        if (!state.enabled || !tab || excluded(tab)) return;

        patchApp(tab);
        attachTab(tab);

        if (
            musicEnabled() &&
            getApp(tab) === ui.playlists &&
            state.playlistNeedsRender
        ) {
            state.playlistNeedsRender = false;
            requestRender(ui.playlists);
        }

        queueFolders();
        delayedFolders();

        if (!hasPendingSearch(tab)) {
            pruneSearch(tab);
            restoreScroll(tab);
        }
    }

    function patchSidebar() {
        patchMethod(ui.sidebar, "changeTab", callOriginal =>
            function (...args) {
                if (!state.enabled) return callOriginal(this, args);

                for (const tab of getTabs()) {
                    if (active(tab) && !excluded(tab)) saveScroll(tab);
                }

                const target = typeof args[0] === "string"
                    ? currentTab(args[0])
                    : null;

                if (target && !excluded(target)) {
                    patchApp(target);
                    attachTab(target);
                }

                const result = callOriginal(this, args);

                const after = () => {
                    if (!state.enabled) return;

                    for (const tab of getTabs()) {
                        if (excluded(tab)) continue;

                        if (active(tab)) activateTab(tab);
                        else scheduleDetach(tab);
                    }
                };

                if (typeof result?.then === "function") {
                    result.then(after, after);
                } else {
                    after();
                }

                return result;
            }
        );
    }

    return { requestRender, attachTab, detachTab, scheduleDetach, patchApp, activateTab, patchSidebar };
}
