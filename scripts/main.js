import { MODULE_ID } from "./constants.js";
import { log, setDebug } from "./core/logger.js";
import { registry } from "./core/registry.js";
import { featureNews } from "./core/feature-news.js";
import { report } from "./core/settings-tools.js";
import { installDoorPermissions, syncDoorPermissions } from "./features/convenience/door-permissions/runtime.js";
import { installCameraBounds, syncCameraBounds } from "./features/convenience/camera-bounds/runtime.js";
import { installTableRules } from "./features/convenience/table-rules.js";
import { registerJournalSlots } from "./features/convenience/taskbar-journal-sets.js";
import { SettingsMenu } from "./core/settings-menu.js";
import { SystemSettingsMenu } from "./core/system-settings-menu.js";
import { disableLegacyMacros } from "./core/legacy.js";
import "./core/socket.js";
import "./core/teaching-receiver.js";
import { installPrivateReceiver } from "./core/private-receiver.js";
import { registerSpotlightSettings, syncSpotlight, spotlight } from "./core/spotlight.js";
import { CORE_FEATURES } from "./features/index.js";
import { DIAGNOSTIC_FEATURES } from "./features/diagnostic/index.js";
import { SYSTEM_FEATURES } from "./systems/index.js";
import { registerRollShortcutSettings, syncRollShortcuts } from "./systems/dnd5e/roll-shortcuts/runtime.js";
import { installBlindSkills } from "./systems/dnd5e/blind-skills.js";
import { installActorHtmlExport } from "./systems/dnd5e/actor-html-export/index.js";
import { styleTest } from "./diagnostics/style-probe.js";
import { insertTest, quickCheck } from "./diagnostics/insert-probe.js";
import { cssBisect } from "./diagnostics/css-bisect.js";
import { registerTimerSettings, syncTimer } from "./features/convenience/shared-timer/runtime.js";
import { installMusicControl, syncMusicControl, syncMusicSeek } from "./features/convenience/music-control/runtime.js";
import { registerStartupMacroSettings, runStartupMacros } from "./features/convenience/startup-macros/runtime.js";

