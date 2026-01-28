import { CheerioCrawler, Configuration } from 'crawlee';

Configuration.getGlobalConfig().set('availableMemoryRatio', null);

const crawler = new CheerioCrawler({
    async requestHandler({ $, request, log }) {
        log.info(`Processing: ${request.url}`);
        log.info(`Title: ${$('title').text()}`);
        log.info(`Body length: ${$('body').html()?.length || 0}`);
    },
    autoscaledPoolOptions: {
        snapshotterOptions: {
            eventLoopSnapshotIntervalSecs: 0,
            clientSnapshotIntervalSecs: 0,
            maxBlockedMillis: 0,
        },
    },
});

await crawler.run(['https://example.com']);
console.log('Crawler finished');
