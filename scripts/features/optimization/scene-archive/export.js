import { setToolStatus } from "../../../utils/tool-status.js";
import { createProgress, setupArchiveDialog, showMessage } from "./dialogs.js";
import { mountSelects, selectHTML } from "./select.js";
import {
    ARCHIVE_FORMAT, ARCHIVE_VERSION, GC_PAUSE_EVERY, GC_PAUSE_MS, INDIVIDUAL_CONCURRENCY,
    UploadPipe, clearPack, documentFolderPath, ensureDir, esc, exportText as t, formatBytes, formatDuration,
    loadOne, packPackage, packType, safeRun, settings, sleep,
    slugify, timestampId, toArray, uploadJSON
} from "./util.js";

/** Активные модули, у которых есть компендиумы сцен. */
function collectModules() {
    const modules = new Map();

    for (const pack of game.packs) {
        if (packType(pack) !== "Scene") continue;

        const id = packPackage(pack);
        const module = id && game.modules.get(id);
        if (!module?.active) continue;

        if (!modules.has(id)) {
            modules.set(id, { id, title: module.title ?? id, version: module.version ?? "", packs: [] });
        }
        modules.get(id).packs.push(pack);
    }

    return [...modules.values()].sort((a, b) => a.title.localeCompare(b.title, "ru"));
}

const indexSize = pack => {
    if (Number.isFinite(pack.index?.size)) return pack.index.size;
    if (Array.isArray(pack.index)) return pack.index.length;
    return null;
};

/* ---------------------------------------------------- */
/*  Диалог экспорта                                     */
/* ---------------------------------------------------- */

