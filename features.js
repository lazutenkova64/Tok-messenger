// ========== ГЛОБАЛЬНЫЕ ПЕРЕМЕННЫЕ FEATURES ==========
let replyToMessage = null;
let messageToForward = null;
let showForwardAuthor = localStorage.getItem('showForwardAuthor') !== 'false';
let messageReactions = {};
let reactionChannels = {};
let blockedUsers = [];
let blockedByUsers = [];
let scrollToBottomBadgeCount = 0;
let failedMessageId = null;
let loadingOlder = false;
function toggleForwardAuthor() {
            showForwardAuthor = !showForwardAuthor;
            localStorage.setItem('showForwardAuthor', showForwardAuthor ? 'true' : 'false');
            updateForwardAuthorSetting();
        }

function openForwardModal(messageId) {
            if (!currentChat || !currentUser) return;
            const msg = messages[currentChat.id]?.find(m => m.id === messageId);
            if (!msg) return;
            
            messageToForward = msg;
            closeContextMenu();
            
            const modal = document.getElementById('forwardModal');
            const list = document.getElementById('forwardChatList');
            const searchInput = document.getElementById('forwardSearchInput');
            const toggle = document.getElementById('forwardAuthorToggle');
            
            if (toggle) toggle.checked = showForwardAuthor;
            if (searchInput) searchInput.value = '';
            if (list) {
                list.innerHTML = '';
                const chats = myChats.filter(c => !(c.type === 'private' && c.pair_key === `${currentUser.id}_${currentUser.id}`));
                if (chats.length === 0) {
                    list.innerHTML = '<div class="empty-state">Нет доступных чатов</div>';
                } else {
                    chats.forEach(chat => {
                        const div = document.createElement('div');
                        div.className = 'chat-item';
                        div.style.cursor = 'pointer';
                        div.style.padding = '10px 14px';
                        div.style.borderRadius = '12px';
                        div.style.marginBottom = '4px';
                        div.dataset.chatId = chat.id;
                        
                        let displayName = chat.name;
                        let avatar = chat.avatar || '👥';
                        if (chat.type === 'private') {
                            const otherId = chat.pair_key.split('_').find(id => id !== currentUser.id);
                            const otherUser = allUsers.find(u => u.id === otherId);
                            if (otherUser) { displayName = otherUser.username; avatar = otherUser.avatar || '👤'; }
                        }
                        const safeAvatar = window.normalizeAvatar(avatar, displayName);
                        const avatarIsUrl = window.isAvatarUrl(safeAvatar);
                        const avatarHtml = avatarIsUrl
                            ? `<div class="chat-avatar" style="background-image: url('${safeAvatar}'); background-size: cover; width: 40px; height: 40px;"></div>`
                            : `<div class="chat-avatar" style="width: 40px; height: 40px; font-size: 18px;">${safeAvatar || '👥'}</div>`;
                        
                        div.innerHTML = `
                            ${avatarHtml}
                            <div class="chat-details">
                                <div class="chat-name" style="font-size: 15px;">${escapeHtml(displayName)}</div>
                            </div>
                        `;
                        div.onclick = () => forwardMessageToChat(chat.id);
                        list.appendChild(div);
                    });
                }
            }
            
            modal.classList.add('active');
        }

function filterForwardChats() {
            const input = document.getElementById('forwardSearchInput');
            const term = (input ? input.value : '').toLowerCase().trim();
            const list = document.getElementById('forwardChatList');
            if (!list) return;
            const items = list.querySelectorAll('.chat-item');
            items.forEach(item => {
                const name = (item.querySelector('.chat-name')?.textContent || '').toLowerCase();
                item.style.display = name.includes(term) ? 'flex' : 'none';
            });
        }

function closeForwardModal() {
            const modal = document.getElementById('forwardModal');
            if (modal) modal.classList.remove('active');
            messageToForward = null;
        }

function forwardMessageToChat(chatId) {
            if (!messageToForward || !currentUser) return;
            const msg = messageToForward;
            closeForwardModal();
            
            if (locallyDeletedChats.has(chatId)) {
                locallyDeletedChats.delete(chatId);
                saveLocallyDeletedChats();
            }
            
            let forwardedFrom = null;
            if (showForwardAuthor) {
                forwardedFrom = msg.sender === currentUser.id ? currentUser.name : (msg.senderName || 'Пользователь');
            }
            
            if (!currentChat || currentChat.id !== chatId) {
                const targetChat = myChats.find(c => c.id === chatId) || publicChats.find(c => c.id === chatId);
                if (targetChat) {
                    joinChat(targetChat);
                }
            }
            
            pendingForward = {
                text: msg.text || null,
                image: msg.image || null,
                audio: msg.audio || null,
                duration: msg.duration || null,
                forwarded_from: forwardedFrom
            };
            
            if (pendingImage) clearPendingImage();
            if (pendingAudio) clearPendingAudio();
            if (replyToMessage) cancelReply();
            if (editingMessage) cancelEditMessage();
            
            renderAttachmentPreview();
            messageToForward = null;
        }

// ========== ВСПОМОГАТЕЛЬНЫЕ ФУНКЦИИ ДЛЯ РЕАКЦИЙ ==========

/** Нормализация user_id: приводим к строке и убираем пробелы */
function normalizeUserId(id) {
    return String(id || '').trim();
}

/** Проверяет, принадлежит ли реакция текущему пользователю */
function isMyReaction(userId) {
    if (!currentUser || !userId) return false;
    return normalizeUserId(userId) === normalizeUserId(currentUser.id);
}

/** Ищет реакцию пользователя на сообщение в локальном кэше */
function findMyReactionOnMessage(messageId, emoji) {
    if (!messageReactions[messageId]) return null;
    const currentUserId = normalizeUserId(currentUser.id);
    return messageReactions[messageId].find(r =>
        normalizeUserId(r.user_id) === currentUserId && r.emoji === emoji
    ) || null;
}

/**
 * Переключает реакцию на сообщении (toggle).
 * Реализован по принципу Telegram: один пользователь → одна реакция на сообщение.
 */
async function toggleReaction(messageId, emoji) {
    if (!currentUser || !messageId) return;

    const currentUserId = normalizeUserId(currentUser.id);

    // Шаг 1: Проверяем БД — есть ли уже реакция этого пользователя с ЭТИМ emoji
    try {
        const { data: dbReaction } = await db
            .from('reactions')
            .select('id, message_id, user_id, emoji, created_at')
            .eq('message_id', messageId)
            .eq('user_id', currentUser.id)
            .eq('emoji', emoji)
            .limit(1);

        if (dbReaction && dbReaction.length > 0) {
            // Реакция УЖЕ есть в БД — удаляем (toggle OFF)
            const reaction = dbReaction[0];

            // Оптимистично убираем из UI
            if (messageReactions[messageId]) {
                messageReactions[messageId] = messageReactions[messageId].filter(r => r.id !== reaction.id);
            }
            if (currentChat) updateMessageReactions(messageId);

            // Удаляем в БД
            await db.from('reactions').delete().eq('id', reaction.id);
            console.log('[reactions] removed:', emoji, 'on message', messageId);
            return;
        }
    } catch (e) {
        console.warn('[reactions] check existing error:', e);
    }

    // Шаг 2: Реакции с этим emoji нет — проверяем, есть ли ДРУГАЯ реакция на это сообщение
    // (удаляем старую, если есть — один пользователь → одна реакция)
    try {
        const { data: otherReactions } = await db
            .from('reactions')
            .select('id')
            .eq('message_id', messageId)
            .eq('user_id', currentUser.id);

        if (otherReactions && otherReactions.length > 0) {
            for (const old of otherReactions) {
                await db.from('reactions').delete().eq('id', old.id);
                // Убираем из локального кэша
                if (messageReactions[messageId]) {
                    messageReactions[messageId] = messageReactions[messageId].filter(r => r.id !== old.id);
                }
            }
        }
    } catch (e) {
        console.warn('[reactions] remove old reaction error:', e);
    }

    // Шаг 3: Добавляем новую реакцию в БД
    try {
        const { data, error } = await db.from('reactions').insert([{
            message_id: messageId,
            user_id: currentUser.id,
            emoji: emoji
        }]).select();

        if (error) {
            console.warn('[reactions] insert error:', error);
            return;
        }

        if (data && data[0]) {
            if (!messageReactions[messageId]) messageReactions[messageId] = [];
            messageReactions[messageId].push(data[0]);
            if (currentChat) updateMessageReactions(messageId);
            console.log('[reactions] added:', emoji, 'on message', messageId);
        }
    } catch (e) {
        console.warn('[reactions] insert exception:', e);
    }
}

async function loadReactionsForChat(chatId) {
            if (!currentUser || !chatId) return;
            try {
                const { data, error } = await db
                    .from('reactions')
                    .select('id, message_id, user_id, emoji, created_at')
                    .in('message_id', (messages[chatId] || []).map(m => m.id));
                if (error) { console.warn('[reactions] load error:', error); return; }
                
                // Очищаем кэш реакций для сообщений этого чата
                (messages[chatId] || []).forEach(m => { delete messageReactions[m.id]; });
                
                // Дедупликация: один пользователь → одна реакция на сообщение (последний по created_at)
                const deduped = {};
                (data || []).forEach(r => {
                    const key = r.message_id + '|' + normalizeUserId(r.user_id);
                    if (!deduped[key] || new Date(r.created_at) > new Date(deduped[key].created_at)) {
                        deduped[key] = r;
                    }
                });
                
                // Загружаем дедуплицированные реакции
                Object.values(deduped).forEach(r => {
                    if (!messageReactions[r.message_id]) messageReactions[r.message_id] = [];
                    messageReactions[r.message_id].push(r);
                });
                
                if (currentChat && currentChat.id === chatId) renderMessages();
            } catch (e) { console.warn('[reactions] exception:', e); }
        }

// Глобальный канал реакций теперь управляется в index.html (ensureReactionsGlobalChannel)
// Эта функция оставлена для совместимости, но больше не создаёт каналы
function subscribeToReactions(chatId) {
    // Ничего не делаем — канал 'reactions-global' создаётся один раз в index.html
}

function updateMessageReactions(messageId) {
            if (!currentChat) return;
            const msgEl = document.querySelector('.message[data-id="' + messageId + '"]');
            if (!msgEl) return;

            const msgReactions = messageReactions[messageId] || [];
            let reactionsHtml = '';
            if (msgReactions.length > 0) {
                const grouped = {};
                msgReactions.forEach(r => {
                    if (!grouped[r.emoji]) {
                        grouped[r.emoji] = { count: 0, isMine: false, latest: 0, users: new Set() };
                    }
                    // Считаем только уникальных user_id (нормализованных)
                    grouped[r.emoji].users.add(normalizeUserId(r.user_id));
                    grouped[r.emoji].count = grouped[r.emoji].users.size;
                    // Помечаем как "моя", если текущий пользователь уже поставил эту реакцию
                    if (isMyReaction(r.user_id)) grouped[r.emoji].isMine = true;
                    const t = r.created_at ? new Date(r.created_at).getTime() : 0;
                    if (t > grouped[r.emoji].latest) grouped[r.emoji].latest = t;
                });
                let emojiList = Object.keys(grouped).sort((a, b) => grouped[a].latest - grouped[b].latest);
                if (emojiList.length > 3) emojiList = emojiList.slice(-3);
                reactionsHtml = '<div class="reactions-row" style="display:flex; gap:4px; flex-wrap:wrap; position:relative; z-index:20;">';
                emojiList.forEach((emoji) => {
                    const g = grouped[emoji];
                    const borderColor = g.isMine ? 'var(--accent-blue)' : 'var(--border-color)';
                    const bgColor = g.isMine ? 'rgba(0, 122, 255, 0.2)' : 'rgba(255, 255, 255, 0.08)';
                    reactionsHtml += '<span class="reaction-pill" onclick="toggleReaction(\'' + messageId + '\', \'' + emoji + '\'); event.stopPropagation();" style="display:inline-flex; align-items:center; gap:4px; padding:3px 10px; border-radius:14px; font-size:15px; cursor:pointer; background:' + bgColor + '; border:1px solid ' + borderColor + '; transition: background 0.15s, transform 0.15s; user-select:none;"><span style="font-size:16px;">' + emoji + '</span><span style="font-size:12px; color:var(--text-secondary); font-weight:600;">' + g.count + '</span></span>';
                });
                reactionsHtml += '</div>';
            }

            const bubble = msgEl.querySelector('.message-bubble');
            if (bubble) {
                const oldRow = bubble.querySelector('.reactions-row');
                if (oldRow) oldRow.remove();
                if (reactionsHtml) {
                    bubble.insertAdjacentHTML('beforeend', reactionsHtml);
                }
            } else if (reactionsHtml) {
                msgEl.insertAdjacentHTML('beforeend', reactionsHtml);
            }
        }

async function loadBlocks() {
            if (!currentUser) return;
            try {
                const { data: myBlocks } = await db.from('blocks').select('blocked_id').eq('blocker_id', currentUser.id);
                blockedUsers = (myBlocks || []).map(b => b.blocked_id);
                
                const { data: theirBlocks } = await db.from('blocks').select('blocker_id').eq('blocked_id', currentUser.id);
                blockedByUsers = (theirBlocks || []).map(b => b.blocker_id);
            } catch (e) { console.warn('[blocks] load error:', e); }
        }

function isUserBlocked(userId) {
            return blockedUsers.includes(userId) || blockedByUsers.includes(userId);
        }

async function blockUser() {
            if (!currentChat || !currentUser) return;
            if (currentChat.type !== 'private') return;
            if (currentChat.pair_key === `${currentUser.id}_${currentUser.id}`) return;
            const otherId = currentChat.pair_key.split('_').find(id => id !== currentUser.id);
            if (!otherId || otherId === currentUser.id) return;
            
            const isBlocked = blockedUsers.includes(otherId);
            
            if (isBlocked) {
                // Разблокировать — без подтверждения
                try {
                    await db.from('blocks').delete().eq('blocker_id', currentUser.id).eq('blocked_id', otherId);
                    blockedUsers = blockedUsers.filter(id => id !== otherId);
                    updateBlockUI();
                    renderMessages();
                    
                    // Переподписаться на канал (для получения новых сообщений)
                    if (currentChat && currentChat.id) {
                        try { unsubscribeFromSupabaseChat(currentChat.id); } catch (e) {}
                        setTimeout(() => {
                            subscribeToSupabaseChat(currentChat.id);
                            loadChatHistory(currentChat.id);
                        }, 100);
                    }
                } catch (e) { console.warn('[block] unlock error:', e); }
            } else {
                // Заблокировать — без подтверждения
                try {
                    await db.from('blocks').insert([{ blocker_id: currentUser.id, blocked_id: otherId }]);
                    blockedUsers.push(otherId);
                    updateBlockUI();
                    renderMessages();
                } catch (e) { console.warn('[block] lock error:', e); }
            }
        }

function updateBlockUI() {
            if (!currentChat || currentChat.type !== 'private') return;
            if (currentChat.pair_key === `${currentUser.id}_${currentUser.id}`) return;
            const otherId = currentChat.pair_key.split('_').find(id => id !== currentUser.id);
            if (!otherId) return;
            
            const btn = document.getElementById('blockUserBtn');
            if (!btn) return;
            
            if (blockedUsers.includes(otherId)) {
                btn.innerHTML = '✅ <span id="blockUserBtnText">Разблокировать</span>';
            } else {
                btn.innerHTML = '🚫 <span id="blockUserBtnText">Заблокировать</span>';
            }
        }

