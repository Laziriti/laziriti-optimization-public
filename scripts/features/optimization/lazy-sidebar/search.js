import { log } from "../../../core/logger.js";
import { ROW_SELECTOR, asElement, rendered, tabId, active, parentTab } from "./dom.js";

/** Отложенная фильтрация и выгрузка скрытых результатов. Вкладка и папки возвращаются до поиска. */
export function createSearch(context, options, {
    scrollMode, restoreScroll, restoreFolders, queueFolders, attachTab, scheduleDetach
}) {
    const { getSearchApp, markOwn, patchMethod, hasPendingSearch, state, excluded } = context;
    const SEARCH_DELAY_MS = options.searchDelay;
    const SEARCH_ENABLED = options.optimizeSearch;

    function restoreSearch(tab = null) {
        for (const [element, record] of Array.from(state.searchRecords)) {
            if (tab && record.tab !== tab) continue;

            const { placeholder } = record;

            if (placeholder.parentNode) {
                if (state.container.contains(placeholder)) {
                    markOwn([element, placeholder]);
                }

                placeholder.replaceWith(element);
            }

            state.searchRecords.delete(element);
        }
    }

    function pruneSearch(tab) {
        if (!state.enabled || excluded(tab)) return;
        if (!rendered(tab) || !active(tab)) return;
        if (!getSearchApp(tab)) return;
        if (!state.appliedQueries.get(tab)) return;
        if (hasPendingSearch(tab)) return;
        if (state.searchRunning.has(tab)) return;
        if ((state.renderDepth.get(tabId(tab)) ?? 0) > 0) return;

        const candidates = [];

        for (const element of tab.querySelectorAll(ROW_SELECTOR)) {
            if (state.searchRecords.has(element)) continue;

            if (getComputedStyle(element).display === "none") {
                candidates.push(element);
            }
        }

        for (const element of candidates) {
            if (!element.isConnected || !tab.contains(element)) continue;

            const placeholder =
                document.createComment("lazopt-lazy-search");

            state.searchRecords.set(element, {
                placeholder,
                tab
            });

            markOwn([element, placeholder]);
            element.replaceWith(placeholder);
        }
    }

    function finishSearch(job, success) {
        const { tab, query } = job;

        state.searchRunning.delete(tab);

        if (!state.enabled) return;

        if (success) {
            state.appliedQueries.set(tab, query);

            if (!hasPendingSearch(tab)) {
                pruneSearch(tab);

                // Повторное применение того же запроса после render:
                // возвращаем прокрутку только после готовой фильтрации.
                if (job.restorePosition && active(tab)) {
                    restoreScroll(tab);
                }
            }
        }

        queueFolders();

        if (!active(tab)) scheduleDetach(tab);
    }

    function runSearch(controller, job) {
        if (!state.enabled) return;
        if (state.searchJobs.get(controller) !== job) return;

        if (
            (state.renderDepth.get(tabId(job.tab)) ?? 0) > 0 ||
            state.searchRunning.has(job.tab)
        ) {
            job.timer = setTimeout(
                () => runSearch(controller, job),
                30
            );
            return;
        }

        state.searchJobs.delete(controller);

        const { tab, app, input, event, query, rgx } = job;

        if (
            !tab.isConnected ||
            asElement(app.element) !== tab ||
            controller._input !== input ||
            excluded(tab)
        ) {
            if (tab.isConnected && !active(tab)) scheduleDetach(tab);
            return;
        }

        job.restorePosition = scrollMode(tab) === query;

        attachTab(tab);
        restoreSearch(tab);
        restoreFolders(tab);

        state.scrollLocks.delete(tabId(tab));
        state.searchRunning.add(tab);

        try {
            /*
             * Поддерживаемые DocumentDirectory используют html
             * как корень поиска .directory-item.
             */
            const result = app._onSearchFilter(event, query, rgx, tab);

            if (typeof result?.then === "function") {
                result.then(
                    () => finishSearch(job, true),
                    error => {
                        log.error("Lazy Sidebar | search:", error);
                        finishSearch(job, false);
                    }
                );
            } else {
                finishSearch(job, true);
            }
        } catch (error) {
            log.error("Lazy Sidebar | search:", error);
            finishSearch(job, false);
        }
    }

    function patchSearchController() {
        if (!SEARCH_ENABLED) return;

        const SearchFilter = foundry.applications?.ux?.SearchFilter;
        if (!SearchFilter?.prototype) return;

        patchMethod(SearchFilter.prototype, "filter", callOriginal =>
            function (event, query) {
                if (!state.enabled) {
                    return callOriginal(this, [event, query]);
                }

                const input = this._input;
                const tab = parentTab(input);

                const app =
                    tab &&
                    state.container.contains(tab) &&
                    !excluded(tab)
                        ? getSearchApp(tab)
                        : null;

                if (!app) {
                    return callOriginal(this, [event, query]);
                }

                const previous = state.searchJobs.get(this);
                if (previous) clearTimeout(previous.timer);

                input.value = query;
                this.query = SearchFilter.cleanQuery(query);
                this.rgx = new RegExp(RegExp.escape(this.query), "i");

                const job = {
                    app,
                    tab,
                    input,
                    event,
                    query: this.query,
                    rgx: this.rgx,
                    restorePosition: false,
                    timer: null
                };

                state.searchJobs.set(this, job);

                job.timer = setTimeout(
                    () => runSearch(this, job),
                    SEARCH_DELAY_MS
                );
            }
        );
    }

    return { restoreSearch, pruneSearch, patchSearchController };
}
