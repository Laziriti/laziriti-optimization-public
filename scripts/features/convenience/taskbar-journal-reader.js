import { log } from "../../core/logger.js";
import { MODULE_ID } from "../../constants.js";
import { DEFAULT_JOURNAL_SET } from "./taskbar-journal-sets.js";

function create(tag, className) {
    const element = document.createElement(tag);
    element.className = className;
    return element;
}

const IMAGE_CLASS = "lazopt-tb-reader-image";
const SAVE_DELAY = 150;

export function createJournalReader(feature, panel, grid, cells, t) {
    const storagePrefix = `${MODULE_ID}.journalReading.${game.world.id}.${game.user.id}.`;
    let setId = DEFAULT_JOURNAL_SET;
    const dirty = new Set();
    let saveTimer;
    const observer = typeof IntersectionObserver === "function" ? new IntersectionObserver(entries => {
        if (panel.hidden) return;
        for (const entry of entries) {
            const record = cells.get(entry.target.dataset.slot);
            if (record?.cell !== entry.target) continue;
            record.inView = entry.isIntersecting;
            if (record.inView) renderPage(record);
        }
    }, { root: grid }) : null;

    function observeCell(record) {
        observer?.observe(record.cell);
    }

    function positionKey(record) {
        const prefix = setId === DEFAULT_JOURNAL_SET ? storagePrefix : `${storagePrefix}${setId}.`;
        return prefix + record.cell.dataset.slot;
    }

    function readPosition(record) {
        try {
            const position = JSON.parse(localStorage.getItem(positionKey(record)));
            if (position?.uuid === record.uuid && typeof position.pageId === "string") return position;
        } catch (error) {
            log.debug("taskbar: failed to read journal position", error);
        }
        return null;
    }

    function savePosition(record) {
        if (!dirty.delete(record) || !record.uuid || !record.page) return;
        try {
            const position = { uuid: record.uuid, pageId: record.page.id, scrollTop: record.scrollTop };
            localStorage.setItem(positionKey(record), JSON.stringify(position));
        } catch (error) {
            log.debug("taskbar: failed to save journal position", error);
        }
    }

    function flushPositions() {
        clearTimeout(saveTimer);
        saveTimer = undefined;
        for (const record of dirty) savePosition(record);
    }

    function captureScroll(record) {
        if (record.rendered !== "ready") return;
        const top = record.body.scrollTop;
        if (record.restoreTop === top || record.scrollTop === top) return;
        record.restoreTop = null;
        record.scrollTop = top;
        dirty.add(record);
    }

    function restoreScroll(record) {
        record.body.scrollTop = record.scrollTop;
        const top = record.body.scrollTop;
        // Поздняя загрузка изображения или видео может увеличить доступную высоту.
        record.restoreTop = top + 1 < record.scrollTop ? top : null;
    }

    feature.listen(panel, "scroll", event => {
        const record = cells.get(event.target.closest?.("[data-slot]")?.dataset.slot);
        if (!record || record.body !== event.target) return;
        captureScroll(record);
        if (dirty.size && saveTimer === undefined) saveTimer = setTimeout(flushPositions, SAVE_DELAY);
    }, true);

    function onMediaReady(event) {
        const record = cells.get(event.target.closest("[data-slot]")?.dataset.slot);
        if (record?.restoreTop != null && record.body.contains(event.target) &&
            record.body.scrollTop === record.restoreTop) restoreScroll(record);
    }

    feature.listen(panel, "load", onMediaReady, true);
    feature.listen(panel, "loadedmetadata", onMediaReady, true);
    feature.listen(window, "pagehide", () => {
        if (!panel.hidden) for (const record of cells.values()) captureScroll(record);
        flushPositions();
    });

    function createCell() {
        const cell = create("article", "lazopt-tb-reader-slot");
        const header = create("header", "lazopt-tb-reader-header");
        const title = create("strong", "lazopt-tb-reader-title");
        const select = create("select", "lazopt-tb-reader-pages");
        select.setAttribute("aria-label", t("Page"));
        const open = create("button", "lazopt-tb-reader-open");
        open.type = "button";
        open.dataset.journalOpen = "";
        open.title = t("OpenWindow");
        open.setAttribute("aria-label", open.title);
        const icon = create("i", "fa-solid fa-arrow-up-right-from-square");
        icon.setAttribute("aria-hidden", "true");
        open.append(icon);
        header.append(title, select, open);
        const body = create("div", "lazopt-tb-reader-body");
        body.tabIndex = 0;
        cell.append(header, body);
        return {
            cell, header, title, select, open, body,
            uuid: null, page: null, scrollTop: 0, restoreTop: null, request: 0, rendered: false, inView: !observer
        };
    }

    function resetPage(record, keepScroll = false) {
        if (keepScroll) captureScroll(record);
        savePosition(record);
        record.restoreTop = null;
        record.rendered = false;
        record.request++;
        record.body.replaceChildren();
    }

    function showMessage(record, key) {
        const message = create("p", "lazopt-tb-reader-message");
        message.textContent = t(key);
        record.body.replaceChildren(message);
    }

    function canRead(page) {
        return page.testUserPermission(game.user, "OBSERVER");
    }

    function renderPage(record) {
        if (record.rendered || !record.inView || !record.page || panel.hidden) return;
        record.rendered = "pending";
        const { page } = record;
        if (page.type !== "text" && page.type !== "image") {
            showMessage(record, "OpenUnsupported");
            return;
        }
        const request = ++record.request;
        showMessage(record, "Loading");
        void (async () => {
            try {
                const embed = await page.toEmbed({ inline: true, secrets: page.isOwner });
                if (record.request !== request || panel.hidden || !page.parent.visible || !canRead(page)) return;
                if (!embed) {
                    showMessage(record, "OpenUnsupported");
                    return;
                }
                for (const image of embed.querySelectorAll("img[src]:not(.nopopout)")) {
                    if (image.closest("a, button")) continue;
                    image.classList.add(IMAGE_CLASS);
                    image.tabIndex = 0;
                    image.setAttribute("role", "button");
                    image.setAttribute("aria-label", image.alt || image.title || t("OpenImage"));
                }
                record.body.replaceChildren(embed);
                restoreScroll(record);
                record.rendered = "ready";
            } catch (error) {
                if (record.request !== request) return;
                log.error("taskbar: failed to render journal page", error);
                showMessage(record, "ReadFailed");
            }
        })();
    }

    function setPage(record, page, { force = false, scrollTop = 0 } = {}) {
        if (page !== record.page || force) {
            const samePage = page?.id === record.page?.id;
            resetPage(record, samePage);
            if (!samePage) record.scrollTop = scrollTop;
            record.page = page;
        }
        if (page) record.select.value = page.id;
        renderPage(record);
    }

    function update(record, journal, uuid, changedPage) {
        if (record.uuid !== uuid) {
            resetPage(record);
            record.uuid = uuid;
            record.page = null;
            record.scrollTop = 0;
        }
        record.header.hidden = !uuid;
        record.select.hidden = record.open.hidden = !journal;
        if (!journal) {
            if (record.page) {
                resetPage(record);
                record.page = null;
                record.scrollTop = 0;
            }
            record.pages = [];
            record.title.textContent = uuid ? t("Unavailable") : "";
            record.title.title = record.title.textContent;
            record.body.removeAttribute("aria-label");
            showMessage(record, uuid ? "Unavailable" : "EmptyHint");
            return;
        }

        record.title.textContent = journal.name;
        record.title.title = journal.name;
        record.body.setAttribute("aria-label", journal.name);
        const categories = new Map((journal.categories?.contents ?? [])
            .slice().sort((a, b) => a.sort - b.sort).map((category, index) => [category.id, index]));
        const pages = journal.pages.contents.filter(canRead).sort((a, b) =>
            (categories.get(a.category) ?? categories.size) - (categories.get(b.category) ?? categories.size)
            || a.sort - b.sort);
        record.pages = pages;
        const options = pages.map(page => {
            const option = document.createElement("option");
            option.value = page.id;
            option.textContent = page.name;
            return option;
        });
        record.select.replaceChildren(...options);
        record.select.disabled = pages.length < 2;
        const saved = record.page ? null : readPosition(record);
        const pageId = record.page?.id ?? saved?.pageId;
        const page = pages.find(page => page.id === pageId) ?? pages[0] ?? null;
        const scrollTop = saved && saved.pageId === page?.id && Number.isFinite(saved.scrollTop)
            ? Math.max(0, saved.scrollTop)
            : 0;
        setPage(record, page, { force: Boolean(page && (changedPage === page || changedPage === journal)), scrollTop });
        if (!page) showMessage(record, "NoPages");
    }

    async function openImage(record, image, onOpen) {
        const page = record?.page;
        if (!page?.parent.visible || !canRead(page) || !record.body.contains(image)) return;
        const src = image.getAttribute("src");
        if (!src) return;

        const imagePage = page.type === "image" ? page : null;
        const title = imagePage?.name ?? (image.title || image.alt || t("OpenImage"));
        try {
            const popout = new foundry.applications.apps.ImagePopout({
                src, caption: imagePage?.image?.caption, window: { title }
            });
            if (imagePage) popout.shareImage = () => foundry.documents.collections.Journal.showDialog(imagePage);
            onOpen();
            await popout.render({ force: true });
        } catch (error) {
            log.error("taskbar: failed to open journal image", error);
            ui.notifications.error(t("OpenImageFailed"));
        }
    }

    return {
        createCell,
        update,
        observeCell,
        removeCell(record) {
            observer?.unobserve(record.cell);
            resetPage(record, true);
        },
        setSet(id) {
            if (id === setId) return;
            for (const record of cells.values()) {
                resetPage(record, true);
                record.page = null;
                record.scrollTop = 0;
            }
            flushPositions();
            setId = id;
        },
        openImage(target, onOpen) {
            const image = target.closest(`.${IMAGE_CLASS}`);
            if (!image) return false;
            const record = cells.get(image.closest("[data-slot]")?.dataset.slot);
            void openImage(record, image, onOpen);
            return true;
        },
        select(record, id) {
            const page = record?.pages?.find(page => page.id === id);
            if (!page || !canRead(page) || page === record.page) return;
            setPage(record, page);
            dirty.add(record);
            savePosition(record);
        },
        start() {
            for (const record of cells.values()) observeCell(record);
        },
        stop() {
            observer?.disconnect();
            for (const record of cells.values()) {
                record.inView = !observer;
                resetPage(record, true);
            }
            flushPositions();
        }
    };
}
