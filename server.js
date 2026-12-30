// Anti-429 helper with exponential backoff + jitter
async function fetchWithRetry429(url, options = {}, maxRetries = 3, baseDelayMs = 450) {
  let lastRes = null;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    const res = await fetch(url, options);
    lastRes = res;
    if (res.status !== 429) return res;
    const retryAfter = Number(res.headers.get("retry-after") || 0);
    const delay = retryAfter > 0
      ? Math.min(5000, retryAfter * 1000)
      : Math.min(4000, baseDelayMs * Math.pow(2, attempt)) + Math.floor(Math.random() * 180);
    await new Promise(r => setTimeout(r, delay));
  }
  return lastRes;
}

const rolimonsCache = { expiresAt: 0, items: new Map() };
const ROLIMONS_TTL_MS = 30 * 60 * 1000;

async function getRolimonsItemsMap() {
  const now = Date.now();
  if (rolimonsCache.expiresAt > now && rolimonsCache.items.size > 0) {
    return rolimonsCache.items;
  }
  try {
    const ctrl = new AbortController();
    const tm = setTimeout(() => ctrl.abort(), 5000);
    const res = await fetch("[https://api.rolimons.com/items/v1/itemdetails](https://api.rolimons.com/items/v1/itemdetails)", {
      signal: ctrl.signal,
      headers: { "User-Agent": "Mozilla/5.0", Accept: "application/json" },
    });
    clearTimeout(tm);
    if (!res.ok) return rolimonsCache.items;
    const json = await res.json();
    const rawItems = json?.items && typeof json.items === "object" ? json.items : {};
    const map = new Map();
    for (const [assetId, info] of Object.entries(rawItems)) {
      if (!Array.isArray(info)) continue;
      const name = String(info[0] || "").trim();
      const rap = Math.max(0, Number(info[2] ?? 0) || 0);
      const value = Math.max(0, Number(info[3] ?? rap) || 0);
      map.set(String(assetId), { name, rap, value });
    }
    rolimonsCache.items = map;
    rolimonsCache.expiresAt = now + ROLIMONS_TTL_MS;
    return map;
  } catch {
    return rolimonsCache.items;
  }
}

async function buildWearingRolimonsFallback(wearingWithThumb = []) {
  const list = Array.isArray(wearingWithThumb) ? wearingWithThumb : [];
  if (!list.length) return [];
  const map = await getRolimonsItemsMap();
  if (!map || !map.size) return [];

  const seen = new Set();
  const out = [];
  for (const w of list) {
    const aid = String(w?.assetId ?? w?.id ?? "").replace(/\D+/g, "");
    if (!aid || seen.has(aid)) continue;
    const meta = map.get(aid);
    if (!meta) continue;
    seen.add(aid);

    const rap = Math.max(0, Number(meta.rap || 0) || 0);
    const thumb =
      w?.thumbnail ||
      w?.imageUrl ||
      `[https://thumbnails.roblox.com/v1/assets?assetIds=$](https://thumbnails.roblox.com/v1/assets?assetIds=$){encodeURIComponent(aid)}&returnPolicy=PlaceHolder&size=150x150&format=Png&isCircular=false`;

    out.push({
      assetId: aid,
      name: meta.name || w?.name || `Limited #${aid}`,
      rap,
      robuxPrice: rap,
      value: Number(meta.value ?? rap) || rap,
      serialNumber: null,
      thumbnail: thumb,
      imageUrl: thumb,
      source: "wearing-rolimons-fallback",
    });
  }
  return out;
}

const assetDetailCache = new Map();
const ASSET_DETAIL_TTL_MS = 30 * 60 * 1000;

async function fetchAssetEconomyDetail(assetId) {
  const aid = String(assetId || "").replace(/\D+/g, "");
  if (!aid) return null;
  const now = Date.now();
  const cached = assetDetailCache.get(aid);
  if (cached && cached.expiresAt > now) return cached.data;

  try {
    const ctrl = new AbortController();
    const tm = setTimeout(() => ctrl.abort(), 3500);
    const res = await fetch(`[https://economy.roblox.com/v2/assets/$](https://economy.roblox.com/v2/assets/$){aid}/details`, {
      signal: ctrl.signal,
      headers: { "User-Agent": "Mozilla/5.0", Accept: "application/json" },
    });
    clearTimeout(tm);
    if (!res.ok) {
      assetDetailCache.set(aid, { data: null, expiresAt: now + 5 * 60 * 1000 });
      return null;
    }
    const json = await res.json();
    const data = {
      name: json?.Name || "",
      isLimited: Boolean(json?.IsLimited),
      isLimitedUnique: Boolean(json?.IsLimitedUnique),
      priceInRobux: Math.max(0, Number(json?.PriceInRobux || 0) || 0),
    };
    assetDetailCache.set(aid, { data, expiresAt: now + ASSET_DETAIL_TTL_MS });
    return data;
  } catch {
    return null;
  }
}