function showFailedMessageMenu(messageId, event) {
            if (event) { event.stopPropagation(); event.preventDefault(); }
            failedMessageId = messageId;
            
            const existing = document.getElementById('failedMessageMenu');
            if (existing) existing.remove();
            
            const menu = document.createElement('div');
            menu.id = 'failedMessageMenu';
            menu.style.cssText = 'position: fixed; background: rgba(20,20,30, calc(0.4 + 0.5 * (1 - var(--glass-intensity)))); backdrop-filter: blur(calc(var(--glass-blur-menu) * var(--glass-intensity))); -webkit-backdrop-filter: blur(calc(var(--glass-blur-menu) * var(--glass-intensity))); border-radius: 14px; padding: 6px; box-shadow: 0 8px 32px rgba(0,0,0,0.5), 0 1px 0 rgba(255,255,255,0.06) inset; border: 1px solid rgba(255,255,255,0.1); z-index: 10000; min-width: 200px;';
            
            const x = event ? event.clientX : window.innerWidth / 2;
            const y = event ? event.clientY : window.innerHeight / 2;
            menu.style.left = Math.min(x, window.innerWidth - 200) + 'px';
            menu.style.top = Math.min(y, window.innerHeight - 120) + 'px';
            
            menu.innerHTML = `
                <button onclick="retryFailedMessage()" style="display:flex; align-items:center; gap:10px; width:100%; padding:10px 14px; background:transparent; border:none; color:var(--text-primary); font-size:14px; cursor:pointer; text-align:left; border-radius:8px; -webkit-tap-highlight-color: transparent;">
                    <span style="font-size:16px; width:18px; display:inline-flex; align-items:center; justify-content:center; flex-shrink:0;">🔄</span>
                    <span>Повторить ещё раз</span>
                </button>
                <button onclick="deleteFailedMessage()" style="display:flex; align-items:center; gap:10px; width:100%; padding:10px 14px; background:transparent; border:none; color:#ff453a; font-size:14px; cursor:pointer; text-align:left; border-radius:8px; -webkit-tap-highlight-color: transparent;">
                    <span style="font-size:16px; width:18px; display:inline-flex; align-items:center; justify-content:center; flex-shrink:0;">🗑</span>
                    <span>Удалить</span>
                </button>
            `;
            document.body.appendChild(menu);
            
            setTimeout(() => {
                document.addEventListener('click', closeFailedMessageMenu, { once: true });
            }, 100);
        }

function closeFailedMessageMenu() {
            const menu = document.getElementById('failedMessageMenu');
            if (menu) menu.remove();
            failedMessageId = null;
        }

async function retryFailedMessage() {
            const messageId = failedMessageId;
            closeFailedMessageMenu();
            if (!messageId || !currentChat) return;
            
            const msg = messages[currentChat.id]?.find(m => m.id === messageId);
            if (!msg) return;
            
            messageStatuses[messageId] = { status: 'pending' };
            saveMessageStatuses();
            renderMessages();
            
            if (currentChat.type === 'private' && currentChat.pair_key !== `${currentUser.id}_${currentUser.id}`) {
                const otherId = currentChat.pair_key.split('_').find(id => id !== currentUser.id);
                try {
                    const { data: blockCheck } = await db.from('blocks')
                        .select('id')
                        .or(`and(blocker_id.eq.${currentUser.id},blocked_id.eq.${otherId}),and(blocker_id.eq.${otherId},blocked_id.eq.${currentUser.id})`)
                        .limit(1);
                    if (blockCheck && blockCheck.length > 0) {
                        messageStatuses[messageId] = { status: 'failed', reason: 'blocked' };
                        saveMessageStatuses();
                        renderMessages();
                        return;
                    }
                } catch (e) { console.warn('[retry] block check error:', e); }
            }
            
            try {
                const { data, error } = await db.from('messages').insert([{
                    chat_id: currentChat.id,
                    sender_id: currentUser.id,
                    text: msg.text || null,
                    image: msg.image || null,
                    audio: msg.audio || null,
                    duration: msg.duration || null,
                    is_admin: currentUser.is_admin,
                    read_at: null,
                    reply_to: msg.reply_to || null,
                    forwarded_from: msg.forwarded_from || null,
                    created_at: new Date().toISOString()
                }]).select();
                
                if (error) throw error;
                
                if (data && data[0]) {
                    messageStatuses[data[0].id] = { status: 'sent' };
                    delete messageStatuses[messageId];
                    const idx = messages[currentChat.id].findIndex(m => m.id === messageId);
                    if (idx !== -1) {
                        messages[currentChat.id][idx].id = data[0].id;
                        messages[currentChat.id][idx].timestamp = new Date(data[0].created_at).getTime();
                    }
                    saveMessageStatuses();
                    renderMessages();
                    updateChatsList();
                }
            } catch (e) {
                console.warn('[retry] failed again:', e);
                messageStatuses[messageId] = { status: 'failed' };
                saveMessageStatuses();
                renderMessages();
            }
        }

function deleteFailedMessage() {
            const messageId = failedMessageId;
            closeFailedMessageMenu();
            if (!messageId || !currentChat) return;
            
            messages[currentChat.id] = messages[currentChat.id].filter(m => m.id !== messageId);
            delete messageStatuses[messageId];
            saveMessageStatuses();
            renderMessages();
            updateChatsList();
        }

function setReplyTo(messageId) {
            if (!currentChat || !messages[currentChat.id]) return;
            const msg = messages[currentChat.id].find(m => m.id === messageId);
            if (!msg) return;
            replyToMessage = msg;
            
            const preview = document.getElementById('replyPreview');
            const nameEl = document.getElementById('replyPreviewName');
            const textEl = document.getElementById('replyPreviewText');
            if (!preview || !nameEl || !textEl) return;
            
            nameEl.textContent = msg.type === 'out' ? 'Вы' : (msg.senderName || 'Пользователь');
            textEl.textContent = msg.text ? msg.text.substring(0, 100) : (msg.image ? '📷 Изображение' : (msg.audio ? '🎤 Голосовое' : 'Сообщение'));
            preview.style.display = 'block';
            
            const input = document.getElementById('messageInput');
            if (input) input.focus();
            hideMessageActions();
        }

function cancelReply() {
            replyToMessage = null;
            const preview = document.getElementById('replyPreview');
            if (preview) preview.style.display = 'none';
        }

function scrollToMessage(messageId, event) {
            if (event) event.stopPropagation();
            const container = document.getElementById('messagesContainer');
            if (!container) return;
            const el = container.querySelector('.message[data-id="' + messageId + '"]');
            if (el) {
                el.scrollIntoView({ behavior: 'smooth', block: 'center' });
                el.style.transition = 'background 0.5s';
                const oldBg = el.style.background;
                el.style.background = 'rgba(0, 122, 255, 0.4)';
                setTimeout(() => { el.style.background = oldBg; }, 1000);
            }
        }

function checkScrollPosition() {
            const container = document.getElementById('messagesContainer');
            const btn = document.getElementById('scrollToBottomBtn');
            if (!container || !btn) return;
            const distanceFromBottom = container.scrollHeight - container.scrollTop - container.clientHeight;
            if (distanceFromBottom > 200) {
                btn.classList.add('visible');
            } else {
                btn.classList.remove('visible');
                scrollToBottomBadgeCount = 0;
                const badge = document.getElementById('scrollToBottomBadge');
                if (badge) badge.style.display = 'none';
            }
        }

function scrollToBottomClick() {
            const container = document.getElementById('messagesContainer');
            if (!container) return;
            container.scrollTo({ top: container.scrollHeight, behavior: 'smooth' });
            scrollToBottomBadgeCount = 0;
            const badge = document.getElementById('scrollToBottomBadge');
            if (badge) badge.style.display = 'none';
        }

function incrementScrollBadge() {
            const container = document.getElementById('messagesContainer');
            const btn = document.getElementById('scrollToBottomBtn');
            const badge = document.getElementById('scrollToBottomBadge');
            if (!container || !btn || !badge) return;
            const distanceFromBottom = container.scrollHeight - container.scrollTop - container.clientHeight;
            if (distanceFromBottom > 200) {
                scrollToBottomBadgeCount++;
                badge.textContent = scrollToBottomBadgeCount > 99 ? '99+' : scrollToBottomBadgeCount;
                badge.style.display = 'block';
            }
        }

window.toggleForwardAuthor = toggleForwardAuthor;
window.openForwardModal = openForwardModal;
window.filterForwardChats = filterForwardChats;
window.closeForwardModal = closeForwardModal;
window.forwardMessageToChat = forwardMessageToChat;
window.loadReactionsForChat = loadReactionsForChat;
window.subscribeToReactions = subscribeToReactions;
window.updateMessageReactions = updateMessageReactions;
window.toggleReaction = toggleReaction;
window.loadBlocks = loadBlocks;
window.isUserBlocked = isUserBlocked;
window.blockUser = blockUser;
window.updateBlockUI = updateBlockUI;
window.showFailedMessageMenu = showFailedMessageMenu;
window.closeFailedMessageMenu = closeFailedMessageMenu;
window.retryFailedMessage = retryFailedMessage;
window.deleteFailedMessage = deleteFailedMessage;
window.setReplyTo = setReplyTo;
window.cancelReply = cancelReply;
window.scrollToMessage = scrollToMessage;
window.checkScrollPosition = checkScrollPosition;
window.scrollToBottomClick = scrollToBottomClick;
window.incrementScrollBadge = incrementScrollBadge;

