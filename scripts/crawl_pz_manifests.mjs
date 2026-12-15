import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";

const APP_ID = 108600;
const BUCKET_COUNT = 256n;
const HOURS_72_SECONDS = 72 * 3600;

export function computeBucketKey(workshopId) {
    const raw = String(workshopId ?? "").trim();
    if (!/^\d+$/.test(raw)) {
        return null;
    }
    const id = BigInt(raw);
    if (id <= 0n) {
        return null;
    }
    return (id % BUCKET_COUNT).toString(16).padStart(2, "0");
}

export function normalizeBuildTags(rawTags) {
    if (!Array.isArray(rawTags)) {
        return [];
    }
    const result = new Set();
    for (const item of rawTags) {
        const tagText = typeof item === "string" ? item.trim() : String(item?.tag ?? "").trim();
        if (!tagText) {
            continue;
        }
        const lower = tagText.toLowerCase();
        if (lower === "b40" || lower === "build 40" || lower === "build40" || lower.startsWith("build 40.")) {
            result.add("B40");
            continue;
        }
        if (lower === "b41" || lower === "build 41" || lower === "build41" || lower.startsWith("build 41.")) {
            result.add("B41");
            continue;
        }
        if (lower === "b42" || lower === "build 42" || lower === "build42") {
            result.add("42");
            continue;
        }
        const subMatch = /^(?:build\s*|b)?(42\.\d{1,3})(?:\.\d{1,3})?$/i.exec(tagText);
        if (subMatch) {
            result.add(subMatch[1]);
        }
    }
    return Array.from(result).sort((a, b) => a.localeCompare(b, "en"));
}

export function mergeManifestEntry(existingList, incomingEntry) {
    const list = Array.isArray(existingList) ? existingList.map((e) => ({
        id: String(e.id ?? "").trim(),
        t: Number.isFinite(Number(e.t)) ? Math.max(0, Math.trunc(Number(e.t))) : 0,
        s: Number.isFinite(Number(e.s)) ? Math.max(0, Math.trunc(Number(e.s))) : 0,
        b: Array.isArray(e.b) ? Array.from(new Set(e.b.map((x) => String(x).trim()).filter(Boolean))).sort((a, b) => a.localeCompare(b, "en")) : []
    })).filter((e) => /^\d+$/.test(e.id) && e.id !== "0") : [];

    const incId = String(incomingEntry?.id ?? "").trim();
    if (!/^\d+$/.test(incId) || BigInt(incId) <= 0n) {
        return list;
    }

    const incT = Number.isFinite(Number(incomingEntry?.t)) ? Math.max(0, Math.trunc(Number(incomingEntry.t))) : 0;
    const incS = Number.isFinite(Number(incomingEntry?.s)) ? Math.max(0, Math.trunc(Number(incomingEntry.s))) : 0;
    const incB = Array.isArray(incomingEntry?.b)
        ? Array.from(new Set(incomingEntry.b.map((x) => String(x).trim()).filter(Boolean))).sort((a, b) => a.localeCompare(b, "en"))
        : [];

    const existing = list.find((e) => e.id === incId);
    if (existing) {
        if (incT > 0 && (existing.t <= 0 || incT < existing.t)) {
            existing.t = existing.t <= 0 ? incT : existing.t;
        }
        if (existing.s <= 0 && incS > 0) {
            existing.s = incS;
        }
        const mergedTags = new Set(existing.b);
        for (const tag of incB) {
            mergedTags.add(tag);
        }
        existing.b = Array.from(mergedTags).sort((a, b) => a.localeCompare(b, "en"));
    } else {
        list.push({
            id: incId,
            t: incT,
            s: incS,
            b: incB
        });
    }

    list.sort((a, b) => {
        if (b.t !== a.t) {
            return b.t - a.t;
        }
        const bigA = BigInt(a.id);
        const bigB = BigInt(b.id);
        return bigB > bigA ? 1 : (bigB < bigA ? -1 : 0);
    });
    return list;
}

function readJsonSafe(filePath, fallback) {
    try {
        if (fs.existsSync(filePath)) {
            return JSON.parse(fs.readFileSync(filePath, "utf8"));
        }
    } catch {
    }
    return fallback;
}

function writeJsonNoBom(filePath, obj) {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    const tmpPath = `${filePath}.tmp`;
    fs.writeFileSync(tmpPath, `${JSON.stringify(obj, null, 2)}\n`, { encoding: "utf8" });
    fs.renameSync(tmpPath, filePath);
}

