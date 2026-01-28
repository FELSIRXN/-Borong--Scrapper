import { Actor } from 'apify';
import { PlaywrightCrawler, Dataset, ProxyConfiguration, createPlaywrightRouter, Configuration } from 'crawlee';
import fs from 'fs';
import path from 'path';

// Fix for EPERM error on Node 24: Set fixed memory limit to bypass system memory check
process.env.CRAWLEE_MEMORY_MBYTES = '4096';
Configuration.getGlobalConfig().set('availableMemoryRatio', 1);

await Actor.init();

const input = await Actor.getInput() ?? {};
const {
    marketplaces = ['shopee'],
    searchKeywords = [],
    maxProductsPerMarketplace = 50,
    country = 'MY',
    includeReviews = false,
    includeSellerInfo = true,
    maxRequestsPerCrawl = 500,
} = input;

const proxyConfiguration = await Actor.createProxyConfiguration(input.proxyConfiguration);

const router = createPlaywrightRouter();

router.addHandler('SHOPEE_SEARCH', async ({ page, request, log }) => {
    log.info(`Processing Shopee search: ${request.url}`);
    
    // Shopee is dynamic, wait for items
            try {
                await page.waitForSelector('.shopee-search-item-result__item', { timeout: 15000 });
            } catch (e) {
                log.warning('Shopee items selector timeout. Trying fallback or page might be empty.');
                const title = await page.title();
                log.info(`Shopee Page Title: ${title}`);
                await page.screenshot({ path: 'storage/shopee_error.png' });
                const content = await page.content();
                log.info(`Shopee Page Content (first 500 chars): ${content.substring(0, 500)}`);
                try {
                    fs.writeFileSync('storage/shopee_debug.html', content);
                    log.info(`Shopee Page Content saved to storage/shopee_debug.html`);
                } catch (err) {
                    log.error('Failed to save Shopee debug HTML:', err);
                }
            }

            const products = await page.$$eval('.shopee-search-item-result__item', (items, { country }) => {
        return items.map(el => {
            const productLink = el.querySelector('a')?.getAttribute('href');
            const productName = el.querySelector('.ie3A+n')?.textContent?.trim();
            const price = el.querySelector('.ZEgDH9')?.textContent?.trim();
            const sold = el.querySelector('.r6HknA')?.textContent?.trim();
            const location = el.querySelector('.zGGwiV')?.textContent?.trim();

            if (!productLink || !productName) return null;

            return {
                marketplace: 'shopee',
                country,
                name: productName,
                price,
                sold,
                location,
                url: `https://shopee.com.my${productLink}`,
                scrapedAt: new Date().toISOString()
            };
        }).filter(p => p !== null);
    }, { country });

    await Dataset.pushData(products);
    log.info(`Scraped ${products.length} products from Shopee`);
});

