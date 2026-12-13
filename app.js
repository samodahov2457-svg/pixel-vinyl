let playlist = [];
let currentIndex = -1;
let isPlaying = false;
let discAngle = 0;
let armAngle = 0;
let ytPlayer = null;
let ytReady = false;
let audioCtx = null;
let analyser = null;
let dataArray = null;
let bassFilter = null;
let trebleFilter = null;
let crackleOn = false;
let crackleNode = null;
const dsp = { bass: 0, treble: 0, speed: 1.0 };

const audioPlayer = document.getElementById('audio-player');
const titleEl = document.getElementById('track-title');
const statusText = document.getElementById('status-text');
const statusLed = document.getElementById('status-led');
const playlistEl = document.getElementById('playlist');
const ytInput = document.getElementById('yt-input');
const fileInput = document.getElementById('file-input');
const sheet = document.getElementById('bottom-sheet');
const backdrop = document.getElementById('backdrop');
const vCanvas = document.getElementById('vinyl-canvas');
const vCtx = vCanvas.getContext('2d');
const eqCanvas = document.getElementById('eq-canvas');
const eqCtx = eqCanvas.getContext('2d');

audioPlayer.volume = 0.85;
const particles = Array.from({ length: 12 }, () => ({
    x: 40 + Math.random() * 180, y: 15 + Math.random() * 85,
    sp: 0.12 + Math.random() * 0.25, c: Math.random() > 0.5 ? '#80ed99' : '#ff4d6d'
}));

function buzz(ms = 16) { if (navigator.vibrate) navigator.vibrate(ms); }

// --- ЗВУКОВОЙ ДВИЖОК (BASS / TREBLE / EQ / CRACKLE) ---
function initWebAudio() {
    if (audioCtx) return;
    const AudioContext = window.AudioContext || window.webkitAudioContext;
    audioCtx = new AudioContext();
    bassFilter = audioCtx.createBiquadFilter();
    bassFilter.type = 'lowshelf';
    bassFilter.frequency.value = 180;
    bassFilter.gain.value = dsp.bass;

    trebleFilter = audioCtx.createBiquadFilter();
    trebleFilter.type = 'highshelf';
    trebleFilter.frequency.value = 3200;
    trebleFilter.gain.value = dsp.treble;

    analyser = audioCtx.createAnalyser();
    analyser.fftSize = 32;
    dataArray = new Uint8Array(analyser.frequencyBinCount);

    try {
        const src = audioCtx.createMediaElementSource(audioPlayer);
        src.connect(bassFilter);
        bassFilter.connect(trebleFilter);
        trebleFilter.connect(analyser);
        analyser.connect(audioCtx.destination);
    } catch (e) {}
}

function toggleCrackle() {
    initWebAudio();
    if (audioCtx.state === 'suspended') audioCtx.resume();
    crackleOn = !crackleOn;
    const btn = document.getElementById('crackle-btn');
    btn.textContent = crackleOn ? 'CRACKLE: ON' : 'CRACKLE: OFF';
    btn.classList.toggle('active', crackleOn);
    buzz(22);
    if (crackleOn) {
        const size = audioCtx.sampleRate * 2;
        const buf = audioCtx.createBuffer(1, size, audioCtx.sampleRate);
        const data = buf.getChannelData(0);
        for (let i = 0; i < size; i++) {
            data[i] = Math.random() > 0.996 ? (Math.random() * 2 - 1) * 0.25 : (Math.random() * 2 - 1) * 0.008;
        }
        crackleNode = audioCtx.createBufferSource();
        crackleNode.buffer = buf;
        crackleNode.loop = true;
        crackleNode.connect(audioCtx.destination);
        crackleNode.start();
    } else if (crackleNode) {
        crackleNode.stop();
        crackleNode = null;
    }
}
document.getElementById('crackle-btn').addEventListener('click', toggleCrackle);

