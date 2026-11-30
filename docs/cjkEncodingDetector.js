/*
 * Pure JavaScript CJK/Unicode encoding detector.
 *
 * Ported from the project's CjkEncodingDetector.cs so the browser demo can
 * detect text-file encodings without calling into WebAssembly.
 *
 * Detection order:
 * UTF-32/UTF-8/UTF-16 BOM -> BOM-less UTF-16 heuristic -> ASCII/strict UTF-8 ->
 * Big5/GB18030/Shift-JIS statistical fallback -> unknown.
 *
 * GB2312 and GBK are reported as "gb18030", matching TextDecoder usage.
 *
 * The Big5/GB18030/Shift-JIS statistical models are derived from uchardet 0.0.5 /
 * Mozilla Universal Charset Detector. Keep the corresponding upstream
 * licensing notices when redistributing this port.
 */

const MAX_HEURISTIC_SAMPLE_SIZE = 128 * 1024;
const MIN_LEGACY_CONFIDENCE = 0.20;
const MIN_LEGACY_MARGIN = 0.05;

const STATE_START = 0;
const STATE_ERROR = 1;
const STATE_ITS_ME = 2;

export function detectCjkEncoding(data) {
    if (!(data instanceof Uint8Array)) {
        throw new TypeError("data must be a Uint8Array");
    }

    const count = data.length;
    if (count === 0) {
        return unknown();
    }

    if (startsWith(data, 0xFF, 0xFE, 0x00, 0x00)) {
        return result("utf-32le", "UTF-32 LE BOM", 4, 1.0);
    }

    if (startsWith(data, 0x00, 0x00, 0xFE, 0xFF)) {
        return result("utf-32be", "UTF-32 BE BOM", 4, 1.0);
    }

    if (startsWith(data, 0xEF, 0xBB, 0xBF)) {
        return result("utf-8", "UTF-8 BOM", 3, 1.0);
    }

    if (startsWith(data, 0xFF, 0xFE)) {
        return result("utf-16le", "UTF-16 LE BOM", 2, 1.0);
    }

    if (startsWith(data, 0xFE, 0xFF)) {
        return result("utf-16be", "UTF-16 BE BOM", 2, 1.0);
    }

    if (looksLikeUtf16(data, 1)) {
        return result("utf-16le", "UTF-16 LE", 0, 0.90);
    }

    if (looksLikeUtf16(data, 0)) {
        return result("utf-16be", "UTF-16 BE", 0, 0.90);
    }

    const utf8Kind = classifyUtf8(data);
    if (utf8Kind !== null) {
        return result("utf-8", utf8Kind === "ascii" ? "ASCII" : "UTF-8", 0, 1.0);
    }

    return detectCjkLegacy(data);
}

function result(encoding, name, bomSize, confidence) {
    return {
        encoding,
        name,
        bomSize,
        confidence,
        detected: true
    };
}

function unknown() {
    return {
        encoding: null,
        name: "Unknown",
        bomSize: 0,
        confidence: 0,
        detected: false
    };
}

function startsWith(data, ...bytes) {
    if (data.length < bytes.length) {
        return false;
    }

    for (let i = 0; i < bytes.length; i++) {
        if (data[i] !== bytes[i]) {
            return false;
        }
    }

    return true;
}

function classifyUtf8(data) {
    let i = 0;
    let ascii = true;

    while (i < data.length) {
        const c0 = data[i];

        if (c0 <= 0x7F) {
            i++;
            continue;
        }

        ascii = false;

        if (c0 >= 0xC2 && c0 <= 0xDF) {
            if (i + 1 >= data.length || (data[i + 1] & 0xC0) !== 0x80) {
                return null;
            }
            i += 2;
            continue;
        }

        if (c0 >= 0xE0 && c0 <= 0xEF) {
            if (i + 2 >= data.length) {
                return null;
            }

            const c1 = data[i + 1];
            const c2 = data[i + 2];

            if ((c2 & 0xC0) !== 0x80) {
                return null;
            }

            if (c0 === 0xE0) {
                if (c1 < 0xA0 || c1 > 0xBF) return null;
            } else if (c0 === 0xED) {
                if (c1 < 0x80 || c1 > 0x9F) return null;
            } else if ((c1 & 0xC0) !== 0x80) {
                return null;
            }

            i += 3;
            continue;
        }

        if (c0 >= 0xF0 && c0 <= 0xF4) {
            if (i + 3 >= data.length) {
                return null;
            }

            const c1 = data[i + 1];
            const c2 = data[i + 2];
            const c3 = data[i + 3];

            if ((c2 & 0xC0) !== 0x80 || (c3 & 0xC0) !== 0x80) {
                return null;
            }

            if (c0 === 0xF0) {
                if (c1 < 0x90 || c1 > 0xBF) return null;
            } else if (c0 === 0xF4) {
                if (c1 < 0x80 || c1 > 0x8F) return null;
            } else if ((c1 & 0xC0) !== 0x80) {
                return null;
            }

            i += 4;
            continue;
        }

        return null;
    }

    return ascii ? "ascii" : "utf8";
}

function looksLikeUtf16(data, zeroByteIndex) {
    const count = data.length;

    if (count < 4 || (count & 1) !== 0) {
        return false;
    }

    const sampleCount = Math.min(count, MAX_HEURISTIC_SAMPLE_SIZE) & ~1;
    let zeroBytes = 0;
    let pairs = 0;

    for (let i = 0; i < sampleCount; i += 2) {
        const first = data[i];
        const second = data[i + 1];
        const zeroByte = zeroByteIndex === 0 ? first : second;
        const otherByte = zeroByteIndex === 0 ? second : first;

        if (zeroByte === 0 && otherByte !== 0) {
            zeroBytes++;
        }

        pairs++;
    }

    return pairs !== 0 && Math.trunc(zeroBytes * 100 / pairs) >= 60;
}

function detectCjkLegacy(data) {
    const sampleCount = Math.min(data.length, MAX_HEURISTIC_SAMPLE_SIZE);

    const big5Confidence = probeBig5(data, sampleCount);
    const gb18030Confidence = probeGb18030(data, sampleCount);
    const shiftJisConfidence = probeShiftJis(data, sampleCount);

    const best = Math.max(big5Confidence, gb18030Confidence, shiftJisConfidence);
    const second = big5Confidence + gb18030Confidence + shiftJisConfidence - best -
        Math.min(big5Confidence, gb18030Confidence, shiftJisConfidence);

    if (best < MIN_LEGACY_CONFIDENCE || best - second < MIN_LEGACY_MARGIN) {
        return unknown();
    }

    if (best === big5Confidence) return result("big5", "Big5", 0, best);
    if (best === gb18030Confidence) return result("gb18030", "GB18030", 0, best);
    return result("shift_jis", "Shift-JIS", 0, best);
}

function probeBig5(data, count) {
    const stateMachine = new CodingStateMachine(
        BIG5_CLASS_TABLE, 5, BIG5_STATE_TABLE, BIG5_CHAR_LEN_TABLE);

    const distribution = new DistributionAnalysis(
        BIG5_FREQUENT_BITS, 5376, 0.75, getBig5Order);

    return feedProber(data, count, stateMachine, distribution) !== null
        ? distribution.getConfidence() : 0.01;
}

function probeGb18030(data, count) {
    const stateMachine = new CodingStateMachine(
        GB18030_CLASS_TABLE, 7, GB18030_STATE_TABLE, GB18030_CHAR_LEN_TABLE);

    const distribution = new DistributionAnalysis(
        GB2312_FREQUENT_BITS, 3760, 0.90, getGb2312Order);

    // A four-byte signature does not change the existing distribution score.
    return feedProber(data, count, stateMachine, distribution) !== null
        ? distribution.getConfidence() : 0.01;
}

const cp932ExtensionTrails = new Map();

function isAssignedCp932Extension(lead, trail) {
    if (trail < 0x40 || trail === 0x7F || trail > 0xFC) return false;

    let assigned = cp932ExtensionTrails.get(lead);
    if (!assigned) {
        assigned = new Uint8Array(0xFC - 0x40 + 1);
        const decoder = new TextDecoder("shift_jis", { fatal: true });
        const pair = new Uint8Array([lead, 0]);
        for (let candidate = 0x40; candidate <= 0xFC; candidate++) {
            if (candidate === 0x7F) continue;
            pair[1] = candidate;
            try {
                const decoded = decoder.decode(pair);
                assigned[candidate - 0x40] = decoded.length === 1 && decoded !== "\uFFFD";
            } catch (error) {
                if (!(error instanceof TypeError)) throw error;
            }
        }
        cp932ExtensionTrails.set(lead, assigned);
    }

    return assigned[trail - 0x40] === 1;
}