async function detectUgcLimitedsFromWearing(wearingWithThumb = [], currentLimiteds = []) {
  const list = Array.isArray(wearingWithThumb) ? wearingWithThumb : [];
  if (!list.length) return currentLimiteds;

  const seen = new Set(
    (currentLimiteds || []).map((x) => String(x?.assetId ?? x?.id ?? "").replace(/\D+/g, "")).filter(Boolean)
  );
  const out = [...(currentLimiteds || [])];
  let checked = 0;
  const MAX_CHECK = 8;

  for (const w of list) {
    if (checked >= MAX_CHECK) break;
    const aid = String(w?.assetId ?? w?.id ?? "").replace(/\D+/g, "");
    if (!aid || seen.has(aid)) continue;

    const assetType = String(w?.assetType || "").toLowerCase();
    const looksLikeHatOrAccessory =
      assetType.includes("hat") ||
      assetType.includes("hair") ||
      assetType.includes("accessory") ||
      assetType.includes("face") ||
      assetType.includes("gear") ||
      assetType.includes("limited") ||
      assetType.includes("collectible");

    if (!looksLikeHatOrAccessory) continue;

    checked += 1;
    const detail = await fetchAssetEconomyDetail(aid);
    if (!detail || (!detail.isLimited && !detail.isLimitedUnique)) continue;

    seen.add(aid);
    const thumb =
      w?.thumbnail ||
      w?.imageUrl ||
      `[https://thumbnails.roblox.com/v1/assets?assetIds=$](https://thumbnails.roblox.com/v1/assets?assetIds=$){encodeURIComponent(aid)}&returnPolicy=PlaceHolder&size=150x150&format=Png&isCircular=false`;

    out.push({
      assetId: aid,
      name: detail.name || w?.name || `UGC Limited #${aid}`,
      rap: detail.priceInRobux,
      robuxPrice: detail.priceInRobux,
      serialNumber: null,
      thumbnail: thumb,
      imageUrl: thumb,
      isUgcLimited: true,
      source: "wearing-ugc-limited",
    });
  }

  return out;
}

