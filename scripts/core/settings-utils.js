/**
 * Совпадают ли значения настроек (Set и массив сравниваются без учёта порядка).
 * @returns {boolean}
 */
export function sameSettingValue(a, b) {
    const norm = value => value instanceof Set || Array.isArray(value)
        ? JSON.stringify([...value].sort())
        : JSON.stringify(value);
    return norm(a) === norm(b);
}

/** Ограничения видимости из SettingsConfig v14 для настройки или пункта меню. */
export function canAccessSetting(key, restricted) {
    const { _ALLOWED_ASSISTANT_KEYS: assistant = [], _GAMEMASTER_ONLY_KEYS: gmOnly = [] } =
        foundry.documents.BaseSetting;
    if (restricted && !game.user.can("SETTINGS_MODIFY") && !(game.user.isGM && assistant.includes(key))) return false;
    return !gmOnly.includes(key) || game.user.hasRole("GAMEMASTER");
}

/** Мировые настройки в меню модуля доступны для записи ГМу с правом менять настройки мира. */
export function canEditFeatureSetting(config) {
    return Boolean(config && ((config.scope !== "world")
        || (game.user?.isGM && game.user.can("SETTINGS_MODIFY"))));
}