// --- КРУТИЛКИ ЗВУКА (СВАЙП ВВЕРХ/ВНИЗ И ДВОЙНОЙ ТАП ДЛЯ СБРОСА) ---
function updateKnobVisual(type) {
    const el = document.getElementById(`knob-${type}`);
    const valEl = document.getElementById(`val-${type}`);
    let deg = 0;
    if (type === 'bass' || type === 'treble') {
        deg = (dsp[type] / 14) * 130;
        valEl.textContent = `${dsp[type] > 0 ? '+' : ''}${dsp[type]} dB`;
        if (type === 'bass' && bassFilter) bassFilter.gain.value = dsp.bass;
        if (type === 'treble' && trebleFilter) trebleFilter.gain.value = dsp.treble;
    } else if (type === 'speed') {
        deg = ((dsp.speed - 1.0) / 0.25) * 130;
        valEl.textContent = `${dsp.speed.toFixed(2)}x`;
        audioPlayer.playbackRate = dsp.speed;
        if (ytReady && ytPlayer.setPlaybackRate) ytPlayer.setPlaybackRate(dsp.speed);
    }
    el.style.transform = `rotate(${deg}deg)`;
}

document.querySelectorAll('.knob-unit').forEach(unit => {
    const type = unit.dataset.knob;
    let startY = null;
    let lastTap = 0;

    unit.addEventListener('touchstart', (e) => {
        initWebAudio();
        startY = e.touches[0].clientY;
        const now = Date.now();
        if (now - lastTap < 300) {
            dsp[type] = type === 'speed' ? 1.0 : 0;
            updateKnobVisual(type);
            buzz(25);
        }
        lastTap = now;
    });

    unit.addEventListener('touchmove', (e) => {
        if (startY === null) return;
        const dy = startY - e.touches[0].clientY;
        if (Math.abs(dy) >= 10) {
            const step = dy > 0 ? 1 : -1;
            if (type === 'bass' || type === 'treble') {
                dsp[type] = Math.max(-10, Math.min(14, dsp[type] + step * 2));
            } else if (type === 'speed') {
                dsp.speed = Math.max(0.75, Math.min(1.25, Math.round((dsp.speed + step * 0.05) * 100) / 100));
            }
            updateKnobVisual(type);
            buzz(10);
            startY = e.touches[0].clientY;
        }
    });
});
// --- YOUTUBE И ПЛЕЙЛИСТЫ ---
function parseYouTubeUrl(url) {
    const listMatch = url.match(/[?&]list=([^#\&\?]+)/);
    const vidMatch = url.match(/(?:youtube\.com\/(?:[^\/]+\/.+\/|(?:v|e(?:mbed)?)\/|.*[?&]v=)|youtu\.be\/)([^"&?\/\s]{11})/);
    if (listMatch && (!vidMatch || url.includes('/playlist'))) {
        return { kind: 'YT_LIST', id: listMatch[1] };
    }
    if (vidMatch) return { kind: 'YT', id: vidMatch[1], listId: listMatch ? listMatch[1] : null };
    return null;
}

function onYouTubeIframeAPIReady() {
    ytPlayer = new YT.Player('yt-player', {
        height: '10', width: '10',
        playerVars: { 'autoplay': 0, 'controls': 0, 'playsinline': 1 },
        events: {
            'onReady': () => { ytReady = true; ytPlayer.setVolume(85); },
            'onStateChange': (e) => {
                if (e.data === YT.PlayerState.ENDED) {
                    if (playlist[currentIndex]?.type !== 'YT_LIST') playNext();
                } else if (e.data === YT.PlayerState.PLAYING) {
                    setPlayState(true);
                    ytPlayer.setPlaybackRate(dsp.speed);
                    const data = ytPlayer.getVideoData();
                    if (data && data.title && playlist[currentIndex]) {
                        const prefix = playlist[currentIndex].type === 'YT_LIST' ? '[LIST] ' : '';
                        titleEl.textContent = prefix + data.title;
                        if (playlist[currentIndex].type === 'YT') {
                            playlist[currentIndex].title = data.title;
                            renderPlaylist();
                        }
                        updateMediaSession(data.title);
                    }
                } else if (e.data === YT.PlayerState.PAUSED) setPlayState(false);
            }
        }
    });
}

// --- ПИКСЕЛЬНАЯ ОТРИСОВКА ---
function px(x, y, c) { vCtx.fillStyle = c; vCtx.fillRect(Math.round(x), Math.round(y), 1, 1); }
function pxLine(x0, y0, x1, y1, c) {
    x0 = Math.round(x0); y0 = Math.round(y0); x1 = Math.round(x1); y1 = Math.round(y1);
    const dx = Math.abs(x1 - x0), sx = x0 < x1 ? 1 : -1;
    const dy = -Math.abs(y1 - y0), sy = y0 < y1 ? 1 : -1;
    let err = dx + dy;
    while (true) {
        px(x0, y0, c);
        if (x0 === x1 && y0 === y1) break;
        const e2 = 2 * err;
        if (e2 >= dy) { err += dy; x0 += sx; }
        if (e2 <= dx) { err += dx; y0 += sy; }
    }
}
function pxPoly(pts, fill, stroke) {
    vCtx.fillStyle = fill;
    vCtx.beginPath();
    vCtx.moveTo(pts[0][0], pts[0][1]);
    for (let i = 1; i < pts.length; i++) vCtx.lineTo(pts[i][0], pts[i][1]);
    vCtx.closePath();
    vCtx.fill();
    if (stroke) {
        for (let i = 0; i < pts.length; i++) {
            const n = pts[(i + 1) % pts.length];
            pxLine(pts[i][0], pts[i][1], n[0], n[1], stroke);
        }
    }
}
function pxOval(cx, cy, rx, ry, fill, stroke) {
    for (let y = -ry; y <= ry; y++) {
        for (let x = -rx; x <= rx; x++) {
            const v = (x * x) / (rx * rx) + (y * y) / (ry * ry);
            if (v <= 1.0) {
                if (stroke && v > 0.86) px(cx + x, cy + y, stroke);
                else if (fill) px(cx + x, cy + y, fill);
            }
        }
    }
}
function drawTurntable() {
    vCtx.clearRect(0, 0, vCanvas.width, vCanvas.height);

    // Монохромные пиксельные пылинки в воздухе
    particles.forEach(p => {
        if (isPlaying) { p.y -= p.sp * dsp.speed; if (p.y < 10) p.y = 110; }
        px(p.x, p.y, isPlaying ? '#71717a' : '#18181b');
    });

    // Изометрический корпус проигрывателя (чистый черный залив + белый пиксельный контур)
    const topF = [[68, 62], [122, 30], [192, 52], [138, 84]];
    const frontF = [[68, 62], [138, 84], [138, 120], [68, 98]];
    const rightF = [[138, 84], [192, 52], [192, 88], [138, 120]];

    pxPoly(frontF, '#000000', '#ffffff');
    pxPoly(rightF, '#000000', '#ffffff');
    pxPoly(topF, '#000000', '#ffffff');

    // Крутилка громкости спереди (белый контур)
    pxOval(88, 87, 8, 9, '#000000', '#ffffff');
    const vAng = (audioPlayer.volume * 4.5) - 2.2;
    pxLine(88, 87, 88 + Math.cos(vAng) * 5, 87 + Math.sin(vAng) * 6, '#ffffff');

    // Монохромный индикатор питания спереди
    vCtx.fillStyle = isPlaying ? '#ffffff' : '#27272a';
    vCtx.fillRect(108, 93, 4, 4);

    // Вентиляция на правой грани (белые штрихи)
    for (let i = 0; i < 5; i++) pxLine(152 + i * 7, 89 - i * 4, 152 + i * 7, 103 - i * 4, '#ffffff');

    // Виниловая пластинка (черная с белым контуром и серыми дорожками)
    const dx = 126, dy = 53;
    pxOval(dx, dy, 33, 18, '#000000', '#ffffff');
    pxOval(dx, dy, 25, 13, null, '#27272a');
    pxOval(dx, dy, 18, 9, null, '#18181b');

    // Вращающийся белый блик на пластинке
    pxLine(dx + Math.cos(discAngle) * 24, dy + Math.sin(discAngle) * 12, dx + Math.cos(discAngle) * 13, dy + Math.sin(discAngle) * 6, '#d4d4d8');

    // ЕДИНСТВЕННЫЙ ЦВЕТНОЙ АКЦЕНТ — мятное яблоко в центре пластинки!
    pxOval(dx, dy, 10, 5, '#80ed99', '#ffffff');
    px(dx, dy, '#000000');

    // Тонарм / игла (чистый белый контур)
    const pivX = 172, pivY = 46;
    pxOval(pivX, pivY, 5, 4, '#000000', '#ffffff');
    const tipX = 158 + (146 - 158) * armAngle;
    const tipY = 66 + (56 - 66) * armAngle;
    pxLine(pivX, pivY - 3, tipX, tipY - 3, '#ffffff');
    vCtx.fillStyle = '#ffffff';
    vCtx.fillRect(Math.round(tipX) - 2, Math.round(tipY) - 3, 4, 3);
}
function drawEqualizer() {
    eqCtx.clearRect(0, 0, eqCanvas.width, eqCanvas.height);
    const bars = 16, barW = 6, gap = 4;
    const isLocal = playlist[currentIndex] && !playlist[currentIndex].type.startsWith('YT');
    if (analyser && isPlaying && isLocal) analyser.getByteFrequencyData(dataArray);
    for (let i = 0; i < bars; i++) {
        let h = 2;
        if (isPlaying) {
            if (analyser && isLocal) h = Math.max(2, Math.round((dataArray[i % dataArray.length] / 255) * 20));
            else h = Math.max(2, Math.round((Math.sin(discAngle * 3 + i * 0.8) * 0.5 + 0.5) * 16 + Math.random() * 4));
        }
        eqCtx.fillStyle = h > 14 ? '#ff4d6d' : '#80ed99';
        eqCtx.fillRect(i * (barW + gap), 22 - h, barW, h);
    }
}
function loop() {
    if (isPlaying) {
        discAngle += 0.06 * dsp.speed;
        if (armAngle < 1) armAngle = Math.min(1, armAngle + 0.06);
    } else if (armAngle > 0) {
        armAngle = Math.max(0, armAngle - 0.06);
    }
    drawTurntable();
    drawEqualizer();
    requestAnimationFrame(loop);
}
requestAnimationFrame(loop);

let touchY = null;
vCanvas.addEventListener('touchstart', (e) => { touchY = e.touches[0].clientY; });
vCanvas.addEventListener('touchmove', (e) => {
    if (touchY === null) return;
    const dy = touchY - e.touches[0].clientY;
    if (Math.abs(dy) > 14) {
        const delta = dy > 0 ? 0.1 : -0.1;
        audioPlayer.volume = Math.max(0, Math.min(1, Math.round((audioPlayer.volume + delta) * 10) / 10));
        if (ytReady && ytPlayer.setVolume) ytPlayer.setVolume(audioPlayer.volume * 100);
        titleEl.textContent = `VOLUME: ${Math.round(audioPlayer.volume * 100)}%`;
        touchY = e.touches[0].clientY;
        buzz(10);
    }
});
vCanvas.addEventListener('touchend', () => {
    if (currentIndex !== -1) setTimeout(() => { titleEl.textContent = playlist[currentIndex].title; }, 900);
});
vCanvas.addEventListener('click', () => { buzz(20); togglePlayPause(); });

function openSheet() { buzz(15); sheet.classList.remove('hidden'); backdrop.classList.remove('hidden'); }
function closeSheet() { buzz(15); sheet.classList.add('hidden'); backdrop.classList.add('hidden'); }
document.getElementById('open-sheet-btn').addEventListener('click', openSheet);
document.getElementById('close-sheet-btn').addEventListener('click', closeSheet);
backdrop.addEventListener('click', closeSheet);

document.getElementById('add-yt-btn').addEventListener('click', () => {
    buzz(20);
    const parsed = parseYouTubeUrl(ytInput.value.trim());
    if (!parsed) { titleEl.textContent = 'INVALID YOUTUBE / PLAYLIST LINK'; return; }
    if (parsed.kind === 'YT_LIST') {
        playlist.push({ type: 'YT_LIST', id: parsed.id, title: `YouTube Playlist (${parsed.id.slice(0, 8)}...)` });
    } else {
        playlist.push({ type: 'YT', id: parsed.id, title: `YouTube (${parsed.id})` });
    }
    ytInput.value = '';
    renderPlaylist();
    if (currentIndex === -1) { playTrack(0); closeSheet(); }
});

document.getElementById('file-btn').addEventListener('click', () => { buzz(15); fileInput.click(); });
fileInput.addEventListener('change', (e) => {
    Array.from(e.target.files).forEach(file => {
        const ext = (file.name.match(/\.([^/.]+)$/)?.[1] || 'FILE').toUpperCase();
        playlist.push({ type: ext, src: URL.createObjectURL(file), title: file.name.replace(/\.[^/.]+$/, "") });
    });
    fileInput.value = '';
    renderPlaylist();
    if (currentIndex === -1 && playlist.length > 0) { playTrack(0); closeSheet(); }
});

function setPlayState(playing) {
    isPlaying = playing;
    statusText.textContent = playing ? 'PLAYING' : 'PAUSED';
    statusLed.classList.toggle('on', playing);
}
function updateMediaSession(title) {
    if ('mediaSession' in navigator) {
        navigator.mediaSession.metadata = new MediaMetadata({ title: title, artist: "DINER VINYL '64" });
        navigator.mediaSession.setActionHandler('play', togglePlayPause);
        navigator.mediaSession.setActionHandler('pause', togglePlayPause);
        navigator.mediaSession.setActionHandler('previoustrack', playPrev);
        navigator.mediaSession.setActionHandler('nexttrack', playNext);
    }
}
function playTrack(index) {
    if (index < 0 || index >= playlist.length) return;
    initWebAudio();
    if (audioCtx && audioCtx.state === 'suspended') audioCtx.resume();
    currentIndex = index;
    const track = playlist[index];
    titleEl.textContent = track.title;
    updateMediaSession(track.title);
    renderPlaylist();
    audioPlayer.pause();
    if (ytReady && ytPlayer.stopVideo) ytPlayer.stopVideo();
    if (track.type === 'YT_LIST' && ytReady) {
        ytPlayer.loadPlaylist({ list: track.id, listType: 'playlist', index: 0 });
    } else if (track.type === 'YT' && ytReady) {
        ytPlayer.loadVideoById(track.id);
    } else {
        audioPlayer.src = track.src;
        audioPlayer.playbackRate = dsp.speed;
        audioPlayer.play().then(() => setPlayState(true));
    }
}
function togglePlayPause() {
    if (currentIndex === -1) {
        if (playlist.length > 0) playTrack(0);
        else openSheet();
        return;
    }
    const track = playlist[currentIndex];
    if (track.type.startsWith('YT') && ytReady) {
        if (isPlaying) ytPlayer.pauseVideo();
        else ytPlayer.playVideo();
    } else {
        if (audioPlayer.paused) { audioPlayer.play(); setPlayState(true); }
        else { audioPlayer.pause(); setPlayState(false); }
    }
}
function playNext() {
    buzz(20);
    if (playlist.length === 0) return;
    if (playlist[currentIndex]?.type === 'YT_LIST' && ytReady) {
        const list = ytPlayer.getPlaylist();
        if (list && ytPlayer.getPlaylistIndex() < list.length - 1) { ytPlayer.nextVideo(); return; }
    }
    playTrack((currentIndex + 1) % playlist.length);
}
function playPrev() {
    buzz(20);
    if (playlist.length === 0) return;
    if (playlist[currentIndex]?.type === 'YT_LIST' && ytReady && ytPlayer.getPlaylistIndex() > 0) {
        ytPlayer.previousVideo(); return;
    }
    playTrack((currentIndex - 1 + playlist.length) % playlist.length);
}
document.getElementById('play-btn').addEventListener('click', () => { buzz(25); togglePlayPause(); });
document.getElementById('next-btn').addEventListener('click', playNext);
document.getElementById('prev-btn').addEventListener('click', playPrev);
audioPlayer.addEventListener('ended', playNext);

function renderPlaylist() {
    playlistEl.innerHTML = '';
    playlist.forEach((track, idx) => {
        const li = document.createElement('li');
        li.className = idx === currentIndex ? 'active' : '';
        const span = document.createElement('span');
        const badge = track.type === 'YT_LIST' ? 'PLAYLIST' : track.type;
        span.textContent = `${idx + 1}. ${track.title} [${badge}]`;
        span.style.overflow = 'hidden'; span.style.textOverflow = 'ellipsis'; span.style.whiteSpace = 'nowrap';
        const del = document.createElement('span');
        del.className = 'del-btn'; del.textContent = '×';
        del.onclick = (e) => {
            e.stopPropagation(); buzz(15);
            if (!playlist[idx].type.startsWith('YT')) URL.revokeObjectURL(playlist[idx].src);
            playlist.splice(idx, 1);
            if (playlist.length === 0) {
                audioPlayer.pause(); if (ytReady) ytPlayer.stopVideo();
                currentIndex = -1; setPlayState(false); statusText.textContent = 'IDLE';
                titleEl.textContent = 'TAP [ ≡ ] TO LOAD VINYL OR PLAYLIST';
            } else if (idx === currentIndex) playTrack(idx % playlist.length);
            else if (idx < currentIndex) currentIndex--;
            renderPlaylist();
        };
        li.appendChild(span); li.appendChild(del);
        li.onclick = () => { buzz(20); playTrack(idx); closeSheet(); };
        playlistEl.appendChild(li);
    });
}
