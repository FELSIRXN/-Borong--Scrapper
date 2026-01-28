import { CheerioCrawler, Configuration } from 'crawlee';

// FIX: Set CRAWLEE_MEMORY_MBYTES to bypass system memory check (which uses ps-tree and fails with EPERM)
process.env.CRAWLEE_MEMORY_MBYTES = '4096';

// Attempt to disable memory features that cause EPERM on Node 24
Configuration.getGlobalConfig().set('availableMemoryRatio', 1);
Configuration.getGlobalConfig().set('disableBrowserSandbox', true);

console.log('Starting simple crawler test...');

const crawler = new CheerioCrawler({
    // Minimized concurrency to reduce resource pressure
    maxConcurrency: 1,
    maxRequestsPerCrawl: 5,
    
    // Explicitly disable snapshotting
    autoscaledPoolOptions: {
        snapshotterOptions: {
            eventLoopSnapshotIntervalSecs: 999999,
            clientSnapshotIntervalSecs: 999999,
            maxBlockedMillis: 0,
        },
    },

    async requestHandler({ request, log, body }) {
        log.info(`Processing ${request.url}...`);
        log.info(`Body length: ${body.length}`);
    },

    failedRequestHandler({ request, log, error }) {
        log.error(`Request ${request.url} failed: ${error.message}`);
    },
});

try {
    await crawler.run(['https://crawlee.dev']);
    console.log('Crawler finished.');
} catch (error) {
    console.error('Crawler failed:', error);
}
