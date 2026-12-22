const ALLOWED_ORIGIN = "https://radio-stream-finder.vercel.app";
const CORS_HEADERS = {
  "access-control-allow-origin": ALLOWED_ORIGIN,
  "access-control-allow-methods": "GET,POST,OPTIONS",
  "access-control-allow-headers": "content-type",
  "vary": "Origin"
};
const JSON_HEADERS = { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...CORS_HEADERS };
const MAX_HTML = 1_500_000;
function json(data, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: JSON_HEADERS });
}
function safePublicUrl(input) {
  let u;
  try { u = new URL(input); } catch { return null; }
  if (!["http:", "https:"].includes(u.protocol) || u.username || u.password) return null;
  const h = u.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (h === "localhost" || h.endsWith(".localhost") || h.endsWith(".local") ||
      h === "::1" || h.startsWith("fc") || h.startsWith("fd") || h.startsWith("fe80:")) return null;
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(h)) {
    const p = h.split(".").map(Number);
    if (p.some(n => n > 255) || p[0] === 10 || p[0] === 127 || p[0] === 0 ||
        (p[0] === 169 && p[1] === 254) || (p[0] === 172 && p[1] >= 16 && p[1] <= 31) ||
        (p[0] === 192 && p[1] === 168) || p[0] >= 224) return null;
  }
  return u;
}
async function fetchPage(url) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10000);
  try {
    const res = await fetch(url, {
      redirect: "manual",
      signal: controller.signal,
      headers: { "user-agent": "AzhariRadioStreamFinder/1.0 (+public metadata scanner)", "accept": "text/html,application/xhtml+xml,application/xml,text/xml,*/*;q=0.5" }
    });
    if ([301,302,303,307,308].includes(res.status)) {
      const loc = res.headers.get("location");
      if (!loc) throw new Error("Redirect without a location");
      const next = safePublicUrl(new URL(loc, url).href);
      if (!next) throw new Error("Redirect target is not a permitted public URL");
      const r2 = await fetch(next.href, { redirect: "manual", signal: controller.signal, headers: { "user-agent": "AzhariRadioStreamFinder/1.0", "accept": "text/html,application/xhtml+xml,application/xml,text/xml,*/*;q=0.5" } });
      if (!r2.ok) throw new Error("Source returned HTTP " + r2.status);
      const text = await r2.text();
      if (text.length > MAX_HTML) throw new Error("Source page exceeds scan size limit");
      return { response: r2, text, finalUrl: next.href };
    }
    if (!res.ok) throw new Error("Source returned HTTP " + res.status);
    const text = await res.text();
    if (text.length > MAX_HTML) throw new Error("Source page exceeds scan size limit");
    return { response: res, text, finalUrl: url };
  } finally { clearTimeout(timer); }
}
function decodeUrl(s) {
  return s.replace(/&amp;/g, "&").replace(/&#x3D;/gi, "=").replace(/&quot;/g, '"');
}
function extract(html, base) {
  const streams = new Set();
  const feeds = new Set();
  const widgets = new Set();
  const direct = /https?:\/\/[^"' <>]+?\.(?:mp3|aac|m4a|ogg|opus|flac|m3u8|pls|m3u)(?:\?[^"' <>]*)?/gi;
  for (const m of html.matchAll(direct)) {
    try { streams.add(new URL(decodeUrl(m[0]), base).href); } catch {}
  }
  const attrs = /\b(?:href|src|url)\s*=\s*["']([^"']+)["']/gi;
  for (const m of html.matchAll(attrs)) {
    const raw = decodeUrl(m[1]);
    try {
      const u = new URL(raw, base);
      if (/\.(?:rss|xml)(?:$|\?)/i.test(u.pathname) || /feed|rss/i.test(u.href)) feeds.add(u.href);
      if (u.hostname !== new URL(base).hostname && /widget|player|embed/i.test(u.href)) widgets.add(u.href);
      if (/\.(?:mp3|aac|m4a|ogg|opus|flac|m3u8|pls|m3u)$/i.test(u.pathname)) streams.add(u.href);
    } catch {}
  }
  return { streams: [...streams].slice(0, 100), feeds: [...feeds].slice(0, 50), widgets: [...widgets].slice(0, 50) };
}


function extractFromScriptText(source, base) {
  const streams = new Set();
  const feeds = new Set();
  const widgets = new Set();
  const text = source.replace(/\\u0026/gi, "&").replace(/\\u002f/gi, "/").replace(/\\\\/g, "\\");
  const patterns = [
    /https?:\/\/[^"'\s<>\\]+/gi,
    /(?:file|source|src|streamUrl|stream_url|audioUrl|audio_url|hls|mp3|playlist|url)\s*[:=]\s*["']([^"']{8,1000})["']/gi
  ];
  for (const pattern of patterns) {
    for (const match of text.matchAll(pattern)) {
      const raw = decodeUrl(match[1] || match[0]).replace(/[),;]+$/, "");
      try {
        const u = new URL(raw, base);
        if (!/^https?:$/.test(u.protocol)) continue;
        if (/\.(?:mp3|aac|m4a|ogg|opus|flac|m3u8|pls|m3u)(?:$|\?)/i.test(u.href) ||
            /(?:streamtheworld|zeno\.fm|icecast|shoutcast|radiojar|radiomatik)/i.test(u.hostname + u.pathname)) streams.add(u.href);
        else if (/widget|player|embed/i.test(u.href)) widgets.add(u.href);
        else if (/feed|rss/i.test(u.href)) feeds.add(u.href);
      } catch {}
    }
  }
  return { streams: [...streams], feeds: [...feeds], widgets: [...widgets] };
}
async function inspectSameOriginScripts(html, pageUrl) {
  const page = new URL(pageUrl);
  const refs = [];
  for (const m of html.matchAll(/<script\b[^>]*\bsrc\s*=\s*["']([^"']+)["'][^>]*>/gi)) {
    try {
      const u = new URL(decodeUrl(m[1]), pageUrl);
      if (u.origin === page.origin && /\.m?js(?:$|\?)/i.test(u.href)) refs.push(u.href);
    } catch {}
  }
  const unique = [...new Set(refs)].slice(0, 8);
  const combined = { streams: new Set(), feeds: new Set(), widgets: new Set(), inspectedScripts: 0 };
  for (const scriptUrl of unique) {
    const safe = safePublicUrl(scriptUrl);
    if (!safe || safe.origin !== page.origin) continue;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    try {
      const response = await fetch(safe.href, {
        redirect: "manual", signal: controller.signal,
        headers: { "user-agent": "AzhariRadioStreamFinder/1.2", "accept": "application/javascript,text/javascript,text/plain,*/*;q=0.2" }
      });
      if (!response.ok || response.status >= 300) continue;
      const type = response.headers.get("content-type") || "";
      if (type && !/(javascript|ecmascript|text\/plain|octet-stream)/i.test(type)) continue;
      const reader = response.body?.getReader();
      if (!reader) continue;
      const chunks = [];
      let size = 0;
      while (size < 500_000) {
        const { done, value } = await reader.read();
        if (done) break;
        const part = value.slice(0, 500_000 - size);
        chunks.push(part); size += part.length;
        if (part.length !== value.length) break;
      }
      try { await reader.cancel(); } catch {}
      const bytes = new Uint8Array(size);
      let offset = 0;
      for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
      const source = new TextDecoder().decode(bytes);
      const found = extractFromScriptText(source, safe.href);
      for (const value of found.streams) combined.streams.add(value);
      for (const value of found.feeds) combined.feeds.add(value);
      for (const value of found.widgets) combined.widgets.add(value);
      combined.inspectedScripts++;
    } catch {} finally { clearTimeout(timer); }
  }
  return { streams: [...combined.streams], feeds: [...combined.feeds], widgets: [...combined.widgets], inspectedScripts: combined.inspectedScripts };
}

async function searchRadioBrowser(name) {
  const params = new URLSearchParams({
    name,
    limit: "30",
    hidebroken: "false",
    order: "clickcount",
    reverse: "true"
  });
  const hosts = [
    "https://de1.api.radio-browser.info",
    "https://fi1.api.radio-browser.info",
    "https://fr1.api.radio-browser.info"
  ];
  let lastError = "Radio Browser is temporarily unavailable.";
  for (const host of hosts) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 9000);
    try {
      const response = await fetch(host + "/json/stations/search?" + params.toString(), {
        method: "GET",
        redirect: "follow",
        signal: controller.signal,
        headers: {
          "accept": "application/json",
          "user-agent": "AzhariRadioStreamFinder/1.1 (audio URL discovery)"
        }
      });
      if (!response.ok) throw new Error("Radio Browser returned HTTP " + response.status);
      const rows = await response.json();
      if (!Array.isArray(rows)) throw new Error("Unexpected Radio Browser response.");
      const seen = new Set();
      const results = rows.map(row => {
        const streamUrl = String(row.url_resolved || row.url || "").trim();
        let parsed;
        try { parsed = new URL(streamUrl); } catch { return null; }
        if (!["http:", "https:"].includes(parsed.protocol) || seen.has(parsed.href)) return null;
        seen.add(parsed.href);
        return {
          stationId: row.stationuuid || null,
          name: row.name || "Unknown station",
          streamUrl: parsed.href,
          originalUrl: row.url || null,
          format: String(row.codec || (row.hls ? "HLS" : "Unknown")).toUpperCase(),
          bitrate: Number(row.bitrate) || null,
          country: row.country || "",
          countryCode: row.countrycode || "",
          language: row.language || "",
          tags: row.tags || "",
          homepage: row.homepage || "",
          favicon: row.favicon || "",
          directoryStatus: row.lastcheckok === 1 ? "Reported online by Radio Browser" : row.lastcheckok === 0 ? "Reported offline by Radio Browser" : "No recent directory status",
          verification: "unverified",
          source: "Radio Browser"
        };
      }).filter(Boolean);
      return { source: "Radio Browser", query: name, count: results.length, results };
    } catch (error) {
      lastError = error && error.name === "AbortError" ? "Radio Browser request timed out." : String(error.message || error);
    } finally {
      clearTimeout(timer);
    }
  }
  throw new Error(lastError);
}

