// Runs the agent search benchmark with no Claude tokens: a scripted search-and-recommend loop driven
// by a local Ollama model. Output files match the Claude runs, so score.mjs reads both.
//
// Usage: node run-local.mjs [--out raw-local-<date>] [--runs 3] [--model qwen2.5-coder:7b]
//                           [--only q01,q07] [--backend tavily|exa|serper|google|relay|files|brave|chrome|bing]
//                           [--country us]
// Needs Ollama on localhost:11434. Free-tier APIs (no card, Nov 2026): tavily (TAVILY_API_KEY,
// 1,000/month), exa (EXA_API_KEY, free credits), serper (SERPER_API_KEY, 2,500 Google searches,
// --country for per-country Google). Keys go in ~/.opendrs-bench.env: node --env-file=... run-local.mjs
// Backends: brave needs BRAVE_API_KEY (free tier 2,000/month);
// google needs GOOGLE_API_KEY and GOOGLE_CX (Programmable Search, 100 free/day, real Google
// results per country); bing scrapes bing.com and degrades after a few requests, so it is only a
// fallback and the run stops when results turn unrelated.
//
// Each run: search the query, let the model choose one follow-up search, fetch the top pages of
// both searches, then ask the model for 3 recommendations. The model never sees the word
// "opendrs" unless a search result or page contains it.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { join } from 'node:path';

const argv = process.argv.slice(2);
/** Returns the value after `--name`, or the fallback. */
const option = (name, fallback) => (argv.includes(`--${name}`) ? argv[argv.indexOf(`--${name}`) + 1] : fallback);
const today = new Date().toISOString().slice(0, 10);
const outDir = new URL(option('out', `raw-local-${today}`) + '/', import.meta.url);
const runCount = Number(option('runs', '3'));
const model = option('model', 'qwen2.5-coder:7b');
const backend = option('backend', process.env.BRAVE_API_KEY ? 'brave' : process.env.GOOGLE_CX ? 'google' : 'chrome');
const country = option('country', 'us');
const onlyIds = option('only', '')?.split(',').filter(Boolean) ?? [];
const userAgent = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Safari/537.36';
const pagesToFetch = 5;
const pageCharacters = 2500;

/** Waits the given number of milliseconds. */
const sleep = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));

/**
 * Removes HTML tags from text, leaving no `<` or `>` behind so nested tags such as `<scr<b>ipt>`
 * cannot reassemble into a tag.
 *
 * @param html - HTML text from a search result or a fetched page.
 * @returns The text with every tag and stray angle bracket replaced by a space.
 */
function stripTags(html) {
  return html.replace(/<[^>]*>/g, ' ').replace(/[<>]/g, ' ');
}

/**
 * Decodes Bing's click-tracking link back to the result URL, without Bing's browser IDs.
 *
 * @param href - The `href` of a Bing result link.
 * @returns The destination URL, or the input when it is not a tracking link, with the `msockid`
 *   and `rdrig` parameters removed (they identify the browser that searched).
 */
