import { Feature } from "../../core/feature.js";

const PRESETS = ["solid", "terrain", "invisible", "ethereal", "doors", "secret", "window"];

class CompactSceneTools extends Feature {
    static kind = "convenience";
    static section = "canvas";
    static gmOnly = true;

    #restore;

    onEnable() {
        this.hook("renderSceneControls", controls => this.#group(controls));
        this.#group(ui.controls);
    }

    onDisable() {
        this.#ungroup();
    }

    #ungroup() {
        this.#restore?.();
        this.#restore = null;
    }

    #group(controls) {
        const feature = this.constructor;
        const popoverId = `lazopt-${feature.controlName}-tool-picker`;
        const menu = controls?.element?.querySelector("#scene-controls-tools");
        if (menu?.querySelector(`#${popoverId}`)) return;
        this.#ungroup();
        if (!menu || controls.control?.name !== feature.controlName) return;
        const entries = [...menu.children].filter(entry => {
            const name = entry.querySelector("button.tool")?.dataset.tool;
            return name && feature.isGroupedTool(name, controls.tools);
        });
        if (entries.length < 2) return;

        const item = document.createElement("li");
        const button = document.createElement("button");
        button.type = "button";
        button.className = `control ui-control icon lazopt-tool-picker-trigger ${feature.icon}`;
        button.setAttribute("aria-label", game.i18n.localize(`${feature.i18nKey}.Pick`));
        button.setAttribute("data-tooltip", "");
        button.setAttribute("popovertarget", popoverId);
        const popover = document.createElement("menu");
        if (!popover.showPopover) return;
        popover.id = popoverId;
        popover.className = "lazopt-tool-picker";
        popover.setAttribute("popover", "auto");
        popover.setAttribute("aria-label", button.getAttribute("aria-label"));
        popover.setAttribute("data-tooltip-direction", "RIGHT");
        item.append(button, popover);
        entries[0].before(item);
        const positions = entries.map(entry => {
            const marker = document.createComment("");
            entry.before(marker);
            popover.append(entry);
            return marker;
        });

        // Штатные кнопки остаются внутри SceneControls и сохраняют делегированные действия и подсказки.
        popover.addEventListener("click", event => {
            if (event.target.closest("button.tool")) popover.hidePopover();
        });
        this.#restore = () => {
            const focus = item.contains(document.activeElement);
            for (const [index, marker] of positions.entries()) marker.replaceWith(entries[index]);
            item.remove();
            if (focus) entries[0].querySelector("button")?.focus();
        };
    }
}

export class CompactWallTools extends CompactSceneTools {
    static id = "compactWallTools";
    static icon = "fa-solid fa-layer-group";
    static controlName = "walls";

    static isGroupedTool(name) {
        return PRESETS.includes(name);
    }
}

export class CompactRegionTools extends CompactSceneTools {
    static id = "compactRegionTools";
    static icon = "fa-solid fa-shapes";
    static controlName = "regions";

    static isGroupedTool(name, tools) {
        return Boolean(tools[name]?.shapeData);
    }
}
