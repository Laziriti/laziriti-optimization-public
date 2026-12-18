import { MODULE_ID } from "../../../constants.js";
import { setToolStatus } from "../../../utils/tool-status.js";
import { interfaceScale } from "../../../utils/applications.js";
import { collectTargets, MODES, normalizeValue, planVolumeUpdates, resolveAudioTarget, targetPercent } from "./model.js";

import { RememberedWindowSize } from "../../../core/remembered-window-size.js";

const { ApplicationV2, HandlebarsApplicationMixin } = foundry.applications.api;
const KEY = "LAZOPT.Features.bulkVolume";
const t = (key, data) => data ? game.i18n.format(`${KEY}.UI.${key}`, data) : game.i18n.localize(`${KEY}.UI.${key}`);
const TARGET_ICONS = { Folder: "fa-folder", Playlist: "fa-list", PlaylistSound: "fa-music" };

export class BulkVolumeApp extends RememberedWindowSize(HandlebarsApplicationMixin(ApplicationV2)) {
    static DEFAULT_OPTIONS = {
        id: "lazopt-bulk-volume",
        classes: ["lazopt-bulk-volume"],
        window: { title: `${KEY}.Name`, icon: "fa-solid fa-sliders", resizable: true },
        position: { width: 565, height: "auto" }
    };

    static PARTS = { body: { template: `modules/${MODULE_ID}/templates/bulk-volume.hbs` } };

    #selected = new Set();
    #targets = [];
    #emptyReason;
    #saving = null;

    async _prepareContext(options) {
        return {
            ...await super._prepareContext(options),
            channels: Object.entries(CONST.AUDIO_CHANNELS).map(([id, label]) => ({ id, label }))
        };
    }

    _initializeApplicationOptions(options) {
        const config = super._initializeApplicationOptions(options);
        config.position.width = Math.min(config.position.width * interfaceScale(), window.innerWidth - 24);
        return config;
    }

    _onRender(context, options) {
        super._onRender(context, options);
        const form = this.#editor;
        const { scope, mode, value, slider } = form.elements;
        const dropzone = form.querySelector("[data-dropzone]");
        form.addEventListener("change", ({ target }) => {
            if (target.name === "mode") this.#resetMode();
            else if (target === value) {
                if (Number.isFinite(value.valueAsNumber)) this.#setValue(value.valueAsNumber);
            } else this.refresh();
        });
        form.addEventListener("submit", event => {
            event.preventDefault();
            void this.#apply();
        });
        form.querySelector("[data-cancel]").addEventListener("click", () => void this.close());
        slider.addEventListener("input", () => this.#setValue(slider.valueAsNumber));
        value.addEventListener("input", () => {
            if (Number.isFinite(value.valueAsNumber)) slider.value = normalizeValue(mode.value, value.valueAsNumber);
            this.#refreshPreview();
        });

        dropzone.addEventListener("dragover", event => {
            event.preventDefault();
            dropzone.classList.add("lazopt-dragover");
        });
        dropzone.addEventListener("dragleave", event => {
            if (!dropzone.contains(event.relatedTarget)) dropzone.classList.remove("lazopt-dragover");
        });
        dropzone.addEventListener("drop", event => {
            event.preventDefault();
            dropzone.classList.remove("lazopt-dragover");
            if (this.#saving || scope.value !== "drop") return;
            const data = foundry.applications.ux.TextEditor.implementation.getDragEventData(event);
            const doc = resolveAudioTarget(data?.uuid);
            if (!doc) return ui.notifications.warn(t("InvalidDrop"));
            this.#selected.add(doc.uuid);
            this.refresh();
        });
        form.querySelector("[data-items]").addEventListener("click", event => {
            const button = event.target.closest("[data-remove]");
            if (!button) return;
            this.#selected.delete(button.dataset.remove);
            this.refresh();
            dropzone.focus();
        });
        this.#resetMode();
        this.refresh();
    }

    async _preClose(options) {
        await this.#saving?.catch(() => {});
        await super._preClose(options);
    }

    get #editor() {
        return this.element?.querySelector(".lazopt-bulk-volume-form");
    }

    refresh() {
        const form = this.#editor;
        if (!form || this.#saving) return;
        const dropping = form.elements.scope.value === "drop";
        form.querySelector("[data-dropzone]").hidden = !dropping;
        const documents = [];
        for (const uuid of this.#selected) {
            const doc = resolveAudioTarget(uuid);
            if (doc) documents.push(doc);
            else this.#selected.delete(uuid);
        }
        if (dropping) this.#renderSelected(documents);
        const channels = new Set(Array.from(form.querySelectorAll("[name=channel]:checked"), input => input.value));
        const { counts, sounds } = collectTargets({
            playlists: dropping ? [] : game.playlists,
            documents: dropping ? documents : [],
            channels,
            onlyPlaying: form.elements.onlyPlaying.checked
        });
        this.#targets = sounds;
        this.#emptyReason = dropping && !documents.length ? "DropTracks"
            : !dropping && !form.elements.onlyPlaying.checked && !Object.values(counts).some(Boolean)
                ? "NoTracks" : "NoMatches";
        for (const output of form.querySelectorAll("[data-channel-count]")) {
            output.textContent = counts[output.dataset.channelCount];
        }
        this.#refreshPreview();
    }

    #renderSelected(documents) {
        const list = this.#editor.querySelector("[data-items]");
        const previouslyFocused = list.ownerDocument.activeElement?.dataset.remove;
        const items = documents.map(doc => {
            const item = list.ownerDocument.createElement("button");
            item.className = "lazopt-chip";
            item.type = "button";
            item.dataset.remove = doc.uuid;
            item.setAttribute("aria-label", t("Remove", { name: doc.name }));
            item.title = t("Remove", { name: doc.name });
            for (const icon of [TARGET_ICONS[doc.documentName], "fa-xmark"]) {
                const glyph = list.ownerDocument.createElement("i");
                glyph.className = `fa-solid ${icon}`;
                glyph.setAttribute("aria-hidden", "true");
                item.append(glyph);
            }
            const name = list.ownerDocument.createElement("span");
            name.textContent = doc.name;
            item.insertBefore(name, item.lastChild);
            return item;
        });
        list.replaceChildren(...items);
        items.find(item => item.dataset.remove === previouslyFocused)?.focus();
    }

    #resetMode() {
        const form = this.#editor;
        const { mode, value, slider } = form.elements;
        const { min, max, initial, presets } = MODES[mode.value];
        for (const input of [value, slider]) {
            input.min = min;
            input.max = max;
        }
        const container = form.querySelector("[data-presets]");
        container.replaceChildren(...presets.map(preset => {
            const button = container.ownerDocument.createElement("button");
            button.type = "button";
            button.dataset.volume = preset;
            button.textContent = `${this.#formatValue(mode.value, preset)}%`;
            button.addEventListener("click", () => this.#setValue(preset));
            return button;
        }));
        this.#setValue(initial);
    }

    #setValue(rawValue) {
        const { mode, value, slider } = this.#editor.elements;
        const normalized = normalizeValue(mode.value, rawValue);
        value.value = slider.value = normalized;
        this.#refreshPreview();
    }

