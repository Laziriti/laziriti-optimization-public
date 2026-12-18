import { MODULE_ID } from "../../../constants.js";
import { Feature } from "../../../core/feature.js";

const ENABLED_KEY = "doorPermissions.enabled";
const PLAYERS_KEY = "doorPermissions.players";

/** Проверяется и при каждом действии: снятие запрета не ждёт перерисовки сцены. */
export function doorsRestricted() {
    return Boolean(game.user && !game.user.isGM
        && game.settings.get(MODULE_ID, ENABLED_KEY)
        && new Set(game.settings.get(MODULE_ID, PLAYERS_KEY)).has(game.user.id));
}

/** Локальный приёмник работает независимо от видимости GM-only фичи в реестре. */
export class DoorPermissionsRuntime extends Feature {
    static id = "doorPermissionsRuntime";

    onEnable() {
        const runtime = this;
        const proto = foundry.canvas.containers.DoorControl.prototype;
        this.patch(proto, "_onMouseDown", original => function(event, ...args) {
            if (runtime.active && event.button === 0 && doorsRestricted()) {
                event.stopPropagation();
                return false;
            }
            return original.call(this, event, ...args);
        });

        // Дополнительный путь: макросы и модули, меняющие состояние двери без DoorControl.
        // preUpdateWall вызывается на клиенте, инициирующем изменение; чужие обновления не отменяем.
        this.hook("preUpdateWall", (wall, changes, _options, userId) => {
            if (userId !== game.user.id || !doorsRestricted()) return;
            if (wall.door && Object.hasOwn(changes, "ds") && changes.ds !== wall.ds) return false;
        });
    }
}

const receiver = new DoorPermissionsRuntime();
let installed = false;

export function installDoorPermissions() {
    if (installed) return;
    installed = true;
    const changed = setting => {
        if ([ENABLED_KEY, PLAYERS_KEY].some(key => setting.key === `${MODULE_ID}.${key}`)) syncDoorPermissions();
    };
    Hooks.on("createSetting", changed);
    Hooks.on("updateSetting", changed);
    Hooks.on("deleteSetting", changed);
    Hooks.on("updateUser", user => {
        if (user.id === game.user.id) syncDoorPermissions();
    });
}

export function syncDoorPermissions() {
    if (!game.ready) return;
    if (doorsRestricted()) receiver.enable({});
    else receiver.disable();
}
