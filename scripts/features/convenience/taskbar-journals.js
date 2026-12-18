import { log } from "../../core/logger.js";
import { createJournalReader } from "./taskbar-journal-reader.js";
import {
    createJournalSetToolbar, journalSetLayout, JOURNAL_SETS_CHANGED, readJournalSets, writeJournalSets
} from "./taskbar-journal-sets.js";

const PANEL_ID = "lazopt-tb-journals";
const FRONT = "lazopt-tb-journals-front";
const t = key => game.i18n.localize(`LAZOPT.Features.taskbar.Journals.${key}`);

function getJournal(uuid) {
    const match = /^JournalEntry\.([^.]+)$/.exec(uuid ?? "");
    const journal = match && game.journal.get(match[1]);
    return journal?.visible ? journal : null;
}

function saveSlot(id, slot, uuid, previous) {
    void writeJournalSets(state => {
        const set = state.sets.find(set => set.id === id);
        if (!set) return null;
        const slots = { ...set.slots };
        if (uuid) {
            if (!getJournal(uuid) || slots[slot] === uuid) return null;
            slots[slot] = uuid;
        } else {
            if (slots[slot] !== previous) return null;
            delete slots[slot];
        }
        return { ...state, sets: state.sets.map(item => item === set ? { ...set, slots } : item) };
    }, t("SaveFailed"));
}

