const networkSafeCodes = new Set(["self_friend_forbidden","friendship_required","friend_required","friends_identity_required","friends_identity_changed","game_draft_room_mismatch","game_resume_room_mismatch","game_reset_room_mismatch","game_draft_conflict","game_resume_conflict","account_game_owned_elsewhere","account_game_slot_required","ydb_resource_exhausted", "ydb_query_error", "server_rate_limited", "social_server_backoff_active", "ranked_rps_commit_conflict", "ranked_rps_round_mismatch", "ranked_escrow_not_funded", "ranked_rps_match_not_pending", "ranked_rps_reveal_not_ready", "ranked_rps_reveal_mismatch", "ranked_rps_reveal_conflict", "ranked_rps_round_limit", "ranked_stake_match_not_pending", "wallet_insufficient_shards", "wallet_payout_lock_missing", "wallet_payout_balance_invalid", "wallet_stake_after_finalization", "wallet_settlement_direction_conflict", "ranked_preparation_expired", "room_preparation_expired", "room_closed", "room_not_found", "ranked_match_not_found", "ranked_match_economy_conflict", "ranked_settlement_conflict", "social_server_backoff_active", "game_rpc_backpressure", "game_rpc_expired", "server_settlement_pending", "ranked_rps_choice_unavailable", "game_recovery_in_progress"]);
/**
 * common/network-bridge.js
 * Общий WebRTC DataChannel + Yandex Cloud Function signaling bridge.
 * Используется из /Games/war_hearts/ и будущих игр.
 */