async function applyRolimonsFallback(limiteds = []) {
  const list = Array.isArray(limiteds) ? limiteds : [];
  if (!list.length) return [];
  const map = await getRolimonsItemsMap();
  return list.map((l) => {
    if (!l || typeof l !== "object") return l;
    const aid = String(l.assetId ?? l.id ?? "").replace(/\D+/g, "");
    const meta = aid ? map.get(aid) : null;
    const currentRap = Math.max(0, Number(l.rap ?? l.recentAveragePrice ?? l.robuxPrice ?? 0) || 0);
    const rap = currentRap > 0 ? currentRap : (meta?.rap || 0);
    const name = (l.name && !/^Limited #\d+$/i.test(String(l.name)))
      ? l.name
      : (meta?.name || l.name || (aid ? `Limited #${aid}` : "Limited"));
    const thumb = l.imageUrl || l.thumbnail || (aid
      ? `[https://thumbnails.roblox.com/v1/assets?assetIds=$](https://thumbnails.roblox.com/v1/assets?assetIds=$){encodeURIComponent(aid)}&returnPolicy=PlaceHolder&size=150x150&format=Png&isCircular=false`
      : "");
    return {
      ...l,
      assetId: aid,
      name,
      rap,
      robuxPrice: rap,
      value: meta?.value ?? rap,
      imageUrl: thumb,
      thumbnail: thumb,
    };
  });
}

function enrichAccountThumbnailsAndRap(acc) {
  const wearing = Array.isArray(acc.wearing) ? acc.wearing.map(w => {
    const assetId = String(w?.assetId || w?.id || "").replace(/\D+/g, "");
    const thumbnail = w?.thumbnail || w?.imageUrl || (assetId ? `[https://thumbnails.roblox.com/v1/assets?assetIds=$](https://thumbnails.roblox.com/v1/assets?assetIds=$){encodeURIComponent(assetId)}&returnPolicy=PlaceHolder&size=150x150&format=Png&isCircular=false` : "");
    return { ...w, assetId, thumbnail, imageUrl: thumbnail };
  }) : [];

  const rawLim = Array.isArray(acc.limiteds) ? acc.limiteds : (Array.isArray(acc.limitedItems) ? acc.limitedItems : []);
  let limRapSum = 0;
  const limiteds = rawLim.map(l => {
    if (!l || typeof l !== "object") return { assetId: "", name: "Limited", rap: 0, robuxPrice: 0, imageUrl: "", thumbnail: "" };
    const assetId = String(l?.assetId || l?.id || "").replace(/\D+/g, "");
    const rap = Math.max(0, Number(l?.rap ?? l?.recentAveragePrice ?? l?.robuxPrice ?? 0) || 0);
    limRapSum += rap;
    const imageUrl = l?.imageUrl || l?.thumbnail || (assetId ? `[https://thumbnails.roblox.com/v1/assets?assetIds=$](https://thumbnails.roblox.com/v1/assets?assetIds=$){encodeURIComponent(assetId)}&returnPolicy=PlaceHolder&size=150x150&format=Png&isCircular=false` : "");
    return { ...l, assetId, rap, robuxPrice: rap, imageUrl, thumbnail: imageUrl };
  });

  const baseRap = Math.max(0, Number(acc.rap || 0) || 0);
  const rap = Math.max(baseRap, limRapSum);
  return { ...acc, wearing, limiteds, limitedItems: limiteds, rap };
}

const express = require("express");
const cors = require("cors");

const app = express();
const PORT = process.env.PORT || 3000;

app.use(cors());
app.use(express.json({ limit: "2mb" }));

const CONFIG = {
  verifiedHatAssetId: 102611803, // Verified, Bonafide, Plaidafied
  specialBundles: {
    korblox: 192,
    headless: 201,
    malvino: 334, // Malivinius
  },
  fischCatches: {
    1000: 2121501969748139,
    5000: 2440764735271938,
    10000: 1009279661183813,
  },
  mm2Levels: {
    10: 196198137,
    20: 196198654,
    30: 196198776,
    40: 196199518,
    50: 196200089,
    60: 196200207,
    70: 196200425,
    80: 196200625,
    90: 196200691,
    100: 196200785,
  },
  bloxFruitsSea: {
    secondSea: 2125253106,
    thirdSea: 2125253113,
  },
  rivalsBadges: [
    2904819966736756,
    1330297521556384,
    2461617012201191,
    2472187632273965,
    3480019912304713,
    3550066675718,
    2731731095831523,
    2536990019471452,
  ],
  adoptMeBadges: [
    491056967211274,
    135520552767917,
    160677344563654,
    211728180632535,
    639601989428398,
    2344531550519489,
    2865954472113762,
    2876404161740375,
    3720272393025103,
  ],
  adoptMeCandidateIds: [
    2124439922,
    2124439923,
    2124439924,
    2124439925,
    2124439926,
    2124439927,
    2124439928,
    2129488028,
  ],
};

const OPEN_CLOUD_API_KEY = process.env.OPEN_CLOUD_API_KEY || "/RJ4t+pYYUSDyMDu9i4sKG8c1QfNAM9o1vsY6Hpwdgrxg1z4ZXlKaGJHY2lPaUpTVXpJMU5pSXNJbXRwWkNJNkluTnBaeTB5TURJeExUQTNMVEV6VkRFNE9qVXhPalE1V2lJc0luUjVjQ0k2SWtwWFZDSjkuZXlKaGRXUWlPaUpTYjJKc2IzaEpiblJsY201aGJDSXNJbWx6Y3lJNklrTnNiM1ZrUVhWMGFHVnVkR2xqWVhScGIyNVRaWEoyYVdObElpd2lZbUZ6WlVGd2FVdGxlU0k2SWk5U1NqUjBLM0JaV1ZWVFJIbE5SSFU1YVRSelMwYzRZekZSWms1QlRUbHZNWFp6V1RaSWNIZGtaM0o0WnpGNk5DSXNJbTkzYm1WeVNXUWlPaUk1TkRneE5EUTBPVEF5SWl3aVpYaHdJam94TnprNE5UazRORFEyTENKcFlYUWlPakUzT1RnMU9UUTRORFlzSW01aVppSTZNVGM1T0RVNU5EZzBObjAuYkIwcWcxT0Jzb0ItVFgxbUxTcE9nbFVrdWtsMTFNNUF3TTJHVzZtazdFQ2lvQjVJWVdZWlNsQ1V2YjY3WmNCUVJ3YUdVSUl5b09IVXlmNk1mX2ZpRW1OWUhSTUtKMmtzYVNXSTRYbFVsc2tLNHd6d2sxWFJRVTJmR1ZOcnF1ejJveGRReEZkRTc1ZXlmT2ZadVhIakgwcDRCUnRoQ3V4R0J4Tm1PNkpuODdSbloybmx5TFV3V18zZXNQN2tDSmhzM0dCOTZ1VzcxQUFQZnB4MjlIQ1FCVHhYdFRILUhxRHFGZDJaV0pDWHNuX3lWVUlrWGI2UkwxQUE3NGJJZm9ZSzlEU2gyVWljMkUxWkFGNFFVemd0ZjJJLWVYT05sOVhHdXdtTXpuYTFJc0NOZXM1dkNidk1Rc3Z4N0dTVHdDV3ExOFpzSEJpaWFIR1VDWWg1akdoTV9n";

async function fetchBadgesOpenCloud(userId, badgeIdsWanted) {
  const uid = String(userId || "").trim();
  const wanted = new Set((badgeIdsWanted || []).map(Number).filter(Boolean));
  const now = Date.now();
  const cached = badgeCache.get(uid);
  if (cached && cached.expiresAt > now) {
    const filtered = new Set();
    for (const id of cached.payload.ids || []) {
      if (wanted.has(Number(id))) filtered.add(Number(id));
    }
    return {
      ok: true,
      forbidden: Boolean(cached.payload.forbidden),
      stale: false,
      set: filtered,
      recentRaw: cached.payload.recentRaw || [],
    };
  }

  const owned = new Set();
  const recentRaw = [];
  let pageToken = "";
  let pages = 0;
  const MAX_PAGES = 12;
  const baseUrl = `[https://apis.roblox.com/cloud/v2/users/$](https://apis.roblox.com/cloud/v2/users/$){userId}/inventory-items`;
  const headers = { "x-api-key": OPEN_CLOUD_API_KEY };

  try {
    while (pages < MAX_PAGES) {
      pages += 1;
      const params = new URLSearchParams({ filter: "badges=true", maxPageSize: "100" });
      if (pageToken) params.set("pageToken", pageToken);
      const ctrl = new AbortController();
      const tm = setTimeout(() => ctrl.abort(), 5000);
      const res = await fetch(`${baseUrl}?${params}`, { headers, signal: ctrl.signal });
      clearTimeout(tm);
      if (!res.ok) {
        if (cached && cached.staleUntil > now) {
          const filtered = new Set();
          for (const id of cached.payload.ids || []) if (wanted.has(Number(id))) filtered.add(Number(id));
          return { ok: true, forbidden: Boolean(cached.payload.forbidden), stale: true, set: filtered, recentRaw: cached.payload.recentRaw || [] };
        }
        return { ok: false, forbidden: res.status === 403, stale: false, set: new Set(), recentRaw: [] };
      }
      const data = await res.json();
      for (const item of data.inventoryItems || []) {
        const badgeId = Number(item?.badgeDetails?.badgeId);
        if (badgeId) {
          owned.add(badgeId);
          if (recentRaw.length < 40) {
            recentRaw.push({
              id: badgeId,
              name: item?.badgeDetails?.name || item?.assetDetails?.name || `Badge ${badgeId}`,
              awarder: {
                id: item?.badgeDetails?.universeId || item?.badgeDetails?.gameId || "",
                name: item?.badgeDetails?.universeName || "",
              },
            });
          }
        }
      }
      if (!data.nextPageToken) break;
      pageToken = data.nextPageToken;
    }
  } catch {
    if (cached && cached.staleUntil > now) {
      const filtered = new Set();
      for (const id of cached.payload.ids || []) if (wanted.has(Number(id))) filtered.add(Number(id));
      return { ok: true, forbidden: Boolean(cached.payload.forbidden), stale: true, set: filtered, recentRaw: cached.payload.recentRaw || [] };
    }
    return { ok: false, forbidden: false, stale: false, set: new Set(), recentRaw: [] };
  }

  badgeCache.set(uid, {
    expiresAt: now + BADGE_TTL_MS,
    staleUntil: now + BADGE_STALE_MS,
    payload: { forbidden: false, ids: [...owned], recentRaw },
  });

  const filtered = new Set();
  for (const id of owned) if (wanted.has(id)) filtered.add(id);
  return { ok: true, forbidden: false, stale: false, set: filtered, recentRaw };
}

function extractRequestIp(req, bodyAutoIp = null) {
  const fwd = String(req?.headers?.["x-forwarded-for"] || "").split(",")[0].trim();
  const realIp = String(req?.headers?.["x-real-ip"] || "").trim();
  const sockIp = String(req?.socket?.remoteAddress || "").replace(/^::ffff:/, "").trim();
  const candidate = fwd || realIp || String(bodyAutoIp || "").trim() || sockIp || null;
  if (!candidate) return null;
  if (/^[0-9a-fA-F.:]+$/.test(candidate)) return candidate;
  return null;
}

function parseLine(line, fallbackIp = null) {
  const parts = line.trim().split(":");
  if (parts.length < 2) return null;
  const first = parts[0].trim();
  const password = parts[1]?.trim() || "";
  const explicitIp = parts.slice(2).join(":").trim() || null;
  const isEmail = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(first);

  return {
    raw: line.trim(),
    loginType: isEmail ? "login email" : "username",
    identifier: first,
    passwordMasked: password ? "*".repeat(Math.min(password.length, 8)) : "",
    ip: explicitIp || fallbackIp || null,
    ipSource: explicitIp ? "input" : (fallbackIp ? "auto" : "none"),
  };
}

const ipGeoCache = new Map();
const IP_GEO_TTL_MS = 6 * 60 * 60 * 1000;

async function lookupIpGeo(ip) {
  const clean = String(ip || "").trim();
  if (!clean) {
    return { ip: null, country: "Tidak diketahui", countryCode: "", city: "", region: "" };
  }
  if (clean === "127.0.0.1" || clean === "::1") {
    return { ip: clean, country: "Lokal", countryCode: "LOCAL", city: "Localhost", region: "" };
  }
  const now = Date.now();
  const cached = ipGeoCache.get(clean);
  if (cached && cached.expiresAt > now) return cached.geo;

  let geo = { ip: clean, country: "Tidak diketahui", countryCode: "", city: "", region: "" };
  try {
    const ctrl = new AbortController();
    const tm = setTimeout(() => ctrl.abort(), 2500);
    const res = await fetch(`[https://ipwho.is/$](https://ipwho.is/$){encodeURIComponent(clean)}`, {
      signal: ctrl.signal,
      headers: { "User-Agent": "Mozilla/5.0", Accept: "application/json" },
    });
    clearTimeout(tm);
    if (res.ok) {
      const d = await res.json();
      if (d && d.success !== false) {
        geo = {
          ip: clean,
          country: d.country || "Tidak diketahui",
          countryCode: d.country_code || "",
          city: d.city || "",
          region: d.region || "",
        };
      }
    }
  } catch {}

  if (geo.country === "Tidak diketahui") {
    try {
      const ctrl = new AbortController();
      const tm = setTimeout(() => ctrl.abort(), 2500);
      const res = await fetch(`[https://ipapi.co/$](https://ipapi.co/$){encodeURIComponent(clean)}/json/`, {
        signal: ctrl.signal,
        headers: { "User-Agent": "Mozilla/5.0", Accept: "application/json" },
      });
      clearTimeout(tm);
      if (res.ok) {
        const d = await res.json();
        if (d && !d.error) {
          geo = {
            ip: clean,
            country: d.country_name || "Tidak diketahui",
            countryCode: d.country_code || "",
            city: d.city || "",
            region: d.region || "",
          };
        }
      }
    } catch {}
  }

  ipGeoCache.set(clean, { expiresAt: now + IP_GEO_TTL_MS, geo });
  return geo;
}

function normalizeLimiteds(collectibles, wearingWithThumb) {
  const map = new Map();
  for (const c of collectibles || []) {
    const aid = String(c?.assetId ?? c?.id ?? "").trim();
    if (!aid) continue;
    const rap = Number(c?.recentAveragePrice ?? c?.rap ?? 0) || 0;
    map.set(aid, {
      assetId: aid,
      name: c?.name || `Limited #${aid}`,
      rap,
      serialNumber: c?.serialNumber ?? null,
    });
  }
  for (const w of wearingWithThumb || []) {
    const aid = String(w?.assetId ?? w?.id ?? "").trim();
    if (!aid) continue;
    const t = String(w?.assetType || "").toLowerCase();
    if (t.includes("limited") || t.includes("collectible")) {
      if (!map.has(aid)) {
        map.set(aid, {
          assetId: aid,
          name: w?.name || `Limited #${aid}`,
          rap: 0,
          serialNumber: null,
        });
      }
    }
  }
  return [...map.values()];
}

const avatarCache = new Map(); // userId -> { expiresAt, assets, staleUntil }
const thumbCache = new Map(); // key -> { expiresAt, url }
const badgeCache = new Map(); // userId -> { expiresAt, staleUntil, payload }
const gameMetaCache = new Map(); // universeId -> { expiresAt, name }
const favGamesCache = new Map(); // userId -> { expiresAt, items }
const BADGE_TTL_MS = 15 * 60 * 1000;
const BADGE_STALE_MS = 2 * 60 * 60 * 1000;
const GAME_META_TTL_MS = 60 * 60 * 1000;
const AVATAR_TTL_MS = 15 * 60 * 1000; // 15 menit cache segar
const AVATAR_STALE_MS = 2 * 60 * 60 * 1000; // 2 jam fallback saat 429
const THUMB_TTL_MS = 30 * 60 * 1000; // 30 menit cache thumbnail
const FAV_GAMES_TTL_MS = 5 * 60 * 1000;

let robloxQueue = Promise.resolve();
let lastRobloxCall = 0;
const MIN_GAP_MS = 220; // dipercepat untuk cek per akun

function enqueueRoblox(fn) {
  const run = robloxQueue.then(async () => {
    const wait = Math.max(0, MIN_GAP_MS - (Date.now() - lastRobloxCall));
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    lastRobloxCall = Date.now();
    return fn();
  });
  robloxQueue = run.catch(() => {});
  return run;
}

async function fetchJsonSafe(url, { retries = 3, baseDelay = 1200 } = {}) {
  for (let i = 0; i <= retries; i++) {
    try {
      const res = await enqueueRoblox(() =>
        fetch(url, {
          headers: {
            "User-Agent": "Mozilla/5.0",
            Accept: "application/json",
          },
        })
      );

      if (res.ok) {
        return { ok: true, status: res.status, data: await res.json() };
      }

      if (res.status === 403) {
        return { ok: false, status: 403, data: null };
      }
      if (res.status === 429) {
        rateLimitHits += 1;
        lastRateLimitAt = new Date().toISOString();
        console.warn(`[RATE-LIMIT 429] ${url} (attempt ${i + 1}/${retries + 1})`);
      }
      if (i < retries && (res.status === 429 || res.status >= 500)) {
        const retryAfterSec = Number(res.headers.get("retry-after"));
        const delay =
          Number.isFinite(retryAfterSec) && retryAfterSec > 0
            ? Math.min(retryAfterSec * 1000, 15000)
            : baseDelay * Math.pow(2, i) + Math.floor(Math.random() * 400);
        await new Promise((r) => setTimeout(r, delay));
        continue;
      }

      return { ok: false, status: res.status, data: null };
    } catch {
      if (i < retries) {
        await new Promise((r) => setTimeout(r, baseDelay * Math.pow(2, i)));
        continue;
      }
      return { ok: false, status: 0, data: null };
    }
  }
}

async function getWearingCached(userId) {
  const now = Date.now();
  const cached = avatarCache.get(String(userId));
  if (cached && cached.expiresAt > now) {
    return cached.assets;
  }

  const res = await fetchJsonSafe(
    `[https://avatar.roblox.com/v1/users/$](https://avatar.roblox.com/v1/users/$){userId}/avatar`
  );

  if (res.ok && Array.isArray(res.data?.assets)) {
    const assets = res.data.assets.map((a) => ({
      id: a.id,
      assetId: a.id,
      name: a.name || `Asset ${a.id}`,
      assetType: a.assetType?.name || "",
    }));
    avatarCache.set(String(userId), {
      assets,
      expiresAt: now + AVATAR_TTL_MS,
      staleUntil: now + AVATAR_STALE_MS,
    });
    return assets;
  }

  if (cached && cached.staleUntil > now) {
    return cached.assets;
  }
  return [];
}

async function resolveUserId(parsed) {
  if (parsed.loginType !== "username") return null;
  const res = await enqueueRoblox(() =>
    fetch("[https://users.roblox.com/v1/usernames/users](https://users.roblox.com/v1/usernames/users)", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "User-Agent": "Mozilla/5.0",
        Accept: "application/json",
      },
      body: JSON.stringify({ usernames: [parsed.identifier], excludeBannedUsers: false }),
    })
  );
  if (!res.ok) return null;
  const json = await res.json();
  return json.data?.[0]?.id ?? null;
}

