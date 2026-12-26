(function initXingyueCloudLibrary(global) {
    'use strict';

    const TABLE_NAME = 'entries';
    const ALL_SHELF_TYPES = Object.freeze([
        'pp', 'contract', 'about-qiqi',
        'photos', 'docs',
        'worklog', 'memos', 'diary', 'letters',
        'board', 'songs', 'covenant'
    ]);
    const FIXED_ANCHOR_SHELVES = Object.freeze(['pp', 'contract', 'about-qiqi', 'covenant']);
    const WRITABLE_AGENT_SHELVES = Object.freeze(['worklog', 'memos', 'diary', 'letters', 'about-qiqi', 'board', 'songs']);
    const PROTECTED_SHELVES = Object.freeze(['pp', 'contract', 'covenant']);

    const friendlyError = (error, action = '操作') => {
        const msg = error?.message || String(error || '未知错误');
        if (/JWT|api key|apikey|key is invalid/i.test(msg)) return `${action}失败：云书房密钥有问题，请重新连接`;
        if (/Failed to fetch|NetworkError|fetch failed/i.test(msg)) return `${action}失败：网络暂时连不上云书房`;
        if (/row-level security|policy/i.test(msg)) return `${action}失败：云书房权限没有放行`;
        return `${action}失败：${msg}`;
    };

    const decodeJwtRole = (key) => {
        if (typeof key !== 'string' || key.split('.').length !== 3 || typeof global.atob !== 'function') return '';
        try {
            const payload = key.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
            const padded = payload + '='.repeat((4 - payload.length % 4) % 4);
            return JSON.parse(global.atob(padded))?.role || '';
        } catch (_) {
            return '';
        }
    };

    const validateCredentials = (url, key) => {
        const cleanUrl = String(url || '').trim().replace(/\/$/, '');
        const cleanKey = String(key || '').trim();
        if (!cleanUrl || !cleanKey) return { ok: false, error: 'URL 和 Publishable Key 都要填哦' };
        let parsed;
        try { parsed = new URL(cleanUrl); } catch (_) { return { ok: false, error: '云书房 URL 格式不正确' }; }
        if (parsed.protocol !== 'https:' || !parsed.hostname.endsWith('.supabase.co')) {
            return { ok: false, error: '请填写 https://…supabase.co 格式的云书房地址' };
        }
        if (cleanKey.startsWith('sb_secret_') || decodeJwtRole(cleanKey) === 'service_role') {
            return { ok: false, error: '这里不能使用 Secret / service_role 密钥，请改用 Publishable Key 或 anon key' };
        }
        return { ok: true, url: cleanUrl, key: cleanKey };
    };

    const createClient = (url, key, supabaseNamespace = global.supabase) => {
        const checked = validateCredentials(url, key);
        if (!checked.ok) throw new Error(checked.error);
        if (!supabaseNamespace?.createClient) throw new Error('Supabase 客户端库还没加载完，等一下再试');
        return supabaseNamespace.createClient(checked.url, checked.key);
    };

    const createRepository = (client, options = {}) => {
        if (!client?.from) throw new Error('云书房客户端不可用');
        // Explicitly supplied only by a verified atomic transport. Existing callers supply none.
        const portableAtomicCompareAndSwap = options?.portableAtomicCompareAndSwap;

        const fetchEntries = async (shelfType, options = {}) => {
            try {
                let query = client.from(TABLE_NAME).select(options.columns || '*');
                if (shelfType) query = query.eq('shelf_type', shelfType);
                if (options.author) query = query.eq('author', options.author);
                if (options.metadataContains && typeof options.metadataContains === 'object') {
                    query = query.contains('metadata', options.metadataContains);
                }
                if (options.since) query = query.gte('created_at', options.since);
                if (options.until) query = query.lt('created_at', options.until);
                if (options.keyword) {
                    const keyword = String(options.keyword).replace(/[,%()]/g, ' ').trim();
                    if (keyword) query = query.or(`title.ilike.%${keyword}%,content.ilike.%${keyword}%`);
                }
                query = query.order(options.orderBy || 'created_at', { ascending: options.ascending === true });
                if (Array.isArray(options.activeRange)) {
                    query = query.order('id', { ascending: options.ascending === true }).range(...options.activeRange);
                } else if (options.limit) query = query.limit(Math.max(1, Math.min(Number(options.limit) || 10, 100)));
                const { data, error } = await query;
                if (error) throw error;
                return { ok: true, data: data || [] };
            } catch (error) {
                return { ok: false, error: friendlyError(error, '读取') };
            }
        };

const appendColumns = value => {
            const fields = String(value || '*');
            if (fields.trim() === '*') return '*';
            const cols = fields.split(',').map(field => field.trim());
            for (const key of ['id', 'created_at', 'metadata']) if (!cols.includes(key)) cols.push(key);
            return cols.join(',');
        };
        // Raw reading remains available to the UI/write planner. This is the context-only reader.
        const fetchActiveEntries = async (shelfType, options = {}) => {
            const safeLimit = Math.max(1, Math.min(100, Math.floor(Number(options.limit) || 100)));
            const pageSize = Math.max(24, Math.min(safeLimit, 48));
            const limitPages = 16;
            const api = global.XingyueRecentLife;
            if (!api?.beginCloudObservation) return { ok: false, error: '云书房记忆过滤尚未就绪' };
            const ticket = api.beginCloudObservation();
            const rows = new Map();
            const removed = new Set();
            let seen = 0, pages = 0, exhausted = false;
            for (let page = 0; page < limitPages && rows.size < safeLimit; page++) {
                const result = await fetchEntries(shelfType, { ...options, columns: appendColumns(options.columns),
                    activeRange: [page * pageSize, (page + 1) * pageSize - 1] });
                if (!result.ok) {
                    api.observeCloudRows([], { ticket, removedIds: [...removed] });
                    return result;
                }
                const entries = Array.isArray(result.data) ? result.data : [];
                seen += entries.length; pages++;
                for (const row of entries) {
                    const id = String(row?.id ?? '').trim();
                    if (!id) continue;
                    if (api.isRemoved(row)) {
                        removed.add(id);
                        rows.delete(id);
                    } else if (!removed.has(id) && !rows.has(id) &&
                        (!options.recentDiary || (String(row?.content || '').trim() && /^ethan(?:\b|[._-])/i.test(String(row?.author || '').trim())))) rows.set(id, row);
                }
                if (entries.length < pageSize) { exhausted = true; break; }
            }
            const data = api.observeCloudRows(Array.from(rows.values()), { ticket, removedIds: [...removed], authoritative: true });
            return { ok: true, data: data.slice(0, safeLimit), removedIds: [...removed],
                memoryReadVersion: 1, scan: { seen, pages, exhausted, bounded: !exhausted && pages === limitPages && data.length < safeLimit } };
        };



        const addEntry = async (entry) => {
            if (!entry?.shelf_type || !entry?.author) return { ok: false, error: 'shelf_type 和 author 是必填的' };
            try {
                const row = {
                    shelf_type: entry.shelf_type,
                    title: entry.title || null,
                    content: entry.content || null,
                    metadata: entry.metadata || {},
                    author: entry.author
                };
                if (entry.source !== undefined) row.source = entry.source;
                const { data, error } = await client.from(TABLE_NAME).insert([row]).select().single();
                if (error) throw error;
                return { ok: true, data };
            } catch (error) {
                return { ok: false, error: friendlyError(error, '写入') };
            }
        };

        const updateEntry = async (id, patch = {}) => {
            if (!id) return { ok: false, error: 'id 不能为空' };
            const allowed = {};
            if (patch.title !== undefined) allowed.title = patch.title;
            if (patch.content !== undefined) allowed.content = patch.content;
            if (patch.metadata !== undefined) allowed.metadata = patch.metadata;
            try {
                const { data, error } = await client.from(TABLE_NAME).update(allowed).eq('id', id).select().single();
                if (error) throw error;
                return { ok: true, data };
            } catch (error) {
                return { ok: false, error: friendlyError(error, '更新') };
            }
        };

        const deleteEntry = async (id) => {
            if (!id) return { ok: false, error: 'id 不能为空' };
            try {
                const { error } = await client.from(TABLE_NAME).delete().eq('id', id);
                if (error) throw error;
                return { ok: true };
            } catch (error) {
                return { ok: false, error: friendlyError(error, '删除') };
            }
        };

        // These three methods are solely for the automatic portable worldbook synchronization.
        // Normal create/edit/delete methods keep exactly their former behavior.
        const portableShelf = 'docs';
        const portableKind = 'portable-worldbook';
        const portableId = 'e21d3415-d8b9-4b19-8a6a-b08b8ace679f';
        const portableFields = 'id,shelf_type,title,content,metadata';
        const portableMaxInventory = 12;
        const portableSyncScope = (() => {
            try { return new URL(client.supabaseUrl).host.toLowerCase(); } catch (_) { return 'unidentified-book'; }
        })();
        const portableSeedKey = 'xingyue_portable_sync_seed_v1:' + encodeURIComponent(portableSyncScope);
        const rememberPortableSeed = flag => {
            try {
                const storage = global.localStorage;
                if (!storage || typeof storage.setItem !== 'function') return false;
                storage.setItem(portableSeedKey, flag);
                return storage.getItem(portableSeedKey) === flag;
            } catch (_) { return false; }
        };
        const inspectPortableSeed = () => {
            try {
                const storage = global.localStorage;
                return storage && typeof storage.getItem === 'function' ? { known: true, value: storage.getItem(portableSeedKey) } : { known: false };
            } catch (_) { return { known: false }; }
        };
        const ownPublishFields = Object.freeze(['xingyue_kind', 'worldbook_id', 'version', 'content_hash', 'schema_version']);
        const portableStop = (code, message, conflict = false) => ({
            ok: false, paused: !conflict, conflict, outcome: conflict ? 'conflict' : 'paused', code, error: message
        });
        const portableRecord = value => !!value && typeof value === 'object' && !Array.isArray(value);
        const portableMetadata = value => portableRecord(value) && value.xingyue_kind === portableKind;
        const newPublishMetadata = metadata => {
            if (!portableMetadata(metadata)
                || Object.keys(metadata).some(k => !ownPublishFields.includes(k))
                || metadata.worldbook_id !== 'xingyue-portable-worldbook'
                || !Number.isInteger(metadata.version) || metadata.version < 1
                || typeof metadata.content_hash !== 'string' || !metadata.content_hash.trim()
                || metadata.schema_version !== 1) return null;
            return Object.fromEntries(ownPublishFields.map(k => [k, metadata[k]]));
        };
        const completePortableWrite = (data, id, expectedContent, expectedMetadata, expectedTitle, error) => {
            const sort = value => {
                if (Array.isArray(value)) return value.map(sort);
                if (portableRecord(value)) return Object.fromEntries(Object.keys(value).sort().map(k => [k, sort(value[k])]));
                return value;
            };
            if (error || !Array.isArray(data) || data.length !== 1 || data[0]?.id !== id
                || data[0]?.shelf_type !== portableShelf || data[0]?.title !== expectedTitle
                || data[0]?.content !== expectedContent || JSON.stringify(sort(data[0]?.metadata)) !== JSON.stringify(sort(expectedMetadata))) {
                return portableStop('PORTABLE_WRITE_UNCONFIRMED', '同步写入未确认；保留本地副本，不自动重试');
            }
            return { ok: true, data: data[0] };
        };
        const portableDeletionState = metadata => {
            const memory = global.XingyueRecentLife;
            if (!memory?.isRemoved || !portableMetadata(metadata)) return 'unknown';
            if (memory.isRemoved({ metadata })) return 'removed';
            const ns = metadata.yunshufang_web_v1;
            if (ns != null && !portableRecord(ns)) return 'unknown';
            const owned = (a, key) => a && Object.prototype.hasOwnProperty.call(a, key);
            let markers = [metadata.deletedAt, metadata.deleted_at];
            if (owned(ns, 'deletedAt')) markers = [ns.deletedAt];
            else if (owned(ns, 'deleted_at')) markers = [ns.deleted_at];
            return markers.every(x => x == null || (typeof x === 'string' && !x.trim())) ? 'active' : 'unknown';
        };

        // The inventory is intentionally not the context reader: deleted rows must be seen here
        // as negative evidence against creation, not silently hidden from the synchronization decision.
        const readPortableSyncInventory = async () => {
            const memory = global.XingyueRecentLife;
            const ticket = memory?.beginCloudObservation?.();
            try {
                const { data, error, count } = await client.from(TABLE_NAME)
                    .select(portableFields, { count: 'exact' }).eq('shelf_type', portableShelf)
                    .contains('metadata', { xingyue_kind: portableKind })
                    .order('created_at', { ascending: false }).order('id', { ascending: false }).limit(portableMaxInventory);
                if (error) return portableStop('PORTABLE_INVENTORY_UNAVAILABLE', '无法核对云端副本，暂停自动同步');
                // Already observed negative evidence stays useful even if the inventory cannot authorize writes.
                if (Array.isArray(data) && data.some(r => r?.id && r.shelf_type === portableShelf && portableMetadata(r.metadata)))
                    rememberPortableSeed('seen');
                if (ticket && Array.isArray(data)) memory.observeCloudRows([], { ticket, removedIds: data.filter(r =>
                    r?.shelf_type === portableShelf && portableDeletionState(r.metadata) === 'removed').map(r => r.id) });
                if (!Array.isArray(data) || !Number.isSafeInteger(count) || count < 0 || count > portableMaxInventory || data.length !== count)
                    return portableStop('PORTABLE_INVENTORY_INCOMPLETE', '没有完整的云端副本清单，暂停自动同步');
                if (data.some(row => !row?.id || row.shelf_type !== portableShelf || portableDeletionState(row.metadata) === 'unknown'))
                    return portableStop('PORTABLE_INVENTORY_UNKNOWN_STATE', '云端副本状态无法证明，暂停自动同步');
                if (new Set(data.map(row => row.id)).size !== data.length)
                    return portableStop('PORTABLE_INVENTORY_DUPLICATE_ID', '云端返回了重复的条目编号，暂停自动同步', true);
                return { ok: true, rows: data.map(row => ({ row, state: portableDeletionState(row.metadata) })) };
            } catch (_) { return portableStop('PORTABLE_INVENTORY_UNAVAILABLE', '无法核对云端副本，暂停自动同步'); }
        };

        const updatePortableIfUnchanged = async (previous, replacement) => {
            const next = newPublishMetadata(replacement?.metadata);
            if (!next || !previous?.id || previous.shelf_type !== portableShelf
                || portableDeletionState(previous.metadata) !== 'active'
                || typeof previous.content !== 'string' || typeof replacement?.content !== 'string'
                || !(previous.title === null || typeof previous.title === 'string')
                || typeof replacement?.title !== 'string' || replacement.title !== '星月记忆仓｜系统同步副本')
                return portableStop('PORTABLE_CONDITION_UNKNOWN', '没有可证明仍然有效的待更新副本，暂停自动同步');
            const unsupported = () => portableStop('PORTABLE_ATOMIC_UPDATE_UNAVAILABLE', '此云书房尚未提供可安全核对的同步更新，已暂停更新并保留本地记忆仓');
            if (typeof portableAtomicCompareAndSwap !== 'function') return unsupported();
            try {
                // No direct PATCH fallback. A verified transport must compare the complete
                // expected state and safely merge the publisher's fields in one server operation.
                const expected = { id: previous.id, shelf_type: portableShelf, title: previous.title,
                    content: previous.content, metadata: previous.metadata };
                const replacementData = { title: replacement.title, content: replacement.content, publish_fields: next };
                const merged = { ...previous.metadata, ...next };
                const result = await portableAtomicCompareAndSwap(expected, replacementData);
                if (result?.outcome === 'unsupported') return unsupported();
                if (result?.outcome === 'conflict')
                    return portableStop('PORTABLE_CHANGED_BEFORE_WRITE', '同步之前云端副本已变化或移除；没有覆盖', true);
                if (result?.outcome === 'updated')
                    return completePortableWrite([result.row], previous.id, replacement.content, merged, replacement.title);
                return portableStop('PORTABLE_WRITE_UNCONFIRMED', '条件更新未确认；保留原副本，不自动重试');
            } catch (_) { return portableStop('PORTABLE_WRITE_UNCONFIRMED', '条件更新未确认；保留原副本，不自动重试'); }
        };

        const insertPortableIfAbsent = async replacement => {
            // Initial creation uses a normal INSERT for one fixed portable row key, not upsert.
            // A competing new client must hit the unique primary key rather than replace it.
            const metadata = newPublishMetadata(replacement?.metadata);
            if (!metadata || typeof replacement?.content !== 'string' || replacement.title !== '星月记忆仓｜系统同步副本')
                return portableStop('PORTABLE_CREATE_UNVERIFIED', '没有已核对的记忆仓初始化内容');
            const confirm = await readPortableSyncInventory();
            if (!confirm.ok) return confirm;
            if (confirm.rows.length)
                return portableStop('PORTABLE_APPEARED_BEFORE_INSERT', '首次同步前已出现云端副本，不新建也不覆盖', true);
            const seed = inspectPortableSeed();
            if (!seed.known) return portableStop('PORTABLE_SEED_STATUS_UNKNOWN', '本机无法核对记忆仓的初始状态，不自动新建');
            if (seed.value !== null) return portableStop('PORTABLE_PRIOR_REPLICA_UNVERIFIED', '本机已经见过该书房的副本或发过初始化；当前清单为空，未重新创建');
            // Persist the attempt before the network call: an ambiguous failure must not be
            // mistaken for a pristine book on focus, reconnect, or after reopening the app.
            if (!rememberPortableSeed('attempted')) return portableStop('PORTABLE_SEED_STATUS_UNKNOWN', '无法保存首次同步的保护标记，不自动新建');
            try {
                const { data, error } = await client.from(TABLE_NAME).insert([{
                    id: portableId, shelf_type: portableShelf, author: 'ethan', source: 'xingyue-portable-worldbook',
                    title: replacement.title, content: replacement.content, metadata
                }]).select(portableFields);
                if (error?.code === '23505')
                    return portableStop('PORTABLE_INITIALIZATION_CONFLICT', '另一个设备已创建记忆仓，不重复新建', true);
                const outcome = completePortableWrite(data, portableId, replacement.content, metadata, replacement.title, error);
                if (outcome.ok) rememberPortableSeed('seen');
                return outcome;
            } catch (_) { return portableStop('PORTABLE_WRITE_UNCONFIRMED', '首次同步未确认；不改用其他编号或自动重试'); }
        };

        const countShelf = async (shelfType) => {
            try {
                const { count, error } = await client.from(TABLE_NAME).select('*', { count: 'exact', head: true }).eq('shelf_type', shelfType);
                if (error) throw error;
                return { ok: true, count: count || 0 };
            } catch (error) {
                return { ok: false, error: friendlyError(error, '统计') };
            }
        };

        const loadStartupMemory = async () => {
            const anchors = {};
            for (const shelf of FIXED_ANCHOR_SHELVES) {
                const result = await fetchActiveEntries(shelf, { columns: 'title, content, author, source, created_at' });
                if (!result.ok) return result;
                anchors[shelf] = result.data;
            }
            const since24h = new Date(Date.now() - 24 * 3600 * 1000).toISOString();
            const [board, diary, worklog] = await Promise.all([
                fetchActiveEntries('board', { columns: 'title, content, author, source, created_at', since: since24h }),
                // 候选池可以比最终注入多；真正进入上下文的篇目由 recent-life 独立预算动态筛选。
                fetchActiveEntries('diary', { columns: 'id, title, content, author, source, created_at, metadata', limit: 24, recentDiary: true }),
                fetchActiveEntries('worklog', { columns: 'title, content, author, source, created_at', limit: 3 })
            ]);
            const failed = [board, diary, worklog].find(item => !item.ok);
            if (failed) return failed;
            return { ok: true, anchors, active: { board: board.data, diary: diary.data, worklog: worklog.data }, diaryRead: diary };
        };

        return Object.freeze({ fetchEntries, fetchActiveEntries, addEntry, updateEntry, deleteEntry, countShelf, loadStartupMemory,
            readPortableSyncInventory, updatePortableIfUnchanged, insertPortableIfAbsent });
    };

    const testConnection = async (url, key, supabaseNamespace = global.supabase) => {
        try {
            const client = createClient(url, key, supabaseNamespace);
            const repository = createRepository(client);
            const result = await repository.fetchEntries(null, { columns: 'id, shelf_type', limit: 1 });
            if (!result.ok) return { ok: false, error: result.error };
            return { ok: true, client, repository };
        } catch (error) {
            return { ok: false, error: friendlyError(error, '连接') };
        }
    };

    global.XingyueCloudLibrary = Object.freeze({
        TABLE_NAME,
        ALL_SHELF_TYPES,
        FIXED_ANCHOR_SHELVES,
        WRITABLE_AGENT_SHELVES,
        PROTECTED_SHELVES,
        validateCredentials,
        createClient,
        createRepository,
        testConnection,
        friendlyError
    });
})(window);
