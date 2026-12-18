import { Feature } from "../../core/feature.js";

const UINT32_RANGE = 2 ** 32;
const UINT53_RANGE = 2 ** 53;
const asUint64 = value => BigInt.asUintN(64, value);

// PCG32 XSH-RR с независимым выбором потока.
export function createPcg32(seed, stream) {
    const increment = asUint64((stream << 1n) | 1n);
    let state = asUint64(seed + increment);

    function next() {
        const previous = state;
        state = asUint64(previous * 6364136223846793005n + increment);
        const bits = Number(BigInt.asUintN(32, ((previous >> 18n) ^ previous) >> 27n));
        const rotation = Number(previous >> 59n);
        return ((bits >>> rotation) | (bits << (32 - rotation))) >>> 0;
    }

    next();
    return next;
}

function rotateLeft64(value, bits) {
    return asUint64(value << bits) | (value >> (64n - bits));
}

// xoshiro256** 1.0 по алгоритму Дэвида Блэкмана и Себастьяно Виньи.
export function createXoshiro256StarStar(seed) {
    let [s0, s1, s2, s3] = seed;
    if ((s0 | s1 | s2 | s3) === 0n) s0 = 1n;

    return () => {
        const result = asUint64(rotateLeft64(asUint64(s1 * 5n), 7n) * 9n);
        const shifted = asUint64(s1 << 17n);
        s2 ^= s0;
        s3 ^= s1;
        s1 ^= s2;
        s0 ^= s3;
        s2 ^= shifted;
        s3 = rotateLeft64(s3, 45n);
        return result;
    };
}

function rollFace(term, nextUint32) {
    const faces = term.faces;
    if (!Number.isSafeInteger(faces) || faces < 1) {
        return term.mapRandomFace(nextUint32() / UINT32_RANGE);
    }

    const wide = faces > UINT32_RANGE;
    const range = wide ? UINT53_RANGE : UINT32_RANGE;
    // Отбрасываем неполный хвост диапазона, чтобы остатки имели равные шансы.
    const limit = range - (range % faces);
    let sample;
    do {
        sample = nextUint32();
        if (wide) sample = (sample >>> 11) * UINT32_RANGE + nextUint32();
    } while (sample >= limit);
    const index = sample % faces;
    // Для больших кубиков вычисляем грань целочисленно, чтобы округление дроби не сдвинуло её.
    return wide ? term.minValue + index : term.mapRandomFace((index + 0.5) / faces);
}

export class DiceGenerators extends Feature {
    static id = "diceGenerators";
    static kind = "convenience";
    static icon = "fa-solid fa-dice";

    onEnable() {
        const { methods } = CONFIG.Dice.fulfillment;
        const seeds = crypto.getRandomValues(new BigUint64Array(6));
        const pcg32 = createPcg32(seeds[0], seeds[1]);
        const xoshiro = createXoshiro256StarStar(seeds.subarray(2));
        const buffer = new Uint32Array(1);
        const generators = {
            "lazopt-pcg32": ["PCG32", pcg32],
            "lazopt-xoshiro256ss": ["xoshiro256**", () => Number(xoshiro() >> 32n)],
            "lazopt-web-crypto": ["Web Crypto", () => crypto.getRandomValues(buffer)[0]]
        };

        for (const [id, [label, nextUint32]] of Object.entries(generators)) {
            if (Object.hasOwn(methods, id)) continue;
            const method = { label, interactive: false, handler: term => rollFace(term, nextUint32) };
            methods[id] = method;
            this.onCleanup(() => {
                if (methods[id] === method) delete methods[id];
            });
        }
    }
}
