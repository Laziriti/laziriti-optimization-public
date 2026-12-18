import { MODULE_ID } from "../../../constants.js";
import { setToolStatus } from "../../../utils/tool-status.js";
import { RememberedWindowSize } from "../../../core/remembered-window-size.js";
import { escapeHTML } from "../../../utils/html.js";
import { applyScenes, droppedScenes, sceneFields } from "./model.js";

const { ApplicationV2, HandlebarsApplicationMixin, DialogV2 } = foundry.applications.api;
const key = "LAZOPT.Features.bulkSceneEditor";
const storage = MODULE_ID + ".bulkSceneEditor";
const sections = {
    Grid: { icon: "border-all" },
    Lighting: { icon: "lightbulb", tone: "gold" },
    Appearance: { icon: "cloud-sun", tone: "media" },
    Access: { icon: "compass", tone: "access" },
    Transition: { icon: "film", tone: "sky" },
    Calendaria: { icon: "calendar-days", tone: "automation" }
};
const t = (id, data) => data ? game.i18n.format(key + ".UI." + id, data) : game.i18n.localize(key + ".UI." + id);

function preferences() {
    try { return JSON.parse(localStorage.getItem(storage)) ?? {}; }
    catch { return {}; }
}

export class BulkSceneEditorApp extends RememberedWindowSize(HandlebarsApplicationMixin(ApplicationV2)) {
    static DEFAULT_OPTIONS = {
        id: "lazopt-bulk-scene-editor", classes: ["lazopt-bulk-scene-editor"],
        window: { title: key + ".Name", icon: "fa-solid fa-pen-to-square", resizable: true },
        position: { width: 590, height: 720 }
    };

    static PARTS = { body: { template: `modules/${MODULE_ID}/templates/bulk-scene-editor.hbs` } };

    #groups = sceneFields(t);
    #prefs = preferences();
    #ids = new Set();
    #stop = new AbortController();
    #busy = false;

