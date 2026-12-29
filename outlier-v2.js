(() => {
  'use strict';

  // ---------------------------------------------------------------------------
  // 1. CANVAS GRID STITCHER: turns up to 9 cover images into 1 numbered JPEG
  //    Cuts Gemini image tokens by ~80-85% and keeps per-post numbers intact.
  // ---------------------------------------------------------------------------
  function loadThumbImage(base64) {
    return new Promise((resolve) => {
      if (!base64) return resolve(null);
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => resolve(null);
      img.src = `data:image/jpeg;base64,${base64}`;
    });
  }

  async function stitchGrid(items, cols = 3, tileW = 220) {
    const valid = items.filter((it) => it && it.key && THUMB.has(it.key));
    if (!valid.length) return '';
    const loaded = (await Promise.all(
      valid.map(async (it) => ({ ...it, img: await loadThumbImage(THUMB.get(it.key)) }))
    )).filter((x) => x.img);
    if (!loaded.length) return '';

    const c = Math.min(cols, loaded.length);
    const r = Math.ceil(loaded.length / c);
    const tileH = Math.round(tileW * 1.25); // 4:5 Instagram ratio
    const canvas = document.createElement('canvas');
    canvas.width = c * tileW;
    canvas.height = r * tileH;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#17112B';
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    loaded.forEach((item, idx) => {
      const gx = (idx % c) * tileW;
      const gy = Math.floor(idx / c) * tileH;
      const im = item.img;
      // Center-crop cover fill
      const scale = Math.max(tileW / im.width, tileH / im.height);
      const sw = tileW / scale;
      const sh = tileH / scale;
      const sx = (im.width - sw) / 2;
      const sy = (im.height - sh) / 2;
      ctx.drawImage(im, sx, sy, sw, sh, gx, gy, tileW, tileH);

      // Clear cell divider
      ctx.strokeStyle = 'rgba(255,255,255,0.35)';
      ctx.lineWidth = 2;
      ctx.strokeRect(gx, gy, tileW, tileH);

      // Number badge
      const label = String(item.label ?? idx + 1);
      ctx.font = 'bold 18px system-ui, sans-serif';
      const tw = Math.max(24, ctx.measureText(label).width + 14);
      ctx.fillStyle = 'rgba(46, 27, 82, 0.9)';
      ctx.fillRect(gx + 6, gy + 6, tw, 26);
      ctx.fillStyle = '#FFFFFF';
      ctx.textBaseline = 'middle';
      ctx.fillText(label, gx + 13, gy + 19);
    });

    return canvas.toDataURL('image/jpeg', 0.72).split(',')[1];
  }

  // ---------------------------------------------------------------------------
  // 2. CLIENT CORE CHECK (stitched 3x3 cover grids instead of 30 loose images)
  // ---------------------------------------------------------------------------
  window.readClientCore = async function (posts, own) {
    const a = currentAudit;
    const t = a.targetProfile;
    const when = (p) => +new Date(p.timestamp || p.takenAt || 0) || 0;
    const list = [...(posts || [])]
      .sort((x, y) => when(y) - when(x))
      .slice(0, 27)
      .map((p) => ({
        caption: oneLine(p.caption, 160),
        url: p.url || p.postUrl || '',
        cover: coverOf(p),
        views: Number(p.videoPlayCount ?? p.playCount ?? p.videoViewCount ?? 0),
      }));
    if (list.length < 3 || !settings.geminiKey) return null;

    const say = (x) => {
      const e = document.getElementById('scan-console-sub');
      if (e) e.textContent = x;
    };
    say('Looking at the covers of their posts');
    const keys = await getCovers(list.map((p) => p.cover));
    list.forEach((p, i) => { p.key = keys[i]; });

    const parts = [{
      text: `You find the core of an Instagram account: the one thing this account really makes again and again.
ACCOUNT: @${t.username}, name "${t.fullName || ''}"
You get ${list.length} posts. Their cover pictures are stitched into numbered 3x3 grids below (the number in the top-left corner of each tile matches the POST number). LOOK at the pictures: captions are often vague ("wait for the end") and must never decide alone.

Put EVERY post into exactly one group. Posts belong together only when the same thing happens on screen. Be exact ("draws a stranger live on the street"), never broad ("art", "fitness"). Do not split one activity into many small groups because of place, outfit or person.
For each group give its kind: content (what they normally make), festival (wishes, days), ad (paid promotion, selling), personal (one-off life posts), other.
Return JSON:
{
  "groups": [{"kind": "content | festival | ad | personal | other", "posts": [1, 2], "what": "what happens on screen, under 12 words", "made": "how it is made: place, camera, structure, ending, under 14 words", "why": "why people watch it, under 12 words", "line": "one simple sentence, under 18 words, that starts with a verb and says what they make"}],
  "audience": "who watches, under 10 words",
  "language": "spoken or written language of the posts, or No words needed"
}
Use only what you see. If you are not sure about a post, put it in a group of kind other.`
    }];

    // Text index of all posts
    parts.push({
      text: list.map((p, i) => `POST ${i + 1}${p.views ? ` (${p.views} views)` : ''}: ${p.caption || '(no caption)'}${p.key ? '' : ' [no cover]'}`).join('\n')
    });

    // Stitch covers in batches of 9 -> max 3 images instead of 27
    for (let i = 0; i < list.length; i += 9) {
      const chunk = list.slice(i, i + 9)
        .map((p, j) => ({ key: p.key, label: i + j + 1 }))
        .filter((x) => x.key);
      if (!chunk.length) continue;
      const b64 = await stitchGrid(chunk, 3, 220);
      if (b64) {
        parts.push({ text: `Cover grid for POSTS ${chunk.map((c) => c.label).join(', ')}:` });
        parts.push({ inlineData: { mimeType: 'image/jpeg', data: b64 } });
      }
    }

    const d = await callGeminiAPI(parts);
    const used = new Set();
    const groups = (Array.isArray(d?.groups) ? d.groups : []).map((g) => ({
      kind: String(g.kind || 'other').toLowerCase().trim(),
      what: oneLine(g.what, 110),
      made: oneLine(g.made, 130),
      why: oneLine(g.why, 110),
      line: oneLine(g.line, 120),
      ids: (Array.isArray(g.posts) ? g.posts : [])
        .map((n) => Number(n) - 1)
        .filter((n) => list[n] && !used.has(n) && used.add(n)),
    })).filter((g) => g.ids.length);

    const main = groups
      .filter((g) => g.kind === 'content' && (g.line || g.what))
      .sort((x, y) => y.ids.length - x.ids.length)[0];
    if (!main) return null;

    const mid = (ids) => Math.round(getMedian(ids.map((n) => list[n].views).filter((v) => v > 0)) || 0);
    const core = {
      line: main.line || main.what,
      what: main.what,
      made: main.made,
      why: main.why,
      audience: oneLine(d.audience, 90),
      language: oneLine(d.language, 40),
      hit: main.ids.length,
      n: list.length,
      covers: list.filter((p) => p.key).length,
      videos: 0,
      ok: false,
      at: Date.now(),
      side: groups.filter((g) => g !== main).map((g) => ({ kind: g.kind, what: g.what, n: g.ids.length })).sort((x, y) => y.n - x.n).slice(0, 5),
      views: mid(main.ids),
      otherViews: mid(list.map((_, i) => i).filter((i) => !main.ids.includes(i))),
      pv: [...main.ids].sort((x, y) => list[y].views - list[x].views).map((i) => list[i].key).filter(Boolean).slice(0, 6),
    };

    const codes = main.ids.map((i) => reelShortcode(list[i].url));
    const typical = (own || [])
      .filter((r) => r.videoUrl && codes.includes(reelShortcode(r.postUrl)))
      .sort((x, y) => Math.abs(x.plays - core.views) - Math.abs(y.plays - core.views))
      .slice(0, 5);
    const clips = [];
    let size = 0;
    if (typical.length) say('Watching a few typical Reels');
    for (const r of typical) {
      if (clips.length === 2) break; // 2 representative clips is plenty and half the payload
      try {
        const b = await downloadVideoBlob(null, r);
        if (size + b.size > 13 * 1024 * 1024) continue;
        size += b.size;
        clips.push({ inlineData: { mimeType: b.type || 'video/mp4', data: await blobToBase64Safe(b) } });
      } catch (e) {
        if (e.message === 'CANCELLED') throw e;
      }
    }
    if (clips.length) {
      try {
        const v = await callGeminiAPI([
          {
            text: `These are ${clips.length} typical Reels of @${t.username}. From the covers we think the account does this: "${core.line}" (made: ${core.made}; why people watch: ${core.why}).
Watch them and correct this where the videos show something else. Keep what is right.
Return JSON: {"line": "one simple sentence, under 18 words, starts with a verb", "what": "what happens on screen, under 12 words", "made": "place, camera, structure, ending, under 14 words", "why": "why people watch, under 12 words", "language": "language spoken or written in the videos, or No words needed"}`
          },
          ...clips,
        ]);
        core.line = oneLine(v?.line, 120) || core.line;
        ['what', 'made', 'why', 'language'].forEach((k) => { core[k] = oneLine(v?.[k], 130) || core[k]; });
        core.videos = clips.length;
      } catch (e) {
        if (e.message === 'CANCELLED') throw e;
      }
    }
    return core;
  };

  // ---------------------------------------------------------------------------
  // 3. 2-STAGE PEER SCORING: Fast text triage first, stitched grid vision second
  //    Concurrency kept at 3 so Gemini free/Tier-1 keys don't hit 429 walls.
  // ---------------------------------------------------------------------------
  const V2_CORE_AT_ONCE = 3;
  const V2_CORE_BATCH = 4;

  window.scorePeersByCore = async function (list, dna) {
    const a = currentAudit;
    const k = a.core;
    const out = {};
    if (!list.length) return null;

    // Stage A: Fast text triage (drops clear mismatches before fetching cover images)
    let finalists = list;
    if (list.length > 6) {
      const sub = document.getElementById('scan-console-sub');
      if (sub) sub.textContent = `Quick text check on ${list.length} profiles before loading pictures...`;
      finalists = [];
      for (let i = 0; i < list.length; i += 25) {
        const chunk = list.slice(i, i + 25);
        const triageRows = chunk.map((p) => ({
          u: p.username,
          name: p.fullName || '',
          cat: p.category || '',
          bio: oneLine(p.bio, 180),
          caps: p.posts.slice(0, 5).map((x) => oneLine(x.caption, 90)).filter(Boolean),
        }));
        try {
          const tri = await callGeminiAPI([{
            text: `Fast triage: filter out CLEAR mismatches before we check post covers.
CLIENT CORE: ${k.line}
Language/Region: ${k.language || dna.language} / ${dna.region}. Kind: ${dna.kind}.
For each account answer keep ("yes" or "unsure" — keep whenever captions are short/ambiguous) or drop ("clearly wrong niche, wrong skill, shop/repost page, or clearly wrong region/language").
ACCOUNTS: ${JSON.stringify(triageRows)}
Return JSON: {"results":[{"u":"...","keep":true,"why":"max 10 words"}]}`
          }], 2, { timeoutMs: 45000 });
          const resList = Array.isArray(tri?.results) ? tri.results : [];
          const map = new Map(resList.map((r) => [String(r.u || '').toLowerCase().replace(/^@/, ''), r]));
          chunk.forEach((p) => {
            const verdict = map.get(p.username);
            if (verdict && verdict.keep === false) {
              out[p.username] = {
                niche: 0, lang: 0, format: 0, why: 0, hit: 0, n: p.posts.length || 1,
                total: 0, does: '', reason: oneLine(verdict.why, 120) || 'Filtered in quick text check',
                country: 'unknown', countryClue: '', work: 'different', sameLang: true, seen: 0, pv: [],
              };
            } else {
              finalists.push(p);
            }
          });
        } catch (e) {
          if (e.message === 'CANCELLED') throw e;
          finalists.push(...chunk); // If triage fails, keep all for visual check
        }
      }
    }

    if (!finalists.length) return Object.keys(out).length ? out : null;

    // Stage B: Visual grid scoring only on finalists (1 stitched grid per profile)
    const batches = [];
    for (let i = 0; i < finalists.length; i += V2_CORE_BATCH) batches.push(finalists.slice(i, i + V2_CORE_BATCH));

    const one = async (group) => {
      const rows = group.map((p) => ({
        p,
        posts: [
          ...p.posts.filter((x) => x.caption || x.cover).slice(0, 9),
          ...(p.proof || []).filter((x) => !p.posts.slice(0, 9).some((y) => y.caption === x.caption)).slice(0, 2),
        ].slice(0, 9),
      }));

      await getCovers(rows.flatMap((r) => r.posts.map((x) => x.cover)));
      const has = (x) => (THUMB.has(coverKey(x.cover)) ? coverKey(x.cover) : '');

      const parts = [{
        text: `You check, post by post, whether Instagram accounts make the same thing as a client.
CLIENT CORE: ${k.line}
${k.manual ? 'The team wrote this core line. If a detail below disagrees with it, the core line wins.\n' : ''}On screen: ${k.what}. How it is made: ${k.made}. Why people watch: ${k.why}. Audience: ${k.audience || dna.audience}. Language: ${k.language || dna.language}. Region: ${dna.region}.
${dna.kind === 'brand' ? 'The client is a BRAND: only brands selling the same kind of product are right_kind "yes".' : 'The client is a CREATOR: right_kind is "yes" for a person making content (they may also sell courses or take orders) and "no" for shops, companies, repost, fan, news, mood, quote and aesthetic pages.'}

Each account below has its captions and ONE stitched cover grid where each tile has its post number (1, 2, 3...) in the top-left corner.
For EVERY post answer same: "yes" only when the same main activity happens in it, "no" when something else happens, "unclear" when neither the picture nor the caption shows it. Pictures decide over captions.
same_skill: does the account itself do the client's own skill? "no" when it does another job in the same setting (a photographer is "no" for a sketch artist). When same_skill is "no", every post is "no".
Then for the account, 0 to 25 each: style (made the same way), why (watched for the same reason), audience (same viewers).
same_language: "no" if it mainly speaks/writes a different regional language than the client's viewers. English captions alone are not "no".
country: "India", "other" or "unknown". Follower count never matters.
Return JSON: {"results":[{"username":"...","posts":[{"n":1,"same":"yes | no | unclear"}],"does":"what this account mostly makes, under 10 words","right_kind":"yes | no","same_skill":"yes | no","style":0,"why":0,"audience":0,"same_language":"yes | no","country":"India | other | unknown","country_clue":"max 8 words","reason":"max 14 words"}]}`
      }];

      for (const { p, posts } of rows) {
        const capText = posts.map((x, idx) => `  ${idx + 1}. ${oneLine(x.caption, 100) || '(no caption)'}${has(x) ? '' : ' [no picture]'}`).join('\n');
        parts.push({ text: `ACCOUNT ${p.username} | name: ${p.fullName || ''} | category: ${p.category || ''} | bio: ${oneLine(p.bio, 180)}\nPOSTS:\n${capText}` });
        const gridItems = posts.map((x, idx) => ({ key: has(x), label: idx + 1 })).filter((it) => it.key);
        if (gridItems.length) {
          const gridB64 = await stitchGrid(gridItems, 3, 200);
          if (gridB64) parts.push({ inlineData: { mimeType: 'image/jpeg', data: gridB64 } });
        }
      }

      const res = await callGeminiAPI(parts, 3, { until: Date.now() + CORE_WAIT_MS, eachMs: 65000 });
      const got = Array.isArray(res) ? res : (Array.isArray(res?.results) ? res.results : (Object.values(res || {}).find((v) => Array.isArray(v)) || []));
      got.forEach((x) => {
        const u = String(x?.username || '').toLowerCase().trim().replace(/^@/, '');
        const r = rows.find((y) => y.p.username === u);
        if (!r || !Array.isArray(x.posts)) return;
        const yes = new Set(x.posts.filter((y) => /^\s*yes/i.test(String(y?.same))).map((y) => Number(y.n)).filter((n) => r.posts[n - 1]));
        const n = r.posts.length;
        const hit = yes.size;
        const share = n ? hit / n : 0;
        const c = (v) => Math.max(0, Math.min(25, Math.round(Number(v) || 0)));
        const style = c(x.style), why = c(x.why), aud = c(x.audience);
        const right = !/^\s*no/i.test(String(x.right_kind || '')) && !/^\s*no/i.test(String(x.same_skill || ''));
        out[u] = {
          niche: Math.round(share * 25),
          lang: aud,
          format: style,
          why,
          hit,
          n,
          total: Math.round(60 * share + 40 * ((style + why + aud) / 75)),
          does: oneLine(x.does, 80),
          reason: oneLine(x.reason, 140),
          country: /india/i.test(String(x.country || '')) ? 'india' : /other/i.test(String(x.country || '')) ? 'other' : 'unknown',
          countryClue: oneLine(x.country_clue, 60),
          work: !right ? 'different' : hit < Math.min(CORE_NEAR, n) || !hit ? 'field' : share < CORE_SHARE || n < CORE_MIN_POSTS ? 'close' : 'same',
          sameLang: !/^\s*no/i.test(String(x.same_language || '')),
          seen: r.posts.filter(has).length,
          pv: [...r.posts.filter((_, i) => yes.has(i + 1)), ...r.posts.filter((_, i) => !yes.has(i + 1))].map(has).filter(Boolean).slice(0, 3),
        };
      });
    };

    let stop = null;
    for (let i = 0; i < batches.length && !stop; i += V2_CORE_AT_ONCE) {
      if (a.searchEnd && Date.now() > a.searchEnd) break;
      const sub = document.getElementById('scan-console-sub');
      if (sub) sub.textContent = `Checking post grids: ${Math.min(i * V2_CORE_BATCH, finalists.length)} of ${finalists.length} finalists done...`;
      let failed = 0;
      const now = batches.slice(i, i + V2_CORE_AT_ONCE);
      await Promise.all(now.map((g) => one(g).catch((e) => {
        failed++;
        if (e.message === 'CANCELLED') stop = e;
        else a.peerDiscovery.aiError = e.message;
      })));
      if (failed === now.length) break;
    }
    if (stop) throw stop;
    return Object.keys(out).length ? out : null;
  };

  // ---------------------------------------------------------------------------
  // 4. SMARTER PEER DISCOVERY FUNNEL
  //    Order: Graph -> 2nd-Hop Graph -> Direct Reels Search -> Google (last resort)
  //    Opens max 40 profiles (down from 100) and stops early once target is met.
  // ---------------------------------------------------------------------------
  const V2_OPEN_MAX = 40;

  window.discoverPeersInner = async function (onStage = () => {}, opts = {}) {
    const a = currentAudit;
    const t = a.targetProfile;
    const extend = Boolean(opts.extend && a.peerDiscovery && a.peerDiscovery.v === 3);
    const focus = opts.focus || '';
    const wantIndia = /india/i.test(String(settings.peerCountry ?? 'India'));
    const blocked = new Set(settings.peerBlocklist?.[t.username] || []);
    if (!extend || !a.peerPool) {
      a.peerDiscovery = { v: 3, checked: 0, costUsd: 0, costTag: a.costTag || '', reasons: {}, seeds: [], opened: [], phrasesUsed: [] };
      a.peerPool = [];
      a.peerWaiting = [];
    }
    const r = a.peerDiscovery;
    a.clientPostLines = a.clientPostLines?.length ? a.clientPostLines : (a.clientBrief?.postLines || []);
    a.askNo = {};
    a.searchEnd = Date.now() + SEARCH_MAX_MS;
    const late = () => Date.now() > a.searchEnd;
    const noMoney = (e) => /credit limit/i.test(String(e?.message || e || ''));
    const wasDown = Boolean(r.geminiDown);
    let freeCheck = false; // this press only finishes the AI check of creators that are already read: no Apify cost
    Object.assign(r, { moneyOut: false, openError: '', tell: false, note: '', aiError: '' });
    r.phrasesUsed = r.phrasesUsed || [];

    const pool = a.peerPool;
    const count = (k, n = 1) => { r.reasons[k] = (r.reasons[k] || 0) + n; };
    const taken = new Set([t.username, ...a.peers.map((p) => p.username), ...pool.map((c) => c.username)]);
    const skip = (h) => taken.has(h) || blocked.has(h) || r.opened.includes(h);

    onStage('Understanding the client from their posts');
    const dna = await buildSeedDna(a, Boolean(a.seedDnaStale));
    a.seedDnaStale = false;
    a.costPhase = 'peers';
    const band = dnaBand(t.followersCount);
    r.range = band;
    const filter = (p) => hardFilterPeer(p, band, wantIndia, dna.kind);
    for (let i = pool.length - 1; i >= 0; i--) {
      if (['spare', 'near'].includes(pool[i].status) && pool[i].followers < band.min) pool.splice(i, 1);
    }

    let later = [];
    const candidates = new Map();
    const uniq = (x, y) => [...new Set([...(x || []), ...(y || [])])];
    const keep = (p, extra = {}) => {
      if (!p.username || skip(p.username)) return;
      const o = candidates.get(p.username);
      candidates.set(p.username, !o ? { hits: 0, phrases: [], ...p, ...extra } : {
        ...o, ...extra,
        fullName: o.fullName || p.fullName,
        bio: o.bio || p.bio,
        category: o.category || p.category,
        followers: o.followers || p.followers,
        postsCount: o.postsCount ?? p.postsCount,
        private: o.private || p.private,
        real: o.real || p.real,
        sim: Math.max(o.sim || 0, p.sim || 0),
        hasReels: o.hasReels || p.hasReels,
        views: o.views || p.views,
        posts: p.real || p.posts.length > o.posts.length ? p.posts : o.posts,
        lastPostAt: Math.max(o.lastPostAt || 0, p.lastPostAt || 0),
        seeds: uniq(o.seeds, p.seeds),
        overlap: Math.max(o.overlap, p.overlap),
        listRank: Math.min(o.listRank, p.listRank),
        phrases: uniq(o.phrases, p.phrases),
        hits: Math.max(o.hits || 0, p.hits || 0),
      });
    };

    // Free bonus: seed collaborators tagged on client's own posts
    (a.targetCollabs || []).forEach((u) => keep({ username: u, from: 'collab', collab: true, posts: [], seeds: [t.username], overlap: 1, listRank: 10 }));

    const plain = (s) => String(s).replace(/[!?.,:;\-+=*&%$#@/\\~^|<>()[\]{}"'`]+/g, ' ').replace(/\s+/g, ' ').trim();

    const relatedRun = async (seeds, minSeedOverlap = 1, hop = false) => {
      seeds = seeds.filter(Boolean);
      if (!seeds.length) return 0;
      onStage(`Reading Instagram's suggested accounts for ${seeds.slice(0, 3).map((s) => '@' + s).join(', ')}`);
      r.seeds = uniq(r.seeds, seeds);
      const each = hop ? 30 : 45;
      const add = (rows) => rows.forEach((x) => {
        const p = normalizePeerRow(x, hop ? 'hop' : 'similar');
        p.real = p.followers > 0 && p.posts.filter((y) => y.caption).length >= 3;
        keep(p);
      });
      try {
        const items = await runApifyAsync(SIMILAR_ACTOR, {
          usernames: seeds, mode: 'related', maxDepth: 1, maxResultsPerProfile: each, maxResults: each * seeds.length,
          includeStats: true, includeDetails: true, includeReels: true, includeLatestPosts: true, taggedNetworkFallback: true,
          minFollowers: band.min, minPosts: 15, lastReelDays: 60, isPrivate: 'no', sortBy: 'instagram',
        }, updateScanConsoleMetrics, 210000, true);
        r.costUsd += (items || []).length * SIMILAR_RATE;
        const rows = (items || []).filter((x) => x && x.username && !x.noResults);
        if (rows.length) { r.relatedError = ''; add(rows); return rows.length; }
      } catch (e) {
        if (e.message === 'CANCELLED' || /token|credit limit/i.test(e.message)) throw e;
        r.relatedError = e.message;
      }
      try {
        const items = await runApifyAsync(RELATED_ACTOR, {
          usernames: seeds, maxRelatedPerAccount: each, maxRelatedPerSeed: each, expansionDepth: 1,
          includeDetails: true, includeRecentPosts: true, includePrivate: false, deduplicateAccounts: true,
          minSeedOverlap, minFollowers: band.min, activeWithinDays: 60,
          excludeUsernames: [...taken, ...blocked, ...r.opened].slice(0, 5000), maxRunSeconds: 200,
        }, updateScanConsoleMetrics, DISCOVERY_MAX_WAIT_MS + 120000);
        const rows = (items || []).filter((x) => x && x.username && !x.isSeed);
        r.costUsd += RELATED_RATES.start + rows.length * RELATED_RATES.row;
        r.relatedError = '';
        add(rows);
        return rows.length;
      } catch (e) {
        if (e.message === 'CANCELLED') throw e;
        r.relatedError = e.message;
        return 0;
      }
    };

    const reelsRun = async (phrases) => {
      phrases = phrases.map(plain).filter((x) => x && !r.phrasesUsed.includes(x)).slice(0, REEL_PHRASES);
      if (!phrases.length) return 0;
      onStage(`Finding creators making Reels about "${phrases.slice(0, 3).join('", "')}"`);
      r.phrasesUsed = uniq(r.phrasesUsed, phrases);
      const by = new Map();
      const read = (items) => (items || []).forEach((x) => {
        const u = String(x?.authorUsername || x?.ownerUsername || x?.username || '').toLowerCase();
        if (!u) return;
        const o = by.get(u) || { username: u, name: '', followers: 0, private: false, caps: [], phrases: [], hits: 0 };
        o.name = o.name || x.authorFullName || x.ownerFullName || '';
        o.followers = o.followers || Number(x.authorFollowers || 0);
        o.private = o.private || Boolean(x.authorIsPrivate);
        o.hits += 1;
        o.caps.push([x.caption || '', x.locationName || ''].filter(Boolean).join(' | '));
        const k = x.keyword || x.searchTerm || '';
        if (k) o.phrases = uniq(o.phrases, [String(k).toLowerCase()]);
        by.set(u, o);
      });
      try {
        const items = (await runApifyAsync(REELS_SEARCH_ACTOR, {
          keywords: phrases, maxResultsPerKeyword: REELS_PER_PHRASE, maxResults: REELS_PER_PHRASE * phrases.length,
          sortBy: 'relevance', includeRelatedTopics: true, requireKeywordMatch: true, searchCreatorReels: false,
          includeDetails: true, includeVideoUrl: false, maxAgeDays: 180, outputFormat: 'native',
        }, updateScanConsoleMetrics, 180000, true) || []).filter((x) => x && !x.error);
        r.costUsd += items.length * REELS_SEARCH_RATE;
        read(items);
      } catch (e) {
        if (e.message === 'CANCELLED') throw e;
        r.reelsError = e.message;
      }
      if (by.size >= 6) r.reelsError = '';
      r.reelPeople = (r.reelPeople || 0) + by.size;
      by.forEach((o) => {
        const p = normalizePeerRow({ username: o.username, fullName: o.name, followersCount: o.followers, isPrivate: o.private }, 'reels');
        p.posts = o.caps.filter(Boolean).slice(0, 5).map((caption) => ({ caption, timestamp: null, type: 'Video' }));
        p.phrases = o.phrases; p.hits = o.hits;
        keep(p);
      });
      return by.size;
    };

    const googleRun = async (words) => {
      if (!words.length) return 0;
      onStage(`Searching Google in ${words.length} ways`);
      const names = new Set();
      const input = (list, n) => ({ queries: list.map((w) => `site:instagram.com ${w}`).join('\n'), maxPagesPerQuery: n, ...(wantIndia ? { countryCode: 'in' } : {}), languageCode: 'en' });
      const read = (rows) => (rows || []).filter((x) => x && Array.isArray(x.organicResults) && x.organicResults.length);
      try {
        const pages = read(await runApifyAsync(GOOGLE_ACTOR, input(words, GOOGLE_PAGES), updateScanConsoleMetrics, DISCOVERY_MAX_WAIT_MS, true));
        r.costUsd += pages.length * GOOGLE_RATE;
        r.googleSearched = true;
        r.googleWords = uniq(r.googleWords, words);
        const found = pages.flatMap((page) => {
          const w = String(page.searchQuery?.term || page.input || '').replace(/site:\S+/, '').trim();
          return page.organicResults.map((x, i) => ({ g: readGoogleResult(x), w, rank: (Number(page.searchQuery?.page || 1) - 1) * 10 + i + 1 })).filter((x) => x.g);
        });
        const codes = [...new Set(found.filter((x) => x.g.code && !x.g.username).map((x) => x.g.code))].slice(0, 120);
        const owner = new Map();
        if (codes.length) {
          const rows = (await runApifyAsync(LOW_COST.posts, { directUrls: codes.map((c) => `https://www.instagram.com/reel/${c}/`), resultsType: 'posts', resultsLimit: 1 }, updateScanConsoleMetrics, 120000, true) || []).filter((x) => x && x.ownerUsername && x.shortCode);
          r.costUsd += rows.length * REEL_OWNER_RATE;
          rows.forEach((x) => owner.set(x.shortCode, x));
        }
        found.forEach(({ g, w, rank }) => {
          const o = owner.get(g.code);
          const u = g.username || String(o?.ownerUsername || '').toLowerCase();
          if (!u) return;
          names.add(u);
          const p = normalizePeerRow({ username: u, fullName: o?.ownerFullName || (g.post ? '' : g.name), followersCount: g.followers, biography: g.post ? '' : g.text }, 'google');
          p.listRank = rank;
          const caption = o?.caption || (g.post ? g.text : '');
          if (caption) p.posts = [{ caption, timestamp: null, type: 'Video' }];
          keep(p, { googled: uniq(candidates.get(u)?.googled, w ? [w] : []) });
        });
      } catch (e) {
        if (e.message === 'CANCELLED') throw e;
        r.googleError = e.message;
      }
      r.googleFound = (r.googleFound || 0) + names.size;
      return names.size;
    };

    const guess = (p) => (p.hits || 0) * 2 + (p.phrases || []).length * 3 + p.seeds.length * 4 + p.overlap * 2 + (p.collab ? 3 : 0) + (p.googled || []).length * 3 + (p.followers && !sizeStep(p.followers) ? 3 : 0) + (p.sim || 0) / 10 - Math.min(p.listRank, 50) / 25;

    const round = async () => {
      const show = (p, v, why = '') => { try { window.peerFeed?.(p.username, v, why); } catch (_) {} };
      const drop = (p, why) => { if (why !== 'not_close') show(p, 'no', why); count(why); r.checked += 1; r.opened.push(p.username); candidates.delete(p.username); };
      for (const p of [...candidates.values()]) { const v = filter(p); if (v !== 'ok') drop(p, v); }
      const all = [...candidates.values()].sort((x, y) => guess(y) - guess(x));
      if (!all.length) return;

      const batchLimit = Math.min(V2_OPEN_MAX, all.length);
      const chosen = all.length > batchLimit ? await shortlistPeers(all.slice(0, 90), dna, batchLimit) : all;
      const open = chosen.filter((p) => !p.real || !p.followers);
      if (open.length) {
        onStage(`Opening ${open.length} profiles to read their real posts`);
        try {
          const names = open.map((p) => p.username);
          const { rows: items } = await readLowCost('profiles', names, 0, updateScanConsoleMetrics, 180000, 0);
          r.costUsd += (items?.length || 0) * DISCOVERY_RATES.profile;
          const byName = new Map((items || []).filter((x) => x && x.username).map((x) => [String(x.username).toLowerCase(), x]));
          open.forEach((p) => {
            const x = byName.get(p.username);
            if (!x) { if (byName.size && p.missed) drop(p, 'not_found'); p.missed = true; return; }
            const n = normalizePeerRow(x, p.from);
            Object.assign(p, { fullName: n.fullName || p.fullName, bio: n.bio, category: n.category, followers: n.followers || p.followers, postsCount: n.postsCount, private: n.private, lastPostAt: n.lastPostAt, posts: n.posts.length ? n.posts : p.posts, real: true });
          });
        } catch (e) {
          if (e.message === 'CANCELLED') throw e;
          r.openError = e.message;
          if (noMoney(e)) r.moneyOut = true;
        }
      }

      const passed = [];
      chosen.forEach((p) => {
        if (!candidates.has(p.username)) return;
        const v = filter(p);
        if (v !== 'ok') { drop(p, v); return; }
        if (!p.followers || !p.posts.length) { later.push(p); candidates.delete(p.username); return; }
        passed.push(p);
      });
      if (!passed.length) return;

      onStage(`Comparing ${passed.length} profiles with your client`);
      let scores = settings.geminiKey ? await scorePeersWithGemini(passed, dna) : null;
      // The AI was busy: wait a little and ask again, so nobody who is already read is lost
      for (const sec of freeCheck ? [20] : [30, 75]) {
        const open = passed.filter((p) => !scores?.[p.username]);
        if (!settings.geminiKey || !open.length || late() || /daily limit/i.test(r.aiError || '')) break;
        onStage(`The AI is busy. We ask again in ${sec} seconds`);
        await aiWait(sec * 1000);
        onStage(`Comparing ${open.length} profiles with your client`);
        scores = { ...(scores || {}), ...((await scorePeersWithGemini(open, dna)) || {}) };
      }
      const left = (settings.geminiKey ? passed.filter((p) => !scores?.[p.username]) : []).map((p) => ({ ...p, real: true }));
      a.peerUnchecked = [...(a.peerUnchecked || []), ...left];
      left.forEach((p) => candidates.delete(p.username));

      if (a.core) Object.values(scores || {}).forEach((s) => { r.coreSeen = (r.coreSeen || 0) + (s.seen || 0); r.corePosts = (r.corePosts || 0) + (s.n || 0); });
      r.aiChecked = (r.aiChecked || 0) + (scores ? Object.keys(scores).length : 0);
      r.geminiDown = !scores || !Object.keys(scores).length;

      for (const p of passed) {
        if (settings.geminiKey && !scores?.[p.username]) continue;
        r.checked += 1;
        r.opened.push(p.username);
        candidates.delete(p.username);
        const s = scores?.[p.username] || null;
        const nameBio = `${p.bio} ${p.fullName}`;
        const clue = INDIA_HINT.test(`${nameBio} ${p.category} ${p.posts.map((x) => x.caption).join(' ')}`);
        const abroad = FOREIGN_HINT.test(nameBio) && !INDIA_HINT.test(nameBio);
        if (wantIndia && (s?.country === 'other' || (abroad && s?.country !== 'india'))) { count('not_country'); show(p, 'no', 'not_country'); continue; }
        if (s && ((s.n == null && s.total < NEAR_KEEP) || s.work === 'different')) { count('low_score'); show(p, 'no', 'low_score'); continue; }
        const far = FOREIGN_HINT.test(`${nameBio} ${p.category} ${p.posts.map((x) => x.caption).join(' ')}`) && !clue; // another country is named and India nowhere
        const unsure = wantIndia && ((s?.country !== 'india' && !clue) || far);
        const other = [
          s?.work === 'field' ? 'Same field, different Reel style' : s?.work === 'close' ? (s.n == null ? 'Similar format, different work' : `Only ${s.hit} of ${s.n} posts match`) : '',
          s && !s.sameLang ? 'Different language' : '',
        ].filter(Boolean).join(', ');
        const near = unsure || Boolean(other) || (s ? s.n == null && s.total < SCORE_KEEP : !r.geminiDown);
        if (near) count(s ? 'near' : 'not_scored');
        show(p, near ? 'close' : 'yes');

        pool.push({
          username: p.username, followers: p.followers, bio: p.bio.slice(0, 160),
          source: p.collab ? 'collab' : p.from,
          overlap: Math.max(p.overlap, p.seeds.length), foundUnder: p.seeds.slice(0, 5), tags: [],
          collab: Boolean(p.collab), google: Boolean(p.googled?.length), googled: (p.googled || []).slice(0, 3),
          phrases: (p.phrases || []).slice(0, 4), hits: p.hits || 0,
          caps: p.posts.slice(0, 3).map((x) => oneLine(x.caption, 80)),
          medianViews: p.views || Math.round(getMedian(p.posts.map((x) => Number(x.videoPlayCount || 0)).filter((v) => v > 0)) || 0),
          aiMatch: s ? 'yes' : '',
          aiReason: [other, unsure ? 'Check region' : '', s ? s.reason : 'Not AI-scored', s?.country === 'india' && s?.countryClue ? `India: ${s.countryClue}` : ''].filter(Boolean).join(' • '),
          aiScore: s, related: [], recentReels: null, activePass: true,
          rank: (s ? s.total * 10 : 400) + guess(p) * 3,
          status: near ? 'near' : 'spare',
        });
        taken.add(p.username);
      }
    };

    try {
      later = [];
      const mine = a.peers.filter((p) => p.source === 'manual' && !(r.seeds || []).includes(p.username)).map((p) => p.username);
      const unchecked = (a.peerUnchecked || []).filter((p) => !skip(p.username));
      unchecked.forEach((p) => candidates.set(p.username, p));
      a.peerUnchecked = [];
      freeCheck = extend && !focus && unchecked.length > 0;
      if (extend && !freeCheck && wasDown && settings.geminiKey) {
        // The AI did not answer last time. Without it a paid search brings nothing, so ask one small free question first
        onStage('Checking if the AI is awake');
        try { await callGeminiAPI([{ text: 'Return JSON: {"ok":true}' }], 1, { timeoutMs: 25000 }); } catch (e) {
          if (e.message === 'CANCELLED') throw e;
          r.tell = true;
          r.note = 'The AI is busy right now, so we did not search. Nothing was spent. Try again in a few minutes.';
          return r;
        }
      }

      const goodBefore = pool.filter((c) => c.status === 'spare').length;
      const good = () => pool.filter((c) => c.status === 'spare').length - goodBefore;
      const goal = Number(a.desiredPeers || 10) + 4;
      const enough = Number(a.desiredPeers || 10);
      const on = () => !focus && !freeCheck && !r.geminiDown && !r.moneyOut && !late();

      if (freeCheck) {
        await round();
      } else if (focus) {
        await relatedRun([focus], 1, true);
        await round();
      } else if (!extend) {
        // Tier 1: Related profiles graph (client + manual seeds)
        await relatedRun([t.username, ...mine]);
        await round();

        // Tier 2: 2nd-hop graph on best Tier 1 winners (only if short)
        if (on() && good() < enough) {
          const bestSeeds = pool
            .filter((c) => (c.status === 'spare' || c.status === 'picked') && !(r.seeds || []).includes(c.username))
            .sort((x, y) => y.rank - x.rank)
            .slice(0, 4)
            .map((c) => c.username);
          const fallbackSeeds = (a.targetRelated || []).filter((h) => !(r.seeds || []).includes(h) && !blocked.has(h)).slice(0, 4);
          const seeds2 = bestSeeds.length ? bestSeeds : fallbackSeeds;
          if (seeds2.length) {
            await relatedRun(seeds2, 1, true);
            await round();
          }
        }

        // Tier 3: Direct Instagram Reels keyword search (only if still short)
        if (on() && good() < enough) {
          await reelsRun(dna.phrases || []);
          await round();
        }

        // Tier 4: Google Search fallback (ONLY if Tiers 1-3 still didn't reach target)
        if (on() && good() < Math.min(5, enough) && !r.googleSearched) {
          const words = await googleWords(a, dna, r.googleWords || []);
          if (words.length && await askSpend('google', `Only ${good()} good creators so far. Shall we also search Google in ${words.length} ways?`, words.length * GOOGLE_PAGES * GOOGLE_RATE)) {
            await googleRun(words);
            await round();
          }
        }
      } else {
        // "Find more creators": use newly added manual peers or next Reels phrases first
        if (mine.length) {
          await relatedRun(mine.slice(0, 4), 1, true);
        } else {
          const nextP = await nextPhrases(a, dna);
          if (nextP.length) await reelsRun(nextP);
        }
        await round();
        if (on() && good() < 3 && !r.googleSearched) {
          const words = await googleWords(a, dna, r.googleWords || []);
          if (words.length && await askSpend('google', `Still few good creators. Shall we also search Google in ${words.length} ways?`, words.length * GOOGLE_PAGES * GOOGLE_RATE)) {
            await googleRun(words);
            await round();
          }
        }
      }

      if (on() && good() < goal && candidates.size > 0) await round();
    } catch (e) {
      if (!noMoney(e)) throw e;
      r.moneyOut = true;
    } finally {
      a.searchEnd = 0;
      a.peerWaiting = [...candidates.values(), ...later].slice(0, 120);
      const left = (a.peerUnchecked || []).length;
      if (r.moneyOut) {
        r.tell = true;
        r.note = `Your Apify credit is finished, so the search stopped. The creators found so far are here${left ? `, and ${left} more are saved` : ''}. Add credit in Apify or wait until your month starts again, then press Find more creators.`;
      } else if (left) {
        r.tell = true;
      } else if (!r.note && !pool.some((c) => c.status === 'spare' || c.status === 'picked')) {
        const names = { not_country: 'not Indian', not_creator: 'shop, meme or news page', low_score: 'different content', inactive_reels: 'no post in 60 days', inactive: 'too few posts', no_reels: 'no Reels', private: 'private', not_found: 'not found' };
        const why = Object.entries(r.reasons).filter(([k, v]) => v && names[k]).sort((x, y) => y[1] - x[1]).slice(0, 4).map(([k, v]) => `${v} ${names[k]}`).join(', ');
        const nearN = pool.filter((c) => c.status === 'near').length;
        r.note = `${r.checked ? `We checked ${r.checked} creators. None of them matched well enough${why ? ` (${why})` : ''}.` : 'The search brought no creators this time.'}${nearN ? ` ${nearN} are in the Close list.` : ''} Add 1 or 2 similar creators you know, then press Find more creators.`;
      }
      fillPeerSlots();
    }
    return r;
  };

  // ---------------------------------------------------------------------------
  // 5. SERIES DEDUPLICATION BEFORE VIDEO WATCHING
  //    Never wastes Apify/Gemini credits watching 4 episodes of the same series.
  // ---------------------------------------------------------------------------
  const origApplyLiveRefilter = window.applyLiveRefilter;
  window.applyLiveRefilter = function (preselectTopN = false) {
    if (!currentAudit) return;
    const minScore = Number(document.getElementById('refilter-score').value);
    const minViews = Number(document.getElementById('refilter-views').value);
    currentAudit.filterSettings = { minOutlierScore: minScore, minViews };

    const source = currentAudit.rawReels?.length ? currentAudit.rawReels : currentAudit.outliers || [];
    const outliers = computeOutliers(source, currentAudit.filterSettings);

    if (preselectTopN || !currentAudit.selectedIds || currentAudit.selectedIds.length === 0) {
      const rawLimit = currentAudit.watchLimit || 5;
      const limit = rawLimit >= 30 ? 8 : rawLimit; // Smart cap of 8 diverse hits when "All" is chosen
      const cleanPool = outliers.filter((o) => isCleanOutlier(o) && !osIsBrand(o));
      const pool = cleanPool.length >= limit ? cleanPool : outliers;

      // Deduplicate series & cap at max 2 Reels per creator for diverse insights
      const sGroups = seriesGroups(pool);
      const seenSeries = new Set();
      const creatorCount = {};
      const picked = [];

      for (const o of pool) {
        if (picked.length >= limit) break;
        const sg = sGroups.find((g) => g.ids.includes(o.id));
        const sKey = sg ? sg.ids[0] : null;
        if (sKey && seenSeries.has(sKey)) continue;
        if ((creatorCount[o.username] || 0) >= 2) continue;

        if (sKey) seenSeries.add(sKey);
        creatorCount[o.username] = (creatorCount[o.username] || 0) + 1;
        picked.push(o.id);
      }
      currentAudit.selectedIds = picked;
    }

    if (typeof origApplyLiveRefilter === 'function') {
      origApplyLiveRefilter(false);
    }
  };

  // ---------------------------------------------------------------------------
  // 6. OBJECTIVE STATISTICAL BASELINE IN LEARNINGS (cuts 200-Reel token bloat)
  // ---------------------------------------------------------------------------
  window.findLearnings = async function () {
    const a = currentAudit;
    if (!a || a._learnBusy) return;
    if (!settings.geminiKey) { showToast('Add your Gemini key in Setup first.', 'error'); return; }
    const outliers = step3AllOutliers().slice(0, 60);
    if (outliers.length < 2) { showToast('At least 2 clean outliers needed. Lower filters in Step 3.', 'error'); return; }

    const normals = learningsBaseline(a, outliers);
    const watched = outliers.filter((o) => a.xrays?.[o.id]?.status === 'ready');
    const series = seriesGroups(outliers, a);

    // Pre-compute quantitative Outlier vs Normal deltas in JS
    const statsOf = (arr) => {
      if (!arr.length) return null;
      const durs = arr.map((r) => Number(r.durationSec || 0)).filter(Boolean);
      const withPlays = arr.filter((r) => r.plays > 0);
      return {
        count: arr.length,
        median_duration_sec: Math.round(getMedian(durs) || 0),
        original_audio_pct: Math.round((arr.filter((r) => r.originalAudio).length / arr.length) * 100),
        median_comments_per_10k: Number((getMedian(withPlays.map((r) => (r.comments / r.plays) * 10000)) || 0).toFixed(1)),
        median_likes_pct: Number((getMedian(withPlays.map((r) => (r.likes / r.plays) * 100)) || 0).toFixed(2)),
      };
    };

    const deltaSummary = {
      outliers: statsOf(outliers),
      normal_baseline: statsOf(normals),
    };

    const toItem = (o) => {
      const x = a.xrays?.[o.id];
      const w = x?.status === 'ready';
      const sg = series.find((g) => g.ids.includes(o.id));
      return {
        id: o.id, creator: '@' + o.username, x_median: o.outlierScore, views: o.plays,
        ...(sg ? { series: `"${sg.phrase}"` } : {}),
        length_sec: o.durationSec || null, original_audio: Boolean(o.originalAudio),
        caption: String(o.caption || '').slice(0, 180), video_watched: w,
        ...(w ? {
          format: x.video_type || '', hook_type: x.hook_type || '', first_frame: x.visual_hook_0_3s || '',
          on_screen_text: x.on_screen_text || '', first_line: x.first_line_english || x.spoken_or_text_hook || '',
          structure: x.structure || '', send_trigger: x.share_trigger_type || '', topic: x.topic || '', why: x.why_it_outperformed || '',
        } : {}),
      };
    };

    const outItems = outliers.map(toItem);
    const normSample = normals.slice(0, 20).map((r) => ({
      id: r.id, creator: '@' + r.username, views: r.plays, length_sec: r.durationSec || null, caption: String(r.caption || '').slice(0, 120),
    }));

    const cmts = [];
    Object.entries(a.comments || {}).forEach(([rid, list]) => {
      if (outliers.some((o) => o.id === rid)) (list || []).forEach((c) => cmts.push({ id: c.id, reel: rid, text: c.text }));
    });

    const b = a.clientBrief;
    const client = [`@${a.targetProfile?.username || ''}`, a.nicheSummary || b?.niche || '', (b?.text || '').slice(0, 350)].filter(Boolean).join(' - ');

    const prompt = `You analyze Instagram outlier Reels vs normal baseline Reels to extract objective, repeatable patterns.
CLIENT: ${client}
QUANTITATIVE STATS (computed from ${outliers.length} outliers vs ${normals.length} normal Reels):
${JSON.stringify(deltaSummary)}

OUTLIERS (${outItems.length}):
${JSON.stringify(outItems)}

SAMPLE NORMAL REELS (${normSample.length}):
${JSON.stringify(normSample)}

COMMENTS (${cmts.length}): ${cmts.length ? JSON.stringify(cmts.slice(0, 400)) : 'none'}

Rules:
1. Extract 3 to 7 specific, repeatable patterns (prefer 3+ outliers from 2+ creators; same series counts as 1 idea).
2. Cite outlier_ids and copy exact 4-12 proof words from each Reel into proof[id].
3. Include plain-English "summary" referencing the real statistical differences above when meaningful.
Return ONLY JSON: {"summary":"...","patterns":[{"name":"max 7 words","what":"...","how":"...","why":"...","client_fit":"...","outlier_ids":["..."],"proof":{"<id>":"exact words"},"normal_ids":["..."]}],"white_space_topics":[{"topic":"...","why":"...","comment_ids":["..."]}],"comment_learnings":[{"type":"Question | Objection | Audience words | What resonated","text":"...","comment_ids":["..."]}]}`;

    a._learnBusy = true;
    try {
      const res = await callIdeasAI(prompt, { maxTokens: 12000 });
      const outMap = new Map(outliers.map((o) => [o.id, o]));
      const normSet = new Set(normals.map((r) => r.id));
      const cmtMap = new Map(cmts.map((c) => [c.id, c]));
      const s = (v, n) => String(v ?? '').trim().slice(0, n);

      const patterns = (Array.isArray(res?.patterns) ? res.patterns : []).map((p) => {
        const ids = [...new Set((Array.isArray(p.outlier_ids) ? p.outlier_ids : []).map(String))].filter((id) => outMap.has(id));
        const nids = [...new Set((Array.isArray(p.normal_ids) ? p.normal_ids : []).map(String))].filter((id) => normSet.has(id));
        return {
          name: s(p.name, 70), what: s(p.what, 240), how: s(p.how, 240), why: s(p.why, 240), client_fit: s(p.client_fit, 240),
          outlier_ids: ids, normal_ids: nids, tagged_ids: [],
          ideas: uniqueIdeas(ids, series), series: [],
          creators: [...new Set(ids.map((id) => outMap.get(id).username))],
          recent: ids.filter((id) => { const d = daysAgo(outMap.get(id).createdAt); return d !== null && d <= 90; }).length,
          old: ids.filter((id) => { const d = daysAgo(outMap.get(id).createdAt); return d !== null && d > 365; }).length,
        };
      }).filter((p) => p.name && p.outlier_ids.length >= 2);

      if (!patterns.length) throw new Error('No shared pattern found across 2+ outliers.');
      a.learnings = {
        at: Date.now(), by: ideasAIName(), summary: s(res?.summary, 400), patterns,
        outliersTotal: outliers.length, watched: watched.length, normalsTotal: normals.length,
        creatorsTotal: new Set(outliers.map((o) => o.username)).size,
        tops: learningsTops(outliers),
        whiteTopics: (Array.isArray(res?.white_space_topics) ? res.white_space_topics : []).map((t) => ({
          topic: s(t.topic, 80), why: s(t.why, 200),
          comment_ids: (Array.isArray(t.comment_ids) ? t.comment_ids : []).filter((id) => cmtMap.has(id)),
          reels: [], from: 'suggestion',
        })).slice(0, 5),
        commentLearnings: [], commentsUsed: cmts.length, checked: false,
      };
      upsertCurrentAudit();
      showToast(`Extracted ${patterns.length} objective patterns!`);
    } catch (e) {
      showToast(`Could not extract learnings: ${e.message}`, 'error');
    } finally {
      a._learnBusy = false;
      refreshStep3UI();
    }
  };

  // ---------------------------------------------------------------------------
  // 7. LEANER IDEA PROMPT: skips writing full scripts for "Kill" ideas
  // ---------------------------------------------------------------------------
  const prevCallIdeasAI = window.callIdeasAI;
  window.callIdeasAI = function (prompt, opts) {
    if (typeof prompt === 'string' && prompt.includes('Idea Evaluation Framework')) {
      prompt += '\n\nTOKEN EFFICIENCY RULE: Write full "script_rows" and "other_first_lines" ONLY for "Greenlight" and "Fix the Angle" ideas. For "Kill" ideas, return empty arrays "script_rows": [] and "other_first_lines": [].';
    }
    return prevCallIdeasAI.call(this, prompt, opts);
  };
})();