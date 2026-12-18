import { ROW_SELECTOR, rendered, tabId, active, parentTab, getFolderHeader } from "./dom.js";

/** Позиции прокрутки по вкладке и запросу; якоря уточняются после остановки прокрутки. */
export function createScroll(context) {
    const { searchValue, frame, hasPendingSearch, state, excluded } = context;
    const SCROLL_ANCHOR_DELAY_MS = 140;
    const MAX_SCROLL_MODES = 12;

    function scrollMode(tab) {
        return state.appliedQueries.has(tab)
            ? state.appliedQueries.get(tab)
            : searchValue(tab).trim();
    }

    function getScrollPositions(tab, create = false) {
        const id = tabId(tab);
        if (!id) return null;

        let modes = state.scrollCache.get(id);

        if (!modes && create) {
            modes = new Map();
            state.scrollCache.set(id, modes);
        }

        if (!modes) return null;

        const mode = scrollMode(tab);
        let positions = modes.get(mode);

        if (!positions && create) {
            positions = new Map();
            modes.set(mode, positions);
        }

        if (create && positions) {
            // Простой LRU по режимам поиска.
            modes.delete(mode);
            modes.set(mode, positions);

            while (modes.size > MAX_SCROLL_MODES) {
                modes.delete(modes.keys().next().value);
            }
        }

        return positions ?? null;
    }

    function elementPath(tab, element) {
        if (element === tab) return "$tab";

        const parts = [];
        let current = element;

        while (current && current !== tab) {
            const parent = current.parentElement;
            if (!parent) return null;

            let index = 1;

            for (
                let sibling = current.previousElementSibling;
                sibling;
                sibling = sibling.previousElementSibling
            ) {
                if (sibling.localName === current.localName) index++;
            }

            parts.unshift(
                `${current.localName}:nth-of-type(${index})`
            );

            current = parent;
        }

        return current === tab ? parts.join(" > ") : null;
    }

    function scrollerRecord(tab) {
        let record = state.scrollers.get(tab);

        if (!record) {
            record = {
                discovered: false,
                entries: new Map()
            };

            state.scrollers.set(tab, record);
        }

        return record;
    }

    function registerScroller(tab, element) {
        const record = scrollerRecord(tab);

        if (record.entries.has(element)) {
            return record.entries.get(element);
        }

        const path = elementPath(tab, element);
        if (!path) return null;

        record.entries.set(element, path);
        return path;
    }

    /*
     * Полный поиск областей прокрутки — только при первом обращении
     * и после перерисовки/чужого изменения структуры DOM.
     *
     * На каждом scroll этот проход НЕ выполняется.
     */
    function getScrollers(tab) {
        const record = scrollerRecord(tab);

        for (const element of record.entries.keys()) {
            if (element !== tab && !tab.contains(element)) {
                record.entries.delete(element);
            }
        }

        if (!record.discovered && rendered(tab)) {
            record.discovered = true;

            for (const element of [tab, ...tab.querySelectorAll("*")]) {
                if (!(element instanceof HTMLElement)) continue;
                if (!element.clientHeight) continue;

                if (/^(auto|scroll|overlay)$/.test(
                    getComputedStyle(element).overflowY
                )) {
                    registerScroller(tab, element);
                }
            }
        }

        return record.entries;
    }

    function rowIdentity(row) {
        for (const attr of [
            "data-uuid",
            "data-entry-id",
            "data-document-id",
            "data-folder-id"
        ]) {
            const value = row.getAttribute(attr);

            if (value) {
                return {
                    attr,
                    value,
                    folder: row.classList.contains("folder")
                };
            }
        }

        return null;
    }

    /*
     * Якорь ищется по нескольким точкам ВИДИМОЙ области.
     * Перебора всех строк с getBoundingClientRect() здесь нет.
     *
     * Если подходящую строку определить нельзя, достаточно scrollTop.
     */
    function measureAnchor(scroller) {
        const rect = scroller.getBoundingClientRect();

        const left = Math.max(rect.left, 0);
        const right = Math.min(rect.right, window.innerWidth);
        const top = Math.max(rect.top, 0);
        const bottom = Math.min(rect.bottom, window.innerHeight);

        if (right - left < 8 || bottom - top < 8) return null;

        const width = right - left;
        const height = bottom - top;

        const xs = [
            left + width * 0.45,
            left + width * 0.7
        ];

        const ys = [
            top + Math.min(8, height / 2),
            top + Math.min(28, height / 2),
            top + Math.min(56, height * 0.75)
        ];

        const seen = new Set();

        for (const y of ys) {
            for (const x of xs) {
                const hit = document.elementFromPoint(x, y);

                if (!(hit instanceof Element)) continue;
                if (!scroller.contains(hit)) continue;

                const row = hit.closest(ROW_SELECTOR);

                if (!row || !scroller.contains(row) || seen.has(row)) continue;
                seen.add(row);

                const identity = rowIdentity(row);
                if (!identity) continue;

                const target = identity.folder
                    ? getFolderHeader(row) ?? row
                    : row;

                const box = target.getBoundingClientRect();

                if (box.bottom <= top || box.top >= bottom) continue;

                return {
                    ...identity,
                    offset: box.top - rect.top
                };
            }
        }

        return null;
    }

    function canSaveScroll(tab) {
        if (!state.enabled || !tab || excluded(tab)) return false;
        if (!active(tab) || !rendered(tab)) return false;

        const id = tabId(tab);

        return Boolean(
            id &&
            !state.scrollLocks.has(id) &&
            !(state.renderDepth.get(id) ?? 0) &&
            !state.searchRunning.has(tab) &&
            !hasPendingSearch(tab)
        );
    }

    function saveScroller(tab, element, withAnchor = false) {
        if (!(element instanceof HTMLElement)) return;
        if (element !== tab && !tab.contains(element)) return;
        if (!element.clientHeight) return;

        const path = registerScroller(tab, element);
        if (!path) return;

        const positions = getScrollPositions(tab, true);
        if (!positions) return;

        positions.set(path, {
            top: element.scrollTop,
            left: element.scrollLeft,
            // При движении старый якорь больше не соответствует позиции.
            anchor: withAnchor ? measureAnchor(element) : null
        });
    }

    function saveScroll(tab, withAnchor = true) {
        if (!canSaveScroll(tab)) return;

        for (const element of getScrollers(tab).keys()) {
            saveScroller(tab, element, withAnchor);
        }
    }

    function queueAnchorSave(tab) {
        clearTimeout(state.anchorTimers.get(tab));

        const timer = setTimeout(() => {
            state.anchorTimers.delete(tab);

            if (state.enabled) saveScroll(tab, true);
        }, SCROLL_ANCHOR_DELAY_MS);

        state.anchorTimers.set(tab, timer);
    }

    function onScroll(event) {
        const element = event.target;
        if (!(element instanceof HTMLElement)) return;

        const tab = parentTab(element);

        if (!tab || !state.container.contains(tab)) return;
        if (!canSaveScroll(tab)) return;

        registerScroller(tab, element);
        state.scrollDirty.add(element);
        queueAnchorSave(tab);

        if (state.scrollFrame !== null) return;

        state.scrollFrame = frame(() => {
            state.scrollFrame = null;

            const dirty = Array.from(state.scrollDirty);
            state.scrollDirty.clear();

            for (const scroller of dirty) {
                const current = parentTab(scroller);

                if (!current || !canSaveScroll(current)) continue;

                // Только scrollTop/scrollLeft, без обхода DOM и якоря.
                saveScroller(current, scroller, false);
            }
        });
    }

    function restoreScroll(tab) {
        if (!state.enabled || !tab || excluded(tab)) return;
        if (hasPendingSearch(tab) || state.searchRunning.has(tab)) return;

        const positions = getScrollPositions(tab);
        if (!positions?.size) return;

        const id = tabId(tab);
        const mode = scrollMode(tab);

        // Снимок, не изменяемый scroll-событиями.
        const saved = Array.from(positions, ([path, position]) => ({
            path,
            ...position
        }));

        const token = {};
        state.scrollLocks.set(id, token);

        const release = () => {
            if (state.scrollLocks.get(id) === token) {
                state.scrollLocks.delete(id);
            }
        };

        let pass = 0;
        let targets = null;

        const apply = () => {
            if (state.scrollLocks.get(id) !== token) return;

            if (
                !rendered(tab) ||
                !active(tab) ||
                scrollMode(tab) !== mode ||
                hasPendingSearch(tab) ||
                state.searchRunning.has(tab) ||
                (state.renderDepth.get(id) ?? 0) > 0
            ) {
                release();
                return;
            }

            // DOM-узлы и строки якорей ищем один раз на восстановление.
            if (!targets) {
                targets = saved.map(position => {
                    const element = position.path === "$tab"
                        ? tab
                        : tab.querySelector(position.path);

                    let row = null;
                    const anchor = position.anchor;

                    if (element && anchor) {
                        const selector =
                            `${ROW_SELECTOR}[${anchor.attr}="${CSS.escape(anchor.value)}"]`;

                        row = Array.from(element.querySelectorAll(selector))
                            .find(candidate =>
                                candidate.classList.contains("folder") ===
                                anchor.folder
                            ) ?? null;
                    }

                    return { position, element, row };
                });
            }

            for (const { position, element, row } of targets) {
                if (!(element instanceof HTMLElement)) continue;
                if (!element.isConnected) continue;

                element.scrollTop = position.top;
                element.scrollLeft = position.left;

                if (!position.anchor || !row || !rendered(row)) continue;

                const target = position.anchor.folder
                    ? getFolderHeader(row) ?? row
                    : row;

                const delta =
                    target.getBoundingClientRect().top -
                    element.getBoundingClientRect().top -
                    position.anchor.offset;

                element.scrollTop += delta;
            }

            if (++pass < 3) frame(apply);
            else frame(release);
        };

        frame(apply);
    }

    function onUserScrollIntent(event) {
        const tab = parentTab(event.target);
        if (!tab || excluded(tab)) return;

        // Пользователь важнее отложенного восстановления.
        state.scrollLocks.delete(tabId(tab));
    }

    return { scrollMode, saveScroll, restoreScroll, onScroll, onUserScrollIntent };
}
