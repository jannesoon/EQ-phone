(function initXingyueHostSync(global) {
    'use strict';

    const mobileRuntime = global.XINGYUE_MOBILE_RUNTIME && typeof global.XINGYUE_MOBILE_RUNTIME === 'object'
        ? global.XINGYUE_MOBILE_RUNTIME
        : null;
    const runtimeAgentBase = String(mobileRuntime?.agentBase || '').trim();
    const BASE_URL = String(runtimeAgentBase || (global.location?.hostname === 'desktop-8i3jek4.taild484c1.ts.net'
        ? global.location.origin
        : 'http://127.0.0.1:8765')).replace(/\/+$/, '');
    const manualHandoff = mobileRuntime?.manualHandoff === true;
    const desktopRequest = typeof global.xingyueDesktop?.requestLocalAgent === 'function'
        ? global.xingyueDesktop.requestLocalAgent
        : null;
    const queue = global.XingyueSyncQueue?.createQueue();
    const sessionTimers = new Map();
    let collectionsTimer = null;
    let flushing = null;
    let syncSuspendedUntil = 0;
    let offlineContinuationActive = false;
    let handoffActive = false;
    let handoffFlush = false;
    let proofActive = false;
    let transitionEpoch = 0;
    const HANDOFF_RETRY = 'xingyue_host_handoff_retry_v2';
    let handoffRetry = (() => { try { return global.localStorage?.getItem(HANDOFF_RETRY) === '1'; } catch (_) { return false; } })();
    const persistHandoffRetry = value => {
        handoffRetry = value;
        try {
            if (value) global.localStorage?.setItem(HANDOFF_RETRY, '1');
            else global.localStorage?.removeItem(HANDOFF_RETRY);
            if ((global.localStorage?.getItem(HANDOFF_RETRY) === '1') !== value) throw new Error('交接保护未能回读');
        } catch (error) {
            handoffRetry = true;
            throw new Error('本机无法保存交接保护，请保留本机资料');
        }
    };
    const activeLocalConflictCount = () => Math.max(Number(queue?.getConflicts().length || 0), queue?.conflictsUnreadable?.() ? 1 : 0);
    const hasConflict = () => Boolean(activeLocalConflictCount() || Number(state.hostConflictCount || 0));
    // The status count is not a per-resource receipt. Unknown host conflicts
    // or corrupt/ambiguous local flags remain globally conservative; only
    // known local session flags can be scoped to their actual resource.
    const localMarks = () => queue?.getConflicts?.() || [];
    const unknownConflict = () => Boolean(queue?.conflictsUnreadable?.() || Number(state.hostConflictCount || 0)
        || localMarks().some(mark => !mark?.resourceId || mark.resourceKey !== 'session:' + mark.resourceId
            || !['session','session-delete'].includes(mark.kind)));
    const resourceConflict = id => Boolean(id && localMarks().some(mark => mark.resourceKey === 'session:' + String(id)));
    const isResourceConflicted = id => unknownConflict() || resourceConflict(id);
    let authorizationDenied = false;
    const conflictState = async reason => publish({ state: 'conflict',
        label: unknownConflict() ? '主机数据：分叉范围尚未确认，已收内容保留待传' : '主机数据：分叉待逐条核对，无关已确认窗口可继续',
        conflictCount: Math.max(activeLocalConflictCount(), Number(state.hostConflictCount || 0)),
        pendingCount: Number(await queue?.pendingCount() || 0),
        reason: reason || (unknownConflict() ? '主机只有冲突总数或标记不可读，尚不能确认哪些窗口安全；已发送回复保留待传' : '本机已知分叉逐条保留，不清除其他窗口') });
    const pendingOrTimer = async () => Boolean(sessionTimers.size || collectionsTimer || flushing || Number(await queue?.pendingCount() || 0));

    // Network status is observational. A response started before a newer writer
    // claim, or older than a status already accepted, cannot publish authority.
    let writerFence = 0;
    let writerTransitions = 0;
    let requestedStatus = 0;
    let appliedStatus = 0;
    const withWriterTransition = mutate => async (...args) => {
        writerFence += 1;
        writerTransitions += 1;
        try { return await mutate(...args); }
        finally { writerTransitions -= 1; writerFence += 1; }
    };
    const requestTimeoutMs = Math.max(1000, Number(global.__XINGYUE_SYNC_TIMEOUT_MS__) || 15000);
    const hasExplicitRequestTimeout = Number.isFinite(Number(global.__XINGYUE_SYNC_TIMEOUT_MS__)) && Number(global.__XINGYUE_SYNC_TIMEOUT_MS__) > 0;
    const MIN_UPLOAD_TIMEOUT_MS = 2 * 60 * 1000;
    const MAX_UPLOAD_TIMEOUT_MS = 30 * 60 * 1000;
    const SLOW_UPLOAD_BYTES_PER_SECOND = 32 * 1024;
    const queueOperationTimeoutMs = Math.max(500, Number(global.__XINGYUE_QUEUE_TIMEOUT_MS__) || 8000);
    const localRole = desktopRequest ? 'desktop' : 'device';
    let state = { state: desktopRequest ? 'readonly' : 'checking', label: desktopRequest ? '主机数据：电脑只读 · 等待交接' : '主机数据：正在核对主机', writer: null, lastSavedAt: null, pendingCount: 0, conflictCount: queue?.getConflicts().length || 0 };

    const publish = next => {
        state = { ...state, ...next };
        if (typeof global.dispatchEvent === 'function' && typeof global.CustomEvent === 'function') {
            global.dispatchEvent(new global.CustomEvent('xingyue-host-sync-status', { detail: terminalDisplay() }));
        }
        return state;
    };

    const queueOperation = (factory, label) => new Promise((resolve, reject) => {
        const timeoutId = global.setTimeout?.(() => reject(new Error(`${label}超时，待补传内容仍保留在本机`)), queueOperationTimeoutMs);
        Promise.resolve().then(factory).then(resolve, reject).finally(() => {
            if (timeoutId != null) global.clearTimeout?.(timeoutId);
        });
    });

    const getDeviceToken = () => {
        try { return global.localStorage?.getItem('xingyue_host_device_token') || ''; } catch (_) { return ''; }
    };

    const prepareRequestBody = async body => {
        const json = JSON.stringify(body);
        if (json.length < 256 * 1024 || typeof global.CompressionStream !== 'function' || typeof global.Blob !== 'function' || typeof global.Response !== 'function') {
            return { body: json, headers: {} };
        }
        try {
            const compressedStream = new global.Blob([json], { type: 'application/json' })
                .stream()
                .pipeThrough(new global.CompressionStream('gzip'));
            const compressed = await new global.Response(compressedStream).arrayBuffer();
            return { body: compressed, headers: { 'Content-Encoding': 'gzip' } };
        } catch (error) {
            console.warn('[星月舱] 同步压缩不可用，改用兼容传输', error);
            return { body: json, headers: {} };
        }
    };

    const request = async (path, body, readbackSignal=null) => {
        if (desktopRequest) return desktopRequest({ path, method: body === undefined ? 'GET' : 'POST', body });
        const deviceToken = getDeviceToken();
        const controller = typeof global.AbortController === 'function' ? new global.AbortController() : null;
        let timeoutId = null;
        const abortReadback=()=>controller?.abort();
        if(readbackSignal?.aborted)throw new Error('本轮回读核验已结束');
        readbackSignal?.addEventListener('abort',abortReadback,{once:true});
        try {
            const prepared = body === undefined ? { body: undefined, headers: {} } : await prepareRequestBody(body);
            const payloadBytes = typeof prepared.body === 'string'
                ? prepared.body.length * 2
                : Number(prepared.body?.byteLength || 0);
            const effectiveTimeoutMs = body === undefined || hasExplicitRequestTimeout
                ? requestTimeoutMs
                : Math.max(requestTimeoutMs, Math.min(MAX_UPLOAD_TIMEOUT_MS, MIN_UPLOAD_TIMEOUT_MS + Math.ceil(payloadBytes / SLOW_UPLOAD_BYTES_PER_SECOND) * 1000));
            const fetchPromise = global.fetch(`${BASE_URL}${path}`, {
                method: body === undefined ? 'GET' : 'POST',
                cache: 'no-store',
                headers: {
                    ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
                    ...prepared.headers,
                    ...(deviceToken ? { 'X-Xingyue-Device-Token': deviceToken } : {})
                },
                body: prepared.body,
                ...(controller ? { signal: controller.signal } : {})
            });
            const timeoutPromise = new Promise((_, reject) => {
                timeoutId = global.setTimeout?.(() => {
                    controller?.abort();
                    reject(new Error('主机响应超时，内容已保留并会使用原操作编号重试'));
                }, effectiveTimeoutMs);
            });
            const response = await Promise.race([fetchPromise, timeoutPromise]);
            return { ok: response.ok, status: response.status, data: await response.json().catch(() => ({})) };
        } catch (error) {
            if (controller?.signal?.aborted && !/原操作编号重试/.test(String(error?.message || ''))) throw new Error('主机响应超时，内容已保留并会使用原操作编号重试');
            throw error;
        } finally {
            if (timeoutId != null) global.clearTimeout?.(timeoutId);
            readbackSignal?.removeEventListener('abort',abortReadback);
        }
    };

    const stripInlineImageData = value => String(value ?? '')
        .replace(/!\[[^\]]*\]\(data:image\/[a-z0-9.+-]+;base64,[a-z0-9+/_=\r\n-]+\)/gi, '【图片】')
        .replace(/data:image\/[a-z0-9.+-]+;base64,[a-z0-9+/_=\r\n-]+/gi, '【图片】');
    const sanitizeSessionValueForSync = value => {
        if (typeof value === 'string') return stripInlineImageData(value);
        if (Array.isArray(value)) return value.map(sanitizeSessionValueForSync);
        if (!value || typeof value !== 'object') return value;
        const hadAttachments = Array.isArray(value.attachments) && value.attachments.length > 0;
        const sanitized = {};
        for (const [key, nested] of Object.entries(value)) {
            if (key === 'attachments') continue;
            sanitized[key] = sanitizeSessionValueForSync(nested);
        }
        if (hadAttachments) {
            const content = typeof sanitized.content === 'string' ? sanitized.content.trimEnd() : '';
            sanitized.content = content.includes('【图片】') ? content : `${content}${content ? '\n\n' : ''}【图片】`;
        }
        return sanitized;
    };
    const sessionPayloadForSync = session => sanitizeSessionValueForSync(session);
    const bodyFor = item => ({
        ...item.payload,
        ...(item.kind === 'session' && item.payload?.session ? { session: sessionPayloadForSync(item.payload.session) } : {}),
        sync: {
            operationId: item.operationId,
            resourceId: item.resourceId,
            baseRevision: item.baseRevision,
            clientUpdatedAt: item.updatedAt
        }
    });

    const SESSION_TAIL_MESSAGE_LIMIT = 24;
    const MAX_RECOVERY_TAIL_MESSAGES = 256;
    const projectTailMessageForSync = message => {
        const sanitized = sanitizeSessionValueForSync(message || {});
        const projected = {
            role: String(sanitized.role || ''),
            content: String(sanitized.content || '')
        };
        for (const key of ['id', 'timestamp', 'timestampRaw', 'modelName', 'editedAt', 'resentAt', 'currentVariantIndex']) {
            if (sanitized[key] !== undefined && sanitized[key] !== null) projected[key] = sanitized[key];
        }
        if (typeof sanitized.displayContent === 'string' && sanitized.displayContent !== projected.content) {
            projected.displayContent = sanitized.displayContent;
        }
        if (['model', 'assistant'].includes(projected.role)) {
            if (typeof sanitized.reasoningContent === 'string' && sanitized.reasoningContent) {
                projected.reasoningContent = sanitized.reasoningContent;
            }
            if (Array.isArray(sanitized.variants) && sanitized.variants.length
                && sanitized.variants.every(v => v && typeof v.content === 'string')) {
                projected.variants = sanitized.variants.map(variant => {
                    const visible = { content: variant.content };
                    for (const key of ['timestamp', 'timestampRaw', 'modelName', 'editedAt', 'resentAt', 'versionLabel', 'displayContent', 'reasoningContent']) {
                        const value = variant[key];
                        if (key === 'reasoningContent' && typeof value !== 'string') continue;
                        if (typeof value === 'string' && value !== '' || typeof value === 'number' && Number.isFinite(value)) visible[key] = value;
                    }
                    return visible;
                });
            }
        }
        return projected;
    };
    // The tail is an optimization only. Verify the entire omitted sequence, and
    // retain the original revision when the host asks to inspect the full branch.
    const prefixSha256 = async messages => {
        if (!messages.length) return '';
        if (!global.crypto?.subtle || !global.TextEncoder) return null;
        const rows = messages.map(m => [String(m?.id ?? ''), m?.role === 'model' ? 'assistant' : String(m?.role || ''),
            String(m?.content || ''), String(m?.editedAt || ''), String(m?.resentAt || ''), Number(m?.currentVariantIndex || 0)]);
        const bytes = new global.TextEncoder().encode(JSON.stringify(rows));
        const digest = await global.crypto.subtle.digest('SHA-256', bytes);
        return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
    };
    // Keep the legacy body/position digest for older hosts. The extra digest
    // proves the original time and visible reply/version data outside the tail;
    // it carries only a hash, never the omitted reasoning text or tool context.
    const visiblePrefixSha256 = async messages => {
        if (!messages.length) return '';
        if (!global.crypto?.subtle || !global.TextEncoder) return null;
        const rows = messages.map(message => {
            const visible = projectTailMessageForSync(message);
            if (visible.role === 'model') visible.role = 'assistant';
            return visible;
        });
        const digest = await global.crypto.subtle.digest('SHA-256', new global.TextEncoder().encode(JSON.stringify(rows)));
        return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
    };
    const requestSessionDelta = async item => {
        const session = item?.payload?.session;
        const localMessages = Array.isArray(session?.messages) ? session.messages : null;
        // 已存在的窗口一律先发最近尾段。主机没有该窗口时，接口会明确返回
        // missingHostSession，再回退到首次整窗上传；不再用压缩后的大小猜测发送方式。
        if (!session?.id || !localMessages || localMessages.length < 4) return null;
        const sanitizedSession = sessionPayloadForSync(session);
        const { messages: _messages, hostRevision: _hostRevision, ...sessionMeta } = sanitizedSession;
        const sendTail = async limit => request('/api/sync/session/tail', {
            totalMessageCount: localMessages.length,
            prefixSha256: await prefixSha256(sanitizedSession.messages.slice(0, -limit)),
            visiblePrefixSha256: await visiblePrefixSha256(sanitizedSession.messages.slice(0, -limit)),
            sessionId: String(session.id),
            tailMessages: sanitizedSession.messages.slice(-limit).map(projectTailMessageForSync),
            sessionMeta,
            sync: bodyFor(item).sync
        });
        const hasRewriteEvidence = localMessages.some((message, index) => {
            const variants = Array.isArray(message?.variants) ? message.variants : [];
            const selected = Number(message?.currentVariantIndex);
            if (variants.length < 2 || !Number.isInteger(selected) || selected < 0 || selected >= variants.length) return false;
            if (message.role === 'user') return variants.some((variant, variantIndex) => variantIndex !== selected && Array.isArray(variant?.futureMessages));
            // 主机可能仍停在这条旧回复，而手机选择新版本后已继续聊天；
            // 是否确属这种安全前向分支由主机用完整旧版本证据再次核验。
            return ['model', 'assistant'].includes(message.role);
        });
        const tryVerifiedRewrite = response => response.status === 412 && response.data?.tailMergeRequired === true && hasRewriteEvidence
            ? request('/api/sync/session/rewrite', bodyFor(item))
            : response;
        const first = await sendTail(SESSION_TAIL_MESSAGE_LIMIT);
        if (first.status === 412 && first.data?.fullVerificationRequired === true) {
            return request(item.path, bodyFor(item));
        }
        if (first.status !== 412 || first.data?.tailMergeRequired !== true) return first;
        const hostEnd = first.data?.hostAnchorMessageCount;
        // 主机有效基线少于三个消息时，尾段接口没有可用的安全锚点；
        // 回退到完整同步，让主机用完整消息对象前缀核验决定快进或保留冲突。
        if (Number.isSafeInteger(hostEnd) && hostEnd < 3) return request(item.path, bodyFor(item));
        if (!Number.isSafeInteger(hostEnd) || hostEnd >= localMessages.length) return tryVerifiedRewrite(first);
        // 主机落后超过 21 条时，固定 24 条尾段不含共同锚点。仅补发缺口和
        // 最多 12 条旧锚点；服务端仍逐条验证，真正分叉继续保留在本机队列。
        const recoveryLimit = Math.max(SESSION_TAIL_MESSAGE_LIMIT, localMessages.length - hostEnd + 12);
        if (recoveryLimit <= SESSION_TAIL_MESSAGE_LIMIT || recoveryLimit > MAX_RECOVERY_TAIL_MESSAGES) return tryVerifiedRewrite(first);
        const recovery = await sendTail(recoveryLimit);
        if (recovery.status === 412 && recovery.data?.fullVerificationRequired === true) return request(item.path, bodyFor(item));
        return tryVerifiedRewrite(recovery);
    };
    const requestQueuedItem = async item => {
        if (item.kind === 'session') {
            const tailResponse = await requestSessionDelta(item);
            if (tailResponse && !(tailResponse.status === 404 && tailResponse.data?.missingHostSession)) return tailResponse;
        }
        return request(item.path, bodyFor(item));
    };

    // Offline continuation is a local-cache permission, not a grant of host write authority.
    const localDeviceId = () => {
        try { return JSON.parse(global.localStorage?.getItem('xingyue_host_device_info') || 'null')?.id || null; }
        catch (_) { return null; }
    };
    const hasHostWriteAuthority = (writer = state.writer) => {
        if (!writer || writer.type !== localRole) return false;
        if (localRole === 'desktop') return true;
        const id = localDeviceId();
        return Boolean(id && writer.id && writer.id === id);
    };
    const requiresExplicitWritingHandoff = () => localRole === 'device' && manualHandoff
        && state.state === 'readonly' && !hasHostWriteAuthority();
    const isLocalWriter = (resourceId = null) => {
        if (handoffActive || proofActive || handoffRetry || authorizationDenied || state.state === 'unpaired'
            || unknownConflict() || resourceConflict(resourceId)) return false;
        const writer = state.writer;
        if (activeLocalConflictCount()) return exactWriter(writer);
        // A real 423 in manual mode is authoritative until the network is truly offline
        // again or the user explicitly completes handoff. No background claim/retry.
        if (requiresExplicitWritingHandoff()) return false;
        // 主机离线时，手机必须仍能把聊天安全写进本地队列；重连后再按版本关系合并。
        if (localRole === 'device' && (state.state === 'offline' || offlineContinuationActive)) return true;
        // iPhone 从 Safari“添加到主屏幕”后会得到新的 localStorage / IndexedDB 容器。
        // 在设备身份和主机基线核对完成前，绝不能把新容器的空白默认状态当成真实修改上传。
        if (!writer) return localRole === 'device' && !['checking', 'unpaired'].includes(state.state);
        if (writer.type !== localRole) return false;
        if (localRole === 'desktop') return true;
        const id = localDeviceId();
        return !writer.id || !id || writer.id === id;
    };

    const flushQueue = async (handoffItems = null) => {
        if (proofActive || (handoffActive && !handoffItems)) return state;
        if (unknownConflict()) return conflictState();
        const permitted = item => !hasConflict() || (['session','session-delete'].includes(item.kind) && !resourceConflict(item.resourceId));
        if (hasConflict() && !isLocalWriter()) return conflictState();
        if (Date.now() < syncSuspendedUntil) return state;
        if (!(handoffItems && handoffActive && handoffFlush && exactWriter(state.writer)) && !isLocalWriter()) return publish({ state: 'readonly', label: (state.writer?.type==='desktop' ? '电脑在写入 · 本入口只读' : localRole==='desktop' ? '手机在写入 · 电脑只读' : '另一手机入口在写入 · 此处只读'), reason: '如需在本设备发送，请先同步最新消息并完成交接' });
        if (!queue) return publish({ state: 'offline', label: '主机数据：当前浏览器不支持离线队列', reason: 'IndexedDB 队列模块未加载' });
        if (flushing) return flushing;
        flushing = (async () => {
            const initial = await queueOperation(() => queue.list(), '读取待补传队列');
            if (handoffItems && !global.XingyueSyncQueue.valuesEqual(initial.map(item => item.operationId), handoffItems)) {
                throw new Error('交接期间本机待传已改变，已保留内容');
            }
            if (!initial.length) {
                if (hasConflict()) return conflictState();
                const conflictCount = queue.getConflicts().length;
                return publish(conflictCount
                    ? { state: 'conflict', label: `主机数据：有 ${conflictCount} 个冲突待确认`, pendingCount: 0, conflictCount }
                    : { pendingCount: 0, conflictCount: 0 });
            }
            publish({ state: hasConflict() ? 'conflict' : 'saving', label: `主机数据：正在补传 ${initial.length} 项…`, pendingCount: initial.length });
            let completed = 0;
            let reclaimedForOfflineQueue = false;
            for (const original of initial) {
                // A conflict or writer can change while another item is in flight.
                if (unknownConflict() || authorizationDenied) break;
                if (!permitted(original)) continue;
                if (original.terminalRecovery && !await terminalRecoveryCurrent(original)) continue;
                if (!handoffItems && !isLocalWriter(original.resourceId)) break;
                if (handoffItems && !(await queue.list()).some(item => item.operationId === original.operationId)) break;
                // 不在发送前把整条会话/附件重新写回 IndexedDB。大记录在异常重启后可能卡在这次
                // 非必要的 put，导致真正的网络请求永远没有发出。尝试信息只保留在本轮内存中；
                // operationId 不变，服务端仍可安全识别已提交过的重试。
                let item = { ...original, attempts: Number(original.attempts || 0) + 1, lastAttemptAt: new Date().toISOString() };
                // 图片本体只留在发送设备的本地图片仓；跨设备仅由会话正文里的【图片】占位表示。
                // 旧版本已经排队的附件也在这里本地确认，避免升级后继续上传 Base64 大块头。
                if (item.kind === 'attachment') {
                    await queueOperation(() => queue.acknowledge(item, null), '清理旧图片补传项');
                    completed += 1;
                    continue;
                }
                let response;
                try {
                    response = await requestQueuedItem(item);
                } catch (error) {
                    const pendingCount = await queueOperation(() => queue.pendingCount(), '统计待补传内容').catch(() => initial.length - completed);
                    publish({ state: 'queued', label: `主机数据：已离线保存 ${pendingCount} 项`, pendingCount, reason: error?.message || '主机暂不可用' });
                    break;
                }
                if (response.status === 401 || response.status === 403) {
                    authorizationDenied = true;
                    const pendingCount = await queueOperation(() => queue.pendingCount(), '统计待补传内容').catch(() => initial.length - completed);
                    publish({ state: 'unpaired', label: `主机数据：${pendingCount} 项等待设备配对`, pendingCount, reason: response.data?.error || '设备尚未配对' });
                    break;
                }
                if (response.status === 423 && response.data?.writerRequired) {
                    if (localRole === 'device' && !manualHandoff && !item.terminalRecovery && !handoffActive && !hasConflict() && !handoffRetry && !reclaimedForOfflineQueue) {
                        try {
                            const handoff = await request('/api/sync/handoff', {});
                            if (handoff.ok && handoff.data?.writer?.type === 'device') {
                                reclaimedForOfflineQueue = true;
                                publish({ state: 'saving', label: `主机数据：主机已恢复，正在合并 ${initial.length} 项离线内容…`, writer: handoff.data.writer, pendingCount: initial.length });
                                response = await requestQueuedItem(item);
                            }
                        } catch (_) {}
                    }
                    if (response.status === 423 && response.data?.writerRequired) {
                        return publish({ state: 'readonly', label: (response.data.writer?.type==='desktop' ? '电脑在写入 · 本入口只读' : localRole==='desktop' ? '手机在写入 · 电脑只读' : '另一手机入口在写入 · 此处只读'), writer: response.data.writer || state.writer, reason: response.data.error || '请先完成设备交接' });
                    }
                }
                if (!item.terminalRecovery && !item.terminalWireSha && response.status === 400 && response.data?.error === '同一同步操作编号携带了不同内容') {
                    // 升级可能只改变传输表示（例如把图片 Base64 换成【图片】），而 IndexedDB
                    // 仍保留旧 operationId。服务端正确地拒绝“同编号、不同内容”；这里只对这条
                    // 明确错误换新编号，并立即重试当前最新队列项，不清空聊天和其他待传内容。
                    const renewed = await queueOperation(() => queue.renewOperation(item), '更新旧补传编号');
                    if (renewed) {
                        item = renewed;
                        publish({ state: 'saving', label: `主机数据：正在修复旧补传编号并继续 ${initial.length - completed} 项…`, pendingCount: initial.length - completed });
                        response = await requestQueuedItem(renewed);
                    }
                }
                if (response.status === 409 && response.data?.conflict) {
                    await queueOperation(() => queue.recordConflict(item, response.data.conflict), '保存同步冲突');
                    completed += 1;
                    if (handoffItems) break;
                    continue;
                }
                if (!response.ok || !response.data?.accepted) {
                    const pendingCount = await queueOperation(() => queue.pendingCount(), '统计待补传内容').catch(() => initial.length - completed);
                    publish({ state: 'queued', label: `主机数据：已保留 ${pendingCount} 项待重试`, pendingCount, reason: response.data?.error || `HTTP ${response.status}` });
                    break;
                }
                await queueOperation(() => queue.acknowledge(item, response.data.result?.revision), '确认补传结果');
                completed += 1;
            }
            const pendingCount = await queueOperation(() => queue.pendingCount(), '统计待补传内容').catch(() => Math.max(0, initial.length - completed));
            const conflictCount = Math.max(activeLocalConflictCount(), Number(state.hostConflictCount || 0));
            if (reclaimedForOfflineQueue && !pendingCount && !conflictCount) {
                global.setTimeout?.(() => global.dispatchEvent?.(new global.CustomEvent('xingyue-host-reconciled')), 0);
            }
            if (!pendingCount) offlineContinuationActive = false;
            if (conflictCount) return publish({ state: 'conflict', label: `主机数据：离线内容已保留 · 有 ${conflictCount} 个分叉待确认`, pendingCount, conflictCount, lastSavedAt: completed ? new Date().toISOString() : state.lastSavedAt });
            if (pendingCount || handoffActive) return state;
            return publish({ state: 'saved', label: completed ? `主机数据：补传完成（${completed} 项）` : '主机队列已传完', pendingCount: 0, conflictCount: 0, lastSavedAt: new Date().toISOString(), reason: '' });
        })().catch(async error => {
            const pendingCount = await queueOperation(() => queue.pendingCount(), '统计待补传内容').catch(() => state.pendingCount || 0);
            return publish({ state: 'queued', label: `主机数据：已保留 ${pendingCount} 项待重试`, pendingCount, reason: error?.message || '补传意外中断' });
        }).finally(() => { flushing = null; });
        return flushing;
    };

    const enqueue = async (operation, options = {}) => {
        const sessionOperation = ['session','session-delete'].includes(operation.kind);
        const retainedTerminal = operation.kind === 'session' && options.retainLocal === true;
        const knownWriter = !authorizationDenied && exactWriter(state.writer);
        const hold = handoffActive || proofActive || handoffRetry || (hasConflict() && sessionOperation && isResourceConflicted(operation.resourceId));
        // A startup/default collection must never become a pending overwrite
        // merely because another window has a conflict.
        if (resourceConflict(operation.resourceId) && sessionOperation && !retainedTerminal) {
            await conflictState('该窗口分歧原文仍保留；只有实际已收的新终态才加入本机待传');
            return null;
        }
        if (hasConflict() && !sessionOperation) {
            await conflictState('分叉期间不把默认集合排入主机，既有待传仍保留');
            return null;
        }
        // A finished earlier turn or a new local revision by an already
        // confirmed writer must not disappear when authority/resource state
        // changes. Persist locally, but withhold the blocked resource.
        if ((hold && (sessionOperation && (knownWriter || retainedTerminal || handoffActive || proofActive || handoffRetry)))
            || (retainedTerminal && !isLocalWriter(operation.resourceId))) {
            if (!queue) throw new Error('本机离线队列不可用，请保留本机完整窗口');
            const item = await queueOperation(() => queue.enqueue({...operation,deduplicateIdentical:retainedTerminal}), '保护本机已收回复待传');
            const pendingCount = await queue.pendingCount();
            if (hasConflict()) await conflictState('完整本机内容已进入待传，分叉和原凭证仍保留');
            else publish({ pendingCount, state: 'queued', label: '主机数据：本机完整内容待明确核对补传', reason: '写权或交接未完成，未自动夺权' });
            return item;
        }
        if (handoffActive || proofActive || handoffRetry || (hasConflict() && !isLocalWriter(operation.resourceId))) {
            await reportRetained(new Error('本机分歧或交接尚未核对，未擅自上传'));
            return null;
        }
        if (Date.now() < syncSuspendedUntil) return null;
        if (localRole === 'device' && state.state === 'offline') offlineContinuationActive = true;
        if (!isLocalWriter(operation.resourceId)) {
            if (localRole === 'device' && ['checking', 'unpaired'].includes(state.state)) {
                publish({
                    state: state.state,
                    label: state.state === 'unpaired' ? '主机数据：等待设备配对' : '主机数据：正在核对主机',
                    reason: state.state === 'unpaired' ? '完成配对并读取主机资料前，不会上传本机空白默认数据' : '读取主机资料前暂不允许写入'
                });
                return null;
            }
            publish({ state: 'readonly', label: (state.writer?.type==='desktop' ? '电脑在写入 · 本入口只读' : localRole==='desktop' ? '手机在写入 · 电脑只读' : '另一手机入口在写入 · 此处只读'), reason: '本设备的本地内容不会回写主机，直到明确交接' });
            return null;
        }
        if (!queue) {
            publish({ state: 'offline', label: '主机数据：离线队列不可用', reason: '同步队列模块未加载' });
            return null;
        }
        let item;
        try {
            item = await queueOperation(() => queue.enqueue(operation), '写入待补传队列');
        } catch (queueError) {
            // Do not fall back to a direct upload over a known or unknown fork.
            if (hasConflict() || retainedTerminal) {
                if (hasConflict()) await conflictState('完整本机内容仍保留，待传存储失败，请核对或导出后再交接');
                else await reportRetained(queueError);
                throw queueError;
            }
            // iOS 的 IndexedDB 可能因配额、后台挂起或事务损坏而拒绝队列写入。
            // 在线时用同一套尾段协议直接提交；离线时明确告警，绝不继续显示“已保存”。
            const resourceKey = String(operation.resourceKey || `${operation.kind}:${operation.resourceId}`);
            const directItem = {
                ...operation,
                resourceKey,
                operationId: `${Date.now().toString(36)}-direct-${Math.random().toString(36).slice(2, 10)}`,
                baseRevision: queue.getRevision(resourceKey),
                createdAt: new Date().toISOString(),
                updatedAt: new Date().toISOString(),
                attempts: 1
            };
            publish({ state: 'saving', label: '主机数据：本机队列异常，正在直接保存…', pendingCount: 1, reason: queueError?.message || '离线队列写入失败' });
            try {
                const response = await requestQueuedItem(directItem);
                if (response.status === 409 && response.data?.conflict) {
                    await queue.recordConflict(directItem, response.data.conflict).catch(() => {});
                    publish({ state: 'conflict', label: '主机数据：直接保存发现分叉，已保留待确认', pendingCount: 0, conflictCount: 1, reason: response.data.conflict.message || '' });
                    return directItem;
                }
                if (!response.ok || !response.data?.accepted) throw new Error(response.data?.error || `HTTP ${response.status}`);
                if (response.data.result?.revision) queue.setRevision(resourceKey, response.data.result.revision);
                publish({ state: 'saved', label: '主机数据：已直接保存（本机队列待修复）', pendingCount: 0, conflictCount: 0, lastSavedAt: new Date().toISOString(), reason: '' });
                return directItem;
            } catch (directError) {
                publish({ state: 'offline', label: '主机数据：本机队列写入失败，请勿刷新并立即导出', pendingCount: 1, reason: directError?.message || queueError?.message || '消息尚未保存到主机' });
                throw directError;
            }
        }
        const pendingCount = await queue.pendingCount();
        if (hasConflict()) await conflictState('无关窗口已安全排队，分歧标记仍保留');
        else publish({ state: 'queued', label: `主机数据：已安全排队 ${pendingCount} 项`, pendingCount });
        void flushQueue();
        return item;
    };

    const A7_TERMINAL_PREFIX = 'xingyue_terminal_sync_recovery_v1:';
    const A7_TERMINAL_CHANGE = 'xingyue_terminal_restore_generation_v1';
    let terminalGeneration=0;
    const readTerminalGeneration=()=>{try{return global.localStorage.getItem(A7_TERMINAL_CHANGE)}catch(_){return undefined}};
    const markTerminalGeneration=operationId=>{
        // A deliberate new complete terminal immediately invalidates any
        // asynchronous destructive read, even before fingerprint/queue I/O.
        terminalGeneration+=1;
        try{global.localStorage.setItem(A7_TERMINAL_CHANGE,operationId);}catch(_){}
    };

    const terminalMemory = new Map(), terminalInflight = new Map(), terminalTimers = new Map(), terminalSuccessors = new Map();
    // Read-only, per-page explanations for verified incompatible proof. These
    // are not clearance authority and do not persist conversation content.
    // Lifecycle/online may recheck; a proven original receipt can still retire.
    const terminalReadHolds=new Map();
    const terminalReadHold=(mark,reason)=>{terminalReadHolds.set(mark.operationId,reason);return null;};
    const terminalHoldText={
        local:'本机原稿或完整内容指纹已变化，不能猜成原回复；请先保全并人工核对本机原文',
        queue:'本机原待传或已知基线已变化，不能用旧号覆盖新稿；请先保全并核对',
        host:'主机原记录或版本已变化，不能按旧基线补传；请先保全本机原文并逐条核对两侧',
        writer:'原写入权或主机分叉已变化，不能自动夺权；请先保全本机并核对',
        credential:'原设备凭证未获主机授权，请先保全本机原文并核对原设备'
    };
    let terminalReader = null;
    const terminalIdentity = () => {
        if (localRole === 'desktop') return desktopRequest ? 'desktop' : null;
        try {
            const value = JSON.parse(global.localStorage?.getItem('xingyue_host_device_info') || 'null')?.id;
            return typeof value === 'string' && value.trim() && getDeviceToken() ? 'device:' + value : null;
        } catch (_) { return null; }
    };
    const terminalRows = () => {
        const seen = new Map(terminalMemory);
        try {
            const storage = global.localStorage;
            for (let i=0;i<storage.length;i++) {
                const key=storage.key(i);
                if (!key?.startsWith(A7_TERMINAL_PREFIX)) continue;
                const token=key.slice(A7_TERMINAL_PREFIX.length),prev=seen.get(token);
                try {
                    const mark=JSON.parse(storage.getItem(key));
                    if(mark?.v===1 && token===mark.operationId && typeof mark.sessionId==='string' && mark.sessionId
                        && (mark.creating===true || (typeof mark.localSha==='string' && typeof mark.wireSha==='string'))){
                        if(!prev||Number(mark.attempts||0)>Number(prev.attempts||0)||prev.persisted)seen.set(token,{...mark,persisted:true});
                        continue;
                    }
                } catch (_) {}
                // Unreadable original marker vetoes replacement, never grants
                // authority to create an upload or to clear someone else's row.
                if(prev)seen.set(token,{...prev,persisted:false,unreadable:true});
                else seen.set(token,{operationId:token,sessionId:null,owner:null,persisted:true,unreadable:true});

            }
        } catch (_) {}
        return [...seen.values()];
    };
    const terminalStatus = () => {
        const marks=terminalRows();
        if(!marks.length)return null;
        const held=marks.map(m=>terminalReadHolds.get(m.operationId)).find(reason=>terminalHoldText[reason]);
        const retryable=marks.some(m=>!terminalReadHolds.has(m.operationId)&&!m.creating&&!m.unreadable&&m.owner&&m.owner===terminalIdentity()&&m.localSha&&m.wireSha&&(m.fence||m.initialAnchor));
        const volatile=marks.some(m=>!m.persisted);
        return {count:marks.length,volatile,retryable,
            label:marks.some(m=>m.unreadable)?'本机终态保护标记不可读，原文待核对；先保全本机，未确认主机保存'
                : volatile?'本机终态保护待核对；恢复标记未持久，请勿关闭，先重试或导出'
                : marks.some(m=>m.creating)?(marks.some(m=>m.creating&&!terminalMemory.has(m.operationId))?'完整回复的保护创建曾中断，缺少原稿证明，先保全本机原文再核对':'本机完整回复正在核对保护，请勿覆盖本机原文')
                : held?terminalHoldText[held]+(retryable?'；其他有可靠证据的待保护项可重试':'')
                : !retryable?'本机完整回复缺少可靠原基线或设备凭证，先导出并核对，不能猜基线补传'
                : marks.some(m=>!m.fence)?'终态队列首读未确认；连主机核对原基线后才能按原号补传，未确认主机保存'
                :'本机完整回复待核对入队（非主机已保存），原文保留'};

    };
    const terminalProtectionFor = (resourceId=null) => terminalRows().some(m=>!resourceId||!m.sessionId||m.sessionId===String(resourceId));
    const assertTerminalClear = (resourceId=null) => {
        if(terminalProtectionFor(resourceId))throw new Error('本机有尚未可靠入队的完整回复或待核对保护，已保留原文；请先保全并核对后再恢复、交接或处理此窗口');
    };
    const captureRestoreToken = () => {
        assertTerminalClear();
        const shared=readTerminalGeneration();
        if(shared===undefined)throw new Error('无法读取本机保护状态，请保留原文后重试');
        return Object.freeze({local:terminalGeneration,shared});
    };
    const assertRestoreToken = token => {
        assertTerminalClear();
        if(!token||token.local!==terminalGeneration||token.shared!==readTerminalGeneration())
            throw new Error('恢复等待期间出现新的本机终态保护，旧主机快照未获安全确认');
    };
    const terminalDisplay = () => ({...state, terminalProtection: terminalStatus()});
    const terminalNotify = () => {
        try { if (typeof global.CustomEvent === 'function') global.dispatchEvent?.(new global.CustomEvent('xingyue-host-sync-status',{detail:terminalDisplay()})); } catch (_) {}
    };
    const persistTerminal = mark => {
        // Never persist a transcript, attachment, credential or token here.
        const {persisted:_old, ...row}=mark;
        let stored=false;
        try {
            const key=A7_TERMINAL_PREFIX+row.operationId, text=JSON.stringify(row);
            global.localStorage?.setItem(key,text);
            stored=global.localStorage?.getItem(key)===text;
        } catch (_) {}
        const next={...row,persisted:stored};terminalMemory.set(next.operationId,next);terminalNotify();return next;
    };
    const forgetTerminal = mark => {
        const key=A7_TERMINAL_PREFIX+mark.operationId;
        try {
            const storage=global.localStorage, raw=storage?.getItem(key);
            if (raw) {
                const actual=JSON.parse(raw);
                if (actual.operationId!==mark.operationId || actual.sessionId!==mark.sessionId || actual.wireSha!==mark.wireSha) return false;
                storage.removeItem(key);
                if (storage.getItem(key)!==null) return false;
            }
        } catch (_) { if (mark.persisted) return false; }
        terminalMemory.delete(mark.operationId);terminalReadHolds.delete(mark.operationId);
        if(terminalTimers.has(mark.operationId)){global.clearTimeout?.(terminalTimers.get(mark.operationId));terminalTimers.delete(mark.operationId)}
        terminalNotify();return true;
    };
    const terminalLocalDigest = row => global.XingyueSyncQueue.fingerprintSession({
        ...row, archived:Boolean(row?.archived)
    });
    const terminalExactDigest = wire => global.XingyueSyncQueue.fingerprintSession({id:'a7-terminal-wire-v1',messages:[],wire});
    const terminalMetaKeys = ['timestamp','hostRevision','hostSavedAt','syncSource','archived'];
    const terminalMeta = row => Object.fromEntries(terminalMetaKeys.filter(k=>Object.hasOwn(row,k) && row[k]!==undefined).map(k=>[k,row[k]]));
    const terminalWire = (row,mark) => {
        const wire=sessionPayloadForSync(row);
        for(const k of terminalMetaKeys) delete wire[k];
        return Object.assign(wire,mark.meta);
    };
    const terminalOperation = (mark, wire) => ({
        kind:'session',resourceKey:'session:'+mark.sessionId,resourceId:mark.sessionId,path:'/api/sync/session',
        payload:{session:wire},terminalIntent:mark
    });
    const terminalId = () => {
        const random=global.crypto?.randomUUID?.() || (Date.now().toString(36)+'-'+Math.random().toString(36).slice(2)+'-'+Math.random().toString(36).slice(2));
        return Date.now().toString(36)+'-terminal-'+random.toLowerCase();
    };
    const terminalReceipt = (proof, mark) => Boolean(proof?.operationId && proof.resourceKey==='session:'+mark.sessionId
        && ['queued','ack','conflict'].includes(proof.terminalProof));
    const terminalOwned = mark => Boolean(mark?.owner && terminalIdentity()===mark.owner);
    const reconcileTerminalSuccessor = async id => {
        const winner=terminalSuccessors.get(id);
        if(!winner||!terminalReader||!terminalOwned(winner))return;
        try {
            const local=await terminalReader(id);
            if(!local||String(local.id)!==id||await terminalLocalDigest(local)!==winner.localSha)return;
            const wire=terminalWire(local,winner);
            if(await terminalExactDigest(wire)!==winner.wireSha)return;
            const proof=await queueOperation(()=>queue.terminalProof(terminalOperation(winner,wire),winner),'只读核对后续完整终态');
            if(!terminalReceipt(proof,winner)||proof.terminalProof==='conflict')return;
            for(const old of terminalRows().filter(m=>m.sessionId===id&&m.owner===winner.owner&&m.operationId!==winner.operationId&&Number.isSafeInteger(m.messageCount)&&m.messageCount>0&&m.messageCount<local.messages.length)){
                if(terminalInflight.has(old.operationId)) continue;
                const prefix={...local,messages:local.messages.slice(0,old.messageCount)};
                if(await terminalLocalDigest(prefix)!==old.localSha)continue;
                if(await terminalExactDigest(terminalWire(prefix,old))!==old.wireSha)continue;
                // Newer protected full content contains this exact prior
                // complete terminal. Never clear a changed/forked older draft.
                forgetTerminal(old);
            }
        }catch(_){}
    };
    const markTerminalSuccessor = (mark,proof) => {
        if(!terminalReceipt(proof,mark)||proof.terminalProof==='conflict')return;
        terminalSuccessors.delete(mark.sessionId);terminalSuccessors.set(mark.sessionId,mark);
        while(terminalSuccessors.size>8)terminalSuccessors.delete(terminalSuccessors.keys().next().value);
        void reconcileTerminalSuccessor(mark.sessionId);
    };
    const terminalRecoveryCurrent = async item => {
        if (!item.terminalRecovery) return true;
        if (!terminalReader || !item.terminalOwner || terminalIdentity()!==item.terminalOwner || authorizationDenied
            || handoffActive || proofActive || handoffRetry || isResourceConflicted(item.resourceId)) return false;
        try {
            const local=await terminalReader(item.resourceId);
            return local && String(local.id)===item.resourceId && await terminalLocalDigest(local)===item.terminalLocalSha;
        } catch (_) { return false; }
    };
    const terminalFlush = async (recovered=false) => {
        if (hasConflict()) { await conflictState('本机已收终态保留，分歧仍需核对'); return; }
        const pendingCount=await queue.pendingCount();
        publish({state:'queued',label:'主机数据：已安全排队 '+pendingCount+' 项',pendingCount});
        // For a rescue never request a writer handoff. Existing retained
        // normal writes use the old flush policy; recovered operation is
        // additionally marked to forbid an opportunistic 423 reclaim.
        if (exactWriter(state.writer) && isLocalWriter()) void flushQueue();
    };
    const scheduleTerminal = mark => {
        if(!terminalReader || terminalTimers.has(mark.operationId) || Number(mark.attempts||0)>=2) return;
        const timer=global.setTimeout?.(()=>{
            terminalTimers.delete(mark.operationId);
            void retryTerminalProtection('timer',mark.sessionId);
        },850);
        if(timer!=null)terminalTimers.set(mark.operationId,timer);
    };

    const recoverFirstTerminalFence = async (mark,wire) => {
        const anchor=mark.initialAnchor;
        if(authorizationDenied)return terminalReadHold(mark,'credential');
        if(!anchor||!terminalReader||!terminalOwned(mark)||handoffActive||proofActive||handoffRetry||isResourceConflicted(mark.sessionId))return null;
        const local=await terminalReader(mark.sessionId);
        if(!local||String(local.id)!==mark.sessionId||await terminalLocalDigest(local)!==mark.localSha||await terminalExactDigest(terminalWire(local,mark))!==mark.wireSha)return terminalReadHold(mark,'local');
        const key='session:'+mark.sessionId;
        const first=await queueOperation(()=>queue.terminalFence(key),'重新只读核对原终态基线');
        if(first.previousId!==null||first.revision!==anchor.revision||first.epoch!==anchor.epoch)return terminalReadHold(mark,'queue');
        const status=await request('/api/sync/status'),statusSync=status.data?.sync;
        if(!status.ok||status.data?.ok!==true)return [401,403].includes(status.status)?terminalReadHold(mark,'credential'):null;
        if(!exactWriter(statusSync?.writer)||Number(statusSync?.conflictCount||0)>0||!terminalOwned(mark))return terminalReadHold(mark,'writer');
        const hostRow=await request('/api/device/session-record?id='+encodeURIComponent(mark.sessionId));
        if(!hostRow.ok||hostRow.data?.ok!==true)return [401,403].includes(hostRow.status)?terminalReadHold(mark,'credential'):null;
        if(hostRow.data?.session?.id!==mark.sessionId||hostRow.data.session.hostRevision!==anchor.revision)return terminalReadHold(mark,'host');
        const current=await terminalReader(mark.sessionId);
        const last=await queueOperation(()=>queue.terminalFence(key),'复核原终态基线');
        const finalStatus=await request('/api/sync/status'),fresh=finalStatus.data?.sync;
        if(!current||await terminalLocalDigest(current)!==mark.localSha)return terminalReadHold(mark,'local');
        if(!same(first,last))return terminalReadHold(mark,'queue');
        if(!finalStatus.ok||finalStatus.data?.ok!==true)return [401,403].includes(finalStatus.status)?terminalReadHold(mark,'credential'):null;
        if(!exactWriter(fresh?.writer)||Number(fresh?.conflictCount||0)>0||(statusSync.writer?.claimedAt&&fresh?.writer?.claimedAt!==statusSync.writer.claimedAt)||!terminalOwned(mark))return terminalReadHold(mark,'writer');
        if(handoffActive||proofActive||handoffRetry||isResourceConflicted(mark.sessionId))return null;
        // Re-read the exact current resource after the asynchronous status.
        // The queue's atomic expected fence and host's existing optimistic
        // revision checks still arbitrate any later concurrent edit.
        const verifyRow=await request('/api/device/session-record?id='+encodeURIComponent(mark.sessionId));
        const finalLocal=await terminalReader(mark.sessionId);
        const finalFence=await queueOperation(()=>queue.terminalFence(key),'原终态最终只读校验');
        if(!verifyRow.ok||verifyRow.data?.ok!==true)return [401,403].includes(verifyRow.status)?terminalReadHold(mark,'credential'):null;
        if(verifyRow.data?.session?.id!==mark.sessionId||verifyRow.data.session.hostRevision!==anchor.revision)return terminalReadHold(mark,'host');
        if(!finalLocal||await terminalLocalDigest(finalLocal)!==mark.localSha)return terminalReadHold(mark,'local');
        if(!same(first,finalFence))return terminalReadHold(mark,'queue');
        if(!terminalOwned(mark))return terminalReadHold(mark,'writer');
        if(isResourceConflicted(mark.sessionId))return null;
        terminalReadHolds.delete(mark.operationId);
        return persistTerminal({...mark,fence:finalFence,verifiedFirstRead:true});
    };
    const protectTerminal = async (mark,wire,{recovery=false}={}) => {
        const key=mark.operationId;
        if(terminalInflight.has(key)) return terminalInflight.get(key);
        const work=(async()=>{
            if(!queue?.terminalProof || !queue?.terminalFence || !terminalOwned(mark) || mark.creating || mark.unreadable) {
                terminalNotify();return null;
            }
            const operation=terminalOperation(mark,wire);
            if (await terminalExactDigest(wire)!==mark.wireSha) return null;
            let proof=await queueOperation(()=>queue.terminalProof(operation,mark),'只读核对完整终态');
            if(terminalReceipt(proof,mark)){
                if(recovery && proof.terminalProof==='queued' && terminalReader){
                    const local=await terminalReader(mark.sessionId);
                    if(!local || await terminalLocalDigest(local)!==mark.localSha)return null;
                }
                forgetTerminal(mark);markTerminalSuccessor(mark,proof);if(proof.terminalProof==='queued')await terminalFlush(recovery);return proof;
            }
            if(!mark.fence && recovery) {
                const recovered=await recoverFirstTerminalFence(mark,wire);
                if(!recovered)return null;
                mark=recovered;
                operation.terminalIntent=mark;
            }
            if(!terminalOwned(mark) || !mark.fence || queue.conflictsUnreadable?.()) return null;
            // Existing strong single-resource conflict/authorization barriers
            // may hold a new terminal, but do not drop its independently
            // witnessed local intent or allow an opportunistic writer claim.
            if(recovery && (authorizationDenied || handoffActive || proofActive || handoffRetry || isResourceConflicted(mark.sessionId))) return null;
            const attempted=persistTerminal({...mark,attempts:Number(mark.attempts||0)+1,lastAttemptAt:Date.now()});
            try {
                if(recovery && terminalReader){
                    const local=await terminalReader(mark.sessionId);
                    if(!local || await terminalLocalDigest(local)!==mark.localSha)return null;
                }
                const queued=await queueOperation(()=>queue.enqueue({...operation,terminalRecovery:recovery===true}), '保护完整终态待传');
                proof=await queueOperation(()=>queue.terminalProof(operation,attempted),'终态入队实际回读');
                if(!terminalReceipt(proof,attempted) || (queued?.operationId && proof.terminalProof==='queued' && proof.operationId!==queued.operationId))
                    throw new Error('完整终态未取得对应队列凭证');
                if(recovery && proof.terminalProof==='queued' && terminalReader){
                    const local=await terminalReader(mark.sessionId);
                    if(!local || await terminalLocalDigest(local)!==mark.localSha)return null;
                }
                forgetTerminal(attempted);markTerminalSuccessor(attempted,proof);
                if(proof.terminalProof==='queued')await terminalFlush(recovery);
                return proof;
            } catch(error) {
                // A timed out transaction may still commit. Never invent a
                // new operation ID; next safe trigger first reads existing
                // pending/ACK and uses the immutable old intent fence.
                terminalNotify();
                scheduleTerminal(attempted);
                throw error;
            }
        })().finally(()=>terminalInflight.delete(key));
        terminalInflight.set(key,work);return work;
    };
    const retryTerminalProtection = async (trigger='manual',id=null) => {
        if(!terminalReader)return [];
        const outcomes=[];
        for(const row of terminalRows().filter(m=>!id||m.sessionId===String(id))){
            let mark=row;
            if(terminalInflight.has(mark.operationId)){
                if(trigger!=='manual')continue;
                // The user's one explicit retry must not be lost merely
                // because a prior read-only startup/visibility check is in flight.
                // Once settled, use the still-existing original mark, never a
                // second operation or a new model request.
                try{await terminalInflight.get(mark.operationId)}catch(_){}
                mark=terminalRows().find(m=>m.operationId===row.operationId);
                if(!mark)continue;
            }
            // Not a recurring poll. One delayed auto retry, and bounded
            // lifecycle/online/reopen triggers; manual retry can be explicit.
            if(trigger!=='manual' && (Number(mark.attempts||0)>=6
                || (trigger!=='timer' && Number(mark.attempts||0)>0 && Date.now()-Number(mark.lastAttemptAt||0)<500 && trigger!=='startup'))) continue;
            if(!terminalOwned(mark))continue;
            try {
                const local=await terminalReader(mark.sessionId);
                if(mark.creating||mark.unreadable||!mark.localSha||!mark.wireSha)continue;
                if(!local||String(local.id)!==mark.sessionId||await terminalLocalDigest(local)!==mark.localSha){terminalReadHold(mark,'local');continue;}
                const wire=terminalWire(local,mark);
                if(await terminalExactDigest(wire)!==mark.wireSha){terminalReadHold(mark,'local');continue;}
                const result=await protectTerminal(mark,wire,{recovery:true});
                outcomes.push({id:mark.sessionId,protected:terminalReceipt(result,mark)});
            } catch(error){ outcomes.push({id:mark.sessionId,protected:false}); }
        }
        terminalNotify();
        return outcomes;
    };
    const registerTerminalReader = reader => {
        terminalReader = typeof reader==='function' ? reader : null;
        if(terminalReader) global.setTimeout?.(()=>void retryTerminalProtection('startup'),0);
    };
    const terminalLocalCommitted = id => {
        for(const mark of terminalRows().filter(m=>m.sessionId===String(id))) scheduleTerminal(mark);
        void reconcileTerminalSuccessor(String(id));
    };
    const protectRetainedTerminal = async (session) => {
        const id=String(session?.id||''),owner=terminalIdentity();
        const markId=terminalId(), initialAnchor=queue?.terminalAnchor?.('session:'+id)||null;
        markTerminalGeneration(markId);
        const creating=persistTerminal({v:1,operationId:markId,sessionId:id,owner,creating:true,localSha:null,wireSha:null,initialAnchor,attempts:0,lastAttemptAt:0});
        const rawWire=sessionPayloadForSync(session);
        const localSha=await terminalLocalDigest(session).catch(()=>null),wireSha=await terminalExactDigest(rawWire).catch(()=>null);
        const syncFingerprint=await global.XingyueSyncQueue.fingerprintSession(rawWire).catch(()=>null);
        const existing=terminalRows().find(m=>m.operationId!==markId&&!m.creating&&!m.unreadable&&m.sessionId===id&&m.owner===owner&&m.localSha===localSha&&m.wireSha===wireSha);
        if(existing){
            forgetTerminal(creating);
            if(terminalInflight.has(existing.operationId))return terminalInflight.get(existing.operationId);
            // The same explicit terminal may be followed by local-only save;
            // its old operation identity/fence remains authoritative.
            return protectTerminal(existing,rawWire,{recovery:true});
        }
        const meta=terminalMeta(rawWire);
        let fence=null;
        try { fence=await queueOperation(()=>queue.terminalFence('session:'+id),'读取终态原待传凭证'); } catch (_) {}
        const mark=persistTerminal({v:1,operationId:markId,sessionId:id,owner,
            localSha,wireSha,syncFingerprint,meta,fence,initialAnchor,creating:false,messageCount:session.messages.length,attempts:0,lastAttemptAt:0});
        if(!owner||!localSha||!wireSha||!syncFingerprint||!fence){
            if(owner&&localSha&&wireSha&&syncFingerprint&&initialAnchor)scheduleTerminal(mark);
            terminalNotify();throw new Error('完整终态原基线首读或设备凭证未确认，请保全本机原文');
        }
        try { return await protectTerminal(mark,rawWire); }
        catch(error){ scheduleTerminal(terminalRows().find(m=>m.operationId===mark.operationId)||mark); throw error; }
    };

    const syncSession = (session, options = {}) => {
        if (!session?.id) return Promise.resolve(null);
        const id = String(session.id);
        if (sessionTimers.has(id)) clearTimeout(sessionTimers.get(id));
        const run = () => {
            sessionTimers.delete(id);
            // 离线队列本身也只保留跨设备所需的文字和【图片】标记。
            // 原图仍在发送设备的聊天仓，不随重试次数复制进补传队列。
            if (options.retainLocal === true) return protectRetainedTerminal(session);
            if (terminalRows().some(m=>m.sessionId===id)) return (async()=>{
                const localSha=await terminalLocalDigest(session).catch(()=>null);
                if (terminalRows().some(m=>m.sessionId===id&&m.localSha===localSha)){
                    await retryTerminalProtection('save',id);
                    return null;
                }
                return enqueue({ kind: 'session', resourceKey: `session:${id}`, resourceId: id, path: '/api/sync/session', payload: { session: sessionPayloadForSync(session) } }, options);
            })();
            return enqueue({ kind: 'session', resourceKey: `session:${id}`, resourceId: id, path: '/api/sync/session', payload: { session: sessionPayloadForSync(session) } }, options);
        };
        if (options.immediate || localRole === 'device') return run();
        sessionTimers.set(id, setTimeout(() => void run(), 700));
        return Promise.resolve(null);
    };

    const syncCollections = (collections, options = {}) => {
        if (collectionsTimer) clearTimeout(collectionsTimer);
        const run = () => {
            collectionsTimer = null;
            void enqueue({ kind: 'collections', resourceKey: 'collections:singleton', resourceId: 'singleton', path: '/api/sync/collections', payload: { collections } });
        };
        if (options.immediate) run();
        else collectionsTimer = setTimeout(run, 900);
    };

    const deleteSession = id => {
        const key = String(id || '');
        if (!key) return Promise.resolve(null);
        if (sessionTimers.has(key)) clearTimeout(sessionTimers.get(key));
        sessionTimers.delete(key);
        return enqueue({ kind: 'session-delete', resourceKey: `session:${key}`, resourceId: key, path: '/api/sync/session/delete', payload: { id: key } });
    };

    const syncAttachment = attachment => {
        return Promise.resolve(null);
    };

    const refreshStatus = async () => {
        const fence = writerFence;
        const epoch = transitionEpoch;
        const sequence = ++requestedStatus;
        const current = () => !writerTransitions && !handoffActive && !proofActive && epoch === transitionEpoch && fence === writerFence && sequence > appliedStatus;
        if (!current()) return state;
        if (isLocalWriter()) await flushQueue();
        if (!current()) return state;
        const pendingBeforeStatus = Number(await queue?.pendingCount() || 0);
        if (!current()) return state;
        // 新启动时必须先核对主机写入者；否则一个带旧队列的独立 iPhone 容器会因
        // pendingCount > 0 永远跳过状态请求，既无法交接，也无法安全补传。
        if (pendingBeforeStatus > 0 && !hasConflict() && !handoffRetry && !["checking", "unpaired"].includes(state.state) && !requiresExplicitWritingHandoff()) return state;
        try {
            const response = await request('/api/sync/status');
            if (!current()) return state;
            if (response.status === 401 || response.status === 403) {
                authorizationDenied = true;
                appliedStatus = sequence;
                return publish({ state: 'unpaired', label: '主机数据：等待设备配对', reason: response.data?.error || '' });
            }
            if (!response.ok || !response.data?.ok) throw new Error(response.data?.error || `HTTP ${response.status}`);
            appliedStatus = sequence;
            authorizationDenied = false;
            const writer = response.data.sync?.writer || null;
            state = { ...state, writer, hostConflictCount: Number(response.data.sync?.conflictCount || 0) };
            if (pendingBeforeStatus > 0 && isLocalWriter()) return flushQueue();
            const conflictCount = Math.max(Number(response.data.sync?.conflictCount || 0), activeLocalConflictCount());
            if (conflictCount) return publish({ state: 'conflict', label: '主机数据：分叉待逐条核对，原记录仍保留', conflictCount, pendingCount: pendingBeforeStatus,
                reason: activeLocalConflictCount() && !state.hostConflictCount ? '主机冲突总数已归零，但还缺逐条已处理凭证，不能据此清除本机标记；无关且已获写权窗口可继续' : '主机只提供冲突总数，尚不能核实具体窗口，完整已收回复保留待传' });
            if (!isLocalWriter()) return publish({ state: 'readonly', label: (writer?.type==='desktop' ? '电脑在写入 · 本入口只读' : localRole==='desktop' ? '手机在写入 · 电脑只读' : '另一手机入口在写入 · 此处只读'), writer, pendingCount: pendingBeforeStatus, conflictCount: 0, reason: '点击交接按钮后才会在本设备继续写入' });
            return publish(response.data.sync?.saved
                ? { state: 'saved', label: `主机已保存 · ${localRole === 'desktop' ? '电脑' : '本入口'}可写`, writer, lastSavedAt: response.data.sync.lastSavedAt, pendingCount: 0, conflictCount: 0, reason: '' }
                : { state: 'idle', label: `等待保存 · ${localRole === 'desktop' ? '电脑' : '本入口'}可写`, writer, lastSavedAt: null, pendingCount: 0, conflictCount: 0, reason: '' });
        } catch (error) {
            if (!current()) return state;
            appliedStatus = sequence;
            if (!current()) return state;
            return publish({ state: hasConflict() ? 'conflict' : (handoffRetry ? 'readonly' : 'offline'), label: hasConflict() ? '主机数据：暂时断线，原冲突仍保留' : '主机数据：等待主机恢复', conflictCount: Math.max(activeLocalConflictCount(), Number(state.hostConflictCount || 0)), pendingCount: pendingBeforeStatus, reason: error?.message || '主机暂不可用' });
        }
    };

    const same = (a, b) => global.XingyueSyncQueue.valuesEqual(a, b);
    const fingerprint = session => global.XingyueSyncQueue.fingerprintSession(sessionPayloadForSync(session));
    const exactWriter = writer => {
        if (!writer || writer.type !== localRole) return false;
        if (localRole === 'desktop') return true;
        const id = (() => { try { return JSON.parse(global.localStorage?.getItem('xingyue_host_device_info') || 'null')?.id || null; } catch (_) { return null; } })();
        return Boolean(id && writer.id === id);
    };
    const assertEmpty = async (data,restoreToken=null) => {
        if(restoreToken)assertRestoreToken(restoreToken);else assertTerminalClear();
        const pending=await pendingOrTimer();
        if(restoreToken)assertRestoreToken(restoreToken);else assertTerminalClear();
        if (!queue || hasConflict() || Number(data?.sync?.conflictCount || 0) || pending) {
            throw new Error('本机或主机仍有待传、分叉或未完成保存，已保留本机内容');
        }
    };
    const acceptHost2Conflicts = async () => {
        throw new Error('当前不支持批量覆盖。请逐条核对已处理凭证；原分歧和待传仍保留');
    };
    const beginRestore = async (durationMs = 5000) => {
        const token=captureRestoreToken();
        await assertEmpty(null,token);
        assertRestoreToken(token);
        syncSuspendedUntil = Date.now() + Math.max(1000, Number(durationMs || 5000));
    };
    const readbackSourceOwner = source => {
        if(source?.type==='desktop' && source.id==='desktop')return 'desktop';
        return source?.type==='device'&&typeof source.id==='string'&&source.id.trim()?'device:'+source.id:null;
    };
    const stripReadbackMeta = row => {
        const {hostRevision,hostSavedAt,syncSource,...body}=row||{};
        // Only the existing false/absent archive default is equivalent;
        // real archive state, creation/time, title and unknown fields remain.
        if(body.archived===false)delete body.archived;
        return body;
    };
    const readbackMessage = row => {
        const result={...row};
        // These are the exact defaults already omitted by old/new tail
        // projection. Do not treat a nonempty context, differing display,
        // visible reasoning, versions, tools, or other data as an omission.
        if(result.role==='user'&&result.sourceLayer==='user')delete result.sourceLayer;
        if(typeof result.content==='string'&&result.displayContent===result.content)delete result.displayContent;
        for(const k of ['attachments','toolContexts'])if(Array.isArray(result[k])&&result[k].length===0)delete result[k];
        return result;
    };
    const canonicalReadback = row => {
        const body=stripReadbackMeta(row);
        if(!Array.isArray(body.messages)||!body.messages.every(m=>m&&typeof m==='object'&&!Array.isArray(m)))return null;
        return {...body,messages:body.messages.map(readbackMessage)};
    };
    const equivalentReadback = (hostRow,local) => {
        if(!hostRow?.id||!local?.id||String(hostRow.id)!==String(local.id))return false;
        const a=canonicalReadback(hostRow),b=canonicalReadback(sessionPayloadForSync(local));
        return Boolean(a&&b&&same(a,b));
    };
    const uniquelyListed=(data,id)=>Array.isArray(data?.sessions)&&data.sessions.filter(r=>String(r?.id||'')===String(id)).length===1;
    const preserveVerifiedLocalReadback = (hostRow,local,data) => {
        const owner=terminalIdentity();
        if(!owner||authorizationDenied||!exactWriter(data?.sync?.writer)||readbackSourceOwner(data.sync.writer)!==owner||!data.sync.writer.claimedAt||Number(data.sync.conflictCount||0)>0
            || isResourceConflicted(hostRow?.id)||hasUnresolvedReadbackSubmission(hostRow?.id)
            || !uniquelyListed(data,hostRow?.id)||queue?.getRevision('session:'+String(hostRow?.id))!==hostRow.hostRevision
            || readbackSourceOwner(hostRow.syncSource)!==owner||!equivalentReadback(hostRow,local))return null;
        // Exact full corresponding wire content on the same known host
        // version: preserve the original local representation, including
        // its known local-only projection defaults/attachments. This does
        // not grant writing authority or clear any confirmation by itself.
        return local;
    };
    const hasUnresolvedReadbackSubmission = id => {
        try{
            const prefix='xingyue_unsent_text_v2:', storage=global.localStorage;
            const isPending=(r,key)=>{
                if(!r||r.v!==2||r.kind!=='submission'||typeof r.key!=='string'||typeof r.revision!=='string'
                    || typeof r.sessionId!=='string'||!r.sessionId||key&&key!==r.key)return true;
                if(r.sessionId!==String(id))return false;
                const retired=storage.getItem(prefix+'retired:'+encodeURIComponent(r.key)+':'+encodeURIComponent(r.revision));
                if(retired)try{const mark=JSON.parse(retired);if(mark?.v===2&&Number.isFinite(mark.at)&&mark.at>=0)return false}catch(_){}
                return true;
            };
            if(!storage)return true;
            for(let i=0;i<storage.length;i++){
                const k=storage.key(i);if(k?.startsWith(prefix+'submit:')&&isPending(JSON.parse(storage.getItem(k)),k))return true;
            }
            const raw=global.sessionStorage?.getItem(prefix+'tab-pending');
            if(raw){const pending=JSON.parse(raw);if(!Array.isArray(pending)||pending.some(r=>isPending(r,null)))return true;}
            return false;
        }catch(_){return true;}
    };
    const rememberHostRevisions = (data,receipts=new Map(),ordinary=false) => {
        const entries=[];
        for (const session of Array.isArray(data?.sessions) ? data.sessions : []) {
            if (session?.id && session?.hostRevision)entries.push({resourceKey:'session:'+session.id,revision:session.hostRevision,receipt:receipts.get(String(session.id))||null});
        }
        const rev = data?.collections?.hostRevision || data?.sync?.collectionsRevision;
        if(rev)entries.push({resourceKey:'collections:singleton',revision:rev,receipt:null});
        if(ordinary)queue.applyReadbackRevisions(entries,true);
        else for(const {resourceKey,revision,receipt} of entries)queue?.setRevision(resourceKey,revision,receipt);
    };
    const READBACK_ROUND_MS=3000,READBACK_PARALLEL=4;
    const readbackNow=()=>typeof global.performance?.now==='function'?global.performance.now():Date.now();
    const readbackUnverified=()=>{const e=new Error('本轮主机回读核验尚未完成，原确认号及本机内容保留；可在网络恢复后重新只读核对');e.code='READBACK_UNVERIFIED';return e;};
    const preparedReadbacks=new WeakMap();
    // 只在本次核验内比较现用凭证，绝不将凭证写入谱系或测试结果。
    const readbackCredential=()=>localRole==='desktop'?global.xingyueDesktop?.requestLocalAgent:getDeviceToken();
    const prepareReadback = async (data,token=captureRestoreToken()) => {
        await assertEmpty(data,token);assertRestoreToken(token);
        const receipts=new Map(),owner=terminalIdentity(),credential=readbackCredential(),writer=data?.sync?.writer,deadline=readbackNow()+READBACK_ROUND_MS;
        const controller=typeof global.AbortController==='function'?new global.AbortController():null;
        let stopped=false,timer=null;
        const stop=()=>{stopped=true;controller?.abort();};
        const guard=()=>{if(stopped||readbackNow()>=deadline||owner!==terminalIdentity()||credential!==readbackCredential())throw readbackUnverified();assertRestoreToken(token);};
        const requestRead=async path=>{guard();const reply=await request(path,undefined,controller?.signal);guard();return reply;};
        const histories=[],rows=new Map(),candidates=[],snapshot=structuredClone(data);
        // 已知的其他写者属于明确变更，而信息缺失不是可信的空回执集合。
        const knownOther=writer&&readbackSourceOwner(writer)&&readbackSourceOwner(writer)!==owner;
        if(owner&&terminalReader&&!authorizationDenied&&!handoffActive&&!proofActive&&!handoffRetry&&!knownOther){
            for(const row of Array.isArray(data?.sessions)?data.sessions:[]){
                if(!row?.id||!row.hostRevision||!uniquelyListed(data,row.id)||readbackSourceOwner(row.syncSource)!==owner)continue;
                const resourceKey='session:'+row.id,receipt=queue.readbackReceipt(resourceKey,owner,row.hostRevision);
                if(receipt){histories.push({resourceKey,receipt});rows.set(resourceKey,row);}
            }
        }
        // 在任何慢请求前先保存所有可能对应的原凭据并推进外部纪元，暂时不提供成功证明。
        const held=histories.length?queue.suspendReadbackReceipts(histories):new Map();
        const validOwner=()=>Boolean(owner&&owner===terminalIdentity()&&credential&&credential===readbackCredential()&&!authorizationDenied&&!handoffActive&&!proofActive&&!handoffRetry);
        const validInitial=()=>Boolean(validOwner()&&exactWriter(writer)&&readbackSourceOwner(writer)===owner
            &&typeof writer.claimedAt==='string'&&writer.claimedAt&&data?.sync?.conflictCount===0
            &&Number.isSafeInteger(data.sync.writes)&&data.sync.writes>=0&&typeof data.sync.lastSavedAt==='string'&&data.sync.lastSavedAt);
        const exactStatus=s=>Boolean(s?.ok&&s.data?.ok===true&&exactWriter(s.data.sync?.writer)&&readbackSourceOwner(s.data.sync.writer)===owner
            &&s.data.sync.writer.claimedAt===writer.claimedAt&&s.data.sync?.conflictCount===0
            &&data.sync.writes===s.data.sync?.writes&&data.sync.lastSavedAt===s.data.sync?.lastSavedAt);
        const checkLocal=async ({row,captured,local})=>{
            guard();const current=await terminalReader(String(row.id));guard();
            if(!validOwner()||isResourceConflicted(row.id)||hasUnresolvedReadbackSubmission(row.id)||!same(local,current)
                ||!same(captured,queue.readbackReceipt('session:'+row.id,owner,row.hostRevision)))throw readbackUnverified();
            return current;
        };
        const work=async()=>{
            if(held.size&&!validInitial())throw readbackUnverified();
            for(const [resourceKey,captured] of held){
                guard();const row=rows.get(resourceKey);
                if(isResourceConflicted(row.id)||hasUnresolvedReadbackSubmission(row.id))continue;
                const local=await terminalReader(String(row.id));guard();const wire=sessionPayloadForSync(local);
                if(!equivalentReadback(row,local)||!same(canonicalReadback(local),canonicalReadback(wire))
                    ||await terminalExactDigest(wire)!==captured.terminalWireSha)continue;
                guard();candidates.push({row,captured,local});
            }
            if(candidates.length){
                if(!exactStatus(await requestRead('/api/sync/status')))throw readbackUnverified();
                let nextIndex=0;
                const worker=async()=>{
                    for(;;){
                        guard();const i=nextIndex++;if(i>=candidates.length)return;
                        const item=candidates[i],{row,captured}=item;
                        const remote=await requestRead('/api/device/session-record?id='+encodeURIComponent(String(row.id)));
                        const actual=remote.data?.session;
                        if(!remote.ok||remote.data?.ok!==true||!actual||!same(actual,row))throw readbackUnverified();
                        const current=await checkLocal(item);
                        if(!equivalentReadback(actual,current))throw readbackUnverified();
                        guard();receipts.set(String(row.id),captured);
                    }
                };
                await Promise.all(Array.from({length:Math.min(READBACK_PARALLEL,candidates.length)},()=>worker()));
                if(!exactStatus(await requestRead('/api/sync/status'))||!validOwner())throw readbackUnverified();
                for(const item of candidates)await checkLocal(item);
            }
            guard();await assertEmpty(data,token);guard();
            if(!same(data,snapshot))throw readbackUnverified();
            const key=Object.freeze({});preparedReadbacks.set(key,{data,snapshot,token,deadline,owner,credential,receipts,candidates});return key;
        };
        const limit=new Promise((_,reject)=>{
            const fn=()=>{stop();reject(readbackUnverified());};
            timer=typeof global.setTimeout==='function'?global.setTimeout(fn,Math.max(0,deadline-readbackNow())):setTimeout(fn,Math.max(0,deadline-readbackNow()));
        });
        try{return await Promise.race([work(),limit]);}
        catch(error){stop();throw error?.code==='READBACK_UNVERIFIED'?error:readbackUnverified();}
        finally{if(timer!=null){if(typeof global.clearTimeout==='function')global.clearTimeout(timer);else clearTimeout(timer);}}
    };
    const consumeReadback=async (data,token,key)=>{
        const prepared=preparedReadbacks.get(key);preparedReadbacks.delete(key);
        if(!prepared||prepared.data!==data||prepared.token!==token||!same(data,prepared.snapshot)||readbackNow()>=prepared.deadline)throw readbackUnverified();
        let timer=null,ended=false;
        const guard=()=>{if(ended||readbackNow()>=prepared.deadline||prepared.owner!==terminalIdentity()||prepared.credential!==readbackCredential())throw readbackUnverified();assertRestoreToken(token);};
        const work=async()=>{
            guard();await assertEmpty(data,token);guard();
            for(const {row,captured,local} of prepared.candidates){
                guard();const current=await terminalReader(String(row.id));guard();
                if(terminalIdentity()!==prepared.owner||authorizationDenied||handoffActive||proofActive||handoffRetry
                    ||isResourceConflicted(row.id)||hasUnresolvedReadbackSubmission(row.id)||!same(local,current)
                    ||!same(captured,queue.readbackReceipt('session:'+row.id,prepared.owner,row.hostRevision)))throw readbackUnverified();
            }
            await assertEmpty(data,token);guard();if(!same(data,prepared.snapshot))throw readbackUnverified();
            return prepared.receipts;
        };
        const limit=new Promise((_,reject)=>{const fn=()=>{ended=true;reject(readbackUnverified());};const delay=Math.max(0,prepared.deadline-readbackNow());timer=typeof global.setTimeout==='function'?global.setTimeout(fn,delay):setTimeout(fn,delay);});
        try{return await Promise.race([work(),limit]);}finally{ended=true;if(timer!=null){if(typeof global.clearTimeout==='function')global.clearTimeout(timer);else clearTimeout(timer);}}
    };
    const adoptHostData = async (data,token=captureRestoreToken(),options={}) => {
        await assertEmpty(data,token);
        const explicit=options.explicit===true;
        const receipts=explicit?new Map():await consumeReadback(data,token,options.prepared||await prepareReadback(data,token));
        if(explicit)await assertEmpty(data,token);assertRestoreToken(token);
        rememberHostRevisions(data,receipts,!explicit);
        syncSuspendedUntil = Date.now() + 5000;
        return publish({ state: 'saved', label: '主机数据：已恢复到本设备', pendingCount: 0, conflictCount: 0, lastSavedAt: new Date().toISOString(), reason: '' });
    };
    const adoptHostBaseline = async (data,token=captureRestoreToken(),options={}) => {
        await assertEmpty(data,token);
        const explicit=options.explicit===true;
        const receipts=explicit?new Map():await consumeReadback(data,token,options.prepared||await prepareReadback(data,token));
        if(explicit)await assertEmpty(data,token);assertRestoreToken(token);
        rememberHostRevisions(data,receipts,!explicit);
        return publish({ state: 'saved', label: '主机数据：手机新增内容已同步到电脑', pendingCount: 0, conflictCount: 0, lastSavedAt: data?.sync?.lastSavedAt || new Date().toISOString(), reason: '' });
    };
    const reportRetained = async error => {
        const pendingCount = Number(await queue?.pendingCount().catch(() => state.pendingCount) || 0);
        const conflictCount = Math.max(activeLocalConflictCount(), Number(state.hostConflictCount || 0));
        return publish({ state: conflictCount ? 'conflict' : pendingCount ? 'queued' : 'readonly', pendingCount, conflictCount,
            label: conflictCount ? '主机数据：分叉待逐条核对，原记录仍保留' : pendingCount ? '主机数据：本机待传仍保留，交接未完成' : '主机数据：交接未完成，请核对后明确重试',
            reason: error?.message || '' });
    };
    const holdLocalReadback = async reason => {
        persistHandoffRetry(true);
        await reportRetained(new Error(reason || '发现本机尚未核对的窗口，已保留原内容'));
    };
    const checkHandoffStatus = async (data, writer) => {
        await assertEmpty(data);
        const status = await request('/api/sync/status');
        const fresh = status.data?.sync;
        if (!status.ok || !status.data?.ok || !exactWriter(fresh?.writer)
            || (writer?.claimedAt && fresh.writer?.claimedAt !== writer.claimedAt)
            || (Number.isFinite(data.sync?.writes) && data.sync.writes !== fresh?.writes)
            || (data.sync?.lastSavedAt && data.sync.lastSavedAt !== fresh?.lastSavedAt)) {
            throw new Error('主机快照或写入权尚未核对一致，请明确重试交接');
        }
        state = { ...state, writer: fresh.writer, hostConflictCount: Number(fresh.conflictCount || 0) };
        await assertEmpty(data);
        return fresh.writer;
    };

    const claimWritingTurn = async commitSnapshot => {
        if (handoffActive || proofActive) throw new Error('正在核对本机内容，请勿重复点击');
        const terminalToken=captureRestoreToken();
        handoffActive = true; transitionEpoch += 1;
        let staged = null;
        try {
            if (hasConflict()) throw new Error('本机或主机有分叉待核对，已保留原记录');
            if (typeof commitSnapshot !== 'function') throw new Error('交接缺少本机保存步骤');
            if (flushing || sessionTimers.size || collectionsTimer) throw new Error('本机仍在保存，请稍后明确重试');
            const initial = await queue.list();
            const operations = initial.map(item => item.operationId);
            assertRestoreToken(terminalToken);
            persistHandoffRetry(true);
            publish({ state: 'saving', label: '主机数据：正在核对交接及本机内容', pendingCount: operations.length, reason: '' });
            assertRestoreToken(terminalToken);
            const response = await request('/api/sync/handoff', {});
            assertRestoreToken(terminalToken);
            if (!response.ok || !response.data?.data || !exactWriter(response.data.writer)) throw new Error(response.data?.error || '设备交接失败或写入权未确认');
            authorizationDenied = false;
            let data = response.data.data, writer = response.data.writer;
            state = { ...state, writer, hostConflictCount: Number(data.sync?.conflictCount || 0) };
            if (hasConflict() || !same(operations, (await queue.list()).map(item => item.operationId))) throw new Error('交接期间新增待传或分歧，原记录已保留');
            if (operations.length) {
                handoffFlush = true;
                try { await flushQueue(operations); } finally { handoffFlush = false; }
                await assertEmpty(data);
                const refreshed = await request('/api/device/data');
                if (!refreshed.ok || !refreshed.data?.data) throw new Error('补传后未能重新读取主机');
                data = refreshed.data.data; writer = data.sync?.writer;
                if (!exactWriter(writer)) throw new Error('主机写入权已变化');
            }
            if (!Array.isArray(data.sessions) || !data.collections || typeof data.collections !== 'object' || Array.isArray(data.collections)) throw new Error('主机没有返回完整窗口和集合');
            writer = await checkHandoffStatus(data, writer);
            assertRestoreToken(terminalToken);
            staged = await commitSnapshot(data, () => assertEmpty(data,terminalToken));
            assertRestoreToken(terminalToken);
            if (staged?.localTail?.length) {
                const tails = staged.localTail;
                if (typeof staged.verifyLocal !== 'function' || !await staged.verifyLocal()
                    || tails.some(item => !item?.session?.id || !item.hostRevision
                        || queue.getRevision('session:' + item.session.id) !== item.hostRevision)) {
                    throw new Error('发现未入队的新尾，缺少匹配的主机基线，原本机窗口仍保留，请先核对');
                }
                await assertEmpty(data);
                for (const item of tails) {
                    if (!await staged.verifyLocal()) throw new Error('本机新尾已变化，保留窗口与已排队内容');
                    const id = String(item.session.id);
                    await queue.enqueue({kind:'session',resourceKey:'session:'+id,resourceId:id,path:'/api/sync/session',payload:{session:sessionPayloadForSync(item.session)}});
                }
                throw new Error('发现本机未入队的新尾，已保留并加入既有待传队列，请明确重试交接');
            }
            if (!staged || typeof staged.finalize !== 'function' || typeof staged.rollback !== 'function') throw new Error('本机保存没有提供可核对结果');
            writer = await checkHandoffStatus(data, writer);
            assertRestoreToken(terminalToken);
            await staged.finalize();
            await assertEmpty(data,terminalToken);
            assertRestoreToken(terminalToken);
            rememberHostRevisions(data);
            persistHandoffRetry(false);
            handoffActive = false;
            publish({ state: 'saved', label: '主机数据：交接完成 · 当前入口可继续', writer, pendingCount: 0, conflictCount: 0, hostConflictCount: 0, lastSavedAt: data?.sync?.lastSavedAt || new Date().toISOString(), reason: '' });
            return data;
        } catch (error) {
            if (staged) try { await staged.rollback(); } catch (_) {}
            await reportRetained(error);
            throw error;
        } finally { handoffActive = false; handoffFlush = false; syncSuspendedUntil = 0; transitionEpoch += 1; }
    };

    // Authenticated READ-ONLY single-conflict receipt. An older host can
    // omit it; absence stays fail-closed. There is no remote resolution.
    const receiptFields = ['type','status','resolution','conflictId','resourceId','resourceKey','kind','receiptId','operationId','baseRevision','conflictHostRevision','resolvedHostRevision','incomingSha256','resolvedSha256','sourceType','sourceId','issuedAt','expiresAt'];
    const receiptShape = receipt => Object.fromEntries(receiptFields.map(key => [key, receipt[key]]));
    const receiptVersion = 'session-conflict-resolution-v1';
    const nonblank = value => typeof value === 'string' && value.trim() === value && value.length > 0;
    const sha = value => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
    const receiptUtcMillis = value => {
        if(typeof value!=='string'||!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value))return null;
        const time=Date.parse(value);
        return Number.isSafeInteger(time)&&new Date(time).toISOString()===value?time:null;
    };
    const validReceiptSource = receipt => {
        // A real old host never issued a valid simplified receipt. All four
        // source/time fields are required, even if an entire group is absent.
        const extra=['sourceType','sourceId','issuedAt','expiresAt'];
        if(!receipt||extra.some(key=>!nonblank(receipt[key])))return false;
        const id=localRole==='desktop'?'desktop':(()=>{try{return JSON.parse(global.localStorage?.getItem('xingyue_host_device_info')||'null')?.id||null}catch(_){return null}})();
        const issued=receiptUtcMillis(receipt.issuedAt),expires=receiptUtcMillis(receipt.expiresAt),now=Date.now();
        return receipt.sourceType===localRole&&nonblank(id)&&receipt.sourceId===id
            &&issued!==null&&expires!==null&&expires>issued
            &&expires-issued<=7*24*60*60*1000&&Number.isSafeInteger(now)&&now>=issued&&now<expires;
    };
    const requireReceiptCurrent = receipt => {
        if(!validReceiptSource(receipt))throw new Error('逐条凭证来源或有效时间未确认，原记录仍保留，请核对设备与时间后重试');
    };
    const reconcileResolvedConflict = async ({ conflictId, resourceId, readLocal, prepareLocal, compareSave } = {}) => {
        if (handoffActive || proofActive || flushing) throw new Error('仍有保存或核对进行中，请稍后重试');
        assertTerminalClear(resourceId);
        proofActive = true; transitionEpoch += 1;
        let original = null, replacement = null, committed = false, cleared = false;
        try {
            if (!nonblank(conflictId) || !nonblank(resourceId) || typeof readLocal !== 'function'
                || typeof prepareLocal !== 'function' || typeof compareSave !== 'function') throw new Error('请选择正确的单条冲突');
            // A mixed old queue would ignore the commit-time guard parameter.
            // Fail closed only for receipt reconciliation; regular chat and
            // its queue remain available under their existing conditions.
            if(queue?.receiptTimeGuardVersion!==1)throw new Error('本机逐条凭证核对模块尚未对齐，原记录仍保留，请重新核对');
            const resourceKey = 'session:' + resourceId;
            const selected = queue.getConflicts().filter(mark => mark?.conflictId === conflictId);
            if (selected.length !== 1 || selected[0].resourceKey !== resourceKey || selected[0].resourceId !== resourceId || selected[0].kind !== 'session') throw new Error('未找到唯一匹配的本机冲突，未更改');
            let marker = selected[0];
            const sameMarkerAndNoPending = async () => {
                assertTerminalClear(resourceId);
                const current = queue.getConflicts().filter(mark => mark?.conflictId === conflictId);
                if (current.length !== 1 || !same(marker, current[0])
                    || queue.getConflicts().filter(mark => mark?.resourceKey === resourceKey).length !== 1 || sessionTimers.has(resourceId)
                    || (await queue.list()).some(item => item.resourceKey === resourceKey)) throw new Error('所选窗口本机记录已变化或有待传，已保留冲突');
                assertTerminalClear(resourceId);
            };
            await sameMarkerAndNoPending();
            original = await readLocal(resourceId);
            const localSha = await fingerprint(original);
            const priorIntent = marker.preparedReceipt;
            const savedBeforeReopen = priorIntent && sha(priorIntent.incomingSha256) && sha(priorIntent.resolvedSha256)
                && localSha === priorIntent.resolvedSha256;
            const incomingSha256 = savedBeforeReopen ? priorIntent.incomingSha256 : localSha;
            if (!sha(incomingSha256) || original?.id !== resourceId || (marker.incomingSha256 && marker.incomingSha256 !== incomingSha256)) throw new Error('本机原稿无法完整匹配，未解除保护');
            const loadProof = async () => {
                const res = await request('/api/device/data');
                const data = res.data?.data;
                if (!res.ok || !data || !Array.isArray(data.sessions)) throw new Error('主机无法回读，已保留原冲突');
                const receipts = Array.isArray(data.resolvedSessionConflicts) ? data.resolvedSessionConflicts.filter(item => item?.conflictId === conflictId) : [];
                if (receipts.length !== 1) throw new Error('主机只有计数或缺唯一逐条已处理凭证，已保留两侧');
                const receipt = receiptShape(receipts[0]);
                const rows = data.sessions.filter(row => row?.id === resourceId);
                requireReceiptCurrent(receipt);
                if (receipt.type !== receiptVersion || receipt.status !== 'resolved' || receipt.resolution !== 'preserve-merged' 
                    || receipt.resourceId !== resourceId || receipt.resourceKey !== resourceKey || receipt.kind !== 'session'
                    || !nonblank(receipt.receiptId) || !nonblank(receipt.operationId)
                    || (receipt.baseRevision !== null && !nonblank(receipt.baseRevision))
                    || !nonblank(receipt.conflictHostRevision) || !nonblank(receipt.resolvedHostRevision)
                    || receipt.resolvedHostRevision === receipt.conflictHostRevision
                    || receipt.incomingSha256 !== incomingSha256 || !sha(receipt.resolvedSha256)
                    || (marker.operationId && marker.operationId !== receipt.operationId)
                    || (Object.prototype.hasOwnProperty.call(marker,'baseRevision') && marker.baseRevision !== receipt.baseRevision)
                    || (marker.conflictHostRevision && marker.conflictHostRevision !== receipt.conflictHostRevision)
                    || (!Object.prototype.hasOwnProperty.call(marker,'baseRevision') && queue.getRevision(resourceKey) !== receipt.baseRevision
                        && !(priorIntent && same(priorIntent,receipt) && queue.getRevision(resourceKey) === receipt.resolvedHostRevision))
                    || (savedBeforeReopen && !same(priorIntent, receipt))
                    || rows.length !== 1 || rows[0].hostRevision !== receipt.resolvedHostRevision
                    || await fingerprint(rows[0]) !== receipt.resolvedSha256) throw new Error('逐条凭证、原稿或主机现行版本不匹配，未解除保护');
                requireReceiptCurrent(receipt);
                return { receipt, row: rows[0], hostCount: Number(data.sync?.conflictCount || 0) };
            };
            const first = await loadProof();
            replacement = savedBeforeReopen ? original : await prepareLocal(first.row, original);
            if (replacement?.id !== resourceId || await fingerprint(replacement) !== first.receipt.resolvedSha256) throw new Error('回读内容无法无损保存，已保留原冲突');
            await sameMarkerAndNoPending();
            if (!same(await readLocal(resourceId), original)) throw new Error('本机窗口已变化，未解除保护');
            const second = await loadProof();
            if (!same(first.receipt, second.receipt)) throw new Error('主机处理凭证已变化');
            await sameMarkerAndNoPending();
            // A previous interrupted page may already hold that exact resolved
            // row. Re-read the same trusted receipt and digest rather than rewrite.
            if (!savedBeforeReopen) {
                requireReceiptCurrent(first.receipt);
                const prepared = await queue.prepareVerifiedConflict(marker, first.receipt);
                if (!prepared) throw new Error('本机冲突或待传已变化，未保存');
                marker = prepared;
                await sameMarkerAndNoPending();
                requireReceiptCurrent(first.receipt);
                await compareSave(original, replacement,()=>assertTerminalClear(resourceId));
                committed = true;
            }
            if (!same(await readLocal(resourceId), replacement)) throw new Error('本机写入未完整回读');
            const third = await loadProof();
            if (!same(first.receipt, third.receipt)) throw new Error('主机版本更新，保留冲突');
            await sameMarkerAndNoPending();
            if (!same(await readLocal(resourceId), replacement)) throw new Error('本机回读后已有较新修改');
            requireReceiptCurrent(first.receipt);
            persistHandoffRetry(true);
            // The final gate also runs inside the queue's synchronous marker
            // CAS; a delay acquiring IndexedDB must not extend validity.
            if (!await queue.removeVerifiedConflict(marker, first.receipt.resolvedHostRevision,()=>validReceiptSource(first.receipt)&&!terminalProtectionFor(resourceId))) throw new Error('本机标记或待传已变化');
            cleared = true;
            state = { ...state, hostConflictCount: third.hostCount };
            await reportRetained(new Error(activeLocalConflictCount() || third.hostCount ? '已核对这一条，其他分歧仍保留' : '这一条已核对，仍需手工正常交接'));
            return { session: replacement, conflictId, resourceId };
        } catch (error) {
            if (committed && !cleared) try { await compareSave(replacement, original); } catch (_) { }
            if (hasConflict() || handoffRetry) await reportRetained(error);
            throw error;
        } finally { proofActive = false; transitionEpoch += 1; }
    };
    const hasLocalChanges = async ({terminalResourceIds=null}={}) => {
        const guarded=()=>Array.isArray(terminalResourceIds)?terminalResourceIds.some(id=>terminalProtectionFor(id)):terminalProtectionFor();
        if(guarded())return true;
        const pending=await pendingOrTimer();
        return Boolean(guarded()||handoffActive||proofActive||handoffRetry||hasConflict()||pending);
    };

    const completeAuthoritativeRestore = async (sessions, collections) => {
        assertTerminalClear();
        const waitMs = Math.max(0, syncSuspendedUntil - Date.now() + 50);
        if (waitMs) await new Promise(resolveWait => setTimeout(resolveWait, waitMs));
        assertTerminalClear();
        syncSuspendedUntil = 0;
        for (const session of Array.isArray(sessions) ? sessions : []) {
            if (!session?.id) continue;
            const id = String(session.id);
            assertTerminalClear(id);
            await queue?.enqueue({ kind: 'session', resourceKey: `session:${id}`, resourceId: id, path: '/api/sync/session', payload: { session: sessionPayloadForSync(session) } });
        }
        if (collections) await queue?.enqueue({ kind: 'collections', resourceKey: 'collections:singleton', resourceId: 'singleton', path: '/api/sync/collections', payload: { collections } });
        return flushQueue();
    };

    if (typeof global.addEventListener === 'function') {
        global.addEventListener('online', () => { void refreshStatus(); void retryTerminalProtection('online'); });
        global.document?.addEventListener?.('visibilitychange', () => { if (global.document?.visibilityState === 'visible') { void refreshStatus(); void retryTerminalProtection('visible'); } });
        global.setInterval?.(() => void refreshStatus(), 5000);
    }

    global.XingyueHostSync = Object.freeze({
        syncSession, syncCollections, deleteSession, syncAttachment, refreshStatus, flushQueue, acceptHost2Conflicts, reconcileResolvedConflict, beginRestore, adoptHostData, adoptHostBaseline, claimWritingTurn, isLocalWriter, isResourceConflicted, holdLocalReadback, hasHostWriteAuthority, requiresExplicitWritingHandoff, hasLocalChanges, completeAuthoritativeRestore,
        getStatus: terminalDisplay,
        registerTerminalReader, terminalLocalCommitted, retryTerminalProtection,
        terminalProtectionFor, assertTerminalClear, captureRestoreToken, assertRestoreToken, assertHostRestoreSafe:assertEmpty, preserveVerifiedLocalReadback, prepareReadback,
        getPendingCount: () => queue?.pendingCount() || Promise.resolve(0),
        getSessionRevision: id => queue?.getRevision?.("session:" + String(id)) || null,
        getConflicts: () => queue?.getConflicts() || []
    });
})(window);
