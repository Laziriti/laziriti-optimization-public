import { setToolStatus } from "../../../utils/tool-status.js";
import { MODULE_ID } from "../../../constants.js";
import { log } from "../../../core/logger.js";
import { interfaceScale } from "../../../utils/applications.js";
import { asCsv, auditHistory, HISTORY_BYTES, HISTORY_COUNT } from "./reports.js";
import { availableCheck, CHECKS, QUICK, scanWorld } from "./scan.js";

import { RememberedWindowSize } from "../../../core/remembered-window-size.js";

const { ApplicationV2, HandlebarsApplicationMixin } = foundry.applications.api;
const ROOT = "LAZOPT.Features.worldAudit.";
const FLAG = "worldAuditIgnored";
const CATEGORIES = {
    Broken: ["BrokenImage", "BrokenSound", "BrokenMedia", "BrokenLink", "TokenActor", "MissingSound"],
    Limits: ["Walls", "Lights", "ImageSize", "ImageResolution", "AudioSize"],
    Review: ["OutsideFolder", "ActorToken", "DoorSound", "EmptyFolder", "ImageFormat", "AudioFormat"],
    Unverified: ["UnverifiedFile", "UnverifiedLink"]
};
const GROUPS = Object.values(CATEGORIES).flat();
const CATEGORY_BY_GROUP = new Map(Object.entries(CATEGORIES).flatMap(([category, groups]) =>
    groups.map(group => [group, category])));
const PAGE_SIZE = 50;
const SIDEBAR_TABS = {
    Actor: "actors", Cards: "cards", Compendium: "compendium", Item: "items", JournalEntry: "journal",
    Macro: "macros", Playlist: "playlists", RollTable: "tables", Scene: "scenes"
};
const localize = key => game.i18n.localize(ROOT + key);
const format = (key, data) => game.i18n.format(ROOT + key, data);
const ignored = () => Object.values(game.user.getFlag(MODULE_ID, FLAG) ?? {});

function compareReports(previous, current) {
    const currentIds = new Set(current.issues.map(issue => issue.id));
    const previousIds = new Set(previous.issues.map(issue => issue.id));
    return {
        added: new Set(current.issues.filter(issue => !previousIds.has(issue.id)).map(issue => issue.id)),
        gone: previous.issues.filter(issue => !currentIds.has(issue.id))
    };
}

async function openSource(doc) {
    if (doc.documentName === "Folder") {
        const tab = SIDEBAR_TABS[doc.type];
        if (!tab || !ui[tab]) return false;
        ui.sidebar.expand();
        ui.sidebar.changeTab(tab, "primary");
        return true;
    }
    if (doc.documentName === "JournalEntryPage" && doc.parent?.sheet) {
        await doc.parent.sheet.render({ force: true, pageId: doc.id });
        return true;
    }
    const sheet = doc.sheet ?? doc.parent?.sheet;
    if (!sheet) return false;
    if (sheet instanceof ApplicationV2) await sheet.render({ force: true });
    else await sheet.render(true);
    return true;
}

async function viewSource(doc, scene) {
    const viewedLevel = canvas.scene === scene ? canvas.level?.id : scene.initialLevel?.id;
    let level;
    if (doc.documentName === "Level") level = doc.id;
    else if (doc !== scene && (!viewedLevel || !doc.includedInLevel(viewedLevel))) {
        // У токена один собственный уровень, у остальных объектов может быть несколько.
        const tokenLevel = doc.documentName === "Token" ? doc.level : null;
        if (tokenLevel && scene.levels.has(tokenLevel)) level = tokenLevel;
        else level = [...scene.levels].find(candidate => doc.includedInLevel(candidate.id))?.id;
    }
    await scene.view(level ? { level } : {});
    if (!canvas.ready || canvas.scene !== scene || (level && canvas.level?.id !== level)) return false;
    if (doc === scene || doc.documentName === "Level") return true;
    const object = doc.object;
    if (!object) return false;
    object.layer.activate();
    object.control({ releaseOthers: true });
    await canvas.animatePan({ x: object.center.x, y: object.center.y, duration: 450 });
    return true;
}

