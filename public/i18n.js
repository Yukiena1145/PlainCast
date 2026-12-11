/* PlainCast viewer — 界面语言（中文原文 → English） */
(function () {
  var ZH = (navigator.language || 'zh').toLowerCase().indexOf('zh') === 0;
  var MAP = [
    ['正在连接画面', 'Connecting'],
    ['正在打洞连接', 'Connecting (P2P)'],
    ['正在建立连接', 'Connecting'],
    ['正在连接（中继）', 'Connecting (relay)'],
    ['正在连接中继', 'Connecting (relay)'],
    ['正在切换中继', 'Switching to relay'],
    ['正在连接', 'Connecting'],
    ['已连上，等画面', 'Connected, waiting for frames'],
    ['等待对方', 'Waiting for host'],
    ['对方还没有开始共享屏幕。', 'The host has not started sharing yet.'],
    ['对方还没有开始共享', 'The host has not started sharing'],
    ['请让对方在电脑上点「开始共享」。', 'Ask the host to click Start sharing.'],
    ['连不上对方', 'Cannot reach the host'],
    ['已连接，但没有数据', 'Connected, no data'],
    ['收到数据但解不出画面', 'Data received, no picture'],
    ['解码出错', 'Decoder error'],
    ['正在让对方重发关键帧…', 'Requesting a keyframe…'],
    ['等不到画面', 'No picture yet'],
    ['连接中断', 'Connection lost'],
    ['连接失败', 'Connection failed'],
    ['正在重建…', 'Rebuilding…'],
    ['网络不稳', 'Network unstable'],
    ['正在恢复…', 'Recovering…'],
    ['对方已停止共享', 'The host stopped sharing'],
    ['重新开始后会继续推送画面。', 'Streaming resumes when the host shares again.'],
    ['已被断开', 'Disconnected by host'],
    ['对方在操作台中断开了这台设备。', 'The host disconnected this device.'],
    ['链接已失效', 'Link expired'],
    ['访问码每次启动都会变，请向对方重新要链接。', 'The access code changes every restart — ask the host for a new link.'],
    ['链接不完整', 'Incomplete link'],
    ['请使用对方发来的完整链接（带 #t= 访问码）。', 'Use the full link from the host (it carries #t=).'],
    ['观众已满', 'Room is full'],
    ['请稍后再试。', 'Please try again later.'],
    ['需要点一下才能播放', 'Tap to play'],
    ['浏览器的自动播放限制。', 'Browser autoplay restriction.'],
    ['点击播放', 'Tap to play'],
    ['点击开启声音', 'Enable sound'],
    ['重新连接', 'Reconnect'],
    ['改用中继模式', 'Use relay mode'],
    ['请稍候…', 'Please wait…'],
    ['马上就好…', 'Almost there…'],
    ['正在重连…', 'Reconnecting…'],
    ['画质会低一点，但网络差也能看。', 'Lower quality, still works on weak networks.'],
    ['逐帧图片模式，帧率优先。', 'Image relay, frame rate first.'],
    ['H.264 直通，画质和帧率都保住了。', 'H.264 passthrough — quality and frame rate preserved.'],
    ['手机解不了这种编码。让对方在操作台把「编码」改成 VP8 后重新共享。',
      'This device cannot decode the stream. Ask the host to switch the codec to VP8.'],
    ['对方可能刚切换了屏幕，点重新连接试试。', 'The host may have switched screens. Try reconnecting.'],
    ['直接走网络吧：点下面的按钮切换成中继模式，画质低一点，但一定能看到。',
      'Use relay mode: lower quality, but it always connects.'],
    ['对方那边可能没有在共享，或者共享用的窗口被最小化了。', 'The host may not be sharing, or the shared window is minimized.'],
    ['请对方确认：① 点了「开始共享」② 那个窗口没有被最小化 / 被别的窗口完全挡住。',
      'Ask the host to confirm: (1) sharing is started (2) the window is not minimized or fully covered.'],
    ['当前在应用内浏览器打开，画面可能无法播放。', 'Opened in an in-app browser; playback may fail.'],
    ['点右上角「···」→ 在浏览器打开', 'Tap ··· → open in browser'],
    ['即可正常观看。', ''],
    ['填充', 'Fill'],
    ['适应', 'Fit'],
    ['数据', 'Stats'],
    ['中继', 'Relay'],
    ['智能线路 开', 'Smart route ON'],
    ['智能线路 关', 'Smart route OFF'],
    ['正在尝试直连', 'Trying direct connection'],
    ['自动选择最优线路…', 'Picking the best route…'],
    ['藏起小人', 'Hide mascot'],
    ['显示小人', 'Show mascot'],
    ['重连', 'Reconnect'],
    ['全屏', 'Fullscreen'],
    ['自动（帧率优先）', 'Auto (fps first)'],
    ['原画', 'Native'],
    ['流畅 480p', 'Smooth 480p'],
    ['未协商编码', 'no codec'],
    ['收到', 'recv'],
    ['字节', 'bytes'],
    ['延迟', 'RTT'],
    ['丢包', 'lost'],
    ['抖动', 'jitter'],
    ['档位', 'Quality'],
    ['状态', 'State'],
    ['缩放', 'Zoom'],
    ['逐帧图片中继', 'Image relay'],
    ['H.264 中继（走 TCP）', 'H.264 relay (TCP)'],
    ['要把她藏起来吗？藏起来就不挡画面了。', 'Hide the mascot? She will stop covering the view.'],
    ['藏起来', 'Hide'],
    ['留着', 'Keep'],
    ['未连接', 'Not connected'],
    ['协商失败', 'Negotiation failed']
  ];

  function tr(s) {
    if (ZH || typeof s !== 'string' || !s) return s;
    var out = s;
    for (var i = 0; i < MAP.length; i++) {
      if (out.indexOf(MAP[i][0]) !== -1) out = out.split(MAP[i][0]).join(MAP[i][1]);
    }
    return out;
  }

  function localizeDom() {
    if (ZH) return;
    var walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT, null);
    var nodes = [];
    while (walker.nextNode()) nodes.push(walker.currentNode);
    for (var i = 0; i < nodes.length; i++) {
      var t = tr(nodes[i].nodeValue);
      if (t !== nodes[i].nodeValue) nodes[i].nodeValue = t;
    }
    var els = document.querySelectorAll('button, option');
    for (var j = 0; j < els.length; j++) {
      var e = tr(els[j].textContent);
      if (e !== els[j].textContent) els[j].textContent = e;
    }
  }

  window.PlainCastI18n = { tr: tr, zh: ZH, localize: localizeDom };
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', localizeDom);
  } else {
    localizeDom();
  }
})();
