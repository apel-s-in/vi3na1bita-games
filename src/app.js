// UID.001_(Playback safety invariant)_(game-app не управляет музыкой)_(нет audio/WebAudio/playback commands)
// UID.006_(Lazy isolated micro-app)_(работает внутри iframe или standalone preview)_(основной app загружает его по клику)
// UID.082_(Local truth vs external telemetry split)_(получаем только safe snapshot)_(не читаем localStorage/IndexedDB/token)
// UID.094_(No-paralysis rule)_(ошибка Game Center не ломает основное приложение)_(только postMessage + fixed 9:16 image menu)
(function () {
  'use strict';
  const $ = id => document.getElementById(id);
  const GAME_REGISTRY = { war_hearts: { id: 'war_hearts', title: 'Война Сердец', path: './war_hearts/', door: 'arena:war_hearts', allow: 'fullscreen' } };
  const state = { bridgeId: '', snapshot: null, screen: 'tower', activeGameId: '', friendsEmbed: null, capabilities: { tower: '', games: {} } };
  const isStandalone = () => window.parent === window;
  const send = (type, payload = {}) => {
    if (!state.bridgeId || isStandalone()) return false;
    try {
      window.parent.postMessage({ kind: 'vitrina:game', bridgeId: state.bridgeId, type, payload }, '*');
      return true;
    } catch {
      return false;
    }
  };
  const postToGameFrame = (frame, type, payload = {}) => {
    if (!frame?.contentWindow) return false;
    try {
      frame.contentWindow.postMessage({ kind: 'vitrina:game-host', bridgeId: state.bridgeId, type, payload }, '*');
      return true;
    } catch {
      return false;
    }
  };
  const getGameCapability = gameId => String(state.capabilities.games?.[String(gameId || '').trim()] || '');
  const showToast = text => {
    const toast = $('toast');
    if (!toast) return;
    toast.textContent = text;
    toast.hidden = false;
    clearTimeout(showToast.timer);
    showToast.timer = setTimeout(() => {
      toast.hidden = true;
    }, 1300);
  };
  const fmtNum = value => {
    const n = Number(value || 0);
    if (!Number.isFinite(n)) return '0';
    if (n >= 1000000) return `${(n / 1000000).toFixed(1).replace('.', ',')}M`;
    if (n >= 1000) return `${Math.round(n / 100) / 10}K`.replace('.', ',');
    return String(Math.round(n));
  };
  const setBridgeLabel = text => {
    const el = $('bridge-pill');
    if (el) el.textContent = text;
  };
  const fitWorld = () => {
    const scene = $('scene');
    const world = $('world');
    if (!scene || !world) return;
    const r = scene.getBoundingClientRect();
    const ratio = 9 / 16;
    let w = r.width;
    let h = w / ratio;
    if (h > r.height) {
      h = r.height;
      w = h * ratio;
    }
    world.style.width = `${Math.floor(w)}px`;
    world.style.height = `${Math.floor(h)}px`;
  };
  const updateUnfinishedBattle = () => {
    const box = document.querySelector('[data-unfinished-battle]');
    if (!box) return;
    const draft = state.snapshot?.gameData?.war_hearts_matchDraft || state.snapshot?.gameData?.matchDraft;
    const terminal = ['settled','forfeited','disputed','aborted','refunded'].includes(draft?.ranked?.serverStatus);
    const final = ['paid','refunded','not_required'].includes(draft?.ranked?.economy?.status);
    const exists = !!(draft?.gameId === 'war_hearts' && (draft?.ranked?.matchId || draft?.transport?.roomId) && draft?.network?.ranked && !(terminal && final));
    box.hidden = !exists;
    const description = box.querySelector('[data-unfinished-description]');
    if (description) description.textContent = terminal ? 'Бой окончен. Сервер завершает расчёт ставки.' : 'Есть сохранённый незаконченный бой. Продолжите его или запросите завершение. Последствия выхода и расчёт ставки определяет сервер.';
  };
  const applySnapshot = snapshot => {
    state.snapshot = snapshot || state.snapshot || {};
    updateUnfinishedBattle();
    const user = state.snapshot?.user || {};
    const wallet = state.snapshot?.wallet || {};
    const shards = $('shards-count');
    if (shards) {
      shards.textContent = fmtNum(wallet.shards || 0);
      shards.title = wallet.available ? 'Баланс Осколков' : 'Экономика готовится к запуску';
    }
    const avatarBox = $('avatar-box');
    if (avatarBox && user.avatar) {
      avatarBox.innerHTML = `<img src="${String(user.avatar).replace(/"/g, '&quot;')}" alt="">`;
    }
  };
  const exitGame = async () => {
    showToast('Выход в основное приложение');
    closePanel();
    send('GC_CLOSE', { reason: 'user_exit', at: Date.now() });
    fitWorld();
  };
  const openFriendsTab = async () => {
    const panel = getPanel();
    if (!panel) return;
    const gameHost = $('bt-game-host');
    if (gameHost) gameHost.hidden = true;
    state.screen = 'friends';
    document.querySelectorAll('.bt-nav-item').forEach(button => button.classList.remove('is-active'));
    $('nav-friends')?.classList.add('is-active');
    const title = document.querySelector('.bt-title h1');
    if (title) title.textContent = 'Друзья';
    document.querySelectorAll('.bt-hotspot').forEach(node => {
      node.style.display = 'none';
    });
    panel.hidden = false;
    panel.classList.add('bt-panel-friends');
    panel.innerHTML = `
      <div class="bt-friends-host"></div>
    `;
    try {
      const moduleUrl = new URL('./common/friends-embed.js?v=9.6.53', document.baseURI).href;
      const module = await import(moduleUrl);
      state.friendsEmbed?.destroy?.();
      state.friendsEmbed = await module.mountCanonicalFriends({
        root: panel.querySelector('.bt-friends-host'),
        identity: state.snapshot?.friend || {},
        build: '9.6.53',
        onGameInvite: ({ friendId, gameId }) => {
          closePanel();
          // Намерение пригласить передаём напрямую в запуск игры и НЕ оставляем в адресе башни:
          // иначе после одного приглашения обычный вход «Арена турниров → игра» снова
          // открывал сценарий приглашения вместо выбора режима.
          pendingLaunchIntent = null;
          openGame(gameId || 'war_hearts', { inviteFriend: friendId });
        }
      });
    } catch (error) {
      panel.innerHTML = `
        <div class="bt-friends-error">
          Не удалось загрузить Друзья:
          ${String(error?.message || 'unknown_error')}
        </div>
      `;
    }
  };
  const switchTab = tab => {
    closePanel();
    document.querySelectorAll('.bt-nav-item').forEach(btn => btn.classList.remove('is-active'));
    const bgImg = $('bg-image');
    const titleH1 = document.querySelector('.bt-title h1');
    const hotspots = document.querySelectorAll('.bt-hotspot');
    if (tab === 'friends') {
      openFriendsTab();
      return;
    } else {
      state.friendsEmbed?.destroy?.();
      state.friendsEmbed = null;
      const panel = $('bt-panel');
      panel?.classList.remove('bt-panel-friends');
      $('nav-tower')?.classList.add('is-active');
      if (titleH1) titleH1.textContent = 'Башня';
      if (bgImg) bgImg.src = './assets/tower/bg.webp';
      hotspots.forEach(h => (h.style.display = ''));
    }
  };
  const getPanel = () => {
    let panel = $('bt-panel');
    if (panel) return panel;
    const scene = $('scene');
    if (!scene) return null;
    panel = document.createElement('section');
    panel.className = 'bt-panel';
    panel.id = 'bt-panel';
    panel.hidden = true;
    scene.appendChild(panel);
    return panel;
  };
  const closePanel = () => {
    const panel = $('bt-panel');
    if (panel) {
      panel.hidden = true;
      panel.innerHTML = '';
    }
    // ВАЖНО: активную игру не уничтожаем. Только скрываем, чтобы iframe жил в памяти.
    const gameHost = $('bt-game-host');
    if (gameHost) gameHost.hidden = true;
    state.screen = 'tower';
  };
  const ensureGameLoading = gameHost => {
    if (!gameHost) return null;
    let loading = gameHost.querySelector('.bt-game-loading');
    if (!loading) {
      loading = document.createElement('div');
      loading.className = 'bt-game-loading';
      loading.setAttribute('role', 'status');
      loading.setAttribute('aria-live', 'polite');
      loading.innerHTML = '<span class="bt-game-loading-heart" aria-hidden="true">❤</span><span class="bt-game-loading-text">Загрузка игры…</span>';
      gameHost.appendChild(loading);
    }
    loading.hidden = false;
    return loading;
  };
  const hideGameLoading = gameHost => {
    const loading = gameHost?.querySelector('.bt-game-loading');
    if (loading) loading.hidden = true;
  };
  const closeGameHost = () => {
    if(state.activeGameId==='war_hearts')send('GC_CHAT_VIEW',{friendId:'',capabilityToken:getGameCapability('war_hearts')});
    const gameHost = $('bt-game-host');
    if (gameHost) {
      gameHost.hidden = true;
      gameHost.innerHTML = '';
    }
    state.activeGameId = '';
    state.screen = 'tower';
    const panel = $('bt-panel');
    if (panel) {
      panel.hidden = true;
      panel.innerHTML = '';
    }
    fitWorld();
  };
  // Намерение запуска (ссылка/приглашение) действует РОВНО один раз.
  let pendingLaunchIntent = null;
  const takeLaunchIntent = explicit => {
    if (explicit && typeof explicit === 'object') return explicit;
    if (pendingLaunchIntent) { const value = pendingLaunchIntent; pendingLaunchIntent = null; return value; }
    const params = new URLSearchParams(window.location.search);
    if (!['join', 'privateInvite', 'inviteFriend'].some(key => params.get(key))) return null;
    const intent = {
      join: params.get('join') || '',
      privateInvite: params.get('privateInvite') || '',
      inviteRole: params.get('inviteRole') || '',
      inviteFriend: params.get('inviteFriend') || ''
    };
    pendingLaunchIntent = intent;
    try {
      const url = new URL(window.location.href);
      ['join', 'privateInvite', 'inviteRole', 'inviteFriend', 'gcGame', 'game'].forEach(key => url.searchParams.delete(key));
      window.history.replaceState(null, '', url.toString());
    } catch {}
    return intent;
  };
  const openGame = (gameId, launchIntent) => {
    const game = GAME_REGISTRY[gameId];
    if (!game) return;
    const intent = takeLaunchIntent(launchIntent);
    const scene = $('scene');
    if (!scene) return;
    const panel = $('bt-panel');
    if (panel) panel.hidden = true;
    let gameHost = $('bt-game-host');
    if (!gameHost) {
      gameHost = document.createElement('section');
      gameHost.className = 'bt-game-host';
      gameHost.id = 'bt-game-host';
      scene.appendChild(gameHost);
    }
    state.screen = 'game';
    state.activeGameId = game.id;
    gameHost.dataset.gameId = game.id;
    gameHost.hidden = false;
    // Если iframe этой игры уже жив — не пересоздаём.
    let existingFrame = gameHost.querySelector(`.bt-game-frame[data-game-id="${game.id}"]`);
    if (existingFrame && intent) {
      // Новый сценарий запуска (например, приглашение из «Друзей») — пересоздаём iframe,
      // чтобы игра получила параметры приглашения.
      existingFrame.remove();
      existingFrame = null;
    }
    if (existingFrame) {
      ensureGameLoading(gameHost);
      showToast(`Возвращаем ${game.title}`);
      fitWorld();
      postToGameFrame(existingFrame, 'GC_INIT', { bridgeId: state.bridgeId, gameId: game.id, capabilityToken: getGameCapability(game.id), snapshot: state.snapshot, at: Date.now() });
      postToGameFrame(existingFrame, 'GC_RESTORE_GAME', { gameId: game.id, at: Date.now() });
      if (state.snapshot) postToGameFrame(existingFrame, 'GC_SNAPSHOT', state.snapshot);
      return;
    }
    ensureGameLoading(gameHost);
    const launchUrl = new URL(game.path, window.location.href);
    launchUrl.searchParams.set('host', 'game_center');
    if (intent?.join) {
      launchUrl.searchParams.set('join', intent.join);
    }
    if (intent?.privateInvite) { launchUrl.searchParams.set('privateInvite', intent.privateInvite); launchUrl.searchParams.set('inviteRole', intent.inviteRole || 'guest'); }
    if (intent?.inviteFriend) { launchUrl.searchParams.set('inviteFriend', intent.inviteFriend); }
    const safeLaunchUrl = launchUrl.toString().replace(/"/g, '&quot;');
    const safeTitle = game.title.replace(/"/g, '&quot;');
    const safeGameId = game.id.replace(/"/g, '&quot;');
    gameHost.innerHTML = `
      <div class="bt-game-loading" role="status" aria-live="polite"><span class="bt-game-loading-heart" aria-hidden="true">❤</span><span class="bt-game-loading-text">Загрузка игры…</span></div>
      <iframe
        class="bt-game-frame"
        data-game-id="${safeGameId}"
        title="${safeTitle}"
        src="${safeLaunchUrl}"
        sandbox="allow-scripts allow-forms allow-popups"
        allow="${game.allow || 'fullscreen'}"
        allowfullscreen
        referrerpolicy="no-referrer"
      ></iframe>
    `;
    const frame = gameHost.querySelector('.bt-game-frame');
    const postToGame = () => {
      postToGameFrame(frame, 'GC_INIT', { bridgeId: state.bridgeId, gameId: game.id, capabilityToken: getGameCapability(game.id), snapshot: state.snapshot, at: Date.now() });
      postToGameFrame(frame, 'GC_RESTORE_GAME', { gameId: game.id, at: Date.now() });
      if (state.snapshot) postToGameFrame(frame, 'GC_SNAPSHOT', state.snapshot);
    };
    frame?.addEventListener(
      'load',
      () => {
        postToGame();
        setTimeout(postToGame, 160);
      },
      { once: true }
    );
    showToast(`Открываем ${game.title}`);
    send('GC_DOOR_CLICKED', { door: game.door || game.id, gameId: game.id, at: Date.now() });
    fitWorld();
  };
  const restoreActiveGame = preferredGameId => {
    const gameHost = $('bt-game-host');
    const activeId = preferredGameId || state.activeGameId || gameHost?.dataset?.gameId || '';
    if (gameHost) {
      const frame = activeId ? gameHost.querySelector(`.bt-game-frame[data-game-id="${activeId}"]`) : gameHost.querySelector('.bt-game-frame');
      if (frame) {
        const panel = $('bt-panel');
        if (panel) {
          panel.hidden = true;
          panel.innerHTML = '';
        }
        gameHost.hidden = false;
        gameHost.style.display = '';
        document.body.dataset.mode = 'play';
        state.screen = 'game';
        if (activeId) {
          state.activeGameId = activeId;
          gameHost.dataset.gameId = activeId;
        }
        showToast('Возвращаемся в игру');
        postToGameFrame(frame, 'GC_INIT', { bridgeId: state.bridgeId, gameId: activeId, capabilityToken: getGameCapability(activeId), snapshot: state.snapshot, at: Date.now() });
        postToGameFrame(frame, 'GC_RESTORE_GAME', { gameId: activeId, at: Date.now() });
        if (state.snapshot) postToGameFrame(frame, 'GC_SNAPSHOT', state.snapshot);
        fitWorld();
        return;
      }
    }
    if (activeId && GAME_REGISTRY[activeId]) {
      openGame(activeId);
      return;
    }
    if (GAME_REGISTRY.war_hearts) {
      openGame('war_hearts');
      return;
    }
    state.screen = 'tower';
    fitWorld();
  };
  const openFame = async () => {
    const panel = getPanel();
    if (!panel) return;
    state.screen = 'fame';
    panel.hidden = false;
    panel.innerHTML = `
      <div class="bt-panel-head">
        <button class="bt-panel-back" type="button" data-panel-close aria-label="Закрыть">✕</button>
        <div>
          <h2>Зал Славы</h2>
          <p>Лучшие игроки арены (рейтинг ELO)</p>
        </div>
      </div>
      <div class="bt-games-list" id="fame-list">
        <div style="text-align:center; padding: 20px; color: var(--bt-muted);">Загрузка рейтинга...</div>
      </div>
    `;
    panel.querySelector('[data-panel-close]')?.addEventListener('click', closePanel);
    send('GC_DOOR_CLICKED', { door: 'fame', at: Date.now() });
    try {
      const url = new URL('./common/network-bridge.js', window.location.href).href;
      const { NetworkBridge } = await import(url);
      const bridge = new NetworkBridge({ gameId: 'war_hearts', displayName: state.snapshot?.user?.displayName || 'Гость' });
      const res = await bridge.getLeaderboard();
      const list = panel.querySelector('#fame-list');
      if (!list) return;
      if (!res.leaders?.length) {
        list.innerHTML = `<div style="text-align:center; padding: 20px; color: var(--bt-muted);">Пока нет сыгранных матчей. Будьте первыми!</div>`;
        return;
      }
      list.innerHTML = res.leaders
        .map(
          (p, i) => `
        <div class="bt-game-card" style="min-height: 70px; grid-template-columns: 42px 1fr auto; padding: 10px;">
          <div class="bt-game-icon" style="width:42px; height:42px; font-size:18px; border-radius:12px;">${p.avatarUrl ? `<img src="${String(p.avatarUrl).replace(/"/g, '&quot;')}" style="width:100%;height:100%;border-radius:12px;object-fit:cover">` : i === 0 ? '👑' : i === 1 ? '🥈' : i === 2 ? '🥉' : '👤'}</div>
          <div class="bt-game-info">
            <h3 style="font-size: 15px; margin: 0 0 3px;">${i + 1}. ${String(p.displayName || 'Игрок').replace(/</g, '&lt;')}</h3>
            <p style="font-size: 11px;">Побед: ${p.wins} / Боёв: ${p.matches}</p>
          </div>
          <div style="font-weight:900; color:#4daaff; font-size:16px; margin-left: 10px;">${p.rating}</div>
        </div>
      `
        )
        .join('');
    } catch (e) {
      const list = panel.querySelector('#fame-list');
      if (list) list.innerHTML = `<div style="text-align:center; padding: 20px; color: #ff3159;">Ошибка загрузки: ${e.message}</div>`;
    }
  };
  const openArena = () => {
    const panel = getPanel();
    if (!panel) return;
    state.screen = 'arena';
    panel.hidden = false;
    panel.innerHTML = `
      <div class="bt-panel-head">
        <button class="bt-panel-back" type="button" data-panel-close aria-label="Закрыть">✕</button>
        <div>
          <h2>Арена Турниров</h2>
          <p>Выберите игру для дуэли или тренировки</p>
        </div>
      </div>

      <div class="bt-games-list">
        <button class="bt-game-card" type="button" data-game="war_hearts">
          <div class="bt-game-icon">💔</div>
          <div class="bt-game-info">
            <h3>Война Сердец</h3>
            <p>Морской бой 10×10. Рейтинговые P2P-дуэли за 100 Осколков и отдельная тренировка с компьютером.</p>
            <div class="bt-game-tags">
              <span>Ranked P2P</span>
              <span>100 ♦</span>
              <span>10×10</span>
              <span>Training AI</span>
            </div>
          </div>
          <div class="bt-game-arrow">›</div>
        </button>

        <section data-unfinished-battle hidden style="padding:16px;border:1px solid #ff526d;border-radius:18px;margin:12px 0;color:#ffd2dc;min-width:0">
          <h3 style="margin:0 0 8px">Незаконченный бой</h3>
          <p data-unfinished-description style="font-size:13px;line-height:1.5"></p>
          <div style="display:flex;flex-wrap:wrap;gap:10px">
            <button type="button" data-continue-game style="flex:1 1 120px;min-height:44px;white-space:normal;padding:12px;border-radius:12px">Продолжить</button>
            <button type="button" data-recover-game style="flex:1 1 160px;min-height:44px;white-space:normal;padding:12px;border-radius:12px">Завершить / сбросить</button>
          </div>
        </section>
        <div class="bt-game-card bt-game-card-soon" aria-disabled="true">
          <div class="bt-game-icon">🏆</div>
          <div class="bt-game-info">
            <h3>Скоро новая дуэль</h3>
            <p>Следующая мини-игра появится отдельным модулем в Game Center.</p>
            <div class="bt-game-tags">
              <span>soon</span>
            </div>
          </div>
        </div>
      </div>
    `;
    panel.querySelector('[data-panel-close]')?.addEventListener('click', closePanel);
    panel.querySelector('[data-game="war_hearts"]')?.addEventListener('click', () => openGame('war_hearts'));
    updateUnfinishedBattle();
    panel.querySelector('[data-continue-game]')?.addEventListener('click', () => openGame('war_hearts'));
    panel.querySelector('[data-recover-game]')?.addEventListener('click', () => {
      state.recoveryRequested = true;
      openGame('war_hearts');
      const frame = document.querySelector('.bt-game-frame');
      if (frame) postToGameFrame(frame, 'GC_OPEN_RECOVERY', {});
    });

    showToast('Арена Турниров');
    send('GC_DOOR_CLICKED', { door: 'arena', at: Date.now() });
  };
  const bindBridge = () => {
    window.addEventListener('message', e => {
      if (window.parent !== window && e.source !== window.parent) return;
      const d = e.data || {};
      if (d.kind !== 'vitrina:game-host') return;
      if(d.type==='GC_SCREEN_STATUS'||(d.type==='GC_CHAT_CHANGED'&&state.activeGameId==='war_hearts')){document.querySelector('.bt-game-frame')?.contentWindow?.postMessage(d,'*');return;}
      if (d.type === 'GC_INIT') {
        state.bridgeId = d.bridgeId || d.payload?.bridgeId || state.bridgeId || '';
        window.__GC_BRIDGE_ID = state.bridgeId;
        const capabilities = d.payload?.capabilities && typeof d.payload.capabilities === 'object' ? d.payload.capabilities : {};
        state.capabilities = { tower: String(capabilities.tower || ''), games: capabilities.games && typeof capabilities.games === 'object' ? { ...capabilities.games } : {} };
        window.__GC_CAPABILITY_TOKEN = state.capabilities.tower;
        setBridgeLabel(state.bridgeId ? 'bridge: connected' : 'bridge: no id');
        applySnapshot(d.payload?.snapshot);
        send('GC_READY', { at: Date.now(), userAgent: navigator.userAgent.slice(0, 80) });
        send('GC_REQUEST_SNAPSHOT');
        if (d.payload?.gameId) restoreActiveGame(d.payload.gameId);
        return;
      }
      // После iOS/Safari restore JS-state мог сброситься. Если пришёл новый bridgeId — принимаем его.
      if (!state.bridgeId && d.bridgeId) {
        state.bridgeId = d.bridgeId;
        setBridgeLabel('bridge: restored');
      }
      if (state.bridgeId && d.bridgeId && d.bridgeId !== state.bridgeId) return;
      if (d.type === 'GC_SNAPSHOT' || d.type === 'GC_HOST_STATE') {
        applySnapshot(d.payload);
        const gameIframe = document.querySelector('.bt-game-frame');
        if (gameIframe) postToGameFrame(gameIframe, 'GC_SNAPSHOT', d.payload);
        return;
      }
      if (d.type === 'GC_SAVE_RESPONSE') {
        const frame = document.querySelector('.bt-game-frame');
        if (frame) postToGameFrame(frame, 'GC_SAVE_RESPONSE', d.payload || {});
        return;
      }
      if (d.type === 'GC_SIGNALING_RESPONSE') {
        const gameIframe = document.querySelector('.bt-game-frame');
        if (gameIframe) {
          postToGameFrame(gameIframe, 'GC_SIGNALING_RESPONSE', d.payload || {});
        }
        return;
      }
      if (d.type === 'GC_FRIENDS_RESPONSE') {
        const gameIframe = document.querySelector('.bt-game-frame');
        if (gameIframe) {
          postToGameFrame(gameIframe, 'GC_FRIENDS_RESPONSE', d.payload || {});
        }
        return;
      }
      if (d.type === 'GC_RESTORE_GAME') {
        restoreActiveGame(d.payload?.gameId || state.activeGameId || 'war_hearts');
        return;
      }
    });
    if (isStandalone()) {
      setBridgeLabel('standalone');
      applySnapshot({ user: { displayName: 'Standalone' }, progress: { level: 1, xp: 0, achievementsUnlocked: 0, achievementsTotal: 0 }, wallet: { available: false, shards: 0, locked: 0, version: 0 }, player: { title: '' } });
    }
  };
  const bindScrollProxy = () => {
    const scene = $('scene');
    if (!scene) return;
    scene.addEventListener(
      'wheel',
      event => {
        send('GC_PARENT_SCROLL', { deltaY: event.deltaY, at: Date.now() });
      },
      { passive: true }
    );
  };
  const bindHotspots = () => {
    $('exit-game')?.addEventListener('click', e => {
      e.preventDefault();
      e.stopPropagation();
      exitGame();
    });
    document.querySelectorAll('[data-tab]').forEach(btn => {
      btn.addEventListener('click', e => {
        e.preventDefault();
        e.stopPropagation();
        switchTab(btn.dataset.tab);
      });
    });
    document.querySelectorAll('[data-door]').forEach(btn => {
      btn.addEventListener('click', e => {
        e.preventDefault();
        e.stopPropagation();
        const door = btn.dataset.door || 'unknown';
        const label = btn.getAttribute('aria-label') || door;
        if (door === 'arena') {
          openArena();
          return;
        }
        if (door === 'fame') {
          openFame();
          return;
        }
        showToast(`${label}: скоро откроется`);
        send('GC_DOOR_CLICKED', { door, at: Date.now() });
      });
    });
  };
  const init = () => {
    document.body.dataset.mode = 'play';
    // Слушаем сигналы от внутренней игры
    window.addEventListener('message', e => {
      const d = e.data || {};
      if (d.kind === 'vitrina:game-host') {
        const frame = document.querySelector('.bt-game-frame');
        if (!frame?.contentWindow || e.source !== frame.contentWindow || d.bridgeId !== state.bridgeId) return;
        if (d.type === 'GC_CHAT_DIRECT') window.parent.postMessage({ kind: 'vitrina:game-host', bridgeId: state.bridgeId, type: 'GC_CHAT_DIRECT', payload: d.payload || {} }, '*');
        return;
      }
      if (d.kind !== 'vitrina:game') return;
      const gameIframe = document.querySelector('.bt-game-frame');
      if (gameIframe?.contentWindow && e.source !== gameIframe.contentWindow) return;
      const gameId = gameIframe?.dataset?.gameId || state.activeGameId || '';
      if (d.type === 'GC_GAME_SETUP_READY') {
        if (!gameIframe?.contentWindow || e.source !== gameIframe.contentWindow || d.bridgeId !== state.bridgeId) return;
        hideGameLoading($('bt-game-host'));
        send('GC_GAME_VISIBLE', {capabilityToken:getGameCapability(gameId)});
        return;
      }
      if (d.type === 'GC_CHAT_DIRECT') {
        if (!gameIframe?.contentWindow || e.source !== gameIframe.contentWindow || d.bridgeId !== state.bridgeId) return;
        window.parent.postMessage({ kind: 'vitrina:game-host', bridgeId: state.bridgeId, type: 'GC_CHAT_DIRECT', payload: d.payload || {} }, '*');
        return;
      }
      if (d.type === 'GC_GAME_VISIBLE') {
        if (!gameIframe?.contentWindow || e.source !== gameIframe.contentWindow || d.bridgeId !== state.bridgeId) return;
        hideGameLoading($('bt-game-host'));
        send('GC_GAME_VISIBLE', {capabilityToken:getGameCapability(gameId)});
        return;
      }
      if (['GC_SCREEN_ACTIVE','GC_MATCH_AUDIT','GC_CHAT_VIEW'].includes(d.type)) {
        if(!gameIframe?.contentWindow || e.source!==gameIframe.contentWindow || d.bridgeId!==state.bridgeId)return;
        send(d.type,{...d.payload,gameId,capabilityToken:getGameCapability(gameId)});
        return;
      }
      if (d.type === 'GC_DIAGNOSTIC') {
        if (!gameIframe?.contentWindow || e.source !== gameIframe.contentWindow || d.bridgeId !== state.bridgeId) return;
        send('GC_DIAGNOSTIC', d.payload || {});
        return;
      }
      if (d.type === 'GC_SIGNALING_REQUEST') {
        send('GC_SIGNALING_REQUEST', { ...(d.payload || {}), capabilityToken: getGameCapability(gameId) });
        return;
      }
      if (d.type === 'GC_FRIENDS_REQUEST') {
        send('GC_FRIENDS_REQUEST', { ...(d.payload || {}), capabilityToken: getGameCapability(gameId) });
        return;
      }
      if (d.type === 'GC_CLOSE') {
        closeGameHost();
        return;
      }
      if (d.type === 'GC_COLLAPSE_GAME') {
        state.screen = 'game';
        if (gameId) state.activeGameId = gameId;
        send('GC_COLLAPSE_GAME', { ...(d.payload || {}), gameId: state.activeGameId, at: Date.now() });
        return;
      }
      if (d.type === 'GC_SAVE_DATA') {
        if (gameId === 'war_hearts' && d.payload?.key === 'matchDraft') {
          state.snapshot = state.snapshot || {};
          state.snapshot.gameData = { ...(state.snapshot.gameData || {}), war_hearts_matchDraft: d.payload.data };
          updateUnfinishedBattle();
        }
        send('GC_SAVE_DATA', { ...(d.payload || {}), capabilityToken: getGameCapability(gameId) || String(d.capabilityToken || '') });
        return;
      }
      if (d.type === 'GC_AUTH_LOGIN') {
        send('GC_AUTH_LOGIN', d.payload || {});
        return;
      }
      if (d.type === 'GC_READY' || d.type === 'GC_REQUEST_SNAPSHOT') {
        state.screen = 'game';
        if (gameId) state.activeGameId = gameId;
        if (gameIframe) {
          if (d.type === 'GC_READY') {
            postToGameFrame(gameIframe, 'GC_INIT', { bridgeId: state.bridgeId, gameId: state.activeGameId, capabilityToken: getGameCapability(state.activeGameId), snapshot: state.snapshot, at: Date.now() });
            postToGameFrame(gameIframe, 'GC_RESTORE_GAME', { gameId: state.activeGameId, at: Date.now() });
          }
          if (state.snapshot) postToGameFrame(gameIframe, 'GC_SNAPSHOT', state.snapshot);
          if (state.recoveryRequested) {
            state.recoveryRequested = false;
            postToGameFrame(gameIframe, 'GC_OPEN_RECOVERY', {});
          }
        }
      }
    });
    fitWorld();
    bindBridge();
    bindHotspots();
    bindScrollProxy();
    const launchParams = new URLSearchParams(window.location.search);
    if (launchParams.get('gcGame') === 'war_hearts' || launchParams.get('game') === 'war_hearts') {
      const intent = takeLaunchIntent();
      if (intent) {
        setTimeout(() => openGame('war_hearts', intent), 120);
      }
    }
    let resizeTimer = 0;
    window.addEventListener(
      'resize',
      () => {
        clearTimeout(resizeTimer);
        resizeTimer = setTimeout(fitWorld, 80);
      },
      { passive: true }
    );
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) fitWorld();
    });
    const img = $('bg-image');
    if (img?.complete) fitWorld();
    else img?.addEventListener('load', fitWorld, { once: true });
  };
  init();
})();

