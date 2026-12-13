// 📡 Cross-Market News Radar Fetcher (Monid + Whitelisted RSS + VIP Watchlist) (v111)
const fs = require("fs");
const path = require("path");

const MONID_KEY = (process.env.MONID_API_KEY || "").trim();
const MONID_BASE = "https://api.monid.ai";
const OUT_PATH = path.join(process.cwd(), "data", "cross_market_news.json");
const PQ_OUT_PATH = path.join(process.cwd(), "data", "pq_narrative_timeline.json");

const TRACKS = [
  {
    id: "vip",
    label: "重点人物",
    query: "Donald Trump Jensen Huang Nvidia Elon Musk Tesla SpaceX Powell BlackRock Saylor OpenAI TSMC news today",
    feeds: [
      { name: "CNBC Politics", url: "https://search.cnbc.com/rs/search/combinedcms/view.xml?partnerId=wrss01&id=10000113" },
      { name: "CNBC Tech", url: "https://search.cnbc.com/rs/search/combinedcms/view.xml?partnerId=wrss01&id=19854910" }
    ]
  },
  {
    id: "macro_us",
    label: "宏观 × 美股",
    query: "Federal Reserve Powell Bessent BOJ CPI Nasdaq NVDA US stock market breaking news today",
    feeds: [
      { name: "CNBC", url: "https://search.cnbc.com/rs/search/combinedcms/view.xml?partnerId=wrss01&id=100003114" },
      { name: "CNBC Economy", url: "https://search.cnbc.com/rs/search/combinedcms/view.xml?partnerId=wrss01&id=20910258" },
      { name: "CNBC Investing", url: "https://search.cnbc.com/rs/search/combinedcms/view.xml?partnerId=wrss01&id=15839069" }
    ]
  },
  {
    id: "crypto",
    label: "加密核心催化",
    query: "Bitcoin ETF BlackRock IBIT Saylor MSTR Tether SEC post-quantum soft fork Adam Back Bitcoin Security Consortium news today",
    feeds: [
      { name: "CoinDesk", url: "https://www.coindesk.com/arc/outboundfeeds/rss/" },
      { name: "Cointelegraph", url: "https://cointelegraph.com/rss" }
    ]
  },
  {
    id: "cross_risk",
    label: "跨市场突发风险",
    query: "US Treasury yield VIX BOJ yen tariff TSMC Samsung SK Hynix KOSPI selloff today",
    feeds: [
      { name: "CNBC Markets", url: "https://search.cnbc.com/rs/search/combinedcms/view.xml?partnerId=wrss01&id=10000664" },
      { name: "CNBC World", url: "https://search.cnbc.com/rs/search/combinedcms/view.xml?partnerId=wrss01&id=100727362" }
    ]
  }
];

const BEAR_KW = ["crash","plunge","selloff","sell-off","dump","liquidat","hawkish","tariff","sanction","outflow","recession","warning","slump","drop","falls","tumble","lawsuit","delay","crisis","scrutiny","probe","ban","hack"];
const BULL_KW = ["rally","surge","inflow","approve","approval","rate cut","dovish","record high","breakout","soar","beat","beats","upgrade","adoption","buyback","stimulus","rebound","bullish","launch","partnership"];

