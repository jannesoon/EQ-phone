(function initXingyueSyncQueue(global) {
    'use strict';

    const DB_NAME = 'xingyue_sync_queue_v1';
    const STORE_NAME = 'operations';
    const REVISION_KEY = 'xingyue_host_sync_revisions_v1';
    // Keep the public revision map as a resource -> string map for old clients.
    // This sidecar records enough lineage to ignore a late ACK without changing
    // the wire format or making large session copies in IndexedDB.
    const REVISION_META_KEY = 'xingyue_host_sync_revision_meta_v1';
    const CONFLICT_KEY = 'xingyue_host_sync_conflicts_v1';

    const randomId = () => {
        const bytes = new Uint8Array(12);
        if (global.crypto?.getRandomValues) global.crypto.getRandomValues(bytes);
        else for (let index = 0; index < bytes.length; index += 1) bytes[index] = Math.floor(Math.random() * 256);
        return Array.from(bytes, value => value.toString(16).padStart(2, '0')).join('');
    };

    const readJson = (storage, key, fallback) => {
        try { return JSON.parse(storage?.getItem(key) || '') || fallback; } catch (_) { return fallback; }
    };
    const writeJson = (storage, key, value) => {
        try { storage?.setItem(key, JSON.stringify(value)); } catch (_) {}
    };

    const stableValue = value => {
        if (Array.isArray(value)) return value.map(stableValue);
        if (value && typeof value === 'object') {
            return Object.fromEntries(Object.keys(value).sort().map(key => [key, stableValue(value[key])]));
        }
        return value;
    };
    const valuesEqual = (left, right) => JSON.stringify(stableValue(left)) === JSON.stringify(stableValue(right));

    const fingerprintSession = async session => {
        if (!session || typeof session !== 'object' || !Array.isArray(session.messages)
            || !global.crypto?.subtle || typeof TextEncoder !== 'function') return null;
        // Session-level timestamp is a local save/sort clock: even closing
        // an unchanged page updates it. Keep createdAt and every message/variant
        // time, all bodies, titles, fields and source evidence in the digest.
        const { hostRevision, hostSavedAt, syncSource, timestamp, ...content } = session;
        const bytes = new TextEncoder().encode(JSON.stringify(stableValue(content)));
        const digest = await global.crypto.subtle.digest('SHA-256', bytes);
        return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
    };

    const sessionFrom = item => item?.payload?.session && typeof item.payload.session === 'object'
        ? item.payload.session
        : null;
    const messagesFrom = item => {
        const messages = sessionFrom(item)?.messages;
        return Array.isArray(messages) ? messages : null;
    };
    const isDeleteOperation = item => String(item?.kind || '').toLowerCase().includes('delete')
        || /(?:^|\/)delete(?:$|[/?])/i.test(String(item?.path || ''));
    const compatibleSessionMetadata = (before, after) => {
        if (!before || !after) return false;
        if (before.id != null && after.id != null && String(before.id) !== String(after.id)) return false;
        if (before.archived !== undefined && after.archived !== undefined && Boolean(before.archived) !== Boolean(after.archived)) return false;
        // A placeholder/missing title is intentionally compatible with a real
        // title. The host normalizes that legacy metadata before comparing the
        // session; two real, different titles are a genuine fork.
        const beforeTitle = String(before.title ?? '').trim();
        const afterTitle = String(after.title ?? '').trim();
        const placeholder = value => !value || value === '新对话';
        if (!placeholder(beforeTitle) && !placeholder(afterTitle) && beforeTitle !== afterTitle) return false;
        return true;
    };

    // A pending snapshot may inherit an ACK's revision only when it is a
    // verified continuation of the ACKed snapshot. In particular, a shorter
    // snapshot, an equal-length edit/fork, a metadata fork, and a delete are
    // never treated as descendants. This mirrors the host's strict
    // incoming-extension relation while remaining compatible with old message
    // arrays (including primitive message entries).
    const isReliableContinuation = (beforeItem, afterItem) => {
        if (!beforeItem || !afterItem) return false;
        if (String(beforeItem.kind || '') !== String(afterItem.kind || '')
            || String(beforeItem.resourceKey || '') !== String(afterItem.resourceKey || '')
            || String(beforeItem.path || '') !== String(afterItem.path || '')
            || isDeleteOperation(beforeItem) || isDeleteOperation(afterItem)) return false;
        const beforeSession = sessionFrom(beforeItem);
        const afterSession = sessionFrom(afterItem);
        const beforeMessages = messagesFrom(beforeItem);
        const afterMessages = messagesFrom(afterItem);
        if (!beforeSession || !afterSession || !beforeMessages || !afterMessages
            || afterMessages.length <= beforeMessages.length
            || !compatibleSessionMetadata(beforeSession, afterSession)) return false;
        for (let index = 0; index < beforeMessages.length; index += 1) {
            if (!valuesEqual(beforeMessages[index], afterMessages[index])) return false;
        }
        return true;
    };

    const operationLineage = (item, edge = null) => {
        const inherited = Array.isArray(item?.lineage) ? item.lineage : [];
        return edge ? [{ ...edge }, ...inherited].slice(0, 64) : inherited.slice(0, 64);
    };
    const lineageCanContinueFrom = (current, acknowledged) => {
        if (!current || !acknowledged) return false;
        const lineage = Array.isArray(current.lineage) ? current.lineage : [];
        const index = lineage.findIndex(entry => entry?.operationId === acknowledged.operationId);
        if (index >= 0) {
            return lineage.slice(0, index + 1).every(entry => entry?.continuation === true);
        }
        // Queue records written by the previous version have no lineage. A
        // direct comparison keeps those records usable without granting an
        // unverified rebase to a fork or stale short snapshot.
        return isReliableContinuation(acknowledged, current);
    };

    const createIndexedDbAdapter = () => {
        let databasePromise = null;
        const open = () => {
            if (!global.indexedDB) return Promise.reject(new Error('当前浏览器不支持离线同步队列'));
            if (!databasePromise) {
                databasePromise = new Promise((resolve, reject) => {
                    const request = global.indexedDB.open(DB_NAME, 1);
                    request.onupgradeneeded = () => {
                        if (!request.result.objectStoreNames.contains(STORE_NAME)) {
                            request.result.createObjectStore(STORE_NAME, { keyPath: 'resourceKey' });
                        }
                    };
                    request.onsuccess = () => resolve(request.result);
                    request.onerror = () => reject(request.error || new Error('无法打开离线同步队列'));
                });
            }
            return databasePromise;
        };
        const transact = async (mode, action) => {
            const database = await open();
            return new Promise((resolve, reject) => {
                const transaction = database.transaction(STORE_NAME, mode);
                const store = transaction.objectStore(STORE_NAME);
                let request;
                try { request = action(store); } catch (error) { reject(error); return; }
                request.onsuccess = () => resolve(request.result);
                request.onerror = () => reject(request.error || new Error('离线同步队列操作失败'));
            });
        };
        // Read/compare/write must share one transaction: another tab may enqueue
        // the completed reply while an earlier upload is being acknowledged.
        const update = async (key, transform) => {
            const database = await open();
            return new Promise((resolve, reject) => {
                const transaction = database.transaction(STORE_NAME, 'readwrite');
                const store = transaction.objectStore(STORE_NAME);
                const request = store.get(key);
                let next;
                transaction.oncomplete = () => resolve(next);
                transaction.onerror = () => reject(transaction.error || new Error('离线队列更新失败'));
                transaction.onabort = () => reject(transaction.error || new Error('离线队列更新中断'));
                request.onsuccess = () => {
                    try {
                        next = transform(request.result);
                        if (next == null) store.delete(key);
                        else store.put(next);
                    } catch (error) { transaction.abort(); reject(error); }
                };
            });
        };
        return Object.freeze({
            update,
            get: key => transact('readonly', store => store.get(key)),
            put: value => transact('readwrite', store => store.put(value)),
            delete: key => transact('readwrite', store => store.delete(key)),
            list: () => transact('readonly', store => store.getAll())
        });
    };

    const createMemoryAdapter = () => {
        const values = new Map();
        return Object.freeze({
            update: async (key, transform) => {
                const next = transform(structuredClone(values.get(key)));
                if (next == null) values.delete(key);
                else values.set(key, structuredClone(next));
                return structuredClone(next);
            },
            get: async key => values.get(key),
            put: async value => { values.set(value.resourceKey, structuredClone(value)); return value.resourceKey; },
            delete: async key => values.delete(key),
            list: async () => Array.from(values.values()).map(value => structuredClone(value))
        });
    };

    // 原回执的持久原件仍使用现有谱系字段；采用外部基线后的可用证明只属于本次页面核验。
    const readbackWitnesses = new WeakMap();
    const createQueue = (options = {}) => {
        const adapter = options.adapter || createIndexedDbAdapter();
        const storage = options.storage || global.localStorage;
        const shared = storage && (typeof storage==='object'||typeof storage==='function');
        if(shared&&!readbackWitnesses.has(storage))readbackWitnesses.set(storage,{verified:new Map(),blocked:new Map()});
        const witness=shared?readbackWitnesses.get(storage):{verified:new Map(),blocked:new Map()};
        const now = options.now || (() => new Date().toISOString());

        const revisions = () => readJson(storage, REVISION_KEY, {});
        const revisionMeta = () => readJson(storage, REVISION_META_KEY, {});
        const conflictsUnreadable = () => {
            try { const raw = storage.getItem(CONFLICT_KEY); return raw !== null && !Array.isArray(JSON.parse(raw)); }
            catch (_) { return true; }
        };
        const conflicts = () => {
            const rows = readJson(storage, CONFLICT_KEY, []);
            return Array.isArray(rows) ? rows : [];
        };
        const getRevision = resourceKey => revisions()[resourceKey] || null;
        const liveReceiptOwner = () => {
            if(typeof global.xingyueDesktop?.requestLocalAgent==='function')return 'desktop';
            try{
                const id=JSON.parse(storage?.getItem('xingyue_host_device_info')||'null')?.id;
                return typeof id==='string'&&id.trim()&&storage?.getItem('xingyue_host_device_token')?'device:'+id:null;
            }catch(_){return null;}
        };
        // An external adoption remains an epoch barrier. The existing
        // operationId/ancestors/terminalWireSha/terminalOwner may be carried
        // only when independently verified, never a new receipt or new
        // persisted proof format. An external row without that complete
        // evidence confers no terminal confirmation.
        const readbackReceipt = (resourceKey,owner,revision) => {
            const m=revisionMeta()[resourceKey];
            if(typeof resourceKey!=='string'||!resourceKey.startsWith('session:')||!resourceKey.slice(8)
                || !owner||owner!==liveReceiptOwner()||!revision||getRevision(resourceKey)!==revision
                || !m||m.revision!==revision||!['ack','external'].includes(m.source)
                || typeof m.operationId!=='string'||!m.operationId.trim()||m.terminalOwner!==owner
                || !/^[0-9a-f]{64}$/.test(String(m.terminalWireSha||''))
                || !Number.isSafeInteger(m.epoch)||!Number.isSafeInteger(m.order)
                || !Array.isArray(m.ancestors)||!m.ancestors.includes(m.operationId))return null;
            return JSON.parse(JSON.stringify(m));
        };
        const liveReceiptCredential=()=>{
            if(typeof global.xingyueDesktop?.requestLocalAgent==='function')return global.xingyueDesktop.requestLocalAgent;
            try{return storage?.getItem('xingyue_host_device_token')||null}catch(_){return null;}
        };
        const matchesReceipt = (resourceKey,intent) => {
            const credential=liveReceiptCredential(),seen=witness.verified.get(resourceKey);
            if(seen&&seen.credential!==credential)witness.verified.delete(resourceKey);
            const m=readbackReceipt(resourceKey,intent?.owner,getRevision(resourceKey));
            // A carried external receipt proves ONLY its exact original operation.
            // The historical ordinary ACK dedup rule is unchanged otherwise.
            if(!m||m.terminalWireSha!==intent.wireSha||valuesEqual(witness.blocked.get(resourceKey),m))return null;
            if(m.source==='ack')return m;
            const verified=witness.verified.get(resourceKey);
            return m.operationId===intent.operationId&&credential&&verified?.credential===credential&&valuesEqual(verified.meta,m)?m:null;
        };
        const setRevision = (resourceKey, revision, verifiedReceipt=null) => {
            if (!resourceKey || !revision) return;
            const map = revisions();
            const meta = revisionMeta();
            const previous = meta[resourceKey] || {};
            const order = Math.max(0, Number(previous.order) || 0) + 1;
            const epoch = Math.max(0, Number(previous.epoch) || 0) + 1;
            let carry=null;
            if(verifiedReceipt){
                const current=readbackReceipt(resourceKey,verifiedReceipt.terminalOwner,revision);
                if(!current||!valuesEqual(current,verifiedReceipt)||!valuesEqual(previous,current))
                    throw new Error('同源回读期间原确认谱系已变化，未采用旧凭证');
                carry=current;
            }
            map[resourceKey] = revision;
            meta[resourceKey] = {
                ...(carry||{}),
                revision: String(revision),
                order,
                epoch,
                operationId:carry?carry.operationId:null,
                ancestors:carry?carry.ancestors:[],
                // Deliberately retain the old external epoch barrier; a late
                // ACK cannot promote it merely because we kept prior proof.
                source:'external'
            };
            witness.verified.delete(resourceKey);
            writeJson(storage, REVISION_KEY, map);
            writeJson(storage, REVISION_META_KEY, meta);
            if(carry&&getRevision(resourceKey)===revision&&valuesEqual(revisionMeta()[resourceKey],meta[resourceKey]))
                witness.verified.set(resourceKey,{meta:meta[resourceKey],credential:liveReceiptCredential()});
        };
        // 同一轮普通回读的谱系先成组核对，再成组落盘。不把中断当作无凭据的确认结果。
        // 原始版本、操作号、祖先和摘要不新增存储字段；待核验时仅保留原证据并设外部隔离纪元。
        const applyReadbackRevisions = (entries,confirmed) => {
            const oldMap=revisions(),oldMeta=revisionMeta(),map={...oldMap},meta={...oldMeta},seen=new Set();
            for(const {resourceKey,revision,receipt} of entries){
                if(!resourceKey||!revision||seen.has(resourceKey))throw new Error('回读资源不明确，未采用旧主机快照');
                seen.add(resourceKey);
                const previous=oldMeta[resourceKey]||{};
                if(receipt){
                    const current=readbackReceipt(resourceKey,receipt.terminalOwner,revision);
                    if(!current||!valuesEqual(current,receipt)||!valuesEqual(previous,current))throw new Error('回读期间原确认谱系变化');
                }
                map[resourceKey]=revision;
                meta[resourceKey]={...(receipt||{}),revision:String(revision),order:Math.max(0,Number(previous.order)||0)+1,
                    epoch:Math.max(0,Number(previous.epoch)||0)+1,operationId:receipt?receipt.operationId:null,
                    ancestors:receipt?receipt.ancestors:[],source:'external'};
            }
            if(!valuesEqual(oldMap,revisions())||!valuesEqual(oldMeta,revisionMeta()))throw new Error('本机基线在核对期间变化');
            for(const key of seen){witness.verified.delete(key);witness.blocked.set(key,oldMeta[key]);}
            writeJson(storage,REVISION_KEY,map);writeJson(storage,REVISION_META_KEY,meta);
            if(!valuesEqual(map,revisions())||!valuesEqual(meta,revisionMeta()))throw new Error('本机确认谱系落盘未完整回读，未新认成功');
            for(const {resourceKey,receipt} of entries){
                witness.blocked.delete(resourceKey);
                if(confirmed===true&&receipt)witness.verified.set(resourceKey,{meta:meta[resourceKey],credential:liveReceiptCredential()});
            }
            return new Map(entries.map(({resourceKey})=>[resourceKey,JSON.parse(JSON.stringify(meta[resourceKey]))]));
        };
        const suspendReadbackReceipts = histories => applyReadbackRevisions(histories.map(({resourceKey,receipt})=>({resourceKey,revision:receipt.revision,receipt})),false);

        // ACKs are normally processed in one flush loop, but a delayed fetch,
        // another tab, or a direct fallback can complete in a different order.
        // Serialize local revision bookkeeping so an older ACK cannot win a
        // read/compare/write race within this queue instance.
        let revisionMutation = Promise.resolve();
        const enqueueRevisionMutation = action => {
            const next = revisionMutation.then(action, action);
            revisionMutation = next.catch(() => {});
            return next;
        };

        // A7-19: record the prior queue/base fence before attempting a real
        // terminal write. This read is not an enqueue or a revision change.
        // Capture only an already verified, nonempty local revision/epoch
        // before any asynchronous queue read. Null/unknown is not an anchor.
        const terminalAnchor = resourceKey => {
            const revision=getRevision(resourceKey),meta=revisionMeta()[resourceKey];
            if(typeof revision!=='string'||!revision.trim()||!meta||meta.revision!==revision
                || !['external','ack'].includes(meta.source)||!Number.isSafeInteger(meta.epoch)||meta.epoch<0)return null;
            return {revision,epoch:meta.epoch};
        };
        const terminalFence = async resourceKey => {
            const before = { revision: getRevision(resourceKey), epoch: Number(revisionMeta()[resourceKey]?.epoch) || 0 };
            const previous = await adapter.get(resourceKey);
            const after = { revision: getRevision(resourceKey), epoch: Number(revisionMeta()[resourceKey]?.epoch) || 0 };
            if (!valuesEqual(before, after)) throw new Error('终态待传基线在核对中变化');
            return { ...after, previousId: previous?.operationId || null };
        };
        const terminalWireSha = operation => fingerprintSession({id:'a7-terminal-wire-v1',messages:[],wire:operation?.payload?.session});
        const terminalProof = async (operation, intent) => {
            const key = operation.resourceKey;
            if (!intent?.operationId || key !== 'session:' + String(intent.sessionId) || operation.kind !== 'session'
                || operation.resourceId !== String(intent.sessionId) || !intent.wireSha || await terminalWireSha(operation)!==intent.wireSha) return null;
            const pending = await adapter.get(key);
            if (pending?.operationId && pending.resourceKey === key && pending.resourceId === operation.resourceId
                && pending.kind === 'session' && pending.path === operation.path
                && valuesEqual(pending.payload, operation.payload)) return { ...pending, terminalProof: 'queued' };
            const receipt=matchesReceipt(key,intent);
            if(receipt)return {operationId:receipt.operationId,resourceKey:key,terminalProof:'ack'};
            // A genuine recorded fork is not a successful main-row save.
            // Existing conflict records must remain intact.
            if (!conflictsUnreadable() && conflicts().some(m => m?.resourceKey === key && m.resourceId === operation.resourceId
                && m.operationId === intent.operationId && m.incomingSha256 && m.incomingSha256 === intent.syncFingerprint))
                return { operationId: intent.operationId, resourceKey: key, terminalProof: 'conflict' };
            return null;
        };

        const enqueue = async operation => {
            const kind = String(operation.kind || '');
            const resourceId = String(operation.resourceId || '');
            const resourceKey = String(operation.resourceKey || `${kind}:${resourceId}`);
            if (!kind || !resourceId || !operation.path) throw new Error('同步记录缺少固定编号或目标接口');
            if (operation.terminalIntent && (!operation.terminalIntent.wireSha || await terminalWireSha(operation)!==operation.terminalIntent.wireSha)) throw new Error('终态原稿指纹不一致，未写入待传');
            return adapter.update(resourceKey, existing => {
                const terminal = operation.terminalIntent || null;
                const operationId = terminal?.operationId || `${Date.now().toString(36)}-${randomId()}`;
                const candidate = {
                    resourceKey,
                    kind,
                    resourceId,
                    path: String(operation.path),
                    payload: operation.payload
                };
                // A repeat flush of the same exact pending session is a retry,
                // not a new write. Preserve its original idempotency identity,
                // revision, attempts and lineage even after a lost ACK.
                if (existing && kind === 'session' && existing.kind === kind
                    && existing.resourceKey === resourceKey && existing.resourceId === resourceId
                    && existing.path === candidate.path && existing.operationId
                    && valuesEqual(existing.payload, candidate.payload)) return existing;
                if (terminal) {
                    // No stale retry may overwrite a newer same-window queue
                    // item, or silently borrow a different revision/epoch.
                    if (kind !== 'session' || resourceKey !== 'session:' + String(terminal.sessionId)
                        || resourceId !== String(terminal.sessionId) || !/^[a-z0-9-]{16,120}$/.test(String(terminal.operationId))
                        || !terminal.fence || !Object.hasOwn(terminal.fence, 'revision')
                        || !Object.hasOwn(terminal.fence, 'previousId')) throw new Error('终态恢复目标或凭证不一致');
                    if (existing?.resourceKey === resourceKey && existing.kind === kind && existing.resourceId === resourceId
                        && existing.path === candidate.path && valuesEqual(existing.payload, candidate.payload)) return existing;
                    if (existing?.operationId === operationId) throw new Error('同一终态编号的内容变化，已保留待核对');
                    const meta = revisionMeta()[resourceKey];
                    if(matchesReceipt(resourceKey,terminal))
                        throw new Error('终态已确认，需只读核对');
                    const historical=readbackReceipt(resourceKey,terminal.owner,getRevision(resourceKey));
                    if(historical?.source==='external'&&historical.operationId===terminal.operationId&&historical.terminalWireSha===terminal.wireSha)
                        throw new Error('原确认记录仍保留待只读核验，不自动重传该操作');
                    if ((existing?.operationId || null) !== terminal.fence.previousId
                        || getRevision(resourceKey) !== terminal.fence.revision
                        || (Number(meta?.epoch) || 0) !== terminal.fence.epoch)
                        throw new Error('终态待传或主机基线已变化，未覆盖较新内容');
                    if (conflictsUnreadable()) throw new Error('本机冲突标记不可读，未覆盖');
                    // No automatic takeover is created by rescue itself.
                    candidate.terminalRecovery = operation.terminalRecovery === true;
                    candidate.terminalOwner = terminal.owner;
                    candidate.terminalLocalSha = terminal.localSha;
                    candidate.terminalWireSha = terminal.wireSha;
                }
                if (operation.deduplicateIdentical === true && existing && existing.kind === candidate.kind && existing.resourceId === candidate.resourceId
                    && existing.path === candidate.path && valuesEqual(existing.payload, candidate.payload)) return existing;
                const continuation = existing ? isReliableContinuation(existing, candidate) : false;
                const previousMeta = revisionMeta()[resourceKey] || {};
                const previousOrder = Number(existing?.queueOrder);
                const queueOrder = Number.isSafeInteger(previousOrder) && previousOrder > 0
                    ? previousOrder + 1
                    : Math.max(0, Number(previousMeta.order) || 0) + 1;
                const hasStoredBase = existing && Object.prototype.hasOwnProperty.call(existing, 'baseRevision');
                const hasStoredEpoch = existing && Object.prototype.hasOwnProperty.call(existing, 'baseEpoch');
                return {
                    ...candidate,
                    operationId,
                    // Preserve an explicit null from old queue entries. It is
                    // a real "no known host revision" state, not a request to
                    // borrow whatever revision happens to be current now.
                    baseRevision: hasStoredBase ? existing.baseRevision : getRevision(resourceKey),
                    baseEpoch: hasStoredEpoch ? existing.baseEpoch : Math.max(0, Number(previousMeta.epoch) || 0),
                    createdAt: existing?.createdAt || now(),
                    updatedAt: now(),
                    attempts: Number(existing?.attempts || 0),
                    queueOrder,
                    lineage: existing
                        ? operationLineage(existing, { operationId: existing.operationId, continuation })
                        : []
                };
            });
        };

        const markAttempt = async item => {
            return adapter.update(item.resourceKey, current => current?.operationId === item.operationId
                ? { ...current, attempts: Number(current.attempts || 0) + 1, lastAttemptAt: now() } : current);
        };

        const renewOperation = async item => {
            return adapter.update(item.resourceKey, current => {
                if (!current || current.operationId !== item.operationId) return current;
                const renewedAt = now();
                return {
                    ...current,
                    operationId: `${Date.now().toString(36)}-${randomId()}`,
                    createdAt: renewedAt,
                    updatedAt: renewedAt,
                    attempts: 0,
                    queueOrder: Math.max(0, Number(current.queueOrder) || 0) + 1,
                    // A renewed operation has a new payload identity from the
                    // host's point of view. Do not let a response for its old
                    // operation manufacture a new baseline.
                    lineage: operationLineage(current, { operationId: current.operationId, continuation: false })
                };
            });
        };

        const acknowledge = (item, revision) => enqueueRevisionMutation(async () => {
            const resourceKey = String(item?.resourceKey || '');
            if (!resourceKey) return;
            const incomingRevision = revision ? String(revision) : null;
            const map = revisions();
            const meta = revisionMeta();
            const currentRevision = map[resourceKey] || null;
            const currentMeta = meta[resourceKey] || null;
            const itemOrder = Number(item?.queueOrder);
            const currentOrder = Number(currentMeta?.order);
            const itemEpoch = Number(item?.baseEpoch);
            const currentEpoch = Number(currentMeta?.epoch);
            const sameRevision = incomingRevision && currentRevision === incomingRevision;
            const sameOperation = currentMeta?.operationId && currentMeta.operationId === item.operationId;
            const isKnownDescendant = Array.isArray(currentMeta?.ancestors)
                && currentMeta.ancestors.includes(item.operationId);
            const basedOnCurrentRevision = currentRevision === (item.baseRevision || null);
            const orderIsNewer = Number.isSafeInteger(itemOrder) && itemOrder > 0
                && Number.isSafeInteger(currentOrder) && itemOrder > currentOrder;
            // setRevision() is an authoritative host snapshot/barrier. It may
            // be written after an operation was queued, and its per-resource
            // queueOrder can legitimately be equal to (or lower than) that
            // old operation. Epoch comparison prevents that old ACK from
            // replacing the externally supplied baseline.
            const crossedExternalBarrier = currentMeta?.source === 'external'
                && (Number.isSafeInteger(itemEpoch) ? itemEpoch < currentEpoch : !basedOnCurrentRevision);
            const shouldAdvanceRevision = Boolean(incomingRevision)
                && !crossedExternalBarrier
                && (sameRevision || sameOperation || !currentRevision || basedOnCurrentRevision
                    || (!isKnownDescendant && orderIsNewer));
            const nextEpoch = Math.max(0, Number(currentMeta?.epoch) || 0) + 1;
            const current = await adapter.update(resourceKey, pending => {
                if (!pending || pending.operationId === item.operationId) return null;
                // The response is allowed to rebase a newer queued snapshot
                // only after the response itself is still the latest known
                // revision and the snapshot is a strict, recorded continuation.
                const canRebase = shouldAdvanceRevision
                    && (revisionMeta()[resourceKey]?.epoch ?? 0) === (currentMeta?.epoch ?? 0)
                    && pending.baseRevision === item.baseRevision
                    && lineageCanContinueFrom(pending, item);
                return canRebase ? { ...pending, baseRevision: incomingRevision, baseEpoch: nextEpoch } : pending;
            });
            if (!shouldAdvanceRevision) return current;
            const nextMeta = {
                revision: incomingRevision,
                order: Number.isSafeInteger(itemOrder) && itemOrder > 0
                    ? itemOrder
                    : Math.max(0, Number(currentMeta?.order) || 0) + 1,
                epoch: nextEpoch,
                operationId: item.operationId || null,
                ancestors: [item.operationId, ...(Array.isArray(item.lineage) ? item.lineage.map(entry => entry?.operationId) : [])]
                    .filter(Boolean)
                    .filter((value, index, values) => values.indexOf(value) === index)
                    .slice(0, 64),
                ...(item.terminalWireSha && item.terminalOwner ? { terminalWireSha:item.terminalWireSha, terminalOwner:item.terminalOwner } : {}),
                source: 'ack'
            };
            // IndexedDB yields to handoff/restore callbacks. Preserve newer
            // baselines and updates to other windows made during that wait.
            const latestMeta = revisionMeta();
            if ((latestMeta[resourceKey]?.epoch ?? 0) !== (currentMeta?.epoch ?? 0)) return current;
            writeJson(storage, REVISION_KEY, { ...revisions(), [resourceKey]: incomingRevision });
            writeJson(storage, REVISION_META_KEY, { ...latestMeta, [resourceKey]: nextMeta });
            return current;
        });

        // Serialize marker changes with queue changes in the same IDB store.
        // A failed marker write never acknowledges the pending item.
        const persistConflicts = value => {
            if (conflictsUnreadable()) throw new Error('本机冲突标记不可读，禁止覆盖');
            storage.setItem(CONFLICT_KEY, JSON.stringify(value));
            if (!valuesEqual(conflicts(), value)) throw new Error('本机冲突标记未能回读，已保留待传');
        };
        const recordConflict = async (item, conflict) => {
            const incomingSha256 = item.kind === 'session' ? await fingerprintSession(item.payload?.session).catch(() => null) : null;
            await adapter.update(item.resourceKey, pending => {
                const marker = {
                    conflictId: conflict?.conflictId || item.operationId + '-conflict',
                    resourceKey: item.resourceKey,
                    resourceId: item.resourceId,
                    kind: item.kind,
                    createdAt: conflict?.createdAt || now(),
                    message: conflict?.message || '电脑与手机都修改了同一条记录，已保留两个版本',
                    operationId: item.operationId,
                    baseRevision: item.baseRevision ?? null,
                    ...(incomingSha256 ? { incomingSha256 } : {})
                };
                if (conflict?.hostRevision) marker.conflictHostRevision = String(conflict.hostRevision);
                const current = conflicts();
                if (current.some(value => value?.conflictId === marker.conflictId && value.resourceKey !== marker.resourceKey)) throw new Error('冲突编号与其他记录重复，保留待传');
                persistConflicts([marker, ...current.filter(value => value?.conflictId !== marker.conflictId)]);

                return pending?.operationId === item.operationId ? null : pending;
            });
        };
        // Crash-safe local-only intent: store fixed identifiers/revisions/digests
        // before replacing this one row, never a transcript or a remote credential.
        const prepareVerifiedConflict = async (expected, receipt) => {
            let prepared = null;
            await adapter.update(expected.resourceKey, pending => {
                const rows = conflicts();
                const selected = rows.filter(value => value?.conflictId === expected.conflictId);
                if (pending || selected.length !== 1 || !valuesEqual(selected[0], expected)
                    || rows.filter(value => value?.resourceKey === expected.resourceKey).length !== 1) return pending;
                prepared = { ...expected, preparedReceipt: receipt };
                persistConflicts(rows.map(value => value?.conflictId === expected.conflictId ? prepared : value));
                return pending;
            });
            return prepared;
        };
        // Only used after receipt validation, local transaction/readback and
        // fresh host revision verification. Does not consume a pending item.
        const removeVerifiedConflict = async (expected, revision, receiptCurrent) => {
            let removed = false;
            try { await adapter.update(expected.resourceKey, pending => {
                const current = conflicts();
                const selected = current.filter(value => value?.conflictId === expected.conflictId);
                if (pending || selected.length !== 1 || !valuesEqual(selected[0], expected) || current.filter(value => value?.resourceKey === expected.resourceKey).length !== 1) return pending;
                const verifyTime = () => typeof receiptCurrent === 'function' && receiptCurrent() === true;
                if(!verifyTime())throw new Error('逐条凭证来源或有效时间已变化，保留本机标记，请重新核对');
                const key=expected.resourceKey,oldRevisions=revisions(),oldMeta=revisionMeta();
                setRevision(key, revision);
                if (getRevision(key) !== revision) throw new Error('本机版本标记未能保存');
                const writtenMeta=revisionMeta()[key];
                if(!verifyTime()){
                    // Never take the marker away if time changes while the
                    // local revision is being stored. Undo only our own exact
                    // selected revision; leave other resources/newer writes.
                    const latestRevisions=revisions(),latestMeta=revisionMeta();
                    if(latestRevisions[key]===revision&&valuesEqual(latestMeta[key],writtenMeta)){
                        if(Object.hasOwn(oldRevisions,key))latestRevisions[key]=oldRevisions[key];else delete latestRevisions[key];
                        if(Object.hasOwn(oldMeta,key))latestMeta[key]=oldMeta[key];else delete latestMeta[key];
                        writeJson(storage,REVISION_KEY,latestRevisions);writeJson(storage,REVISION_META_KEY,latestMeta);
                    }
                    throw new Error('逐条凭证来源或有效时间已变化，保留本机标记，请重新核对');
                }
                persistConflicts(current.filter(value => value?.conflictId !== expected.conflictId));
                removed = true;
                return pending;
            }); } catch (error) {
                if (removed && !conflictsUnreadable() && !conflicts().some(value => value?.conflictId === expected.conflictId)) {
                    try { persistConflicts([expected,...conflicts()]); } catch (_) { }
                }
                throw error;
            }
            return removed;
        };

        const clearPending = async () => {
            const items = await adapter.list();
            await Promise.all(items.map(item => adapter.delete(item.resourceKey)));
            return items.length;
        };

        return Object.freeze({
            enqueue,
            terminalAnchor, terminalFence, terminalProof, readbackReceipt, suspendReadbackReceipts, applyReadbackRevisions,
            markAttempt,
            renewOperation,
            acknowledge,
            recordConflict,
            prepareVerifiedConflict,
            removeVerifiedConflict,
            receiptTimeGuardVersion:1,
            list: async () => (await adapter.list()).sort((left, right) => String(left.createdAt).localeCompare(String(right.createdAt))),
            pendingCount: async () => (await adapter.list()).length,
            getRevision,
            setRevision,
            getConflicts: conflicts,
            conflictsUnreadable,
            clearConflicts: () => writeJson(storage, CONFLICT_KEY, []),
            clearPending
        });
    };

    global.XingyueSyncQueue = Object.freeze({ createQueue, createMemoryAdapter, fingerprintSession, valuesEqual });
})(window);
