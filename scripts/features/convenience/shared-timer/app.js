import { setToolStatus } from "../../../utils/tool-status.js";
import { MODULE_ID } from "../../../constants.js";
import { interfaceScale } from "../../../utils/applications.js";
import { formatTime, MAX_DURATION, STYLES } from "./model.js";
import { controlTimer, timerState, t, watchTimer } from "./runtime.js";

const { ApplicationV2, HandlebarsApplicationMixin } = foundry.applications.api;
const PRESETS = [{ seconds: 30, time: "0:30" }, { seconds: 60, time: "1:00" },
    { seconds: 180, time: "3:00" }, { seconds: 300, time: "5:00" }];

export class TimerApp extends HandlebarsApplicationMixin(ApplicationV2) {
    static DEFAULT_OPTIONS = {
        id: "lazopt-timer-controls", classes: ["lazopt-timer-controls"],
        window: { title: "LAZOPT.Features.sharedTimer.UI.Manage", icon: "fa-solid fa-hourglass-half" },
        position: { width: 432, height: "auto" }
    };
    static PARTS = { body: { template: `modules/${MODULE_ID}/templates/shared-timer.hbs` } };

    #unwatch;
    #busy = false;
    #mode;
    #failed = false;

    _initializeApplicationOptions(options) {
        const config = super._initializeApplicationOptions(options);
        config.position.width = Math.min(config.position.width * interfaceScale(), window.innerWidth - 24);
        return config;
    }

    async _prepareContext(options) {
        const state = timerState();
        const duration = Math.ceil(state.duration / 1000);
        return {
            ...await super._prepareContext(options), label: state.label,
            minutes: Math.floor(duration / 60), seconds: duration % 60, presets: PRESETS,
            styles: STYLES.map(value => ({ value, label: t(value), selected: value === state.style }))
        };
    }

    _onRender(context, options) {
        super._onRender(context, options);
        const form = this.element.querySelector(".lazopt-timer-form");
        const { minutes, seconds, label, style } = form.elements;

        const refresh = () => {
            this.#failed = false;
            this.#updateButtons();
        };
        form.addEventListener("input", refresh);
        form.addEventListener("submit", event => {
            event.preventDefault();
            const duration = minutes.valueAsNumber * 60 + seconds.valueAsNumber;
            if (form.querySelector('[type="submit"]').disabled || !form.reportValidity()) return;
            void this.#control("start", { seconds: duration, label: label.value, style: style.value });
        });

        form.querySelectorAll("[data-seconds]").forEach(button => button.addEventListener("click", () => {
            const duration = Number(button.dataset.seconds);
            minutes.value = Math.floor(duration / 60);
            seconds.value = duration % 60;
            refresh();
        }));

        const toggle = form.querySelector("[data-timer-toggle]");
        toggle.addEventListener("click", () => void this.#control(this.#mode === "paused" ? "resume" : "pause"));
        form.querySelector("[data-timer-add]").addEventListener("click", () => void this.#control("add"));
        form.querySelector("[data-timer-hide]").addEventListener("click", async () => {
            await this.#control("hide");
            if (this.#mode === "hidden") form.querySelector('[type="submit"]').focus();
        });

        const card = form.querySelector(".lazopt-timer-live");
        const time = card.querySelector(".lazopt-timer-time");
        const status = card.querySelector(".lazopt-timer-status");
        const currentLabel = card.querySelector(".lazopt-timer-label");
        let mode;
        this.#unwatch?.();
        this.#unwatch = watchTimer((state, remaining) => {
            const nextMode = state.status === "hidden" ? "hidden" : remaining <= 0 ? "finished" : state.status;
            const formatted = nextMode === "hidden" ? "\u2014:\u2014" : formatTime(remaining);
            const title = state.label || t("DefaultLabel");
            if (time.textContent !== formatted) time.textContent = formatted;
            if (currentLabel.textContent !== title) currentLabel.textContent = title;
            card.classList.toggle("is-ending", state.status === "running" && remaining > 0 && remaining <= 10000);
            card.style.setProperty("--timer-progress", nextMode === "hidden" ? 0 : Math.min(1, remaining / state.duration));
            if (mode === nextMode) return;
            this.#mode = mode = nextMode;
            card.dataset.mode = mode;
            status.textContent = t({ hidden: "Idle", running: "Running", paused: "Paused", finished: "Finished" }[mode]);
            const paused = mode === "paused";
            toggle.querySelector("i").className = paused ? "fa-solid fa-play" : "fa-solid fa-pause";
            toggle.querySelector("span").textContent = t(paused ? "Resume" : "Pause");
            form.querySelector(".lazopt-timer-buttons").hidden = mode === "hidden";
            form.querySelector('[type="submit"] span').textContent = t(mode === "hidden" ? "Start" : "Restart");
            this.#updateButtons();
        });
    }

    _onClose(options) {
        this.#unwatch?.();
        this.#unwatch = null;
        super._onClose(options);
    }

    #updateButtons() {
        const form = this.element?.querySelector(".lazopt-timer-form");
        if (!form) return;
        const { minutes, seconds } = form.elements;
        const duration = minutes.valueAsNumber * 60 + seconds.valueAsNumber;
        const valid = minutes.validity.valid && seconds.validity.valid && duration >= 1 && duration * 1000 <= MAX_DURATION;
        for (const button of form.querySelectorAll("[data-seconds]")) {
            button.setAttribute("aria-pressed", String(valid && duration === Number(button.dataset.seconds)));
        }
        form.querySelectorAll(".lazopt-timer-buttons button").forEach(button => {
            button.disabled = this.#busy || (button.hasAttribute("data-timer-toggle") && this.#mode === "finished");
        });
        form.querySelector('[type="submit"]').disabled = this.#busy || !valid;
        if (this.#busy) setToolStatus(form, t("Updating"), { state: "loading" });
        else if (this.#failed) setToolStatus(form, t("Error"), { state: "error" });
        else if (!valid) setToolStatus(form, t("DurationError"), { state: "empty" });
        else setToolStatus(form, game.i18n.format("LAZOPT.Features.sharedTimer.UI.Next", { time: formatTime(duration * 1000) }));
    }

    async #control(action, data) {
        if (this.#busy) return;
        this.#busy = true;
        this.#failed = false;
        this.#updateButtons();
        try {
            await controlTimer(action, data);
        } catch (error) {
            console.error("Laziriti Optimization | Timer", error);
            this.#failed = true;
        } finally {
            this.#busy = false;
            this.#updateButtons();
        }
    }
}
