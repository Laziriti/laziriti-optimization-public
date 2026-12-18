import { Feature } from "../../core/feature.js";

/** Просмотр или активация сцены вместо открытия её настроек в сайдбаре. */
export class SceneClick extends Feature {
    static id = "sceneClick";
    static kind = "convenience";
    static section = "interface";
    static gmOnly = true;
    static icon = "fa-solid fa-map";

    static defineSettings() {
        const choices = {
            view: "LAZOPT.Features.sceneClick.Actions.view",
            activate: "LAZOPT.Features.sceneClick.Actions.activate"
        };
        return {
            action: {
                type: new foundry.data.fields.StringField({
                    required: true, blank: false, choices, initial: "view"
                }),
                default: "view"
            }
        };
    }

    onEnable() {
        const proto = foundry.applications.sidebar.tabs.SceneDirectory.prototype;
        const feature = this;
        // Патчим только каталог сцен: верхняя навигация и другие каталоги не затрагиваются.
        this.patch(proto, "_onClickEntry", original => function(event, target, ...args) {
            if (event.button !== 0) return original.call(this, event, target, ...args);
            const entryId = target?.closest("[data-entry-id]")?.dataset.entryId;
            const scene = this.collection.get(entryId);
            if (!scene) return original.call(this, event, target, ...args);

            event.preventDefault();
            return feature.config.action === "activate" ? scene.activate() : scene.view();
        });
    }
}
