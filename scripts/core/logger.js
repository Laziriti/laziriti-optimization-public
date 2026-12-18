const PREFIX = "Laziriti Optimization |";

let debugEnabled = false;

export function setDebug(value) {
    debugEnabled = Boolean(value);
}

export const log = {
    // console.debug (уровень Verbose) по умолчанию скрыт в DevTools, поэтому пишем обычным уровнем; включается галочкой «debug».
    debug: (...args) => debugEnabled && console.log(PREFIX, "[debug]", ...args),
    info: (...args) => console.log(PREFIX, ...args),
    warn: (...args) => console.warn(PREFIX, ...args),
    error: (...args) => console.error(PREFIX, ...args)
};
