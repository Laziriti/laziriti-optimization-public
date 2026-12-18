import { MODULE_ID } from "../../constants.js";
import { log } from "../../core/logger.js";

const SETTING = "taskbar.journalSlots";
export const JOURNAL_SETS_CHANGED = `${MODULE_ID}.journalSlotsChanged`;
export const DEFAULT_JOURNAL_SET = "default";
export const JOURNAL_GRID_LIMITS = { rows: 6, columns: 8 };

let pendingWrite = Promise.resolve();

export function registerJournalSlots() {
    game.settings.register(MODULE_ID, SETTING, {
        scope: "user",
        config: false,
        type: new foundry.data.fields.ObjectField(),
        default: {},
        onChange: () => Hooks.callAll(JOURNAL_SETS_CHANGED)
    });
}

export function readJournalSets() {
    const stored = game.settings.get(MODULE_ID, SETTING);
    if (Array.isArray(stored.sets) && stored.sets.length) return stored;
    // Старые координаты становятся первым набором при первой записи.
    return { active: DEFAULT_JOURNAL_SET, sets: [{ id: DEFAULT_JOURNAL_SET, name: "", slots: stored }] };
}

export function writeJournalSets(update, failureMessage) {
    const write = pendingWrite.then(async () => {
        const state = readJournalSets();
        const next = update(state);
        if (next) await game.settings.set(MODULE_ID, SETTING, next);
        return true;
    }).catch(error => {
        log.error("taskbar: failed to save journal bookmarks", error);
        ui.notifications.error(failureMessage);
        return false;
    });
    pendingWrite = write;
    return write;
}

function setButton(symbol, title) {
    const button = document.createElement("button");
    button.type = "button";
    button.title = title;
    button.setAttribute("aria-label", title);
    const icon = document.createElement("i");
    icon.className = `fa-solid fa-${symbol}`;
    icon.setAttribute("aria-hidden", "true");
    button.append(icon);
    return button;
}

export function journalSetLayout(set, config) {
    const layout = set?.layout;
    const size = (key, fallback) => {
        const value = layout?.[key];
        return Number.isInteger(value) && value >= 1 && value <= JOURNAL_GRID_LIMITS[key] ? value : fallback;
    };
    return {
        rows: size("rows", config.journalRows),
        columns: size("columns", config.journalColumns),
        width: ["full", "sidebar"].includes(layout?.width) ? layout.width : config.journalWidth ?? "full"
    };
}

function layoutField(label, choices) {
    const field = document.createElement("label");
    const caption = document.createElement("span");
    caption.textContent = label;
    const select = document.createElement("select");
    for (const [value, text] of choices) {
        const option = document.createElement("option");
        option.value = value;
        option.textContent = text;
        select.append(option);
    }
    field.append(caption, select);
    return { field, select };
}

