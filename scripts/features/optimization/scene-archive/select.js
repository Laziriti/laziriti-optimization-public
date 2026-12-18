import { esc } from "./util.js";

/**
 * Собственный выпадающий список вместо нативного <select>: попап нативного списка
 * рисуется системой (белый на тёмной теме) и не поддаётся стилизации.
 *
 * Значение хранится в скрытом input с тем же name, поэтому список работает
 * в формах DialogV2; при выборе на этом input срабатывает всплывающий "change".
 */

/** Максимум пунктов, при котором поиск внутри списка не нужен. */
const SEARCH_THRESHOLD = 8;

/**
 * @param {object} config
 * @param {string} config.name                     name скрытого input
 * @param {{value: string, label: string}[]} config.options
 * @param {string} config.value                    выбранное значение
 * @param {string} [config.attrs]                  дополнительные атрибуты скрытого input (например, data-sort)
 * @param {"down"|"up"} [config.placement="down"]  куда раскрывается список
 */
export function selectHTML({ name, options, value, attrs = "", placement = "down" }) {
    const current = options.find(option => option.value === value) ?? options[0];

    const items = options.map(option =>
        `<div class="lazopt-sa-select-option${option === current ? " selected" : ""}" role="option"
              data-value="${esc(option.value)}" data-label="${esc(option.label)}">${esc(option.label)}</div>`
    ).join("");

    return `<div class="lazopt-sa-select" data-placement="${placement}">
        <input type="hidden" name="${esc(name)}" value="${esc(current?.value ?? "")}" ${attrs}>
        <div class="lazopt-sa-select-trigger" tabindex="0" role="combobox" aria-haspopup="listbox" aria-expanded="false">
            <span class="text">${esc(current?.label ?? "")}</span>
            <i class="fa-solid fa-chevron-down icon" inert></i>
        </div>
        <div class="lazopt-sa-select-dropdown" role="listbox">${items}</div>
    </div>`;
}

class CustomSelect {
    #el;
    #trigger;
    #dropdown;
    #input;
    #text;
    #search = null;
    #highlighted = -1;
    #onOutside = event => {
        if (!this.#el.contains(event.target)) this.close();
    };

    constructor(el) {
        this.#el = el;
        this.#trigger = el.querySelector(".lazopt-sa-select-trigger");
        this.#dropdown = el.querySelector(".lazopt-sa-select-dropdown");
        this.#input = el.querySelector("input[type='hidden']");
        this.#text = el.querySelector(".text");

        if (this.#options().length > SEARCH_THRESHOLD) this.#injectSearch();

        this.#trigger.addEventListener("click", () => this.toggle());
        this.#trigger.addEventListener("keydown", event => this.#onKeyDown(event));
        this.#dropdown.addEventListener("click", event => {
            const option = event.target.closest(".lazopt-sa-select-option");
            if (option) this.select(option.dataset.value);
        });
        document.addEventListener("pointerdown", this.#onOutside, true);
    }

    get isOpen() {
        return this.#el.classList.contains("open");
    }

    #options() {
        return [...this.#dropdown.querySelectorAll(".lazopt-sa-select-option")];
    }

    #visibleOptions() {
        return this.#options().filter(option => !option.hidden);
    }

    #injectSearch() {
        const wrap = document.createElement("div");
        wrap.className = "lazopt-sa-select-search";
        wrap.innerHTML = `<input type="text" placeholder="Поиск…" autocomplete="off">`;
        this.#dropdown.prepend(wrap);

        this.#search = wrap.querySelector("input");
        this.#search.addEventListener("input", () => this.#filter(this.#search.value));
        this.#search.addEventListener("keydown", event => this.#onKeyDown(event));
    }

    #filter(query) {
        const needle = query.toLocaleLowerCase("ru").trim();
        for (const option of this.#options()) {
            option.hidden = Boolean(needle) && !option.dataset.label.toLocaleLowerCase("ru").includes(needle);
        }
        this.#setHighlight(-1);
    }

    #setHighlight(index) {
        const visible = this.#visibleOptions();
        this.#highlighted = Math.max(-1, Math.min(index, visible.length - 1));

        this.#options().forEach(option => option.classList.remove("highlighted"));
        const target = visible[this.#highlighted];
        if (target) {
            target.classList.add("highlighted");
            target.scrollIntoView({ block: "nearest" });
        }
    }

    #onKeyDown(event) {
        const consume = () => {
            event.preventDefault();
            event.stopPropagation();
        };

        switch (event.key) {
            case "ArrowDown":
                consume();
                if (!this.isOpen) this.open();
                else this.#setHighlight(this.#highlighted + 1);
                break;
            case "ArrowUp":
                consume();
                if (!this.isOpen) this.open();
                else this.#setHighlight(this.#highlighted - 1);
                break;
            case "Enter":
            case " ":
                // Пробел в поле поиска — это текст, а не выбор.
                if (event.target === this.#search && event.key === " ") return;
                consume();
                if (this.isOpen && this.#highlighted >= 0) this.select(this.#visibleOptions()[this.#highlighted].dataset.value);
                else this.toggle();
                break;
            case "Escape":
                // Закрытый список не перехватывает Esc — его получает окно.
                if (!this.isOpen) return;
                consume();
                this.close();
                this.#trigger.focus();
                break;
            case "Tab":
                this.close();
                break;
        }
    }

    open() {
        this.#el.classList.add("open");
        this.#trigger.setAttribute("aria-expanded", "true");

        const selected = this.#options().findIndex(option => option.classList.contains("selected"));
        if (this.#search) {
            this.#search.value = "";
            this.#filter("");
            this.#search.focus();
        }
        this.#setHighlight(selected);
    }

    close() {
        this.#el.classList.remove("open");
        this.#trigger.setAttribute("aria-expanded", "false");
    }

    toggle() {
        if (this.isOpen) this.close();
        else this.open();
    }

    select(value) {
        const option = this.#options().find(item => item.dataset.value === value);
        if (!option) return;

        this.#options().forEach(item => item.classList.toggle("selected", item === option));
        this.#text.textContent = option.dataset.label;
        this.close();
        this.#trigger.focus();

        if (this.#input.value !== value) {
            this.#input.value = value;
            this.#input.dispatchEvent(new Event("change", { bubbles: true }));
        }
    }

    destroy() {
        document.removeEventListener("pointerdown", this.#onOutside, true);
    }
}

/** Оживить все списки внутри root. @returns {{destroy: () => void}[]} */
export function mountSelects(root) {
    return [...root.querySelectorAll(".lazopt-sa-select")].map(el => new CustomSelect(el));
}