router.addHandler('LAZADA_SEARCH', async ({ page, request, log }) => {
    log.info(`Processing Lazada search: ${request.url}`);
    
    // Try extracting data from window.pageData (JSON object often used by Lazada)
    const pageDataProducts = await page.evaluate(({ country }) => {
        if (window.pageData && window.pageData.mods && window.pageData.mods.listItems) {
            return window.pageData.mods.listItems.map(item => {
                let productLink = item.productUrl;
                if (productLink && productLink.startsWith('//')) productLink = 'https:' + productLink;
                
                return {
                    marketplace: 'lazada',
                    country,
                    name: item.name,
                    price: item.price?.toString(),
                    location: item.location,
                    url: productLink,
                    scrapedAt: new Date().toISOString()
                };
            });
        }
        return [];
    }, { country: 'MY' });

    if (pageDataProducts.length > 0) {
        await Dataset.pushData(pageDataProducts);
        log.info(`Scraped ${pageDataProducts.length} products from Lazada using window.pageData`);
        return;
    }

    // If we ended up on a product page (single item), scrape it
    const pageTitle = await page.title();
    if (pageTitle.includes('Lazada Malaysia') && !pageTitle.includes('Search')) {
         log.info('Detected Product Page instead of Search Results. Scraping single product...');
         const product = await page.evaluate(({ country, url }) => {
             const name = document.querySelector('.pdp-mod-product-badge-title')?.textContent?.trim() || document.title;
             const price = document.querySelector('.pdp-price_type_normal')?.textContent?.trim() 
                         || document.querySelector('.pdp-price')?.textContent?.trim();
             
             return {
                 marketplace: 'lazada',
                 country,
                 name,
                 price,
                 url,
                 scrapedAt: new Date().toISOString()
             };
         }, { country: 'MY', url: request.url });
         
         if (product.name) {
             await Dataset.pushData([product]);
             log.info(`Scraped single product: ${product.name}`);
             return;
         }
    }

    try {
        await page.waitForSelector('[data-qa-locator="product-item"]', { timeout: 15000 });
    } catch (e) {
        log.warning('Lazada items selector timeout.');
        const title = await page.title();
        log.info(`Lazada Page Title: ${title}`);
        await page.screenshot({ path: 'storage/lazada_error.png' });
        const content = await page.content();
        log.info(`Lazada Page Content (first 500 chars): ${content.substring(0, 500)}`);
        
        // Try to find any script with "window.pageData="
        const scriptContent = await page.$$eval('script', scripts => {
            const dataScript = scripts.find(s => s.textContent.includes('window.pageData='));
            return dataScript ? dataScript.textContent.substring(0, 200) : null;
        });
        if (scriptContent) {
            log.info(`Found script with pageData: ${scriptContent}...`);
        }
    }

    const products = await page.$$eval('[data-qa-locator="product-item"]', (items, { country }) => {
        return items.map(el => {
            // Try multiple selectors for robustness
            const productName = el.querySelector('.title, [class*="title"], [class*="name"]')?.textContent?.trim();
            const price = el.querySelector('.price, [class*="price"]')?.textContent?.trim();
            let productLink = el.querySelector('a')?.getAttribute('href');
            const location = el.querySelector('.location, [class*="location"]')?.textContent?.trim();

            if (!productLink || !productName) return null;
            if (productLink.startsWith('//')) productLink = 'https:' + productLink;

            return {
                marketplace: 'lazada',
                country,
                name: productName,
                price,
                location,
                url: productLink,
                scrapedAt: new Date().toISOString()
            };
        }).filter(p => p !== null);
    }, { country });

    if (products.length === 0) {
        log.warning('Found product items but failed to extract details. dumping first item HTML for debugging.');
        const firstItemHtml = await page.$eval('[data-qa-locator="product-item"]', el => el.outerHTML).catch(() => 'N/A');
        log.info(`First Item HTML: ${firstItemHtml.substring(0, 500)}`);
        
        // Dump full page content
        const content = await page.content();
        try {
            fs.writeFileSync('storage/lazada_debug.html', content);
            log.info(`Lazada Page Content saved to storage/lazada_debug.html`);
        } catch (err) {
            log.error('Failed to save Lazada debug HTML:', err);
        }
    }

    await Dataset.pushData(products);
    log.info(`Scraped ${products.length} products from Lazada`);
});

router.addHandler('TIKTOKSHOP_SEARCH', async ({ page, request, log }) => {
    log.info(`Processing TikTok Shop search: ${request.url}`);
    
    // Selectors for TikTok Shop might change, these are best effort based on typical class names
    // Often they use data-e2e attributes
    try {
        await page.waitForSelector('[data-e2e="search-product-item"]', { timeout: 15000 });
    } catch (e) {
        log.warning('TikTok Shop items selector timeout.');
        const title = await page.title();
        log.info(`TikTok Shop Page Title: ${title}`);
        await page.screenshot({ path: 'storage/tiktok_error.png' });
        const content = await page.content();
        log.info(`TikTok Shop Page Content (first 500 chars): ${content.substring(0, 500)}`);
    }

    const products = await page.$$eval('[data-e2e="search-product-item"]', (items, { country }) => {
        return items.map(el => {
            const productName = el.querySelector('[data-e2e="search-product-item-title"]')?.textContent?.trim();
            const price = el.querySelector('[data-e2e="search-product-item-price"]')?.textContent?.trim();
            let productLink = el.querySelector('a')?.getAttribute('href');
            const sold = el.querySelector('[data-e2e="search-product-item-sold"]')?.textContent?.trim();

            if (!productLink || !productName) return null;
            if (productLink.startsWith('/')) productLink = 'https://shop.tiktok.com' + productLink;

            return {
                marketplace: 'tiktokshop',
                country,
                name: productName,
                price,
                sold,
                url: productLink,
                scrapedAt: new Date().toISOString()
            };
        }).filter(p => p !== null);
    }, { country });

    await Dataset.pushData(products);
    log.info(`Scraped ${products.length} products from TikTok Shop`);
});

