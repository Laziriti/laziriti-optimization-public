import { Feature } from "../../core/feature.js";

export class NotificationControls extends Feature {
    static id = "notificationControls";
    static kind = "convenience";
    static section = "interface";
    static icon = "fa-solid fa-bell";

    static defineSettings() {
        return {
            maxActive: {
                type: new foundry.data.fields.NumberField({
                    required: true, nullable: false, integer: true,
                    min: 1, max: 5, step: 1, initial: 5
                }),
                default: 5
            }
        };
    }

    onEnable({ maxActive }) {
        const list = document.getElementById("notifications");
        if (!list) return;

        const Notifications = foundry.applications.ui.Notifications;
        const previousMax = Notifications.MAX_ACTIVE;
        Notifications.MAX_ACTIVE = maxActive;
        this.onCleanup(() => {
            if (Notifications.MAX_ACTIVE === maxActive) Notifications.MAX_ACTIVE = previousMax;
        });

        const control = document.createElement("li");
        control.className = "lazopt-notifications-control";
        const button = document.createElement("button");
        button.type = "button";
        button.className = "icon fa-solid fa-xmark lazopt-notifications-clear";
        button.title = game.i18n.localize(`${this.constructor.i18nKey}.ClearAll`);
        button.setAttribute("aria-label", button.title);
        this.listen(button, "click", () => ui.notifications.clear());
        control.append(button);
        list.append(control);
        this.onCleanup(() => control.remove());
    }
}
