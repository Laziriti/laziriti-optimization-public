import { Feature } from "../../core/feature.js";

const CLASS = "lazopt-compact-sidebar";
const DIRECTORY_CLASS = "lazopt-compact-directory";
const DIRECTORIES = {
    scenes: ".scenes-sidebar",
    actors: ".actors-sidebar",
    items: ".items-sidebar",
    journal: ".journal-sidebar",
    tables: ".tables-sidebar",
    cards: ".cards-sidebar",
    macros: ".macros-sidebar",
    compendium: ".compendium-sidebar, .compendium-directory"
};
const DEFAULT_TABS = Object.keys(DIRECTORIES);

/** Компактные каталоги через CSS; DOM и обработчики директорий остаются штатными. */
export class CompactSidebar extends Feature {
    static id = "compactSidebar";
    static kind = "convenience";
    static section = "interface";
    static icon = "fa-solid fa-list";

    static defineSettings() {
        const { NumberField, SetField, StringField } = foundry.data.fields;
        const height = (initial, max) => ({
            type: new NumberField({ required: true, nullable: false, integer: true, min: 24, max, step: 1, initial }),
            default: initial
        });
        return {
            tabs: {
                type: new SetField(new StringField({
                    choices: Object.fromEntries(DEFAULT_TABS.map(id => [id, `LAZOPT.Features.lazySidebar.Tabs.${id}`]))
                })),
                default: DEFAULT_TABS
            },
            rowHeight: height(32, 64),
            folderHeight: height(28, 56)
        };
    }

    onEnable({ rowHeight, folderHeight, tabs = DEFAULT_TABS }) {
        const body = document.body;
        const hadClass = body.classList.contains(CLASS);
        const properties = {
            "--lazopt-sidebar-row-height": `${rowHeight / 16}rem`,
            "--lazopt-sidebar-folder-height": `${folderHeight / 16}rem`
        };
        const previous = Object.keys(properties).map(key =>
            [key, body.style.getPropertyValue(key), body.style.getPropertyPriority(key)]
        );
        this.onCleanup(() => {
            if (!hadClass) body.classList.remove(CLASS);
            for (const [key, value, priority] of previous) {
                if (value) body.style.setProperty(key, value, priority);
                else body.style.removeProperty(key);
            }
        });
        for (const [key, value] of Object.entries(properties)) body.style.setProperty(key, value);
        body.classList.add(CLASS);

        // Только выбранные корни каталогов; новые окна получают класс после рендера.
        const selector = Array.from(tabs).map(id => DIRECTORIES[id]).filter(Boolean).join(", ");
        const marked = new Set();
        const mark = root => {
            if (!selector || !root?.querySelectorAll) return;
            const directories = [...root.querySelectorAll(selector)];
            if (root.matches?.(selector)) directories.push(root);
            for (const directory of directories) {
                if (directory.classList.contains(DIRECTORY_CLASS)) continue;
                directory.classList.add(DIRECTORY_CLASS);
                marked.add(directory);
            }
        };
        this.onCleanup(() => {
            for (const directory of marked) directory.classList.remove(DIRECTORY_CLASS);
            marked.clear();
        });
        mark(body);
        this.hook("renderApplicationV2", app => mark(app.element));
        this.hook("closeApplicationV2", app => {
            // Не затрагиваем DOM, временно выгруженный ленивым сайдбаром.
            const root = app.element;
            if (!root) return;
            for (const directory of marked) {
                if (directory !== root && !root.contains(directory)) continue;
                directory.classList.remove(DIRECTORY_CLASS);
                marked.delete(directory);
            }
        });

        // Полное название доступно при наведении без обхода и изменения всех строк.
        let hovered = null;
        let title = "";
        const restoreTitle = () => {
            if (hovered?.getAttribute("title") === title) hovered.removeAttribute("title");
            hovered = null;
        };
        this.onCleanup(restoreTitle);
        this.listen(body, "pointerover", event => {
            const name = event.target.closest?.(".entry-name, .folder-name");
            if (name === hovered) return;
            restoreTitle();
            if (!name?.closest(`.${DIRECTORY_CLASS}`) || name.hasAttribute("title") || name.hasAttribute("data-tooltip")) return;
            title = name.textContent.trim();
            if (!title) return;
            hovered = name;
            name.setAttribute("title", title);
        });
        this.listen(body, "pointerout", event => {
            if (hovered && !hovered.contains(event.relatedTarget)) restoreTitle();
        });
    }
}