    async _prepareContext(options) {
        return {
            ...await super._prepareContext(options),
            ui: Object.fromEntries(["Drop", "DropHint", "Clear", "Apply", "Reset", "Cancel", "Stop"].map(id => [id, t(id)])),
            groups: Object.entries(this.#groups).map(([id, fields]) => ({
                id, title: t(id), ...sections[id], open: this.#prefs.open?.[id] ?? (id === "Grid"),
                fields: fields.map(f => ({ ...f, color: f.type === "color" }))
            }))
        };
    }

    #save() {
        try { localStorage.setItem(storage, JSON.stringify(this.#prefs)); }
        catch (error) { console.warn("Laziriti Optimization | Bulk scene preferences", error); }
    }

    _onRender(context, options) {
        super._onRender(context, options);
        const form = this.element.querySelector("form");
        const drop = form.querySelector("[data-drop]");
        const list = form.querySelector("[data-scenes]");
        const stop = form.querySelector("[data-stop]");
        const scroll = form.querySelector(".lazopt-form-scroll");
        const actions = form.querySelectorAll("footer button:not([data-stop])");
        const submit = form.querySelector("[type=submit]");
        const hex = form.querySelector("[data-hex]");
        const color = form.elements.backgroundColor;
        const rows = Object.values(this.#groups).flat().map(field => ({
            field, input: form.elements.namedItem(field.path),
            check: form.querySelector(`[data-enable="${field.path}"]`)
        }));
        const refresh = () => {
            let count = 0;
            for (const { check, input } of rows) {
                input.disabled = !check.checked;
                if (check.checked) count++;
            }
            hex.disabled = color.disabled;
            for (const section of scroll.querySelectorAll("[data-section]")) {
                const n = section.querySelectorAll(":checked[data-enable]").length;
                section.querySelector("small").textContent = n || "";
            }
            submit.disabled = !count || !this.#ids.size;
            const summary = t("Summary", { scenes: this.#ids.size, fields: count });
            setToolStatus(form, submit.disabled ? t(this.#ids.size ? "PickFields" : "AddScenes") : summary,
                { state: submit.disabled ? "empty" : "idle" });
        };
        const restore = () => {
            for (const { field, input, check } of rows) {
                input.setCustomValidity("");
                const saved = this.#prefs.values?.[field.path];
                input.value = saved ?? field.initial ?? "";
                const valid = input.selectedIndex !== -1 && input.validity.valid && input.value === String(saved ?? "");
                check.checked = valid && Array.isArray(this.#prefs.checked) && this.#prefs.checked.includes(field.path);
                if (!valid) input.value = field.initial ?? "";
            }
            hex.value = color.value;
            refresh();
        };
        const renderList = () => {
            list.replaceChildren();
            for (const id of this.#ids) {
                const item = form.querySelector("template").content.cloneNode(true);
                const name = game.scenes.get(id)?.name ?? id;
                item.querySelector("span").textContent = name;
                const button = item.querySelector("button");
                button.title = t("Remove", { name });
                button.setAttribute("aria-label", button.title);
                button.addEventListener("click", () => {
                    this.#ids.delete(id);
                    renderList();
                });
                list.append(item);
            }
            refresh();
        };
        restore();
        renderList();
        form.addEventListener("change", refresh);
        color.addEventListener("input", () => { hex.value = color.value; });
        hex.addEventListener("input", () => { if (hex.validity.valid) color.value = hex.value; });
        for (const section of scroll.querySelectorAll("[data-section]")) {
            section.addEventListener("toggle", () => {
                this.#prefs.open = { ...this.#prefs.open, [section.dataset.section]: section.open };
                this.#save();
            });
        }
        form.querySelector("[data-clear]").onclick = () => { this.#ids.clear(); renderList(); };
        form.querySelector("[data-reset]").onclick = () => { this.#prefs = {}; this.#save(); restore(); };
        form.querySelector("[data-close]").onclick = () => void this.close();
        stop.onclick = () => {
            stop.disabled = true;
            this.#stop.abort();
            setToolStatus(form, t("Stopping"), { state: "loading" });
        };
        drop.ondragover = event => {
            event.preventDefault();
            drop.classList.add("lazopt-dragover");
        };
        drop.ondragleave = event => {
            if (!drop.contains(event.relatedTarget)) drop.classList.remove("lazopt-dragover");
        };
        drop.ondrop = event => {
            event.preventDefault();
            event.stopPropagation();
            drop.classList.remove("lazopt-dragover");
            if (this.#busy) return;
            const scenes = droppedScenes(foundry.applications.ux.TextEditor.implementation.getDragEventData(event) ?? {});
            if (!scenes.length) return ui.notifications.warn(t("Invalid"));
            for (const scene of scenes) this.#ids.add(scene.id);
            renderList();
        };
        form.onsubmit = async event => {
            event.preventDefault();
            if (this.#busy || submit.disabled) return;
            const values = {};
            const summary = [];
            for (const { field, input, check } of rows) {
                if (!check.checked) continue;
                if (field.path === "grid.distance") input.setCustomValidity(input.valueAsNumber > 0 ? "" : t("Positive"));
                const invalid = !input.validity.valid ? input : input === color && !hex.validity.valid ? hex : null;
                if (invalid) {
                    invalid.closest("details").open = true;
                    invalid.reportValidity();
                    return;
                }
                values[field.path] = field.choices ? field.choices[input.selectedIndex][0]
                    : field.type === "number" ? input.valueAsNumber : input.value;
                summary.push(escapeHTML(field.label + " — " + (input.selectedOptions?.[0]?.textContent ?? input.value)));
            }
            const ids = [...this.#ids];
            if ("grid.size" in values || "padding" in values) summary.push(escapeHTML(t("Resize")));
            this.#busy = true;
            this.#stop = new AbortController();
            try {
                const confirmed = await DialogV2.confirm({
                    window: { title: key + ".Name" },
                    content: "<p>" + t("Confirm", { count: ids.length }) + "</p>" + summary.join("<br>"),
                    defaultYes: false, rejectClose: false
                });
                if (!confirmed || this.#stop.signal.aborted) return;
                drop.inert = scroll.inert = true;
                for (const button of actions) button.hidden = true;
                stop.hidden = stop.disabled = false;
                this.#prefs.values = Object.fromEntries(rows.map(({ input }) => [input.name, input.value]));
                this.#prefs.checked = Object.keys(values);
                this.#save();
                const total = ids.length;
                const progress = done => {
                    if (!this.#stop.signal.aborted) setToolStatus(form, t("Progress", { done, total }),
                        { state: "loading", done, total });
                };
                progress(0);
                const { done, failed } = await applyScenes(ids, values, this.#stop.signal, progress);
                const remaining = total - done - failed.length;
                const result = t("Result", { done, errors: failed.length });
                const message = remaining ? t("Stopped", { remaining, result }) : result;
                const state = failed.length === total ? "error" : remaining || failed.length ? "warning" : "success";
                setToolStatus(form, message, { state, details: failed });
                ui.notifications[state === "success" ? "info" : "warn"](message);
            } finally {
                this.#busy = drop.inert = scroll.inert = false;
                stop.hidden = true;
                for (const button of actions) button.hidden = false;
            }
        };
    }

    async close(options) {
        this.#stop.abort();
        return super.close(options);
    }
}
