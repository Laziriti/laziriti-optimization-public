import { Tidy5eFeature } from "./common.js";

const NO_SHADOWS = "lazopt-tidy-no-shadows";
const NO_TRANSITIONS = "lazopt-tidy-no-transitions";

/**
 * Лёгкое оформление Tidy 5e — без теней и плавных переходов.
 *
 * Tidy 5e рисует тени (box-shadow и filter: drop-shadow) у карточек, плашек и полей, а
 * переходы ставит на `all`. Во время перетаскивания окна он сам обнуляет эти CSS-переменные
 * (класс tidy-dragging) — значит, и в покое листы с десятками строк лишь зря грузят GPU.
 * Здесь те же переменные обнуляются постоянно (правила в styles/module.css).
 * Кольцо фокуса полей оставлено: без него не видно, где курсор ввода.
 */
export class Tidy5eLightStyle extends Tidy5eFeature {
    static id = "tidy5eLightStyle";
    static icon = "fa-solid fa-feather";

    static defineSettings() {
        const { BooleanField } = foundry.data.fields;
        return {
            shadows: {
                type: new BooleanField({ initial: true }),
                default: true
            },
            transitions: {
                type: new BooleanField({ initial: true }),
                default: true
            }
        };
    }

    onEnable(config) {
        document.body.classList.toggle(NO_SHADOWS, config.shadows);
        document.body.classList.toggle(NO_TRANSITIONS, config.transitions);
    }

    onDisable() {
        document.body.classList.remove(NO_SHADOWS, NO_TRANSITIONS);
    }
}