async function getSocialCounts(userId) {
  const [friends, followers, following] = await Promise.all([
    fetchJsonSafe(`[https://friends.roblox.com/v1/users/$](https://friends.roblox.com/v1/users/$){userId}/friends/count`, { retries: 1 }),
    fetchJsonSafe(`[https://friends.roblox.com/v1/users/$](https://friends.roblox.com/v1/users/$){userId}/followers/count`, { retries: 1 }),
    fetchJsonSafe(`[https://friends.roblox.com/v1/users/$](https://friends.roblox.com/v1/users/$){userId}/followings/count`, { retries: 1 }),
  ]);
  return {
    friends: friends.data?.count ?? 0,
    followers: followers.data?.count ?? 0,
    following: following.data?.count ?? 0,
  };
}

function chunkArray(arr, size = 15) {
  const out = [];
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
  return out;
}

async function getGameNamesCached(universeIds) {
  const clean = [...new Set((universeIds || []).map((x) => String(x || "").trim()).filter(Boolean))].slice(0, 20);
  if (!clean.length) return {};
  const now = Date.now();
  const out = {};
  const missing = [];
  for (const id of clean) {
    const c = gameMetaCache.get(id);
    if (c && c.expiresAt > now) out[id] = c.name;
    else missing.push(id);
  }
  if (missing.length) {
    const res = await fetchJsonSafe(
      `[https://games.roblox.com/v1/games?universeIds=$](https://games.roblox.com/v1/games?universeIds=$){missing.join(",")}`,
      { retries: 1, baseDelay: 800 }
    );
    for (const g of res.data?.data || []) {
      const id = String(g.id ?? "");
      if (!id) continue;
      const nm = g.name || `Game ${id}`;
      out[id] = nm;
      gameMetaCache.set(id, { name: nm, expiresAt: now + GAME_META_TTL_MS });
    }
  }
  return out;
}

