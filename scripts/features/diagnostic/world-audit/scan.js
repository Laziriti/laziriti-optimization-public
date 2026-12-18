import { assetReference, pathPolicy, probeAsset } from "./media.js";

const IMAGE_LIMITS = {
    Scene: ["maxSceneSize", "maxSceneResolution"],
    Tile: ["maxTileSize", "maxTileResolution"],
    Portrait: ["maxPortraitSize", "maxPortraitResolution"],
    Token: ["maxTokenSize", "maxTokenResolution"]
};
const AUDIO_LIMITS = { SceneSound: "maxSceneSoundSize", PlaylistSound: "maxPlaylistSoundSize" };
const IMAGE_FORMATS = new Set(["webp", "webm", "svg"]);
const LINK_PATTERN = /@(UUID|Embed)\[([^\]]+)\](?:\{[^}]+\})?/gi;
const PROBE_CONCURRENCY = 6;
const UUID_TIMEOUT = 8000;
const COLLECTION_SLICE = 12;

function embedTarget(config) {
    const parts = (config.match(/(?:[^\s"]+|"[^"]*")+/g) ?? []).map(part => part.replace(/^"|"$/g, ""));
    const explicit = parts.find(part => part.startsWith("uuid="));
    if (explicit) return explicit.slice(5).replace(/^"/, "");
    return parts.find(part => !part.includes("=") && /^(?:\.|[A-Z][a-zA-Z]+\.)/.test(part));
}

function resolveTarget(uuid, relative, signal) {
    const timed = AbortSignal.any([signal, AbortSignal.timeout(UUID_TIMEOUT)]);
    timed.throwIfAborted();
    // fromUuid не принимает сигнал. Прекращаем ожидание, обрабатывая и поздний отказ.
    return new Promise((resolve, reject) => {
        const abort = () => {
            timed.removeEventListener("abort", abort);
            reject(timed.reason);
        };
        timed.addEventListener("abort", abort, { once: true });
        Promise.resolve().then(() => foundry.utils.fromUuid(uuid, { relative })).then(resolve, reject)
            .finally(() => timed.removeEventListener("abort", abort));
    });
}

function source(doc, kind = doc.documentName, label = doc.name, slot = kind) {
    const parent = doc.parent;
    const scene = doc.documentName === "Scene" ? doc : parent?.documentName === "Scene" ? parent : null;
    return {
        uuid: doc.uuid, slot, kind, label: label || doc.id,
        rootUuid: parent?.uuid ?? doc.uuid, rootName: parent?.name ?? doc.name ?? doc.id,
        parentName: parent?.name,
        sceneId: scene?.id,
        folderType: doc.documentName === "Folder" ? doc.type : undefined
    };
}

export const CHECKS = ["Structure", "SceneLimits", "Formats", "Paths", "Size", "Dimensions", "Files", "Links"];
export const QUICK = ["Structure", "SceneLimits", "Formats", "Paths"];

export function availableCheck(key, settings) {
    if (key === "Paths") return settings.checkModulePath;
    if (key === "Files" || key === "Links") return settings.checkBrokenLinks;
    return true;
}

function selection(world, target, rootUuid) {
    const folders = new Set();
    if (target.startsWith("Folder.")) {
        const children = new Map();
        for (const folder of world.folders) {
            const parent = folder.folder?.uuid;
            if (!children.has(parent)) children.set(parent, []);
            children.get(parent).push(folder.uuid);
        }
        folders.add(target);
        for (const id of folders) for (const child of children.get(id) ?? []) folders.add(child);
    }
    return doc => (!rootUuid || doc.uuid === rootUuid) && (!target || doc.uuid === target ||
        folders.has(doc.folder?.uuid) || folders.has(doc.uuid));
}

function* collectWorld(world, { issue, asset, richText, link }, settings, selected, checks) {
    const structure = checks.has("Structure");
    const placedActors = new Set();
    const childLink = (type, id, childType, childId, origin) => {
        if (id) link(childId ? `${type}.${id}.${childType}.${childId}` : `${type}.${id}`, origin);
        else if (childId && settings.checkBrokenLinks) issue("BrokenLink", origin, { reference: childId });
    };
    for (const scene of world.scenes) {
        if (!selected(scene)) {
            // Актёр в выбранной папке может иметь токены на любой сцене.
            if (structure && settings.checkPlacement) {
                for (const token of scene.tokens) {
                    if (token.baseActor) placedActors.add(token.actorId);
                    yield;
                }
            }
            continue;
        }
        const sceneSource = source(scene);
        asset(scene.thumb, { ...sceneSource, slot: "thumb" }, "image", undefined, false);
        if (checks.has("SceneLimits") && settings.maxWalls && scene.walls.size > settings.maxWalls) {
            issue("Walls", sceneSource, { count: scene.walls.size, limit: settings.maxWalls });
        }
        if (checks.has("SceneLimits") && settings.maxLights && scene.lights.size > settings.maxLights) {
            issue("Lights", sceneSource, { count: scene.lights.size, limit: settings.maxLights });
        }
        for (const level of scene.levels) {
            for (const [slot, kind] of [["background", "Background"], ["foreground", "Foreground"], ["fog", "Fog"]]) {
                asset(level[slot]?.src, source(level, kind, level.name, slot), "image", "Scene");
            }
            yield;
        }
        for (const token of scene.tokens) {
            if (structure && token.baseActor) placedActors.add(token.actorId);
            // У синтетического актёра может отсутствовать исходный актёр. Чтение
            // token.actor у невидимых сцен также может подготовить ленивую дельту.
            else if (structure && token.actorId) issue("TokenActor", source(token), { target: token.actorId });
            asset(token.texture?.src, source(token), "image", "Token");
            asset(token.ring?.subject?.texture, source(token, "Token", token.name, "ring"));
            yield;
        }
        for (const tile of scene.tiles) {
            asset(tile.texture?.src, source(tile), "image", "Tile");
            yield;
        }
        for (const drawing of scene.drawings ?? []) {
            asset(drawing.texture, source(drawing));
            yield;
        }
        for (const wall of scene.walls) {
            if (structure && wall.door > CONST.WALL_DOOR_TYPES.NONE && !Object.hasOwn(CONFIG.Wall.doorSounds, wall.doorSound)) {
                issue("DoorSound", source(wall, "Wall", wall.doorSound || wall.id));
            }
            if (wall.door > CONST.WALL_DOOR_TYPES.NONE && wall.animation?.type) {
                asset(wall.animation.texture, source(wall, "Wall", wall.id, "animation"));
            }
            yield;
        }
        for (const sound of scene.sounds) {
            asset(sound.path, source(sound, "SceneSound"), "audio", "SceneSound");
            yield;
        }
        for (const note of scene.notes) {
            const origin = source(note, "Note", note.text || note.id);
            asset(note.texture?.src, origin);
            childLink("JournalEntry", note.entryId, "JournalEntryPage", note.pageId, origin);
            yield;
        }
        childLink("JournalEntry", scene._source?.journal, "JournalEntryPage", scene.journalEntryPage, sceneSource);
        childLink("Playlist", scene._source?.playlist, "PlaylistSound", scene.playlistSound,
            { ...sceneSource, slot: "playlist" });
        yield;
    }

    const inspectItem = item => {
        const origin = source(item);
        asset(item.img, origin);
        const description = item.system?.description;
        richText(typeof description === "string" ? description : description?.value, item, origin);
        richText(description?.chat, item, { ...origin, slot: "chat" });
    };
    for (const actor of world.actors) {
        if (!selected(actor)) continue;
        const origin = source(actor, "Portrait");
        if (structure && !placedActors.has(actor.id)) issue("ActorToken", origin);
        asset(actor.img, origin, "image", "Portrait");
        asset(actor.prototypeToken?.texture?.src, source(actor, "Prototype"), "image", "Token");
        asset(actor.prototypeToken?.ring?.subject?.texture, source(actor, "Prototype", actor.name, "ring"));
        const biography = actor.system?.details?.biography ?? actor.system?.biography;
        richText(typeof biography === "string" ? biography : biography?.value, actor, origin);
        richText(biography?.public, actor, { ...origin, slot: "public" });
        yield;
        for (const item of actor.items) {
            inspectItem(item);
            yield;
        }
    }
    for (const item of world.items) {
        if (!selected(item)) continue;
        inspectItem(item);
        yield;
    }
    for (const table of world.tables) {
        if (!selected(table)) continue;
        const origin = source(table);
        asset(table.img, origin);
        richText(table.description, table, origin);
        yield;
        for (const result of table.results) {
            const resultSource = source(result);
            asset(result.img, resultSource);
            richText(result.description, result, resultSource);
            link(result.documentUuid, resultSource, result);
            yield;
        }
    }
    for (const deck of world.cards) {
        if (!selected(deck)) continue;
        asset(deck.img, source(deck));
        yield;
        for (const card of deck.cards) {
            asset(card.back?.img, source(card, "CardBack"));
            for (const [index, face] of card.faces.entries()) {
                asset(face.img, source(card, "CardFace", face.name || card.name, `face-${index}`));
            }
            yield;
        }
    }
    for (const journal of world.journal) {
        if (!selected(journal)) continue;
        for (const page of journal.pages) {
            const origin = source(page);
            if (page.type === "image") asset(page.src, origin);
            if (page.type === "pdf" || (page.type === "video" && page.src && !world.video?.isYouTubeURL(page.src))) {
                asset(page.src, origin, "media");
            }
            if (page.type === "text") richText(page.text?.content, page, origin);
            yield;
        }
    }
    for (const playlist of world.playlists) {
        if (!selected(playlist)) continue;
        for (const sound of playlist.sounds) {
            asset(sound.path, source(sound, "PlaylistSound"), "audio", "PlaylistSound");
            yield;
        }
    }
    for (const macro of world.macros) {
        if (!selected(macro)) continue;
        asset(macro.img, source(macro), "image", undefined, false);
        yield;
    }

    if (!structure || !settings.checkFolders) return;
    const folderParents = new Set();
    const folderContents = new Set();
    const folderTypes = new Set();
    for (const folder of world.folders) {
        if (folder.folder) folderParents.add(folder.folder.id);
        folderTypes.add(folder.type);
        yield;
    }
    for (const type of folderTypes) {
        const collection = type === "Compendium" ? world.packs : world.collections.get(type);
        for (const doc of collection ?? []) {
            if (doc.folder) folderContents.add(doc.folder.id);
            yield;
        }
    }
    for (const folder of world.folders) {
        if (selected(folder) && !folderParents.has(folder.id) && !folderContents.has(folder.id)) issue("EmptyFolder", source(folder));
        yield;
    }
}

export async function scanWorld(config, {
    world = game, base = new URL(document.baseURI), signal, onProgress = () => {},
    target = "", checks = CHECKS, recheck, cache
}) {
    const enabled = new Set(checks);
    const rootUuid = recheck?.rootUuid ?? recheck?.uuid;
    const accepts = origin => !recheck || origin.uuid === recheck.uuid;
    const selected = selection(world, target, rootUuid);
    const settings = { ...config, checkBrokenLinks: config.checkBrokenLinks && enabled.has("Links"),
        checkModulePath: config.checkModulePath && enabled.has("Paths"),
        checkPlacement: enabled.has("Structure") && (!target && !rootUuid || [...world.actors].some(selected)),
        checkFolders: rootUuid ? rootUuid.startsWith("Folder.") : !target.startsWith("Scene.") };
    const checkExists = config.checkBrokenLinks && enabled.has("Files");
    const inspectAssets = checkExists || settings.checkModulePath || enabled.has("Formats") ||
        enabled.has("Size") || enabled.has("Dimensions");
    let cached = 0;
    const issues = new Map();
    const files = new Map();
    const documents = new Map();
    const paths = pathPolicy(settings, base);
    let markup;

    const issue = (group, origin, details = {}) => {
        if (!accepts(origin)) return;
        const id = JSON.stringify([group, origin.uuid, origin.slot, details.reference ?? null]);
        issues.set(id, { ...origin, ...details, group, id });
    };
    const asset = (path, origin, type = "image", limits, checkFormat = true) => {
        if (!accepts(origin)) return;
        if (enabled.has("Structure") && type === "audio" && !path?.trim()) issue("MissingSound", origin);
        if (!inspectAssets) return;
        const reference = assetReference(path, base);
        if (!reference || reference.wildcard || (reference.external && settings.ignoreExternal)) return;
        const details = { reference: path, resourceKey: `file:${reference.url}` };
        const isAudio = type === "audio";
        if (!reference.external && checkFormat) {
            const goodFormat = type === "media" ||
                (isAudio ? reference.extension === "ogg" : IMAGE_FORMATS.has(reference.extension));
            if (enabled.has("Formats") && !goodFormat) issue(isAudio ? "AudioFormat" : "ImageFormat", origin, details);
            if (paths.outside(reference.pathname)) issue("OutsideFolder", origin, details);
        }
        const [sizeKey, dimensionKey] = IMAGE_LIMITS[limits] ?? [];
        const sizeLimit = !enabled.has("Size") || reference.external ? 0 : settings[sizeKey ?? AUDIO_LIMITS[limits]];
        const dimensionLimit = !enabled.has("Dimensions") || reference.external || reference.extension === "svg" ? 0 : settings[dimensionKey];
        if (!sizeLimit && !dimensionLimit && !checkExists) return;
        if (!files.has(reference.url)) files.set(reference.url, { reference, uses: [] });
        files.get(reference.url).uses.push({ origin, details, sizeLimit, dimensionLimit, checkExists, type });
    };
    const link = (target, origin, relative) => {
        if (!accepts(origin)) return;
        const uuid = target?.split("#", 1)[0].trim();
        if (!settings.checkBrokenLinks || !uuid) return;
        const key = uuid.startsWith(".") ? JSON.stringify([relative?.uuid, uuid]) : uuid;
        if (!documents.has(key)) documents.set(key, { uuid, relative, resourceKey: `link:${key}`, origins: new Map() });
        documents.get(key).origins.set(JSON.stringify([origin.uuid, origin.slot]), origin);
    };
    const richText = (html, doc, origin) => {
        if (!accepts(origin)) return;
        if ((!inspectAssets && !settings.checkBrokenLinks) || typeof html !== "string" || !html) return;
        // Шаблон остаётся вне DOM, поэтому разбор не загружает изображения из текста.
        markup ??= document.createElement("template");
        markup.innerHTML = html;
        for (const img of markup.content.querySelectorAll("img[src]")) {
            asset(img.getAttribute("src"), origin);
        }
        for (const video of markup.content.querySelectorAll("video[poster]")) {
            asset(video.getAttribute("poster"), { ...origin, slot: `${origin.slot}:poster` });
        }
        for (const media of markup.content.querySelectorAll("audio[src], video[src], audio source[src], video source[src]")) {
            const path = media.getAttribute("src");
            if (path.trim()) asset(path, origin, media.closest("audio") ? "audio" : "media");
        }
        if (!settings.checkBrokenLinks) return;
        for (const anchor of markup.content.querySelectorAll("a[data-uuid]")) {
            link(anchor.dataset.uuid, origin, doc);
        }
        const walker = document.createTreeWalker(markup.content, NodeFilter.SHOW_TEXT);
        while (walker.nextNode()) {
            const node = walker.currentNode;
            if (node.parentElement?.closest("code, pre, script, style, a[data-uuid]")) continue;
            for (const [, type, target] of node.data.matchAll(LINK_PATTERN)) {
                link(type.toLowerCase() === "embed" ? embedTarget(target) : target, origin, doc);
            }
        }
    };

    signal.throwIfAborted();
    onProgress(0, 0, "collect");
    let deadline = performance.now() + COLLECTION_SLICE;
    for (const _ of collectWorld(world, { issue, asset, richText, link }, settings, selected, enabled)) {
        if (performance.now() < deadline) continue;
        await new Promise(resolve => setTimeout(resolve, 0));
        signal.throwIfAborted();
        deadline = performance.now() + COLLECTION_SLICE;
    }
    signal.throwIfAborted();
    markup = null;
    const jobs = [...files.values(), ...documents.values()];
    let next = 0;
    let done = 0;
    onProgress(done, jobs.length);

    async function worker() {
        while (next < jobs.length) {
            signal.throwIfAborted();
            const entry = jobs[next++];
            if (entry.uses) {
                const needsSize = entry.uses.some(use => use.sizeLimit);
                const needsHead = needsSize || entry.uses.some(use => use.checkExists);
                const needsDimensions = entry.uses.some(use => use.dimensionLimit);
                const key = entry.reference.url;
                const hit = !recheck && cache?.get(key);
                let probe;
                if (hit && hit.expires > Date.now() && (!needsHead || hit.needsHead) &&
                    (!needsSize || hit.probe.size !== undefined) && (!needsDimensions || hit.probe.dimensions)) {
                    probe = hit.probe;
                    cached++;
                } else {
                    cache?.delete(key);
                    probe = await probeAsset(entry.reference, { needsHead, needsSize, needsDimensions }, signal);
                    if (cache && !probe.missing && !probe.unavailable && (!needsSize || probe.size !== undefined) &&
                        (!needsDimensions || probe.dimensions)) {
                        if (cache.size >= 5000) cache.delete(cache.keys().next().value);
                        cache.set(key, { probe, needsHead, expires: Date.now() + 300000 });
                    }
                }
                for (const { origin, details, sizeLimit, dimensionLimit, checkExists, type } of entry.uses) {
                    const isAudio = type === "audio";
                    if (probe.missing) {
                        if (checkExists) {
                            issue(isAudio ? "BrokenSound" : type === "image" ? "BrokenImage" : "BrokenMedia",
                                origin, details);
                        }
                        continue;
                    }
                    const [width, height] = probe.dimensions ?? [];
                    const unchecked = [];
                    const missingSize = sizeLimit && probe.size === undefined;
                    if ((checkExists && probe.unavailable && !(width && height)) || missingSize) {
                        if (probe.reason) unchecked.push(probe.reason);
                        if (missingSize) unchecked.push("Size");
                    }
                    if (dimensionLimit && !(width && height)) unchecked.push("Dimensions");
                    if (unchecked.length || (checkExists && probe.unavailable && !(width && height))) {
                        issue("UnverifiedFile", origin, { ...details, status: probe.status, unchecked });
                    }
                    if (sizeLimit && probe.size > sizeLimit) {
                        issue(isAudio ? "AudioSize" : "ImageSize", origin, { ...details, size: probe.size, limit: sizeLimit });
                    }
                    if (dimensionLimit && Math.max(width, height) > dimensionLimit) {
                        issue("ImageResolution", origin, { ...details, width, height, limit: dimensionLimit });
                    }
                }
            } else {
                let group;
                try {
                    const doc = await resolveTarget(entry.uuid, entry.relative, signal);
                    if (!doc) group = "BrokenLink";
                } catch {
                    group = "UnverifiedLink";
                }
                signal.throwIfAborted();
                if (group) {
                    for (const origin of entry.origins.values()) {
                        issue(group, origin, { reference: entry.uuid, resourceKey: entry.resourceKey });
                    }
                }
            }
            onProgress(++done, jobs.length);
        }
    }

    await Promise.all(Array.from({ length: Math.min(PROBE_CONCURRENCY, jobs.length) }, worker));
    return { issues: [...issues.values()], cached, invalidFolder: paths.invalidFolder, fileCount: files.size,
        documentCount: documents.size };
}