function probeShiftJis(data, count) {
    const stateMachine = new CodingStateMachine(
        SHIFT_JIS_CLASS_TABLE, 6, SHIFT_JIS_STATE_TABLE, SHIFT_JIS_CHAR_LEN_TABLE);
    const distribution = new DistributionAnalysis(
        JIS_FREQUENT_BITS, 4368, 3.0, getShiftJisOrder);
    const context = new JapaneseContextAnalysis();
    const sampleClipped = count < data.length;

    for (let i = 0; i < count; i++) {
        const value = data[i];
        if (stateMachine.currentState === STATE_START &&
            (value === 0x87 || value === 0xED || value === 0xEE ||
                (value >= 0xF0 && value <= 0xFC))) {
            if (i + 1 === count) {
                if (!sampleClipped) return 0.01;
                break;
            }
            if (!isAssignedCp932Extension(value, data[i + 1])) return 0.01;

            // Extensions are outside the JIS model and interrupt hiragana context.
            context.handleNonHiragana();
            i++;
            continue;
        }

        const state = stateMachine.nextState(value);
        if (state === STATE_ERROR) return 0.01;
        if (state === STATE_ITS_ME) break;
        if (state !== STATE_START) continue;

        const charLen = stateMachine.currentCharLen;
        const charStart = i + 1 - charLen;
        if (charLen === 2 && charStart >= 0) {
            const first = data[charStart];
            const second = data[charStart + 1];
            context.handleOneChar(first, second);
            distribution.handleOneChar(first, second);
        } else {
            context.handleNonHiragana();
        }
    }
    if (!sampleClipped && stateMachine.currentState !== STATE_START &&
        stateMachine.currentState !== STATE_ITS_ME) return 0.01;

    return Math.max(context.getConfidence(), distribution.getConfidence());
}

class JapaneseContextAnalysis {
    constructor() {
        this.relationSamples = new Uint32Array(6);
        this.totalRelations = 0;
        this.lastCharOrder = -1;
        this.done = false;
    }

    handleOneChar(first, second) {
        if (this.totalRelations > 1000) this.done = true;
        if (this.done) return;
        const order = getShiftJisHiraganaOrder(first, second);
        if (order >= 0 && this.lastCharOrder >= 0) {
            this.totalRelations++;
            this.relationSamples[JAPANESE_CONTEXT[this.lastCharOrder * 83 + order]]++;
        }
        this.lastCharOrder = order;
    }

    handleNonHiragana() {
        this.lastCharOrder = -1;
    }

    getConfidence() {
        if (this.totalRelations <= 4) return -1.0;
        return (this.totalRelations - this.relationSamples[0]) / this.totalRelations;
    }
}

function getShiftJisOrder(first, second) {
    let order;
    if (first >= 0x81 && first <= 0x9F) order = 188 * (first - 0x81);
    else if (first >= 0xE0 && first <= 0xEF) order = 188 * (first - 0xE0 + 31);
    else return -1;
    order += second - 0x40;
    if (second > 0x7F) order--;
    return order;
}

function getShiftJisHiraganaOrder(first, second) {
    return first === 0x82 && second >= 0x9F && second <= 0xF1
        ? second - 0x9F : -1;
}

function feedProber(data, count, stateMachine, distribution) {
    let fourByteSignatures = 0;
    for (let i = 0; i < count; i++) {
        const state = stateMachine.nextState(data[i]);

        if (state === STATE_ERROR) return null;

        // Only the GB18030 table reaches ITS_ME, after a four-byte sequence.
        if (state === STATE_ITS_ME) {
            const pointer = (data[i - 3] - 0x81) * 12600 +
                (data[i - 2] - 0x30) * 1260 +
                (data[i - 1] - 0x81) * 10 +
                (data[i] - 0x30);
            // The byte pattern also matches unassigned pointers.
            if (pointer > 39419 && (pointer < 189000 || pointer > 1237575)) return null;

            fourByteSignatures++;
            stateMachine.currentState = STATE_START;
            stateMachine.currentCharLen = 0;
            continue;
        }

        if (state !== STATE_START) {
            continue;
        }

        const charLen = stateMachine.currentCharLen;
        if (charLen === 2 && i > 0) {
            distribution.handleOneChar(data[i - 1], data[i]);
        }
    }
    return count < data.length || stateMachine.currentState === STATE_START
        ? fourByteSignatures : null;
}

class DistributionAnalysis {
    static MINIMUM_DATA_THRESHOLD = 4;

    constructor(frequentBits, tableSize, typicalDistributionRatio, getOrder) {
        this.frequentBits = frequentBits;
        this.tableSize = tableSize;
        this.typicalDistributionRatio = typicalDistributionRatio;
        this.getOrder = getOrder;
        this.totalChars = 0;
        this.freqChars = 0;
    }

    handleOneChar(first, second) {
        const order = this.getOrder(first, second);
        if (order < 0) {
            return;
        }

        this.totalChars++;

        if (order < this.tableSize && isFrequent(this.frequentBits, order)) {
            this.freqChars++;
        }
    }

    getConfidence() {
        if (this.totalChars <= 0 ||
            this.freqChars <= DistributionAnalysis.MINIMUM_DATA_THRESHOLD) {
            return 0.01;
        }

        if (this.totalChars === this.freqChars) {
            return 0.99;
        }

        const ratio =
            this.freqChars /
            ((this.totalChars - this.freqChars) * this.typicalDistributionRatio);

        return ratio < 0.99 ? ratio : 0.99;
    }
}

class CodingStateMachine {
    constructor(classTable, classFactor, stateTable, charLenTable) {
        this.classTable = classTable;
        this.classFactor = classFactor;
        this.stateTable = stateTable;
        this.charLenTable = charLenTable;
        this.currentState = STATE_START;
        this.currentCharLen = 0;
    }

    nextState(value) {
        const byteClass = this.classTable[value];

        if (this.currentState === STATE_START) {
            this.currentCharLen = this.charLenTable[byteClass];
        }

        this.currentState =
            this.stateTable[this.currentState * this.classFactor + byteClass];

        return this.currentState;
    }
}

function getGb2312Order(first, second) {
    if (first >= 0xB0 && second >= 0xA1) {
        return 94 * (first - 0xB0) + second - 0xA1;
    }

    return -1;
}

function getBig5Order(first, second) {
    if (first < 0xA4) {
        return -1;
    }

    if (second >= 0xA1) {
        return 157 * (first - 0xA4) + second - 0xA1 + 63;
    }

    return 157 * (first - 0xA4) + second - 0x40;
}

function isFrequent(bits, order) {
    return (bits[order >>> 5] & (1 << (order & 31))) !== 0;
}

const BIG5_CLASS_TABLE = new Uint8Array([
    1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 0, 0,
    1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 0, 1, 1, 1, 1,
    1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1,
    1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1,
    2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2,
    2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2,
    2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2,
    2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 1,
    4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4,
    4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4,
    4, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3,
    3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3,
    3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3,
    3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3,
    3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3,
    3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 0,
]);

const BIG5_STATE_TABLE = new Uint8Array([
    1, 0, 0, 3, 1, 1, 1, 1, 1, 1, 2, 2, 2, 2, 2, 1,
    1, 0, 0, 0, 0, 0, 0, 0,
]);

const BIG5_CHAR_LEN_TABLE = new Uint8Array([
    0, 1, 1, 2, 0
]);

const GB18030_CLASS_TABLE = new Uint8Array([
    1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 0, 0,
    1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 0, 1, 1, 1, 1,
    1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1,
    3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 1, 1, 1, 1, 1, 1,
    2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2,
    2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2,
    2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2,
    2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 4,
    5, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6,
    6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6,
    6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6,
    6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6,
    6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6,
    6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6,
    6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6,
    6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 0,
]);

const GB18030_STATE_TABLE = new Uint8Array([
    1, 0, 0, 0, 0, 0, 3, 1, 1, 1, 1, 1, 1, 1, 2, 2,
    2, 2, 2, 2, 2, 1, 1, 0, 4, 1, 0, 0, 1, 1, 1, 1,
    1, 1, 5, 1, 1, 1, 2, 1, 1, 1, 0, 0, 0, 0, 0, 0,
]);

const GB18030_CHAR_LEN_TABLE = new Uint8Array([
    0, 1, 1, 1, 1, 1, 2
]);

