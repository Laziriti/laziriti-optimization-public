import { Feature } from "../../core/feature.js";

/** Ширина основного сайдбара через штатную переменную Foundry v14. */
export class SidebarWidth extends Feature {
    static id = "sidebarWidth";
    static kind = "convenience";
    static section = "interface";
    static icon = "fa-solid fa-arrows-left-right";

    static defineSettings() {
        return {
            width: {
                type: new foundry.data.fields.NumberField({
                    required: true, nullable: false, integer: true,
                    min: 240, max: 800, step: 1, initial: 400
                }),
                default: 400
            }
        };
    }

    onEnable({ width }) {
        const body = document.body;
        const className = "lazopt-sidebar-width";
        const property = "--lazopt-sidebar-width";
        const hadClass = body.classList.contains(className);
        const previous = body.style.getPropertyValue(property);
        const priority = body.style.getPropertyPriority(property);
        this.onCleanup(() => {
            if (!hadClass) body.classList.remove(className);
            if (previous) body.style.setProperty(property, previous, priority);
            else body.style.removeProperty(property);
        });
        body.style.setProperty(property, `${width / 16}rem`);
        body.classList.add(className);
    }
}
