import { referenceKey } from "./markup.js";

export const DEFAULT_LINK_OPTIONS = Object.freeze({ processLinks: true, linkDepth: 1, maxLinksPerElement: 5 });
const ITEM_REFERENCE = /^(?:Compendium\.[^.]+\.[^.]+\.[^.]+|Item\.[^.]+)$/;

export function itemSourceKeys(item) {
    const sources = [item._stats?.compendiumSource, item._stats?.duplicateSource,
        item.getFlag?.("dnd5e", "sourceId"), item.getFlag?.("core", "sourceId")];
    return sources.filter(source => typeof source === "string" && /^(?:Compendium\.|Item\.)/.test(source))
        .map(referenceKey);
}

/** Обходим ссылки послойно и загружаем только выбранные документы, одним запросом на компендиум за слой. */
export async function loadLinkedItems(snapshot, actor, signal, { game, parseUuid, scan }, settings) {
    if (!settings.processLinks) return { records: [], timedOut: false };
    const { links } = snapshot;
    const players = game.user.isGM ? [...game.users].filter(user => !user.isGM && !user.isBanned) : [game.user];
    const owners = players.filter(user => actor.testUserPermission(user, "OWNER"));
    const readers = owners.length ? owners : players.length ? players : [game.user];
    const requested = new Set();
    const records = [];
    const packAccess = new Map();
    let timedOut = false;
    let sources = [
        ...snapshot.items, ...snapshot.effects, { description: snapshot.bastion[1] },
        ...snapshot.biography.map(([, description]) => ({ description }))
    ];

    for (let depth = 1; depth <= settings.linkDepth && sources.length; depth += 1) {
        signal.throwIfAborted();
        const keys = new Set();
        for (const source of sources) {
            const candidates = new Set();
            for (const key of referencesIn(source)) {
                if (!ITEM_REFERENCE.test(key) || links.has(key)) continue;
                candidates.add(key);
                if (candidates.size >= settings.maxLinksPerElement) break;
            }
            for (const key of candidates) {
                if (!requested.has(key)) keys.add(key);
                requested.add(key);
            }
        }
        if (!keys.size) break;
        const loaded = await loadLayer(keys);
        signal.throwIfAborted();
        sources = [];
        for (const key of keys) {
            const item = loaded.get(key);
            if (!item || links.has(key)) continue;
            const canonical = referenceKey(item.uuid);
            if (links.has(canonical)) {
                links.set(key, links.get(canonical));
                continue;
            }
            const record = snapshot.makeItem(item, `lazopt-item-ref-${records.length + 1}`);
            const { id, name, unidentified } = record;
            const target = { id, name, unidentified };
            for (const alias of [key, canonical, ...itemSourceKeys(item)]) {
                if (alias && !links.has(alias)) links.set(alias, target);
            }
            records.push(record);
            sources.push(record);
        }
    }
    return { records, timedOut };

    function* referencesIn({ description, activities }) {
        yield* scan(description);
        for (const activity of activities ?? []) yield* scan(activity.description);
    }

    function canRead(item) {
        return item?.documentName === "Item" && !item.invalid
            && readers.every(user => item.testUserPermission(user, "OBSERVER"));
    }

    async function loadLayer(keys) {
        const found = new Map();
        const byPack = new Map();
        for (const key of keys) {
            if (key.startsWith("Item.")) {
                const id = key.slice("Item.".length);
                const item = game.items.get(id) ?? game.items.getName(id);
                if (canRead(item)) found.set(key, item);
                continue;
            }

            let parsed;
            try {
                parsed = parseUuid(key);
            } catch {
                continue;
            }
            const pack = parsed?.collection;
            if (pack?.documentName !== "Item" || parsed.embedded?.length || !parsed.id) continue;
            if (!packAccess.has(pack)) packAccess.set(pack, readers.every(user => pack.testUserPermission(user, "OBSERVER")));
            if (!packAccess.get(pack)) continue;

            const cached = pack.get(parsed.id);
            if (cached) {
                if (canRead(cached)) found.set(key, cached);
                continue;
            }
            if (!byPack.has(pack)) byPack.set(pack, new Map());
            const ids = byPack.get(pack);
            if (!ids.has(parsed.id)) ids.set(parsed.id, []);
            ids.get(parsed.id).push(key);
        }
        await Promise.all(Array.from(byPack, async ([pack, ids]) => {
            try {
                const requestSignal = AbortSignal.any([signal, AbortSignal.timeout(8_000)]);
                const items = await waitForDocument(() => pack.getDocuments({ _id__in: [...ids.keys()] }), requestSignal);
                for (const item of items) {
                    if (!canRead(item)) continue;
                    for (const key of ids.get(item.id) ?? []) found.set(key, item);
                }
            } catch (error) {
                if (error?.name === "TimeoutError") timedOut = true;
            }
        }));
        return found;
    }
}

function waitForDocument(load, signal) {
    signal.throwIfAborted();
    return new Promise((resolve, reject) => {
        const abort = () => reject(signal.reason);
        signal.addEventListener("abort", abort, { once: true });
        Promise.resolve().then(load).then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
    });
}
