import { ARCHIVE_FORMAT, basename, browseDir, fetchJSON, findFile, settings } from "./util.js";

/** Загруженные каталоги: папка архива → { entries, filesByName }. Живут до обновления списка. */
const catalogCache = new Map();

export function clearArchiveCache() {
    catalogCache.clear();
}

/** Завершённые архивы в папке архивов, новые первыми. */
export async function listArchives() {
    let root;
    try {
        root = await browseDir(settings.archiveRoot);
    } catch {
        return [];
    }

    const results = await Promise.allSettled((root.dirs ?? []).map(async folder => {
        const listing = await browseDir(folder);
        const metaUrl = findFile(listing.files, "meta.json");
        if (!metaUrl) return null;

        const meta = await fetchJSON(metaUrl);
        // Без complete=true экспорт не дошёл до конца — такой архив не показываем.
        if (meta?.format !== ARCHIVE_FORMAT || !meta?.complete) return null;

        return { folder, meta };
    }));

    return results
        .filter(result => result.status === "fulfilled" && result.value)
        .map(result => result.value)
        .sort((a, b) => String(b.meta.createdAt).localeCompare(String(a.meta.createdAt)));
}

/** Каталог сцен архива и карта «имя файла → URL» для его контейнеров. */
export async function loadArchiveData(archive) {
    const cached = catalogCache.get(archive.folder);
    if (cached) return cached;

    const listing = await browseDir(archive.folder);
    const catalogUrl = findFile(listing.files, archive.meta.catalog ?? "catalog.json");
    if (!catalogUrl) throw new Error(game.i18n.localize("LAZOPT.Features.sceneArchive.Browser.NoCatalog"));

    const catalog = await fetchJSON(catalogUrl);
    if (catalog?.format !== ARCHIVE_FORMAT || !Array.isArray(catalog.entries)) {
        throw new Error(game.i18n.localize("LAZOPT.Features.sceneArchive.Browser.BadCatalog"));
    }

    const data = {
        entries: catalog.entries,
        filesByName: new Map((listing.files ?? []).map(path => [basename(path), path]))
    };

    catalogCache.set(archive.folder, data);
    return data;
}
