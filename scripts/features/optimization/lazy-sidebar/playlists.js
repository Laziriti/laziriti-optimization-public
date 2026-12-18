import { asElement } from "./dom.js";

/** Оптимизации музыки: поиск, содержимое свёрнутых плейлистов и счётчики треков. */
export function createPlaylists(context, { requestRender, queueFolders }) {
    const { searchValue, patchMethod, state, musicEnabled } = context;
    const BADGE_CLASS = "lazopt-track-count-badge";

    function renderPlaylistDirectory(app) {
        const parts = Object.keys(app?.constructor?.PARTS ?? {});

        return requestRender(
            app,
            app?.rendered && parts.includes("directory")
                ? { parts: ["directory"] }
                : { force: true }
        );
    }

    function patchPlaylists() {
        const app = ui.playlists;

        if (!app || !musicEnabled()) return;

        /*
         * Обход проблемного folder.contents.
         * Не изменяет документы: только заполняет наборы совпадений.
         */
        patchMethod(app, "_matchSearchEntries", callOriginal =>
            function (
                query,
                entryIds,
                folderIds,
                autoExpandIds,
                matchOptions = {}
            ) {
                if (!state.enabled) {
                    return callOriginal(this, [
                        query,
                        entryIds,
                        folderIds,
                        autoExpandIds,
                        matchOptions
                    ]);
                }

                const clean =
                    foundry.applications.ux.SearchFilter.cleanQuery;

                const soundIds = matchOptions.soundIds ??= new Set();
                const plNameHits = matchOptions.plNameHits ??= new Set();

                const matches = name => {
                    if (!query) return false;

                    query.lastIndex = 0;
                    return query.test(clean(String(name ?? "")));
                };

                const folderChain = folder => {
                    const chain = [];
                    const seen = new Set();

                    for (
                        let current = folder;
                        current;
                        current = current.folder
                    ) {
                        if (!current.id || seen.has(current.id)) break;

                        seen.add(current.id);
                        chain.push(current);
                    }

                    return chain;
                };

                const folders = Array.from(
                    this.collection.folders ?? []
                );

                const matchedFolderIds = new Set(
                    folders
                        .filter(folder => matches(folder.name))
                        .map(folder => folder.id)
                );

                const revealPath = chain => {
                    for (const folder of chain) {
                        folderIds.add(folder.id);
                        autoExpandIds.add(folder.id);
                    }
                };

                for (const folder of folders) {
                    const chain = folderChain(folder);

                    if (chain.some(parent =>
                        matchedFolderIds.has(parent.id)
                    )) {
                        revealPath(chain);
                    }
                }

                for (const playlist of this.collection) {
                    const chain = folderChain(playlist.folder);

                    const folderHit = chain.some(
                        folder => matchedFolderIds.has(folder.id)
                    );

                    const nameHit = matches(playlist.name);

                    if (nameHit) plNameHits.add(playlist.id);

                    let trackHit = false;

                    for (const sound of playlist.sounds) {
                        if (
                            folderHit ||
                            nameHit ||
                            matches(sound.name)
                        ) {
                            soundIds.add(sound.id);
                            trackHit = true;
                        }
                    }

                    if (folderHit || nameHit || trackHit) {
                        entryIds.add(playlist.id);
                        revealPath(chain);
                    }
                }
            }
        );

        patchMethod(app, "_preparePlaylistContext", callOriginal =>
            function (...args) {
                const result = callOriginal(this, args);
                if (!state.enabled) return result;

                const playlist =
                    args.find(arg => arg?.documentName === "Playlist") ??
                    args[1];

                const optimize = context => {
                    if (!state.enabled || !context || !playlist?.id) {
                        return context;
                    }

                    if (typeof this._expanded?.has !== "function") {
                        return context;
                    }

                    const tab = asElement(this.element);
                    const searching = Boolean(tab && searchValue(tab));

                    if (
                        !searching &&
                        !this._expanded.has(playlist.id)
                    ) {
                        context._soundCount =
                            context.sounds?.length ??
                            playlist.sounds?.size ??
                            0;

                        context.sounds = [];
                    }

                    return context;
                };

                return typeof result?.then === "function"
                    ? result.then(optimize)
                    : optimize(result);
            }
        );

        patchMethod(app, "_onClickEntry", callOriginal =>
            async function (...args) {
                if (!state.enabled) return callOriginal(this, args);

                const event = args[0];

                const target =
                    args[1] instanceof Element
                        ? args[1]
                        : event?.target instanceof Element
                            ? event.target
                            : event?.currentTarget;

                const row = target instanceof Element
                    ? target.closest(".directory-item.playlist")
                    : null;

                const id =
                    row?.dataset.entryId ??
                    row?.dataset.documentId;

                const check =
                    Boolean(id) &&
                    typeof this._expanded?.has === "function";

                const before = check ? this._expanded.has(id) : null;

                const result = await callOriginal(this, args);

                if (
                    state.enabled &&
                    check &&
                    before !== this._expanded.has(id)
                ) {
                    await renderPlaylistDirectory(this);
                }

                return result;
            }
        );
    }

    function onRenderPlaylists(app, html) {
        if (!state.enabled || !musicEnabled()) return;

        const root = asElement(html);
        if (!root) return;

        for (const item of root.querySelectorAll(
            ".directory-item.document.playlist"
        )) {
            item.querySelectorAll(`.${BADGE_CLASS}`)
                .forEach(badge => badge.remove());

            const id = item.dataset.entryId ?? item.dataset.documentId;

            if (!id || app?._expanded?.has?.(id)) continue;

            const count = game.playlists?.get(id)?.sounds?.size ?? 0;
            if (!count) continue;

            const name = item.querySelector(
                ".entry-name, .directory-name, .playlist-name, h3, h4"
            );

            if (!name) continue;

            const badge = document.createElement("span");
            badge.className = BADGE_CLASS;
            badge.textContent = `(${count})`;

            name.after(badge);
        }

        queueFolders();
    }

    function removeBadges() {
        document.querySelectorAll(`.${BADGE_CLASS}`)
            .forEach(badge => badge.remove());
    }

    return { patchPlaylists, onRenderPlaylists, removeBadges };
}
