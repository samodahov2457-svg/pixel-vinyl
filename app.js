// Новая библиотека не перезаписывает старую коллекцию YouTube.
function loadLibrary() {
    try {
        const saved = localStorage.getItem('vinyl_library_v2');
        const old = localStorage.getItem('vinyl_library_v1');
        const data = JSON.parse(saved || old || 'null');
        if (Array.isArray(data) && data.length) {
            return data.map(pl => ({ ...pl, tracks: (pl.tracks || []).filter(t =>
                t.type === 'direct' || (t.type === 'local' && t.fileId)) }));
        }
    } catch (error) { console.warn('Не удалось прочитать библиотеку', error); }
    return [{ id: 'default', name: 'Избранное', tracks: [] }];
}
let library = loadLibrary();
const localUrls = new Map();
let playRequest = 0;

function fileStore(mode, action) {
    return new Promise((resolve, reject) => {
        const open = indexedDB.open('vinyl_audio_v1', 1);
        open.onupgradeneeded = () => open.result.createObjectStore('files');
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
            const db = open.result;
            const tx = db.transaction('files', mode);
            const req = action(tx.objectStore('files'));
            tx.oncomplete = () => { db.close(); resolve(req.result); };
            tx.onabort = tx.onerror = () => { db.close(); reject(tx.error || req.error); };
        };
    });
}

function reportError(message) {
    document.getElementById('source-status').textContent = message;
    srvText.textContent = 'ПРОВЕРЬТЕ ИСТОЧНИК';
}
let activePlaylistId = library[0].id;
let playingPlaylistId = library[0].id;
let currentIndex = -1;
let isPlaying = false;
let isShuffle = false;
let isRepeat = false;

let discAngle = 0;
let isDraggingDisc = false;
let lastPointerAngle = 0;
let scratchTimeBuffer = 0;

let audioCtx = null;
let bassFilter = null;
let trebleFilter = null;
let crackleGain = null;

const audioPlayer = document.getElementById('audio-player');
const vinylDisc = document.getElementById('vinyl-disc');
const vinylLabel = document.getElementById('vinyl-label');
const tonearm = document.getElementById('tonearm');
const turntable3d = document.getElementById('turntable-3d');
const ambientBg = document.getElementById('ambient-bg');
const srvDot = document.getElementById('srv-dot');
const srvText = document.getElementById('srv-text');

audioPlayer.volume = 0.85;
function buzz(ms = 14) { if (navigator.vibrate) navigator.vibrate(ms); }

function saveLibrary() {
    const serializable = library.map(pl => ({
        id: pl.id,
        name: pl.name,
        tracks: pl.tracks.filter(t => !t.sessionOnly).map(t => {
            const copy = { ...t };
            if (copy.type === 'local') delete copy.audioUrl;
            return copy;
        })
    }));
    try { localStorage.setItem('vinyl_library_v2', JSON.stringify(serializable)); }
    catch (error) { reportError('Не удалось сохранить плейлисты: хранилище браузера недоступно или заполнено.'); }
}

function getPlaylist(id) {
    return library.find(p => p.id === id) || library[0];
}

document.querySelectorAll('.nav-item').forEach(btn => {
    btn.addEventListener('click', () => {
        buzz(12);
        document.querySelectorAll('.nav-item').forEach(b => b.classList.remove('active'));
        document.querySelectorAll('.tab-view').forEach(v => v.classList.remove('active'));
        btn.classList.add('active');
        document.getElementById(`view-${btn.dataset.tab}`).classList.add('active');
    });
});

function initAudioEngine() {
    if (audioCtx) return;
    const AC = window.AudioContext || window.webkitAudioContext;
    audioCtx = new AC();

    bassFilter = audioCtx.createBiquadFilter();
    bassFilter.type = 'lowshelf';
    bassFilter.frequency.value = 115;

    trebleFilter = audioCtx.createBiquadFilter();
    trebleFilter.type = 'highshelf';
    trebleFilter.frequency.value = 2800;

    try {
        const src = audioCtx.createMediaElementSource(audioPlayer);
        src.connect(bassFilter);
        bassFilter.connect(trebleFilter);
        trebleFilter.connect(audioCtx.destination);
    } catch (e) {}

    const size = audioCtx.sampleRate * 2;
    const buf = audioCtx.createBuffer(1, size, audioCtx.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < size; i++) {
        data[i] = Math.random() > 0.996 ? (Math.random() * 2 - 1) * 0.25 : (Math.random() * 2 - 1) * 0.008;
    }
    const crackleSrc = audioCtx.createBufferSource();
    crackleSrc.buffer = buf;
    crackleSrc.loop = true;
    crackleGain = audioCtx.createGain();
    crackleGain.gain.value = 0.15;
    crackleSrc.connect(crackleGain);
    crackleGain.connect(audioCtx.destination);
    crackleSrc.start();
}
window.addEventListener('deviceorientation', (e) => {
    if (e.beta === null || e.gamma === null) return;
    const tiltX = Math.max(-14, Math.min(14, (e.beta - 45) * 0.35));
    const tiltY = Math.max(-14, Math.min(14, e.gamma * 0.35));
    turntable3d.style.transform = `rotateX(${-tiltX}deg) rotateY(${tiltY}deg)`;
});