    #formatValue(mode, value) {
        return mode !== "set" && value > 0 ? `+${value}` : String(value);
    }

    #refreshPreview() {
        const form = this.#editor;
        const mode = form.elements.mode.value;
        const value = normalizeValue(mode, form.elements.value.valueAsNumber);
        for (const button of form.querySelectorAll("[data-volume]")) {
            button.setAttribute("aria-pressed", String(Number(button.dataset.volume) === value));
        }
        form.querySelector("[data-example]").textContent = Number.isFinite(value) ? t(`Example.${mode}`, {
            value: this.#formatValue(mode, value),
            from80: targetPercent(mode, value, 80),
            from40: targetPercent(mode, value, 40)
        }) : t("EnterValue");
        const { count } = planVolumeUpdates(this.#targets, mode, value);
        let message = t("Summary", { selected: this.#targets.length, count });
        if (!this.#targets.length) message = t(this.#emptyReason);
        else if (!count) message = t(Number.isFinite(value) ? "NoChanges" : "EnterValue");
        setToolStatus(form, message, { state: count ? "idle" : "empty" });
        form.querySelector("[data-apply]").disabled = this.#saving !== null || count === 0;
    }

    async #apply() {
        if (this.#saving) return;
        const form = this.#editor;
        this.refresh();
        const { mode, value } = form.elements;
        const { updates, count } = planVolumeUpdates(this.#targets, mode.value, value.valueAsNumber);
        if (!count) return;
        const controls = form.querySelector("[data-controls]");
        controls.disabled = true;
        form.querySelector("[data-apply]").disabled = true;
        setToolStatus(form, t("Saving"), { state: "loading" });
        let applied = 0;
        let failed = false;
        try {
            this.#saving = CONFIG.Playlist.documentClass.updateDocuments(updates);
            const playlists = new Map((await this.#saving).map(playlist => [playlist.id, playlist]));
            for (const { _id, sounds } of updates) {
                const playlist = playlists.get(_id);
                applied += sounds.filter(update => playlist?.sounds.get(update._id)?.volume === update.volume).length;
            }
            if (applied === count) ui.notifications.info(t("Saved", { count }));
            else ui.notifications.warn(t("Incomplete", { applied, count }));
        } catch (error) {
            failed = true;
            console.error("Laziriti Optimization | Bulk volume", error);
            ui.notifications.error(t("SaveFailed"));
        } finally {
            this.#saving = null;
            controls.disabled = false;
            if (!applied) this.refresh();
        }
        if (failed) setToolStatus(form, t("SaveFailed"), { state: "error" });
        else if (applied !== count) setToolStatus(form, t("Incomplete", { applied, count }), { state: "warning" });
        else setToolStatus(form, t("Saved", { count }), { state: "success" });
        // При частичной записи повторный сдвиг затронул бы уже изменённые треки.
        if (applied) await this.close();
    }
}
