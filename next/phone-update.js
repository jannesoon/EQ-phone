(function initXingyuePhoneUpdate(global) {
    'use strict';

    const navigatorRef = global.navigator || {};
    const serviceWorker = navigatorRef.serviceWorker;
    const locationRef = global.location || {};
    let registrationPromise = null;

    function isElectron() {
        const userAgent = String(navigatorRef.userAgent || '');
        return /Electron/i.test(userAgent)
            || global.xingyueDesktop?.isDesktop === true
            || global.process?.versions?.electron;
    }

    function canRegister() {
        return locationRef.protocol === 'https:'
            && !isElectron()
            && serviceWorker
            && typeof serviceWorker.register === 'function';
    }

    function registerPhoneWorker() {
        if (!canRegister()) return Promise.resolve(null);
        if (!registrationPromise) {
            const release = currentVersion();
            const workerUrl = /^[a-zA-Z0-9._-]+$/.test(release)
                ? './phone-sw.js?v=' + encodeURIComponent(release)
                : './phone-sw.js';
            registrationPromise = serviceWorker.register(workerUrl, { scope: './', updateViaCache: 'none' }).catch(() => {
                registrationPromise = null;
                return null;
            });
        }
        return registrationPromise;
    }

    function manifestUrl() {
        const base = global.document?.baseURI || locationRef.href || './';
        return new URL('./release-manifest.json', base).href;
    }

    function currentVersion() {
        const value = global.XINGYUE_MOBILE_RUNTIME?.releaseVersion;
        return typeof value === 'string' ? value : '';
    }

    function offlineStatus() {
        const worker = serviceWorker?.controller;
        if (!worker || typeof global.MessageChannel !== 'function') return Promise.resolve(null);
        return new Promise(resolve => {
            const channel = new global.MessageChannel();
            let done = false;
            const finish = value => {
                if (done) return;
                done = true;
                clearTimeout(timer);
                channel.port1.close();
                resolve(value || null);
            };
            const timer = setTimeout(() => finish(null), 4000);
            channel.port1.onmessage = event => finish(event.data);
            try { worker.postMessage({ type: 'PHONE_OFFLINE_STATUS' }, [channel.port2]); }
            catch (_) { finish(null); }
        });
    }

    // Bounded automatic retry only for static preparation. No navigation,
    // model request, storage reset or chat gate. A later genuine online/visible
    // event can retry a failed preparation; same-version reload is idempotent.
    let preparationTimer = null;
    let preparationRunning = false;
    let preparationAttempts = 0;
    function schedulePreparation(delay = 0) {
        if (!canRegister() || preparationTimer != null || preparationRunning || preparationAttempts >= 3) return;
        preparationTimer = setTimeout(async () => {
            preparationTimer = null;
            preparationRunning = true;
            try {
                const status = await offlineStatus();
                if (status?.releaseVersion === currentVersion() && status.offlineReady === true) return;
                const reg = await registerPhoneWorker();
                if (reg && !reg.installing) await reg.update();
            } catch (error) { console.warn('[星月舱] 手机离线资源准备未完成，保留现有更新路径', error); }
            finally {
                preparationRunning = false;
                preparationAttempts += 1;
            }
            schedulePreparation(preparationAttempts === 1 ? 3000 : 6000);
        }, delay);
    }
    function restartPreparation() {
        preparationAttempts = 0;
        schedulePreparation(0);
    }

    async function check() {
        const response = await global.fetch(manifestUrl(), {
            cache: 'no-store',
            credentials: 'omit',
            redirect: 'error',
        });
        if (!response.ok) throw new Error('无法读取手机版本清单，请稍后重试。');
        let manifest;
        try {
            manifest = await response.json();
        } catch {
            throw new Error('手机版本清单格式无效，请稍后重试。');
        }
        const latestVersion = typeof manifest?.parameters?.releaseVersion === 'string'
            ? manifest.parameters.releaseVersion
            : typeof manifest?.releaseVersion === 'string' ? manifest.releaseVersion : '';
        if (!latestVersion) throw new Error('手机版本清单缺少版本号，请稍后重试。');
        const current = currentVersion();
        const status = await offlineStatus();
        return {
            currentVersion: current,
            latestVersion,
            hasUpdate: Boolean(current && current !== latestVersion),
            offlineReady: current === latestVersion && status?.releaseVersion === current && status.offlineReady === true,
        };
    }

    function waitForControllerChange() {
        if (!serviceWorker || typeof serviceWorker.addEventListener !== 'function') return Promise.resolve();
        return new Promise(resolve => {
            let finished = false;
            const finish = () => {
                if (finished) return;
                finished = true;
                serviceWorker.removeEventListener?.('controllerchange', finish);
                clearTimeout(timeout);
                resolve();
            };
            const timeout = setTimeout(finish, 10000);
            serviceWorker.addEventListener('controllerchange', finish, { once: true });
        });
    }

    function waitForInstall(worker) {
        if (!worker || worker.state === 'installed' || worker.state === 'activated') return Promise.resolve(true);
        if (worker.state === 'redundant' || typeof worker.addEventListener !== 'function') return Promise.resolve(false);
        return new Promise(resolve => {
            let finished = false;
            const finish = result => {
                if (finished) return;
                finished = true;
                worker.removeEventListener?.('statechange', onStateChange);
                clearTimeout(timeout);
                resolve(result);
            };
            const onStateChange = () => {
                if (worker.state === 'installed' || worker.state === 'activated') finish(true);
                else if (worker.state === 'redundant') finish(false);
            };
            const timeout = setTimeout(() => finish(false), 10000);
            worker.addEventListener('statechange', onStateChange);
        });
    }

    async function apply() {
        const desired = (await check()).latestVersion;
        const registration = await registerPhoneWorker();
        if (!registration) throw new Error('当前环境暂不支持手机更新。');
        await registration.update();
        let worker = registration.waiting;
        if (!worker && registration.installing) {
            worker = registration.installing;
            const installed = await waitForInstall(worker);
            if (!installed || worker.state === 'redundant') throw new Error('手机更新未能安装，请稍后重试。');
            worker = registration.waiting || worker;
        }
        if (worker) {
            const controllerChange = waitForControllerChange();
            if (typeof worker.postMessage === 'function') worker.postMessage({ type: 'SKIP_WAITING' });
            await controllerChange;
        }
        const status = await offlineStatus();
        if (status?.releaseVersion !== desired || status.offlineReady !== true) throw new Error('新版离线资源尚未准备完成，请保持联网稍后再试。');
        if (typeof locationRef.reload !== 'function') throw new Error('当前页面暂不支持重新载入。');
        locationRef.reload();
        return true;
    }

    registerPhoneWorker();
    schedulePreparation(1200);
    global.addEventListener?.('online', restartPreparation);
    global.document?.addEventListener?.('visibilitychange', () => {
        if (global.document.visibilityState === 'visible') restartPreparation();
    });
    global.XingyuePhoneUpdate = Object.freeze({ check, apply });
})(window);