const stage3d = document.getElementById('stage-3d');
let touchStartX = 0;

stage3d.addEventListener('touchstart', (e) => {
    const t = e.touches[0];
    touchStartX = t.clientX;
    const rect = vinylDisc.getBoundingClientRect();
    const cx = rect.left + rect.width / 2;
    const cy = rect.top + rect.height / 2;
    const dist = Math.hypot(t.clientX - cx, t.clientY - cy);

    if (dist <= rect.width / 2) {
        isDraggingDisc = true;
        lastPointerAngle = Math.atan2(t.clientY - cy, t.clientX - cx);
        scratchTimeBuffer = audioPlayer.currentTime || 0;
        buzz(12);
    }
});

stage3d.addEventListener('touchmove', (e) => {
    const t = e.touches[0];
    if (isDraggingDisc) {
        const rect = vinylDisc.getBoundingClientRect();
        const cx = rect.left + rect.width / 2;
        const cy = rect.top + rect.height / 2;
        const ang = Math.atan2(t.clientY - cy, t.clientX - cx);
        let delta = ang - lastPointerAngle;
        if (delta > Math.PI) delta -= Math.PI * 2;
        if (delta < -Math.PI) delta += Math.PI * 2;

        discAngle += delta * (180 / Math.PI);
        vinylDisc.style.transform = `rotate(${discAngle}deg)`;
        lastPointerAngle = ang;

        if (audioPlayer.duration) {
            scratchTimeBuffer = Math.max(0, Math.min(audioPlayer.duration, scratchTimeBuffer + delta * 3.5));
            audioPlayer.currentTime = scratchTimeBuffer;
        }
    } else {
        const dx = t.clientX - touchStartX;
        turntable3d.style.transform = `rotateY(${Math.max(-18, Math.min(18, dx * 0.12))}deg)`;
    }
});

stage3d.addEventListener('touchend', (e) => {
    if (!isDraggingDisc) {
        const dx = e.changedTouches[0].clientX - touchStartX;
        turntable3d.style.transform = `rotateX(0deg) rotateY(0deg)`;
        if (dx < -65) playNext();
        else if (dx > 65) playPrev();
    }
    isDraggingDisc = false;
});

function animateDisc() {
    if (isPlaying && !isDraggingDisc) {
        discAngle = (discAngle + 1.4 * audioPlayer.playbackRate) % 360;
        vinylDisc.style.transform = `rotate(${discAngle}deg)`;
    }
    requestAnimationFrame(animateDisc);
}
requestAnimationFrame(animateDisc);

function renderPlaylistsStrip() {
    const strip = document.getElementById('playlists-strip');
    strip.innerHTML = '';
    library.forEach(pl => {
        const chip = document.createElement('button');
        chip.className = `pl-chip ${pl.id === activePlaylistId ? 'active' : ''}`;
        chip.textContent = `${pl.name} (${pl.tracks.length})`;
        chip.onclick = () => {
            buzz(12);
            activePlaylistId = pl.id;
            renderPlaylistsStrip();
            renderTrackList();
        };
        strip.appendChild(chip);
    });
}

document.getElementById('new-pl-btn').addEventListener('click', () => {
    const name = prompt('Название нового плейлиста:');
    if (!name || !name.trim()) return;
    const newPl = { id: 'pl_' + Date.now(), name: name.trim(), tracks: [] };
    library.push(newPl);
    activePlaylistId = newPl.id;
    saveLibrary();
    renderPlaylistsStrip();
    renderTrackList();
});

