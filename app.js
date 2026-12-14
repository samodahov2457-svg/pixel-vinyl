// Динамически загружаем YouTube API, чтобы ссылка не обрезалась
const ytScript = document.createElement('script');
ytScript.src = 'https://youtube.com';
document.head.appendChild(ytScript);

let playlist = [];
let currentIndex = -1;
let isPlaying = false;
let ytPlayer = null;
let ytReady = false;
let audioCtx = null;
let bassFilter = null;
let crackleNode = null;
let crackleOn = false;

const state = { vol: 85, bass: 0, speed: 1.0 };

const audioPlayer = document.getElementById('audio-player');
const vinylDisc = document.getElementById('vinyl-disc');
const tonearm = document.getElementById('tonearm');
const titleEl = document.getElementById('track-title');
const statusText = document.getElementById('status-text');
const recDot = document.getElementById('rec-dot');
const curTimeEl = document.getElementById('cur-time');
const durTimeEl = document.getElementById('dur-time');
const scrubber = document.getElementById('scrubber');
const scrubberFill = document.getElementById('scrubber-fill');
const scrubberThumb = document.getElementById('scrubber-thumb');
const playlistEl = document.getElementById('playlist');
const ytInput = document.getElementById('yt-input');
const fileInput = document.getElementById('file-input');
const drawer = document.getElementById('drawer');
const backdrop = document.getElementById('backdrop');

audioPlayer.volume = 0.85;
function buzz(ms = 14) { if (navigator.vibrate) navigator.vibrate(ms); }

function initAudio() {
    if (audioCtx) return;
    const AC = window.AudioContext || window.webkitAudioContext;
    audioCtx = new AC();
    bassFilter = audioCtx.createBiquadFilter();
    bassFilter.type = 'lowshelf';
    bassFilter.frequency.value = 115;
    bassFilter.gain.value = state.bass;
    try {
        const src = audioCtx.createMediaElementSource(audioPlayer);
        src.connect(bassFilter);
        bassFilter.connect(audioCtx.destination);
    } catch (e) {}
}

// Переключатель тёплого винилового треска
document.getElementById('crackle-toggle').addEventListener('click', () => {
    initAudio();
    if (audioCtx.state === 'suspended') audioCtx.resume();
    crackleOn = !crackleOn;
    const btn = document.getElementById('crackle-toggle');
    btn.textContent = crackleOn ? 'DUST: ON' : 'DUST: OFF';
    btn.classList.toggle('active', crackleOn);
    buzz(20);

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
});

// Сенсорные регуляторы (VOL, BASS, RATE) — свайп влево/вправо или вверх/вниз, двойной тап = сброс
function updateDsp(param) {
    if (param === 'vol') {
        document.getElementById('val-vol').textContent = `${state.vol}%`;
        document.getElementById('bar-vol').style.width = `${state.vol}%`;
        audioPlayer.volume = state.vol / 100;
        if (ytReady && ytPlayer.setVolume) ytPlayer.setVolume(state.vol);
    } else if (param === 'bass') {
        document.getElementById('val-bass').textContent = `${state.bass > 0 ? '+' : ''}${state.bass}dB`;
        document.getElementById('bar-bass').style.width = `${((state.bass + 12) / 32) * 100}%`;
        if (bassFilter) bassFilter.gain.value = state.bass;
    } else if (param === 'speed') {
        document.getElementById('val-speed').textContent = `${state.speed.toFixed(2)}x`;
        document.getElementById('bar-speed').style.width = `${((state.speed - 0.75) / 0.5) * 100}%`;
        audioPlayer.playbackRate = state.speed;
        vinylDisc.style.animationDuration = `${4 / state.speed}s`;
        if (ytReady && ytPlayer.setPlaybackRate) ytPlayer.setPlaybackRate(state.speed);
    }
}

