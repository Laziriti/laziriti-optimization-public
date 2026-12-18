import { Feature } from "../../../core/feature.js";
import { syncCameraBounds } from "./runtime.js";
import { decorateScenePicker } from "./scene-picker.js";

/** ГМ выбирает сцены и участников; локальный приёмник есть у всех клиентов. */
export class CameraBounds extends Feature {
    static id = "cameraBounds";
    static kind = "convenience";
    static section = "canvas";
    static gmOnly = true;
    static enabledScope = "world";
    static icon = "fa-solid fa-expand";
    #pickerState = { query: "", collapsed: new Set() };

    decorateSettings(root, refresh) {
        return decorateScenePicker(root, this.#pickerState, refresh);
    }

    static defineSettings() {
        const { SetField, StringField } = foundry.data.fields;
        const selection = choices => ({
            type: new SetField(new StringField({ choices })), scope: "world", default: []
        });
        return {
            scenes: selection(() => Object.fromEntries(
                (game.scenes?.contents ?? []).map(scene => [scene.id, scene.name])
            )),
            users: selection(() => Object.fromEntries(
                (game.users?.contents ?? []).map(user => [user.id, user.name])
            ))
        };
    }

    onEnable() { syncCameraBounds(); }
    onDisable() { syncCameraBounds(); }
}
