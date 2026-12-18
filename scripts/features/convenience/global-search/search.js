import { findSettings, openSetting } from "./settings.js";

const LIMIT = 30;

export const DOCUMENT_TYPES = [
    "Actor", "Item", "Scene", "JournalEntry", "JournalEntryPage", "RollTable",
    "Macro", "Cards", "Card", "Playlist", "PlaylistSound", "ActiveEffect"
];

export function typeLabel(type) {
    const label = type !== "Setting" && CONFIG[type]?.documentClass?.metadata.label;
    return game.i18n.localize(label || `LAZOPT.Features.globalSearch.Types.${type}`);
}

function canReadPack(pack, config) {
    return config.searchPacks && pack?.visible && !config.excludedPacks.has(pack.collection);
}

function normalize(value) {
    return foundry.applications.ux.SearchFilter.cleanQuery(value).toLocaleLowerCase(game.i18n.lang);
}

function packRootName(pack) {
    const folder = pack.folder;
    return (folder?.ancestors?.at(-1) ?? folder)?.name ?? "";
}

export function findResults(query, config) {
    const search = normalize(query);
    if (search.length < 2) return [];
    const terms = search.split(/\s+/);

    const types = DOCUMENT_TYPES.filter(type => config.types.has(type));
    const results = [];
    if (types.length && (config.searchWorld || config.searchPacks)) {
        const matches = game.documentIndex.lookup(query, {
            documentTypes: types,
            limit: LIMIT,
            filterEntries: ({ uuid, pack, entry }) => pack
                ? canReadPack(game.packs.get(pack), config)
                : config.searchWorld && (entry.visible ?? foundry.utils.fromUuidSync(uuid)?.visible)
        });
        for (const { uuid, pack, documentName, entry } of Object.values(matches).flat()) {
            const collection = pack ? game.packs.get(pack) : null;
            results.push({
                id: uuid,
                pack,
                type: documentName,
                name: entry.name,
                source: collection ? [packRootName(collection), collection.title].filter(Boolean).join(" / ") : "",
                entry
            });
        }
    }

    if (config.searchPacks && config.types.has("Compendium")) {
        for (const pack of game.packs) {
            if (!canReadPack(pack, config)) continue;
            const title = normalize(pack.title);
            const words = title.split(/[^\p{L}\p{N}]+/u);
            if (terms.every(term => words.some(word => word.startsWith(term)))
                || title.includes(search)) {
                results.push({
                    id: pack.collection,
                    pack: pack.collection,
                    type: "Compendium",
                    name: pack.title,
                    source: packRootName(pack),
                    entry: pack
                });
            }
        }
    }

    if (config.types.has("Setting")) results.push(...findSettings(terms, normalize));

    const ranked = results.map(result => {
        const name = normalize(result.name);
        return { result, rank: name === search ? 0 : name.startsWith(search) ? 1 : 2 };
    });
    return ranked.sort((a, b) => a.rank - b.rank
        || a.result.name.localeCompare(b.result.name, game.i18n.lang)
        || a.result.source.localeCompare(b.result.source, game.i18n.lang))
        .slice(0, LIMIT).map(({ result }) => describeResult(result));
}

function describeResult({ entry, ...result }) {
    if (!entry) return result;
    const parent = entry.parent?.visible ? entry.parent : null;
    const folderRef = result.type === "Compendium" ? null : entry.folder ?? parent?.folder;
    const folder = typeof folderRef === "string"
        ? game.packs.get(result.pack)?.folders?.get(folderRef)
        : folderRef;
    const path = folder ? [...(folder.ancestors ?? [])].reverse().map(ancestor => ancestor.name) : [];
    if (folder) path.push(folder.name);
    if (parent) path.push(parent.name);

    return {
        ...result,
        path: path.join(" / "),
        image: entry.thumb || entry.img || (result.type === "JournalEntryPage" && entry.type === "image" ? entry.src : null)
    };
}

export function dragResult(result, config) {
    if (!result || !DOCUMENT_TYPES.includes(result.type)) return null;
    if (result.pack) {
        if (!canReadPack(game.packs.get(result.pack), config)) return null;
        return { type: result.type, uuid: result.id };
    }
    const doc = config.searchWorld && foundry.utils.fromUuidSync(result.id);
    return doc?.visible ? doc.toDragData() : null;
}

export async function openResult(result, config, signal) {
    if (result.type === "Setting") return openSetting(result, signal);
    const pack = result.pack ? game.packs.get(result.pack) : null;
    if (result.pack ? !canReadPack(pack, config) : !config.searchWorld) return false;
    if (result.type === "Compendium") {
        await pack.render(true);
        return true;
    }

    const doc = await foundry.utils.fromUuid(result.id);
    if (signal.aborted || !doc) return false;
    if (result.pack ? !canReadPack(game.packs.get(result.pack), config) : !doc.visible) return false;

    if (result.type === "Scene" && !result.pack) {
        await doc.view();
        return true;
    }
    const isPage = result.type === "JournalEntryPage";
    const sheet = isPage ? doc.parent?.sheet : doc.sheet;
    if (!sheet) return false;
    await sheet.render(true, isPage ? { pageId: doc.id } : {});
    return true;
}