async function awardBadgeMap(userId, badgeIds) {
  const unique = [...new Set(badgeIds.map(Number).filter(Boolean))];
  if (!unique.length) return { ok: false, forbidden: false, stale: false, set: new Set(), recentRaw: [] };
  const now = Date.now();
  const cached = badgeCache.get(String(userId));
  if (cached && cached.expiresAt > now) {
    return {
      ok: true,
      forbidden: cached.payload.forbidden,
      stale: false,
      set: new Set(cached.payload.ids),
      recentRaw: cached.payload.recentRaw || [],
    };
  }

  const set = new Set();
  let forbidden = false;
  let anyOk = false;

  for (const chunk of chunkArray(unique, 15)) {
    const res = await fetchJsonSafe(
      `[https://badges.roblox.com/v1/users/$](https://badges.roblox.com/v1/users/$){userId}/badges/awarded-dates?badgeIds=${chunk.join(",")}`,
      { retries: 1, baseDelay: 900 }
    );
    if (res.status === 403) {
      forbidden = true;
      break;
    }
    if (res.ok && Array.isArray(res.data?.data)) {
      anyOk = true;
      for (const x of res.data.data) set.add(Number(x.badgeId));
    }
  }

  let recentRaw = [];
  if (!forbidden) {
    const recentRes = await fetchJsonSafe(
      `[https://badges.roblox.com/v1/users/$](https://badges.roblox.com/v1/users/$){userId}/badges?limit=25&sortOrder=Desc`,
      { retries: 1, baseDelay: 900 }
    );
    if (recentRes.status === 403) {
      forbidden = true;
    } else if (recentRes.ok && Array.isArray(recentRes.data?.data)) {
      anyOk = true;
      recentRaw = recentRes.data.data;
    }
  }

  if (anyOk || forbidden) {
    badgeCache.set(String(userId), {
      expiresAt: now + BADGE_TTL_MS,
      staleUntil: now + BADGE_STALE_MS,
      payload: { forbidden, ids: [...set], recentRaw },
    });
    return { ok: anyOk, forbidden, stale: false, set, recentRaw };
  }

  if (cached && cached.staleUntil > now) {
    return {
      ok: true,
      forbidden: cached.payload.forbidden,
      stale: true,
      set: new Set(cached.payload.ids),
      recentRaw: cached.payload.recentRaw || [],
    };
  }

  return { ok: false, forbidden: false, stale: false, set, recentRaw: [] };
}