const safe = v => String(v == null ? '' : v).trim();
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const jsonParse = raw => {
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
};
const makeId = prefix => `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
const gameInstanceId = globalThis.crypto?.randomUUID?.() || makeId('instance');
const rpcPending = new Map();
const DIAGNOSTICS_REV = '20261214-stability-15';
const diagnostic = (stage, fields = {}) => {
  const payload = { revision: DIAGNOSTICS_REV, source: 'game_network', stage,
    action: /^[a-z][a-z0-9_]{0,63}$/.test(fields.action || '') ? fields.action : '',
    outcome: ['ok', 'error', 'timeout', 'start'].includes(fields.outcome) ? fields.outcome : '',
    code: networkSafeCodes.has(fields.code) ? fields.code : ['data_clone_error', 'post_message_failed', 'rpc_rejected', 'rpc_timeout', 'bridge_missing'].includes(fields.code) ? fields.code : '',
    status: Number.isFinite(fields.status) ? Math.max(0, Math.min(599, fields.status)) : 0,
    durationMs: Number.isFinite(fields.durationMs) ? Math.max(0, Math.min(3600000, Math.round(fields.durationMs))) : 0,
    online: fields.online === true,
    label: ["waiting", "connecting", "transport connected", "online", "closed", "reconnecting", "ice failed", "send offer", "offer sent", "offer received", "send answer", "answer sent", "answer received", "send ice", "ice sent", "ice received", "ice retry", "signal retry", "signal wait", "signaling degraded", "presence degraded", "lan waiting", "lan connecting", "ice gathering slow"].includes(fields.label) ? fields.label : 'other',
    role: ['host', 'guest'].includes(fields.role) ? fields.role : '',
    channelState: ['connecting', 'open', 'closing', 'closed'].includes(fields.channelState) ? fields.channelState : '',
    recoveryGeneration: Math.min(10000, Math.max(0, Number(fields.recoveryGeneration) || 0)),
    channelOpenDurationMs: Math.max(0, Number(fields.channelOpenDurationMs) || 0),
    lastRemoteSignalAgeMs: Math.max(0, Number(fields.lastRemoteSignalAgeMs) || 0),
    iceRestartInFlight: fields.iceRestartInFlight === true,
    signalingState: ['stable','have-local-offer','have-remote-offer','closed'].includes(fields.signalingState) ? fields.signalingState : '',
    iceState: ['new','checking','connected','completed','disconnected','failed','closed'].includes(fields.iceState) ? fields.iceState : '',
    peerState: ['new', 'connecting', 'connected', 'disconnected', 'failed', 'closed'].includes(fields.peerState) ? fields.peerState : '' };
  try {
    window.parent.postMessage({ kind: 'vitrina:game', bridgeId: safe(window.__GC_BRIDGE_ID),
      type: 'GC_DIAGNOSTIC', payload }, '*');
  } catch {} // diagnostics must not affect gameplay
};

window.addEventListener('message', event => {
  if (window.parent !== window && event.source !== window.parent) return;
  const data = event.data || {};
  if (data.kind !== 'vitrina:game-host' || data.type !== 'GC_SIGNALING_RESPONSE' || data.bridgeId !== safe(window.__GC_BRIDGE_ID)) return;
  const payload = data.payload || {};
  const requestId = safe(payload.requestId);
  const pending = rpcPending.get(requestId);
  if (!pending) return;
  rpcPending.delete(requestId);
  clearTimeout(pending.timer);
  diagnostic('rpc_result', { action: pending.action, outcome: payload.ok ? 'ok' : 'error', code: payload.ok ? '' : (networkSafeCodes.has(payload.errorCode || payload.error) ? (payload.errorCode || payload.error) : 'rpc_rejected'), status: Number(payload.status || (payload.ok ? 200 : 500)), durationMs: Date.now() - pending.startedAt });
  if (!payload.ok) {
    const error = new Error(payload.error || 'game_rpc_failed');
    error.status = Number(payload.status || 500);
    error.code = payload.errorCode || ''; 
    error.retryAt = Number(payload.retryAt) || 0;
    pending.reject(error);
    return;
  }
  pending.resolve(payload.result || {});
});
const requestHost = (action, data = {}) => {
  const bridgeId = safe(window.__GC_BRIDGE_ID);
  if (!bridgeId || window.parent === window) {
    diagnostic('rpc_send', { action, outcome: 'error', code: 'bridge_missing' });
    return Promise.reject(new Error('game_parent_bridge_required'));
  }
  const requestId = makeId('rpc');
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      rpcPending.delete(requestId);
      diagnostic('rpc_result', { action, outcome: 'timeout', code: 'rpc_timeout', durationMs: 45000 });
      reject(new Error('game_rpc_timeout'));
    }, 45000);
    rpcPending.set(requestId, { resolve, reject, timer, action, startedAt: Date.now() });
    try {
    window.parent.postMessage({ kind: 'vitrina:game', bridgeId, capabilityToken: safe(window.__GC_CAPABILITY_TOKEN), type: 'GC_SIGNALING_REQUEST', payload: { requestId, action, data, capabilityToken: safe(window.__GC_CAPABILITY_TOKEN) } }, '*');
    } catch (error) {
      clearTimeout(timer);
      rpcPending.delete(requestId);
      diagnostic('rpc_send', { action, outcome: 'error', code: error?.name === 'DataCloneError' ? 'data_clone_error' : 'post_message_failed' });
      reject(error);
    }
  });
};
const getIceServers = () => {
  const custom = window.VI3_RTC_ICE_SERVERS;
  if (Array.isArray(custom) && custom.length) return custom;
  return [{ urls: 'stun:stun.sipnet.ru:3478' }, { urls: 'stun:stun.l.google.com:19302' }, { urls: 'stun:stun.cloudflare.com:3478' }];
};
const MAX_DATA_MESSAGE_BYTES = 64 * 1024;
const getCandidateType = candidate => {
  const text = String(candidate?.candidate || candidate || '');
  return (text.match(/ typ ([a-z0-9]+)/i) || [])[1] || '';
};
export class NetworkBridge {
  constructor(myIdOrOptions = {}) {
    const opts = typeof myIdOrOptions === 'object' ? myIdOrOptions : { playerId: myIdOrOptions };
    this.gameId = safe(opts.gameId || 'generic');
    this.playerId = safe(opts.playerId || opts.myId || '');
    this.displayName = safe(opts.displayName || 'Игрок');
    this.roomId = '';
    this.roomSecret = '';
    this.joinToken = '';
    this.peerId = '';
    this.remotePeerId = '';
    this.role = '';
    this.peer = null;
    this.dataChannel = null;
    this.pollTimer = 0;
    this.pollGeneration = 0;
    this.pollRetryAt = 0;
    this.heartbeatTimer = 0;
    this.pendingIce = [];
    this.processedSignalSeqs = new Set();
    this.connected = false;
    this.instanceId = gameInstanceId;
    this.closed = false;
    this.disconnectTimer = 0;
    this.iceRestartAttempts = 0;
    this.iceRestartTask = null;
    this.recoveryGeneration = 0;
    this.channelOpenedAt = 0;
    this.lastRemoteSignalAt = 0;
    this.pollInFlight = null;
    this.iceServers = getIceServers();
    this.trickleIce = false;
    this.iceDiagnostics = { host: false, srflx: false, relay: false, selected: '', usesTurn: false, updatedAt: 0 };
    this.onConnect = () => {};
    this.onDisconnect = () => {};
    this.onData = () => {};
    this.onChat = () => {};
    this.onStatus = () => {};
    this.onRoom = () => {};
    this.onError = () => {};
    this.onIceDiagnostics = () => {};
  }
  async _req(action, data = {}) {
    const queued=['game_draft','ranked_match_prepare','ranked_stake_prepare','ranked_match_status'].includes(action);
    if(!queued)return this._reqDirect(action,data);
    if((this._gameQueueDepth||0)>=16)throw new Error('game_rpc_backpressure');
    this._gameQueueDepth=(this._gameQueueDepth||0)+1;
    const queuedAt=performance.now();
    const run=async()=>{
      if(performance.now()-queuedAt>15000)throw new Error('game_rpc_expired');
      const gap= Math.max(0,(this._gameLastRequestAt||0)+60-performance.now());
      if(gap)await new Promise(resolve=>setTimeout(resolve,gap));
      const waitMs=performance.now()-queuedAt;
      this._gameQueueWaitMs=Math.round(waitMs);this._gameLastRequestAt=performance.now();
      diagnostic('rpc_queue',{action,outcome:'start',durationMs:waitMs,role:this.role});
      return this._reqDirect(action,data);
    };
    const task=(this._gameRequestTail||Promise.resolve()).then(run,run).finally(()=>{this._gameQueueDepth--;});
    this._gameRequestTail=task.catch(()=>{});return task;
  }
  async _reqDirect(action, data = {}) {
    if (this.recovering && !['ranked_match_status','ranked_match_abort','room_close'].includes(action)) throw new Error('game_recovery_in_progress');
    let lastError = null;
    const backoffDelays = [2000, 4000, 8000, 16000];
    for (let attempt = 0; attempt <= backoffDelays.length; attempt++) {
      try {
        return await requestHost(action, { instanceId: this.instanceId, displayName: this.displayName, gameId: this.gameId, ...data });
      } catch (error) {
        lastError = error;
        const message = String(error?.message || '');
        const localBackoff = message === 'social_server_backoff_active';
        // Surface throttling to the caller. Do not replay mutations or stack
        // five retries underneath the game's own polling/ready loops.
        const readOnly = new Set(['signal_poll', 'ranked_match_status', 'rtc_config_get', 'profile_get', 'lan_code_resolve', 'nearby_game_resolve']);
        if (localBackoff || error?.status === 429 || !readOnly.has(action) || this.closed) break;
        const transient = localBackoff || error?.status === 429 || /timeout|network|unreachable|resource_exhausted|too many requests/i.test(message);
        if (!transient || attempt >= backoffDelays.length) break;
        const delay = localBackoff || error?.status === 429 ? backoffDelays[attempt] : Math.min(4000, 800 * (attempt + 1));
        this._emitStatus('server backoff', false, { transient: true, action, retryInMs: delay, error: message });
        await wait(delay);
      }
    }
    throw lastError || new Error('game_rpc_failed');
  }
  _emitStatus(label, online = false, extra = {}) {
    if (!this.closed && this.dataChannel?.readyState === 'open' && this.peer?.connectionState === 'connected') online = true;
    const signalingState = this.peer?.signalingState || '';
    const iceState = this.peer?.iceConnectionState || '';
    diagnostic('network_status', { outcome: /failed|err/.test(label) ? 'error' : 'ok', online, label, role: this.role, channelState: this.dataChannel?.readyState, peerState: this.peer?.connectionState, signalingState, iceState, recoveryGeneration: this.recoveryGeneration, iceRestartInFlight: !!this.iceRestartTask, channelOpenDurationMs: this.channelOpenedAt ? Date.now() - this.channelOpenedAt : 0, lastRemoteSignalAgeMs: this.lastRemoteSignalAt ? Date.now() - this.lastRemoteSignalAt : 0 });
    this.onStatus({ label, online, ice: this.iceDiagnostics, signalingState, iceState, ...extra });
  }
  _markIceCandidate(candidate) {
    const type = getCandidateType(candidate);
    if (type === 'host') this.iceDiagnostics.host = true;
    if (type === 'srflx') this.iceDiagnostics.srflx = true;
    if (type === 'relay') {
      this.iceDiagnostics.relay = true;
      this.iceDiagnostics.usesTurn = true;
    }
    this.iceDiagnostics.updatedAt = Date.now();
    this.onIceDiagnostics({ ...this.iceDiagnostics });
  }
  async _refreshSelectedCandidatePair() {
    if (!this.peer?.getStats) return this.iceDiagnostics;
    try {
      const stats = await this.peer.getStats();
      let selectedPair = null;
      stats.forEach(report => {
        if (report.type === 'transport' && report.selectedCandidatePairId) {
          selectedPair = stats.get(report.selectedCandidatePairId);
        }
        if (report.type === 'candidate-pair' && report.selected) {
          selectedPair = report;
        }
      });
      if (!selectedPair) return this.iceDiagnostics;
      const local = stats.get(selectedPair.localCandidateId);
      const remote = stats.get(selectedPair.remoteCandidateId);
      const localType = local?.candidateType || '';
      const remoteType = remote?.candidateType || '';
      this.iceDiagnostics.selected = [localType, remoteType].filter(Boolean).join('↔');
      this.iceDiagnostics.usesTurn = localType === 'relay' || remoteType === 'relay' || this.iceDiagnostics.relay;
      this.iceDiagnostics.updatedAt = Date.now();
      this.onIceDiagnostics({ ...this.iceDiagnostics });
    } catch {}
    return this.iceDiagnostics;
  }
  async init() {
    this.closed = false;
    this._emitStatus('ready', false);
    return true;
  }
  async _loadRtcConfig() {
    if (this._rtcConfigPromise) return this._rtcConfigPromise;
    this._rtcConfigPromise = this._fetchRtcConfig();
    return this._rtcConfigPromise;
  }
  async _fetchRtcConfig() {
    try {
      const res = await this._req('rtc_config', {});
      if (Array.isArray(res.iceServers) && res.iceServers.length) {
        this.iceServers = res.iceServers;
      }
    } catch {
      this.iceServers = getIceServers();
    }
    return this.iceServers;
  }
  async heartbeat() {
    return this._req('presence_heartbeat', { deviceId: 'web', gameId: this.gameId, roomId: this.roomId || '', roomSecret: this.roomSecret || '' });
  }
  async getLeaderboard() {
    return this._req('leaderboard_v2_get', {});
  }
  async getRankedStats() {
    return this._req('ranked_stats_get', {});
  }
  async prepareRankedMatch() {
    if (!this.roomId || !this.roomSecret) {
      throw new Error('room_required');
    }
    return this._req('ranked_match_prepare', { roomId: this.roomId, roomSecret: this.roomSecret });
  }
  async prepareRankedStake(matchId) {
    return this._req('ranked_stake_prepare', { matchId: safe(matchId) });
  }
  async commitRankedRps({ matchId, round, commit } = {}) {
    return this._req('ranked_rps_commit', { matchId: safe(matchId), round: Number(round || 1), commit: safe(commit) });
  }
  async revealRankedRps({ matchId, round, choice, salt } = {}) {
    return this._req('ranked_rps_reveal', { matchId: safe(matchId), round: Number(round || 1), choice: safe(choice), salt: safe(salt) });
  }
  async submitRankedMatch({ matchId, submission } = {}) {
    return this._req('ranked_match_submit', { matchId: safe(matchId), submission });
  }
  async getRankedMatchStatus(matchId) {
    return this._req('ranked_match_status', { matchId: safe(matchId) });
  }
  async abortRankedMatch({ matchId, reason = 'disconnect' } = {}) {
    return this._req('ranked_match_abort', { matchId: safe(matchId), reason: safe(reason) });
  }
  async getProfile(friendId) {
    const result = await this._req('profile_get', { friendId: safe(friendId) });
    return result.profile || null;
  }
  async sendGameInvite({ toFriendId, gameId = this.gameId, roomId, roomSecret } = {}) {
    if (roomId && roomSecret && (this.roomId !== roomId || this.roomSecret !== roomSecret)) {
      this.roomId = safe(roomId);
      this.roomSecret = safe(roomSecret);
    }
    const join = await this.createJoinToken({ invitedPlayerId: toFriendId });
    return this._req('push_send', { toFriendId: safe(toFriendId), kind: 'GAME_INVITE', gameId: safe(gameId), joinToken: join.token });
  }
  async setRoomMode({ ranked = false, localOnly = true } = {}) {
    if (!this.roomId || !this.roomSecret) throw new Error('room_required');
    const res = await this._req('room_set_mode', { roomId: this.roomId, roomSecret: this.roomSecret, ranked: !!ranked, localOnly: !!localOnly });
    this.ranked = !!res.ranked;
    this.forceLocalOnly = !!res.localOnly;
    return res;
  }
  async createNearbyGameCode() {
    if (!this.roomId) await this.connectAsHost();
    const res = await this._req('nearby_game_create', { gameId: this.gameId, roomId: this.roomId, roomSecret: this.roomSecret, peerId: this.peerId });
    return { ...res, roomId: this.roomId, roomSecret: this.roomSecret, joinUrl: this.buildJoinUrl() };
  }
  async getNearbyGame(code) {
    return this._req('nearby_game_join', { code: safe(code).replace(/\D/g, '').slice(0, 6), gameId: this.gameId });
  }
  async createRoom({ createJoinToken = true } = {}) {
    const hostPeerId = makeId('host');
    const res = await this._req('room_create', { gameId: this.gameId, peerId: hostPeerId });
    this.role = 'host';
    this.roomId = res.roomId;
    this.roomSecret = res.roomSecret;
    this.peerId = res.hostPeerId;
    this.remotePeerId = res.guestPeerId;
    this.joinToken = '';
    if (createJoinToken) {
      const join = await this.createJoinToken();
      this.joinToken = join.token;
    }
    const joinUrl = this.joinToken ? this.buildJoinUrl() : '';
    this.onRoom({ role: this.role, roomId: this.roomId, roomSecret: this.roomSecret, joinUrl });
    return { ...res, joinUrl };
  }
  async createJoinToken({ invitedPlayerId = '' } = {}) {
    if (!this.roomId || !this.roomSecret) {
      throw new Error('room_required');
    }
    return this._req('room_join_token_create', { roomId: this.roomId, roomSecret: this.roomSecret, invitedPlayerId: safe(invitedPlayerId) });
  }
  async joinRoom({ roomId, roomSecret }) {
    const res = await this._req('room_join', { roomId, roomSecret });
    this.role = 'guest';
    this.roomId = res.roomId;
    this.roomSecret = roomSecret;
    this.peerId = res.guestPeerId;
    this.remotePeerId = res.hostPeerId;
    this.onRoom({ role: this.role, roomId: this.roomId, roomSecret: this.roomSecret });
    return res;
  }
  buildJoinUrl(joinToken = this.joinToken) {
    const u = new URL('/Games/', window.location.href);
    u.searchParams.set('gcGame', this.gameId);
    if (joinToken) {
      u.searchParams.set('join', joinToken);
    }
    return u.toString();
  }
  _waitForIceGatheringComplete(timeoutMs = 4000) {
    if (!this.peer || this.peer.iceGatheringState === 'complete') {
      return Promise.resolve(true);
    }
    return new Promise(resolve => {
      let settled = false;
      let timer = 0;
      let probe = 0;
      const finish = complete => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        clearInterval(probe);
        this.peer?.removeEventListener?.('icegatheringstatechange', onChange);
        resolve(complete);
      };
      const onChange = () => {
        if (this.peer?.iceGatheringState === 'complete') {
          finish(true);
        }
      };
      this.peer.addEventListener('icegatheringstatechange', onChange);
      const startedAt = Date.now();
      // Do not wait the full gather cap once a LAN srflx route is available.
      probe = setInterval(() => {
        if (this.forceLocalOnly && this.iceDiagnostics.srflx && Date.now() - startedAt >= 1000) finish(false);
      }, 200);
      timer = setTimeout(() => finish(false), timeoutMs);
    });
  }
  _initPeer() {
    if (this.dataChannel) this.dataChannel.onclose = null;
    if (this.peer) this.peer.onconnectionstatechange = null;
    try {
      this.dataChannel?.close?.();
    } catch {}
    try {
      this.peer?.close?.();
    } catch {}
    this.peer = null;
    this.dataChannel = null;
    this.connected = false;
    this.pendingIce = [];
    this.processedSignalSeqs = new Set();
    this.iceDiagnostics = { host: false, srflx: false, relay: false, selected: '', usesTurn: false, updatedAt: 0 };
    // ВАЖНО: STUN всегда включён. Браузеры маскируют host-кандидаты через mDNS (.local),
    // и без STUN два устройства в одной Wi-Fi часто не находят друг друга.
    // srflx-кандидаты с одинаковым внешним IP всё равно дают прямое локальное соединение.
    const peerConfig = { iceServers: this.iceServers || getIceServers(), iceCandidatePoolSize: 0, iceTransportPolicy: 'all', bundlePolicy: 'max-bundle', rtcpMuxPolicy: 'require' };
    this.peer = new RTCPeerConnection(peerConfig);
    const boundPeer = this.peer;
    const sentIce=new Set();
    this.peer.onicecandidate = event => {
      if (!event.candidate || this.peer!==boundPeer || this.closed) return;
      this._markIceCandidate(event.candidate);
      if (!this.trickleIce || !this.roomId || !this.remotePeerId) return;
      const key=JSON.stringify(event.candidate.toJSON?.()||event.candidate);
      if(sentIce.has(key))return;
      sentIce.add(key);
      this._sendSignal('ice', event.candidate).catch(error => {
        sentIce.delete(key);
        this._emitStatus('ice retry', false, { transient: true, signalType: 'ice', error: error?.message || String(error || '') });
      });
    };
    this.peer.onconnectionstatechange = () => {
      if (this.closed || this.peer !== boundPeer) return;
      const st = this.peer?.connectionState || 'unknown';
      if (st === 'connected') {
        clearTimeout(this.disconnectTimer);
        this.disconnectTimer = 0;
        this.iceRestartAttempts = 0;
        // A connected ICE/DTLS transport is not yet an open game channel.
        this.connected = this.dataChannel?.readyState === 'open';
        this._refreshSelectedCandidatePair().finally(() => {
          if (this.closed || this.peer?.connectionState !== 'connected') return;
          const channelOpen = this.dataChannel?.readyState === 'open';
          this.connected = channelOpen;
          this._emitStatus(channelOpen ? 'online' : 'transport connected', channelOpen);
        });
        return;
      }
      if (st === 'disconnected') {
        this._startPolling(3000);
        this._emitStatus('reconnecting', false, { transient: true });
        clearTimeout(this.disconnectTimer);
        this.disconnectTimer = setTimeout(() => {
          if (!this.closed && this.peer?.connectionState === 'disconnected') {
            this.connected = false;
            this.onDisconnect({ state: 'disconnected_timeout' });
          }
        }, 25000);
        return;
      }
      if (st === 'failed') {
        this._startPolling(3000);
        this.connected = false;
        this._emitStatus('ice failed', false);
        if (this.role === 'guest' && this.iceRestartAttempts < 1) {
          this.iceRestartAttempts++;
          this._restartIceWithServerConfig().catch(error => {
            this.onError(error);
          });
          return;
        }
        if (this.role === 'host') {
          this._emitStatus('reconnecting', false, { transient: true, waitingForRemoteRestart: true });
          clearTimeout(this.disconnectTimer);
          this.disconnectTimer = setTimeout(() => {
            if (!this.closed && this.peer?.connectionState === 'failed') {
              this.onDisconnect({ state: 'failed_timeout' });
            }
          }, 25000);
          return;
        }
        this.onDisconnect({ state: st });
        return;
      }
      if (st === 'closed') {
        this.connected = false;
        this._emitStatus('closed', false);
        this.onDisconnect({ state: st });
      }
    };
    this.peer.ondatachannel = event => {
      this._bindDataChannel(event.channel);
    };
  }
  _bindDataChannel(channel) {
    this.dataChannel = channel;
    let opened = false;
    const handleOpen = () => {
      if (this.closed || this.recovering || this.dataChannel !== channel || channel.readyState !== 'open' || opened) return;
      opened = true;
      this.connected = true;
      this.channelOpenedAt = Date.now();
      this.stopPolling();
      diagnostic('signal_policy', { outcome: 'ok', role: this.role, channelState: 'open', online: true });
      this._startHeartbeat();
      this.heartbeat().catch(() => null);
      this._emitStatus('online', true);
      this.onConnect({ roomId: this.roomId, role: this.role });
    };
    this.dataChannel.onopen = handleOpen;
    // A remotely supplied channel may already be open when it is bound.
    if (channel.readyState === 'open') queueMicrotask(handleOpen);
    this.dataChannel.onclose = () => {
      if (this.closed || this.dataChannel !== channel) return;
      this.connected = false;
      if (!this.closed) {
        this._startPolling(3000);
        this.onDisconnect({ state: 'datachannel_closed' });
      }
    };
    this.dataChannel.onmessage = event => {
      if (this.closed || this.recovering || this.dataChannel !== channel) return;
      if (typeof event.data !== 'string' || event.data.length > MAX_DATA_MESSAGE_BYTES) {
        this._emitStatus('data rejected', false, { error: 'data_message_too_large' });
        return;
      }
      const data = jsonParse(event.data);
      if (!data || typeof data !== 'object') return;
      if (data.type === 'E2EE_CHAT_V2') {
        this.onChat(data);
        return;
      }
      if (data.type === 'CHAT_MESSAGE') {
        // Legacy plaintext chat packets are intentionally ignored.
        return;
      }
      this.onData(data);
    };
  }
  async _sendSignal(type, data) {
    // WebRTC platform objects are not portable through structured clone.
    // Keep the signaling wire shape, but send only plain JSON-compatible data.
    if (type === 'offer' || type === 'answer') {
      const description = data?.sdp && typeof data.sdp === 'object' ? data.sdp : data;
      if (!['offer', 'answer'].includes(description?.type) || typeof description?.sdp !== 'string') {
        throw new Error('invalid_signal_description');
      }
      data = { sdp: { type: description.type, sdp: description.sdp } };
    } else if (type === 'ice') {
      data = { candidate: String(data?.candidate || ''), sdpMid: data?.sdpMid ?? null,
        sdpMLineIndex: data?.sdpMLineIndex ?? null, usernameFragment: data?.usernameFragment ?? null };
    }
    this._emitStatus(`send ${type}`, false, { signalType: type });
    const res = await this._req('signal_send', { roomId: this.roomId, roomSecret: this.roomSecret, fromPeerId: this.peerId, toPeerId: this.remotePeerId, type, payload: { type, data } });
    this._emitStatus(`${type} sent`, false, { signalType: type });
    return res;
  }
  async recoverTransport({restart=false}={}) {
    if(this.closed||this.recovering||!this.roomId||!this.peerId||document.hidden)return false;
    const stamp=Date.now();
    if(stamp-Number(this.lastRecoveryActionAt||0)<8000)return false;
    this.lastRecoveryActionAt=stamp;
    // A stale 'open' flag is not proof of peer responsiveness. Bounded listening permits a remote restart.
    this.recoveryListenUntil=stamp+45000;
    if(!this.peer || this.peer.signalingState==='closed')this._initPeer();
    this.stopPolling();this._startPolling(2000);
    if(restart&&this.role==='guest'&&this.peer?.signalingState==='stable')await this._restartIceWithServerConfig();
    return true;
  }
  finishTransportRecovery() {
    this.recoveryListenUntil=0;
    if(this.dataChannel?.readyState==='open'&&this.peer?.connectionState==='connected')this.stopPolling();
  }
  _restartIceWithServerConfig() {
    if (this.iceRestartTask) return this.iceRestartTask;
    const peer = this.peer;
    const generation = ++this.recoveryGeneration;
    const run = (async () => {
      if (!peer || this.closed) throw new Error('peer_unavailable');
      const iceServers = await this._loadRtcConfig();
      if (this.closed || this.peer !== peer || generation !== this.recoveryGeneration) return;
      this._startPolling(1500);
      peer.setConfiguration({ ...peer.getConfiguration(), iceServers, iceTransportPolicy: 'all' });
      if (!this.dataChannel || ['closing', 'closed'].includes(this.dataChannel.readyState)) {
        this._bindDataChannel(peer.createDataChannel('game', { ordered: true }));
      }
      return this._makeAndSendOffer('ice-restart', { iceRestart: true });
    })();
    this.iceRestartTask = run;
    const clear = () => { if (this.iceRestartTask === run) this.iceRestartTask = null; };
    run.then(clear, clear);
    return run;
  }
  async _makeAndSendOffer(reason = 'offer', options = {}) {
    if (!this.peer || this.closed) {
      throw new Error('peer_unavailable');
    }
    const offer = await this.peer.createOffer({ iceRestart: options.iceRestart === true });
    await this.peer.setLocalDescription(offer);
    if (!this.trickleIce) {
      const complete = await this._waitForIceGatheringComplete();
      if (!complete) {
        this.trickleIce = true;
        this._emitStatus('ice gathering slow', false, { transient: true });
      }
    }
    await this._sendSignal('offer', { sdp: this.peer.localDescription, reason, iceRestart: options.iceRestart === true });
  }
  async _handleSignal(msg) {
    const rawPayload = msg?.payload;
    const payload = typeof rawPayload === 'string' ? jsonParse(rawPayload) : rawPayload;
    const type = safe(msg?.type || payload?.type);
    const data = msg?.data ?? payload?.data ?? null;
    if (!this.peer || !type || !data) return;
    this.lastRemoteSignalAt = Date.now();
    if (type === 'offer') {
      this._emitStatus('offer received', false, { signalType: 'offer' });
      const desc = data?.sdp && typeof data.sdp === 'object' ? data.sdp : data;
      await this.peer.setRemoteDescription(new RTCSessionDescription(desc));
      for (const c of this.pendingIce.splice(0)) {
        await this.peer.addIceCandidate(new RTCIceCandidate(c));
      }
      const answer = await this.peer.createAnswer();
      await this.peer.setLocalDescription(answer);
      if (!this.trickleIce) {
        const complete = await this._waitForIceGatheringComplete();
        if (!complete) {
          this.trickleIce = true;
          this._emitStatus('ice gathering slow', false, { transient: true });
        }
      }
      await this._sendSignal('answer', { sdp: this.peer.localDescription });
      return;
    }
    if (type === 'answer') {
      this._emitStatus('answer received', false, { signalType: 'answer' });
      const desc = data?.sdp && typeof data.sdp === 'object' ? data.sdp : data;
      if (this.peer.signalingState === 'have-local-offer') {
        await this.peer.setRemoteDescription(new RTCSessionDescription(desc));
      }
      for (const c of this.pendingIce.splice(0)) {
        await this.peer.addIceCandidate(new RTCIceCandidate(c));
      }
      return;
    }
    if (type === 'ice') {
      this._emitStatus('ice received', false, { signalType: 'ice' });
      this._markIceCandidate(data);
      if (!this.peer.remoteDescription) {
        this.pendingIce.push(data);
        return;
      }
      await this.peer.addIceCandidate(new RTCIceCandidate(data));
    }
  }
  _startPolling(intervalMs = 3000) {
    if (this.pollTimer) return;
    this.stopPolling();
    const generation = this.pollGeneration;
    const startedAt = Date.now();
    intervalMs = Math.max(1500, intervalMs);
    let empty=0;
    diagnostic('signal_policy', { outcome: 'start', role: this.role });
    let busy = false;
    let fails = 0;
    const tick = async () => {
      if (generation !== this.pollGeneration) return;
      if (this.recovering) {this.pollTimer=setTimeout(tick,intervalMs);return;}
      if(this.recoveryListenUntil && Date.now()>this.recoveryListenUntil){this.recoveryListenUntil=0;this.stopPolling();return;}
      if (this.closed || !this.roomId || !this.peerId) {
        this.pollTimer = 0;
        return;
      }
      if (this.dataChannel?.readyState === 'open' && this.peer?.connectionState === 'connected' && !(this.recoveryListenUntil>Date.now())) { this.stopPolling(); return; }
      if (Date.now() - startedAt > 300000) { this.stopPolling(); this._emitStatus('signaling degraded', false, { error: 'room_preparation_expired' }); return; }
      if (Date.now() < this.pollRetryAt) { this.pollTimer = setTimeout(tick, this.pollRetryAt - Date.now()); return; }
      if (document.hidden) {
        this.pollTimer = setTimeout(tick, Math.max(1600, intervalMs * 2));
        return;
      }
      if (busy) {
        this.pollTimer = setTimeout(tick, intervalMs);
        return;
      }
      busy = true;
      try {
        if (this.pollInFlight) { await this.pollInFlight.catch(() => null); return; }
        const request = this._req('signal_poll', { roomId: this.roomId, roomSecret: this.roomSecret, peerId: this.peerId });
        this.pollInFlight = request;
        let res;
        try { res = await request; } finally { if (this.pollInFlight === request) this.pollInFlight = null; }
        if (res?.ok === false) throw new Error(res.reason || 'signal_poll_rejected');
        fails = 0;
        if (generation !== this.pollGeneration || this.closed) return;
        empty=res.messages?.length?0:empty+1;
        const ackSeqs = [];
        for (const msg of res.messages || []) {
          const seq = safe(msg?.seq);
          if (!seq || !this.processedSignalSeqs.has(seq)) {
            await this._handleSignal(msg);
            if (seq) this.processedSignalSeqs.add(seq);
          }
          if (seq) ackSeqs.push(seq);
        }
        if (ackSeqs.length) {
          await this._req('signal_ack', { roomId: this.roomId, roomSecret: this.roomSecret, peerId: this.peerId, seqs: ackSeqs });
          if (this.processedSignalSeqs.size > 400) {
            this.processedSignalSeqs = new Set([...this.processedSignalSeqs].slice(-200));
          }
        }
      } catch (err) {
        fails++;
        if (err?.status === 429) this.pollRetryAt = Math.max(Number(err.retryAt) || 0, Date.now() + Math.min(60000, 5000 * 2 ** Math.min(fails, 4)));
        if (['room_closed', 'room_not_found', 'room_preparation_expired','account_game_owned_elsewhere'].includes(err?.message)) { this.stopPolling(); this.onDisconnect({ state: 'room_closed' }); }
        this._emitStatus(fails > 2 ? 'signal retry' : 'signal wait', this.dataChannel?.readyState === 'open', { transient: true, error: err?.message || String(err || '') });
        // После открытия DataChannel signaling является вспомогательным.
        // Его временная ошибка не означает разрыв прямого P2P-канала.
        if (this.connected && (fails === 3 || fails % 8 === 0)) {
          this._emitStatus('signaling degraded', true, { transient: true, error: err?.message || String(err || '') });
        }
      } finally {
        busy = false;
        if (generation !== this.pollGeneration) return;
        if (this.dataChannel?.readyState === 'open' && this.peer?.connectionState === 'connected' && !(this.recoveryListenUntil>Date.now())) { this.stopPolling(); return; }
        // close() may have run while signal_poll / signal_ack was in flight.
        if (this.closed || !this.roomId || !this.peerId) {
          this.pollTimer = 0;
          return;
        }
        const elapsed = Date.now() - startedAt;
        const fast=empty<3 || this.recoveryListenUntil>Date.now() || Date.now()-this.lastRemoteSignalAt<5000;
        const normalDelay=fast?intervalMs:elapsed<20000?3000:elapsed<60000?6000:12000;
        const backoff = Math.min(15000, normalDelay + fails * 800);
        this.pollTimer = setTimeout(tick, fails ? backoff : normalDelay);
      }
    };
    this.pollTimer = setTimeout(tick, 20);
  }
  suspendGameRequests() {
    this.recovering = true;
    this.stopPolling();
    clearInterval(this.heartbeatTimer);
    this.heartbeatTimer = 0;
  }
  resumeGameRequests() {
    this.recovering = false;
    if (this.connected) this._startHeartbeat();
    else if (!this.closed && this.roomId) this._startPolling(3000);
  }
  stopPolling() {
    this.pollGeneration++;
    clearTimeout(this.pollTimer);
    this.pollTimer = 0;
  }
  _startHeartbeat() {
    if (this.heartbeatTimer) return;
    this.heartbeatTimer = setInterval(() => {
      if (document.hidden || !this.connected) return;
      this.heartbeat().catch(error => {
        if (error?.message === 'account_game_owned_elsewhere') {
          this.stopPolling(); clearInterval(this.heartbeatTimer); this.heartbeatTimer=0;
          this.closed=true; this.connected=false;
          this.dataChannel?.close(); this.peer?.close();
          this.onDisconnect({state:'account_game_owned_elsewhere'}); return;
        }

        this._emitStatus('presence degraded', true, { transient: true, error: error?.message || String(error || '') });
      });
    }, 60000);
  }
  async connectAsHost(opts = {}) {
    this.closed = false;
    await this._loadRtcConfig();
    this.forceLocalOnly = !!opts.forceLocalOnly;
    this.ranked = !!opts.ranked;
    if (!this.roomId) {
      await this.createRoom({ createJoinToken: opts.createJoinToken !== false && !this.forceLocalOnly });
    }
    this.role = 'host';
    if (Object.prototype.hasOwnProperty.call(opts, 'ranked') || Object.prototype.hasOwnProperty.call(opts, 'forceLocalOnly')) {
      const mode = await this.setRoomMode({ ranked: this.ranked, localOnly: this.forceLocalOnly });
      this.ranked = !!mode.ranked;
      this.forceLocalOnly = !!mode.localOnly;
    }
    this._initPeer();
    // Даже в LAN-режиме signaling остаётся нужен для обмена SDP/ICE.
    // Интервал не должен создавать сотни serverless-вызовов в минуту.
    this._startPolling(this.forceLocalOnly ? 3000 : 2000);
    this._emitStatus(this.forceLocalOnly ? 'lan waiting' : 'waiting', false, { localOnly: this.forceLocalOnly, ranked: this.ranked });
    return { roomId: this.roomId, roomSecret: this.roomSecret, joinUrl: this.buildJoinUrl(), localOnly: this.forceLocalOnly, ranked: this.ranked };
  }
  async connectAsGuest({ roomId, roomSecret, forceLocalOnly = false, ranked = false, rankedOverride = null }) {
    this.closed = false;
    await this._loadRtcConfig();
    this.forceLocalOnly = !!forceLocalOnly;
    this.ranked = !!ranked;
    const joined = await this.joinRoom({ roomId, roomSecret });
    this.ranked = !!(joined?.ranked ?? this.ranked);
    this.forceLocalOnly = !!(joined?.localOnly ?? this.forceLocalOnly);
    if (rankedOverride !== null && !!rankedOverride !== this.ranked) {
      throw new Error('room_mode_mismatch');
    }
    if (this.gameId === 'war_hearts' && this.ranked !== true) {
      throw new Error('ranked_room_required');
    }
    this.role = 'guest';
    this._initPeer();
    // Guest первым создаёт DataChannel и отправляет initial offer.
    const ch = this.peer.createDataChannel('game', { ordered: true });
    this._bindDataChannel(ch);
    await this._makeAndSendOffer('initial');
    this._startPolling(this.forceLocalOnly ? 1200 : 1500);
    this._emitStatus(this.forceLocalOnly ? 'lan connecting' : 'connecting', false, { localOnly: this.forceLocalOnly, ranked: this.ranked });
    return true;
  }
  async connectFromUrl() {
    const url = new URL(window.location.href);
    const joinToken = safe(url.searchParams.get('join'));
    if (!joinToken) return false;
    const redeemed = await this._req('room_join_token_redeem', { joinToken });
    if (!redeemed?.roomId || !redeemed?.roomSecret) {
      throw new Error(redeemed?.reason || 'room_join_token_invalid');
    }
    await this.connectAsGuest({ roomId: redeemed.roomId, roomSecret: redeemed.roomSecret });
    url.searchParams.delete('join');
    window.history.replaceState(null, '', url.toString());
    return true;
  }
  send(data) {
    if (this.dataChannel?.readyState !== 'open') return false;
    const text = JSON.stringify(data);
    if (!text || text.length > MAX_DATA_MESSAGE_BYTES) {
      this._emitStatus('data rejected', false, { error: 'data_message_too_large' });
      return false;
    }
    this.dataChannel.send(text);
    return true;
  }
  sendEncryptedChat(envelope) {
    if (!envelope || Number(envelope.cryptoVersion) !== 2 || !envelope.crypto || !envelope.clientMsgId) return false;
    return this.send({ type: 'E2EE_CHAT_V2', payload: envelope, at: Date.now() });
  }
  sendChat() {
    return false;
  }
  // ─── LAN Wi-Fi: генерация и регистрация кодов ──────────────────────────────
  generateLanCode() {
    // Только цифры: легко продиктовать другу голосом.
    let code = '';
    while (code.length < 6) {
      for (const value of crypto.getRandomValues(new Uint8Array(12))) {
        if (value < 250 && code.length < 6) code += String(value % 10);
      }
    }
    return code;
  }
  async registerLanCode(code, roomId, roomSecret, ranked, localOnly = true) {
    return this._req('lan_code_register', { code: String(code).replace(/\D/g, '').slice(0, 6), roomId, roomSecret, ranked: !!ranked, localOnly: !!localOnly, matchMode: ranked ? 'ranked' : 'casual', ttlMs: 300000 });
  }
  async getLanRoomByCode(code) {
    const cleanCode = String(code || '')
      .replace(/\D/g, '')
      .slice(0, 6);
    if (!cleanCode) throw new Error('lan_code_required');
    const res = await this._req('lan_code_resolve', { code: cleanCode });
    if (!res?.roomId || !res?.roomSecret) throw new Error('lan_room_not_found');
    return { roomId: res.roomId, roomSecret: res.roomSecret, ranked: !!res.ranked, localOnly: !!res.localOnly, matchMode: res.matchMode || (res.ranked ? 'ranked' : 'casual'), expiresAt: res.expiresAt || 0 };
  }
  async close() {
    this.closed = true;
    this.recoveryGeneration++;
    this.stopPolling();
    clearTimeout(this.disconnectTimer);
    this.disconnectTimer = 0;
    if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
    this.heartbeatTimer = 0;
    const closingRoom = this.roomId && this.roomSecret ? { roomId: this.roomId, roomSecret: this.roomSecret } : null;
    try {
      this.dataChannel?.close?.();
    } catch {}
    try {
      this.peer?.close?.();
    } catch {}
    this.peer = null;
    this.dataChannel = null;
    this.connected = false;
    this.roomId = '';
    this.roomSecret = '';
    this.joinToken = '';
    this.peerId = '';
    this.remotePeerId = '';
    this.role = '';
    this.pendingIce = [];
    if (closingRoom) {
      try { await this._req('room_close', closingRoom); this.roomClosePending = false; }
      catch (error) {
        this.roomClosePending = true;
        diagnostic('rpc_result', { action: 'room_close', outcome: 'error', status: Number(error?.status) || 0, code: networkSafeCodes.has(error?.message) ? error.message : 'rpc_rejected' });
        // Local transport is already closed. Let the authenticated lease expire; never retry in a loop.
      }
    }
  }
}
export default NetworkBridge;