export class WorldAuditApp extends RememberedWindowSize(HandlebarsApplicationMixin(ApplicationV2)) {
    static DEFAULT_OPTIONS = {
        id: "lazopt-world-audit",
        classes: ["lazopt-world-audit"],
        window: { title: ROOT + "Name", icon: "fa-solid fa-clipboard-check", resizable: true },
        actions: {
            preset(_event, button) {
                this.#checks = button.dataset.preset === "Quick" ? [...QUICK] : [...CHECKS];
                return this.render();
            },
            dashboard(_event, button) {
                this.#category = this.#category === button.dataset.category ? "" : button.dataset.category;
                this.#scope = "all";
                return this.#search("");
            },
            exportReport(_event, button) { return this.#export(button.dataset.format); },
            history(_event, button) { return this.#loadReport(Number(button.dataset.time)); },
            removeHistory(_event, button) { return this.#deleteHistory(Number(button.dataset.time)); },
            clearHistory() { return this.#deleteHistory(); },
            recheck(_event, button) {
                const issue = this.#rows.get(button.closest("[data-issue]")?.dataset.issue);
                if (issue && !this.#showIgnored && this.#scope !== "gone") return this.#scan(issue);
            },
            scan() { return this.#scan(); },
            cancel() { return this.#cancel(); },
            results() { return this.#switchView(false); },
            ignored() { return this.#switchView(true); },
            open(_event, button) { return this.#visit(button, false); },
            locate(_event, button) { return this.#visit(button, true); },
            ignore(_event, button) { return this.#changeIgnored(button, "add"); },
            restore(_event, button) { return this.#changeIgnored(button, "remove"); },
            toggleGroup(event, summary) {
                event.preventDefault();
                return this.#showGroup(summary, null);
            },
            page(_event, button) { return this.#showGroup(button, Number(button.dataset.page)); },
            scope(_event, button) { return this.#setScope(button.dataset.scope); },
            related(_event, button) { return this.#showRelated(button); },
            clearRelated() { return this.#showRelated(null); },
            clearFilters() {
                this.#category = "";
                if (!this.#showIgnored) this.#scope = "all";
                return this.#search("");
            },
            clearSearch() { return this.#search(""); },
            copy() { return this.#copy(); },
            askClear() { this.#confirmClear = true; return this.render(); },
            keepIgnored() { this.#confirmClear = false; return this.render(); },
            clearIgnored() { return this.#changeIgnored(null, "clear"); }
        }
    };

    static PARTS = {
        body: { template: `modules/${MODULE_ID}/templates/world-audit.hbs`, scrollable: [".lazopt-audit-list"] }
    };

    #getSettings;
    #run = null;
    #report = null;
    #comparison = null;
    #state = "Ready";
    #showIgnored = false;
    #confirmClear = false;
    #writing = false;
    #rows = new Map();
    #pages = new Map();
    #query = "";
    #scope = "all";
    #category = "";
    #filtersOpen = false;
    #related = null;
    #filtered = new Map();
    #progress = null;
    #checks = [...CHECKS];
    #target = "";
    #setupOpen = true;
    #groupBy = "Problem";
    #useCache = true;
    #cache = new Map();
    #history = [];
    #historyError = false;
    #initialHistory;

    constructor(getSettings) {
        super();
        this.#getSettings = getSettings;
    }

    _initializeApplicationOptions(options) {
        const config = super._initializeApplicationOptions(options);
        config.position.width = Math.min(760 * interfaceScale(), window.innerWidth - 32);
        config.position.height = Math.min(620 * interfaceScale(), window.innerHeight - 32);
        return config;
    }

    async _prepareContext(options) {
        if (game.world?.id && game.user.id) await (this.#initialHistory ??= this.#historyAction("read"));
        const exclusions = ignored();
        const excluded = new Set(exclusions.map(issue => issue.id));
        const active = (this.#report?.issues ?? []).filter(issue => !excluded.has(issue.id));
        const comparison = !this.#showIgnored && this.#comparison;
        const added = comparison ? active.filter(issue => comparison.added.has(issue.id)) : [];
        const gone = comparison ? comparison.gone.filter(issue => !excluded.has(issue.id)) : [];
        const related = !this.#showIgnored && this.#related;
        const historical = !related && !this.#showIgnored && this.#scope === "gone";
        const rows = this.#showIgnored ? exclusions : related ? active :
            this.#scope === "added" ? added : historical ? gone : active;
        const query = related ? "" : this.#query.toLocaleLowerCase();
        const category = related ? "" : this.#category;
        const counts = new Map();
        const resourceCounts = new Map();
        if (!this.#showIgnored && !historical && !related) {
            for (const issue of active) {
                if (issue.resourceKey) {
                    resourceCounts.set(issue.resourceKey, (resourceCounts.get(issue.resourceKey) ?? 0) + 1);
                }
            }
        }
        const byDocument = this.#groupBy === "Document" && !related;
        const sections = new Map();
        this.#rows = new Map();
        for (const issue of rows) {
            if (related && issue.resourceKey !== related.key) continue;
            if (query && ![issue.label, issue.parentName, issue.reference, issue.target, issue.uuid]
                .some(value => value?.toLocaleLowerCase().includes(query))) continue;
            const kind = CATEGORY_BY_GROUP.get(issue.group);
            counts.set(kind, (counts.get(kind) ?? 0) + 1);
            if (category && kind !== category) continue;
            const key = byDocument ? issue.rootUuid ?? issue.uuid : issue.group;
            if (!sections.has(key)) sections.set(key, []);
            sections.get(key).push(issue);
        }
        this.#filtered = sections;
        const documentLabel = key => {
            const row = sections.get(key)[0];
            return [row.sceneId ? localize("Kinds.Scene") : key.split(".")[0], row.rootName ?? row.label].join(" · ");
        };
        const keys = byDocument ? [...sections.keys()].sort((a, b) => documentLabel(a).localeCompare(documentLabel(b)))
            : GROUPS.filter(group => sections.has(group));
        const groups = keys.map(group => {
            const matches = sections.get(group);
            const count = matches.length;
            const section = { id: group, label: byDocument ? documentLabel(group) : localize(`GroupsFound.${group}`), count, open: this.#pages.has(group) };
            if (!section.open) return section;
            const pages = Math.ceil(count / PAGE_SIZE);
            const page = Math.min(this.#pages.get(group), pages);
            this.#pages.set(group, page);
            const magnitude = issue => issue.size ?? issue.count ?? Math.max(issue.width ?? 0, issue.height ?? 0);
            const items = matches.sort((a, b) => magnitude(b) - magnitude(a) ||
                a.label.localeCompare(b.label, game.i18n.lang) || a.id.localeCompare(b.id))
                .slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE).map(issue => {
                    this.#rows.set(issue.id, issue);
                    const total = resourceCounts.get(issue.resourceKey);
                    return { ...this.#row(issue), problem: byDocument && localize(`GroupsFound.${issue.group}`),
                        advice: localize(`Advice.${issue.group}`), relatedLabel: total > 1 ? format("UI.Related", { count: total }) : null };
                });
            return { ...section, items, previous: page > 1 ? page - 1 : null, next: page < pages ? page + 1 : null,
                pageLabel: pages > 1 ? format("UI.Page", { page, pages }) : null };
        });
        const status = this.#run ? localize("UI.Running") : this.#showIgnored
            ? format("UI.IgnoredCount", { count: rows.length }) : this.#state === "Finished"
                ? format(active.length ? "UI.Found" : "UI.Clean", { count: active.length })
                : localize(`UI.${this.#state}`);
        const report = this.#report;
        const hidden = (report?.issues.length ?? 0) - active.length;
        const scopes = comparison && !related ? [
            ["all", "AllFindings", active.length], ["added", "NewFindings", added.length], ["gone", "GoneFindings", gone.length]
        ].map(([value, label, count]) => ({ value, label: format(`UI.${label}`, { count }), selected: this.#scope === value })) : [];
        const categories = Object.keys(CATEGORIES).map(value => ({
            value, label: format("UI.CategoryOption", { category: localize(`Categories.${value}`),
                count: counts.get(value) ?? 0 }), selected: category === value
        }));
        const dashboard = Object.entries(CATEGORIES).map(([key, types]) => ({
            key, label: localize(`Categories.${key}`), count: active.filter(row => types.includes(row.group)).length,
            selected: category === key && this.#scope === "all" && !query
        }));
        const targets = this.#setupOpen ? [...(game.scenes ?? []), ...(game.folders ?? [])].map(doc => {
            const path = [doc.name];
            const seen = new Set([doc.uuid]);
            for (let parent = doc.folder; parent && !seen.has(parent.uuid); parent = parent.folder) {
                seen.add(parent.uuid);
                path.unshift(parent.name);
            }
            const kind = doc.documentName === "Folder" ? localize("Kinds.Folder") + " · " + doc.type : localize("Kinds.Scene");
            return { value: doc.uuid, selected: this.#target === doc.uuid, label: kind + " · " + path.join(" / ") };
        }).sort((a, b) => a.label.localeCompare(b.label)) : [];
        const settings = this.#getSettings() ?? {};
        const checks = CHECKS.map(key => ({ key, label: localize("Checks." + key), checked: this.#checks.includes(key),
            disabled: !availableCheck(key, settings) }));
        const canScan = checks.some(item => item.checked && !item.disabled);
        const plan = this.#checks.length === CHECKS.length ? "Full" :
            this.#checks.join() === QUICK.join() ? "Quick" : "Custom";
        const targetName = targets.find(item => item.selected)?.label ?? this.#targetName();
        if (this.#setupOpen && this.#target && !targets.some(item => item.selected)) {
            targets.unshift({ value: this.#target, label: localize("UI.MissingTarget"), selected: true });
        }
        return {
            ...await super._prepareContext(options),
            setupOpen: this.#setupOpen, targets, checks, canScan, targetName, plan: localize("UI." + plan),
            useCache: this.#useCache, quick: plan === "Quick", full: plan === "Full", byDocument,
            dashboard: report && !this.#showIgnored && !related && !this.#run ? dashboard : [],
            history: this.#history.map(entry => ({ time: entry.time, label: this.#caption(entry) })),
            historyHint: format("UI.HistoryHint", { count: HISTORY_COUNT, limit: HISTORY_BYTES / 1024 ** 2,
                size: (this.#history.reduce((sum, entry) => sum + entry.bytes, 0) / 1024 ** 2).toFixed(2) }),
            historyError: this.#historyError && localize(this.#historyError),
            caption: report && this.#caption(report), partial: report?.partial,
            scanDisabled: Boolean(this.#run || this.#writing || !canScan),
            ready: !this.#run && !this.#showIgnored && this.#state === "Ready",
            groups, status, showingIgnored: this.#showIgnored, blocked: Boolean(this.#run || this.#writing),
            confirmClear: this.#confirmClear, running: Boolean(this.#run), canClear: excluded.size > 0,
            invalidFolder: report?.invalidFolder, query: this.#query, category, categories, scopes,
            filtersOpen: this.#filtersOpen,
            selectedScope: scopes.find(scope => scope.selected && scope.value !== "all")?.label,
            selectedCategory: categories.find(item => item.selected)?.label,
            historical, related, canCopy: groups.length > 0 && !this.#run,
            resultsCount: active.length, ignoredCount: excluded.size,
            canSearch: !related && (rows.length > 0 || Boolean(query || category || comparison)),
            noMatches: Boolean(query || category || related || (comparison && this.#scope !== "all")) && !groups.length,
            summary: report && !this.#showIgnored && !this.#run
                ? format("UI.Summary", { files: report.fileCount, links: report.documentCount, hidden, cached: report.cached }) : null
        };
    }

    async _onRender(context, options) {
        await super._onRender(context, options);
        if (context.running) this.#updateProgress();
        else {
            const state = context.showingIgnored ? "idle"
                : this.#state === "Failed" ? "error" : this.#state === "Cancelled" ? "warning"
                : this.#state === "Ready" ? "empty" : context.resultsCount || context.invalidFolder ? "warning" : "success";
            if (this.element.querySelector(".lazopt-form-status")) setToolStatus(this.element, context.status, { state });
        }
        const setup = this.element.querySelector(".lazopt-audit-setup");
        setup?.addEventListener("toggle", () => {
            if (setup.open === this.#setupOpen || !setup.isConnected) return;
            this.#setupOpen = setup.open;
            if (setup.open) void this.render();
        });
        setup?.addEventListener("change", async event => {
            const input = event.target;
            if (input.name === "target") this.#target = input.value;
            if (input.name === "cache") this.#useCache = input.checked;
            if (input.name === "checks") this.#checks = CHECKS.filter(key =>
                key === input.value ? input.checked : this.#checks.includes(key));
            await this.render();
            const selector = input.name === "checks" ? `[name="checks"][value="${input.value}"]` : `[name="${input.name}"]`;
            this.element.querySelector(selector)?.focus();
        });
        const grouping = this.element.querySelector(".lazopt-audit-grouping");
        grouping?.addEventListener("change", () => {
            this.#groupBy = grouping.value;
            this.#pages.clear();
            return this.render();
        });
        const form = this.element.querySelector(".lazopt-audit-search");
        form?.addEventListener("submit", async event => {
            event.preventDefault();
            await this.#search(form.elements.query.value);
        });
        const filters = this.element.querySelector(".lazopt-audit-options");
        filters?.addEventListener("toggle", () => { this.#filtersOpen = filters.open; });
        const category = this.element.querySelector(".lazopt-audit-category");
        category?.addEventListener("change", async () => {
            this.#category = category.value;
            this.#resetPages();
            await this.render();
            this.element?.querySelector(".lazopt-audit-category")?.focus();
        });
    }

    #resetPages() {
        for (const group of this.#pages.keys()) this.#pages.set(group, 1);
    }

    async #search(value) {
        this.#query = value.trim();
        this.#resetPages();
        await this.render();
        this.element?.querySelector(".lazopt-audit-search input")?.focus();
    }

    async #setScope(scope) {
        if (!this.#comparison || this.#showIgnored || !["all", "added", "gone"].includes(scope)) return;
        if (this.#scope === scope) return;
        this.#scope = scope;
        this.#resetPages();
        await this.render();
        this.element?.querySelector(`[data-scope="${scope}"]`)?.focus();
    }

    async #showRelated(button) {
        let issueId;
        if (!button) {
            if (!this.#related) return;
            issueId = this.#related.issueId;
            this.#pages = this.#related.pages;
            this.#related = null;
        } else {
            const issue = this.#rows.get(button.closest("[data-issue]")?.dataset.issue);
            if (!issue?.resourceKey || this.#related) return;
            const key = issue.resourceKey;
            this.#related = { key, issueId: issue.id, reference: issue.reference, pages: this.#pages };
            this.#pages = new Map(this.#report.issues.filter(row => row.resourceKey === key).map(row => [row.group, 1]));
        }
        await this.render();
        if (this.#related) this.element?.querySelector('[data-action="clearRelated"]')?.focus();
        else {
            const row = Array.from(this.element?.querySelectorAll?.("[data-issue]") ?? [])
                .find(element => element.dataset.issue === issueId);
            (row?.querySelector('[data-action="related"]') ?? this.element?.querySelector(".lazopt-audit-category"))?.focus();
        }
    }

    async #copy() {
        const heading = [localize("Name"), game.world?.title].filter(Boolean).join(" · ");
        const lines = [heading];
        for (const [group, issues] of this.#filtered) {
            if (!issues?.length) continue;
            lines.push("", `${GROUPS.includes(group) ? localize(`GroupsFound.${group}`) : group} (${issues.length})`);
            for (const issue of issues) {
                const { title, field, reference, detail } = this.#row(issue);
                lines.push(`- ${[!GROUPS.includes(group) && localize('GroupsFound.' + issue.group), title, field, reference, detail, issue.uuid].filter(Boolean).join(" · ")}`);
            }
        }
        if (lines.length === 1) return;
        try {
            await game.clipboard.copyPlainText(lines.join("\n"));
            ui.notifications.info(localize("UI.Copied"));
        } catch (error) {
            log.error("World audit clipboard:", error);
            ui.notifications.error(localize("UI.CopyFailed"));
        }
    }

    #updateProgress() {
        if (!this.#run || !this.element?.querySelector(".lazopt-form-status")) return;
        const message = this.#progress ? format("UI.Progress", this.#progress) : localize("UI.Collecting");
        setToolStatus(this.element, message, { state: "loading", ...this.#progress });
    }

    async #showGroup(control, page) {
        const details = control.closest("details[data-group]");
        const group = details.dataset.group;
        if (page === null && this.#pages.has(group)) this.#pages.delete(group);
        else this.#pages.set(group, page ?? 1);
        await this.render();
        const section = this.element?.querySelector(`details[data-group="${group}"]`);
        const target = page === null ? section?.querySelector("summary") : section?.querySelector(".lazopt-audit-page");
        target?.focus({ preventScroll: true });
    }

    #row(issue) {
        const kind = localize(`Kinds.${issue.kind}`);
        const title = [kind, issue.parentName, issue.label].filter(Boolean).join(" · ");
        let detail;
        if (issue.count !== undefined) detail = format("UI.CountLimit", issue);
        if (issue.size !== undefined) detail = format("UI.SizeLimit", { ...issue, size: issue.size.toFixed(2) });
        if (issue.width !== undefined) detail = format("UI.ResolutionLimit", issue);
        if (issue.group === "UnverifiedFile") {
            detail = [issue.status && format("UI.HTTPStatus", issue),
                ...(issue.unchecked ?? []).map(reason => localize(`Reasons.${reason}`))].filter(Boolean).join(" · ");
        }
        const slot = issue.slot.split(":").at(-1);
        const field = ["thumb", "ring", "animation", "playlist", "public", "chat", "poster"].includes(slot)
            ? localize(`Slots.${slot}`) : null;
        return { id: issue.id, title, detail, field, reference: issue.reference ?? issue.target,
            canLocate: Boolean(issue.sceneId) };
    }

    #switchView(showIgnored) {
        if (this.#showIgnored === showIgnored) return;
        this.#showIgnored = showIgnored;
        this.#confirmClear = false;
        this.#related = null;
        this.#pages.clear();
        return this.render();
    }

    #targetName() {
        if (!this.#target) return localize("UI.World");
        const [type, id] = this.#target.split(".");
        return (type === "Scene" ? game.scenes : game.folders)?.get?.(id)?.name ?? this.#target;
    }

    #caption(report) {
        const plan = report.checks.filter(key => availableCheck(key, report.settings))
            .map(key => localize("Checks." + key)).join(", ");
        return [new Date(report.time).toLocaleString(game.i18n.lang), report.targetName,
            plan, format("UI.Found", { count: report.count ?? report.issues.length })].join(" · ");
    }

    async #historyAction(action, report) {
        if (!game.world?.id || !game.user.id) return;
        try {
            const result = await auditHistory(action, report);
            if (action === "load") {
                if (!result) throw new Error("Missing audit snapshot");
                return result;
            }
            this.#history = result;
            this.#historyError = false;
        } catch (error) {
            this.#historyError = action === "save" ? "UI.HistorySaveError" : "UI.HistoryError";
            log.error("World audit history:", error);
        }
    }

    async #deleteHistory(time) {
        if (this.#writing || this.#run) return;
        const entry = this.#history.find(item => item.time === time);
        if (time !== undefined && !entry) return;
        this.#writing = true;
        try {
            await this.#historyAction(entry ? "remove" : "clear", entry);
        } finally {
            this.#writing = false;
        }
        if (!this.rendered) return;
        await this.render();
        const history = this.element?.querySelector(".lazopt-audit-history");
        if (history) {
            history.open = true;
            history.querySelector("summary")?.focus({ preventScroll: true });
        }
    }

    async #loadReport(time) {
        const summary = this.#history.find(item => item.time === time);
        if (!summary || this.#run || this.#writing) return;
        this.#writing = true;
        let entry;
        try {
            entry = await this.#historyAction("load", summary);
        } finally {
            this.#writing = false;
        }
        if (!this.rendered) return;
        if (!entry) return this.render();
        this.#report = entry;
        this.#comparison = null;
        this.#scope = "all";
        this.#related = null;
        this.#pages.clear();
        this.#category = this.#query = "";
        this.#state = "Finished";
        this.#setupOpen = false;
        this.#target = entry.target;
        this.#checks = [...entry.checks];
        return this.render();
    }

    #export(type) {
        const rows = [...this.#filtered.values()].flat().map(issue => ({
            ...issue, advice: localize("Advice." + issue.group)
        }));
        const json = type === "json";
        const data = json ? JSON.stringify(rows, null, 2) : asCsv(rows);
        foundry.utils.saveDataToFile(data, json ? "application/json" : "text/csv;charset=utf-8",
            `world-audit-${Date.now()}.${type}`);
    }

    async #scan(issue) {
        if (this.#run || this.#writing || !this.#getSettings()) return;
        const previous = this.#report;
        const settings = { ...this.#getSettings() };
        const checks = issue ? previous.checks : [...this.#checks];
        const target = issue ? previous.target : this.#target;
        const settingsKey = JSON.stringify([target, checks, Object.entries(settings).sort(([a], [b]) => a.localeCompare(b))]);
        const targetName = this.#targetName();
        if (issue && settingsKey !== previous.settingsKey) {
            ui.notifications.warn(localize("UI.ChangedSettings"));
            return;
        }
        if (target && ![...game.scenes, ...game.folders].some(doc => doc.uuid === target)) {
            ui.notifications.warn(localize("UI.MissingTarget"));
            return;
        }
        if (!this.#useCache) this.#cache.clear();
        const run = this.#run = new AbortController();
        this.#progress = null;
        this.#showIgnored = false;
        this.#confirmClear = false;
        try {
            await this.render();
            run.signal.throwIfAborted();
            const report = await scanWorld(settings, {
                signal: run.signal, checks, target, recheck: issue,
                cache: this.#useCache ? this.#cache : undefined,
                onProgress: (done, total, phase) => {
                    if (phase === "collect" || this.#run !== run) return;
                    this.#progress = { done, total };
                    if (done === 0 || done === total || done % 10 === 0) this.#updateProgress();
                }
            });
            run.signal.throwIfAborted();
            if (issue) {
                // Перепроверяем все поля одного документа, включая изменённые пути и ссылки.
                const others = previous.issues.filter(row => row.uuid !== issue.uuid);
                this.#report = { ...previous, partial: true, issues: others.concat(report.issues) };
                this.#comparison = null;
                this.#scope = "all";
                ui.notifications.info(localize(report.issues.some(row => row.id === issue.id)
                    ? "UI.StillFound" : "UI.NoLongerFound"));
            } else {
                const latest = this.#history[0];
                const baseline = previous ?? (latest?.settingsKey === settingsKey
                    ? await this.#historyAction("load", latest) : null);
                run.signal.throwIfAborted();
                this.#comparison = baseline?.settingsKey === settingsKey ? compareReports(baseline, report) : null;
                if (!this.#comparison) this.#scope = "all";
                this.#report = { ...report, settingsKey, settings, target, targetName, checks, time: Date.now() };
                this.#setupOpen = false;
            }
            this.#related = null;
            this.#resetPages();
            this.#state = "Finished";
        } catch (error) {
            if (!run.signal.aborted) {
                this.#state = "Failed";
                log.error("World audit:", error);
            }
        } finally {
            if (this.#run === run) {
                this.#run = null;
                if (!issue && this.#state === "Finished") {
                    this.#writing = true;
                    try { await this.#historyAction("save", this.#report); }
                    finally { this.#writing = false; }
                }
                if (this.rendered) await this.render();
            }
        }
    }

    #cancel() {
        if (!this.#run) return;
        this.#run?.abort();
        this.#run = null;
        this.#state = "Cancelled";
        if (this.rendered) return this.render();
    }

    async close(options) {
        if (this.#run) {
            this.#run.abort();
            this.#run = null;
            this.#state = "Cancelled";
        }
        this.#confirmClear = false;
        return super.close(options);
    }

    async #visit(button, locate) {
        const issue = this.#rows.get(button.closest("[data-issue]")?.dataset.issue);
        if (!issue) return;
        button.disabled = true;
        try {
            const doc = await foundry.utils.fromUuid(issue.uuid);
            const scene = locate ? game.scenes.get(issue.sceneId) : null;
            const visited = doc && (locate ? scene && await viewSource(doc, scene) : await openSource(doc));
            if (!visited) ui.notifications.warn(localize(locate ? "UI.CannotLocate" : "UI.CannotOpen"));
        } catch (error) {
            log.error("World audit navigation:", error);
            ui.notifications.warn(localize(locate ? "UI.CannotLocate" : "UI.CannotOpen"));
        } finally {
            button.disabled = false;
        }
    }

    async #changeIgnored(button, action) {
        if (this.#writing || this.#run) return;
        const issue = button && this.#rows.get(button.closest("[data-issue]")?.dataset.issue);
        if (action !== "clear" && !issue) return;
        this.#writing = true;
        if (button) button.disabled = true;
        try {
            if (action === "clear") await game.user.unsetFlag(MODULE_ID, FLAG);
            else {
                // Обновляем одну запись, чтобы параллельные сессии не затирали соседние исключения.
                const key = encodeURIComponent(issue.id).replaceAll(".", "%2E");
                const value = action === "add" ? issue : new foundry.data.operators.ForcedDeletion();
                await game.user.setFlag(MODULE_ID, FLAG, { [key]: value });
            }
            this.#confirmClear = false;
        } catch (error) {
            log.error("World audit exclusions:", error);
            ui.notifications.error(localize("UI.SaveFailed"));
        } finally {
            this.#writing = false;
            if (this.rendered) await this.render();
        }
    }
}
