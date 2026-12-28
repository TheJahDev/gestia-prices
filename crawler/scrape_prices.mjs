/**
 * Gestia Prices — Scraper gratuito de precios (sin dependencias externas)
 * Compatible con GitHub Actions (Node 20+) y ejecución local.
 *
 * Uso:
 *   node scrape_prices.mjs
 *
 * Genera `prices-feed.json`, que luego puedes subir o exponer vía:
 *   - raw.githubusercontent.com/<tu-usuario>/<tu-repo>/main/prices-feed.json
 *   - Cloudflare R2 / Workers / Render
 */

import fs from 'node:fs/promises';

// Edita esta lista con URLs públicas de productos, catálogos o APIs JSON abiertas
// (Shopify `/products.json`, WooCommerce `/wp-json/wc/store/v1/products`, etc.).
const TARGETS = [
  // { name: 'Farmatodo', url: 'https://www.farmatodo.com.ve/', defaultCurrency: 'VES' },
  // { name: 'Gama', url: 'https://gamaenlinea.com/es/', defaultCurrency: 'VES' },
  // { name: 'Automercados Plaza', url: 'https://vallearriba.elplazas.com/', defaultCurrency: 'VES' },
  // { name: 'Producto HTML', url: 'https://tutienda.com/producto/harina-pan', defaultCurrency: 'USD' },
];

function parsePrice(raw) {
  if (typeof raw === 'number') return Number.isFinite(raw) && raw > 0 ? raw : 0;
  if (typeof raw !== 'string') return 0;
  const cleaned = raw.replace(/[^\d.,-]/g, '').trim();
  if (!cleaned) return 0;
  const lastDot = cleaned.lastIndexOf('.');
  const lastComma = cleaned.lastIndexOf(',');
  let normalized = cleaned;
  if (lastDot !== -1 && lastComma !== -1) {
    normalized =
      lastComma > lastDot
        ? cleaned.replace(/\./g, '').replace(',', '.')
        : cleaned.replace(/,/g, '');
  } else if (lastComma !== -1) {
    normalized =
      cleaned.length - lastComma - 1 <= 2 ? cleaned.replace(',', '.') : cleaned.replace(/,/g, '');
  }
  const n = Number(normalized);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

function normCurrency(raw, fallback = 'USD') {
  const up = String(raw || '').trim().toUpperCase();
  if (up === 'VES' || up === 'VEF' || up.startsWith('BS')) return 'VES';
  if (up === 'USD' || up === 'USDT' || up === '$') return 'USD';
  return fallback;
}

function extractJsonLd(html, url, store, fallbackCurrency) {
  const out = [];
  const regex = /<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
  const visit = (node, pName) => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) return node.forEach((n) => visit(n, pName));
    if (Array.isArray(node['@graph'])) visit(node['@graph'], pName);
    const t = Array.isArray(node['@type']) ? node['@type'].join(' ') : String(node['@type'] || '');
    if (t.toLowerCase().includes('product') && node.offers) {
      const offers = Array.isArray(node.offers) ? node.offers : [node.offers];
      for (const o of offers) {
        const price = parsePrice(o?.price ?? o?.lowPrice ?? o?.highPrice);
        if (price > 0) {
          out.push({
            productName: String(node.name || pName || 'Producto').slice(0, 120),
            store: String(o?.seller?.name || store).slice(0, 80),
            price: Number(price.toFixed(2)),
            currency: normCurrency(o?.priceCurrency, fallbackCurrency),
            isPromo: false,
            promoNote: '',
            sourceUrl: typeof o?.url === 'string' ? o.url : url,
            scrapedAt: new Date().toISOString().slice(0, 10),
          });
        }
      }
    }
  };
  let m;
  while ((m = regex.exec(html)) !== null) {
    try {
      visit(JSON.parse(m[1].trim()));
    } catch {
      // ignorar bloques malformados
    }
  }
  return out;
}