const VIP_RULES = [
  { tag: "🛡️ 抗量子软分叉", re: /\b(post-quantum|quantum computing|quantum[- ]resistant|quantum threat|bitcoin security consortium|soft fork|adam back|bip[- ]?360|post-ai)\b/i },
  { tag: "👑 特朗普", re: /\b(trump|donald trump|white house|mar-a-lago)\b/i },
  { tag: "🟢 黄仁勋/NVDA", re: /\b(jensen huang|huang|nvidia|nvda|blackwell|cuda|rubin)\b/i },
  { tag: "⚡ 马斯克/TSLA/SpaceX", re: /\b(elon musk|musk|tesla|tsla|spacex|starlink|xai|cybertruck|robotaxi|optimus)\b/i },
  { tag: "🏛️ 美联储/财长/日银", re: /\b(federal reserve|powell|jerome powell|fed chair|bessent|scott bessent|treasury secretary|bank of japan|boj|ueda|kazuo ueda)\b/i },
  { tag: "₿ Saylor/贝莱德/监管", re: /\b(michael saylor|saylor|microstrategy|mstr|blackrock|larry fink|ibit|tether|circle|usdt|usdc|sec|cftc)\b/i },
  { tag: "🤖 OpenAI/台积电/韩芯", re: /\b(sam altman|altman|openai|tsmc|taiwan semiconductor|samsung|sk hynix|hbm)\b/i }
];

const RELEVANCE_RE = /\b(bitcoin|btc|crypto|ethereum|eth|solana|stablecoin|usdt|usdc|tether|circle|etf|ibit|blackrock|larry fink|binance|coinbase|microstrategy|mstr|saylor|sec|cftc|whale|liquidation|post-quantum|soft fork|adam back|bitcoin security consortium|nvidia|nvda|semiconductor|chip|tsmc|taiwan semiconductor|amd|broadcom|avgo|soxx|smh|hbm|nasdaq|qqq|s&p|dow jones|ai chip|data center|openai|sam altman|tesla|tsla|spacex|starlink|xai|trump|donald trump|jensen huang|elon musk|musk|federal reserve|fed|fomc|powell|bessent|treasury secretary|cpi|pce|inflation|payroll|nonfarm|recession|rate cut|rate hike|interest rate|treasury|bond yield|10-year|vix|dxy|tariff|trade war|trade act|sanction|shutdown|debt ceiling|boj|bank of japan|ueda|yen|korea|kospi|samsung|sk hynix|ewy|koru|krw)\b/i;

