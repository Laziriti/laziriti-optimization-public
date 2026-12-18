import { MODULE_ID } from "../../../constants.js";
import { Feature } from "../../../core/feature.js";
import { backgroundPlanes, createCameraConstraint } from "./geometry.js";

const keys = ["cameraBounds.enabled", "cameraBounds.scenes", "cameraBounds.users"];

export function cameraRestricted(board = globalThis.canvas) {
    return Boolean(game.user && board?.scene
        && game.settings.get(MODULE_ID, keys[0])
        && new Set(game.settings.get(MODULE_ID, keys[1])).has(board.scene.id)
        && new Set(game.settings.get(MODULE_ID, keys[2])).has(game.user.id));
}

export class CameraBoundsRuntime extends Feature {
    static id = "cameraBoundsRuntime";
    #signature;
    #constrain;

    onEnable() {
        const runtime = this;
        this.patch(canvas.constructor.prototype, "_constrainView", original => function(...args) {
            const view = original.apply(this, args);
            if (!runtime.active || !cameraRestricted(this)) return view;
            const rect = this.dimensions?.rect;
            const planes = backgroundPlanes(this.primary?.background, rect);
            const screen = this.app?.renderer?.screen;
            const width = screen?.width, height = screen?.height;
            const signature = JSON.stringify([planes, rect?.x, rect?.y, rect?.width, rect?.height, width, height]);
            if (signature !== runtime.#signature) {
                runtime.#signature = signature;
                runtime.#constrain = createCameraConstraint(planes, rect, width, height);
            }
            return runtime.#constrain?.(view) ?? view;
        });
        this.hook("canvasReady", board => this.refresh(board));
        // Обновление текстуры уровня может обойти полный canvas.draw().
        this.hook("drawPrimaryCanvasGroup", () => this.refresh());
        this.refresh();
    }

    refresh(board = globalThis.canvas) {
        this.#signature = undefined;
        this.#constrain = null;
        if (board?.ready && board.scene && cameraRestricted(board)) board.pan({});
    }

    onDisable() {
        this.#signature = undefined;
        this.#constrain = null;
    }
}

const receiver = new CameraBoundsRuntime();
let installed = false;

export function installCameraBounds() {
    if (installed) return;
    installed = true;
    const changed = setting => {
        if (keys.some(key => setting.key === `${MODULE_ID}.${key}`)) syncCameraBounds();
    };
    Hooks.on("createSetting", changed);
    Hooks.on("updateSetting", changed);
}

export function syncCameraBounds() {
    if (!game.ready || !globalThis.canvas) return;
    if (game.settings.get(MODULE_ID, keys[0])
        && new Set(game.settings.get(MODULE_ID, keys[2])).has(game.user?.id)) {
        if (receiver.active) receiver.refresh();
        else receiver.enable({});
    } else receiver.disable();
}
