import { setupWallDialog, showWallResult } from "../../../utils/wall-dialog.js";
import { setToolStatus } from "../../../utils/tool-status.js";
import { Feature } from "../../../core/feature.js";
import { log } from "../../../core/logger.js";
import { escapeHTML as esc } from "../../../utils/html.js";
import { guardedWallOperation, matchesWalls, snapshotWalls, WallPlanError, wallsUnchanged } from "../../../utils/wall-batch.js";
import { ALL_LEVELS, WALL_TYPES, createWallPlan, levelIds, wallType } from "./model.js";

const TOOL = "lazopt-wall-optimizer";
const key = name => `LAZOPT.Features.wallOptimizer.${name}`;
const t = (name, data) => data ? game.i18n.format(key(name), data) : game.i18n.localize(key(name));
const label = name => esc(t(name));

function wallSummary(scene, snapshot) {
    const types = new Map(WALL_TYPES.map(type => [type, 0]));
    const levels = new Map([...scene.levels].sort((a, b) => a.sort - b.sort || a.elevation.bottom - b.elevation.bottom)
        .map(level => [level.id, {
            name: level.name || level.id,
            elevation: `[${level.elevation.bottom}…${level.elevation.top}]`,
            count: 0
        }]));
    for (const wall of snapshot.values()) {
        const type = wallType(wall);
        types.set(type, types.get(type) + 1);
        const ids = levelIds(wall);
        for (const id of ids.length ? ids : [ALL_LEVELS]) {
            if (!levels.has(id)) levels.set(id, { name: id ? t("UnknownLevel", { id }) : t("AllLevels"), count: 0 });
            levels.get(id).count++;
        }
    }
    return { types, levels };
}

function buildContent(scene, { types, levels }) {
    const checkbox = (name, value, text, count) =>
        `<label class="lazopt-choice"><input type="checkbox" name="${name}" value="${esc(value)}" checked>`
        + `<span>${esc(text)}</span><small class="lazopt-badge">${count}</small></label>`;
    const typeOptions = [...types].filter(([type]) => type !== "door" && type !== "secret")
        .map(([type, count]) => checkbox("wallType", type, t(`Types.${type}`), count));
    const levelOptions = [...levels].map(([id, { name, elevation, count }]) =>
        checkbox("wallLevel", id, [name, elevation].filter(Boolean).join(" "), count));
    return `<div class="lazopt-wall-optimizer-form" data-wall-options>
        <section class="lazopt-section">
            <h3 class="lazopt-heading"><i class="fa-solid fa-map" aria-hidden="true"></i>${esc(t("Scene", { scene: scene.name, total: [...types.values()].reduce((a, b) => a + b, 0) }))}</h3>
            <div class="lazopt-panel-body">
                <div class="form-group">
                    <label for="lazopt-wall-optimizer-epsilon">${label("Epsilon")}</label>
                    <div class="form-fields"><input id="lazopt-wall-optimizer-epsilon" type="number" name="epsilon"
                        value="20" min="0" max="100" step="1" required></div>
                    <p class="hint">${label("EpsilonHint")}</p>
                </div>
            </div>
        </section>
        <section class="lazopt-section">
            <h3 class="lazopt-heading"><i class="fa-solid fa-border-all" aria-hidden="true"></i>${label("WallTypes")}</h3>
            <div class="lazopt-panel-body">
                <div class="lazopt-wall-optimizer-types">${typeOptions.join("")}</div>
                <p class="hint">${esc(t("DoorsHint", { doors: types.get("door"), secrets: types.get("secret") }))}</p>
            </div>
        </section>
        <section class="lazopt-section">
            <h3 class="lazopt-heading"><i class="fa-solid fa-layer-group" aria-hidden="true"></i>${label("Levels")}</h3>
            <div class="lazopt-panel-body">
                <p class="hint">${label("LevelsHint")}</p>
                <div class="lazopt-wall-optimizer-level-buttons">
                    <button type="button" data-select-levels="all">${label("SelectAll")}</button>
                    <button type="button" data-select-levels="none">${label("SelectNone")}</button>
                </div>
                <div class="lazopt-wall-optimizer-levels">${levelOptions.join("")}</div>
            </div>
        </section>
    </div>
    <div class="lazopt-callout" data-wall-result hidden>
        <p class="hint">${label("UndoHint")}</p>
        <button type="button" data-wall-undo hidden><i class="fa-solid fa-rotate-left" inert></i> ${label("Undo")}</button>
    </div>`;
}

function createUndo(snapshot, plan) {
    const original = plan.updates.map(({ _id }) => snapshot.get(_id));
    return {
        updates: original.map(({ _id, c }) => ({ _id, c })),
        deleted: plan.ids.map(id => snapshot.get(id)),
        before: original,
        after: plan.updates.map(({ _id, c }) => ({ ...snapshot.get(_id), c }))
    };
}

