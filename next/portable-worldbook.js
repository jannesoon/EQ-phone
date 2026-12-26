(function initPortableWorldbook(global) {
    'use strict';
    const STORAGE_KEY = 'xingyue_portable_worldbook_v1';
    const CLOUD_KIND = 'portable-worldbook';
    const CLOUD_SHELF = 'docs';
    const CLOUD_TITLE = '星月记忆仓｜系统同步副本';
    const PENDING_CANDIDATE_KIND = 'pending-memory-candidate';

    const text = (value, limit = 160000) => String(value || '').replace(/\r\n/g, '\n').trim().slice(0, limit);
    const integer = (value, fallback = 0) => Number.isFinite(Number(value)) ? Math.max(0, Math.floor(Number(value))) : fallback;

    const life = () => global.XingyueRecentLife;
    const cloudLink = item => text(item?.cloudEntryId || item?.source?.cloudEntryId || item?.metadata?.cloudEntryId || item?.metadata?.cloud_entry_id, 200);
    const visiblePart = (item, storage = global.localStorage) => {
        if (life()?.isRemoved?.(item)) return false;
        const id = cloudLink(item);
        return !id || !!life()?.filterCloudRows?.([{ id, a6ReadStamp: item.a6ReadStamp }], storage).length;
    };
    const normalizeCard = card => ({
        cardId: text(card?.cardId, 160),
        title: text(card?.title, 300),
        headingPath: text(card?.headingPath, 600),
        level: Math.max(1, Math.min(integer(card?.level, 1), 4)),
        body: text(card?.body),
        factState: text(card?.factState, 80) || 'candidate',
        ...(cloudLink(card) ? { cloudEntryId: cloudLink(card), a6ReadStamp: card.a6ReadStamp } : {}),
        ...(life()?.isRemoved?.(card) ? { deletedAt: life().removalStamp(card) } : {}),
        source: {
            sourceId: text(card?.source?.sourceId, 120),
            fileName: text(card?.source?.fileName, 260),
            startLine: Math.max(1, integer(card?.source?.startLine, 1)),
            endLine: Math.max(1, integer(card?.source?.endLine, 1))
        }
    });

    const normalizeModule = module => {
        const cards = (Array.isArray(module?.cards) ? module.cards : []).slice(0, 600).map(normalizeCard).filter(card => card.cardId && card.body);
        return {
            moduleId: text(module?.moduleId, 160),
            title: text(module?.title, 300),
            sourceFileName: text(module?.sourceFileName, 260),
            lifecycleState: ['active', 'portable-candidate'].includes(module?.lifecycleState) ? module.lifecycleState : 'portable-candidate',
            factStates: [...new Set((Array.isArray(module?.factStates) ? module.factStates : []).map(value => text(value, 80)).filter(Boolean))],
            cardCount: cards.length,
            contentHash: text(module?.contentHash, 128),
            ...(cloudLink(module) ? { cloudEntryId: cloudLink(module), a6ReadStamp: module.a6ReadStamp } : {}),
            ...(life()?.isRemoved?.(module) ? { deletedAt: life().removalStamp(module) } : {}),
            cards
        };
    };

    const normalizeCurrent = current => {
        if (!current || current.worldbookId && current.worldbookId !== 'xingyue-portable-worldbook') return null;
        const modules = (Array.isArray(current.modules) ? current.modules : []).slice(0, 48).map(normalizeModule).filter(module => module.moduleId && module.cards.length);
        if (!modules.length) return null;
        return {
            schemaVersion: 1,
            worldbookId: 'xingyue-portable-worldbook',
            version: Math.max(1, integer(current.version, 1)),
            releaseId: text(current.releaseId, 180),
            contentHash: text(current.contentHash, 128),
            publishedAt: current.publishedAt || null,
            publishedBy: text(current.publishedBy, 160),
            sourceId: text(current.sourceId, 120),
            ...(life()?.isRemoved?.(current) ? { deletedAt: life().removalStamp(current) } : {}),
            ...(cloudLink(current) ? { cloudEntryId: cloudLink(current), a6ReadStamp: current.a6ReadStamp } : {}),
            moduleCount: modules.length,
            cardCount: modules.reduce((total, module) => total + module.cards.length, 0),
            modules
        };
    };

    const normalizePayload = payload => {
        const current = normalizeCurrent(payload?.current);
        if (!current) return null;
        return {
            schemaVersion: 1,
            worldbookId: 'xingyue-portable-worldbook',
            current,
            ...(payload?.sourceMode ? { sourceMode: payload.sourceMode } : {}),
            ...(life()?.isRemoved?.(payload) ? { deletedAt: life().removalStamp(payload) } : {}),
            ...(cloudLink(payload) ? { cloudEntryId: cloudLink(payload), a6ReadStamp: payload.a6ReadStamp } : {}),
            pendingCandidate: payload?.pendingCandidate ? {
                version: Math.max(current.version + 1, integer(payload.pendingCandidate.version, current.version + 1)),
                releaseId: text(payload.pendingCandidate.releaseId, 180),
                contentHash: text(payload.pendingCandidate.contentHash, 128),
                moduleCount: integer(payload.pendingCandidate.moduleCount),
                cardCount: integer(payload.pendingCandidate.cardCount),
                createdAt: payload.pendingCandidate.createdAt || null
            } : null,
            updatedAt: payload?.updatedAt || current.publishedAt || null
        };
    };

    const viewForRead = (payload, storage = global.localStorage) => {
        if (payload?.a6Unavailable === true || !payload?.current || !visiblePart(payload, storage) || !visiblePart(payload.current, storage)) return null;
        // Legacy browser replicas lacked cloud record identity. Keep the bytes for recovery but
        // don't use an unidentifiable cloud snapshot until a live read can attach a verified row ID.
        if (payload.sourceMode === 'cloud' && !cloudLink(payload)) return null;
        const modules = (Array.isArray(payload.current.modules) ? payload.current.modules : [])
            .filter(module => visiblePart(module, storage)).map(module => ({
                ...module, cards: (Array.isArray(module.cards) ? module.cards : []).filter(card => visiblePart(card, storage))
            }));
        return normalizePayload({ ...payload, current: { ...payload.current, modules } });
    };
    const readCache = (storage = global.localStorage) => {
        try { return viewForRead(JSON.parse(storage?.getItem(STORAGE_KEY) || 'null'), storage); }
        catch (_) { return null; }
    };

    const saveCache = (payload, storage = global.localStorage, sourceMode = 'host') => {
        const normalized = normalizePayload(payload);
        if (!normalized) throw new Error('星月记忆仓副本格式不正确');
        storage?.setItem(STORAGE_KEY, JSON.stringify({ ...normalized, cachedAt: new Date().toISOString(), sourceMode }));
        return sourceMode === 'cloud' ? { ...normalized, sourceMode } : normalized;
    };

    const suppressUnverifiedCloudCache = (previous, storage = global.localStorage) => {
        if (previous?.sourceMode !== 'cloud') return false;
        try {
            const saved = JSON.parse(storage?.getItem(STORAGE_KEY) || 'null');
            if (saved?.sourceMode !== 'cloud' || cloudLink(saved) !== cloudLink(previous)) return false;
            storage.setItem(STORAGE_KEY, JSON.stringify({ ...saved, a6Unavailable: true }));
            return true;
        } catch (_) { return false; }
    };
    const compare = (left, right) => {
        const a = normalizePayload(left);
        const b = normalizePayload(right);
        if (!a) return b ? -1 : 0;
        if (!b) return 1;
        if (a.current.version !== b.current.version) return a.current.version > b.current.version ? 1 : -1;
        if (a.current.contentHash === b.current.contentHash) return 0;
        return null;
    };

    const parseCloudEntry = entry => {
        try {
            if (entry?.metadata?.xingyue_kind !== CLOUD_KIND) return null;
            return normalizePayload(JSON.parse(String(entry.content || '')));
        } catch (_) { return null; }
    };

    const readCloud = async repository => {
        if (!repository?.fetchActiveEntries) return { ok: false, error: '记忆仓安全读取尚未就绪' };
        const result = await repository.fetchActiveEntries(CLOUD_SHELF, {
            columns: 'id, shelf_type, title, content, author, source, created_at, metadata',
            metadataContains: { xingyue_kind: CLOUD_KIND }, limit: 10
        });
        if (!result.ok) return result;
        const candidates = life().filterCloudRows(result.data).flatMap(entry => {
            const parsed = parseCloudEntry(entry);
            const payload = parsed && viewForRead({ ...parsed, sourceMode: 'cloud', cloudEntryId: entry.id, a6ReadStamp: entry.a6ReadStamp });
            return payload ? [{ entry, payload }] : [];
        }).sort((left, right) => right.payload.current.version - left.payload.current.version);
        return { ok: true, entry: candidates[0]?.entry || null, payload: candidates[0]?.payload || null, duplicates: Math.max(0, candidates.length - 1) };
    };

    const syncStop = (code, error, extras = {}) => {
        const conflict = extras.conflict === true;
        return { ok: false, paused: !conflict, conflict, outcome: conflict ? 'conflict' : 'paused', code, error, ...extras };
    };
    const sameCards = (a, b) => JSON.stringify(a.current.modules) === JSON.stringify(b.current.modules);
    const existingPublishPayload = row => {
        try {
            const raw = JSON.parse(row.content);
            const meta = row.metadata;
            const body = parseCloudEntry(row);
            if (!body || !Number.isInteger(raw?.current?.version) || raw.current.version < 1 || !body.current.contentHash)
                return null;
            if (meta.version != null && Number(meta.version) !== body.current.version) return null;
            if (meta.content_hash != null && String(meta.content_hash) !== body.current.contentHash) return null;
            if (meta.worldbook_id != null && meta.worldbook_id !== body.worldbookId) return null;
            return body;
        } catch (_) { return null; }
    };
    const publishCloud = async (repository, payload) => {
        if (payload?.sourceMode === 'cloud' || life()?.isRemoved?.(payload) || life()?.isRemoved?.(payload?.current))
            return syncStop('PORTABLE_NOT_HOST_ORIGIN', '不从云端副本或已移除的本地记录重新发布');
        const normalized = normalizePayload(payload);
        if (!normalized || !Number.isInteger(payload?.current?.version) || payload.current.version < 1 || !normalized.current.contentHash)
            return syncStop('PORTABLE_LOCAL_UNKNOWN', '没有可安全同步的本地记忆仓版本');
        if (!repository?.readPortableSyncInventory || !repository?.updatePortableIfUnchanged || !repository?.insertPortableIfAbsent)
            return syncStop('PORTABLE_GUARDED_SYNC_UNAVAILABLE', '当前连接不能保证条件写入，暂停自动同步');
        const inventory = await repository.readPortableSyncInventory();
        if (!inventory.ok) return inventory;
        const active = inventory.rows.filter(item => item.state === 'active');
        if (!active.length && inventory.rows.length)
            return syncStop('PORTABLE_ONLY_IN_TRASH', '云端记忆仓副本在回收站；请先确认恢复，不另建副本');
        if (active.length > 1)
            return syncStop('PORTABLE_MULTIPLE_ACTIVE', '云端有多份有效副本，无法唯一选定，未覆盖', { conflict: true });
        const row = active[0]?.row;
        const current = row ? existingPublishPayload(row) : null;
        if (row && !current) return syncStop('PORTABLE_CLOUD_UNKNOWN', '云端版本与正文无法核对，未覆盖', { conflict: true });
        if (current) {
            const relation = compare(normalized, current);
            if (relation === null || (relation === 0 && !sameCards(normalized, current)))
                return syncStop('PORTABLE_SAME_VERSION_CONFLICT', '云端与主机的版本相同但内容不同，未覆盖', { conflict: true });
            if (relation < 0)
                return syncStop('PORTABLE_NEWER_CLOUD', '云端记忆仓版本更新，未用旧主机副本覆盖', { conflict: true, newerCloud: true });
            if (relation === 0) return { ok: true, outcome: 'unchanged', entry: row, payload: normalized };
        }
        const metadata = {
            xingyue_kind: CLOUD_KIND, worldbook_id: normalized.worldbookId,
            version: normalized.current.version, content_hash: normalized.current.contentHash,
            schema_version: normalized.schemaVersion
        };
        // Never publish current cached-cloud read bookkeeping or a previously cloud-sourced
        // replica identity back as a portable payload.
        const { sourceMode, cloudEntryId, a6ReadStamp, ...portable } = normalized;
        const replacement = { title: CLOUD_TITLE, content: JSON.stringify(portable), metadata };
        const result = row
            ? await repository.updatePortableIfUnchanged(row, replacement)
            : await repository.insertPortableIfAbsent(replacement);
        return result.ok ? { ok: true, outcome: row ? 'updated' : 'created', entry: result.data, payload: normalized } : result;
    };

    const publishPendingCandidate = async (repository, candidate) => {
        if (!repository || !candidate?.candidateId) return { ok: false, error: '云端待同步队列未连接' };
        const existing = await repository.fetchEntries(CLOUD_SHELF, { columns: 'id,content,metadata', metadataContains: { xingyue_kind: PENDING_CANDIDATE_KIND, candidate_id: candidate.candidateId }, limit: 4 });
        if (!existing.ok) return existing;
        const same = (existing.data || []).find(entry => {
            try { const value = JSON.parse(String(entry.content || '')); return value.candidateId === candidate.candidateId && JSON.stringify(value) === JSON.stringify(candidate); } catch (_) { return false; }
        });
        if (same) return { ok: true, outcome: 'unchanged', entry: same };
        const conflictSuffix = (existing.data || []).length ? ` · 冲突副本 ${(existing.data || []).length + 1}` : '';
        return repository.addEntry({ shelf_type: CLOUD_SHELF, title: `待同步记忆候选｜${text(candidate.title, 80)}${conflictSuffix}`, content: JSON.stringify(candidate), metadata: { xingyue_kind: PENDING_CANDIDATE_KIND, candidate_id: candidate.candidateId, content_hash: text(candidate.idempotencyKey, 180) }, author: 'Ethan', source: 'xingyue-offline-memory-candidate' });
    };

    const readPendingCandidates = async repository => {
        if (!repository) return { ok: false, error: '云端待同步队列未连接', items: [] };
        if (!repository.fetchActiveEntries) return { ok: false, error: '记忆仓安全读取尚未就绪', items: [] };
        const result = await repository.fetchActiveEntries(CLOUD_SHELF, { columns: 'id,title,content,metadata,created_at', metadataContains: { xingyue_kind: PENDING_CANDIDATE_KIND }, limit: 100 });
        if (!result.ok) return { ...result, items: [] };
        const items = (result.data || []).map(entry => { try { return { entry, candidate: JSON.parse(String(entry.content || '')) }; } catch (_) { return null; } }).filter(item => item?.candidate?.candidateId);
        return { ok: true, items };
    };

    global.XingyuePortableWorldbook = Object.freeze({
        STORAGE_KEY, CLOUD_KIND, CLOUD_SHELF, PENDING_CANDIDATE_KIND, normalizePayload, viewForRead, readCache, saveCache, suppressUnverifiedCloudCache, compare, readCloud, publishCloud, publishPendingCandidate, readPendingCandidates
    });
})(window);
