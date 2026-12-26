(function (root, factory) {
    const api = factory();
    if (typeof module === 'object' && module.exports) module.exports = api;
    if (root) root.XingyueRecentLife = api;
})(typeof window !== 'undefined' ? window : globalThis, function () {
    'use strict';

    const textOf = value => String(value ?? '').trim();
    const DAY_MS = 24 * 60 * 60 * 1000;
    const DEFAULT_MAX_AGE_DAYS = 35;
    const DEFAULT_TOTAL_BUDGET = 2400;
    const DEFAULT_LOG_BUDGET = 1500;
    const DEFAULT_DIARY_BUDGET = 900;

// Shared by all three chat entry points. This ledger is read-side only, keyed by
    // the cloud row ID, not body text, title, local diary ID, or a manually maintained card.
    const CLOUD_MARK_PREFIX = 'xingyue_cloud_memory_mark_v1:';
    const DIARY_CACHE_KEY = 'xingyue_recent_life_diary_cache_v1';
    const MEMORY_MARK_EVENT = 'xingyue-cloud-memory-mark';
    const validRemovalStamp = value => (typeof value === 'string'
        && /^\d{4}-\d{2}-\d{2}(?:[Tt ]|$)/.test(value.trim()) && Number.isFinite(Date.parse(value.trim())))
        || (typeof value === 'number' && Number.isFinite(value) && value > 0);
    const removalStamp = row => {
        // The managed book writes this current marker; its audit history is not an active deletion.
        const managed = row?.metadata?.yunshufang_web_v1;
        if (managed && typeof managed === 'object' && Object.prototype.hasOwnProperty.call(managed, 'deletedAt'))
            return validRemovalStamp(managed.deletedAt) ? managed.deletedAt : null;
        const alternate = managed?.deleted_at;
        if (managed && typeof managed === 'object' && Object.prototype.hasOwnProperty.call(managed, 'deleted_at'))
            return validRemovalStamp(alternate) ? alternate : null;
        return [row?.deletedAt, row?.deleted_at, row?.metadata?.deletedAt, row?.metadata?.deleted_at].find(validRemovalStamp) ?? null;
    };
    const isRemoved = row => removalStamp(row) !== null;
    const cloudId = row => textOf(row?.id || row?.cloudEntryId);
    const keyFor = id => CLOUD_MARK_PREFIX + encodeURIComponent(textOf(id));
    let idSequence = 0;
    const liveMarks = new WeakMap();
    const markFrom = raw => {
        try {
            const mark = typeof raw === 'string' ? JSON.parse(raw) : raw;
            return ['removed', 'restored'].includes(mark?.state) && typeof mark?.stamp === 'string' && mark.stamp ? mark : null;
        } catch (_) { return null; }
    };
    const browserRoot = () => typeof window !== 'undefined' ? window : globalThis;
    const getStorage = () => {
        try { return browserRoot().localStorage; } catch (_) { return null; }
    };
    const readMark = (id, storage = getStorage()) => {
        if (!id || !storage) return null;
        try {
            const persisted = markFrom(storage.getItem(keyFor(id)));
            // On a temporary browser storage failure the process still remembers its own mark.
            return liveMarks.get(storage)?.get(keyFor(id)) || persisted;
        } catch (_) { return liveMarks.get(storage)?.get(keyFor(id)) || null; }
    };
    const knownStatus = (id, storage = getStorage()) => readMark(textOf(id), storage)?.state || '';
    const beginCloudObservation = (storage = getStorage()) => {
        const before = new Map();
        if (storage) {
            try {
                for (let i = 0; i < storage.length; i++) {
                    const key = storage.key(i);
                    if (key?.startsWith(CLOUD_MARK_PREFIX)) {
                        const mark = markFrom(storage.getItem(key));
                        if (mark) before.set(key, mark.stamp);
                    }
                }
            } catch (_) {}
            for (const [key, mark] of liveMarks.get(storage) || []) before.set(key, mark.stamp);
        }
        return { storage, before, startedAt: Date.now() };
    };
    const signalMark = () => {
        const root = browserRoot();
        if (typeof root.dispatchEvent !== 'function' || typeof root.Event !== 'function') return;
        // Avoid reading/rendering while a multi-row snapshot is still being folded.
        Promise.resolve().then(() => root.dispatchEvent(new root.Event(MEMORY_MARK_EVENT)));
    };
    const setMark = (id, state, storage) => {
        if (!id || !storage) return null;
        const current = readMark(id, storage);
        if (current?.state === state) return current;
        if (!current && state === 'restored') return null; // ordinary active rows need no durable metadata
        const mark = { state, stamp: Date.now().toString(36) + '-' + (++idSequence).toString(36) + '-' + Math.random().toString(36).slice(2, 9) };
        const key = keyFor(id);
        try {
            storage.setItem(key, JSON.stringify(mark));
            liveMarks.get(storage)?.delete(key);
        } catch (_) {
            let map = liveMarks.get(storage);
            if (!map) liveMarks.set(storage, map = new Map());
            map.set(key, mark);
        }
        signalMark();
        return mark;
    };
    const filterCloudRows = (rows, storage = getStorage()) => {
        const seen = new Set();
        const input = Array.isArray(rows) ? rows : [];
        const removed = new Set(input.filter(isRemoved).map(cloudId).filter(Boolean));
        return input.filter(row => {
            if (!row || isRemoved(row) || removed.has(cloudId(row))) return false;
            const id = cloudId(row);
            if (!id) return true;
            const mark = readMark(id, storage);
            if (mark?.state === 'removed' || (mark?.state === 'restored' && row.a6ReadStamp !== mark.stamp)) return false;
            if (seen.has(id)) return false;
            seen.add(id);
            return true;
        });
    };
    const observeCloudRows = (rows, options = {}) => {
        const ticket = options.ticket || beginCloudObservation(options.storage);
        const storage = ticket.storage;
        const currentRows = Array.isArray(rows) ? rows : [];
        const removed = new Set((Array.isArray(options.removedIds) ? options.removedIds : []).map(textOf).filter(Boolean));
        for (const row of currentRows) if (isRemoved(row) && cloudId(row)) removed.add(cloudId(row));
        const mayUse = id => {
            const mark = readMark(id, storage);
            return (mark?.stamp || undefined) === ticket.before.get(keyFor(id));
        };
        for (const id of removed) if (mayUse(id)) setMark(id, 'removed', storage);
        const observed = currentRows.flatMap(row => {
            if (!row || isRemoved(row)) return [];
            const id = cloudId(row);
            if (!id) return [row];
            if (removed.has(id) || !mayUse(id)) return [];
            const mark = readMark(id, storage);
            if (mark?.state === 'removed' && options.authoritative !== true) return [];
            const confirmed = mark?.state === 'removed' ? setMark(id, 'restored', storage) : mark;
            if (confirmed?.state === 'restored') {
                if (options.authoritative !== true && row.a6ReadStamp !== confirmed.stamp) return [];
                return [{ ...row, a6ReadStamp: confirmed.stamp }];
            }
            return [row];
        });
        return filterCloudRows(observed, storage);
    };
    const readDiaryCache = (storage = getStorage()) => {
        try {
            const saved = JSON.parse(storage?.getItem(DIARY_CACHE_KEY) || 'null');
            // A legacy cached tombstone is real negative evidence only until a newer explicit
            // observation exists; it must not undo a subsequent confirmed restoration.
            for (const row of Array.isArray(saved?.entries) ? saved.entries : []) {
                const id = cloudId(row);
                if (id && isRemoved(row) && !readMark(id, storage)) setMark(id, 'removed', storage);
            }
            const entries = filterCloudRows(saved?.entries, storage).slice(0, 24);
            return { entries, fetchedAt: entries.length ? saved.cachedAt || null : null, mode: entries.length ? 'cache' : 'none', error: '' };
        } catch (_) { return { entries: [], fetchedAt: null, mode: 'none', error: '' }; }
    };
    const saveDiaryCache = (entries, status, storage = getStorage()) => {
        const active = filterCloudRows(entries, storage).slice(0, 24);
        try { storage?.setItem(DIARY_CACHE_KEY, JSON.stringify({ cachedAt: status?.fetchedAt, sourceMode: status?.mode, entries: active })); }
        catch (_) {}
        return active;
    };
    const isCloudMarkStorageKey = key => key === null || (typeof key === 'string' && key.startsWith(CLOUD_MARK_PREFIX));
    const isRestoreStorageEvent = event => !!event?.key && isCloudMarkStorageKey(event.key) && markFrom(event.newValue)?.state === 'restored';

const filterLocalRows = (rows, storage = getStorage()) => (Array.isArray(rows) ? rows : []).filter(row => {
        if (!row || isRemoved(row)) return false;
        const id = textOf(row.cloudEntryId || row.metadata?.cloudEntryId || row.metadata?.cloud_entry_id);
        return !id || filterCloudRows([{ id, a6ReadStamp: row.a6ReadStamp }], storage).length > 0;
    });
    const formatStartupPrompt = (startup, limitActivity) => {
        if (!startup) return '';
        const active = startup.active || {};
        const fmt = e => (e.title || '(无标题)') + ' | 作者:' + e.author + ' | ' +
            new Date(e.created_at).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai' }) + '\n' + (e.content || '');
        const sections = [];
        for (const [shelf, title] of Object.entries({ contract: '关系契约', 'about-qiqi': '关于柒柒', covenant: '公约' })) {
            const entries = filterCloudRows(startup.anchors?.[shelf]);
            if (entries.length) sections.push('【固定锚点 · ' + title + '】\n' + entries.map(fmt).join('\n---\n'));
        }
        const board = filterCloudRows(active.board);
        const worklog = filterCloudRows(active.worklog);
        if (typeof limitActivity === 'function') {
            if (board.length) sections.push('【留言板 · 近 24 小时（' + board.length + ' 条）】\n' + limitActivity(board, fmt, 1600));
            if (worklog.length) sections.push('【工作日志 · 最近 ' + worklog.length + ' 条】\n' + limitActivity(worklog, fmt, 800));
        }
        return sections.length ? '\n\n' + sections.join('\n\n') : '';
    };

    const estimateTokens = value => {
        const text = textOf(value);
        const cjk = (text.match(/[\u3400-\u9fff\uf900-\ufaff]/g) || []).length;
        return Math.max(1, cjk + Math.ceil(Math.max(0, text.length - cjk) / 4));
    };

    const parseDate = value => {
        if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value;
        const raw = textOf(value).replace(/\s*\(已编辑\)\s*/g, '').trim();
        if (!raw) return null;
        // Product calendar is Asia/Shanghai. An unzoned COMPLETE legacy time
        // belongs to that calendar, not the device/process timezone. A date-only
        // value retains its original day. Never let Date.parse guess or roll over.
        const normalized = raw.replace(/^(\d{4})年(\d{1,2})月(\d{1,2})日/u, '$1-$2-$3').replace(/\//g, '-');
        const match = normalized.match(/^(\d{4})-(\d{1,2})-(\d{1,2})(?:[T ](\d{1,2}):(\d{2})(?::(\d{2})(?:\.(\d{1,9}))?)?)?(?:\s*(Z|UTC|GMT|[+-]\d{2}:?\d{2}))?$/iu);
        if (!match) return null;
        const [, y, mo, d, h, min, sec, fraction, zone] = match;
        const year = Number(y), month = Number(mo), day = Number(d);
        const hours = Number(h || 0), minutes = Number(min || 0), seconds = Number(sec || 0);
        const millis = Number(String(fraction || '').padEnd(3, '0').slice(0, 3));
        if (year < 1 || month < 1 || month > 12 || day < 1 || day > 31 || hours > 23 || minutes > 59 || seconds > 59
            || (h === undefined && zone)) return null;
        const calendar = new Date(0);
        calendar.setUTCFullYear(year, month - 1, day);
        calendar.setUTCHours(hours, minutes, seconds, millis);
        if (calendar.getUTCFullYear() !== year || calendar.getUTCMonth() !== month - 1 || calendar.getUTCDate() !== day) return null;
        let offsetMinutes = 8 * 60;
        if (zone) {
            if (/^(?:Z|UTC|GMT)$/iu.test(zone)) offsetMinutes = 0;
            else {
                const offsetHours = Number(zone.slice(1, 3)), offsetMins = Number(zone.slice(-2));
                if (offsetHours > 23 || offsetMins > 59) return null;
                offsetMinutes = (zone[0] === '-' ? -1 : 1) * (offsetHours * 60 + offsetMins);
            }
        }
        const parsed = new Date(calendar.getTime() - offsetMinutes * 60000);
        return Number.isNaN(parsed.getTime()) ? null : parsed;
    };

    const safeDateLabel = value => {
        const date = parseDate(value);
        if (!date) return textOf(value) ? '日期未知（原记录未能核对）' : '日期未标注';
        return new Intl.DateTimeFormat('zh-CN', {
            timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit'
        }).format(date);
    };

    // Only an in-process exact source-row reference can prove which legacy
    // row already entered recent-life. WeakMap does not persist/inject IDs,
    // fields or raw references into selection objects or external payloads.
    const localSourceByCandidate = new WeakMap();
    const normalizeLocalCandidates = memories => (Array.isArray(memories) ? memories : []).flatMap(item => {
        if (isRemoved(item)) return [];
        const type = textOf(item?.type).toLowerCase();
        const content = textOf(item?.content);
        if (!content || !['journal', 'diary'].includes(type)) return [];
        const metadata = item?.metadata && typeof item.metadata === 'object' ? item.metadata : {};
        const linked = textOf(item?.cloudEntryId || metadata.cloudEntryId || metadata.cloud_entry_id);
        if (linked && !filterCloudRows([{ id: linked, a6ReadStamp: item?.a6ReadStamp }]).length) return [];
        const kind = type === 'journal' ? 'window-log' : 'ethan-diary';
        const author = textOf(item?.author || metadata.author || (kind === 'window-log' ? 'Ethan & Qiqi' : ''));
        // 旧导入日记没有可靠作者字段，先留在资料库，不自动进入活跃近期生活层。
        if (kind === 'ethan-diary' && !/^ethan(?:\b|[._-])/i.test(author)) return [];
        const candidate = {
            id: textOf(item?.id || item?.name), kind, title: textOf(item?.title || item?.name), content,
            author, source: textOf(item?.source || 'host-formal'), date: item?.date,
            cloudEntryId: textOf(item?.cloudEntryId || metadata.cloudEntryId || metadata.cloud_entry_id),
            sessionId: textOf(item?.sessionId || metadata.sessionId), confirmation: 'formal-host'
        };
        localSourceByCandidate.set(candidate, item);
        return [candidate];
    });

    const normalizeCloudDiaryCandidates = entries => filterCloudRows(entries).flatMap(item => {
        const content = textOf(item?.content);
        const author = textOf(item?.author);
        if (!content || !/^ethan(?:\b|[._-])/i.test(author)) return [];
        const metadata = item?.metadata && typeof item.metadata === 'object' ? item.metadata : {};
        return [{
            id: textOf(item?.id), kind: 'ethan-diary', title: textOf(item?.title), content,
            author, source: textOf(item?.source || 'cloud-vault'), date: item?.created_at || item?.date,
            sessionId: textOf(metadata.sessionId || metadata.session_id), confirmation: 'ethan-authored', cloudEntryId: cloudId(item)
        }];
    });

    const chooseWithinBudget = (candidates, budget) => {
        const chosen = [];
        const seen = new Set();
        let usedTokens = 0;
        // 启动近期层只回答“最近发生了什么”：严格按时间倒序，不允许当前话题相关性把旧条目顶上来。
        const ranked = [...candidates].sort((left, right) => {
            const dateDiff = (parseDate(right.date)?.getTime() || 0) - (parseDate(left.date)?.getTime() || 0);
            return dateDiff || textOf(left.id).localeCompare(textOf(right.id), 'zh-CN');
        });
        for (const item of ranked) {
            const duplicateKey = item.cloudEntryId ? 'cloud:' + item.cloudEntryId
                : item.id ? 'independent:' + item.source + ':' + item.id
                    : 'unnumbered:' + item.source + ':' + textOf(item.date) + ':' + item.content.replace(/\s+/g, ' ').trim();
            if (seen.has(duplicateKey)) continue;
            const tokens = estimateTokens(`${item.title}\n${item.content}`) + 28;
            // 不为凑预算机械截断正文；放不下的整篇留在候选池，按需检索。
            if (tokens > budget || usedTokens + tokens > budget) continue;
            const selected = { ...item, estimatedTokens: tokens };
            const sourceRow = localSourceByCandidate.get(item);
            if (sourceRow) localSourceByCandidate.set(selected, sourceRow);
            chosen.push(selected);
            seen.add(duplicateKey);
            usedTokens += tokens;
        }
        return { chosen, usedTokens };
    };

    const formatItem = item => {
        if (item.kind === 'window-log') {
            const title = item.title ? `｜《${item.title}》` : '';
            return `【近期窗口日志｜记录时间：${safeDateLabel(item.date)}${title}｜${item.source}】\n${item.content}`;
        }
        const title = item.title ? `《${item.title}》\n` : '';
        return `【近期逸辰日记｜记录时间：${safeDateLabel(item.date)}｜${item.author}｜${item.source}】\n${title}${item.content}`;
    };

    // Consume one observed selected row for one identical input occurrence.
    // A name, matching body, guessed ID, copied selected object or outside-
    // budget record cannot prove this relation, so preserve it in the fallback.
    const excludeSelectedLegacyJournals = (journals, selected) => {
        const selectedRows = new Map();
        for (const item of Array.isArray(selected) ? selected : []) {
            const sourceRow = item && typeof item === 'object' ? localSourceByCandidate.get(item) : null;
            if (sourceRow) selectedRows.set(sourceRow, (selectedRows.get(sourceRow) || 0) + 1);
        }
        return (Array.isArray(journals) ? journals : []).filter(journal => {
            const count = selectedRows.get(journal) || 0;
            if (!count) return true;
            selectedRows.set(journal, count - 1);
            return false;
        });
    };

    const selectRecentLife = (options = {}) => {
        const now = options.now instanceof Date ? options.now : new Date(options.now || Date.now());
        const nowMs = now.getTime();
        const maxAgeDays = Math.max(1, Number(options.maxAgeDays) || DEFAULT_MAX_AGE_DAYS);
        const totalBudget = Math.max(512, Number(options.totalTokenBudget) || DEFAULT_TOTAL_BUDGET);
        const requestedLogBudget = Math.max(256, Number(options.logTokenBudget) || DEFAULT_LOG_BUDGET);
        const logBudget = Math.min(totalBudget, requestedLogBudget);
        const diaryBudget = Math.min(totalBudget - Math.min(logBudget, totalBudget - 256), Math.max(256, Number(options.diaryTokenBudget) || DEFAULT_DIARY_BUDGET));
        const currentSessionId = textOf(options.currentSessionId);
        const cloud = normalizeCloudDiaryCandidates(options.cloudDiaries);
        const confirmedCloudIds = new Set(cloud.map(item => item.cloudEntryId).filter(Boolean));
        const candidates = [
            ...normalizeLocalCandidates(options.localMemories).filter(item => !item.cloudEntryId || !confirmedCloudIds.has(item.cloudEntryId)),
            ...cloud
        ].filter(item => {
            if (currentSessionId && item.sessionId && item.sessionId === currentSessionId) return false;
            const date = parseDate(item.date);
            return date && date.getTime() <= nowMs + DAY_MS && nowMs - date.getTime() <= maxAgeDays * DAY_MS;
        });

        const logs = chooseWithinBudget(candidates.filter(item => item.kind === 'window-log'), logBudget);
        const diaries = chooseWithinBudget(candidates.filter(item => item.kind === 'ethan-diary'), diaryBudget);
        const selected = [...logs.chosen, ...diaries.chosen].sort((left, right) =>
            (parseDate(right.date)?.getTime() || 0) - (parseDate(left.date)?.getTime() || 0));
        const usedTokens = logs.usedTokens + diaries.usedTokens;
        return {
            text: selected.length
                ? `【近期生活层 · 按时间取最新 · 非全量】\n以下内容用于接回近期共同生活与我的近期自我状态；它不是完整资料库，也不代表上一窗口的具体话题需要在这里继续。\n各条标题的记录时间不是事件发生时间；正文事件日期优先，旧状态后续未说明就保持未知。\n云端日记来源：${textOf(options.cloudDiarySourceLabel) || '未提供'}。\n\n${selected.map(formatItem).join('\n\n')}`
                : '',
            selected,
            usedTokens,
            candidateCount: candidates.length,
            budgets: { total: totalBudget, logs: logBudget, diaries: diaryBudget },
            sourceStatus: options.cloudDiarySourceStatus || null,
            selectionRule: 'strict-recency-separated-budgets-no-truncation'
        };
    };

    return Object.freeze({
        estimateTokens, parseDate, normalizeLocalCandidates, normalizeCloudDiaryCandidates, selectRecentLife, excludeSelectedLegacyJournals,
        isRemoved, removalStamp, knownStatus, beginCloudObservation, observeCloudRows, filterCloudRows,
        readDiaryCache, saveDiaryCache, filterLocalRows, formatStartupPrompt, isCloudMarkStorageKey, isRestoreStorageEvent, CLOUD_MARK_PREFIX, MEMORY_MARK_EVENT
    });
});