export function showExportDialog(onFinished) {
    const modules = collectModules();

    if (!modules.length) {
        showMessage({
            title: t("Title"),
            icon: "fas fa-triangle-exclamation",
            summary: t("NoModules"), state: "warning"
        });
        return;
    }

    const moduleSelectHtml = selectHTML({
        name: "moduleId",
        value: modules[0].id,
        options: modules.map(m => ({ value: m.id, label: `${m.title} (${m.packs.length})` }))
    });

    const dialog = new foundry.applications.api.DialogV2({
        window: { title: t("Title"), icon: "fas fa-box-archive" },
        position: { width: 680 },
        content: `<section class="lazopt-section lazopt-export-source" data-tone="media">
            <h3 class="lazopt-heading"><i class="fas fa-boxes-stacked" aria-hidden="true"></i>
                <span>${esc(t("Packs"))}</span><small class="lazopt-badge" data-count-selected></small>
            </h3>
            <div class="lazopt-panel-body">
                <div class="lazopt-sa lazopt-export-module">${esc(t("Module"))}${moduleSelectHtml}</div>
                <div class="lazopt-export-tools">
                    <button type="button" data-select-all><i class="fas fa-check-double" aria-hidden="true"></i>${esc(t("All"))}</button>
                    <button type="button" data-select-none><i class="fas fa-xmark" aria-hidden="true"></i>${esc(t("None"))}</button>
                </div>
                <div class="lazopt-sa-export-packs" data-packs></div>
            </div>
        </section>
        <section class="lazopt-section" data-tone="gold">
            <h3 class="lazopt-heading"><i class="fas fa-box-archive" aria-hidden="true"></i>${esc(t("Archive"))}</h3>
            <div class="lazopt-panel-body">
                <div class="lazopt-export-fields">
                    <label>${esc(t("Name"))}<input name="archiveName" type="text" value="${esc(modules[0].title)}"></label>
                    <label>${esc(t("Size"))}<input name="bucketSize" type="number" value="10" min="0.5" max="100" step="0.5"></label>
                </div>
                <div class="lazopt-callout">${esc(t("Hint"))}</div>
            </div>
        </section>`,
        buttons: [
            {
                action: "export",
                label: t("Export"),
                icon: "fas fa-file-export",
                default: true,
                callback: async (_event, button) => {
                    const form = button.form;
                    const module = modules.find(m => m.id === form.elements.moduleId.value);
                    if (!module) return false;

                    const chosen = new Set(
                        [...form.querySelectorAll("input[name='pc']:checked")].map(input => input.value)
                    );
                    const packs = module.packs.filter(pack => chosen.has(pack.collection));
                    if (!packs.length) {
                        ui.notifications.warn(t("Empty"));
                        return false;
                    }

                    await safeRun(() => runExport({ ...module, packs }, {
                        archiveName: form.elements.archiveName.value.trim() || module.title,
                        bucketMB: Math.max(0.5, Number(form.elements.bucketSize.value) || 10)
                    }, onFinished));
                }
            },
            { action: "cancel", label: "COMMON.Cancel", icon: "fas fa-times" }
        ]
    });

    dialog.addEventListener("render", () => {
        const html = dialog.element;
        const moduleSelect = html.querySelector("[name='moduleId']");
        const selects = mountSelects(html);
        dialog.addEventListener("close", () => selects.forEach(select => select.destroy()), { once: true });
        const nameInput = html.querySelector("[name='archiveName']");
        const packList = html.querySelector("[data-packs]");
        const form = setupArchiveDialog(dialog, "export");
        form.querySelector("[role=combobox]").setAttribute("aria-label", t("Module"));
        const search = form.querySelector(".lazopt-sa-select-search input");
        if (search) {
            search.placeholder = t("Search");
            search.setAttribute("aria-label", search.placeholder);
        }
        const submit = form.querySelector('[data-action="export"]');

        const checks = () => [...packList.querySelectorAll("input[name='pc']")];

        function updateSummary() {
            const inputs = checks();
            const checked = inputs.filter(input => input.checked);
            let scenes = 0;
            let unknown = false;

            for (const input of checked) {
                const count = Number(input.dataset.count);
                if (input.dataset.count !== "" && Number.isFinite(count)) scenes += count;
                else unknown = true;
            }

            const selected = checked.length;
            form.querySelector("[data-count-selected]").textContent = selected;
            submit.disabled = !selected;
            setToolStatus(form, selected
                ? t(unknown ? "Unknown" : "Summary", { selected, total: inputs.length, scenes })
                : t("Empty"), { state: selected ? "idle" : "empty" });
        }

        function renderPacks(updateName) {
            const module = modules.find(m => m.id === moduleSelect.value);
            if (!module) {
                packList.innerHTML = "";
                updateSummary();
                return;
            }

            if (updateName) nameInput.value = module.title;

            packList.innerHTML = module.packs.map(pack => {
                const label = pack.metadata?.label ?? pack.title ?? pack.collection;
                const count = indexSize(pack);
                return `<label class="lazopt-choice">
                    <input type="checkbox" name="pc" value="${esc(pack.collection)}" data-count="${count ?? ""}" checked>
                    <span>${esc(label)} <small>${esc(pack.collection)}</small></span>
                    <small class="lazopt-badge">${count ?? "?"}</small>
                </label>`;
            }).join("");


            updateSummary();
        }

        const setAll = value => {
            checks().forEach(input => { input.checked = value; });
            updateSummary();
        };

        packList.addEventListener("change", updateSummary);
        moduleSelect.addEventListener("change", () => renderPacks(true));
        html.querySelector("[data-select-all]").addEventListener("click", event => {
            event.preventDefault();
            setAll(true);
        });
        html.querySelector("[data-select-none]").addEventListener("click", event => {
            event.preventDefault();
            setAll(false);
        });

        renderPacks(false);
    });

    dialog.render({ force: true });
}

/* ---------------------------------------------------- */
/*  Экспорт                                             */
/* ---------------------------------------------------- */

/** Сцена → данные для архива и запись каталога (без привязки к контейнеру). */
function serializeScene(pack, entry, document) {
    const folderPath = documentFolderPath(document, pack);
    const source = document.toObject();

    const background = document.initialLevel?.background?.src || source.background?.src || source.img || "";
    const preview = source.thumb || document.thumbnail || entry?.thumb || background;

    return {
        source,
        size: JSON.stringify(source).length,
        key: `${pack.collection}::${entry._id}`,
        background,
        preview,
        name: source.name ?? entry?.name ?? "?",
        width: source.width ?? null,
        height: source.height ?? null,
        folderPath
    };
}