const decodeEntities = (s) => String(s || "")
  .replace(/&apos;|&#0*39;|&#x0*27;/gi, "'")
  .replace(/&quot;|&#0*34;|&#x0*22;/gi, '"')
  .replace(/&nbsp;/gi, " ")
  .replace(/&lt;/gi, "<")
  .replace(/&gt;/gi, ">")
  .replace(/&#8217;|&#8216;/g, "'")
  .replace(/&#8220;|&#8221;/g, '"')
  .replace(/&#8211;|&#8212;/g, "-")
  .replace(/&#(\d+);/g, (_, n) => { const c = Number(n); return c > 31 && c < 127 ? String.fromCharCode(c) : " "; })
  .replace(/&amp;/gi, "&");

const clean = (s) => decodeEntities(
  String(s || "").replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1").replace(/<[^>]+>/g, " ")
).replace(/\s+/g, " ").trim();

const getSent = (t) => {
  const l = (t || "").toLowerCase();
  const b = BEAR_KW.filter(k => l.includes(k)).length;
  const g = BULL_KW.filter(k => l.includes(k)).length;
  return b > g ? "BEAR" : (g > b ? "BULL" : "NEUTRAL");
};

const getVipTags = (t) => VIP_RULES.filter(r => r.re.test(t || "")).map(r => r.tag);

const getTags = (t, tid) => {
  const l = (t || "").toLowerCase();
  const tags = [];
  if (/(bitcoin|btc|crypto|eth|ethereum|stablecoin|binance|coinbase|mstr|microstrategy)/.test(l)) tags.push("BTC/加密");
  if (/(nvda|nvidia|jensen huang|semiconductor|chip|tsmc|amd|soxx|smh|ai )/.test(l)) tags.push("芯片/AI");
  if (/(tesla|tsla|spacex|starlink|musk|xai)/.test(l)) tags.push("TSLA/SpaceX");
  if (/(nasdaq|s&p|wall street|fed|fomc|powell|cpi|pce|treasury|yield|vix|tariff|trade|shutdown|stocks)/.test(l)) tags.push("美股/宏观");
  if (/(korea|kospi|samsung|sk hynix|ewy|koru)/.test(l)) tags.push("韩指/KORU");
  if (!tags.length) tags.push(tid === "crypto" ? "BTC/加密" : "美股/宏观");
  return tags.slice(0, 3);
};

const isRelevant = (full, tid, vipTags) => {
  if (vipTags.length > 0) return true;
  if (tid === "crypto") return true;
  return RELEVANCE_RE.test(full || "");
};

async function discoverMonid() {
  if (!MONID_KEY) return null;
  try {
    const r = await fetch(`${MONID_BASE}/v1/discover`, {
      method: "POST",
      headers: { "Authorization": `Bearer ${MONID_KEY}`, "Content-Type": "application/json" },
      body: JSON.stringify({ query: "tinyfish web search news" })
    });
    if (!r.ok) return null;
    const d = await r.json();
    const list = d.endpoints || d.results || d.items || [];
    if (!Array.isArray(list) || !list.length) return null;
    list.sort((a, b) => {
      const pa = Number(a.price ?? a.cost ?? 0) === 0 ? 0 : 1;
      const pb = Number(b.price ?? b.cost ?? 0) === 0 ? 0 : 1;
      if (pa !== pb) return pa - pb;
      const ta = String(a.id || a.endpoint || "").toLowerCase().includes("tinyfish") ? 0 : 1;
      const tb = String(b.id || b.endpoint || "").toLowerCase().includes("tinyfish") ? 0 : 1;
      return ta - tb;
    });
    const ep = list[0].id || list[0].endpoint || list[0].slug || null;
    console.log("[monid] discovered:", ep);
    return ep;
  } catch (e) {
    console.warn("[monid] discover error:", e.message);
    return null;
  }
}

async function fetchMonidTrack(ep, tr) {
  if (!MONID_KEY || !ep) return [];
  const bodies = [
    { endpoint: ep, input: { query: tr.query, limit: 8 } },
    { endpoint_id: ep, input: { q: tr.query, num: 8 } }
  ];
  for (const body of bodies) {
    try {
      const r = await fetch(`${MONID_BASE}/v1/run`, {
        method: "POST",
        headers: { "Authorization": `Bearer ${MONID_KEY}`, "Content-Type": "application/json" },
        body: JSON.stringify(body)
      });
      if (!r.ok) continue;
      const d = await r.json();
      const res = d.output || d.result || d.data || d;
      const arr = Array.isArray(res) ? res : (res.results || res.items || res.articles || res.organic || []);
      if (!arr.length) continue;
      const nowIso = new Date().toISOString();
      return arr.slice(0, 8).map(it => {
        const title = clean(it.title || it.headline);
        const summary = clean(it.snippet || it.description || it.summary).slice(0, 180);
        const full = `${title} ${summary}`;
        const vipTags = getVipTags(full);
        if (!title || !isRelevant(full, tr.id, vipTags)) return null;
        return {
          track: tr.id,
          trackLabel: tr.label,
          vip: vipTags.length > 0,
          vipTags,
          title,
          summary,
          url: String(it.url || it.link || "").trim(),
          source: `Monid · ${clean(it.source || it.domain || "Live")}`,
          publishedAt: String(it.published_at || it.date || nowIso),
          sentiment: getSent(full),
          impacts: getTags(full, tr.id)
        };
      }).filter(Boolean);
    } catch (e) {
      console.warn("[monid] run error:", e.message);
    }
  }
  return [];
}

async function fetchRssTrack(tr) {
  const out = [];
  for (const feed of (tr.feeds || [])) {
    try {
      const r = await fetch(feed.url, { headers: { "User-Agent": "Mozilla/5.0 koru-radar/1.1" } });
      if (!r.ok) continue;
      const xml = await r.text();
      const blocks = xml.match(/<item[\s\S]*?<\/item>/gi) || [];
      for (const b of blocks.slice(0, 20)) {
        const pick = (tag) => {
          const m = b.match(new RegExp(`<${tag}[^>]*>([\\s\\S]*?)<\\/${tag}>`, "i"));
          return m ? clean(m[1]) : "";
        };
        const title = pick("title");
        if (!title) continue;
        const summary = pick("description").slice(0, 160);
        const url = pick("link");
        const pubRaw = pick("pubDate");
        const dObj = pubRaw ? new Date(pubRaw) : new Date();
        const pubIso = Number.isNaN(dObj.getTime()) ? new Date().toISOString() : dObj.toISOString();
        const full = `${title} ${summary}`;
        const vipTags = getVipTags(full);
        if (!isRelevant(full, tr.id, vipTags)) continue;
        out.push({
          track: tr.id === "vip" && !vipTags.length ? "macro_us" : tr.id,
          trackLabel: tr.id === "vip" && !vipTags.length ? "宏观 × 美股" : tr.label,
          vip: vipTags.length > 0,
          vipTags,
          title,
          summary,
          url,
          source: feed.name,
          publishedAt: pubIso,
          sentiment: getSent(full),
          impacts: getTags(full, tr.id)
        });
      }
    } catch (e) {
      console.warn("[rss] error:", tr.id, feed.name, e.message);
    }
  }
  return out;
}

async function translateToZh(text) {
  const s = String(text || "").trim();
  if (!s || /[\u4e00-\u9fff]/.test(s)) return "";
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), 5000);
  try {
    const url = `https://translate.googleapis.com/translate_a/single?client=gtx&sl=en&tl=zh-CN&dt=t&q=${encodeURIComponent(s)}`;
    const r = await fetch(url, { signal: ac.signal, headers: { "User-Agent": "Mozilla/5.0" } });
    if (!r.ok) return "";
    const d = await r.json();
    if (!Array.isArray(d) || !Array.isArray(d[0])) return "";
    return d[0].map(seg => (Array.isArray(seg) ? seg[0] : "")).join("").trim();
  } catch (_) {
    return "";
  } finally {
    clearTimeout(timer);
  }
}

async function enrichChineseTranslations(items) {
  let okCount = 0;
  for (const it of items) {
    try {
      const zhTitle = await translateToZh(it.title);
      if (zhTitle) {
        it.titleZh = zhTitle;
        okCount++;
      }
      if (it.summary) {
        const zhSum = await translateToZh(it.summary);
        if (zhSum) it.summaryZh = zhSum;
      }
    } catch (_) {}
  }
  console.log(`[translate] translated ${okCount}/${items.length} headlines to zh-CN`);
}

(async () => {
  const ep = await discoverMonid();
  let collected = [];
  let monidHits = 0;
  for (const tr of TRACKS) {
    const mRows = ep ? await fetchMonidTrack(ep, tr) : [];
    if (mRows.length) {
      monidHits += mRows.length;
      collected.push(...mRows);
    }
    const rRows = await fetchRssTrack(tr);
    collected.push(...rRows);
  }
  const seen = new Set();
  const deduped = [];
  for (const it of collected) {
    const k = it.title.toLowerCase().replace(/[^a-z0-9\u4e00-\u9fff]+/g, "").slice(0, 60);
    if (!k || seen.has(k)) continue;
    seen.add(k);
    deduped.push(it);
  }
  deduped.sort((a, b) => String(b.publishedAt).localeCompare(String(a.publishedAt)));
  const finalItems = deduped.slice(0, 30);
  await enrichChineseTranslations(finalItems);
  const bull = finalItems.filter(x => x.sentiment === "BULL").length;
  const bear = finalItems.filter(x => x.sentiment === "BEAR").length;
  const vipCount = finalItems.filter(x => x.vip).length;
  const doc = {
    updatedAt: new Date().toISOString(),
    engine: monidHits > 0 ? "Monid 实时引擎" : (MONID_KEY ? "Monid + 精选白名单源" : "跨市场精选白名单源"),
    monidEnabled: Boolean(MONID_KEY),
    monidHits,
    stats: { total: finalItems.length, bull, bear, neutral: finalItems.length - bull - bear, vip: vipCount },
    items: finalItems
  };
  fs.mkdirSync(path.dirname(OUT_PATH), { recursive: true });
  fs.writeFileSync(OUT_PATH, JSON.stringify(doc));
  console.log(`Saved ${finalItems.length} items (vip=${vipCount}, monidHits=${monidHits}) to ${OUT_PATH}`);

  // 持久化追加「BTC 抗量子/抗AI 软分叉」可追溯发展时间线（永不随滚动30条覆盖丢失）
  try {
    const pqCandidates = deduped.filter(it => Array.isArray(it.vipTags) && it.vipTags.includes("🛡️ 抗量子软分叉"));
    let timeline = { updatedAt: new Date().toISOString(), milestones: [], events: [] };
    if (fs.existsSync(PQ_OUT_PATH)) {
      const parsed = JSON.parse(fs.readFileSync(PQ_OUT_PATH, "utf8"));
      if (parsed && Array.isArray(parsed.events)) timeline = parsed;
    }
    const normKey = (s) => String(s || "").toLowerCase().replace(/[^a-z0-9\u4e00-\u9fff]+/g, "").slice(0, 64);
    const existingUrls = new Set(timeline.events.map(e => String(e.url || "").trim()).filter(Boolean));
    const existingKeys = new Set(timeline.events.map(e => normKey(e.title)));

    const classifyPqStage = (text) => {
      const l = String(text || "").toLowerCase();
      if (/(activat|live on mainnet|locked in|soft fork goes live|deployed)/.test(l)) return "激活落地";
      if (/(bip|formal plan|proposal|draft|specification|code review|testnet)/.test(l)) return "正式方案";
      if (/(consensus|miner|debate|split|opposition|controversy|delay|capitulation|warning|crisis|threat)/.test(l)) return "共识博弈";
      return "立项推进";
    };

    const newOnes = [];
    for (const it of pqCandidates) {
      const u = String(it.url || "").trim();
      const k = normKey(it.title);
      if ((u && existingUrls.has(u)) || (k && existingKeys.has(k))) continue;
      if (!it.titleZh) {
        const zt = await translateToZh(it.title);
        if (zt) it.titleZh = zt;
      }
      if (it.summary && !it.summaryZh) {
        const zs = await translateToZh(it.summary);
        if (zs) it.summaryZh = zs;
      }
      const pubIso = String(it.publishedAt || new Date().toISOString());
      const dateStr = pubIso.slice(0, 10);
      newOnes.push({
        id: `auto-${dateStr}-${Math.random().toString(36).slice(2, 8)}`,
        publishedAt: pubIso,
        date: dateStr,
        stage: classifyPqStage(`${it.title} ${it.summary}`),
        sentiment: it.sentiment || "NEUTRAL",
        title: it.title,
        titleZh: it.titleZh || "",
        summary: it.summary || "",
        summaryZh: it.summaryZh || "",
        source: it.source || "",
        url: u,
        pinned: false
      });
      if (u) existingUrls.add(u);
      if (k) existingKeys.add(k);
    }

    if (newOnes.length > 0) {
      timeline.events = [...newOnes, ...timeline.events]
        .sort((a, b) => String(b.publishedAt || b.date).localeCompare(String(a.publishedAt || a.date)))
        .slice(0, 200);
      timeline.updatedAt = new Date().toISOString();
      fs.writeFileSync(PQ_OUT_PATH, JSON.stringify(timeline, null, 2));
      console.log(`[pq-timeline] appended ${newOnes.length} new event(s), total=${timeline.events.length}`);
    } else {
      console.log(`[pq-timeline] no new PQ events (archive total=${timeline.events.length})`);
    }
  } catch (e) {
    console.warn("[pq-timeline] archive update error:", e.message);
  }
})();
