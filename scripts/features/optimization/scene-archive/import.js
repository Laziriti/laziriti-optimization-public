import { ARCHIVE_FORMAT, ensureWorldFolder, fetchJSON } from "./util.js";

/** Данные сцены из архива, подготовленные к созданию в мире. */
function prepareSource(stored, folderId) {
    const source = foundry.utils.deepClone(stored);
    delete source._stats;
    delete source.pack;
    delete source.sort;
    source.folder = folderId;
    source.active = false;
    source.navigation = false;
    return source;
}

/**
 * Импорт сцен из архива в мир.
 *
 * @param {object} options
 * @param {object[]} options.entries              Записи каталога.
 * @param {Map<string,string>} options.filesByName Контейнеры архива: имя файла → URL.
 * @param {"replace"|"skip"|"copy"} options.strategy Что делать, если сцена с таким id уже в мире.
 * @param {"structure"|"root"} options.folderMode Воссоздавать папки архива или класть в корень.
 * @param {() => boolean} [options.isCancelled]
 * @param {(done: number, total: number, name: string) => void} [options.onProgress]
 */
export async function importEntries({
    entries, filesByName, strategy, folderMode, isCancelled = () => false, onProgress = () => {}
}) {
    const SceneDoc = CONFIG.Scene.documentClass;
    const result = { created: [], replaced: [], skipped: [], errors: [], cancelled: false };

    // Каждый контейнер читается один раз.
    const byBucket = new Map();
    for (const entry of entries) {
        if (!byBucket.has(entry.bucket)) byBucket.set(entry.bucket, []);
        byBucket.get(entry.bucket).push(entry);
    }

    const folderIds = new Map();
    async function folderFor(entry) {
        if (folderMode !== "structure" || !entry.folderPath) return null;
        if (!folderIds.has(entry.folderPath)) folderIds.set(entry.folderPath, await ensureWorldFolder(entry.folderPath));
        return folderIds.get(entry.folderPath);
    }

    let done = 0;
    const total = entries.length;

    const failAll = (list, error) => {
        for (const entry of list) {
            done++;
            result.errors.push({ key: entry.key, name: entry.name, error });
        }
    };

    for (const [bucketName, bucketEntries] of byBucket) {
        if (isCancelled()) break;
        onProgress(done, total, bucketName);

        const bucketUrl = filesByName.get(bucketName);
        if (!bucketUrl) {
            failAll(bucketEntries, `${bucketName} не найден`);
            continue;
        }

        let bucket;
        try {
            bucket = await fetchJSON(bucketUrl);
        } catch (error) {
            failAll(bucketEntries, error?.message ?? String(error));
            continue;
        }

        if (bucket?.format !== ARCHIVE_FORMAT || !bucket.scenes) {
            failAll(bucketEntries, `Повреждён ${bucketName}`);
            continue;
        }

        for (const entry of bucketEntries) {
            if (isCancelled()) break;
            onProgress(done, total, entry.name);

            try {
                const stored = bucket.scenes[entry.key];
                if (!stored) throw new Error("Нет данных");

                const existing = stored._id ? game.scenes.get(stored._id) : null;

                if (existing && strategy === "skip") {
                    result.skipped.push({ key: entry.key, name: entry.name });
                } else if (existing && strategy === "replace") {
                    // Замена сохраняет папку, навигацию и активность сцены в мире.
                    const source = prepareSource(stored, null);
                    delete source._id;
                    delete source.folder;
                    delete source.active;
                    delete source.navigation;
                    delete source.navOrder;
                    const updated = await existing.update(source, { diff: false, recursive: false });
                    if (!updated) throw new Error("Замена сцены не выполнена");
                    result.replaced.push({ key: entry.key, name: updated.name });
                } else {
                    const source = prepareSource(stored, await folderFor(entry));
                    const copy = Boolean(existing && strategy === "copy");
                    if (copy) delete source._id;
                    if (isCancelled()) break;
                    const created = await SceneDoc.create(source, { keepId: !copy, renderSheet: false });
                    if (!created) throw new Error("Создание сцены не выполнено");
                    result.created.push({ key: entry.key, name: created.name });
                }
            } catch (error) {
                result.errors.push({ key: entry.key, name: entry.name, error: error?.message ?? String(error) });
            }

            done++;
        }
    }

    result.cancelled = isCancelled();
    onProgress(done, total, "");
    return result;
}