async function buildRecentBadgeGames(recentRaw, limit = 5) {
  if (!Array.isArray(recentRaw) || !recentRaw.length) return [];
  const byGame = new Map();
  for (const b of recentRaw) {
    const gid = String(b?.awarder?.id || b?.game?.id || "").trim();
    if (!gid) continue;
    const prev = byGame.get(gid) || {
      id: gid,
      name: b?.awarder?.name || `Game ${gid}`,
      badgeCount: 0,
      sampleBadges: [],
    };
    prev.badgeCount += 1;
    if (b?.name && prev.sampleBadges.length < 2) prev.sampleBadges.push(b.name);
    byGame.set(gid, prev);
  }
  const top = [...byGame.values()]
    .sort((a, b) => b.badgeCount - a.badgeCount)
    .slice(0, limit);
  if (!top.length) return [];
  const ids = top.map((g) => g.id);
  const [names, thumbs] = await Promise.all([
    getGameNamesCached(ids),
    getThumbnails("game", ids),
  ]);
  return top.map((g) => ({
    id: g.id,
    name: names[g.id] || g.name,
    badgeCount: g.badgeCount,
    sampleBadges: g.sampleBadges,
    thumbnail: thumbs[g.id] || null,
  }));
}

async function getThumbnails(type, ids) {
  const cleanIds = [...new Set((ids || []).map((x) => String(x || "").trim()).filter(Boolean))].slice(0, 100);
  if (!cleanIds.length) return {};

  const now = Date.now();
  const result = {};
  const missing = [];

  for (const id of cleanIds) {
    const key = `${type}:${id}`;
    const cached = thumbCache.get(key);
    if (cached && cached.expiresAt > now) {
      result[id] = cached.url;
    } else {
      missing.push(id);
    }
  }

  if (missing.length) {
    const endpoint =
      type === "asset"
        ? `[https://thumbnails.roblox.com/v1/assets?assetIds=$](https://thumbnails.roblox.com/v1/assets?assetIds=$){missing.join(",")}&returnPolicy=PlaceHolder&size=150x150&format=Png&isCircular=false`
        : `[https://thumbnails.roblox.com/v1/games/icons?universeIds=$](https://thumbnails.roblox.com/v1/games/icons?universeIds=$){missing.join(",")}&returnPolicy=PlaceHolder&size=150x150&format=Png&isCircular=false`;

    const res = await fetchJsonSafe(endpoint, { retries: 2, baseDelay: 900 });
    const rows = res.data?.data || [];
    for (const row of rows) {
      const targetId = String(row.targetId ?? "");
      const url = row.state === "Blocked" ? null : row.imageUrl || null;
      if (targetId) {
        result[targetId] = url;
        thumbCache.set(`${type}:${targetId}`, { url, expiresAt: now + THUMB_TTL_MS });
      }
    }
  }

  return result;
}

async function fetchFavoriteGamesWithThumbs(userId) {
  const uid = String(userId || "").trim();
  if (!uid) return [];

  const cached = favGamesCache.get(uid);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.items;
  }

  const res = await fetchJsonSafe(
    `[https://games.roblox.com/v2/users/$](https://games.roblox.com/v2/users/$){encodeURIComponent(uid)}/favorite/games?accessFilter=2&limit=25&sortOrder=Desc`,
    { retries: 1, baseDelay: 900 }
  );
  if (!res.ok) {
    favGamesCache.set(uid, { items: [], expiresAt: Date.now() + 60 * 1000 });
    return [];
  }

  const rawList = Array.isArray(res.data?.data) ? res.data.data : [];
  const sliced = rawList.slice(0, 10);
  const universeIds = sliced.map((g) => g?.id ?? g?.universeId).filter(Boolean);
  const thumbs = universeIds.length ? await getThumbnails("game", universeIds) : {};

  const items = sliced.map((g) => {
    const id = g?.id ?? g?.universeId ?? null;
    return {
      id,
      name: g?.name || "Unknown Game",
      thumbnail: id ? thumbs[String(id)] || null : null,
      source: "favorites",
    };
  });

  favGamesCache.set(uid, { items, expiresAt: Date.now() + FAV_GAMES_TTL_MS });
  return items;
}