router.addHandler('AMAZON_SEARCH', async ({ page, request, log }) => {
    log.info(`Processing Amazon search: ${request.url}`);
    
    try {
        await page.waitForSelector('[data-component-type="s-search-result"]', { timeout: 15000 });
    } catch (e) {
        log.warning('Amazon items selector timeout.');
        const title = await page.title();
        log.info(`Amazon Page Title: ${title}`);
        await page.screenshot({ path: 'storage/amazon_error.png' });
        const content = await page.content();
        log.info(`Amazon Page Content (first 500 chars): ${content.substring(0, 500)}`);
        try {
            fs.writeFileSync('storage/amazon_debug.html', content);
            log.info(`Amazon Page Content saved to storage/amazon_debug.html`);
        } catch (err) {
            log.error('Failed to save Amazon debug HTML:', err);
        }
    }

    const products = await page.$$eval('[data-component-type="s-search-result"]', (items, { country }) => {
        return items.map(el => {
            // Updated selectors based on debug HTML
            const productName = el.querySelector('h2 span')?.textContent?.trim();
            
            // Price: prefer the offscreen text which is pre-formatted (e.g. "MYR 2,629.29")
            const price = el.querySelector('.a-price .a-offscreen')?.textContent?.trim();
            
            // Link: The A tag wraps the H2
            let productLink = el.querySelector('h2')?.closest('a')?.getAttribute('href');
            
            if (!productLink || !productName) return null;
            if (productLink.startsWith('/')) productLink = 'https://www.amazon.sg' + productLink;

            return {
                marketplace: 'amazon',
                country,
                name: productName,
                price,
                url: productLink,
                scrapedAt: new Date().toISOString()
            };
        }).filter(p => p !== null);
    }, { country });

    if (products.length === 0) {
        log.warning('Found search result items but failed to extract details. Dumping debug info.');
        const content = await page.content();
        try {
            fs.writeFileSync('storage/amazon_debug.html', content);
            log.info(`Amazon Page Content saved to storage/amazon_debug.html`);
        } catch (err) {
            log.error('Failed to save Amazon debug HTML:', err);
        }
    }

    await Dataset.pushData(products);
    log.info(`Scraped ${products.length} products from Amazon`);
});

router.addHandler('BORONG_SEARCH', async ({ page, request, log }) => {
    log.info(`Processing Borong search: ${request.url}`);
    
    // Borong uses a different structure. Assuming standard list items.
    // Need to be generic or update after first successful crawl
    try {
        // Wait for *some* content to load
        await page.waitForLoadState('networkidle', { timeout: 15000 });
    } catch (e) {
        log.warning('Borong networkidle timeout.');
        const title = await page.title();
        log.info(`Borong Page Title: ${title}`);
        await page.screenshot({ path: 'storage/borong_error.png' });
        const content = await page.content();
        log.info(`Borong Page Content (first 500 chars): ${content.substring(0, 500)}`);
    }

    // Specific selectors for Borong based on debug analysis
    const products = await page.$$eval('.product-card', (items, { country }) => {
        return items.map(el => {
            try {
                // Borong stores full product data in a JSON attribute 'product'
                const productJsonStr = el.getAttribute('product');
                if (productJsonStr) {
                    const data = JSON.parse(productJsonStr);
                    return {
                        marketplace: 'borong',
                        country,
                        name: data.product_name,
                        price: (data.price || data.wholesale_price)?.toString(),
                        sold: undefined,
                        location: data.company?.state || undefined,
                        url: data.listing_url || (data.product_name_url ? `https://market.borong.com/product/${data.product_name_url}` : null),
                        scrapedAt: new Date().toISOString(),
                        brand: data.brand?.brand_name || undefined,
                        supplier: data.company?.name || undefined
                    };
                }

                // Fallback to DOM scraping if JSON attribute is missing
                const name = el.querySelector('.product-name')?.textContent?.trim();
                const price = el.querySelector('.product-price')?.textContent?.trim();
                const supplier = el.querySelector('.product-card-supplier-name')?.textContent?.trim();
                const location = el.querySelector('.product-card-state-name')?.textContent?.trim();
                const link = el.querySelector('a')?.getAttribute('href');
                
                if (!name) return null;

                return {
                    marketplace: 'borong',
                    country,
                    name,
                    price,
                    location,
                    supplier,
                    url: link ? (link.startsWith('http') ? link : window.location.origin + link) : window.location.href,
                    scrapedAt: new Date().toISOString()
                };
            } catch (e) {
                return null;
            }
        }).filter(p => p !== null);
    }, { country });

    if (products.length === 0) {
                log.warning('No products found on Borong using generic selectors. Page might require specific selectors.');
                // Debug: log page title and generic body structure
                const title = await page.title();
                log.info(`Borong Page Title: ${title}`);
                const content = await page.content();
                log.info(`Borong Page Content (first 1000 chars): ${content.substring(0, 1000)}`);
                try {
                    fs.writeFileSync('storage/borong_debug.html', content);
                    log.info(`Borong Page Content saved to storage/borong_debug.html`);
                } catch (err) {
                    log.error('Failed to save Borong debug HTML:', err);
                }
            } else {
                await Dataset.pushData(products);
                log.info(`Scraped ${products.length} products from Borong`);
            }
});