document.getElementById('quick-add-btn').addEventListener('click', () => {
    const pl = getPlaylist(playingPlaylistId);
    const track = pl.tracks[currentIndex];
    if (!track) return;
    const targetName = prompt(`В какой плейлист скопировать "${track.title}"?\nДоступные: ${library.map(p => p.name).join(', ')}`);
    if (!targetName) return;
    let target = library.find(p => p.name.toLowerCase() === targetName.trim().toLowerCase());
    if (!target) {
        target = { id: 'pl_' + Date.now(), name: targetName.trim(), tracks: [] };
        library.push(target);
    }
    target.tracks.push({ ...track });
    saveLibrary();
    renderPlaylistsStrip();
    buzz(20);
});
document.getElementById('add-url-btn').addEventListener('click', async () => {
    const urlInput = document.getElementById('url-input');
    const url = urlInput.value.trim();
    if (!url) return;
    buzz(18);
    let source;
    try {
        source = new URL(url);
        if (source.protocol !== 'https:' || /(^|\.)(youtube\.com|youtu\.be|googlevideo\.com)$/i.test(source.hostname)) throw new Error();
    } catch {
        reportError('Укажите прямую HTTPS-ссылку на ваш или разрешённый аудиофайл, не страницу YouTube.');
        return;
    }
    const title = prompt('Название записи:', source.pathname.split('/').pop() || 'Аудиозапись');
    if (!title?.trim()) return;
    const targetPl = getPlaylist(activePlaylistId);
    targetPl.tracks.push({ type: 'direct', audioUrl: source.href, title: title.trim(), artist: 'Аудиотека', cover: '' });
    urlInput.value = '';
    saveLibrary();
    renderPlaylistsStrip();
    renderTrackList();

    if (currentIndex === -1 && targetPl.tracks.length > 0) {
        playingPlaylistId = targetPl.id;
        playTrack(0);
    }
});

document.getElementById('add-file-btn').addEventListener('click', () => {
    buzz(12);
    document.getElementById('file-input').click();
});

document.getElementById('file-input').addEventListener('change', async (e) => {
    const targetPl = getPlaylist(activePlaylistId);
    const files = Array.from(e.target.files);
    e.target.value = '';
    document.getElementById('add-file-btn').disabled = true;
    let unsaved = 0;
    for (const file of files) {
        if (!file.type.startsWith('audio/') && !/\.(mp3|m4a|wav|ogg|flac|aac|opus)$/i.test(file.name)) continue;
        const fileId = crypto.randomUUID();
        let sessionOnly = false;
        try { await fileStore('readwrite', store => store.put(file, fileId)); }
        catch { sessionOnly = true; unsaved++; }
        const audioUrl = URL.createObjectURL(file);
        localUrls.set(fileId, audioUrl);
        targetPl.tracks.push({
            type: 'local',
            fileId, audioUrl, sessionOnly,
            title: file.name.replace(/\.[^/.]+$/, ''),
            artist: 'Локальная запись',
            cover: ''
        });
    }
    document.getElementById('add-file-btn').disabled = false;
    saveLibrary();
    if (unsaved) reportError(`${unsaved} файл(ов) доступны только до закрытия страницы: хранилище недоступно или заполнено.`);
    renderPlaylistsStrip();
    renderTrackList();
    if (currentIndex === -1 && targetPl.tracks.length > 0) {
        playingPlaylistId = targetPl.id;
        playTrack(0);
    }
});

function renderTrackList() {
    const listEl = document.getElementById('track-list');
    const pl = getPlaylist(activePlaylistId);
    listEl.innerHTML = '';

    pl.tracks.forEach((t, idx) => {
        const li = document.createElement('li');
        const isCurrent = (pl.id === playingPlaylistId && idx === currentIndex);
        li.className = `track-row ${isCurrent ? 'playing' : ''}`;

        const thumb = document.createElement('div');
        thumb.className = 'row-thumb';
        if (t.cover) thumb.style.backgroundImage = `url('${t.cover}')`;

        const meta = document.createElement('div');
        meta.className = 'row-meta';
        const title = document.createElement('b');
        title.textContent = t.title;
        const artist = document.createElement('span');
        artist.textContent = t.artist;
        meta.append(title, artist);

        const del = document.createElement('span');
        del.className = 'row-del';
        del.textContent = '✕';
        del.onclick = (e) => {
            e.stopPropagation();
            buzz(12);
            const [removed] = pl.tracks.splice(idx, 1);
            if (pl.id === playingPlaylistId) {
                if (idx === currentIndex) { ++playRequest; audioPlayer.pause(); audioPlayer.removeAttribute('src'); audioPlayer.load(); setPlayUI(false); currentIndex = -1; }
                else if (idx < currentIndex) currentIndex--;
            }
            if (removed.fileId && !library.some(p => p.tracks.some(t => t.fileId === removed.fileId))) {
                if (localUrls.has(removed.fileId)) URL.revokeObjectURL(localUrls.get(removed.fileId));
                localUrls.delete(removed.fileId);
                fileStore('readwrite', store => store.delete(removed.fileId)).catch(() => {});
            }
            saveLibrary();
            renderPlaylistsStrip();
            renderTrackList();
        };

        li.append(thumb, meta, del);
        li.onclick = () => {
            buzz(16);
            playingPlaylistId = pl.id;
            playTrack(idx);
            document.querySelector('[data-tab="deck"]').click();
        };
        listEl.appendChild(li);
    });
}

