import { setupWallDialog, showWallResult } from "../../../utils/wall-dialog.js";
import { setToolStatus } from "../../../utils/tool-status.js";
import { Feature } from "../../../core/feature.js";
import { log } from "../../../core/logger.js";
import { escapeHTML } from "../../../utils/html.js";
import { guardedWallOperation, matchesWalls, snapshotWalls, WallPlanError, wallsUnchanged } from "../../../utils/wall-batch.js";
import { planWallGapRepair } from "./model.js";

const TOOL = "lazopt-wall-gap-repair";
const key = name => `LAZOPT.Features.wallGapRepair.${name}`;
const t = (name, data) => data ? game.i18n.format(key(name), data) : game.i18n.localize(key(name));
const label = name => escapeHTML(t(name));
const MAX_RADIUS = 50;

function radiusField(name, value) {
    return `<div class="form-group">
        <label for="${TOOL}-${name}">${label(name)}</label>
        <div class="form-fields"><input id="${TOOL}-${name}" type="number" name="${name}"
            min="0" max="${MAX_RADIUS}" step="1" value="${value}" required></div>
    </div>`;
}

export class WallGapRepair extends Feature {
    static id = "wallGapRepair";
    static icon = "fa-solid fa-link";
    static kind = "convenience";
    static section = "canvas";
    static gmOnly = true;

    #dialog;
    #applying = false;
    #undo;

    onEnable() {
        const refresh = () => {
            if (ui.controls?.rendered) ui.controls.render({ reset: true }).catch(error => log.error(this.id, error));
        };
        this.onCleanup(refresh);
        this.hook("getSceneControlButtons", controls => {
            const tools = controls.walls?.tools;
            if (!tools) return;
            tools[TOOL] = {
                name: TOOL, title: key("Name"), icon: this.constructor.icon, button: true,
                order: Math.max(0, ...Object.values(tools).map(tool => tool.order ?? 0)) + 1,
                onChange: (_event, active) => { if (active) void this.#open(); }
            };
        });
        this.hook("canvasTearDown", () => this.#close());
        refresh();
    }

    onDisable() {
        this.#close();
    }

    #close() {
        const dialog = this.#dialog;
        this.#dialog = null;
        this.#undo = null;
        dialog?.close({ force: true, animate: false }).catch(error => log.error(this.id, error));
    }

    #isCurrent(scene, dialog) {
        return this.active && this.#dialog === dialog && dialog.rendered && canvas.ready && canvas.scene === scene;
    }