router.addDefaultHandler(async ({ page, request, log }) => {
    console.log('Default handler called for:', request.url);
    log.warning(`No handler found for: ${request.url}`);
    const title = await page.title();
    log.info(`Page title: ${title}`);
});

const startUrls = [];

for (const marketplace of marketplaces) {
    for (const keyword of searchKeywords) {
        const encodedKeyword = encodeURIComponent(keyword);
        
        switch (marketplace.toLowerCase()) {
            case 'shopee':
                startUrls.push({
                    url: `https://shopee.com.my/search?keyword=${encodedKeyword}`,
                    label: 'SHOPEE_SEARCH',
                    userData: { marketplace: 'shopee', keyword }
                });
                break;
            case 'lazada':
                startUrls.push({
                    url: `https://www.lazada.com.my/catalog/?q=${encodedKeyword}`,
                    label: 'LAZADA_SEARCH',
                    userData: { marketplace: 'lazada', keyword }
                });
                break;
            case 'tiktokshop':
                // TikTok Shop search URL might vary. 
                startUrls.push({
                    url: `https://shop.tiktok.com/search/product?q=${encodedKeyword}&region=MY`,
                    label: 'TIKTOKSHOP_SEARCH',
                    userData: { marketplace: 'tiktokshop', keyword }
                });
                break;
            case 'amazon':
                // Using Amazon SG as proxy for region if Amazon MY doesn't exist (it doesn't really)
                startUrls.push({
                    url: `https://www.amazon.sg/s?k=${encodedKeyword}`,
                    label: 'AMAZON_SEARCH',
                    userData: { marketplace: 'amazon', keyword }
                });
                break;
            case 'borong':
                // Borong URL guess: https://market.borong.com/products?search=laptop
                // Removing /my as it caused 404
                startUrls.push({
                    url: `https://market.borong.com/products?search=${encodedKeyword}`,
                    label: 'BORONG_SEARCH',
                    userData: { marketplace: 'borong', keyword }
                });
                break;
            default:
                console.warn(`Unknown marketplace: ${marketplace}`);
        }
    }
}

if (startUrls.length === 0) {
    await Actor.fail('No valid start URLs generated. Please provide search keywords and select at least one marketplace.');
}

console.log(`Generated ${startUrls.length} start URLs:`, JSON.stringify(startUrls, null, 2));

const crawler = new PlaywrightCrawler({
    proxyConfiguration,
    maxRequestsPerCrawl,
    requestHandler: router,
    maxConcurrency: 2, // Lower concurrency for browser crawler
    maxRequestRetries: 2,
    requestHandlerTimeoutSecs: 120, // Longer timeout for browser loading
    failedRequestHandler: async ({ request, error, log }) => {
        log.error(`Request ${request.url} failed: ${error.message}`);
    },
    headless: true,
});

console.log('Starting crawler with URLs:', startUrls.map(u => u.url));
await crawler.run(startUrls);

await Actor.exit();