/** Читаем весь пак одним запросом, а при сбое — небольшими порциями в порядке индекса. */
async function* readPack(pack, entries, progress) {
    try {
        let documents;
        try {
            const all = toArray(await pack.getDocuments());
            if (all.length) documents = new Map(all.map(doc => [doc.id, doc]));
        } catch { /* Переходим к поштучной загрузке. */ }

        if (documents) {
            for (const entry of entries) {
                if (progress.cancelled) return;
                const document = documents.get(entry._id);
                documents.delete(entry._id);
                yield { entry, document };
            }
            return;
        }

        for (let offset = 0; offset < entries.length && !progress.cancelled; offset += INDIVIDUAL_CONCURRENCY) {
            const batch = entries.slice(offset, offset + INDIVIDUAL_CONCURRENCY);
            const results = await Promise.all(batch.map(entry => loadOne(pack, entry, progress)));
            for (const result of results) {
                if (progress.cancelled) return;
                yield result;
            }
            clearPack(pack);
        }
    } finally {
        // Штатный clear сохраняет индекс и документы с открытыми окнами.
        clearPack(pack);
    }
}

export async function runExport(module, options, onFinished) {
    const progress = createProgress(module.title);
    try {
        await writeArchive(module, options, progress, onFinished);
        if (progress.cancelled) ui.notifications.warn(t("Stopped"));
    } finally {
        if (!progress.finished) await progress.finish();
    }
}

