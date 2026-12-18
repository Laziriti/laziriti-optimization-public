import { MODULE_ID } from "../../constants.js";
import { canEditFeatureSetting } from "../../core/settings-utils.js";
import { Feature } from "../../core/feature.js";

export class CustomCss extends Feature {
    static id = "customCss";
    static kind = "convenience";
    static section = "interface";
    static icon = "fa-solid fa-code";
    static enabledScope = "world";
    static defaultEnabled = true;
    static lockable = false;

    static defineSettings() {
        const { StringField } = foundry.data.fields;
        const css = scope => ({
            type: new StringField({ nullable: false, trim: false }),
            scope,
            default: "",
            textarea: true
        });
        return { worldCss: css("world"), personalCss: css("user") };
    }

    async resetSettings(root) {
        const fields = Object.keys(this.constructor.defineSettings()).map(key => {
            const name = `${this.id}.${key}`;
            const config = game.settings.settings.get(`${MODULE_ID}.${name}`);
            const input = root?.querySelector(`textarea[data-name="${MODULE_ID}.${name}"]`);
            return { key, name, config, input };
        }).filter(({ name, config, input }) => canEditFeatureSetting(config)
            && (input?.value || game.settings.get(MODULE_ID, name)));
        if (!fields.length) return;
        const choice = await foundry.applications.api.DialogV2.wait({
            window: { title: "LAZOPT.Menu.ResetCss" }, modal: true,
            content: `<p>${game.i18n.localize("LAZOPT.Menu.ResetCssHint")}</p>`,
            buttons: [
                { action: "cancel", label: "COMMON.Cancel", default: true },
                ...fields.map(({ key, config }) => ({ action: key, label: config.name })),
                ...(fields.length > 1 ? [{ action: "both", label: "LAZOPT.Menu.BothCss" }] : [])
            ]
        });
        for (const { key, name, config, input } of fields) {
            if ((choice !== "both" && choice !== key) || !canEditFeatureSetting(config)) continue;
            await game.settings.set(MODULE_ID, name, config.default);
            if (input) input.value = input.defaultValue = config.default;
        }
    }

    onEnable({ worldCss, personalCss }) {
        // Отдельные таблицы сохраняют границы правил, личная идёт после мировой.
        for (const [scope, css] of [["world", worldCss], ["personal", personalCss]]) {
            if (!css?.trim()) continue;
            const style = document.createElement("style");
            style.id = `lazopt-custom-css-${scope}`;
            style.textContent = css;
            document.head.append(style);
            this.onCleanup(() => style.remove());
        }
    }
}
