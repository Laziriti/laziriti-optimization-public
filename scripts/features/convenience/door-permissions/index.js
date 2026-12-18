import { Feature } from "../../../core/feature.js";
import { syncDoorPermissions } from "./runtime.js";

/** Мировой запрет управления дверями для выбранных игроков; настраивает только ГМ. */
export class DoorPermissions extends Feature {
    static id = "doorPermissions";
    static kind = "convenience";
    static section = "permissions";
    static gmOnly = true;
    static enabledScope = "world";
    static icon = "fa-solid fa-door-closed";

    static defineSettings() {
        const { SetField, StringField } = foundry.data.fields;
        const choices = () => Object.fromEntries(
            (game.users?.contents ?? []).filter(user => !user.isGM).map(user => [user.id, user.name])
        );
        return {
            players: {
                type: new SetField(new StringField({ choices })),
                scope: "world",
                default: []
            }
        };
    }

    onEnable() { syncDoorPermissions(); }
    onDisable() { syncDoorPermissions(); }
}
