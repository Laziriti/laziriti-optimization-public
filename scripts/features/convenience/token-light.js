import { Feature } from "../../core/feature.js";
import { log } from "../../core/logger.js";

const TOOL = "lazopt-token-light";
// Радиусы в клетках. Оба отсчитываются от центра токена.
const PRESETS = [
    { name: "Torch", icon: "fire", bright: 4, dim: 8, color: "#ff963d", type: "torch" },
    { name: "Candle", icon: "fire-flame-simple", bright: 1, dim: 2, color: "#ffc46b", type: "flame" },
    { name: "Lantern", icon: "lightbulb", bright: 6, dim: 12, color: "#ffda94" },
    { name: "Beam", icon: "sun", bright: 12, dim: 24, color: "#ffe6b5", angle: 60 },
    { name: "Daylight", icon: "cloud-sun", bright: 12, dim: 24, color: "#fffcee" },
    { name: "Magic", icon: "wand-magic-sparkles", bright: 4, dim: 8, color: "#99aaff", type: "pulse" }
];

const label = key => game.i18n.localize(`${TokenLight.i18nKey}.${key}`);
const countLabel = (key, count) => game.i18n.format(`${TokenLight.i18nKey}.${key}`, { count });

function presetLight(preset, distance) {
    const radius = cells => Number((cells * distance).toFixed(2));
    return {
        negative: false, bright: radius(preset.bright), dim: radius(preset.dim),
        angle: preset.angle ?? 360, color: preset.color, alpha: 0.5,
        animation: { type: preset.type ?? null, speed: 5, intensity: 5 }
    };
}

function customForm(light) {
    const form = document.createElement("form");
    form.innerHTML = `
        <label><span data-label="Bright"></span><input name="bright" type="number" min="0" step="0.01" required></label>
        <label><span data-label="Dim"></span><input name="dim" type="number" min="0" step="0.01" required></label>
        <label><span data-label="Color"></span><input name="color" type="color"></label>
        <label><span data-label="Angle"></span><input name="angle" type="number" min="1" max="360" required></label>
        <label class="wide"><span data-label="Alpha"></span><input name="alpha" type="range" min="0" max="1" step="0.05"></label>
        <label class="wide"><span data-label="Animation"></span><select name="animation"></select></label>
        <label><span data-label="Speed"></span><input name="speed" type="number" min="0" max="10" required></label>
        <label><span data-label="Intensity"></span><input name="intensity" type="number" min="1" max="10" required></label>
        <button type="button" data-label="Back"></button>
        <button type="submit" data-label="Apply"></button>`;
    for (const node of form.querySelectorAll("[data-label]")) node.textContent = label(node.dataset.label);
    const fields = form.elements;
    fields.animation.add(new Option(label("None"), ""));
    for (const [key, config] of Object.entries(CONFIG.Canvas.lightAnimations)) {
        fields.animation.add(new Option(game.i18n.localize(config.label), key));
    }
    const current = light.bright || light.dim ? light : presetLight(PRESETS[0], canvas.scene.grid.distance);
    for (const key of ["bright", "dim", "angle", "alpha"]) fields[key].value = current[key];
    fields.color.value = current.color?.toString() ?? "#ffffff";
    fields.animation.value = current.animation.type || "";
    fields.speed.value = current.animation.speed;
    fields.intensity.value = current.animation.intensity;
    const sync = () => { fields.speed.disabled = fields.intensity.disabled = !fields.animation.value; };
    fields.animation.onchange = sync;
    sync();
    return form;
}

export class TokenLight extends Feature {
    static id = "tokenLight";
    static kind = "convenience";
    static section = "canvas";
    static icon = "fa-solid fa-lightbulb";

    #menu;
    #position;