export function applyObservedRecordsToBuckets(repoRoot, records, nowUnix = Math.floor(Date.now() / 1000)) {
    const bucketsDir = path.join(repoRoot, "buckets");
    fs.mkdirSync(bucketsDir, { recursive: true });

    const byBucket = new Map();
    for (const rec of records) {
        const wsId = String(rec.workshopId ?? "").trim();
        const manifestId = String(rec.manifestId ?? "").trim();
        const key = computeBucketKey(wsId);
        if (!key || !/^\d+$/.test(manifestId) || BigInt(manifestId) <= 0n) {
            continue;
        }
        if (!byBucket.has(key)) {
            byBucket.set(key, []);
        }
        byBucket.get(key).push({
            wsId,
            entry: {
                id: manifestId,
                t: Number.isFinite(Number(rec.timeUpdated)) ? Math.max(0, Math.trunc(Number(rec.timeUpdated))) : 0,
                s: Number.isFinite(Number(rec.fileSize)) ? Math.max(0, Math.trunc(Number(rec.fileSize))) : 0,
                b: Array.isArray(rec.buildTags) ? rec.buildTags : []
            }
        });
    }

    let updatedBuckets = 0;
    for (const [key, items] of byBucket.entries()) {
        const bucketPath = path.join(bucketsDir, `${key}.json`);
        const existing = readJsonSafe(bucketPath, null);
        const doc = existing && existing.v === 1 && existing.m && typeof existing.m === "object"
            ? { v: 1, b: key, u: Number(existing.u ?? 0), m: { ...existing.m } }
            : { v: 1, b: key, u: 0, m: {} };

        const beforeSerialized = JSON.stringify(doc.m);
        for (const item of items) {
            doc.m[item.wsId] = mergeManifestEntry(doc.m[item.wsId], item.entry);
        }

        const sortedMap = {};
        for (const k of Object.keys(doc.m).sort((a, b) => (BigInt(a) > BigInt(b) ? 1 : -1))) {
            sortedMap[k] = doc.m[k];
        }
        doc.m = sortedMap;
        const afterSerialized = JSON.stringify(doc.m);
        if (beforeSerialized !== afterSerialized || !existing) {
            doc.u = nowUnix;
            writeJsonNoBom(bucketPath, doc);
            updatedBuckets++;
        }
    }

    let totalMods = 0;
    let totalManifests = 0;
    if (fs.existsSync(bucketsDir)) {
        for (const name of fs.readdirSync(bucketsDir)) {
            if (!/^[0-9a-f]{2}\.json$/i.test(name)) {
                continue;
            }
            const bucket = readJsonSafe(path.join(bucketsDir, name), null);
            if (!bucket || typeof bucket.m !== "object" || !bucket.m) {
                continue;
            }
            const keys = Object.keys(bucket.m);
            totalMods += keys.length;
            for (const wsId of keys) {
                if (Array.isArray(bucket.m[wsId])) {
                    totalManifests += bucket.m[wsId].length;
                }
            }
        }
    }

    return { updatedBuckets, totalMods, totalManifests };
}

async function fetchJsonWithRetry(url, init = undefined, retries = 3) {
    let lastError;
    for (let attempt = 0; attempt < retries; attempt++) {
        try {
            const resp = await fetch(url, {
                ...init,
                signal: AbortSignal.timeout(20000),
                headers: {
                    "User-Agent": "SpiffoLab-ModIndexCrawler/1.0",
                    ...(init?.headers ?? {})
                }
            });
            if (!resp.ok) {
                throw new Error(`HTTP ${resp.status} ${resp.statusText}`);
            }
            return await resp.json();
        } catch (err) {
            lastError = err;
            await new Promise((r) => setTimeout(r, 1000 * (attempt + 1)));
        }
    }
    throw lastError;
}

async function fetchTextWithRetry(url, retries = 3) {
    let lastError;
    for (let attempt = 0; attempt < retries; attempt++) {
        try {
            const resp = await fetch(url, {
                signal: AbortSignal.timeout(20000),
                headers: {
                    "User-Agent": "Mozilla/5.0 (compatible; SpiffoLab-ModIndexCrawler/1.0)"
                }
            });
            if (!resp.ok) {
                throw new Error(`HTTP ${resp.status} ${resp.statusText}`);
            }
            return await resp.text();
        } catch (err) {
            lastError = err;
            await new Promise((r) => setTimeout(r, 1000 * (attempt + 1)));
        }
    }
    throw lastError;
}

