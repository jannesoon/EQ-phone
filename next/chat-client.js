(function () {
    const DEFAULT_BASE_URL = 'http://127.0.0.1:8765';
    // Formal host chat already owns this authenticated route. Video is an
    // optional field on the same request; do not introduce a second provider
    // endpoint that would bypass the existing desktop allow-list.
    const UNIFIED_CHAT_PATH = '/api/chat/completions';
    const UNIFIED_CANCEL_PATH = '/api/chat/cancel';
    const MAX_VIDEO_BYTES = 25 * 1024 * 1024;

    // Only integer counters and a small set of status flags reach the UI.
    // Do not store request bodies, reasoning, API credentials or raw response frames.
    const readUsage = (frame, previous = {}) => {
        const usage = frame?.usage ?? frame?.response?.usage ?? frame?.message?.usage;
        const next = { ...previous };
        for (const [name, n] of [['input', usage?.prompt_tokens ?? usage?.input_tokens],
            ['output', usage?.completion_tokens ?? usage?.output_tokens]]) {
            if (Number.isSafeInteger(n) && n >= 0) next[name] = n;
        }
        return next;
    };
    const meter = value => {
        const s = String(value || '');
        const wide = (s.match(/[^\x00-\x7f]/g) || []).length;
        return wide + Math.ceil((s.length-wide)/3);
    };
    // Budget optional activity by whole record. The formal identity, relationship
    // anchors, confirmed memory and original chat database are never edited here.
    const limitActivity = (items, render, budget) => {
        let used = 0, omitted = 0;
        const rows = [];
        for (const item of items) {
            const value = render(item);
            const cost = meter(value) + 4;
            if (used + cost > budget) { omitted++; continue; }
            rows.push(value); used += cost;
        }
        if (omitted) rows.push('另有 ' + omitted + ' 条动态未预载，需要时按原权限查阅。');
        return rows.join('\n---\n');
    };
    const plainRecovery = (messages) => {
        const list = Array.isArray(messages) ? messages : [];
        const head = [], tail = [];
        let used = 0;
        const tag = row => row?.role === 'system' && typeof row.content === 'string'
            ? /^【上下文来源：([^】]+)】/.exec(row.content)?.[1] : '';
        for (const row of list) {
            const source = tag(row);
            if (['identity','memory','message-time-axis','image-context-boundary'].includes(source)
                || (row.role === 'system' && String(row.content).startsWith('资料边界：'))) head.push(row);
        }
        head.push({role:'system',content:'这次仅作一次文字回复。当前上下文只包含核心资料和部分近期对话，未调用其他工具。请直接回应用户最后一句，不输出工具或写入标记，不编造未提供的记忆。'});
        for (let i=list.length-1; i>=0; --i) {
            const row=list[i];
            if (row.role === 'system') {
                if (tag(row)==='conversation-time-segment' && tail.length) tail.unshift(row);
                continue;
            }
            if (!['user','assistant'].includes(row.role) || row.tool_calls || row.function_call) break;
            const cost = meter(typeof row.content==='string'?row.content:JSON.stringify(row.content))+12;
            if (tail.length && (used+cost>6000 || tail.length>=14)) break;
            used+=cost;tail.unshift(row);
        }
        while(tail.length && tail[0].role==='assistant')tail.shift();
        if (tail.at(-1)?.role!=='user' || tail.at(-1)!==[...list].reverse().find(x=>x.role==='user')) {
            throw Object.assign(new Error('当前消息无法安全精简'),{code:'A5_RECOVERY_BLOCKED'});
        }
        return [...head,...tail];
    };


    const request = async ({ url, headers, payload, signal }) => {
        // Match the 8192 reserved output budget on the affected direct route.
        // This is a ceiling, not a guarantee that the relay returns text.
        if (/claude/i.test(payload?.model || '') && payload.max_tokens == null && payload.max_completion_tokens == null)
            payload = { ...payload, max_tokens: 8192 };
        const response = await fetch(url, {
            method: 'POST',
            headers,
            body: JSON.stringify(payload),
            signal
        });
        if (!response.ok) {
            const errorData = await response.json().catch(() => ({}));
            throw new Error(errorData.error?.message || `请求失败（HTTP ${response.status}）`);
        }
        return response;
    };

    const textFromContent = content => Array.isArray(content)
        ? content.filter(part => part && (!part.type || part.type === 'text' || part.type === 'output_text') && typeof part.text === 'string')
            .map(part => String(part.text || '')).join('')
        : typeof content === 'string' ? content : '';

    // A final response can carry the complete assistant message instead of deltas.
    // Do not mix tool arguments or internal reasoning into the visible answer.
    const responseText = data => {
        const result = data?.response ?? data;
        const blocks = Array.isArray(result?.output) ? result.output : [];
        return textFromContent(result?.output_text) || blocks
            .filter(b => b?.type === 'message' && (!b.role || b.role === 'assistant'))
            .map(b => textFromContent(b.content)).join('');
    };
    const readMessage = (data) => {
        const error = chatFrameError(data);
        if (error) throw streamError('A5_RESPONSE_ERROR', error);
        const message = data?.choices?.[0]?.message;
        return {
            content: textFromContent(message?.content) || textFromContent(data?.content ?? data?.message?.content) || responseText(data),
            reasoningContent: message?.reasoning_content || '',
            message,
            finishReason: data?.choices?.[0]?.finish_reason || data?.stop_reason || ''
        };
    };

    const readTextDelta = (data,event = '') => {
        const choiceDelta = data?.choices?.[0]?.delta;
        const delta = data?.delta;
        const responseDelta = data?.response?.output_text?.delta;
        const type = String(data?.type || event || '').toLowerCase();
        const bare = !type || type === 'text_delta' || type === 'response.output_text.delta';
        const anthropic = type === 'content_block_delta' && (!delta?.type || delta.type === 'text_delta');
        const content = choiceDelta?.content ?? (bare && typeof delta === 'string' ? delta : (bare || anthropic) ? delta?.text : undefined)
            ?? responseDelta ?? data?.output_text_delta;
        const reasoning = choiceDelta?.reasoning_content ?? delta?.thinking ?? delta?.reasoning_content ?? '';
        return {
            content: typeof content === 'string' ? content : textFromContent(content),
            reasoningContent: typeof reasoning === 'string' ? reasoning : textFromContent(reasoning)
        };
    };

    const readStreamLine = (line) => {
        const trimmed = (line || '').trim();
        if (!trimmed.startsWith('data: ') || trimmed === 'data: [DONE]') return null;
        try {
            const data = JSON.parse(trimmed.slice(6));
            return readTextDelta(data);
        } catch {
            return null;
        }
    };

    const isAbortError = (error) => error?.name === 'AbortError';

    const createAbortError = () => Object.assign(new Error('统一模型请求已停止'), { name: 'AbortError', code: 'UNIFIED_CANCELLED' });
    const checkAbort = signal => {
        if (signal?.aborted) throw createAbortError();
    };


    // Ordinary OpenAI-compatible traffic is the only streaming route. IPC host
    // chat returns a JSON transaction. Neither transport auto-resubmits.
    const chatFrameError = (data, event = '') => {
        if (typeof data === 'string') return event === 'error' ? data : '';
        const raw = data?.error || data?.response?.error || data?.choices?.[0]?.error;
        if (raw) return typeof raw === 'string' ? raw : (raw.message || raw.code || '服务返回了错误');
        const type = String(data?.type || data?.object || event).toLowerCase();
        if (data?.ok === false || event === 'error' || /^(error|response\.failed|response\.error|message_error)$/.test(type)
            || data?.status === 'failed' || (data?.code && data?.message && !data?.choices)) {
            return data?.message || data?.code || '服务返回了错误';
        }
        return '';
    };

    const streamError = (code, message, cause) => Object.assign(new Error(String(message)), { code, cause });


    const finishMarker = data => data?.choices?.[0]?.finish_reason ?? data?.finishReason
        ?? data?.finish_reason ?? data?.stop_reason ?? data?.response?.incomplete_details?.reason
        ?? data?.incomplete_details?.reason ?? data?.response?.status ?? data?.status
        ?? data?.delta?.stop_reason ?? '';
    const normalizeFinish = value => String(value || '').trim().toLowerCase().replace(/-/g, '_');
    const partialReply = data => textFromContent(
        data?.choices?.[0]?.message?.content ?? data?.text ?? data?.content
            ?? data?.message?.content ?? data?.output_text
    );
    // Apply one classification before the response can be treated as a finished assistant message.
    // Missing and unrecognized markers remain compatible with existing JSON providers; an SSE EOF
    // still needs its normal [DONE] frame or a recognized terminal marker.
    const classifyFinish = value => {
        const finish = normalizeFinish(value);
        if (/^(error|failed|failure|errored|response\.failed)$/.test(finish)) {
            return { code: 'A5_STREAM_ERROR', message: '服务报告回复失败，未完整生成' };
        }
        if (/^(length|max_tokens|max_output_tokens|token_limit|incomplete)$/.test(finish)) {
            return { code: 'A5_STREAM_INCOMPLETE', message: '模型提前结束，回复未完整生成' };
        }
        if (/^(content_filter|content_filtered|contentfilter|safety|blocked)$/.test(finish)) {
            return { code: 'A5_STREAM_FILTERED', message: '服务拦截了回复，未完整生成' };
        }
        if (/^(cancel|cancelled|canceled|abort|aborted|interrupted)$/.test(finish)) {
            return { code: 'A5_STREAM_CANCELLED', message: '服务中止了回复，未完整生成' };
        }
        return { terminal: /^(stop|end_turn|complete|completed|eos|tool_calls|function_call|stop_sequence)$/.test(finish) };
    };
    const explicitFinishError = data => {
        const candidates = [data?.delta?.stop_reason, data?.type === 'response.incomplete' ? 'incomplete' : null, data?.choices?.[0]?.finish_reason, data?.finishReason, data?.finish_reason, data?.stop_reason,
            data?.response?.incomplete_details?.reason, data?.incomplete_details?.reason,
            data?.response?.status, data?.status, data?.response?.finish_reason];
        for (const marker of candidates) {
            const result = classifyFinish(marker);
            if (result.code) return result;
        }
        return null;
    };
    const tagPartial = (error, text) => Object.assign(error, { partial: typeof text === 'string' ? text : '' });

    const readCompletedReply = (data, { unified = false, allowTools = false } = {}) => {
        const text = partialReply(data);
        const frameError = chatFrameError(data);
        if (frameError) throw tagPartial(streamError('A5_RESPONSE_ERROR', frameError), text);
        const bad = explicitFinishError(data);
        if (bad) throw tagPartial(streamError(bad.code, bad.message), text);
        const parsed = unified ? readUnifiedMessage(data) : readMessage(data);
        const finish = normalizeFinish(parsed.finishReason || finishMarker(data));
        if (!allowTools && /^(tool_calls|function_call)$/.test(finish)
            && !String(parsed.content || '').trim() && !String(parsed.reasoningContent || '').trim()) {
            throw tagPartial(streamError('A5_STREAM_EMPTY', '当前回复没有可显示正文'), text);
        }
        return parsed;
    };

    const readChatSse = async (body, { signal, onProgress } = {}) => {
        checkAbort(signal);
        if (!body || typeof body.getReader !== 'function') {
            throw streamError('A5_STREAM_INTERRUPTED', '没有收到可读的回复流');
        }
        const reader = body.getReader();
        const decoder = new TextDecoder('utf-8');
        let buffer = '', event = '', incomplete = '', text = '', reasoning = '';
        let ended = false, terminal = false, exhausted = false, usage = {};
        // A relay can emit an empty end marker before the text on the same body.
        // Keep reading that response until actual EOF or a valid end with visible text.
        // No retry, sleep or additional request. Abort and real errors remain immediate.
        const markEnd = () => {
            terminal = true;
            ended = !!text.replace(/<think>[\s\S]*?(?:<\/think>|$)/gi, '').trim();
        };
        const consume = line => {
            line = line.trimStart();
            if (!line) {
                if (incomplete) throw streamError(event === 'error' ? 'A5_STREAM_ERROR' : 'A5_STREAM_INTERRUPTED', '无法读取流式回应');
                if (/^(done|message_stop|response\.completed)$/.test(event)) markEnd();
                if (event === 'error') throw streamError('A5_STREAM_ERROR', '服务返回了错误');
                event = '';
                return;
            }
            if (line.startsWith(':')) return;
            if (line.startsWith('event:')) { event = line.slice(6).trim().toLowerCase(); return; }
            if (!line.startsWith('data:')) return;
            const row = line.slice(5).replace(/^ /, '');
            const content = (incomplete ? incomplete + '\n' : '') + row;
            if (content.trim() === '[DONE]') {
                if (event === 'error') throw streamError('A5_STREAM_ERROR', '服务返回了错误');
                incomplete = ''; markEnd(); return;
            }
            if (!content.trim()) return;
            let data;
            try { data = JSON.parse(content); }
            catch (error) {
                if (event === 'error') throw streamError('A5_STREAM_ERROR', '服务返回了错误', error);
                incomplete = content;
                return;
            }
            incomplete = '';
            usage = readUsage(data, usage);
            const error = chatFrameError(data, event);
            if (error) {
                const latest = data?.choices?.[0]?.delta?.content;
                throw tagPartial(streamError('A5_STREAM_ERROR', error), text + (typeof latest === 'string' ? latest : partialReply(data)));
            }
            const delta = readTextDelta(data,event);
            const priorText = text;
            if (delta.content) text += delta.content;
            const snapshot = textFromContent(data?.choices?.[0]?.message?.content)
                || (data?.type === 'response.output_text.done' ? textFromContent(data.text) : '')
                || responseText(data);
            // Only extend a partial prefix. Do not duplicate repeated snapshots.
            if (snapshot && snapshot.startsWith(text)) text = snapshot;
            if (text !== priorText) terminal = false;
            if (delta.reasoningContent) reasoning += delta.reasoningContent;
            if (text !== priorText || delta.reasoningContent) onProgress?.({ text, reasoning });
            const invalid = explicitFinishError(data);
            if (invalid) throw tagPartial(streamError(invalid.code, invalid.message), text);
            terminal = classifyFinish(finishMarker(data)).terminal || terminal;
            if (/^(done|message_stop|response\.completed)$/.test(String(data?.type || event))) markEnd();
        };
        const readNext = () => {
            if (!signal) return reader.read();
            return new Promise((resolve, reject) => {
                const detach = () => signal.removeEventListener('abort', stop);
                const stop = () => { detach(); reject(createAbortError()); };
                signal.addEventListener('abort', stop, { once: true });
                if (signal.aborted) { stop(); return; }
                Promise.resolve().then(() => {
                    checkAbort(signal);
                    return reader.read();
                }).then(
                    chunk => { detach(); resolve(chunk); },
                    error => { detach(); reject(error); }
                );
            });
        };
        try {
            while (!ended) {
                let chunk;
                try { chunk = await readNext(); }
                catch (error) {
                    checkAbort(signal);
                    throw streamError('A5_STREAM_INTERRUPTED', '连接中断，回复未完整生成', error);
                }
                checkAbort(signal);
                if (chunk.done) {
                    exhausted = true;
                    buffer += decoder.decode();
                    if (buffer) consume(buffer.replace(/\r$/, ''));
                    if (!ended && (incomplete || !terminal)) throw streamError('A5_STREAM_INTERRUPTED', '连接提前断开，未收到完成帧');
                    break;
                }
                buffer += decoder.decode(chunk.value, { stream: true });
                const lines = buffer.split('\n');
                buffer = lines.pop();
                for (const line of lines) {
                    checkAbort(signal);
                    consume(line.replace(/\r$/, ''));
                    if (ended) break;
                }
            }
            checkAbort(signal);
            if (!text.trim()) throw Object.assign(streamError('A5_STREAM_EMPTY', '已收到完成帧，但没有回复正文'), { usage });
            return { text, reasoning };
        } finally {
            if (!exhausted) {
                try { Promise.resolve(reader.cancel()).catch(() => {}); } catch (_) { /* best effort */ }
            }
            try { reader.releaseLock(); } catch (_) { /* best effort */ }
        }
    };

    const shouldSubmitComposer = (event, { isMobile = false, isLoading = false, composing = false } = {}) => {
        const native = event?.nativeEvent || event;
        return Boolean(event?.key === 'Enter' && !isMobile && !isLoading && !composing
            && !event.shiftKey && !event.repeat && !native?.repeat
            && !event.isComposing && !native?.isComposing
            && event.keyCode !== 229 && event.which !== 229 && native?.keyCode !== 229 && native?.which !== 229);
    };

    const normalizeResponseError = (response, data) => {
        const body = data && typeof data === 'object' ? data : {};
        const raw = body.error;
        const message = typeof raw === 'string'
            ? raw
            : raw?.message || body.message || `统一模型请求失败（HTTP ${response?.status || '连接失败'}）`;
        const error = new Error(String(message));
        error.name = response?.status === 499 || body.code === 'UNIFIED_CANCELLED' ? 'AbortError' : 'UnifiedChatError';
        error.code = body.code || raw?.code || '';
        error.status = Number(response?.status) || 0;
        error.serverMessage = String(message);
        return tagPartial(error, partialReply(body));
    };

    const readUnifiedMessage = data => {
        const choicesMessage = data?.choices?.[0]?.message;
        return {
            content: textFromContent(data?.text ?? choicesMessage?.content ?? data?.content ?? data?.message?.content ?? data?.output_text),
            reasoningContent: String(data?.reasoningContent ?? data?.reasoning_content ?? choicesMessage?.reasoning_content ?? ''),
            message: choicesMessage || data?.message || null,
            finishReason: String(finishMarker(data)),
            model: String(data?.model || ''),
            turnCalls: Number.isFinite(Number(data?.turnCalls)) ? Number(data.turnCalls) : undefined,
            transport: String(data?.transport || '')
        };
    };

    // Unified video/chat goes through the host so the video key never reaches the page.
    // The request is intentionally single-shot: a caller may retry explicitly, but this
    // client never falls back or repeats a potentially billable model request.
    const createUnifiedClient = (options = {}) => {
        const desktopRequest = options.desktopRequest || globalThis.xingyueDesktop?.requestLocalAgent;
        const fetchImpl = options.fetchImpl || globalThis.fetch?.bind(globalThis);
        const baseUrl = String(options.baseUrl || globalThis.XingyueAgentClient?.DEFAULT_BASE_URL || DEFAULT_BASE_URL).replace(/\/$/, '');
        const chatPath = String(options.chatPath || UNIFIED_CHAT_PATH);
        const cancelPath = String(options.cancelPath || UNIFIED_CANCEL_PATH);
        if (!desktopRequest && typeof fetchImpl !== 'function') throw new Error('统一模型请求模块尚未加载');

        const deviceToken = () => {
            try { return globalThis.localStorage?.getItem('xingyue_host_device_token') || ''; } catch (_) { return ''; }
        };

        const readJson = async response => {
            if (response?.data && typeof response.data === 'object') return response.data;
            if (typeof response?.json === 'function') return response.json().catch(() => ({}));
            return {};
        };

        const post = async (path, body, signal) => {
            checkAbort(signal);
            let response;
            if (desktopRequest) {
                response = await desktopRequest({ path, method: 'POST', body });
                checkAbort(signal);
                const data = await readJson(response);
                if (!response?.ok || data?.ok === false) throw normalizeResponseError(response, data);
                return data;
            }
            let raw;
            try {
                raw = await fetchImpl(`${baseUrl}${path}`, {
                    method: 'POST', cache: 'no-store', signal,
                    headers: {
                        'Accept': 'application/json',
                        'Content-Type': 'application/json',
                        ...(deviceToken() ? { 'X-Xingyue-Device-Token': deviceToken() } : {})
                    },
                    body: JSON.stringify(body)
                });
            } catch (error) {
                if (error?.name === 'AbortError') throw error;
                throw Object.assign(new Error('统一模型连接失败，请检查电脑主机和设备连接'), { code: 'UNIFIED_NETWORK', cause: error });
            }
            const data = await raw.json().catch(() => ({}));
            if (!raw.ok || data?.ok === false) throw normalizeResponseError(raw, data);
            return data;
        };

        const encodeFile = async (file, signal, onProgress) => {
            checkAbort(signal);
            if (!file || !Number.isFinite(Number(file.size)) || Number(file.size) <= 0) throw new Error('请选择有效的视频文件');
            if (Number(file.size) > MAX_VIDEO_BYTES) throw new Error('视频超过 25 MiB，请先选取更短片段');
            const bytes = new Uint8Array(await file.arrayBuffer());
            checkAbort(signal);
            const blockSize = 96 * 1024;
            const parts = [];
            for (let offset = 0; offset < bytes.length; offset += blockSize) {
                checkAbort(signal);
                const block = bytes.subarray(offset, Math.min(bytes.length, offset + blockSize));
                let binary = '';
                for (let cursor = 0; cursor < block.length; cursor += 8192) {
                    binary += String.fromCharCode(...block.subarray(cursor, Math.min(block.length, cursor + 8192)));
                }
                parts.push(globalThis.btoa(binary));
                onProgress?.({ stage: 'encoding', message: `正在准备视频… ${Math.min(100, Math.round((offset + block.length) / bytes.length * 100))}%` });
                if (offset + blockSize < bytes.length) await new Promise(resolve => setTimeout(resolve, 0));
            }
            checkAbort(signal);
            return parts.join('');
        };

        const chat = async ({ messages = [], text = '', video = null, images = [], tools = undefined, toolChoice = undefined, options: requestOptions = {}, requestId, requestKind, signal, onProgress } = {}) => {
            const clientRequestId = requestId || globalThis.crypto?.randomUUID?.() || `unified-${Date.now()}-${Math.random().toString(36).slice(2)}`;
            const payload = {
                messages: Array.isArray(messages) ? messages : [],
                ...(tools !== undefined ? { tools } : {}),
                ...(toolChoice !== undefined ? { tool_choice: toolChoice } : {}),
                ...(requestOptions && typeof requestOptions === 'object' ? requestOptions : {})
            };
            const body = {
                // requestId/question/videoBase64 are the formal host route's
                // established wire names; clientRequestId/text remain aliases
                // for newer adapters and make the contract self-describing.
                requestId: clientRequestId,
                clientRequestId,
                ...(requestKind === 'title' ? { requestKind: 'title' } : {}),
                question: String(text || ''),
                text: String(text || ''),
                payload,
                images: Array.isArray(images) ? images : []
            };
            if (video) {
                const file = video.file || video;
                const mimeType = String(video.mimeType || file?.type || '').toLowerCase() || (/\.mov$/i.test(file?.name || '') ? 'video/quicktime' : 'video/mp4');
                onProgress?.({ stage: 'receiving', message: '正在把原视频和问题交给统一模型…' });
                body.videoBase64 = await encodeFile(file, signal, onProgress);
                body.videoMimeType = mimeType;
                body.videoName = String(video.name || file?.name || '视频片段').slice(0, 180);
            }
            checkAbort(signal);
            onProgress?.({ stage: 'waiting_upstream_headers', message: video ? '正在等待统一模型读取视频…' : '正在等待统一模型回复…' });

            // Browser fetch cancellation closes the request. Electron IPC needs an explicit
            // cancel message because aborting the renderer Promise cannot cancel main-process work.
            let cancelSent = false;
            const onAbort = () => {
                if (cancelSent) return;
                cancelSent = true;
                void post(cancelPath, { requestId: clientRequestId }).catch(() => {});
            };
            signal?.addEventListener('abort', onAbort, { once: true });
            try {
                const data = await post(chatPath, body, signal);
                checkAbort(signal);
                onProgress?.({ stage: 'completed', message: '统一模型已完成回复' });
                const parsed = readCompletedReply(data, { unified: true, allowTools: true });
                const hasToolCalls = Array.isArray(parsed.message?.tool_calls) && parsed.message.tool_calls.length > 0;
                if (!parsed.content.trim() && !hasToolCalls) throw Object.assign(new Error('统一模型没有返回可显示正文'), { code: 'UNIFIED_EMPTY_CONTENT' });
                return { ...data, ...parsed, requestId: clientRequestId };
            } finally {
                signal?.removeEventListener('abort', onAbort);
            }
        };

        const cancel = requestId => post(cancelPath, { requestId });
        return Object.freeze({ chat, cancel, readUnifiedMessage, chatPath, cancelPath });
    };

    // OpenAI-compatible adapter used by the existing formal tool loop. It
    // intentionally forces JSON/non-streaming responses so the established
    // assistant tool_call -> tool result -> assistant continuation logic can
    // preserve authorization, Gemini signatures and host-memory searches.
    const createUnifiedRequest = (options = {}) => {
        const client = createUnifiedClient(options);
        const textFromContent = content => Array.isArray(content)
            ? content.filter(part => part?.type === 'text').map(part => String(part.text || '')).join('\n')
            : String(content ?? '');
        const request = async ({ payload = {}, signal, onProgress, requestKind } = {}) => {
            const messages = Array.isArray(payload?.messages) ? payload.messages : [];
            const latest = [...messages].reverse().find(message => message?.role === 'user');
            const text = textFromContent(latest?.content).trim();
            const data = await client.chat({
                messages,
                text,
                tools: payload?.tools,
                toolChoice: payload?.tool_choice,
                options: { ...payload, stream: false },
                requestId: payload?.requestId,
                requestKind,
                signal,
                onProgress
            });
            return {
                ok: true,
                status: 200,
                json: async () => data,
                data
            };
        };
        return Object.freeze({ request, chatPath: client.chatPath, cancelPath: client.cancelPath });
    };

    window.XingyueChatClient = {
        readUsage, limitActivity, plainRecovery,
        request,
        readMessage,
        readStreamLine,
        readChatSse,
        readCompletedReply,
        shouldSubmitComposer,
        readUnifiedMessage,
        isAbortError,
        createUnifiedClient,
        createUnifiedRequest,
        UNIFIED_CHAT_PATH,
        UNIFIED_CANCEL_PATH
    };
})();
