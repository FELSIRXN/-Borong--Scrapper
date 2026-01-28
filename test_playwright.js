import { chromium } from 'playwright';

(async () => {
    try {
        console.log('Launching browser...');
        const browser = await chromium.launch();
        console.log('Browser launched.');
        await browser.close();
        console.log('Browser closed.');
    } catch (e) {
        console.error('Playwright failed:', e);
        process.exit(1);
    }
})();
