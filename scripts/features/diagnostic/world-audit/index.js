import { Feature } from "../../../core/feature.js";
import { WorldAuditApp } from "./app.js";

export class WorldAudit extends Feature {
    static id = "worldAudit";
    static kind = "diagnostic";
    static section = "diagnostics";
    static gmOnly = true;
    static defaultEnabled = true;
    static icon = "fa-solid fa-clipboard-check";

    #app;

    static defineSettings() {
        const { BooleanField, NumberField, StringField } = foundry.data.fields;
        class FolderField extends StringField {
            _toInput(config) {
                return foundry.applications.elements.HTMLFilePickerElement.create({
                    ...config, type: "folder", noupload: true, placeholder: "modules/my-module"
                });
            }
        }

        const number = (value, integer = true) => ({
            type: new NumberField({ min: 0, nullable: false, integer, step: integer ? 1 : 0.1, initial: value }),
            default: value, group: "limits"
        });
        const path = (Type = StringField) => ({
            type: new Type({ nullable: false }), default: "", scope: "user", group: "paths"
        });
        const toggle = (value, group, scope = "client") => ({
            type: new BooleanField(), default: value, group, scope
        });
        return {
            checkBrokenLinks: toggle(true, "links"),
            ignoreExternal: toggle(false, "links"),
            checkModulePath: toggle(false, "paths", "user"),
            modulePath: path(FolderField),
            excludePathsContains: path(),
            excludePathsStarts: path(),
            maxWalls: number(500),
            maxLights: number(200),
            maxSceneSize: number(10, false),
            maxSceneResolution: number(4096),
            maxTileSize: number(5, false),
            maxTileResolution: number(2048),
            maxPortraitSize: number(2, false),
            maxPortraitResolution: number(1024),
            maxTokenSize: number(1, false),
            maxTokenResolution: number(512),
            maxSceneSoundSize: number(5, false),
            maxPlaylistSoundSize: number(10, false)
        };
    }

    open() {
        if (!this.active) return;
        if (!this.#app) {
            const app = this.#app = new WorldAuditApp(() => this.config);
            // Вместе с окном освобождаем отчёт, сравнение, выборку и кэш файлов.
            app.addEventListener("close", () => {
                if (this.#app === app) this.#app = null;
            }, { once: true });
        }
        return this.#app.render({ force: true });
    }

    onDisable() {
        void this.#app?.close();
        this.#app = null;
    }
}