const BIG5_FREQUENT_BITS = new Uint32Array([
    0x20BA8DE9, 0x40E91D50, 0x4B4C4826, 0x3012B810, 0xA08482CD, 0x17200A22, 0x2A264062, 0x14C0A142,
    0x04891300, 0x0F2CC002, 0x198F8400, 0x03022704, 0x00070831, 0x44180E04, 0x05A00831, 0x00011142,
    0x00000001, 0x00044000, 0x00888808, 0x01C00511, 0x80000082, 0xA0A10180, 0x07201001, 0x4074002A,
    0x40005021, 0x20400008, 0x00000100, 0xA2000102, 0x00000002, 0x04308225, 0x02000000, 0x00800010,
    0x21021640, 0x22002000, 0x04488038, 0x06090000, 0x00200200, 0x00022000, 0x00000423, 0x01804024,
    0x02001000, 0x00400082, 0x00008000, 0x8004020A, 0x00000004, 0x20280008, 0x6D104000, 0x00C08000,
    0x40008000, 0x00000000, 0x01000888, 0x00000000, 0x00A20250, 0x11010040, 0x00040000, 0x00100020,
    0x00200100, 0x20000000, 0x00000020, 0x08010800, 0x21010000, 0x00008014, 0x00802A14, 0x00001010,
    0x060000C0, 0x0108050C, 0x20801000, 0x20000080, 0x00008000, 0x00400008, 0x00839000, 0x01010180,
    0x00000204, 0x00200000, 0x00018412, 0x001410D4, 0x20800003, 0x00810002, 0x40000240, 0x00000100,
    0x00020000, 0x0000A008, 0x00000000, 0x06000000, 0x10040000, 0x20010100, 0x00000010, 0x00000048,
    0x12040008, 0x08080000, 0xA1000280, 0x00008000, 0x00000010, 0x03A00000, 0x04000000, 0x00000028,
    0x01001000, 0x00040000, 0x02000000, 0x00200810, 0x08000020, 0x40A86000, 0x20401000, 0x000020B8,
    0x01040000, 0x00040000, 0x00026000, 0x00004200, 0x00000000, 0x20040000, 0x00000000, 0x04100000,
    0x00010080, 0x00002C00, 0x04404000, 0x00012000, 0x00480000, 0x00040800, 0x00008000, 0x0000D800,
    0x10000000, 0x00001042, 0x00001000, 0x00000000, 0x00000400, 0x00000000, 0x08000508, 0x00000000,
    0x00000000, 0x00000000, 0x02800200, 0x00080410, 0x00000080, 0x00000000, 0x00000000, 0x01000000,
    0x12000000, 0x00000080, 0x00000020, 0x20000000, 0x00000000, 0x50020008, 0x00000000, 0x02800200,
    0x00000020, 0x00010000, 0x00000001, 0x00008000, 0x00000000, 0x00000000, 0x00000000, 0x00000210,
    0x00000080, 0x00000000, 0x00000000, 0x00080000, 0x82800020, 0x00000000, 0x00000000, 0x000A8000,
    0x00010000, 0x00010000, 0x00000000, 0x00180000, 0x00000001, 0x40800000, 0x01000010, 0x00220000,
]);

const GB2312_FREQUENT_BITS = new Uint32Array([
    0x008A0000, 0x01010000, 0x08000800, 0x09204021, 0x00200020, 0x20002482, 0x05C00000, 0x04000213,
    0x34200010, 0x00004001, 0x00008025, 0x20008000, 0x00000804, 0x10000424, 0x04028640, 0x23A60141,
    0x1100A000, 0x48001000, 0x08008004, 0x000800C0, 0x020A0800, 0x01414020, 0x01004084, 0x20008000,
    0x810C0601, 0x40204400, 0x814A09E1, 0x00400040, 0x00098320, 0x00004580, 0x47004000, 0x40000080,
    0x038B2000, 0x00000005, 0x4C800402, 0xA0C4004C, 0x0612640A, 0x00000904, 0x00052024, 0x81120001,
    0x286010C0, 0x00415002, 0x12010004, 0x92000005, 0x00200800, 0x08005480, 0x0080A000, 0x00081000,
    0x80005000, 0x86007000, 0x14000288, 0x00083100, 0x00100200, 0x00040000, 0x00400030, 0x00000100,
    0x43103000, 0x80010001, 0x04110400, 0x40400000, 0x000A0140, 0x40000002, 0x00000008, 0x00000000,
    0x00008000, 0x00010400, 0x00802000, 0x00000848, 0x00010002, 0x04420000, 0x04910210, 0x64800640,
    0x04400010, 0x01001800, 0x12000400, 0x4C300040, 0x56121080, 0x48062F97, 0x001000C7, 0x42800101,
    0x000020A4, 0x00000004, 0x80008074, 0x80000000, 0x10081300, 0x19022000, 0x00000C40, 0x04808080,
    0x40042001, 0x00202180, 0x04140102, 0x00410008, 0x82800208, 0x18189103, 0x00001145, 0x0008B41A,
    0x40801080, 0x00080010, 0x00003010, 0x00600140, 0x01412020, 0x20259000, 0x81082013, 0x50000208,
    0x00088284, 0x00400010, 0x021A0912, 0x00030004, 0x00002288, 0x04064000, 0x08900000, 0x248D4080,
    0x2212491E, 0x0001AA0A, 0x0A440400, 0x08402002, 0x84412030, 0x00000180,
]);

const SHIFT_JIS_CLASS_TABLE = new Uint8Array([
    1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 0, 0,
    1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 0, 1, 1, 1, 1,
    1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1,
    1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1,
    2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2,
    2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2,
    2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2,
    2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 1,
    3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3,
    3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3,
    2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2,
    2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2,
    2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2,
    2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2,
    3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 4, 4, 4,
    4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 0, 0, 0,

]);

const SHIFT_JIS_STATE_TABLE = new Uint8Array([
    1, 0, 0, 3, 1, 1, 1, 1, 1, 1, 1, 1, 2, 2, 2, 2,
    2, 2, 1, 1, 0, 0, 0, 0,

]);

const SHIFT_JIS_CHAR_LEN_TABLE = new Uint8Array([
    0, 1, 1, 2, 0, 0

]);

const JIS_FREQUENT_BITS = new Uint32Array([
    0x1900037F, 0x01F86608, 0x00080000, 0x00000020, 0x00000000, 0x00000000, 0x00000000, 0x00000000,
    0xA8000000, 0xF7FFFFFA, 0xBFB6DBFF, 0xEF001B7F, 0xEDD7F5D7, 0x77FF7DD7, 0x0000045F, 0x00000000,
    0x00000000, 0x00000000, 0x00000000, 0x00000000, 0x20040000, 0x00000000, 0x00000000, 0x00000000,
    0x00000000, 0x00000000, 0x00000000, 0x00000000, 0x00000000, 0x00000000, 0x00000000, 0x00000000,
    0x00000000, 0x00000000, 0x00000000, 0x00000000, 0x00000000, 0x00000000, 0x00000000, 0x00000000,
    0x00000000, 0x00000000, 0x00000000, 0x00000000, 0x00004080, 0x30402808, 0x08002010, 0x20000020,
    0x00000000, 0x28000000, 0x1F002000, 0x40000223, 0x0001C020, 0x00000840, 0x80280A02, 0x00000008,
    0x00048000, 0x10828008, 0x0B200204, 0x01000050, 0x00000000, 0x08602040, 0x20000414, 0x00C00000,
    0x00000402, 0x00104004, 0x48000408, 0x100C0002, 0x00CA40C0, 0x20C08000, 0x0010C900, 0x10001100,
    0x00620008, 0x00012001, 0x00188000, 0x08001440, 0x68000000, 0x25098000, 0x0002880C, 0x06120722,
    0xA8000C08, 0x410B0000, 0x80020000, 0x02801010, 0x41038080, 0x00180008, 0x00202100, 0x04320402,
    0x04821400, 0x00012A0D, 0x00800100, 0x2240C420, 0x28000020, 0x80000209, 0x000C8210, 0x04020080,
    0x00400201, 0x18210C02, 0x000A2810, 0x400000BC, 0x00801400, 0x00020760, 0x40080103, 0x00842010,
    0x00000024, 0x00001008, 0x1880400A, 0x40010000, 0x00032008, 0x41210062, 0x00800004, 0x040A0100,
    0x00010004, 0x00004004, 0x00000020, 0x01000001, 0x00020080, 0x08000010, 0x02021080, 0x00040458,
    0x02810048, 0x42001060, 0x02008408, 0x00001401, 0x01000001, 0x00000080, 0x40001002, 0x00200380,
    0x40912028, 0x04100000, 0x51102020, 0xC0208000, 0x00084010, 0x00104008, 0x00000120, 0x20000020,
    0x00000048,

]);

