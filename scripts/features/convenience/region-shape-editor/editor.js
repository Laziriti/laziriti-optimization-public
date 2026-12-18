import { setToolStatus } from "../../../utils/tool-status.js";
import { createOverlay, destroyOverlay, drawOnCanvas, paintPaths } from "./canvas.js";
import { HISTORY_LIMIT, readGeometry } from "./documents.js";
import { vertexCount } from "./geometry.js";
import { calculatePlan, gridContext, inspectRegions, OPERATIONS } from "./plan.js";
import { label, key, regionError, t, TOOL } from "./text.js";
import { escapeHTML } from "../../../utils/html.js";
import { log } from "../../../core/logger.js";
import { RememberedWindowSize } from "../../../core/remembered-window-size.js";

const button = (action, name, icon) => `<button type="button" data-editor-action="${action}">
    ${icon ? `<i class="fa-solid fa-${icon}" aria-hidden="true"></i>` : ""}${label(name)}</button>`;
const option = (value, name, selected = false) => `<option value="${value}" ${selected ? "selected" : ""}>${label(name)}</option>`;
const field = (name, text, input) => `<label class="${TOOL}-field" data-field="${name}"><span>${label(text)}</span>${input}</label>`;
const select = (name, options) => `<select name="${name}">${options.join("")}</select>`;
const row = (...contents) => `<div class="${TOOL}-row">${contents.join("")}</div>`;
const hint = (name, data) => `<p class="hint">${label(name, data)}</p>`;

function panel(name, icon, body, tone = "sky", collapsible = false) {
    const tag = collapsible ? "details" : "section";
    const heading = collapsible ? "summary" : "h3";
    return `<${tag} class="lazopt-section" data-tone="${tone}">
        <${heading} class="lazopt-heading"><i class="fa-solid fa-${icon}" aria-hidden="true"></i>
            <span>${label(name)}</span>
            ${collapsible ? '<i class="fa-solid fa-chevron-right" aria-hidden="true"></i>' : ""}
        </${heading}>
        <div class="lazopt-panel-body">${body}</div>
    </${tag}>`;
}

function editorContent() {
    const element = document.createElement("div");
    element.innerHTML = `
        <div class="lazopt-form-scroll">
            ${field("operation", "Operation", select("operation",
                Object.entries(OPERATIONS).map(([value, { label: name }]) => option(value, name))))}
            <p class="lazopt-callout" data-operation-detail></p>
            <div class="${TOOL}-columns">
                ${["source", "masks"].map(slot => panel(slot === "source" ? "Source" : "Masks",
                    slot === "source" ? "vector-square" : "layer-group", `
                        <div class="lazopt-dropzone lazopt-chips" data-slot="${slot}"></div>
                        ${row(button(slot, "FromSelection"), slot === "masks" ? button("clearMasks", "ClearMasks") : "")}
                    `, slot === "source" ? "sky" : "gold")).join("")}
            </div>
            ${panel("SceneRegions", "list", `
                ${hint("RegionListHint")}
                ${field("search", "FindRegion", '<input type="search" name="search">')}
                <div class="${TOOL}-region-list" data-regions></div>
            `, "sky", true)}
            ${panel("DrawSection", "pencil", `
                ${row(field("drawTool", "DrawMask", select("drawTool", [
                    option("circle", "Circle"), option("rectangle", "Rectangle"), option("ellipse", "Ellipse"), option("polygon", "Polygon")
                ])), button("draw", "Draw", "pencil"))}
                ${field("tolerance", "DrawTolerance", select("tolerance", ["0.1", "0.25", "0.5", "1"]
                    .map(value => `<option ${value === "0.25" ? "selected" : ""}>${value}</option>`)))}
                <div class="lazopt-chips" data-drawings></div>
                ${button("clearDrawings", "ClearDrawings")}
            `, "gold")}
            ${panel("CanvasDisplay", "eye", `
                ${row(...["showMasks", "showPreview"].map(name => `<label class="lazopt-choice"><input type="checkbox" name="${name}" checked>
                    ${label(name === "showMasks" ? "ShowMasks" : "ShowPreview")}</label>`))}
                <div class="${TOOL}-legend">
                    ${[["MaskLegend", "mask"], ["ResultLegend", "result"], ["RemainderLegend", "remainder"], ["HoleLegend", "hole"]]
                        .map(([name, color]) => `<span data-color="${color}">${label(name)}</span>`).join("")}
                </div>
            `, "media")}
            ${panel("ResultLegend", "draw-polygon", `
                ${field("output", "Output", select("output", [
                    option("modify", "Modify"), option("new", "New"), option("replace", "Replace")
                ]))}
                ${field("name", "ResultName", '<input type="text" name="name">')}
                <label class="lazopt-choice"><input type="checkbox" name="deleteMasks"> ${label("DeleteMasks")}</label>
            `, "access")}
            ${panel("Optimize", "compress", `
                ${hint("OptimizeHint")}
                ${row(button("optimizePicked", "OptimizePicked"), button("optimizeAll", "OptimizeAll"))}
            `, "media", true)}
            ${hint("GeometryHint")}
            ${hint("HistoryHint", { count: HISTORY_LIMIT })}
        </div>
        <div data-editor-tools>
            <div class="lazopt-form-status"></div>
            ${button("undo", "Undo", "rotate-left")}
            ${button("clearPreview", "ClearPreview", "eye-slash")}
            ${button("cancel", "CancelTask")}
            ${button("preview", "Preview", "eye")}
            ${button("apply", "Review", "check")}
        </div>`;
    return element;
}

