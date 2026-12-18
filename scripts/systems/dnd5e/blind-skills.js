import { MODULE_ID } from "../../constants.js";
import { Feature } from "../../core/feature.js";

const ID = "dnd5eBlindSkills";
const ENABLED = `${ID}.enabled`;
const SKILLS = `${ID}.skills`;
const BLIND = "blind";
const REQUEST_RESULT_FLAG = "blindSkillRequestResult";

export class Dnd5eBlindSkills extends Feature {
    static id = ID;
    static systems = ["dnd5e"];
    static kind = "convenience";
    static section = "dialogs";
    static gmOnly = true;
    static enabledScope = "world";
    static icon = "fa-solid fa-eye-slash";

    static defineSettings() {
        const { SetField, StringField } = foundry.data.fields;
        const choices = () => {
            const collator = new Intl.Collator(game.i18n.lang);
            return Object.fromEntries(Object.entries(CONFIG.DND5E.skills)
                .map(([id, { label }]) => [id, game.i18n.localize(label)])
                .sort((a, b) => collator.compare(a[1], b[1])));
        };
        return {
            skills: {
                type: new SetField(new StringField({ choices })),
                scope: "world",
                default: []
            }
        };
    }
}

/** Приёмник на клиенте игрока, отдельно от настроек ГМа. */
class BlindSkillsRuntime extends Feature {
    static id = `${ID}Runtime`;
    #lockedModes = new Map();

    #isBlind(skill) {
        return Boolean(skill && game.user && !game.user.isGM
            && game.settings.get(MODULE_ID, ENABLED)
            && new Set(game.settings.get(MODULE_ID, SKILLS)).has(skill));
    }

    onEnable() {
        // После окна и быстрых модификаторов, до вычисления и отправки броска в чат.
        this.hook("dnd5e.postSkillRollConfiguration", (rolls, config, _dialog, message) => {
            if (!rolls.length || config.evaluate === false || !this.#isBlind(config.skill)) return;
            message.rollMode = BLIND;
            // Foundry сохраняет явно переданных получателей даже в слепом режиме.
            message.data ??= {};
            message.data.whisper = [];
            if (message.data.flags?.dnd5e?.requestResult) {
                foundry.utils.setProperty(message.data, `flags.${MODULE_ID}.${REQUEST_RESULT_FLAG}`, true);
            }
        });
        this.hook("renderRollConfigurationDialog", app => this.#updateDialog(app));
        this.hook("closeRollConfigurationDialog", app => this.#restoreMode(app));
    }

    onDisable() {
        for (const app of this.#lockedModes.keys()) this.#restoreMode(app);
    }

    refreshDialogs() {
        const Dialog = globalThis.dnd5e?.applications?.dice?.RollConfigurationDialog;
        if (!Dialog) return;
        for (const app of foundry.applications.instances.values()) {
            if (app instanceof Dialog) this.#updateDialog(app);
        }
    }

    #updateDialog(app) {
        const config = app.config;
        const useBlind = config?.hookNames?.includes("skill") && this.#isBlind(config.skill);
        const select = useBlind ? app.element?.querySelector('select[name="rollMode"]') : null;
        const original = this.#lockedModes.get(app);
        if (original?.select === select) return;
        this.#restoreMode(app);
        if (!select || select.disabled || !Array.from(select.options).some(option => option.value === BLIND)) return;

        this.#lockedModes.set(app, { select, value: select.value });
        select.value = BLIND;
        select.disabled = true;
    }

    #restoreMode(app) {
        const original = this.#lockedModes.get(app);
        if (!original) return;
        this.#lockedModes.delete(app);
        const { select, value } = original;
        select.disabled = false;
        if (select.value === BLIND) select.value = value;
    }
}

/** Карточка общего запроса D&D 5e копирует число и исход из дочернего сообщения. */
function hideRequestResults(message, html) {
    if (message.type !== "request" || game.user.isGM) return;
    for (const status of html.querySelectorAll(".targets .status[data-message-id]")) {
        const result = game.messages.get(status.dataset.messageId);
        if (!result?.blind || !result.getFlag(MODULE_ID, REQUEST_RESULT_FLAG)) continue;

        const completed = html.ownerDocument.createElement("i");
        completed.className = "fa-solid fa-check";
        completed.setAttribute("aria-label", game.i18n.localize("DND5E.CHATMESSAGE.REQUEST.Complete"));
        completed.setAttribute("data-tooltip", "");
        status.classList.remove("success", "failure");
        status.replaceChildren(completed);
    }
}

export function installBlindSkills() {
    if (!Dnd5eBlindSkills.isSupported()) return;
    // История уже отправленных слепых бросков остаётся слепой после отключения фичи.
    Hooks.on("renderChatMessageHTML", hideRequestResults);
    const runtime = new BlindSkillsRuntime();
    const sync = () => {
        if (!game.ready) return;
        if (game.user && !game.user.isGM && game.settings.get(MODULE_ID, ENABLED)) {
            runtime.enable({});
            runtime.refreshDialogs();
        } else runtime.disable();
    };
    const onSetting = ({ key }) => {
        if (key === `${MODULE_ID}.${ENABLED}` || key === `${MODULE_ID}.${SKILLS}`) sync();
    };
    Hooks.once("ready", sync);
    Hooks.on("createSetting", onSetting);
    Hooks.on("updateSetting", onSetting);
    Hooks.on("updateUser", user => { if (user.id === game.user.id) sync(); });
}
