import { Feature } from "../../core/feature.js";

const CLASS = "lazopt-no-animations";
const SPINNERS_CLASS = "lazopt-keep-spinners";

/**
 * No Animations — режим слабого ПК: CSS-анимации и transitions интерфейса
 * завершаются мгновенно, плавная прокрутка отключается.
 *
 * Длительность не обнуляется, а ставится 0.01 мс: при нулевой браузер
 * не шлёт transitionend/animationend, и код, который их ждёт, зависнет.
 * Анимации через JS (element.animate) и анимации канваса это не затрагивает.
 */
export class NoAnimations extends Feature {
    static id = "noAnimations";
    static section = "interface";
    static icon = "fa-solid fa-person-running";

    static defineSettings() {
        const { BooleanField } = foundry.data.fields;
        return {
            keepSpinners: {
                type: new BooleanField({ initial: true }),
                default: true
            }
        };
    }

    onEnable(config) {
        document.body.classList.add(CLASS);
        document.body.classList.toggle(SPINNERS_CLASS, config.keepSpinners);
    }

    onDisable() {
        document.body.classList.remove(CLASS, SPINNERS_CLASS);
    }
}