function chip(text, action, id, name) {
    return `<span class="lazopt-chip"><span title="${escapeHTML(text)}">${escapeHTML(text)}</span>${action ? `
        <button type="button" data-editor-action="${action}" data-id="${escapeHTML(id)}"
            aria-label="${label(name, { name: text })}" title="${label(name, { name: text })}">
            <i class="fa-solid fa-xmark" aria-hidden="true"></i>
        </button>` : ""}</span>`;
}

export class RegionEditor {
    constructor(scene, history) {
        this.scene = scene;
        this.history = history;
        const [source, ...masks] = this.selected();
        this.sourceId = source?.id;
        this.maskIds = new Set(masks.map(doc => doc.id));
        this.drawings = [];
        this.lifetime = new AbortController();
    }

    busy = false;
    closed = false;
    #hooks = [];
    #status = { message: t("Ready") };

    selected() {
        return canvas.regions.controlled.map(object => object.document).filter(doc => doc.parent === this.scene);
    }

    async open() {
        const Dialog = RememberedWindowSize(foundry.applications.api.DialogV2);
        this.app = new Dialog({
            id: TOOL, classes: [TOOL, `${TOOL}-main`],
            window: { title: t("Name"), icon: "fa-solid fa-draw-polygon", minimizable: true, resizable: true },
            position: { width: 660, height: Math.min(820, window.innerHeight - 24) },
            content: editorContent(), buttons: [{ action: "close", label: key("Close") }]
        });
        this.app.addEventListener("render", () => this.bind());
        this.app.addEventListener("close", () => this.dispose());
        const changed = region => {
            if (region?.parent !== this.scene) return;
            if (this.preview?.inputs.has(region.id)) {
                this.setPreview(null);
                this.status(t("PreviewStale"), { state: "warning" });
            }
            this.scheduleRefresh();
        };
        for (const action of ["create", "update", "delete"]) {
            this.hook(`${action}Region`, changed);
            this.hook(`${action}RegionBehavior`, behavior => changed(behavior.parent));
        }
        this.hook("updateScene", scene => {
            if (scene !== this.scene) return;
            if (this.preview && this.preview.geometryContext !== gridContext(this.scene)) {
                this.setPreview(null);
                this.status(t("PreviewStale"), { state: "warning" });
            }
            this.scheduleRefresh();
        });
        this.hook("canvasPan", () => {
            if (this.overlayScale !== canvas.stage.scale.x) this.repaint();
        });
        this.hook("canvasTearDown", () => this.close());
        window.addEventListener("resize", () => this.fitWindow(), { signal: this.lifetime.signal });
        await this.app.render({ force: true });
        if (this.closed && this.app.rendered) await this.app.close({ force: true, animate: false });
        else this.fitWindow();
    }