async function loadChatsPreviews() {
    if (!currentUser) return;
    const sortedChats = [...myChats].sort((a, b) => {
        const aIsSaved = a.type === 'private' && a.pair_key === `${currentUser.id}_${currentUser.id}`;
        const bIsSaved = b.type === 'private' && b.pair_key === `${currentUser.id}_${currentUser.id}`;
        if (aIsSaved && !bIsSaved) return -1;
        if (!aIsSaved && bIsSaved) return 1;
        return new Date(b.created_at).getTime() - new Date(a.created_at).getTime();
    }).slice(0, 10);
    for (const chat of sortedChats) {
        if (!messages[chat.id]) messages[chat.id] = [];
        if (messages[chat.id].length > 0) continue;
        try {
            const { data, error } = await db.from('messages').select('id,chat_id,sender_id,text,created_at,read_at,is_admin,edited,reply_to,forwarded_from')
                .eq('chat_id', chat.id).order('created_at', { ascending: false }).limit(1);
            if (error || !data || !data[0]) continue;
            const msg = data[0];
            const sender = allUsers.find(u => u.id === msg.sender_id) || { username: 'Неизвестно', avatar: '👤' };
            messages[chat.id].push({
                id: msg.id, chatId: msg.chat_id, sender: msg.sender_id,
                senderName: sender.username, senderIsVip: sender.is_vip, senderIsAdmin: sender.is_admin,
                text: msg.text, audio: msg.audio, image: msg.image, duration: msg.duration,
                time: msg.created_at ? new Date(msg.created_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '',
                timestamp: msg.created_at ? new Date(msg.created_at).getTime() : 0,
                isAdmin: msg.is_admin || false, edited: msg.edited || false,
                readAt: msg.read_at ? new Date(msg.read_at).getTime() : null,
                reply_to: msg.reply_to || null, forwarded_from: msg.forwarded_from || null,
                type: msg.sender_id === currentUser.id ? 'out' : 'in'
            });
        } catch (e) { console.warn('[preview]', e); }
    }
    updateChatsList();
}

async function checkLoadOlder() {
    if (loadingOlder || !currentChat) return;
    const olderScrollBox = document.getElementById('messagesContainer');
    if (!olderScrollBox) return;
    if (olderScrollBox.scrollTop > 100) return;
    const chatId = currentChat.id;
    const msgs = messages[chatId] || [];
    if (msgs.length === 0) return;
    const oldestTimestamp = Math.min(...msgs.map(m => m.timestamp || 0));
    if (!oldestTimestamp) return;
    loadingOlder = true;
    const loader = document.createElement('div');
    loader.id = 'olderLoader';
    loader.style.cssText = 'text-align:center; padding:10px; color:var(--text-secondary); font-size:13px;';
    loader.textContent = 'Загрузка...';
    olderScrollBox.insertBefore(loader, olderScrollBox.firstChild);
    try {
        const { data, error } = await db.from('messages').select('id,chat_id,sender_id,text,created_at,read_at,is_admin,edited,reply_to,forwarded_from,audio,image,duration')
            .eq('chat_id', chatId)
            .lt('created_at', new Date(oldestTimestamp).toISOString())
            .order('created_at', { ascending: false })
            .limit(30);
        if (error) throw error;
        if (!data || data.length === 0) {
            loader.textContent = 'Это начало диалога';
            setTimeout(() => { if (loader.parentNode) loader.parentNode.removeChild(loader); }, 1500);
            loadingOlder = false;
            return;
        }
        const oldHeight = olderScrollBox.scrollHeight;
        const oldTop = olderScrollBox.scrollTop;
        data.forEach(msg => {
            if (messages[chatId].some(m => m.id === msg.id)) return;
            const sender = allUsers.find(u => u.id === msg.sender_id) || { username: 'Неизвестно', avatar: '👤' };
            messages[chatId].unshift({
                id: msg.id, chatId: msg.chat_id, sender: msg.sender_id,
                senderName: sender.username, senderIsVip: sender.is_vip, senderIsAdmin: sender.is_admin,
                text: msg.text, audio: msg.audio, image: msg.image, duration: msg.duration,
                time: msg.created_at ? new Date(msg.created_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '',
                timestamp: msg.created_at ? new Date(msg.created_at).getTime() : 0,
                isAdmin: msg.is_admin || false, edited: msg.edited || false,
                readAt: msg.read_at ? new Date(msg.read_at).getTime() : null,
                reply_to: msg.reply_to || null, forwarded_from: msg.forwarded_from || null,
                type: msg.sender_id === currentUser.id ? 'out' : 'in'
            });
        });
        messages[chatId].sort((a, b) => (a.timestamp || 0) - (b.timestamp || 0));
        if (loader.parentNode) loader.parentNode.removeChild(loader);
        renderMessages();
        const newHeight = olderScrollBox.scrollHeight;
        olderScrollBox.scrollTop = newHeight - oldHeight + oldTop;
    } catch (e) {
        console.warn('[loadOlder]', e);
        if (loader.parentNode) loader.parentNode.removeChild(loader);
    }
    loadingOlder = false;
}

window.loadChatsPreviews = loadChatsPreviews;
window.checkLoadOlder = checkLoadOlder;

// ========== HELP PANEL ==========

/** FAQ data */
const HELP_FAQ_DATA = [
    {
        id: 'account',
        category: 'account',
        question: 'Как восстановить пароль?',
        answer: 'Откройте модальное окно входа, нажмите "Забыли пароль?", введите email вашей учётной записи. Мы отправим ссылку для сброса пароля. Если письмо не пришло — проверьте папку "Спам".'
    },
    {
        id: 'account',
        category: 'account',
        question: 'Как изменить @ID (handle)?',
        answer: 'Откройте настройки → Профиль → Уникальный @ID (handle). Введите новый идентификатор (символы: A-Za-z0-9_., длина до 20 символов). Он должен быть уникальным среди всех пользователей.'
    },
    {
        id: 'account',
        category: 'account',
        question: 'Как удалить аккаунт?',
        answer: 'На данный момент удаление аккаунта доступно через поддержку. Напишите нам в раздел "Помощь" → "Написать в поддержку" с запросом на удаление аккаунта.'
    },
    {
        id: 'chats',
        category: 'chats',
        question: 'Как удалить чат?',
        answer: 'Откройте чат, нажмите на кнопку профиля чата в шапке → "Удалить чат". Выберите "Удалить у себя" или "Удалить у всех". Это действие нельзя отменить.'
    },
    {
        id: 'chats',
        category: 'chats',
        question: 'Как отметить чат непрочитанным?',
        answer: 'Длительное нажатие на чат в списке открывает контекстное меню. Выберите "Отметить непрочитанным". Чат будет помечен синей точкой.'
    },
    {
        id: 'media',
        category: 'media',
        question: 'Почему не загружаются фото/голосовые?',
        answer: 'Убедитесь, что у вас стабильное интернет-соединение. Если проблема повторяется — попробуйте перезагрузить страницу. Максимальный размер файла: 50 МБ для фото, 10 МБ для аудио.'
    },
    {
        id: 'media',
        category: 'media',
        question: 'Как отправить фото/аудио?',
        answer: 'В поле ввода нажмите на иконку 📎. Выберите "Фото" для отправки изображения или "Аудио" для записи голосового сообщения. Чтобы записать голосовое — нажмите на кнопку 🎤 (удерживать не нужно). Запись начнётся, а отправится голосовое только после нажатия на кнопку отправки.'
    },
    {
        id: 'settings',
        category: 'settings',
        question: 'Как поменять тему/фон?',
        answer: 'Откройте настройки → Данные → Фон чата. Выберите один из предложенных вариантов или загрузите своё изображение. Также можно регулировать интенсивность эффекта стекла ползунком.'
    },
    {
        id: 'settings',
        category: 'settings',
        question: 'Как настроить уведомления?',
        answer: 'Настройки → Уведомления. Здесь можно включить/выключить глобальные уведомления, звук, вибрацию, а также настроить уведомления по отдельным чатам.'
    },
    {
        id: 'errors',
        category: 'errors',
        question: 'Почему сайт не открывается с VPN?',
        answer: 'Сайт Tok Web работает на российских серверах и не требует VPN. Наоборот — если у вас включён VPN, сайт может не открываться или работать медленно. Отключите VPN и попробуйте снова. Если проблема сохраняется — сообщите о баге в разделе "Помощь".'
    },
    {
        id: 'errors',
        category: 'errors',
        question: 'Сообщения не отправляются',
        answer: 'Проверьте подключение к интернету. Если интернет стабильный — перезагрузите страницу. Если сообщение осталось с иконкой ⚠️ — нажмите на него и выберите "Повторить ещё раз".'
    },
    {
        id: 'other',
        category: 'other',
        question: 'Как сообщить о баге?',
        answer: 'Перейдите в раздел "Помощь" → "Сообщить о баге". Опишите проблему, при необходимости прикрепите скриншот. Мы рассмотрим ваше сообщение и исправим ошибку.'
    }
];

/** Initialize help panel */
function initHelpPanel() {
    const faqList = document.getElementById('helpFAQList');
    if (!faqList) return;
    
    faqList.innerHTML = '';
    HELP_FAQ_DATA.forEach((faq, index) => {
        const item = document.createElement('div');
        item.className = 'help-faq-item';
        item.dataset.category = faq.category;
        item.dataset.id = faq.id;
        item.innerHTML = `
            <div class="help-faq-question" onclick="toggleHelpFAQ(this)">
                <span class="help-faq-question-text">${faq.question}</span>
                <span class="help-faq-arrow">▼</span>
            </div>
            <div class="help-faq-answer">
                <div class="help-faq-answer-text">${faq.answer}</div>
            </div>
        `;
        faqList.appendChild(item);
    });
}

/** Toggle FAQ accordion */
function toggleHelpFAQ(questionEl) {
    const item = questionEl.parentElement;
    const wasOpen = item.classList.contains('open');
    
    // Close all
    document.querySelectorAll('.help-faq-item.open').forEach(el => {
        el.classList.remove('open');
    });
    
    // Toggle current
    if (!wasOpen) {
        item.classList.add('open');
    }
}

/** Filter FAQ by search */
function filterHelpFAQ() {
    const searchInput = document.getElementById('helpSearchInput');
    if (!searchInput) return;
    
    const searchTerm = searchInput.value.toLowerCase().trim();
    const faqItems = document.querySelectorAll('.help-faq-item');
    
    faqItems.forEach(item => {
        const question = item.querySelector('.help-faq-question-text').textContent.toLowerCase();
        const answer = item.querySelector('.help-faq-answer-text').textContent.toLowerCase();
        
        if (searchTerm === '' || question.includes(searchTerm) || answer.includes(searchTerm)) {
            item.style.display = '';
        } else {
            item.style.display = 'none';
        }
    });
}

/** Scroll to help section by category */
function scrollToHelpSection(category) {
    const faqItems = document.querySelectorAll('.help-faq-item');
    let found = false;
    
    faqItems.forEach(item => {
        if (item.dataset.category === category) {
            item.scrollIntoView({ behavior: 'smooth', block: 'center' });
            item.style.borderColor = 'rgba(74, 140, 255, 0.5)';
            setTimeout(() => {
                item.style.borderColor = '';
            }, 2000);
            found = true;
        }
    });
    
    if (!found) {
        console.log('[help] No questions found for category:', category);
    }
}

/**
 * Единая функция переключения панелей сайдбара.
 * Всегда открыта только ОДНА панель: 'chats' | 'profile' | 'settings' | 'support' | 'support-requests'.
 */
function showSidebarPanel(panelName) {
    const chatsList = document.getElementById('chatsList');
    const profileSidebar = document.getElementById('profileInSidebar');
    const settingsPanel = document.getElementById('settingsPanel');
    const helpPanel = document.getElementById('helpPanel');
    const supportRequestsPanel = document.getElementById('supportRequestsPanel');
    const mySupportRequestsPanel = document.getElementById('mySupportRequestsPanel');
    const adminReplyPanel = document.getElementById('adminReplyPanel');
    const searchBar = document.querySelector('.search-bar');
    const helpBtn = document.getElementById('helpBtn');
    
    // Скрыть ВСЕ панели
    if (chatsList) chatsList.style.display = 'none';
    if (profileSidebar) profileSidebar.style.display = 'none';
    if (settingsPanel) settingsPanel.classList.remove('active');
    if (helpPanel) helpPanel.classList.remove('active');
    if (supportRequestsPanel) supportRequestsPanel.classList.remove('active');
    if (mySupportRequestsPanel) mySupportRequestsPanel.classList.remove('active');
    if (adminReplyPanel) adminReplyPanel.classList.remove('active');
    if (searchBar) searchBar.style.display = 'none';
    if (helpBtn) helpBtn.style.display = 'none';
    
    // Показать нужную
    switch (panelName) {
        case 'chats':
            if (chatsList) chatsList.style.display = '';
            if (searchBar) searchBar.style.display = '';
            if (helpBtn) helpBtn.style.display = '';
            break;
        case 'profile':
            if (profileSidebar) profileSidebar.style.display = 'flex';
            break;
        case 'settings':
            if (settingsPanel) settingsPanel.classList.add('active');
            break;
        case 'support':
            if (helpPanel) helpPanel.classList.add('active');
            break;
        case 'support-requests':
            if (supportRequestsPanel) supportRequestsPanel.classList.add('active');
            break;
        case 'my-support-requests':
            if (mySupportRequestsPanel) mySupportRequestsPanel.classList.add('active');
            break;
        case 'admin-reply':
            if (adminReplyPanel) adminReplyPanel.classList.add('active');
            break;
    }
    
    // Сбросить состояние
    profileInSidebarMode = false;
}

/** Open help panel */
function openHelpPanel() {
    showSidebarPanel('support');
    
    // Show admin button if needed
    if (typeof updateAdminUI === 'function') { updateAdminUI(); }
    
    // Reset form if open
    const contactForm = document.getElementById('helpContactForm');
    const formSuccess = document.getElementById('helpFormSuccess');
    if (contactForm) contactForm.classList.remove('active');
    if (formSuccess) formSuccess.classList.remove('active');
    
    console.log('[help] openHelpPanel called, currentUser:', currentUser ? { id: currentUser.id, is_admin: currentUser.is_admin } : null);
}

/** Close help panel */
function closeHelpPanel() {
    showSidebarPanel('chats');
    
    // Reset form if open
    const contactForm = document.getElementById('helpContactForm');
    const formSuccess = document.getElementById('helpFormSuccess');
    if (contactForm) contactForm.classList.remove('active');
    if (formSuccess) formSuccess.classList.remove('active');
    
    // Update badge when returning to chats
    if (currentUser && currentUser.is_admin && typeof updateAdminBadge === 'function') {
        updateAdminBadge();
    }
}

/** Open contact form */
function openHelpContactForm() {
    const contactForm = document.getElementById('helpContactForm');
    const formSuccess = document.getElementById('helpFormSuccess');
    const textarea = document.getElementById('helpFormTextarea');
    const topicSelect = document.getElementById('helpFormTopic');
    const spamInfo = document.getElementById('spamLimitInfo');
    const spamCount = document.getElementById('spamLimitCount');
    
    if (formSuccess) formSuccess.classList.remove('active');
    
    if (textarea) {
        textarea.value = '';
        textarea.placeholder = 'Опишите вашу проблему или вопрос...';
        updateHelpFormCounter();
    }
    if (topicSelect) topicSelect.selectedIndex = 0;
    
    // Show spam limit info
    if (currentUser && spamInfo && spamCount) {
        db.from('support_requests')
            .select('id', { count: 'exact', head: true })
            .eq('user_id', currentUser.id)
            .then(({ count }) => {
                const todayCount = count || 0;
                spamCount.textContent = todayCount;
                spamInfo.style.display = 'block';
            })
            .catch(() => {
                spamInfo.style.display = 'none';
            });
    }
    
    if (contactForm) {
        contactForm.classList.add('active');
        contactForm.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }
}

/** Compress image to JPEG blob — adaptive quality based on original size */
function compressImage(file, maxWidth, quality) {
    return new Promise((resolve) => {
        const reader = new FileReader();
        reader.onload = function(e) {
            const img = new Image();
            img.onload = function() {
                const canvas = document.createElement('canvas');
                let w = img.width;
                let h = img.height;
                if (w > maxWidth) {
                    h = Math.round(h * maxWidth / w);
                    w = maxWidth;
                }
                canvas.width = w;
                canvas.height = h;
                const ctx = canvas.getContext('2d');
                ctx.drawImage(img, 0, 0, w, h);
                
                // Adaptive quality: smaller quality for larger originals
                let q = quality || 0.7;
                const originalSize = file.size;
                if (originalSize > 2000000) {
                    q = 0.5; // > 2MB → aggressive compression
                } else if (originalSize > 1000000) {
                    q = 0.6; // > 1MB → moderate compression
                }
                
                canvas.toBlob(function(blob) {
                    resolve(blob);
                }, 'image/jpeg', q);
            };
            img.src = e.target.result;
        };
        reader.readAsDataURL(file);
    });
}

/** Handle multiple file upload with compression */
let helpFormFiles = [];

async function handleHelpFormFiles(event) {
    const files = Array.from(event.target.files || []);
    if (!files.length) return;
    
    const maxFiles = 5;
    const remaining = maxFiles - helpFormFiles.length;
    if (remaining <= 0) {
        alert('Максимум 5 скриншотов');
        return;
    }
    
    const filesToProcess = files.slice(0, remaining);
    
    for (const file of filesToProcess) {
        if (!file.type.startsWith('image/')) continue;
        
        try {
            const blob = await compressImage(file, 1280, 0.7);
            const url = URL.createObjectURL(blob);
            helpFormFiles.push({ file: blob, url: url, name: file.name });
        } catch (e) {
            console.warn('[help] compress error:', e);
        }
    }
    
    renderHelpFormPreviews();
    event.target.value = '';
}

/** Render preview thumbnails */
function renderHelpFormPreviews() {
    const container = document.getElementById('helpFormPreviews');
    if (!container) return;
    
    if (helpFormFiles.length === 0) {
        container.style.display = 'none';
        container.innerHTML = '';
        return;
    }
    
    container.style.display = 'flex';
    container.innerHTML = '';
    
    helpFormFiles.forEach((item, index) => {
        const div = document.createElement('div');
        div.className = 'help-form-preview-item';
        div.onclick = function(e) {
            if (e.target.classList.contains('help-form-preview-remove')) return;
            openHelpLightbox(item.url);
        };
        
        const img = document.createElement('img');
        img.src = item.url;
        img.alt = 'Скриншот ' + (index + 1);
        
        const removeBtn = document.createElement('button');
        removeBtn.className = 'help-form-preview-remove';
        removeBtn.textContent = '✕';
        removeBtn.onclick = function(e) {
            e.stopPropagation();
            removeHelpFormFile(index);
        };
        
        div.appendChild(img);
        div.appendChild(removeBtn);
        container.appendChild(div);
    });
}

/** Remove file by index */
function removeHelpFormFile(index) {
    if (helpFormFiles[index]) {
        URL.revokeObjectURL(helpFormFiles[index].url);
        helpFormFiles.splice(index, 1);
    }
    renderHelpFormPreviews();
}

/** Update character counter */
function updateHelpFormCounter() {
    const textarea = document.getElementById('helpFormTextarea');
    const counter = document.getElementById('helpFormCounter');
    if (!textarea || !counter) return;
    
    const len = textarea.value.length;
    const max = 500;
    counter.textContent = len + '/' + max;
    
    if (len > 450) {
        counter.style.color = 'var(--accent-red)';
    } else if (len > 350) {
        counter.style.color = 'var(--accent-orange)';
    } else {
        counter.style.color = '';
    }
}

/** Open lightbox */
function openHelpLightbox(src) {
    const lightbox = document.getElementById('helpLightbox');
    const img = document.getElementById('helpLightboxImg');
    if (!lightbox) return;
    if (img) img.src = src;
    lightbox.classList.add('active');
}

/** Close lightbox */
function closeHelpLightbox() {
    const lightbox = document.getElementById('helpLightbox');
    if (!lightbox) return;
    lightbox.classList.remove('active');
}

/** Upload single photo to Supabase Storage, return public URL */
async function uploadSupportPhoto(blob, index) {
    const fileName = 'support/' + currentUser.id + '/' + Date.now() + '_' + index + '.jpg';
    const { error: uploadError } = await db.storage
        .from('chat-images')
        .upload(fileName, blob, { contentType: 'image/jpeg', upsert: false });
    
    if (uploadError) {
        console.warn('[support] upload error:', uploadError);
        return null;
    }
    
    const { data: urlData } = db.storage.from('chat-images').getPublicUrl(fileName);
    return urlData ? urlData.publicUrl : null;
}

/** Submit help form — saves to Supabase support_requests table (same pattern as sendMessage) */
async function submitHelpForm() {
    const textarea = document.getElementById('helpFormTextarea');
    const topicSelect = document.getElementById('helpFormTopic');
    const contactForm = document.getElementById('helpContactForm');
    const formSuccess = document.getElementById('helpFormSuccess');
    const formError = document.getElementById('helpFormError');
    const submitBtn = document.getElementById('helpFormSubmitBtn');
    
    // Validation
    if (formError) { formError.style.display = 'none'; formError.textContent = ''; }
    
    const text = textarea ? textarea.value.trim() : '';
    const topic = topicSelect ? topicSelect.value : 'question';
    
    if (!text && helpFormFiles.length === 0) {
        if (formError) {
            formError.textContent = 'Введите описание или приложите скриншот';
            formError.style.display = 'block';
        }
        return;
    }
    
    // Spam check: max 1 request per minute
    const lastRequestTime = localStorage.getItem('lastSupportRequestTime');
    if (lastRequestTime) {
        const elapsed = Date.now() - parseInt(lastRequestTime);
        if (elapsed < 60000) {
            const remaining = Math.ceil((60000 - elapsed) / 1000);
            if (formError) {
                formError.textContent = `Подождите ${remaining} сек. перед отправкой нового обращения`;
                formError.style.display = 'block';
            }
            return;
        }
    }
    
    // Spam check: max 20 requests per day
    try {
        const today = new Date();
        today.setHours(0, 0, 0, 0);
        const todayStr = today.toISOString();
        
        const { count, error: countError } = await db
            .from('support_requests')
            .select('*', { count: 'exact', head: true })
            .eq('user_id', currentUser.id)
            .gte('created_at', todayStr);
        
        if (countError) {
            console.warn('[support] count error:', countError);
        } else if (count !== null && count >= 20) {
            if (formError) {
                formError.textContent = `Лимит обращений достигнут: ${count}/20 за сутки`;
                formError.style.display = 'block';
            }
            return;
        }
    } catch (e) {
        console.warn('[support] spam check error:', e);
    }
    
    // Block button during submission
    if (submitBtn) {
        submitBtn.disabled = true;
        submitBtn.textContent = 'Отправка...';
    }
    
    try {
        // Upload photos to Storage (same as sendMessage → sendImageMessage)
        const photoUrls = [];
        for (let i = 0; i < helpFormFiles.length; i++) {
            const url = await uploadSupportPhoto(helpFormFiles[i].file, i);
            if (url) photoUrls.push(url);
        }
        
        // Build DB record
        const supportRecord = {
            topic: topic,
            text: text || null,
            photos: photoUrls,
            user_id: currentUser.id,
            username: currentUser.name,
            handle: currentUser.handle || '',
            email: currentUser.email || null,
            status: 'new'
        };
        
        // Insert via db-клиент
        const { data, error } = await db
            .from('support_requests')
            .insert([supportRecord])
            .select();
        
        if (error) {
            console.error('[support] Ошибка сохранения обращения:', error);
            if (formError) {
                formError.textContent = 'Не удалось отправить. Попробуйте ещё раз.';
                formError.style.display = 'block';
            }
            return;
        }
        
        // Update spam counter
        localStorage.setItem('lastSupportRequestTime', String(Date.now()));
        
        const request = data[0];
        console.log('[support] Обращение сохранено:', request);
        
        // Update admin badge
        if (currentUser && currentUser.is_admin && typeof updateAdminBadge === 'function') {
            updateAdminBadge();
        }
        
        // Show success
        if (contactForm) contactForm.classList.remove('active');
        if (formSuccess) formSuccess.classList.add('active');
        
        // Reset form
        if (textarea) textarea.value = '';
        if (topicSelect) topicSelect.selectedIndex = 0;
        updateHelpFormCounter();
        
        // Clean up file URLs
        helpFormFiles.forEach(f => URL.revokeObjectURL(f.url));
        helpFormFiles = [];
        const previews = document.getElementById('helpFormPreviews');
        if (previews) {
            previews.style.display = 'none';
            previews.innerHTML = '';
        }
        
    } catch (e) {
        console.error('[support] submit error:', e);
        if (formError) {
            formError.textContent = 'Не удалось отправить. Попробуйте ещё раз.';
            formError.style.display = 'block';
        }
    } finally {
        if (submitBtn) {
            submitBtn.disabled = false;
            submitBtn.textContent = 'Отправить';
        }
    }
}

// ========== SUPPORT REQUESTS (ADMIN PANEL) ==========

let supportRequestsData = [];
let supportRequestsFilter = 'all'; // 'all' | 'new' | 'done'
let supportRequestsSort = 'desc'; // 'desc' = newest first, 'asc' = oldest first

// Admin reply sidebar state
let currentReplyRequestId = null;
let adminReplyFiles = [];

// Delete confirmation widget state
let pendingDeleteRequestId = null;

/** Show delete confirmation widget (replaces confirm()) */
function showDeleteConfirmWidget(requestId) {
    // Remove existing widget
    const existing = document.getElementById('deleteConfirmWidget');
    if (existing) existing.remove();
    
    const overlay = document.createElement('div');
    overlay.id = 'deleteConfirmWidget';
    overlay.style.cssText = `
        position:fixed;top:0;left:0;right:0;bottom:0;
        background:rgba(0,0,0,0.7);z-index:200000;
        display:flex;align-items:center;justify-content:center;
        backdrop-filter:blur(4px);
    `;
    
    const modal = document.createElement('div');
    modal.style.cssText = `
        background:rgba(30,30,30,0.98);border:1px solid rgba(255,255,255,0.15);
        border-radius:16px;padding:24px;min-width:320px;max-width:400px;
        box-shadow:0 16px 48px rgba(0,0,0,0.6);
    `;
    
    modal.innerHTML = `
        <div style="font-size:18px;font-weight:600;color:var(--text-primary);margin-bottom:12px;">
            🗑 Удалить обращение?
        </div>
        <div style="font-size:14px;color:var(--text-secondary);margin-bottom:20px;line-height:1.5;">
            Это действие удалит обращение и все прикреплённые фото. Действие необратимо.
        </div>
        <div style="display:flex;gap:10px;justify-content:flex-end;">
            <button id="deleteCancelBtn" style="padding:10px 20px;border-radius:10px;border:1px solid rgba(255,255,255,0.15);background:rgba(255,255,255,0.06);color:var(--text-primary);font-size:14px;cursor:pointer;">
                Отмена
            </button>
            <button id="deleteConfirmBtn" style="padding:10px 20px;border-radius:10px;border:none;background:var(--accent-red);color:#fff;font-size:14px;font-weight:600;cursor:pointer;">
                Удалить
            </button>
        </div>
    `;
    
    overlay.appendChild(modal);
    document.body.appendChild(overlay);
    
    // Event handlers
    document.getElementById('deleteCancelBtn').onclick = () => {
        overlay.remove();
        pendingDeleteRequestId = null;
    };
    
    document.getElementById('deleteConfirmBtn').onclick = () => {
        overlay.remove();
        pendingDeleteRequestId = null;
        confirmDeleteRequest(requestId);
    };
    
    overlay.onclick = (e) => {
        if (e.target === overlay) {
            overlay.remove();
            pendingDeleteRequestId = null;
        }
    };
}

/** Confirm delete request (called from widget) */
async function confirmDeleteRequest(requestId) {
    const request = supportRequestsData.find(r => r.id === requestId);
    if (!request) return;
    
    try {
        // Delete photos from Storage
        if (request.photos && request.photos.length > 0) {
            const paths = request.photos.map(url => {
                try {
                    const urlObj = new URL(url);
                    return urlObj.pathname.replace(/^\//, '');
                } catch { return null; }
            }).filter(Boolean);
            
            if (paths.length > 0) {
                await db.storage.from('chat-images').remove(paths).catch(e => console.warn('[support-requests] delete photos error:', e));
            }
        }
        
        // Delete from DB
        await db.from('support_requests').delete().eq('id', requestId);
        
        // Remove from local data
        supportRequestsData = supportRequestsData.filter(r => r.id !== requestId);
        renderSupportRequests();
        
        // Update admin badge
        if (typeof updateAdminBadge === 'function') {
            updateAdminBadge();
        }
        
        console.log('[support-requests] deleted via widget:', requestId);
    } catch (e) {
        console.error('[support-requests] delete error:', e);
        alert('Ошибка при удалении обращения');
    }
}

/** Clean up resolved requests older than 14 days */
function cleanupOldResolvedRequests() {
    if (!currentUser || !currentUser.is_admin) return;
    
    const cutoff = new Date();
    cutoff.setDate(cutoff.getDate() - 14);
    
    const oldDone = supportRequestsData.filter(r => 
        r.status === 'done' && r.created_at && new Date(r.created_at) < cutoff
    );
    
    // Also clean cancelled requests older than 14 days
    const oldCancelled = supportRequestsData.filter(r => 
        r.status === 'cancelled' && r.cancelled_at && new Date(r.cancelled_at) < cutoff
    );
    
    const toClean = [...oldDone, ...oldCancelled];
    if (toClean.length === 0) return;
    
    console.log('[support-requests] Cleaning up', toClean.length, 'old resolved requests');
    
    toClean.forEach(async (request) => {
        try {
            if (request.photos && request.photos.length > 0) {
                const paths = request.photos.map(url => {
                    try {
                        const urlObj = new URL(url);
                        return urlObj.pathname.replace(/^\//, '');
                    } catch { return null; }
                }).filter(Boolean);
                
                if (paths.length > 0) {
                    await db.storage.from('chat-images').remove(paths).catch(e => console.warn('[support-requests] storage delete error:', e));
                }
            }
            
            await db.from('support_requests').delete().eq('id', request.id).catch(e => console.warn('[support-requests] db delete error:', e));
        } catch (e) {
            console.error('[support-requests] cleanup error:', e);
        }
    });
    
    loadSupportRequests();
}

/** Load all support requests from Supabase */
async function loadSupportRequests() {
    if (!currentUser || !currentUser.is_admin) return;
    
    try {
        const { data, error } = await db
            .from('support_requests')
            .select('*')
            .order('created_at', { ascending: supportRequestsSort === 'asc' });
        
        if (error) {
            console.warn('[support-requests] load error:', error);
            return;
        }
        
        supportRequestsData = data || [];
        
        // Cleanup old resolved requests
        cleanupOldResolvedRequests();
        
        renderSupportRequests();
    } catch (e) {
        console.warn('[support-requests] load exception:', e);
    }
}

/** Load user's own support requests */
async function loadMySupportRequests() {
    if (!currentUser) return;
    
    try {
        const { data, error } = await db
            .from('support_requests')
            .select('*')
            .eq('user_id', currentUser.id)
            .order('created_at', { ascending: false });
        
        if (error) {
            console.warn('[my-requests] load error:', error);
            return;
        }
        
        // Cache for context menu
        myRequestsCache = data || [];
        
        renderMySupportRequests(myRequestsCache);
        
        // Update badge after loading
        updateMyRequestsBadge();
    } catch (e) {
        console.warn('[my-requests] load exception:', e);
    }
}

/** Update badge for "Мои обращения" button */
async function updateMyRequestsBadge() {
    if (!currentUser) return;
    const badge = document.getElementById('myRequestsBadge');
    if (!badge) return;
    try {
        const { count, error } = await db
            .from('support_requests')
            .select('id', { count: 'exact', head: true })
            .eq('user_id', currentUser.id)
            .eq('has_unread_reply', true);
        if (error) return;
        if (count > 0) {
            badge.textContent = count;
            badge.style.display = 'inline';
        } else {
            badge.style.display = 'none';
        }
    } catch(e) {}
}

/** Mark all user requests as read from Help panel */
async function markAllMyRequestsRead() {
    if (!currentUser) return;
    try {
        const { error } = await db
            .from('support_requests')
            .update({ has_unread_reply: false })
            .eq('user_id', currentUser.id);
        
        if (error) throw error;
        
        // Update cache
        if (myRequestsCache) {
            myRequestsCache.forEach(r => { r.has_unread_reply = false; });
        }
        
        loadMySupportRequests();
        console.log('[support-requests] all marked as read');
    } catch (e) {
        console.error('[support-requests] mark read error:', e);
        alert('Ошибка при отметке прочитанным');
    }
}

/** Get topic label */
function getTopicLabel(topic) {
    const labels = {
        bug: '🐛 Баг / Ошибка',
        question: '💡 Вопрос',
        suggestion: '💬 Предложение',
        other: '📋 Другое'
    };
    return labels[topic] || topic;
}

/** Get status label */
function getStatusLabel(status) {
    const labels = {
        new: '🔴 Новый',
        in_progress: '🟡 Уточняем',
        done: '🟢 Завершён',
        cancelled: '🟠 Отменён',
        deleted: '⚫ Удалён'
    };
    return labels[status] || status;
}

/** Get status CSS class */
function getStatusClass(status) {
    const classes = {
        new: 'status-new',
        in_progress: 'status-in-progress',
        done: 'status-done',
        cancelled: 'status-cancelled',
        deleted: 'status-deleted'
    };
    return classes[status] || '';
}

/** Render support requests list (grouped by user) */
function renderSupportRequests() {
    const container = document.getElementById('supportRequestsList');
    if (!container) return;
    
    // Filter
    let filtered = supportRequestsData;
    if (supportRequestsFilter === 'new') {
        filtered = supportRequestsData.filter(r => r.status === 'new');
    } else if (supportRequestsFilter === 'done') {
        filtered = supportRequestsData.filter(r => r.status === 'done');
    } else if (supportRequestsFilter === 'all') {
        filtered = supportRequestsData.filter(r => r.status !== 'done');
    }
    
    // Update counter
    const countEl = document.getElementById('supportRequestsCount');
    if (countEl) {
        countEl.textContent = filtered.length;
    }
    
    if (filtered.length === 0) {
        container.innerHTML = '<div class="empty-state">Нет обращений</div>';
        return;
    }
    
    // Group by user_id
    const userGroups = {};
    filtered.forEach(request => {
        const key = request.user_id;
        if (!userGroups[key]) {
            userGroups[key] = {
                user_id: request.user_id,
                username: request.username,
                handle: request.handle,
                email: request.email,
                requests: []
            };
        }
        userGroups[key].requests.push(request);
    });
    
    container.innerHTML = '';
    
    Object.values(userGroups).forEach(group => {
        const groupDiv = document.createElement('div');
        groupDiv.className = 'support-user-group';
        
        const totalReqs = group.requests.length;
        const newReqs = group.requests.filter(r => r.status === 'new').length;
        const latestTime = group.requests
            .map(r => r.created_at ? new Date(r.created_at).getTime() : 0)
            .reduce((a, b) => Math.max(a, b), 0);
        const latestTimeStr = latestTime > 0 
            ? new Date(latestTime).toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })
            : '';
        
        let html = `
            <div class="support-group-header" onclick="toggleGroup(this)" style="cursor:pointer;">
                <div class="support-group-user-info">
                    <span class="support-group-avatar">👤</span>
                    <div>
                        <div class="support-group-name">${escapeHtml(group.username)} <span style="color:var(--text-secondary);font-weight:400;">@${escapeHtml(group.handle)}</span></div>
                        <div class="support-group-meta">
                            <span>${totalReqs} ${getRequestsWord(totalReqs)}</span>
                            ${newReqs > 0 ? `<span style="color:var(--accent-red);margin-left:8px;">${newReqs} новых</span>` : ''}
                            <span style="margin-left:auto;font-size:11px;color:var(--text-secondary);">${latestTimeStr}</span>
                        </div>
                    </div>
                    <span class="support-group-arrow" style="margin-left:auto;font-size:12px;transition:transform 0.2s;">▼</span>
                </div>
            </div>
            <div class="support-group-requests" style="display:none;margin-top:8px;">
        `;
        
        group.requests.forEach(request => {
            const timeStr = request.created_at 
                ? new Date(request.created_at).toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })
                : '';
            
            const photosHtml = (request.photos && request.photos.length > 0)
                ? `<div class="support-request-photos" style="display:flex;gap:6px;flex-wrap:wrap;margin-top:8px;">
                        ${request.photos.map((url, i) => 
                            `<img src="${url}" class="support-request-photo-thumb" onclick="openSupportPhotoViewer('${url}')" alt="Фото ${i+1}" style="width:60px;height:60px;object-fit:cover;border-radius:8px;cursor:pointer;transition:transform 0.2s;" onmouseover="this.style.transform='scale(1.05)'" onmouseout="this.style.transform='scale(1)'">`
                        ).join('')}
                   </div>`
                : '';
            
            const textHtml = request.text 
                ? `<div style="padding:10px;background:rgba(255,255,255,0.04);border-radius:8px;font-size:14px;line-height:1.5;white-space:pre-wrap;max-height:120px;overflow-y:auto;">${escapeHtml(request.text)}</div>`
                : '';
            
            const adminReplyHtml = request.admin_reply
                ? `<div class="admin-reply-box" style="margin-top:8px;padding:10px;background:rgba(0,122,255,0.1);border:1px solid rgba(0,122,255,0.3);border-radius:8px;font-size:13px;line-height:1.5;">
                        <div style="font-size:11px;color:var(--accent-blue);margin-bottom:4px;font-weight:600;">💬 Ответ администратора</div>
                        ${escapeHtml(request.admin_reply)}
                        ${request.reply_photos && request.reply_photos.length > 0 ? `<div style="display:flex;gap:6px;margin-top:6px;">${request.reply_photos.map((url, i) => `<img src="${url}" style="width:50px;height:50px;object-fit:cover;border-radius:6px;cursor:pointer;" onclick="openSupportPhotoViewer('${url}')">`).join('')}</div>` : ''}
                   </div>`
                : '';
            
            const clientReplyHtml = request.client_reply
                ? `<div class="client-reply-box" style="margin-top:8px;padding:10px;background:rgba(40,40,40,0.6);border:1px solid rgba(255,255,255,0.1);border-radius:8px;font-size:13px;line-height:1.5;">
                        <div style="font-size:11px;color:var(--text-secondary);margin-bottom:4px;">👤 Ответ клиента</div>
                        ${escapeHtml(request.client_reply)}
                        ${request.client_reply_photos && request.client_reply_photos.length > 0 ? `<div style="display:flex;gap:6px;margin-top:6px;">${request.client_reply_photos.map((url, i) => `<img src="${url}" style="width:50px;height:50px;object-fit:cover;border-radius:6px;cursor:pointer;" onclick="openSupportPhotoViewer('${url}')">`).join('')}</div>` : ''}
                   </div>`
                : '';
            
            html += `
                <div class="support-request-item" data-id="${request.id}" oncontextmenu="event.preventDefault(); showIndividualRequestContextMenu(event, '${request.id}')" style="margin-top:6px;">
                    <div class="support-request-header">
                        <span class="support-request-topic">${getTopicLabel(request.topic)}</span>
                        <span class="support-request-status ${getStatusClass(request.status)}" onclick="event.stopPropagation();cycleSupportRequestStatus(${request.id})" style="cursor:pointer;" title="Нажмите для смены статуса">${getStatusLabel(request.status)}</span>
                        <span class="support-request-time" style="font-size:11px;color:var(--text-secondary);margin-left:auto;">${timeStr}</span>
                    </div>
                    <div class="request-user-info">${escapeHtml(request.username)} (@${escapeHtml(request.handle || 'anon')})</div>
                    ${textHtml}
                    ${photosHtml}
                    ${adminReplyHtml}
                    ${clientReplyHtml}
                    ${request.reply_text ? `<div class="user-reply-box" style="margin-top:8px;padding:10px;background:rgba(40,40,40,0.6);border:1px solid rgba(255,255,255,0.1);border-radius:8px;font-size:13px;line-height:1.5;"><div style="font-size:11px;color:var(--text-secondary);margin-bottom:4px;">👤 Ответ пользователя</div>${escapeHtml(request.reply_text)}${request.reply_photos && request.reply_photos.length > 0 ? `<div style="display:flex;gap:6px;margin-top:6px;">${request.reply_photos.map((url, i) => `<img src="${url}" style="width:50px;height:50px;object-fit:cover;border-radius:6px;cursor:pointer;" onclick="openSupportPhotoViewer('${url}')">`).join('')}</div>` : ''}</div>` : ''}
                </div>
            `;
        });
        
        html += '</div>';
        groupDiv.innerHTML = html;
        
        // Context menu on right click (on group header)
        const header = groupDiv.querySelector('.support-group-header');
        header.addEventListener('contextmenu', (e) => {
            e.preventDefault();
            showGroupContextMenu(e, group);
        });
        
        container.appendChild(groupDiv);
    });
}