function refreshControls() {
    if (ui.controls?.rendered) ui.controls.render({ reset: true }).catch(error => log.error("wallOptimizer", error));
}

export class WallOptimizer extends Feature {
    static id = "wallOptimizer";
    static icon = "fa-solid fa-code-merge";
    static gmOnly = true;
    static section = "canvas";

    #dialog;
    #confirmation;
    #applying = false;
    #undo;

    onEnable() {
        this.onCleanup(refreshControls);
        this.hook("getSceneControlButtons", controls => {
            if (!controls.walls) return;
            const tools = controls.walls.tools ??= {};
            tools[TOOL] = {
                name: TOOL, title: key("Name"), icon: WallOptimizer.icon, button: true,
                order: Math.max(0, ...Object.values(tools).map(tool => tool.order ?? 0)) + 1,
                onChange: (_event, active) => { if (active) void this.open(); }
            };
        });
        this.hook("canvasTearDown", () => this.#closeDialogs());
        refreshControls();
    }

    onDisable() {
        this.#closeDialogs();
    }

    #closeDialogs() {
        const dialogs = [this.#confirmation, this.#dialog];
        this.#confirmation = this.#dialog = null;
        this.#undo = null;
        for (const dialog of dialogs) {
            dialog?.close({ force: true, animate: false }).catch(error => log.error("wallOptimizer", error));
        }
    }

    #isCurrent(scene, dialog) {
        return this.active && this.#dialog === dialog && dialog.rendered && canvas.ready && canvas.scene === scene;
    }