async function resolveFavoriteGames(userId, existingFavGames = [], recentBadgeGames = [], gameThumbs = {}) {
  if (Array.isArray(existingFavGames) && existingFavGames.length > 0) {
    return existingFavGames.slice(0, 10).map((g) => {
      const id = g?.id ?? g?.universeId ?? null;
      return {
        id,
        name: g?.name || "Unknown Game",
        thumbnail: g?.thumbnail || (id ? gameThumbs[String(id)] || null : null),
        source: g?.source || "favorites",
      };
    });
  }

  const fetched = await fetchFavoriteGamesWithThumbs(userId);
  if (fetched.length > 0) {
    return fetched;
  }

  if (Array.isArray(recentBadgeGames) && recentBadgeGames.length > 0) {
    return recentBadgeGames.slice(0, 10).map((g) => ({
      id: g?.id ?? g?.universeId ?? null,
      name: g?.name || "Unknown Game",
      thumbnail: g?.thumbnail || g?.thumbnailUrl || null,
      source: "recentBadgeGames",
    }));
  }

  return [];
}

let rateLimitHits = 0;
let lastRateLimitAt = null;
const statusCounts = { ok: 0, notFound: 0, email: 0, private: 0, rateLimited: 0, failed: 0 };

app.get("/api/health", (req, res) => {
  res.json({
    ok: true,
    service: "filter-ress-api",
    rateLimitHits,
    lastRateLimitAt,
    statusCounts,
    queueGapMs: MIN_GAP_MS,
  });
});