/** Toggle group expand/collapse */
function toggleGroup(headerEl) {
    const groupDiv = headerEl.closest('.support-user-group');
    const requestsContainer = groupDiv.querySelector('.support-group-requests');
    const arrow = headerEl.querySelector('.support-group-arrow');
    
    if (requestsContainer.style.display === 'none') {
        requestsContainer.style.display = 'block';
        arrow.style.transform = 'rotate(180deg)';
    } else {
        requestsContainer.style.display = 'none';
        arrow.style.transform = 'rotate(0deg)';
    }
}

/** Get plural form for requests count */
function getRequestsWord(count) {
    const lastDigit = count % 10;
    const lastTwoDigits = count % 100;
    if (lastTwoDigits >= 11 && lastTwoDigits <= 19) return 'обращений';
    if (lastDigit === 1) return 'обращение';
    if (lastDigit >= 2 && lastDigit <= 4) return 'обращения';
    return 'обращений';
}

/** Cycle support request status: new → in_progress → done → new */
async function cycleSupportRequestStatus(requestId) {
    const request = supportRequestsData.find(r => r.id === requestId);
    if (!request) return;
    
    const statusOrder = ['new', 'in_progress', 'done'];
    const currentIdx = statusOrder.indexOf(request.status);
    const newStatus = statusOrder[(currentIdx + 1) % statusOrder.length];
    
    try {
        const { error } = await db
            .from('support_requests')
            .update({ status: newStatus })
            .eq('id', requestId);
        
        if (error) throw error;
        
        request.status = newStatus;
        renderSupportRequests();
        console.log('[support-requests] status updated:', requestId, '→', newStatus);
    } catch (e) {
        console.error('[support-requests] status update error:', e);
        alert('Ошибка при обновлении статуса');
    }
}