    onEnable() {
        const refresh = () => {
            if (ui.controls?.rendered) ui.controls.render({ reset: true }).catch(error => log.error(this.id, error));
        };
        this.onCleanup(refresh);
        this.hook("getSceneControlButtons", controls => {
            const tools = controls.tokens?.tools;
            if (!tools) return;
            tools[TOOL] = {
                name: TOOL, title: `${TokenLight.i18nKey}.Name`, icon: TokenLight.icon, button: true,
                order: Math.max(0, ...Object.values(tools).map(tool => tool.order ?? 0)) + 1,
                onChange: (event, active) => { if (active && this.active) this.#open(event.target); }
            };
        });
        for (const hook of ["canvasTearDown", "controlToken", "renderSceneControls"]) {
            this.hook(hook, () => this.#close());
        }
        this.listen(window, "resize", () => this.#position?.());
        refresh();
    }

    onDisable() {
        this.#close();
    }

    #close() {
        this.#menu?.remove();
        this.#menu = null;
        this.#position = null;
    }

    #open(anchor) {
        this.#close();
        const scene = canvas.scene;
        const selected = canvas.tokens.controlled.map(token => token.document);
        if (!selected.length) return ui.notifications.info(label("Select"));
        const docs = selected.filter(doc => doc.canUserModify(game.user, "update"));
        if (docs.length !== selected.length) ui.notifications.warn(countLabel("Skipped", selected.length - docs.length));
        if (!docs.length) return;

        const menu = this.#menu = document.createElement("div");
        menu.className = TOOL;
        menu.popover = "auto";
        menu.addEventListener("toggle", event => {
            if (event.newState === "closed" && this.#menu === menu) this.#close();
        });
        const apply = async light => {
            if (this.#menu !== menu || canvas.scene !== scene) return;
            this.#close();
            try {
                await scene.updateEmbeddedDocuments("Token", docs.map(doc => ({
                    _id: doc.id, light: foundry.utils.deepClone(light)
                })));
            } catch (error) {
                log.error(this.id, error);
                ui.notifications.error(label("Failed"));
            }
        };

        const header = document.createElement("header");
        const title = document.createElement("strong");
        title.textContent = label("Name");
        header.append(title, countLabel("Count", docs.length));
        const radii = document.createElement("small");
        radii.textContent = [label("Bright") + " / " + label("Dim"), scene.grid.units].filter(Boolean).join(" · ");
        const list = document.createElement("div");
        const button = (key, icon, action) => {
            const row = document.createElement("button");
            row.type = "button";
            const glyph = document.createElement("i");
            glyph.className = `fa-solid fa-${icon}`;
            row.append(glyph, label(key));
            row.onclick = action;
            list.append(row);
            return row;
        };
        for (const preset of PRESETS) {
            const light = presetLight(preset, scene.grid.distance);
            const row = button(preset.name, preset.icon, () => apply(light));
            row.firstChild.style.color = light.color;
            const values = document.createElement("span");
            values.textContent = `${light.bright} / ${light.dim}`;
            row.append(values);
        }
        const position = this.#position = () => {
            const rect = anchor.getBoundingClientRect();
            menu.style.left = Math.max(8, Math.min(rect.right + 8, innerWidth - menu.offsetWidth - 8)) + "px";
            menu.style.top = Math.max(8, Math.min(rect.top, innerHeight - menu.offsetHeight - 8)) + "px";
        };
        button("Custom", "sliders", () => {
            const form = customForm(docs[0].light);
            list.replaceWith(form);
            title.textContent = label("Custom");
            position();
            form.querySelector('button[type="button"]').onclick = () => {
                form.replaceWith(list);
                title.textContent = label("Name");
                position();
            };
            form.onsubmit = event => {
                event.preventDefault();
                const f = form.elements;
                apply({
                    negative: false, bright: f.bright.valueAsNumber, dim: f.dim.valueAsNumber,
                    angle: f.angle.valueAsNumber, color: f.color.value, alpha: f.alpha.valueAsNumber,
                    animation: { type: f.animation.value || null, speed: f.speed.valueAsNumber, intensity: f.intensity.valueAsNumber }
                });
            };
        });
        button("Off", "power-off", () => apply({ bright: 0, dim: 0 }));
        menu.append(header, radii, list);
        document.body.append(menu);
        menu.showPopover();
        position();
    }
}
