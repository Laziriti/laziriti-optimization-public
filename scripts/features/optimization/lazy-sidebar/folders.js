import { FOLDER_SELECTOR, rendered, tabId, active, getFolderHeader, getFolderContents } from "./dom.js";

/** Выгрузка свёрнутых папок. Поиск и рендер блокируют выгрузку через состояние контекста. */
export function createFolders(context, options) {
    const { getTabs, searchValue, frame, markOwn, hasPendingSearch, state, excluded } = context;
    const UNLOAD_FOLDERS = options.unloadFolders;
    const GENERATION = Number(game.release?.generation ?? 0);

    function isFolderCollapsed(folder) {
        if (folder.classList.contains("expanded")) return false;
        if (folder.classList.contains("collapsed")) return true;

        const aria =
            folder.getAttribute("aria-expanded") ??
            getFolderHeader(folder)?.getAttribute("aria-expanded");

        if (aria === "true") return false;
        if (aria === "false") return true;

        return GENERATION >= 13;
    }

    function restoreFolder(folder) {
        const record = state.folderRecords.get(folder);
        if (!record) return;

        const { contents, placeholder } = record;

        if (placeholder.parentNode) {
            if (state.container.contains(placeholder)) {
                markOwn([contents, placeholder]);
            }

            placeholder.replaceWith(contents);
        }

        state.folderRecords.delete(folder);
    }

    function restoreFolders(tab = null) {
        for (const [folder, record] of Array.from(state.folderRecords)) {
            if (!tab || record.tab === tab) restoreFolder(folder);
        }
    }

    function detachFolder(folder, contents, tab) {
        const placeholder =
            document.createComment("lazopt-lazy-folder");

        state.folderRecords.set(folder, {
            contents,
            placeholder,
            tab
        });

        markOwn([contents, placeholder]);
        contents.replaceWith(placeholder);
    }

    function scanFolders() {
        state.folderFrame = null;
        if (!state.enabled || !UNLOAD_FOLDERS) return;

        for (const [folder, record] of Array.from(state.folderRecords)) {
            const tab = record.tab;

            if (
                !folder.isConnected ||
                excluded(tab) ||
                !active(tab) ||
                searchValue(tab) ||
                hasPendingSearch(tab) ||
                !isFolderCollapsed(folder)
            ) {
                restoreFolder(folder);
            }
        }

        const candidates = [];

        for (const tab of getTabs()) {
            if (!active(tab) || excluded(tab) || !rendered(tab)) continue;
            if (searchValue(tab) || hasPendingSearch(tab)) continue;
            if (state.searchRunning.has(tab)) continue;
            if ((state.renderDepth.get(tabId(tab)) ?? 0) > 0) continue;

            for (const folder of tab.querySelectorAll(FOLDER_SELECTOR)) {
                if (state.folderRecords.has(folder)) continue;
                if (!isFolderCollapsed(folder)) continue;

                const contents = getFolderContents(folder);

                if (!contents || rendered(contents)) continue;

                candidates.push({ folder, contents, tab });
            }
        }

        for (const { folder, contents, tab } of candidates) {
            if (!folder.isConnected || !tab.contains(folder)) continue;
            if (contents.parentElement !== folder) continue;

            detachFolder(folder, contents, tab);
        }
    }

    function queueFolders() {
        if (!state.enabled || !UNLOAD_FOLDERS) return;
        if (state.folderFrame !== null) return;
        state.folderFrame = frame(scanFolders);
    }

    function delayedFolders() {
        if (!UNLOAD_FOLDERS) return;

        clearTimeout(state.folderTimer);

        state.folderTimer = setTimeout(() => {
            state.folderTimer = null;
            queueFolders();
        }, 120);
    }

    return { isFolderCollapsed, restoreFolder, restoreFolders, scanFolders, queueFolders, delayedFolders };
}
