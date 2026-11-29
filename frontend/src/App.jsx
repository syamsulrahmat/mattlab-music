import React, { useState, useEffect, useLayoutEffect, useCallback, useRef } from 'react';
import { flushSync } from 'react-dom';
import { Check, AlertCircle } from 'lucide-react';
import { TopBar } from './components/TopBar';
import { ResizeHandle } from './components/ResizeHandle';
import { LibrarySidebar } from './components/LibrarySidebar';
import { QueueIsland } from './components/QueueIsland';
import { HomeShelves } from './components/HomeShelves';
import { AlbumGrid } from './components/AlbumGrid';
import { AlbumDetail } from './components/AlbumDetail';
import { ArtistsView } from './components/ArtistsView';
import { ArtistDetail } from './components/ArtistDetail';
import { SearchView } from './components/SearchView';
import { FavoritesView } from './components/FavoritesView';
import { PlaylistDetail } from './components/PlaylistDetail';
import { LibraryView } from './components/LibraryView';
import { LyricsView } from './components/LyricsView';
import { ContextMenu } from './components/ContextMenu';
import { PlayerBar } from './components/PlayerBar';
import { FloatingMiniPlayer } from './components/FloatingMiniPlayer';
import { MobileNav } from './components/MobileNav';
import { AddToPlaylistModal } from './components/AddToPlaylistModal';
import { EditLyricsModal } from './components/EditLyricsModal';
import { CreatePlaylistModal } from './components/CreatePlaylistModal';
import { ImportSpotifyModal } from './components/ImportSpotifyModal';
import { RequestMusicModal } from './components/RequestMusicModal';
import { CommandPaletteModal } from './components/CommandPaletteModal';
import { SetupAdminModal } from './components/SetupAdminModal';
import { LoginModal } from './components/LoginModal';
import { ShareModal } from './components/ShareModal';
import { PublicSharePlayer } from './components/PublicSharePlayer';
import { PublicSharePlaylistPlayer } from './components/PublicSharePlaylistPlayer';
import { UserManagementModal } from './components/UserManagementModal';
import { SettingsModal } from './components/SettingsModal';
import { ConfirmModal } from './components/ConfirmModal';
import { PromptModal } from './components/PromptModal';
import { Footer } from './components/Footer';
import { BugReportModal } from './components/BugReportModal';
import { MattLabLogo } from './components/MattLabLogo';
import { GlobalTooltip } from './components/GlobalTooltip';
import { AudioMetricsHUD } from './components/AudioMetricsHUD';
import { ComponentInspectorOverlay } from './components/ComponentInspectorOverlay';
import { ExperimentalFlagsModal } from './components/ExperimentalFlagsModal';
import { BulletinDrawer } from './components/BulletinDrawer';
import { UserProfileView } from './components/UserProfileView';
import { useSwipeGesture } from './hooks/useSwipeGesture';
import { PlayerProvider, usePlayer } from './context/PlayerContext';
import { AuthProvider, useAuth } from './context/AuthContext';
import { FlagsProvider, useDevFlags } from './context/FlagsContext';

