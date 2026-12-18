/**
 * Клиент Foundry v14 подменяет массив операции после pre-хуков и читает его
 * перед отправкой пакета. Проверяем и актуальность снимка, и подготовленные данные.
 */
export function guardDocumentBatch(operation, field, expected, checkCurrent, matches, rejected) {
    let prepared = foundry.utils.deepClone(expected);
    return {
        ...operation,
        get [field]() {
            checkCurrent();
            if (!matches(prepared, expected)) throw rejected();
            return prepared;
        },
        set [field](value) { prepared = value; }
    };
}