async function crawlWithSteamApiKey(apiKey, mode, maxPages, cutoffUnix) {
    const records = [];
    let cursor = "*";
    const queryType = mode === "bootstrap" ? 9 : 21;

    for (let page = 0; page < maxPages; page++) {
        const params = new URLSearchParams({
            key: apiKey,
            appid: String(APP_ID),
            query_type: String(queryType),
            numperpage: "100",
            return_tags: "true",
            return_metadata: "true",
            cursor
        });
        const url = `https://api.steampowered.com/IPublishedFileService/QueryFiles/v1/?${params.toString()}`;
        const data = await fetchJsonWithRetry(url);
        const resp = data?.response;
        const details = Array.isArray(resp?.publishedfiledetails) ? resp.publishedfiledetails : [];
        if (details.length === 0) {
            break;
        }

        let oldestUpdatedOnPage = Number.MAX_SAFE_INTEGER;
        for (const item of details) {
            const wsId = String(item.publishedfileid ?? "").trim();
            const manifestId = String(item.hcontent_file ?? "").trim();
            const timeUpdated = Number(item.time_updated ?? 0);
            const fileSize = Number(item.file_size ?? 0);
            if (timeUpdated > 0 && timeUpdated < oldestUpdatedOnPage) {
                oldestUpdatedOnPage = timeUpdated;
            }
            if (!wsId || !manifestId || manifestId === "0") {
                continue;
            }
            records.push({
                workshopId: wsId,
                manifestId,
                timeUpdated,
                fileSize,
                buildTags: normalizeBuildTags(item.tags)
            });
        }

        if (mode === "incremental" && oldestUpdatedOnPage < cutoffUnix) {
            break;
        }
        const nextCursor = String(resp?.next_cursor ?? "").trim();
        if (!nextCursor || nextCursor === cursor) {
            break;
        }
        cursor = nextCursor;
    }

    return records;
}

async function fetchPublishedFileDetailsBatch(workshopIds) {
    const body = new URLSearchParams();
    body.set("itemcount", String(workshopIds.length));
    workshopIds.forEach((id, idx) => body.set(`publishedfileids[${idx}]`, id));

    const data = await fetchJsonWithRetry(
        "https://api.steampowered.com/ISteamRemoteStorage/GetPublishedFileDetails/v1/",
        {
            method: "POST",
            headers: { "Content-Type": "application/x-www-form-urlencoded" },
            body: body.toString()
        }
    );
    return Array.isArray(data?.response?.publishedfiledetails) ? data.response.publishedfiledetails : [];
}

async function crawlWithoutApiKey(mode, maxPages, cutoffUnix) {
    const sortMode = mode === "bootstrap" ? "totaluniquesubscribers" : "lastupdated";
    const collectedIds = [];
    const seenIds = new Set();

    const browsePages = Math.min(maxPages, 60);
    for (let page = 1; page <= browsePages; page++) {
        const url = `https://steamcommunity.com/workshop/browse/?appid=${APP_ID}&browsesort=${sortMode}&section=readytouseitems&actualsort=${sortMode}&p=${page}&numperpage=30`;
        const html = await fetchTextWithRetry(url);
        const matches = html.matchAll(/filedetails\/\?id=(\d+)/g);
        let foundOnPage = 0;
        for (const m of matches) {
            const id = m[1];
            if (id && !seenIds.has(id)) {
                seenIds.add(id);
                collectedIds.push(id);
                foundOnPage++;
            }
        }
        if (foundOnPage === 0) {
            break;
        }
    }

    const records = [];
    for (let i = 0; i < collectedIds.length; i += 100) {
        const batch = collectedIds.slice(i, i + 100);
        const details = await fetchPublishedFileDetailsBatch(batch);
        let oldestUpdatedInBatch = Number.MAX_SAFE_INTEGER;
        for (const item of details) {
            const wsId = String(item.publishedfileid ?? "").trim();
            const manifestId = String(item.hcontent_file ?? "").trim();
            const timeUpdated = Number(item.time_updated ?? 0);
            const fileSize = Number(item.file_size ?? 0);
            if (timeUpdated > 0 && timeUpdated < oldestUpdatedInBatch) {
                oldestUpdatedInBatch = timeUpdated;
            }
            if (!wsId || !manifestId || manifestId === "0") {
                continue;
            }
            records.push({
                workshopId: wsId,
                manifestId,
                timeUpdated,
                fileSize,
                buildTags: normalizeBuildTags(item.tags)
            });
        }
        if (mode === "incremental" && oldestUpdatedInBatch < cutoffUnix) {
            break;
        }
    }
    return records;
}