const JAPANESE_CONTEXT = new Uint8Array([
    0, 0, 0, 2, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
    0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
    0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0,
    0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
    0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0,
    0, 0, 1, 2, 4, 0, 4, 0, 3, 0, 4, 0, 3, 4, 4, 4,
    2, 4, 3, 3, 4, 3, 2, 3, 3, 4, 2, 3, 3, 3, 2, 4,
    1, 4, 3, 3, 1, 5, 4, 3, 4, 3, 4, 3, 5, 3, 0, 3,
    5, 4, 2, 0, 3, 1, 0, 3, 3, 0, 3, 3, 0, 1, 1, 0,
    4, 3, 0, 3, 3, 0, 4, 0, 2, 0, 3, 5, 5, 5, 5, 4,
    0, 4, 1, 0, 3, 4, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0,
    0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
    0, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0,
    0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
    0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
    0, 0, 0, 0, 0, 0, 0, 0, 2, 0, 4, 0, 5, 0, 5, 0,
    4, 0, 4, 5, 4, 4, 3, 5, 3, 5, 1, 5, 3, 4, 3, 4,
    4, 3, 4, 3, 3, 4, 3, 5, 4, 4, 3, 5, 5, 3, 5, 5,
    5, 3, 5, 5, 3, 4, 5, 5, 3, 1, 3, 2, 0, 3, 4, 0,
    4, 2, 0, 4, 2, 1, 5, 3, 2, 3, 5, 0, 4, 0, 2, 0,
    5, 4, 4, 5, 4, 5, 0, 4, 0, 0, 4, 4, 0, 0, 0, 0,
    0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
    0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
    0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
    0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
    0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
    3, 0, 4, 0, 3, 0, 3, 0, 4, 5, 4, 3, 3, 3, 3, 4,
    3, 5, 4, 4, 3, 5, 4, 4, 3, 4, 3, 4, 4, 4, 4, 5,
    3, 4, 4, 3, 4, 5, 5, 4, 5, 5, 1, 4, 5, 4, 3, 0,
    3, 3, 1, 3, 3, 0, 4, 4, 0, 3, 3, 1, 5, 3, 3, 3,
    5, 0, 4, 0, 3, 0, 4, 4, 3, 4, 3, 3, 0, 4, 1, 1,
    3, 4, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
    0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
    0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
    0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
    0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
    0, 0, 0, 0, 0, 0, 4, 0, 3, 0, 3, 0, 4, 0, 3, 4,
    4, 3, 2, 2, 1, 2, 1, 3, 1, 3, 3, 3, 3, 3, 4, 3,
    1, 3, 3, 5, 3, 3, 0, 4, 3, 0, 5, 4, 3, 3, 5, 4,
    4, 3, 4, 4, 5, 0, 1, 2, 0, 1, 2, 0, 2, 2, 0, 1,
    0, 0, 5, 2, 2, 1, 4, 0, 3, 0, 1, 0, 4, 4, 3, 5,
    4, 3, 0, 2, 1, 0, 4, 3, 0, 0, 0, 0, 0, 0, 0, 0,
    0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
    0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1,
    0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
    0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
    0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 3, 0, 5, 0,
    4, 0, 2, 1, 4, 4, 2, 4, 1, 4, 2, 4, 2, 4, 3, 3,
    3, 4, 3, 3, 3, 3, 1, 4, 2, 3, 3, 3, 1, 4, 4, 1,
    1, 1, 4, 3, 3, 2, 0, 2, 4, 3, 2, 0, 3, 3, 0, 3,
    1, 1, 0, 0, 0, 3, 3, 0, 4, 2, 2, 3, 4, 0, 4, 0,
    3, 0, 4, 4, 5, 3, 4, 4, 0, 3, 0, 0, 1, 4, 1, 4,
    0, 4, 0, 4, 0, 4, 0, 3, 5, 4, 4, 3, 4, 3, 5, 4,
    3, 3, 4, 3, 5, 4, 4, 4, 4, 3, 4, 2, 4, 3, 3, 1,
    5, 4, 3, 2, 4, 5, 4, 5, 5, 4, 4, 5, 4, 4, 0, 3,
    2, 2, 3, 3, 0, 4, 3, 1, 3, 2, 1, 4, 3, 3, 4, 5,
    0, 3, 0, 2, 0, 4, 5, 5, 4, 5, 4, 0, 4, 0, 0, 5,
    4, 0, 5, 0, 5, 0, 4, 0, 3, 0, 4, 4, 3, 4, 3, 3,
    3, 4, 0, 4, 4, 4, 3, 4, 3, 4, 3, 3, 1, 4, 2, 4,
    3, 4, 0, 5, 4, 1, 4, 5, 4, 4, 5, 3, 2, 4, 3, 4,
    3, 2, 4, 1, 3, 3, 3, 2, 3, 2, 0, 4, 3, 3, 4, 3,
    3, 3, 4, 0, 4, 0, 3, 0, 4, 5, 4, 4, 4, 3, 0, 4,
    1, 0, 1, 3, 0, 3, 1, 4, 0, 3, 0, 2, 0, 3, 4, 4,
    3, 1, 4, 2, 3, 3, 4, 3, 4, 3, 4, 3, 4, 4, 3, 2,
    3, 1, 5, 4, 4, 1, 4, 4, 3, 5, 4, 4, 3, 5, 5, 4,
    3, 4, 4, 3, 1, 2, 3, 1, 2, 2, 0, 3, 2, 0, 3, 1,
    0, 5, 3, 3, 3, 4, 3, 3, 3, 3, 4, 4, 4, 4, 5, 4,
    2, 0, 3, 3, 2, 4, 3, 0, 2, 0, 3, 0, 1, 0, 1, 0,
    0, 3, 2, 0, 0, 2, 0, 1, 0, 2, 1, 3, 3, 3, 1, 2,
    3, 1, 0, 1, 0, 4, 2, 1, 1, 3, 3, 0, 4, 3, 3, 1,
    4, 3, 3, 0, 3, 3, 2, 0, 0, 0, 0, 1, 0, 0, 2, 0,
    0, 0, 0, 0, 4, 1, 0, 2, 3, 2, 2, 2, 1, 3, 3, 3,
    4, 4, 3, 2, 0, 3, 1, 0, 3, 3, 0, 4, 0, 4, 0, 3,
    0, 3, 0, 4, 4, 4, 3, 3, 3, 3, 3, 3, 4, 3, 4, 2,
    4, 3, 4, 3, 3, 2, 4, 3, 4, 5, 4, 1, 4, 5, 3, 5,
    4, 5, 3, 5, 4, 0, 3, 5, 5, 3, 1, 3, 3, 2, 2, 3,
    0, 3, 4, 1, 3, 3, 2, 4, 3, 3, 3, 4, 0, 4, 0, 3,
    0, 4, 5, 4, 4, 5, 3, 0, 4, 1, 0, 3, 4, 0, 2, 0,
    3, 0, 3, 0, 0, 0, 2, 2, 2, 1, 0, 1, 0, 0, 0, 3,
    0, 3, 0, 3, 0, 1, 3, 1, 0, 3, 1, 3, 3, 3, 1, 3,
    3, 3, 0, 1, 3, 1, 3, 4, 0, 0, 3, 1, 1, 0, 3, 2,
    0, 0, 0, 0, 1, 3, 0, 1, 0, 0, 3, 3, 2, 0, 3, 0,
    0, 0, 0, 0, 3, 4, 3, 4, 3, 3, 0, 3, 0, 0, 2, 3,
    2, 3, 0, 3, 0, 2, 0, 1, 0, 3, 3, 4, 3, 1, 3, 1,
    1, 1, 3, 1, 4, 3, 4, 3, 3, 3, 0, 0, 3, 1, 5, 4,
    3, 1, 4, 3, 2, 5, 5, 4, 4, 4, 4, 3, 3, 4, 4, 4,
    0, 2, 1, 1, 3, 2, 0, 1, 2, 0, 0, 1, 0, 4, 1, 3,
    3, 3, 0, 3, 0, 1, 0, 4, 4, 4, 5, 5, 3, 0, 2, 0,
    0, 4, 4, 0, 2, 0, 1, 0, 3, 1, 3, 0, 2, 3, 3, 3,
    0, 3, 1, 0, 0, 3, 0, 3, 2, 3, 1, 3, 2, 1, 1, 0,
    0, 4, 2, 1, 0, 2, 3, 1, 4, 3, 2, 0, 4, 4, 3, 1,
    3, 1, 3, 0, 1, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 0,
    4, 1, 1, 1, 2, 0, 3, 0, 0, 0, 3, 4, 2, 4, 3, 2,
    0, 1, 0, 0, 3, 3, 0, 1, 0, 4, 0, 5, 0, 4, 0, 2,
    4, 4, 2, 3, 3, 2, 3, 3, 5, 3, 3, 3, 4, 3, 4, 2,
    3, 0, 4, 3, 3, 3, 4, 1, 4, 3, 2, 1, 5, 5, 3, 4,
    5, 1, 3, 5, 4, 2, 0, 3, 3, 0, 1, 3, 0, 4, 2, 0,
    1, 3, 1, 4, 3, 3, 3, 3, 0, 3, 0, 1, 0, 3, 4, 4,
    4, 5, 5, 0, 3, 0, 1, 4, 5, 0, 2, 0, 3, 0, 3, 0,
    0, 0, 2, 3, 1, 3, 0, 4, 0, 1, 1, 3, 0, 3, 4, 3,
    2, 3, 1, 0, 3, 3, 2, 3, 1, 3, 0, 2, 3, 0, 2, 1,
    4, 1, 2, 2, 0, 0, 3, 3, 0, 0, 2, 0, 0, 0, 1, 0,
    0, 0, 0, 2, 2, 0, 3, 2, 1, 3, 3, 0, 2, 0, 2, 0,
    0, 3, 3, 1, 2, 4, 0, 3, 0, 2, 2, 3, 2, 4, 0, 5,
    0, 4, 0, 4, 0, 2, 4, 4, 4, 3, 4, 3, 3, 3, 1, 2,
    4, 3, 4, 3, 4, 4, 5, 0, 3, 3, 3, 3, 2, 0, 4, 3,
    1, 4, 3, 4, 1, 4, 4, 3, 3, 4, 4, 3, 1, 2, 3, 0,
    4, 2, 0, 4, 1, 0, 3, 3, 0, 4, 3, 3, 3, 4, 0, 4,
    0, 2, 0, 3, 5, 3, 4, 5, 2, 0, 3, 0, 0, 4, 5, 0,
    3, 0, 4, 0, 1, 0, 1, 0, 1, 3, 2, 2, 1, 3, 0, 3,
    0, 2, 0, 2, 0, 3, 0, 2, 0, 0, 0, 1, 0, 1, 1, 0,
    0, 3, 1, 0, 0, 0, 4, 0, 3, 1, 0, 2, 1, 3, 0, 0,
    0, 0, 0, 0, 3, 0, 0, 0, 0, 0, 0, 0, 4, 2, 2, 3,
    1, 0, 3, 0, 0, 0, 1, 4, 4, 4, 3, 0, 0, 4, 0, 0,
    1, 4, 1, 4, 1, 5, 0, 3, 0, 3, 0, 4, 5, 4, 4, 3,
    5, 3, 3, 4, 4, 3, 4, 1, 3, 3, 3, 3, 2, 1, 4, 1,
    5, 4, 3, 1, 4, 4, 3, 5, 4, 4, 3, 5, 4, 3, 3, 4,
    4, 4, 0, 3, 3, 1, 2, 3, 0, 3, 1, 0, 3, 3, 0, 5,
    4, 4, 4, 4, 4, 4, 3, 3, 5, 4, 4, 3, 3, 5, 4, 0,
    3, 2, 0, 4, 4, 0, 2, 0, 3, 0, 1, 0, 0, 0, 1, 3,
    3, 3, 2, 4, 1, 3, 0, 3, 1, 3, 0, 2, 2, 1, 1, 0,
    0, 2, 0, 4, 3, 1, 0, 4, 3, 0, 4, 4, 4, 1, 4, 3,
    1, 1, 3, 3, 1, 0, 2, 0, 0, 1, 3, 0, 0, 0, 0, 2,
    0, 0, 4, 3, 2, 4, 3, 5, 4, 3, 3, 3, 4, 3, 3, 4,
    3, 3, 0, 2, 1, 0, 3, 3, 0, 2, 0, 4, 0, 3, 0, 2,
    0, 2, 5, 5, 3, 4, 4, 4, 4, 1, 4, 3, 3, 0, 4, 3,
    4, 3, 1, 3, 3, 2, 4, 3, 0, 3, 4, 3, 0, 3, 4, 4,
    2, 4, 4, 0, 4, 5, 3, 3, 2, 2, 1, 1, 1, 2, 0, 1,
    5, 0, 3, 3, 2, 4, 3, 3, 3, 4, 0, 3, 0, 2, 0, 4,
    4, 3, 5, 5, 0, 0, 3, 0, 2, 3, 3, 0, 3, 0, 4, 0,
    3, 0, 1, 0, 3, 4, 3, 3, 1, 3, 3, 3, 0, 3, 1, 3,
    0, 4, 3, 3, 1, 1, 0, 3, 0, 3, 3, 0, 0, 4, 4, 0,
    1, 5, 4, 3, 3, 5, 0, 3, 3, 4, 3, 0, 2, 0, 1, 1,
    1, 0, 1, 3, 0, 1, 2, 1, 3, 3, 2, 3, 3, 0, 3, 0,
    1, 0, 1, 3, 3, 4, 4, 1, 0, 1, 2, 2, 1, 3, 0, 1,
    0, 4, 0, 4, 0, 3, 0, 1, 3, 3, 3, 2, 3, 1, 1, 0,
    3, 0, 3, 3, 4, 3, 2, 4, 2, 0, 1, 0, 4, 3, 2, 0,
    4, 3, 0, 5, 3, 3, 2, 4, 4, 4, 3, 3, 3, 4, 0, 1,
    3, 0, 0, 1, 0, 0, 1, 0, 0, 0, 0, 4, 2, 3, 3, 3,
    0, 3, 0, 0, 0, 4, 4, 4, 5, 3, 2, 0, 3, 3, 0, 3,
    5, 0, 2, 0, 3, 0, 0, 0, 3, 0, 1, 3, 0, 2, 0, 0,
    0, 1, 0, 3, 1, 1, 3, 3, 0, 0, 3, 0, 0, 3, 0, 2,
    3, 1, 0, 3, 1, 0, 3, 3, 2, 0, 4, 2, 2, 0, 2, 0,
    0, 0, 4, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 2, 1,
    2, 0, 1, 0, 1, 0, 0, 0, 1, 3, 1, 2, 0, 0, 0, 1,
    0, 0, 1, 4, 0, 3, 0, 3, 0, 5, 0, 1, 0, 2, 4, 3,
    1, 3, 3, 2, 1, 1, 5, 2, 1, 0, 5, 1, 2, 0, 0, 0,
    3, 3, 2, 2, 3, 2, 4, 3, 0, 0, 3, 3, 1, 3, 3, 0,
    2, 5, 3, 4, 0, 3, 3, 0, 1, 2, 0, 2, 2, 0, 3, 2,
    0, 2, 2, 3, 3, 3, 0, 2, 0, 1, 0, 3, 4, 4, 2, 5,
    4, 0, 3, 0, 0, 3, 5, 0, 3, 0, 3, 0, 3, 0, 1, 0,
    3, 3, 3, 3, 0, 3, 0, 2, 0, 2, 1, 1, 0, 2, 0, 1,
    0, 0, 0, 2, 1, 0, 0, 1, 0, 3, 2, 0, 0, 3, 3, 1,
    2, 3, 1, 0, 3, 3, 0, 0, 1, 0, 0, 0, 0, 0, 2, 0,
    0, 0, 0, 0, 2, 3, 1, 2, 3, 0, 3, 0, 1, 0, 3, 2,
    1, 0, 4, 3, 0, 1, 1, 0, 3, 3, 0, 4, 0, 5, 0, 3,
    0, 3, 0, 4, 5, 5, 4, 3, 5, 3, 4, 3, 5, 3, 3, 2,
    5, 3, 4, 4, 4, 3, 4, 3, 4, 5, 5, 3, 4, 4, 3, 4,
    4, 5, 4, 4, 4, 3, 4, 5, 5, 4, 2, 3, 4, 2, 3, 4,
    0, 3, 3, 1, 4, 3, 2, 4, 3, 3, 5, 5, 0, 3, 0, 3,
    0, 5, 5, 5, 5, 4, 4, 0, 4, 0, 1, 4, 4, 0, 4, 0,
    4, 0, 3, 0, 3, 0, 3, 5, 4, 4, 2, 3, 2, 5, 1, 3,
    2, 5, 1, 4, 2, 3, 2, 3, 3, 4, 3, 3, 3, 3, 2, 5,
    4, 1, 3, 3, 5, 3, 4, 4, 0, 4, 4, 3, 1, 1, 3, 1,
    0, 2, 3, 0, 2, 3, 0, 3, 0, 0, 4, 3, 1, 3, 4, 0,
    3, 0, 2, 0, 4, 4, 4, 3, 4, 5, 0, 4, 0, 0, 3, 4,
    0, 3, 0, 3, 0, 3, 1, 2, 0, 3, 4, 4, 3, 3, 3, 0,
    2, 2, 4, 3, 3, 1, 3, 3, 3, 1, 1, 0, 3, 1, 4, 3,
    2, 3, 4, 4, 2, 4, 4, 4, 3, 4, 4, 3, 2, 4, 4, 3,
    1, 3, 3, 1, 3, 3, 0, 4, 1, 0, 2, 2, 1, 4, 3, 2,
    3, 3, 5, 4, 3, 3, 5, 4, 4, 3, 3, 0, 4, 0, 3, 2,
    2, 4, 4, 0, 2, 0, 1, 0, 0, 0, 0, 0, 1, 2, 1, 3,
    0, 0, 0, 0, 0, 2, 0, 1, 2, 1, 0, 0, 1, 0, 0, 0,
    0, 3, 0, 0, 1, 0, 1, 1, 3, 1, 0, 0, 0, 1, 1, 0,
    1, 1, 0, 0, 0, 0, 0, 2, 0, 0, 0, 0, 0, 0, 0, 0,
    1, 1, 2, 2, 0, 3, 4, 0, 0, 0, 1, 1, 0, 0, 1, 0,
    0, 0, 0, 0, 1, 1, 0, 1, 0, 0, 0, 1, 0, 0, 0, 0,
    4, 0, 4, 1, 4, 0, 3, 0, 4, 0, 3, 0, 4, 0, 3, 0,
    3, 0, 4, 1, 5, 1, 4, 0, 0, 3, 0, 5, 0, 5, 2, 0,
    1, 0, 0, 0, 2, 1, 4, 0, 1, 3, 0, 0, 3, 0, 0, 3,
    1, 1, 4, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
    1, 0, 0, 0, 0, 0, 0, 0, 0, 1, 4, 0, 5, 0, 3, 0,
    2, 0, 3, 5, 4, 4, 3, 4, 3, 5, 3, 4, 3, 3, 0, 4,
    3, 3, 3, 3, 3, 3, 2, 4, 4, 3, 1, 3, 4, 4, 5, 4,
    4, 3, 4, 4, 1, 3, 5, 4, 3, 3, 3, 1, 2, 2, 3, 3,
    1, 3, 1, 3, 3, 3, 5, 3, 3, 4, 5, 0, 3, 0, 3, 0,
    3, 4, 3, 4, 4, 3, 0, 3, 0, 2, 4, 3, 0, 1, 0, 4,
    0, 0, 0, 0, 0, 1, 4, 0, 4, 1, 4, 2, 4, 0, 3, 0,
    1, 0, 1, 0, 0, 0, 0, 0, 2, 0, 3, 1, 1, 1, 0, 3,
    0, 0, 0, 1, 2, 1, 0, 0, 1, 1, 1, 1, 0, 1, 0, 0,
    0, 1, 0, 0, 3, 0, 0, 0, 0, 3, 2, 0, 2, 2, 0, 1,
    0, 0, 0, 2, 3, 2, 3, 3, 0, 0, 0, 0, 2, 1, 0, 0,
    5, 1, 5, 0, 3, 0, 3, 0, 5, 4, 4, 5, 1, 5, 3, 3,
    0, 4, 3, 4, 3, 5, 3, 4, 3, 3, 2, 4, 3, 4, 3, 3,
    0, 3, 3, 1, 4, 4, 3, 4, 4, 4, 3, 4, 5, 5, 3, 2,
    3, 1, 1, 3, 3, 1, 3, 1, 1, 3, 3, 2, 4, 5, 3, 3,
    5, 0, 4, 0, 3, 0, 4, 4, 3, 5, 3, 3, 0, 3, 4, 0,
    4, 3, 0, 5, 0, 5, 0, 3, 0, 2, 0, 4, 4, 3, 5, 2,
    4, 3, 3, 3, 4, 4, 4, 3, 5, 3, 5, 3, 3, 1, 4, 0,
    4, 3, 3, 0, 3, 3, 0, 4, 4, 4, 4, 5, 4, 3, 3, 5,
    5, 3, 2, 3, 1, 2, 3, 2, 0, 1, 0, 0, 3, 2, 2, 4,
    4, 3, 1, 5, 0, 4, 0, 3, 0, 4, 3, 1, 3, 2, 1, 0,
    3, 3, 0, 3, 3, 0, 4, 0, 5, 0, 5, 0, 4, 0, 4, 5,
    5, 5, 3, 4, 3, 3, 2, 5, 4, 4, 3, 5, 3, 5, 3, 4,
    0, 4, 3, 4, 4, 3, 2, 4, 4, 3, 4, 5, 4, 4, 5, 5,
    0, 3, 5, 5, 4, 1, 3, 3, 2, 3, 3, 1, 3, 1, 0, 4,
    3, 1, 4, 4, 3, 4, 5, 0, 4, 0, 2, 0, 4, 3, 4, 4,
    3, 3, 0, 4, 0, 0, 5, 5, 0, 4, 0, 4, 0, 5, 0, 1,
    1, 3, 3, 4, 4, 3, 4, 1, 3, 0, 5, 1, 3, 0, 3, 1,
    3, 1, 1, 0, 3, 0, 3, 3, 4, 0, 4, 3, 0, 4, 4, 4,
    3, 4, 4, 0, 3, 5, 4, 1, 0, 3, 0, 0, 2, 3, 0, 3,
    1, 0, 3, 1, 0, 3, 2, 1, 3, 5, 0, 3, 0, 1, 0, 3,
    2, 3, 3, 4, 4, 0, 2, 2, 0, 4, 4, 2, 4, 0, 5, 0,
    4, 0, 3, 0, 4, 5, 5, 4, 3, 5, 3, 5, 3, 5, 3, 5,
    2, 5, 3, 4, 3, 3, 4, 3, 4, 5, 3, 2, 1, 5, 4, 3,
    2, 3, 4, 5, 3, 4, 1, 2, 5, 4, 3, 0, 3, 3, 0, 3,
    2, 0, 2, 3, 0, 4, 1, 0, 3, 4, 3, 3, 5, 0, 3, 0,
    1, 0, 4, 5, 5, 5, 4, 3, 0, 4, 2, 0, 3, 5, 0, 5,
    0, 4, 0, 4, 0, 2, 0, 5, 4, 3, 4, 3, 4, 3, 3, 3,
    4, 3, 4, 2, 5, 3, 5, 3, 4, 1, 4, 3, 4, 4, 4, 0,
    3, 5, 0, 4, 4, 4, 4, 5, 3, 1, 3, 4, 5, 3, 3, 3,
    3, 3, 3, 3, 0, 2, 2, 0, 3, 3, 2, 4, 3, 3, 3, 5,
    3, 4, 1, 3, 3, 5, 3, 2, 0, 0, 0, 0, 4, 3, 1, 3,
    3, 0, 1, 0, 3, 0, 3, 0, 1, 0, 1, 3, 3, 3, 2, 3,
    3, 3, 0, 3, 0, 0, 0, 3, 1, 3, 0, 0, 0, 2, 2, 2,
    3, 0, 0, 3, 2, 0, 1, 2, 4, 1, 3, 3, 0, 0, 3, 3,
    3, 0, 1, 0, 0, 2, 1, 0, 0, 3, 0, 3, 1, 0, 3, 0,
    0, 1, 3, 0, 2, 0, 1, 0, 3, 3, 1, 3, 3, 0, 0, 1,
    1, 0, 3, 3, 0, 2, 0, 3, 0, 2, 1, 4, 0, 2, 2, 3,
    1, 1, 3, 1, 1, 0, 2, 0, 3, 1, 2, 3, 1, 3, 0, 0,
    1, 0, 4, 3, 2, 3, 3, 3, 1, 4, 2, 3, 3, 3, 3, 1,
    0, 3, 1, 4, 0, 1, 1, 0, 1, 2, 0, 1, 1, 0, 1, 1,
    0, 3, 1, 3, 2, 2, 0, 1, 0, 0, 0, 2, 3, 3, 3, 1,
    0, 0, 0, 0, 0, 2, 3, 0, 5, 0, 4, 0, 5, 0, 2, 0,
    4, 5, 5, 3, 3, 4, 3, 3, 1, 5, 4, 4, 2, 4, 4, 4,
    3, 4, 2, 4, 3, 5, 5, 4, 3, 3, 4, 3, 3, 5, 5, 4,
    5, 5, 1, 3, 4, 5, 3, 1, 4, 3, 1, 3, 3, 0, 3, 3,
    1, 4, 3, 1, 4, 5, 3, 3, 5, 0, 4, 0, 3, 0, 5, 3,
    3, 1, 4, 3, 0, 4, 0, 1, 5, 3, 0, 5, 0, 5, 0, 4,
    0, 2, 0, 4, 4, 3, 4, 3, 3, 3, 3, 3, 5, 4, 4, 4,
    4, 4, 4, 5, 3, 3, 5, 2, 4, 4, 4, 3, 4, 4, 3, 3,
    4, 4, 5, 5, 3, 3, 4, 3, 4, 3, 3, 4, 3, 3, 3, 3,
    1, 2, 2, 1, 4, 3, 3, 5, 4, 4, 3, 4, 0, 4, 0, 3,
    0, 4, 4, 4, 4, 4, 1, 0, 4, 2, 0, 2, 4, 0, 4, 0,
    4, 0, 3, 0, 1, 0, 3, 5, 2, 3, 0, 3, 0, 2, 1, 4,
    2, 3, 3, 4, 1, 4, 3, 3, 2, 4, 1, 3, 3, 3, 0, 3,
    3, 0, 0, 3, 3, 3, 5, 3, 3, 3, 3, 3, 2, 0, 2, 0,
    0, 2, 0, 0, 2, 0, 0, 1, 0, 0, 3, 1, 2, 2, 3, 0,
    3, 0, 2, 0, 4, 4, 3, 3, 4, 1, 0, 3, 0, 0, 2, 4,
    0, 0, 0, 4, 0, 0, 0, 0, 0, 0, 1, 0, 1, 0, 2, 0,
    0, 0, 0, 0, 1, 0, 2, 0, 1, 0, 0, 0, 0, 0, 3, 1,
    3, 0, 3, 2, 0, 0, 0, 1, 0, 3, 2, 0, 0, 2, 0, 0,
    0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
    0, 0, 0, 0, 0, 0, 0, 0, 3, 4, 0, 2, 0, 0, 0, 0,
    0, 0, 2, 0, 2, 1, 3, 0, 2, 0, 2, 0, 3, 3, 3, 3,
    1, 3, 1, 3, 3, 3, 3, 3, 3, 4, 2, 2, 1, 2, 1, 4,
    0, 4, 3, 1, 3, 3, 3, 2, 4, 3, 5, 4, 3, 3, 3, 3,
    3, 3, 3, 0, 1, 3, 0, 2, 0, 0, 1, 0, 0, 1, 0, 0,
    4, 2, 0, 2, 3, 0, 3, 3, 0, 3, 3, 4, 2, 3, 1, 4,
    0, 1, 2, 0, 2, 3, 0, 3, 0, 3, 0, 1, 0, 3, 0, 2,
    3, 3, 3, 0, 3, 1, 2, 0, 3, 3, 2, 3, 3, 2, 3, 2,
    3, 1, 3, 0, 4, 3, 2, 0, 3, 3, 1, 4, 3, 3, 2, 3,
    4, 3, 1, 3, 3, 1, 1, 0, 1, 1, 0, 1, 0, 1, 0, 1,
    0, 0, 0, 4, 1, 1, 0, 3, 0, 3, 1, 0, 2, 3, 3, 3,
    3, 3, 1, 0, 0, 2, 0, 3, 3, 0, 0, 0, 0, 0, 0, 0,
    0, 0, 0, 3, 0, 2, 0, 3, 0, 0, 0, 0, 0, 0, 0, 3,
    0, 0, 0, 0, 0, 0, 0, 3, 0, 3, 0, 3, 1, 0, 1, 0,
    1, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
    0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 3, 0, 2,
    0, 2, 3, 0, 0, 0, 0, 0, 0, 0, 0, 3, 0, 2, 0, 3,
    1, 3, 0, 3, 0, 2, 3, 3, 3, 1, 3, 1, 3, 1, 3, 1,
    3, 3, 3, 1, 3, 0, 2, 3, 1, 1, 4, 3, 3, 2, 3, 3,
    1, 2, 2, 4, 1, 3, 3, 0, 1, 4, 2, 3, 0, 1, 3, 0,
    3, 0, 0, 1, 3, 0, 2, 0, 0, 3, 3, 2, 1, 3, 0, 3,
    0, 2, 0, 3, 4, 4, 4, 3, 1, 0, 3, 0, 0, 3, 3, 0,
    2, 0, 1, 0, 2, 0, 0, 0, 1, 3, 2, 2, 1, 3, 0, 1,
    1, 3, 0, 3, 2, 3, 1, 2, 0, 2, 0, 1, 1, 3, 3, 3,
    0, 3, 3, 1, 1, 2, 3, 2, 3, 3, 1, 2, 3, 2, 0, 0,
    1, 0, 0, 0, 0, 0, 0, 3, 0, 1, 0, 0, 2, 1, 2, 1,
    3, 0, 3, 0, 0, 0, 3, 4, 4, 4, 3, 2, 0, 2, 0, 0,
    2, 4, 0, 0, 0, 1, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0,
    1, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 0, 0, 0, 0, 0,
    0, 0, 0, 0, 2, 2, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0,
    0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
    0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 3, 1, 0, 0, 0,
    0, 0, 0, 0, 3, 0, 3, 0, 3, 0, 2, 0, 3, 0, 3, 3,
    3, 2, 3, 2, 2, 2, 0, 3, 1, 3, 3, 3, 2, 3, 3, 0,
    0, 3, 0, 3, 2, 2, 0, 2, 3, 1, 4, 3, 4, 3, 3, 2,
    3, 1, 5, 4, 4, 0, 3, 1, 2, 1, 3, 0, 3, 1, 1, 2,
    0, 2, 3, 1, 3, 1, 3, 0, 3, 0, 1, 0, 3, 3, 4, 4,
    2, 1, 0, 2, 1, 0, 2, 4, 0, 1, 0, 3, 0, 1, 0, 2,
    0, 1, 4, 2, 5, 1, 4, 0, 2, 0, 2, 1, 3, 1, 4, 0,
    2, 1, 0, 0, 2, 1, 4, 1, 1, 0, 3, 3, 0, 5, 1, 3,
    2, 3, 3, 1, 0, 3, 2, 3, 0, 1, 0, 0, 0, 0, 0, 0,
    1, 0, 0, 0, 0, 4, 0, 1, 0, 3, 0, 2, 0, 1, 0, 3,
    3, 3, 4, 3, 3, 0, 0, 0, 0, 2, 3, 0, 0, 0, 1, 0,
    0, 0, 0, 0, 0, 2, 0, 1, 0, 0, 0, 0, 0, 1, 0, 0,
    0, 0, 0, 0, 0, 0, 0, 0, 0, 3, 0, 0, 0, 0, 0, 0,
    1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
    0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
    0, 0, 0, 2, 1, 0, 0, 1, 0, 0, 0, 0, 0, 3, 0, 1,
    0, 3, 0, 4, 0, 3, 0, 2, 4, 3, 1, 0, 3, 2, 2, 1,
    3, 1, 2, 2, 3, 1, 1, 1, 2, 1, 3, 0, 1, 2, 0, 1,
    3, 2, 1, 3, 0, 5, 5, 1, 0, 0, 1, 3, 2, 1, 0, 3,
    0, 0, 1, 0, 0, 0, 0, 0, 3, 4, 0, 1, 1, 1, 3, 2,
    0, 2, 0, 1, 0, 2, 3, 3, 1, 2, 3, 0, 1, 0, 1, 0,
    4, 0, 0, 0, 1, 0, 3, 0, 3, 0, 2, 2, 1, 0, 0, 4,
    0, 3, 0, 3, 1, 3, 0, 3, 0, 3, 0, 1, 0, 3, 0, 3,
    1, 3, 0, 3, 3, 0, 0, 1, 2, 1, 1, 1, 0, 1, 2, 0,
    0, 0, 1, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0, 2, 2,
    1, 2, 0, 0, 2, 0, 0, 0, 0, 2, 3, 3, 3, 3, 0, 0,
    0, 0, 1, 4, 0, 0, 0, 3, 0, 3, 0, 0, 0, 0, 3, 1,
    1, 0, 3, 0, 1, 0, 2, 0, 1, 0, 0, 0, 0, 0, 0, 0,
    1, 0, 3, 0, 2, 0, 2, 3, 0, 0, 2, 2, 3, 1, 2, 0,
    0, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0,
    0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 3, 0, 0,
    2, 0, 0, 0, 0, 2, 3, 2, 4, 0, 5, 0, 5, 0, 4, 0,
    3, 4, 3, 3, 3, 4, 3, 3, 3, 4, 3, 4, 4, 5, 4, 5,
    5, 5, 2, 3, 0, 5, 5, 4, 1, 5, 4, 3, 1, 5, 4, 3,
    4, 4, 3, 3, 4, 3, 3, 0, 3, 2, 0, 2, 3, 0, 3, 0,
    0, 3, 3, 0, 5, 3, 2, 3, 3, 0, 3, 0, 3, 0, 3, 4,
    5, 4, 5, 3, 0, 4, 3, 0, 3, 4, 0, 3, 0, 3, 0, 3,
    0, 3, 0, 3, 3, 4, 3, 2, 3, 2, 3, 0, 4, 3, 3, 3,
    3, 3, 3, 3, 3, 0, 3, 2, 4, 3, 3, 1, 3, 4, 3, 4,
    4, 4, 3, 4, 4, 3, 2, 4, 4, 1, 0, 2, 0, 0, 1, 1,
    0, 2, 0, 0, 3, 1, 0, 5, 3, 2, 1, 3, 0, 3, 0, 1,
    2, 4, 3, 2, 4, 3, 3, 0, 3, 2, 0, 4, 4, 0, 3, 0,
    3, 0, 1, 0, 0, 0, 1, 4, 3, 3, 2, 3, 1, 3, 1, 4,
    2, 3, 2, 4, 2, 3, 4, 3, 0, 2, 2, 3, 3, 3, 0, 3,
    3, 3, 0, 3, 4, 1, 3, 3, 0, 3, 4, 3, 3, 0, 1, 1,
    0, 1, 0, 0, 0, 4, 0, 3, 0, 0, 3, 1, 2, 1, 3, 0,
    4, 0, 1, 0, 4, 3, 3, 4, 3, 3, 0, 2, 0, 0, 3, 3,
    0, 3, 0, 4, 0, 1, 0, 3, 0, 3, 4, 3, 3, 0, 3, 3,
    3, 1, 3, 1, 3, 3, 4, 3, 3, 3, 0, 0, 3, 1, 5, 3,
    3, 1, 3, 3, 2, 5, 4, 3, 3, 4, 5, 3, 2, 5, 3, 4,
    0, 1, 0, 0, 0, 0, 0, 2, 0, 0, 1, 1, 0, 4, 2, 2,
    1, 3, 0, 3, 0, 2, 0, 4, 4, 3, 5, 3, 2, 0, 1, 1,
    0, 3, 4, 0, 5, 0, 4, 0, 5, 0, 2, 0, 4, 4, 3, 3,
    2, 3, 3, 3, 1, 4, 3, 4, 1, 5, 3, 4, 3, 4, 0, 4,
    2, 4, 3, 4, 1, 5, 4, 0, 4, 4, 4, 4, 5, 4, 1, 3,
    5, 4, 2, 1, 4, 1, 1, 3, 2, 0, 3, 1, 0, 3, 2, 1,
    4, 3, 3, 3, 4, 0, 4, 0, 3, 0, 4, 4, 4, 3, 3, 3,
    0, 4, 2, 0, 3, 4, 1, 4, 0, 4, 0, 3, 0, 1, 0, 3,
    3, 3, 1, 1, 3, 3, 2, 2, 3, 3, 1, 0, 3, 2, 2, 1,
    2, 0, 3, 1, 2, 1, 2, 0, 3, 2, 0, 2, 2, 3, 3, 4,
    3, 0, 3, 3, 1, 2, 0, 1, 1, 3, 1, 2, 0, 0, 3, 0,
    1, 1, 0, 3, 2, 2, 3, 3, 0, 3, 0, 0, 0, 2, 3, 3,
    4, 3, 3, 0, 1, 0, 0, 1, 4, 0, 4, 0, 4, 0, 4, 0,
    0, 0, 3, 4, 4, 3, 1, 4, 2, 3, 2, 3, 3, 3, 1, 4,
    3, 4, 0, 3, 0, 4, 2, 3, 3, 2, 2, 5, 4, 2, 1, 3,
    4, 3, 4, 3, 1, 3, 3, 4, 2, 0, 2, 1, 0, 3, 3, 0,
    0, 2, 0, 3, 1, 0, 4, 4, 3, 4, 3, 0, 4, 0, 1, 0,
    2, 4, 4, 4, 4, 4, 0, 3, 2, 0, 3, 3, 0, 0, 0, 1,
    0, 4, 0, 0, 0, 0, 0, 0, 1, 1, 1, 0, 0, 0, 0, 0,
    0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 1, 0, 3, 2,
    0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 1, 0, 0,
    0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
    0, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 2, 0,
    2, 0, 3, 0, 4, 0, 4, 0, 1, 3, 3, 3, 0, 4, 0, 2,
    1, 2, 1, 1, 1, 2, 0, 3, 1, 1, 0, 1, 0, 3, 1, 0,
    0, 3, 3, 2, 0, 1, 1, 0, 0, 0, 0, 0, 1, 0, 2, 0,
    2, 2, 0, 3, 1, 0, 0, 1, 0, 1, 1, 0, 1, 2, 0, 3,
    0, 0, 0, 0, 1, 0, 0, 3, 3, 4, 3, 1, 0, 1, 0, 3,
    0, 2, 0, 0, 0, 3, 0, 5, 0, 0, 0, 0, 1, 0, 2, 0,
    3, 1, 0, 1, 3, 0, 0, 0, 2, 0, 0, 0, 1, 0, 0, 0,
    1, 1, 0, 0, 4, 0, 0, 0, 2, 3, 0, 1, 4, 1, 0, 2,
    0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 3, 0, 0,
    0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 2, 0, 0, 3, 0,
    0, 0, 0, 0, 3, 0, 2, 0, 5, 0, 5, 0, 1, 0, 2, 4,
    3, 3, 2, 5, 1, 3, 2, 3, 3, 3, 0, 4, 1, 2, 0, 3,
    0, 4, 0, 2, 2, 1, 1, 5, 3, 0, 0, 1, 4, 2, 3, 2,
    0, 3, 3, 3, 2, 0, 2, 4, 1, 1, 2, 0, 1, 1, 0, 3,
    1, 0, 1, 3, 1, 2, 3, 0, 2, 0, 0, 0, 1, 3, 5, 4,
    4, 4, 0, 3, 0, 0, 1, 3, 0, 4, 0, 5, 0, 4, 0, 4,
    0, 4, 5, 4, 3, 3, 4, 3, 3, 3, 4, 3, 4, 4, 5, 3,
    4, 5, 4, 2, 4, 2, 3, 4, 3, 1, 4, 4, 1, 3, 5, 4,
    4, 5, 5, 4, 4, 5, 5, 5, 2, 3, 3, 1, 4, 3, 1, 3,
    3, 0, 3, 3, 1, 4, 3, 4, 4, 4, 0, 3, 0, 4, 0, 3,
    3, 4, 4, 5, 0, 0, 4, 3, 0, 4, 5, 0, 4, 0, 4, 0,
    3, 0, 3, 0, 3, 4, 4, 4, 3, 3, 2, 4, 3, 4, 3, 4,
    3, 5, 3, 4, 3, 2, 1, 4, 2, 4, 4, 3, 1, 3, 4, 2,
    4, 5, 5, 3, 4, 5, 4, 1, 5, 4, 3, 0, 3, 2, 2, 3,
    2, 1, 3, 1, 0, 3, 3, 3, 5, 3, 3, 3, 5, 4, 4, 2,
    3, 3, 4, 3, 3, 3, 2, 1, 0, 3, 2, 1, 4, 3, 0, 4,
    0, 5, 0, 4, 0, 3, 0, 3, 5, 5, 3, 2, 4, 3, 4, 0,
    5, 4, 4, 1, 4, 4, 4, 3, 3, 3, 4, 3, 5, 5, 2, 3,
    3, 4, 1, 2, 5, 5, 3, 5, 5, 2, 3, 5, 5, 4, 0, 3,
    2, 0, 3, 3, 1, 1, 5, 1, 4, 1, 0, 4, 3, 2, 3, 5,
    0, 4, 0, 3, 0, 5, 4, 3, 4, 3, 0, 0, 4, 1, 0, 4,
    4, 1, 3, 0, 4, 0, 2, 0, 2, 0, 2, 5, 5, 3, 3, 3,
    3, 3, 0, 4, 2, 3, 4, 4, 4, 3, 4, 0, 0, 3, 4, 5,
    4, 3, 3, 3, 3, 2, 5, 5, 4, 5, 5, 5, 4, 3, 5, 5,
    5, 1, 3, 1, 0, 1, 0, 0, 3, 2, 0, 4, 2, 0, 5, 2,
    3, 2, 4, 1, 3, 0, 3, 0, 4, 5, 4, 5, 4, 3, 0, 4,
    2, 0, 5, 4, 0, 3, 0, 4, 0, 5, 0, 3, 0, 3, 4, 4,
    3, 2, 3, 2, 3, 3, 3, 3, 3, 2, 4, 3, 3, 2, 2, 0,
    3, 3, 3, 3, 3, 1, 3, 3, 3, 0, 4, 4, 3, 4, 4, 1,
    1, 4, 4, 2, 0, 3, 1, 0, 1, 1, 0, 4, 1, 0, 2, 3,
    1, 3, 3, 1, 3, 4, 0, 3, 0, 1, 0, 3, 1, 3, 0, 0,
    1, 0, 2, 0, 0, 4, 4, 0, 0, 0, 0, 0, 0, 0, 0, 0,
    0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
    0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
    0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
    0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
    0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 3, 0, 3, 0, 2,
    0, 3, 0, 1, 5, 4, 3, 3, 3, 1, 4, 2, 1, 2, 3, 4,
    4, 2, 4, 4, 5, 0, 3, 1, 4, 3, 4, 0, 4, 3, 3, 3,
    2, 3, 2, 5, 3, 4, 3, 2, 2, 3, 0, 0, 3, 0, 2, 1,
    0, 1, 2, 0, 0, 0, 0, 2, 1, 1, 3, 1, 0, 2, 0, 4,
    0, 3, 4, 4, 4, 5, 2, 0, 2, 0, 0, 1, 3, 0, 0, 0,
    0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0,
    0, 1, 1, 1, 0, 0, 1, 1, 0, 0, 0, 4, 2, 1, 1, 0,
    1, 0, 3, 2, 0, 0, 3, 1, 1, 1, 2, 2, 0, 0, 0, 0,
    0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 3, 0, 1, 0, 0, 0,
    2, 0, 0, 0, 1, 4, 0, 4, 2, 1, 0, 0, 0, 0, 0, 1,
    0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 0, 1, 0, 0, 0, 0,
    1, 0, 0, 0, 0, 0, 0, 1, 0, 1, 0, 0, 0, 0, 3, 1,
    0, 0, 0, 2, 0, 2, 1, 0, 0, 1, 2, 1, 0, 1, 1, 0,
    0, 3, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 3, 1,
    0, 0, 0, 0, 0, 1, 0, 0, 2, 1, 0, 0, 0, 0, 0, 0,
    0, 0, 2, 0, 4, 0, 4, 0, 4, 0, 3, 0, 4, 4, 3, 4,
    2, 4, 3, 2, 0, 4, 4, 4, 3, 5, 3, 5, 3, 3, 2, 4,
    2, 4, 3, 4, 3, 1, 4, 0, 2, 3, 4, 4, 4, 3, 3, 3,
    4, 4, 4, 3, 4, 1, 3, 4, 3, 2, 1, 2, 1, 3, 3, 3,
    4, 4, 3, 3, 5, 0, 4, 0, 3, 0, 4, 3, 3, 3, 2, 1,
    0, 3, 0, 0, 3, 3, 0, 4, 0, 3, 0, 3, 0, 3, 0, 3,
    5, 5, 3, 3, 3, 3, 4, 3, 4, 3, 3, 3, 4, 4, 4, 3,
    3, 3, 3, 4, 3, 5, 3, 3, 1, 3, 2, 4, 5, 5, 5, 5,
    4, 3, 4, 5, 5, 3, 2, 2, 3, 3, 3, 3, 2, 3, 3, 1,
    2, 3, 2, 4, 3, 3, 3, 4, 0, 4, 0, 2, 0, 4, 3, 2,
    2, 1, 2, 0, 3, 0, 0, 4, 1,

]);
