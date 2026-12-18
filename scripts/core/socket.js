import { MODULE_ID } from "../constants.js";
import { log } from "./logger.js";

/**
 * Обёртка над socketlib (модуль указан обязательной зависимостью в module.json).
 *
 * socketlib разрешает регистрировать обработчики только после своего хука `socketlib.ready`,
 * а фичи включаются позже (на `ready`). Поэтому обработчики объявляются один раз на уровне модуля
 * через `defineSocketHandler`, а фича в обработчике обращается к своему активному экземпляру.
 */

/** @type {Map<string, Function>} имя обработчика → функция */
const handlers = new Map();

let socket = null;

/**
 * Объявить обработчик сокета. Можно вызывать до и после готовности socketlib.
 * @param {string} name
 * @param {Function} handler
 */
export function defineSocketHandler(name, handler) {
    handlers.set(name, handler);
    socket?.register(name, handler);
}

/** @returns {object|null} сокет модуля или null, если socketlib не готов (не включён). */
export function getSocket() {
    return socket;
}

Hooks.once("socketlib.ready", () => {
    socket = socketlib.registerModule(MODULE_ID);
    for (const [name, handler] of handlers) socket.register(name, handler);
    log.debug(`socketlib ready, handlers: ${[...handlers.keys()].join(", ") || "none"}`);
});