    hook(name, callback) {
        this.#hooks.push([name, Hooks.on(name, callback)]);
    }

    close() {
        this.dispose();
        if (this.app?.rendered) this.app.close({ force: true, animate: false }).catch(error => log.error(TOOL, error));
    }

    dispose() {
        if (this.closed) return;
        this.closed = true;
        this.lifetime.abort();
        clearTimeout(this.refreshTimer);
        for (const [name, id] of this.#hooks) Hooks.off(name, id);
        this.#hooks.length = 0;
        destroyOverlay(this.overlay);
        this.overlay = null;
    }

    checkCurrent() {
        if (this.closed || this.cancelled || !this.app.rendered || !canvas.ready || canvas.scene !== this.scene) {
            throw regionError("Cancelled");
        }
    }

    get root() { return this.app.element; }

    getInput(name) { return this.root.querySelector(`[name="${name}"]`); }

    fitWindow() {
        if (!this.app.rendered || this.app.minimized) return;
        const { left, top, width, height } = this.root.getBoundingClientRect();
        this.app.setPosition({
            left: Math.max(0, Math.min(left, window.innerWidth - width)),
            top: Math.max(0, Math.min(top, window.innerHeight - height))
        });
    }

    status(message, options = {}) {
        this.#status = { message, options };
        this.renderStatus();
    }

    renderStatus(issue = this.busy ? null : this.selectionIssue()) {
        if (!this.app?.element?.querySelector(".lazopt-form-status")) return;
        const { message, options } = this.#status;
        if (issue && !this.busy && options?.state !== "error") {
            const summary = message === t("Ready") ? issue : `${message} ${issue}`;
            setToolStatus(this.root, summary, options?.state ? options : { state: "empty" });
        } else if (!this.busy && message === t("Ready")) {
            setToolStatus(this.root, t("Selection", { masks: this.maskIds.size, drawings: this.drawings.length }));
        } else setToolStatus(this.root, message, options);
    }

    selectionIssue() {
        if (!this.scene.regions.has(this.sourceId)) return t("PickSource");
        if (!this.maskIds.size && !this.drawings.length) return t("PickMask");
        if ([...this.maskIds].some(id => !this.scene.regions.has(id))) return t("MaskGone");
        return null;
    }

    setPreview(plan) {
        this.preview = plan;
        this.repaint();
    }

    repaint() {
        if (this.closed || !canvas.ready || canvas.scene !== this.scene || !this.root?.querySelector("[data-status]")) return;
        const { drawings, preview } = this;
        const masks = this.getInput("showMasks").checked;
        const result = preview && this.getInput("showPreview").checked;
        if (!this.overlay && !result && (!masks || (!this.maskIds.size && !drawings.length))) return;
        this.overlay ??= createOverlay();
        this.overlayScale = canvas.stage.scale.x;
        this.overlay.clear();
        if (masks) {
            for (const id of this.maskIds) {
                const region = this.scene.regions.get(id);
                if (!region || region.attachment?.token || region.restriction.enabled) continue;
                try {
                    paintPaths(this.overlay, readGeometry(region));
                } catch (error) {
                    log.debug(TOOL, error);
                }
            }
            paintPaths(this.overlay, drawings);
        }
        if (result) {
            paintPaths(this.overlay, preview.remainder, 0x42a5ff);
            paintPaths(this.overlay, preview.resultPaths, 0x55ee99, 0.2);
        }
    }

    scheduleRefresh() {
        if (this.refreshTimer) return;
        this.refreshTimer = setTimeout(() => {
            this.refreshTimer = null;
            if (!this.closed && this.app.rendered) this.refresh();
        }, 80);
    }

    refresh() {
        const source = this.scene.regions.get(this.sourceId);
        this.root.querySelector('[data-slot="source"]').innerHTML = source
            ? chip(source.name) : hint("DropSource");
        this.root.querySelector('[data-slot="masks"]').innerHTML = [...this.maskIds].map(id =>
            chip(this.scene.regions.get(id)?.name ?? t("DeletedRegion"), "removeMask", id, "RemoveItem")).join("")
            || hint("DropMasks");
        this.root.querySelector("[data-drawings]").innerHTML = this.drawings.map((path, i) =>
            chip(t("Drawing", { number: i + 1, vertices: path.length }), "removeDrawing", i, "RemoveItem")).join("");
        this.refreshRegions();
        this.refreshOperation();
        this.refreshBusy();
        this.repaint();
    }

    refreshRegions() {
        const list = this.root.querySelector("[data-regions]");
        const filter = this.getInput("search").value.trim().toLocaleLowerCase();
        list.innerHTML = [...this.scene.regions.contents]
            .filter(doc => doc.name.toLocaleLowerCase().includes(filter))
            .sort((a, b) => a.name.localeCompare(b.name))
            .map(doc => `<div class="${TOOL}-region" draggable="true" data-id="${escapeHTML(doc.id)}">
                <span>${escapeHTML(doc.name)}</span>
                <button type="button" data-editor-action="listSource" aria-label="${label("UseAsSource", { name: doc.name })}"
                    title="${label("UseAsSource", { name: doc.name })}">A</button>
                <button type="button" data-editor-action="listMask" aria-label="${label("UseAsMask", { name: doc.name })}"
                    title="${label("UseAsMask", { name: doc.name })}">B</button>
            </div>`).join("") || `<div class="lazopt-empty">
                <i class="fa-solid fa-layer-group" aria-hidden="true"></i>
                <span>${label(this.scene.regions.size ? "NoMatches" : "NoRegions")}</span>
                ${this.scene.regions.size ? button("resetSearch", "ResetSearch") : ""}
            </div>`;
    }

    refreshOperation() {
        const operation = this.getInput("operation").value;
        const intersection = OPERATIONS[operation].clip === "intersection";
        this.root.querySelector('[data-field="output"]').hidden = intersection;
        this.root.querySelector('[data-field="name"]').hidden = !intersection && this.getInput("output").value === "modify";
        this.root.querySelector("[data-operation-detail]").textContent = t(OPERATIONS[operation].detail);
    }

    refreshBusy() {
        const root = this.root;
        for (const control of root.querySelectorAll(".dialog-content :is(button, input, select), [data-editor-action]")) {
            control.disabled = this.busy;
        }
        const action = name => root.querySelector(`[data-editor-action="${name}"]`);
        const issue = this.selectionIssue();
        action("apply").disabled = action("preview").disabled = this.busy || Boolean(issue);
        this.renderStatus(issue);
        const record = this.history.latest(this.scene);
        action("undo").hidden = !record;
        action("undo").disabled = this.busy || !record;
        action("undo").lastChild.textContent = t(record?.partial ? "Recover" : "Undo");
        action("cancel").hidden = !this.cancellable;
        action("cancel").disabled = !this.cancellable;
        action("clearMasks").disabled = this.busy || !this.maskIds.size;
        action("clearDrawings").disabled = this.busy || !this.drawings.length;
        action("clearPreview").disabled = this.busy || !this.preview;
        action("clearPreview").hidden = !this.preview;
    }

    assign(slot, docs) {
        if (!docs.length) return ui.notifications.warn(t("NoSelection"));
        if (slot === "source") {
            this.sourceId = docs[0].id;
            this.maskIds.delete(this.sourceId);
        } else {
            for (const doc of docs) if (doc.id !== this.sourceId) this.maskIds.add(doc.id);
        }
        this.setPreview(null);
        this.status(t("Ready"));
        this.refresh();
    }

    bind() {
        if (this.closed) return;
        const root = this.root;
        const form = root.querySelector("form");
        form.classList.add("lazopt-form-layout", "lazopt-tool");
        form.dataset.density = "compact";
        const footer = form.querySelector(".form-footer");
        footer.classList.add("lazopt-form-actions");
        const tools = form.querySelector("[data-editor-tools]");
        if (tools) {
            footer.append(...tools.children);
            tools.remove();
            footer.prepend(footer.querySelector(".lazopt-form-status"));
            footer.querySelector('[data-editor-action="apply"]').classList.add("lazopt-primary-action");
        }
        this.refresh();
        if (form.dataset.editorBound) return;
        form.dataset.editorBound = "true";
        form.addEventListener("keydown", event => {
            if (event.key === "Enter" && event.target.matches('input:is([type="text"],[type="search"])')) {
                event.preventDefault();
            }
        });
        form.addEventListener("input", event => {
            if (event.target.name === "search") {
                this.refreshRegions();
                this.refreshBusy();
            }
        });
        form.addEventListener("change", event => {
            const { name } = event.target;
            if (name === "showMasks" || name === "showPreview") return this.repaint();
            if (!["operation", "output", "name", "deleteMasks"].includes(name)) return;
            this.setPreview(null);
            this.status(t("Ready"));
            this.refreshOperation();
            this.refreshBusy();
        });
        form.addEventListener("dragstart", event => {
            const region = this.scene.regions.get(event.target.closest("[data-regions] [data-id]")?.dataset.id);
            if (!region || this.busy) return event.preventDefault();
            event.dataTransfer.setData("text/plain", JSON.stringify({ type: "Region", uuid: region.uuid }));
            event.dataTransfer.effectAllowed = "copy";
        });
        for (const slot of form.querySelectorAll("[data-slot]")) {
            slot.addEventListener("dragover", event => {
                if (this.busy) return;
                event.preventDefault();
                event.dataTransfer.dropEffect = "copy";
                slot.classList.add("lazopt-dragover");
            });
            slot.addEventListener("dragleave", event => {
                if (!slot.contains(event.relatedTarget)) slot.classList.remove("lazopt-dragover");
            });
            slot.addEventListener("drop", event => void this.drop(event, slot));
        }
        form.addEventListener("click", event => {
            const control = event.target.closest("[data-editor-action]");
            if (control) this.click(control);
        });
    }

    async drop(event, slot) {
        event.preventDefault();
        event.stopPropagation();
        slot.classList.remove("lazopt-dragover");
        if (this.busy || this.closed) return;
        const text = event.dataTransfer.getData("text/plain") || event.dataTransfer.getData("application/json");
        try {
            let data;
            try {
                data = JSON.parse(text);
            } catch {
                data = { uuid: text.trim() };
            }
            const id = data?.type === "Region" && (!data.sceneId || data.sceneId === this.scene.id)
                ? data.id ?? data._id : undefined;
            const region = data?.uuid ? await fromUuid(data.uuid) : this.scene.regions.get(id);
            if (this.closed || this.busy || canvas.scene !== this.scene) return;
            if (region?.documentName !== "Region" || region.parent !== this.scene) throw regionError("WrongDrop");
            this.assign(slot.dataset.slot, [region]);
        } catch (error) {
            if (!this.closed) ui.notifications.warn(error.message);
        }
    }

    click(control) {
        const action = control.dataset.editorAction;
        if (action === "cancel" && this.cancellable) {
            this.cancelled = true;
            this.status(t("Cancelling"));
            return;
        }
        if (this.busy || this.closed) return;
        if (action === "resetSearch") {
            const search = this.getInput("search");
            search.value = "";
            search.focus();
            return this.refreshRegions();
        }
        if (action === "source" || action === "masks") return this.assign(action, this.selected());
        if (action === "listSource" || action === "listMask") {
            const doc = this.scene.regions.get(control.closest("[data-id]").dataset.id);
            if (doc) this.assign(action === "listSource" ? "source" : "masks", [doc]);
            return;
        }
        const tasks = {
            preview: () => this.previewOrApply(false), apply: () => this.previewOrApply(true),
            undo: () => this.undo(), draw: () => this.draw(),
            optimizePicked: () => this.optimize(false), optimizeAll: () => this.optimize(true)
        };
        if (Object.hasOwn(tasks, action)) return void this.run(tasks[action]);
        if (action === "removeMask") this.maskIds.delete(control.dataset.id);
        if (action === "clearMasks") this.maskIds.clear();
        if (action === "removeDrawing") this.drawings.splice(Number(control.dataset.id), 1);
        if (action === "clearDrawings") this.drawings.length = 0;
        this.setPreview(null);
        this.status(t("Ready"));
        this.refresh();
    }

    async run(task) {
        this.busy = true;
        this.cancelled = false;
        this.refreshBusy();
        try {
            this.checkCurrent();
            await task();
        } catch (error) {
            if (!this.closed) {
                this.status(this.cancelled ? t("Cancelled") : error.message, { state: this.cancelled ? "warning" : "error" });
                if (!this.cancelled) ui.notifications.warn(error.message);
            }
            if (!this.cancelled && !this.closed) log.debug(TOOL, error);
        } finally {
            this.busy = this.cancellable = false;
            if (!this.closed) this.refresh();
        }
    }

    async ask(title, content, accept = "Apply") {
        this.checkCurrent();
        const Dialog = foundry.applications.api.DialogV2;
        let review;
        const close = () => review?.close({ force: true, animate: false }).catch(error => log.error(TOOL, error));
        this.lifetime.signal.addEventListener("abort", close, { once: true });
        try {
            return await Dialog.wait({
                classes: [TOOL], window: { title }, position: { width: 540 }, content,
                render: (_event, app) => {
                    review = app;
                    if (this.closed) void close();
                },
                buttons: [
                    ...(accept ? [{ action: "accept", label: key(accept), icon: "fa-solid fa-check", callback: () => true }] : []),
                    { action: "cancel", label: key(accept ? "Cancel" : "Close"), default: true }
                ]
            }) === true;
        } finally {
            this.lifetime.signal.removeEventListener("abort", close);
        }
    }

    async previewOrApply(apply) {
        const plan = calculatePlan(this.scene, {
            sourceId: this.sourceId, maskIds: [...this.maskIds], drawings: this.drawings,
            operation: this.getInput("operation").value, output: this.getInput("output").value,
            name: this.getInput("name").value.trim(), deleteMasks: this.getInput("deleteMasks").checked
        });
        this.setPreview(plan);
        const stats = { shapes: plan.result.length, vertices: vertexCount(plan.result) };
        this.status(t("PreviewStats", stats));
        if (!apply) return;

        const list = (items, verb) => items.map(name => `<li>${label(verb, { name })}</li>`);
        const inputName = id => plan.inputs.get(id)?.name ?? id;
        if (!await this.ask(plan.label, `
            <ul>${[
                ...list(plan.creates.map(data => data.name), "WillCreate"),
                ...list(plan.updates.map(data => inputName(data._id)), "WillUpdate"),
                ...list(plan.deletes.map(inputName), "WillDelete")
            ].join("")}</ul>
            <p>${label("PreviewStats", stats)}</p>
            ${plan.creates.length ? hint("InheritHint") : ""}
            ${plan.deletes.length ? hint("DeleteHint") : ""}
            ${hint("UndoHint")}`)) return;

        await this.commit(plan);
        if (this.closed) return;
        this.drawings.length = 0;
        this.maskIds = new Set([...this.maskIds].filter(id => this.scene.regions.has(id)));
        if (!this.scene.regions.has(this.sourceId)) this.sourceId = plan.creates[0]?._id;
        this.setPreview(null);
        this.status(t("Done"), { state: "success" });
        ui.notifications.info(t("Done"));
    }

    async commit(plan) {
        this.status(t("Writing"), { state: "loading" });
        await this.history.commit(this.scene, plan, () => {
            this.checkCurrent();
            if (plan.geometryContext != null && plan.geometryContext !== gridContext(this.scene)) {
                throw regionError("GridChanged");
            }
        });
    }

    async undo() {
        const record = this.history.latest(this.scene);
        if (!record) return;
        const accepted = await this.ask(t(record.partial ? "Recover" : "Undo"),
            `<p>${label("UndoOperation", { name: record.label })}</p>${hint("UndoHint")}`, "Restore");
        if (!accepted) return;
        this.status(t("Writing"), { state: "loading" });
        await this.history.undo(this.scene, record, () => this.checkCurrent());
        this.setPreview(null);
        this.status(t("Undone"), { state: "success" });
        ui.notifications.info(t("Undone"));
        if (!this.scene.regions.has(this.sourceId)) this.sourceId = undefined;
        this.maskIds = new Set([...this.maskIds].filter(id => this.scene.regions.has(id)));
    }

    async draw() {
        const tool = this.getInput("drawTool").value;
        const tolerance = Number(this.getInput("tolerance").value);
        this.setPreview(null);
        try {
            await this.app.minimize();
            this.checkCurrent();
            const path = await drawOnCanvas(tool, tolerance, this.lifetime.signal);
            if (this.closed) return;
            if (path) this.drawings.push(path);
            this.status(t(path ? "Drawn" : "Cancelled"));
        } finally {
            if (!this.closed) {
                await this.app.maximize();
                this.fitWindow();
            }
        }
    }

    async optimize(all) {
        const ids = all ? [...this.scene.regions.keys()] : [...new Set([
            this.sourceId, ...this.maskIds, ...this.selected().map(doc => doc.id)
        ].filter(Boolean))];
        if (!ids.length) throw regionError("NoRegions");
        this.cancellable = true;
        this.refreshBusy();
        const { changes, skipped, plan } = await inspectRegions(this.scene, ids, () => this.checkCurrent(),
            (count, total) => this.status(t("Checking", { count, total }), { state: "loading", done: count, total }));
        this.cancellable = false;
        this.refreshBusy();
        const summary = t("OptimizeSummary", { total: ids.length, count: changes.length, skipped: skipped.length });
        this.status(summary);
        const report = (items, render) => `<ul>${items.slice(0, 100).map(render).join("")}</ul>
            ${items.length > 100 ? hint("ReportLimit", { count: items.length - 100 }) : ""}`;
        if (changes.length > 100 || skipped.length > 100) console.info(t("Optimize"), { changes, skipped });
        const accepted = await this.ask(t("Optimize"), `
            <p>${escapeHTML(summary)}</p>
            ${changes.length ? report(changes, item => `<li>${label("OptimizeItem", {
                name: item.name, before: item.oldCount, after: item.shapes.length,
                oldVertices: item.oldVertices, newVertices: item.newVertices
            })}</li>`) : ""}
            ${skipped.length ? `<details><summary>${label("SkipReasons")}</summary>
                ${report(skipped, item => `<li>${label("SkippedItem", item)}</li>`)}</details>` : ""}
        `, changes.length ? "Apply" : null);
        if (!accepted) return;
        await this.commit(plan);
        this.setPreview(null);
        const message = t("Optimized", { count: changes.length });
        this.status(message, { state: "success" });
        ui.notifications.info(message);
    }
}