async function playTrack(idx) {
    const pl = getPlaylist(playingPlaylistId);
    if (idx < 0 || idx >= pl.tracks.length) return;
    const requestId = ++playRequest;
    audioPlayer.pause();
    setPlayUI(false);

    initAudioEngine();
    if (audioCtx && audioCtx.state === 'suspended') audioCtx.resume();

    currentIndex = idx;
    const track = pl.tracks[idx];

    document.getElementById('track-title').textContent = track.title;
    document.getElementById('track-artist').textContent = track.artist;
    document.getElementById('active-pl-name').textContent = pl.name;

    if (track.cover) {
        vinylLabel.style.backgroundImage = `url('${track.cover}')`;
        ambientBg.style.backgroundImage = `url('${track.cover}')`;
    } else {
        vinylLabel.style.backgroundImage = '';
        ambientBg.style.backgroundImage = '';
    }

    renderTrackList();

    if (track.type === 'local' && !localUrls.has(track.fileId)) {
        try {
            const file = await fileStore('readonly', store => store.get(track.fileId));
            if (!file) throw new Error('Файл отсутствует');
            if (requestId !== playRequest) return;
            localUrls.set(track.fileId, URL.createObjectURL(file));
        } catch {
            if (requestId === playRequest) reportError('Локальный файл недоступен. Добавьте его заново: браузер мог очистить хранилище.');
            return;
        }
    }
    if (requestId !== playRequest) return;
    audioPlayer.src = track.type === 'local' ? localUrls.get(track.fileId) : track.audioUrl;
    audioPlayer.playbackRate = parseFloat(document.getElementById('rng-speed').value);
    audioPlayer.play().then(() => {
        if (requestId !== playRequest) return;
        setPlayUI(true);
        srvText.textContent = 'АУДИОТЕКА ГОТОВА';
        document.getElementById('source-status').textContent = '';
        updateMediaSession(track);
    }).catch(error => {
        if (requestId !== playRequest || error.name === 'AbortError') return;
        setPlayUI(false);
        reportError('Не удалось запустить запись. Проверьте формат файла, доступ к ссылке и CORS хранилища.');
    });
}
function setPlayUI(playing) {
    isPlaying = playing;
    tonearm.classList.toggle('active', playing);
    document.getElementById('play-icon').textContent = playing ? '❚❚' : '▶';
}

function updateMediaSession(track) {
    if ('mediaSession' in navigator) {
        navigator.mediaSession.metadata = new MediaMetadata({
            title: track.title,
            artist: track.artist,
            artwork: track.cover ? [{ src: track.cover, sizes: '512x512', type: 'image/jpeg' }] : []
        });
        navigator.mediaSession.setActionHandler('play', togglePlay);
        navigator.mediaSession.setActionHandler('pause', togglePlay);
        navigator.mediaSession.setActionHandler('previoustrack', playPrev);
        navigator.mediaSession.setActionHandler('nexttrack', playNext);
    }
}

function togglePlay() {
    buzz(18);
    if (currentIndex === -1) {
        const pl = getPlaylist(playingPlaylistId);
        if (pl.tracks.length > 0) playTrack(0);
        else document.querySelector('[data-tab="library"]').click();
        return;
    }
    if (audioPlayer.paused) {
        audioPlayer.play().then(() => setPlayUI(true)).catch(() => {
            setPlayUI(false);
            reportError('Не удалось продолжить воспроизведение. Выберите запись заново.');
        });
    } else {
        audioPlayer.pause();
        setPlayUI(false);
    }
}

function playNext() {
    buzz(16);
    const pl = getPlaylist(playingPlaylistId);
    if (pl.tracks.length === 0) return;
    if (isRepeat) { playTrack(currentIndex); return; }
    if (isShuffle) {
        const nextIdx = Math.floor(Math.random() * pl.tracks.length);
        playTrack(nextIdx);
        return;
    }
    playTrack((currentIndex + 1) % pl.tracks.length);
}

