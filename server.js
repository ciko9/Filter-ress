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

function parseLine(line) {
  const parts = line.trim().split(":");
  if (parts.length < 2) return null;
  const first = parts[0].trim();
  const password = parts[1]?.trim() || "";
  const ip = parts.slice(2).join(":").trim() || null;
  const isEmail = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(first);

  return {
    raw: line.trim(),
    loginType: isEmail ? "login email" : "username",
    identifier: first,
    passwordMasked: password ? "*".repeat(Math.min(password.length, 8)) : "",
    ip,
  };
}

const avatarCache = new Map(); // userId -> { expiresAt, assets, staleUntil }
const thumbCache = new Map(); // key -> { expiresAt, map }
const AVATAR_TTL_MS = 15 * 60 * 1000; // 15 menit cache segar
const AVATAR_STALE_MS = 2 * 60 * 60 * 1000; // 2 jam fallback saat 429
const THUMB_TTL_MS = 30 * 60 * 1000; // 30 menit cache thumbnail

let robloxQueue = Promise.resolve();
let lastRobloxCall = 0;
const MIN_GAP_MS = 1200; // minimal jeda antar request Roblox dari VPS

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
    `https://avatar.roblox.com/v1/users/${userId}/avatar`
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
    fetch("https://users.roblox.com/v1/usernames/users", {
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
    fetchJsonSafe(`https://friends.roblox.com/v1/users/${userId}/friends/count`, { retries: 1 }),
    fetchJsonSafe(`https://friends.roblox.com/v1/users/${userId}/followers/count`, { retries: 1 }),
    fetchJsonSafe(`https://friends.roblox.com/v1/users/${userId}/followings/count`, { retries: 1 }),
  ]);
  return {
    friends: friends.data?.count ?? 0,
    followers: followers.data?.count ?? 0,
    following: following.data?.count ?? 0,
  };
}

async function awardBadgeMap(userId, badgeIds) {
  const unique = [...new Set(badgeIds.map(Number).filter(Boolean))];
  if (!unique.length) return { ok: false, forbidden: false, set: new Set() };
  const res = await fetchJsonSafe(
    `https://badges.roblox.com/v1/users/${userId}/badges/awarded-dates?badgeIds=${unique.join(",")}`,
    { retries: 1 }
  );
  if (!res.ok || !res.data?.data) {
    return { ok: false, forbidden: res.status === 403, set: new Set() };
  }
  return { ok: true, forbidden: false, set: new Set(res.data.data.map((x) => Number(x.badgeId))) };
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
        ? `https://thumbnails.roblox.com/v1/assets?assetIds=${missing.join(",")}&returnPolicy=PlaceHolder&size=150x150&format=Png&isCircular=false`
        : `https://thumbnails.roblox.com/v1/games/icons?universeIds=${missing.join(",")}&returnPolicy=PlaceHolder&size=150x150&format=Png&isCircular=false`;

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

app.get("/api/health", (req, res) => {
  res.json({ ok: true, service: "filter-ress-api" });
});

app.post("/api/check", async (req, res) => {
  const lines = Array.isArray(req.body?.lines)
    ? req.body.lines
    : String(req.body?.text || "")
        .split(/\r?\n/)
        .map((s) => s.trim())
        .filter(Boolean);

  const results = [];

  for (const line of lines.slice(0, 50)) {
    const parsed = parseLine(line);
    if (!parsed) {
      results.push({ raw: line, error: "Format tidak valid" });
      continue;
    }

    const userId = await resolveUserId(parsed);
    if (!userId) {
      results.push({
        ...parsed,
        userId: null,
        statusCheck: parsed.loginType === "login email" ? "login email" : "not found",
      });
      continue;
    }

    const allBadgeIds = [
      ...Object.values(CONFIG.fischCatches),
      ...Object.values(CONFIG.mm2Levels),
      CONFIG.bloxFruitsSea.secondSea,
      CONFIG.bloxFruitsSea.thirdSea,
      ...CONFIG.rivalsBadges,
      ...CONFIG.adoptMeBadges,
    ];

    const [profileRes, social, favRes, invCollectibles, hatCheck, awarded, bundleChecks] =
      await Promise.all([
        fetchJsonSafe(`https://users.roblox.com/v1/users/${userId}`, { retries: 1 }),
        getSocialCounts(userId),
        fetchJsonSafe(`https://games.roblox.com/v2/users/${userId}/favorite/games?limit=20&sortOrder=Desc`, { retries: 1 }),
        fetchJsonSafe(`https://inventory.roblox.com/v1/users/${userId}/assets/collector/items?limit=100`, { retries: 1 }),
        fetchJsonSafe(`https://inventory.roblox.com/v1/users/${userId}/items/Asset/${CONFIG.verifiedHatAssetId}/is-owned`, { retries: 1 }),
        awardBadgeMap(userId, allBadgeIds),
        Promise.all(
          Object.entries(CONFIG.specialBundles).map(async ([key, bundleId]) => {
            const r = await fetchJsonSafe(
              `https://inventory.roblox.com/v1/users/${userId}/items/Bundle/${bundleId}/is-owned`,
              { retries: 1 }
            );
            return [key, r.ok && r.data === true];
          })
        ),
      ]);

    const avatarRes = await fetchJsonSafe(
      `https://thumbnails.roblox.com/v1/users/avatar-headshot?userIds=${userId}&size=150x150&format=Png&isCircular=false`,
      { retries: 2, baseDelay: 900 }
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

    const collectibles = invCollectibles.data?.data || [];
    const collectibleIds = collectibles.map((c) => c.assetId).filter(Boolean);
    const favGames = favRes.data?.data || [];
    const favUniverseIds = favGames.map((g) => g.id).filter(Boolean);

    const [assetThumbs, gameThumbs] = await Promise.all([
      getThumbnails("asset", collectibleIds),
      getThumbnails("game", favUniverseIds),
    ]);

    results.push({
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
      badgesStatus: awarded.forbidden ? "forbidden" : "ok",
      badgeBlocked: awarded.forbidden,
      favoriteGames: favGames.map((g) => ({
        id: g.id,
        name: g.name,
        thumbnail: gameThumbs[String(g.id)] || null,
      })),
      limiteds: collectibles.map((c) => ({
        assetId: c.assetId,
        name: c.name,
        thumbnail: assetThumbs[String(c.assetId)] || null,
      })),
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

  res.json({ ok: true, count: results.length, results });
});

app.listen(PORT, "127.0.0.1", () => {
  console.log(`Checker API running on http://127.0.0.1:${PORT}`);
});