function runSelfTest() {
    assert.equal(computeBucketKey("2392709985"), (2392709985n % 256n).toString(16).padStart(2, "0"));
    assert.equal(computeBucketKey("0"), null);
    assert.equal(computeBucketKey("abc"), null);
    assert.equal(computeBucketKey("3856297291"), (3856297291n % 256n).toString(16).padStart(2, "0"));

    const tags = normalizeBuildTags([
        { tag: "Build 41" },
        { tag: "Build 42" },
        { tag: "Build 42.23" },
        { tag: "B41" },
        { tag: "Items" }
    ]);
    assert.deepEqual(tags, ["42", "42.23", "B41"]);

    let hist = mergeManifestEntry([], { id: "100", t: 1000, s: 512, b: ["B41"] });
    hist = mergeManifestEntry(hist, { id: "200", t: 2000, s: 1024, b: ["42", "42.23"] });
    hist = mergeManifestEntry(hist, { id: "100", t: 1000, s: 0, b: ["42"] });
    assert.equal(hist.length, 2);
    assert.equal(hist[0].id, "200");
    assert.equal(hist[1].id, "100");
    assert.deepEqual(hist[1].b, ["42", "B41"]);

    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "spiffolab_modindex_test_"));
    try {
        const res1 = applyObservedRecordsToBuckets(tmpRoot, [
            { workshopId: "3856297291", manifestId: "5000000000000000001", timeUpdated: 1790000000, fileSize: 2048, buildTags: ["B41"] },
            { workshopId: "3856297291", manifestId: "5000000000000000002", timeUpdated: 1796000000, fileSize: 4096, buildTags: ["42", "42.23"] }
        ], 1797000000);
        assert.equal(res1.updatedBuckets, 1);
        assert.equal(res1.totalMods, 1);
        assert.equal(res1.totalManifests, 2);

        const key = computeBucketKey("3856297291");
        const bucketDoc = JSON.parse(fs.readFileSync(path.join(tmpRoot, "buckets", `${key}.json`), "utf8"));
        assert.equal(bucketDoc.v, 1);
        assert.equal(bucketDoc.b, key);
        assert.equal(bucketDoc.m["3856297291"].length, 2);
        assert.equal(bucketDoc.m["3856297291"][0].id, "5000000000000000002");

        const res2 = applyObservedRecordsToBuckets(tmpRoot, [
            { workshopId: "3856297291", manifestId: "5000000000000000002", timeUpdated: 1796000000, fileSize: 4096, buildTags: ["42", "42.23"] }
        ], 1797000100);
        assert.equal(res2.updatedBuckets, 0);
    } finally {
        fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
    console.log("SELFTEST PASSED");
}

function parseCliArgs(argv) {
    const opts = {
        selfTest: false,
        mode: "incremental",
        maxPages: 40
    };
    for (const arg of argv) {
        if (arg === "--self-test") {
            opts.selfTest = true;
        } else if (arg.startsWith("--mode=")) {
            const val = arg.slice("--mode=".length).trim().toLowerCase();
            if (val === "bootstrap" || val === "incremental") {
                opts.mode = val;
            }
        } else if (arg.startsWith("--max-pages=")) {
            const parsed = Number.parseInt(arg.slice("--max-pages=".length), 10);
            if (Number.isFinite(parsed) && parsed > 0) {
                opts.maxPages = parsed;
            }
        }
    }
    return opts;
}

async function main() {
    const opts = parseCliArgs(process.argv.slice(2));
    if (opts.selfTest) {
        runSelfTest();
        return;
    }

    const scriptDir = path.dirname(fileURLToPath(import.meta.url));
    const repoRoot = path.resolve(scriptDir, "..");
    const nowUnix = Math.floor(Date.now() / 1000);
    const cutoffUnix = nowUnix - HOURS_72_SECONDS;
    const apiKey = String(process.env.STEAM_API_KEY ?? "").trim();

    const records = apiKey
        ? await crawlWithSteamApiKey(apiKey, opts.mode, opts.maxPages, cutoffUnix)
        : await crawlWithoutApiKey(opts.mode, opts.maxPages, cutoffUnix);

    const summary = applyObservedRecordsToBuckets(repoRoot, records, nowUnix);
    const meta = {
        schemaVersion: 1,
        appId: APP_ID,
        bucketCount: Number(BUCKET_COUNT),
        lastRunUtc: new Date(nowUnix * 1000).toISOString(),
        lastMode: opts.mode,
        usedApiKey: Boolean(apiKey),
        lastFetchedRecords: records.length,
        updatedBuckets: summary.updatedBuckets,
        totalMods: summary.totalMods,
        totalManifests: summary.totalManifests
    };
    writeJsonNoBom(path.join(repoRoot, "index_meta.json"), meta);
    console.log(JSON.stringify(meta));
}

const isEntrypoint = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isEntrypoint) {
    main().catch((err) => {
        console.error(err);
        process.exit(1);
    });
}