export function mountJournalSlots(feature, bar, before, onOpen) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "lazopt-tb-btn lazopt-tb-journal-toggle";
    button.setAttribute("aria-controls", PANEL_ID);
    button.setAttribute("aria-expanded", "false");
    button.setAttribute("aria-label", t("Name"));
    button.title = t("Name");
    const icon = document.createElement("i");
    icon.className = "fa-solid fa-book-bookmark";
    icon.setAttribute("aria-hidden", "true");
    button.append(icon);

    const panel = document.createElement("div");
    panel.id = PANEL_ID;
    panel.className = "lazopt-tb-journals";
    panel.hidden = true;
    panel.setAttribute("role", "group");
    panel.setAttribute("aria-label", t("Name"));
    const grid = document.createElement("div");
    grid.className = "lazopt-tb-journal-grid";
    const toolbar = createJournalSetToolbar(feature, t);
    panel.append(grid, toolbar.element);
    let activeSetId;

    const cells = new Map();
    const reader = feature.config.journalMode === "reader" ? createJournalReader(feature, panel, grid, cells, t) : null;
    let rows, columns, fitSidebar;
    let sidebar = null;
    const sidebarObserver = typeof ResizeObserver === "function" ? new ResizeObserver(syncSidebar) : null;
    if (reader) panel.classList.add("lazopt-tb-journals-reader");
    bar.insertBefore(button, before);
    bar.insertBefore(panel, before);

    function resizeGrid(layout) {
        if (layout.rows === rows && layout.columns === columns) return;
        ({ rows, columns } = layout);
        panel.style.setProperty("--lazopt-tb-journal-columns", columns);
        if (ui.context === menu) void menu.close({ animate: false });
        const slots = [];
        for (let row = 0; row < rows; row++) {
            for (let column = 0; column < columns; column++) slots.push(`${row}-${column}`);
        }
        for (const [slot, record] of cells) {
            if (slots.includes(slot)) continue;
            reader?.removeCell(record);
            record.cell.remove();
            cells.delete(slot);
        }
        // Сохраняем DOM оставшихся страниц, в том числе прокрутку и активные медиа.
        let next = null;
        for (let index = slots.length - 1; index >= 0; index--) {
            const slot = slots[index];
            let record = cells.get(slot);
            if (!record) {
                record = reader ? reader.createCell() : createBookmark();
                record.cell.dataset.slot = slot;
                grid.insertBefore(record.cell, next);
                cells.set(slot, record);
                reader?.observeCell(record);
            }
            next = record.cell;
        }
    }

    function stopSidebarObserver() {
        sidebarObserver?.disconnect();
        sidebar = null;
    }

    function syncSidebar() {
        if (panel.hidden || !fitSidebar) return;
        const current = document.getElementById("sidebar");
        if (current !== sidebar) {
            stopSidebarObserver();
            sidebar = current;
            if (sidebar) sidebarObserver?.observe(sidebar);
        }
        // Ширина оболочки меняется вслед за отступами при раскрытии и учитывает масштаб UI.
        const rect = sidebar?.getBoundingClientRect();
        const inset = rect?.width ? Math.max(0, bar.getBoundingClientRect().right - rect.left) : 0;
        panel.style.setProperty("--lazopt-tb-journal-sidebar-inset", `${inset}px`);
    }

    function refresh(changedDocument) {
        if (panel.hidden) return;
        const { active, sets } = readJournalSets();
        const selected = sets.find(set => set.id === active) ?? sets[0];
        const layout = journalSetLayout(selected, feature.config);
        toolbar.update(sets, selected, layout);
        if (selected.id !== activeSetId) {
            if (ui.context === menu) void menu.close({ animate: false });
            activeSetId = selected.id;
            reader?.setSet(activeSetId);
            grid.scrollLeft = grid.scrollTop = 0;
        }
        fitSidebar = layout.width === "sidebar";
        if (fitSidebar) syncSidebar();
        else {
            stopSidebarObserver();
            panel.style.setProperty("--lazopt-tb-journal-sidebar-inset", "0px");
        }
        resizeGrid(layout);
        for (const [slot, record] of cells) {
            const { cell, label } = record;
            const uuid = selected.slots[slot];
            const journal = getJournal(uuid);
            cell.dataset.uuid = uuid ?? "";
            if (reader) {
                reader.update(record, journal, uuid, changedDocument);
                continue;
            }
            const title = journal?.name ?? t(uuid ? "Unavailable" : "EmptyHint");
            cell.title = title;
            cell.setAttribute("aria-label", title);
            cell.setAttribute("aria-disabled", String(!journal));
            label.textContent = journal?.name ?? (uuid ? t("Unavailable") : "+");
        }
    }

    const { ContextMenu, TextEditor } = foundry.applications.ux;
    const occupied = '[data-slot][data-uuid]:not([data-uuid=""])';
    const menu = new ContextMenu.implementation(panel, reader ? `${occupied} > header` : occupied, [{
        label: "LAZOPT.Features.taskbar.Journals.Remove",
        icon: "fa-solid fa-xmark",
        onClick: (_event, target) => {
            const cell = reader ? target.parentElement : target;
            saveSlot(activeSetId, cell.dataset.slot, null, cell.dataset.uuid);
        }
    }], { jQuery: false, fixed: true, relative: "target" });

    let gridScroll = { left: 0, top: 0 };

    function dismiss({ focus = false } = {}) {
        if (panel.hidden) return false;
        toolbar.close();
        if (ui.context === menu) void menu.close({ animate: false });
        if (reader) {
            gridScroll = { id: activeSetId, left: grid.scrollLeft, top: grid.scrollTop };
            reader.stop();
        }
        stopSidebarObserver();
        panel.hidden = true;
        bar.classList.remove(FRONT);
        button.setAttribute("aria-expanded", "false");
        if (focus) button.focus();
        return true;
    }

    feature.onCleanup(() => dismiss());
    feature.hook(JOURNAL_SETS_CHANGED, refresh);
    feature.hook("updateJournalEntry", refresh);
    feature.hook("deleteJournalEntry", refresh);
    feature.hook("createJournalEntry", refresh);
    feature.hook("renderSidebar", syncSidebar);
    feature.listen(window, "resize", syncSidebar);
    if (reader) {
        for (const action of ["create", "update", "delete"]) {
            feature.hook(`${action}JournalEntryPage`, refresh);
            feature.hook(`${action}JournalEntryCategory`, refresh);
        }
        feature.listen(panel, "change", event => {
            const record = cells.get(event.target.closest("[data-slot]")?.dataset.slot);
            if (record?.select === event.target) reader.select(record, event.target.value);
        });
        feature.listen(panel, "pointerdown", () => bar.classList.add(FRONT));
    }
    function toggle({ focus = false } = {}) {
        if (dismiss({ focus })) return;
        onOpen();
        panel.hidden = false;
        bar.classList.add(FRONT);
        button.setAttribute("aria-expanded", "true");
        refresh();
        if (reader) {
            if (gridScroll.id === activeSetId) {
                grid.scrollLeft = gridScroll.left;
                grid.scrollTop = gridScroll.top;
            }
            reader.start();
        }
        if (focus) button.focus();
    }

    feature.listen(button, "click", () => toggle());

    // Клик снаружи закрывает сетку. Нажатие в каталоге может начать перетаскивание.
    feature.listen(document, "click", event => {
        const target = event.target;
        if (button.contains(target) || panel.contains(target) || menu.element?.contains(target)) return;
        if (!reader || bar.contains(target)) dismiss();
    }, true);
    feature.listen(panel, "dragover", event => {
        if (!event.target.closest("[data-slot]") || !event.dataTransfer?.types.includes("text/plain")) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = "copy";
    });
    feature.listen(panel, "drop", event => {
        const cell = event.target.closest("[data-slot]");
        if (!cell) return;
        event.preventDefault();
        const data = TextEditor.implementation.getDragEventData(event);
        if (data?.type === "JournalEntry" && typeof data.uuid === "string") {
            saveSlot(activeSetId, cell.dataset.slot, data.uuid);
        }
    });
    // Документы и просмотрщик открываются поверх чтения в обычном слое окон Foundry.
    const lowerReader = () => bar.classList.remove(FRONT);
    feature.listen(panel, "click", async event => {
        const target = event.target;
        if (reader && !target.closest("[data-journal-open]")) {
            if (target.closest("a[data-link]")) lowerReader();
            else reader.openImage(target, lowerReader);
            return;
        }
        const cell = target.closest("[data-slot]");
        const uuid = cell?.dataset.uuid;
        const journal = getJournal(uuid);
        if (!journal) {
            if (uuid) refresh();
            return;
        }
        dismiss({ focus: true });
        try {
            // Штатный каталог открывает лист тем же вызовом.
            const pageId = reader && cells.get(cell.dataset.slot)?.page?.id;
            if (pageId) await journal.sheet.render(true, { pageId });
            else await journal.sheet.render(true);
        } catch (error) {
            log.error("taskbar: failed to open journal", error);
            ui.notifications.error(t("OpenFailed"));
        }
    });
    feature.listen(panel, "keydown", event => {
        if ((event.key === "Enter" || event.key === " ") && reader?.openImage(event.target, lowerReader)) {
            event.preventDefault();
            event.stopPropagation();
            return;
        }
        if (event.key !== "Delete" || (reader && !event.target.hasAttribute("data-journal-open"))) return;
        const cell = event.target.closest("[data-slot]");
        if (!cell?.dataset.uuid) return;
        event.preventDefault();
        event.stopPropagation();
        saveSlot(activeSetId, cell.dataset.slot, null, cell.dataset.uuid);
    });

    return {
        get isOpen() { return !panel.hidden; },
        toggle,
        dismiss() {
            if (toolbar.close(true)) return true;
            if (ui.context === menu) {
                void menu.close({ animate: false });
                return true;
            }
            return dismiss({ focus: true });
        }
    };
}

function createBookmark() {
    const cell = document.createElement("button");
    cell.type = "button";
    cell.className = "lazopt-tb-journal-slot";
    const label = document.createElement("span");
    cell.append(label);
    return { cell, label };
}
