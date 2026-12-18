import { setToolStatus } from "../../../utils/tool-status.js";
import { MODULE_ID } from "../../../constants.js";
import { interfaceScale } from "../../../utils/applications.js";
import { PROBLEMS, trackKey } from "./model.js";
import { MUSIC_HOOK, checkMusic, musicView, musicPollInterval, retryMusic, t } from "./runtime.js";
import { orderMusicUsers } from "./indicators.js";

import { RememberedWindowSize } from "../../../core/remembered-window-size.js";

const { ApplicationV2, HandlebarsApplicationMixin } = foundry.applications.api;

export class MusicControlApp extends RememberedWindowSize(HandlebarsApplicationMixin(ApplicationV2)) {
    static DEFAULT_OPTIONS = {
        id: "lazopt-music-control", classes: ["lazopt-music-control"],
        window: { title: "LAZOPT.Features.musicControl.Name", icon: "fa-solid fa-headphones", resizable: true },
        position: { width: 720, height: 540 },
        actions: {
            check: () => checkMusic(),
            retry: function (_event, button) {
                button.disabled = true;
                retryMusic(button.dataset.user, button.dataset.track);
            }
        }
    };
    static PARTS = { body: { template: `modules/${MODULE_ID}/templates/music-control.hbs` } };
    #hook = null;

    _initializeApplicationOptions(options) {
        const config = super._initializeApplicationOptions(options);
        config.position.width = Math.min(720 * interfaceScale(), window.innerWidth - 32);
        config.position.height = Math.min(540 * interfaceScale(), window.innerHeight - 32);
        return config;
    }

    async _prepareContext(options) {
        const users = orderMusicUsers(musicView()).map(user => {
            const rows = user.rows.map(row => {
                const document = game.playlists.get(row.playlistId)?.sounds.get(row.soundId);
                return { ...row, key: trackKey(row), name: document?.name ?? "", playlist: document?.parent.name ?? "",
                    statusLabel: t(row.status === "playing" ? "Confirmed" : row.status), problem: PROBLEMS.has(row.status),
                    resultLabel: row.result ? t(row.result === "failed" ? "retryFailed" : row.result) : "" };
            });
            const count = rows.filter(row => row.problem || row.status === "recovering").length;
            rows.sort((a, b) => Number(b.problem) - Number(a.problem));
            return { ...user, rows, multiple: rows.length > 1,
                trackCount: game.i18n.format("LAZOPT.Features.musicControl.UI.TrackCount", { count, total: rows.length }) };
        });
        const attention = users.filter(user => user.attention).length;
        const running = ["monitor", "autoRecover"].some(key => game.settings.get(MODULE_ID, `musicControl.${key}`));
        const emptyMessage = !running ? t("Disabled") : !users.length ? t("NoPlayers")
            : users.every(user => !user.rows.length) ? t("Idle") : null;
        return { ...await super._prepareContext(options), users, running, emptyMessage, attention,
            summary: game.i18n.format("LAZOPT.Features.musicControl.UI.Overview", { count: attention, total: users.length }),
            intervalLabel: game.i18n.format("LAZOPT.Features.musicControl.UI.Interval", { seconds: musicPollInterval() / 1000 })
        };
    }

    async _onRender(context, options) {
        await super._onRender(context, options);
        const { emptyMessage, summary, attention, intervalLabel, running } = context;
        setToolStatus(this.element, emptyMessage ? (running ? intervalLabel : t("MonitoringOff")) : summary,
            { state: emptyMessage ? "empty" : attention ? "warning" : "idle" });
    }

    // Опрос может поменять порядок игроков. Привязываем состояние к игроку и треку.
    _replaceHTML(result, content, options) {
        const viewport = content.querySelector(".lazopt-form-scroll");
        const scroll = viewport?.scrollTop ?? 0;
        const focused = content.ownerDocument.activeElement;
        const active = content.contains(focused) ? focused.dataset.focus : null;
        const bounds = active && (viewport?.contains(focused) ? viewport : content).getBoundingClientRect();
        const rect = active && focused.getBoundingClientRect();
        const visible = rect && rect.bottom > bounds.top && rect.top < bounds.bottom;
        const expanded = new Map(Array.from(content.querySelectorAll("details[data-key]"), el => [el.dataset.key, el.open]));
        super._replaceHTML(result, content, options);
        for (const el of content.querySelectorAll("details[data-key]")) {
            if (expanded.has(el.dataset.key)) el.open = expanded.get(el.dataset.key);
        }
        content.querySelector(".lazopt-form-scroll").scrollTop = scroll;
        if (active) {
            const controls = Array.from(content.querySelectorAll("[data-focus]"));
            const target = controls.find(el => el.dataset.focus === active)
                ?? controls.find(el => el.dataset.focus === active.replace(/^retry-/, "title-"));
            target?.focus({ preventScroll: true });
            if (visible && target?.getClientRects().length) target.scrollIntoView({ block: "nearest" });
        }
    }

    async _onFirstRender(context, options) {
        await super._onFirstRender(context, options);
        this.#hook = Hooks.on(MUSIC_HOOK, () => this.render());
    }

    async close(options) {
        if (this.#hook !== null) Hooks.off(MUSIC_HOOK, this.#hook);
        this.#hook = null;
        return super.close(options);
    }
}
