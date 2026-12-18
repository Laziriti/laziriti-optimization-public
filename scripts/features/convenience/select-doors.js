import { Feature } from "../../core/feature.js";
import { log } from "../../core/logger.js";

const TOOL = "lazopt-select-doors";

export class SelectDoors extends Feature {
    static id = "selectDoors";
    static icon = "fa-solid fa-door-open";
    static kind = "convenience";
    static section = "canvas";
    static gmOnly = true;

    onEnable() {
        const refresh = () => {
            if (ui.controls?.rendered) ui.controls.render({ reset: true }).catch(error => log.error(this.id, error));
        };
        this.onCleanup(refresh);
        this.hook("getSceneControlButtons", controls => {
            const tools = controls.walls?.tools;
            if (!tools) return;
            tools[TOOL] = {
                name: TOOL,
                title: `${this.constructor.i18nKey}.Action`,
                icon: this.constructor.icon,
                button: true,
                order: Math.max(0, ...Object.values(tools).map(tool => tool.order ?? 0)) + 1,
                onChange: (_event, active) => { if (active) this.#filterSelection(); }
            };
        });
        refresh();
    }

    #filterSelection() {
        if (!this.active || !canvas.ready || !canvas.walls) return;

        const key = this.constructor.i18nKey;
        const selected = canvas.walls.controlled;
        if (!selected.length) return ui.notifications.info(game.i18n.localize(`${key}.NoSelection`));

        const walls = selected.filter(wall => !wall.isDoor);
        const count = selected.length - walls.length;
        if (!walls.length) return ui.notifications.info(game.i18n.format(`${key}.AlreadyFiltered`, { count }));

        try {
            for (const wall of walls) wall.release({ renderSidebar: false });
        } finally {
            ui.placeables.render();
            if (game.activeTool === "select") ui.placeablesPalette?.render();
        }

        ui.notifications.info(count
            ? game.i18n.format(`${key}.Filtered`, { count })
            : game.i18n.localize(`${key}.NoDoors`));
    }
}
