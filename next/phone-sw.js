(function initXingyuePhoneWorker(scope) {
    'use strict';

    const injectedPaths = (() => {
        try { return ["/","/agent-client.js","/api-settings.js","/app-settings.js","/app-shell.js","/assets/ethan-human.png","/assets/ethan-wolf.png","/attachment-content.js","/backup-manager.js","/chat-client.js","/cloud-library.js","/context-assembler.js","/device-pairing-panel.js","/diary-intent.js","/drawing-manager.js","/health-calendar.js","/health-manager.js","/history-tool-policy.js","/host-sync-client.js","/icons/app-icon.png","/identity-core-panel.js","/index.html","/library/app.js","/library/assets/doctor-office-clean.png","/library/assets/hero-cats.png","/library/assets/memory-covers-cats.png","/library/assets/memory-covers.png","/library/assets/mobile-study-clean.png","/library/assets/study-cats-v2.png","/library/assets/study-cats.png","/library/assets/study-clean.png","/library/auth-client.js","/library/cloud-view.css","/library/content-format.js","/library/gate.css","/library/gate.html","/library/gate.js","/library/index.html","/library/phone-refinements.css","/library/portable-host-panel.js","/library/runtime-config.js","/library/styles.css","/library/transport.js","/manifest.json","/memory-candidate-intent.js","/memory-governance-panel.js","/memory-overview-panel.js","/memory-sources-panel.js","/memory-vault-router.js","/migration-panel.js","/mobile-cabin.css","/mobile-cabin.js","/mobile-diary-client.js","/mobile-integration.css","/mobile-library.js","/mobile-runtime.js","/openai-compatible.js","/phone-appearance-panel.js","/phone-appearance.js","/phone-boot.js","/phone-display-info.js","/phone-themes.css","/phone-update.js","/portable-worldbook-panel.js","/portable-worldbook.js","/recent-life.js","/rich-content.js","/rolling-continuity.js","/script.js","/session-checkpoint-panel.js","/session-manager.js","/speech-director.js","/style.css","/sync-queue.js","/task-center-panel.js","/title-generator.js","/vendor/fonts/KaTeX_AMS-Regular.ttf","/vendor/fonts/KaTeX_AMS-Regular.woff","/vendor/fonts/KaTeX_AMS-Regular.woff2","/vendor/fonts/KaTeX_Caligraphic-Bold.ttf","/vendor/fonts/KaTeX_Caligraphic-Bold.woff","/vendor/fonts/KaTeX_Caligraphic-Bold.woff2","/vendor/fonts/KaTeX_Caligraphic-Regular.ttf","/vendor/fonts/KaTeX_Caligraphic-Regular.woff","/vendor/fonts/KaTeX_Caligraphic-Regular.woff2","/vendor/fonts/KaTeX_Fraktur-Bold.ttf","/vendor/fonts/KaTeX_Fraktur-Bold.woff","/vendor/fonts/KaTeX_Fraktur-Bold.woff2","/vendor/fonts/KaTeX_Fraktur-Regular.ttf","/vendor/fonts/KaTeX_Fraktur-Regular.woff","/vendor/fonts/KaTeX_Fraktur-Regular.woff2","/vendor/fonts/KaTeX_Main-Bold.ttf","/vendor/fonts/KaTeX_Main-Bold.woff","/vendor/fonts/KaTeX_Main-Bold.woff2","/vendor/fonts/KaTeX_Main-BoldItalic.ttf","/vendor/fonts/KaTeX_Main-BoldItalic.woff","/vendor/fonts/KaTeX_Main-BoldItalic.woff2","/vendor/fonts/KaTeX_Main-Italic.ttf","/vendor/fonts/KaTeX_Main-Italic.woff","/vendor/fonts/KaTeX_Main-Italic.woff2","/vendor/fonts/KaTeX_Main-Regular.ttf","/vendor/fonts/KaTeX_Main-Regular.woff","/vendor/fonts/KaTeX_Main-Regular.woff2","/vendor/fonts/KaTeX_Math-BoldItalic.ttf","/vendor/fonts/KaTeX_Math-BoldItalic.woff","/vendor/fonts/KaTeX_Math-BoldItalic.woff2","/vendor/fonts/KaTeX_Math-Italic.ttf","/vendor/fonts/KaTeX_Math-Italic.woff","/vendor/fonts/KaTeX_Math-Italic.woff2","/vendor/fonts/KaTeX_SansSerif-Bold.ttf","/vendor/fonts/KaTeX_SansSerif-Bold.woff","/vendor/fonts/KaTeX_SansSerif-Bold.woff2","/vendor/fonts/KaTeX_SansSerif-Italic.ttf","/vendor/fonts/KaTeX_SansSerif-Italic.woff","/vendor/fonts/KaTeX_SansSerif-Italic.woff2","/vendor/fonts/KaTeX_SansSerif-Regular.ttf","/vendor/fonts/KaTeX_SansSerif-Regular.woff","/vendor/fonts/KaTeX_SansSerif-Regular.woff2","/vendor/fonts/KaTeX_Script-Regular.ttf","/vendor/fonts/KaTeX_Script-Regular.woff","/vendor/fonts/KaTeX_Script-Regular.woff2","/vendor/fonts/KaTeX_Size1-Regular.ttf","/vendor/fonts/KaTeX_Size1-Regular.woff","/vendor/fonts/KaTeX_Size1-Regular.woff2","/vendor/fonts/KaTeX_Size2-Regular.ttf","/vendor/fonts/KaTeX_Size2-Regular.woff","/vendor/fonts/KaTeX_Size2-Regular.woff2","/vendor/fonts/KaTeX_Size3-Regular.ttf","/vendor/fonts/KaTeX_Size3-Regular.woff","/vendor/fonts/KaTeX_Size3-Regular.woff2","/vendor/fonts/KaTeX_Size4-Regular.ttf","/vendor/fonts/KaTeX_Size4-Regular.woff","/vendor/fonts/KaTeX_Size4-Regular.woff2","/vendor/fonts/KaTeX_Typewriter-Regular.ttf","/vendor/fonts/KaTeX_Typewriter-Regular.woff","/vendor/fonts/KaTeX_Typewriter-Regular.woff2","/vendor/katex.min.css","/vendor/katex.min.js","/vendor/marked.umd.js","/vendor/react-dom.production.min.js","/vendor/react.production.min.js","/vendor/supabase.js","/vendor/tailwind.css","/video-client.js","/video-settings-panel.js","/voice-manager.js"]; } catch { return []; }
    })();
    const injectedVersion = 'phone-r25';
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

    // Only a manifest-verified same-origin static release can become active.
    // The separate preparing cache is never served to pages. The old worker
    // and old usable cache stay in place if any essential resource fails.
    const stagedCacheName = cacheName + '-preparing';
    const readyUrl = new URL('./__xingyue_static_ready__?v=' + encodeURIComponent(releaseVersion), scopeUrl).href;
    const manifestUrl = new URL('./release-manifest.json', scopeUrl).href;
    const essential = path => /[.](?:html?|js|jsx|css|woff2)$/i.test(path)
        || path === 'manifest.json' || path === 'icons/app-icon.png';
    const rowPath = url => {
        const relative = relativePath(url);
        if (relative === './' || relative === '') return 'index.html';
        if (relative && relative.endsWith('/')) return relative + 'index.html';
        return relative;
    };
    const validRow = row => row && typeof row.path === 'string'
        && /^[a-zA-Z0-9._/-]+$/.test(row.path) && !row.path.startsWith('/')
        && !row.path.split('/').some(part => !part || part === '.' || part === '..')
        && !isSensitivePath(row.path)
        && Number.isSafeInteger(row.bytes) && row.bytes > 0
        && /^[a-fA-F0-9]{64}$/.test(row.sha256 || '');
    const sourceUrl = row => {
        const url = new URL('./' + row.path, scopeUrl);
        if (/[.](?:js|jsx|css)$/i.test(row.path) || row.path === 'manifest.json') {
            url.searchParams.set('v', releaseVersion);
        }
        return url;
    };
    const aliasesFor = row => {
        const keys = new Set([sourceUrl(row).href, new URL('./' + row.path, scopeUrl).href]);
        if (row.path === 'index.html') keys.add(scopeUrl.href);
        if (row.path.endsWith('/index.html')) {
            keys.add(new URL('./' + row.path.slice(0, -'index.html'.length), scopeUrl).href);
        }
        return [...keys];
    };
    const bytesSha = async bytes => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), b => b.toString(16).padStart(2, '0')).join('');
    const verifyResponse = async (response, row) => {
        if (!response || !response.ok || response.type === 'opaque') return false;
        const bytes = await response.clone().arrayBuffer();
        return bytes.byteLength === row.bytes && await bytesSha(bytes) === row.sha256.toLowerCase();
    };
    const networkStatic = async (url, row) => {
        const response = await fetch(new Request(url, { cache: 'no-store', credentials: 'omit', redirect: 'error' }));
        if (response.redirected || new URL(response.url).origin !== scopeUrl.origin || !await verifyResponse(response, row)) {
            throw new Error('phone-static-integrity-failed: ' + row.path);
        }
        return response;
    };
    async function verifiedManifest() {
        const response = await fetch(new Request(manifestUrl, { cache: 'no-store', credentials: 'omit', redirect: 'error' }));
        if (!response.ok || response.redirected || new URL(response.url).origin !== scopeUrl.origin) throw new Error('phone-manifest-unavailable');
        const manifest = await response.json();
        if (manifest?.parameters?.releaseVersion !== releaseVersion || !Array.isArray(manifest.files)) throw new Error('phone-manifest-version-mismatch');
        const rows = new Map();
        for (const row of manifest.files) {
            if (!validRow(row) || rows.has(row.path)) throw new Error('phone-manifest-invalid-row');
            const url = new URL('./' + row.path, scopeUrl);
            if (row.path !== 'phone-sw.js' && !isManagedStatic(url)) throw new Error('phone-manifest-outside-static-whitelist');
            rows.set(row.path, { path: row.path, bytes: row.bytes, sha256: row.sha256.toLowerCase() });
        }
        // The managed resource list comes from the offline builder. Do not let
        // a truncated manifest claim a missing critical file was unneeded.
        const expected = new Set(injectedPaths.filter(path => path !== '/').map(path => path.replace(/^\//, '')));
        if (rows.size !== expected.size + 1 || !rows.has('phone-sw.js') || [...expected].some(path => !rows.has(path))) throw new Error('phone-manifest-incomplete');
        const files = [...expected].sort().map(path => rows.get(path));
        const needed = files.filter(row => essential(row.path));
        if (!needed.some(row => row.path === 'index.html') || !needed.some(row => row.path === 'mobile-runtime.js') || !needed.some(row => row.path === 'script.js')) throw new Error('phone-manifest-critical-missing');
        return { version: releaseVersion, files, required: needed.map(row => row.path) };
    }
    const readReady = async () => {
        try {
            if (!(await caches.keys()).includes(cacheName)) return null;
            const cache = await caches.open(cacheName);
            const marker = await cache.match(readyUrl);
            if (!marker) return null;
            const data = await marker.json();
            if (data.version !== releaseVersion || !Array.isArray(data.files) || !Array.isArray(data.required)) return null;
            const known = new Set(injectedPaths.filter(path => path !== '/').map(path => path.replace(/^\//, '')));
            if (data.files.length !== known.size || data.files.some(row => !validRow(row) || !known.has(row.path))) return null;
            if (new Set(data.files.map(row => row.path)).size !== known.size) return null;
            if (JSON.stringify(data.required) !== JSON.stringify(data.files.filter(row => essential(row.path)).map(row => row.path))) return null;
            return { cache, data };
        } catch (_) { return null; }
    };
    const fullyReady = async () => {
        const ready = await readReady();
        if (!ready) return false;
        const rows = ready.data.files.filter(row => essential(row.path));
        for (const row of rows) {
            for (const key of aliasesFor(row)) {
                if (!await verifyResponse(await ready.cache.match(key), row)) return false;
            }
        }
        return true;
    };
    let preparation = null;
    async function prepareRelease() {
        const desired = await verifiedManifest();
        const existing = await readReady();
        if (existing && JSON.stringify(existing.data) === JSON.stringify(desired) && await fullyReady()) return;
        // A different set of assets under the same already-ready version is a
        // real version collision. Do not overwrite a currently usable cache.
        if (existing && JSON.stringify(existing.data) !== JSON.stringify(desired) && await fullyReady()) throw new Error('phone-release-version-collision');
        // An invalid marker does not make retained static bytes trustworthy,
        // nor does it require throwing them away. Reuse only bytes verified
        // anew against the freshly fetched same-version public manifest.
        const retained = existing?.cache || ((await caches.keys()).includes(cacheName)
            ? await caches.open(cacheName) : null);
        const stage = await caches.open(stagedCacheName);
        try {
            const rows = desired.files.filter(row => essential(row.path));
            let cursor = 0;
            const fetchNext = async () => {
                while (cursor < rows.length) {
                    const row = rows[cursor++];
                    const primary = sourceUrl(row);
                    let response = await stage.match(primary.href);
                    let verified = await verifyResponse(response, row);
                    if (!verified && retained) {
                        for (const key of aliasesFor(row)) {
                            const candidate = await retained.match(key);
                            if (await verifyResponse(candidate, row)) {
                                response = candidate;
                                verified = true;
                                break;
                            }
                        }
                    }
                    if (!verified) response = await networkStatic(primary.href, row);
                    for (const key of aliasesFor(row)) await stage.put(key, response.clone());
                }
            };
            // Limit parallel requests: online app initialization is never held
            // behind this background install; large optional artwork is lazy.
            const fetched = await Promise.allSettled(Array.from({ length: 5 }, fetchNext));
            const rejected = fetched.find(item => item.status === 'rejected');
            if (rejected) throw rejected.reason;
            // No old cache has been touched. Verify evidence, then publish.
            for (const row of rows) for (const key of aliasesFor(row)) {
                if (!await verifyResponse(await stage.match(key), row)) throw new Error('phone-preparation-incomplete: ' + row.path);
            }
            const target = await caches.open(cacheName);
            await target.delete(readyUrl);
            for (const row of rows) for (const key of aliasesFor(row)) {
                await target.put(key, await stage.match(key));
            }
            await target.put(readyUrl, new Response(JSON.stringify(desired), { headers: { 'Content-Type': 'application/json' } }));
            if (!await fullyReady()) {
                await target.delete(readyUrl);
                throw new Error('phone-release-not-ready');
            }
        } finally {
            // Only our temporary candidate cache may be discarded on failure.
            await caches.delete(stagedCacheName).catch(() => false);
        }
    }
    const prepareOnce = () => {
        if (!preparation) preparation = prepareRelease().finally(() => { preparation = null; });
        return preparation;
    };
    const unavailable = () => new Response('Phone static release not ready', { status: 503, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
    // Install is not the only time an active worker can need preparation:
    // its local ready marker can be lost or damaged. Use the existing
    // single-flight preparation, not worker re-registration or an unchecked
    // network response. A failed wave never starts repeated asset retries;
    // the next ordinary entry navigation may try once again.
    let recoveryFailed = false;
    const isEntryNavigation = (request, path) => request.mode === 'navigate' && path === 'index.html';
    async function recoverReady(request, path, revalidate = false) {
        if (recoveryFailed && !preparation) return null;
        try {
            // A concurrent request may already have finished rebuilding the
            // marker while this request awaited its initial cache read.
            if (!revalidate && !preparation) {
                const existing = await readReady();
                if (existing) return existing;
            }
            await prepareOnce();
            const ready = await readReady();
            recoveryFailed = !ready;
            return ready;
        } catch (_) {
            recoveryFailed = true;
            return null;
        }
    }
    async function responseFromReady(ready, request, path) {
        const row = ready?.data.files.find(value => value.path === path);
        if (!ready || !row) return null;
        try {
            const cached = await ready.cache.match(request) || await ready.cache.match(sourceUrl(row).href);
            if (await verifyResponse(cached, row)) return cached;
            // Ordinary asset damage retains the original verified per-file
            // repair path. Do not cache API/auth/private responses.
            const response = await networkStatic(sourceUrl(row).href, row);
            for (const key of aliasesFor(row)) await ready.cache.put(key, response.clone());
            return response;
        } catch (_) { return null; }
    }
    async function serveVerified(request, url) {
        const query = url.searchParams.get('v') || url.searchParams.get('version');
        if (query && query !== releaseVersion) {
            // Never load a different deployed version's bytes into an old
            // page's query URL. A still-available exact previous cache is OK.
            if (/^[a-zA-Z0-9._-]+$/.test(query)) {
                const oldName = cachePrefix + query;
                if ((await caches.keys()).includes(oldName)) {
                    const old = await (await caches.open(oldName)).match(request);
                    if (old) return old;
                }
            }
            return unavailable();
        }
        const path = rowPath(url);
        if (isEntryNavigation(request, path)) recoveryFailed = false;
        let ready = await readReady();
        let attempted = false;
        if (!ready) {
            attempted = true;
            ready = await recoverReady(request, path);
            if (!ready) return unavailable();
        }
        const response = await responseFromReady(ready, request, path);
        if (response) return response;
        // A structurally valid marker may also claim a wrong digest. If a
        // critical resource cannot be verified using it, allow one strict
        // manifest re-preparation. A single request never loops or recurses.
        if (!attempted && essential(path || '')) {
            const repaired = await recoverReady(request, path, true);
            if (repaired) return await responseFromReady(repaired, request, path) || unavailable();
        }
        return unavailable();
    }
    async function retirePreviousCaches() {
        const keys = await caches.keys();
        await Promise.all(keys.filter(key => key.startsWith(cachePrefix) && key !== cacheName && key !== stagedCacheName).map(key => caches.delete(key)));
        return !(await caches.keys()).some(key => key.startsWith(cachePrefix) && key !== cacheName && key !== stagedCacheName);
    }
    scope.addEventListener('install', event => {
        event.waitUntil(prepareOnce().then(() => scope.skipWaiting()));
    });
    scope.addEventListener('activate', event => {
        event.waitUntil((async () => {
            if (!await fullyReady()) throw new Error('phone-activation-not-ready');
            // Remove older scope caches only after the verified new release
            // has all required URL variants. No old data/cache cleared to
            // make a failed install pass.
            // Claim only after verification. Claim first so an old worker
            // cannot receive new fetches while its old cache is being retired.
            await scope.clients.claim();
            await retirePreviousCaches();
        })());
    });
    scope.addEventListener('message', event => {
        if (event.data?.type !== 'PHONE_OFFLINE_STATUS' || !event.ports?.[0]) return;
        event.waitUntil((async () => {
            const ready = await fullyReady().catch(() => false);
            // A request already in flight in the retired worker may recreate
            // its old CacheStorage key just after activation. Only after the
            // new release is independently verified, finish retiring it here.
            const retired = ready && await retirePreviousCaches().catch(() => false);
            event.ports[0].postMessage({ releaseVersion, offlineReady: ready && retired });
        })());
    });
    scope.addEventListener('fetch', event => {
        const req = event.request;
        if (req.method !== 'GET') return;
        const url = new URL(req.url);
        if (isReleaseManifest(url)) {
            event.respondWith(fetch(req));
            return;
        }
        if (req.headers.has('authorization') || !isManagedStatic(url)) return;
        event.respondWith(serveVerified(req, url));
    });
})(self);
