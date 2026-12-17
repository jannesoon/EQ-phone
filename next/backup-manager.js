(function (root, factory) {
    const api = factory();
    if (typeof module === 'object' && module.exports) module.exports = api;
    if (root) root.XingyueBackup = api;
})(typeof window !== 'undefined' ? window : globalThis, function () {
    const CURRENT_FORMAT = 1;
    const PACKAGE_TYPES = new Set(['device-transfer', 'automatic-backup', 'legacy-backup']);
    const COLLECTION_KEYS = ['sessions', 'memories', 'longTermMemories', 'healthRecords'];
    const REQUIRED_FOR_OVERWRITE = ['config', ...COLLECTION_KEYS];
    const HEALTH_RESTORE_KEY = 'xingyue_health_restore_versions_v1';

    // The same snapshot drives the plan and its eventual write. These strings stay on-device.
    const RESTORE_STORAGE_KEYS = [
        'gemini_app_config','gemini_memories','xingyue_long_term_memories','gemini_health_records',
        HEALTH_RESTORE_KEY
    ];
    const captureRestoreStorage = (storage, extraKeys=[]) => Object.fromEntries(
        [...new Set([...RESTORE_STORAGE_KEYS,...extraKeys])].map(key=>[key,storage.getItem(key)])
    );
    const assertRestoreStorageSnapshot = (storage, expected) => {
        for (const [key,value] of Object.entries(expected)) {
            if (storage.getItem(key)!==value) {
                const conflict = new Error('另一页已更新设置、记忆或健康记录，本次恢复已停止，未覆盖新记录');
                conflict.a4StorageConflict=true;
                throw conflict;
            }
        }
    };
    const withCollectionStorageLock = callback => {
        const locks=typeof navigator==='object' && navigator && navigator.locks;
        return locks && typeof locks.request==='function'
            ? locks.request('xingyue-a4-collection-write-v1',callback)
            : callback();
    };

    const datePattern = /^\d{4}-\d{2}-\d{2}$/;
    const isPlainObject = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
    const own = (obj, key) => Boolean(obj) && Object.prototype.hasOwnProperty.call(obj, key) && obj[key] !== undefined;
    const cloneJson = value => JSON.parse(JSON.stringify(value));
    const toTimestamp = (value, fallback = null) => {
        if (value === undefined || value === null || value === '') return fallback;
        const numeric = Number(value);
        if (Number.isFinite(numeric)) return numeric > 0 ? numeric : fallback;
        const parsed = Date.parse(String(value));
        return Number.isFinite(parsed) ? parsed : fallback;
    };
    // Stable structural comparison across packaging/serialization order. Never match by counts.
    const canonical = value => {
        if (Array.isArray(value)) return '[' + value.map(item => canonical(item ?? null)).join(',') + ']';
        if (isPlainObject(value)) return '{' + Object.keys(value).filter(k => value[k] !== undefined).sort().map(k => JSON.stringify(k) + ':' + canonical(value[k])).join(',') + '}';
        return JSON.stringify(value ?? null);
    };
    const normalizeMemoryFiles = value => (Array.isArray(value) ? value : []).map(file => ({
        ...file, name: String(file?.name || '未命名记忆'), content: String(file?.content || ''), type: file?.type || 'journal'
    }));
    const normalizeLongTermMemories = value => (Array.isArray(value) ? value : []).map(item =>
        typeof item === 'string' ? { content: item } : { ...item, content: String(item?.content || '') }
    );
    // A last-updated time is not evidence of when an older session was created.
    // Keep this marker through normalizers that still calculate display-only fallbacks.
    const knownSessionCreatedAt = session => {
        if (!session) return null;
        const legacyExplicit=toTimestamp(session.created_at);
        if (session.restoreCreatedAtUnknown===true) return legacyExplicit;
        return toTimestamp(session.createdAt) || legacyExplicit;
    };
    const stampSessionCreation = (target,...provenance) => {
        const explicit=provenance.map(knownSessionCreatedAt).find(value=>value!==null) || null;
        target.createdAt=explicit;
        if(explicit===null) target.restoreCreatedAtUnknown=true;
        else delete target.restoreCreatedAtUnknown;
        return target;
    };
    const normalizeSessions = value => (Array.isArray(value) ? value : []).map(session => stampSessionCreation({
        ...session,
        id: String(session.id),
        title: String(session.title || '新对话'),
        messages: (Array.isArray(session.messages) ? session.messages : []).map(message => ({ ...message, content: String(message?.content || '') })),
        timestamp: toTimestamp(session.timestamp)
    },session));
    const normalizeHealthRecords = value => {
        if (!isPlainObject(value)) return {};
        const result = {};
        for (const [date, status] of Object.entries(value)) {
            if (datePattern.test(date) && typeof status === 'string' && status.trim()) result[date] = status.trim();
        }
        return result;
    };
    const normalizeHealthConflicts = value => {
        const result = {};
        if (!isPlainObject(value)) return result;
        for (const [date, records] of Object.entries(value)) {
            if (!datePattern.test(date) || !Array.isArray(records)) continue;
            const unique = [...new Set(records.filter(x => typeof x === 'string' && x.trim()).map(x => x.trim()))];
            if (unique.length > 1) result[date] = unique;
        }
        return result;
    };
    const readHealthRestoreVersions = storage => {
        const raw = storage.getItem(HEALTH_RESTORE_KEY);
        if (!raw) return {};
        return normalizeHealthConflicts(JSON.parse(raw));
    };
    const counts = value => ({
        sessions: value.sessions?.length || 0,
        messages: (value.sessions || []).reduce((sum, session) => sum + (Array.isArray(session.messages) ? session.messages.length : 0), 0),
        memories: value.memories?.length || 0,
        longTermMemories: value.longTermMemories?.length || 0,
        healthRecords: Object.keys(value.healthRecords || {}).length
    });
    const isCompleteBackup = value => REQUIRED_FOR_OVERWRITE.every(key => own(value, key));
    const validateBackupData = raw => {
        const errors = [];
        const warnings = [];
        if (!isPlainObject(raw)) return { ok: false, errors: ['备份内容必须是 JSON 对象'], warnings, data: null, summary: null };
        const fields = REQUIRED_FOR_OVERWRITE.filter(key => own(raw, key));
        const optionalHealthVersions = own(raw, 'healthRecordConflicts');
        if (fields.length === 0 && !optionalHealthVersions) errors.push('没有找到设置、聊天、记忆或健康记录');
        if (own(raw, 'packageType') && !PACKAGE_TYPES.has(raw.packageType)) errors.push('无法识别该备份包类型');
        if (own(raw, 'config') && !isPlainObject(raw.config)) errors.push('设置数据格式不正确');
        if (own(raw, 'sessions') && !Array.isArray(raw.sessions)) errors.push('聊天窗口数据必须是列表');
        if (own(raw, 'memories') && !Array.isArray(raw.memories)) errors.push('记忆文件数据必须是列表');
        if (own(raw, 'longTermMemories') && !Array.isArray(raw.longTermMemories)) errors.push('长期记忆数据必须是列表');
        if (own(raw, 'healthRecords') && !isPlainObject(raw.healthRecords)) errors.push('健康记录数据必须是对象');
        if (optionalHealthVersions && (!isPlainObject(raw.healthRecordConflicts) ||
            Object.entries(raw.healthRecordConflicts).some(([date, values]) => !datePattern.test(date) ||
                !Array.isArray(values) || values.some(value => typeof value !== 'string' || !value.trim())))) {
            errors.push('健康记录的导入保留版本格式不正确');
        }
        if (isPlainObject(raw.healthRecords) && Object.entries(raw.healthRecords).some(([date, status]) =>
            !datePattern.test(date) || typeof status !== 'string' || !status.trim())) errors.push('健康记录日期或内容格式不正确');
        if (Array.isArray(raw.sessions)) {
            const ids = new Set();
            raw.sessions.forEach((session, i) => {
                if (!isPlainObject(session)) { errors.push('第 ' + (i + 1) + ' 个聊天窗口格式不正确'); return; }
                if (session.id === undefined || session.id === null || String(session.id).trim() === '') errors.push('第 ' + (i + 1) + ' 个聊天窗口缺少 ID');
                else if (ids.has(String(session.id))) errors.push('聊天窗口 ID 重复：' + String(session.id));
                else ids.add(String(session.id));
                if (!Array.isArray(session.messages)) { errors.push('第 ' + (i + 1) + ' 个聊天窗口缺少消息列表'); return; }
                session.messages.forEach((message, k) => {
                    if (!isPlainObject(message) || typeof message.content !== 'string') errors.push('第 ' + (i + 1) + ' 个窗口的第 ' + (k + 1) + ' 条消息格式不正确');
                });
            });
        }
        if (Array.isArray(raw.memories)) raw.memories.forEach((file,i) => {
            if (!isPlainObject(file) || (file.content !== undefined && typeof file.content !== 'string')) errors.push('第 ' + (i + 1) + ' 个记忆文件格式不正确');
        });
        if (Array.isArray(raw.longTermMemories)) raw.longTermMemories.forEach((item,i) => {
            if (typeof item !== 'string' && (!isPlainObject(item) || (item.content !== undefined && typeof item.content !== 'string'))) errors.push('第 ' + (i + 1) + ' 条长期记忆格式不正确');
        });
        if (errors.length) return { ok: false, errors, warnings, data: null, summary: null };

        const data = {
            formatVersion: Number(raw.formatVersion) || 0, version: String(raw.version || '旧版'),
            timestamp: raw.timestamp || null, packageType: raw.packageType || 'legacy-backup', containsSecrets: raw.containsSecrets === true
        };
        if (own(raw,'config')) data.config = cloneJson(raw.config);
        if (own(raw,'sessions')) data.sessions = normalizeSessions(raw.sessions);
        if (own(raw,'memories')) data.memories = normalizeMemoryFiles(raw.memories);
        if (own(raw,'longTermMemories')) data.longTermMemories = normalizeLongTermMemories(raw.longTermMemories);
        if (own(raw,'healthRecords')) data.healthRecords = normalizeHealthRecords(raw.healthRecords);
        if (optionalHealthVersions) data.healthRecordConflicts = normalizeHealthConflicts(raw.healthRecordConflicts);
        if (data.packageType === 'legacy-backup') warnings.push('按旧版档案格式读取，未包含的集合会保留。');
        const canOverwrite = isCompleteBackup(data);
        if (!canOverwrite) warnings.push('这是部分档案，不能完全覆盖。未包含的集合会保留。');
        return { ok: true, errors, warnings, data, summary: counts(data), includedFields: fields, canOverwrite };
    };
    const parseBackupText = text => {
        try { return validateBackupData(JSON.parse(String(text || ''))); }
        catch (_) { return { ok: false, errors: ['备份文件不是有效的 JSON，未写入任何数据'], warnings: [], data: null, summary: null }; }
    };
    const buildPackage = (input, packageType, containsSecrets, config) => ({
        formatVersion: CURRENT_FORMAT, version: input.version, timestamp: input.timestamp || new Date().toISOString(), packageType,
        containsSecrets, config, memories: cloneJson(input.memories || []),
        longTermMemories: cloneJson(input.longTermMemories || []), sessions: cloneJson(input.sessions || []),
        healthRecords: cloneJson(input.healthRecords || {}), healthRecordConflicts: normalizeHealthConflicts(input.healthRecordConflicts)
    });
    const createDeviceTransferPackage = input => buildPackage(input, 'device-transfer', true, cloneJson(input.config || {}));
    const createAutomaticBackupPackage = (input, sanitizeConfig) =>
        buildPackage(input, 'automatic-backup', false, sanitizeConfig(cloneJson(input.config || {})));

    const isSameMessageList = (a,b) => a.length === b.length && a.every((msg,i) => msg === b[i]);
    const isStrictPrefix = (a,b) => a.length > 0 && a.length < b.length && a.every((msg,i) => msg === b[i]);
    const sessionMessages = session => session.messages.map(canonical);
    const forkMarker = /^a4-fork-[0-9a-f]{16}(?:-\d+)?$/;
    const branchOrigin = session => forkMarker.test(session.id) && typeof session.restoreForkOf === 'string' && session.restoreForkOf
        ? session.restoreForkOf : session.id;
    // ID plus equal messages does not establish equal user-maintained window metadata.
    const titleForComparison = row => {
        if (row.restoreForkKind==='metadata' || branchOrigin(row)===row.id) return row.title;
        if (typeof row.restoreForkOriginalTitle==='string' && row.title===row.restoreForkOriginalTitle+' [导入分支]') return row.restoreForkOriginalTitle;
        return row.restoreForkKind ? row.title : row.title.replace(/ \[导入分支\]$/,'');
    };
    const archiveTime = row => toTimestamp(row.archivedAt ?? row.archived_at);
    const knownWindowConflicts = (a,b) => {
        const aCreated=knownSessionCreatedAt(a), bCreated=knownSessionCreatedAt(b);
        return titleForComparison(a)!==titleForComparison(b) ||
            Boolean(a.archived)!==Boolean(b.archived) ||
            (aCreated!==null && bCreated!==null && aCreated!==bCreated) ||
            (archiveTime(a) && archiveTime(b) && archiveTime(a)!==archiveTime(b));
    };
    const windowFingerprint = row => [titleForComparison(row),Boolean(row.archived),knownSessionCreatedAt(row),archiveTime(row)];
    const fillKnownWindowMetadata = (existing,incoming) => {
        const after=stampSessionCreation({...existing},existing,incoming);
        if(!archiveTime(after) && archiveTime(incoming)) {
            if(own(incoming,'archivedAt'))after.archivedAt=incoming.archivedAt;
            else if(own(incoming,'archived_at'))after.archived_at=incoming.archived_at;
        }
        return after;
    };
    const signatureHash = text => {
        let h1 = 0x811c9dc5, h2 = 0x27d4eb2d;
        for (let i = 0; i < text.length; i++) {
            h1 = Math.imul(h1 ^ text.charCodeAt(i), 0x01000193);
            h2 = Math.imul(h2 ^ text.charCodeAt(i), 0x5bd1e995);
        }
        return (h1 >>> 0).toString(16).padStart(8,'0') + (h2 >>> 0).toString(16).padStart(8,'0');
    };
    const mergedExtension = (existing, incoming) => stampSessionCreation({
        ...incoming, ...existing, id: existing.id, messages: incoming.messages,
        timestamp: Math.max(existing.timestamp || 0,incoming.timestamp || 0) || null
    },existing,incoming);
    const mergeSessions = (current, incoming) => {
        const local = normalizeSessions(current);
        const imported = normalizeSessions(incoming);
        const rows = new Map(), groups = new Map();
        const reserved = new Set([...local,...imported].map(row => row.id));
        const set = (key,row,origin) => {
            const indexed = {row,list:sessionMessages(row),origin};
            rows.set(key,indexed);
            if (!groups.has(origin)) groups.set(origin,new Set());
            groups.get(origin).add(key);
        };
        // Existing input is the current ID-keyed store. Imported duplicate IDs are rejected before writes.
        for (const row of local) set(row.id,row,branchOrigin(row));
        for (const row of imported) {
            const origin = branchOrigin(row);
            const direct = rows.get(row.id);
            const matches = [...(groups.get(origin) || [])].map(key => rows.get(key));
            if (direct && !matches.includes(direct)) matches.unshift(direct);
            const list=sessionMessages(row);
            const equal=matches.filter(existing=>isSameMessageList(existing.list,list));
            const compatibleExact=equal.filter(existing=>!knownWindowConflicts(existing.row,row));
            const wantedCreated=knownSessionCreatedAt(row);
            const compatibleLonger=matches.filter(existing=>isStrictPrefix(list,existing.list) && !knownWindowConflicts(existing.row,row));
            // Prefer a verified existing timestamp in this matching tier. Enrich only a single
            // defensible target. Ambiguity must not attach an independently known date by guess.
            const keepExisting=(options)=>{
                if (!options.length) return false;
                const exactKnown=wantedCreated===null ? [] : options.filter(option=>knownSessionCreatedAt(option.row)===wantedCreated);
                const target=exactKnown.length===1 ? exactKnown[0] : exactKnown.length===0 && options.length===1 ? options[0] : null;
                if(target){
                    const filled=fillKnownWindowMetadata(target.row,row);
                    if(canonical(filled)!==canonical(target.row))set(filled.id,filled,target.origin);
                    return true;
                }
                return exactKnown.length>0 || wantedCreated===null;
            };
            if(compatibleExact.length){
                if(keepExisting(compatibleExact))continue;
            }else if(compatibleLonger.length){
                if(keepExisting(compatibleLonger))continue;
            }else{
                const extensions=matches.filter(existing=>isStrictPrefix(existing.list,list) && !knownWindowConflicts(existing.row,row));
                const exactKnown=wantedCreated===null ? [] : extensions.filter(option=>knownSessionCreatedAt(option.row)===wantedCreated);
                const candidates=exactKnown.length?exactKnown:extensions;
                if(candidates.length===1){
                    const target=candidates[0];
                    set(target.row.id,mergedExtension(target.row,row),target.origin);
                    continue;
                }
            }
            if (!direct && (origin !== row.id || matches.length === 0)) {
                set(row.id,row,origin);
                continue;
            }
            const base = 'a4-fork-' + signatureHash(canonical([origin,list,windowFingerprint(row)]));
            let id = base, suffix = 0;
            // Never overwrite a reserved original ID or a hash collision.
            while (rows.has(id) || reserved.has(id)) id = base + '-' + (++suffix);
            const { hostRevision, hostSavedAt, syncSource, ...forkData } = row;
            const kind=equal.length>0?'metadata':'messages';
            const actualTitle=titleForComparison(row);
            const title=kind==='metadata'?actualTitle:actualTitle+' [导入分支]';
            set(id,{ ...forkData, id, title, restoreForkOf:origin, restoreForkKind:kind, restoreForkOriginalTitle:actualTitle },origin);
        }
        return [...rows.values()].map(value => value.row).sort((a,b)=>(b.timestamp || 0)-(a.timestamp || 0));
    };
    const mergeExactRecords = (current,incoming,normalizer) => {
        const left = normalizer(current);
        const known = new Set(left.map(canonical));
        const out = [...left];
        for (const row of normalizer(incoming)) {
            const signature = canonical(row);
            if (!known.has(signature)) { known.add(signature); out.push(row); }
        }
        return out;
    };
    const mergeMemoryFiles = (current,incoming) => mergeExactRecords(current,incoming,normalizeMemoryFiles);
    const mergeLongTermMemories = (current,incoming) => mergeExactRecords(current,incoming,normalizeLongTermMemories);
    const mergeHealthRecords = (current,incoming) => ({ ...normalizeHealthRecords(incoming), ...normalizeHealthRecords(current) });
    const mergeHealthVersionData = (current,incoming,mode,selections={}) => {
        const left = normalizeHealthRecords(current.healthRecords), right = normalizeHealthRecords(incoming.healthRecords);
        const versionsLeft = normalizeHealthConflicts(current.healthRecordConflicts), versionsRight = normalizeHealthConflicts(incoming.healthRecordConflicts);
        const active = mode === 'overwrite' ? right : mergeHealthRecords(left,right);
        const conflicts = {};
        const dates = new Set([...Object.keys(left),...Object.keys(right),...Object.keys(versionsLeft),...Object.keys(versionsRight)]);
        for (const date of dates) {
            const values = [...new Set([...(versionsLeft[date] || []),left[date],right[date],...(versionsRight[date] || [])].filter(Boolean))];
            if (values.length > 1) conflicts[date] = values;
            if (own(selections,date) && values.includes(selections[date])) active[date] = selections[date];
        }
        return { healthRecords:active, healthRecordConflicts:conflicts };
    };
    const getRestorableHealthChoices = (current,incoming) => {
        const combined = mergeHealthVersionData(current,incoming,'merge');
        const mentioned = new Set([...Object.keys(incoming.healthRecords || {}),...Object.keys(incoming.healthRecordConflicts || {})]);
        return Object.fromEntries(Object.entries(combined.healthRecordConflicts).filter(([date])=>mentioned.has(date)));
    };
    const createRestoreCollections = (mode, current, incoming, options={}) => {
        if (mode !== 'merge' && mode !== 'overwrite') throw new Error('未知恢复方式');
        if (mode === 'overwrite' && !isCompleteBackup(incoming)) throw new Error('部分档案禁止完全覆盖');
        const withHealth = mergeHealthVersionData(current,incoming,mode,options.healthSelections || {});
        return {
            sessions: mode === 'overwrite' ? normalizeSessions(incoming.sessions) : mergeSessions(current.sessions,incoming.sessions),
            memories: mode === 'overwrite' ? normalizeMemoryFiles(incoming.memories) : mergeMemoryFiles(current.memories,incoming.memories),
            longTermMemories: mode === 'overwrite' ? normalizeLongTermMemories(incoming.longTermMemories) : mergeLongTermMemories(current.longTermMemories,incoming.longTermMemories),
            ...withHealth
        };
    };
    const getRestoreImpact = (current, incoming, options={}) => ({
        before: counts(current),
        merge: counts(createRestoreCollections('merge',current,incoming,options)),
        overwrite: isCompleteBackup(incoming) ? counts(createRestoreCollections('overwrite',current,incoming,options)) : null
    });

    const sameSessionSet = (a,b) => {
        if (a.length !== b.length) return false;
        const byId = new Map(a.map(row => [String(row.id),canonical(row)]));
        return byId.size === a.length && new Set(b.map(row=>String(row.id))).size === b.length &&
            b.every(row => byId.get(String(row.id)) === canonical(row));
    };
    const containsSessionSet = (actual,expected) => {
        const byId = new Map(actual.map(row=>[String(row.id),canonical(row)]));
        return expected.every(row=>byId.get(String(row.id))===canonical(row));
    };
    const replaceComparedIndexedSessions = async ({openDB,storeName,expected,next,upsertOnly=false}) => {
        const db = await openDB();
        return new Promise((resolve,reject)=>{
            const tx = db.transaction(storeName,'readwrite'), store = tx.objectStore(storeName);
            let failure;
            const fail = error => {
                failure=error;
                try { tx.abort(); } catch (_) { reject(error); }
            };
            tx.oncomplete = () => resolve();
            tx.onerror = () => reject(failure || tx.error || new Error('无法写入聊天库'));
            tx.onabort = () => reject(failure || tx.error || new Error('聊天库写入已撤回'));
            const req = store.getAll();
            req.onsuccess = () => {
                try {
                    if (!sameSessionSet(req.result,expected)) throw new Error('恢复期间聊天库已有其他改动，请重试');
                    const oldById=new Map(req.result.map(row=>[String(row.id),canonical(row)]));
                    if (!upsertOnly) store.clear();
                    for (const row of next) {
                        if (!upsertOnly || oldById.get(String(row.id)) !== canonical(row)) store.put(row);
                    }
                } catch (error) { fail(error); }
            };
        });
    };
    const migrateLocalSessions = async ({storage,readSessions,replace,key='gemini_chat_sessions'}) => {
        const original = storage.getItem(key);
        if (!original) return { migrated:0, removed:false };
        const parsed = JSON.parse(original);
        const validation = validateBackupData({ sessions:parsed });
        if (!validation.ok) throw new Error(validation.errors[0]);
        const before = await readSessions();
        const intended = mergeSessions(before,validation.data.sessions);
        if (!sameSessionSet(before,intended)) await replace(before,intended,{upsertOnly:true});
        const after = await readSessions();
        if (!containsSessionSet(after,intended)) throw new Error('旧窗口未完整回读，旧副本已保留');
        if (storage.getItem(key)!==original) return { migrated:intended.length, removed:false };
        storage.removeItem(key);
        return { migrated:intended.length, removed:true };
    };

    const writeStorageBatch = (storage, entries, removeKeys=[], expectedStorage=null) => {
        const keys = [...new Set([...Object.keys(entries),...removeKeys])];
        const baseline = { ...(expectedStorage || {}) };
        for (const key of keys) if(!own(baseline,key)) baseline[key]=storage.getItem(key);
        const expected = {...baseline};
        const written = [];
        const target = Object.fromEntries(keys.map(key=>[key,removeKeys.includes(key)?null:entries[key]]));
        try {
            assertRestoreStorageSnapshot(storage,expected);
            for (const key of keys) {
                assertRestoreStorageSnapshot(storage,expected);
                if(expected[key]===target[key]) continue;
                if(target[key]===null)storage.removeItem(key);else storage.setItem(key,target[key]);
                written.push(key);
                expected[key]=target[key];
            }
            assertRestoreStorageSnapshot(storage,expected);
        } catch (error) {
            const failed=[];
            for (const key of written.reverse()) {
                try {
                    // Only undo this attempt's own write. Never restore over another tab's later value.
                    if(storage.getItem(key)!==target[key]) continue;
                    const old=baseline[key];
                    if(old===null)storage.removeItem(key);else storage.setItem(key,old);
                    if(storage.getItem(key)!==old) failed.push(key);
                } catch (_) { failed.push(key); }
            }
            if(failed.length) error.a4RollbackIncomplete=true;
            throw error;
        }
    };
    const commitLocalRestore = ({storage, entries, previousSessions, nextSessions, readSessions, replace, expectedStorage}) => {
        // Keep this read before the lock/IDB await; callers can specify the earlier planning snapshot.
        const planningSnapshot = {...captureRestoreStorage(storage,Object.keys(entries)),...expectedStorage};
        return withCollectionStorageLock(async()=>{
            let wrote=false;
            const changed=!sameSessionSet(previousSessions,nextSessions);
            try {
                assertRestoreStorageSnapshot(storage,planningSnapshot);
                if(changed){
                    const nextIds=new Set(nextSessions.map(row=>String(row.id)));
                    await replace(previousSessions,nextSessions,{upsertOnly:previousSessions.every(row=>nextIds.has(String(row.id)))});
                    wrote=true;
                    if(!sameSessionSet(await readSessions(),nextSessions))throw new Error('恢复后聊天库回读不一致');
                }
                writeStorageBatch(storage,entries,[],planningSnapshot);
                return {sessionsChanged:changed};
            } catch(error) {
                if(wrote){
                    try {
                        await replace(nextSessions,previousSessions);
                        if(!sameSessionSet(await readSessions(),previousSessions))error.a4RollbackIncomplete=true;
                    } catch (_) {error.a4RollbackIncomplete=true;}
                }
                throw error;
            }
        });
    };

    return {
        CURRENT_FORMAT, HEALTH_RESTORE_KEY, captureRestoreStorage, assertRestoreStorageSnapshot, withCollectionStorageLock,
        knownSessionCreatedAt, stampSessionCreation,
        readHealthRestoreVersions, validateBackupData, parseBackupText,
        createDeviceTransferPackage, createAutomaticBackupPackage, mergeSessions, mergeMemoryFiles, mergeLongTermMemories,
        mergeHealthRecords, getRestorableHealthChoices, createRestoreCollections, getRestoreImpact, replaceComparedIndexedSessions,
        migrateLocalSessions, writeStorageBatch, commitLocalRestore, sameSessionSet, newOrChangedSessions:(before,after)=>{
            const previous = new Map(before.map(row=>[String(row.id),canonical(row)]));
            return after.filter(row=>previous.get(String(row.id))!==canonical(row));
        }
    };
});
