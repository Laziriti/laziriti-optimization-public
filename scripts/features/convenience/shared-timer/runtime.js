import { MODULE_ID } from "../../../constants.js";
import { emptyTimer, ENABLED_KEY, STATE_KEY, STYLES, MAX_DURATION, remainingTime, transition, formatTime } from "./model.js";

export const t = key => game.i18n.localize(`LAZOPT.Features.sharedTimer.UI.${key}`);
let panel = null;
let interval = null;
let lastId = "";
let previousRemaining = 0;
let queue = Promise.resolve();
const observers = new Set();

export function watchTimer(callback) {
    const state = timerState();
    callback(state, remainingTime(state, game.time.serverTime));
    observers.add(callback);
    return () => observers.delete(callback);
}

export function registerTimerSettings() {
    const { SchemaField, StringField, NumberField } = foundry.data.fields;
    const number = initial => new NumberField({ required: true, nullable: false, min: 0, initial });
    game.settings.register(MODULE_ID, STATE_KEY, {
        scope: "world", config: false, default: emptyTimer(),
        type: new SchemaField({
            id: new StringField({ initial: "", nullable: false }),
            status: new StringField({ initial: "hidden", choices: ["hidden", "running", "paused"], nullable: false }),
            label: new StringField({ initial: "", nullable: false, validate: value => value.length <= 120 }),
            // Принимаем старое сохранённое значение, но больше не предлагаем и не рисуем его.
            style: new StringField({ initial: "digital", choices: [...STYLES, "clock"], nullable: false }),
            duration: new NumberField({ initial: 60000, min: 1000, max: MAX_DURATION, nullable: false }),
            remaining: new NumberField({ initial: 60000, min: 0, max: MAX_DURATION, nullable: false }),
            deadline: number(0), wallDeadline: number(0), origin: number(0)
        }),
        onChange: syncTimer
    });
    Hooks.on("updateSetting", setting => {
        if (setting.key === `${MODULE_ID}.${ENABLED_KEY}`) syncTimer();
    });
}

// Старый круговой вид мог сохраниться в мире до обновления.
export const timerState = () => {
    const state = game.settings.get(MODULE_ID, STATE_KEY);
    return STYLES.includes(state.style) ? state : { ...state, style: "digital" };
};

/** Foundry enforces world-setting write permissions; no client-supplied sender identity. */
export function controlTimer(action, data = {}) {
    const operation = async () => {
        if (!game.user.isGM || !game.settings.get(MODULE_ID, ENABLED_KEY)) return;
        const state = transition(timerState(), action, { ...data, id: foundry.utils.randomID() }, game.time.serverTime);
        await game.settings.set(MODULE_ID, STATE_KEY, state);
    };
    queue = queue.then(operation, operation);
    return queue;
}

export function syncTimer() {
    if (!game.ready) return;
    const state = timerState();
    if (!game.settings.get(MODULE_ID, ENABLED_KEY) || state.status === "hidden") {
        panel?.remove();
        panel = null;
        clearInterval(interval);
        interval = null;
        lastId = "";
        for (const callback of observers) callback(state, state.remaining);
        return;
    }
    if (!panel) {
        panel = document.createElement("aside");
        panel.className = "lazopt-timer";
        panel.setAttribute("aria-label", game.i18n.localize("LAZOPT.Features.sharedTimer.Name"));
        panel.innerHTML = `
            <span class="lazopt-timer-visual" aria-hidden="true">
                <span class="lazopt-timer-glass"></span>
            </span>
            <span class="lazopt-timer-caption">
                <span class="lazopt-timer-label" dir="auto"></span>
                <span class="lazopt-timer-status" aria-live="polite"></span>
            </span>
            <strong class="lazopt-timer-time" role="timer"></strong>
            <span class="lazopt-timer-track" aria-hidden="true"></span>`;
        if (game.user.isGM) {
            const manage = document.createElement("button");
            manage.type = "button";
            manage.className = "lazopt-timer-manage";
            manage.title = t("Manage");
            manage.setAttribute("aria-label", manage.title);
            manage.innerHTML = '<i class="fa-solid fa-sliders" aria-hidden="true"></i>';
            manage.addEventListener("click", openControls);
            panel.append(manage);
            panel.classList.toggle("is-gm", true);
            panel.addEventListener("click", event => {
                if (!manage.contains(event.target)) openControls();
            });
        }
        document.body.append(panel);
        interval = setInterval(paint, 100);
    }
    paint(state);
}

function openControls() { game.modules.get(MODULE_ID).api.openTimer(); }

function paint(state = timerState()) {
    if (!panel) return;
    const remaining = remainingTime(state, game.time.serverTime);
    const finished = remaining <= 0;
    // Notify only an observed crossing, never replay an alarm on join or re-enable.
    if (state.id === lastId && previousRemaining > 0 && finished) ui.notifications.info(t("Finished"));
    lastId = state.id;
    previousRemaining = remaining;
    panel.dataset.style = state.style;
    panel.classList.toggle("is-finished", finished);
    panel.classList.toggle("is-paused", !finished && state.status === "paused");
    panel.classList.toggle("is-ending", state.status === "running" && remaining > 0 && remaining <= 10000);
    panel.style.setProperty("--timer-progress", String(Math.max(0, Math.min(1, remaining / state.duration))));
    setText(panel.querySelector(".lazopt-timer-label"), state.label || t("DefaultLabel"));
    setText(panel.querySelector(".lazopt-timer-time"), formatTime(remaining));
    setText(panel.querySelector(".lazopt-timer-status"), finished ? t("Finished") : state.status === "paused" ? t("Paused") : "");
    for (const callback of observers) callback(state, remaining);
}

function setText(element, text) {
    if (element.textContent !== text) element.textContent = text;
}
