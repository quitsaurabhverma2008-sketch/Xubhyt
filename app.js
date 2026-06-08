/**
 * YT Watch Pro - YouTube Watch Time Increaser
 * Manages multiple browser windows for simultaneous YouTube watching
 * Each window is an independent browser context that can be logged into a different Gmail account.
 */

(function () {
    'use strict';

    // ===== State =====
    const state = {
        panels: [],
        panelCounter: 0,
        totalWatchSeconds: 0,
        sessionStart: Date.now(),
        gridMode: 1,
        allMuted: false,
        videosWatched: 0,
        watchHistory: [],
        dailyWatchData: {}, // date string -> seconds watched
        dailyTarget: 60, // minutes
        chartInstance: null,
        chartDays: 7,
    };

    // ===== Settings =====
    const defaultSettings = {
        saveConfig: true,
        showNotifications: true,
        windowWidth: 900,
        windowHeight: 650,
        dailyTarget: 60,
    };

    let settings = { ...defaultSettings };

    // ===== DOM References =====
    const $ = (sel) => document.querySelector(sel);
    const $$ = (sel) => document.querySelectorAll(sel);
    const panelsContainer = $('#panelsContainer');
    const emptyState = $('#emptyState');
    const globalVideoUrl = $('#globalVideoUrl');
    const toastContainer = $('#toastContainer');
    const panelCountEl = $('#panelCount');
    const activeCountEl = $('#activeCount');
    const totalWatchTimeEl = $('#totalWatchTime');

    // ===== Local Storage =====
    const STORAGE_KEY = 'ytWatchPro';
    const GOOGLE_CLIENT_ID = '850406682937-do74k7sv21236g3e46vddfs6boann3i3.apps.googleusercontent.com';

    function saveState() {
        if (!settings.saveConfig) return;
        const dataToSave = {
            panelCounter: state.panelCounter,
            totalWatchSeconds: state.totalWatchSeconds,
            videosWatched: state.videosWatched,
            watchHistory: state.watchHistory.slice(-100),
            dailyWatchData: state.dailyWatchData,
            dailyTarget: state.dailyTarget,
            settings: settings,
            panels: state.panels.map(p => ({
                id: p.id,
                accountName: p.accountInput ? p.accountInput.value : '',
                currentUrl: p.currentUrl,
                watchSeconds: p.watchSeconds,
            })),
        };
        try {
            localStorage.setItem(STORAGE_KEY, JSON.stringify(dataToSave));
        } catch (e) {
            console.warn('Failed to save state:', e);
        }
    }

    function loadState() {
        try {
            const saved = localStorage.getItem(STORAGE_KEY);
            if (saved) {
                const data = JSON.parse(saved);
                state.panelCounter = data.panelCounter || 0;
                state.totalWatchSeconds = data.totalWatchSeconds || 0;
                state.videosWatched = data.videosWatched || 0;
                state.watchHistory = data.watchHistory || [];
                state.dailyWatchData = data.dailyWatchData || {};
                state.dailyTarget = data.dailyTarget || 60;
                settings = { ...defaultSettings, ...data.settings };
                if (data.dailyTarget) settings.dailyTarget = data.dailyTarget;
            }
        } catch (e) {
            console.warn('Failed to load state:', e);
        }
    }

    function clearAllData() {
        if (!confirm('This will clear all saved data including panel configurations and watch history. Continue?')) return;
        localStorage.removeItem(STORAGE_KEY);
        state.panelCounter = 0;
        state.totalWatchSeconds = 0;
        state.videosWatched = 0;
        state.watchHistory = [];
        state.dailyWatchData = {};
        // Remove all panels
        [...state.panels].forEach(p => {
            clearInterval(p.timerInterval);
            clearInterval(p.checkInterval);
            if (p.ytWindow && !p.ytWindow.closed) p.ytWindow.close();
            p.el.remove();
        });
        state.panels = [];
        updateStats();
        renderQuickLaunch();
        showToast('All data cleared', 'success');
    }

    // ===== Utility Functions =====
    function formatTime(totalSeconds) {
        const h = Math.floor(totalSeconds / 3600);
        const m = Math.floor((totalSeconds % 3600) / 60);
        const s = totalSeconds % 60;
        return [h, m, s].map((v) => String(v).padStart(2, '0')).join(':');
    }

    function showToast(message, type = 'info') {
        if (!settings.showNotifications && type !== 'error') return;
        const icons = {
            success: 'fas fa-check-circle',
            error: 'fas fa-exclamation-circle',
            info: 'fas fa-info-circle',
        };
        const toast = document.createElement('div');
        toast.className = `toast ${type}`;
        toast.innerHTML = `<i class="${icons[type] || icons.info}"></i><span>${message}</span>`;
        toastContainer.appendChild(toast);
        setTimeout(() => toast.remove(), 3200);
    }

    function getTodayKey() {
        return new Date().toISOString().split('T')[0];
    }

    function recordWatchSeconds(seconds) {
        const today = getTodayKey();
        if (!state.dailyWatchData[today]) {
            state.dailyWatchData[today] = 0;
        }
        state.dailyWatchData[today] += seconds;
    }

    function getTodayWatchSeconds() {
        const today = getTodayKey();
        return state.dailyWatchData[today] || 0;
    }

    // ===== YouTube URL Utilities =====
    function extractVideoId(url) {
        if (!url) return null;
        const patterns = [
            /(?:youtube\.com\/watch\?v=|youtu\.be\/|youtube\.com\/embed\/|youtube\.com\/v\/|youtube\.com\/shorts\/)([a-zA-Z0-9_-]{11})/,
            /^([a-zA-Z0-9_-]{11})$/
        ];
        for (const pattern of patterns) {
            const match = url.match(pattern);
            if (match) return match[1];
        }
        return null;
    }

    function isValidYouTubeUrl(url) {
        return extractVideoId(url) !== null;
    }

    function getVideoThumbnailUrl(videoId, quality = 'mqdefault') {
        return `https://img.youtube.com/vi/${videoId}/${quality}.jpg`;
    }

    function buildEmbedUrl(videoId) {
        return `https://www.youtube.com/embed/${videoId}?autoplay=1&enablejsapi=1&rel=0&modestbranding=1`;
    }

    async function fetchVideoTitle(videoId) {
        try {
            const response = await fetch(`https://noembed.com/embed?url=https://www.youtube.com/watch?v=${videoId}`);
            const data = await response.json();
            return data.title || null;
        } catch (e) {
            return null;
        }
    }

    // ===== Daily Watch Data Management =====
    function getDailyWatchData(days = 7) {
        const data = [];
        const today = new Date();
        for (let i = days - 1; i >= 0; i--) {
            const d = new Date(today);
            d.setDate(d.getDate() - i);
            const key = d.toISOString().split('T')[0];
            const label = d.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' });
            data.push({
                date: key,
                label: label,
                seconds: state.dailyWatchData[key] || 0,
                minutes: Math.round(((state.dailyWatchData[key] || 0) / 60) * 10) / 10,
            });
        }
        return data;
    }

    // ===== Chart Target Line Plugin =====
    const targetLinePlugin = {
        id: 'targetLine',
        afterDraw: function(chart) {
            const target = chart.config.options.plugins.targetLine?.target || 0;
            if (target <= 0) return;
            const yScale = chart.scales.y;
            const yPx = yScale.getPixelForValue(target);
            if (!yPx || yPx < 0 || yPx > chart.chartArea.bottom) return;
            const ctx = chart.ctx;
            ctx.save();
            ctx.setLineDash([5, 5]);
            ctx.strokeStyle = 'rgba(255, 170, 0, 0.6)';
            ctx.lineWidth = 1.5;
            ctx.beginPath();
            ctx.moveTo(chart.chartArea.left, yPx);
            ctx.lineTo(chart.chartArea.right, yPx);
            ctx.stroke();
            ctx.fillStyle = 'rgba(255, 170, 0, 0.8)';
            ctx.font = '11px Inter, sans-serif';
            ctx.textAlign = 'right';
            ctx.fillText(`Target: ${target}m`, chart.chartArea.right - 8, yPx - 6);
            ctx.restore();
        }
    };

    // Register the plugin globally
    if (typeof Chart !== 'undefined') {
        Chart.register(targetLinePlugin);
    }

    function getCSSVar(name) {
        return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
    }

    // ===== Chart =====
    function renderChart(days = 7) {
        const canvas = $('#watchTimeChart');
        if (!canvas) return;

        state.chartDays = days;

        // Update active button
        $$('.chart-period-btn').forEach(btn => {
            btn.classList.toggle('active', parseInt(btn.dataset.days) === days);
        });

        const data = getDailyWatchData(days);

        if (state.chartInstance) {
            state.chartInstance.destroy();
        }

        const ctx = canvas.getContext('2d');
        state.chartInstance = new Chart(ctx, {
            type: 'bar',
            data: {
                labels: data.map(d => d.label),
                datasets: [{
                    label: 'Watch Time (minutes)',
                    data: data.map(d => d.minutes),
                    backgroundColor: data.map(d => {
                        const pct = state.dailyTarget > 0 ? (d.minutes / state.dailyTarget) : 0;
                        if (pct >= 1) return 'rgba(0, 204, 102, 0.8)';
                        if (pct >= 0.5) return 'rgba(255, 170, 0, 0.8)';
                        return 'rgba(255, 0, 51, 0.6)';
                    }),
                    borderColor: data.map(d => {
                        const pct = state.dailyTarget > 0 ? (d.minutes / state.dailyTarget) : 0;
                        if (pct >= 1) return '#00cc66';
                        if (pct >= 0.5) return '#ffaa00';
                        return '#ff0033';
                    }),
                    borderWidth: 1,
                    borderRadius: 4,
                    hoverBackgroundColor: 'rgba(68, 136, 255, 0.8)',
                }]
            },
            options: {
                responsive: true,
                maintainAspectRatio: false,
                plugins: {
                    legend: { display: false },
                    tooltip: {
                        backgroundColor: getCSSVar('--bg-card') || 'rgba(26, 26, 46, 0.95)',
                        titleColor: getCSSVar('--text-primary') || '#f0f0f5',
                        bodyColor: getCSSVar('--text-secondary') || '#8888aa',
                        borderColor: getCSSVar('--border-color') || '#2a2a40',
                        borderWidth: 1,
                        padding: 12,
                        cornerRadius: 8,
                        callbacks: {
                            label: function(context) {
                                const val = context.parsed.y;
                                return `${val} minutes watched`;
                            }
                        }
                    },
                    targetLine: {
                        target: state.dailyTarget,
                    }
                },
                scales: {
                    x: {
                        grid: { color: getCSSVar('--border-color') || 'rgba(42, 42, 64, 0.3)', drawBorder: false },
                        ticks: { color: getCSSVar('--text-secondary') || '#8888aa', font: { size: 11 } },
                    },
                    y: {
                        grid: { color: getCSSVar('--border-color') || 'rgba(42, 42, 64, 0.3)', drawBorder: false },
                        ticks: {
                            color: getCSSVar('--text-secondary') || '#8888aa',
                            font: { size: 11 },
                            callback: function(value) { return value + 'm'; }
                        },
                        beginAtZero: true,
                    }
                }
            }
        });

        updateTargetProgress();
    }

    // ===== Target Progress =====
    function updateTargetProgress() {
        const todaySeconds = getTodayWatchSeconds();
        const todayMinutes = todaySeconds / 60;
        const target = state.dailyTarget || 60;
        const pct = target > 0 ? Math.min(100, (todayMinutes / target) * 100) : 0;

        const fill = $('#targetProgressFill');
        const text = $('#targetProgressText');
        if (fill) fill.style.width = `${pct}%`;
        if (text) text.textContent = `${Math.round(todayMinutes)} / ${target} min watched`;
    }

    function setDailyTarget(minutes) {
        state.dailyTarget = Math.max(0, Math.min(1440, parseInt(minutes) || 60));
        settings.dailyTarget = state.dailyTarget;
        $('#settingDailyTarget').value = state.dailyTarget;
        if (state.chartInstance) {
            renderChart(state.chartDays);
        }
        updateTargetProgress();
        saveState();
        showToast(`Daily target set to ${state.dailyTarget} minutes`, 'success');
    }

    // ===== CSV Export =====
    function exportCSV() {
        if (state.watchHistory.length === 0) {
            showToast('No watch history to export', 'error');
            return;
        }

        const headers = ['Timestamp', 'URL', 'Panel ID', 'Duration (s)'];
        const rows = state.watchHistory.map(entry => [
            entry.timestamp,
            entry.url,
            entry.panelId,
            entry.duration || 0,
        ]);

        const csvContent = [
            headers.join(','),
            ...rows.map(row => row.map(val => `"${String(val).replace(/"/g, '""')}"`).join(','))
        ].join('\n');

        const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
        const link = document.createElement('a');
        link.href = URL.createObjectURL(blob);
        link.download = `yt-watch-history-${getTodayKey()}.csv`;
        link.click();
        URL.revokeObjectURL(link.href);
        showToast('Watch history exported as CSV', 'success');
    }

    // ===== Account Profiles =====
    function saveAccountProfile(panelId, accountName) {
        // Profile is saved as part of panel data in state
        saveState();
    }

    function renderAccountProfiles() {
        const list = $('#accountProfileList');
        if (!list) return;

        const accounts = state.panels
            .filter(p => p.accountInput && p.accountInput.value.trim())
            .map(p => ({
                id: p.id,
                name: p.accountInput.value.trim(),
                url: p.currentUrl || '',
            }));

        if (accounts.length === 0) {
            list.innerHTML = '<div class="profile-empty">No accounts saved yet</div>';
            return;
        }

        list.innerHTML = accounts.map(a => `
            <div class="profile-item">
                <div class="profile-item-info">
                    <i class="fas fa-user-circle"></i>
                    <span class="profile-item-name">${escapeHtml(a.name)}</span>
                    <span class="profile-item-panel">Panel #${a.id}</span>
                </div>
            </div>
        `).join('');
    }

    function escapeHtml(str) {
        const div = document.createElement('div');
        div.textContent = str;
        return div.innerHTML;
    }

    function exportProfiles() {
        const accounts = state.panels
            .filter(p => p.accountInput && p.accountInput.value.trim())
            .map(p => ({
                name: p.accountInput.value.trim(),
                url: p.currentUrl || '',
            }));

        if (accounts.length === 0) {
            showToast('No account profiles to export', 'error');
            return;
        }

        const blob = new Blob([JSON.stringify(accounts, null, 2)], { type: 'application/json' });
        const link = document.createElement('a');
        link.href = URL.createObjectURL(blob);
        link.download = `yt-profiles-${getTodayKey()}.json`;
        link.click();
        URL.revokeObjectURL(link.href);
        showToast(`Exported ${accounts.length} profile(s)`, 'success');
    }

    function importProfiles(file) {
        const reader = new FileReader();
        reader.onload = function(e) {
            try {
                const profiles = JSON.parse(e.target.result);
                if (!Array.isArray(profiles)) throw new Error('Invalid format');

                profiles.forEach(profile => {
                    if (profile.name) {
                        const panel = createPanel();
                        if (panel.accountInput) {
                            panel.accountInput.value = profile.name;
                            renderAccountProfiles();
                        }
                    }
                });

                showToast(`Imported ${profiles.length} profile(s)`, 'success');
            } catch (err) {
                showToast('Failed to import profiles: ' + err.message, 'error');
            }
        };
        reader.readAsText(file);
    }

    // ===== Panel Search =====
    function filterPanels(query) {
        const q = query.toLowerCase().trim();
        state.panels.forEach(p => {
            const label = p.accountInput ? p.accountInput.value.toLowerCase() : '';
            const url = p.currentUrl.toLowerCase();
            const matches = !q || label.includes(q) || url.includes(q) || `panel #${p.id}`.includes(q);
            p.el.style.display = matches ? '' : 'none';
        });
    }

    // ===== Drag & Drop =====
    let sortableInstance = null;

    function initSortable() {
        if (sortableInstance) {
            sortableInstance.destroy();
        }
        if (typeof Sortable === 'undefined') return;

        sortableInstance = new Sortable(panelsContainer, {
            animation: 250,
            easing: 'cubic-bezier(0.4, 0, 0.2, 1)',
            handle: '.panel-header',
            ghostClass: 'panel-dragging',
            dragClass: 'panel-dragging-source',
            onEnd: function(evt) {
                // Reorder state.panels to match DOM order
                const panelElements = [...panelsContainer.querySelectorAll('.panel')];
                const newOrder = panelElements.map(el => parseInt(el.dataset.panelId));
                state.panels.sort((a, b) => newOrder.indexOf(a.id) - newOrder.indexOf(b.id));
                saveState();
                showToast('Panels reordered', 'info');
            }
        });
    }

    // ===== Panel Management =====
    function createPanel(savedData) {
        state.panelCounter++;
        const id = state.panelCounter;

        const panelEl = document.createElement('div');
        panelEl.className = 'panel';
        panelEl.dataset.panelId = id;
        panelEl.draggable = false;
        panelEl.innerHTML = `
            <div class="panel-header">
                <div class="panel-header-left">
                    <div class="panel-status">
                        <span class="status-dot offline"></span>
                        <span class="panel-number">Panel #${id}</span>
                    </div>
                    <div class="panel-account-label">
                        <i class="fas fa-user-circle"></i>
                        <input type="text" class="panel-account-input" placeholder="Account name..." value="${savedData && savedData.accountName ? escapeHtml(savedData.accountName) : ''}">
                        <span class="panel-account-badge hidden">
                            <i class="fas fa-check-circle"></i>
                            <span class="panel-account-badge-name"></span>
                        </span>
                    </div>
                </div>
                <div class="panel-header-center">
                    <input type="text" class="panel-url-input" placeholder="Paste YouTube URL here...">
                </div>
                <div class="panel-header-right">
                    <button class="panel-btn panel-btn-navigate" title="Play Video in Panel">
                        <i class="fas fa-play"></i>
                    </button>
                    <button class="panel-btn panel-btn-popout" title="Open in Popup Window">
                        <i class="fas fa-external-link-alt"></i>
                    </button>
                    <button class="panel-btn panel-btn-login" title="Login with Gmail">
                        <i class="fab fa-google"></i>
                    </button>
                    <button class="panel-btn panel-btn-refresh" title="Refresh Iframe">
                        <i class="fas fa-sync-alt"></i>
                    </button>
                    <button class="panel-btn panel-btn-minimize" title="Minimize">
                        <i class="fas fa-minus"></i>
                    </button>
                    <button class="panel-btn panel-btn-close" title="Close Panel">
                        <i class="fas fa-times"></i>
                    </button>
                </div>
            </div>
            <div class="panel-body">
                <!-- Step 1: Login Card (shown by default) -->
                <div class="panel-login-card" id="loginCard-${id}">
                    <div class="login-card-icon">
                        <i class="fab fa-google"></i>
                    </div>
                    <h3 class="login-card-title">Sign in to YouTube</h3>
                    <p class="login-card-desc">Use a different Gmail account for each panel to maximize watch time.</p>
                    <div class="login-account-input-group">
                        <i class="fas fa-user-circle"></i>
                        <input type="text" class="login-account-field" placeholder="Give this account a name (e.g. Work, Personal)" value="${savedData && savedData.accountName ? escapeHtml(savedData.accountName) : ''}">
                    </div>
                    <button class="btn btn-google btn-lg panel-btn-login-card">
                        <i class="fab fa-google"></i> Sign in with Google
                    </button>
                    <p class="login-card-hint">
                        <i class="fas fa-external-link-alt"></i>
                        Opens a popup window. Allow popups if blocked.
                    </p>
                    <div class="login-card-waiting hidden" id="loginWaiting-${id}">
                        <div class="spinner"></div>
                        <p>Waiting for sign-in to complete...</p>
                    </div>
                </div>

                <!-- Step 2: Ready (shown after login) -->
                <div class="panel-ready hidden" id="panelReady-${id}">
                    <div class="panel-ready-header">
                        <i class="fas fa-check-circle"></i>
                        <span>Signed in as <strong class="panel-account-name"></strong></span>
                    </div>
                    <div class="panel-ready-url-area">
                        <input type="text" class="panel-ready-url" placeholder="Paste YouTube URL here...">
                        <button class="btn btn-primary panel-btn-ready-play">
                            <i class="fas fa-play"></i> Play
                        </button>
                    </div>
                    <p class="panel-ready-hint">Paste a YouTube video link and click <strong>Play</strong> to watch it embedded in this panel.</p>
                </div>

                <iframe class="panel-iframe" allow="autoplay; encrypted-media; fullscreen"></iframe>
                <div class="panel-video-info hidden">
                    <img class="panel-video-thumb" src="" alt="Video thumbnail">
                    <div class="panel-video-details">
                        <div class="panel-video-title"></div>
                        <div class="panel-video-id"></div>
                    </div>
                </div>
            </div>
            <div class="panel-footer">
                <div class="panel-footer-left">
                    <span class="panel-timer"><i class="fas fa-stopwatch"></i> 00:00:00</span>
                    <button class="btn-youtube-action hidden" title="Open on YouTube to Like / Comment">
                        <i class="fab fa-youtube"></i>
                        <span>Like / Comment</span>
                    </button>
                </div>
                <div class="panel-footer-center">
                    <div class="panel-volume-control">
                        <button class="panel-btn-sm btn-panel-mute" title="Mute/Unmute">
                            <i class="fas fa-volume-up"></i>
                        </button>
                        <input type="range" class="panel-volume-slider" min="0" max="100" value="100">
                    </div>
                </div>
                <div class="panel-footer-right">
                    <button class="panel-btn-sm btn-popout-window" title="Pop Out to Window"><i class="fas fa-external-link-alt"></i></button>
                </div>
            </div>
        `;

        // Insert sorted by saved order if we have saved data with positions
        // Otherwise just append
        panelsContainer.appendChild(panelEl);

        const panelData = {
            id,
            el: panelEl,
            loginCardEl: panelEl.querySelector('.panel-login-card'),
            readyEl: panelEl.querySelector('.panel-ready'),
            readyUrlInput: panelEl.querySelector('.panel-ready-url'),
            readyPlayBtn: panelEl.querySelector('.panel-btn-ready-play'),
            readyAccountName: panelEl.querySelector('.panel-account-name'),
            accountField: panelEl.querySelector('.login-account-field'),
            accountBadge: panelEl.querySelector('.panel-account-badge'),
            accountBadgeName: panelEl.querySelector('.panel-account-badge-name'),
            loginBtnCard: panelEl.querySelector('.panel-btn-login-card'),
            urlInput: panelEl.querySelector('.panel-url-input'),
            ytActionBtn: panelEl.querySelector('.panel-footer .btn-youtube-action'),
            accountInput: panelEl.querySelector('.panel-account-input'),
            statusDot: panelEl.querySelector('.status-dot'),
            timerEl: panelEl.querySelector('.panel-timer'),
            windowStatusEl: panelEl.querySelector('.panel-window-status'),
            videoInfoEl: panelEl.querySelector('.panel-video-info'),
            videoThumbEl: panelEl.querySelector('.panel-video-thumb'),
            videoTitleEl: panelEl.querySelector('.panel-video-title'),
            videoIdEl: panelEl.querySelector('.panel-video-id'),
            muteBtn: panelEl.querySelector('.btn-panel-mute'),
            volumeSlider: panelEl.querySelector('.panel-volume-slider'),
            iframeEl: panelEl.querySelector('.panel-iframe'),
            ytWindow: null,
            loginStep: 'signup', // 'signup' | 'waiting' | 'ready' | 'playing'
            isActive: false,
            hasVideo: false,
            isMinimized: false,
            isMuted: false,
            watchSeconds: 0,
            timerInterval: null,
            checkInterval: null,
            currentUrl: '',
            historyIndex: null,
            lastVolume: 100,
        };

        // Set initial login step (show the login card)
        setLoginStep(panelData, 'signup');

        // Sync account field with header account input
        if (panelData.accountField && panelData.accountInput) {
            panelData.accountField.addEventListener('input', () => {
                panelData.accountInput.value = panelData.accountField.value;
                const numEl = panelData.el.querySelector('.panel-number');
                if (panelData.accountField.value.trim()) {
                    numEl.textContent = panelData.accountField.value.trim();
                } else {
                    numEl.textContent = `Panel #${panelData.id}`;
                }
            });
            panelData.accountInput.addEventListener('input', () => {
                panelData.accountField.value = panelData.accountInput.value;
            });
        }

        // Restore saved data
        if (savedData) {
            if (savedData.currentUrl) {
                panelData.currentUrl = savedData.currentUrl;
                panelData.urlInput.value = savedData.currentUrl;
            }
            if (savedData.watchSeconds) {
                panelData.watchSeconds = savedData.watchSeconds;
                panelData.timerEl.innerHTML = `<i class="fas fa-stopwatch"></i> ${formatTime(panelData.watchSeconds)}`;
            }
        }

        state.panels.push(panelData);
        bindPanelEvents(panelData);
        updateStats();
        saveState();
        showToast(`Panel #${id} created`, 'success');
        renderAccountProfiles();
        renderQuickLaunch();
        return panelData;
    }

    // ===== Login Step Management =====
    function setLoginStep(panelData, step) {
        panelData.loginStep = step;

        // Hide all sections first using consistent class-based approach
        if (panelData.loginCardEl) panelData.loginCardEl.classList.add('hidden');
        if (panelData.readyEl) panelData.readyEl.classList.add('hidden');
        if (panelData.iframeEl) panelData.iframeEl.classList.remove('active');
        if (panelData.videoInfoEl) panelData.videoInfoEl.classList.add('hidden');

        // Hide header URL input initially (show it after login)
        const headerCenter = panelData.el.querySelector('.panel-header-center');
        if (headerCenter) {
            headerCenter.classList.toggle('hidden', step === 'signup' || step === 'waiting');
        }

        // Show the relevant section based on step
        if (step === 'signup') {
            if (panelData.loginCardEl) {
                panelData.loginCardEl.classList.remove('hidden');
                const waitingEl = panelData.loginCardEl.querySelector('.login-card-waiting');
                if (waitingEl) waitingEl.classList.add('hidden');
            }
            // Hide account badge, show editable input
            if (panelData.accountBadge) panelData.accountBadge.classList.add('hidden');
            if (panelData.accountInput) panelData.accountInput.style.display = '';
            panelData.statusDot.classList.remove('online');
            panelData.statusDot.classList.add('offline');
            if (panelData.windowStatusEl) panelData.windowStatusEl.textContent = 'Sign in required';
            panelData.isActive = false;

        } else if (step === 'waiting') {
            if (panelData.loginCardEl) {
                panelData.loginCardEl.classList.remove('hidden');
                const waitingEl = panelData.loginCardEl.querySelector('.login-card-waiting');
                if (waitingEl) waitingEl.classList.remove('hidden');
            }
            if (panelData.windowStatusEl) panelData.windowStatusEl.textContent = 'Waiting for sign-in...';

        } else if (step === 'ready') {
            if (panelData.readyEl) {
                panelData.readyEl.classList.remove('hidden');
                const accountName = panelData.accountField ? panelData.accountField.value.trim() : '';
                if (panelData.readyAccountName) {
                    panelData.readyAccountName.textContent = accountName || 'YouTube Account';
                }
            }
            // Show account badge, hide editable input
            updateAccountBadge(panelData, true);
            // Hide Like/Comment button when no video is playing
            if (panelData.ytActionBtn) panelData.ytActionBtn.classList.add('hidden');
            panelData.statusDot.classList.add('online');
            panelData.statusDot.classList.remove('offline');
            panelData.isActive = true;
            if (panelData.windowStatusEl) panelData.windowStatusEl.textContent = 'Signed in. Ready to watch.';
            // Update Quick Launch status
            renderQuickLaunch();

        } else if (step === 'playing') {
            if (panelData.iframeEl) panelData.iframeEl.classList.add('active');
            if (panelData.videoInfoEl) panelData.videoInfoEl.classList.remove('hidden');
            // Show Like/Comment button
            if (panelData.ytActionBtn) panelData.ytActionBtn.classList.remove('hidden');
            // Ensure account badge is shown
            updateAccountBadge(panelData, true);
            if (panelData.windowStatusEl) panelData.windowStatusEl.textContent = 'Video playing in panel';
            panelData.statusDot.classList.add('online');
            panelData.statusDot.classList.remove('offline');
            panelData.isActive = true;
        }

        updateStats();
    }

    // ===== Account Badge Management =====
    function updateAccountBadge(panelData, show) {
        if (!panelData.accountBadge || !panelData.accountInput) return;
        if (show) {
            panelData.accountBadge.classList.remove('hidden');
            panelData.accountInput.style.display = 'none';
            const name = panelData.accountField ? panelData.accountField.value.trim() : '';
            if (panelData.accountBadgeName) {
                panelData.accountBadgeName.textContent = name || 'YouTube Account';
            }
        } else {
            panelData.accountBadge.classList.add('hidden');
            panelData.accountInput.style.display = '';
        }
    }

    function openOnYoutube(panelData) {
        if (panelData.currentUrl) {
            const videoId = extractVideoId(panelData.currentUrl);
            if (videoId) {
                const ytUrl = `https://www.youtube.com/watch?v=${videoId}`;
                openPopupWindow(panelData, ytUrl);
                showToast(`Panel #${panelData.id}: Opening on YouTube for like/comment`, 'info');
            }
        } else {
            showToast('No video loaded', 'error');
        }
    }

    function removePanel(id) {
        const idx = state.panels.findIndex((p) => p.id === id);
        if (idx === -1) return;

        const panelData = state.panels[idx];
        clearInterval(panelData.timerInterval);
        clearInterval(panelData.checkInterval);

        // Clear iframe
        if (panelData.iframeEl) {
            panelData.iframeEl.src = '';
            panelData.iframeEl.classList.remove('active');
        }

        // Record final duration in history
        if (panelData.historyIndex !== null) {
            updateHistoryDuration(panelData.historyIndex, panelData.watchSeconds);
        }

        // Close the associated popup window if still open
        if (panelData.ytWindow && !panelData.ytWindow.closed) {
            panelData.ytWindow.close();
        }

        // Hide Like/Comment button
        if (panelData.ytActionBtn) panelData.ytActionBtn.classList.add('hidden');
        // Reset account badge
        updateAccountBadge(panelData, false);

        panelData.el.style.animation = 'panelSlideOut 0.3s ease forwards';
        setTimeout(() => panelData.el.remove(), 300);
        state.panels.splice(idx, 1);
        updateStats();
        saveState();
        renderAccountProfiles();
        renderQuickLaunch();
        showToast(`Panel #${id} closed`, 'info');
    }

    function openPopupWindow(panelData, url) {
        // Close existing popup if any
        if (panelData.ytWindow && !panelData.ytWindow.closed) {
            panelData.ytWindow.close();
            clearInterval(panelData.checkInterval);
        }

        const features = `width=${settings.windowWidth},height=${settings.windowHeight},scrollbars=yes,resizable=yes`;
        const windowName = `yt_panel_${panelData.id}_${Date.now()}`;

        try {
            const win = window.open(url, windowName, features);
            if (win) {
                panelData.ytWindow = win;

                // Monitor window close
                if (panelData.checkInterval) clearInterval(panelData.checkInterval);
                panelData.checkInterval = setInterval(() => {
                    if (panelData.ytWindow && panelData.ytWindow.closed) {
                        clearInterval(panelData.checkInterval);
                        panelData.checkInterval = null;
                        panelData.ytWindow = null;
                        // If we were waiting for login, transition to ready
                        if (panelData.loginStep === 'waiting') {
                            setLoginStep(panelData, 'ready');
                            showToast(`Panel #${panelData.id}: Sign-in complete!`, 'success');
                        }
                    }
                }, 1000);
                return true;
            } else {
                showToast('Popup blocked! Please allow popups for this site.', 'error');
                return false;
            }
        } catch (e) {
            showToast('Failed to open window: ' + e.message, 'error');
            return false;
        }
    }

    function navigatePanel(panelData, url) {
        if (!url || !url.trim()) {
            showToast('Please enter a URL', 'error');
            return;
        }

        const fullUrl = url.startsWith('http') ? url : `https://${url}`;
        const videoId = extractVideoId(fullUrl);

        if (!videoId) {
            showToast('Please enter a valid YouTube URL', 'error');
            return;
        }

        // Build embed URL
        const embedUrl = buildEmbedUrl(videoId);

        // Record history for the previous video before overwriting
        if (panelData.historyIndex !== null) {
            updateHistoryDuration(panelData.historyIndex, panelData.watchSeconds);
        }

        // Reset watch time for new video
        panelData.watchSeconds = 0;
        panelData.timerEl.innerHTML = `<i class="fas fa-stopwatch"></i> ${formatTime(0)}`;

        // Set iframe source and show it
        if (panelData.iframeEl) {
            panelData.iframeEl.src = embedUrl;
            panelData.iframeEl.classList.add('active');
        }

        // Update panel state
        panelData.currentUrl = fullUrl;
        panelData.urlInput.value = fullUrl;
        panelData.hasVideo = true;

        // Update video info display
        updateVideoInfo(panelData, fullUrl);

        // Show playing state
        setLoginStep(panelData, 'playing');

        // Start the timer
        if (!panelData.timerInterval) {
            startTimer(panelData);
        }

        showToast(`Panel #${panelData.id}: Video loaded in panel`, 'success');
        panelData.historyIndex = addToHistory(fullUrl, panelData.id);
    }

    function popOutPanel(panelData) {
        if (panelData.currentUrl) {
            openPopupWindow(panelData, panelData.currentUrl);
            showToast(`Panel #${panelData.id}: Opening in popup window`, 'info');
        } else {
            showToast('No video URL to pop out', 'error');
        }
    }

    // ===== Google Identity Services =====
    function decodeJWT(token) {
        try {
            const base64Url = token.split('.')[1];
            const base64 = base64Url.replace(/-/g, '+').replace(/_/g, '/');
            const jsonPayload = decodeURIComponent(atob(base64).split('').map(function(c) {
                return '%' + ('00' + c.charCodeAt(0).toString(16)).slice(-2);
            }).join(''));
            return JSON.parse(jsonPayload);
        } catch (e) {
            return null;
        }
    }

    let currentLoginPanel = null;

    function handleCredentialResponse(response) {
        const payload = decodeJWT(response.credential);
        if (!payload) {
            showToast('Failed to decode sign-in response', 'error');
            if (currentLoginPanel) setLoginStep(currentLoginPanel, 'signup');
            return;
        }

        const email = payload.email || '';
        const name = payload.name || email;

        if (currentLoginPanel) {
            const panel = currentLoginPanel;
            currentLoginPanel = null;

            // Set the email as the account name
            if (panel.accountField) {
                panel.accountField.value = email;
            }
            if (panel.accountInput) {
                panel.accountInput.value = email;
            }
            const numEl = panel.el.querySelector('.panel-number');
            if (numEl) numEl.textContent = email || name;

            // Transition to ready state with the actual email
            setLoginStep(panel, 'ready');
            showToast(`Panel #${panel.id}: Signed in as ${email}`, 'success');
            saveState();
            renderAccountProfiles();
        } else {
            // Safety: received credential but no pending panel — reset GIS state
            google.accounts.id.disableAutoSelect();
        }
    }

    function loginPanel(panelData) {
        if (typeof google === 'undefined' || !google.accounts || !google.accounts.id) {
            showToast('Google Sign-In is loading. Please try again.', 'error');
            return;
        }

        currentLoginPanel = panelData;
        setLoginStep(panelData, 'waiting');

        // Use Google One Tap / Sign-In prompt
        google.accounts.id.prompt();

        showToast(`Panel #${panelData.id}: Look for the Google sign-in prompt at the top-right corner →`, 'info');
    }

    function updatePanelStatus(panelData, isActive) {
        panelData.isActive = isActive;
        panelData.statusDot.classList.toggle('online', isActive);
        panelData.statusDot.classList.toggle('offline', !isActive);
        if (!isActive && !panelData.hasVideo) {
            if (panelData.windowStatusEl) panelData.windowStatusEl.textContent = 'No video loaded';
        }
        updateStats();
    }

    function startTimer(panelData) {
        if (panelData.timerInterval) return;
        let tickCount = 0;
        panelData.timerInterval = setInterval(() => {
            panelData.watchSeconds++;
            state.totalWatchSeconds++;
            panelData.timerEl.innerHTML = `<i class="fas fa-stopwatch"></i> ${formatTime(panelData.watchSeconds)}`;
            totalWatchTimeEl.textContent = formatTime(state.totalWatchSeconds);

            // Record daily watch data every 10 seconds
            tickCount++;
            if (tickCount % 10 === 0) {
                recordWatchSeconds(10);
                updateTargetProgress();
            }

            // Save periodically
            if (panelData.watchSeconds % 30 === 0) {
                saveState();
            }
        }, 1000);
    }

    function focusWindow(panelData) {
        if (panelData.ytWindow && !panelData.ytWindow.closed) {
            panelData.ytWindow.focus();
        } else if (panelData.iframeEl && panelData.hasVideo) {
            panelData.el.scrollIntoView({ behavior: 'smooth', block: 'center' });
        } else {
            showToast(`Panel #${panelData.id}: No video or window to focus`, 'error');
        }
    }

    // ===== Video Info Display =====
    async function updateVideoInfo(panelData, url) {
        const videoId = extractVideoId(url);
        if (!videoId) {
            panelData.videoInfoEl.classList.add('hidden');
            return;
        }

        panelData.videoThumbEl.src = getVideoThumbnailUrl(videoId, 'mqdefault');
        panelData.videoIdEl.textContent = `youtube.com/watch?v=${videoId}`;

        // Try to fetch the title
        const title = await fetchVideoTitle(videoId);
        if (title) {
            panelData.videoTitleEl.textContent = title;
            panelData.videoTitleEl.title = title;
        } else {
            panelData.videoTitleEl.textContent = 'YouTube Video';
        }

        panelData.videoInfoEl.classList.remove('hidden');

    }

    // ===== Volume Control =====
    function togglePanelMute(panelData) {
        panelData.isMuted = !panelData.isMuted;
        const icon = panelData.muteBtn.querySelector('i');
        icon.className = panelData.isMuted ? 'fas fa-volume-mute' : 'fas fa-volume-up';
        panelData.volumeSlider.value = panelData.isMuted ? 0 : (panelData.lastVolume || 100);

        // Note: Cross-origin restrictions prevent controlling iframe/popup audio directly.
        // YouTube's iframe player has its own volume controls via the video player.
        // This UI provides a visual mute indicator for user reference.
    }

    function setPanelVolume(panelData, value) {
        const vol = parseInt(value);
        if (vol > 0) {
            panelData.lastVolume = vol;
            if (panelData.isMuted) {
                panelData.isMuted = false;
                const icon = panelData.muteBtn.querySelector('i');
                icon.className = 'fas fa-volume-up';
            }
        } else {
            panelData.isMuted = true;
            const icon = panelData.muteBtn.querySelector('i');
            icon.className = 'fas fa-volume-mute';
        }
    }

    // ===== Global Controls =====
    function playAll() {
        state.panels.forEach((p) => {
            // Re-load video in iframe from currentUrl
            if (p.currentUrl && p.iframeEl) {
                const videoId = extractVideoId(p.currentUrl);
                if (videoId) {
                    const embedUrl = buildEmbedUrl(videoId);
                    p.iframeEl.src = embedUrl;
                    setLoginStep(p, 'playing');
                    p.hasVideo = true;
                    if (!p.isActive) {
                        p.isActive = true;
                        p.statusDot.classList.add('online');
                        p.statusDot.classList.remove('offline');
                    }
                    // Start timer if not running
                    if (!p.timerInterval) {
                        startTimer(p);
                    }
                }
            }
            // Focus any open popup windows
            if (p.ytWindow && !p.ytWindow.closed) {
                p.ytWindow.focus();
            }
        });
        showToast('Playing all videos', 'info');
        updateStats();
    }

    function pauseAll() {
        state.panels.forEach((p) => {
            // Clear iframe src to pause embedded videos
            if (p.iframeEl && p.hasVideo) {
                p.iframeEl.src = '';
                p.hasVideo = false;
                // Go back to ready state (logged in but no video)
                setLoginStep(p, 'ready');
                if (p.windowStatusEl) p.windowStatusEl.textContent = 'Video paused';
                // Stop the timer
                if (p.timerInterval) {
                    clearInterval(p.timerInterval);
                    p.timerInterval = null;
                }
            }
            // Close any open popup windows
            if (p.ytWindow && !p.ytWindow.closed) {
                p.ytWindow.close();
            }
        });
        showToast('All videos paused', 'info');
        updateStats();
    }

    function closeAll() {
        if (state.panels.length === 0) return;
        if (!confirm('Close all panels and their windows?')) return;
        [...state.panels].forEach((p) => removePanel(p.id));
    }

    function setAllVideos() {
        const url = globalVideoUrl.value.trim();
        if (!url) {
            showToast('Enter a YouTube URL first', 'error');
            return;
        }
        if (!isValidYouTubeUrl(url)) {
            showToast('Please enter a valid YouTube URL', 'error');
            return;
        }
        state.panels.forEach((p) => {
            p.urlInput.value = url;
            navigatePanel(p, url);
        });
        showToast(`URL applied to ${state.panels.length} panels`, 'success');
    }

    function toggleMuteAll() {
        state.allMuted = !state.allMuted;
        const btn = $('#btnMuteAll i');
        if (btn) {
            btn.className = state.allMuted ? 'fas fa-volume-up' : 'fas fa-volume-mute';
        }
        // Apply to all panels
        state.panels.forEach(p => {
            if (state.allMuted && !p.isMuted) {
                togglePanelMute(p);
            } else if (!state.allMuted && p.isMuted) {
                togglePanelMute(p);
            }
        });
        showToast(state.allMuted ? 'All panels muted' : 'All panels unmuted', 'info');
    }

    // ===== Quick Launch =====
    function renderQuickLaunch() {
        const body = $('#qlBody');
        if (!body) return;

        const btn = $('#quickLaunchBtn');
        if (!btn) return;

        if (state.panels.length === 0) {
            btn.classList.add('hidden');
            body.innerHTML = `<div class="ql-empty">
                <i class="fas fa-layer-group"></i>
                <p>No panels available. Add panels first and sign in with Gmail.</p>
            </div>`;
            return;
        }

        // Show the floating button
        btn.classList.remove('hidden');

        body.innerHTML = state.panels.map(p => {
            const accountName = (p.accountField && p.accountField.value.trim()) || (p.accountInput && p.accountInput.value.trim()) || '';
            const isLoggedIn = p.loginStep === 'ready' || p.loginStep === 'playing';
            const statusText = isLoggedIn ? 'Signed in' : 'Login needed';
            const statusClass = isLoggedIn ? 'ready' : '';
            const panelNum = `Panel #${p.id}`;
            return `<div class="ql-row" data-panel-id="${p.id}">
                <div class="ql-row-info">
                    <div class="ql-row-panel-num">${panelNum}</div>
                    <div class="ql-row-account ${accountName ? '' : 'no-login'}">
                        ${accountName ? `<i class="fas fa-check-circle"></i> ${escapeHtml(accountName)}` : '<i class="fas fa-user-circle"></i> Not logged in'}
                    </div>
                </div>
                <input type="text" class="ql-row-input" placeholder="Paste YouTube URL..." value="${p.currentUrl ? escapeHtml(p.currentUrl) : ''}">
                <div class="ql-row-status ${statusClass}">${statusText}</div>
            </div>`;
        }).join('');

        // Add keydown listeners for Enter key in URL inputs
        body.querySelectorAll('.ql-row-input').forEach((input, idx) => {
            input.addEventListener('keydown', (e) => {
                if (e.key === 'Enter') {
                    quickLaunchStartAll();
                }
            });
        });
    }

    function toggleQuickLaunch() {
        const overlay = $('#quickLaunchOverlay');
        if (!overlay) return;

        const isActive = overlay.classList.contains('active');
        overlay.classList.toggle('active', !isActive);

        if (!isActive) {
            renderQuickLaunch();
        }
    }

    function quickLaunchStartAll() {
        const body = $('#qlBody');
        if (!body) return;

        const rows = body.querySelectorAll('.ql-row');
        let startedCount = 0;
        let errorCount = 0;

        rows.forEach(row => {
            const panelId = parseInt(row.dataset.panelId);
            const input = row.querySelector('.ql-row-input');
            const url = input ? input.value.trim() : '';

            if (!url) {
                errorCount++;
                if (input) {
                    input.style.borderColor = 'rgba(255, 0, 51, 0.5)';
                    setTimeout(() => { input.style.borderColor = ''; }, 1500);
                }
                return;
            }

            const panel = state.panels.find(p => p.id === panelId);
            if (panel) {
                // Sync URL to panel's input
                panel.urlInput.value = url;
                // Navigate to the video
                navigatePanel(panel, url);
                startedCount++;
            }
        });

        if (startedCount > 0) {
            showToast(`Started ${startedCount} video(s) across panels!`, 'success');
            // Close the quick launch panel
            const overlay = $('#quickLaunchOverlay');
            if (overlay) overlay.classList.remove('active');
        } else if (errorCount > 0) {
            showToast('Please enter YouTube URLs in the empty fields (highlighted in red)', 'error');
        } else {
            showToast('No panels to start', 'error');
        }
    }

    function toggleGrid() {
        state.gridMode = (state.gridMode % 3) + 1;
        panelsContainer.classList.remove('grid-2', 'grid-3');
        if (state.gridMode === 2) panelsContainer.classList.add('grid-2');
        if (state.gridMode === 3) panelsContainer.classList.add('grid-3');
        const icon = $('#btnGridToggle i');
        const labels = { 1: 'fa-bars', 2: 'fa-th', 3: 'fa-th-large' };
        if (icon) icon.className = `fas ${labels[state.gridMode]}`;
    }

    // ===== Event Binding =====
    function bindPanelEvents(panelData) {
        const el = panelData.el;

        // Login card button (big Google sign-in button)
        if (panelData.loginBtnCard) {
            panelData.loginBtnCard.addEventListener('click', () => {
                loginPanel(panelData);
            });
        }

        // Ready play button (in panel body, after login)
        if (panelData.readyPlayBtn) {
            panelData.readyPlayBtn.addEventListener('click', () => {
                const url = panelData.readyUrlInput ? panelData.readyUrlInput.value.trim() : '';
                if (url) {
                    navigatePanel(panelData, url);
                } else {
                    showToast('Please paste a YouTube URL first', 'error');
                }
            });
        }

        // Ready URL input enter key
        if (panelData.readyUrlInput) {
            panelData.readyUrlInput.addEventListener('keydown', (e) => {
                if (e.key === 'Enter') {
                    const url = panelData.readyUrlInput.value.trim();
                    if (url) {
                        navigatePanel(panelData, url);
                    }
                }
            });
        }

        // Header Play button
        el.querySelector('.panel-btn-navigate').addEventListener('click', () => {
            if (panelData.loginStep === 'signup') {
                loginPanel(panelData);
            } else {
                navigatePanel(panelData, panelData.urlInput.value);
            }
        });

        // Popout button - open current video in a popup window
        el.querySelector('.panel-btn-popout').addEventListener('click', () => {
            popOutPanel(panelData);
        });

        // Login button (header) - open Google login in popup
        el.querySelector('.panel-btn-login').addEventListener('click', () => {
            loginPanel(panelData);
        });

        // Refresh button - reload the iframe
        el.querySelector('.panel-btn-refresh').addEventListener('click', () => {
            if (panelData.iframeEl && panelData.hasVideo) {
                panelData.iframeEl.src = panelData.iframeEl.src;
                showToast(`Panel #${panelData.id}: Iframe refreshed`, 'info');
            } else if (panelData.ytWindow && !panelData.ytWindow.closed) {
                panelData.ytWindow.location.reload();
                showToast(`Panel #${panelData.id}: Window refreshed`, 'info');
            } else {
                showToast(`Panel #${panelData.id}: No video loaded`, 'error');
            }
        });

        // Minimize button
        el.querySelector('.panel-btn-minimize').addEventListener('click', () => {
            panelData.isMinimized = !panelData.isMinimized;
            el.classList.toggle('minimized', panelData.isMinimized);
            const icon = el.querySelector('.panel-btn-minimize i');
            icon.className = panelData.isMinimized ? 'fas fa-window-restore' : 'fas fa-minus';
        });

        // Close button
        el.querySelector('.panel-btn-close').addEventListener('click', () => {
            removePanel(panelData.id);
        });

        // URL input enter key
        panelData.urlInput.addEventListener('keydown', (e) => {
            if (e.key === 'Enter') {
                navigatePanel(panelData, panelData.urlInput.value);
            }
        });

        // YouTube action button - opens video on YouTube for like/comment
        if (panelData.ytActionBtn) {
            panelData.ytActionBtn.addEventListener('click', () => {
                openOnYoutube(panelData);
            });
        }

        // URL input change - update video info
        panelData.urlInput.addEventListener('input', () => {
            const url = panelData.urlInput.value.trim();
            if (url) {
                updateVideoInfo(panelData, url);
            } else {
                panelData.videoInfoEl.classList.add('hidden');
            }
        });

        // Focus/Popout window button (in footer)
        el.querySelector('.btn-popout-window').addEventListener('click', () => {
            if (panelData.currentUrl) {
                popOutPanel(panelData);
            } else {
                focusWindow(panelData);
            }
        });

        // Account name input change
        panelData.accountInput.addEventListener('change', () => {
            saveState();
            renderAccountProfiles();
        });
        panelData.accountInput.addEventListener('input', () => {
            // Update the panel number placeholder
            const numEl = el.querySelector('.panel-number');
            if (panelData.accountInput.value.trim()) {
                numEl.textContent = panelData.accountInput.value.trim();
            } else {
                numEl.textContent = `Panel #${panelData.id}`;
            }
        });

        // Mute button
        panelData.muteBtn.addEventListener('click', () => {
            togglePanelMute(panelData);
        });

        // Volume slider
        panelData.volumeSlider.addEventListener('input', () => {
            setPanelVolume(panelData, panelData.volumeSlider.value);
        });
    }

    // ===== Modal Management =====
    function openModal(modalId) {
        const modal = $(`#${modalId}`);
        if (modal) {
            modal.classList.add('active');
            if (modalId === 'statsModal') {
                updateStats();
                renderHistory();
                renderChart(state.chartDays);
            }
        }
    }

    function closeModal(modalId) {
        const modal = $(`#${modalId}`);
        if (modal) {
            modal.classList.remove('active');
        }
    }

    function closeAllModals() {
        document.querySelectorAll('.modal-overlay').forEach(m => m.classList.remove('active'));
    }

    // ===== Settings Management =====
    function loadSettings() {
        $('#settingSaveConfig').checked = settings.saveConfig;
        $('#settingShowNotifications').checked = settings.showNotifications;
        $('#settingWindowWidth').value = settings.windowWidth;
        $('#settingWindowHeight').value = settings.windowHeight;
        $('#settingDailyTarget').value = settings.dailyTarget || 60;
    }

    function saveSettings() {
        settings.saveConfig = $('#settingSaveConfig').checked;
        settings.showNotifications = $('#settingShowNotifications').checked;
        settings.windowWidth = parseInt($('#settingWindowWidth').value) || 900;
        settings.windowHeight = parseInt($('#settingWindowHeight').value) || 650;
        const dt = parseInt($('#settingDailyTarget').value);
        if (dt && dt > 0) {
            state.dailyTarget = dt;
            settings.dailyTarget = dt;
        }
        saveState();
        showToast('Settings saved', 'success');
    }

    // ===== Keyboard Shortcuts =====
    function setupKeyboardShortcuts() {
        document.addEventListener('keydown', (e) => {
            // Ctrl+Shift+A - Add panel
            if (e.ctrlKey && e.shiftKey && e.key === 'A') {
                e.preventDefault();
                createPanel();
            }
            // Ctrl+Shift+P - Play all
            if (e.ctrlKey && e.shiftKey && e.key === 'P') {
                e.preventDefault();
                playAll();
            }
            // Ctrl+Shift+X - Pause all
            if (e.ctrlKey && e.shiftKey && e.key === 'X') {
                e.preventDefault();
                pauseAll();
            }
            // Ctrl+Shift+M - Mute all
            if (e.ctrlKey && e.shiftKey && e.key === 'M') {
                e.preventDefault();
                toggleMuteAll();
            }
            // Ctrl+Shift+G - Toggle grid
            if (e.ctrlKey && e.shiftKey && e.key === 'G') {
                e.preventDefault();
                toggleGrid();
            }
            // Ctrl+Shift+S - Open stats
            if (e.ctrlKey && e.shiftKey && e.key === 'S') {
                e.preventDefault();
                openModal('statsModal');
            }
            // Escape - Close modals
            if (e.key === 'Escape') {
                closeAllModals();
            }
        });
    }

    // ===== Popup Blocker Detection =====
    function detectPopupBlocker() {
        try {
            const testWin = window.open('', '_blank', 'width=1,height=1');
            if (testWin) {
                testWin.close();
                return false; // popups allowed
            }
            return true; // blocked
        } catch (e) {
            return true; // blocked
        }
    }

    function showPopupWarning() {
        const banner = $('#popupWarningBanner');
        if (banner) banner.classList.add('show');
    }

    function hidePopupWarning() {
        const banner = $('#popupWarningBanner');
        if (banner) banner.classList.remove('show');
    }

    function setupPopupButtons() {
        // Test popup button (for login popup, only when user clicks)
        const btnTest = $('#btnTestPopup');
        const resultEl = $('#popupTestResult');
        if (btnTest) {
            btnTest.addEventListener('click', () => {
                try {
                    const w = window.open('', 'popup_test', 'width=400,height=300');
                    if (w) {
                        resultEl.innerHTML = '<i class="fas fa-check-circle"></i> Pop-ups are working! You can use Google login.';
                        resultEl.className = 'priming-result success';
                        hidePopupWarning();
                        setTimeout(() => { w.close(); closeModal('popupPrimingModal'); }, 3000);
                    } else {
                        resultEl.innerHTML = '<i class="fas fa-times-circle"></i> Pop-up was blocked. Please allow popups and try again.';
                        resultEl.className = 'priming-result error';
                        showPopupWarning();
                    }
                } catch (e) {
                    resultEl.innerHTML = '<i class="fas fa-times-circle"></i> Pop-up was blocked. Please allow popups and try again.';
                    resultEl.className = 'priming-result error';
                    showPopupWarning();
                }
            });
        }

        // Dismiss warning banner
        const dismissBtn = $('#dismissPopupWarning');
        if (dismissBtn) {
            dismissBtn.addEventListener('click', hidePopupWarning);
        }

        // Close priming modal
        const closePriming = $('#closePopupPriming');
        if (closePriming) {
            closePriming.addEventListener('click', () => closeModal('popupPrimingModal'));
        }

        // Show popup priming when login button needs it
        // It will be shown dynamically when popup is blocked
    }

    // ===== Stats/History Functions =====
    function updateStats() {
        const count = state.panels.length;
        const active = state.panels.filter((p) => p.isActive).length;
        if (panelCountEl) panelCountEl.textContent = count;
        if (activeCountEl) activeCountEl.textContent = active;
        if (totalWatchTimeEl) totalWatchTimeEl.textContent = formatTime(state.totalWatchSeconds);
        if (emptyState) emptyState.classList.toggle('hidden', count > 0);

        // Update stats modal if open
        const statTotalPanels = $('#statTotalPanels');
        const statTotalTime = $('#statTotalTime');
        const statVideosWatched = $('#statVideosWatched');
        const statSessionTime = $('#statSessionTime');
        if (statTotalPanels) statTotalPanels.textContent = state.panelCounter;
        if (statTotalTime) statTotalTime.textContent = formatTime(state.totalWatchSeconds);
        if (statVideosWatched) statVideosWatched.textContent = state.videosWatched;
        if (statSessionTime) statSessionTime.textContent = formatTime(Math.floor((Date.now() - state.sessionStart) / 1000));
    }

    function addToHistory(url, panelId) {
        const entry = {
            url: url,
            panelId: panelId,
            timestamp: new Date().toISOString(),
            duration: 0,
        };
        state.watchHistory.push(entry);
        state.videosWatched++;
        saveState();
        renderHistory();
        return state.watchHistory.length - 1;
    }

    function updateHistoryDuration(index, seconds) {
        if (index >= 0 && index < state.watchHistory.length) {
            state.watchHistory[index].duration = seconds;
        }
    }

    function renderHistory() {
        const historyList = $('#watchHistory');
        if (!historyList) return;

        if (state.watchHistory.length === 0) {
            historyList.innerHTML = '<div class="history-empty">No videos watched yet</div>';
            return;
        }

        const recentHistory = state.watchHistory.slice(-20).reverse();
        historyList.innerHTML = recentHistory.map(entry => {
            const time = new Date(entry.timestamp).toLocaleString();
            const shortUrl = entry.url.length > 40 ? entry.url.substring(0, 40) + '...' : entry.url;
            const duration = entry.duration ? formatTime(entry.duration) : '';
            return `
                <div class="history-item">
                    <span class="history-item-title" title="${escapeHtml(entry.url)}">${escapeHtml(shortUrl)}</span>
                    <span class="history-item-time">${duration ? duration : ''} ${time}</span>
                </div>
            `;
        }).join('');
    }

    // ===== Theme Toggle =====
    function applyTheme(theme) {
        document.documentElement.setAttribute('data-theme', theme);
        const icon = $('#btnThemeToggle i');
        if (icon) {
            icon.className = theme === 'dark' ? 'fas fa-moon' : 'fas fa-sun';
        }
        try {
            localStorage.setItem('ytWatchProTheme', theme);
        } catch (e) {}
    }

    function toggleTheme() {
        const current = document.documentElement.getAttribute('data-theme') || 'dark';
        const next = current === 'dark' ? 'light' : 'dark';
        applyTheme(next);
        showToast(next === 'light' ? 'Light mode enabled' : 'Dark mode enabled', 'info');
    }

    function initTheme() {
        let theme = null;
        try {
            theme = localStorage.getItem('ytWatchProTheme');
        } catch (e) {}
        if (!theme) {
            theme = window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
        }
        applyTheme(theme);
    }

    // ===== Initialize =====
    function initGoogleSignIn() {
        if (typeof google === 'undefined' || !google.accounts) return;

        google.accounts.id.initialize({
            client_id: GOOGLE_CLIENT_ID,
            callback: handleCredentialResponse,
            cancel_on_tap_outside: true,
            auto_select: false,
        });
    }

    function init() {
        // Load saved state
        loadState();

        // Create panels from saved data if any
        // Note: panels saved data is loaded but panels need to be recreated
        let savedPanels = [];
        try {
            const saved = localStorage.getItem(STORAGE_KEY);
            if (saved) {
                const data = JSON.parse(saved);
                if (data.panels && Array.isArray(data.panels)) {
                    savedPanels = data.panels;
                }
            }
        } catch (e) {}

        // Restore panels from saved data
        savedPanels.forEach(pData => {
            const panel = createPanel(pData);
            if (pData.currentUrl) {
                updateVideoInfo(panel, pData.currentUrl);
            }
        });

        loadSettings();

        // Initialize Google Sign-In (wait for GIS library to load)
        const checkGIS = setInterval(() => {
            if (typeof google !== 'undefined' && google.accounts) {
                clearInterval(checkGIS);
                initGoogleSignIn();
            }
        }, 200);
        setTimeout(() => clearInterval(checkGIS), 10000);

        // Setup keyboard shortcuts
        setupKeyboardShortcuts();

        // Setup popup buttons (only for login, not needed for video playback)
        setupPopupButtons();

        // Initialize Sortable drag & drop
        initSortable();

        // Global button bindings
        $('#btnAddPanel').addEventListener('click', () => createPanel());
        $('#btnAddPanelEmpty').addEventListener('click', () => createPanel());
        $('#btnPlayAll').addEventListener('click', playAll);
        $('#btnPauseAll').addEventListener('click', pauseAll);
        $('#btnCloseAll').addEventListener('click', closeAll);
        $('#btnSetAllVideos').addEventListener('click', setAllVideos);
        $('#btnGridToggle').addEventListener('click', toggleGrid);
        $('#btnMuteAll').addEventListener('click', toggleMuteAll);
        $('#fabAdd').addEventListener('click', () => createPanel());

        // Quick Launch bindings
        $('#quickLaunchBtn').addEventListener('click', toggleQuickLaunch);
        $('#qlClose').addEventListener('click', toggleQuickLaunch);
        $('#qlBtnStart').addEventListener('click', quickLaunchStartAll);
        
        // Quick Launch overlay - close on click outside
        const qlOverlay = $('#quickLaunchOverlay');
        if (qlOverlay) {
            qlOverlay.addEventListener('click', (e) => {
                if (e.target === qlOverlay) {
                    qlOverlay.classList.remove('active');
                }
            });
        }

        // Global URL input enter
        globalVideoUrl.addEventListener('keydown', (e) => {
            if (e.key === 'Enter') setAllVideos();
        });

        // Global URL input - validate as user types
        globalVideoUrl.addEventListener('input', () => {
            const url = globalVideoUrl.value.trim();
            if (url && !isValidYouTubeUrl(url)) {
                globalVideoUrl.style.borderColor = 'rgba(255, 0, 51, 0.5)';
            } else {
                globalVideoUrl.style.borderColor = '';
            }
        });

        // Modal buttons
        $('#btnStats').addEventListener('click', () => openModal('statsModal'));
        $('#btnShortcuts').addEventListener('click', () => openModal('shortcutsModal'));
        $('#btnSettings').addEventListener('click', () => {
            loadSettings();
            openModal('settingsModal');
        });

        // Modal close buttons
        $('#closeStats').addEventListener('click', () => closeModal('statsModal'));
        $('#closeShortcuts').addEventListener('click', () => closeModal('shortcutsModal'));
        $('#closeSettings').addEventListener('click', () => {
            closeModal('settingsModal');
        });

        // Settings inputs
        $('#settingSaveConfig').addEventListener('change', saveSettings);
        $('#settingShowNotifications').addEventListener('change', saveSettings);
        $('#settingWindowWidth').addEventListener('change', saveSettings);
        $('#settingWindowHeight').addEventListener('change', saveSettings);
        $('#settingDailyTarget').addEventListener('change', saveSettings);

        // Chart period buttons
        $$('.chart-period-btn').forEach(btn => {
            btn.addEventListener('click', () => {
                renderChart(parseInt(btn.dataset.days));
            });
        });

        // Set target button
        $('#btnSetTarget').addEventListener('click', () => {
            const val = $('#dailyTargetInput').value;
            setDailyTarget(val);
        });

        $('#dailyTargetInput').addEventListener('keydown', (e) => {
            if (e.key === 'Enter') {
                setDailyTarget(e.target.value);
            }
        });

        // CSV export
        $('#btnExportCSV').addEventListener('click', exportCSV);

        // Profile export/import
        $('#btnExportProfiles').addEventListener('click', exportProfiles);
        $('#btnImportProfiles').addEventListener('click', () => {
            $('#importProfilesInput').click();
        });
        $('#importProfilesInput').addEventListener('change', (e) => {
            if (e.target.files.length > 0) {
                importProfiles(e.target.files[0]);
                e.target.value = '';
            }
        });

        // Clear data button
        $('#btnClearData').addEventListener('click', clearAllData);

        // Panel search
        $('#panelSearchInput').addEventListener('input', (e) => {
            filterPanels(e.target.value);
        });

        // Click outside modal to close
        document.querySelectorAll('.modal-overlay').forEach(overlay => {
            overlay.addEventListener('click', (e) => {
                if (e.target === overlay) {
                    overlay.classList.remove('active');
                }
            });
        });

        // Update stats periodically
        setInterval(() => {
            const sessionTime = Math.floor((Date.now() - state.sessionStart) / 1000);
            const statSessionTime = $('#statSessionTime');
            if (statSessionTime) {
                statSessionTime.textContent = formatTime(sessionTime);
            }
        }, 1000);

        // Initial state
        updateStats();
        renderHistory();
        renderAccountProfiles();

        // Initialize theme
        initTheme();

        // Theme toggle button
        $('#btnThemeToggle').addEventListener('click', toggleTheme);

        // Initial render of Quick Launch
        renderQuickLaunch();

        if (savedPanels.length > 0) {
            showToast(`Restored ${savedPanels.length} panel(s)`, 'info');
        } else {
            showToast('YT Watch Pro ready! Click "Add Panel" to start.', 'info');
        }
    }

    // Start the app
    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        init();
    }
})();