document.querySelectorAll('.dsp-cell').forEach(cell => {
    const param = cell.dataset.param;
    let startX = null, lastTap = 0;

    cell.addEventListener('touchstart', (e) => {
        initAudio();
        if (audioCtx && audioCtx.state === 'suspended') audioCtx.resume();
        startX = e.touches[0].clientX;
        const now = Date.now();
        if (now - lastTap < 300) {
            if (param === 'vol') state.vol = 85;
            else if (param === 'bass') state.bass = 0;
            else if (param === 'speed') state.speed = 1.0;
            updateDsp(param);
            buzz(22);
        }
        lastTap = now;
    });

    cell.addEventListener('touchmove', (e) => {
        if (startX === null) return;
        const dx = e.touches[0].clientX - startX;
        if (Math.abs(dx) >= 8) {
            const dir = dx > 0 ? 1 : -1;
            if (param === 'vol') state.vol = Math.max(0, Math.min(100, state.vol + dir * 5));
            else if (param === 'bass') state.bass = Math.max(-12, Math.min(20, state.bass + dir * 2));
            else if (param === 'speed') state.speed = Math.max(0.75, Math.min(1.25, Math.round((state.speed + dir * 0.05) * 100) / 100));
            updateDsp(param);
            buzz(8);
            startX = e.touches[0].clientX;
        }
    });
});
window.onYouTubeIframeAPIReady = function() {
    ytPlayer = new YT.Player('yt-player', {
        height: '10', width: '10',
        playerVars: { 'autoplay': 0, 'controls': 0, 'playsinline': 1 },
        events: {
            'onReady': () => { ytReady = true; ytPlayer.setVolume(state.vol); },
            'onStateChange': (e) => {
                if (e.data === YT.PlayerState.ENDED && playlist[currentIndex]?.type !== 'YT_LIST') playNext();
                else if (e.data === YT.PlayerState.PLAYING) {
                    setPlayState(true);
                    ytPlayer.setPlaybackRate(state.speed);
                    const data = ytPlayer.getVideoData();
                    if (data && data.title && playlist[currentIndex]) {
                        titleEl.textContent = data.title;
                        if (playlist[currentIndex].type === 'YT') {
                            playlist[currentIndex].title = data.title;
                            renderPlaylist();
                        }
                    }
                } else if (e.data === YT.PlayerState.PAUSED) setPlayState(false);
            }
        }
    });
};