/** Delete support request — triggers widget */
function deleteSupportRequest(requestId) {
    showDeleteConfirmWidget(requestId);
}

/** Show context menu for support request (right click) */
function showSupportRequestContextMenu(event, request) {
    // Remove existing context menu
    const existing = document.querySelector('.support-context-menu');
    if (existing) existing.remove();
    
    const menu = document.createElement('div');
    menu.className = 'support-context-menu';
    menu.style.cssText = `
        position:fixed;
        left:${event.clientX}px;
        top:${event.clientY}px;
        background:rgba(30,30,30,0.98);
        border:1px solid rgba(255,255,255,0.15);
        border-radius:12px;
        padding:6px;
        min-width:200px;
        z-index:100002;
        backdrop-filter:blur(20px);
        box-shadow:0 8px 32px rgba(0,0,0,0.5);
    `;
    
    const statusOptions = [
        { status: 'new', label: '🔴 Новый', action: () => changeRequestStatus(request.id, 'new') },
        { status: 'in_progress', label: '🟡 В работе', action: () => changeRequestStatus(request.id, 'in_progress') },
        { status: 'done', label: '🟢 Решённые', action: () => changeRequestStatus(request.id, 'done') }
    ];
    
    statusOptions.forEach(opt => {
        const btn = document.createElement('button');
        btn.style.cssText = `
            display:block;width:100%;padding:10px 14px;border:none;background:transparent;
            color:var(--text-primary);font-size:14px;text-align:left;cursor:pointer;
            border-radius:8px;transition:background 0.2s;white-space:nowrap;
        `;
        btn.textContent = opt.label;
        if (request.status === opt.status) {
            btn.style.background = 'rgba(255,255,255,0.1)';
        }
        btn.onmouseover = () => btn.style.background = 'rgba(255,255,255,0.08)';
        btn.onmouseout = () => {
            if (request.status !== opt.status) btn.style.background = 'transparent';
        };
        btn.onclick = () => {
            menu.remove();
            opt.action();
        };
        menu.appendChild(btn);
    });
    
    // Admin reply option
    const replyBtn = document.createElement('button');
    replyBtn.style.cssText = `
        display:block;width:100%;padding:10px 14px;border:none;background:transparent;
        color:var(--accent-blue);font-size:14px;text-align:left;cursor:pointer;
        border-radius:8px;transition:background 0.2s;margin-top:2px;
    `;
    replyBtn.textContent = '💬 Ответить';
    replyBtn.onmouseover = () => replyBtn.style.background = 'rgba(0,122,255,0.15)';
    replyBtn.onmouseout = () => replyBtn.style.background = 'transparent';
    replyBtn.onclick = () => {
        menu.remove();
        openAdminReplySidebar(request.id);
    };
    menu.appendChild(replyBtn);
    
    // Delete option
    const deleteBtn = document.createElement('button');
    deleteBtn.style.cssText = `
        display:block;width:100%;padding:10px 14px;border:none;background:transparent;
        color:var(--accent-red);font-size:14px;text-align:left;cursor:pointer;
        border-radius:8px;transition:background 0.2s;margin-top:4px;border-top:1px solid rgba(255,255,255,0.1);
    `;
    deleteBtn.textContent = '🗑 Удалить обращение';
    deleteBtn.onmouseover = () => deleteBtn.style.background = 'rgba(255,80,80,0.15)';
    deleteBtn.onmouseout = () => deleteBtn.style.background = 'transparent';
    deleteBtn.onclick = () => {
        menu.remove();
        deleteSupportRequest(request.id);
    };
    menu.appendChild(deleteBtn);
    
    document.body.appendChild(menu);
    
    // Close on click outside
    setTimeout(() => {
        const handler = (e) => {
            if (!menu.contains(e.target)) {
                menu.remove();
                document.removeEventListener('click', handler);
            }
        };
        document.addEventListener('click', handler);
    }, 10);
}

/** Show context menu for individual support request (right click) */
function showIndividualRequestContextMenu(event, requestId) {
    closeAllContextMenus();
    
    const request = supportRequestsData.find(r => r.id == requestId);
    if (!request) return;
    
    const menu = document.createElement('div');
    menu.className = 'support-context-menu';
    menu.style.cssText = `
        position:fixed;
        left:${event.clientX}px;
        top:${event.clientY}px;
        background:rgba(30,30,30,0.98);
        border:1px solid rgba(255,255,255,0.15);
        border-radius:12px;
        padding:6px;
        min-width:200px;
        z-index:100002;
        backdrop-filter:blur(20px);
        box-shadow:0 8px 32px rgba(0,0,0,0.5);
    `;
    
    const statusOptions = [
        { status: 'new', label: '🔴 Новый', action: () => changeGroupStatus([request.id], 'new') },
        { status: 'in_progress', label: '🟡 В работе', action: () => changeGroupStatus([request.id], 'in_progress') },
        { status: 'done', label: '🟢 Решённые', action: () => changeGroupStatus([request.id], 'done') }
    ];
    
    statusOptions.forEach(opt => {
        const btn = document.createElement('button');
        btn.style.cssText = `
            display:block;width:100%;padding:10px 14px;border:none;background:transparent;
            color:var(--text-primary);font-size:14px;text-align:left;cursor:pointer;
            border-radius:8px;transition:background 0.2s;white-space:nowrap;
        `;
        btn.textContent = opt.label;
        if (request.status === opt.status) {
            btn.style.background = 'rgba(255,255,255,0.1)';
        }
        btn.onmouseover = () => btn.style.background = 'rgba(255,255,255,0.08)';
        btn.onmouseout = () => {
            if (request.status !== opt.status) btn.style.background = 'transparent';
        };
        btn.onclick = () => { menu.remove(); opt.action(); };
        menu.appendChild(btn);
    });
    
    // Reply option
    const replyBtn = document.createElement('button');
    replyBtn.style.cssText = `
        display:block;width:100%;padding:10px 14px;border:none;background:transparent;
        color:var(--accent-blue);font-size:14px;text-align:left;cursor:pointer;
        border-radius:8px;transition:background 0.2s;margin-top:4px;
    `;
    replyBtn.textContent = '💬 Ответить';
    replyBtn.onmouseover = () => replyBtn.style.background = 'rgba(0,122,255,0.15)';
    replyBtn.onmouseout = () => replyBtn.style.background = 'transparent';
    replyBtn.onclick = () => { menu.remove(); openAdminReplySidebar(request.id); };
    menu.appendChild(replyBtn);
    
    // Delete option
    const deleteBtn = document.createElement('button');
    deleteBtn.style.cssText = `
        display:block;width:100%;padding:10px 14px;border:none;background:transparent;
        color:var(--accent-red);font-size:14px;text-align:left;cursor:pointer;
        border-radius:8px;transition:background 0.2s;margin-top:4px;border-top:1px solid rgba(255,255,255,0.1);
    `;
    deleteBtn.textContent = '🗑 Удалить';
    deleteBtn.onmouseover = () => deleteBtn.style.background = 'rgba(255,80,80,0.15)';
    deleteBtn.onmouseout = () => deleteBtn.style.background = 'transparent';
    deleteBtn.onclick = () => { menu.remove(); deleteGroupRequests([request.id]); };
    menu.appendChild(deleteBtn);
    
    document.body.appendChild(menu);
    
    setTimeout(() => {
        const handler = (e) => {
            if (!menu.contains(e.target)) {
                menu.remove();
                document.removeEventListener('click', handler);
            }
        };
        document.addEventListener('click', handler);
    }, 10);
}

/** Show context menu for user group (right click on group header) */
function showGroupContextMenu(event, group) {
    closeAllContextMenus();
    
    const menu = document.createElement('div');
    menu.className = 'support-context-menu';
    menu.style.cssText = `
        position:fixed;
        left:${event.clientX}px;
        top:${event.clientY}px;
        background:rgba(30,30,30,0.98);
        border:1px solid rgba(255,255,255,0.15);
        border-radius:12px;
        padding:6px;
        min-width:220px;
        z-index:100002;
        backdrop-filter:blur(20px);
        box-shadow:0 8px 32px rgba(0,0,0,0.5);
    `;
    
    const statusOptions = [
        { status: 'new', label: '🔴 Новый', action: () => changeGroupStatus(group.requests.map(r => r.id), 'new') },
        { status: 'in_progress', label: '🟡 В работе', action: () => changeGroupStatus(group.requests.map(r => r.id), 'in_progress') },
        { status: 'done', label: '🟢 Решённые', action: () => changeGroupStatus(group.requests.map(r => r.id), 'done') }
    ];
    
    statusOptions.forEach(opt => {
        const btn = document.createElement('button');
        btn.style.cssText = `
            display:block;width:100%;padding:10px 14px;border:none;background:transparent;
            color:var(--text-primary);font-size:14px;text-align:left;cursor:pointer;
            border-radius:8px;transition:background 0.2s;white-space:nowrap;
        `;
        btn.textContent = opt.label;
        btn.onmouseover = () => btn.style.background = 'rgba(255,255,255,0.08)';
        btn.onmouseout = () => btn.style.background = 'transparent';
        btn.onclick = () => { menu.remove(); opt.action(); };
        menu.appendChild(btn);
    });
    
    // Delete all option
    const deleteBtn = document.createElement('button');
    deleteBtn.style.cssText = `
        display:block;width:100%;padding:10px 14px;border:none;background:transparent;
        color:var(--accent-red);font-size:14px;text-align:left;cursor:pointer;
        border-radius:8px;transition:background 0.2s;margin-top:4px;border-top:1px solid rgba(255,255,255,0.1);
    `;
    deleteBtn.textContent = '🗑 Удалить все';
    deleteBtn.onmouseover = () => deleteBtn.style.background = 'rgba(255,80,80,0.15)';
    deleteBtn.onmouseout = () => deleteBtn.style.background = 'transparent';
    deleteBtn.onclick = () => { menu.remove(); deleteGroupRequests(group.requests.map(r => r.id)); };
    menu.appendChild(deleteBtn);
    
    document.body.appendChild(menu);
    
    setTimeout(() => {
        const handler = (e) => {
            if (!menu.contains(e.target)) {
                menu.remove();
                document.removeEventListener('click', handler);
            }
        };
        document.addEventListener('click', handler);
    }, 10);
}

/** Close all context menus */
function closeAllContextMenus() {
    document.querySelectorAll('.support-context-menu, .client-context-menu').forEach(m => m.remove());
}

/** Load conversation thread for a request */
async function loadConversationThread(requestId) {
    try {
        const { data, error } = await db
            .from('support_request_messages')
            .select('*')
            .eq('request_id', requestId)
            .order('created_at', { ascending: true });
        
        if (error) {
            console.warn('[support-requests] load thread error:', error);
            return [];
        }
        
        return data || [];
    } catch (e) {
        console.warn('[support-requests] load thread exception:', e);
        return [];
    }
}

