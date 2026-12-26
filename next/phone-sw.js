(function initXingyuePhoneWorker(scope) {
    'use strict';

    const injectedPaths = (() => {
        try { return ["/","/agent-client.js","/api-settings.js","/app-settings.js","/app-shell.js","/assets/ethan-human.png","/assets/ethan-wolf.png","/attachment-content.js","/backup-manager.js","/chat-client.js","/cloud-library.js","/context-assembler.js","/device-pairing-panel.js","/diary-intent.js","/drawing-manager.js","/health-calendar.js","/health-manager.js","/history-tool-policy.js","/host-sync-client.js","/icons/app-icon.png","/identity-core-panel.js","/index.html","/library/app.js","/library/assets/doctor-office-clean.png","/library/assets/hero-cats.png","/library/assets/memory-covers-cats.png","/library/assets/memory-covers.png","/library/assets/mobile-study-clean.png","/library/assets/study-cats-v2.png","/library/assets/study-cats.png","/library/assets/study-clean.png","/library/auth-client.js","/library/cloud-view.css","/library/content-format.js","/library/gate.css","/library/gate.html","/library/gate.js","/library/index.html","/library/phone-refinements.css","/library/portable-host-panel.js","/library/runtime-config.js","/library/styles.css","/library/transport.js","/manifest.json","/memory-candidate-intent.js","/memory-governance-panel.js","/memory-overview-panel.js","/memory-sources-panel.js","/memory-vault-router.js","/migration-panel.js","/mobile-cabin.css","/mobile-cabin.js","/mobile-diary-client.js","/mobile-integration.css","/mobile-library.js","/mobile-runtime.js","/openai-compatible.js","/phone-appearance-panel.js","/phone-appearance.js","/phone-boot.js","/phone-display-info.js","/phone-themes.css","/phone-update.js","/portable-worldbook-panel.js","/portable-worldbook.js","/recent-life.js","/rich-content.js","/rolling-continuity.js","/script.js","/session-checkpoint-panel.js","/session-manager.js","/speech-director.js","/style.css","/sync-queue.js","/task-center-panel.js","/title-generator.js","/vendor/fonts/KaTeX_AMS-Regular.ttf","/vendor/fonts/KaTeX_AMS-Regular.woff","/vendor/fonts/KaTeX_AMS-Regular.woff2","/vendor/fonts/KaTeX_Caligraphic-Bold.ttf","/vendor/fonts/KaTeX_Caligraphic-Bold.woff","/vendor/fonts/KaTeX_Caligraphic-Bold.woff2","/vendor/fonts/KaTeX_Caligraphic-Regular.ttf","/vendor/fonts/KaTeX_Caligraphic-Regular.woff","/vendor/fonts/KaTeX_Caligraphic-Regular.woff2","/vendor/fonts/KaTeX_Fraktur-Bold.ttf","/vendor/fonts/KaTeX_Fraktur-Bold.woff","/vendor/fonts/KaTeX_Fraktur-Bold.woff2","/vendor/fonts/KaTeX_Fraktur-Regular.ttf","/vendor/fonts/KaTeX_Fraktur-Regular.woff","/vendor/fonts/KaTeX_Fraktur-Regular.woff2","/vendor/fonts/KaTeX_Main-Bold.ttf","/vendor/fonts/KaTeX_Main-Bold.woff","/vendor/fonts/KaTeX_Main-Bold.woff2","/vendor/fonts/KaTeX_Main-BoldItalic.ttf","/vendor/fonts/KaTeX_Main-BoldItalic.woff","/vendor/fonts/KaTeX_Main-BoldItalic.woff2","/vendor/fonts/KaTeX_Main-Italic.ttf","/vendor/fonts/KaTeX_Main-Italic.woff","/vendor/fonts/KaTeX_Main-Italic.woff2","/vendor/fonts/KaTeX_Main-Regular.ttf","/vendor/fonts/KaTeX_Main-Regular.woff","/vendor/fonts/KaTeX_Main-Regular.woff2","/vendor/fonts/KaTeX_Math-BoldItalic.ttf","/vendor/fonts/KaTeX_Math-BoldItalic.woff","/vendor/fonts/KaTeX_Math-BoldItalic.woff2","/vendor/fonts/KaTeX_Math-Italic.ttf","/vendor/fonts/KaTeX_Math-Italic.woff","/vendor/fonts/KaTeX_Math-Italic.woff2","/vendor/fonts/KaTeX_SansSerif-Bold.ttf","/vendor/fonts/KaTeX_SansSerif-Bold.woff","/vendor/fonts/KaTeX_SansSerif-Bold.woff2","/vendor/fonts/KaTeX_SansSerif-Italic.ttf","/vendor/fonts/KaTeX_SansSerif-Italic.woff","/vendor/fonts/KaTeX_SansSerif-Italic.woff2","/vendor/fonts/KaTeX_SansSerif-Regular.ttf","/vendor/fonts/KaTeX_SansSerif-Regular.woff","/vendor/fonts/KaTeX_SansSerif-Regular.woff2","/vendor/fonts/KaTeX_Script-Regular.ttf","/vendor/fonts/KaTeX_Script-Regular.woff","/vendor/fonts/KaTeX_Script-Regular.woff2","/vendor/fonts/KaTeX_Size1-Regular.ttf","/vendor/fonts/KaTeX_Size1-Regular.woff","/vendor/fonts/KaTeX_Size1-Regular.woff2","/vendor/fonts/KaTeX_Size2-Regular.ttf","/vendor/fonts/KaTeX_Size2-Regular.woff","/vendor/fonts/KaTeX_Size2-Regular.woff2","/vendor/fonts/KaTeX_Size3-Regular.ttf","/vendor/fonts/KaTeX_Size3-Regular.woff","/vendor/fonts/KaTeX_Size3-Regular.woff2","/vendor/fonts/KaTeX_Size4-Regular.ttf","/vendor/fonts/KaTeX_Size4-Regular.woff","/vendor/fonts/KaTeX_Size4-Regular.woff2","/vendor/fonts/KaTeX_Typewriter-Regular.ttf","/vendor/fonts/KaTeX_Typewriter-Regular.woff","/vendor/fonts/KaTeX_Typewriter-Regular.woff2","/vendor/katex.min.css","/vendor/katex.min.js","/vendor/marked.umd.js","/vendor/react-dom.production.min.js","/vendor/react.production.min.js","/vendor/supabase.js","/vendor/tailwind.css","/video-client.js","/video-settings-panel.js","/voice-manager.js"]; } catch { return []; }
    })();
    const injectedVersion = 'phone-r24';
    const releaseVersionValue = injectedVersion.includes('PHONE_RELEASE') ? 'phone-dev' : injectedVersion;
    const releaseVersion = String(releaseVersionValue || 'phone-dev').replace(/[^a-zA-Z0-9._-]/g, '_');
    const scopeUrl = new URL('./', scope.location.href);
    const scopePath = scopeUrl.pathname;
    const cachePrefix = `xingyue-phone-cache-${encodeURIComponent(scopePath)}-`;
    const cacheName = `${cachePrefix}${releaseVersion}`;
    const managedPaths = new Set();
    const STATIC_EXTENSION = /\.(?:html?|js|jsx|css|png|woff2?|ttf|otf)$/i;
    const SAFE_QUERY = /^\?(?:v|version)=[a-zA-Z0-9._~-]+$/i;
    const SENSITIVE_SEGMENT = /^(?:api|token|password|secret)$/i;

    function relativePath(url) {
        if (url.origin !== scopeUrl.origin || !url.pathname.startsWith(scopePath)) return null;
        const relative = url.pathname.slice(scopePath.length);
        return relative || './';
    }

    function addManagedPath(rawPath) {
        if (typeof rawPath !== 'string' || !rawPath.trim()) return;
        const text = rawPath.trim();
        let url;
        try {
            // The builder emits paths with a leading slash relative to the /next/ scope.
            url = new URL(text.startsWith('/') ? `./${text.slice(1)}` : text, scopeUrl.href);
        } catch { return; }
        const relative = relativePath(url);
        if (relative === null || url.hash) return;
        managedPaths.add(relative);
        managedPaths.add(`./${relative === './' ? '' : relative}`);
    }

    if (Array.isArray(injectedPaths)) injectedPaths.forEach(addManagedPath);

    function isReleaseManifest(url) {
        const relative = relativePath(url);
        return relative === 'release-manifest.json' || relative === './release-manifest.json';
    }

    function isSensitivePath(relative) {
        return relative.split('/').some(segment => SENSITIVE_SEGMENT.test(segment) || /(?:token|password|secret)/i.test(segment));
    }

    function isManagedStatic(url) {
        if (isReleaseManifest(url)) return false;
        const relative = relativePath(url);
        if (relative === null || isSensitivePath(relative)) return false;
        if (url.search && !SAFE_QUERY.test(url.search)) return false;
        if (!managedPaths.has(relative) && !managedPaths.has(relative.replace(/^\.\//, ''))) return false;
        return relative === './' || relative === '' || relative.endsWith('/index.html') || relative === 'index.html'
            || relative.endsWith('/manifest.json') || relative === 'manifest.json'
            || STATIC_EXTENSION.test(relative);
    }

    async function networkFirst(request) {
        const cache = await caches.open(cacheName);
        try {
            const response = await fetch(request);
            if (response.ok) await cache.put(request, response.clone());
            return response;
        } catch {
            const cached = await cache.match(request);
            if (cached) return cached;
            throw new Error('phone-static-network-unavailable');
        }
    }

    scope.addEventListener('install', event => {
        event.waitUntil(Promise.resolve(scope.skipWaiting()));
    });

    scope.addEventListener('activate', event => {
        event.waitUntil(
            caches.keys()
                .then(keys => Promise.all(keys
                    .filter(key => key.startsWith(cachePrefix) && key !== cacheName)
                    .map(key => caches.delete(key))))
                .then(() => scope.clients.claim()),
        );
    });

    scope.addEventListener('fetch', event => {
        const request = event.request;
        if (request.method !== 'GET') return;
        const url = new URL(request.url);
        if (isReleaseManifest(url)) {
            event.respondWith(fetch(request));
            return;
        }
        if (!isManagedStatic(url)) return;
        event.respondWith(networkFirst(request));
    });
})(self);
