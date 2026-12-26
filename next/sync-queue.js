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

    const createQueue = (options = {}) => {
        const adapter = options.adapter || createIndexedDbAdapter();
        const storage = options.storage || global.localStorage;
        const now = options.now || (() => new Date().toISOString());

        const revisions = () => readJson(storage, REVISION_KEY, {});
        const revisionMeta = () => readJson(storage, REVISION_META_KEY, {});
        const conflicts = () => readJson(storage, CONFLICT_KEY, []);
        const getRevision = resourceKey => revisions()[resourceKey] || null;
        const setRevision = (resourceKey, revision) => {
            if (!resourceKey || !revision) return;
            const map = revisions();
            const meta = revisionMeta();
            const previous = meta[resourceKey] || {};
            const order = Math.max(0, Number(previous.order) || 0) + 1;
            const epoch = Math.max(0, Number(previous.epoch) || 0) + 1;
            map[resourceKey] = revision;
            meta[resourceKey] = {
                revision: String(revision),
                order,
                epoch,
                operationId: null,
                ancestors: [],
                source: 'external'
            };
            writeJson(storage, REVISION_KEY, map);
            writeJson(storage, REVISION_META_KEY, meta);
        };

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

        const enqueue = async operation => {
            const kind = String(operation.kind || '');
            const resourceId = String(operation.resourceId || '');
            const resourceKey = String(operation.resourceKey || `${kind}:${resourceId}`);
            if (!kind || !resourceId || !operation.path) throw new Error('同步记录缺少固定编号或目标接口');
            return adapter.update(resourceKey, existing => {
                const operationId = `${Date.now().toString(36)}-${randomId()}`;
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

        const recordConflict = async (item, conflict) => {
            const current = conflicts().filter(value => value?.conflictId !== conflict?.conflictId);
            current.unshift({
                conflictId: conflict?.conflictId || `${item.operationId}-conflict`,
                resourceKey: item.resourceKey,
                resourceId: item.resourceId,
                kind: item.kind,
                createdAt: conflict?.createdAt || now(),
                message: conflict?.message || '电脑与手机都修改了同一条记录，已保留两个版本'
            });
            writeJson(storage, CONFLICT_KEY, current.slice(0, 100));
            await adapter.update(item.resourceKey, pending => pending?.operationId === item.operationId ? null : pending);
        };

        const clearPending = async () => {
            const items = await adapter.list();
            await Promise.all(items.map(item => adapter.delete(item.resourceKey)));
            return items.length;
        };

        return Object.freeze({
            enqueue,
            markAttempt,
            renewOperation,
            acknowledge,
            recordConflict,
            list: async () => (await adapter.list()).sort((left, right) => String(left.createdAt).localeCompare(String(right.createdAt))),
            pendingCount: async () => (await adapter.list()).length,
            getRevision,
            setRevision,
            getConflicts: conflicts,
            clearConflicts: () => writeJson(storage, CONFLICT_KEY, []),
            clearPending
        });
    };

    global.XingyueSyncQueue = Object.freeze({ createQueue, createMemoryAdapter });
})(window);