/** Add message to conversation thread */
async function addSupportMessage(requestId, sender, text, photos = []) {
    try {
        const { error } = await db
            .from('support_request_messages')
            .insert({ request_id: requestId, sender, text, photos: JSON.stringify(photos) });
        
        if (error) throw error;
        
        console.log('[support-requests] message added:', requestId, sender);
    } catch (e) {
        console.error('[support-requests] add message error:', e);
        throw e;
    }
}

/** Delete message from conversation thread */
async function deleteSupportMessage(messageId) {
    try {
        const { error } = await db
            .from('support_request_messages')
            .delete()
            .eq('id', messageId);
        
        if (error) throw error;
        
        console.log('[support-requests] message deleted:', messageId);
    } catch (e) {
        console.error('[support-requests] delete message error:', e);
        throw e;
    }
}

/** Change status for multiple requests (group action) */
async function changeGroupStatus(requestIds, newStatus) {
    try {
        const { error } = await db
            .from('support_requests')
            .update({ status: newStatus })
            .in('id', requestIds);
        
        if (error) throw error;
        
        requestIds.forEach(id => {
            const req = supportRequestsData.find(r => r.id == id);
            if (req) req.status = newStatus;
        });
        
        renderSupportRequests();
        console.log('[support-requests] group status changed:', requestIds.length, '→', newStatus);
    } catch (e) {
        console.error('[support-requests] group status update error:', e);
        alert('Ошибка при обновлении статуса');
    }
}

