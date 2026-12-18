import { Feature } from "../../core/feature.js";

/** Класс ядра: снимает размытие с окон (core.experimental.noBlur и режим низкой производительности). */
const CORE_CLASS = "noblur";
const EVERYWHERE_CLASS = "lazopt-noblur";
const OPAQUE_CLASS = "lazopt-opaque";

/**
 * No Blur — отключение backdrop-filter.
 *
 * Размытие фона под полупрозрачными окнами пересчитывается GPU при каждой
 * перерисовке того, что под ними (канвас, анимации), — на слабых видеокартах
 * это заметная часть кадра. Ядро умеет снимать его только с окон (класс noblur);
 * режим «везде» снимает размытие и с подсказок, меню и CSS модулей/систем.
 * Без размытия полупрозрачный фон выглядит грязно, поэтому фон размывавшихся
 * элементов ядра делается непрозрачным — как при prefers-reduced-transparency.
 */
export class NoBlur extends Feature {
    static id = "noBlur";
    static section = "interface";
    static icon = "fa-solid fa-droplet-slash";

    static defineSettings() {
        const { BooleanField } = foundry.data.fields;
        return {
            everywhere: {
                type: new BooleanField({ initial: true }),
                default: true
            },
            opaque: {
                type: new BooleanField({ initial: true }),
                default: true
            }
        };
    }

    #addedCoreClass = false;

    onEnable(config) {
        const body = document.body;
        // Если ядро уже включило noblur своей настройкой — не снимаем его при выключении.
        this.#addedCoreClass = !body.classList.contains(CORE_CLASS);
        body.classList.add(CORE_CLASS);
        body.classList.toggle(EVERYWHERE_CLASS, config.everywhere);
        body.classList.toggle(OPAQUE_CLASS, config.opaque);
    }

    onDisable() {
        if (this.#addedCoreClass) document.body.classList.remove(CORE_CLASS);
        document.body.classList.remove(EVERYWHERE_CLASS, OPAQUE_CLASS);
        this.#addedCoreClass = false;
    }
}
