import { Feature } from "../../core/feature.js";
import { seekMusic, tSeek } from "./music-control/runtime.js";
import { updateSeekSliders } from "./music-control/seek-slider.js";

/** Управление доступно только ГМу; приём команды у игроков включается мировым переключателем. */
export class MusicSeek extends Feature {
    static id = "musicSeek";
    static kind = "convenience";
    static section = "music";
    static gmOnly = true;
    static enabledScope = "world";
    static defaultEnabled = false;
    static icon = "fa-solid fa-sliders";
    #roots = new Set();

    onEnable() {
        this.hook("renderPlaylistDirectory", app => {
            if (app.element) this.#roots.add(app.element);
            this.#update();
        });
        if (ui.playlists?.element) this.#roots.add(ui.playlists.element);
        const timer = setInterval(() => this.#update(), 1000);
        this.onCleanup(() => {
            clearInterval(timer);
            for (const root of this.#roots) this.#clear(root);
            this.#roots.clear();
        });
        this.#update();
    }

    #clear(root) { root.querySelectorAll(".lazopt-music-seek").forEach(element => element.remove()); }

    #update() {
        for (const root of this.#roots) {
            if (!root.isConnected) {
                this.#clear(root);
                this.#roots.delete(root);
                continue;
            }
            updateSeekSliders(root, {
                find: (playlistId, soundId) => game.playlists.get(playlistId)?.sounds.get(soundId),
                label: tSeek("Seek"), seek: seekMusic,
                error: error => console.warn("Laziriti Optimization | Music slider", error)
            });
        }
    }
}