/** Delete multiple requests (group action) */
async function deleteGroupRequests(requestIds) {
    if (requestIds.length === 0) return;
    
    // If single request, use the widget
    if (requestIds.length === 1) {
        showDeleteConfirmWidget(requestIds[0]);
        return;
    }
    
    // For multiple, confirm once then delete all
    if (!confirm(`Удалить ${requestIds.length} обращений?`)) return;
    
    try {
        // Delete photos from Storage for all requests
        const allRequests = requestIds.map(id => supportRequestsData.find(r => r.id == id)).filter(Boolean);
        for (const req of allRequests) {
            if (req.photos && req.photos.length > 0) {
                const paths = req.photos.map(url => {
                    try {
                        const urlObj = new URL(url);
                        return urlObj.pathname.replace(/^\//, '');
                    } catch { return null; }
                }).filter(Boolean);
                
                if (paths.length > 0) {
                    await db.storage.from('chat-images').remove(paths).catch(e => console.warn('[support-requests] delete photos error:', e));
                }
            }
        }
        
        // Delete from DB
        await db.from('support_requests').delete().in('id', requestIds);
        
        // Remove from local data
        supportRequestsData = supportRequestsData.filter(r => !requestIds.includes(r.id));
        renderSupportRequests();
        
        console.log('[support-requests] deleted group:', requestIds.length, 'requests');
    } catch (e) {
        console.error('[support-requests] delete group error:', e);
        alert('Ошибка при удалении обращений');
    }
}

/** Open admin reply sidebar panel */
function openAdminReplySidebar(requestId) {
    currentReplyRequestId = requestId;
    adminReplyFiles = [];
    
    const request = supportRequestsData.find(r => r.id === requestId);
    if (!request) return;
    
    const panel = document.getElementById('adminReplyPanel');
    if (!panel) return;
    
    const target = document.getElementById('adminReplyTarget');
    if (target) {
        target.innerHTML = `${escapeHtml(request.username)} (@${escapeHtml(request.handle)}) — ${getTopicLabel(request.topic)}`;
    }
    
    showSidebarPanel('admin-reply');
}

/** Close admin reply panel */
function closeAdminReplyPanel() {
    currentReplyRequestId = null;
    adminReplyFiles.forEach(f => URL.revokeObjectURL(f.url));
    adminReplyFiles = [];
    const textarea = document.getElementById('adminReplyTextarea');
    if (textarea) textarea.value = '';
    const previews = document.getElementById('adminReplyPreviews');
    if (previews) { previews.style.display = 'none'; previews.innerHTML = ''; }
    const fileInput = document.getElementById('adminReplyFileInput');
    if (fileInput) fileInput.value = '';
    showSidebarPanel('support-requests');
}

/** Handle file selection for admin reply */
function handleAdminReplyFiles(event) {
    const files = event.target.files;
    const previews = document.getElementById('adminReplyPreviews');
    if (!previews) return;
    
    for (let i = 0; i < files.length; i++) {
        const file = files[i];
        const url = URL.createObjectURL(file);
        adminReplyFiles.push({ file, url });
        
        const imgWrapper = document.createElement('div');
        imgWrapper.style.cssText = 'position:relative;display:inline-block;';
        
        const img = document.createElement('img');
        img.src = url;
        img.style.cssText = 'width:60px;height:60px;object-fit:cover;border-radius:8px;cursor:pointer;';
        img.onclick = () => openSupportPhotoViewer(url);
        
        const removeBtn = document.createElement('button');
        removeBtn.textContent = '✕';
        removeBtn.style.cssText = 'position:absolute;top:-6px;right:-6px;width:20px;height:20px;border-radius:50%;background:rgba(255,0,0,0.8);color:#fff;border:none;cursor:pointer;font-size:12px;display:flex;align-items:center;justify-content:center;';
        removeBtn.onclick = (e) => {
            e.stopPropagation();
            const idx = adminReplyFiles.findIndex(f => f.url === url);
            if (idx > -1) {
                URL.revokeObjectURL(adminReplyFiles[idx].url);
                adminReplyFiles.splice(idx, 1);
                imgWrapper.remove();
                if (adminReplyFiles.length === 0) {
                    previews.style.display = 'none';
                }
            }
        };
        
        imgWrapper.appendChild(img);
        imgWrapper.appendChild(removeBtn);
        previews.appendChild(imgWrapper);
    }
    
    previews.style.display = 'flex';
    // Reset file input
    event.target.value = '';
}

/** Submit admin reply from sidebar panel */
async function submitAdminReply() {
    if (!currentReplyRequestId) return;
    const textarea = document.getElementById('adminReplyTextarea');
    const sendBtn = document.getElementById('adminReplySendBtn');
    const text = textarea ? textarea.value.trim() : '';
    
    if (!text && adminReplyFiles.length === 0) return;
    
    if (sendBtn) { sendBtn.disabled = true; sendBtn.textContent = 'Отправка...'; }
    
    try {
        const photoUrls = [];
        for (let i = 0; i < adminReplyFiles.length; i++) {
            const url = await uploadSupportPhoto(adminReplyFiles[i].file, i + 100);
            if (url) photoUrls.push(url);
        }
        
        // Add to conversation thread
        await addSupportMessage(currentReplyRequestId, 'admin', text, photoUrls);
        
        // Also update admin_reply field for backward compatibility
        const { error } = await db
            .from('support_requests')
            .update({ admin_reply: text, reply_photos: photoUrls, has_unread_reply: true, status: 'in_progress' })
            .eq('id', currentReplyRequestId);
        
        if (error) throw error;
        
        const req = supportRequestsData.find(r => r.id === currentReplyRequestId);
        if (req) { req.admin_reply = text; req.reply_photos = photoUrls; req.has_unread_reply = true; req.status = 'in_progress'; }
        
        renderSupportRequests();
        closeAdminReplyPanel();
    } catch (e) {
        console.error('[support-requests] reply error:', e);
        alert('Ошибка при отправке ответа');
    } finally {
        if (sendBtn) { sendBtn.disabled = false; sendBtn.textContent = 'Отправить'; }
    }
}

/** Change support request status */
async function changeRequestStatus(requestId, newStatus) {
    const request = supportRequestsData.find(r => r.id === requestId);
    if (!request) return;
    
    try {
        const { error } = await db
            .from('support_requests')
            .update({ status: newStatus })
            .eq('id', requestId);
        
        if (error) throw error;
        
        request.status = newStatus;
        renderSupportRequests();
        console.log('[support-requests] status changed:', requestId, '→', newStatus);
    } catch (e) {
        console.error('[support-requests] status update error:', e);
        alert('Ошибка при обновлении статуса');
    }
}

/** Filter support requests by status */
function filterSupportRequests(filter) {
    supportRequestsFilter = filter;
    
    // Update filter buttons
    document.querySelectorAll('.support-filter-btn').forEach(btn => {
        btn.classList.remove('active');
        if (btn.dataset.filter === filter) {
            btn.classList.add('active');
        }
    });
    
    renderSupportRequests();
}

/** Toggle sort order: newest first / oldest first */
function toggleSupportRequestsSort() {
    supportRequestsSort = supportRequestsSort === 'desc' ? 'asc' : 'desc';
    loadSupportRequests();
}

/** Open support photo in media viewer (with zoom/pan) */
function openSupportPhotoViewer(url) {
    if (typeof openMedia === 'function') {
        openMedia(url);
    } else {
        window.open(url, '_blank');
    }
}

/** Open support requests admin panel */
function openSupportRequestsPanel() {
    if (!currentUser || !currentUser.is_admin) return;
    showSidebarPanel('support-requests');
    loadSupportRequests();
    updateAdminBadge();
}

/** Close support requests panel */
function closeSupportRequestsPanel() {
    showSidebarPanel('support');
}

/** Render user's own support requests */
function renderMySupportRequests(requests) {
    const container = document.getElementById('mySupportRequestsList');
    if (!container) return;
    
    // Filter out deleted requests for client view
    const activeRequests = requests.filter(r => r.status !== 'deleted');
    
    if (activeRequests.length === 0) {
        container.innerHTML = '<div class="empty-state">У вас пока нет обращений</div>';
        return;
    }
    
    container.innerHTML = '';
    activeRequests.forEach(request => {
        const div = document.createElement('div');
        div.className = 'my-support-request-item';
        
        const timeStr = request.created_at 
            ? new Date(request.created_at).toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' })
            : '';
        
        const readIndicator = request.has_unread_reply 
            ? '<span class="read-indicator" title="Непрочитанный ответ"></span>' 
            : '';
        
        const statusClass = getStatusClass(request.status);
        
        // Cancelled badge
        const cancelledBadge = request.status === 'cancelled' && request.cancelled_at
            ? `<span class="status-cancelled" style="margin-left:6px;">Отменён</span>`
            : '';
        
        const adminReplyHtml = request.admin_reply
            ? `<div class="admin-reply-box" style="margin-top:8px;padding:10px;background:rgba(0,122,255,0.1);border:1px solid rgba(0,122,255,0.3);border-radius:8px;font-size:13px;line-height:1.5;">
                    <div style="font-size:11px;color:var(--accent-blue);margin-bottom:4px;font-weight:600;">💬 Ответ администратора</div>
                    ${escapeHtml(request.admin_reply)}
                    ${request.reply_photos && request.reply_photos.length > 0 ? `<div style="display:flex;gap:6px;margin-top:6px;">${request.reply_photos.map((url, i) => `<img src="${url}" style="width:50px;height:50px;object-fit:cover;border-radius:6px;cursor:pointer;" onclick="openSupportPhotoViewer('${url}')">`).join('')}</div>` : ''}
               </div>`
            : '';
        
        // Client reply display (if client previously replied)
        const clientReplyHtml = request.client_reply
            ? `<div class="client-reply-box" style="margin-top:8px;padding:10px;background:rgba(40,40,40,0.6);border:1px solid rgba(255,255,255,0.1);border-radius:8px;font-size:13px;line-height:1.5;">
                    <div style="font-size:11px;color:var(--text-secondary);margin-bottom:4px;">👤 Ваш ответ</div>
                    ${escapeHtml(request.client_reply)}
                    ${request.client_reply_photos && request.client_reply_photos.length > 0 ? `<div style="display:flex;gap:6px;margin-top:6px;">${request.client_reply_photos.map((url, i) => `<img src="${url}" style="width:50px;height:50px;object-fit:cover;border-radius:6px;cursor:pointer;" onclick="openSupportPhotoViewer('${url}')">`).join('')}</div>` : ''}
               </div>`
            : '';
        
        // Reply form — shown when status is in_progress and admin has replied
        const replyFormHtml = (request.status === 'in_progress' && request.admin_reply)
            ? `<div id="clientReplyForm_${request.id}" style="margin-top:10px;padding:10px;background:rgba(74,140,255,0.08);border:1px solid rgba(74,140,255,0.2);border-radius:10px;">
                    <div style="font-size:13px;color:var(--accent-blue);margin-bottom:8px;">💬 Администратор уточняет — ответьте ниже:</div>
                    <textarea id="clientReplyTextarea_${request.id}" placeholder="Введите ваш ответ..." maxlength="1000" style="width:100%;height:70px;padding:10px;border-radius:10px;border:1px solid rgba(255,255,255,0.15);background:rgba(255,255,255,0.06);color:var(--text-primary);font-size:14px;font-family:inherit;resize:vertical;box-sizing:border-box;margin-bottom:8px;"></textarea>
                    <label style="font-size:13px;color:var(--text-secondary);cursor:pointer;display:inline-flex;align-items:center;gap:4px;">
                        📎 Прикрепить фото
                        <input type="file" id="clientReplyFileInput_${request.id}" accept="image/*" multiple style="display:none;" onchange="handleClientReplyPhotoPreview('${request.id}', event)">
                    </label>
                    <div id="clientReplyPreview_${request.id}" style="display:none;flex-wrap:wrap;gap:6px;margin-top:8px;"></div>
                    <button onclick="submitClientReply('${request.id}')" style="width:100%;padding:10px;border-radius:10px;border:none;background:var(--accent-blue);color:#fff;font-size:14px;font-weight:600;cursor:pointer;margin-top:8px;">Отправить ответ</button>
               </div>`
            : '';
        
        div.innerHTML = `
            <div class="my-request-header">
                <span class="my-request-topic">${getTopicLabel(request.topic)}</span>
                <span class="my-request-status ${statusClass}">${getStatusLabel(request.status)}${readIndicator}</span>
                ${cancelledBadge}
                <span class="my-request-time" style="font-size:11px;color:var(--text-secondary);margin-left:auto;">${timeStr}</span>
            </div>
            <div class="request-user-info">${escapeHtml(request.username)} (@${escapeHtml(request.handle || 'anon')})</div>
            ${request.text ? `<div style="padding:8px 0;font-size:14px;line-height:1.5;white-space:pre-wrap;">${escapeHtml(request.text)}</div>` : ''}
            ${adminReplyHtml}
            ${clientReplyHtml}
            ${replyFormHtml}
        `;
        
        // Right-click context menu
        div.addEventListener('contextmenu', (e) => {
            e.preventDefault();
            div._requestData = request;
            showClientRequestContextMenu(e, request.id, request);
        });
        
        container.appendChild(div);
    });
}

/** Handle client reply photo preview */
let clientReplyPreviewFiles = {};

function handleClientReplyPhotoPreview(requestId, event) {
    const files = event.target.files;
    const previewContainer = document.getElementById(`clientReplyPreview_${requestId}`);
    if (!previewContainer) return;
    
    if (!clientReplyPreviewFiles[requestId]) {
        clientReplyPreviewFiles[requestId] = [];
    }
    
    for (let i = 0; i < files.length; i++) {
        const file = files[i];
        const url = URL.createObjectURL(file);
        clientReplyPreviewFiles[requestId].push({ file, url });
        
        const imgWrapper = document.createElement('div');
        imgWrapper.style.cssText = 'position:relative;display:inline-block;';
        
        const img = document.createElement('img');
        img.src = url;
        img.style.cssText = 'width:60px;height:60px;object-fit:cover;border-radius:8px;cursor:pointer;';
        img.onclick = () => openSupportPhotoViewer(url);
        
        const removeBtn = document.createElement('button');
        removeBtn.textContent = '✕';
        removeBtn.style.cssText = 'position:absolute;top:-6px;right:-6px;width:20px;height:20px;border-radius:50%;background:rgba(255,0,0,0.8);color:#fff;border:none;cursor:pointer;font-size:12px;display:flex;align-items:center;justify-content:center;';
        removeBtn.onclick = (e) => {
            e.stopPropagation();
            const idx = clientReplyPreviewFiles[requestId].findIndex(f => f.url === url);
            if (idx > -1) {
                URL.revokeObjectURL(clientReplyPreviewFiles[requestId][idx].url);
                clientReplyPreviewFiles[requestId].splice(idx, 1);
                imgWrapper.remove();
                if (clientReplyPreviewFiles[requestId].length === 0) {
                    previewContainer.style.display = 'none';
                }
            }
        };
        
        imgWrapper.appendChild(img);
        imgWrapper.appendChild(removeBtn);
        previewContainer.appendChild(imgWrapper);
    }
    
    previewContainer.style.display = 'flex';
}

/** Open user's own requests panel */
function openMySupportRequestsPanel() {
    if (!currentUser) return;
    showSidebarPanel('my-support-requests');
    loadMySupportRequests();
}

/** Close user's requests panel */
function closeMySupportRequestsPanel() {
    showSidebarPanel('support');
}

// ========== CLIENT CONTEXT MENU & ACTIONS ==========

/** Show context menu for client request (right click) */
function showClientRequestContextMenu(event, requestId, requestObj) {
    closeAllContextMenus();
    
    let request = requestObj;
    if (!request) {
        // Fallback: try cache
        request = myRequestsCache?.find(r => r.id == requestId);
    }
    if (!request) {
        // Fallback: try supportRequestsData
        request = supportRequestsData.find(r => r.id == requestId);
    }
    if (!request) return;
    
    showClientContextMenuFromData(event, requestId, request);
}

let myRequestsCache = [];

function showClientContextMenuFromData(event, requestId, request) {
    const menu = document.createElement('div');
    menu.className = 'client-context-menu';
    menu.style.cssText = `
        position:fixed;
        left:${event.clientX}px;
        top:${event.clientY}px;
        background:rgba(30,30,30,0.98);
        border:1px solid rgba(255,255,255,0.15);
        border-radius:12px;
        padding:6px;
        min-width:200px;
        z-index:100002;
        backdrop-filter:blur(20px);
        box-shadow:0 8px 32px rgba(0,0,0,0.5);
    `;
    
    // Cancel action
    if (request.status !== 'cancelled' && request.status !== 'deleted') {
        const cancelBtn = document.createElement('button');
        cancelBtn.style.cssText = `
            display:block;width:100%;padding:10px 14px;border:none;background:transparent;
            color:var(--text-primary);font-size:14px;text-align:left;cursor:pointer;
            border-radius:8px;transition:background 0.2s;white-space:nowrap;
        `;
        cancelBtn.textContent = '⏹ Отменить обращение';
        cancelBtn.onmouseover = () => cancelBtn.style.background = 'rgba(255,152,0,0.15)';
        cancelBtn.onmouseout = () => cancelBtn.style.background = 'transparent';
        cancelBtn.onclick = () => {
            console.log('[support] cancel btn clicked, requestId:', requestId, 'event:', event);
            console.log('[support] showCancelConfirmWidget function:', typeof showCancelConfirmWidget);
            menu.remove();
            try {
                showCancelConfirmWidget(requestId, event);
                console.log('[support] showCancelConfirmWidget called OK');
            } catch (e) {
                console.error('[support] showCancelConfirmWidget error:', e);
            }
        };
        menu.appendChild(cancelBtn);
    }
    
    // Delete action
    if (request.status !== 'deleted') {
        const deleteBtn = document.createElement('button');
        deleteBtn.style.cssText = `
            display:block;width:100%;padding:10px 14px;border:none;background:transparent;
            color:var(--accent-red);font-size:14px;text-align:left;cursor:pointer;
            border-radius:8px;transition:background 0.2s;margin-top:2px;white-space:nowrap;
        `;
        deleteBtn.textContent = '🗑 Удалить обращение';
        deleteBtn.onmouseover = () => deleteBtn.style.background = 'rgba(255,80,80,0.15)';
        deleteBtn.onmouseout = () => deleteBtn.style.background = 'transparent';
        deleteBtn.onclick = () => {
            console.log('[support] delete btn clicked, requestId:', requestId, 'event:', event);
            console.log('[support] showClientDeleteConfirmWidget function:', typeof showClientDeleteConfirmWidget);
            menu.remove();
            try {
                showClientDeleteConfirmWidget(requestId, event);
                console.log('[support] showClientDeleteConfirmWidget called OK');
            } catch (e) {
                console.error('[support] showClientDeleteConfirmWidget error:', e);
            }
        };
        menu.appendChild(deleteBtn);
    }
    
    // Resume action (if cancelled)
    if (request.status === 'cancelled') {
        const resumeBtn = document.createElement('button');
        resumeBtn.style.cssText = `
            display:block;width:100%;padding:10px 14px;border:none;background:transparent;
            color:var(--accent-blue);font-size:14px;text-align:left;cursor:pointer;
            border-radius:8px;transition:background 0.2s;margin-top:2px;white-space:nowrap;
        `;
        resumeBtn.textContent = '▶ Возобновить обращение';
        resumeBtn.onmouseover = () => resumeBtn.style.background = 'rgba(0,122,255,0.15)';
        resumeBtn.onmouseout = () => resumeBtn.style.background = 'transparent';
        resumeBtn.onclick = () => { menu.remove(); resumeClientRequest(requestId); };
        menu.appendChild(resumeBtn);
    }
    
    // Divider
    const divider = document.createElement('div');
    divider.style.cssText = `height:1px;background:rgba(255,255,255,0.1);margin:4px 0;`;
    menu.appendChild(divider);
    
    // Mark read (only if has unread reply)
    if (request.has_unread_reply) {
        const markReadBtn = document.createElement('button');
        markReadBtn.style.cssText = `
            display:block;width:100%;padding:10px 14px;border:none;background:transparent;
            color:var(--text-primary);font-size:14px;text-align:left;cursor:pointer;
            border-radius:8px;transition:background 0.2s;white-space:nowrap;
        `;
        markReadBtn.textContent = '✓ Отметить прочитанным';
        markReadBtn.onmouseover = () => markReadBtn.style.background = 'rgba(255,255,255,0.08)';
        markReadBtn.onmouseout = () => markReadBtn.style.background = 'transparent';
        markReadBtn.onclick = () => { menu.remove(); markRequestRead(requestId); };
        menu.appendChild(markReadBtn);
    }
    
    document.body.appendChild(menu);
    
    // Store handler for cleanup
    let menuClickHandler = null;
    
    menuClickHandler = (e) => {
        if (!menu.contains(e.target)) {
            menu.remove();
            document.removeEventListener('click', menuClickHandler);
        }
    };
    
    // Use requestAnimationFrame to ensure menu is in DOM before adding listener
    requestAnimationFrame(() => {
        document.addEventListener('click', menuClickHandler);
    });
}

/** Show cancel confirmation widget (small, near cursor) */
function showCancelConfirmWidget(requestId, event) {
    console.log('[support] showCancelConfirmWidget called, requestId:', requestId, 'event:', event);
    removeSmallWidget();
    
    const widget = document.createElement('div');
    widget.id = 'smallConfirmWidget';
    widget.style.cssText = `
        position:fixed;
        left:${Math.min(event?.clientX || 300, window.innerWidth - 320)}px;
        top:${Math.min(event?.clientY || 300, window.innerHeight - 200)}px;
        background:rgba(20,20,20,0.95);
        border:1px solid rgba(255,255,255,0.12);
        border-radius:14px;
        padding:18px;
        min-width:280px;
        max-width:340px;
        z-index:100003;
        backdrop-filter:blur(20px);
        box-shadow:0 12px 40px rgba(0,0,0,0.6);
    `;
    
    widget.innerHTML = `
        <div style="font-size:16px;font-weight:600;color:var(--text-primary);margin-bottom:8px;">
            ⏹ Отменить обращение?
        </div>
        <div style="font-size:13px;color:var(--text-secondary);margin-bottom:14px;line-height:1.4;">
            Вы можете возобновить обращение позже.
        </div>
        <div style="display:flex;gap:10px;justify-content:flex-end;">
            <button id="smallCancelBtn" style="padding:9px 18px;border-radius:10px;border:1px solid rgba(255,255,255,0.12);background:rgba(255,255,255,0.05);color:var(--text-primary);font-size:13px;cursor:pointer;transition:background 0.2s;">
                Отмена
            </button>
            <button id="smallConfirmBtn" style="padding:9px 18px;border-radius:10px;border:none;background:rgba(255,152,0,0.85);color:#fff;font-size:13px;font-weight:600;cursor:pointer;transition:background 0.2s;">
                Отменить
            </button>
        </div>
    `;
    
    document.body.appendChild(widget);
    
    // Define handler BEFORE assigning to buttons
    const cancelHandler = () => {
        console.log('[support] cancel widget cancel clicked');
        removeSmallWidget();
    };
    
    const confirmHandler = async () => {
        console.log('========== [DEBUG] cancel confirmBtn clicked ==========');
        console.log('[DEBUG] requestId type:', typeof requestId, 'value:', requestId);
        console.log('[DEBUG] requestId is undefined:', requestId === undefined);
        console.log('[DEBUG] requestId is null:', requestId === null);
        console.log('[DEBUG] requestId is empty string:', requestId === '');
        console.log('[DEBUG] window.cancelClientRequest:', typeof window.cancelClientRequest);
        console.log('[DEBUG] cancelClientRequest function:', cancelClientRequest);
        removeSmallWidget();
        console.log('[DEBUG] widget removed, calling cancelClientRequest...');
        try {
            const result = await cancelClientRequest(requestId);
            console.log('[DEBUG] cancelClientRequest returned:', result);
            console.log('========== [DEBUG] cancel SUCCESS ==========');
        } catch (e) {
            console.error('[DEBUG] cancel error from handler:', e);
            console.error('[DEBUG] error stack:', e.stack);
            alert('Ошибка при отмене обращения: ' + e.message);
        }
    };
    
    const outsideHandler = (e) => {
        if (!widget.contains(e.target)) {
            removeSmallWidget();
        }
    };
    
    // Assign handlers — use widget.querySelector (not document.getElementById)
    // to avoid finding stale elements from previous widgets
    const cancelBtn = widget.querySelector('#smallCancelBtn');
    const confirmBtn = widget.querySelector('#smallConfirmBtn');
    console.log('[support] cancel widget cancelBtn:', cancelBtn);
    console.log('[support] cancel widget confirmBtn:', confirmBtn);
    
    if (cancelBtn) {
        cancelBtn.onclick = cancelHandler;
        console.log('[support] cancelBtn.onclick assigned:', cancelBtn.onclick);
    }
    if (confirmBtn) {
        confirmBtn.onclick = confirmHandler;
        console.log('[support] confirmBtn.onclick assigned:', confirmBtn.onclick);
    }
    
    // Hover effects
    if (cancelBtn) {
        cancelBtn.onmouseover = () => cancelBtn.style.background = 'rgba(255,255,255,0.1)';
        cancelBtn.onmouseout = () => cancelBtn.style.background = 'rgba(255,255,255,0.05)';
    }
    if (confirmBtn) {
        confirmBtn.onmouseover = () => confirmBtn.style.background = 'rgba(255,152,0,1)';
        confirmBtn.onmouseout = () => confirmBtn.style.background = 'rgba(255,152,0,0.85)';
    }
    
    // Add outside click handler
    document.addEventListener('click', outsideHandler);
    
    // Store handler reference for cleanup
    widget._outsideHandler = outsideHandler;
}

/** Show delete confirmation widget (small, near cursor) */
function showClientDeleteConfirmWidget(requestId, event) {
    console.log('[support] showClientDeleteConfirmWidget called, requestId:', requestId, 'event:', event);
    removeSmallWidget();
    
    const widget = document.createElement('div');
    widget.id = 'smallConfirmWidget';
    widget.style.cssText = `
        position:fixed;
        left:${Math.min(event?.clientX || 300, window.innerWidth - 320)}px;
        top:${Math.min(event?.clientY || 300, window.innerHeight - 200)}px;
        background:rgba(20,20,20,0.95);
        border:1px solid rgba(255,255,255,0.12);
        border-radius:14px;
        padding:18px;
        min-width:280px;
        max-width:340px;
        z-index:100003;
        backdrop-filter:blur(20px);
        box-shadow:0 12px 40px rgba(0,0,0,0.6);
    `;
    
    widget.innerHTML = `
        <div style="font-size:16px;font-weight:600;color:var(--text-primary);margin-bottom:8px;">
            🗑 Удалить обращение?
        </div>
        <div style="font-size:13px;color:var(--text-secondary);margin-bottom:14px;line-height:1.4;">
            Обращение будет удалено. Вы согласны?
        </div>
        <div style="display:flex;gap:10px;justify-content:flex-end;">
            <button id="smallCancelBtn" style="padding:9px 18px;border-radius:10px;border:1px solid rgba(255,255,255,0.12);background:rgba(255,255,255,0.05);color:var(--text-primary);font-size:13px;cursor:pointer;transition:background 0.2s;">
                Отмена
            </button>
            <button id="smallConfirmBtn" style="padding:9px 18px;border-radius:10px;border:none;background:rgba(244,67,54,0.85);color:#fff;font-size:13px;font-weight:600;cursor:pointer;transition:background 0.2s;">
                Удалить
            </button>
        </div>
    `;
    
    document.body.appendChild(widget);
    
    // Define handler BEFORE assigning to buttons
    const cancelHandler = () => {
        console.log('[support] delete widget cancel clicked');
        removeSmallWidget();
    };
    
    const confirmHandler = async () => {
        console.log('========== [DEBUG] delete confirmBtn clicked ==========');
        console.log('[DEBUG] requestId type:', typeof requestId, 'value:', requestId);
        console.log('[DEBUG] requestId is undefined:', requestId === undefined);
        console.log('[DEBUG] requestId is null:', requestId === null);
        console.log('[DEBUG] requestId is empty string:', requestId === '');
        console.log('[DEBUG] window.deleteClientRequest:', typeof window.deleteClientRequest);
        console.log('[DEBUG] deleteClientRequest function:', deleteClientRequest);
        removeSmallWidget();
        console.log('[DEBUG] widget removed, calling deleteClientRequest...');
        try {
            const result = await deleteClientRequest(requestId);
            console.log('[DEBUG] deleteClientRequest returned:', result);
            console.log('========== [DEBUG] delete SUCCESS ==========');
        } catch (e) {
            console.error('[DEBUG] delete error from handler:', e);
            console.error('[DEBUG] error stack:', e.stack);
            alert('Ошибка при удалении обращения: ' + e.message);
        }
    };
    
    const outsideHandler = (e) => {
        if (!widget.contains(e.target)) {
            removeSmallWidget();
        }
    };
    
    // Assign handlers — use widget.querySelector (not document.getElementById)
    // to avoid finding stale elements from previous widgets
    const cancelBtn = widget.querySelector('#smallCancelBtn');
    const confirmBtn = widget.querySelector('#smallConfirmBtn');
    console.log('[support] cancel widget cancelBtn:', cancelBtn);
    console.log('[support] cancel widget confirmBtn:', confirmBtn);
    
    if (cancelBtn) {
        cancelBtn.onclick = cancelHandler;
        console.log('[support] cancelBtn.onclick assigned:', cancelBtn.onclick);
    }
    if (confirmBtn) {
        confirmBtn.onclick = confirmHandler;
        console.log('[support] confirmBtn.onclick assigned:', confirmBtn.onclick);
    }
    
    // Hover effects
    if (cancelBtn) {
        cancelBtn.onmouseover = () => cancelBtn.style.background = 'rgba(255,255,255,0.1)';
        cancelBtn.onmouseout = () => cancelBtn.style.background = 'rgba(255,255,255,0.05)';
    }
    if (confirmBtn) {
        confirmBtn.onmouseover = () => confirmBtn.style.background = 'rgba(244,67,54,1)';
        confirmBtn.onmouseout = () => confirmBtn.style.background = 'rgba(244,67,54,0.85)';
    }
    
    // Add outside click handler
    document.addEventListener('click', outsideHandler);
    
    // Store handler reference for cleanup
    widget._outsideHandler = outsideHandler;
}

/** Remove small widget and its click handler */
function removeSmallWidget() {
    const widget = document.getElementById('smallConfirmWidget');
    if (widget) {
        // Remove stored outside click handler
        if (widget._outsideHandler) {
            document.removeEventListener('click', widget._outsideHandler);
            widget._outsideHandler = null;
        }
        widget.remove();
    }
}

/** Cancel client request */
async function cancelClientRequest(requestId) {
    console.log('========== [DEBUG] cancelClientRequest ENTRY ==========');
    console.log('[DEBUG] cancelClientRequest requestId type:', typeof requestId);
    console.log('[DEBUG] cancelClientRequest requestId value:', requestId);
    console.log('[DEBUG] cancelClientRequest requestId === undefined:', requestId === undefined);
    console.log('[DEBUG] cancelClientRequest requestId === null:', requestId === null);
    console.log('[DEBUG] typeof db:', typeof db);
    console.log('[DEBUG] db is Supabase client:', db && typeof db.from === 'function');
    
    if (requestId === undefined || requestId === null || requestId === '') {
        console.error('[DEBUG] FATAL: requestId is invalid! Cannot proceed.');
        throw new Error('requestId is invalid: ' + requestId);
    }
    
    if (!db || typeof db.from !== 'function') {
        console.error('[DEBUG] FATAL: db is not initialized! Cannot proceed.');
        throw new Error('Supabase client (db) is not initialized');
    }
    
    try {
        console.log('[DEBUG] Building update query...');
        console.log('[DEBUG] Table: support_requests');
        console.log('[DEBUG] Update: { status: "cancelled", cancelled_at: ... }');
        console.log('[DEBUG] Filter: eq(id,', requestId, ')');
        
        const { data, error } = await db
            .from('support_requests')
            .update({ status: 'cancelled', cancelled_at: new Date().toISOString() })
            .eq('id', requestId);
        
        console.log('[DEBUG] Query completed.');
        console.log('[DEBUG] data:', data);
        console.log('[DEBUG] error:', error);
        
        if (error) {
            console.error('[DEBUG] PATCH error:', error);
            console.error('[DEBUG] error code:', error.code);
            console.error('[DEBUG] error details:', error.details);
            console.error('[DEBUG] error hint:', error.hint);
            throw error;
        }
        
        console.log('[DEBUG] update succeeded, data:', data);
        
        // Update local data
        const req = supportRequestsData.find(r => r.id == requestId);
        if (req) { req.status = 'cancelled'; req.cancelled_at = new Date().toISOString(); }
        
        // Also update my requests cache
        if (myRequestsCache) {
            const myReq = myRequestsCache.find(r => r.id == requestId);
            if (myReq) { myReq.status = 'cancelled'; myReq.cancelled_at = new Date().toISOString(); }
        }
        
        loadMySupportRequests();
        console.log('[support-requests] client cancelled:', requestId);
    } catch (e) {
        console.error('[support-requests] cancel error:', e);
        alert('Ошибка при отмене обращения: ' + e.message);
    }
}

/** Delete client request */
async function deleteClientRequest(requestId) {
    console.log('========== [DEBUG] deleteClientRequest ENTRY ==========');
    console.log('[DEBUG] deleteClientRequest requestId type:', typeof requestId);
    console.log('[DEBUG] deleteClientRequest requestId value:', requestId);
    console.log('[DEBUG] deleteClientRequest requestId === undefined:', requestId === undefined);
    console.log('[DEBUG] deleteClientRequest requestId === null:', requestId === null);
    console.log('[DEBUG] typeof db:', typeof db);
    console.log('[DEBUG] db is Supabase client:', db && typeof db.from === 'function');
    
    if (requestId === undefined || requestId === null || requestId === '') {
        console.error('[DEBUG] FATAL: requestId is invalid! Cannot proceed.');
        throw new Error('requestId is invalid: ' + requestId);
    }
    
    if (!db || typeof db.from !== 'function') {
        console.error('[DEBUG] FATAL: db is not initialized! Cannot proceed.');
        throw new Error('Supabase client (db) is not initialized');
    }
    
    try {
        console.log('[DEBUG] Building update query...');
        console.log('[DEBUG] Table: support_requests');
        console.log('[DEBUG] Update: { status: "deleted" }');
        console.log('[DEBUG] Filter: eq(id,', requestId, ')');
        
        const { data, error } = await db
            .from('support_requests')
            .update({ status: 'deleted' })
            .eq('id', requestId);
        
        console.log('[DEBUG] Query completed.');
        console.log('[DEBUG] data:', data);
        console.log('[DEBUG] error:', error);
        
        if (error) {
            console.error('[DEBUG] PATCH error:', error);
            console.error('[DEBUG] error code:', error.code);
            console.error('[DEBUG] error details:', error.details);
            console.error('[DEBUG] error hint:', error.hint);
            throw error;
        }
        
        console.log('[DEBUG] delete update succeeded, data:', data);
        
        // Update local data
        const req = supportRequestsData.find(r => r.id == requestId);
        if (req) req.status = 'deleted';
        
        if (myRequestsCache) {
            const myReq = myRequestsCache.find(r => r.id == requestId);
            if (myReq) myReq.status = 'deleted';
        }
        
        loadMySupportRequests();
        console.log('[support-requests] client deleted:', requestId);
    } catch (e) {
        console.error('[support-requests] delete error:', e);
        alert('Ошибка при удалении обращения: ' + e.message);
    }
}

/** Resume client request */
async function resumeClientRequest(requestId) {
    try {
        const { error } = await db
            .from('support_requests')
            .update({ status: 'new', cancelled_at: null })
            .eq('id', requestId);
        
        if (error) throw error;
        
        // Update local data
        const req = supportRequestsData.find(r => r.id == requestId);
        if (req) { req.status = 'new'; req.cancelled_at = null; }
        
        if (myRequestsCache) {
            const myReq = myRequestsCache.find(r => r.id == requestId);
            if (myReq) { myReq.status = 'new'; myReq.cancelled_at = null; }
        }
        
        loadMySupportRequests();
        console.log('[support-requests] client resumed:', requestId);
    } catch (e) {
        console.error('[support-requests] resume error:', e);
        alert('Ошибка при возобновлении обращения');
    }
}

/** Mark request as read */
async function markRequestRead(requestId) {
    try {
        const { error } = await db
            .from('support_requests')
            .update({ has_unread_reply: false })
            .eq('id', requestId);
        
        if (error) throw error;
        
        // Update local data
        const req = supportRequestsData.find(r => r.id == requestId);
        if (req) req.has_unread_reply = false;
        
        if (myRequestsCache) {
            const myReq = myRequestsCache.find(r => r.id == requestId);
            if (myReq) myReq.has_unread_reply = false;
        }
        
        loadMySupportRequests();
    } catch (e) {
        console.error('[support-requests] mark read error:', e);
    }
}

/** Mark request as unread */
async function markRequestUnread(requestId) {
    try {
        const { error } = await db
            .from('support_requests')
            .update({ has_unread_reply: true })
            .eq('id', requestId);
        
        if (error) throw error;
        
        // Update local data
        const req = supportRequestsData.find(r => r.id == requestId);
        if (req) req.has_unread_reply = true;
        
        if (myRequestsCache) {
            const myReq = myRequestsCache.find(r => r.id == requestId);
            if (myReq) myReq.has_unread_reply = true;
        }
        
        loadMySupportRequests();
    } catch (e) {
        console.error('[support-requests] mark unread error:', e);
    }
}

/** Submit client reply to admin */
async function submitClientReply(requestId) {
    const textarea = document.getElementById(`clientReplyTextarea_${requestId}`);
    const fileInput = document.getElementById(`clientReplyFileInput_${requestId}`);
    
    if (!textarea || !fileInput) return;
    
    const text = textarea.value.trim();
    
    // Collect photos ONLY from preview files (fileInput.files === preview files)
    const photoUrls = [];
    if (clientReplyPreviewFiles[requestId]) {
        for (let i = 0; i < clientReplyPreviewFiles[requestId].length; i++) {
            const previewFile = clientReplyPreviewFiles[requestId][i];
            const url = await uploadSupportPhoto(previewFile.file, i + 300);
            if (url) photoUrls.push(url);
        }
    }
    
    if (!text && photoUrls.length === 0) {
        alert('Введите текст ответа или приложите фото');
        return;
    }
    
    try {
        const { error } = await db
            .from('support_requests')
            .update({ 
                client_reply: text, 
                client_reply_photos: photoUrls, 
                client_replied_at: new Date().toISOString(),
                has_unread_reply: false,
                status: 'new' 
            })
            .eq('id', requestId);
        
        if (error) throw error;
        
        // Add to conversation thread
        await addSupportMessage(requestId, 'client', text, photoUrls);
        
        // Clean up preview files
        if (clientReplyPreviewFiles[requestId]) {
            clientReplyPreviewFiles[requestId].forEach(f => URL.revokeObjectURL(f.url));
            delete clientReplyPreviewFiles[requestId];
        }
        
        // Reset form
        textarea.value = '';
        fileInput.value = '';
        const previewContainer = document.getElementById(`clientReplyPreview_${requestId}`);
        if (previewContainer) { previewContainer.style.display = 'none'; previewContainer.innerHTML = ''; }
        
        // Reload my requests
        loadMySupportRequests();
        
        console.log('[support-requests] client replied:', requestId);
    } catch (e) {
        console.error('[support-requests] client reply error:', e);
        alert('Ошибка при отправке ответа');
    }
}

// ========== USER REPLY FUNCTIONS ==========

let userReplyFiles = [];
let userReplyTargetRequestId = null;

function handleUserReplyFiles(event) {
    const files = event.target.files;
    const previews = document.getElementById('userReplyPreviews');
    if (!previews) return;
    
    for (let i = 0; i < files.length; i++) {
        const file = files[i];
        const url = URL.createObjectURL(file);
        userReplyFiles.push({ file, url });
        
        const img = document.createElement('img');
        img.src = url;
        img.style.cssText = 'width:60px;height:60px;object-fit:cover;border-radius:8px;';
        previews.appendChild(img);
    }
    previews.style.display = 'flex';
}

async function submitUserReply() {
    if (!userReplyTargetRequestId) return;
    const textarea = document.getElementById('userReplyTextarea');
    const text = textarea ? textarea.value.trim() : '';
    
    if (!text && userReplyFiles.length === 0) {
        alert('Введите текст ответа или приложите фото');
        return;
    }
    
    try {
        const photoUrls = [];
        for (let i = 0; i < userReplyFiles.length; i++) {
            const url = await uploadSupportPhoto(userReplyFiles[i].file, i + 200);
            if (url) photoUrls.push(url);
        }
        
        const { error } = await db
            .from('support_requests')
            .update({ reply_text: text, reply_photos: photoUrls, reply_at: new Date().toISOString(), status: 'new' })
            .eq('id', userReplyTargetRequestId);
        
        if (error) throw error;
        
        // Reload user requests
        loadMySupportRequests();
        
        // Reset form
        userReplyFiles.forEach(f => URL.revokeObjectURL(f.url));
        userReplyFiles = [];
        userReplyTargetRequestId = null;
        const urTextarea = document.getElementById('userReplyTextarea');
        if (urTextarea) urTextarea.value = '';
        const urPreviews = document.getElementById('userReplyPreviews');
        if (urPreviews) { urPreviews.style.display = 'none'; urPreviews.innerHTML = ''; }
        const urFileInput = document.getElementById('userReplyFileInput');
        if (urFileInput) urFileInput.value = '';
        const urForm = document.getElementById('userReplyForm');
        if (urForm) urForm.style.display = 'none';
        
        alert('Ответ отправлен!');
    } catch (e) {
        console.error('[support] user reply error:', e);
        alert('Ошибка при отправке ответа');
    }
}

// Export sidebar panel and help functions
window.showSidebarPanel = showSidebarPanel;
window.openHelpPanel = openHelpPanel;
window.closeHelpPanel = closeHelpPanel;
window.toggleHelpFAQ = toggleHelpFAQ;
window.filterHelpFAQ = filterHelpFAQ;
window.scrollToHelpSection = scrollToHelpSection;
window.openHelpContactForm = openHelpContactForm;
window.handleHelpFormFiles = handleHelpFormFiles;
window.removeHelpFormFile = removeHelpFormFile;
window.updateHelpFormCounter = updateHelpFormCounter;
window.openHelpLightbox = openHelpLightbox;
window.closeHelpLightbox = closeHelpLightbox;
window.submitHelpForm = submitHelpForm;
window.uploadSupportPhoto = uploadSupportPhoto;

// Export support requests (admin) functions
window.loadSupportRequests = loadSupportRequests;
window.cycleSupportRequestStatus = cycleSupportRequestStatus;
window.deleteSupportRequest = deleteSupportRequest;
window.showDeleteConfirmWidget = showDeleteConfirmWidget;
window.confirmDeleteRequest = confirmDeleteRequest;
window.openAdminReplySidebar = openAdminReplySidebar;
window.closeAdminReplyPanel = closeAdminReplyPanel;
window.submitAdminReply = submitAdminReply;
window.handleAdminReplyFiles = handleAdminReplyFiles;
window.openSupportPhotoViewer = openSupportPhotoViewer;
window.showSupportRequestContextMenu = showSupportRequestContextMenu;
window.showIndividualRequestContextMenu = showIndividualRequestContextMenu;
window.showGroupContextMenu = showGroupContextMenu;
window.closeAllContextMenus = closeAllContextMenus;
window.changeRequestStatus = changeRequestStatus;
window.changeGroupStatus = changeGroupStatus;
window.deleteGroupRequests = deleteGroupRequests;
window.filterSupportRequests = filterSupportRequests;
window.toggleSupportRequestsSort = toggleSupportRequestsSort;
window.openSupportRequestsPanel = openSupportRequestsPanel;
window.closeSupportRequestsPanel = closeSupportRequestsPanel;
window.toggleGroup = toggleGroup;
window.getRequestsWord = getRequestsWord;
window.handleClientReplyPhotoPreview = handleClientReplyPhotoPreview;
window.loadConversationThread = loadConversationThread;
window.addSupportMessage = addSupportMessage;
window.deleteSupportMessage = deleteSupportMessage;
window.removeSmallWidget = removeSmallWidget;

// User my requests
window.loadMySupportRequests = loadMySupportRequests;
window.renderMySupportRequests = renderMySupportRequests;
window.openMySupportRequestsPanel = openMySupportRequestsPanel;
window.closeMySupportRequestsPanel = closeMySupportRequestsPanel;
window.updateMyRequestsBadge = updateMyRequestsBadge;
window.markAllMyRequestsRead = markAllMyRequestsRead;

// Client context menu actions
window.showClientRequestContextMenu = showClientRequestContextMenu;
window.showClientContextMenuFromData = showClientContextMenuFromData;
window.cancelClientRequest = cancelClientRequest;
window.deleteClientRequest = deleteClientRequest;
window.resumeClientRequest = resumeClientRequest;
window.markRequestRead = markRequestRead;
window.markRequestUnread = markRequestUnread;
window.showCancelConfirmWidget = showCancelConfirmWidget;
window.showClientDeleteConfirmWidget = showClientDeleteConfirmWidget;
window.submitClientReply = submitClientReply;

// Periodic cleanup of old resolved requests (every 5 minutes)
setInterval(() => {
    if (currentUser && currentUser.is_admin) {
        cleanupOldResolvedRequests();
    }
}, 5 * 60 * 1000);