function parseYouTubeUrl(url) {
    const listMatch = url.match(/[?&]list=([^#\&\?]+)/);
    const vidMatch = url.match(/(?:youtube\.com\/(?:[^\/]+\/.+\/|(?:v|e(?:mbed)?)\/|.*[?&]v=)|youtu\.be\/)([^"&?\/\s]{11})/);
    if (listMatch && (!vidMatch || url.includes('/playlist'))) return { kind: 'YT_LIST', id: listMatch[1] };
    if (vidMatch) return { kind: 'YT', id: vidMatch[1] };
    return null;
}

function setPlayState(playing) {
    isPlaying = playing;
    vinylDisc.classList.toggle('spinning', playing);
    tonearm.classList.toggle('active', playing);
    recDot.classList.toggle('live', playing);
    statusText.textContent = playing ? 'PLAYING' : 'PAUSED';
    document.getElementById('icon-play').classList.toggle('hidden', playing);
    document.getElementById('icon-pause').classList.toggle('hidden', !playing);
}

function formatTime(sec) {
    if (!sec || isNaN(sec)) return '00:00';
    const m = Math.floor(sec / 60).toString().padStart(2, '0');
    const s = Math.floor(sec % 60).toString().padStart(2, '0');
    return `${m}:${s}`;
}

setInterval(() => {
    let cur = 0, dur = 0;
    const track = playlist[currentIndex];
    if (track) {
        if (track.type.startsWith('YT') && ytReady && ytPlayer.getCurrentTime) {
            cur = ytPlayer.getCurrentTime() || 0;
            dur = ytPlayer.getDuration() || 0;
        } else {
            cur = audioPlayer.currentTime || 0;
            dur = audioPlayer.duration || 0;
        }
    }
    if (dur > 0) {
        const pct = Math.min(100, (cur / dur) * 100);
        scrubberFill.style.width = `${pct}%`;
        scrubberThumb.style.left = `${pct}%`;
        curTimeEl.textContent = formatTime(cur);
        durTimeEl.textContent = formatTime(dur);
    }
}, 250);

scrubber.addEventListener('click', (e) => {
    const rect = scrubber.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    const track = playlist[currentIndex];
    if (!track) return;
    buzz(14);
    if (track.type.startsWith('YT') && ytReady && ytPlayer.getDuration) ytPlayer.seekTo(ratio * ytPlayer.getDuration(), true);
    else if (audioPlayer.duration) audioPlayer.currentTime = ratio * audioPlayer.duration;
});

function openDrawer() { buzz(12); drawer.classList.remove('hidden'); backdrop.classList.remove('hidden'); }
function closeDrawer() { buzz(12); drawer.classList.add('hidden'); backdrop.classList.add('hidden'); }
document.getElementById('open-sheet-btn').addEventListener('click', openDrawer);
document.getElementById('close-sheet-btn').addEventListener('click', closeDrawer);
backdrop.addEventListener('click', closeDrawer);

document.getElementById('add-yt-btn').addEventListener('click', () => {
    buzz(16);
    const parsed = parseYouTubeUrl(ytInput.value.trim());
    if (!parsed) { titleEl.textContent = 'Invalid YouTube Link'; return; }
    if (parsed.kind === 'YT_LIST') playlist.push({ type: 'YT_LIST', id: parsed.id, title: `Playlist (${parsed.id.slice(0, 8)})` });
    else playlist.push({ type: 'YT', id: parsed.id, title: `YouTube (${parsed.id})` });
    ytInput.value = '';
    renderPlaylist();
    if (currentIndex === -1) { playTrack(0); closeDrawer(); }
});

document.getElementById('file-btn').addEventListener('click', () => { buzz(12); fileInput.click(); });
fileInput.addEventListener('change', (e) => {
    Array.from(e.target.files).forEach(file => {
        const ext = (file.name.match(/\.([^/.]+)$/)?.[1] || 'FILE').toUpperCase();
        playlist.push({ type: ext, src: URL.createObjectURL(file), title: file.name.replace(/\.[^/.]+$/, "") });
    });
    fileInput.value = '';
    renderPlaylist();
    if (currentIndex === -1 && playlist.length > 0) { playTrack(0); closeDrawer(); }
});

function playTrack(index) {
    if (index < 0 || index >= playlist.length) return;
    initAudio();
    if (audioCtx && audioCtx.state === 'suspended') audioCtx.resume();
    currentIndex = index;
    const track = playlist[index];
    titleEl.textContent = track.title;
    renderPlaylist();
    audioPlayer.pause();
    if (ytReady && ytPlayer.stopVideo) ytPlayer.stopVideo();
    if (track.type === 'YT_LIST' && ytReady) ytPlayer.loadPlaylist({ list: track.id, listType: 'playlist', index: 0 });
    else if (track.type === 'YT' && ytReady) ytPlayer.loadVideoById(track.id);
    else {
        audioPlayer.src = track.src;
        audioPlayer.playbackRate = state.speed;
        audioPlayer.play().then(() => setPlayState(true));
    }
}

function togglePlayPause() {
    buzz(18);
    if (currentIndex === -1) { if (playlist.length > 0) playTrack(0); else openDrawer(); return; }
    const track = playlist[currentIndex];
    if (track.type.startsWith('YT') && ytReady) { if (isPlaying) ytPlayer.pauseVideo(); else ytPlayer.playVideo(); }
    else { if (audioPlayer.paused) { audioPlayer.play(); setPlayState(true); } else { audioPlayer.pause(); setPlayState(false); } }
}

function playNext() {
    buzz(16);
    if (playlist.length === 0) return;
    if (playlist[currentIndex]?.type === 'YT_LIST' && ytReady) {
        const list = ytPlayer.getPlaylist();
        if (list && ytPlayer.getPlaylistIndex() < list.length - 1) { ytPlayer.nextVideo(); return; }
    }
    playTrack((currentIndex + 1) % playlist.length);
}

function playPrev() {
    buzz(16);
    if (playlist.length === 0) return;
    const track = playlist[currentIndex];
    if (track && !track.type.startsWith('YT') && audioPlayer.currentTime > 3) { audioPlayer.currentTime = 0; return; }
    if (track?.type === 'YT_LIST' && ytReady && ytPlayer.getPlaylistIndex() > 0) { ytPlayer.previousVideo(); return; }
    playTrack((currentIndex - 1 + playlist.length) % playlist.length);
}

document.getElementById('play-btn').addEventListener('click', togglePlayPause);
document.getElementById('disc-touch').addEventListener('click', togglePlayPause);
document.getElementById('next-btn').addEventListener('click', playNext);
document.getElementById('prev-btn').addEventListener('click', playPrev);
audioPlayer.addEventListener('ended', playNext);

function renderPlaylist() {
    playlistEl.innerHTML = '';
    playlist.forEach((track, idx) => {
        const li = document.createElement('li');
        li.className = idx === currentIndex ? 'active' : '';
        const span = document.createElement('span');
        span.textContent = `${idx + 1}. ${track.title}`;
        span.style.overflow = 'hidden'; span.style.textOverflow = 'ellipsis'; span.style.whiteSpace = 'nowrap';
        const del = document.createElement('span');
        del.className = 'del-btn'; del.textContent = '×';
        del.onclick = (e) => {
            e.stopPropagation(); buzz(12);
            if (!playlist[idx].type.startsWith('YT')) URL.revokeObjectURL(playlist[idx].src);
            playlist.splice(idx, 1);
            if (playlist.length === 0) {
                audioPlayer.pause(); if (ytReady) ytPlayer.stopVideo();
                currentIndex = -1; setPlayState(false); statusText.textContent = 'STANDBY';
                titleEl.textContent = 'No Track Loaded';
                scrubberFill.style.width = '0%'; scrubberThumb.style.left = '0%';
            } else if (idx === currentIndex) playTrack(idx % playlist.length);
            else if (idx < currentIndex) currentIndex--;
            renderPlaylist();
        };
        li.appendChild(span); li.appendChild(del);
        li.onclick = () => { buzz(16); playTrack(idx); closeDrawer(); };
        playlistEl.appendChild(li);
    });
}
