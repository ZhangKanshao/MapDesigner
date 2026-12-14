(() => {
  const bridge = window.mapAI;
  const byId = id => document.getElementById(id);
  const profileForm = byId('ai-profile-form');
  const select = byId('ai-profile-select');
  const name = byId('ai-profile-name'), endpoint = byId('ai-profile-endpoint'), model = byId('ai-profile-model');
  const key = byId('ai-profile-key'), clearKey = byId('ai-clear-key');
  const use = byId('ai-use-profile'), remove = byId('ai-delete-profile'), profileStatus = byId('ai-profile-status');
  const dialog = byId('ai-chat-dialog');
  const openChat = byId('open-ai-chat');
  const history = byId('ai-chat-history'), chatStatus = byId('ai-chat-status'), chatModel = byId('ai-chat-model');
  const input = byId('ai-chat-input'), send = byId('send-ai-chat');
  const modes = byId('ai-chat-mode'), reviewEdit = byId('review-ai-edit');
  const supported = window.MapTemplate.game === 'eu5';
  const storageKey = `mapdesigner.${window.MapTemplate.key}.ai-chat.v1`;
  let config = { activeId: null, profiles: [] };
  let messages = [], pending = null, draft = null, editing = false, connecting = false, projectLoads = 0;
  const activeProfile = () => config.profiles.find(profile => profile.id === config.activeId);
  const selectedProfile = () => config.profiles.find(profile => profile.id === select.value);
  const errorText = error => error.message.replace(/^Error invoking remote method '[^']+': Error: /, '');
  const editMode = () => supported && modes.querySelector('input:checked')?.value === 'edit';
  modes.hidden = !supported;

  try { messages = AIMessages.validate(JSON.parse(localStorage.getItem(storageKey) || '[]')); } catch {}

  function updateProfileControls() {
    for (const control of profileForm.elements) control.disabled = editing || !bridge;
    const selected = selectedProfile();
    use.disabled = editing || !bridge || !selected || selected.id === config.activeId;
    remove.disabled = editing || !bridge || !selected;
  }
  function showProfile() {
    const profile = selectedProfile();
    name.value = profile?.name || '';
    endpoint.value = profile?.endpoint || '';
    model.value = profile?.model || '';
    key.value = '';
    key.placeholder = profile?.hasKey ? '已保存。留空保留原密钥' : '接口无需密钥时可留空';
    clearKey.checked = false;
    byId('ai-clear-key-row').hidden = !profile?.hasKey;
    updateProfileControls();
  }
  function showProfiles(preferred = config.activeId) {
    select.replaceChildren(new Option('新建配置', ''), ...config.profiles.map(profile =>
      new Option(profile.name + (profile.id === config.activeId ? '（当前使用）' : ''), profile.id)));
    select.value = config.profiles.some(profile => profile.id === preferred) ? preferred : '';
    showProfile();
  }
  async function updateProfiles(action, message, preferred) {
    if (editing || !bridge) return;
    editing = true;
    updateProfileControls();
    profileStatus.textContent = '';
    try {
      config = await action();
      showProfiles(typeof preferred === 'function' ? preferred(config) : preferred);
      profileStatus.textContent = message;
    } catch (error) { profileStatus.textContent = errorText(error); }
    finally { editing = false; updateProfileControls(); }
  }

  select.addEventListener('change', () => { showProfile(); profileStatus.textContent = ''; });
  window.addEventListener('ai-settings-open', () => updateProfiles(() => bridge.profiles(), '', select.value || undefined));
  window.addEventListener('ai-settings-close', () => { key.value = ''; });
  window.addEventListener('hashchange', () => { if (location.hash !== '#settings') key.value = ''; });
  profileForm.addEventListener('submit', event => {
    event.preventDefault();
    const draft = { id: select.value, name: name.value, endpoint: endpoint.value, model: model.value, key: key.value, clearKey: clearKey.checked };
    updateProfiles(() => bridge.saveProfile(draft), '配置已保存。', saved => draft.id || saved.profiles.at(-1).id);
  });
  use.addEventListener('click', () => {
    const id = select.value;
    updateProfiles(() => bridge.activateProfile(id), '已设为当前使用。', id);
  });
  remove.addEventListener('click', () => {
    const profile = selectedProfile();
    if (!profile || !window.confirm(`删除「${profile.name}」及其本机密钥？`)) return;
    updateProfiles(() => bridge.deleteProfile(profile.id), '配置及密钥已从本机删除。');
  });
  if (!bridge) byId('ai-settings-help').textContent = '请在 MapDesigner 桌面版中配置和连接 AI。';
  showProfiles();

  function updateChatControls() {
    const profile = activeProfile();
    input.disabled = send.disabled = !bridge || !profile || connecting || Boolean(pending) || projectLoads > 0;
    modes.disabled = Boolean(pending) || projectLoads > 0;
    reviewEdit.hidden = !draft || !editMode();
    send.textContent = editMode() ? '生成草案' : '发送';
    input.placeholder = editMode() ? '描述你想推演的世界和要画的国家' : '输入要发送的消息';
    chatModel.textContent = !bridge ? '请在 MapDesigner 桌面版中发送消息。'
      : connecting ? '正在读取 AI 配置…'
      : profile ? `${profile.name} · ${profile.model}` : '请先在首页的 AI 设置中选择连接配置。';
  }
  function renderHistory() {
    const displayed = pending ? [...messages, pending] : messages;
    history.replaceChildren();
    if (!displayed.length) {
      const empty = document.createElement('p');
      empty.className = 'settings-help';
      empty.textContent = '这张地图还没有对话。';
      history.append(empty);
    }
    for (const message of displayed) {
      const bubble = document.createElement('article');
      bubble.className = `ai-message ai-message-${message.role}`;
      const author = document.createElement('strong'), content = document.createElement('p');
      author.textContent = message.role === 'user' ? '你' : 'AI';
      content.textContent = message.content;
      bubble.append(author, content);
      history.append(bubble);
    }
    history.scrollTop = history.scrollHeight;
  }
  function persist() {
    window.dispatchEvent(new Event('project-edited'));
    try { localStorage.setItem(storageKey, JSON.stringify(messages)); } catch {}
  }
  function reviewDraft() {
    if (!draft || !dialog.open || projectLoads || pending) return;
    if (draft.before.revision !== window.MapPainting.revision()) {
      draft = null;
      chatStatus.textContent = '地图已更新，请根据当前地图重新生成草案。';
      updateChatControls();
      return;
    }
    window.AIEditPreview.open(draft, () => {
      draft = null;
      const updated = [...messages.slice(0, -1), { ...messages.at(-1), content: messages.at(-1).content + '\n\n已应用整批改动，可使用地图工具栏撤销。' }];
      try { messages = AIMessages.validate(updated); } catch { /* Preserve the existing history at its size limit. */ }
      persist();
      renderHistory();
      updateChatControls();
      dialog.close();
    });
  }
  window.AIChat = {
    capture: () => messages.map(message => ({ ...message })),
    lockProject: () => {
      projectLoads++;
      openChat.disabled = true;
      draft = pending = null;
      window.AIEditPreview.close();
      if (dialog.open) dialog.close();
      return () => { openChat.disabled = --projectLoads > 0; updateChatControls(); };
    },
    restore: value => {
      messages = AIMessages.validate(value);
      draft = pending = null;
      window.AIEditPreview.close();
      input.value = '';
      chatStatus.textContent = '';
      persist();
      renderHistory();
      updateChatControls();
    }
  };

  openChat.addEventListener('click', async () => {
    stopMapDrag();
    dialog.showModal();
    renderHistory();
    connecting = Boolean(bridge);
    updateChatControls();
    if (!bridge) return;
    try { config = await bridge.profiles(); }
    catch (error) {
      config = { activeId: null, profiles: [] };
      chatStatus.textContent = errorText(error);
    }
    finally {
      connecting = false;
      updateChatControls();
      if (dialog.open && !input.disabled) input.focus();
    }
  });
  byId('close-ai-chat').addEventListener('click', () => dialog.close());
  modes.addEventListener('change', () => { chatStatus.textContent = ''; updateChatControls(); });
  reviewEdit.addEventListener('click', reviewDraft);
  byId('reset-ai-chat').addEventListener('click', () => {
    window.AIChat.restore([]);
    chatStatus.textContent = '对话已重置。';
    if (!input.disabled) input.focus();
  });
  byId('ai-chat-form').addEventListener('submit', async event => {
    event.preventDefault();
    const profile = activeProfile(), content = input.value.trim();
    if (!bridge || !profile || connecting || pending || projectLoads || !content) return;
    const edit = editMode();
    draft = null;
    const outgoing = { role: 'user', content };
    pending = outgoing;
    chatStatus.textContent = '正在整理地图资料…';
    renderHistory();
    updateChatControls();
    try {
      const request = AIMessages.validate([...messages, outgoing], true);
      const customPrompt = window.AIPrompts.content();
      const mapContext = await window.AIMapContext.build(request);
      if (pending !== outgoing || projectLoads) return;
      const common = { profileId: profile.id, messages: request, mapContext, customPrompt };
      chatStatus.textContent = edit ? '正在推演版图、查询底图…' : '等待回复…';
      const reply = edit ? await window.AIMapEdit.propose({
        messages: request,
        request: editContext => bridge.chat({ ...common, editContext }),
        isCurrent: () => pending === outgoing && !projectLoads
      }) : { message: await bridge.chat(common) };
      if (pending !== outgoing || !reply) return;
      messages = AIMessages.validate([...request, { role: 'assistant', content: reply.message }]);
      draft = reply.plan || null;
      persist();
      input.value = '';
      chatStatus.textContent = '';
    } catch (error) {
      if (pending === outgoing) chatStatus.textContent = errorText(error);
    } finally {
      if (pending === outgoing) {
        pending = null;
        renderHistory();
        updateChatControls();
        if (draft && dialog.open) reviewDraft();
        else if (dialog.open) input.focus();
      }
    }
  });
})();