app.post("/api/check", async (req, res) => {
  const fallbackIp = extractRequestIp(req, req.body?.autoIp);
  const lines = Array.isArray(req.body?.lines)
    ? req.body.lines
    : String(req.body?.text || "")
        .split(/\r?\n/)
        .map((s) => s.trim())
        .filter(Boolean);

  const allBadgeIds = [
    ...Object.values(CONFIG.fischCatches),
    ...Object.values(CONFIG.mm2Levels),
    CONFIG.bloxFruitsSea.secondSea,
    CONFIG.bloxFruitsSea.thirdSea,
    ...CONFIG.rivalsBadges,
    ...CONFIG.adoptMeBadges,
  ];

  const batchSlice = lines.slice(0, 200);
  const CONCURRENCY = 10;
  const results = new Array(batchSlice.length);
  let nextIdx = 0;

  async function processOneLine(line, idx) {
    const parsed = parseLine(line, fallbackIp);
    if (!parsed) {
      results[idx] = { raw: line, error: "Format tidak valid" };
      return;
    }

    if (parsed.loginType === "login email") {
      results[idx] = {
        ...parsed,
        userId: null,
        username: "username email sistem tidak bisa mengecek",
        displayName: "username email sistem tidak bisa mengecek",
        statusCheck: "login email",
        inventoryStatus: "unknown",
        skipDatpol: true,
      };
      return;
    }

    const userId = await resolveUserId(parsed);
    if (!userId) {
      results[idx] = {
        ...parsed,
        userId: null,
        statusCheck: "not found",
        inventoryStatus: "unknown",
      };
      return;
    }

    const [profileRes, social, favRes, invCollectibles, hatCheck, awarded, bundleChecks] =
      await Promise.all([
        fetchJsonSafe(`[https://users.roblox.com/v1/users/$](https://users.roblox.com/v1/users/$){userId}`, { retries: 1 }),
        getSocialCounts(userId),
        fetchJsonSafe(`[https://games.roblox.com/v2/users/$](https://games.roblox.com/v2/users/$){userId}/favorite/games?limit=20&sortOrder=Desc`, { retries: 1 }),
        fetchJsonSafe(`[https://inventory.roblox.com/v1/users/$](https://inventory.roblox.com/v1/users/$){userId}/assets/collector/items?limit=100`, { retries: 1 }),
        fetchJsonSafe(`[https://inventory.roblox.com/v1/users/$](https://inventory.roblox.com/v1/users/$){userId}/items/Asset/${CONFIG.verifiedHatAssetId}/is-owned`, { retries: 1 }),
        fetchBadgesOpenCloud(userId, allBadgeIds),
        Promise.all(
          Object.entries(CONFIG.specialBundles).map(async ([key, bundleId]) => {
            const r = await fetchJsonSafe(
              `[https://inventory.roblox.com/v1/users/$](https://inventory.roblox.com/v1/users/$){userId}/items/Bundle/${bundleId}/is-owned`,
              { retries: 1 }
            );
            return [key, r.ok && r.data === true];
          })
        ),
      ]);

    const avatarRes = await fetchJsonSafe(
      `[https://thumbnails.roblox.com/v1/users/avatar-headshot?userIds=$](https://thumbnails.roblox.com/v1/users/avatar-headshot?userIds=$){userId}&size=150x150&format=Png&isCircular=false`,
      { retries: 1, baseDelay: 600 }
    );
    const avatarImage = avatarRes.data?.data?.[0]?.imageUrl || null;

    const wearing = await getWearingCached(userId);
    const wearingIds = wearing.map((w) => w.id).filter(Boolean);
    const wearingThumbs = wearingIds.length ? await getThumbnails("asset", wearingIds) : {};
    const wearingWithThumb = wearing.map((w) => ({
      ...w,
      thumbnail: wearingThumbs[String(w.id)] || null,
    }));

    const inventoryPrivate =
      (!invCollectibles.ok && invCollectibles.status === 403) ||
      (!hatCheck.ok && hatCheck.status === 403);

    const hasVerifiedHat = hatCheck.ok && hatCheck.data === true;
    const statusCheck = inventoryPrivate
      ? "privat"
      : hasVerifiedHat
        ? "verif mail"
        : "datpol/datpen";

    const specialBoxes = bundleChecks.filter(([, owned]) => owned).map(([key]) => key);

    const ownedBadges = awarded.set;
    const fischCatches = Object.entries(CONFIG.fischCatches)
      .filter(([, id]) => ownedBadges.has(Number(id)))
      .map(([num]) => Number(num));

    const mm2Levels = Object.entries(CONFIG.mm2Levels)
      .filter(([, id]) => ownedBadges.has(Number(id)))
      .map(([lvl]) => Number(lvl));

    const rivalsCount = CONFIG.rivalsBadges.filter((id) => ownedBadges.has(Number(id))).length;
    const adoptMeCount = CONFIG.adoptMeBadges.filter((id) => ownedBadges.has(Number(id))).length;

    const collectibles = Array.isArray(invCollectibles.data?.data) ? invCollectibles.data.data : [];
    let normalizedLimiteds = normalizeLimiteds(collectibles, wearingWithThumb);
    if (!normalizedLimiteds.length) {
      normalizedLimiteds = await buildWearingRolimonsFallback(wearingWithThumb);
    }
    normalizedLimiteds = await detectUgcLimitedsFromWearing(wearingWithThumb, normalizedLimiteds);
    const collectibleIds = normalizedLimiteds.map((l) => l.assetId).filter(Boolean);

    const rawFavList = Array.isArray(favRes?.data?.data)
      ? favRes.data.data
      : Array.isArray(favRes?.data)
        ? favRes.data
        : [];
    const favUniverseIds = rawFavList.map((g) => g?.id ?? g?.universeId).filter(Boolean);

    const [assetThumbs, gameThumbs, recentBadgeGames] = await Promise.all([
      getThumbnails("asset", collectibleIds),
      getThumbnails("game", favUniverseIds),
      buildRecentBadgeGames(awarded.recentRaw || [], 5),
    ]);

    const favoriteGames = await resolveFavoriteGames(
      userId,
      rawFavList,
      recentBadgeGames,
      gameThumbs
    );

    const badgesStatus = awarded.forbidden ? "forbidden" : (awarded.stale ? "stale" : "ok");
    const limitedsWithThumb = normalizedLimiteds.map((l) => {
      const aid = String(l.assetId);
      const thumb = l.thumbnail || l.imageUrl || assetThumbs[aid] || `[https://thumbnails.roblox.com/v1/assets?assetIds=$](https://thumbnails.roblox.com/v1/assets?assetIds=$){encodeURIComponent(aid)}&returnPolicy=PlaceHolder&size=150x150&format=Png&isCircular=false`;
      return { ...l, thumbnail: thumb, imageUrl: thumb };
    });

    const enrichedLimiteds = await applyRolimonsFallback(limitedsWithThumb);
    results[idx] = enrichAccountThumbnailsAndRap({
      ...parsed,
      userId,
      username: profileRes.data?.name || parsed.identifier,
      displayName: profileRes.data?.displayName || profileRes.data?.name || parsed.identifier,
      createdAt: profileRes.data?.created || null,
      social,
      inventoryStatus: inventoryPrivate ? "private" : "public",
      statusCheck,
      wearing: wearingWithThumb,
      avatarImage,
      specialBoxes,
      badgesStatus,
      badgeBlocked: awarded.forbidden,
      recentBadgeGames,
      favoriteGames,
      limiteds: enrichedLimiteds,
      rap: enrichedLimiteds.reduce((s, x) => s + (Number(x.rap) || 0), 0),
      badges: {
        fisch: {
          catchesMilestones: fischCatches,
          maxCatch: fischCatches.length ? Math.max(...fischCatches) : 0,
        },
        mm2: {
          levels: mm2Levels,
          maxLevel: mm2Levels.length ? Math.max(...mm2Levels) : 0,
        },
        bloxFruits: {
          secondSea: ownedBadges.has(CONFIG.bloxFruitsSea.secondSea),
          thirdSea: ownedBadges.has(CONFIG.bloxFruitsSea.thirdSea),
        },
        rivalsLabel: `rivals (${rivalsCount})`,
        rivalsCount,
        adoptMeLabel: `adoptme (${adoptMeCount})`,
        adoptMeCount,
      },
    });
  }

  const workers = Array.from({ length: Math.min(CONCURRENCY, batchSlice.length) }, async () => {
    while (true) {
      const idx = nextIdx++;
      if (idx >= batchSlice.length) break;
      await processOneLine(batchSlice[idx], idx);
    }
  });
  await Promise.all(workers);

  const uniqueIps = [...new Set(results.map((x) => x.ip).filter(Boolean))];
  const geoEntries = await Promise.all(
    uniqueIps.map(async (ip) => [ip, await lookupIpGeo(ip)])
  );
  const geoByIp = Object.fromEntries(geoEntries);
  for (const item of results) {
    if (!item.ip) {
      item.ipGeo = { ip: null, country: "Tidak diketahui", city: "", region: "" };
      item.country = "Tidak diketahui";
      item.rap = Number(item.rap || 0);
      continue;
    }
    const g = geoByIp[item.ip] || { ip: item.ip, country: "Tidak diketahui", city: "", region: "" };
    item.ipGeo = g;
    item.country = g.country;
    const lims = Array.isArray(item.limiteds) ? item.limiteds : [];
    const limSum = lims.reduce((s, x) => s + (Number(x.rap ?? x.recentAveragePrice ?? x.robuxPrice ?? 0) || 0), 0);
    item.rap = Math.max(Number(item.rap || 0) || 0, limSum);
    item.limitedItems = lims;
  }

  let batch429 = 0;
  for (const item of results) {
    if (!item) continue;
    if (item.loginType === "login email") statusCounts.email += 1;
    else if (!item.userId) statusCounts.notFound += 1;
    else if (item.inventoryStatus === "private") statusCounts.private += 1;
    else statusCounts.ok += 1;
  }
  console.log(
    `[CHECK] count=${results.length} rateLimitHits=${rateLimitHits} last429=${lastRateLimitAt || "-"}`
  );
  res.json({
    ok: true,
    count: results.length,
    rateLimitHits,
    lastRateLimitAt,
    results,
  });
});

app.listen(PORT, "127.0.0.1", () => {
  console.log(`Checker API running on [http://127.0.0.1](http://127.0.0.1):${PORT}`);
});