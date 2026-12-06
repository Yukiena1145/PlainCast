
(() => {
  const $ = (s) => document.querySelector(s);
  const video = $('#v');
  const canvas = $('#c');
  const ctx2d = canvas.getContext('2d', { alpha: false });
  const stage = $('#stage');
  const overlay = $('#overlay');
  const ovTitle = $('#ovTitle');
  const ovText = $('#ovText');
  const ovBtn = $('#ovBtn');
  const spin = $('#spin');
  const bar = $('#bar');
  const hud = $('#hud');
  const badge = $('#badge');
  const banner = $('#banner');
  const qualitySel = $('#quality');

  const token = (location.hash.match(/[#&]t=([0-9a-fA-F]+)/) || [])[1] || '';

  let ws = null;
  let pc = null;
  let iceServers = [];
  let pendingIce = [];
  let retry = 0;
  let hasFrames = false;
  let everPlayed = false;

  // 涓户妯″紡锛圱CP 浼犲浘锛?  let relayMode = false;
  let frameMime = 'image/jpeg';
  let decoding = false;
  let frameCount = 0;
  let relayBytes = 0;
  let relayFps = 0;
  let relayKbps = 0;

  // H.264 涓户
  let h264Mode = false;
  let decoder = null;
  let nackSent = false;

  const UA = navigator.userAgent;
  const IN_APP = /MicroMessenger|QQ\/|Weibo|UCBrowser|Quark|BaiduHD|baiduboxapp|AlipayClient|DingTalk/i.test(UA);

  // 绾?HTTP 鎵撳紑鏃舵病鏈夊畨鍏ㄤ笂涓嬫枃锛學ebRTC 鐢ㄤ笉浜?鈫?鍙蛋涓户
  const SECURE = window.isSecureContext && typeof RTCPeerConnection !== 'undefined';
  const h = location.hostname;
  const LAN = /^127\./.test(h) || /^192\.168\./.test(h) || /^10\./.test(h) ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(h) || h === 'localhost';
  const RELAY_ONLY = !SECURE || new URLSearchParams(location.search).get('relay') === '1';

  /* ---------------------------------------------------------------- 鐘舵€佹彁绀?*/

  let ovAction = '';

  function showOverlay(title, text, opts = {}) {
    overlay.classList.remove('hide');
    ovTitle.textContent = title;
    ovText.textContent = text || '';
    spin.style.display = opts.spin ? 'block' : 'none';
    if (opts.button) {
      ovBtn.hidden = false;
      ovBtn.textContent = opts.button;
      ovAction = opts.action || 'reload';
    } else {
      ovBtn.hidden = true;
      ovAction = '';
    }
  }
  function hideOverlay() { overlay.classList.add('hide'); }

  ovBtn.onclick = () => {
    if (ovAction === 'play') {
      tapShown = false;
      video.play().then(hideOverlay).catch(() => {});
    } else if (ovAction === 'relay') {
      wsSend({ type: 'want-relay', to: 'sender' });
      showOverlay('姝ｅ湪鍒囨崲涓户', '璇风◢鍊欌€?, { spin: true });
    } else {
      location.reload();
    }
  };

  if (IN_APP) {
    banner.hidden = false;
    banner.innerHTML = '褰撳墠鍦ㄥ簲鐢ㄥ唴娴忚鍣ㄦ墦寮€锛岀敾闈㈠彲鑳芥棤娉曟挱鏀俱€?b>鐐瑰彸涓婅銆屄仿仿枫€嶁啋 鍦ㄦ祻瑙堝櫒鎵撳紑</b>鍗冲彲姝ｅ父瑙傜湅銆?;
  }

  if (!token) {
    showOverlay('閾炬帴涓嶅畬鏁?, '璇蜂娇鐢ㄥ鏂瑰彂鏉ョ殑瀹屾暣閾炬帴锛堝甫 #t= 璁块棶鐮侊級銆?, {});
    return;
  }

  /* ---------------------------------------------------------------- 淇′护 */

  function connect() {
    const proto = location.protocol === 'https:' ? 'wss://' : 'ws://';
    const q = RELAY_ONLY ? '&relay=1' : '';
    ws = new WebSocket(`${proto}${location.host}/ws?role=viewer&token=${encodeURIComponent(token)}${q}`);
    ws.binaryType = 'arraybuffer';
    ws.onopen = () => { retry = 0; };
    ws.onmessage = (ev) => {
      if (ev.data instanceof ArrayBuffer) { onBinary(ev.data); return; }
      let m; try { m = JSON.parse(ev.data); } catch (_) { return; }
      handle(m);
    };
    ws.onclose = (ev) => {
      if (hasFrames && ev.code !== 4006) {
        // 鐢婚潰杩樺湪锛屽彧鏄俊浠ゆ柇浜嗭細鍚庡彴閲嶈繛锛屼笉寮逛换浣曚笢瑗?        setTimeout(connect, 2500);
        return;
      }
      if (ev.code === 4001) { showOverlay('閾炬帴宸插け鏁?, '璁块棶鐮佹瘡娆″惎鍔ㄩ兘浼氬彉锛岃鍚戝鏂归噸鏂拌閾炬帴銆?, {}); return; }
      if (ev.code === 4003) { showOverlay('瑙備紬宸叉弧', '璇风◢鍚庡啀璇曘€?, {}); return; }
      if (ev.code === 4006) { showOverlay('宸茶鏂紑', '瀵规柟鍦ㄦ搷浣滃彴涓柇寮€浜嗚繖鍙拌澶囥€?, {}); return; }
      if (!hasFrames) showOverlay('杩炴帴涓柇', '姝ｅ湪閲嶈繛鈥?, { spin: true });
      // 鐢婚潰杩樺湪灏变笉鎵撴壈鐢ㄦ埛锛屽彧鍦ㄥ悗鍙伴潤榛橀噸杩?      const delay = Math.min(5000, 800 * Math.pow(1.6, retry++));
      setTimeout(connect, delay);
    };
    ws.onerror = () => {};
  }

  function handle(m) {
    switch (m.type) {
      case 'welcome':
        iceServers = m.iceServers || [];
        if (!m.senderOnline) {
          showOverlay('绛夊緟瀵规柟', '瀵规柟杩樻病鏈夊紑濮嬪叡浜睆骞曘€?, { spin: true });
        } else if (!hasFrames) {
          showOverlay(RELAY_ONLY ? '姝ｅ湪杩炴帴锛堜腑缁э級' : '姝ｅ湪寤虹珛杩炴帴', '椹笂灏卞ソ鈥?, { spin: true });
        }
        break;
      case 'offer':
        if (RELAY_ONLY) break; // HTTP 鐜涓嬫病鏈?WebRTC锛岀瓑涓户鐢婚潰
        acceptOffer(m.sdp);
        break;
      case 'ice': {
        const c = fixCandidate(m.candidate);
        if (pc && pc.remoteDescription && pc.remoteDescription.type) pc.addIceCandidate(c).catch(() => {});
        else pendingIce.push(c);
        break;
      }
      case 'sender-gone':
      case 'bye':
        hasFrames = false;
        stopH264();
        teardown();
        showOverlay('瀵规柟宸插仠姝㈠叡浜?, '閲嶆柊寮€濮嬪悗浼氱户缁帹閫佺敾闈€?, { spin: true });
        break;
      case 'mode':
        if (m.mode === 'relay') {
          relayMode = true;
          if (m.transport === 'h264') {
            startH264(m);
          } else {
            h264Mode = false;
            stopH264();
            frameMime = m.mime || 'image/jpeg';
            video.hidden = true;
            canvas.hidden = false;
            teardown();
            showOverlay('姝ｅ湪鍒囨崲涓户', '閫愬抚鍥剧墖妯″紡锛屽抚鐜囦紭鍏堛€?, { spin: true });
          }
          startRelayWatch();
        }
        break;
      case 'relay-idle':
        showOverlay('瀵规柟杩樻病鏈夊紑濮嬪叡浜?, '璇疯瀵规柟鍦ㄧ數鑴戜笂鐐广€屽紑濮嬪叡浜€嶃€?, { spin: true });
        break;
    }
  }

  function teardown() {
    try { if (pc) pc.close(); } catch (_) {}
    pc = null;
    video.srcObject = null;
  }

  // 瀵规柟鐨勫€欓€夐噷濡傛灉鍑虹幇 abc.local锛坢DNS锛夛紝鐢ㄦ垜浠闂畠鏃剁敤鐨勫湴鍧€鏇挎崲鎺夈€?  // 杩欎釜鍦板潃涓€瀹氭槸瀵圭殑鈥斺€旈〉闈㈠氨鏄粠閭ｅ効鍔犺浇鐨勩€?  function fixCandidate(cand) {
    if (!cand) return cand;
    const host = location.hostname.replace(/^\[|\]$/g, '');
    const isIp = /^\d+\.\d+\.\d+\.\d+$/.test(host) || /:/.test(host);
    if (!isIp) return cand;
    const c = { ...cand };
    if (typeof c.candidate === 'string') {
      c.candidate = c.candidate.replace(/\b[a-z0-9-]+\.local\b/gi, host);
    }
    if (typeof c.address === 'string' && /\.local$/i.test(c.address)) c.address = host;
    return c;
  }

  function wsSend(o) {
    if (ws && ws.readyState === 1) ws.send(JSON.stringify(o));
  }

  /* ---------------------------------------------------------------- 鎾斁 */

  function tryPlay() {
    const p = video.play();
    if (p && p.catch) {
      p.then(() => { everPlayed = true; }).catch(() => {
        if (everPlayed) return;
        tapShown = true;
        showOverlay('闇€瑕佺偣涓€涓嬫墠鑳芥挱鏀?, '娴忚鍣ㄧ殑鑷姩鎾斁闄愬埗銆?, { button: '鐐瑰嚮鎾斁', action: 'play' });
      });
    }
  }

  let relayWatch = null;
  function startRelayWatch() {
    if (relayWatch) clearTimeout(relayWatch);
    relayWatch = setTimeout(() => {
      if (hasFrames) return;
      showOverlay(
        '绛変笉鍒扮敾闈?,
        '瀵规柟閭ｈ竟鍙兘娌℃湁鍦ㄥ叡浜紝鎴栬€呭叡浜敤鐨勭獥鍙ｈ鏈€灏忓寲浜嗐€俓n璇峰鏂圭‘璁わ細鈶?鐐逛簡銆屽紑濮嬪叡浜€嶁憽 閭ｄ釜绐楀彛娌℃湁琚渶灏忓寲 / 琚埆鐨勭獥鍙ｅ畬鍏ㄦ尅浣忋€?,
        { button: '閲嶆柊杩炴帴' }
      );
    }, 6000);
  }

  function onFrameReady() {
    hasFrames = true;
    tapShown = false;
    hideOverlay();
    showBar();
  }

  /* ---------------------------------------------------------------- RTC */

  async function acceptOffer(sdp) {
    teardown();
    pendingIce = [];
    pc = new RTCPeerConnection({ iceServers, bundlePolicy: 'max-bundle', rtcpMuxPolicy: 'require' });

    pc.onicecandidate = (e) => {
      if (e.candidate) wsSend({ type: 'ice', to: 'sender', candidate: e.candidate.toJSON() });
    };
    pc.onconnectionstatechange = () => {
      if (!pc) return;
      const st = pc.connectionState;
      if (st === 'connected') {
        if (hasFrames) hideOverlay();
        else startWatch();
      } else if (st === 'disconnected') {
        if (!hasFrames) showOverlay('缃戠粶涓嶇ǔ', '姝ｅ湪鎭㈠鈥?, { spin: true });
      } else if (st === 'failed') {
        showOverlay('杩炴帴澶辫触', '姝ｅ湪閲嶅缓鈥?, { spin: true });
        try { pc.restartIce(); } catch (_) {}
      }
    };
    pc.ontrack = (e) => {
      if (e.track.kind === 'audio') {
        const a = $('#a');
        a.srcObject = new MediaStream([e.track]);
        a.volume = 1;
        a.play().then(() => { $('#btnSound').hidden = true; }).catch(() => {
          $('#btnSound').hidden = false;
        });
        return;
      }
      const stream = e.streams[0] || new MediaStream([e.track]);
      video.srcObject = stream;
      try { video.muted = true; } catch (_) {}
      try {
        const recv = pc.getReceivers().find((r) => r.track === e.track);
        if (recv) recv.jitterBufferTarget = 20;
      } catch (_) {}
      e.track.onunmute = () => tryPlay();
      tryPlay();
      startWatch();
    };

    setTimeout(() => {
      if (pc && pc.connectionState !== 'connected' && !h264Mode && !hasFrames) {
        wsSend({ type: 'want-relay', to: 'sender' });
      }
    }, 8000);
    try {
      await pc.setRemoteDescription(sdp);
      for (const c of pendingIce.splice(0)) await pc.addIceCandidate(c).catch(() => {});
      const answer = await pc.createAnswer();
      await pc.setLocalDescription(answer);
      wsSend({ type: 'answer', to: 'sender', sdp: pc.localDescription });
    } catch (err) {
      showOverlay('鍗忓晢澶辫触', String(err && err.message || err), {});
    }
  }

  let diagTries = 0;
  let watchTimer = null;
  let tapShown = false;

  async function readStats() {
    const out = { bytes: 0, fps: 0, codec: '', pair: '', ice: pc ? pc.iceConnectionState : 'closed' };
    if (!pc) return out;
    try {
      const r = await pc.getStats();
      const codecs = new Map();
      r.forEach((x) => { if (x.type === 'codec') codecs.set(x.id, x.mimeType || ''); });
      r.forEach((x) => {
        if (x.type === 'inbound-rtp' && x.kind === 'video') {
          out.bytes = x.bytesReceived || 0;
          out.fps = x.framesPerSecond || 0;
          out.codec = (codecs.get(x.codecId) || '').replace('video/', '').toUpperCase();
        }
        if (x.type === 'candidate-pair' && (x.state === 'succeeded' || x.nominated)) {
          const remote = r.get(x.remoteCandidateId);
          if (remote) out.pair = remote.candidateType + '/' + (remote.protocol || '');
        }
      });
    } catch (_) {}
    return out;
  }

  function startWatch() {
    if (watchTimer) return;
    const t0 = Date.now();
    watchTimer = setInterval(async () => {
      if (!pc) { clearInterval(watchTimer); watchTimer = null; return; }
      if (hasFrames) { clearInterval(watchTimer); watchTimer = null; return; }
      const s = await readStats();
      const dt = Date.now() - t0;
      const line = `ICE ${s.ice}${s.pair ? ' 路 ' + s.pair : ''} 路 ${s.codec || '鏈崗鍟嗙紪鐮?} 路 鏀跺埌 ${s.bytes} 瀛楄妭`;

      if (s.ice === 'failed') { clearInterval(watchTimer); watchTimer = null; verdict(s, line); return; }
      if (dt > 20000) { clearInterval(watchTimer); watchTimer = null; verdict(s, line); return; }
      if (s.ice === 'connected' && s.bytes > 0 && dt > 14000) {
        clearInterval(watchTimer); watchTimer = null; verdict(s, line); return;
      }
      if (tapShown) return;
      if (s.ice === 'connected' && s.bytes > 0) {
        showOverlay('宸茶繛涓婏紝绛夌敾闈?, line, { spin: true });
      } else {
        showOverlay('姝ｅ湪鎵撴礊杩炴帴', line, { spin: true });
      }
    }, 900);
  }

  function verdict(s, line) {
    if (s.ice === 'connected' && s.bytes > 0) {
      showOverlay('鏀跺埌鏁版嵁浣嗚В涓嶅嚭鐢婚潰', line + '\n\n鎵嬫満瑙ｄ笉浜嗚繖绉嶇紪鐮併€傝瀵规柟鍦ㄦ搷浣滃彴鎶娿€岀紪鐮併€嶆敼鎴?VP8 鍚庨噸鏂板叡浜€?, { button: '閲嶆柊杩炴帴', action: 'reload' });
    } else if (s.ice === 'connected') {
      showOverlay('宸茶繛鎺ワ紝浣嗘病鏈夋暟鎹?, line + '\n\n瀵规柟鍙兘鍒氬垏鎹簡灞忓箷锛岀偣閲嶆柊杩炴帴璇曡瘯銆?, { button: '閲嶆柊杩炴帴', action: 'reload' });
    } else {
      showOverlay('杩炰笉涓婂鏂?, line + '\n\n鐩存帴璧扮綉缁滃惂锛氱偣涓嬮潰鐨勬寜閽垏鎹㈡垚涓户妯″紡锛岀敾璐ㄤ綆涓€鐐癸紝浣嗕竴瀹氳兘鐪嬪埌銆?, { button: '鏀圭敤涓户妯″紡', action: 'relay' });
    }
  }

  let bytesHasData = false;

  /* ---------------------------------------------------------------- H.264 */

  function onBinary(buf) {
    if (h264Mode) onH264Chunk(buf);
    else onFrame(buf);
  }

  async function startH264(m) {
    if (typeof VideoDecoder === 'undefined') { refuseH264(); return; }
    const codec = m.codec || 'avc1.42E01F';
    try {
      const sup = await VideoDecoder.isConfigSupported({ codec, optimizeForLatency: true });
      if (!sup || !sup.supported) throw new Error('unsupported');
    } catch (_) { refuseH264(); return; }

    stopH264();
    try {
      decoder = new VideoDecoder({
        output: (frame) => { drawVideoFrame(frame); frame.close(); },
        error: () => onDecodeError(),
      });
      decoder.configure({ codec, optimizeForLatency: true });
    } catch (_) { refuseH264(); return; }

    h264Mode = true;
    relayMode = true;
    video.hidden = true;
    canvas.hidden = false;
    if (canvas.width < 2) { canvas.width = m.w || 1280; canvas.height = m.h || 720; }
    showOverlay('姝ｅ湪杩炴帴涓户', 'H.264 鐩撮€氾紝鐢昏川鍜屽抚鐜囬兘淇濅綇浜嗐€?, { spin: true });
    wsSend({ type: 'keyframe', to: 'sender' }); // 鍏堣涓€涓叧閿抚
  }

  function refuseH264() {
    if (nackSent) return;
    nackSent = true;
    wsSend({ type: 'nack', to: 'sender' });
  }

  function stopH264() {
    h264Mode = false;
    if (decoder && decoder.state !== 'closed') { try { decoder.close(); } catch (_) {} }
    decoder = null;
  }

  function onDecodeError() {
    stopH264();
    refuseH264();
    showOverlay('瑙ｇ爜鍑洪敊', '姝ｅ湪璁╁鏂归噸鍙戝叧閿抚鈥?, { spin: true });
    setTimeout(() => { if (!h264Mode) wsSend({ type: 'keyframe', to: 'sender' }); }, 600);
  }

  function onH264Chunk(buf) {
    if (!decoder || decoder.state !== 'configured') return;
    const u8 = new Uint8Array(buf);
    if (u8.length < 10) return;
    const dv = new DataView(buf);
    const key = (u8[0] & 1) === 1;
    const ts = dv.getUint32(1, true);
    const len = dv.getUint32(5, true);
    if (9 + len > u8.length) return;
    relayBytes += u8.length;
    if (!key && decoder.decodeQueueSize > 10) return; // 绉帇灏变涪闈炲叧閿抚
    try {
      decoder.decode(new EncodedVideoChunk({ type: key ? 'key' : 'delta', timestamp: ts, data: u8.subarray(9, 9 + len) }));
    } catch (_) {
      onDecodeError();
    }
  }

  function drawVideoFrame(frame) {
    const w = frame.displayWidth || frame.codedWidth;
    const h = frame.displayHeight || frame.codedHeight;
    if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
    try { ctx2d.drawImage(frame, 0, 0); } catch (_) {}
    frameCount++;
    if (!hasFrames) { hasFrames = true; hideOverlay(); showBar(); }
  }

  /* ---------------------------------------------------------------- 涓户 */

  async function onFrame(buf) {
    if (decoding) return; // 涓婁竴甯ц繕娌＄敾瀹岋紝涓㈡帀杩欎竴甯э紝涓嶆帓闃?    decoding = true;
    relayBytes += buf.byteLength;
    try {
      const blob = new Blob([buf], { type: frameMime });
      let w = 0;
      let h = 0;
      if (window.createImageBitmap) {
        const bmp = await createImageBitmap(blob);
        w = bmp.width;
        h = bmp.height;
        if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
        ctx2d.drawImage(bmp, 0, 0);
        if (bmp.close) bmp.close();
      } else {
        const url = URL.createObjectURL(blob);
        const img = await new Promise((resolve, reject) => {
          const im = new Image();
          im.onload = () => resolve(im);
          im.onerror = reject;
          im.src = url;
        });
        w = img.naturalWidth;
        h = img.naturalHeight;
        if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
        ctx2d.drawImage(img, 0, 0);
        URL.revokeObjectURL(url);
      }
      frameCount++;
      if (!hasFrames) onFrameReady();
      else if (!overlay.classList.contains('hide')) hideOverlay();
    } catch (_) {
      /* 鍗曞抚澶辫触鏃犳墍璋?*/
    } finally {
      decoding = false;
    }
  }

  /* ---------------------------------------------------------------- 缂╂斁 */

  let zoom = 1;
  let panX = 0;
  let panY = 0;
  const pointers = new Map();
  let pinch = null;
  let dragMoved = 0;
  let lastTapAt = 0;

  function applyZoom() {
    const t = `translate3d(${panX}px, ${panY}px, 0) scale(${zoom})`;
    canvas.style.transform = t;
    video.style.transform = t;
  }

  function clampPan() {
    const minX = innerWidth * (1 - zoom);
    const minY = innerHeight * (1 - zoom);
    panX = Math.min(0, Math.max(minX, panX));
    panY = Math.min(0, Math.max(minY, panY));
  }

  function zoomAt(nz, px, py) {
    const next = Math.min(6, Math.max(1, nz));
    if (next === zoom) return;
    const k = next / zoom;
    panX = px - (px - panX) * k;
    panY = py - (py - panY) * k;
    zoom = next;
    clampPan();
    applyZoom();
  }

  function resetZoom() {
    zoom = 1;
    panX = 0;
    panY = 0;
    applyZoom();
  }

  stage.addEventListener('pointerdown', (e) => {
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    dragMoved = 0;
    if (pointers.size === 2) {
      const [a, b] = [...pointers.values()];
      pinch = { d: Math.hypot(a.x - b.x, a.y - b.y), zoom };
    }
  });

  stage.addEventListener('pointermove', (e) => {
    const p = pointers.get(e.pointerId);
    if (!p) return;
    const dx = e.clientX - p.x;
    const dy = e.clientY - p.y;
    p.x = e.clientX;
    p.y = e.clientY;

    if (pointers.size >= 2 && pinch) {
      const [a, b] = [...pointers.values()];
      const d = Math.hypot(a.x - b.x, a.y - b.y);
      if (pinch.d > 0) zoomAt(pinch.zoom * (d / pinch.d), (a.x + b.x) / 2, (a.y + b.y) / 2);
      dragMoved += Math.abs(dx) + Math.abs(dy);
      return;
    }
    if (zoom > 1) {
      panX += dx;
      panY += dy;
      dragMoved += Math.abs(dx) + Math.abs(dy);
      clampPan();
      applyZoom();
    }
  });

  function endPointer(e) {
    pointers.delete(e.pointerId);
    if (pointers.size < 2) pinch = null;
    if (e.type === 'pointerup' && dragMoved < 8 && pointers.size === 0) {
      const now = Date.now();
      if (now - lastTapAt < 300) {
        if (zoom > 1) resetZoom();
        else zoomAt(2.5, e.clientX, e.clientY);
        lastTapAt = 0;
      } else {
        lastTapAt = now;
      }
    }
  }
  stage.addEventListener('pointerup', endPointer);
  stage.addEventListener('pointercancel', endPointer);

  stage.addEventListener('wheel', (e) => {
    e.preventDefault();
    zoomAt(zoom * (e.deltaY < 0 ? 1.12 : 0.89), e.clientX, e.clientY);
  }, { passive: false });

  /* ---------------------------------------------------------------- UI */

  let barTimer = null;
  function showBar() {
    bar.classList.add('show');
    clearTimeout(barTimer);
    barTimer = setTimeout(() => bar.classList.remove('show'), 3200);
  }
  document.addEventListener('click', () => {
    if (dragMoved > 8) return; // 鎷栧姩/鍙屾寚缂╂斁鏃朵笉寮瑰伐鍏锋潯
    bar.classList.toggle('show');
    if (bar.classList.contains('show')) showBar();
  });

  qualitySel.onchange = () => {
    wsSend({ type: 'quality', to: 'sender', level: qualitySel.value });
  };

  // 灏忕珛缁橈細鐐逛竴涓嬭闂槸鍚﹂殣钘?  const mascot = document.querySelector('.mascot');
  const askBox = $('#mascotAsk');
  const MASCOT_KEY = 'plaincast_mascot_hidden';

  function applyMascot() {
    const hidden = localStorage.getItem(MASCOT_KEY) === '1';
    if (mascot) mascot.style.display = hidden ? 'none' : '';
    const b = $('#btnMascot');
    if (b) b.textContent = hidden ? '鏄剧ず灏忎汉' : '钘忚捣灏忎汉';
  }

  if (mascot) {
    mascot.addEventListener('click', (e) => {
      e.stopPropagation();
      if (pointers.size > 0) return;
      askBox.hidden = false;
      clearTimeout(window.__askTimer);
      window.__askTimer = setTimeout(() => { askBox.hidden = true; }, 6000);
    });
  }
  $('#mascotHide').onclick = (e) => {
    e.stopPropagation();
    localStorage.setItem(MASCOT_KEY, '1');
    askBox.hidden = true;
    applyMascot();
  };
  $('#mascotKeep').onclick = (e) => {
    e.stopPropagation();
    askBox.hidden = true;
  };

  $('#btnSound').onclick = async () => {
    const a = $('#a');
    if (!a.srcObject) return;
    try { await a.play(); $('#btnSound').hidden = true; } catch (_) {}
  };

  $('#btnReconnect').onclick = () => location.reload();

  $('#btnMascot').onclick = (e) => {
    e.stopPropagation();
    const hidden = localStorage.getItem(MASCOT_KEY) === '1';
    localStorage.setItem(MASCOT_KEY, hidden ? '0' : '1');
    applyMascot();
  };

  $('#btnRelay').onclick = () => {
    if (relayMode) return;
    wsSend({ type: 'want-relay', to: 'sender' });
    showOverlay('姝ｅ湪鍒囨崲涓户', '鐢昏川浼氫綆涓€鐐癸紝浣嗙綉缁滃樊涔熻兘鐪嬨€?, { spin: true });
  };

  $('#btnFull').onclick = () => {
    const el = document.documentElement;
    if (!document.fullscreenElement && !document.webkitFullscreenElement) {
      (el.requestFullscreen ? el.requestFullscreen() : el.webkitRequestFullscreen && el.webkitRequestFullscreen());
    } else {
      (document.exitFullscreen ? document.exitFullscreen() : document.webkitExitFullscreen && document.webkitExitFullscreen());
    }
  };

  let fit = true;
  $('#btnFit').onclick = () => {
    fit = !fit;
    video.style.objectFit = fit ? 'contain' : 'cover';
    canvas.style.objectFit = fit ? 'contain' : 'cover';
    $('#btnFit').textContent = fit ? '濉厖' : '閫傚簲';
  };

  let hudOn = false;
  $('#btnHud').onclick = () => {
    hudOn = !hudOn;
    hud.classList.toggle('show', hudOn);
    badge.classList.toggle('show', hudOn);
  };

  video.addEventListener('loadedmetadata', () => { if (video.videoWidth > 0) onFrameReady(); });
  video.addEventListener('playing', () => { everPlayed = true; if (video.videoWidth > 0) onFrameReady(); });

  /* ---------------------------------------------------------------- 缁熻 */

  let last = { t: 0, bytes: 0 };
  let lastCount = 0;
  async function tick() {
    if (relayMode) {
      const now = performance.now();
      const dt = (now - last.t) / 1000;
      if (last.t && dt > 0.2) {
        relayFps = Math.round((frameCount - lastCount) / dt);
        relayKbps = Math.max(0, (relayBytes - last.bytes) * 8 / dt / 1000);
      }
      last = { t: now, bytes: relayBytes };
      lastCount = frameCount;
      badge.textContent = `${(relayKbps / 1000).toFixed(1)}Mbps`;
      hud.textContent =
        `${canvas.width}x${canvas.height} @ ${relayFps}fps   ${(relayKbps / 1000).toFixed(2)} Mbps   缂╂斁 ${zoom.toFixed(1)}x\n` +
        (h264Mode ? 'H.264 涓户锛堣蛋 TCP锛? : '閫愬抚鍥剧墖涓户');
      return;
    }
    if (!pc || pc.connectionState !== 'connected') { badge.textContent = '鏈繛鎺?; return; }
    let r; try { r = await pc.getStats(); } catch (_) { return; }
    let fps = 0, w = 0, h = 0, bytes = 0, loss = 0, jitter = 0, rtt = 0, codec = '';
    let inbound = null, pair = null;
    const codecs = new Map();
    r.forEach((x) => { if (x.type === 'codec') codecs.set(x.id, x.mimeType || ''); });
    r.forEach((x) => {
      if (x.type === 'inbound-rtp' && x.kind === 'video') inbound = x;
      if (x.type === 'candidate-pair' && (x.state === 'succeeded' || x.nominated)) pair = x;
    });
    if (inbound) {
      fps = Math.round(inbound.framesPerSecond || 0);
      w = inbound.frameWidth || 0;
      h = inbound.frameHeight || 0;
      bytes = inbound.bytesReceived || 0;
      loss = inbound.packetsLost || 0;
      jitter = inbound.jitter || 0;
      codec = (codecs.get(inbound.codecId) || '').replace('video/', '').toUpperCase();
    }
    if (pair && pair.currentRoundTripTime) rtt = pair.currentRoundTripTime * 1000;
    if (bytes > 0) bytesHasData = true;

    const now = performance.now();
    let kbps = 0;
    if (last.t && bytes >= last.bytes) kbps = (bytes - last.bytes) * 8 / ((now - last.t) / 1000) / 1000;
    last = { t: now, bytes };

    badge.textContent = `${(kbps / 1000).toFixed(1)}Mbps`;
    hud.textContent =
      `${w}x${h} @ ${fps}fps   ${(kbps / 1000).toFixed(2)} Mbps   ${codec}\n` +
      `寤惰繜 ${rtt.toFixed(0)}ms   涓㈠寘 ${loss}   鎶栧姩 ${(jitter * 1000).toFixed(0)}ms\n` +
      `妗ｄ綅 ${qualitySel.options[qualitySel.selectedIndex].text}   鐘舵€?${pc.iceConnectionState}`;
  }
  setInterval(tick, 1000);

  document.addEventListener('visibilitychange', () => {
    if (document.hidden) return;
    if (video.srcObject) tryPlay();
    // 鍒囧洖鍓嶅彴鍚?4 绉掔敾闈㈣繕娌″姩锛岃鏄庤繛鎺ュ凡缁忓簾浜嗭紝鐩存帴閲嶈浇
    const before = frameCount;
    setTimeout(() => {
      if (!document.hidden && frameCount === before) location.reload();
    }, 4000);
  });

  window.__sh = {
    get pc() { return pc; },
    get video() { return video; },
    get ws() { return ws; },
    get relay() { return relayMode; },
    get h264() { return h264Mode; },
    get frames() { return frameCount; },
    get canvas() { return canvas; },
  };

  applyMascot();
  showOverlay('姝ｅ湪杩炴帴', '璇风◢鍊欌€?, { spin: true });
  connect();
})();