async function scan(env, target) {
  const url = safePublicUrl(target);
  if (!url) throw new Error("Enter a valid public HTTP or HTTPS URL.");
  const { text, finalUrl } = await fetchPage(url.href);
  const found = extract(text, finalUrl);
  const scriptFound = await inspectSameOriginScripts(text, finalUrl);
  found.streams = [...new Set([...found.streams, ...scriptFound.streams])].slice(0, 100);
  found.feeds = [...new Set([...found.feeds, ...scriptFound.feeds])].slice(0, 50);
  found.widgets = [...new Set([...found.widgets, ...scriptFound.widgets])].slice(0, 50);
  const host = url.hostname.replace(/^www\./, "");
  let sourceId = null;
  const source = await env.DB.prepare("SELECT id FROM sources WHERE base_url LIKE ? LIMIT 1").bind("%" + host + "%").first();
  if (source) sourceId = source.id;
  const stationName = url.hostname.replace(/^www\./, "").split(".")[0].replace(/[-_]/g, " ").replace(/\b\w/g, c => c.toUpperCase());
  let stationId = null;
  if (found.streams.length) {
    const existing = await env.DB.prepare("SELECT id FROM stations WHERE website_url = ? LIMIT 1").bind(url.origin).first();
    if (existing) stationId = existing.id;
    else {
      const ins = await env.DB.prepare("INSERT INTO stations (name, website_url, country, source_id, discovered_from) VALUES (?, ?, 'Malaysia', ?, ?)").bind(stationName, url.origin, sourceId, finalUrl).run();
      stationId = ins.meta.last_row_id;
    }
    for (const streamUrl of found.streams) {
      const path = new URL(streamUrl).pathname.toLowerCase();
      const format = path.endsWith(".m3u8") ? "HLS" : path.endsWith(".pls") ? "PLS" : path.endsWith(".m3u") ? "M3U" : path.match(/\.aac$/) ? "AAC" : path.match(/\.ogg$/) ? "OGG" : "MP3";
      const provider = /streamtheworld/i.test(streamUrl) ? "StreamTheWorld" : /shoutcast/i.test(streamUrl) ? "SHOUTcast" : /icecast/i.test(streamUrl) ? "Icecast" : null;
      await env.DB.prepare("INSERT INTO streams (station_id, stream_url, format, stream_type, provider, status) SELECT ?, ?, ?, 'live', ?, 'unverified' WHERE NOT EXISTS (SELECT 1 FROM streams WHERE station_id = ? AND stream_url = ?)").bind(stationId, streamUrl, format, provider, stationId, streamUrl).run();
    }
  }
  for (const feed of found.feeds) {
    await env.DB.prepare("INSERT INTO podcasts (title, feed_url, discovered_from) SELECT ?, ?, ? WHERE NOT EXISTS (SELECT 1 FROM podcasts WHERE feed_url = ?)").bind("Podcast feed - " + stationName, feed, finalUrl, feed).run();
  }
  for (const widget of found.widgets) {
    await env.DB.prepare("INSERT INTO widgets (station_id, widget_type, widget_url, source_url) SELECT ?, 'iframe', ?, ? WHERE NOT EXISTS (SELECT 1 FROM widgets WHERE widget_url = ? AND source_url = ?)").bind(stationId, widget, finalUrl, widget, finalUrl).run();
  }
  await env.DB.prepare("UPDATE sources SET last_scanned_at = CURRENT_TIMESTAMP WHERE id = ?").bind(sourceId || -1).run();
  return { target: finalUrl, station: found.streams.length ? stationName : null, stationId, ...found, inspectedScripts: scriptFound.inspectedScripts, note: scriptFound.inspectedScripts ? `Inspected page HTML and ${scriptFound.inspectedScripts} same-origin JavaScript file(s). Discovered URLs remain unverified; cross-origin embeds and runtime-generated requests may not be visible.` : "Inspected page HTML. No same-origin JavaScript assets were available to inspect. Discovered URLs remain unverified; cross-origin embeds and runtime-generated requests may not be visible." };
}
export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS_HEADERS });
    try {
      if (url.pathname === "/api/health") return json({ success: true, service: "Azhari Radio Stream Finder", database: !!env.DB });

      if (url.pathname === "/api/search" && request.method === "GET") {
        const name = String(url.searchParams.get("name") || "").trim().replace(/\\s+/g, " ");
        if (name.length < 2 || name.length > 100) return json({ success: false, error: "Enter a station name between 2 and 100 characters." }, 400);
        const result = await searchRadioBrowser(name);
        return json({ success: true, result, note: "Stream URLs are directory-resolved candidates, not guaranteed playback. Test each URL in a compatible player." });
      }

      if (url.pathname === "/api/scan" && request.method === "POST") {
        const body = await request.json();
        const target = String(body.url || "").trim();
        const started = new Date().toISOString();
        const ins = await env.DB.prepare("INSERT INTO scan_runs (target_url, scan_type, status, started_at) VALUES (?, 'page', 'running', ?)").bind(target, started).run();
        const id = ins.meta.last_row_id;
        try {
          const result = await scan(env, target);
          const count = result.streams.length + result.feeds.length + result.widgets.length;
          await env.DB.prepare("UPDATE scan_runs SET status = 'completed', result_count = ?, finished_at = CURRENT_TIMESTAMP WHERE id = ?").bind(count, id).run();
          return json({ success: true, scanId: id, result });
        } catch (e) {
          await env.DB.prepare("UPDATE scan_runs SET status = 'failed', error_message = ?, finished_at = CURRENT_TIMESTAMP WHERE id = ?").bind(String(e.message || e).slice(0, 500), id).run();
          return json({ success: false, error: e.message || "Scan failed", scanId: id }, 400);
        }
      }
      const routes = {
        "/api/sources": "SELECT * FROM sources ORDER BY name",
        "/api/stations": "SELECT * FROM stations ORDER BY name",
        "/api/streams": "SELECT streams.*, stations.name AS station_name FROM streams LEFT JOIN stations ON stations.id = streams.station_id ORDER BY streams.id DESC",
        "/api/podcasts": "SELECT * FROM podcasts ORDER BY id DESC",
        "/api/widgets": "SELECT * FROM widgets ORDER BY id DESC",
        "/api/scans": "SELECT * FROM scan_runs ORDER BY id DESC LIMIT 100"
      };
      if (routes[url.pathname]) {
        const { results } = await env.DB.prepare(routes[url.pathname]).all();
        return json({ success: true, results });
      }
      if (url.pathname === "/api/export") {
        const type = url.searchParams.get("type") || "streams";
        const format = url.searchParams.get("format") || "json";
        const queries = { sources: routes["/api/sources"], stations: routes["/api/stations"], streams: routes["/api/streams"], podcasts: routes["/api/podcasts"], widgets: routes["/api/widgets"], scans: routes["/api/scans"] };
        if (!queries[type] || !["json","csv"].includes(format)) return json({ success: false, error: "Unsupported export type or format" }, 400);
        const { results } = await env.DB.prepare(queries[type]).all();
        if (format === "json") return new Response(JSON.stringify(results, null, 2), { headers: { ...CORS_HEADERS, "content-type": "application/json", "content-disposition": 'attachment; filename="' + type + '.json"' } });
        const cols = results.length ? Object.keys(results[0]) : [];
        const csv = [cols.join(","), ...results.map(row => cols.map(k => '"' + String(row[k] ?? "").replace(/"/g, '""') + '"').join(","))].join("\n");
        return new Response(csv, { headers: { ...CORS_HEADERS, "content-type": "text/csv; charset=utf-8", "content-disposition": 'attachment; filename="' + type + '.csv"' } });
      }
      if (env.ASSETS) return env.ASSETS.fetch(request);
      return new Response("Azhari Radio Stream Finder API", { status: 404, headers: CORS_HEADERS });
    } catch (e) { return json({ success: false, error: e.message || "Internal error" }, 500); }
  }
};