    async open() {
        if (!this.active || this.#applying || !canvas.ready || !canvas.scene) return;
        if (this.#dialog) return (this.#confirmation ?? this.#dialog).bringToFront();
        const scene = canvas.scene;
        if (!scene.walls.size) return ui.notifications.warn(t("Empty"));
        const DialogV2 = foundry.applications.api.DialogV2;
        try {
            const dialog = new DialogV2({
                id: TOOL, window: { title: t("Name"), icon: WallOptimizer.icon },
                position: { width: 540 },
                form: { closeOnSubmit: false },
                content: buildContent(scene, wallSummary(scene, snapshotWalls(scene))),
                buttons: [
                    { action: "preview", label: key("Preview"), icon: "fa-solid fa-magnifying-glass", default: true,
                        callback: (_event, button) => this.#preview(scene, dialog, button.form) },
                    { action: "dismiss", label: key("Close"), type: "button", callback: () => dialog.close() }
                ]
            });
            dialog.addEventListener("close", () => {
                if (this.#dialog !== dialog) return;
                this.#dialog = null;
                this.#closeDialogs();
            });
            dialog.addEventListener("render", () => {
                setupWallDialog(dialog.element, 'button[data-action="preview"]');
                const root = dialog.element;
                const undo = root.querySelector("[data-wall-undo]");
                undo.addEventListener("click", () => this.#rollback(scene, dialog, undo));
                if (this.#undo) return showWallResult(root, this.#undo.message);
                const refresh = () => {
                    const types = root.querySelectorAll('[name="wallType"]:checked').length;
                    const levels = root.querySelectorAll('[name="wallLevel"]:checked').length;
                    const empty = !types || !levels;
                    root.querySelector('button[data-action="preview"]').disabled = empty;
                    setToolStatus(root, empty ? t("EmptySelection") : t("Selection", { types, levels }),
                        { state: empty ? "empty" : "idle" });
                };
                root.querySelector(".dialog-form").addEventListener("change", refresh);
                refresh();
                for (const button of root.querySelectorAll("[data-select-levels]")) {
                    button.addEventListener("click", () => {
                        for (const input of root.querySelectorAll('input[name="wallLevel"]')) {
                            input.checked = button.dataset.selectLevels === "all";
                        }
                        refresh();
                    });
                }
            });
            this.#dialog = dialog;
            return await dialog.render({ force: true });
        } catch (error) {
            this.#closeDialogs();
            log.error("wallOptimizer", error);
            ui.notifications.error(t("Failed"));
        }
    }

    async #preview(scene, dialog, form) {
        if (!this.#isCurrent(scene, dialog) || this.#confirmation || this.#applying || this.#undo) return;
        if (!form.reportValidity()) return;
        const data = new FormData(form);
        const epsilon = Number(data.get("epsilon"));
        if (!Number.isInteger(epsilon) || epsilon < 0 || epsilon > 100) return;
        const types = new Set(data.getAll("wallType"));
        const levels = new Set(data.getAll("wallLevel"));
        if (!types.size || !levels.size) return ui.notifications.warn(t("EmptySelection"));
        try {
            const snapshot = snapshotWalls(scene);
            const plan = createWallPlan(snapshot, { epsilon, types, levels });
            const summary = { before: plan.total, after: plan.total - plan.ids.length, removed: plan.ids.length,
                updated: plan.updates.length, selected: plan.selected, protected: plan.protectedCount };
            log.debug("wallOptimizer", scene.id, { epsilon, levels: [...levels], types: [...types], ...summary });
            const stats = esc(t("Stats", summary));
            const DialogV2 = foundry.applications.api.DialogV2;
            const confirmation = new DialogV2({
                id: `${TOOL}-preview`,
                modal: true,
                position: { width: 440 },
                window: { title: t("Preview") },
                content: `<div class="lazopt-callout">${stats}</div><p>${esc(t(plan.ids.length ? "ConfirmHint" : "NoChanges", summary))}</p>`,
                buttons: [
                    ...(plan.ids.length ? [{ action: "apply", label: key("Apply"), icon: "fa-solid fa-check",
                        callback: () => this.#apply(scene, dialog, confirmation, snapshot, plan, summary) }] : []),
                    { action: "back", label: key("Back"), default: true, type: "button" }
                ]
            });
            confirmation.addEventListener("close", () => {
                if (this.#confirmation === confirmation) this.#confirmation = null;
                if (this.#undo && this.#isCurrent(scene, dialog)) dialog.element.querySelector("[data-wall-undo]").focus();
            });
            confirmation.addEventListener("render", () => setupWallDialog(confirmation.element, 'button[data-action="apply"]'));
            this.#confirmation = confirmation;
            await confirmation.render({ force: true });
        } catch (error) {
            const confirmation = this.#confirmation;
            this.#confirmation = null;
            await confirmation?.close({ force: true }).catch(closeError => log.error("wallOptimizer", closeError));
            log.error("wallOptimizer", error);
            ui.notifications.error(t("Failed"));
        }
    }

    async #apply(scene, dialog, confirmation, snapshot, plan, summary) {
        if (this.#applying || this.#confirmation !== confirmation || !this.#isCurrent(scene, dialog)) return;
        const checkCurrent = () => this.#confirmation === confirmation && confirmation.rendered && this.#isCurrent(scene, dialog);
        this.#applying = true;
        try {
            const validate = () => {
                if (!checkCurrent()) throw new WallPlanError("Closed");
                if (!wallsUnchanged(scene, snapshot)) throw new WallPlanError("Stale");
            };
            const undo = createUndo(snapshot, plan);
            await foundry.documents.modifyBatch([
                guardedWallOperation(scene, "update", "updates", plan.updates, validate),
                guardedWallOperation(scene, "delete", "ids", plan.ids, validate)
            ]);
            if (!plan.updates.every(({ _id, c }) => foundry.utils.equals(scene.walls.get(_id)?.c, c))
                || plan.ids.some(id => scene.walls.has(id))) throw new Error("Wall batch did not match the confirmed plan");
            const result = t("Done", summary);
            ui.notifications.info(result);
            if (this.#isCurrent(scene, dialog)) {
                this.#undo = { ...undo, message: result };
                showWallResult(dialog.element, result);
            }
        } catch (error) {
            if (error instanceof WallPlanError) {
                if (error.message !== "Closed") ui.notifications.warn(t(error.message));
                return;
            }
            log.error("wallOptimizer", error);
            ui.notifications.error(t("Failed"));
        } finally {
            this.#applying = false;
        }
    }

    async #rollback(scene, dialog, button) {
        const undo = this.#undo;
        if (!undo || this.#applying || !this.#isCurrent(scene, dialog)) return;
        this.#applying = button.disabled = true;
        try {
            const validate = () => {
                if (!this.#isCurrent(scene, dialog)) throw new WallPlanError("Closed");
                if (!matchesWalls(scene, undo.after) || undo.deleted.some(({ _id }) => scene.walls.has(_id))) {
                    throw new WallPlanError("UndoStale");
                }
            };
            await foundry.documents.modifyBatch([
                guardedWallOperation(scene, "update", "updates", undo.updates, validate),
                guardedWallOperation(scene, "create", "data", undo.deleted, validate)
            ]);
            if (!matchesWalls(scene, undo.before) || !matchesWalls(scene, undo.deleted)) {
                throw new Error("Wall batch did not restore the original documents");
            }
            ui.notifications.info(t("Undone"));
            if (this.#isCurrent(scene, dialog)) await dialog.close();
        } catch (error) {
            if (error instanceof WallPlanError) {
                if (error.message !== "Closed") ui.notifications.warn(t(error.message));
                return;
            }
            log.error("wallOptimizer", error);
            ui.notifications.error(t("UndoFailed"));
        } finally {
            this.#applying = button.disabled = false;
        }
    }
}