const MainAppContent = () => {
  // Navigation & View States
  const [activeTab, setActiveTab] = useState('home');
  const [selectedAlbumId, setSelectedAlbumId] = useState(null);
  const [selectedArtistId, setSelectedArtistId] = useState(null);
  const [selectedPlaylistId, setSelectedPlaylistId] = useState(null);
  const [selectedProfileUserId, setSelectedProfileUserId] = useState(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [isLyricsOpen, setIsLyricsOpen] = useState(false);
  const lyricsOpenedByFsRef = useRef(false);
  const [detailTitle, setDetailTitle] = useState('');

  // Public Share URL Detection (supports direct /share/... or post-login handoff from expired link)
  const sharePathCandidate = (() => {
    if (typeof window === 'undefined') return '';
    if (window.location.pathname.startsWith('/share/')) return window.location.pathname;
    try {
      return sessionStorage.getItem('mattlab_pending_share_url') || '';
    } catch {
      return '';
    }
  })();
  const sharePlaylistMatch = sharePathCandidate.match(/^\/share\/playlist\/([a-zA-Z0-9_-]+)/);
  const sharePlaylistToken = sharePlaylistMatch ? sharePlaylistMatch[1] : null;
  const shareTrackMatch = !sharePlaylistToken ? sharePathCandidate.match(/^\/share\/([a-zA-Z0-9_-]+)/) : null;
  const shareToken = shareTrackMatch ? shareTrackMatch[1] : null;
  const resolvedShareRef = useRef(null);

  // Share Modal State
  const [isShareModalOpen, setIsShareModalOpen] = useState(false);
  const [trackToShare, setTrackToShare] = useState(null);
  const [playlistToShare, setPlaylistToShare] = useState(null);

  const handleShareTrack = useCallback((track) => {
    if (!track) return;
    setPlaylistToShare(null);
    setTrackToShare(track);
    setIsShareModalOpen(true);
  }, []);

  const handleSharePlaylist = useCallback((playlist) => {
    if (!playlist) return;
    setTrackToShare(null);
    setPlaylistToShare(playlist);
    setIsShareModalOpen(true);
  }, []);

  const handleCloseShareModal = useCallback(() => {
    setIsShareModalOpen(false);
  }, []);

  // Layout & Context States
  const [albums, setAlbums] = useState([]);
  const [playlists, setPlaylists] = useState([]);
  const [stats, setStats] = useState(null);
  const [isLoadingAlbums, setIsLoadingAlbums] = useState(true);
  const [isQueueOpen, setIsQueueOpen] = useState(true);
  const [isMobileLibraryOpen, setIsMobileLibraryOpen] = useState(false);

  // Expandable Sidebars State (Persistent in localStorage)
  const [leftSidebarWidth, setLeftSidebarWidth] = useState(() => {
    try {
      const saved = localStorage.getItem('mattlab_sidebar_left_width');
      if (saved) {
        const parsed = parseInt(saved, 10);
        if (!isNaN(parsed) && parsed >= 72 && parsed <= 460) {
          return parsed;
        }
      }
    } catch {
      // fallback
    }
    return 280;
  });

  const [rightSidebarWidth, setRightSidebarWidth] = useState(() => {
    try {
      const saved = localStorage.getItem('mattlab_sidebar_right_width');
      if (saved) {
        const parsed = parseInt(saved, 10);
        if (!isNaN(parsed) && parsed >= 260 && parsed <= 480) {
          return parsed;
        }
      }
    } catch {
      // fallback
    }
    return 320;
  });

  const [isResizingLeft, setIsResizingLeft] = useState(false);
  const [isResizingRight, setIsResizingRight] = useState(false);
  const resizeRef = useRef({ side: null, startX: 0, startWidth: 0 });
  const mainContentRef = useRef(null);
  const savedScrollBeforeLyricsRef = useRef(0);
  const previousTabBeforePlayingRef = useRef('home');

  // Auto-scroll main stage to top on navigation/view change
  useEffect(() => {
    savedScrollBeforeLyricsRef.current = 0;
    if (mainContentRef.current) {
      mainContentRef.current.scrollTo({ top: 0, left: 0, behavior: 'instant' });
    }
  }, [activeTab, selectedAlbumId, selectedArtistId, selectedPlaylistId, selectedProfileUserId]);

  // Restore previous scroll position synchronously before paint when exiting Lyrics View
  useLayoutEffect(() => {
    if (!isLyricsOpen && mainContentRef.current) {
      mainContentRef.current.scrollTo({
        top: savedScrollBeforeLyricsRef.current || 0,
        left: 0,
        behavior: 'instant',
      });
    }
  }, [isLyricsOpen]);

  // When Search tab is selected or active, automatically scroll to top and focus the search input
  useEffect(() => {
    if (activeTab === 'search') {
      const scrollToTop = () => {
        if (mainContentRef.current) {
          mainContentRef.current.scrollTo({ top: 0, left: 0, behavior: 'instant' });
        }
        window.scrollTo({ top: 0, left: 0, behavior: 'instant' });
      };

      const focusSearchInput = () => {
        scrollToTop();
        const mobileInput = document.getElementById('mobile-search-input');
        const desktopInput = document.getElementById('global-search-input');
        if (mobileInput && window.innerWidth < 640) {
          mobileInput.focus();
        } else if (desktopInput) {
          desktopInput.focus();
          desktopInput.select();
        } else if (mobileInput) {
          mobileInput.focus();
        }
      };

      // Ensure immediate and tick-based scroll to top + focus
      scrollToTop();
      focusSearchInput();
      const t1 = setTimeout(focusSearchInput, 50);
      const t2 = setTimeout(focusSearchInput, 150);
      return () => {
        clearTimeout(t1);
        clearTimeout(t2);
      };
    }
  }, [activeTab]);

  // Persist sidebar widths
  useEffect(() => {
    try {
      localStorage.setItem('mattlab_sidebar_left_width', leftSidebarWidth.toString());
    } catch {
      // ignore
    }
  }, [leftSidebarWidth]);

  useEffect(() => {
    try {
      localStorage.setItem('mattlab_sidebar_right_width', rightSidebarWidth.toString());
    } catch {
      // ignore
    }
  }, [rightSidebarWidth]);

  const handleStartResizeLeft = useCallback((e) => {
    e.preventDefault();
    const clientX = e.touches ? e.touches[0].clientX : e.clientX;
    resizeRef.current = {
      side: 'left',
      startX: clientX,
      startWidth: leftSidebarWidth,
    };
    setIsResizingLeft(true);
  }, [leftSidebarWidth]);

  const handleStartResizeRight = useCallback((e) => {
    e.preventDefault();
    const clientX = e.touches ? e.touches[0].clientX : e.clientX;
    resizeRef.current = {
      side: 'right',
      startX: clientX,
      startWidth: rightSidebarWidth,
    };
    setIsResizingRight(true);
  }, [rightSidebarWidth]);

  const handleResetLeftWidth = useCallback(() => {
    setLeftSidebarWidth(280);
  }, []);

  const handleResetRightWidth = useCallback(() => {
    setRightSidebarWidth(320);
  }, []);

  // Global mouse/touch move listener for smooth dragging
  useEffect(() => {
    if (!isResizingLeft && !isResizingRight) return;

    const onPointerMove = (e) => {
      const clientX = e.touches ? e.touches[0].clientX : e.clientX;
      const { side, startX, startWidth } = resizeRef.current;
      if (!side) return;

      if (e.cancelable) {
        e.preventDefault();
      }

      const deltaX = clientX - startX;
      if (side === 'left') {
        const clamped = Math.min(Math.max(startWidth + deltaX, 72), 460);
        setLeftSidebarWidth(clamped);
      } else if (side === 'right') {
        const clamped = Math.min(Math.max(startWidth - deltaX, 260), 480);
        setRightSidebarWidth(clamped);
      }
    };

    const onPointerUp = () => {
      setIsResizingLeft(false);
      setIsResizingRight(false);
      resizeRef.current = { side: null, startX: 0, startWidth: 0 };
    };

    const prevUserSelect = document.body.style.userSelect;
    const prevCursor = document.body.style.cursor;
    document.body.style.userSelect = 'none';
    document.body.style.cursor = 'col-resize';

    window.addEventListener('mousemove', onPointerMove);
    window.addEventListener('mouseup', onPointerUp);
    window.addEventListener('touchmove', onPointerMove, { passive: false });
    window.addEventListener('touchend', onPointerUp);

    return () => {
      document.body.style.userSelect = prevUserSelect;
      document.body.style.cursor = prevCursor;
      window.removeEventListener('mousemove', onPointerMove);
      window.removeEventListener('mouseup', onPointerUp);
      window.removeEventListener('touchmove', onPointerMove);
      window.removeEventListener('touchend', onPointerUp);
    };
  }, [isResizingLeft, isResizingRight]);
  const [modalTrack, setModalTrack] = useState(null);
  const [lyricsTrackToEdit, setLyricsTrackToEdit] = useState(null);
  const [isCreatePlaylistOpen, setIsCreatePlaylistOpen] = useState(false);
  const [isImportSpotifyOpen, setIsImportSpotifyOpen] = useState(false);
  const [isRequestMusicOpen, setIsRequestMusicOpen] = useState(false);
  const [isCommandPaletteOpen, setIsCommandPaletteOpen] = useState(false);
  const [requestMusicInitialQuery, setRequestMusicInitialQuery] = useState('');
  const [searchRefreshTrigger, setSearchRefreshTrigger] = useState(0);
  const [isUserManagementOpen, setIsUserManagementOpen] = useState(false);
  const [isSettingsOpen, setIsSettingsOpen] = useState(false);
  const [settingsInitialTab, setSettingsInitialTab] = useState('account');
  const [isBugReportModalOpen, setIsBugReportModalOpen] = useState(false);
  const [isBulletinOpen, setIsBulletinOpen] = useState(false);
  const [bulletinUnreadCount, setBulletinUnreadCount] = useState(0);

  const fetchBulletinUnread = useCallback(async () => {
    try {
      const res = await fetch('/api/bulletin/unread-count');
      if (res.ok) {
        const data = await res.json();
        setBulletinUnreadCount(data.unread_count || 0);
      }
    } catch (_) {}
  }, []);

  useEffect(() => {
    fetchBulletinUnread();
    const interval = setInterval(fetchBulletinUnread, 30000);
    return () => clearInterval(interval);
  }, [fetchBulletinUnread]);

  const handleOpenSettings = (tab = 'account') => {
    setSettingsInitialTab(tab);
    setIsSettingsOpen(true);
  };

  // In-app Modal Confirm & Prompt States
  const [playlistToDelete, setPlaylistToDelete] = useState(null);
  const [isDeletingPlaylist, setIsDeletingPlaylist] = useState(false);
  const [playlistToRename, setPlaylistToRename] = useState(null);
  const [isRenamingPlaylist, setIsRenamingPlaylist] = useState(false);
  const [playlistToTakeOwnership, setPlaylistToTakeOwnership] = useState(null);
  const [isTakingOwnership, setIsTakingOwnership] = useState(false);
  const [playlistRefreshTrigger, setPlaylistRefreshTrigger] = useState(0);

  // Authentication Context
  const { user, isAdmin, isAuthenticated, setupRequired, isLoading: isAuthLoading } = useAuth();

  const handleOpenRequestMusic = (initialQuery = '') => {
    setRequestMusicInitialQuery(initialQuery);
    setIsRequestMusicOpen(true);
  };

  // History stack for Back/Forward navigation synchronized with HTML5 History API
  const [history, setHistory] = useState([
    { tab: 'home', albumId: null, artistId: null, playlistId: null, userId: null, searchQuery: '', isLyricsOpen: false, historyIndex: 0, mattlab: true }
  ]);
  const [historyIndex, setHistoryIndex] = useState(0);
  const historyIndexRef = useRef(0);
  useEffect(() => {
    historyIndexRef.current = historyIndex;
  }, [historyIndex]);
  const isInsideDetailViewRef = useRef(false);
  const isApplyingPopStateRef = useRef(false);

  // Context Menu State
  const [contextMenu, setContextMenu] = useState({
    isOpen: false,
    x: 0,
    y: 0,
    type: 'track',
    data: null,
  });

  const {
    currentTrack,
    isPlaying,
    playTrack,
    togglePlay,
    seek,
    currentTime,
    duration,
    volume,
    setVolume,
    toggleMute,
    nextTrack,
    prevTrack,
    isMiniPlayerOpen,
    setIsMiniPlayerOpen,
    isKaraokeMode,
    toggleKaraoke,
    togglePiP,
    toastMessage,
    showToast,
    fetchTrackLyrics,
    hasStartedPlayback,
    isMobileNowPlayingOpen,
    setIsMobileNowPlayingOpen,
  } = usePlayer();
  const { isDevUnlocked, isFlagsModalOpen, setIsFlagsModalOpen, toggleComponentInspector } = useDevFlags();

  const fetchStats = async () => {
    try {
      const res = await fetch('/api/stats');
      const data = await res.json();
      setStats(data);
    } catch (err) {
      console.error('Failed to load stats:', err);
    }
  };

  const fetchAlbums = async () => {
    setIsLoadingAlbums(true);
    try {
      const res = await fetch('/api/albums?limit=200');
      const data = await res.json();
      setAlbums(data.items || []);
    } catch (err) {
      console.error('Failed to load albums:', err);
    } finally {
      setIsLoadingAlbums(false);
    }
  };

  const fetchPlaylists = async () => {
    try {
      const res = await fetch('/api/playlists', { credentials: 'include' });
      const data = await res.json();
      setPlaylists(data.items || []);
    } catch (err) {
      console.error('Failed to load playlists:', err);
    }
  };

  const previousUserIdRef = useRef(null);

  useEffect(() => {
    if (isAuthenticated && user?.id) {
      if (previousUserIdRef.current !== user.id) {
        previousUserIdRef.current = user.id;
        setSelectedPlaylistId(null);
        if (activeTab === 'playlist') {
          setActiveTab('home');
        }
      }
      fetchStats();
      fetchAlbums();
      fetchPlaylists();
    } else if (!isAuthenticated) {
      previousUserIdRef.current = null;
      setPlaylists([]);
      setSelectedPlaylistId(null);
      if (activeTab === 'playlist') {
        setActiveTab('home');
      }
    }
  }, [isAuthenticated, user?.id, activeTab]);

  // Resolved Issue Notification State & Checker
  const [hasResolvedNotifications, setHasResolvedNotifications] = useState(false);
  const [resolvedNotificationCount, setResolvedNotificationCount] = useState(0);

  const checkResolvedIssues = useCallback(async () => {
    if (!isAuthenticated) return;
    try {
      const res = await fetch('/api/bug-reports/notifications', { credentials: 'include' });
      if (res.ok) {
        const data = await res.json();
        setResolvedNotificationCount(data.unseen_count || 0);
        setHasResolvedNotifications(Boolean(data.has_notifications));
      }
    } catch {
      // ignore
    }
  }, [isAuthenticated]);

  useEffect(() => {
    checkResolvedIssues();
    const interval = setInterval(checkResolvedIssues, 15000);
    return () => clearInterval(interval);
  }, [checkResolvedIssues]);

  const handleMarkResolvedSeen = useCallback(async () => {
    try {
      await fetch('/api/bug-reports/mark-seen', {
        method: 'POST',
        credentials: 'include',
      });
      setHasResolvedNotifications(false);
      setResolvedNotificationCount(0);
      showToast('✨ All notifications marked as read');
    } catch (err) {
      console.error('Failed to mark resolved notifications seen:', err);
    }
  }, [showToast]);

  // Live Playback Heartbeat Synchronization for User Profiles
  useEffect(() => {
    if (!isAuthenticated) return;
    fetch('/api/users/now-playing', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        track_id: currentTrack?.id || null,
        is_playing: Boolean(isPlaying && currentTrack),
      }),
    }).catch(() => {});
  }, [currentTrack?.id, isPlaying, isAuthenticated]);

  // Initial browser history anchor on mount
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const initialEntry = {
      tab: 'home',
      albumId: null,
      artistId: null,
      playlistId: null,
      userId: null,
      searchQuery: '',
      isLyricsOpen: false,
      historyIndex: 0,
      mattlab: true,
    };
    try {
      window.history.replaceState(initialEntry, '');
    } catch (_) {}
  }, []);

  // Centralized Navigation Dispatcher synchronized with HTML5 History API
  const navigateTo = useCallback((nextState) => {
    const nextIdx = historyIndex + 1;
    const fullState = {
      tab: nextState.tab || 'home',
      albumId: nextState.albumId !== undefined ? nextState.albumId : null,
      artistId: nextState.artistId !== undefined ? nextState.artistId : null,
      playlistId: nextState.playlistId !== undefined ? nextState.playlistId : null,
      userId: nextState.userId !== undefined ? nextState.userId : null,
      searchQuery: nextState.searchQuery !== undefined ? nextState.searchQuery : '',
      isLyricsOpen: Boolean(nextState.isLyricsOpen),
      historyIndex: nextIdx,
      mattlab: true,
    };

    setHistory((prev) => {
      const truncated = prev.slice(0, historyIndex + 1);
      return [...truncated, fullState];
    });
    setHistoryIndex(nextIdx);

    if (typeof window !== 'undefined' && !isApplyingPopStateRef.current) {
      try {
        window.history.pushState(fullState, '');
      } catch (_) {}
    }

    setActiveTab(fullState.tab);
    setSelectedAlbumId(fullState.albumId);
    setSelectedArtistId(fullState.artistId);
    setSelectedPlaylistId(fullState.playlistId);
    setSelectedProfileUserId(fullState.userId);
    setSearchQuery(fullState.searchQuery);
    setIsLyricsOpen(fullState.isLyricsOpen);
  }, [historyIndex]);

  const applyHistoryState = useCallback((stateObj) => {
    setActiveTab(stateObj.tab || 'home');
    setSelectedAlbumId(stateObj.albumId !== undefined ? stateObj.albumId : null);
    setSelectedArtistId(stateObj.artistId !== undefined ? stateObj.artistId : null);
    setSelectedPlaylistId(stateObj.playlistId !== undefined ? stateObj.playlistId : null);
    setSelectedProfileUserId(stateObj.userId || null);
    setSearchQuery(stateObj.searchQuery || '');
    setIsLyricsOpen(Boolean(stateObj.isLyricsOpen));
  }, []);

  const handleGoHome = useCallback(() => {
    setIsLyricsOpen(false);
    navigateTo({ tab: 'home', isLyricsOpen: false });
  }, [navigateTo]);

  const canGoBack = historyIndex > 0;
  const canGoForward = historyIndex < history.length - 1;

  const handleGoBack = useCallback(() => {
    if (typeof window !== 'undefined' && window.history.length > 1 && canGoBack) {
      window.history.back();
    } else if (historyIndex > 0) {
      const nextIdx = historyIndex - 1;
      setHistoryIndex(nextIdx);
      applyHistoryState(history[nextIdx]);
    } else if (isInsideDetailViewRef.current) {
      handleGoHome();
    }
  }, [canGoBack, historyIndex, history, applyHistoryState, handleGoHome]);

  const handleGoForward = useCallback(() => {
    if (typeof window !== 'undefined' && canGoForward) {
      window.history.forward();
    } else if (historyIndex < history.length - 1) {
      const nextIdx = historyIndex + 1;
      setHistoryIndex(nextIdx);
      applyHistoryState(history[nextIdx]);
    }
  }, [canGoForward, historyIndex, history, applyHistoryState]);

  const handleSelectTab = useCallback((tab) => {
    setIsLyricsOpen(false);
    if (tab === 'playing') {
      if (currentTrack) {
        if (activeTab !== 'playing') {
          previousTabBeforePlayingRef.current = activeTab;
        }
        setIsMobileNowPlayingOpen(true);
      } else {
        navigateTo({ tab: 'home', isLyricsOpen: false });
        return;
      }
    } else {
      previousTabBeforePlayingRef.current = tab;
    }
    navigateTo({ tab, isLyricsOpen: false });
    if (tab === 'search') {
      setTimeout(() => {
        const mobileInput = document.getElementById('mobile-search-input');
        const desktopInput = document.getElementById('global-search-input');
        if (window.innerWidth < 640 && mobileInput) {
          mobileInput.focus();
        } else if (desktopInput) {
          desktopInput.focus();
          desktopInput.select();
        }
      }, 50);
    }
  }, [currentTrack, activeTab, navigateTo]);

  // Synchronize browser history popstate (iOS Edge-Swipe, Android Back Gesture, Browser Back/Forward)
  useEffect(() => {
    if (typeof window === 'undefined') return;

    const handlePopState = (e) => {
      const state = e.state;
      isApplyingPopStateRef.current = true;

      if (state && state.mattlab) {
        if (typeof state.historyIndex === 'number') {
          setHistoryIndex(state.historyIndex);
        }
        applyHistoryState(state);
      } else if (isInsideDetailViewRef.current) {
        // User popped back to root or non-mattlab history state while inside a detail view
        const rootState = {
          tab: 'home',
          albumId: null,
          artistId: null,
          playlistId: null,
          userId: null,
          searchQuery: '',
          isLyricsOpen: false,
          historyIndex: 0,
          mattlab: true,
        };
        setHistoryIndex(0);
        applyHistoryState(rootState);
        try {
          window.history.replaceState(rootState, '');
        } catch (_) {}
      }

      setTimeout(() => {
        isApplyingPopStateRef.current = false;
      }, 50);
    };

    window.addEventListener('popstate', handlePopState);
    return () => window.removeEventListener('popstate', handlePopState);
  }, [applyHistoryState]);

  // Mobile One-Handed Gesture Navigation
  const MAIN_TABS = ['home', 'playing', 'search', 'library'];
  const isInsideDetailView = Boolean(
    selectedAlbumId || selectedArtistId || selectedPlaylistId || selectedProfileUserId
  );
  useEffect(() => {
    isInsideDetailViewRef.current = isInsideDetailView;
  }, [isInsideDetailView]);

  // Root Edge Guard: When user is at the root (historyIndex === 0 and !isInsideDetailView),
  // prevent iOS Safari edge-swipe from navigating back to external sites/closing app.
  useEffect(() => {
    if (typeof window === 'undefined') return;

    const handleEdgeTouch = (e) => {
      if (historyIndexRef.current === 0 && !isInsideDetailViewRef.current) {
        if (e.touches && e.touches.length === 1 && e.touches[0].clientX <= 20) {
          e.preventDefault();
        }
      }
    };

    window.addEventListener('touchstart', handleEdgeTouch, { passive: false });
    return () => window.removeEventListener('touchstart', handleEdgeTouch);
  }, []);

  const currentTabIndex = MAIN_TABS.indexOf(activeTab);

  const handleSwipeLeft = useCallback(() => {
    if (isInsideDetailView || isLyricsOpen) return;
    const currentIndex = MAIN_TABS.indexOf(activeTab);
    if (currentIndex !== -1 && currentIndex < MAIN_TABS.length - 1) {
      handleSelectTab(MAIN_TABS[currentIndex + 1]);
    }
  }, [isInsideDetailView, isLyricsOpen, activeTab, handleSelectTab]);

  const handleSwipeRight = useCallback(() => {
    if (isInsideDetailView) {
      handleGoBack();
      return;
    }
    if (isLyricsOpen) return;
    const currentIndex = MAIN_TABS.indexOf(activeTab);
    if (currentIndex > 0) {
      handleSelectTab(MAIN_TABS[currentIndex - 1]);
    }
  }, [isInsideDetailView, isLyricsOpen, handleGoBack, activeTab, handleSelectTab]);

  const { dragOffset: mobileSwipeOffset, isDragging: isMobileSwiping } = useSwipeGesture({
    onSwipeLeft: handleSwipeLeft,
    onSwipeRight: handleSwipeRight,
    onEdgeSwipeRight: isInsideDetailView ? handleGoBack : undefined,
    canSwipeLeft: !isInsideDetailView && currentTabIndex < MAIN_TABS.length - 1,
    canSwipeRight: isInsideDetailView ? true : currentTabIndex > 0,
    enabled: !isMobileNowPlayingOpen && !isLyricsOpen,
  });

  // Global Keyboard & Mouse Button Event Listeners
  useEffect(() => {
    const handleKeyDown = (e) => {
      const isMod = e.ctrlKey || e.metaKey;
      const keyLower = e.key.toLowerCase();
      const isTargetInput =
        ['INPUT', 'TEXTAREA', 'SELECT'].includes(e.target.tagName) ||
        e.target.isContentEditable ||
        e.target.closest('input, textarea, select, [contenteditable="true"]');

      // 1. Chords available even while focused in inputs (or globally)
      if (isMod && e.shiftKey && keyLower === 'k') {
        // Focus Search Input: Ctrl + Shift + K / Cmd + Shift + K
        e.preventDefault();
        const searchInput = document.getElementById('global-search-input');
        if (searchInput) {
          setIsLyricsOpen(false);
          searchInput.focus();
          searchInput.select();
        }
        return;
      }

      if (isMod && !e.shiftKey && keyLower === 'k') {
        // Global Command Palette / Quick Search Modal: Ctrl + K or Cmd + K
        e.preventDefault();
        setIsCommandPaletteOpen((prev) => !prev);
        return;
      }

      if (isMod && e.shiftKey && keyLower === 'l') {
        // Toggle Karaoke Mode: Ctrl + Shift + L / Cmd + Shift + L
        e.preventDefault();
        const turningOn = !isKaraokeMode;
        toggleKaraoke().then((success) => {
          if (turningOn && success) {
            setIsLyricsOpen(true);
          }
        });
        return;
      }

      if (isMod && !e.shiftKey && keyLower === 'l') {
        // Toggle Lyrics: Ctrl + L / Cmd + L (suppresses browser URL bar focus)
        e.preventDefault();
        setIsLyricsOpen((prev) => !prev);
        return;
      }

      if (isMod && !e.shiftKey && keyLower === 'p') {
        // Toggle Picture-in-Picture: Ctrl + P / Cmd + P (suppresses browser print dialog)
        e.preventDefault();
        togglePiP();
        return;
      }

      if (isDevUnlocked && isMod && e.shiftKey && keyLower === 'd') {
        // Toggle Experimental Flags: Ctrl + Shift + D / Cmd + Shift + D
        e.preventDefault();
        setIsFlagsModalOpen((prev) => !prev);
        return;
      }

      if (isDevUnlocked && e.altKey && keyLower === 'c') {
        // Toggle Component Inspector: Alt + C
        e.preventDefault();
        if (toggleComponentInspector) toggleComponentInspector();
        return;
      }

      if (e.altKey && keyLower === 'b') {
        // Toggle Bulletin & Announcements: Alt + B
        e.preventDefault();
        setIsBulletinOpen((prev) => !prev);
        return;
      }

      // Do NOT intercept single-key navigation or typing when user is in any form input / editable field
      if (isTargetInput) {
        return;
      }

      // Settings Menu: Ctrl + , or Cmd + ,
      if (isMod && e.key === ',') {
        e.preventDefault();
        setSettingsInitialTab('account');
        setIsSettingsOpen((prev) => !prev);
        return;
      }

      // Keyboard Shortcuts Cheat Sheet: ? or /
      if (!isMod && !e.altKey && (e.key === '?' || e.key === '/')) {
        e.preventDefault();
        setSettingsInitialTab('shortcuts');
        setIsSettingsOpen((prev) => !prev);
        return;
      }

      // History Navigation: Alt + Left / Right Arrow
      if (e.altKey && e.key === 'ArrowLeft') {
        e.preventDefault();
        handleGoBack();
        return;
      }
      if (e.altKey && e.key === 'ArrowRight') {
        e.preventDefault();
        handleGoForward();
        return;
      }

      // Home Navigation: Home key, Ctrl/Cmd + Home, or 'h' / 'H'
      if (e.key === 'Home' || (isMod && e.key === 'Home') || (!isMod && !e.altKey && keyLower === 'h')) {
        e.preventDefault();
        handleGoHome();
        return;
      }

      // Search Focus: 's' / 'S' (chords: Ctrl + Shift + K / Cmd + Shift + K)
      if (!isMod && !e.altKey && keyLower === 's') {
        e.preventDefault();
        const searchInput = document.getElementById('global-search-input');
        if (searchInput) {
          setIsLyricsOpen(false);
          searchInput.focus();
          searchInput.select();
        }
        return;
      }

      // Toggle Lyrics (Single Key L)
      if (!isMod && !e.altKey && !e.shiftKey && keyLower === 'l') {
        e.preventDefault();
        if (document.fullscreenElement) {
          if (document.exitFullscreen) {
            document.exitFullscreen().catch(() => {});
          } else if (document.webkitExitFullscreen) {
            document.webkitExitFullscreen().catch(() => {});
          }
        }
        setIsLyricsOpen((prev) => !prev);
        return;
      }

      // Toggle Fullscreen Lyrics Mode (Single Key F)
      if (!isMod && !e.altKey && !e.shiftKey && keyLower === 'f') {
        e.preventDefault();
        const isCurrentlyFs = Boolean(
          document.fullscreenElement ||
          document.webkitFullscreenElement ||
          document.mozFullScreenElement ||
          document.msFullscreenElement
        );

        if (isCurrentlyFs) {
          if (document.exitFullscreen) {
            document.exitFullscreen().catch(() => {});
          } else if (document.webkitExitFullscreen) {
            document.webkitExitFullscreen().catch(() => {});
          }
        } else {
          lyricsOpenedByFsRef.current = !isLyricsOpen;
          if (!isLyricsOpen) {
            flushSync(() => {
              setIsLyricsOpen(true);
            });
          }
          const rootEl = document.querySelector('[data-dev-component="LyricsView"]');
          if (rootEl) {
            if (rootEl.requestFullscreen) {
              rootEl.requestFullscreen().catch((err) => console.warn('Native fullscreen request error:', err));
            } else if (rootEl.webkitRequestFullscreen) {
              rootEl.webkitRequestFullscreen().catch((err) => console.warn('Webkit fullscreen request error:', err));
            }
          }
        }
        return;
      }

      // Toggle Karaoke Mode (Single Key K)
      if (!isMod && !e.altKey && !e.shiftKey && keyLower === 'k') {
        e.preventDefault();
        const turningOn = !isKaraokeMode;
        toggleKaraoke().then((success) => {
          if (turningOn && success) {
            setIsLyricsOpen(true);
          }
        });
        return;
      }

      // Toggle PiP (Single Key P - isolated from Shift+P which is Previous Track)
      if (!isMod && !e.altKey && !e.shiftKey && keyLower === 'p') {
        e.preventDefault();
        togglePiP();
        return;
      }

      if (isMod && (e.code === 'ArrowUp' || e.key === 'ArrowUp')) {
        e.preventDefault();
        setVolume(Math.min(1, volume + 0.05));
      } else if (isMod && (e.code === 'ArrowDown' || e.key === 'ArrowDown')) {
        e.preventDefault();
        setVolume(Math.max(0, volume - 0.05));
      } else if (isMod && (e.code === 'ArrowLeft' || e.key === 'ArrowLeft')) {
        e.preventDefault();
        prevTrack();
      } else if (isMod && (e.code === 'ArrowRight' || e.key === 'ArrowRight')) {
        e.preventDefault();
        nextTrack();
      } else if (e.code === 'Space') {
        e.preventDefault();
        togglePlay();
      } else if (e.shiftKey && (e.code === 'ArrowLeft' || e.key === 'ArrowLeft')) {
        e.preventDefault();
        seek(Math.max(0, currentTime - 10));
      } else if (e.shiftKey && (e.code === 'ArrowRight' || e.key === 'ArrowRight')) {
        e.preventDefault();
        seek(Math.min(duration || 100, currentTime + 10));
      } else if (e.code === 'ArrowLeft' || e.key === 'ArrowLeft') {
        e.preventDefault();
        seek(Math.max(0, currentTime - 5));
      } else if (e.code === 'ArrowRight' || e.key === 'ArrowRight') {
        e.preventDefault();
        seek(Math.min(duration || 100, currentTime + 5));
      } else if (keyLower === 'm') {
        e.preventDefault();
        toggleMute();
      } else if (e.shiftKey && keyLower === 'n') {
        e.preventDefault();
        nextTrack();
      } else if (e.shiftKey && keyLower === 'p') {
        e.preventDefault();
        prevTrack();
      }
    };

    // Mouse back & forward buttons: button 3 is back, button 4 is forward
    const handleMouseUp = (e) => {
      if (e.button === 3) {
        e.preventDefault();
        handleGoBack();
      } else if (e.button === 4) {
        e.preventDefault();
        handleGoForward();
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('mouseup', handleMouseUp);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('mouseup', handleMouseUp);
    };
  }, [handleGoBack, handleGoForward, handleGoHome, togglePlay, seek, currentTime, duration, volume, setVolume, toggleMute, nextTrack, prevTrack, toggleKaraoke, togglePiP, isLyricsOpen]);

  // Handle cleanup if fullscreen lyrics was launched via global F shortcut
  useEffect(() => {
    const handleFsChange = () => {
      const isFs = Boolean(
        document.fullscreenElement ||
        document.webkitFullscreenElement ||
        document.mozFullScreenElement ||
        document.msFullscreenElement
      );
      if (!isFs && lyricsOpenedByFsRef.current) {
        lyricsOpenedByFsRef.current = false;
        setIsLyricsOpen(false);
      }
    };

    document.addEventListener('fullscreenchange', handleFsChange);
    document.addEventListener('webkitfullscreenchange', handleFsChange);
    return () => {
      document.removeEventListener('fullscreenchange', handleFsChange);
      document.removeEventListener('webkitfullscreenchange', handleFsChange);
    };
  }, []);

  // Global Context Menu Interceptor (replaces browser right-click)
  useEffect(() => {
    const handleGlobalContextMenu = (e) => {
      if (['INPUT', 'TEXTAREA'].includes(e.target.tagName)) return;
      // If clicked inside an interactive element that handled context menu, prevent default
      e.preventDefault();
    };

    window.addEventListener('contextmenu', handleGlobalContextMenu);
    return () => window.removeEventListener('contextmenu', handleGlobalContextMenu);
  }, []);

  // Resolve Entity Detail Title for dynamic browser tab title
  useEffect(() => {
    let isCancelled = false;

    if (activeTab === 'album-detail' && selectedAlbumId) {
      const found = albums.find((a) => a.id === selectedAlbumId);
      if (found?.title) {
        setDetailTitle(found.title);
      } else {
        fetch(`/api/albums/${selectedAlbumId}`)
          .then((res) => res.json())
          .then((data) => {
            if (!isCancelled && data?.title) {
              setDetailTitle(data.title);
            }
          })
          .catch(() => {});
      }
    } else if (activeTab === 'artist-detail' && selectedArtistId) {
      fetch(`/api/artists/${selectedArtistId}`)
        .then((res) => res.json())
        .then((data) => {
          if (!isCancelled && data?.name) {
            setDetailTitle(data.name);
          }
        })
        .catch(() => {});
    } else if (activeTab === 'playlist-detail' && selectedPlaylistId) {
      const found = playlists.find((p) => p.id === selectedPlaylistId);
      if (found?.name) {
        setDetailTitle(found.name);
      } else {
        fetch(`/api/playlists/${selectedPlaylistId}`, { credentials: 'include' })
          .then((res) => res.json())
          .then((data) => {
            if (!isCancelled && data?.name) {
              setDetailTitle(data.name);
            }
          })
          .catch(() => {});
      }
    } else {
      setDetailTitle('');
    }

    return () => {
      isCancelled = true;
    };
  }, [activeTab, selectedAlbumId, selectedArtistId, selectedPlaylistId, albums, playlists]);

  // Dynamic Browser Tab Document Title Synchronization
  useEffect(() => {
    if (isPlaying && currentTrack) {
      const title = currentTrack.title || 'Unknown Title';
      const artist = currentTrack.artist_name || currentTrack.artist || 'Unknown Artist';
      document.title = `${title} • ${artist} | MattLab Music`;
      return;
    }

    let pageTitle = '';
    if (isLyricsOpen) {
      pageTitle = 'Lyrics';
    } else if (isSettingsOpen) {
      pageTitle = 'Settings';
    } else if (isUserManagementOpen) {
      pageTitle = 'User Management';
    } else if (isRequestMusicOpen) {
      pageTitle = 'Request Music';
    } else if (isImportSpotifyOpen) {
      pageTitle = 'Import Spotify';
    } else {
      switch (activeTab) {
        case 'search':
          pageTitle = searchQuery.trim() ? `Search "${searchQuery.trim()}"` : 'Search';
          break;
        case 'favorites':
          pageTitle = 'Favorites';
          break;
        case 'albums':
          pageTitle = 'Albums';
          break;
        case 'artists':
          pageTitle = 'Artists';
          break;
        case 'album-detail':
          pageTitle = detailTitle || 'Album';
          break;
        case 'artist-detail':
          pageTitle = detailTitle || 'Artist';
          break;
        case 'playlist-detail':
          pageTitle = detailTitle || 'Playlist';
          break;
        case 'user-profile':
          pageTitle = 'User Profile';
          break;
        case 'home':
        default:
          pageTitle = '';
          break;
      }
    }

    document.title = pageTitle ? `${pageTitle} • MattLab Music` : 'MattLab Music';
  }, [
    isPlaying,
    currentTrack?.id,
    currentTrack?.title,
    currentTrack?.artist_name,
    currentTrack?.artist,
    activeTab,
    detailTitle,
    searchQuery,
    isLyricsOpen,
    isSettingsOpen,
    isUserManagementOpen,
    isRequestMusicOpen,
    isImportSpotifyOpen,
  ]);

  const handleOpenContextMenu = (e, type, data) => {
    e.preventDefault();
    e.stopPropagation();
    setContextMenu({
      isOpen: true,
      x: e.clientX,
      y: e.clientY,
      type,
      data,
    });
  };

  const handleCloseContextMenu = () => {
    setContextMenu((prev) => ({ ...prev, isOpen: false }));
  };

  // Nav Handlers
  const handleSearchChange = (val) => {
    setSearchQuery(val);
  };

  const handleClearSearch = () => {
    setSearchQuery('');
    if (activeTab === 'search') {
      if (canGoBack) {
        handleGoBack();
      } else {
        handleGoHome();
      }
    }
  };

  const handleFocusSearch = () => {
    // TopBar displays self-contained floating search without unmounting the current view
  };

  const handleSelectAlbum = (albumId) => {
    setIsLyricsOpen(false);
    navigateTo({ tab: 'album-detail', albumId, isLyricsOpen: false });
  };

  const handleSelectArtist = (artistId) => {
    setIsLyricsOpen(false);
    navigateTo({ tab: 'artist-detail', artistId, isLyricsOpen: false });
  };

  const handleSelectPlaylist = (playlistId) => {
    setIsLyricsOpen(false);
    navigateTo({ tab: 'playlist-detail', playlistId, isLyricsOpen: false });
  };

  // Logged-in User Seamless Handoff & Expiration Immunity for Share Links
  useEffect(() => {
    if (!isAuthenticated || (!shareToken && !sharePlaylistToken)) return;

    const shareType = sharePlaylistToken ? 'playlist' : 'track';
    const tokenVal = sharePlaylistToken || shareToken;
    const key = `${shareType}:${tokenVal}`;
    if (resolvedShareRef.current === key) return;
    resolvedShareRef.current = key;

    try {
      sessionStorage.removeItem('mattlab_pending_share_url');
    } catch (_) {}

    if (typeof window !== 'undefined' && window.location.pathname.startsWith('/share/')) {
      window.history.replaceState(null, '', '/');
    }

    fetch(`/api/share/resolve/${shareType}/${tokenVal}`, { credentials: 'include' })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (!data) {
          showToast('⚠️ Shared link could not be found.');
          return;
        }
        if (data.type === 'track' && data.track) {
          playTrack(data.track, [data.track], 0);
          if (data.expired_for_public) {
            showToast(`🔓 Public link expired for guests — opened "${data.track.title}" via your MattLab account`);
          } else {
            showToast(`🎵 Playing shared song: ${data.track.title}`);
          }
        } else if (data.type === 'playlist' && data.playlist_id) {
          handleSelectPlaylist(data.playlist_id);
          if (data.expired_for_public) {
            showToast(`🔓 Public link expired for guests — opened "${data.name}" via your MattLab account`);
          } else {
            showToast(`📋 Opened shared playlist: ${data.name}`);
          }
        }
      })
      .catch(() => {});
  }, [isAuthenticated, shareToken, sharePlaylistToken]);

  const handleSelectUser = (userId) => {
    setIsLyricsOpen(false);
    navigateTo({ tab: 'user-profile', userId, isLyricsOpen: false });
  };

  const handleToggleLyrics = (open) => {
    setIsLyricsOpen(open);
  };

  const handleCloseNowPlaying = useCallback(() => {
    setIsMobileNowPlayingOpen(false);
    const returnTab = previousTabBeforePlayingRef.current && previousTabBeforePlayingRef.current !== 'playing'
      ? previousTabBeforePlayingRef.current
      : 'home';
    navigateTo({ tab: returnTab, isLyricsOpen: false });
  }, [navigateTo]);

  const handleRefreshScan = async () => {
    try {
      await fetch('/api/scan', { method: 'POST' });
      setTimeout(() => {
        fetchStats();
        fetchAlbums();
      }, 2000);
    } catch (err) {
      console.error('Scan trigger failed:', err);
    }
  };

  const handleOpenCreatePlaylist = () => {
    setIsCreatePlaylistOpen(true);
  };

  const handleCloseCreatePlaylist = useCallback(() => {
    setIsCreatePlaylistOpen(false);
  }, []);

  const handleOpenImportSpotify = () => {
    setIsImportSpotifyOpen(true);
  };

  const handleCloseImportSpotify = useCallback(() => {
    setIsImportSpotifyOpen(false);
  }, []);

  const handleImportSpotify = async ({ url, urls, custom_name, auto_download, auto_sync, destination, target_playlist_id }) => {
    const res = await fetch('/api/spotify/import', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify({ url, urls, custom_name, auto_download, auto_sync, destination, target_playlist_id }),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      const detail = err.detail;
      if (detail && typeof detail === 'object') {
        const customErr = new Error(detail.message || 'Failed to import Spotify playlist');
        customErr.code = detail.code;
        throw customErr;
      }
      throw new Error(detail || 'Failed to import Spotify playlist');
    }
    const data = await res.json();
    await fetchPlaylists();
    if (data.playlist_id) {
      handleSelectPlaylist(data.playlist_id);
    }
    if (data.destination === 'library') {
      showToast(`✨ Queued ${data.new_tracks_queued || data.total_tracks} track(s) for library download!`);
    } else if (data.target_playlist_id || data.is_merged) {
      showToast(`✨ Merged into "${data.name}" (${data.new_tracks_added} new tracks added, ${data.duplicates_skipped} duplicates skipped)!`);
    } else if (data.is_collection) {
      showToast(`✨ Merged ${data.sources_count} playlists into "${data.name}" (${data.total_tracks} tracks, ${data.duplicates_skipped} duplicates skipped)!`);
    } else {
      showToast(`✨ Imported "${data.name}" (${data.total_tracks} tracks)!`);
    }
    return data;
  };

  const handleCreatePlaylist = async (name) => {
    if (!name || !name.trim()) return;
    try {
      const res = await fetch('/api/playlists', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ name: name.trim() }),
      });
      const data = await res.json();
      await fetchPlaylists();
      handleSelectPlaylist(data.id);
      showToast(`✨ Created playlist "${name.trim()}"`);
    } catch (err) {
      console.error('Failed to create playlist:', err);
    }
  };

  const handlePlaylistDeleted = (deletedId) => {
    fetchPlaylists();
    if (!deletedId || selectedPlaylistId === deletedId) {
      handleGoHome();
    }
  };

  const handleConfirmDeletePlaylist = async () => {
    if (!playlistToDelete) return;
    const deletedName = playlistToDelete.name;
    try {
      setIsDeletingPlaylist(true);
      const res = await fetch(`/api/playlists/${playlistToDelete.id}`, { method: 'DELETE', credentials: 'include' });
      if (res.ok) {
        handlePlaylistDeleted(playlistToDelete.id);
        showToast(`🗑️ Deleted playlist "${deletedName}"`);
      }
    } catch (err) {
      console.error('Failed to delete playlist:', err);
    } finally {
      setIsDeletingPlaylist(false);
      setPlaylistToDelete(null);
    }
  };

  const handleConfirmRenamePlaylist = async (newName) => {
    if (!playlistToRename || !newName.trim()) return;
    try {
      setIsRenamingPlaylist(true);
      const res = await fetch(`/api/playlists/${playlistToRename.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ name: newName.trim() }),
      });
      if (res.ok) {
        await fetchPlaylists();
        showToast(`✏️ Renamed playlist to "${newName.trim()}"`);
      }
    } catch (err) {
      console.error('Failed to rename playlist:', err);
    } finally {
      setIsRenamingPlaylist(false);
      setPlaylistToRename(null);
    }
  };

  const handleConfirmTakeOwnership = async () => {
    if (!playlistToTakeOwnership) return;
    try {
      setIsTakingOwnership(true);
      const res = await fetch(`/api/playlists/${playlistToTakeOwnership.id}/take-ownership`, {
        method: 'POST',
        credentials: 'include',
      });
      if (res.ok) {
        await fetchPlaylists();
        setPlaylistRefreshTrigger((prev) => prev + 1);
        if (showToast) {
          showToast(`✨ You now own "${playlistToTakeOwnership.name}". Unlinked from Spotify.`);
        }
      } else {
        const errData = await res.json().catch(() => ({}));
        if (showToast) {
          showToast(`⚠️ ${errData.detail || 'Failed to take ownership of playlist'}`);
        }
      }
    } catch (err) {
      console.error('Failed to take ownership:', err);
      if (showToast) {
        showToast('⚠️ Failed to take ownership of playlist');
      }
    } finally {
      setIsTakingOwnership(false);
      setPlaylistToTakeOwnership(null);
    }
  };

  const handleLibraryUpdated = useCallback(() => {
    fetchStats();
    fetchAlbums();
    fetchPlaylists();
    setSearchRefreshTrigger((prev) => prev + 1);
  }, []);

  const handleAddTrackToPlaylist = async (playlistId, trackIdOrIds) => {
    try {
      const isArray = Array.isArray(trackIdOrIds);
      const payload = isArray ? { track_ids: trackIdOrIds } : { track_id: trackIdOrIds };
      const res = await fetch(`/api/playlists/${playlistId}/tracks`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      
      // Immediate optimistic update of playlist track counter
      if (!data?.already_exists && data?.track_count !== undefined) {
        setPlaylists((prev) =>
          prev.map((p) =>
            p.id === playlistId ? { ...p, track_count: data.track_count } : p
          )
        );
      }
      
      await fetchPlaylists();
      return data;
    } catch (err) {
      console.error('Failed to add track(s) to playlist:', err);
      return null;
    }
  };

  // Auth Guard Views
  if (isAuthLoading) {
    return (
      <div className="flex flex-col items-center justify-center h-screen w-screen bg-surface-base text-content-primary select-none">
        <MattLabLogo
          variant="badge"
          bgColor="var(--brand-primary)"
          color="var(--surface-base)"
          className="w-16 h-16 rounded-full shadow-2xl mb-4 animate-pulse"
        />
        <div className="text-sm font-semibold text-content-secondary">
          Connecting to MattLab Music...
        </div>
      </div>
    );
  }

  if (setupRequired) {
    return <SetupAdminModal />;
  }

  // Public Share Views ONLY when NOT logged in (logged-in users are handed off to native app)
  if (!isAuthenticated) {
    if (sharePlaylistToken) {
      return (
        <PublicSharePlaylistPlayer
          shareToken={sharePlaylistToken}
          onOpenApp={() => {
            window.location.href = '/';
          }}
        />
      );
    }
    if (shareToken) {
      return (
        <PublicSharePlayer
          shareToken={shareToken}
          onOpenApp={() => {
            window.location.href = '/';
          }}
        />
      );
    }
    return <LoginModal />;
  }

  return (
    <div className="flex flex-col h-screen h-[100dvh] w-screen bg-surface-base overflow-hidden select-none text-content-primary font-sans">
      {/* 1. Top Global Navigation Bar (64px) */}
      <TopBar
        searchQuery={searchQuery}
        setSearchQuery={handleSearchChange}
        onClearSearch={handleClearSearch}
        onFocusSearch={handleFocusSearch}
        onGoHome={handleGoHome}
        stats={stats}
        onRefreshScan={handleRefreshScan}
        onRequestMusic={() => handleOpenRequestMusic(searchQuery || '')}
        onSelectAlbum={handleSelectAlbum}
        onSelectArtist={handleSelectArtist}
        onContextMenu={handleOpenContextMenu}
        onOpenUserManagement={() => setIsUserManagementOpen(true)}
        onOpenSettings={(tab) => handleOpenSettings(tab || 'account')}
        canGoBack={canGoBack}
        canGoForward={canGoForward}
        onGoBack={handleGoBack}
        onGoForward={handleGoForward}
        hasNotifications={hasResolvedNotifications}
        onOpenBulletin={() => setIsBulletinOpen(true)}
        bulletinUnreadCount={bulletinUnreadCount}
        onSelectUser={handleSelectUser}
        onOpenCommandPalette={() => setIsCommandPaletteOpen(true)}
      />

      {/* 2. Three Floating Islands Body (Full-bleed on mobile, 3 Islands on Desktop) */}
      <div className="flex-1 min-h-0 flex md:gap-2 p-0 md:p-2 bg-surface-base overflow-hidden relative">
        {/* Island 1: Left Panel ("Your Library") */}
        <LibrarySidebar
          width={leftSidebarWidth}
          activeTab={activeTab}
          setActiveTab={handleSelectTab}
          playlists={playlists}
          selectedPlaylistId={selectedPlaylistId}
          onSelectPlaylist={handleSelectPlaylist}
          onCreatePlaylistPrompt={handleOpenCreatePlaylist}
          onImportSpotifyPrompt={handleOpenImportSpotify}
          onAddTrackToPlaylist={handleAddTrackToPlaylist}
          onReorderPlaylists={(updated) => setPlaylists(updated)}
          stats={stats}
          isMobileOpen={isMobileLibraryOpen}
          onCloseMobile={() => setIsMobileLibraryOpen(false)}
          onContextMenu={handleOpenContextMenu}
        />

        {/* Left Resize Handle */}
        <ResizeHandle
          isDragging={isResizingLeft}
          onMouseDown={handleStartResizeLeft}
          onTouchStart={handleStartResizeLeft}
          onDoubleClick={handleResetLeftWidth}
          className="hidden md:flex"
        />

        {/* Island 2: Center Panel (Main Stage / Content Area - Full-bleed on mobile, Seamless Background) */}
        <main
          ref={mainContentRef}
          onScroll={(e) => {
            if (!isLyricsOpen) {
              savedScrollBeforeLyricsRef.current = e.currentTarget.scrollTop;
            }
          }}
          style={
            mobileSwipeOffset !== 0
              ? {
                  transform: `translateX(${mobileSwipeOffset}px)`,
                  transition: isMobileSwiping ? 'none' : 'transform 200ms cubic-bezier(0.25, 1, 0.5, 1)',
                  willChange: 'transform',
                }
              : {
                  transition: 'transform 200ms cubic-bezier(0.25, 1, 0.5, 1)',
                }
          }
          className={`flex-1 min-w-0 max-w-full bg-black md:bg-surface-island rounded-none md:rounded-lg overflow-y-auto overflow-x-hidden flex flex-col h-full border-0 md:border md:border-border-subtle relative ${isLyricsOpen ? 'pb-0' : 'pb-24'} md:pb-0`}
        >
          {/* Synchronized Lyrics Immersion Mode */}
          {isLyricsOpen && (
            <LyricsView onClose={() => setIsLyricsOpen(false)} />
          )}

          {/* Keep active tab view mounted (hidden while Lyrics View is open) to preserve scroll position & local state */}
          <div className={isLyricsOpen ? 'hidden' : 'contents'}>
              {activeTab === 'home' && (
                <HomeShelves
                  onSelectAlbum={handleSelectAlbum}
                  onSelectArtist={handleSelectArtist}
                  onShowAllAlbums={() => handleSelectTab('albums')}
                  onShowAllArtists={() => handleSelectTab('artists')}
                  onContextMenu={handleOpenContextMenu}
                />
              )}

              {activeTab === 'albums' && (
                <div className="p-4 sm:p-6">
                  <div className="flex items-center justify-between mb-6">
                    <div>
                      <h2 className="text-2xl font-black text-content-primary tracking-tight">All Albums</h2>
                      <p className="text-xs text-content-secondary mt-0.5">Explore your entire deduplicated collection</p>
                    </div>
                  </div>
                  <AlbumGrid
                    albums={albums}
                    onSelectAlbum={handleSelectAlbum}
                    onSelectArtist={handleSelectArtist}
                    onContextMenu={handleOpenContextMenu}
                    isLoading={isLoadingAlbums}
                  />
                </div>
              )}

              {activeTab === 'artists' && (
                <div className="p-4 sm:p-6">
                  <h2 className="text-2xl font-black text-white mb-6 tracking-tight">All Artists</h2>
                  <ArtistsView 
                    onSelectArtist={handleSelectArtist}
                    onContextMenu={handleOpenContextMenu}
                  />
                </div>
              )}

              {activeTab === 'artist-detail' && selectedArtistId && (
                <div className="p-4 sm:p-6">
                  <ArtistDetail
                    artistId={selectedArtistId}
                    onBack={handleGoBack}
                    onSelectAlbum={handleSelectAlbum}
                    onAddToPlaylist={(track) => setModalTrack(track)}
                    onContextMenu={handleOpenContextMenu}
                  />
                </div>
              )}

              {activeTab === 'search' && (
                <div className="p-4 sm:p-6">
                  <SearchView
                    query={searchQuery}
                    setQuery={handleSearchChange}
                    onSelectAlbum={handleSelectAlbum}
                    onSelectArtist={handleSelectArtist}
                    onAddToPlaylist={(track) => setModalTrack(track)}
                    onContextMenu={handleOpenContextMenu}
                    onRequestMusic={(q) => handleOpenRequestMusic(q || searchQuery || '')}
                    refreshTrigger={searchRefreshTrigger}
                  />
                </div>
              )}

              {activeTab === 'album-detail' && selectedAlbumId && (
                <div className="p-4 sm:p-6">
                  <AlbumDetail
                    albumId={selectedAlbumId}
                    onBack={handleGoBack}
                    onAddToPlaylist={(track) => setModalTrack(track)}
                    onPlaylistCreated={fetchPlaylists}
                    onSelectArtist={handleSelectArtist}
                    onContextMenu={handleOpenContextMenu}
                  />
                </div>
              )}

              {activeTab === 'favorites' && (
                <div className="w-full">
                  <FavoritesView 
                    onSelectAlbum={handleSelectAlbum}
                    onSelectArtist={handleSelectArtist}
                    onAddToPlaylist={(track) => setModalTrack(track)}
                    onContextMenu={handleOpenContextMenu}
                  />
                </div>
              )}

              {activeTab === 'playlist-detail' && (
                <div className="w-full">
                  {selectedPlaylistId ? (
                    <PlaylistDetail
                      playlistId={selectedPlaylistId}
                      refreshTrigger={playlistRefreshTrigger}
                      onBack={handleGoBack}
                      onPlaylistDeleted={handlePlaylistDeleted}
                      onPlaylistUpdated={fetchPlaylists}
                      onSelectAlbum={handleSelectAlbum}
                      onSelectArtist={handleSelectArtist}
                      onContextMenu={handleOpenContextMenu}
                      onPromptTakeOwnership={(pl) => setPlaylistToTakeOwnership(pl)}
                      onSharePlaylist={handleSharePlaylist}
                      onPlaylistCloned={() => fetchPlaylists()}
                      showToast={showToast}
                    />
                  ) : (
                    <div className="p-8 text-center text-content-secondary">
                      <h3 className="text-lg font-bold text-content-primary mb-2">No playlist selected</h3>
                      <button onClick={handleGoHome} className="text-xs text-brand-500 hover:underline font-bold">
                        ← Return Home
                      </button>
                    </div>
                  )}
                </div>
              )}

              {activeTab === 'library' && (
                <div className="w-full">
                  <LibraryView
                    playlists={playlists}
                    onSelectPlaylist={handleSelectPlaylist}
                    onSelectTab={handleSelectTab}
                    onCreatePlaylistPrompt={handleOpenCreatePlaylist}
                    onImportSpotifyPrompt={handleOpenImportSpotify}
                    onContextMenu={handleOpenContextMenu}
                    stats={stats}
                  />
                </div>
              )}

              {activeTab === 'user-profile' && selectedProfileUserId && (
                <div className="w-full">
                  <UserProfileView
                    userId={selectedProfileUserId}
                    onBack={handleGoBack}
                    onSelectPlaylist={handleSelectPlaylist}
                    onSelectAlbum={handleSelectAlbum}
                    onSelectArtist={handleSelectArtist}
                    onPlaylistCloned={fetchPlaylists}
                  />
                </div>
              )}

              {/* Universal Informational & Action Footer */}
              <Footer
                stats={stats}
                onOpenBugReport={() => setIsBugReportModalOpen(true)}
                onRequestMusic={() => handleOpenRequestMusic('')}
                onOpenShortcuts={() => handleOpenSettings('shortcuts')}
                onRefreshScan={handleRefreshScan}
                hasResolvedIssues={hasResolvedNotifications}
              />
          </div>
        </main>

        {/* Right Resize Handle (only when Queue Island is open) */}
        {isQueueOpen && (
          <ResizeHandle
            isDragging={isResizingRight}
            onMouseDown={handleStartResizeRight}
            onTouchStart={handleStartResizeRight}
            onDoubleClick={handleResetRightWidth}
            className="hidden lg:flex"
          />
        )}

        {/* Island 3: Right Panel ("Play Queue" / Context Drawer) */}
        <QueueIsland
          width={rightSidebarWidth}
          isOpen={isQueueOpen}
          onClose={() => setIsQueueOpen(false)}
          onDiscoverMusic={handleGoHome}
          onSelectAlbum={handleSelectAlbum}
          onSelectArtist={handleSelectArtist}
          onContextMenu={handleOpenContextMenu}
        />
      </div>

      {/* 3. Persistent Bottom Bar (Floating Frosted Glass on Mobile, Persistent Docked on Desktop) */}
      <div className="shrink-0 z-40 fixed md:relative bottom-0 left-0 right-0 pointer-events-none md:pointer-events-auto">
        <PlayerBar
          isQueueOpen={isQueueOpen}
          setIsQueueOpen={setIsQueueOpen}
          isLyricsOpen={isLyricsOpen}
          setIsLyricsOpen={handleToggleLyrics}
          isMiniPlayerOpen={isMiniPlayerOpen}
          setIsMiniPlayerOpen={setIsMiniPlayerOpen}
          onSelectAlbum={handleSelectAlbum}
          onSelectArtist={handleSelectArtist}
          onContextMenu={handleOpenContextMenu}
          onSelectTab={handleSelectTab}
          onCloseNowPlaying={handleCloseNowPlaying}
          onShareTrack={handleShareTrack}
        />

        {/* Mobile Bottom Navigation Bar (Hidden when lyrics view is open) */}
        {!isLyricsOpen && (
          <MobileNav
            activeTab={activeTab}
            setActiveTab={(tab) => {
              handleSelectTab(tab);
            }}
          />
        )}
      </div>



      {/* Custom Right-Click Context Menu */}
      {contextMenu.isOpen && (
        <ContextMenu
          key={`${contextMenu.x}-${contextMenu.y}-${contextMenu.type}-${contextMenu.data?.id || ''}`}
          isOpen={contextMenu.isOpen}
          x={contextMenu.x}
          y={contextMenu.y}
          type={contextMenu.type}
          data={contextMenu.data}
          onClose={handleCloseContextMenu}
          onSelectAlbum={handleSelectAlbum}
          onSelectArtist={handleSelectArtist}
          onSelectPlaylist={handleSelectPlaylist}
          onSelectTab={handleSelectTab}
          onAddToPlaylist={(track) => setModalTrack(track)}
          onEditLyrics={(track) => setLyricsTrackToEdit(track)}
          onOpenLyrics={() => setIsLyricsOpen(true)}
          onPlaylistUpdated={fetchPlaylists}
          onPlaylistDeleted={handlePlaylistDeleted}
          onPromptDeletePlaylist={(pl) => setPlaylistToDelete(pl)}
          onPromptRenamePlaylist={(pl) => setPlaylistToRename(pl)}
          onPromptTakeOwnership={(pl) => setPlaylistToTakeOwnership(pl)}
          onCreatePlaylistPrompt={handleOpenCreatePlaylist}
          onImportSpotifyPrompt={handleOpenImportSpotify}
          onShareTrack={handleShareTrack}
          onSharePlaylist={handleSharePlaylist}
        />
      )}

      {/* Share Song / Playlist Modal */}
      <ShareModal
        track={trackToShare}
        playlist={playlistToShare}
        isOpen={isShareModalOpen}
        onClose={handleCloseShareModal}
      />

      {/* Add to Playlist Modal */}
      <AddToPlaylistModal
        track={modalTrack}
        isOpen={Boolean(modalTrack)}
        onClose={() => setModalTrack(null)}
        onPlaylistUpdated={fetchPlaylists}
      />

      {/* Edit / Add Lyrics Modal */}
      <EditLyricsModal
        isOpen={Boolean(lyricsTrackToEdit)}
        track={lyricsTrackToEdit}
        onClose={() => setLyricsTrackToEdit(null)}
        onLyricsSaved={(savedData, trackId) => {
          if (currentTrack?.id === trackId) {
            fetchTrackLyrics(trackId, true);
          }
        }}
      />

      {/* Create Playlist Modal (Integrated In-App UI) */}
      <CreatePlaylistModal
        isOpen={isCreatePlaylistOpen}
        onClose={handleCloseCreatePlaylist}
        onCreatePlaylist={handleCreatePlaylist}
      />

      {/* Import Spotify Playlist Modal */}
      <ImportSpotifyModal
        isOpen={isImportSpotifyOpen}
        onClose={handleCloseImportSpotify}
        onImportSpotify={handleImportSpotify}
        playlists={playlists}
      />

      {/* Request Music Modal (Lidarr + Torrent + Spotify Resolver) */}
      <RequestMusicModal
        isOpen={isRequestMusicOpen}
        initialQuery={requestMusicInitialQuery}
        onClose={() => {
          setIsRequestMusicOpen(false);
          setRequestMusicInitialQuery('');
          handleLibraryUpdated();
        }}
        onLibraryUpdated={handleLibraryUpdated}
        onSelectAlbum={handleSelectAlbum}
      />

      {/* Persistent & Resizable Floating Mini Player / Picture-in-Picture */}
      <FloatingMiniPlayer
        isOpen={isMiniPlayerOpen}
        onClose={() => setIsMiniPlayerOpen(false)}
      />

      {/* Global Quick Search Command Palette (Ctrl+K) */}
      <CommandPaletteModal
        isOpen={isCommandPaletteOpen}
        onClose={() => setIsCommandPaletteOpen(false)}
        onSelectUser={handleSelectUser}
        onSelectTab={handleSelectTab}
        onOpenBulletin={() => setIsBulletinOpen(true)}
        onOpenSettings={handleOpenSettings}
        onOpenUserManagement={() => setIsUserManagementOpen(true)}
        onOpenBugReport={() => setIsBugReportModalOpen(true)}
        onOpenFlags={() => setIsFlagsModalOpen(true)}
        onRequestMusic={(q) => handleOpenRequestMusic(q || '')}
        onRefreshScan={handleRefreshScan}
      />

      {/* Admin User Management Modal */}
      <UserManagementModal
        isOpen={isUserManagementOpen}
        onClose={() => setIsUserManagementOpen(false)}
      />

      {/* Settings & Keyboard Shortcuts Modal */}
      <SettingsModal
        isOpen={isSettingsOpen}
        initialTab={settingsInitialTab}
        onClose={() => setIsSettingsOpen(false)}
        stats={stats}
        onOpenUserManagement={() => {
          setIsSettingsOpen(false);
          setIsUserManagementOpen(true);
        }}
        onOpenBugReport={() => {
          setIsSettingsOpen(false);
          setIsBugReportModalOpen(true);
        }}
        hasResolvedIssues={hasResolvedNotifications}
        onMarkSeen={handleMarkResolvedSeen}
        onIssuesChanged={checkResolvedIssues}
        showToast={showToast}
      />

      {/* In-App Bug & Issue Reporting Modal */}
      <BugReportModal
        isOpen={isBugReportModalOpen}
        onClose={() => setIsBugReportModalOpen(false)}
        showToast={showToast}
        activeRoute={activeTab}
        hasResolvedIssues={hasResolvedNotifications}
        onMarkSeen={handleMarkResolvedSeen}
        onIssuesChanged={checkResolvedIssues}
      />

      {/* In-App Delete Playlist Confirmation Modal */}
      <ConfirmModal
        isOpen={Boolean(playlistToDelete)}
        title={`Delete "${playlistToDelete?.name}"?`}
        message="This will delete the playlist. Your actual audio files will remain safe in your library."
        confirmText="Delete"
        onConfirm={handleConfirmDeletePlaylist}
        onClose={() => setPlaylistToDelete(null)}
        isLoading={isDeletingPlaylist}
      />

      {/* In-App Rename Playlist Prompt Modal */}
      <PromptModal
        isOpen={Boolean(playlistToRename)}
        title="Rename Playlist"
        message={`Enter a new name for "${playlistToRename?.name}":`}
        initialValue={playlistToRename?.name || ''}
        placeholder="Playlist name"
        confirmText="Save"
        onConfirm={handleConfirmRenamePlaylist}
        onClose={() => setPlaylistToRename(null)}
        isLoading={isRenamingPlaylist}
      />

      {/* In-App Take Ownership Confirmation Modal */}
      <ConfirmModal
        isOpen={Boolean(playlistToTakeOwnership)}
        title={`Take ownership of "${playlistToTakeOwnership?.name}"?`}
        message="This will unlink the playlist from Spotify sync and turn it into a standard local playlist. All downloaded songs will be kept, and you will be able to rename, reorder, and add or remove tracks."
        confirmText="Take Ownership"
        onConfirm={handleConfirmTakeOwnership}
        onClose={() => setPlaylistToTakeOwnership(null)}
        isLoading={isTakingOwnership}
      />

      {/* Floating In-App Toast Notification */}
      {toastMessage && (
        <div className="fixed bottom-24 left-1/2 -translate-x-1/2 z-[100] bg-neutral-900/95 text-white border border-white/20 shadow-[0_12px_40px_rgba(0,0,0,0.7)] backdrop-blur-md text-xs font-semibold px-4 py-2.5 rounded-full flex items-center gap-2 animate-in fade-in slide-in-from-bottom-3 duration-200 pointer-events-none select-none ring-1 ring-white/10">
          {typeof toastMessage === 'string' && toastMessage.startsWith('⚠️') ? (
            <AlertCircle size={15} className="text-amber-400 shrink-0" />
          ) : typeof toastMessage === 'string' && /^(✅|🔄|🗑|✨|✏️|❤️|💔)/u.test(toastMessage) ? null : (
            <Check size={15} className="text-brand-500 shrink-0" />
          )}
          <span className="tracking-wide">
            {typeof toastMessage === 'string' && toastMessage.startsWith('⚠️')
              ? toastMessage.replace(/^⚠️\s*/, '')
              : toastMessage}
          </span>
        </div>
      )}

      {/* Floating Audio Telemetry Diagnostics HUD */}
      <AudioMetricsHUD />

      {/* Developer Component Inspector & Visual Architecture Overlay */}
      <ComponentInspectorOverlay />

      {/* Standalone Experimental Flags Modal (mattlab://flags) */}
      <ExperimentalFlagsModal
        isOpen={isFlagsModalOpen}
        onClose={() => setIsFlagsModalOpen(false)}
        showToast={showToast}
      />

      {/* Bulletin & Announcements Drawer */}
      <BulletinDrawer
        isOpen={isBulletinOpen}
        onClose={() => setIsBulletinOpen(false)}
        onUnreadCountChange={setBulletinUnreadCount}
        onSelectUser={handleSelectUser}
      />

      {/* Global Stylized Tooltip System */}
      <GlobalTooltip />
    </div>
  );
};

export const App = () => {
  return (
    <AuthProvider>
      <FlagsProvider>
        <PlayerProvider>
          <MainAppContent />
        </PlayerProvider>
      </FlagsProvider>
    </AuthProvider>
  );
};