function playPrev() {
    buzz(16);
    const pl = getPlaylist(playingPlaylistId);
    if (pl.tracks.length === 0) return;
    if (audioPlayer.currentTime > 3) { audioPlayer.currentTime = 0; return; }
    playTrack((currentIndex - 1 + pl.tracks.length) % pl.tracks.length);
}

audioPlayer.addEventListener('ended', playNext);

document.getElementById('play-btn').addEventListener('click', togglePlay);
document.getElementById('next-btn').addEventListener('click', playNext);
document.getElementById('prev-btn').addEventListener('click', playPrev);

document.getElementById('shuffle-btn').addEventListener('click', (e) => {
    buzz(12);
    isShuffle = !isShuffle;
    e.target.classList.toggle('active', isShuffle);
});

document.getElementById('repeat-btn').addEventListener('click', (e) => {
    buzz(12);
    isRepeat = !isRepeat;
    e.target.classList.toggle('active', isRepeat);
});

function fmtTime(s) {
    if (!s || isNaN(s)) return '00:00';
    return `${Math.floor(s / 60).toString().padStart(2, '0')}:${Math.floor(s % 60).toString().padStart(2, '0')}`;
}

audioPlayer.addEventListener('timeupdate', () => {
    if (!audioPlayer.duration) return;
    const pct = (audioPlayer.currentTime / audioPlayer.duration) * 100;
    document.getElementById('progress-fill').style.width = `${pct}%`;
    document.getElementById('progress-knob').style.left = `${pct}%`;
    document.getElementById('time-cur').textContent = fmtTime(audioPlayer.currentTime);
    document.getElementById('time-dur').textContent = fmtTime(audioPlayer.duration);
});

document.getElementById('scrubber').addEventListener('click', (e) => {
    if (!audioPlayer.duration) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    audioPlayer.currentTime = ratio * audioPlayer.duration;
    buzz(12);
});

document.getElementById('rng-vol').addEventListener('input', (e) => {
    audioPlayer.volume = e.target.value / 100;
    document.getElementById('lbl-vol').textContent = `${e.target.value}%`;
});
document.getElementById('rng-bass').addEventListener('input', (e) => {
    initAudioEngine();
    if (bassFilter) bassFilter.gain.value = parseFloat(e.target.value);
    document.getElementById('lbl-bass').textContent = `${e.target.value > 0 ? '+' : ''}${e.target.value} dB`;
});
document.getElementById('rng-treble').addEventListener('input', (e) => {
    initAudioEngine();
    if (trebleFilter) trebleFilter.gain.value = parseFloat(e.target.value);
    document.getElementById('lbl-treble').textContent = `${e.target.value > 0 ? '+' : ''}${e.target.value} dB`;
});
document.getElementById('rng-speed').addEventListener('input', (e) => {
    audioPlayer.playbackRate = parseFloat(e.target.value);
    document.getElementById('lbl-speed').textContent = `${parseFloat(e.target.value).toFixed(2)}x`;
});
document.getElementById('rng-crackle').addEventListener('input', (e) => {
    initAudioEngine();
    if (crackleGain) crackleGain.gain.value = e.target.value / 100;
    document.getElementById('lbl-crackle').textContent = `${e.target.value}%`;
});
document.getElementById('reset-dsp-btn').addEventListener('click', () => {
    buzz(20);
    document.getElementById('rng-vol').value = 85; audioPlayer.volume = 0.85; document.getElementById('lbl-vol').textContent = '85%';
    document.getElementById('rng-bass').value = 0; if (bassFilter) bassFilter.gain.value = 0; document.getElementById('lbl-bass').textContent = '0 dB';
    document.getElementById('rng-treble').value = 0; if (trebleFilter) trebleFilter.gain.value = 0; document.getElementById('lbl-treble').textContent = '0 dB';
    document.getElementById('rng-speed').value = 1.0; audioPlayer.playbackRate = 1.0; document.getElementById('lbl-speed').textContent = '1.00x';
    document.getElementById('rng-crackle').value = 15; if (crackleGain) crackleGain.gain.value = 0.15; document.getElementById('lbl-crackle').textContent = '15%';
});

audioPlayer.addEventListener('error', () => {
    setPlayUI(false);
    reportError('Запись недоступна или формат не поддерживается. Для внешней ссылки проверьте HTTPS и CORS.');
});

document.addEventListener('DOMContentLoaded', () => {
    srvText.textContent = 'АУДИОТЕКА ГОТОВА';
    renderPlaylistsStrip();
    renderTrackList();
});