export function createJournalSetToolbar(feature, t) {
    const element = document.createElement("div");
    element.className = "lazopt-tb-journal-sets";

    const tools = document.createElement("div");
    tools.className = "lazopt-tb-journal-set-controls";
    const select = document.createElement("select");
    select.title = t("SetSelect");
    select.setAttribute("aria-label", select.title);
    const add = setButton("plus", t("SetAdd"));
    const rename = setButton("pen", t("SetRename"));
    const remove = setButton("trash", t("SetDelete"));
    const gear = setButton("gear", t("SetLayout"));
    tools.append(select, add, rename, remove, gear);

    const layoutControls = document.createElement("div");
    layoutControls.id = "lazopt-tb-journal-layout";
    layoutControls.className = "lazopt-tb-journal-layout";
    layoutControls.hidden = true;
    gear.setAttribute("aria-controls", layoutControls.id);
    gear.setAttribute("aria-expanded", "false");
    const sizeChoices = max => Array.from({ length: max }, (_, i) => [String(i + 1), String(i + 1)]);
    const layoutFields = {
        rows: layoutField(t("SetRows"), sizeChoices(JOURNAL_GRID_LIMITS.rows)),
        columns: layoutField(t("SetColumns"), sizeChoices(JOURNAL_GRID_LIMITS.columns)),
        width: layoutField(t("SetWidth"), [["full", t("SetCoverSidebar")], ["sidebar", t("SetClearSidebar")]])
    };
    layoutControls.append(...Object.values(layoutFields).map(({ field }) => field));

    const form = document.createElement("form");
    form.className = tools.className;
    form.hidden = true;
    const input = document.createElement("input");
    input.type = "text";
    input.maxLength = 80;
    input.placeholder = t("SetName");
    input.setAttribute("aria-label", input.placeholder);
    const question = document.createElement("span");
    question.textContent = t("SetDeleteConfirm");
    const submit = setButton("check", t("SetSave"));
    submit.type = "submit";
    const cancel = setButton("xmark", t("SetCancel"));
    form.append(input, question, submit, cancel);
    element.append(tools, form, layoutControls);

    const config = feature.config;
    let active;
    let options = [];
    let editing;
    const displayName = set => set.name || t("SetDefault");

    function close(focus = false) {
        if (form.hidden) return setLayoutOpen(false, focus);
        editing = null;
        form.hidden = true;
        tools.hidden = false;
        if (focus) select.focus();
        return true;
    }

    function setLayoutOpen(open, focus = false) {
        if (layoutControls.hidden === !open) return false;
        layoutControls.hidden = !open;
        gear.setAttribute("aria-expanded", String(open));
        if (focus) gear.focus();
        return true;
    }

    function updateLayout(layout) {
        for (const [key, { select }] of Object.entries(layoutFields)) select.value = String(layout[key]);
    }

    function edit(action) {
        editing = { action, id: active.id };
        setLayoutOpen(false);
        tools.hidden = true;
        form.hidden = false;
        input.hidden = action === "delete";
        question.hidden = !input.hidden;
        submit.setAttribute("aria-label", t(input.hidden ? "SetDelete" : "SetSave"));
        submit.title = t(input.hidden ? "SetDelete" : "SetSave");
        input.value = action === "rename" ? displayName(active) : "";
        input.setCustomValidity("");
        if (input.hidden) cancel.focus();
        else {
            input.focus();
            input.select();
        }
    }

    feature.listen(select, "change", async () => {
        const id = select.value;
        const saved = await writeJournalSets(state => {
            if (state.active === id || !state.sets.some(set => set.id === id)) return null;
            return { ...state, active: id };
        }, t("SetSaveFailed"));
        if (!saved) select.value = active.id;
    });
    feature.listen(add, "click", () => edit("add"));
    feature.listen(rename, "click", () => edit("rename"));
    feature.listen(remove, "click", () => edit("delete"));
    feature.listen(gear, "click", () => setLayoutOpen(layoutControls.hidden));
    for (const [key, { select }] of Object.entries(layoutFields)) {
        feature.listen(select, "change", async () => {
            const id = active.id;
            const value = key === "width" ? select.value : Number(select.value);
            const saved = await writeJournalSets(state => {
                const set = state.sets.find(set => set.id === id);
                if (!set) return null;
                const layout = journalSetLayout(set, config);
                if (layout[key] === value) return null;
                const edited = { ...set, layout: { ...layout, [key]: value } };
                return { ...state, sets: state.sets.map(item => item === set ? edited : item) };
            }, t("SetSaveFailed"));
            if (!saved) updateLayout(journalSetLayout(active, config));
        });
    }
    feature.listen(cancel, "click", () => close(true));
    feature.listen(input, "input", () => input.setCustomValidity(""));
    feature.listen(form, "submit", async event => {
        event.preventDefault();
        if (!editing || submit.disabled) return;
        const current = editing;
        const { action, id } = current;
        const name = input.value.trim();
        if (action !== "delete" && !name) {
            input.setCustomValidity(t("SetNameRequired"));
            input.reportValidity();
            return;
        }

        submit.disabled = true;
        let duplicate = false;
        const saved = await writeJournalSets(state => {
            const { sets } = state;
            if (action === "delete") {
                if (sets.length < 2) return null;
                const index = sets.findIndex(set => set.id === id);
                if (index < 0) return null;
                const remaining = sets.filter(set => set.id !== id);
                const next = remaining[Math.min(index, remaining.length - 1)];
                return { active: state.active === id ? next.id : state.active, sets: remaining };
            }
            duplicate = sets.some(set => (action === "add" || set.id !== id)
                && displayName(set).toLocaleLowerCase() === name.toLocaleLowerCase());
            if (duplicate) return null;
            if (action === "rename") return { ...state, sets: sets.map(set => set.id === id ? { ...set, name } : set) };
            const source = sets.find(set => set.id === id);
            const set = { id: foundry.utils.randomID(), name, slots: {}, layout: journalSetLayout(source, config) };
            return { active: set.id, sets: [...sets, set] };
        }, t("SetSaveFailed"));
        submit.disabled = false;
        if (editing !== current) return;
        if (duplicate) {
            input.setCustomValidity(t("SetNameDuplicate"));
            input.reportValidity();
        } else if (saved) close(true);
    });

    return {
        element,
        close,
        update(sets, selected, layout) {
            active = selected;
            if (options.length !== sets.length || sets.some((set, index) =>
                options[index].value !== set.id || options[index].textContent !== displayName(set))) {
                options = sets.map(set => {
                    const option = document.createElement("option");
                    option.value = set.id;
                    option.textContent = displayName(set);
                    return option;
                });
                select.replaceChildren(...options);
            }
            select.value = active.id;
            select.title = displayName(active);
            remove.disabled = sets.length < 2;
            updateLayout(layout);
        }
    };
}