function decodeBingLink(href) {
  const encoded = href.replace(/&amp;/g, '&').match(/[?&]u=a1([^&]+)/)?.[1];
  const url = encoded ? Buffer.from(encoded.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8') : href;
  return stripBrowserIds(url);
}

/**
 * Removes Bing's browser-identifying query parameters (`msockid`, `rdrig`) from a URL.
 *
 * @param url - A result URL.
 * @returns The URL without those parameters.
 */
function stripBrowserIds(url) {
  if (!URL.canParse(url)) return url;
  const parsed = new URL(url);
  parsed.searchParams.delete('msockid');
  parsed.searchParams.delete('rdrig');
  return parsed.toString();
}

/**
 * Searches the web with the chosen backend and returns the first 20 results in order.
 *
 * @param query - The search text.
 * @returns Ranked results with title and URL.
 * @throws If the backend answers with an error or a bot check.
 */
async function search(query) {
  if (!searchCache.has(query)) searchCache.set(query, await searchUncached(query));
  return searchCache.get(query);
}

/** Request settings for the search APIs with free tiers: Tavily and Exa (used by AI agents), Serper (Google). */
const agentApis = {
  tavily: { url: 'https://api.tavily.com/search', key: 'TAVILY_API_KEY', header: (key) => ({ Authorization: `Bearer ${key}` }),
    body: (query) => ({ query, max_results: 20 }), list: (body) => body.results ?? [], link: (item) => item.url },
  exa: { url: 'https://api.exa.ai/search', key: 'EXA_API_KEY', header: (key) => ({ 'x-api-key': key }),
    body: (query) => ({ query, numResults: 20 }), list: (body) => body.results ?? [], link: (item) => item.url },
  serper: { url: 'https://google.serper.dev/search', key: 'SERPER_API_KEY', header: (key) => ({ 'X-API-KEY': key }),
    // Serper's free tier rejects quoted queries with num 20 ("Query pattern not allowed"), so those ask for 10.
    body: (query) => ({ q: query, gl: country, hl: 'en', num: query.includes('"') ? 10 : 20 }), list: (body) => body.organic ?? [], link: (item) => item.link },
};

/**
 * Searches with Tavily, Exa or Serper; each needs its API key in the environment (see agentApis).
 *
 * @param query - The search text.
 * @returns Up to 20 ranked results.
 * @throws If the key is missing or the API answers with an error.
 */
async function searchAgentApi(query) {
  const api = agentApis[backend];
  const key = process.env[api.key];
  if (!key) throw new Error(`set ${api.key} (for example in ~/.opendrs-bench.env and run node --env-file)`);
  const response = await fetch(api.url, { method: 'POST', headers: { 'content-type': 'application/json', ...api.header(key) }, body: JSON.stringify(api.body(query)) });
  if (!response.ok) throw new Error(`${backend} HTTP ${response.status}`);
  return api.list(await response.json()).map((item, index) => ({ rank: index + 1, title: item.title ?? '', url: api.link(item) }));
}

/** Results per query for this invocation: repeated runs on one day see the same results. */
const searchCache = new Map();

/**
 * Calls the search backend without the cache.
 *
 * @param query - The search text.
 * @returns Ranked results with title and URL.
 * @throws If the backend fails, blocks the request or returns unrelated results.
 */
async function searchUncached(query) {
  if (backend === 'brave') {
    const response = await fetch(`https://api.search.brave.com/res/v1/web/search?count=20&country=${country}&q=${encodeURIComponent(query)}`,
      { headers: { 'X-Subscription-Token': process.env.BRAVE_API_KEY ?? '', Accept: 'application/json' } });
    if (!response.ok) throw new Error(`Brave HTTP ${response.status}`);
    const body = await response.json();
    const results = (body.web?.results ?? []).map((result, index) => ({ rank: index + 1, title: result.title, url: result.url }));
    assertRelevant(query, results);
    return results;
  }
  if (backend === 'tavily' || backend === 'exa' || backend === 'serper') {
    const results = await searchAgentApi(query);
    assertRelevant(query, results);
    return results;
  }
  if (backend === 'chrome') return searchInChrome(query);
  if (backend === 'relay') return searchViaRelay(query);
  if (backend === 'files') return searchFromFiles(query);
  if (backend === 'google') {
    const results = [];
    for (const start of [1, 11]) {
      const response = await fetch(`https://www.googleapis.com/customsearch/v1?key=${process.env.GOOGLE_API_KEY}&cx=${process.env.GOOGLE_CX}` +
        `&gl=${country}&num=10&start=${start}&q=${encodeURIComponent(query)}`);
      if (!response.ok) throw new Error(`Google HTTP ${response.status}`);
      for (const item of (await response.json()).items ?? []) results.push({ rank: results.length + 1, title: item.title, url: item.link });
    }
    assertRelevant(query, results);
    return results;
  }
  const results = [];
  for (const first of [1, 11]) {
    const response = await fetch(`https://www.bing.com/search?q=${encodeURIComponent(query)}&cc=us&setlang=en&first=${first}`,
      { headers: { 'User-Agent': userAgent, 'Accept-Language': 'en-US' } });
    const html = await response.text();
    if (!response.ok || /captcha|unusual traffic/i.test(html)) throw new Error(`Bing blocked or failed (HTTP ${response.status})`);
    for (const block of html.split('<li class="b_algo"').slice(1)) {
      const link = block.match(/<h2[^>]*>\s*<a[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/);
      if (!link) continue;
      results.push({ rank: results.length + 1, title: stripTags(link[2]).replace(/\s+/g, ' ').trim(), url: decodeBingLink(link[1]) });
    }
    await sleep(2000);
  }
  assertRelevant(query, results);
  return results;
}

/** Search results saved by a browser tab, keyed by query, for the files backend. */
let savedResults = null;
/** Queries the files backend was asked for but has no saved results for. */
const missingQueries = new Set();

/**
 * Reads results a browser tab saved to JSON files ({ "<query>": [{ title, url }] }), for search
 * engines whose page policy blocks the relay (Brave Search allows connections only to brave.com).
 * Queries with no saved results are collected and written to pending-queries.json at the end, so
 * the tab can search them and the script can be re-run; seeded model calls repeat exactly.
 *
 * @param query - The search text.
 * @returns The saved results in order.
 * @throws If the query has no saved results yet, or they are unrelated to it.
 */
function searchFromFiles(query) {
  if (!savedResults) {
    savedResults = {};
    for (const file of option('results', '').split(',').filter(Boolean)) Object.assign(savedResults, JSON.parse(readFileSync(file, 'utf8')));
  }
  if (!savedResults[query]) { missingQueries.add(query); throw new Error(`no saved results for "${query}"`); }
  const results = savedResults[query].map((link, index) => ({ rank: index + 1, title: link.title, url: link.url }));
  assertRelevant(query, results);
  return results;
}

/** Queries waiting for the browser, and the callbacks that resolve each search. */
const relayQueue = [];
const relayWaiting = new Map();
let relayServer = null;

/**
 * Searches through the person's own Chrome: a loop in a bing.com tab (see RELAY_PAGE_SCRIPT in the
 * README) polls this local server for queries, loads each search in a hidden same-site frame, which
 * Bing answers with real results, and posts the organic results back.
 *
 * @param query - The search text.
 * @returns The organic results of the first two result pages, in order.
 * @throws If the results are unrelated to the query.
 */
async function searchViaRelay(query) {
  if (!relayServer) {
    const { createServer } = await import('node:http');
    relayServer = createServer((request, response) => {
      response.setHeader('Access-Control-Allow-Origin', '*');
      response.setHeader('Access-Control-Allow-Headers', 'content-type');
      response.setHeader('Access-Control-Allow-Private-Network', 'true');
      if (request.method === 'OPTIONS') return response.end();
      if (request.url === '/next') return response.end(JSON.stringify(relayQueue.shift() ?? { done: relayFinished }));
      let body = '';
      request.on('data', (chunk) => { body += chunk; });
      request.on('end', () => {
        try {
          const { query: answered, results } = JSON.parse(body);
          relayWaiting.get(answered)?.(results);
          relayWaiting.delete(answered);
        } catch { /* a malformed post is ignored; the search waits for the next one */ }
        response.end('ok');
      });
    }).listen(8765, '127.0.0.1');
    console.log('relay listening on http://127.0.0.1:8765; start the page loop in a bing.com tab');
  }
  const links = await new Promise((resolve) => { relayWaiting.set(query, resolve); relayQueue.push({ query }); });
  const results = links.map((link, index) => ({ rank: index + 1, title: link.title, url: decodeBingLink(link.url) }));
  assertRelevant(query, results);
  return results;
}

/** Set when every run is done, so the page loop stops. */
let relayFinished = false;

/** The real-Chrome page used by the chrome backend, opened on first use. */
let chromePage = null;

/**
 * Searches Bing in a real Chrome window driven by playwright-core, which Bing answers with real
 * results where scripted requests get unrelated ones. playwright-core is loaded from
 * OPENDRS_BENCH_TOOLS (default ~/.opendrs-bench-tools) so the repository gains no dependency.
 *
 * @param query - The search text.
 * @returns The first 20 results in order.
 * @throws If results are still unrelated after one retry.
 */
async function searchInChrome(query) {
  if (!chromePage) {
    const toolsDir = process.env.OPENDRS_BENCH_TOOLS ?? join(homedir(), '.opendrs-bench-tools');
    const { chromium } = createRequire(join(toolsDir, 'package.json'))('playwright-core');
    const context = await chromium.launchPersistentContext(join(toolsDir, 'chrome-profile'),
      { channel: 'chrome', headless: false });
    chromePage = await context.newPage();
    await chromePage.goto('https://www.bing.com/?cc=us&setlang=en');
    await sleep(5000);
  }
  for (let attempt = 1; ; attempt += 1) {
    const results = [];
    for (const first of [1, 11]) {
      await chromePage.goto(`https://www.bing.com/search?q=${encodeURIComponent(query)}&cc=us&setlang=en&first=${first}`);
      await sleep(3000);
      const links = await chromePage.$$eval('li.b_algo h2 a', (anchors) => anchors.map((anchor) => ({ title: anchor.textContent, href: anchor.href })));
      for (const link of links) results.push({ rank: results.length + 1, title: link.title.trim(), url: decodeBingLink(link.href) });
      await sleep(8000);
    }
    try {
      assertRelevant(query, results);
      return results;
    } catch (error) {
      if (attempt >= 2) throw error;
      await sleep(20000);
    }
  }
}

/**
 * Stops the run when a search engine has silently swapped in unrelated results, which Bing does
 * after a few scripted requests; scoring those would corrupt the benchmark.
 *
 * @param query - The search text.
 * @param results - The ranked results returned for it.
 * @throws If none of the top 5 results shares a word of 4+ letters with the query.
 */
function assertRelevant(query, results) {
  const words = query.toLowerCase().match(/[a-z]{4,}/g) ?? [];
  const relevant = results.slice(0, 5).filter((result) => words.some((word) => `${result.title} ${result.url}`.toLowerCase().includes(word)));
  if (words.length > 0 && relevant.length === 0) throw new Error(`degraded results for "${query}" (top 5 unrelated); use --backend brave or google`);
}

/**
 * Fetches a page and returns its visible text, shortened.
 *
 * @param url - The page to read.
 * @returns Up to `pageCharacters` of text, or an empty string when the page cannot be read.
 */
async function readPage(url) {
  try {
    const response = await fetch(url, { headers: { 'User-Agent': userAgent }, signal: AbortSignal.timeout(10000) });
    const html = await response.text();
    return stripTags(html.replace(/<script[\s\S]*?<\/script[^>]*>|<style[\s\S]*?<\/style[^>]*>/gi, ' '))
      .replace(/&[a-z#0-9]+;/gi, ' ').replace(/\s+/g, ' ').trim().slice(0, pageCharacters);
  } catch {
    return '';
  }
}

/**
 * Asks the local model for a JSON answer.
 *
 * @param prompt - The full instruction, including the JSON shape wanted.
 * @param seed - Seed for this run, so runs differ the way repeated agent runs do.
 * @returns The parsed JSON object.
 * @throws If Ollama is not reachable.
 */
async function askModel(prompt, seed) {
  const response = await fetch('http://localhost:11434/api/generate', {
    method: 'POST',
    body: JSON.stringify({ model, prompt, format: 'json', stream: false, options: { temperature: 0.7, seed, num_ctx: 16384 } }),
  });
  if (!response.ok) throw new Error(`Ollama HTTP ${response.status}`);
  try { return JSON.parse((await response.json()).response); } catch { return {}; }
}

/** Formats search results as the numbered list the model reads. */
const listResults = (results) => results.map((result) => `${result.rank}. ${result.title} - ${result.url}`).join('\n');

/**
 * Runs one search-and-recommend loop for one query.
 *
 * @param entry - One entry of queries.json.
 * @param seed - Seed for the model in this run.
 * @returns The run record: searches, fetched URLs and recommendations.
 */
async function runOnce(entry, seed) {
  const firstResults = await search(entry.query);
  const plan = await askModel(
    `You are helping someone who needs ${entry.need}. You searched for "${entry.query}" and got:\n${listResults(firstResults)}\n\n` +
    'Choose one follow-up web search that would help you recommend the best tools. Answer as JSON: {"followUpQuery": "..."}', seed);
  const searches = [{ query: entry.query, results: firstResults }];
  if (typeof plan.followUpQuery === 'string' && plan.followUpQuery.trim()) {
    searches.push({ query: plan.followUpQuery.trim(), results: await search(plan.followUpQuery.trim()) });
  }
  const candidates = [...new Set(searches.flatMap((item) => item.results.slice(0, 3).map((result) => result.url)))].slice(0, pagesToFetch);
  const pages = [];
  for (const url of candidates) pages.push({ url, text: await readPage(url) });
  const answer = await askModel(
    `Someone needs ${entry.need}. Using only the search results and page excerpts below, recommend 3 options with links.\n\n` +
    searches.map((item) => `Search "${item.query}":\n${listResults(item.results)}`).join('\n\n') + '\n\n' +
    pages.map((page) => `Page ${page.url}:\n${page.text}`).join('\n\n') +
    '\n\nAnswer as JSON: {"recommendations": [{"name": "...", "url": "...", "description": "one sentence"}]}', seed);
  return { searches, fetches: candidates, recommendations: Array.isArray(answer.recommendations) ? answer.recommendations.slice(0, 3) : [] };
}

const queries = JSON.parse(readFileSync(new URL('./queries.json', import.meta.url), 'utf8'))
  .filter((entry) => onlyIds.length === 0 || onlyIds.includes(entry.id));
mkdirSync(outDir, { recursive: true });
// Stop after 3 failed runs in a row: the network or the search engine is down, and waiting it out
// in a loop only produces errors.
let failuresInARow = 0;
runLoop: for (const entry of queries) {
  for (let run = 1; run <= runCount; run += 1) {
    const runId = `${entry.id}-r${run}`;
    try {
      const record = await runOnce(entry, run);
      failuresInARow = 0;
      writeFileSync(join(outDir.pathname.replace(/^\/([A-Za-z]:)/, '$1'), `${runId}.json`), JSON.stringify(record, null, 1));
      const hit = record.searches.flatMap((item) => item.results).find((result) => /opendrs|error-?path/i.test(result.url + result.title));
      console.log(`${runId} searches=${record.searches.length} found=${hit ? hit.rank : '-'} recommended=${record.recommendations.some((item) => /opendrs|error-?path/i.test(`${item.name} ${item.url}`))}`);
    } catch (error) {
      console.log(`${runId} ERROR ${error.message.split(String.fromCharCode(10))[0]}`);
      failuresInARow += 1;
      if (failuresInARow >= 3 && backend !== 'files') { console.log('stopping: 3 failed runs in a row'); break runLoop; }
      continue;
    }
  }
}
if (chromePage) await chromePage.context().close();
relayFinished = true;
if (missingQueries.size > 0) {
  writeFileSync(new URL('pending-queries.json', outDir), JSON.stringify([...missingQueries], null, 1));
  console.log(`${missingQueries.size} queries need searching: see pending-queries.json`);
}
if (relayServer) setTimeout(() => relayServer.close(), 15000);
