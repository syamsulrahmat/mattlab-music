import React, { useState, useEffect, useRef, useMemo, useCallback } from 'react';
import {
  Play, Pause, SkipBack, SkipForward, Volume2, VolumeX, Mic2, MicOff,
  Copy, Check, ExternalLink, Sparkles, Globe, Loader2, Music2,
  AlertCircle, RotateCcw, Shuffle, Search, X, Clock, ChevronDown
} from 'lucide-react';
import { MattLabLogo } from './MattLabLogo';
import { PlaylistCover } from './PlaylistCover';
import { parseLrc, formatPlainLyrics } from '../utils/lyrics';

const formatTime = (seconds) => {
  if (!seconds || isNaN(seconds) || seconds < 0) return '0:00';
  const mins = Math.floor(seconds / 60);
  const secs = Math.floor(seconds % 60);
  return `${mins}:${secs < 10 ? '0' : ''}${secs}`;
};

const formatTotalDuration = (totalSeconds) => {
  if (!totalSeconds || totalSeconds <= 0) return '';
  const hours = Math.floor(totalSeconds / 3600);
  const mins = Math.floor((totalSeconds % 3600) / 60);
  if (hours > 0) return `${hours} hr ${mins} min`;
  return `${mins} min`;
};

export const PublicSharePlaylistPlayer = ({ shareToken, onOpenApp }) => {
  const [playlist, setPlaylist] = useState(null);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState(null);
  const [isExpired, setIsExpired] = useState(false);

  // Playback & Queue States
  const [currentIndex, setCurrentIndex] = useState(0);
  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [buffered, setBuffered] = useState(0);
  const [volume, setVolume] = useState(1);
  const [isMuted, setIsMuted] = useState(false);
  const [isLooping, setIsLooping] = useState(false);
  const [isShuffle, setIsShuffle] = useState(false);
  const [hasCopied, setHasCopied] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');

  // Karaoke States
  const [isKaraokeMode, setIsKaraokeMode] = useState(false);
  const [isKaraokeLoading, setIsKaraokeLoading] = useState(false);
  const [karaokeStatusMessage, setKaraokeStatusMessage] = useState(null);
  const [karaokeProgress, setKaraokeProgress] = useState(0);

  // Lyrics States
  const [lyrics, setLyrics] = useState(null);
  const [isLyricsOpen, setIsLyricsOpen] = useState(false);
  const [activeLineIdx, setActiveLineIdx] = useState(-1);
  const [userScrolledLyrics, setUserScrolledLyrics] = useState(false);

  const audioRef = useRef(null);
  const standbyAudioRef = useRef(null);
  const isCrossfadingRef = useRef(false);
  const crossfadeTimerRef = useRef(null);
  const volumeRef = useRef(volume);
  const isMutedRef = useRef(isMuted);
  const isLoopingRef = useRef(isLooping);
  const isShuffleRef = useRef(isShuffle);
  const currentIndexRef = useRef(currentIndex);
  const playlistRef = useRef(playlist);
  const karaokePollTimerRef = useRef(null);
  const lyricsContainerRef = useRef(null);
  const activeLineRef = useRef(null);
  const userScrollTimeoutRef = useRef(null);

  if (!audioRef.current && typeof window !== 'undefined') {
    const a = new Audio();
    a.crossOrigin = 'anonymous';
    audioRef.current = a;
  }
  if (!standbyAudioRef.current && typeof window !== 'undefined') {
    const b = new Audio();
    b.crossOrigin = 'anonymous';
    standbyAudioRef.current = b;
  }

  // Keep refs in sync
  useEffect(() => {
    currentIndexRef.current = currentIndex;
  }, [currentIndex]);

  useEffect(() => {
    playlistRef.current = playlist;
  }, [playlist]);

  useEffect(() => {
    isShuffleRef.current = isShuffle;
  }, [isShuffle]);

  useEffect(() => {
    isLoopingRef.current = isLooping;
    if (audioRef.current) audioRef.current.loop = isLooping;
    if (standbyAudioRef.current) standbyAudioRef.current.loop = isLooping;
  }, [isLooping]);

  useEffect(() => {
    volumeRef.current = volume;
    isMutedRef.current = isMuted;
    const effectiveVol = isMuted ? 0 : volume;
    if (audioRef.current && !isCrossfadingRef.current) {
      audioRef.current.volume = effectiveVol;
    }
  }, [volume, isMuted]);

  useEffect(() => {
    return () => {
      if (karaokePollTimerRef.current) clearInterval(karaokePollTimerRef.current);
      if (crossfadeTimerRef.current) cancelAnimationFrame(crossfadeTimerRef.current);
    };
  }, []);

  // 1. Fetch Shared Playlist Metadata
  useEffect(() => {
    if (!shareToken) {
      setError('Invalid playlist share link.');
      setIsLoading(false);
      return;
    }

    setIsLoading(true);
    setError(null);
    setIsExpired(false);

    fetch(`/api/public/share/playlist/${shareToken}`)
      .then(async (res) => {
        if (res.status === 410) {
          setIsExpired(true);
          const data = await res.json().catch(() => ({}));
          throw new Error(data.detail || 'This share link has expired.');
        }
        if (!res.ok) {
          const data = await res.json().catch(() => ({}));
          throw new Error(data.detail || 'This shared playlist does not exist or has been revoked.');
        }
        return res.json();
      })
      .then((data) => {
        setPlaylist(data);
        if (data.tracks?.length > 0 && data.tracks[0].duration_seconds) {
          setDuration(data.tracks[0].duration_seconds);
        }
      })
      .catch((err) => {
        console.error('[PublicPlaylistPlayer] Fetch error:', err);
        setError(err.message);
      })
      .finally(() => {
        setIsLoading(false);
      });
  }, [shareToken]);

  const tracks = playlist?.tracks || [];
  const currentTrack = tracks[currentIndex] || null;

  // Filtered tracks for search bar
  const filteredTracks = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return tracks.map((t, idx) => ({ ...t, originalIndex: idx }));
    return tracks
      .map((t, idx) => ({ ...t, originalIndex: idx }))
      .filter(
        (t) =>
          (t.title || '').toLowerCase().includes(q) ||
          (t.artist_name || '').toLowerCase().includes(q) ||
          (t.album_title || '').toLowerCase().includes(q)
      );
  }, [tracks, searchQuery]);

  // 2. Fetch Lyrics whenever currentTrack changes
  useEffect(() => {
    setLyrics(null);
    setActiveLineIdx(-1);
    if (currentTrack?.has_lyrics && shareToken) {
      fetch(`/api/public/lyrics/playlist/${shareToken}/${currentTrack.id}`)
        .then((res) => (res.ok ? res.json() : null))
        .then((data) => {
          if (data && (data.syncedLyrics || data.plainLyrics || data.synced_lyrics || data.plain_lyrics)) {
            setLyrics(data);
          }
        })
        .catch(() => {});
    }
  }, [currentTrack?.id, currentTrack?.has_lyrics, shareToken]);

  // Helper to play a specific track index
  const playTrackAtIndex = useCallback(
    (idx, forcePlay = true) => {
      const list = playlistRef.current?.tracks || [];
      if (idx < 0 || idx >= list.length) return;

      const target = list[idx];
      const currentAudio = audioRef.current;
      const standbyAudio = standbyAudioRef.current;
      if (!currentAudio || !standbyAudio) return;

      // Cancel any running crossfade or karaoke poll
      if (crossfadeTimerRef.current) {
        cancelAnimationFrame(crossfadeTimerRef.current);
        crossfadeTimerRef.current = null;
      }
      if (karaokePollTimerRef.current) {
        clearInterval(karaokePollTimerRef.current);
        karaokePollTimerRef.current = null;
      }
      isCrossfadingRef.current = false;
      setIsKaraokeMode(false);
      setIsKaraokeLoading(false);
      setKaraokeStatusMessage(null);

      setCurrentIndex(idx);
      setCurrentTime(0);
      setDuration(target.duration_seconds || 0);
      setBuffered(0);

      currentAudio.src = target.stream_url;
      currentAudio.preload = 'auto';
      currentAudio.volume = isMutedRef.current ? 0 : volumeRef.current;
      currentAudio.loop = isLoopingRef.current;

      // Pre-load karaoke stem into standby if available
      if (target.has_karaoke && target.karaoke_stream_url) {
        standbyAudio.pause();
        standbyAudio.src = target.karaoke_stream_url;
        standbyAudio.preload = 'auto';
        standbyAudio.volume = 0;
        standbyAudio.loop = isLoopingRef.current;
      } else {
        standbyAudio.pause();
        standbyAudio.src = '';
      }

      if (forcePlay) {
        currentAudio.play().catch((err) => console.error('Play prevented:', err));
      }
    },
    []
  );

  const handleNextTrack = useCallback(() => {
    const list = playlistRef.current?.tracks || [];
    if (list.length === 0) return;

    if (isShuffleRef.current && list.length > 1) {
      let nextIdx = Math.floor(Math.random() * list.length);
      if (nextIdx === currentIndexRef.current) {
        nextIdx = (nextIdx + 1) % list.length;
      }
      playTrackAtIndex(nextIdx, true);
    } else {
      const nextIdx = (currentIndexRef.current + 1) % list.length;
      playTrackAtIndex(nextIdx, true);
    }
  }, [playTrackAtIndex]);

  const handlePrevTrack = useCallback(() => {
    const list = playlistRef.current?.tracks || [];
    if (list.length === 0) return;

    const audio = audioRef.current;
    if (audio && audio.currentTime > 3) {
      audio.currentTime = 0;
      setCurrentTime(0);
      return;
    }

    const prevIdx = (currentIndexRef.current - 1 + list.length) % list.length;
    playTrackAtIndex(prevIdx, true);
  }, [playTrackAtIndex]);

  // 3. Dual Audio Event Listeners Setup
  useEffect(() => {
    if (!playlist?.tracks?.length) return;

    const currentAudio = audioRef.current;
    const standbyAudio = standbyAudioRef.current;
    if (!currentAudio || !standbyAudio) return;

    const first = playlist.tracks[0];
    currentAudio.src = first.stream_url;
    currentAudio.preload = 'metadata';
    currentAudio.volume = isMutedRef.current ? 0 : volumeRef.current;
    currentAudio.loop = isLoopingRef.current;

    if (first.has_karaoke && first.karaoke_stream_url) {
      standbyAudio.src = first.karaoke_stream_url;
      standbyAudio.preload = 'auto';
      standbyAudio.volume = 0;
    }

    const onTimeUpdate = (e) => {
      if (e.target !== audioRef.current) return;
      setCurrentTime(e.target.currentTime);
      if (e.target.buffered.length > 0) {
        setBuffered(e.target.buffered.end(e.target.buffered.length - 1));
      }
    };

    const onLoadedMetadata = (e) => {
      if (e.target !== audioRef.current) return;
      if (e.target.duration && !isNaN(e.target.duration) && e.target.duration > 0) {
        setDuration(e.target.duration);
      }
    };

    const onPlay = (e) => {
      if (e.target !== audioRef.current) return;
      setIsPlaying(true);
    };

    const onPause = (e) => {
      if (e.target !== audioRef.current || isCrossfadingRef.current) return;
      setIsPlaying(false);
    };

    const onEnded = (e) => {
      if (e.target !== audioRef.current || isCrossfadingRef.current) return;
      if (isLoopingRef.current) {
        e.target.play().catch(() => {});
      } else {
        handleNextTrack();
      }
    };

    const elements = [currentAudio, standbyAudio];
    elements.forEach((el) => {
      el.addEventListener('timeupdate', onTimeUpdate);
      el.addEventListener('loadedmetadata', onLoadedMetadata);
      el.addEventListener('play', onPlay);
      el.addEventListener('pause', onPause);
      el.addEventListener('ended', onEnded);
    });

    return () => {
      elements.forEach((el) => {
        el.removeEventListener('timeupdate', onTimeUpdate);
        el.removeEventListener('loadedmetadata', onLoadedMetadata);
        el.removeEventListener('play', onPlay);
        el.removeEventListener('pause', onPause);
        el.removeEventListener('ended', onEnded);
        el.pause();
        el.src = '';
      });
    };
  }, [playlist, handleNextTrack]);

  // Update MediaSession Metadata
  useEffect(() => {
    if ('mediaSession' in navigator && currentTrack) {
      try {
        navigator.mediaSession.metadata = new MediaMetadata({
          title: currentTrack.title,
          artist: currentTrack.artist_name,
          album: currentTrack.album_title,
          artwork: [{ src: currentTrack.cover_url, sizes: '512x512', type: 'image/jpeg' }],
        });
        navigator.mediaSession.setActionHandler('play', () => audioRef.current?.play());
        navigator.mediaSession.setActionHandler('pause', () => audioRef.current?.pause());
        navigator.mediaSession.setActionHandler('nexttrack', handleNextTrack);
        navigator.mediaSession.setActionHandler('previoustrack', handlePrevTrack);
      } catch (_) {}
    }
  }, [currentTrack, handleNextTrack, handlePrevTrack]);

  // 4. Equal-Power Seamless Crossfade Engine for Karaoke
  const crossfadeToSource = useCallback(
    (targetSrc, targetMode) => {
      const currentAudio = audioRef.current;
      const standbyAudio = standbyAudioRef.current;
      if (!currentAudio || !standbyAudio || !currentTrack) return;

      const baseVolume = isMutedRef.current ? 0 : volumeRef.current;
      const wasPlaying = !currentAudio.paused;
      const currentTimeSnapshot = currentAudio.currentTime;

      if (!wasPlaying) {
        setIsKaraokeMode(targetMode);
        currentAudio.src = targetSrc;
        currentAudio.currentTime = currentTimeSnapshot;
        return;
      }

      if (crossfadeTimerRef.current) {
        cancelAnimationFrame(crossfadeTimerRef.current);
        crossfadeTimerRef.current = null;
      }

      isCrossfadingRef.current = true;
      setIsKaraokeMode(targetMode);

      const needsNewSource = !standbyAudio.src || !standbyAudio.src.includes(targetSrc);
      if (needsNewSource) {
        standbyAudio.src = targetSrc;
        standbyAudio.preload = 'auto';
        try {
          standbyAudio.load();
        } catch (_) {}
      }
      standbyAudio.playbackRate = currentAudio.playbackRate;
      standbyAudio.volume = 0;

      let isHandled = false;

      const fallbackTimer = setTimeout(() => {
        if (isHandled) return;
        isHandled = true;
        try {
          const targetTime = currentAudio.currentTime || currentTimeSnapshot;
          currentAudio.src = targetSrc;
          currentAudio.currentTime = targetTime;
          currentAudio.volume = baseVolume;
          if (wasPlaying) currentAudio.play().catch(() => {});
        } catch (_) {} finally {
          standbyAudio.pause();
          standbyAudio.volume = 0;
          isCrossfadingRef.current = false;
        }
      }, 1000);

      const beginCrossfade = () => {
        if (isHandled) return;
        isHandled = true;
        clearTimeout(fallbackTimer);

        const durationMs = 260;
        const startTime = performance.now();

        const crossfadeStep = (now) => {
          const elapsed = now - startTime;
          const progress = Math.min(1, Math.max(0, elapsed / durationMs));
          const outFactor = Math.cos(progress * 0.5 * Math.PI);
          const inFactor = Math.sin(progress * 0.5 * Math.PI);

          currentAudio.volume = Math.max(0, Math.min(1, baseVolume * outFactor));
          standbyAudio.volume = Math.max(0, Math.min(1, baseVolume * inFactor));

          if (progress < 1) {
            crossfadeTimerRef.current = requestAnimationFrame(crossfadeStep);
          } else {
            currentAudio.pause();
            currentAudio.volume = 0;
            standbyAudio.volume = baseVolume;

            audioRef.current = standbyAudio;
            standbyAudioRef.current = currentAudio;

            const returnSrc = targetMode
              ? currentTrack.stream_url
              : `/api/public/karaoke/playlist/${shareToken}/${currentTrack.id}/stream/instrumental`;
            currentAudio.src = returnSrc;
            currentAudio.preload = 'auto';

            isCrossfadingRef.current = false;
            crossfadeTimerRef.current = null;
          }
        };

        crossfadeTimerRef.current = requestAnimationFrame(crossfadeStep);
      };

      const startStandbyPlayback = async () => {
        if (isHandled) return;
        try {
          await standbyAudio.play();
          beginCrossfade();
        } catch {
          clearTimeout(fallbackTimer);
          isHandled = true;
          try {
            const targetTime = currentAudio.currentTime || currentTimeSnapshot;
            currentAudio.src = targetSrc;
            currentAudio.currentTime = targetTime;
            currentAudio.volume = baseVolume;
            if (wasPlaying) currentAudio.play().catch(() => {});
          } catch (_) {}
          standbyAudio.pause();
          standbyAudio.volume = 0;
          isCrossfadingRef.current = false;
        }
      };

      const onSeeked = () => {
        standbyAudio.removeEventListener('seeked', onSeeked);
        startStandbyPlayback();
      };

      const handleLoadedMetadata = () => {
        standbyAudio.removeEventListener('loadedmetadata', handleLoadedMetadata);
        const targetTime = currentAudio.currentTime || currentTimeSnapshot;
        try {
          standbyAudio.currentTime = targetTime;
        } catch (_) {}

        if (Math.abs(standbyAudio.currentTime - targetTime) < 0.1 && standbyAudio.readyState >= 3) {
          startStandbyPlayback();
        } else {
          standbyAudio.addEventListener('seeked', onSeeked, { once: true });
          const onCanPlay = () => {
            if (standbyAudio.currentTime > 0 || targetTime === 0) {
              standbyAudio.removeEventListener('canplay', onCanPlay);
              onSeeked();
            }
          };
          standbyAudio.addEventListener('canplay', onCanPlay);
        }
      };

      if (standbyAudio.readyState >= 1) {
        handleLoadedMetadata();
      } else {
        standbyAudio.addEventListener('loadedmetadata', handleLoadedMetadata, { once: true });
      }
    },
    [currentTrack, shareToken]
  );

  // 5. Karaoke Toggle
  const toggleKaraoke = async () => {
    if (!currentTrack || !shareToken) return;

    if (isKaraokeMode) {
      setKaraokeStatusMessage(null);
      crossfadeToSource(currentTrack.stream_url, false);
      return;
    }

    const instrumentalUrl = `/api/public/karaoke/playlist/${shareToken}/${currentTrack.id}/stream/instrumental`;

    if (currentTrack.has_karaoke) {
      crossfadeToSource(instrumentalUrl, true);
      return;
    }

    try {
      setIsKaraokeLoading(true);
      setKaraokeStatusMessage('Checking karaoke stems...');

      const res = await fetch(`/api/public/karaoke/playlist/${shareToken}/${currentTrack.id}/status`);
      const data = await res.json().catch(() => ({}));

      if (data.exists || data.status === 'ready') {
        setIsKaraokeLoading(false);
        setKaraokeStatusMessage(null);
        crossfadeToSource(instrumentalUrl, true);
        return;
      }

      setKaraokeStatusMessage('Isolating vocals with AI...');
      const genRes = await fetch(`/api/public/karaoke/playlist/${shareToken}/${currentTrack.id}/generate`, {
        method: 'POST',
      });
      if (!genRes.ok) {
        const err = await genRes.json().catch(() => ({}));
        throw new Error(err.detail || 'Karaoke separation unavailable');
      }

      let attempts = 0;
      if (karaokePollTimerRef.current) clearInterval(karaokePollTimerRef.current);

      karaokePollTimerRef.current = setInterval(async () => {
        attempts++;
        if (attempts > 30) {
          clearInterval(karaokePollTimerRef.current);
          setIsKaraokeLoading(false);
          setKaraokeStatusMessage('Stem separation timed out.');
          setTimeout(() => setKaraokeStatusMessage(null), 4000);
          return;
        }

        try {
          const pollRes = await fetch(`/api/public/karaoke/playlist/${shareToken}/${currentTrack.id}/status`);
          const pollData = await pollRes.json();
          if (pollData.exists || pollData.status === 'ready') {
            clearInterval(karaokePollTimerRef.current);
            setIsKaraokeLoading(false);
            setKaraokeStatusMessage(null);
            crossfadeToSource(instrumentalUrl, true);
          } else if (pollData.progress) {
            setKaraokeProgress(pollData.progress);
          }
        } catch (_) {}
      }, 2500);
    } catch (err) {
      setIsKaraokeLoading(false);
      setKaraokeStatusMessage(err.message || 'Karaoke unavailable');
      setTimeout(() => setKaraokeStatusMessage(null), 4000);
    }
  };

  const togglePlay = () => {
    const audio = audioRef.current;
    if (!audio) return;
    if (audio.paused) {
      audio.play().catch((err) => console.error('Play prevented:', err));
    } else {
      audio.pause();
    }
  };

  const handleScrub = (e) => {
    const audio = audioRef.current;
    if (!audio || !duration) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const clickX = e.clientX - rect.left;
    const percent = Math.max(0, Math.min(1, clickX / rect.width));
    const newTime = percent * duration;
    audio.currentTime = newTime;
    setCurrentTime(newTime);
  };

  const handleVolumeChange = (e) => {
    const newVol = parseFloat(e.target.value);
    setVolume(newVol);
    setIsMuted(newVol === 0);
  };

  const toggleMute = () => {
    if (isMuted) {
      setVolume(volume || 0.8);
      setIsMuted(false);
    } else {
      setIsMuted(true);
    }
  };

  // Parsed Lyrics
  const parsedLyrics = useMemo(() => {
    if (!lyrics) return [];
    const rawLrc = lyrics.syncedLyrics || lyrics.synced_lyrics;
    if (rawLrc) return parseLrc(rawLrc);
    return [];
  }, [lyrics]);

  const plainLyricsText = useMemo(() => {
    if (!lyrics || parsedLyrics.length > 0) return '';
    return formatPlainLyrics(lyrics.plainLyrics || lyrics.plain_lyrics || '');
  }, [lyrics, parsedLyrics]);

  useEffect(() => {
    if (!parsedLyrics.length) return;
    let idx = -1;
    for (let i = 0; i < parsedLyrics.length; i++) {
      if (currentTime >= parsedLyrics[i].time - 0.25) idx = i;
      else break;
    }
    setActiveLineIdx(idx);
  }, [currentTime, parsedLyrics]);

  useEffect(() => {
    if (userScrolledLyrics || activeLineIdx < 0 || !isLyricsOpen) return;
    const el = activeLineRef.current;
    if (el) el.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }, [activeLineIdx, userScrolledLyrics, isLyricsOpen]);

  const handleLyricsUserScroll = () => {
    setUserScrolledLyrics(true);
    if (userScrollTimeoutRef.current) clearTimeout(userScrollTimeoutRef.current);
    userScrollTimeoutRef.current = setTimeout(() => setUserScrolledLyrics(false), 4000);
  };

  const handleCopyLink = () => {
    if (navigator?.clipboard?.writeText) {
      navigator.clipboard.writeText(window.location.href);
      setHasCopied(true);
      setTimeout(() => setHasCopied(false), 2500);
    }
  };

  if (isLoading) {
    return (
      <div className="flex flex-col items-center justify-center min-h-screen bg-surface-base text-white p-4">
        <Loader2 size={36} className="animate-spin text-brand-500 mb-4" />
        <p className="text-sm text-content-muted">Loading shared playlist...</p>
      </div>
    );
  }

  if (error || !playlist) {
    return (
      <div className="flex flex-col items-center justify-center min-h-screen bg-surface-base text-white p-6 text-center">
        <div
          className={`w-16 h-16 rounded-full border flex items-center justify-center mb-4 ${
            isExpired
              ? 'bg-amber-500/10 border-amber-500/20 text-amber-400'
              : 'bg-red-500/10 border-red-500/20 text-red-400'
          }`}
        >
          {isExpired ? <Clock size={32} /> : <AlertCircle size={32} />}
        </div>
        <h1 className="text-2xl font-bold mb-2">
          {isExpired ? 'Playlist Link Expired' : 'Playlist Unavailable'}
        </h1>
        <p className="text-sm text-content-secondary max-w-sm mb-6">
          {isExpired
            ? 'This public playlist link has expired. Ask the sender for a new link, or sign in if you have a MattLab Music account.'
            : error || 'This link may have been revoked or is no longer valid.'}
        </p>
        <div className="flex items-center gap-3">
          {isExpired && (
            <button
              onClick={() => {
                try {
                  sessionStorage.setItem('mattlab_pending_share_url', window.location.pathname);
                } catch (_) {}
                window.location.href = '/';
              }}
              className="px-6 py-2.5 rounded-full bg-brand-500 hover:bg-brand-400 text-black font-bold text-xs transition shadow-lg"
            >
              Sign In to MattLab Music
            </button>
          )}
          <a
            href="/"
            className="px-6 py-2.5 rounded-full bg-white/10 hover:bg-white/20 text-white font-bold text-xs transition"
          >
            Go to Home
          </a>
        </div>
      </div>
    );
  }

  const progressPercent = duration > 0 ? (currentTime / duration) * 100 : 0;
  const bufferedPercent = duration > 0 ? (buffered / duration) * 100 : 0;
  const heroCover = playlist.covers?.[0] || '/api/covers/0';

  return (
    <div className="relative min-h-screen w-full bg-surface-base text-content-primary flex flex-col select-none font-sans pb-28">
      {/* Ambient Backdrop */}
      <div
        className="fixed inset-0 pointer-events-none opacity-20 blur-3xl scale-125 z-0"
        style={{
          backgroundImage: `url(${heroCover})`,
          backgroundPosition: 'center',
          backgroundSize: 'cover',
        }}
      />
      <div className="fixed inset-0 bg-gradient-to-b from-black/50 via-surface-base/90 to-surface-base pointer-events-none z-0" />

      {/* Header */}
      <header className="relative z-10 w-full px-5 py-3.5 flex items-center justify-between border-b border-white/5 backdrop-blur-md sticky top-0 bg-black/40">
        <div className="flex items-center gap-3">
          <div className="w-8 h-8 rounded-full bg-brand-500/20 border border-brand-500/30 flex items-center justify-center text-brand-400">
            <MattLabLogo size={20} />
          </div>
          <div>
            <h1 className="text-sm font-extrabold text-white tracking-wide">MattLab Music</h1>
            <p className="text-[10px] text-content-muted flex items-center gap-1">
              <Globe size={10} className="text-purple-400" />
              <span>Public Playlist Share</span>
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <button
            onClick={handleCopyLink}
            className="px-3 py-1.5 rounded-full bg-white/10 hover:bg-white/20 text-xs font-semibold text-white flex items-center gap-1.5 transition active:scale-95 border border-white/5"
          >
            {hasCopied ? <Check size={14} className="text-emerald-400" /> : <Copy size={14} />}
            <span>{hasCopied ? 'Copied' : 'Share'}</span>
          </button>

          <a
            href="/"
            className="px-3.5 py-1.5 rounded-full bg-brand-500 hover:bg-brand-400 text-black text-xs font-bold transition shadow-lg active:scale-95 flex items-center gap-1"
          >
            <span>Open App</span>
            <ExternalLink size={12} />
          </a>
        </div>
      </header>

      {/* Main Content */}
      <main className="relative z-10 flex-1 max-w-5xl w-full mx-auto px-4 sm:px-8 pt-6 sm:pt-10">
        {/* Hero Banner */}
        <div className="flex flex-col sm:flex-row items-center sm:items-end gap-6 mb-8">
          <PlaylistCover
            covers={playlist.covers || []}
            size="w-44 h-44 sm:w-52 sm:h-52"
            iconSize={64}
            className="rounded-2xl shadow-2xl border border-white/10 shrink-0"
          />

          <div className="flex-1 text-center sm:text-left min-w-0">
            <div className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-purple-500/20 border border-purple-500/30 text-[10px] font-bold uppercase tracking-wider text-purple-300 mb-2">
              <Globe size={10} />
              <span>Public Playlist</span>
            </div>
            <h2 className="text-3xl sm:text-5xl font-black text-white tracking-tight mb-2 break-words">
              {playlist.name}
            </h2>
            {playlist.description && (
              <p className="text-sm text-content-secondary mb-3 max-w-2xl line-clamp-2">
                {playlist.description}
              </p>
            )}
            <div className="flex items-center justify-center sm:justify-start gap-2 text-xs sm:text-sm text-content-secondary font-medium flex-wrap">
              <span className="text-white font-semibold">Curated by {playlist.owner_name}</span>
              <span>•</span>
              <span>{playlist.track_count} songs</span>
              {playlist.total_duration > 0 && (
                <>
                  <span>•</span>
                  <span>{formatTotalDuration(playlist.total_duration)}</span>
                </>
              )}
            </div>
          </div>
        </div>

        {/* Action Bar */}
        <div className="flex items-center justify-between gap-4 mb-6 pb-4 border-b border-white/10 flex-wrap">
          <div className="flex items-center gap-3">
            <button
              onClick={() => {
                if (tracks.length === 0) return;
                if (isPlaying) {
                  togglePlay();
                } else if (audioRef.current?.src) {
                  togglePlay();
                } else {
                  playTrackAtIndex(0, true);
                }
              }}
              disabled={tracks.length === 0}
              className="w-12 h-12 sm:w-14 sm:h-14 rounded-full bg-brand-500 hover:bg-brand-400 text-black flex items-center justify-center shadow-xl transition hover:scale-105 active:scale-95 disabled:opacity-40"
              title={isPlaying ? 'Pause' : 'Play Playlist'}
            >
              {isPlaying ? <Pause size={24} className="fill-black" /> : <Play size={24} className="fill-black ml-1" />}
            </button>

            <button
              onClick={() => {
                setIsShuffle(!isShuffle);
                if (!isShuffle && tracks.length > 0 && !isPlaying) {
                  playTrackAtIndex(Math.floor(Math.random() * tracks.length), true);
                }
              }}
              className={`p-3 rounded-full transition ${
                isShuffle
                  ? 'text-brand-400 bg-brand-500/15'
                  : 'text-content-secondary hover:text-white hover:bg-white/10'
              }`}
              title="Shuffle Play"
            >
              <Shuffle size={20} />
            </button>
          </div>

          {/* Search Filter */}
          <div className="relative w-full sm:w-64">
            <Search size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-content-muted" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Filter songs in playlist..."
              className="w-full bg-white/5 border border-white/10 rounded-full pl-9 pr-8 py-1.5 text-xs text-white placeholder:text-content-muted focus:outline-none focus:border-brand-500 transition"
            />
            {searchQuery && (
              <button
                onClick={() => setSearchQuery('')}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-content-muted hover:text-white"
              >
                <X size={14} />
              </button>
            )}
          </div>
        </div>

        {/* Tracklist Table */}
        <div className="space-y-1">
          <div className="hidden md:grid grid-cols-[40px_4fr_3fr_70px] px-4 py-2 text-[11px] font-bold uppercase tracking-wider text-content-muted border-b border-white/5">
            <span>#</span>
            <span>Title</span>
            <span>Album</span>
            <span className="text-right">Time</span>
          </div>

          {filteredTracks.length === 0 ? (
            <div className="py-12 text-center text-sm text-content-muted">
              No tracks match "{searchQuery}"
            </div>
          ) : (
            filteredTracks.map((t, rowIdx) => {
              const isCurrent = currentTrack?.id === t.id && currentIndex === t.originalIndex;
              return (
                <div
                  key={`${t.id}-${t.originalIndex}`}
                  onClick={() => playTrackAtIndex(t.originalIndex, true)}
                  className={`group grid grid-cols-[32px_1fr_60px] md:grid-cols-[40px_4fr_3fr_70px] items-center px-3 sm:px-4 py-2.5 rounded-xl cursor-pointer transition ${
                    isCurrent
                      ? 'bg-white/10 text-brand-400'
                      : 'hover:bg-white/5 text-content-primary'
                  }`}
                >
                  <div className="text-xs font-mono text-content-muted flex items-center">
                    {isCurrent && isPlaying ? (
                      <div className="flex items-end gap-0.5 h-3.5">
                        <span className="w-0.5 bg-brand-400 animate-pulse h-full" />
                        <span className="w-0.5 bg-brand-400 animate-pulse h-2/3" />
                        <span className="w-0.5 bg-brand-400 animate-pulse h-full" />
                      </div>
                    ) : (
                      <>
                        <span className="group-hover:hidden">{t.originalIndex + 1}</span>
                        <Play size={13} className="hidden group-hover:block text-white fill-white" />
                      </>
                    )}
                  </div>

                  <div className="flex items-center gap-3 min-w-0 pr-3">
                    <img
                      src={t.cover_url}
                      alt={t.title}
                      className="w-10 h-10 rounded-md object-cover bg-surface-elevated shrink-0"
                      loading="lazy"
                    />
                    <div className="min-w-0">
                      <p className={`text-sm font-semibold truncate ${isCurrent ? 'text-brand-400' : 'text-white'}`}>
                        {t.title}
                      </p>
                      <p className="text-xs text-content-secondary truncate">{t.artist_name}</p>
                    </div>
                  </div>

                  <div className="hidden md:block text-xs text-content-secondary truncate pr-3">
                    {t.album_title}
                  </div>

                  <div className="text-right text-xs font-mono text-content-muted">
                    {formatTime(t.duration_seconds)}
                  </div>
                </div>
              );
            })
          )}
        </div>
      </main>

      {/* Expandable Synced Lyrics Drawer */}
      {isLyricsOpen && currentTrack && (
        <div className="fixed inset-x-0 bottom-24 z-30 flex justify-center px-4 pointer-events-none">
          <div className="w-full max-w-2xl bg-surface-panel/95 backdrop-blur-2xl border border-white/15 rounded-2xl shadow-2xl p-5 pointer-events-auto animate-in slide-in-from-bottom-4">
            <div className="flex items-center justify-between pb-3 mb-3 border-b border-white/10">
              <div className="flex items-center gap-2 min-w-0">
                <Mic2 size={15} className="text-brand-400 shrink-0" />
                <span className="text-xs font-bold text-white truncate">
                  {currentTrack.title} — {currentTrack.artist_name}
                </span>
                {isKaraokeMode && (
                  <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-purple-500/25 text-purple-300 border border-purple-400/40 shrink-0">
                    Karaoke ON
                  </span>
                )}
              </div>
              <button
                onClick={() => setIsLyricsOpen(false)}
                className="p-1 text-content-muted hover:text-white rounded-full hover:bg-white/10"
              >
                <ChevronDown size={18} />
              </button>
            </div>

            {karaokeStatusMessage && (
              <div className="mb-3 px-3 py-1.5 rounded-xl bg-purple-500/15 border border-purple-500/30 text-xs text-purple-200 flex items-center justify-between">
                <span>{karaokeStatusMessage}</span>
                {karaokeProgress > 0 && isKaraokeLoading && (
                  <span className="font-mono font-bold">{karaokeProgress}%</span>
                )}
              </div>
            )}

            <div
              ref={lyricsContainerRef}
              onScroll={handleLyricsUserScroll}
              className="h-60 overflow-y-auto space-y-3 text-center pr-1 scrollbar-thin"
            >
              {parsedLyrics.length > 0 ? (
                parsedLyrics.map((line, idx) => {
                  const isActive = idx === activeLineIdx;
                  return (
                    <p
                      key={idx}
                      ref={isActive ? activeLineRef : null}
                      onClick={() => {
                        if (audioRef.current) {
                          audioRef.current.currentTime = line.time;
                          setCurrentTime(line.time);
                        }
                      }}
                      className={`text-sm sm:text-base cursor-pointer py-1 px-2 rounded-lg transition ${
                        isActive
                          ? 'text-brand-400 font-bold scale-105 bg-brand-500/10'
                          : 'text-content-secondary hover:text-white'
                      }`}
                    >
                      {line.text}
                    </p>
                  );
                })
              ) : plainLyricsText ? (
                <p className="text-sm text-content-secondary whitespace-pre-wrap leading-relaxed py-2">
                  {plainLyricsText}
                </p>
              ) : (
                <div className="h-full flex items-center justify-center text-xs text-content-muted">
                  No lyrics available for this song.
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Sticky Bottom Player Bar */}
      {currentTrack && (
        <div className="fixed bottom-0 inset-x-0 z-40 bg-surface-panel/95 backdrop-blur-2xl border-t border-white/10 px-4 sm:px-6 py-2.5">
          {/* Scrubber */}
          <div
            onClick={handleScrub}
            className="relative w-full h-1.5 bg-white/15 rounded-full cursor-pointer mb-2.5 group"
          >
            <div
              className="absolute left-0 top-0 bottom-0 bg-white/25 rounded-full"
              style={{ width: `${bufferedPercent}%` }}
            />
            <div
              className="absolute left-0 top-0 bottom-0 bg-brand-500 rounded-full"
              style={{ width: `${progressPercent}%` }}
            />
          </div>

          <div className="max-w-6xl mx-auto flex items-center justify-between gap-4">
            {/* Left: Track Info */}
            <div className="flex items-center gap-3 min-w-0 flex-1">
              <img
                src={currentTrack.cover_url}
                alt={currentTrack.title}
                className="w-11 h-11 rounded-lg object-cover bg-surface-elevated shrink-0 border border-white/10"
              />
              <div className="min-w-0">
                <p className="text-sm font-bold text-white truncate">{currentTrack.title}</p>
                <p className="text-xs text-content-secondary truncate">{currentTrack.artist_name}</p>
              </div>
            </div>

            {/* Center: Transport Controls */}
            <div className="flex items-center gap-2 sm:gap-4 shrink-0">
              <button
                onClick={handlePrevTrack}
                className="p-2 text-content-secondary hover:text-white transition"
                title="Previous"
              >
                <SkipBack size={18} />
              </button>

              <button
                onClick={togglePlay}
                className="w-10 h-10 rounded-full bg-brand-500 hover:bg-brand-400 text-black flex items-center justify-center shadow-lg transition active:scale-95"
                title={isPlaying ? 'Pause' : 'Play'}
              >
                {isPlaying ? <Pause size={18} className="fill-black" /> : <Play size={18} className="fill-black ml-0.5" />}
              </button>

              <button
                onClick={handleNextTrack}
                className="p-2 text-content-secondary hover:text-white transition"
                title="Next"
              >
                <SkipForward size={18} />
              </button>

              <span className="hidden sm:inline text-[11px] font-mono text-content-muted ml-2">
                {formatTime(currentTime)} / {formatTime(duration)}
              </span>
            </div>

            {/* Right: Karaoke, Lyrics, Loop & Volume */}
            <div className="flex items-center justify-end gap-1.5 sm:gap-2 flex-1">
              <button
                onClick={toggleKaraoke}
                disabled={isKaraokeLoading}
                className={`px-2.5 py-1 rounded-full text-xs font-semibold flex items-center gap-1 transition ${
                  isKaraokeMode
                    ? 'bg-purple-600 text-white shadow-md shadow-purple-500/30'
                    : 'bg-white/10 hover:bg-white/15 text-white'
                }`}
                title={isKaraokeMode ? 'Restore vocals' : 'Karaoke Mode'}
              >
                {isKaraokeLoading ? (
                  <Loader2 size={13} className="animate-spin" />
                ) : isKaraokeMode ? (
                  <MicOff size={13} />
                ) : (
                  <Mic2 size={13} className="text-purple-400" />
                )}
                <span className="hidden md:inline">
                  {isKaraokeLoading ? 'Isolating...' : isKaraokeMode ? 'Karaoke ON' : 'Karaoke'}
                </span>
              </button>

              {currentTrack.has_lyrics && (
                <button
                  onClick={() => setIsLyricsOpen(!isLyricsOpen)}
                  className={`p-2 rounded-full transition ${
                    isLyricsOpen ? 'text-brand-400 bg-brand-500/15' : 'text-content-secondary hover:text-white'
                  }`}
                  title="Lyrics"
                >
                  <Mic2 size={16} />
                </button>
              )}

              <button
                onClick={() => setIsLooping(!isLooping)}
                className={`hidden sm:block p-2 rounded-full transition ${
                  isLooping ? 'text-brand-400 bg-brand-500/15' : 'text-content-muted hover:text-white'
                }`}
                title="Loop track"
              >
                <RotateCcw size={15} />
              </button>

              <div className="hidden md:flex items-center gap-1">
                <button
                  onClick={toggleMute}
                  className="p-1.5 text-content-muted hover:text-white"
                >
                  {isMuted || volume === 0 ? <VolumeX size={16} /> : <Volume2 size={16} />}
                </button>
                <input
                  type="range"
                  min="0"
                  max="1"
                  step="0.05"
                  value={isMuted ? 0 : volume}
                  onChange={handleVolumeChange}
                  className="w-16 accent-brand-500 h-1 bg-white/20 rounded-lg cursor-pointer"
                />
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