Hooks.once("init", () => {
    const featureClasses = [...CORE_FEATURES, ...DIAGNOSTIC_FEATURES, ...SYSTEM_FEATURES];
    // Учитываем полный состав модуля, даже если фича скрыта от игрока или недоступна в текущем мире.
    featureNews.initialize(featureClasses.map(FeatureClass => FeatureClass.id));
    for (const FeatureClass of featureClasses) {
        registry.register(FeatureClass);
    }

    SettingsMenu.register();
    SystemSettingsMenu.register();
    registry.registerSettings();
    registerJournalSlots();
    installDoorPermissions();
    installCameraBounds();
    installTableRules();
    registerSpotlightSettings();
    registerRollShortcutSettings();
    installBlindSkills();
    installActorHtmlExport();
    registerTimerSettings();
    installMusicControl();
    registerStartupMacroSettings();

    game.keybindings.register(MODULE_ID, "spotlightControl", {
        name: "LAZOPT.Keybindings.spotlightControl.Name",
        hint: "LAZOPT.Keybindings.spotlightControl.Hint",
        editable: [{ key: "KeyZ" }],
        onDown: context => !context.repeat && spotlight.press()
    });

    game.keybindings.register(MODULE_ID, "gmVisionToggle", {
        name: "LAZOPT.Keybindings.gmVisionToggle.Name",
        hint: "LAZOPT.Keybindings.gmVisionToggle.Hint",
        editable: [{ key: "KeyG" }],
        restricted: true,
        onDown: context => !context.repeat && (registry.features.get("gmVision")?.toggle() ?? false)
    });

    game.keybindings.register(MODULE_ID, "teachingToggle", {
        name: "LAZOPT.Keybindings.teachingToggle.Name",
        hint: "LAZOPT.Keybindings.teachingToggle.Hint",
        editable: [{ key: "KeyT", modifiers: ["Control", "Alt"] }],
        restricted: true,
        onDown: () => {
            const feature = registry.features.get("teachingMode");
            if (!feature?.active) return false;
            feature.toggle();
            return true;
        }
    });

    game.keybindings.register(MODULE_ID, "journalPanelToggle", {
        name: "LAZOPT.Keybindings.journalPanelToggle.Name",
        hint: "LAZOPT.Keybindings.journalPanelToggle.Hint",
        editable: [],
        onDown: context => !context.repeat && (registry.features.get("taskbar")?.toggleJournalPanel() ?? false)
    });

    game.keybindings.register(MODULE_ID, "taskbarTopmost", {
        name: "LAZOPT.Keybindings.taskbarTopmost.Name",
        hint: "LAZOPT.Keybindings.taskbarTopmost.Hint",
        editable: [],
        onDown: context => !context.repeat && (registry.features.get("taskbar")?.toggleTopmost() ?? false)
    });

    game.keybindings.register(MODULE_ID, "globalSearch", {
        name: "LAZOPT.Keybindings.globalSearch.Name",
        hint: "LAZOPT.Keybindings.globalSearch.Hint",
        editable: [{ key: "Space", modifiers: ["Control"] }],
        onDown: context => !context.repeat && (registry.features.get("globalSearch")?.open() ?? false)
    });

    game.settings.register(MODULE_ID, "debug", {
        name: "LAZOPT.Settings.debug.Name",
        hint: "LAZOPT.Settings.debug.Hint",
        scope: "client",
        config: true,
        type: new foundry.data.fields.BooleanField(),
        default: false,
        onChange: setDebug
    });
    setDebug(game.settings.get(MODULE_ID, "debug"));

    /*
     * API для макросов:
     *   game.modules.get("laziriti-optimization").api.toggle("lazySidebar")
     */
    game.modules.get(MODULE_ID).api = {
        features: registry.features,
        diagnostics: report,
        enable: id => registry.setEnabled(id, true),
        disable: id => registry.setEnabled(id, false),
        toggle: id => registry.toggle(id),
        openSettings: () => new SettingsMenu().render({ force: true }),
        openSystemSettings: () => new SystemSettingsMenu().render({ force: true }),
        openWindowLayouts: () => registry.features.get("windowLayouts")?.open(),
        openSpotlight: () => registry.features.get("gmSpotlight")?.open(),
        openTimer: () => registry.features.get("sharedTimer")?.open(),
        openMusicControl: () => registry.features.get("musicControl")?.open(),
        openWorldAudit: () => registry.features.get("worldAudit")?.open(),
        profiler: {
            report: () => profiler()?.report(),
            copy: () => profiler()?.copy(),
            clear: () => profiler()?.clear(),
            // Работает и без включённого профайлера: результат — в консоль и в буфер обмена.
            check: options => quickCheck(options),
            styleTest: options => copyResult(styleTest(options)),
            insertTest: options => copyResult(insertTest(options)),
            cssBisect: options => copyResult(cssBisect(options))
        }
    };
});

async function copyResult(result) {
    await game.clipboard.copyPlainText(JSON.stringify(result, null, 1));
    ui.notifications.info("Laziriti Optimization: результат теста скопирован в буфер обмена");
    return result;
}

function profiler() {
    const feature = registry.features.get("renderProfiler");
    if (feature?.active) return feature;
    ui.notifications.warn("Laziriti Optimization: включите «Профайлер окон» в настройках модуля");
    return null;
}

Hooks.once("setup", installPrivateReceiver);
Hooks.once("setup", () => runStartupMacros("setup"));

Hooks.once("ready", () => {
    disableLegacyMacros();
    registry.start();
    syncDoorPermissions();
    syncCameraBounds();
    syncSpotlight();
    syncRollShortcuts();
    syncTimer();
    syncMusicControl();
    syncMusicSeek();
    queueMicrotask(() => void registry.features.get("windowLayouts")?.restoreAtStartup());
    log.info(`Ready: ${[...registry.features.values()].filter(f => f.active).map(f => f.id).join(", ") || "nothing enabled"}`);
});
Hooks.once("ready", () => runStartupMacros("ready"));
