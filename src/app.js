import { canRevealFinalFleet } from './game/final-privacy.js';
import { createConnectionRecovery } from './game/connection-recovery.js';
import { createMatchAudit } from './game/match-audit.js';
import { createEmptyBoard, createFleet, autoPlaceFleet, syncFleetToBoard, formatCellName, getShipCellsAt, isShipSunk, markSunkPerimeter } from './game/board.js';
import { createInitialState } from './game/state.js';
import { pickSmartTarget } from './game/targeting.js';
import { applyRevealToBoard, createSalt, packBoardReveal, validateRevealLayout } from './game/fair-play.js';
import { createMatchPersistence } from './game/match-persistence.js?rev=20261218-chat-v2';
import { WarHeartsSession } from './net/war-hearts-session.js?rev=cost2';
import { createNetworkCombat } from './game/network-combat.js?rev=20261218-chat-v2';
import { createNetworkWatchdog } from './game/network-watchdog.js?rev=20261216-wake-recovery-1';
import { composeBattlePrivateChat } from './game/private-chat-state.js?rev=20261218-hybrid-chat-1';
import { renderMenu } from './screens/menu.js';
import { renderOpponentSelect } from './screens/opponent-select.js';
import { renderField } from './screens/field.js';
import { renderInviteWait } from './screens/invite-wait.js';
import { renderBattle } from './screens/battle.js?rev=20261216-wake-recovery-1';
import './ui/chat-view.js?rev=20261216-chat-time-1';
const $ = id => document.getElementById(id);
const GAME_ID = 'war_hearts';
const launchIntent = new URLSearchParams(window.location.search);
const hasFreshLaunch = ['privateInvite','join','inviteFriend'].some(key => launchIntent.has(key));
let hostBridgeId = '';
const postToHost = (type, payload = {}) => {
  if (window.parent === window) return false;
  try {
    window.parent.postMessage({ kind: 'vitrina:game', bridgeId: hostBridgeId, capabilityToken: String(window.__GC_CAPABILITY_TOKEN || ''), type, gameId: GAME_ID, payload: { gameId: GAME_ID, ...payload, capabilityToken: String(window.__GC_CAPABILITY_TOKEN || ''), at: payload.at || Date.now() } }, '*');
    return true;
  } catch {
    return false;
  }
};
const initialFleet = autoPlaceFleet(createFleet());
const state = createInitialState({
  snapshot: null,
  player: { id: `wh_${Math.random().toString(36).slice(2, 10)}`, name: 'Слушатель', title: 'Новичок Сердец' },
  fleet: initialFleet,
  myBoard: syncFleetToBoard(initialFleet, createEmptyBoard()),
  enemyBoard: syncFleetToBoard(autoPlaceFleet(createFleet()), createEmptyBoard())
});
window.addEventListener('message', e => {
  if (window.parent !== window && e.source !== window.parent) return;
  const d = e.data || {};
  if (d.kind !== 'vitrina:game-host') return;
  if (d.type === 'GC_FRIENDS_RESPONSE') { const row=pendingGameChat.get(d.payload?.requestId); if(row){pendingGameChat.delete(d.payload.requestId);clearTimeout(row.timeout);if(d.payload.ok)row.resolve(d.payload.result);else row.reject(Object.assign(new Error(d.payload.error||'friends_rpc_failed'),{status:d.payload.status}));} return; }
  if(d.type==='GC_CHAT_CHANGED'){void refreshPrivateGameChat();return;}
  if (d.type === 'GC_CHAT_DIRECT') { if (d.payload?.envelope) session.onChat(d.payload.envelope); return; }
  if (d.bridgeId) {
    hostBridgeId = d.bridgeId;
    window.__GC_BRIDGE_ID = hostBridgeId;
  }
  if (d.type === 'GC_INIT') {
    window.__GC_CAPABILITY_TOKEN = String(d.payload?.capabilityToken || '');
    const snap = d.payload?.snapshot || null;
    if (snap) {
      state.snapshot = snap;
      state.friendIdentity = snap.friend || null;
      if (snap.user?.displayName) state.player.name = snap.user.displayName;
      if (snap.user?.gcAccountId) state.player.id = snap.user.gcAccountId;
    }
    postToHost('GC_REQUEST_SNAPSHOT');
    render();
    return;
  }
  if (d.type === 'GC_OPEN_RECOVERY') {
    const button = document.getElementById('recovery-btn');
    if (button) {
      button.dataset.recoveryRequested = '1';
      button.title = 'Нажмите, чтобы открыть восстановление игры';
      button.classList.add('is-recovery-requested');
    }
    return;
  }
  if (d.type === 'GC_SNAPSHOT') {
    state.snapshot = d.payload || state.snapshot;
    state.friendIdentity = d.payload?.friend || d.payload?.snapshot?.friend || null;
    if (d.payload?.user?.displayName) state.player.name = d.payload.user.displayName;
    if (d.payload?.user?.gcAccountId) state.player.id = d.payload.user.gcAccountId;
    if (!restoreMatchDraft()) render();
    return;
  }
  if (d.type === 'GC_SCREEN_STATUS') {state.screenWakeStatus=String(d.payload?.status||'unknown');matchAudit.update();return;}
  if (d.type === 'GC_RESTORE_GAME') {
    lastScreenActive=null;chatView='';
    connectionRecovery?.start();
    document.body.dataset.screen = state.screen || 'menu';
    $('app')?.removeAttribute('hidden');
    $('screen-root')?.removeAttribute('hidden');
    render();
    // После восстановления просим свежий snapshot, чтобы кнопка сворачивания не теряла play/pause-состояние.
    const requestSnapshot = () => postToHost('GC_REQUEST_SNAPSHOT');
    requestSnapshot();
    setTimeout(requestSnapshot, 150);
  }
});
postToHost('GC_READY');
const waitForHostBridge = async (timeoutMs = 5000) => {
  if (window.parent === window) return true;
  const startedAt = Date.now();
  while (!hostBridgeId && Date.now() - startedAt < timeoutMs) {
    postToHost('GC_READY');
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  return !!hostBridgeId;
};
const session = new WarHeartsSession({ gameId: GAME_ID, player: state.player });
let privateChat = [];
let chatView='',chatDirty=false;
let privateChatFriendId = '';
let privateChatCore = null;
let privateChatLoading = false;
const isFriendOpponent = () => state.opponent?.type === 'network' && !!state.friendIdentity?.friendId && state.friendIdentity.friendId !== state.snapshot?.friend?.friendId;
const stopPrivateGameChat = () => {  privateChat = []; privateChatCore = null; privateChatFriendId = '';  privateChatLoading = false; session.onChat=()=>{}; };
const requestFriendsRpc = (method, args = []) => new Promise((resolve, reject) => {
  const requestId = `game_rpc_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`;
  const timeout = setTimeout(() => { pendingGameChat.delete(requestId); reject(new Error('friends_rpc_timeout')); }, 20000);
  pendingGameChat.set(requestId, { resolve, reject, timeout });
  postToHost('GC_FRIENDS_REQUEST', { requestId, method, args });
});
const attachPrivateGameChat = async () => {
  const peerId = String(state.opponent?.friendId || state.opponent?.id || '').trim();
  if (!peerId || !state.opponent?.isFriend || peerId === state.snapshot?.friend?.friendId) return false;
  if (privateChatFriendId === peerId && privateChatCore) return true;
  stopPrivateGameChat(); privateChatFriendId = peerId;
  const request = requestFriendsRpc;
  privateChatCore = { identity: { friendId: state.snapshot?.friend?.friendId || '', displayName: state.player.name }, getChatMessages: arg => request('getChatMessages',[arg]), sendChatMessage: arg => request('sendChatMessage',[arg]), createChatEnvelope: arg => request('createChatEnvelope',[arg]), sendChatEnvelope: arg => request('sendChatEnvelope',[arg]), enqueueChatEnvelope: arg => request('enqueueChatEnvelope',[arg]), flushChatOutbox: () => request('flushChatOutbox',[]), decryptChatEnvelope: arg => request('decryptChatEnvelope',[arg]), markChatRead: arg => request('markChatRead',[arg]) };
  try {
    const response = await request('getChatMessages',[{friendId:peerId,after:0}]);
    const initialMessages = Array.isArray(response) ? response : Array.isArray(response?.items) ? response.items : null;
    if (!initialMessages) throw new Error('friends_chat_response_invalid');
    if(privateChatFriendId!==peerId)return false;
    privateChat = initialMessages.filter(message => message && typeof message === 'object');
    session.onChat = envelope => { if (envelope?.senderId !== peerId || envelope?.friendId !== privateChatCore?.identity?.friendId || !privateChatCore) return; void privateChatCore.decryptChatEnvelope(envelope).then(msg => { if (!msg || privateChat.some(item => item.msgId === msg.msgId || item.clientMsgId === msg.clientMsgId)) return; privateChat.push(msg); msg.localStatus='direct_received'; postToHost('GC_CHAT_DIRECT', { envelope: { ...envelope, recipientId: privateChatCore.identity.friendId }, received: true }); showChatToast(msg); render(); }).catch(() => null); };
    render();
    return true;
  } catch(error) {
    if(privateChatFriendId!==peerId)return false;
    // Optional friend chat must never block ranked RPS or the battle renderer.
    
    privateChat = []; privateChatCore = null; privateChatFriendId = ''; privateChatLoading = false;
    session.onChat=()=>{};
    try { toast(`Защищённый чат временно недоступен: ${error.message}`); } catch {}
    return false;
  }
};
const pendingGameChat = new Map();
const refreshPrivateGameChat = async () => {
  const core=privateChatCore,id=privateChatFriendId;
  if(!core||!id||document.hidden||state.screen!=='battle')return;
  if(privateChatLoading){chatDirty=true;return;}
  privateChatLoading=true;
  try{
    const rows=await core.getChatMessages({friendId:id,cached:true});
    if(core!==privateChatCore||!Array.isArray(rows)||document.hidden||state.screen!=='battle')return;
    const local=privateChat.filter(x=>x.localStatus&&x.localStatus!=='server_synced'&&!rows.some(m=>m.fromFriendId===x.fromFriendId&&m.clientMsgId===x.clientMsgId));
    const next=rows.concat(local);
    if(JSON.stringify(next)!==JSON.stringify(privateChat)){privateChat=next;render();}
    const msgIds=rows.filter(m=>m.fromFriendId===id&&!m.readAt&&!m.decryptFailed).map(m=>m.msgId);
    if(msgIds.length&&document.querySelector('.wh-chat')?.getClientRects().length)await core.markChatRead({friendId:id,msgIds});
  }catch(error){console.warn('[Chat]',error.status||'sync');}
  finally{privateChatLoading=false;if(chatDirty){chatDirty=false;void refreshPrivateGameChat();}}
};

let computerTimer = 0;
let playerAutoTimer = 0;
let inviteTimer = 0;
let matchPersistence = null;
let networkCombat = null;
let networkWatchdog = null;
let connectionRecovery=null;
const matchAudit=createMatchAudit({state,postToHost});
let lastScreenActive=null;
let sessionReady = Promise.resolve(false);
let lanJoinPromise = null;
const saveMatchDraftNow = () => matchPersistence?.saveMatchDraftNow();
const scheduleSaveMatchDraft = () => matchPersistence?.scheduleSaveMatchDraft();
const restoreMatchDraft = () => {
  if (hasFreshLaunch || !state.cloudDraftLoaded) return false;
  const restored = matchPersistence?.restoreMatchDraft() || false;
  if (restored && state.network?.ranked && state.ranked?.matchId) {
    const restoredRanked = state.ranked;
    Promise.resolve(sessionReady).then(async ready => {
      if (!ready || state.ranked !== restoredRanked || !state.restoredDraft) return;
      const response = await session.getRankedMatchStatus(restoredRanked.matchId);
      if (state.ranked !== restoredRanked || !state.restoredDraft) return;
      const match = response?.match || {};
      restoredRanked.serverStatus = match.status || restoredRanked.serverStatus;
      restoredRanked.economy = match.economy || restoredRanked.economy;
      restoredRanked.settlement = match.settlement || restoredRanked.settlement;
      if (['settled','forfeited','disputed','aborted','refunded'].includes(match.status) && ['paid','refunded','not_required'].includes(match.economy?.status)) {
        state.phase = 'finished'; state.restoredDraft = false; saveMatchDraftNow(); render();
      }
    }).catch(() => {});
  }
  return restored;
};
const clearMatchDraft = () => {
  cancelDraft();
  return matchPersistence?.clearMatchDraft();
};
let launchCancelled = false;
const isLaunchCancelled = () => launchCancelled;
let privateLaunchTimer = 0;
const armPrivateLaunchDeadline = () => {
  clearTimeout(privateLaunchTimer);
  privateLaunchTimer = setTimeout(() => {
    if (!state.privateLaunchAwaitingField) return;
    state.privateLaunchNotice = 'Подключение пока не завершено. Можно подождать или свернуть игру. Сессия не завершается автоматически.';
    render();
  }, 25000);
};
const finishPrivateLaunchScreen = () => {
  clearTimeout(privateLaunchTimer);
  privateLaunchTimer = 0;
  state.privateLaunchAwaitingField = false;
  state.privateLaunchNotice = '';
};

const markLaunchCancelled = () => {
  launchCancelled = true;
};
const stripLaunchParams = () => {
  const u = new URL(window.location.href);
  ['inviteFriend', 'privateInvite', 'inviteRole', 'join', 'room', 'key', 'secret'].forEach(key => u.searchParams.delete(key));
  window.history.replaceState(null, '', u.toString());
};
const waitForFriendIdentity = async (timeoutMs = 3500) => {
  const started = Date.now();
  while (!state.friendIdentity?.friendId && Date.now() - started < timeoutMs) {
    postToHost('GC_REQUEST_SNAPSHOT');
    await new Promise(resolve => setTimeout(resolve, 120));
  }
  return state.friendIdentity || state.snapshot?.friend || null;
};
const isYandexAuthed = () => !!state.snapshot?.user?.yandexLinked;
const requestYandexLogin = () => {
  postToHost('GC_AUTH_LOGIN', { reason: 'war_hearts_ranked_required' });
  postToHost('GC_REQUEST_SNAPSHOT');
  toast('Откройте вход через Яндекс в основном приложении');
};
const waitForYandexAuth = async (timeoutMs = 18000) => {
  const started = Date.now();
  while (!isYandexAuthed() && Date.now() - started < timeoutMs) {
    postToHost('GC_REQUEST_SNAPSHOT');
    await new Promise(resolve => setTimeout(resolve, 500));
  }
  return isYandexAuthed();
};
const openRankedAuthGate = ({ title = 'Рейтинговый бой', text = 'Войдите через Яндекс. Сетевые бои всегда рейтинговые и требуют ставку 100 ♦.', loginText = 'Войти через Яндекс', onAuthed } = {}) => {
  const overlay = document.createElement('div');
  overlay.className = 'wh-modal-overlay';
  overlay.innerHTML = `
    <div class="wh-modal-box">
      <h3 class="wh-modal-title">${title}</h3>
      <p class="wh-modal-text">${text}</p>
      <div class="wh-modal-actions" style="flex-direction:column;gap:10px">
        <button class="wh-btn" type="button" id="wh-auth-login" style="background:linear-gradient(135deg,#ff9800,#f57c00)">
          🏆 ${loginText}
        </button>
        <button class="wh-btn secondary" type="button" id="wh-auth-cancel" style="background:transparent;border:1px solid rgba(255,255,255,.2)">
          Отмена
        </button>
      </div>
    </div>
  `;
  document.body.appendChild(overlay);
  overlay.querySelector('#wh-auth-cancel').onclick = () => overlay.remove();
  overlay.querySelector('#wh-auth-login').onclick = async () => {
    requestYandexLogin();
    if (!(await waitForYandexAuth())) {
      toast('Авторизация пока не завершена');
      return;
    }
    overlay.remove();
    onAuthed?.();
  };
};
const makeEmptyBoard = () => Array.from({ length: 10 }, () => Array.from({ length: 10 }, () => ({ ship: false, status: '' })));
const clearBattleTimers = () => {
  clearTimeout(computerTimer);
  clearTimeout(playerAutoTimer);
};
const INVITE_TTL_MS = 120000;
const boardShipCells = board => board.flat().filter(cell => cell.ship);
const isBoardDefeated = board => {
  const ships = boardShipCells(board);
  return ships.length > 0 && ships.every(cell => cell.status === 'hit');
};
const createMatchStats = () => ({
  matchId: `whm_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`,
  startedAt: Date.now(),
  finishedAt: 0,
  playerShots: 0,
  opponentShots: 0,
  playerHits: 0,
  opponentHits: 0,
  playerMisses: 0,
  opponentMisses: 0,
  playerSunk: 0,
  opponentSunk: 0,
  playerHitStreak: 0,
  opponentHitStreak: 0,
  playerBestHitStreak: 0,
  opponentBestHitStreak: 0,
  playerSunkStreak: 0,
  opponentSunkStreak: 0,
  playerBestSunkStreak: 0,
  opponentBestSunkStreak: 0
});
const resetMatchStats = () => {
  state.matchStats = createMatchStats();
};
const resetFairPlayForMatch = () => {
  state.fairPlay = { matchId: state.matchStats.matchId, mySalt: createSalt(), myCommitHash: '', enemyCommitHash: '', myReveal: null, enemyReveal: null, revealed: false, myLayoutOk: null, enemyLayoutOk: null, enemyCommitOk: null, enemyTranscriptOk: null, note: 'commit будет рассчитан перед сетевым матчем' };
};
const revealFinalBoards = () => {
  const myReveal = packBoardReveal(state.myBoard);
  const myCheck = validateRevealLayout(myReveal);
  applyRevealToBoard(state.myBoard, myReveal);
  if (state.opponent?.type === 'network') {
    state.fairPlay = {
      ...state.fairPlay,
      matchId: state.matchStats.matchId,
      myReveal,
      revealed: !!state.fairPlay.enemyReveal,
      myLayoutOk: myCheck.ok,
      enemyLayoutOk: state.fairPlay.enemyLayoutOk,
      enemyCommitOk: state.fairPlay.enemyCommitOk,
      note: state.fairPlay.enemyReveal ? state.fairPlay.note : 'ожидается BOARD_REVEAL соперника'
    };
    return;
  }
  const enemyReveal = packBoardReveal(state.enemyBoard);
  const enemyCheck = validateRevealLayout(enemyReveal);
  applyRevealToBoard(state.enemyBoard, enemyReveal);
  state.fairPlay = { ...state.fairPlay, matchId: state.matchStats.matchId, myReveal, enemyReveal, revealed: true, myLayoutOk: myCheck.ok, enemyLayoutOk: enemyCheck.ok, enemyCommitOk: true, note: 'локальный бой: расстановка раскрыта и проверена по правилам' };
};
const finishMatch = (result, message) => {
  if (state.phase === 'finished') return;
  state.result = result;
  state.phase = 'finished';
  state.autoBattle.player = false;
  clearTimeout(playerAutoTimer);
  clearTimeout(computerTimer);
  state.matchStats.finishedAt = Date.now();
  if(canRevealFinalFleet(state)){revealFinalBoards();}
  else {state.fairPlay.revealed=false;state.network.awaitingReveal=false;}
  addSystemMessage(message);
  if (privateChatCore && privateChatFriendId && state.ranked?.serverStatus === 'settled') {
    const summary = `Игра завершена: ${result === 'win' ? 'победа' : 'поражение'} (результат подтверждён сервером).`;
    void privateChatCore.sendChatMessage({toFriendId:privateChatFriendId,text:summary,clientMsgId:`game_event_${state.matchStats.matchId||Date.now()}`}).catch(()=>{});
  }
  if(canRevealFinalFleet(state))addSystemMessage('Бой завершён уничтожением флота.');
  if (state.soloRoom) { state.soloRoom = false; session.close().catch(() => {}); clearMatchDraft(); }
  if (state.opponent?.type === 'network') {
    networkCombat?.sendMatchFinished(result);
    networkCombat?.sendBoardReveal();
  }
  render();
  saveMatchDraftNow();
};
const registerShotStats = (side, result) => {
  const stats = state.matchStats;
  if (!stats.matchId) stats.matchId = `whm_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  if (!stats.startedAt) stats.startedAt = Date.now();
  const hit = result === 'hit' || result === 'sunk';
  if (side === 'player') {
    stats.playerShots++;
    if (hit) {
      stats.playerHits++;
      stats.playerHitStreak++;
      stats.playerBestHitStreak = Math.max(stats.playerBestHitStreak || 0, stats.playerHitStreak);
    } else {
      stats.playerMisses++;
      stats.playerHitStreak = 0;
    }
    if (result === 'sunk') {
      stats.playerSunk++;
      stats.playerSunkStreak = Number(stats.playerSunkStreak || 0) + 1;
      stats.playerBestSunkStreak = Math.max(Number(stats.playerBestSunkStreak || 0), stats.playerSunkStreak);
    } else if (result === 'miss') {
      stats.playerSunkStreak = 0;
    }
    return;
  }
  stats.opponentShots++;
  if (hit) {
    stats.opponentHits++;
    stats.opponentHitStreak++;
    stats.opponentBestHitStreak = Math.max(stats.opponentBestHitStreak || 0, stats.opponentHitStreak);
  } else {
    stats.opponentMisses++;
    stats.opponentHitStreak = 0;
  }
  if (result === 'sunk') {
    stats.opponentSunk++;
    stats.opponentSunkStreak = Number(stats.opponentSunkStreak || 0) + 1;
    stats.opponentBestSunkStreak = Math.max(Number(stats.opponentBestSunkStreak || 0), stats.opponentSunkStreak);
  } else if (result === 'miss') {
    stats.opponentSunkStreak = 0;
  }
};
const addSystemMessage = text => {
  state.chat.push({ from: 'Система', text, at: Date.now() });
  scheduleSaveMatchDraft();
};
let chatFxTimer = 0;
const showChatToast = msg => {
  const text = String(msg?.text || '').trim().slice(0, 300);
  if (!text) return;
  const fx = {text, expiresAt: Date.now() + 3000};
  state.peerChatFx = fx;
  clearTimeout(chatFxTimer);
  chatFxTimer = setTimeout(() => {
    if (state.peerChatFx === fx) { state.peerChatFx = null; render(); }
  }, 3000);
};
const showBattleFx = (lane, kind) => {
  const labels = { miss: 'ПРОМАХ', hit: 'РАНИЛ', sunk: 'УБИЛ' };
  state.battleFx = { lane, kind, text: labels[kind] || String(kind || '').toUpperCase(), id: Date.now() };
  render();
  const fxId = state.battleFx.id;
  setTimeout(() => {
    if (state.battleFx?.id === fxId) {
      state.battleFx = null;
      render();
    }
  }, 920);
};
const computerShoot = () => {
  if (state.screen !== 'battle' || state.phase !== 'computer') return;
  const target = pickSmartTarget(state.myBoard);
  if (!target) {
    state.phase = 'player';
    render();
    schedulePlayerAutoShot();
    return;
  }
  const coord = formatCellName(target.x, target.y);
  const hit = !!target.cell.ship;
  target.cell.status = hit ? 'hit' : 'miss';
  const shipCells = hit ? getShipCellsAt(state.myBoard, target.x, target.y) : [];
  const sunk = hit && isShipSunk(state.myBoard, shipCells);
  if (sunk) markSunkPerimeter(state.myBoard, shipCells);
  const fxKind = sunk ? 'sunk' : hit ? 'hit' : 'miss';
  const resultText = sunk ? 'убил корабль' : hit ? 'ранил корабль' : 'промахнулся';
  registerShotStats('opponent', fxKind);
  showBattleFx('mine', fxKind);
  addSystemMessage(`Компьютер стреляет ${coord}: ${resultText}.`);
  if (isBoardDefeated(state.myBoard)) {
    finishMatch('loss', 'Матч завершён: поражение.');
    return;
  }
  if (!hit) {
    state.phase = 'player';
    render();
    scheduleSaveMatchDraft();
    schedulePlayerAutoShot();
    return;
  }
  render();
  scheduleSaveMatchDraft();
  clearTimeout(computerTimer);
  computerTimer = setTimeout(computerShoot, 720);
};
const toast = text => {
  const el = $('toast');
  if (!el) return;
  el.textContent = text;
  el.hidden = false;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => {
    el.hidden = true;
  }, 1500);
};
const openTurnDuel = () => {
  const old = document.querySelector('.wh-rps-modal-overlay');
  if (old) old.remove();
  state.rps = { active: true, playerChoice: '', opponentChoice: '', message: 'Выбери знак. Победитель делает первый выстрел.' };
  const choices = [
    { id: 'rock', icon: '✊', label: 'Камень' },
    { id: 'scissors', icon: '✌️', label: 'Ножницы' },
    { id: 'paper', icon: '✋', label: 'Бумага' }
  ];
  const overlay = document.createElement('div');
  overlay.className = 'wh-rps-modal-overlay';
  overlay.innerHTML = `
    <div class="wh-rps-modal-box">
      <div class="wh-rps-kicker">Розыгрыш первого хода</div>
      <h2 class="wh-rps-title">Камень · Ножницы · Бумага</h2>
      <p class="wh-rps-text" id="wh-rps-text">${state.rps.message}</p>
      <div class="wh-rps-choices" id="wh-rps-choices">
        ${choices
          .map(
            choice => `
          <button class="wh-rps-choice" type="button" data-choice="${choice.id}">
            <span>${choice.icon}</span>
            <b>${choice.label}</b>
          </button>
        `
          )
          .join('')}
      </div>
      <div class="wh-rps-result" id="wh-rps-result" hidden></div>
    </div>
  `;
  document.body.appendChild(overlay);
  const getOpponentChoice = () => choices[Math.floor(Math.random() * choices.length)].id;
  const getChoiceLabel = id => choices.find(choice => choice.id === id)?.label || id;
  const compare = (player, opponent) => {
    if (player === opponent) return 'draw';
    if ((player === 'rock' && opponent === 'scissors') || (player === 'scissors' && opponent === 'paper') || (player === 'paper' && opponent === 'rock')) {
      return 'player';
    }
    return 'opponent';
  };
  const confirmLeave = () => {
    const confirm = document.createElement('div');
    confirm.className = 'wh-modal-overlay';
    confirm.innerHTML = `
      <div class="wh-modal-box">
        <h3 class="wh-modal-title">Покинуть бой?</h3>
        <p class="wh-modal-text">Если покинуть сейчас, это будет засчитано как поражение. Вернуться в главное меню?</p>
        <div class="wh-modal-actions">
          <button class="wh-btn secondary" type="button" id="wh-rps-leave-cancel">Остаться</button>
          <button class="wh-btn" type="button" id="wh-rps-leave-confirm" style="background:var(--wh-red)">Покинуть</button>
        </div>
      </div>
    `;
    document.body.appendChild(confirm);
    confirm.querySelector('#wh-rps-leave-cancel').onclick = () => confirm.remove();
    confirm.querySelector('#wh-rps-leave-confirm').onclick = () => {
      confirm.remove();
      overlay.remove();
      state.rps.active = false;
      state.result = 'loss';
      state.phase = 'finished';
      state.matchStats.finishedAt = Date.now();
      addSystemMessage('Игрок покинул бой до первого выстрела. Засчитано поражение.');
      actions.openMenu();
    };
  };
  const showResult = result => {
    const choicesEl = overlay.querySelector('#wh-rps-choices');
    const resultEl = overlay.querySelector('#wh-rps-result');
    const text = overlay.querySelector('#wh-rps-text');
    if (choicesEl) choicesEl.hidden = true;
    if (text) {
      text.textContent = result === 'player' ? 'Поздравляем, ваш ход первый.' : 'Ваш соперник получил право первого выстрела.';
    }
    resultEl.hidden = false;
    resultEl.innerHTML = `
      <div class="wh-rps-result-card ${result === 'player' ? 'is-player' : 'is-opponent'}">
        <b>${result === 'player' ? 'Первый ход твой' : 'Первым ходит соперник'}</b>
        <span>${result === 'player' ? 'Начни бой и выбери цель.' : 'После старта соперник сделает первый выстрел.'}</span>
      </div>
      <div class="wh-rps-actions">
        <button class="wh-btn" type="button" id="wh-rps-start">Начать бой</button>
        <button class="wh-btn secondary" type="button" id="wh-rps-leave">Покинуть</button>
      </div>
    `;
    resultEl.querySelector('#wh-rps-start').onclick = () => {
      state.rps.active = false;
      overlay.remove();
      if (result === 'player') {
        state.phase = 'player';
        addSystemMessage('Розыгрыш завершён. Первый ход твой.');
        render();
        scheduleSaveMatchDraft();
        schedulePlayerAutoShot();
        return;
      }
      state.phase = 'computer';
      addSystemMessage('Розыгрыш завершён. Первым ходит соперник.');
      render();
      scheduleSaveMatchDraft();
      clearTimeout(computerTimer);
      computerTimer = setTimeout(computerShoot, 720);
    };
    resultEl.querySelector('#wh-rps-leave').onclick = confirmLeave;
  };
  overlay.querySelectorAll('[data-choice]').forEach(btn => {
    btn.addEventListener('click', () => {
      const playerChoice = btn.dataset.choice;
      const opponentChoice = getOpponentChoice();
      const result = compare(playerChoice, opponentChoice);
      const text = overlay.querySelector('#wh-rps-text');
      state.rps.playerChoice = playerChoice;
      state.rps.opponentChoice = opponentChoice;
      if (result === 'draw') {
        state.rps.message = `Ничья: ${getChoiceLabel(playerChoice)} против ${getChoiceLabel(opponentChoice)}. Ещё раз!`;
        if (text) text.textContent = state.rps.message;
        overlay.classList.remove('is-shake');
        void overlay.offsetWidth;
        overlay.classList.add('is-shake');
        return;
      }
      state.rps.message = `${getChoiceLabel(playerChoice)} против ${getChoiceLabel(opponentChoice)}.`;
      showResult(result);
    });
  });
};
let draftEpoch=0, draftAck='', draftDue=0, draftForce=false;
function cancelDraft(){
  draftEpoch++;draftAck='';draftDue=0;draftForce=false;
  clearTimeout(state.cloudDraftTimer);state.cloudDraftTimer=0;state.pendingCloudDraft=null;
}
function queueDraft(draft){
  const roomId=session.bridge?.roomId;
  if(!roomId||(draft?.transport?.roomId&&draft.transport.roomId!==roomId))return;
  const copy=JSON.parse(JSON.stringify(draft));
  const key=JSON.stringify([roomId,{...copy,savedAt:undefined}]);
  state.pendingCloudDraft={roomId,draft:copy,key,epoch:draftEpoch};
  if(copy.phase==='finished')draftForce=true;
  scheduleDraft();
}
function scheduleDraft(){
  if(state.cloudDraftSaving||!state.pendingCloudDraft)return;
  clearTimeout(state.cloudDraftTimer);
  state.cloudDraftTimer=setTimeout(flushDraft,draftForce?0:Math.max(0,draftDue-Date.now()));
}
async function flushDraft(){
  clearTimeout(state.cloudDraftTimer);state.cloudDraftTimer=0;
  if(state.cloudDraftSaving){draftForce=true;return;}
  const x=state.pendingCloudDraft;state.pendingCloudDraft=null;draftForce=false;
  if(!x||x.epoch!==draftEpoch||x.roomId!==session.bridge?.roomId||draftAck===x.key)return;
  state.cloudDraftSaving=true;draftDue=Date.now()+30000;
  try{
    const reply=await session.bridge._req('game_draft',{write:true,roomId:x.roomId,draft:x.draft});
    if(reply?.ok===false)throw new Error('draft_rejected');
    if(x.epoch===draftEpoch)draftAck=x.key;
  }catch(err){
    if(x.epoch===draftEpoch&&!state.pendingCloudDraft&&!/owned_elsewhere|room_mismatch|room_closed/.test(err.message))state.pendingCloudDraft=x;
  }finally{state.cloudDraftSaving=false;scheduleDraft();}
}
window.addEventListener('pagehide',flushDraft);
matchPersistence = createMatchPersistence({
  state,
  gameId: GAME_ID,
  postToHost,
  createMatchStats,
  render: () => render(),
  openTurnDuel: () => openTurnDuel(),
  saveCloudDraft: queueDraft,
  getTransport: () => session.getTransportSnapshot(),
  onDiscardFinalized: draft => {
    const saved = draft?.transport;
    if (saved?.roomId && saved?.roomSecret) {
      Promise.resolve(sessionReady).then(ready => ready && session.bridge?._req('room_close', { roomId:saved.roomId, roomSecret:saved.roomSecret })).catch(() => {});
    }
  },
  onFinalized: () => {
    const id = state.ranked?.matchId;
    if (!id || state.closedMatchId === id) return;
    state.closedMatchId = id;
    state.network.active = false;
    state.network.connected = false;
    state.network.sessionRoomId = '';
    networkWatchdog?.pause?.();
    const oldTransport = session.getTransportSnapshot() || state.savedTransport;
    if (!session.getTransportSnapshot() && oldTransport?.roomId) {
      session.bridge?._req('room_close', {roomId:oldTransport.roomId, roomSecret:oldTransport.roomSecret}).catch(() => {});
    }
    state.savedTransport = null;
    session.close().catch(() => {});
  },
  scheduleComputerTurn: () => {
    clearTimeout(computerTimer);
    computerTimer = setTimeout(computerShoot, 720);
  }
});
networkCombat = createNetworkCombat({
  state,
  session,
  setScreen: screen => setScreen(screen),
  render: () => render(),
  toast,
  addSystemMessage,
  formatCellName,
  getShipCellsAt,
  isShipSunk,
  markSunkPerimeter,
  isBoardDefeated,
  registerShotStats,
  showBattleFx,
  finishMatch,
  resetMatchStats,
  resetFairPlayForMatch,
  scheduleSaveMatchDraft,
  saveMatchDraftNow,
  clearTimers: clearBattleTimers,
  makeEmptyBoard,
  requestHostAuth: reason => {
    postToHost('GC_AUTH_LOGIN', { reason });
    postToHost('GC_REQUEST_SNAPSHOT');
  }
});
networkWatchdog = createNetworkWatchdog({ state, session, render: () => render(), addSystemMessage, scheduleSaveMatchDraft });
networkWatchdog.start();
const startLocalPreparedBattle = ({ opponent = state.opponent, message = 'Расстановка подтверждена. Разыгрываем первый ход.', toastText = '' } = {}) => {
  if (!opponent) {
    setScreen('opponents');
    return;
  }
  clearTimeout(computerTimer);
  clearTimeout(playerAutoTimer);
  state.opponent = opponent;
  if (opponent?.type === 'network' && opponent?.friendId && opponent?.isFriend) void attachPrivateGameChat();
  state.myBoard = syncFleetToBoard(state.fleet, createEmptyBoard());
  state.enemyBoard = syncFleetToBoard(autoPlaceFleet(createFleet()), createEmptyBoard());
  state.selectedTarget = null;
  state.battleFx = null;
  state.autoBattle.player = false;
  resetMatchStats();
  resetFairPlayForMatch();
  state.result = '';
  state.phase = 'rps';
  state.chat = [{ from: 'Система', text: message, at: Date.now() }];
  scheduleSaveMatchDraft();
  if (toastText) toast(toastText);
  setScreen('battle');
  openTurnDuel();
};
const openShotConfirm = (x, y) => {
  const coord = formatCellName(x, y);
  const old = document.querySelector('.wh-shot-modal-overlay');
  if (old) old.remove();
  const overlay = document.createElement('div');
  overlay.className = 'wh-shot-modal-overlay';
  overlay.innerHTML = `
    <div class="wh-shot-modal-box">
      <div class="wh-shot-modal-kicker">Подтвердить выстрел</div>
      <div class="wh-shot-modal-coord">${coord}</div>
      <div class="wh-shot-modal-text">Выстрел будет произведён по выбранной клетке.</div>
      <div class="wh-modal-actions">
        <button class="wh-btn secondary" type="button" id="wh-shot-cancel">Отмена</button>
        <button class="wh-btn" type="button" id="wh-shot-confirm">Выстрел</button>
      </div>
    </div>
  `;
  document.body.appendChild(overlay);
  overlay.querySelector('#wh-shot-cancel').onclick = () => {
    overlay.remove();
    state.selectedTarget = null;
    render();
    schedulePlayerAutoShot();
  };
  overlay.querySelector('#wh-shot-confirm').onclick = () => {
    overlay.remove();
    performPlayerShot(x, y);
  };
};
const schedulePlayerAutoShot = () => {
  clearTimeout(playerAutoTimer);
  if (!state.autoBattle.player) return;
  if (state.screen !== 'battle') return;
  if (state.phase !== 'player') return;
  playerAutoTimer = setTimeout(() => {
    if (!state.autoBattle.player || state.phase !== 'player') return;
    const target = pickSmartTarget(state.enemyBoard);
    if (!target) return;
    state.selectedTarget = { x: target.x, y: target.y };
    render();
    playerAutoTimer = setTimeout(() => {
      performPlayerShot(target.x, target.y, { auto: true });
    }, 260);
  }, 720);
};
const performPlayerShot = (x, y, { auto = false } = {}) => {
  if (state.opponent?.type === 'network') {
    networkCombat?.shoot(x, y);
    return;
  }
  if (state.restoredDraft) { toast('Нажмите «Продолжить» для восстановления игры'); return; }
  if (state.phase !== 'player' || state.phase === 'finished') return;
  const cell = state.enemyBoard[y]?.[x];
  if (!cell || cell.status) {
    state.selectedTarget = null;
    render();
    schedulePlayerAutoShot();
    return;
  }
  const coord = formatCellName(x, y);
  const hit = !!cell.ship;
  cell.status = hit ? 'hit' : 'miss';
  const shipCells = hit ? getShipCellsAt(state.enemyBoard, x, y) : [];
  const sunk = hit && isShipSunk(state.enemyBoard, shipCells);
  if (sunk) markSunkPerimeter(state.enemyBoard, shipCells);
  const fxKind = sunk ? 'sunk' : hit ? 'hit' : 'miss';
  const resultText = sunk ? 'убил корабль' : hit ? 'ранил корабль' : 'промах';
  registerShotStats('player', fxKind);
  showBattleFx('enemy', fxKind);
  addSystemMessage(`${auto ? 'Автобой' : state.player.name} стреляет ${coord}: ${resultText}.`);
  toast(sunk ? 'Корабль уничтожен!' : hit ? 'Попадание!' : 'Мимо');
  state.selectedTarget = null;
  if (isBoardDefeated(state.enemyBoard)) {
    finishMatch('win', 'Матч завершён: победа!');
    return;
  }
  if (!hit && state.opponent?.type === 'computer') {
    state.phase = 'computer';
    addSystemMessage('Компьютер думает...');
    render();
    clearTimeout(computerTimer);
    computerTimer = setTimeout(computerShoot, 720);
    return;
  }
  if (!hit && state.opponent?.type !== 'computer') {
    state.phase = 'computer';
    addSystemMessage('Ход переходит сопернику.');
    render();
    return;
  }
  state.phase = 'player';
  render();
  scheduleSaveMatchDraft();
  schedulePlayerAutoShot();
};
const setScreen = screen => {
  if (screen === 'battle' && !state.opponent && state.phase !== 'finished') {
    toast('Сначала выберите соперника.');
    screen = 'opponents';
  }
  if (screen === 'invite' && !state.invite) {
    screen = 'opponents';
  }
  // Запрещаем переключать табы, если идет активный бой или розыгрыш первого хода.
  const inBattle = state.phase === 'player' || state.phase === 'computer' || state.phase === 'rps';
  if (inBattle && screen !== 'battle') {
    toast('Бой активен! Нажмите белый флаг, чтобы сдаться.');
    return;
  }
  // Запрещаем переходить в БОЙ, если поле не готово
  const isFleetReady = state.fleet.every(s => s.placed);
  if (screen === 'battle' && !isFleetReady) {
    toast('Сначала подготовьте поле к бою (расставьте все корабли)!');
    if (state.screen !== 'field') setScreen('field');
    return;
  }
  state.screen = screen;
  document.body.dataset.screen = screen;
  clearInterval(inviteTimer);
  inviteTimer = 0;
  if (screen === 'invite' && !document.hidden) {
    inviteTimer = setInterval(() => {
      if (state.screen !== 'invite' || document.hidden) return;

      const expiresAt = Number(state.invite?.expiresAt || 0);
      if (
        expiresAt > 0 &&
        expiresAt <= Date.now() &&
        !state.network?.connected
      ) {
        clearInterval(inviteTimer);
        inviteTimer = 0;

        session.close?.().catch(() => null);
        clearMatchDraft();
        state.phase = 'idle';
        state.invite = null;
        state.opponent = null;
        state.network.active = false;
        state.network.connected = false;
        state.network.status = 'offline';
        state.network.text = '';
        state.network.peerName = '';
        state.network.lastEventAt = Date.now();

        toast('Код комнаты истёк');
        setScreen('opponents');
        return;
      }

      render();
    }, 1000);
  }
  document.querySelectorAll('.wh-tab').forEach(btn => {
    btn.classList.toggle('is-active', btn.dataset.action === screen || (screen === 'menu' && btn.dataset.action === 'menu'));
  });
  render();
};
const actions = {
  toast,
  async openFriends() {
    const old = document.querySelector('.wh-friends-embed-overlay');
    if (old) {
      old._friendsEmbed?.destroy?.();
      old.remove();
      return;
    }
    const overlay = document.createElement('section');
    overlay.className = 'wh-friends-embed-overlay';
    overlay.innerHTML = `
    <header class="wh-friends-embed-head">
      <b>Друзья</b>
      <button type="button" data-friends-close>✕</button>
    </header>
    <div class="wh-friends-embed-host"></div>
  `;
    document.body.appendChild(overlay);
    const close = () => {
      overlay._friendsEmbed?.destroy?.();
      overlay.remove();
    };
    overlay.querySelector('[data-friends-close]')?.addEventListener('click', close);
    try {
      const module = await import('/Games/common/friends-embed.js?v=9.6.44');
      overlay._friendsEmbed = await module.mountCanonicalFriends({
        root: overlay.querySelector('.wh-friends-embed-host'),
        identity: state.snapshot?.friend || state.friendIdentity || {},
        build: '9.6.44',
        onGameInvite: async ({ friendId, gameId }) => {
          if (gameId && gameId !== GAME_ID) return;
          const result = await requestFriendsRpc('createPrivateGameInvite',[{friendId,gameId:GAME_ID}]);
          toast(result?.invite ? 'Приглашение отправлено. Комната появится после согласия обоих.' : 'Не удалось отправить приглашение.');
          return result;
        }
      });
    } catch (error) {
      const host = overlay.querySelector('.wh-friends-embed-host');
      if (host) {
        host.innerHTML = `
        <div class="wh-friends-embed-error">
          Не удалось загрузить Друзья:
          ${String(error?.message || 'unknown_error')}
        </div>
      `;
      }
    }
  },
  openField() {
    setScreen('field');
  },
  // ═══════════════════════════════════════════════════════════════
  // LAN Wi-Fi сценарий: выбор режима (рейтинговый / гостевой)
  // ═══════════════════════════════════════════════════════════════
  startLanGameFlow() {
    const open = () => {
      const overlay = document.createElement('div');
      overlay.className = 'wh-modal-overlay';
      overlay.innerHTML = `
        <div class="wh-modal-box">
          <h3 class="wh-modal-title">📶 Рейтинговый бой по коду</h3>
          <p class="wh-modal-text" style="margin-bottom:16px">
            Код помогает двум игрокам найти одну комнату.
            WebRTC попробует установить прямое соединение через Wi‑Fi/LAN.
            Бой всегда рейтинговый: ставка каждого игрока — 100 ♦.
          </p>
          <div class="wh-modal-actions" style="flex-direction:column;gap:10px">
            <button class="wh-btn" type="button" id="lan-host-btn" style="background:linear-gradient(135deg,#4caf50,#2e7d32)">
              📡 Создать рейтинговую комнату
            </button>
            <button class="wh-btn secondary" type="button" id="lan-join-btn">
              🔗 Ввести код друга
            </button>
            <button class="wh-btn secondary" type="button" id="lan-cancel-btn" style="background:transparent;border:1px solid rgba(255,255,255,.2)">
              Отмена
            </button>
          </div>
        </div>
      `;
      document.body.appendChild(overlay);
      overlay.querySelector('#lan-cancel-btn').onclick = () => overlay.remove();
      overlay.querySelector('#lan-host-btn').onclick = () => {
        overlay.remove();
        createLanRoom();
      };
      overlay.querySelector('#lan-join-btn').onclick = () => {
        overlay.remove();
        showLanJoinCodeInput();
      };
    };
    if (isYandexAuthed()) {
      open();
      return;
    }
    openRankedAuthGate({ title: '📶 Рейтинговый бой по Wi‑Fi/LAN', text: 'Для боя с реальным игроком нужен вход через Яндекс и 100 доступных Осколков.', loginText: 'Войти и продолжить', onAuthed: open });
  },
  openMenu() {
    clearTimeout(computerTimer);
    clearTimeout(playerAutoTimer);
    state.autoBattle.player = false;
    // Если возвращаемся из завершённого боя, сбрасываем визуальное состояние матча.
    if (state.phase === 'finished') {
      clearMatchDraft();
      state.phase = 'idle';
      state.result = '';
      state.selectedTarget = null;
      state.battleFx = null;
      state.myBoard.forEach(row => row.forEach(c => (c.status = '')));
      state.enemyBoard.forEach(row =>
        row.forEach(c => {
          c.status = '';
          c.ship = false;
        })
      );
    }
    setScreen('menu');
  },
  openOpponents() {
    setScreen('opponents');
  },
  openBattle() {
    setScreen('battle');
  },
  setMenuTab(tab) {
    state.menuTab = tab === 'achievements' ? 'achievements' : 'stats';
    render();
  },
  networkReady() {
    return networkCombat?.markReady();
  },
  startPreparedBattle() {
    if (!state.fleet.every(s => s.placed)) {
      toast('Сначала расставьте все корабли!');
      return;
    }
    if (!state.opponent) {
      setScreen('opponents');
      return;
    }
    if (state.opponent.type === 'network') {
      networkCombat?.markReady();
      return;
    }
    startLocalPreparedBattle({ message: 'Расстановка подтверждена. Разыгрываем первый ход.' });
  },
  async inviteFriend(friendId, friendName, initialized = false) {
    try {
      const result = await session.createPrivateGameInvite({toFriendId:friendId,gameId:GAME_ID});
      if (!result?.invite) throw new Error(result?.reason || 'Не удалось отправить приглашение');
      toast(`Приглашение отправлено ${friendName}. Комната будет создана после согласия обоих.`);
      return result;
    } catch (err) {
      toast(`Ошибка: ${err.message}`);
      return false;
    }
  },
  async createNearbyGame() {
    try {
      toast('Создаём код для друга рядом...');
      try {
        await sessionReady;
      } catch {}
      const near = await session.createNearbyGameCode();
      state.invite = { id: `near_${near.code}`, roomId: near.roomId || '', roomSecret: near.roomSecret || '', url: near.joinUrl || '', nearbyCode: near.code, expiresAt: near.expiresAt || Date.now() + INVITE_TTL_MS };
      state.network.active = true;
      state.network.connected = false;
      state.network.status = 'waiting';
      state.network.peerName = 'Друг рядом';
      state.network.text = `Код для друга рядом: ${near.code}. Ждём подключение...`;
      state.network.lastEventAt = Date.now();
      toast(`Код: ${near.code}`);
      setScreen('invite');
    } catch (err) {
      toast(`Ошибка: ${err.message}`);
    }
  },
  async joinNearbyGame(code) {
    try {
      const clean = String(code || '')
        .replace(/\D/g, '')
        .slice(0, 6);
      if (!clean) return toast('Введите код');
      toast('Подключаемся по коду...');
      try {
        await sessionReady;
      } catch {}
      await session.joinNearbyGameCode(clean);
      state.network.active = true;
      state.network.connected = false;
      state.network.status = 'waiting';
      state.network.peerName = 'Друг рядом';
      state.network.text = 'Код принят. Устанавливаем P2P-соединение...';
      state.network.lastEventAt = Date.now();
      setScreen('invite');
    } catch (err) {
      toast(err.message === 'nearby_game_not_found' ? 'Код не найден или устарел' : `Ошибка: ${err.message}`);
    }
  },
  async createInvite() {
    try {
      toast('Проверяем сетевой bridge...');
      try {
        await sessionReady;
      } catch {
        // session.createInvite ниже сам уйдёт в preview, если bridge недоступен
      }
      const invite = await session.createInvite();
      state.invite = { id: invite.id || invite.roomId || `invite_${Date.now().toString(36)}`, roomId: invite.roomId || '', roomSecret: invite.roomSecret || '', url: invite.url || '', expiresAt: Date.now() + INVITE_TTL_MS };
      state.network.active = true;
      state.network.connected = false;
      state.network.status = invite.url ? 'waiting' : 'error';
      state.network.peerName = 'Соперник';
      state.network.text = invite.url ? 'Ссылка создана. Ожидаем подключение второго устройства...' : `Network bridge недоступен. Preview без P2P${session.lastError ? `: ${session.lastError}` : '.'}`;
      state.network.lastEventAt = Date.now();
      toast(invite.url ? 'Ссылка создана' : 'Preview-приглашение создано');
    } catch {
      state.invite = { id: `invite_${Date.now().toString(36)}`, url: '', expiresAt: Date.now() + INVITE_TTL_MS };
      state.network.active = true;
      state.network.connected = false;
      state.network.status = 'error';
      state.network.peerName = 'Соперник';
      state.network.text = `Сеть недоступна. Preview без P2P${session.lastError ? `: ${session.lastError}` : '.'}`;
      state.network.lastEventAt = Date.now();
      toast('Сеть недоступна, создан preview');
    }
    setScreen('invite');
  },
  extendInvite() {
    if (!state.invite) return;
    if (!state.invite.url || !state.invite.roomSecret) {
      state.invite.expiresAt = Date.now() + INVITE_TTL_MS;
      state.network.status = 'error';
      state.network.text = 'Preview-приглашение продлено локально, но P2P-соединение недоступно.';
      state.network.lastEventAt = Date.now();
      toast('Preview продлён локально');
      render();
      return;
    }
    state.invite.expiresAt = Math.max(Date.now(), state.invite.expiresAt || 0) + INVITE_TTL_MS;
    toast('Приглашение продлено');
    render();
  },
  async cancelInvite() {
    markLaunchCancelled();
    stripLaunchParams();
    try {
      if (!session.bridge?.roomId && state.savedTransport?.roomId) {
        await session.bridge._req('game_resume',{roomId:state.savedTransport.roomId});
        Object.assign(session.bridge,{roomId:state.savedTransport.roomId,roomSecret:state.savedTransport.roomSecret,closed:false});
      }
      await session.close();
    } catch(error) { toast(error.message); return; }
    state.invite = null;
    state.opponent = null;
    state.phase = 'idle';
    state.network.active = false;
    state.network.connected = false;
    state.network.status = 'offline';
    state.network.text = '';
    state.network.peerName = '';
    state.network.lastEventAt = Date.now();
    cancelDraft(); state.savedTransport=null; state.restoredDraft=false;
    clearMatchDraft();
    toast('Приглашение отменено');
    setScreen('opponents');
  },
  async startComputerGame() {
    try {
      if (!(await sessionReady)) throw new Error('Сеть недоступна: не удалось проверить игровую комнату');
      if (session.bridge?.roomId) throw new Error('Сначала завершите или продолжите текущую игру');
      const room = await session.bridge._req('room_create',{solo:true});
      Object.assign(session.bridge,{roomId:room.roomId,roomSecret:room.roomSecret,peerId:room.hostPeerId,role:'host',closed:false});
      state.soloRoom = true;
    } catch(error) { toast(error.message); return; }

    state.opponent = { id: 'computer_preview', name: 'Компьютер', title: 'Случайный стрелок', type: 'computer' };
    state.phase = 'setup';
    setScreen('field');
    toast('Игра с компьютером. Расставьте корабли.');
    resetMatchStats(); saveMatchDraftNow();
  },
  shootCell(x, y) {
    if (state.phase !== 'player' || state.phase === 'finished') return;
    const cell = state.enemyBoard[y]?.[x];
    if (!cell || cell.status) return;
    state.selectedTarget = { x, y };
    render();
    if (state.autoBattle.player && state.opponent?.type !== 'network') {
      performPlayerShot(x, y, { auto: true });
      return;
    }
    openShotConfirm(x, y);
  },
  toggleAutoBattle() {
    state.autoBattle.player = !state.autoBattle.player;
    toast(state.autoBattle.player ? 'Автобой включён' : 'Автобой выключен');
    render();
    schedulePlayerAutoShot();
  },
  async sendChat(text) {
    const message = String(text || '').trim().slice(0, 300);
    if (!message) return;
    if (privateChatCore && privateChatFriendId) {
      const clientMsgId = `wh_${crypto.randomUUID?.() || `${Date.now()}_${Math.random().toString(36).slice(2,8)}`}`;
      try {
        const core=privateChatCore;
        const envelope = await core.createChatEnvelope({toFriendId:privateChatFriendId,text:message,clientMsgId});
        await core.enqueueChatEnvelope(envelope);
        if(core!==privateChatCore)return;
        try{session.sendEncryptedChat(envelope);}catch{} // queue is authoritative
        privateChat.push({msgId:clientMsgId,clientMsgId,fromFriendId:privateChatCore.identity.friendId,toFriendId:privateChatFriendId,text:message,createdAt:envelope.createdAt,cryptoVersion:2,encrypted:true,localStatus:'sending'});
        render();
        const results=await core.flushChatOutbox().catch(()=>[]);
        const ack=results.find(x=>x.clientMsgId===clientMsgId&&x.ok);
        const row=privateChat.find(x=>x.clientMsgId===clientMsgId);
        if(row&&core===privateChatCore){
          if(ack)Object.assign(row,{msgId:ack.msgId,createdAt:ack.createdAt,localStatus:'server_synced'});
          else {row.localStatus='local_queued';toast('Сообщение в очереди');}
        }
      } catch(error) { toast(`Сообщение не отправлено: ${error.message}`); }
      return;
    }
    const sent = session.sendChat(message);
    state.chat.push({from: state.player.name, text: sent ? message : `${message} · не отправлено`, at: Date.now()});
    if (!sent) networkWatchdog?.warn('Сообщение не отправлено. Проверьте соединение.');
    render(); scheduleSaveMatchDraft();
  },
  finishMock(result = 'win') {
    finishMatch(result, result === 'win' ? 'Preview завершён: победа.' : 'Preview завершён: поражение.');
  },
  rematch() {
    if (state.opponent?.type === 'network') {
      networkCombat?.requestRematch();
      return;
    }
    clearTimeout(computerTimer);
    clearTimeout(playerAutoTimer);
    state.selectedTarget = null;
    state.battleFx = null;
    state.autoBattle.player = false;
    state.result = '';
    state.phase = 'setup';
    state.myBoard.forEach(row =>
      row.forEach(cell => {
        cell.status = '';
      })
    );
    state.enemyBoard = createEmptyBoard();
    state.chat = [{ from: 'Система', text: 'Реванш: можно изменить расстановку. После подтверждения будет новый розыгрыш первого хода.', at: Date.now() }];
    scheduleSaveMatchDraft();
    toast('Реванш: подготовьте поле');
    setScreen('field');
  }
};
const showLanJoinCodeInput = () => {
  const overlay = document.createElement('div');
  overlay.className = 'wh-modal-overlay';
  overlay.innerHTML = `
<div class="wh-modal-box">
<h3 class="wh-modal-title">🔗 Введите код комнаты</h3>
<p class="wh-modal-text">Попросите друга создать комнату и назвать вам 6-значный код.</p>
<input type="text" id="lan-code-input" maxlength="6" placeholder="123456"
style="width:100%;padding:14px;font-size:24px;text-align:center;font-weight:900;letter-spacing:4px;border-radius:12px;border:1px solid rgba(255,255,255,.15);background:rgba(0,0,0,.3);color:#fff;outline:none;margin-bottom:16px"
autocomplete="off" inputmode="numeric" pattern="[0-9]*">
<div class="wh-modal-actions" style="flex-direction:column;gap:10px">
<button class="wh-btn" type="button" id="lan-join-go-btn">Подключиться</button>
<button class="wh-btn secondary" type="button" id="lan-join-back-btn" style="background:transparent;border:1px solid rgba(255,255,255,.2)">Назад</button>
</div>
<div id="lan-join-error" style="margin-top:10px;font-size:12px;color:#ff6b6b;display:none;text-align:center"></div>
</div>
`;
  document.body.appendChild(overlay);
  const inp = overlay.querySelector('#lan-code-input');
  const errEl = overlay.querySelector('#lan-join-error');
  inp.focus();
  inp.addEventListener('input', e => {
    e.target.value = e.target.value.replace(/\D/g, '').slice(0, 6);
  });
  inp.addEventListener('keydown', e => {
    if (e.key === 'Enter') overlay.querySelector('#lan-join-go-btn').click();
  });
  overlay.querySelector('#lan-join-back-btn').onclick = () => {
    overlay.remove();
    actions.startLanGameFlow();
  };
  overlay.querySelector('#lan-join-go-btn').onclick = async () => {
    const code = inp.value.replace(/\D/g, '');
    if (code.length < 6) {
      errEl.textContent = 'Введите 6 цифр кода';
      errEl.style.display = 'block';
      return;
    }
    errEl.style.display = 'none';
    state.network.pendingLanCode = code;
    overlay.remove();
    joinLanByCode(code);
  };
};
// Создание LAN-комнаты
const createLanRoom = async () => {
  if (state.ranked?.matchId && !(['settled','forfeited','disputed','aborted','refunded'].includes(state.ranked?.serverStatus) && ['paid','refunded','not_required'].includes(state.ranked?.economy?.status))) {
    toast('Сначала продолжите или завершите незаконченный бой'); return;
  }
  if (session.bridge?.roomId) { await session.close(); state.network.sessionRoomId = ''; }
  toast('Создаём рейтинговую P2P-комнату...');
  try {
    if (!(await sessionReady)) {
      throw new Error(session.lastError || 'network_bridge_unavailable');
    }
    const res = await session.createLanRoom();
    state.lanCode = res.code;
    state.invite = { id: res.roomId, roomId: res.roomId, roomSecret: res.roomSecret, code: res.code, isLan: true, localOnly: true, ranked: true, matchMode: 'ranked', expiresAt: res.expiresAt || Date.now() + 300000 };
    state.network.active = true;
    state.network.connected = false;
    state.network.status = 'waiting';
    state.network.peerName = 'Соперник по Wi‑Fi';
    state.network.text = 'Рейтинговая P2P-комната создана. Назовите код сопернику.';
    state.network.ranked = true;
    state.network.localOnly = true;
    state.network.matchMode = 'ranked';
    state.network.lastEventAt = Date.now();
    addSystemMessage('Создан рейтинговый бой за 100 ♦. Результат будет принят только после серверной fair-play проверки.');
    setScreen('invite');
  } catch (error) {
    toast(error.message === 'lan_code_register_failed' ? 'Не удалось зарегистрировать код комнаты' : `Ошибка: ${error.message}`);
  }
};
// Подключение по LAN-коду
const joinLanByCode = async code => {
  if (state.ranked?.matchId && !(['settled','forfeited','disputed','aborted','refunded'].includes(state.ranked?.serverStatus) && ['paid','refunded','not_required'].includes(state.ranked?.economy?.status))) {
    toast('Сначала продолжите или завершите незаконченный бой'); return;
  }
  if (session.bridge?.roomId && !state.restoredDraft) { await session.close(); state.network.sessionRoomId = ''; }
  toast('Проверяем код комнаты...');
  try {
    if (!(await sessionReady)) {
      throw new Error(session.lastError || 'network_bridge_unavailable');
    }
    if (!isYandexAuthed()) {
      openRankedAuthGate({
        title: '🏆 Рейтинговый бой',
        text: 'Бой между пользователями всегда рейтинговый. Для подключения нужен вход через Яндекс и ставка 100 ♦.',
        loginText: 'Войти и подключиться',
        onAuthed: () => {
          connectLanRoom(code).catch(error => {
            toast(`Ошибка: ${error.message}`);
          });
        }
      });
      return;
    }
    await connectLanRoom(code);
  } catch (error) {
    toast(error.message === 'lan_room_not_found' ? 'Комната не найдена или код истёк' : error.message === 'ranked_room_required' ? 'Этот старый код не относится к рейтинговой комнате' : `Ошибка: ${error.message}`);
  }
};
const connectLanRoom = code => {
  if (lanJoinPromise) return lanJoinPromise;

  lanJoinPromise = (async () => {
    toast('Подключаемся к рейтинговой комнате...');

    state.network.active = true;
    state.network.connected = false;
    state.network.status = 'connecting';
    state.network.peerName = 'Хост комнаты';
    state.network.text = 'Проверяем код и ждём доступ к signaling-серверу...';
    state.network.lastEventAt = Date.now();
    render();

    const res = await session.joinLanRoom(code);
    if (res.ranked !== true) {
      throw new Error('ranked_room_required');
    }

    state.invite = {
      id: res.roomId,
      roomId: res.roomId,
      roomSecret: res.roomSecret,
      code: res.code || code,
      isLan: true,
      localOnly: true,
      ranked: true,
      matchMode: 'ranked',
      expiresAt: res.expiresAt || Date.now() + 300000
    };
    // onConnect may have completed while joinLanRoom awaited signaling.
    const channelReady = session.ready === true;
    if (!channelReady) {
      state.network.status = 'connecting';
      state.network.text = 'Код принят. Устанавливаем рейтинговое P2P-соединение...';
    }
    state.network.ranked = true;
    state.network.localOnly = true;
    state.network.matchMode = 'ranked';
    state.network.lastEventAt = Date.now();

    addSystemMessage(
      'Подключение к рейтинговому бою за 100 ♦. Результат будет подтверждён сервером.'
    );
    if (channelReady) {
      // Preserve preparation (and any already advanced game state).
      if (state.screen === 'invite' && state.phase === 'setup') setScreen('field');
      else render();
    } else {
      setScreen('invite');
    }
    return res;
  })().finally(() => {
    lanJoinPromise = null;
  });

  return lanJoinPromise;
};
const render = () => {
  const root = $('screen-root');
  const subtitle = $('screen-subtitle');
  if (!root || !subtitle) return;
  matchAudit.update();
  const nextChat=state.screen==='battle'&&privateChatCore?privateChatFriendId:'';
  if(nextChat!==chatView){chatView=nextChat;postToHost('GC_CHAT_VIEW',{friendId:chatView});}
  const screenActive=['setup','rps','player','computer'].includes(state.phase)&&!state.restoredDraft;
  if(screenActive!==lastScreenActive){lastScreenActive=screenActive;postToHost('GC_SCREEN_ACTIVE',{active:screenActive});}
  document.getElementById('wh-connection-recovery')?.remove();
  if(connectionRecovery&&state.connectionRecovery?.manual&&screenActive&&!document.hidden){
    const panel=document.createElement('div');panel.id='wh-connection-recovery';
    panel.style.cssText='position:fixed;inset:35% 12px auto;z-index:10000;padding:20px;border-radius:18px;background:#181a30f5;color:white;border:1px solid #9180cb;text-align:center';
    const text=document.createElement('p');text.textContent='Связь пока не восстановилась. Попробовать ещё раз без выхода из боя?';
    const button=document.createElement('button');button.className='wh-btn';button.type='button';button.textContent=state.connectionRecovery.busy?'Восстанавливаем…':'Восстановить соединение';button.disabled=state.connectionRecovery.busy;button.onclick=()=>void connectionRecovery.manual();
    panel.append(text,button);document.body.append(panel);
  }
  if (state.privateLaunchNotice) {
    subtitle.textContent = 'Состояние подключения';
    const panel = document.createElement('section');
    panel.className = 'wh-card';
    panel.setAttribute('role', 'status');
    const text = document.createElement('p');
    text.textContent = state.privateLaunchNotice;
    const wait = document.createElement('button');
    wait.type = 'button'; wait.className = 'wh-btn'; wait.textContent = 'Подождать ещё';
    wait.onclick = () => {
      state.privateLaunchNotice = '';
      armPrivateLaunchDeadline();
      render();
    };
    panel.append(text, wait);
    if (window.parent !== window) {
      const collapse = document.createElement('button');
      collapse.type = 'button'; collapse.className = 'wh-btn secondary'; collapse.textContent = 'Свернуть';
      collapse.onclick = () => postToHost('GC_COLLAPSE_GAME');
      panel.append(collapse);
    }
    root.replaceChildren(panel);
    postToHost('GC_GAME_VISIBLE');
    return;
  }

  if (!state.network.connected && !isLaunchCancelled() &&
      (new URLSearchParams(location.search).has('privateInvite') || state.privateLaunchPending)) {
    subtitle.textContent = 'Подключение к сопернику';
    root.replaceChildren();
    const pending = document.createElement('section');
    pending.className = 'wh-card'; pending.setAttribute('role', 'status');
    pending.textContent = 'Подключаемся к приглашению…';
    root.append(pending);
    document.querySelectorAll('.wh-tab').forEach(button => { button.disabled = true; });
    return;
  }
  if (isLaunchCancelled()) postToHost('GC_GAME_VISIBLE');
  document.querySelectorAll('.wh-tab').forEach(button => { button.disabled = false; });
  const scrolling=document.scrollingElement;
  const top=scrolling?.scrollTop || 0;
  const rootTop=root.scrollTop;
  requestAnimationFrame(()=>{if(scrolling)scrolling.scrollTop=top;root.scrollTop=rootTop;});
  let continueButton = document.getElementById('continue-saved-battle');
  if (!continueButton) {
    continueButton = document.createElement('button');
    continueButton.id = 'continue-saved-battle';
    continueButton.className = 'wh-btn';
    continueButton.textContent = 'Продолжить незаконченный бой';
    continueButton.style.cssText = 'width:100%;margin:8px 0;white-space:normal';
    root.before(continueButton);
    continueButton.onclick = async () => {
      continueButton.disabled = true;
      try {
        await sessionReady;
        if (!state.ranked?.matchId && state.savedTransport?.roomId) {
          if (state.opponent?.type === 'computer') {
            await session.bridge._req('game_resume',{roomId:state.savedTransport.roomId});
            Object.assign(session.bridge,state.savedTransport,{closed:false});
            state.soloRoom=true; state.restoredDraft=false; render(); return;
          }
          await session.resumeSavedRoom(state.savedTransport);
          state.restoredDraft=false; render(); return;
        }
        if (!state.ranked?.matchId) throw new Error('Нет серверного матча для восстановления');
        const response = await session.getRankedMatchStatus(state.ranked.matchId);
        const match = response?.match || {};
        state.ranked.serverStatus = match.status;
        state.ranked.economy = match.economy || state.ranked.economy;
        state.ranked.settlement = match.settlement || state.ranked.settlement;
        if (['settled','forfeited','disputed','aborted','refunded'].includes(match.status)) {
          if (['paid','refunded','not_required'].includes(match.economy?.status)) {
            state.phase = 'finished'; state.restoredDraft = false; saveMatchDraftNow(); render(); return;
          }
          throw new Error('Расчёт матча ещё не завершён');
        }
        await session.resumeSavedRoom(state.savedTransport);
        state.restoredDraft = false;
        if (state.phase === 'rps' && !state.ranked?.firstPlayerId) {
          state.phase = 'setup'; state.screen = 'field'; state.network.myReady = false; state.network.peerReady = false; state.network.myCommitSent = false; state.network.peerCommitReceived = false; state.network.rpsStarted = false; state.networkRps.active = false;
        }
        state.network.text = 'Восстанавливаем соединение с соперником…';
        networkWatchdog?.resume?.();
      } catch (error) { toast(error.message); }
      finally { continueButton.disabled = false; render(); }
    };
  }
  continueButton.hidden = !state.restoredDraft;
  $('recovery-btn')?.remove();
  const inBattle = state.phase === 'player' || state.phase === 'computer' || state.phase === 'rps';
  // Кнопка сворачивания всегда доступна внутри Game Center:
  // play = трек загружен на паузе, pause = играет, stop = трека нет.
  const colBtn = $('collapse-btn');
  if (colBtn) {
    const player = state.snapshot?.player || {};
    const embedded = window.parent !== window;
    const playIcon = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5v14l11-7z"/></svg>`;
    const pauseIcon = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 19h4V5H6v14zm8-14v14h4V5h-4z"/></svg>`;
    const stopIcon = `<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="7" y="7" width="10" height="10" rx="1.5"/></svg>`;
    colBtn.hidden = !embedded;
    colBtn.classList.toggle('is-player-stopped', embedded && !player.uid);
    colBtn.innerHTML = player.uid ? (player.playing ? pauseIcon : playIcon) : stopIcon;
    colBtn.title = player.uid ? (player.playing ? 'Свернуть игру · музыка играет' : 'Свернуть игру · музыка на паузе') : 'Свернуть игру · плеер остановлен';
    colBtn.setAttribute('aria-label', colBtn.title);
  }
  // Показываем белый флаг ТОЛЬКО на вкладке "Бой" и ТОЛЬКО во время активной стрельбы.
  const surrenderBtn = $('surrender-btn');
  const canSurrender = (state.phase === 'player' || state.phase === 'computer') && state.screen === 'battle';
  if (surrenderBtn) {
    surrenderBtn.hidden = !canSurrender;
  }
  // Во время боя активна только вкладка "Бой". Вне боя вкладка "Бой" заблокирована.
  document.querySelectorAll('.wh-tab').forEach(btn => {
    if (inBattle) {
      btn.disabled = btn.dataset.action !== 'battle';
    } else {
      btn.disabled = btn.dataset.action === 'battle';
    }
  });
  root.innerHTML = '';
  if (state.screen === 'menu') {
    subtitle.textContent = 'Главное меню';
    renderMenu(root, state, actions);
    return;
  }
  if (state.screen === 'opponents') {
    subtitle.textContent = 'Выбор соперника';
    renderOpponentSelect(root, state, actions);
    return;
  }
  if (state.screen === 'invite') {
    subtitle.textContent = 'Ожидание ответа';
    renderInviteWait(root, state, actions);
    return;
  }
  if (state.screen === 'field') {
    subtitle.textContent = 'Подготовка поля';
    renderField(root, state, actions);
    requestAnimationFrame(() => {
      if (state.screen === 'field' && state.phase === 'setup' &&
          (state.opponent?.type !== 'network' || state.network.connected) &&
          root.querySelector('.wh-field-editor')) {
        finishPrivateLaunchScreen();
        postToHost('GC_GAME_SETUP_READY');
      }
    });
    return;
  }
  if (state.screen === 'battle') {
    subtitle.textContent = 'Боевая сессия';
    const safePrivateChat = Array.isArray(privateChat) ? privateChat : [];
    const composedPrivateChat = composeBattlePrivateChat(safePrivateChat, privateChatCore, state.chat);
    const battleState = composedPrivateChat ? { ...state, privateChatMessages: composedPrivateChat } : state;
    // Battle updates replace the chat subtree. Preserve draft/focus so incoming
    // chat or a game tick cannot close the keyboard while the player is typing.
    const oldInput = root.querySelector('.wh-chat-form input');
    const chatDraft = oldInput?.value || '';
    const chatHadFocus = !!oldInput && document.activeElement === oldInput;
    const selectionStart = oldInput?.selectionStart ?? chatDraft.length;
    const selectionEnd = oldInput?.selectionEnd ?? chatDraft.length;
    renderBattle(root, battleState, actions);
    const newInput = root.querySelector('.wh-chat-form input');
    if (newInput && (chatDraft || chatHadFocus)) {
      newInput.value = chatDraft;
      if (chatHadFocus) {
        newInput.focus({preventScroll:true});
        try { newInput.setSelectionRange(selectionStart,selectionEnd); } catch {}
      }
    }
    requestAnimationFrame(() => postToHost('GC_GAME_VISIBLE'));
    return;
  }
};
const showRecoveryDialog = (message, confirmAction = false, confirmText = 'Запросить завершение') => new Promise(resolve => {
  postToHost('GC_GAME_VISIBLE');
  const overlay = document.createElement('div');
  overlay.setAttribute('role', 'dialog');
  overlay.setAttribute('aria-modal', 'true');
  overlay.setAttribute('aria-label', 'Восстановление игры');
  overlay.style.cssText = 'position:fixed;inset:0;background:#000c;z-index:2147483647;display:grid;place-items:center;padding:16px';
  const box = document.createElement('div');
  box.style.cssText = 'background:#19182c;color:white;border:1px solid #8252ba;border-radius:16px;padding:20px;width:min(100%,360px);max-height:90vh;overflow:auto;box-sizing:border-box';
  const title = document.createElement('h3'); title.textContent = 'Восстановление игры';
  const text = document.createElement('p'); text.textContent = message;
  const cancel = document.createElement('button'); cancel.type = 'button'; cancel.className = 'wh-btn secondary'; cancel.textContent = confirmAction ? 'Отмена' : 'Понятно';
  const finish = value => { overlay.remove(); document.removeEventListener('keydown', onKey); resolve(value); };
  const onKey = event => { if (event.key === 'Escape') { event.preventDefault(); finish(false); } };
  cancel.onclick = () => finish(false);
  box.append(title, text, cancel);
  if (confirmAction) {
    const accept = document.createElement('button'); accept.type = 'button'; accept.className = 'wh-btn'; accept.textContent = confirmText; accept.onclick = () => finish(true); box.appendChild(accept);
  }
  overlay.appendChild(box); document.body.appendChild(overlay); document.addEventListener('keydown', onKey);
});
let recoveryBusy = false;
const recoverGame = async button => {
  if (recoveryBusy) return;
  if (!state.ranked?.matchId) {
    if (!await showRecoveryDialog('Закрыть незавершённую комнату ожидания? Музыка, чат и сохранения приложения не затрагиваются. Если сервер уже создал рейтинговый матч, сброс будет запрещён.',true)) return;
    recoveryBusy=true;button.disabled=true;
    try{await session.bridge._req('game_reset_waiting',{confirm:true});postToHost('GC_CLEAR_JOIN_INTENT',{});const u=new URL(location.href);['join','privateInvite','inviteRole','inviteFriend','room','key','secret'].forEach(k=>u.searchParams.delete(k));location.replace(u.href);}
    catch(error){toast('Комната не сброшена: '+error.message);}
    finally{recoveryBusy=false;button.disabled=false;}
    return;
  }
  recoveryBusy = true;
  if (!await showRecoveryDialog('Завершить текущий рейтинговый матч? Сервер может засчитать выход/поражение по правилам игры. Музыка и данные приложения не очищаются.', true)) { recoveryBusy = false; return; }
  recoveryBusy = true;
  button.disabled = true;
  const previousText = button.textContent;
  button.textContent = 'Завершаем…';
  matchPersistence?.suspendDraft?.();
  networkWatchdog?.pause?.();
  session.suspendGameRequests?.();
  const blocker = document.createElement('div');
  blocker.style.cssText = 'position:fixed;inset:0;background:#000b;z-index:2147483646;display:grid;place-items:center;color:white';
  blocker.textContent = 'Проверяем завершение матча. Не закрывайте игру…';
  document.body.appendChild(blocker);
  try {
    const matchId = state.ranked?.matchId;
    let detachedPending = false;
    if (matchId) {
      let result = await session.getRankedMatchStatus(matchId);
      let match = result?.match || {};
      const terminal = ['settled', 'forfeited', 'disputed', 'aborted', 'refunded'];
      if (!terminal.includes(match.status) && match.status !== 'settling') {
        result = await session.abortRankedMatch({ matchId, reason: 'user_exit' });
        match = result?.match || {};
      }
      if (!terminal.includes(match.status) || !['paid', 'refunded', 'not_required'].includes(match.economy?.status)) {
        if (!terminal.includes(match.status) && match.status !== 'settling') throw new Error('server_settlement_pending');
        if (!await showRecoveryDialog('Серверный расчёт старого матча не завершён. Можно убрать его с игрового экрана, сохранив локальную копию для разбора. Это НЕ возврат осколков и НЕ отмена результата. Продолжить?', true)) throw new Error('pending_match_kept');
        const draft = { ...matchPersistence.makeMatchDraft(), pendingSettlement: { matchId, status: match.status, economy: match.economy, archivedAt: Date.now() } };
        await new Promise((resolve, reject) => {
          const requestId = 'pending_' + Date.now();
          const cleanup = () => { clearTimeout(timer); window.removeEventListener('message', receive); };
          const receive = event => {
            if (event.source !== window.parent || event.data?.kind !== 'vitrina:game-host' || event.data?.bridgeId !== hostBridgeId || event.data?.type !== 'GC_ARCHIVE_RESPONSE' || event.data?.payload?.requestId !== requestId) return;
            cleanup(); event.data.payload.ok ? resolve() : reject(new Error(event.data.payload.error || 'archive_failed'));
          };
          const timer = setTimeout(() => { cleanup(); reject(new Error('archive_timeout')); }, 8000);
          window.addEventListener('message', receive);
          if (!postToHost('GC_ARCHIVE_PENDING_MATCH', { requestId, draft })) { cleanup(); reject(new Error('archive_failed')); }
        });
        detachedPending = true;
      }
    }
    // Never close/reinitialize the music app: reload only this game iframe.
    try { await session.close(); } catch (error) {
      if (!detachedPending) throw error; // terminal evidence archived, room lease will expire without retries
    }
    await new Promise((resolve, reject) => {
      const requestId = 'recovery_' + Date.now();
      const timer = setTimeout(() => { cleanup(); reject(new Error('game_save_ack_timeout')); }, 8000);
      const receive = event => {
        if (event.source !== window.parent || event.data?.kind !== 'vitrina:game-host' || event.data?.bridgeId !== hostBridgeId) return;
        const message = event.data;
        if (message.type !== 'GC_SAVE_RESPONSE' || message.payload?.requestId !== requestId) return;
        cleanup();
        message.payload.ok ? resolve() : reject(new Error('game_draft_clear_rejected'));
      };
      const cleanup = () => { clearTimeout(timer); window.removeEventListener('message', receive); };
      window.addEventListener('message', receive);
      if (!postToHost('GC_SAVE_DATA', { requestId, key: 'matchDraft', data: null })) {
        cleanup(); reject(new Error('game_draft_clear_send_failed'));
      }
    });
    postToHost('GC_CLEAR_JOIN_INTENT', {});
    const url = new URL(window.location.href);
    ['join', 'privateInvite', 'inviteRole', 'inviteFriend', 'room', 'roomId', 'roomSecret', 'code'].forEach(key => url.searchParams.delete(key));
    window.location.replace(url.href);
  } catch (error) {
    // Keep the draft and identity so settlement can be retried, never claim refund locally.
    await showRecoveryDialog('Сброс не завершён: ' + String(error?.message || 'recovery_failed') + '. Возврат осколков не подтверждён. Данные матча сохраняются. Повторите позже.');
    session.resumeGameRequests?.();
    matchPersistence?.resumeDraft?.();
    networkWatchdog?.resume?.();
    recoveryBusy = false;
    button.disabled = false;
    button.textContent = previousText;
    blocker.remove();
  }
};
const bind = () => {
  $('collapse-btn')?.addEventListener('click', () => {
    postToHost('GC_COLLAPSE_GAME');
  });
  $('back-btn')?.addEventListener('click', () => {
    let msg = '';
    // Проверяем, идет ли активный бой
    if (state.phase === 'player' || state.phase === 'computer') {
      msg = 'Вы находитесь в бою! Если выйдете сейчас, прогресс за текущий бой не будет сохранен. Точно выйти?';
    } else {
      msg = state.result ? 'Бой завершён. Можно выйти из игры или вернуться позже.' : 'Выйти из игры?';
    }
    // Создаем кастомную красивую модалку вместо системного window.confirm
    const overlay = document.createElement('div');
    overlay.className = 'wh-modal-overlay';
    overlay.innerHTML = `
      <div class="wh-modal-box">
        <h3 class="wh-modal-title">Выход из игры</h3>
        <p class="wh-modal-text">${msg}</p>
        <div class="wh-modal-actions">
          <button class="wh-btn secondary" type="button" id="wh-modal-cancel">Вернуться в игру</button>
          <button class="wh-btn secondary" type="button" id="wh-modal-collapse">Свернуть</button>
          <button class="wh-btn" type="button" id="wh-modal-confirm">Закрыть игру</button>
        </div>
      </div>
    `;
    document.body.appendChild(overlay);
    overlay.querySelector('#wh-modal-cancel').onclick = () => overlay.remove();
    const collapseChoice = overlay.querySelector('#wh-modal-collapse');
    if(collapseChoice){collapseChoice.hidden=window.parent===window;collapseChoice.onclick=()=>{overlay.remove();postToHost('GC_COLLAPSE_GAME');};}
    overlay.querySelector('#wh-modal-confirm').onclick = async () => {
      overlay.remove();
      if (state.network?.ranked === true && ['rps', 'player', 'computer'].includes(state.phase)) {
        await networkCombat?.abortRanked?.('user_exit');
      }
      if (!postToHost('GC_CLOSE', { reason: 'war_hearts_exit' })) {
        window.location.href = new URL('../', window.location.href).toString();
      }
    };
  });
  // Логика кнопки Сдаться
  $('surrender-btn')?.addEventListener('click', () => {
    const overlay = document.createElement('div');
    overlay.className = 'wh-modal-overlay';
    overlay.innerHTML = `
      <div class="wh-modal-box">
        <h3 class="wh-modal-title">Сдаться?</h3>
        <p class="wh-modal-text">Бой будет завершён. Соперник получит победу. В рейтинговом бою результат пойдёт на проверку. Точно сдаться?</p>
        <div class="wh-modal-actions">
          <button class="wh-btn secondary" type="button" id="wh-surrender-cancel">Отмена</button>
          <button class="wh-btn" type="button" id="wh-surrender-confirm" style="background:var(--wh-red)">Сдаться</button>
        </div>
      </div>
    `;
    document.body.appendChild(overlay);
    overlay.querySelector('#wh-surrender-cancel').onclick = () => overlay.remove();
    overlay.querySelector('#wh-surrender-confirm').onclick = async () => {
      overlay.remove();
      if (state.network?.ranked === true) {
        const confirmed = await networkCombat?.abortRanked?.('surrender');
        if (!confirmed) { toast('Сервер не подтвердил сдачу. Результат не изменён; попробуйте ещё раз.'); return; }
        state.ranked.endReason = 'surrender';
      }
      finishMatch('loss', 'Игрок сдался. Матч завершён.');
    };
  });
  document.querySelectorAll('.wh-tab').forEach(btn => {
    btn.addEventListener('click', () => {
      const action = btn.dataset.action;
      if (action === 'menu') setScreen('menu');
      if (action === 'opponents') setScreen('opponents');
      if (action === 'field') setScreen('field');
      if (action === 'battle') setScreen('battle');
    });
  });
  session.onStatus = info => {
    if (state.screen === 'invite' && /room_closed|room_invite_expired/.test(String(info?.error || ''))) {
      clearMatchDraft(); state.invite = null; state.phase = 'idle'; state.network.active=false;
      session.close().catch(()=>{}); toast('Приглашение закрыто: отказ, отмена или истечение срока'); setScreen('opponents'); return;
    }

    if (state.network?.active) {
      const label = String(info?.label || '');
      state.network.status = info?.online ? 'ready' : label.includes('err') || label.includes('failed') ? 'error' : state.network.status || 'waiting';
      state.network.text =
        {
          'transport connected': 'P2P-транспорт установлен. Ждём открытия игрового канала...',
          'waiting': 'Host ждёт offer от guest...',
          'connecting': 'Guest отправляет offer...',
          'send offer': 'Отправляем offer через signaling...',
          'offer sent': 'Offer отправлен. Ждём answer...',
          'offer received': 'Offer получен. Отправляем answer...',
          'send answer': 'Отправляем answer через signaling...',
          'answer sent': 'Answer отправлен. Ждём ICE...',
          'answer received': 'Answer получен. Собираем ICE...',
          'send ice': 'Отправляем ICE candidate...',
          'ice sent': 'ICE candidate отправлен.',
          'ice received': 'ICE candidate получен.',
          'ice retry': 'Один ICE candidate не отправлен. Пробуем остальные...',
          'ice failed': 'Прямой ICE-маршрут не найден. Пробуем переподключение...',
          'ice gathering slow': 'Сбор ICE занял больше времени. Отправляем поздние кандидаты отдельно...',
          'reconnecting': 'Соединение временно прервано. Восстанавливаем...',
          'lan waiting': 'Wi‑Fi-комната готова. Ждём подключение гостя...',
          'lan connecting': 'Подключаемся к Wi‑Fi-комнате...',
          'signal retry': 'Signaling временно недоступен. Повторяем...',
          'signaling degraded': 'P2P работает напрямую. Вспомогательный signaling временно недоступен.',
          'presence degraded': 'P2P работает. Сетевой статус игрока временно не обновляется.',
          'server backoff': 'Сервер временно ограничил запросы. Ждём и подключаемся автоматически...',
          'online': 'P2P-соединение установлено.'
        }[label] ||
        label ||
        state.network.text ||
        'Синхронизация сети...';
      state.network.lastEventAt = Date.now();
      if (info?.ice) state.network.ice = { ...state.network.ice, ...info.ice };
      render();
    }
  };
  const markNetworkPeerHint = name => {
    state.network.active = true;
    state.network.connected = false;
    state.network.peerName = name || state.network.peerName || 'Соперник';
  };
  session.onIceDiagnostics = info => {
    state.network.ice = { ...state.network.ice, ...(info || {}) };
    render();
  };
  session.onRoom = info => {
    // Establish live room ownership before asynchronous host snapshots arrive.
    state.network.sessionRoomId = info?.roomId || '';
    state.restoredDraft = false;
    if (info?.role === 'guest' && !session.ready &&
        session.bridge?.dataChannel?.readyState !== 'open') {
      markNetworkPeerHint('Хост комнаты');
      state.network.text = 'Комната найдена. Устанавливаем P2P-соединение...';
      state.network.status = 'waiting';
      state.network.lastEventAt = Date.now();
      toast('Подключаемся к комнате');
      render();
    }
  };
  session.onConnect = peer => {
    
    state.privateLaunchNotice = '';
    const ranked = true;
    const localOnly = !!(
      session.room?.localOnly ??
      session.bridge?.forceLocalOnly
    );

    const launch = new URL(window.location.href);
    const friendId = session.privatePeerPlayerId || launch.searchParams.get('inviteFriendId') || (state.opponent?.isFriend ? state.opponent.friendId : '') || '';
    const friendName = launch.searchParams.get('inviteFriendName') || '';
    state.opponent = {
      id: friendId || peer?.id || 'network-peer',
      friendId,
      isFriend: !!friendId,
      name: friendName || peer?.name || 'Соперник',
      title: localOnly ? 'LAN · рейтинг · 100 ♦' : 'Сетевая рейтинговая дуэль · 100 ♦',
      type: 'network'
    };
    if (friendId) void attachPrivateGameChat();
    state.network.active = true;
    state.network.connected = true;
    state.network.peerName = state.opponent.name;
    state.network.ranked = ranked;
    state.network.localOnly = localOnly;
    state.network.matchMode = 'ranked';
    networkCombat?.onConnected(state.opponent.name);
    networkWatchdog?.touchPeer();
    addSystemMessage('Сетевое соединение установлено.');
    const canStartPreparation = !['setup', 'rps', 'player', 'computer', 'finished'].includes(state.phase);
    if (canStartPreparation) {
      networkCombat?.startNetworkPreparation({
        initiator: session.room?.role !== 'guest'
      });
      return;
    }
    if (state.phase === 'setup') {
      setScreen('field');
      return;
    }
    render();
  };
  session.onDisconnect = () => {
    if (state.phase === 'finished' || (['settled','forfeited','disputed','aborted','refunded'].includes(state.ranked?.serverStatus) && ['paid','refunded','not_required'].includes(state.ranked?.economy?.status))) return;
    networkCombat?.onDisconnected();
    connectionRecovery?.start();
    networkWatchdog?.warn('Соединение с соперником потеряно.', { hard: true });
    addSystemMessage('Соединение с соперником потеряно.');
    render();
  };
  session.onChat = msg => {
    networkWatchdog?.touchPeer();
    state.chat.push(msg);
    showChatToast(msg);
    render();
    scheduleSaveMatchDraft();
  };
  session.onGameData = msg => {
    if(msg?.payload?.matchId && msg.payload.matchId===state.matchStats?.matchId)connectionRecovery?.peer();
    networkWatchdog?.touchPeer();
    networkCombat?.handleGameData(msg);
  };
};
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) {
    networkWatchdog?.resume();
    if (state.screen === 'invite' && !inviteTimer) {
      inviteTimer = setInterval(() => {
        if (state.screen === 'invite' && !document.hidden) render();
      }, 1000);
    }
    schedulePlayerAutoShot();
    return;
  }
  networkWatchdog?.pause();
  saveMatchDraftNow();
  void flushDraft();
  clearTimeout(playerAutoTimer);
  clearTimeout(computerTimer);
  clearInterval(inviteTimer);
  inviteTimer = 0;
});
connectionRecovery=createConnectionRecovery({state,session,render});
bind();
render();
sessionReady = waitForHostBridge()
  .then(async bridgeReady => {
    if (!bridgeReady && window.parent !== window) {
      throw new Error('game_parent_bridge_timeout');
    }
    const ready = await session.init();
    if (!ready) {
      throw new Error(session.lastError || 'network_bridge_init_failed');
    }
    // Server owns the only account-wide recoverable draft. Launch links must not restore another match.
    try {
      const stored = await session.bridge._req('game_draft',{});
      if (stored?.draft?.kind === 'invitation' && !new URLSearchParams(window.location.search).has('inviteFriend') && !new URLSearchParams(window.location.search).has('join') && !new URLSearchParams(window.location.search).has('privateInvite')) {
        state.invite=stored.draft.invite; state.savedTransport=stored.draft.transport;
        state.restoredDraft=true; state.network.active=true;state.network.ranked=true;state.screen='invite'; render();
      }
      if (stored?.draft && stored.draft.transport?.roomId === stored.roomId && !new URLSearchParams(window.location.search).has('inviteFriend') && !new URLSearchParams(window.location.search).has('join') && !new URLSearchParams(window.location.search).has('privateInvite')) {
        state.snapshot = {...state.snapshot,gameData:{...(state.snapshot?.gameData || {}),war_hearts_matchDraft:stored.draft}};
        state.cloudDraftLoaded = true;
        restoreMatchDraft();
      }
    } catch(error) { toast('Не удалось проверить сохранённую игру: '+error.message); }
    const params = new URLSearchParams(window.location.search);
    if (params.get('join')) {
      state.network.active = true;
      state.network.status = 'connecting';
      state.network.text = 'Подключаемся к комнате по приглашению...';
      state.network.lastEventAt = Date.now();
      render();
    }
    const privateInviteId = params.get('privateInvite');
    const privateInviteFriendId = params.get('inviteFriendId') || '';
    const privateInviteFriendName = params.get('inviteFriendName') || '';
    if (privateInviteId && privateInviteFriendId) state.opponent = {id:privateInviteFriendId,friendId:privateInviteFriendId,isFriend:true,name:privateInviteFriendName||'Друг',type:'network'};
    if (privateInviteId && !isLaunchCancelled()) {
      state.privateLaunchPending = true;
      state.privateLaunchAwaitingField = true;
      state.privateLaunchNotice = '';
      armPrivateLaunchDeadline();
      render();
      stripLaunchParams();
      try {
        try { await session.connectPrivateInvite(privateInviteId); }
        catch(error) {
          if(error.message!=='account_game_owned_elsewhere') throw error;
          if(!await showRecoveryDialog('Эта игра уже открыта в другой вкладке или на другом устройстве. Восстановить здесь? Старое окно потеряет управление игрой.',true,'Восстановить здесь')) throw error;
          await session.connectPrivateInvite(privateInviteId,{resume:true});
        }
        state.network.active = true;
        state.network.ranked = true;
        if (privateInviteFriendId) state.opponent = { id: privateInviteFriendId, friendId: privateInviteFriendId, isFriend: true, name: privateInviteFriendName || 'Друг', type: 'network' };
        else if (session.privatePeerPlayerId) state.opponent = { id: session.privatePeerPlayerId, friendId: session.privatePeerPlayerId, isFriend: true, name: state.opponent?.name || 'Друг', type: 'network' };
        if (state.opponent?.isFriend) void attachPrivateGameChat();
        // onConnect can fire before connectPrivateInvite resolves. Never roll it back.
        if (!session.ready && !state.network.connected &&
            !['setup', 'rps', 'player', 'computer', 'finished'].includes(state.phase)) {
          state.network.status = 'connecting';
          state.network.text = session.bridge.role === 'host'
            ? 'Комната создана. Ожидаем подключения друга…'
            : 'Комната найдена. Соединяемся с отправителем…';
          state.network.lastEventAt = Date.now();
          state.invite = {id:privateInviteId,roomId:session.bridge.roomId,expiresAt:Date.now()+120000};
          state.screen = 'invite';
          await session.bridge._req('game_draft', {write:true,roomId:session.bridge.roomId,
            draft:{kind:'invitation',gameId:GAME_ID,invite:state.invite,
              transport:session.getTransportSnapshot(),savedAt:Date.now()}});
        }
        render();
      } catch (error) {
        clearTimeout(privateLaunchTimer);
        const message = `Не удалось завершить запуск приглашения: ${error.message}`;
        if (!state.network.connected || !['setup','rps','player','computer'].includes(state.phase)) {
          state.privateLaunchNotice = message;
        }
        toast(message);
      }
      finally { state.privateLaunchPending = false; render(); }
    }
    const inviteFriendId = params.get('inviteFriend');
    if (!privateInviteId && inviteFriendId && !isLaunchCancelled()) {
      stripLaunchParams();
      try {
        const identity = await waitForFriendIdentity();
        if (!identity?.friendId) {
          throw new Error('friend_identity_not_ready');
        }
        const profile = await session.getProfile(inviteFriendId).catch(() => null);
        await actions.inviteFriend(inviteFriendId, profile?.displayName || 'Друг', true);
      } catch (error) {
        console.error('[Auto-Invite Error]', error);
        toast(`Ошибка приглашения: ${error?.message || 'unknown_error'}`);
      }
    }
    return true;
  })
  .catch(error => {
    postToHost('GC_GAME_VISIBLE');
    session.lastError = String(error?.message || 'network_bridge_init_failed');
    state.network.connected = false;
    state.network.status = 'error';
    state.network.text = `Сетевой контур недоступен: ${session.lastError}`;
    state.network.lastEventAt = Date.now();
    console.error('[War Hearts Network Init]', error);
    render();
    return false;
  });

