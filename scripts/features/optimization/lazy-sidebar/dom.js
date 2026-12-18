/** DOM-селекторы и доступ к элементам сайдбара v14. */
export const TAB_SELECTOR = "section.sidebar-tab, .sidebar-tab";
export const FOLDER_SELECTOR = ".directory-item.folder, li.folder";
export const HEADER_SELECTOR = ".folder-header, header";
export const ROW_SELECTOR = ".directory-item";

const CONTENTS_SELECTOR = [
    "ol.subdirectory",
    ".subdirectory",
    "ol.directory-list",
    ".folder-contents"
].join(", ");

export const SEARCH_SELECTOR = [
    'input[type="search"]',
    'input[name="search"]',
    'input[data-action="filter"]',
    ".directory-search input"
].join(", ");

export const findContainer = () =>
    document.getElementById("sidebar-content") ??
    document.getElementById("sidebar");

export const domCount = element =>
    element?.getElementsByTagName?.("*")?.length ?? 0;

export const asElement = value =>
    value instanceof HTMLElement
        ? value
        : value?.[0] instanceof HTMLElement
            ? value[0]
            : null;

export const rendered = element =>
    element instanceof HTMLElement &&
    element.isConnected &&
    element.getClientRects().length > 0;

export const tabId = tab =>
    tab?.id ||
    tab?.dataset?.tab ||
    tab?.dataset?.applicationPart ||
    null;

export const active = tab => Boolean(tab?.classList.contains("active"));

export const parentTab = element =>
    element instanceof Element
        ? element.closest(TAB_SELECTOR)
        : null;

export function getFolderHeader(folder) {
    return Array.from(folder.children).find(
        child => child.matches?.(HEADER_SELECTOR)
    ) ?? null;
}

export function getFolderContents(folder) {
    return Array.from(folder.children).find(
        child => child.matches?.(CONTENTS_SELECTOR)
    ) ?? null;
}