async function writeArchive(module, options, progress, onFinished) {
    const startedAt = Date.now();
    const archiveId = `${slugify(module.id)}-${timestampId()}-${foundry.utils.randomID(8)}`;
    const archiveDir = `${settings.archiveRoot}/${archiveId}`;
    const bucketLimit = Math.round(options.bucketMB * 1048576);

    let total = 0;
    let done = 0;
    let exported = 0;
    let bucketCount = 0;
    let sinceGc = 0;

    const errors = [];
    const packIndexes = [];
    const catalog = [];
    const pipe = new UploadPipe();

    let bucket = {};
    let bucketSize = 0;

    await ensureDir(archiveDir);
    progress.update(0, 0, t("Indexes"));

    for (const pack of module.packs) {
        if (progress.cancelled) break;

        try {
            const index = await pack.getIndex({
                fields: ["name", "thumb", "width", "height", "folder"]
            });
            const entries = toArray(index);
            if (entries.length) {
                packIndexes.push({ pack, entries });
                total += entries.length;
            }
        } catch (error) {
            errors.push({ pack: pack.collection, sceneId: null, name: null, error: error?.message ?? String(error) });
        }
    }

    if (progress.cancelled) {
        return;
    }


    const bucketName = number => `bucket-${String(number).padStart(4, "0")}.json`;

    async function flush() {
        if (!Object.keys(bucket).length) return;

        bucketCount++;
        await pipe.submit(archiveDir, bucketName(bucketCount), {
            format: ARCHIVE_FORMAT,
            version: ARCHIVE_VERSION,
            type: "scene-bucket",
            scenes: bucket
        });

        bucket = {};
        bucketSize = 0;
    }

    for (let p = 0; p < packIndexes.length; p++) {
        if (progress.cancelled) break;

        const { pack, entries } = packIndexes[p];
        const packLabel = pack.metadata?.label ?? pack.title ?? pack.collection;

        progress.update(done, total, t("Reading", {
            current: p + 1, total: packIndexes.length, pack: packLabel, count: entries.length
        }), true);

        const addScene = async (entry, document) => {
            const scene = serializeScene(pack, entry, document);

            if (bucketSize > 0 && bucketSize + scene.size > bucketLimit) await flush();
            if (progress.cancelled) return;

            bucket[scene.key] = scene.source;
            bucketSize += scene.size;

            catalog.push({
                key: scene.key,
                sourceId: entry._id,
                name: scene.name,
                bucket: bucketName(bucketCount + 1),
                packCollection: pack.collection,
                packLabel,
                preview: scene.preview,
                background: scene.background,
                width: scene.width,
                height: scene.height,
                folderPath: scene.folderPath,
                sourceModuleId: module.id
            });
            exported++;

            if (++sinceGc >= GC_PAUSE_EVERY) {
                sinceGc = 0;
                await sleep(GC_PAUSE_MS);
            }

            progress.update(done, total, `${packLabel} · ${scene.name}`);
        };

        for await (const { entry, document, error } of readPack(pack, entries, progress)) {
            if (progress.cancelled) break;
            done++;
            if (!document) {
                errors.push({ pack: pack.collection, sceneId: entry._id, name: entry.name, error: error?.message ?? t("MissingScene") });
                progress.update(done, total, packLabel);
                continue;
            }
            await addScene(entry, document);
        }
    }

    if (progress.cancelled) {
        await pipe.flush();
        return;
    }

    await flush();
    progress.update(total, total, t("Finalizing"), true);
    await pipe.flush();
    if (progress.cancelled) return;
    if (pipe.errors.length) throw new Error(pipe.errors.map(error => error.message).join(", "));

    catalog.sort((a, b) => a.name.localeCompare(b.name, "ru", { numeric: true, sensitivity: "base" }));

    const catalogUpload = await uploadJSON(archiveDir, "catalog.json", {
        format: ARCHIVE_FORMAT,
        version: ARCHIVE_VERSION,
        type: "scene-catalog",
        archiveId,
        entries: catalog
    });
    if (progress.cancelled) return;
    let uploaded = pipe.bytes + catalogUpload.bytes;

    if (errors.length) {
        const errorsUpload = await uploadJSON(archiveDir, "errors.json", {
            format: ARCHIVE_FORMAT,
            version: ARCHIVE_VERSION,
            type: "export-errors",
            errors
        });
        uploaded += errorsUpload.bytes;
    }

    if (progress.cancelled) return;

    // meta.json пишется последним: по нему архив считается завершённым.
    progress.publish();
    const metadata = await uploadJSON(archiveDir, "meta.json", {
        format: ARCHIVE_FORMAT,
        version: ARCHIVE_VERSION,
        type: "archive-meta",
        complete: true,
        archiveId,
        name: options.archiveName,
        createdAt: new Date().toISOString(),
        foundryVersion: game.version,
        source: { moduleId: module.id, moduleTitle: module.title, moduleVersion: module.version },
        sceneCount: exported,
        skippedCount: errors.length,
        bucketCount,
        catalog: "catalog.json"
    });

    uploaded += metadata.bytes;
    const elapsed = Date.now() - startedAt;
    await progress.finish();
    const summary = t("Result", { scenes: exported, errors: errors.length });
    if (errors.length) ui.notifications.warn(summary);
    else ui.notifications.info(summary);
    onFinished?.();

    const metrics = [
        `${t("Buckets")} · ${bucketCount}`,
        `${t("SizeWritten")} · ${formatBytes(uploaded)}`,
        `${t("Duration")} · ${formatDuration(elapsed)}`
    ];
    if (elapsed > 0) metrics.push(t("Rate", { rate: (exported * 1000 / elapsed).toFixed(1) }));
    showMessage({
        title: t("Complete"), width: 640,
        icon: errors.length ? "fas fa-triangle-exclamation" : "fas fa-check-circle",
        summary, state: errors.length ? "warning" : "success",
        details: errors.map(e => [e.pack, e.name || e.sceneId, e.error].filter(Boolean).join(" · ")),
        content: `<section class="lazopt-section" data-tone="media">
            <h3 class="lazopt-heading"><i class="fas fa-box-archive" aria-hidden="true"></i>
                <span>${esc(options.archiveName)}</span></h3>
            <div class="lazopt-panel-body">
                <div class="lazopt-export-stats">${metrics.map(item => `<span>${esc(item)}</span>`).join("")}</div>
                <div>${esc(t("Folder"))} <code>${esc(archiveDir)}</code></div>
            </div>
        </section><div class="lazopt-callout">${esc(t("Images"))}</div>`
    });
}