    async #open() {
        if (!this.active || this.#applying || !canvas.ready || !canvas.scene) return;
        if (this.#dialog) return this.#dialog.bringToFront();
        const scene = canvas.scene;
        if (!scene.walls.size) return ui.notifications.info(t("Empty"));
        let review;
        try {
            const DialogV2 = foundry.applications.api.DialogV2;
            const dialog = new DialogV2({
                id: TOOL, window: { title: t("Name"), icon: this.constructor.icon },
                position: { width: 480 },
                form: { closeOnSubmit: false },
                content: `<section class="lazopt-section" data-wall-options>
                        <h3 class="lazopt-heading"><i class="fa-solid fa-map" aria-hidden="true"></i>${escapeHTML(t("Scene", { scene: scene.name, count: scene.walls.size }))}</h3>
                        <div class="lazopt-panel-body">
                            ${radiusField("EndpointRadius", 12)}
                            ${radiusField("TeeRadius", 6)}
                            <p class="hint">${label("RadiusHint")}</p>
                        </div>
                    </section>
                    <button type="button" data-wall-gap-apply hidden>
                        <i class="fa-solid fa-check" inert></i> ${label("Apply")}
                    </button>
                    <div class="lazopt-callout" data-wall-result hidden>
                        <p class="hint">${label("UndoHint")}</p>
                        <button type="button" data-wall-undo hidden>
                            <i class="fa-solid fa-rotate-left" inert></i> ${label("Undo")}
                        </button>
                    </div>`,
                buttons: [
                    { action: "preview", label: key("Preview"), icon: "fa-solid fa-magnifying-glass", default: true,
                        callback: (_event, button) => {
                            if (!this.#isCurrent(scene, dialog) || this.#applying || this.#undo || !button.form.reportValidity()) return;
                            const apply = dialog.element.querySelector("[data-wall-gap-apply]");
                            review = null;
                            apply.hidden = true;
                            try {
                                const data = new FormData(button.form);
                                const endpointRadius = Number(data.get("EndpointRadius"));
                                const teeRadius = Number(data.get("TeeRadius"));
                                const snapshot = snapshotWalls(scene);
                                const plan = planWallGapRepair(snapshot, { endpointRadius, teeRadius });
                                review = { snapshot, plan };
                                const { updates, endpoints, tees } = plan;
                                setToolStatus(dialog.element, updates.length
                                    ? t("Review", { walls: updates.length, endpoints, tees }) : t("NoChanges"),
                                    { state: updates.length ? "idle" : "empty" });
                                button.hidden = !!updates.length;
                                apply.hidden = !updates.length;
                                if (updates.length) dialog.element.querySelector(".lazopt-form-status").focus();
                            } catch (error) {
                                setToolStatus(dialog.element, t("Failed"), { state: "error" });
                                log.error(this.id, error);
                                ui.notifications.error(t("Failed"));
                            }
                        } },
                    { action: "dismiss", label: key("Close"), type: "button", callback: () => dialog.close() }
                ]
            });
            dialog.addEventListener("close", () => {
                if (this.#dialog !== dialog) return;
                this.#dialog = null;
                this.#undo = null;
            });
            dialog.addEventListener("render", () => {
                setupWallDialog(dialog.element, 'button[data-action="preview"]');
                const apply = dialog.element.querySelector("[data-wall-gap-apply]");
                const clearReview = () => {
                    review = null;
                    apply.hidden = true;
                    const preview = dialog.element.querySelector('button[data-action="preview"]');
                    preview.hidden = false;
                    const data = new FormData(apply.form);
                    const empty = !Number(data.get("EndpointRadius")) && !Number(data.get("TeeRadius"));
                    preview.disabled = empty;
                    setToolStatus(dialog.element, t(empty ? "EmptyRadius" : "PreviewHint"), { state: empty ? "empty" : "idle" });
                };
                clearReview();
                apply.form.addEventListener("input", clearReview);
                apply.addEventListener("click", () => {
                    if (!review || this.#applying) return;
                    const plan = review;
                    review = null;
                    void this.#apply(scene, dialog, apply, plan);
                });
                const undo = dialog.element.querySelector("[data-wall-undo]");
                undo.addEventListener("click", () => { void this.#rollback(scene, dialog, undo); });
                if (this.#undo) showWallResult(dialog.element, this.#undo.message);
            });
            this.#dialog = dialog;
            await dialog.render({ force: true });
        } catch (error) {
            this.#close();
            log.error(this.id, error);
            ui.notifications.error(t("Failed"));
        }
    }

    async #apply(scene, dialog, button, { snapshot, plan }) {
        if (this.#applying || !this.#isCurrent(scene, dialog)) return;
        this.#applying = button.disabled = true;
        const options = dialog.element.querySelector("[data-wall-options]");
        options.inert = true;
        try {
            setToolStatus(dialog.element, t("Applying"), { state: "loading" });
            const validate = () => {
                if (!this.#isCurrent(scene, dialog)) throw new WallPlanError("Closed");
                if (!wallsUnchanged(scene, snapshot)) throw new WallPlanError("Stale");
            };
            const before = plan.updates.map(({ _id }) => snapshot.get(_id));
            const after = plan.updates.map(({ _id, c }) => ({ ...snapshot.get(_id), c }));
            await foundry.documents.modifyBatch([
                guardedWallOperation(scene, "update", "updates", plan.updates, validate)
            ]);
            if (!plan.updates.every(({ _id, c }) => foundry.utils.equals(scene.walls.get(_id)?.c, c))) {
                throw new Error("Wall coordinates did not match the confirmed plan");
            }
            const message = t("Done", { walls: plan.updates.length });
            ui.notifications.info(message);
            if (this.#isCurrent(scene, dialog)) {
                this.#undo = { before, after, message };
                showWallResult(dialog.element, message);
                dialog.element.querySelector("[data-wall-undo]").focus();
            }
        } catch (error) {
            if (this.#isCurrent(scene, dialog)) {
                const stale = error instanceof WallPlanError;
                setToolStatus(dialog.element, t(stale ? error.message : "Failed"), { state: stale ? "warning" : "error" });
            }
            this.#notifyError(error, "Failed");
        } finally {
            this.#applying = button.disabled = false;
            options.inert = false;
            button.hidden = true;
            if (this.#isCurrent(scene, dialog) && !this.#undo) {
                const preview = dialog.element.querySelector('button[data-action="preview"]');
                preview.hidden = false;
                preview.focus();
            }
        }
    }

    async #rollback(scene, dialog, button) {
        const undo = this.#undo;
        if (!undo || this.#applying || !this.#isCurrent(scene, dialog)) return;
        this.#applying = button.disabled = true;
        try {
            const validate = () => {
                if (!this.#isCurrent(scene, dialog)) throw new WallPlanError("Closed");
                if (!matchesWalls(scene, undo.after)) throw new WallPlanError("UndoStale");
            };
            const updates = undo.before.map(({ _id, c }) => ({ _id, c }));
            await foundry.documents.modifyBatch([
                guardedWallOperation(scene, "update", "updates", updates, validate)
            ]);
            if (!matchesWalls(scene, undo.before)) throw new Error("Wall repair rollback did not restore the original documents");
            ui.notifications.info(t("Undone"));
            if (this.#isCurrent(scene, dialog)) await dialog.close();
        } catch (error) {
            this.#notifyError(error, "UndoFailed");
        } finally {
            this.#applying = button.disabled = false;
        }
    }

    #notifyError(error, fallback) {
        if (error instanceof WallPlanError) {
            if (error.message !== "Closed") ui.notifications.warn(t(error.message));
            return;
        }
        log.error(this.id, error);
        ui.notifications.error(t(fallback));
    }
}