function extractMeta(html, url, store, fallbackCurrency) {
  const read = (key) => {
    const m =
      html.match(new RegExp(`<meta[^>]+(?:property|name)=["']${key}["'][^>]+content=["']([^"']+)["']`, 'i')) ||
      html.match(new RegExp(`<meta[^>]+content=["']([^"']+)["'][^>]+(?:property|name)=["']${key}["']`, 'i'));
    return m?.[1]?.trim() || '';
  };
  const price = parsePrice(read('product:price:amount') || read('og:price:amount'));
  if (price <= 0) return [];
  const title = read('og:title') || (html.match(/<title[^>]*>([^<]+)<\/title>/i)?.[1] || 'Producto').trim();
  return [
    {
      productName: title.slice(0, 120),
      store: (read('og:site_name') || store).slice(0, 80),
      price: Number(price.toFixed(2)),
      currency: normCurrency(read('product:price:currency') || read('og:price:currency'), fallbackCurrency),
      isPromo: false,
      promoNote: '',
      sourceUrl: url,
      scrapedAt: new Date().toISOString().slice(0, 10),
    },
  ];
}

function extractStoreJson(data, url, store, fallbackCurrency) {
  const arr = Array.isArray(data)
    ? data
    : data?.products || data?.items || data?.offers || [];
  const today = new Date().toISOString().slice(0, 10);
  const out = [];
  for (const it of arr.slice(0, 100)) {
    let price = parsePrice(it?.price ?? it?.sale_price);
    let currency = normCurrency(it?.currency, fallbackCurrency);
    let isPromo = false;
    let promoNote = '';
    if (Array.isArray(it?.variants) && it.variants[0]) {
      price = parsePrice(it.variants[0].price);
      const compare = parsePrice(it.variants[0].compare_at_price);
      if (compare > price && price > 0) {
        isPromo = true;
        promoNote = `Antes ${compare.toFixed(2)}`;
      }
    }
    if (it?.prices) {
      const div = Math.pow(10, Number(it.prices.currency_minor_unit) || 2);
      price = (Number(it.prices.price) || 0) / div;
      currency = normCurrency(it.prices.currency_code, fallbackCurrency);
    }
    if (price > 0) {
      out.push({
        productName: String(it.title || it.productName || it.name || 'Producto').slice(0, 120),
        store: String(it.store || it.vendor || store).slice(0, 80),
        price: Number(price.toFixed(2)),
        currency,
        isPromo,
        promoNote,
        sourceUrl: String(it.sourceUrl || it.permalink || it.url || url),
        scrapedAt: today,
      });
    }
  }
  return out;
}

async function run() {
  const items = [];
  for (const target of TARGETS) {
    try {
      const res = await fetch(target.url, {
        headers: {
          'User-Agent': 'Mozilla/5.0 (compatible; GestiaPriceBot/1.0)',
          'Accept-Language': 'es-VE,es;q=0.9,en;q=0.7',
        },
      });
      if (!res.ok) {
        console.warn(`[WARN] ${target.name}: HTTP ${res.status}`);
        continue;
      }
      const ct = (res.headers.get('content-type') || '').toLowerCase();
      const body = await res.text();
      if (ct.includes('json') || body.trimStart().startsWith('{') || body.trimStart().startsWith('[')) {
        items.push(...extractStoreJson(JSON.parse(body), target.url, target.name, target.defaultCurrency));
      } else {
        const ld = extractJsonLd(body, target.url, target.name, target.defaultCurrency);
        items.push(...(ld.length > 0 ? ld : extractMeta(body, target.url, target.name, target.defaultCurrency)));
      }
    } catch (err) {
      console.warn(`[ERR] ${target.name}:`, err.message);
    }
  }

  const output = {
    updatedAt: new Date().toISOString(),
    source: 'github-actions-scraper',
    items,
  };
  await fs.writeFile('prices-feed.json', JSON.stringify(output, null, 2), 'utf8');
  console.log(`Guardados ${items.length} registros en prices-feed.json`);
}

run();
