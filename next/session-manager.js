(function () {
    const cloneMessage = (message) => ({
        ...message,
        attachments: Array.isArray(message?.attachments) ? message.attachments.map(item => ({ ...item })) : message?.attachments,
        toolContexts: Array.isArray(message?.toolContexts) ? message.toolContexts.map(item => ({ ...item })) : message?.toolContexts,
        variants: Array.isArray(message?.variants)
            ? message.variants.map(variant => ({
                ...variant,
                futureMessages: Array.isArray(variant?.futureMessages)
                    ? variant.futureMessages.map(item => ({ ...item }))
                    : variant?.futureMessages
            }))
            : message?.variants
    });

    const createSessionId = () => `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const toTimestamp = (value, fallback = Date.now()) => {
        const numeric = Number(value);
        if (Number.isFinite(numeric) && numeric > 0) return numeric;
        const parsed = Date.parse(String(value || ''));
        return Number.isFinite(parsed) ? parsed : fallback;
    };

    const titleFromMessages = (messages, fallback = '新对话') => {
        const first = Array.isArray(messages) ? messages.find(message => message?.role === 'user') : null;
        const visibleText = first && Object.prototype.hasOwnProperty.call(first, 'displayContent') ? first.displayContent : first?.content;
        return visibleText
            ?.slice(0, 20)
            .replace(/!\[.*?\]\(.*?\)/g, '[图片]')
            .trim() || fallback;
    };

    const validSessionTime = value => {
        const numeric = Number(value);
        if (Number.isFinite(numeric) && numeric > 0) return numeric;
        const parsed = Date.parse(String(value || ''));
        return Number.isFinite(parsed) ? parsed : null;
    };

    // 已有窗口的标题与创建时间不随后台保底快照、回复完成快照重置。
    // 新窗口尚无已知元数据时，用生成 ID 的时间作为稳定创建时间。
    const preserveSessionMetadata = (session, known = null) => {
        const result = { ...(session || {}) };
        const incomingTitle = String(result.title || '').trim();
        const knownTitle = String(known?.title || '').trim();
        if ((!incomingTitle || incomingTitle === '新对话') && knownTitle && knownTitle !== '新对话') {
            result.title = knownTitle;
        }
        const incomingCreated = validSessionTime(result.createdAt);
        const knownCreated = validSessionTime(known?.createdAt);
        const idCreated = validSessionTime(String(result.id || '').match(/^\d{13}(?=-|$)/)?.[0]);
        result.createdAt = knownCreated && (!incomingCreated || knownCreated < incomingCreated)
            ? knownCreated
            : incomingCreated || idCreated || validSessionTime(result.timestamp) || Date.now();
        return result;
    };

    const normalizeSession = (session) => ({
        ...session,
        id: String(session?.id || createSessionId()),
        title: String(session?.title || titleFromMessages(session?.messages)).trim() || '新对话',
        messages: Array.isArray(session?.messages) ? session.messages.map(cloneMessage) : [],
        timestamp: toTimestamp(session?.timestamp),
        createdAt: toTimestamp(session?.createdAt, toTimestamp(session?.timestamp))
    });

    const upsertSessionList = (sessions, incoming) => {
        const byId = new Map();
        (Array.isArray(sessions) ? sessions : []).forEach(session => {
            const normalized = normalizeSession(session);
            byId.set(normalized.id, normalized);
        });
        if (incoming) {
            const normalized = normalizeSession(incoming);
            byId.set(normalized.id, normalized);
        }
        return [...byId.values()].sort((a, b) => b.timestamp - a.timestamp);
    };

    const removeSession = (sessions, sessionId) =>
        (Array.isArray(sessions) ? sessions : []).filter(session => String(session.id) !== String(sessionId));

    const filterSessionsByView = (sessions, { desktop = false, view = 'active' } = {}) => {
        const values = Array.isArray(sessions) ? sessions : [];
        if (desktop && view === 'archived') return values.filter(session => session?.archived === true);
        return values.filter(session => session?.archived !== true);
    };

    const summarizeSessionForArchive = (session) => {
        const messages = Array.isArray(session?.messages) ? session.messages : [];
        const attachmentCount = messages.reduce((total, message) => total
            + (Array.isArray(message?.attachments) ? message.attachments.length : 0), 0);
        return {
            id: String(session?.id || ''),
            title: String(session?.title || '未命名对话'),
            messageCount: Number.isFinite(Number(session?.messageCount)) ? Number(session.messageCount) : messages.length,
            attachmentCount: Number.isFinite(Number(session?.attachmentCount)) ? Number(session.attachmentCount) : attachmentCount,
            timestamp: toTimestamp(session?.timestamp, toTimestamp(session?.createdAt))
        };
    };

    const stripHostSessionMetadata = (session) => {
        const { hostRevision, hostSavedAt, syncSource, ...localSession } = session && typeof session === 'object' ? session : {};
        return localSession;
    };

    const syncImageText = message => {
        const raw = String(message?.content || '');
        const content = raw
            .replace(/!\[[^\]]*\]\(data:image\/[a-z0-9.+-]+;base64,[a-z0-9+/_=\r\n-]+\)/gi, '【图片】')
            .replace(/data:image\/[a-z0-9.+-]+;base64,[a-z0-9+/_=\r\n-]+/gi, '【图片】');
        return Array.isArray(message?.attachments) && message.attachments.length > 0 && !content.includes('【图片】')
            ? `${content.trimEnd()}${content.trim() ? '\n\n' : ''}【图片】`
            : content;
    };

    const syncMessageKey = message => {
        const role = String(message?.role || '').toLowerCase();
        return JSON.stringify({
            role: role === 'model' ? 'assistant' : role,
            content: syncImageText(message)
        });
    };

    const stableValue = value => {
      if(Array.isArray(value))return value.map(stableValue);
      if(value && typeof value==='object')return Object.fromEntries(Object.keys(value).sort().map(key=>[key,stableValue(value[key])]));
      return value;
    };
    const messageEquals=(a,b)=>JSON.stringify(stableValue(a))===JSON.stringify(stableValue(b));
    const visibleText = value => typeof value === 'string' && value.length > 0 ? value : '';
    const present = value => value !== undefined && value !== null;
    const assistant = m => ['model', 'assistant'].includes(m?.role);
    const integerTime = value => Number.isSafeInteger(Number(value)) && Number(value) > 0 ? Number(value) : null;
    const sameOriginalTime = (a,b) => {
      const x = integerTime(a?.timestampRaw), y = integerTime(b?.timestampRaw);
      if (x !== null || y !== null) return x !== null && x === y;
      const t = a?.timestamp;
      return typeof t === 'string' && /^\d{4}[-/]\d{1,2}[-/]\d{1,2}[ T]/.test(t) && t === b?.timestamp;
    };
    const ordinaryUser = m => m?.role === 'user';
    const sameReplyIdentity = (a,b) => (assistant(a) && assistant(b) || ordinaryUser(a) && ordinaryUser(b))
      && a.role === b.role && typeof a.content === 'string' && a.content === b.content
      && (present(a.id) === present(b.id)) && (!present(a.id) || String(a.id) === String(b.id))
      && sameOriginalTime(a,b) && messageEquals(a.editedAt,b.editedAt) && messageEquals(a.resentAt,b.resentAt);
    const variantFields = new Set(['content','reasoningContent','displayContent','timestamp','timestampRaw','modelName','editedAt','resentAt','versionLabel']);
    const validVisibleVariant = v => v && typeof v === 'object' && !Array.isArray(v) && typeof v.content === 'string'
      && Object.keys(v).every(k => variantFields.has(k) && (v[k] == null || typeof v[k] === 'string'
        || typeof v[k] === 'number' && Number.isFinite(v[k])));
    const selectedIndex = m => m.currentVariantIndex == null ? 0 : m.currentVariantIndex;
    const validVisibleVariants = m => {
      const rows = m.variants == null ? [] : m.variants;
      const i = selectedIndex(m);
      if (!Array.isArray(rows) || !Number.isInteger(i) || i < 0 || i >= Math.max(1,rows.length)) return null;
      if (rows.length && (!rows.every(validVisibleVariant) || rows[i].content !== m.content)) return null;
      if (rows.length && visibleText(m.reasoningContent) && visibleText(rows[i].reasoningContent)
          && m.reasoningContent !== rows[i].reasoningContent) return null;
      return rows;
    };
    const mergeMissingVisibleText = (a,b) => {
      if ((present(a) && typeof a !== 'string') || (present(b) && typeof b !== 'string')) return { safe:false };
      const left=visibleText(a),right=visibleText(b);
      if (left && right && left !== right) return { safe:false };
      return { safe:true, value:left || right || a, richer:!left && Boolean(right) };
    };
    const copyMissingVisible = (a,b) => {
      const merged=mergeMissingVisibleText(a.reasoningContent,b.reasoningContent);
      if(!merged.safe)return null;
      const result={...a};
      if(merged.richer)result.reasoningContent=merged.value;
      return result;
    };
    // The old tail omitted these exact createUserMessage defaults. Keep the
    // current host representation; explicit different display text, nonempty
    // tool contexts, edits/variants and any other field remain evidence.
    const canonicalUserDefaults = m => {
      const rest={...m};
      if(rest.sourceLayer==='user')delete rest.sourceLayer;
      if(typeof rest.content==='string' && rest.displayContent===rest.content)delete rest.displayContent;
      if(Array.isArray(rest.toolContexts)&&rest.toolContexts.length===0)delete rest.toolContexts;
      // An empty local attachment list is the same as the sanitized old row.
      // Never treat an actual attachment or a nonempty tool context as a default.
      if(Array.isArray(rest.attachments)&&rest.attachments.length===0)delete rest.attachments;
      return rest;
    };
    const compactReplyKeys = new Set(['role','content','id','timestamp','timestampRaw','modelName','editedAt','resentAt','currentVariantIndex','displayContent','reasoningContent','variants']);
    const isCompactReply = m => assistant(m) && Object.keys(m).every(k=>m[k]===undefined||compactReplyKeys.has(k));
    const hasToolField = (m,key) => m[key] !== undefined;
    const toolKeys=['toolCalls','toolCallSummary'];
    const noToolFields = m => toolKeys.every(k=>!hasToolField(m,k));
    const hasProvenStoredTools = m => {
      // Preserve only an already-persisted, display-side log. An explicit empty
      // value, partial conflicting evidence, or arbitrary tool payload is not
      // treated as a historical omission. No tool call is replayed by this proof.
      const calls=m.toolCalls,summary=m.toolCallSummary;
      return (calls===undefined || Array.isArray(calls)&&calls.length>0
          && calls.every(x=>x&&typeof x==='object'&&!Array.isArray(x)&&typeof x.name==='string'&&x.name.trim()))
        && (summary===undefined || typeof summary==='string'&&summary.trim())
        && (calls!==undefined||summary!==undefined);
    };
    const matchingToolEvidence = (host,incoming) => {
      if(toolKeys.every(k=>messageEquals(host[k],incoming[k])))return {};
      // Both fields were absent from the exact old projection. Require the
      // entire missing side to have that compact shape and the rich record to
      // carry valid stored display logs. Never union independent/partial logs.
      if(noToolFields(host)&&isCompactReply(host)&&hasProvenStoredTools(incoming))
        return Object.fromEntries(toolKeys.filter(k=>hasToolField(incoming,k)).map(k=>[k,incoming[k]]));
      if(noToolFields(incoming)&&isCompactReply(incoming)&&hasProvenStoredTools(host))return {};
      return null;
    };
    const withoutVisible = m => {
      const {reasoningContent,variants,currentVariantIndex,toolCalls,toolCallSummary,...rest}=m;
      // Older tail code omitted displayContent when identical to content. This
      // equivalence is narrowly defined, not an ignore-list for other metadata.
      if(rest.displayContent===rest.content)delete rest.displayContent;
      return rest;
    };
    const mergeVisibleReply = (host,incoming,{unique=true}={}) => {
      if (messageEquals(host,incoming)) return host;
      if (!unique || !sameReplyIdentity(host,incoming)) return null;
      if (ordinaryUser(host)) return messageEquals(canonicalUserDefaults(host),canonicalUserDefaults(incoming)) ? host : null;
      const tools=matchingToolEvidence(host,incoming);
      if (!tools || !messageEquals(withoutVisible(host),withoutVisible(incoming))) return null;
      const a=validVisibleVariants(host), b=validVisibleVariants(incoming);
      if(!a || !b || selectedIndex(host)!==selectedIndex(incoming))return null;
      const leftReason=mergeMissingVisibleText(host.reasoningContent,incoming.reasoningContent);
      if(!leftReason.safe)return null;
      const result=copyMissingVisible(host,incoming);
      if (!result) return null;
      Object.assign(result,tools);
      if (a.length && b.length) {
        if(a.length!==b.length)return null;
        const variants=[];
        for(let i=0;i<a.length;i++){
          const {reasoningContent: ar,...av}=a[i],{reasoningContent: br,...bv}=b[i];
          if(!messageEquals(av,bv))return null;
          const v=copyMissingVisible(a[i],b[i]);if(!v)return null;variants.push(v);
        }
        result.variants=variants;
      } else if(a.length!==b.length) {
        const rich=a.length?a:b;
        if(rich.length!==1 || selectedIndex(host)!==0)return null;
        // The legacy short row can prove a singleton only if its selected version
        // is the same body, identity/time/edits wherever the variant supplies them.
        const v=rich[0],other=a.length?incoming:host;
        for(const key of ['timestampRaw','timestamp','modelName','editedAt','resentAt','displayContent']){
          if(present(v[key]) && present(other[key]) && !messageEquals(v[key],other[key]))return null;
        }
        // Do not infer a branch label or a nonzero selection from a short row;
        // a singleton label is still preserved from the real rich record.
        if(!a.length)result.variants=[{...v}];
      }
      const selected=result.variants?.[selectedIndex(host)];
      if(selected){
        const reasoning=mergeMissingVisibleText(result.reasoningContent,selected.reasoningContent);
        if(!reasoning.safe)return null;
        if(reasoning.richer)result.reasoningContent=reasoning.value;
        const v=copyMissingVisible(selected,result);
        if(!v)return null;
        result.variants=result.variants.map((row,i)=>i===selectedIndex(host)?v:row);
      }
      if (!present(result.currentVariantIndex) && present(incoming.currentVariantIndex)) result.currentVariantIndex=incoming.currentVariantIndex;
      return result;
    };
    const uniqueReplyAt = (rows,index) => {
      const m=rows[index];
      if(present(m?.id)) return rows.filter(row=>present(row?.id)&&String(row.id)===String(m.id)).length===1;
      return rows.filter(row=>sameReplyIdentity(m,row)).length===1;
    };

    const sameLocalSyncRow = (hostRows,localRows,i) => {
        const a=hostRows[i],b=localRows[i];
        if(syncMessageKey(a)!==syncMessageKey(b))return false;
        // Preserve existing local-image behavior by comparing the marker
        // projection only. The local raw attachments stay local.
        let local=b;
        if(ordinaryUser(b)&&Array.isArray(b.attachments)&&b.attachments.some(item=>item?.dataUrl)
            && String(a?.content||'').includes('【图片】')&&syncImageText(a)===syncImageText(b)){
            local={...b,content:syncImageText(b)};
            delete local.attachments;
        }
        return Boolean(mergeVisibleReply(a,local,{unique:uniqueReplyAt(hostRows,i)&&uniqueReplyAt(localRows,i)}));
    };

    // 启动时不能只相信“队列为空”。如果手机本地内容比主机长，说明曾经有消息
    // 没有成功入队；此时必须保留手机内容并先补传，不能直接采用较旧主机基线。
    const compareSessionSequence = (hostSession, localSession) => {
        const hostMessages = Array.isArray(hostSession?.messages) ? hostSession.messages : [];
        const localMessages = Array.isArray(localSession?.messages) ? localSession.messages : [];
        if (!hostSession) return localMessages.length ? 'local-only' : 'same';
        let common = 0;
        while (common < hostMessages.length && common < localMessages.length
            && sameLocalSyncRow(hostMessages,localMessages,common)) common += 1;
        if (common === hostMessages.length && common === localMessages.length) return 'same';
        if (common === hostMessages.length) return 'local-extension';
        if (common === localMessages.length) return 'host-extension';
        return 'diverged';
    };

    // A local cache is not disposable merely because its queue is empty.
    // Keep all known real metadata forks; use the 10's strict compatible
    // message relation for original times, visible reasoning, and tools.
    const classifyLocalReadback = (host, local, baseRevision = null) => {
        if (!local) return 'same';
        if (!host) {
            const title = String(local.title || '').trim();
            return local.messages?.length || (title && title !== '新对话') ? 'local-only' : 'same';
        }
        const title = row => String(row?.title || '').trim();
        const realTitle = row => title(row) && title(row) !== '新对话';
        if (Boolean(host.archived) !== Boolean(local.archived)
            || (realTitle(host) && realTitle(local) && title(host) !== title(local))) return 'diverged';
        const created = row => {
            if (row?.createdAt == null || row.createdAt === '') return null;
            const value = Number.isFinite(Number(row.createdAt)) ? Number(row.createdAt) : Date.parse(row.createdAt);
            return Number.isFinite(value) && value > 0 ? value : null;
        };
        const h = created(host), l = created(local);
        if (h !== null && l !== null && h !== l) return 'diverged';
        const relation = compareSessionSequence(host, local);
        // A local shorter branch while the very same known host version is
        // still current may be a local deletion, not a stale host prefix.
        if (relation === 'host-extension' && baseRevision && baseRevision === host.hostRevision) return 'diverged';
        return relation;
    };

    // 主机按用户选择只保存【图片】；同一设备重新读主机基线时，不能让占位
    // 反向覆盖它本地的原图。只在消息 ID、角色和去图后的正文全部相同时回填。
    const preserveLocalImagesInHostSession = (hostSession, localSession) => {
        const localMessages = Array.isArray(localSession?.messages) ? localSession.messages : [];
        if (String(hostSession?.id || '') !== String(localSession?.id || '') || !localMessages.length) return hostSession;
        const localById = new Map(localMessages.filter(message => message?.id).map(message => [String(message.id), message]));
        return {
            ...hostSession,
            messages: (Array.isArray(hostSession?.messages) ? hostSession.messages : []).map((originalHostMessage, index) => {
                const positionalLocal=localMessages[index];
                const filled=positionalLocal && mergeVisibleReply(originalHostMessage,positionalLocal,{
                    unique:uniqueReplyAt(hostSession.messages,index)&&uniqueReplyAt(localMessages,index)
                });
                // Preserve only proven missing user-visible reply information;
                // never replace an existing authoritative nonempty value.
                const hostMessage=filled||originalHostMessage;
                const localMessage = hostMessage?.id ? localById.get(String(hostMessage.id)) : localMessages[index];
                if (!localMessage || String(hostMessage?.role) !== String(localMessage?.role)) return hostMessage;
                if (hostMessage?.id && String(hostMessage.id) !== String(localMessage.id || '')) return hostMessage;
                const hasLocalImage = (Array.isArray(localMessage.attachments) && localMessage.attachments.some(item => item?.dataUrl))
                    || /data:image\//i.test(String(localMessage.content || ''));
                if (!hasLocalImage || !String(hostMessage?.content || '').includes('【图片】')
                    || syncImageText(hostMessage) !== syncImageText(localMessage)) return hostMessage;
                const restored = cloneMessage(hostMessage);
                restored.content = localMessage.content;
                if (Object.prototype.hasOwnProperty.call(localMessage, 'displayContent')) restored.displayContent = localMessage.displayContent;
                else delete restored.displayContent;
                restored.attachments = Array.isArray(localMessage.attachments) ? localMessage.attachments.map(item => ({ ...item })) : [];
                return restored;
            })
        };
    };

    const mergeAssistantTurnSegments = segments => (Array.isArray(segments) ? segments : [segments])
        .map(value => String(value || '').trim())
        .filter(Boolean)
        .join('\n\n');

    // 流式 chunk 只是同一回复的传输状态；完成时提交到当前版本，不制造后台 A/B 回复。
    const commitStreamedMessageVariant = (message, variantIndex, finalContent, finalReasoningContent, timestamp) => {
        const nextMessage = cloneMessage(message || {});
        const variants = Array.isArray(nextMessage.variants) && nextMessage.variants.length
            ? nextMessage.variants
            : [{
                content: nextMessage.content || '',
                reasoningContent: nextMessage.reasoningContent || '',
                modelName: nextMessage.modelName,
                timestamp: nextMessage.timestamp
            }];
        const targetIndex = Number.isInteger(variantIndex) && variantIndex >= 0 && variantIndex < variants.length
            ? variantIndex
            : Math.max(0, variants.length - 1);
        const streamedVariant = variants[targetIndex] || {};
        variants[targetIndex] = {
            ...streamedVariant,
            content: String(finalContent || ''),
            reasoningContent: finalReasoningContent || '',
            timestamp: timestamp || streamedVariant.timestamp || nextMessage.timestamp
        };
        const selected = variants[targetIndex];
        nextMessage.variants = variants;
        nextMessage.currentVariantIndex = targetIndex;
        nextMessage.content = selected.content || '';
        nextMessage.reasoningContent = selected.reasoningContent || '';
        nextMessage.modelName = selected.modelName || nextMessage.modelName;
        nextMessage.timestamp = selected.timestamp || nextMessage.timestamp;
        return nextMessage;
    };

    const switchMessageVariant = (messages, messageIndex, direction) => {
        const nextMessages = (Array.isArray(messages) ? messages : []).map(cloneMessage);
        const message = nextMessages[messageIndex];
        if (!message || !Array.isArray(message.variants) || message.variants.length < 2) return nextMessages;
        const currentIndex = Number.isInteger(message.currentVariantIndex) ? message.currentVariantIndex : 0;
        const nextIndex = currentIndex + direction;
        if (nextIndex < 0 || nextIndex >= message.variants.length) return nextMessages;

        if (message.role === 'user') {
            message.variants[currentIndex] = {
                ...message.variants[currentIndex],
                futureMessages: nextMessages.slice(messageIndex + 1).map(cloneMessage)
            };
        }

        const variant = message.variants[nextIndex];
        message.currentVariantIndex = nextIndex;
        message.content = variant.content || '';
        message.displayContent = Object.prototype.hasOwnProperty.call(variant, 'displayContent') ? variant.displayContent : message.content;
        if (Array.isArray(variant.attachments)) message.attachments = variant.attachments.map(item => ({ ...item }));
        if (Array.isArray(variant.toolContexts)) message.toolContexts = variant.toolContexts.map(item => ({ ...item }));
        message.reasoningContent = variant.reasoningContent || '';
        message.modelName = variant.modelName || message.modelName;
        // A restored branch owns its time. Never borrow another version's raw clock.
        message.timestamp = variant.timestamp;
        message.timestampRaw = variant.timestampRaw;
        message.editedAt = variant.editedAt;
        message.resentAt = variant.resentAt;
        nextMessages[messageIndex] = message;

        if (message.role === 'user') {
            return [...nextMessages.slice(0, messageIndex + 1), ...(variant.futureMessages || []).map(cloneMessage)];
        }
        return nextMessages;
    };

    const editAssistantMessage = (messages, messageIndex, content, timestamp) => {
        const nextMessages = (Array.isArray(messages) ? messages : []).map(cloneMessage);
        const message = nextMessages[messageIndex];
        if (!message) return nextMessages;
        const variants = Array.isArray(message.variants) && message.variants.length
            ? message.variants
            : [{
                content: message.content || '',
                reasoningContent: message.reasoningContent || '',
                modelName: message.modelName,
                timestamp: message.timestamp
            }];
        const currentIndex = Number.isInteger(message.currentVariantIndex) ? message.currentVariantIndex : 0;
        variants[currentIndex] = {
            ...variants[currentIndex], content, displayContent: content,
            timestamp: message.timestamp, timestampRaw: message.timestampRaw, editedAt: timestamp
        };
        nextMessages[messageIndex] = { ...message, content, displayContent: content, editedAt: timestamp, variants, currentVariantIndex: currentIndex };
        return nextMessages;
    };

    const prepareUserMessageEdit = (messages, messageIndex, content, timestamp) => {
        const nextMessages = (Array.isArray(messages) ? messages : []).map(cloneMessage);
        const message = nextMessages[messageIndex];
        if (!message) return { messages: nextMessages, variantIndex: -1 };

        const variants = Array.isArray(message.variants) && message.variants.length
            ? message.variants
            : [{ content: message.content, timestamp: message.timestamp, futureMessages: [] }];
        const currentIndex = Number.isInteger(message.currentVariantIndex) ? message.currentVariantIndex : 0;
        variants[currentIndex] = {
            ...variants[currentIndex],
            timestamp: message.timestamp, timestampRaw: message.timestampRaw,
            editedAt: message.editedAt, resentAt: message.resentAt,
            displayContent: Object.prototype.hasOwnProperty.call(message, 'displayContent') ? message.displayContent : message.content,
            attachments: Array.isArray(message.attachments) ? message.attachments.map(item => ({ ...item })) : [],
            toolContexts: Array.isArray(message.toolContexts) ? message.toolContexts.map(item => ({ ...item })) : [],
            futureMessages: nextMessages.slice(messageIndex + 1).map(cloneMessage)
        };
        const variantIndex = variants.length;
        variants.push({
            content,
            displayContent: content,
            timestamp: message.timestamp, timestampRaw: message.timestampRaw,
            editedAt: timestamp, resentAt: timestamp,
            attachments: Array.isArray(message.attachments) ? message.attachments.map(item => ({ ...item })) : [],
            toolContexts: [],
            futureMessages: []
        });
        nextMessages[messageIndex] = {
            ...message,
            content,
            displayContent: content,
            toolContexts: [],
            editedAt: timestamp, resentAt: timestamp,
            variants,
            currentVariantIndex: variantIndex
        };
        return { messages: nextMessages.slice(0, messageIndex + 1), variantIndex };
    };

    window.XingyueSessions = {
        createSessionId,
        titleFromMessages,
        normalizeSession,
        preserveSessionMetadata,
        upsertSessionList,
        removeSession,
        filterSessionsByView,
        summarizeSessionForArchive,
        stripHostSessionMetadata,
        compareSessionSequence,
        classifyLocalReadback,
        preserveLocalImagesInHostSession,
        mergeAssistantTurnSegments,
        commitStreamedMessageVariant,
        switchMessageVariant,
        editAssistantMessage,
        prepareUserMessageEdit
    };
})();


/* A7-04: local unsent TEXT only. No chat ledger, queue, model or attachment storage.
   Separate document-owned branches + exact revision retirement avoid shared-map races.
   Explicit clear/deletion/submission decisions are recoverable independently of React. */
(function initXingyueTextDrafts(global) {
    'use strict';
    const PREFIX = 'xingyue_unsent_text_v2:';
    const LEGACY = 'xingyue_window_drafts_v1';
    const META = PREFIX + 'tab-view';
    const PENDING_FALLBACK = PREFIX + 'tab-pending';
    const enc = value => encodeURIComponent(String(value ?? ''));
    const id = () => global.crypto?.randomUUID?.() || (Date.now().toString(36)+'-'+Math.random().toString(36).slice(2)+'-'+Math.random().toString(36).slice(2));
    const asObject = (raw, fallback) => { try { const value=JSON.parse(raw); return value && typeof value==='object' ? value : fallback; } catch (_) { return fallback; } };
    const storageOrNull = name => { try { return global[name] || null; } catch (_) { return null; } };
    const recordKey=(windowId,owner)=>PREFIX+'draft:'+enc(windowId)+':'+owner;
    const submissionKey=token=>PREFIX+'submit:'+token;
    const epochKey=windowId=>PREFIX+'epoch:'+enc(windowId);
    const markerKey=windowId=>PREFIX+'action:'+enc(windowId);
    const retiredKey=rec=>PREFIX+'retired:'+enc(rec.key)+':'+enc(rec.revision);
    const isRecord = x => x && x.v===2 && typeof x.key==='string' && typeof x.window==='string' && typeof x.text==='string' && typeof x.revision==='string' && typeof x.epoch==='string'
        && (x.key.startsWith(PREFIX+'draft:') || x.key.startsWith(PREFIX+'submit:')) && (x.kind==='draft'||x.kind==='submission');
    function createController({local=storageOrNull('localStorage'),tab=storageOrNull('sessionStorage'),now=()=>Date.now(),makeId=id}={}) {
        const owner=makeId();
        const view=new Map(), localRecords=new Map(), retired=new Set(), epochs=new Map(), markers=new Map(), versions=new Map(), opened=new Set(), pendingLookup=new Map(), boundEpochs=new Map();
        let warning = local ? '' : '本机草稿存储不可用；当前标签内可继续输入，请在关闭前复制草稿。';
        const get=(store,k)=>{try{return store?.getItem(k)||null}catch(_){return null}};
        const tabGet=k=>get(tab,k);
        const tabSet=(k,v)=>{try{if(v===null)tab?.removeItem(k);else tab?.setItem(k,v)}catch(_){}};
        const write=(key,value)=>{
            if(!local){warning='本机草稿存储不可用；关闭前请复制当前未发文字。';return false}
            try{local.setItem(key,JSON.stringify(value));return true}
            catch(_){warning='本机草稿保存受限；当前标签内仍可编辑和发送，关闭前请复制未发文字。';return false}
        };
        const read=key=>asObject(get(local,key),null);
        const epoch=windowId=>{const stored=read(epochKey(windowId));return typeof stored?.token==='string'?stored.token:(epochs.get(windowId)||'')};
        const marker=windowId=>{const stored=read(markerKey(windowId));return typeof stored?.token==='string'?stored.token:(markers.get(windowId)||'')};
        const putRecord=record=>{localRecords.set(record.key,record);const saved=write(record.key,record);record.persisted=saved;return saved};
        // A submitted first turn has the exact eventual session ID even if
        // its input came from the initial anonymous composer. Old v2 records
        // can have window='' but a valid sessionId; never route those to blank.
        const recordWindow=record=>record.kind==='submission'?String(record.sessionId??''):record.window;
        const valid=record=>{
            if(!isRecord(record)||record.epoch!==epoch(record.window)||retired.has(record.key+'|'+record.revision)||read(retiredKey(record)))return false;
            if(record.kind!=='submission')return true;
            if(typeof record.sessionId!=='string'||!record.sessionId||typeof record.messageId!=='string'||!record.messageId)return false;
            // An old anonymous-window submission predates any explicit deletion
            // of its minted destination. Never recover it across that boundary.
            return record.window===record.sessionId||epoch(record.sessionId)==='';
        };
        const allRecords=()=>{
            const out=new Map(localRecords);
            try{for(let i=0;i<(local?.length||0);i++){const k=local.key(i);if(k?.startsWith(PREFIX+'draft:')||k?.startsWith(PREFIX+'submit:')){const r=read(k);if(isRecord(r)&&r.key===k)out.set(k,r)}}}
            catch(_){warning='本机草稿读取受限；保留当前标签内的文字。'}
            return [...out.values()].filter(valid);
        };
        const list=windowId=>allRecords().filter(x=>recordWindow(x)===String(windowId??'')).sort((a,b)=>(Number(b.at)||0)-(Number(a.at)||0)||String(b.revision).localeCompare(String(a.revision)));
        const retire=record=>{
            if(!isRecord(record))return;
            // Tombstones address exactly one record revision. A newer edit in another
            // document is never removed by retirement of the old revision.
            retired.add(record.key+'|'+record.revision);
            const r=read(record.key);
            const marked=write(retiredKey(record),{v:2,at:now()});
            if(r?.revision===record.revision && record.owner===owner) {
                try{local?.removeItem(record.key)}catch(_){}
            }
            if(!marked && record.owner!==owner)warning='存储受限：仅当前标签已处理，重开请核对其他本地草稿。';
        };
        const action=(key,kind,token=makeId())=>{markers.set(key,token);write(markerKey(key),{token,kind,at:now()});return token};
        const bump=key=>versions.set(key,(versions.get(key)||0)+1);
        const mirror=()=>{
            const ordinary=[],meta={};
            for(const [key,v] of view){
                if(v.text) ordinary.push([key,v.text]);
                meta[key]={expected:v.text||'',record:v.record?{key:v.record.key,revision:v.record.revision,epoch:v.record.epoch}:null,epoch:v.epoch,persisted:v.record?.persisted!==false};
            }
            tabSet(LEGACY,ordinary.length?JSON.stringify(ordinary):null);
            tabSet(META,JSON.stringify(meta));
            const fallback=[...localRecords.values()].filter(r=>r.kind==='submission'&&valid(r)&&!read(r.key));
            tabSet(PENDING_FALLBACK,fallback.length?JSON.stringify(fallback):null);
        };
        const legacy=asObject(tabGet(LEGACY),[]);
        const priorMeta=asObject(tabGet(META),{});
        const fallback=asObject(tabGet(PENDING_FALLBACK),[]);
        if(Array.isArray(fallback))for(const r of fallback)if(isRecord(r)&&r.kind==='submission')localRecords.set(r.key,r);
        // Existing per-tab drafts are the only source of old text on upgrade.
        // Old closed tabs with no sessionStorage cannot be reconstructed.
        if(Array.isArray(legacy))for(const pair of legacy){
            if(!Array.isArray(pair)||typeof pair[0]!=='string'||typeof pair[1]!=='string'||!pair[1])continue;
            const [key,text]=pair,meta=priorMeta[key],ep=epoch(key);
            if(meta?.expected===text){
                const previous=meta.record?read(meta.record.key):null;
                if(isRecord(previous)&&previous.revision===meta.record.revision&&valid(previous)&&recordWindow(previous)===key){
                    boundEpochs.set(key,ep);view.set(key,{text,record:previous,epoch:ep,local:true});continue
                }
                // A fallback copy is useful only if storage could not retain the
                // branch and the same epoch is still current. Never revive a retired record.
                const oldRef=meta.record;
                if(oldRef&&read(PREFIX+'retired:'+enc(oldRef.key)+':'+enc(oldRef.revision)))continue;
                if(meta.epoch!==ep)continue;
                if(previous||!oldRef||meta.persisted!==false)continue;
            }
            // Do not migrate a stale legacy draft into a window that was deleted by v2.
            if(ep && (!meta || meta.epoch!==ep))continue;
            const record={v:2,kind:'draft',key:recordKey(key,owner),owner,window:key,revision:makeId(),epoch:ep,intent:marker(key),text,at:now(),legacy:true};
            // A v2 clear/send intent makes an old surviving tab's content an explicit
            // recovery choice, not an automatic replacement of the current empty view.
            if(marker(key)&&(!meta||meta.expected!==text))record.reviewLegacy=true;
            putRecord(record);
            if(!record.reviewLegacy){boundEpochs.set(key,ep);view.set(key,{text,record,epoch:ep,local:true});}
        }
        mirror();
        const current=key=>{
            key=String(key??'');const v=view.get(key);
            if(v&&v.epoch===epoch(key)&&!(v.record?.kind==='submission'&&!valid(v.record)))return v;
            if(v){view.delete(key);opened.delete(key);mirror()}
            return {text:'',record:null,epoch:epoch(key),local:false};
        };
        const state=key=>{
            key=String(key??'');const v=current(key);
            const choices=[], seen=new Set();
            for(const r of list(key)){
                if(!r.text || (v.record?.key===r.key&&v.record?.revision===r.revision))continue;
                // Do not collapse distinct uncommitted user message IDs just
                // because their bodies match; ordinary duplicate views stay compact.
                if(r.kind==='draft'&&((v.text&&v.text===r.text)||seen.has(r.text)))continue;
                if(r.kind==='draft')seen.add(r.text);
                choices.push({key:r.key,revision:r.revision,text:r.text,kind:r.kind,legacy:!!r.reviewLegacy});
            }
            return {text:v.text,choices,warning};
        };
        const acknowledgeSession=session=>{
            const sid=String(session?.id??'');
            if(!sid||!Array.isArray(session?.messages))return false;
            const ids=new Set(session.messages.filter(m=>m?.role==='user'&&m.id!=null&&String(m.id)).map(m=>String(m.id)));
            let changed=false;
            for(const r of allRecords())if(r.kind==='submission'&&r.sessionId===sid&&ids.has(r.messageId)){
                // The source can still exist if creating the durable submission record
                // hit storage limits. Retire only its exact observed revision.
                if(r.sourceRef){const source=allRecords().find(x=>x.key===r.sourceRef.key&&x.revision===r.sourceRef.revision);if(source)retire(source)}
                retire(r);
                // A just-verified exact submission might already be selected
                // for recovery. Clear only that unchanged selected revision,
                // never an independently edited ordinary draft or other window.
                for(const [key,v] of view)if(v.record?.key===r.key&&v.record?.revision===r.revision&&v.text===r.text){
                    view.set(key,{text:'',record:null,epoch:epoch(key),local:true});bump(key);
                }
                changed=true
            }
            if(changed)mirror();return changed;
        };
        const open=async (key,lookupSession)=>{
            key=String(key??'');
            if(!boundEpochs.has(key))boundEpochs.set(key,epoch(key));
            if(boundEpochs.get(key)!==epoch(key))return state(key);
            const ticket=versions.get(key)||0;
            // Only an actually committed matching user message can retire a submission.
            // An absent/read-failed row remains recoverable and is never re-sent.
            for(const r of list(key).filter(x=>x.kind==='submission')){
                if(typeof lookupSession!=='function')continue;
                try{
                    const session=await lookupSession(r.sessionId);
                    if(String(session?.id??'')===r.sessionId)acknowledgeSession(session);
                    pendingLookup.set(r.key,session?'checked':'absent')
                }catch(_){pendingLookup.set(r.key,'unknown')}
            }
            if(ticket!==(versions.get(key)||0))return state(key);
            const v=current(key);
            if(!opened.has(key)){
                opened.add(key);
                if(!v.text && !v.local){
                    const rows=list(key).filter(r=>r.kind==='draft'&&!r.reviewLegacy&&r.intent===marker(key));
                    const unique=[...new Set(rows.map(r=>r.text))];
                    if(unique.length===1){const r=rows[0];view.set(key,{text:r.text,record:r,epoch:r.epoch,local:false})}
                    // Distinct simultaneous edits and uncertain submissions are shown
                    // as choices. Do not silently choose a branch or resend anything.
                }
            }
            mirror();return state(key)
        };
        const edit=(key,text,emptyWindow=false)=>{
            key=String(key??'');text=String(text??'');const ep=epoch(key);
            if(!boundEpochs.has(key))boundEpochs.set(key,ep);
            // A document that opened the old generation never writes a deleted window back.
            if(boundEpochs.get(key)!==ep){current(key);warning='此窗口已在其他标签删除，旧草稿不会恢复。';return state(key)}
            const v=current(key);bump(key);opened.add(key);
            if(!text){
                if(v.record)retire(v.record);
                action(key,'clear');
                view.set(key,{text:'',record:null,epoch:ep,local:true});mirror();return state(key);
            }
            if(v.text===text&&v.record&&valid(v.record))return state(key);
            const r={v:2,kind:'draft',key:recordKey(key,owner),owner,window:key,revision:makeId(),epoch:ep,intent:marker(key),text,at:now(),emptyWindow:!!emptyWindow};
            // Copy fresh revision before retiring adopted source. Distinct concurrent
            // newer revisions are never retired. A storage failure retains source.
            const persisted=putRecord(r);
            // Fresh other-tab recovery is a view, not an overwrite grant. A new independent edit remains a separate branch.
            if(persisted&&v.local&&v.record&&v.record.key!==r.key)retire(v.record);
            view.set(key,{text,record:r,epoch:ep,local:true});mirror();return state(key);
        };
        const choose=(key,recordId,revision)=>{
            key=String(key??'');const chosen=list(key).find(r=>r.key===recordId&&r.revision===revision);
            if(!chosen)return state(key);
            if(!boundEpochs.has(key))boundEpochs.set(key,epoch(key));
            if(boundEpochs.get(key)!==epoch(key))return state(key);
            bump(key);opened.add(key);
            // The view is bound to the actual destination generation, not
            // the legacy blank composer's generation.
            view.set(key,{text:chosen.text,record:chosen,epoch:epoch(key),local:true});mirror();
            return state(key);
        };
        const deleteWindow=key=>{
            key=String(key??'');const token=makeId();epochs.set(key,token);write(epochKey(key),{token,at:now()});action(key,'deleted');
            view.delete(key);opened.add(key);bump(key);mirror();return state(key)
        };
        const submit=(key,sessionId,messageId,text)=>{
            key=String(key??'');text=String(text??'');if(!text||!sessionId||!messageId)return state(key);
            const ep=epoch(key);if(boundEpochs.has(key)&&boundEpochs.get(key)!==ep)return state(key);
            const destination=String(sessionId),destinationEpoch=epoch(destination);
            if((boundEpochs.has(destination)&&boundEpochs.get(destination)!==destinationEpoch)||(key!==destination&&destinationEpoch))return state(key);
            const v=current(key);const token=makeId();
            const record={v:2,kind:'submission',key:submissionKey(token),owner,window:destination,revision:makeId(),epoch:destinationEpoch,intent:token,text,at:now(),sessionId:destination,messageId:String(messageId),sourceRef:v.text===text&&v.record?{key:v.record.key,revision:v.record.revision}:null};
            // Preserve source text before optimistic composer clearing. If persistent
            // storage rejects, leave recoverable source intact and use tab fallback.
            const saved=putRecord(record);bump(key);opened.add(key);
            if(v.text===text){
                if(saved){action(key,'submitted',token);if(v.record)retire(v.record)}
                view.set(key,{text:'',record:null,epoch:ep,local:true});
            }
            mirror();return state(key)
        };
        // A reopened browser with an unsent empty session can explicitly recover
        // it without creating a ledger entry or routing that text to a different window.
        const orphanWindows=known=>{
            const exclude=new Set((known||[]).map(String));
            return [...new Set(allRecords().filter(r=>r.text&&recordWindow(r)&&!exclude.has(recordWindow(r))
                &&(r.kind==='submission'||(r.kind==='draft'&&r.emptyWindow===true))).map(recordWindow))];
        };
        // Missing from the history list is not proof of a failed commit.
        // Eagerly read only these orphan submission destinations. A missing,
        // mismatched or unavailable read never retires the pending original.
        const reconcileOrphanSubmissions=async (known,lookupSession)=>{
            const orphanIds=new Set(orphanWindows(known));
            const ids=[...new Set(allRecords().filter(r=>r.kind==='submission'&&orphanIds.has(recordWindow(r))).map(r=>r.sessionId))];
            if(typeof lookupSession==='function')for(const sid of ids){
                try{
                    const session=await lookupSession(sid);
                    if(String(session?.id??'')===sid)acknowledgeSession(session);
                }catch(_){/* Keep original available for explicit check/recovery. */}
            }
            return orphanWindows(known);
        };
        const initial=()=>new Map([...view].filter(([,v])=>v.text).map(([k,v])=>[k,v.text]));
        return Object.freeze({state,open,edit,choose,deleteWindow,submit,acknowledgeSession,initial,orphanWindows,reconcileOrphanSubmissions,prefix:PREFIX});
    }
    let active;
    global.XingyueTextDrafts=Object.freeze({
        createController:options=>{active=createController(options);return active},
        acknowledgePersistedSession:session=>{try{if(active?.acknowledgeSession(session)&&typeof global.dispatchEvent==='function'&&typeof global.CustomEvent==='function')global.dispatchEvent(new global.CustomEvent('xingyue-text-draft-change'))}catch(_){}}
    });
})(window);

